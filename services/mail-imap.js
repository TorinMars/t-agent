'use strict';
// IMAP for the mail reader ("The IMAP layer" in docs/design/mail.md): one connection per account at a time, opened when a call needs it and closed after a
// short idle time, and the operations of the reader on it: folders, a page of messages, search, one message, an attachment as a stream, mark read or unread,
// archive and move back. It reads only: a message is fetched with BODY.PEEK (imapflow's way) from a folder opened read-only, so reading never sets \Seen;
// only `setSeen`, `archive` and `move` open a folder for writing. Nothing deletes or sends. The password is read from the account object for the
// login and goes nowhere else: errors are mapped to codes with fixed messages, and the text a server sends is cut and has the password taken out.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const presets = require('../lib/mail-presets');
const ids = require('../lib/mail-ids');
const parse = require('../lib/mail-parse');
const html = require('../lib/mail-html');

const LIMITS = Object.freeze({
  textBytes: 5 * 1024 * 1024, // the source of one message read for its text
  attachmentBytes: 25 * 1024 * 1024, // one attachment streamed
  inlineImageBytes: 1024 * 1024, // one inline image put into the HTML as a data URL
  inlineImagesTotal: 4 * 1024 * 1024,
  pageDefault: 30,
  pageMax: 100,
  markMax: 500, // one "Mark all as read"
  snippetBytes: 1200,
  snippetHtmlBytes: 32 * 1024, // a second look at an HTML part whose start held no text (style code)
  callMs: 20 * 1000, // one call of the reader on the server
  streamMs: 10 * 60 * 1000, // an attachment stream
  idleMs: 30 * 1000, // a connection with nothing to do is closed after this
  connectMs: 10 * 1000,
});

class MailError extends Error {
  constructor(statusCode, code, message, extra = {}) { super(message); this.name = 'MailError'; this.statusCode = statusCode; this.code = code; this.extra = extra; }
}
const KINDS = { '\\Inbox': 'inbox', '\\Archive': 'archive', '\\All': 'all', '\\Sent': 'sent', '\\Drafts': 'drafts', '\\Junk': 'junk', '\\Trash': 'trash', '\\Flagged': 'flagged' };

// What a server said, short and without the password.
function serverText(error, account) {
  let text = String((error && (error.responseText || error.message)) || '').replace(/[\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, 200);
  if (account && account.password && account.password.length > 3) text = text.split(account.password).join('***');
  return text;
}

// An imapflow or socket error -> MailError. The message names the cause in words; `hint` is the preset's help for a refused login. The status of a refused
// login is 424 (the mail server failed, not this one): a 401 would sign the page out.
function mapError(error, account, { folder = null } = {}) {
  if (error instanceof MailError) return error;
  const code = error && error.code;
  if (error && error.authenticationFailed) {
    const hint = (() => { try { return presets.connectionOf(account).hint; } catch { return ''; } })();
    return new MailError(424, 'MAIL_AUTH_FAILED', `The mailbox refused the login. ${hint}`.trim(), { server: serverText(error, account) });
  }
  if (error && error.mailboxMissing) return new MailError(404, 'MAIL_NOT_FOUND', folder ? `The folder "${folder}" does not exist in this mailbox` : 'The folder does not exist in this mailbox');
  if (code === 'MAIL_TIMEOUT') return new MailError(504, 'MAIL_UNREACHABLE', 'The mail server did not answer in time');
  if (error && /Unsafe Login|SELECT.*not allowed/i.test(String(error.responseText || ''))) return new MailError(424, 'MAIL_REFUSED', `The mail server refused to open the folder: ${serverText(error, account)}`);
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'ETIMEOUT', 'NoConnection', 'EConnectionClosed', 'ClosedAfterConnectText', 'ClosedAfterConnectTLS', 'StateLogout', 'EPIPE', 'UPGRADE_TIMEOUT'].includes(code) || /certificate|TLS|SSL|socket/i.test(String(error && error.message))) {
    return new MailError(502, 'MAIL_UNREACHABLE', error && error.tlsFailed ? 'The mail server\'s certificate could not be verified' : `The mail server could not be reached (${code || 'connection failed'})`);
  }
  if (code === 'LockTimeout') return new MailError(504, 'MAIL_UNREACHABLE', 'The mailbox is busy; try again in a moment');
  return new MailError(502, 'MAIL_SERVER_ERROR', `The mail server answered with an error${serverText(error, account) ? `: ${serverText(error, account)}` : ''}`);
}

