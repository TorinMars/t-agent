'use strict';
// A small IMAP server for the tests of the mail reader (services/mail-imap.js): it speaks enough IMAP4rev1 for imapflow to log in, list folders with
// special-use flags, open a folder, search, fetch (flags, envelope, body structure, body parts, with BODY.PEEK or without), store flags, and copy or
// move messages. It listens on 127.0.0.1 without TLS and never reaches the network. Made-up addresses only.
//
//   const server = createFakeImap({ users: { 'ann@qq.test': { password: 'code-1', folders: [...] } }, ... });
//   const { port } = await server.listen();   // ... server.close()
//
// `folders`: [{ path, specialUse?, uidValidity?, messages: [{ uid?, flags?: ['\\Seen'], date?, raw }] }]. `raw` is a string or Buffer (CRLF lines);
// buildMessage() below makes one. Options: `capabilities` (extra words), `requireId` (SELECT is refused until the client sent ID, like 163 Mail),
// `hang` (a command name that is never answered, for the time-limit tests), `delimiter` (default '/').
// What the server saw is in `server.commands` (every command line, without literals) and `server.ids` (the ID arguments); `server.flagsOf(user, path,
// uid)` and `server.messagesOf(user, path)` read the state.
const net = require('node:net');

const CRLF = '\r\n';

// ---- Making messages ----
const encodeWord = text => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`);
const wrap = (text, width = 76) => String(text).replace(new RegExp(`(.{1,${width}})`, 'g'), '$1\r\n').replace(/\r\n$/, '');

// buildMessage({ from, to, cc?, subject, date?, messageId?, text?, html?, attachments?: [{ filename, contentType, content, cid?, inline? }], charset? })
const entity = (headerLines, body) => `${headerLines.join(CRLF)}${CRLF}${CRLF}${body}`;
function qp(value) {
  const bytes = Buffer.from(String(value), 'utf8');
  let out = '';
  let line = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i];
    if (byte === 13 && bytes[i + 1] === 10) { i += 1; out += line + CRLF; line = ''; continue; }
    if (byte === 10) { out += line + CRLF; line = ''; continue; }
    const token = (byte >= 33 && byte <= 126 && byte !== 61) || byte === 32 ? String.fromCharCode(byte) : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    if (line.length + token.length > 75) { out += `${line}=${CRLF}`; line = ''; }
    line += token;
  }
  return out + line;
}
function buildMessage(options) {
  const { from, to, cc, subject = '', date = 'Mon, 07 Dec 2026 09:00:00 +0000', messageId = `<${Math.random().toString(36).slice(2)}@fake.test>`, text, html, attachments = [], charset = 'utf-8' } = options;
  const headers = [`From: ${from}`, `To: ${to}`, ...(cc ? [`Cc: ${cc}`] : []), `Subject: ${encodeWord(subject)}`, `Date: ${date}`, `Message-ID: ${messageId}`, 'MIME-Version: 1.0'];
  const textEntity = value => entity([`Content-Type: text/plain; charset=${charset}`, 'Content-Transfer-Encoding: base64'], wrap(Buffer.from(value, 'utf8').toString('base64')));
  const htmlEntity = value => entity([`Content-Type: text/html; charset=${charset}`, 'Content-Transfer-Encoding: quoted-printable'], qp(value));
  let main;
  if (text !== undefined && html !== undefined) main = entity(['Content-Type: multipart/alternative; boundary="alt-1"'], `--alt-1${CRLF}${textEntity(text)}${CRLF}--alt-1${CRLF}${htmlEntity(html)}${CRLF}--alt-1--`);
  else if (html !== undefined) main = htmlEntity(html);
  else main = textEntity(text === undefined ? '' : text);
  let root = main;
  if (attachments.length) {
    const parts = [main, ...attachments.map(item => entity([
      `Content-Type: ${item.contentType || 'application/octet-stream'}; name="${encodeWord(item.filename)}"`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: ${item.inline ? 'inline' : 'attachment'}; filename="${encodeWord(item.filename)}"`, ...(item.cid ? [`Content-ID: <${item.cid}>`] : []),
    ], wrap(Buffer.from(item.content).toString('base64'))))];
    root = entity(['Content-Type: multipart/mixed; boundary="mix-1"'], `${parts.map(part => `--mix-1${CRLF}${part}`).join(CRLF)}${CRLF}--mix-1--`);
  }
  return `${headers.join(CRLF)}${CRLF}${root}${CRLF}`;
}

