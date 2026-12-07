// The output log of a T-Attention script run ("Run records" in docs/design/attention-schedule-runs.md). Pure: routes/terminal.js runScript pushes the
// terminal's output between the wrapper's start and exit markers into a collector, and gives the result to the run record when the run ends.
//
// - Terminal control is removed: OSC (the wrapper's own markers included, also one cut in two across chunks), CSI, DCS / SOS / PM / APC strings,
//   two-character escapes and the other control characters except tab and line feed. CRLF becomes LF; a lone CR goes back to the start of its line
//   and what follows writes over it (a progress bar keeps its last state), a backspace goes one character back, as a terminal would show it.
// - Secrets are masked line by line (redactLine): the credentials of a URL, a bearer token, a JWT, a known provider key or T-Attention token, the
//   value after a secret-named key (token=, password:, api_key=, ...), and the lines of a PEM private key. The same idea as lib/browser-redact.js,
//   whose rules work on JSON keys and headers; a log is plain text.
// - At most MAX_BYTES (256 KB of UTF-8) are kept: the first HEAD_BYTES (64 KB) and the last bytes (the rest), with the line
//   "… N bytes omitted …" between them. `bytes` is the size of the whole cleaned output, also of the part that was left out.
const MAX_BYTES = 256 * 1024;
const HEAD_BYTES = 64 * 1024;
// A pending escape longer than this is not one (an OSC without its end): it is dropped as text without the escape.
const PENDING_MAX = 4096;
// A line without a line feed is kept whole up to this size, then written as it is.
const LINE_MAX = 16 * 1024;

const SECRET_KEY = /\b([A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|cookie|credential)s?)(["']?\s*[=:]\s*["']?)([^\s"'&;,]+)/gi;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi;
const BEARER = /\b((?:bearer|basic)\s+)[A-Za-z0-9\-._~+/]+=*/gi;
const JWT = /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]+/g;
const PROVIDER_KEY = /\b(?:sk|pk|rk)-(?:live-|test-|proj-|ant-)?[A-Za-z0-9_-]{16,}|\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bglpat-[A-Za-z0-9_-]{16,}|\bxox[baprs]-[A-Za-z0-9-]{10,}|\bnpm_[A-Za-z0-9]{20,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}|\bya29\.[0-9A-Za-z_-]{20,}|\btatt_[A-Za-z0-9_-]{20,}|\btsg_[A-Za-z0-9_-]{20,}/g;
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
const MASK = '[redacted]';

// One line of text with its secrets masked. A key=value whose value is already masked stays as it is.
function redactLine(line) {
  return String(line)
    .replace(URL_CREDENTIALS, `$1${MASK}@`)
    .replace(BEARER, `$1${MASK}`)
    .replace(JWT, MASK)
    .replace(PROVIDER_KEY, MASK)
    .replace(SECRET_KEY, (all, key, sep, value) => (value === MASK || /^(?:bearer|basic)$/i.test(value) ? all : `${key}${sep}${MASK}`));
}

// Splits raw terminal output into what is complete and what may still continue (an escape cut at the end of a chunk, a CR that may be a CRLF).
// Returns { text (escapes removed; CR, LF, BS and TAB kept), rest }.
function stripControls(raw, final = false) {
  let out = '';
  let index = 0;
  const length = raw.length;
  while (index < length) {
    const code = raw.charCodeAt(index);
    if (code === 0x1b) {
      const next = raw[index + 1];
      if (next === undefined) { if (final) { index += 1; continue; } break; }
      if (next === ']' || next === 'P' || next === 'X' || next === '^' || next === '_') {
        // A string: OSC ends at BEL or ST (ESC \); the others at ST.
        let end = -1;
        let stop = index + 2;
        for (; stop < length; stop += 1) {
          const ch = raw.charCodeAt(stop);
          if (ch === 0x07 && next === ']') { end = stop + 1; break; }
          if (ch === 0x1b && raw[stop + 1] === '\\') { end = stop + 2; break; }
          if (ch === 0x1b && stop + 1 < length) { end = stop; break; } // a new escape: the string was cut off
        }
        if (end < 0) {
          if (!final && length - index <= PENDING_MAX) break;
          index = length; // never ended: dropped
          continue;
        }
        index = end;
        continue;
      }
      if (next === '[') {
        let stop = index + 2;
        while (stop < length && /[0-?]/.test(raw[stop])) stop += 1;
        while (stop < length && /[ -/]/.test(raw[stop])) stop += 1;
        if (stop >= length) { if (!final && length - index <= PENDING_MAX) break; index = length; continue; }
        index = /[@-~]/.test(raw[stop]) ? stop + 1 : stop;
        continue;
      }
      if (/[ -/]/.test(next)) {
        // ESC ( B and the like: intermediates, then one final character.
        let stop = index + 1;
        while (stop < length && /[ -/]/.test(raw[stop])) stop += 1;
        if (stop >= length) { if (!final) break; index = length; continue; }
        index = stop + 1;
        continue;
      }
      index += 2; // ESC 7, ESC =, ESC M ...
      continue;
    }
    if (code === 0x0d && index === length - 1 && !final) break; // may be the CR of a CRLF
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x08) { out += raw[index]; index += 1; continue; }
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code < 0xa0)) { index += 1; continue; }
    out += raw[index];
    index += 1;
  }
  return { text: out, rest: raw.slice(index) };
}

