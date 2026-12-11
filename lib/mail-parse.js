'use strict';
// The pure parts of reading a message from IMAP data ("Reading" in docs/design/mail.md): the parts of a body structure, the attachments, the text
// part the list takes its snippet from, and the decoding of that partial text. No Node module (Buffer and TextDecoder are in browsers too only
// partly: this runs on the server and in the tests).

// The leaf parts of an imapflow body structure: [{ part, type, parameters, encoding, size, disposition, dispositionParameters, id }] in order.
function leaves(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node.childNodes) && node.childNodes.length) { node.childNodes.forEach(child => leaves(child, out)); return out; }
  out.push(node);
  return out;
}
const partOf = node => node.part || '1';

const filenameOf = node => {
  const params = node.dispositionParameters || {};
  const own = node.parameters || {};
  return params.filename || own.name || params['filename*'] || own['name*'] || '';
};

// The attachments of a message: every leaf that is not the body text. -> [{ index (1-based), part, filename, contentType, size (estimated), inline, cid }]
function attachmentsOf(structure) {
  const out = [];
  for (const node of leaves(structure)) {
    const type = String(node.type || 'text/plain').toLowerCase();
    const disposition = String(node.disposition || '').toLowerCase();
    const filename = filenameOf(node);
    const isText = type === 'text/plain' || type === 'text/html';
    if (isText && disposition !== 'attachment' && !filename) continue;
    if (type.startsWith('multipart/')) continue;
    if (!isText && !disposition && !filename && !node.id) {
      // A part with no name and no disposition: a calendar invitation or a delivery report, not worth a download row unless it has a size.
      if (!node.size) continue;
    }
    const cid = node.id ? String(node.id).replace(/^<|>$/g, '') : '';
    // A body structure gives the size as it travels: base64 is a third larger than the file, so the size here is the file's, estimated.
    const size = String(node.encoding || '').toLowerCase() === 'base64' ? Math.floor(((Number(node.size) || 0) * 3) / 4) : Number(node.size) || 0;
    out.push({ index: out.length + 1, part: partOf(node), filename: filename || `attachment-${out.length + 1}`, contentType: type, size, inline: disposition === 'inline' || (!disposition && Boolean(cid) && type.startsWith('image/')), cid });
  }
  return out;
}

// The part the snippet comes from: the first text/plain body part, else the first text/html. -> the leaf or null.
function textPartOf(structure) {
  const parts = leaves(structure).filter(node => {
    const type = String(node.type || 'text/plain').toLowerCase();
    return (type === 'text/plain' || type === 'text/html') && String(node.disposition || '').toLowerCase() !== 'attachment' && !filenameOf(node);
  });
  return parts.find(node => String(node.type || 'text/plain').toLowerCase() === 'text/plain') || parts[0] || null;
}

function decodeQuotedPrintable(text) {
  const joined = text.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < joined.length; i += 1) {
    if (joined[i] === '=' && /^[0-9a-f]{2}$/i.test(joined.slice(i + 1, i + 3))) { bytes.push(parseInt(joined.slice(i + 1, i + 3), 16)); i += 2; } else {
      const code = joined.charCodeAt(i);
      if (code < 128) bytes.push(code); else for (const byte of Buffer.from(joined[i], 'utf8')) bytes.push(byte);
    }
  }
  return Buffer.from(bytes);
}
function decodeBase64Partial(text) {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  // Padding means the end of the part was in what was fetched; without it the last group may be cut.
  return Buffer.from(/=/.test(text) ? clean : clean.slice(0, clean.length - (clean.length % 4)), 'base64');
}
function decodeCharset(buffer, charset) {
  const name = String(charset || 'utf-8').toLowerCase();
  try { return new TextDecoder(name === 'gb2312' ? 'gbk' : name).decode(buffer); } catch { return buffer.toString('utf8'); }
}
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function htmlToPlain(html) {
  return String(html).replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, ' ').replace(/<[^>]*>?/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
      if (name[0] === '#') { const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)); return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' '; }
      return ENTITIES[name.toLowerCase()] || ' ';
    });
}
// The start of a text part as one line of at most `max` characters. `node`: the leaf (type, encoding, parameters.charset); `buffer`: the bytes fetched from its start.
function snippetOf(node, buffer, max = 140) {
  const encoding = String((node && node.encoding) || '7bit').toLowerCase();
  const raw = Buffer.from(buffer);
  let bytes = raw;
  if (encoding === 'base64') bytes = decodeBase64Partial(raw.toString('latin1'));
  else if (encoding === 'quoted-printable') bytes = decodeQuotedPrintable(raw.toString('latin1'));
  let text = decodeCharset(bytes, node && node.parameters && node.parameters.charset);
  if (String((node && node.type) || '').toLowerCase() === 'text/html') text = htmlToPlain(text);
  text = text.replace(/[\u0000-\u001f\u007f�]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const addressOf = entry => (entry ? { name: String(entry.name || '').trim(), address: String(entry.address || '').trim() } : null);
const addressesOf = list => (Array.isArray(list) ? list.map(addressOf).filter(item => item && (item.address || item.name)) : []);

module.exports = { leaves, partOf, attachmentsOf, textPartOf, snippetOf, addressOf, addressesOf, htmlToPlain, decodeQuotedPrintable, decodeBase64Partial };