// ---- Reading messages (the little MIME reader the server needs for ENVELOPE and BODYSTRUCTURE) ----
function splitMessage(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString('latin1') : Buffer.from(String(raw), 'utf8').toString('latin1');
  const at = text.indexOf(CRLF + CRLF);
  const head = at === -1 ? text : text.slice(0, at);
  const body = at === -1 ? '' : text.slice(at + 4);
  const headers = new Map();
  let last = null;
  for (const line of head.split(CRLF)) {
    if (/^[ \t]/.test(line) && last) { headers.set(last, `${headers.get(last)} ${line.trim()}`); continue; }
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    last = line.slice(0, colon).toLowerCase();
    if (!headers.has(last)) headers.set(last, line.slice(colon + 1).trim());
  }
  return { head, body, headers };
}
const paramsOf = value => {
  const out = {};
  for (const match of String(value || '').matchAll(/;\s*([\w*-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/g)) out[match[1].toLowerCase()] = match[2] !== undefined ? match[2] : match[3];
  return out;
};
const typeOf = value => String(value || 'text/plain').split(';')[0].trim().toLowerCase();

// The parts of a message: { number, headers, type, params, encoding, body, children?, disposition, dispositionParams, id }
function parsePart(raw, number) {
  const { head, body, headers } = splitMessage(raw);
  const contentType = headers.get('content-type') || 'text/plain; charset=us-ascii';
  const type = typeOf(contentType);
  const part = { number, head, headers, type, params: paramsOf(contentType), encoding: (headers.get('content-transfer-encoding') || '7bit').toLowerCase(), body, id: headers.get('content-id') || null };
  const disposition = headers.get('content-disposition');
  part.disposition = disposition ? typeOf(disposition) : null;
  part.dispositionParams = paramsOf(disposition);
  if (type.startsWith('multipart/') && part.params.boundary) {
    const boundary = `--${part.params.boundary}`;
    const pieces = body.split(CRLF);
    const chunks = [];
    let current = null;
    for (const line of pieces) {
      if (line === boundary) { if (current) chunks.push(current); current = []; } else if (line === `${boundary}--`) { if (current) chunks.push(current); current = null; } else if (current) current.push(line);
    }
    part.children = chunks.map((lines, index) => parsePart(lines.join(CRLF), number ? `${number}.${index + 1}` : String(index + 1)));
  }
  return part;
}
const find = (part, number) => {
  if (part.number === number) return part;
  for (const child of part.children || []) { const found = find(child, number); if (found) return found; }
  return null;
};

const q = value => (value === null || value === undefined ? 'NIL' : `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
function paramList(params, names) {
  const pairs = names.filter(name => params[name] !== undefined).flatMap(name => [q(name.toUpperCase()), q(params[name])]);
  return pairs.length ? `(${pairs.join(' ')})` : 'NIL';
}
function structureOf(part) {
  if (part.children) {
    const sub = part.type.split('/')[1];
    return `(${part.children.map(structureOf).join('')} ${q(sub.toUpperCase())} ${paramList(part.params, ['boundary'])} NIL NIL)`;
  }
  const [main, sub] = part.type.split('/');
  const size = Buffer.byteLength(part.body, 'latin1');
  const disposition = part.disposition ? `(${q(part.disposition.toUpperCase())} ${paramList(part.dispositionParams, ['filename'])})` : 'NIL';
  const text = main === 'text' ? ` ${part.body.split(CRLF).length}` : '';
  return `(${q(main.toUpperCase())} ${q(sub.toUpperCase())} ${paramList({ ...part.params }, Object.keys(part.params))} ${part.id ? q(part.id) : 'NIL'} NIL ${q(part.encoding.toUpperCase())} ${size}${text} NIL ${disposition} NIL)`;
}

const addressList = value => {
  if (!value) return 'NIL';
  const out = [];
  for (const piece of String(value).split(',')) {
    const match = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(piece) || /^\s*()([^\s<>]+)\s*$/.exec(piece);
    if (!match) continue;
    const [mailbox, host] = match[2].split('@');
    out.push(`(${match[1] ? q(match[1].trim()) : 'NIL'} NIL ${q(mailbox)} ${q(host)})`);
  }
  return out.length ? `(${out.join('')})` : 'NIL';
};
function envelopeOf(raw) {
  const { headers } = splitMessage(raw);
  return `(${q(headers.get('date'))} ${q(headers.get('subject'))} ${addressList(headers.get('from'))} ${addressList(headers.get('from'))} ${addressList(headers.get('reply-to') || headers.get('from'))} ${addressList(headers.get('to'))} ${addressList(headers.get('cc'))} NIL ${q(headers.get('in-reply-to'))} ${q(headers.get('message-id'))})`;
}
const decodeWords = value => String(value || '').replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (all, data) => Buffer.from(data, 'base64').toString('utf8'));

// ---- The command line reader: atoms, quoted strings, parentheses, literals ----
function tokenize(text, literals) {
  const tokens = [];
  let at = 0;
  let literal = 0;
  const push = value => tokens.push(value);
  while (at < text.length) {
    const ch = text[at];
    if (ch === ' ') { at += 1; continue; }
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']') { push({ t: ch }); at += 1; continue; }
    if (ch === '"') {
      let value = '';
      at += 1;
      while (at < text.length && text[at] !== '"') { if (text[at] === '\\') at += 1; value += text[at]; at += 1; }
      at += 1;
      push({ t: 'str', v: value });
      continue;
    }
    if (ch === '{') {
      const end = text.indexOf('}', at);
      push({ t: 'str', v: literals[literal] ? literals[literal].toString('utf8') : '' });
      literal += 1;
      at = end + 1;
      continue;
    }
    let end = at;
    while (end < text.length && !' ()[]"'.includes(text[end])) end += 1;
    // BODY.PEEK[1.2]<0.100> : the atom may be followed by [ ... ] and <...>; the reader above splits them as tokens, the caller joins them.
    push({ t: 'atom', v: text.slice(at, end) });
    at = end;
  }
  return tokens;
}
// Groups tokens into a tree: ( ... ) becomes an array.
function tree(tokens) {
  let at = 0;
  const read = () => {
    const out = [];
    while (at < tokens.length) {
      const token = tokens[at];
      at += 1;
      if (token.t === '(') out.push(read());
      else if (token.t === ')') return out;
      else out.push(token);
    }
    return out;
  };
  return read();
}
const textOf = token => (token && (token.v !== undefined ? token.v : token.t)) || '';

function expand(set, uids) {
  const wanted = new Set();
  const max = uids.length ? Math.max(...uids) : 0;
  for (const piece of String(set).split(',')) {
    const [from, to] = piece.split(':');
    const low = from === '*' ? max : Number(from);
    const high = to === undefined ? low : (to === '*' ? max : Number(to));
    for (let n = Math.min(low, high); n <= Math.max(low, high) && n <= max; n += 1) wanted.add(n);
  }
  return wanted;
}
const rangeText = list => {
  const sorted = [...list].sort((a, b) => a - b);
  const out = [];
  for (const n of sorted) { const last = out[out.length - 1]; if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]); }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}:${b}`)).join(',');
};