// The first `bytes` of a buffer cut back to a whole UTF-8 character, and the last ones cut forward to one.
const headCut = (buffer, bytes) => { let end = Math.min(bytes, buffer.length); while (end > 0 && end < buffer.length && (buffer[end] & 0xc0) === 0x80) end -= 1; return end; };
const tailCut = (buffer, bytes) => { let start = Math.max(0, buffer.length - bytes); while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1; return start; };

// createRunLog() -> { push(chunk), finish() -> { log, truncated, bytes } }. finish may be called once; push after it does nothing.
function createRunLog({ maxBytes = MAX_BYTES, headBytes = HEAD_BYTES } = {}) {
  const tailBytes = Math.max(0, maxBytes - headBytes);
  let pending = '';
  let line = '';
  let column = 0;
  let inKey = false;
  const head = [];
  let headSize = 0;
  let headFull = false;
  let tail = [];
  let tailSize = 0;
  let total = 0;
  let dropped = false;
  let done = false;

  function keep(text) {
    if (!text) return;
    let buffer = Buffer.from(text, 'utf8');
    total += buffer.length;
    if (!headFull) {
      const room = headBytes - headSize;
      if (buffer.length <= room) { head.push(buffer); headSize += buffer.length; headFull = headSize >= headBytes; return; }
      const cut = headCut(buffer, room);
      head.push(buffer.subarray(0, cut));
      headSize += cut;
      buffer = buffer.subarray(cut);
      headFull = true; // full once the next character does not fit
    }
    tail.push(buffer);
    tailSize += buffer.length;
    if (tailSize > tailBytes * 2 + 65536) trim();
  }
  function trim() {
    if (tailSize <= tailBytes) return;
    const all = Buffer.concat(tail);
    const start = tailCut(all, tailBytes);
    dropped = true;
    tail = [all.subarray(start)];
    tailSize = tail[0].length;
  }
  // A whole line (with its line feed, when it has one), masked and kept.
  function commit(text, newline) {
    let clean = text;
    if (inKey || PEM_BEGIN.test(clean)) {
      if (PEM_END.test(clean)) inKey = false; else inKey = true;
      clean = MASK;
    } else {
      clean = redactLine(clean);
    }
    keep(newline ? `${clean}\n` : clean);
  }
  // As a terminal shows it: CR goes back to the start of the line and what follows writes over it (a progress bar keeps its last state, CR CR LF
  // keeps the line), BS goes one character back.
  function feed(text) {
    for (let index = 0; index < text.length; index += 1) {
      const ch = text[index];
      if (ch === '\n') { commit(line, true); line = ''; column = 0; continue; }
      if (ch === '\r') { column = 0; continue; }
      if (ch === '\b') { column = Math.max(0, column - 1); continue; }
      if (column >= line.length) line += ch;
      else line = line.slice(0, column) + ch + line.slice(column + 1);
      column += 1;
      if (line.length >= LINE_MAX) { commit(line, false); line = ''; column = 0; }
    }
  }

  function push(chunk) {
    if (done || chunk === undefined || chunk === null) return;
    const { text, rest } = stripControls(pending + String(chunk));
    pending = rest;
    feed(text);
  }

  function finish() {
    if (!done) {
      done = true;
      const { text } = stripControls(pending, true);
      pending = '';
      feed(text);
      if (line) commit(line, false);
      line = '';
      trim();
    }
    const headText = Buffer.concat(head).toString('utf8');
    const tailBuffer = Buffer.concat(tail);
    if (!dropped) return { log: headText + tailBuffer.toString('utf8'), truncated: false, bytes: total };
    const omitted = total - headSize - tailBuffer.length;
    const join = headText.endsWith('\n') || !headText ? '' : '\n';
    return { log: `${headText}${join}… ${omitted} bytes omitted …\n${tailBuffer.toString('utf8')}`, truncated: true, bytes: total };
  }

  // The log so far, without ending the collector: what finish() would answer now, with the unfinished line (masked) at its end. For the page's view of a run
  // that is still open.
  function peek() {
    let partial = '';
    if (!done && line) partial = inKey || PEM_BEGIN.test(line) ? MASK : redactLine(line);
    const partialBuffer = Buffer.from(partial, 'utf8');
    const all = Buffer.concat([...tail, partialBuffer]);
    const headText = Buffer.concat(head).toString('utf8');
    const size = total + partialBuffer.length;
    if (!dropped && all.length <= tailBytes + (headFull ? 0 : Infinity)) return { log: headText + all.toString('utf8'), truncated: false, bytes: size };
    const kept = all.length > tailBytes ? all.subarray(tailCut(all, tailBytes)) : all;
    const omitted = size - headSize - kept.length;
    if (omitted <= 0) return { log: headText + kept.toString('utf8'), truncated: false, bytes: size };
    const join = headText.endsWith('\n') || !headText ? '' : '\n';
    return { log: `${headText}${join}\u2026 ${omitted} bytes omitted \u2026\n${kept.toString('utf8')}`, truncated: true, bytes: size };
  }

  return { push, finish, peek };
}

// The whole of one text, cleaned at once (tests, and a log taken from a screen).
function cleanLog(text, options) {
  const collector = createRunLog(options);
  collector.push(text);
  return collector.finish();
}

module.exports = { createRunLog, cleanLog, redactLine, stripControls, MAX_BYTES, HEAD_BYTES };