const dateOf = (...values) => { for (const value of values) { const date = value instanceof Date ? value : (value ? new Date(value) : null); if (date && !Number.isNaN(date.getTime())) return date.toISOString(); } return null; };

function createMailImap({ createClient = options => new ImapFlow(options), limits = {}, log = () => {}, timers = { setTimeout, clearTimeout } } = {}) {
  const lim = { ...LIMITS, ...limits };
  const slots = new Map(); // account id -> { client, signature, idle, queue }

  const slotOf = id => { let slot = slots.get(id); if (!slot) { slot = { client: null, signature: '', idle: null, queue: Promise.resolve() }; slots.set(id, slot); } return slot; };
  const quiet = client => { try { client.close(); } catch { /* already closed */ } };
  const signatureOf = (account, connection) => JSON.stringify([connection.host, connection.port, connection.security, connection.username, account.password]);

  function open(account) {
    const connection = presets.connectionOf(account);
    const client = createClient({
      host: connection.host, port: connection.port, secure: connection.security === 'ssl', doSTARTTLS: connection.security === 'starttls',
      auth: { user: connection.username, pass: account.password }, logger: false, clientInfo: presets.CLIENT_INFO,
      connectionTimeout: lim.connectMs, greetingTimeout: lim.connectMs, socketTimeout: Math.max(lim.callMs * 3, 60 * 1000), disableAutoIdle: true,
      tls: { servername: connection.host, rejectUnauthorized: true },
    });
    client.on('error', () => { /* a socket error while idle: the next call opens a new connection */ });
    return { client, connection };
  }

  // Runs fn(client) on the account's connection: calls of one account go one after another, the connection is reused for `idleMs`, a call is cut at `callMs`.
  function withClient(account, fn, { ms = lim.callMs, folder = null } = {}) {
    const slot = slotOf(account.id);
    const job = slot.queue.then(() => execute(slot, account, fn, ms, folder), () => execute(slot, account, fn, ms, folder));
    slot.queue = job.catch(() => {});
    return job;
  }
  async function execute(slot, account, fn, ms, folder) {
    if (slot.idle) { timers.clearTimeout(slot.idle); slot.idle = null; }
    let timer = null;
    const deadline = new Promise((resolve, reject) => { timer = timers.setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'MAIL_TIMEOUT' })), ms); });
    deadline.catch(() => {});
    try {
      const connection = presets.connectionOf(account);
      const signature = signatureOf(account, connection);
      if (slot.client && (slot.signature !== signature || slot.client.usable === false)) { quiet(slot.client); slot.client = null; }
      if (!slot.client) {
        const opened = open(account);
        slot.client = opened.client;
        slot.signature = signature;
        await Promise.race([opened.client.connect(), deadline]);
      }
      return await Promise.race([fn(slot.client, connection), deadline]);
    } catch (error) {
      if (slot.client) { quiet(slot.client); slot.client = null; }
      throw mapError(error, account, { folder });
    } finally {
      timers.clearTimeout(timer);
      if (slot.client) { slot.idle = timers.setTimeout(() => { if (slot.client) { const client = slot.client; slot.client = null; client.logout().catch(() => quiet(client)); } slot.idle = null; }, lim.idleMs); if (slot.idle.unref) slot.idle.unref(); }
    }
  }

  // A connection that is not kept (the test of a new account): connect, list, open the inbox, close.
  async function test(account) {
    let opened;
    let timer = null;
    const deadline = new Promise((resolve, reject) => { timer = timers.setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'MAIL_TIMEOUT' })), lim.callMs); });
    deadline.catch(() => {});
    try {
      opened = open(account);
      const work = (async () => {
        await opened.client.connect();
        const list = await opened.client.list();
        const inbox = list.find(entry => entry.specialUse === '\\Inbox' || entry.path.toUpperCase() === 'INBOX');
        const lock = await opened.client.getMailboxLock(inbox ? inbox.path : 'INBOX', { readOnly: true });
        let exists = 0;
        try { exists = opened.client.mailbox ? Number(opened.client.mailbox.exists) || 0 : 0; } finally { lock.release(); }
        await opened.client.logout().catch(() => {});
        return { folders: list.length, messages: exists };
      })();
      return await Promise.race([work, deadline]);
    } catch (error) {
      throw mapError(error, account);
    } finally {
      timers.clearTimeout(timer);
      if (opened) quiet(opened.client);
    }
  }

  function dropAccount(id) {
    const slot = slots.get(id);
    if (!slot) return;
    if (slot.idle) timers.clearTimeout(slot.idle);
    if (slot.client) quiet(slot.client);
    slots.delete(id);
  }
  function closeAll() { for (const id of [...slots.keys()]) dropAccount(id); }

  // ---- Opening a folder for an id ----
  async function lockFolder(client, folder, { readOnly = true } = {}) {
    try { return await client.getMailboxLock(folder, { readOnly }); } catch (error) { throw mapError(error, null, { folder }); }
  }
  const validityOf = client => String((client.mailbox && client.mailbox.uidValidity) || '');
  function checkValidity(client, parsed) {
    if (validityOf(client) !== String(parsed.uidValidity)) throw new MailError(409, 'MAIL_STALE_ID', 'This message id is out of date: the folder was rebuilt on the server. List the folder again.');
  }
  const parsedOf = id => { const parsed = ids.parseId(id); if (!parsed) throw new MailError(400, 'MAIL_INVALID_ID', 'This is not a message id: take it from a list'); return parsed; };
  const exists = async (client, uid) => Boolean(await client.fetchOne(String(uid), { uid: true }, { uid: true }));
  const notFound = () => new MailError(404, 'MAIL_NOT_FOUND', 'The message was not found: it may have been moved or deleted');

  function summaryOf(account, folder, uidValidity, message, snippet) {
    const envelope = message.envelope || {};
    const from = parse.addressesOf(envelope.from)[0] || { name: '', address: '' };
    const attachments = parse.attachmentsOf(message.bodyStructure).filter(item => !item.inline);
    return {
      id: ids.makeId({ account: account.id, folder, uidValidity, uid: message.uid }), account: account.id, folder, uid: message.uid,
      from, to: parse.addressesOf(envelope.to), subject: String(envelope.subject || ''), date: dateOf(envelope.date, message.internalDate),
      unread: !(message.flags && message.flags.has('\\Seen')), flagged: Boolean(message.flags && message.flags.has('\\Flagged')), size: Number(message.size) || 0,
      hasAttachments: attachments.length > 0, snippet: snippet || '',
    };
  }

  // ---- Folders ----
  async function folders(account) {
    return withClient(account, async client => {
      const list = await client.list();
      const out = list.filter(entry => !entry.flags.has('\\Noselect') && !entry.flags.has('\\NonExistent')).map(entry => ({
        path: entry.path, name: entry.name, delimiter: entry.delimiter, kind: KINDS[entry.specialUse] || (entry.path.toUpperCase() === 'INBOX' ? 'inbox' : 'folder'),
      }));
      const inbox = out.find(entry => entry.kind === 'inbox');
      if (inbox) { try { const status = await client.status(inbox.path, { messages: true, unseen: true }); if (status) { inbox.messages = Number(status.messages) || 0; inbox.unseen = Number(status.unseen) || 0; } } catch { /* the counts are a convenience */ } }
      const order = ['inbox', 'flagged', 'drafts', 'sent', 'archive', 'all', 'junk', 'trash', 'folder'];
      return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.path.localeCompare(b.path));
    });
  }

  // ---- A page of messages (list and search) ----
  // query: { unread?, text?, from?, to?, subject?, since?, before? } (dates as YYYY-MM-DD). -> imapflow search object, or null for all.
  function searchOf(query) {
    const q = query || {};
    const out = {};
    if (q.unread) out.seen = false;
    for (const key of ['text', 'from', 'to', 'subject']) if (typeof q[key] === 'string' && q[key].trim()) out[key] = q[key].trim();
    for (const key of ['since', 'before']) {
      if (q[key] === undefined || q[key] === null || q[key] === '') continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(q[key]))) throw new MailError(400, 'MAIL_INVALID', `${key} must be a date like 2026-12-01`);
      out[key] = new Date(`${q[key]}T00:00:00Z`);
    }
    return Object.keys(out).length ? out : { all: true };
  }

  // How many messages of the open folder are unread. `found`: the answer of the list's own search when it asked for the unread ones only.
  async function unreadIn(client, query, found) {
    if (query && query.unread && Object.keys(query).length === 1) return found.length;
    try { const unseen = await client.search({ seen: false }, { uid: true }); return Array.isArray(unseen) ? unseen.length : undefined; } catch { return undefined; }
  }

  async function messages(account, { folder = 'INBOX', limit = lim.pageDefault, beforeUid = 0, query = null } = {}) {
    const size = Math.min(Math.max(Number(limit) || lim.pageDefault, 1), lim.pageMax);
    return withClient(account, async client => {
      const lock = await lockFolder(client, folder, { readOnly: true });
      try {
        const uidValidity = validityOf(client);
        const found = await client.search(searchOf(query), { uid: true });
        // The count of the whole folder, once per list: only with its first page.
        const unread = beforeUid ? undefined : await unreadIn(client, query, Array.isArray(found) ? found : []);
        const all = (Array.isArray(found) ? found : []).filter(uid => !beforeUid || uid < beforeUid).sort((a, b) => b - a);
        const page = all.slice(0, size);
        const rows = page.length ? await client.fetchAll(page.join(','), { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true }, { uid: true }) : [];
        const byUid = new Map(rows.map(row => [row.uid, row]));
        const snippets = await snippetsFor(client, rows);
        const items = page.map(uid => byUid.get(uid)).filter(Boolean).map(row => summaryOf(account, folder, uidValidity, row, snippets.get(row.uid)));
        items.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || b.uid - a.uid);
        return { folder, uidValidity, messages: items, nextBeforeUid: all.length > size ? page[page.length - 1] : 0, total: all.length, unread };
      } finally { lock.release(); }
    }, { folder });
  }

  // The start of each message's text, one fetch per distinct part number. A failure leaves the snippets empty: they are a convenience.
  async function snippetsFor(client, rows) {
    const groups = new Map();
    for (const row of rows) {
      const node = parse.textPartOf(row.bodyStructure);
      if (node) groupOf(groups, parse.partOf(node)).push({ uid: row.uid, node });
    }
    const out = new Map();
    await readSnippets(client, groups, lim.snippetBytes, out);
    // An HTML part may start with kilobytes of style code: those whose start had no text are read again, further.
    const again = new Map();
    for (const [key, members] of groups) {
      for (const member of members) if (!out.get(member.uid) && String(member.node.type || '').toLowerCase() === 'text/html') groupOf(again, key).push(member);
    }
    await readSnippets(client, again, lim.snippetHtmlBytes, out);
    return out;
  }
  const groupOf = (groups, key) => { if (!groups.has(key)) groups.set(key, []); return groups.get(key); };
  async function readSnippets(client, groups, maxLength, out) {
    for (const [key, members] of groups) {
      try {
        const nodes = new Map(members.map(member => [member.uid, member.node]));
        const fetched = await client.fetchAll(members.map(member => member.uid).join(','), { uid: true, bodyParts: [{ key, start: 0, maxLength }] }, { uid: true });
        for (const row of fetched) {
          const body = row.bodyParts && (row.bodyParts.get(key) || row.bodyParts.get(key.toLowerCase()));
          if (body) out.set(row.uid, parse.snippetOf(nodes.get(row.uid), body));
        }
      } catch { /* no snippets */ }
    }
  }

  // ---- One message ----
  async function message(account, id) {
    const parsed = parsedOf(id);
    return withClient(account, async client => {
      const lock = await lockFolder(client, parsed.folder, { readOnly: true });
      try {
        checkValidity(client, parsed);
        const row = await client.fetchOne(String(parsed.uid), { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true, source: { start: 0, maxLength: lim.textBytes } }, { uid: true });
        if (!row) throw notFound();
        const summary = summaryOf(account, parsed.folder, parsed.uidValidity, row, '');
        const truncated = Number(row.size) > lim.textBytes;
        let mail = null;
        try { mail = await simpleParser(row.source, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true }); } catch { mail = null; }
        const attachments = parse.attachmentsOf(row.bodyStructure);
        const cids = {};
        let used = 0;
        if (mail && Array.isArray(mail.attachments)) {
          for (const item of mail.attachments) {
            const cid = item.cid ? String(item.cid).replace(/^<|>$/g, '') : '';
            if (!cid || !/^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(item.contentType || '') || !item.content || item.content.length > lim.inlineImageBytes || used + item.content.length > lim.inlineImagesTotal) continue;
            used += item.content.length;
            cids[cid] = `data:${item.contentType};base64,${item.content.toString('base64')}`;
          }
        }
        const cleaned = mail && mail.html ? html.sanitize(mail.html, { cids }) : null;
        const text = mail ? String(mail.text || '').replace(/\r\n/g, '\n') : '';
        const envelope = row.envelope || {};
        return {
          ...summary, snippet: parse.snippetOf({ type: 'text/plain', encoding: '7bit' }, Buffer.from(text.slice(0, 600), 'utf8')),
          cc: parse.addressesOf(envelope.cc), replyTo: parse.addressesOf(envelope.replyTo), messageId: String(envelope.messageId || ''),
          text, html: cleaned ? cleaned.html : null, remoteImages: cleaned ? cleaned.remoteImages : 0,
          attachments: attachments.map(({ part, ...rest }) => rest), truncated, parseFailed: !mail,
        };
      } finally { lock.release(); }
    }, { folder: parsed.folder });
  }

  // ---- One attachment ----
  // `sink({ filename, contentType, size, stream })` must read the stream to its end; the folder stays locked until it returns.
  async function attachment(account, id, selector, sink) {
    const parsed = parsedOf(id);
    return withClient(account, async client => {
      const lock = await lockFolder(client, parsed.folder, { readOnly: true });
      try {
        checkValidity(client, parsed);
        const row = await client.fetchOne(String(parsed.uid), { uid: true, bodyStructure: true }, { uid: true });
        if (!row) throw notFound();
        const list = parse.attachmentsOf(row.bodyStructure);
        const wanted = String(selector == null ? '' : selector).trim();
        const found = list.find(item => item.filename === wanted) || list.find(item => item.filename.toLowerCase() === wanted.toLowerCase()) || (/^[1-9]\d{0,3}$/.test(wanted) ? list.find(item => item.index === Number(wanted)) : null);
        if (!found) throw new MailError(404, 'MAIL_NOT_FOUND', `This message has no attachment "${wanted}" (it has ${list.length})`);
        if (found.size > lim.attachmentBytes) throw new MailError(413, 'MAIL_ATTACHMENT_TOO_LARGE', `The attachment is larger than ${Math.round(lim.attachmentBytes / 1024 / 1024)} MB`);
        const download = await client.download(String(parsed.uid), found.part, { uid: true, maxBytes: lim.attachmentBytes + 1, binary: false });
        if (!download || !download.content) throw notFound();
        return await sink({ filename: found.filename, contentType: found.contentType, size: found.size, stream: download.content });
      } finally { lock.release(); }
    }, { folder: parsed.folder, ms: lim.streamMs });
  }

  // ---- Changing flags and folders ----
  async function setSeen(account, id, seen) {
    const parsed = parsedOf(id);
    return withClient(account, async client => {
      const lock = await lockFolder(client, parsed.folder, { readOnly: false });
      try {
        checkValidity(client, parsed);
        if (!(await exists(client, parsed.uid))) throw notFound();
        if (seen) await client.messageFlagsAdd(String(parsed.uid), ['\\Seen'], { uid: true });
        else await client.messageFlagsRemove(String(parsed.uid), ['\\Seen'], { uid: true });
        return { id, unread: !seen };
      } finally { lock.release(); }
    }, { folder: parsed.folder });
  }

  // "Mark all as read": the unread messages of a folder that match the search, the newest `max` of them. -> { ids (those changed), total (all that matched) }
  async function markAllRead(account, { folder = 'INBOX', query = null, max = lim.markMax } = {}) {
    return withClient(account, async client => {
      const lock = await lockFolder(client, folder, { readOnly: false });
      try {
        const uidValidity = validityOf(client);
        const found = await client.search(searchOf({ ...(query || {}), unread: true }), { uid: true });
        const all = (Array.isArray(found) ? found : []).sort((a, b) => b - a);
        const uids = all.slice(0, Math.max(0, max));
        if (uids.length) await client.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true });
        return { ids: uids.map(uid => ids.makeId({ account: account.id, folder, uidValidity, uid })), total: all.length };
      } finally { lock.release(); }
    }, { folder });
  }

  // Several messages of one folder marked at once (the Undo of "Mark all as read"). -> { ids } those that are still there.
  async function setSeenMany(account, list, seen) {
    const parsed = list.map(parsedOf);
    const { folder } = parsed[0];
    return withClient(account, async client => {
      const lock = await lockFolder(client, folder, { readOnly: false });
      try {
        parsed.forEach(item => checkValidity(client, item));
        const found = await client.search({ uid: parsed.map(item => item.uid).join(',') }, { uid: true });
        const there = new Set(Array.isArray(found) ? found : []);
        const changed = parsed.map((item, index) => ({ uid: item.uid, id: list[index] })).filter(item => there.has(item.uid));
        if (changed.length) {
          const set = changed.map(item => item.uid).join(',');
          if (seen) await client.messageFlagsAdd(set, ['\\Seen'], { uid: true });
          else await client.messageFlagsRemove(set, ['\\Seen'], { uid: true });
        }
        return { ids: changed.map(item => item.id) };
      } finally { lock.release(); }
    }, { folder });
  }

  // The folder a message is archived to: the \Archive folder; Gmail (X-GM-EXT-1, or the preset): All Mail, and the message leaves the inbox.
  function archiveFolderOf(list, client, connection) {
    const flagged = list.find(entry => entry.specialUse === '\\Archive');
    if (flagged) return flagged.path;
    if (connection.archive === 'all' || (client.capabilities && client.capabilities.has('X-GM-EXT-1'))) { const all = list.find(entry => entry.specialUse === '\\All'); if (all) return all.path; }
    return null;
  }

  async function moveTo(client, account, parsed, destination, summaryOfMove) {
    const result = await client.messageMove(String(parsed.uid), destination, { uid: true });
    if (!result) throw new MailError(502, 'MAIL_SERVER_ERROR', 'The mail server did not move the message');
    let uid = result.uidMap && result.uidMap.get(parsed.uid);
    let uidValidity = result.uidValidity ? String(result.uidValidity) : '';
    if (!uid && summaryOfMove && summaryOfMove.messageId) {
      // A server without UIDPLUS: find the moved message in its new folder by its Message-ID.
      const lock = await lockFolder(client, destination, { readOnly: true });
      try {
        const found = await client.search({ header: { 'message-id': summaryOfMove.messageId } }, { uid: true });
        if (Array.isArray(found) && found.length) { uid = Math.max(...found); uidValidity = validityOf(client); }
      } finally { lock.release(); }
    }
    return { id: uid ? ids.makeId({ account: account.id, folder: destination, uidValidity: uidValidity || '0', uid }) : null, folder: destination, from: parsed.folder };
  }

  async function archive(account, id) {
    const parsed = parsedOf(id);
    return withClient(account, async (client, connection) => {
      const list = await client.list();
      const target = archiveFolderOf(list, client, connection);
      if (!target) throw new MailError(409, 'MAIL_NO_ARCHIVE', 'This mailbox has no archive folder, and T-Agent does not create folders. Create one in your mail program (named Archive) or turn on archiving in the mail settings of your provider.');
      if (target === parsed.folder) throw new MailError(409, 'MAIL_ALREADY_ARCHIVED', 'The message is in the archive already');
      const lock = await lockFolder(client, parsed.folder, { readOnly: false });
      let info;
      try {
        checkValidity(client, parsed);
        const row = await client.fetchOne(String(parsed.uid), { uid: true, envelope: true }, { uid: true });
        if (!row) throw notFound();
        info = { messageId: row.envelope && row.envelope.messageId };
        const moved = await moveTo(client, account, parsed, target, info);
        return { ...moved, archived: true };
      } finally { lock.release(); }
    }, { folder: parsed.folder });
  }

  // The undo of an archive: the message goes to another folder (the inbox by default), never to the trash or the junk folder.
  async function move(account, id, destination = 'INBOX') {
    const parsed = parsedOf(id);
    return withClient(account, async client => {
      const list = await client.list();
      const target = list.find(entry => entry.path === destination);
      if (!target) throw new MailError(404, 'MAIL_NOT_FOUND', `The folder "${destination}" does not exist in this mailbox`);
      if (['\\Trash', '\\Junk'].includes(target.specialUse)) throw new MailError(400, 'MAIL_INVALID', 'T-Agent does not move messages to the trash or the junk folder');
      if (target.path === parsed.folder) throw new MailError(409, 'MAIL_INVALID', 'The message is in that folder already');
      const lock = await lockFolder(client, parsed.folder, { readOnly: false });
      try {
        checkValidity(client, parsed);
        const row = await client.fetchOne(String(parsed.uid), { uid: true, envelope: true }, { uid: true });
        if (!row) throw notFound();
        return { ...(await moveTo(client, account, parsed, target.path, { messageId: row.envelope && row.envelope.messageId })), archived: false };
      } finally { lock.release(); }
    }, { folder: parsed.folder });
  }

  return { folders, messages, message, attachment, setSeen, setSeenMany, markAllRead, archive, move, test, dropAccount, closeAll, limits: lim, openConnections: () => [...slots.values()].filter(slot => slot.client).length };
}

module.exports = { createMailImap, MailError, LIMITS, mapError };