function createFakeImap({ users = {}, capabilities = [], requireId = false, hang = null, delimiter = '/', greetingDelayMs = 0 } = {}) {
  const state = new Map(); // user -> { password, folders: Map(path -> folder) }
  for (const [user, account] of Object.entries(users)) {
    const folders = new Map();
    for (const folder of account.folders || [{ path: 'INBOX', messages: [] }]) {
      let next = 1;
      const messages = (folder.messages || []).map(message => { const uid = message.uid || next; next = Math.max(next, uid) + 1; return { uid, flags: new Set(message.flags || []), date: message.date || 'Mon, 07 Dec 2026 09:00:00 +0000', raw: Buffer.from(message.raw, Buffer.isBuffer(message.raw) ? undefined : 'utf8') }; });
      folders.set(folder.path, { path: folder.path, specialUse: folder.specialUse || null, uidValidity: folder.uidValidity || 1000, uidNext: next, messages });
    }
    state.set(user, { password: account.password, folders });
  }
  const commands = [];
  const ids = [];
  const sockets = new Set();
  const logins = { good: 0, bad: 0 };

  function handle(socket) {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const session = { user: null, folder: null, readOnly: false, sentId: false, buffer: Buffer.alloc(0), need: 0, text: '', literals: [] };
    const send = text => { if (!socket.destroyed) socket.write(text); };
    const caps = () => ['IMAP4rev1', 'ID', 'UIDPLUS', 'MOVE', 'SPECIAL-USE', 'UNSELECT', 'NAMESPACE', 'ENABLE', ...capabilities].join(' ');
    setTimeout(() => send(`* OK [CAPABILITY ${caps()}] fake IMAP ready${CRLF}`), greetingDelayMs);

    const account = () => state.get(session.user);
    const folderOf = pathName => (account() ? account().folders.get(pathName) : null);
    const seqOf = (folder, uid) => folder.messages.findIndex(message => message.uid === uid) + 1;
    const flagText = flags => [...flags].join(' ');
    const selectedFolder = () => (session.folder ? folderOf(session.folder) : null);

    // ---- SEARCH ----
    function criteriaMatcher(items) {
      const tests = [];
      let at = 0;
      const next = () => items[at++];
      const value = () => textOf(next());
      const parseOne = () => {
        const item = next();
        if (Array.isArray(item)) { const subs = item.length ? matcherOf(item) : () => true; return subs; }
        const word = textOf(item).toUpperCase();
        switch (word) {
          case 'ALL': return () => true;
          case 'UNSEEN': return message => !message.flags.has('\\Seen');
          case 'SEEN': return message => message.flags.has('\\Seen');
          case 'FLAGGED': return message => message.flags.has('\\Flagged');
          case 'FROM': case 'TO': case 'CC': case 'SUBJECT': {
            const needle = value().toLowerCase();
            return message => decodeWords(splitMessage(message.raw).headers.get(word.toLowerCase()) || '').toLowerCase().includes(needle);
          }
          case 'TEXT': case 'BODY': {
            const needle = value().toLowerCase();
            return message => {
              const top = parsePart(message.raw, '');
              const flat = [];
              const walk = part => { if (part.children) part.children.forEach(walk); else flat.push(part); };
              walk(top);
              const texts = flat.filter(part => part.type.startsWith('text/')).map(part => (part.encoding === 'base64' ? Buffer.from(part.body, 'base64').toString('utf8') : part.body));
              const head = word === 'TEXT' ? decodeWords(splitMessage(message.raw).head) : '';
              return `${head}\n${texts.join('\n')}`.toLowerCase().includes(needle);
            };
          }
          case 'HEADER': { const name = value().toLowerCase(); const needle = value().toLowerCase(); return message => String(splitMessage(message.raw).headers.get(name) || '').toLowerCase().includes(needle); }
          case 'SINCE': case 'BEFORE': case 'ON': {
            const limit = new Date(`${value()} 00:00:00 +0000`).getTime();
            return message => { const time = new Date(message.date).getTime(); return word === 'SINCE' ? time >= limit : (word === 'BEFORE' ? time < limit : Math.floor(time / 864e5) === Math.floor(limit / 864e5)); };
          }
          case 'UID': { const set = value(); const folder = selectedFolder(); const wanted = expand(set, folder.messages.map(message => message.uid)); return message => wanted.has(message.uid); }
          case 'NOT': { const inner = parseOne(); return message => !inner(message); }
          case 'OR': { const a = parseOne(); const b = parseOne(); return message => a(message) || b(message); }
          case 'CHARSET': value(); return () => true;
          default: return () => true;
        }
      };
      while (at < items.length) tests.push(parseOne());
      return message => tests.every(test => test(message));
    }
    const matcherOf = items => criteriaMatcher(items);

    // ---- FETCH ----
    function fetchItems(args) {
      // args: [set, itemsTree]; items are atoms, and `BODY.PEEK [ section ] <partial>` comes as atom, '[' ... ']' pieces in a flat list.
      const raw = args[1];
      const list = Array.isArray(raw) ? raw : [raw];
      const items = [];
      for (let i = 0; i < list.length; i += 1) {
        const token = list[i];
        const name = textOf(token).toUpperCase();
        if (name.startsWith('BODY') && list[i + 1] && list[i + 1].t === '[') {
          let end = i + 2;
          const section = [];
          while (list[end] && list[end].t !== ']') { section.push(Array.isArray(list[end]) ? `(${list[end].map(textOf).join(' ')})` : textOf(list[end])); end += 1; }
          let partial = null;
          const after = list[end + 1];
          if (after && after.t === 'atom' && /^<\d+\.\d+>$/.test(after.v)) { const [start, length] = after.v.slice(1, -1).split('.').map(Number); partial = { start, length }; end += 1; }
          items.push({ kind: 'body', peek: name === 'BODY.PEEK', section: section.join(' ').replace(/\s+\(/g, ' ('), partial });
          i = end;
        } else items.push({ kind: name });
      }
      return items;
    }
    function sectionBytes(message, section) {
      const raw = message.raw;
      const { head, body } = splitMessage(raw);
      const upper = section.toUpperCase();
      if (section === '') return raw;
      if (upper === 'HEADER') return Buffer.from(`${head}${CRLF}${CRLF}`, 'latin1');
      if (upper === 'TEXT') return Buffer.from(body, 'latin1');
      const fields = /^HEADER\.FIELDS\s*\((.*)\)$/i.exec(section);
      if (fields) {
        const wanted = fields[1].split(/\s+/).map(name => name.toLowerCase());
        const lines = head.split(CRLF).filter(line => wanted.includes(line.split(':')[0].toLowerCase()));
        return Buffer.from(`${lines.join(CRLF)}${CRLF}${CRLF}`, 'latin1');
      }
      const top = parsePart(raw, '');
      const mime = /^([\d.]+)\.MIME$/i.exec(section);
      const wanted = mime ? mime[1] : section;
      const target = find(top, wanted) || (wanted === '1' && !top.children ? top : null); // part 1 of a message that is not multipart is its body
      if (!target) return Buffer.alloc(0);
      if (mime) return Buffer.from(`${target.head}${CRLF}${CRLF}`, 'latin1');
      return Buffer.from(target.body, 'latin1');
    }
    function fetchResponse(folder, message, items, byUid) {
      const parts = [];
      const literals = [];
      let seen = false;
      const wantsUid = byUid || items.some(item => item.kind === 'UID');
      if (wantsUid) parts.push(`UID ${message.uid}`);
      for (const item of items) {
        if (item.kind === 'FLAGS') parts.push(`FLAGS (${flagText(message.flags)})`);
        else if (item.kind === 'INTERNALDATE') parts.push(`INTERNALDATE "${new Date(message.date).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, (all, day, d, mon, y, time) => `${d.padStart(2, '0')}-${mon}-${y} ${time} +0000`)}"`);
        else if (item.kind === 'RFC822.SIZE') parts.push(`RFC822.SIZE ${message.raw.length}`);
        else if (item.kind === 'ENVELOPE') parts.push(`ENVELOPE ${envelopeOf(message.raw)}`);
        else if (item.kind === 'BODYSTRUCTURE') parts.push(`BODYSTRUCTURE ${structureOf(parsePart(message.raw, ''))}`);
        else if (item.kind === 'FAST' || item.kind === 'ALL' || item.kind === 'FULL') parts.push(`FLAGS (${flagText(message.flags)}) RFC822.SIZE ${message.raw.length}`);
        else if (item.kind === 'body') {
          let bytes = sectionBytes(message, item.section);
          if (item.partial) bytes = bytes.subarray(item.partial.start, item.partial.start + item.partial.length);
          if (!item.peek) { if (!message.flags.has('\\Seen') && !session.readOnly) { message.flags.add('\\Seen'); seen = true; } }
          const key = `BODY[${item.section}]${item.partial ? `<${item.partial.start}>` : ''}`;
          parts.push(`${key} {${bytes.length}}${CRLF}`);
          literals.push(bytes);
          parts.push(null);
        }
      }
      if (seen && !items.some(item => item.kind === 'FLAGS')) parts.push(`FLAGS (${flagText(message.flags)})`);
      // The pieces: strings are joined by spaces, a literal follows its `{n}` header directly.
      const chunks = [Buffer.from(`* ${seqOf(folder, message.uid)} FETCH (`)];
      let literalAt = 0;
      parts.forEach((piece, index) => {
        if (piece === null) { chunks.push(literals[literalAt]); literalAt += 1; return; }
        chunks.push(Buffer.from(`${index && parts[index - 1] !== null ? ' ' : (index && parts[index - 1] === null ? ' ' : '')}${piece}`));
      });
      chunks.push(Buffer.from(`)${CRLF}`));
      return Buffer.concat(chunks);
    }

    // ---- The commands ----
    function listLine(folder, name = folder.path) {
      const flags = ['\\HasNoChildren', ...(folder.specialUse ? [folder.specialUse] : [])];
      return `* LIST (${flags.join(' ')}) "${delimiter}" "${name}"${CRLF}`;
    }
    function patternRegex(pattern) { return new RegExp(`^${String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/%/g, `[^${delimiter}]*`)}$`); }

    function run(tag, name, args, upperArgs) {
      const done = (status, text) => send(`${tag} ${status} ${text}${CRLF}`);
      const needLogin = () => { if (!session.user) { done('NO', 'Login first'); return false; } return true; };
      const needFolder = () => { if (!selectedFolder()) { done('BAD', 'Select a mailbox first'); return false; } return true; };
      switch (name) {
        case 'CAPABILITY': send(`* CAPABILITY ${caps()}${CRLF}`); return done('OK', 'CAPABILITY completed');
        case 'NOOP': return done('OK', 'NOOP completed');
        case 'ID': {
          session.sentId = true;
          const pairs = (args[0] && Array.isArray(args[0]) ? args[0] : []).map(textOf);
          const info = {};
          for (let i = 0; i + 1 < pairs.length; i += 2) info[pairs[i]] = pairs[i + 1];
          ids.push(info);
          send(`* ID ("name" "fake-imap" "version" "1")${CRLF}`);
          return done('OK', 'ID completed');
        }
        case 'LOGIN': {
          const user = textOf(args[0]);
          const password = textOf(args[1]);
          const known = state.get(user);
          if (!known || known.password !== password) { logins.bad += 1; return done('NO', '[AUTHENTICATIONFAILED] Login fail. Please enter your authorization code'); }
          logins.good += 1;
          session.user = user;
          send(`* CAPABILITY ${caps()}${CRLF}`);
          return done('OK', '[CAPABILITY ' + caps() + '] LOGIN completed');
        }
        case 'LOGOUT': send(`* BYE logging out${CRLF}`); done('OK', 'LOGOUT completed'); return socket.end();
        case 'NAMESPACE': if (!needLogin()) return null; send(`* NAMESPACE (("" "${delimiter}")) NIL NIL${CRLF}`); return done('OK', 'NAMESPACE completed');
        case 'ENABLE': send(`* ENABLED${CRLF}`); return done('OK', 'ENABLE completed');
        case 'LIST': case 'LSUB': case 'XLIST': {
          if (!needLogin()) return null;
          const strings = args.filter(item => !Array.isArray(item));
          const pattern = textOf(strings[1]);
          const matcher = patternRegex(pattern || '*');
          for (const folder of account().folders.values()) if (name === 'LSUB' ? matcher.test(folder.path) : matcher.test(folder.path)) send(name === 'LSUB' ? `* LSUB () "${delimiter}" "${folder.path}"${CRLF}` : listLine(folder));
          return done('OK', `${name} completed`);
        }
        case 'STATUS': {
          if (!needLogin()) return null;
          const folder = folderOf(textOf(args[0]));
          if (!folder) return done('NO', '[NONEXISTENT] No such mailbox');
          const unseen = folder.messages.filter(message => !message.flags.has('\\Seen')).length;
          send(`* STATUS "${folder.path}" (MESSAGES ${folder.messages.length} UIDNEXT ${folder.uidNext} UIDVALIDITY ${folder.uidValidity} UNSEEN ${unseen} RECENT 0)${CRLF}`);
          return done('OK', 'STATUS completed');
        }
        case 'SELECT': case 'EXAMINE': {
          if (!needLogin()) return null;
          if (requireId && !session.sentId) return done('NO', 'SELECT Unsafe Login. Please contact kefu@188.com for help');
          const folder = folderOf(textOf(args[0]));
          if (!folder) return done('NO', '[NONEXISTENT] Mailbox does not exist');
          session.folder = folder.path;
          session.readOnly = name === 'EXAMINE';
          send(`* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)${CRLF}* ${folder.messages.length} EXISTS${CRLF}* 0 RECENT${CRLF}* OK [UIDVALIDITY ${folder.uidValidity}] UIDs valid${CRLF}* OK [UIDNEXT ${folder.uidNext}] Predicted next UID${CRLF}* OK [PERMANENTFLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft \\*)] Limited${CRLF}`);
          return done('OK', `[${session.readOnly ? 'READ-ONLY' : 'READ-WRITE'}] ${name} completed`);
        }
        case 'CLOSE': case 'UNSELECT': session.folder = null; return done('OK', `${name} completed`);
        case 'EXPUNGE': return done('OK', 'EXPUNGE completed');
        case 'UID': {
          if (!needLogin() || !needFolder()) return null;
          const sub = textOf(args[0]).toUpperCase();
          const rest = args.slice(1);
          const folder = selectedFolder();
          if (sub === 'SEARCH') {
            const matcher = matcherOf(rest);
            const found = folder.messages.filter(matcher).map(message => message.uid);
            send(`* SEARCH${found.length ? ` ${found.join(' ')}` : ''}${CRLF}`);
            return done('OK', 'SEARCH completed');
          }
          if (sub === 'FETCH') {
            const wanted = expand(textOf(rest[0]), folder.messages.map(message => message.uid));
            const items = fetchItems(rest);
            for (const message of folder.messages) if (wanted.has(message.uid)) send(fetchResponse(folder, message, items, true));
            return done('OK', 'FETCH completed');
          }
          if (sub === 'STORE') {
            if (session.readOnly) return done('NO', '[READ-ONLY] Mailbox is read-only');
            const wanted = expand(textOf(rest[0]), folder.messages.map(message => message.uid));
            const mode = textOf(rest[1]).toUpperCase();
            const silent = mode.endsWith('.SILENT');
            const flags = (Array.isArray(rest[2]) ? rest[2] : [rest[2]]).map(textOf);
            for (const message of folder.messages) {
              if (!wanted.has(message.uid)) continue;
              if (mode.startsWith('+FLAGS')) flags.forEach(flag => message.flags.add(flag));
              else if (mode.startsWith('-FLAGS')) flags.forEach(flag => message.flags.delete(flag));
              else { message.flags.clear(); flags.forEach(flag => message.flags.add(flag)); }
              if (!silent) send(`* ${seqOf(folder, message.uid)} FETCH (UID ${message.uid} FLAGS (${flagText(message.flags)}))${CRLF}`);
            }
            return done('OK', 'STORE completed');
          }
          if (sub === 'COPY' || sub === 'MOVE') {
            if (sub === 'MOVE' && session.readOnly) return done('NO', '[READ-ONLY] Mailbox is read-only');
            const target = folderOf(textOf(rest[1]));
            if (!target) return done('NO', '[TRYCREATE] No such mailbox');
            const wanted = expand(textOf(rest[0]), folder.messages.map(message => message.uid));
            const from = [];
            const to = [];
            for (const message of folder.messages.filter(item => wanted.has(item.uid))) {
              const uid = target.uidNext;
              target.uidNext += 1;
              target.messages.push({ uid, flags: new Set(message.flags), date: message.date, raw: message.raw });
              from.push(message.uid);
              to.push(uid);
            }
            const copyuid = `[COPYUID ${target.uidValidity} ${rangeText(from)} ${rangeText(to)}]`;
            if (sub === 'COPY') return done('OK', `${copyuid} COPY completed`);
            send(`* OK ${copyuid}${CRLF}`);
            for (const uid of from) {
              const seq = seqOf(folder, uid);
              folder.messages.splice(seq - 1, 1);
              send(`* ${seq} EXPUNGE${CRLF}`);
            }
            return done('OK', 'MOVE completed');
          }
          return done('BAD', `Unknown UID command ${sub}`);
        }
        default: return done('BAD', `Unknown command ${name}`);
      }
    }

    function line(text, literals) {
      const match = /^(\S+) (\S+)(?: (.*))?$/.exec(text);
      if (!match) return;
      const [, tag, word, rest = ''] = match;
      const name = word.toUpperCase();
      commands.push(`${name} ${rest.replace(/\{\d+\+?\}/g, '{}')}`.trim());
      if (hang && hang === name) return;
      const args = tree(tokenize(rest, literals));
      run(tag, name, args, rest);
    }

    // Reads a command: a line may end in {n} or {n+}, which announces n bytes of literal (a `+ ready` is sent for {n}); the command goes on after them.
    function pump() {
      for (;;) {
        if (session.need > 0) {
          if (session.buffer.length < session.need) return;
          session.literals.push(session.buffer.subarray(0, session.need));
          session.buffer = session.buffer.subarray(session.need);
          session.need = 0;
        }
        const at = session.buffer.indexOf(CRLF);
        if (at === -1) return;
        const segment = session.buffer.subarray(0, at).toString('utf8');
        session.text += segment;
        session.buffer = session.buffer.subarray(at + 2);
        const more = /\{(\d+)(\+?)\}$/.exec(segment);
        if (more) {
          session.need = Number(more[1]);
          if (!more[2]) send(`+ ready${CRLF}`);
          continue;
        }
        const text = session.text;
        const literals = session.literals;
        session.text = '';
        session.literals = [];
        line(text, literals);
      }
    }
    socket.on('data', chunk => { session.buffer = Buffer.concat([session.buffer, chunk]); pump(); });
  }

  const server = net.createServer(handle);
  return {
    commands, ids, logins,
    listen() { return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port }))); },
    close() { for (const socket of sockets) socket.destroy(); return new Promise(resolve => server.close(resolve)); },
    folder: (user, pathName) => state.get(user).folders.get(pathName),
    flagsOf: (user, pathName, uid) => { const message = state.get(user).folders.get(pathName).messages.find(item => item.uid === uid); return message ? [...message.flags] : null; },
    messagesOf: (user, pathName) => state.get(user).folders.get(pathName).messages.map(message => ({ uid: message.uid, flags: [...message.flags] })),
    add(user, pathName, raw, { flags = [], date } = {}) {
      const folder = state.get(user).folders.get(pathName);
      const uid = folder.uidNext;
      folder.uidNext += 1;
      folder.messages.push({ uid, flags: new Set(flags), date: date || 'Mon, 07 Dec 2026 09:00:00 +0000', raw: Buffer.from(raw, 'utf8') });
      return uid;
    },
    setPassword(user, password) { state.get(user).password = password; },
    openSockets: () => sockets.size,
  };
}

module.exports = { createFakeImap, buildMessage };
