'use strict';
// Test helper: builds a zip archive and CRX3 packages from a { name: Buffer|string } map: one with an unsigned header (enough for an install from a
// file) and signed ones as the Chrome Web Store sends them.
const zlib = require('node:zlib');
const crypto = require('node:crypto');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// entries: { 'manifest.json': '...', 'dir/file.js': Buffer }; options.stored: store without compression; options.names: raw names to use as they are.
function makeZip(entries, { stored = false } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const method = stored ? 0 : 8;
    const packed = stored ? data : zlib.deflateRawSync(data);
    const nameBuffer = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuffer.length, 26);
    locals.push(local, nameBuffer, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuffer);
    offset += 30 + nameBuffer.length + packed.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

// CRX3: "Cr24", 3, header length, header bytes (the browser app does not parse them), zip.
function makeCrx3(entries, { header = Buffer.from('not-a-real-signature-header') } = {}) {
  const prefix = Buffer.alloc(12);
  prefix.write('Cr24', 0, 'latin1'); prefix.writeUInt32LE(3, 4); prefix.writeUInt32LE(header.length, 8);
  return Buffer.concat([prefix, header, makeZip(entries)]);
}

// ---- Signed packages, as the Chrome Web Store sends them (main/crx-verify.js), with keys made for the test ----------------------------

const varint = value => { const out = []; let rest = value; while (rest >= 0x80) { out.push((rest % 0x80) | 0x80); rest = Math.floor(rest / 0x80); } out.push(rest); return Buffer.from(out); };
const field = (number, bytes) => Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest();

// A key pair with what the verifier needs: the DER public key, its SHA-256 and the extension id it gives.
function makeKey(type) {
  const pair = type === 'rsa' ? crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }) : crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = pair.publicKey.export({ type: 'spki', format: 'der' });
  const id = [...sha256(der).subarray(0, 16).toString('hex')].map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join('');
  return { type, der, id, hash: sha256(der).toString('hex'), privateKey: pair.privateKey };
}

// developer: the key that gives the id; publisher: the store's key (null leaves its proof out); declared: the key whose id the header names.
function makeSignedCrx3(entries, { developer, publisher = null, declared = developer }) {
  const zip = makeZip(entries);
  const signed = field(1, sha256(declared.der).subarray(0, 16));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(signed.length);
  const message = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'latin1'), length, signed, zip]);
  const proofs = [developer, publisher].filter(Boolean).map(key => field(key.type === 'rsa' ? 2 : 3, Buffer.concat([field(1, key.der), field(2, crypto.sign('sha256', message, key.privateKey))])));
  return makeCrx3Raw(Buffer.concat([...proofs, field(10000, signed)]), zip);
}

function makeCrx3Raw(header, zip) {
  const prefix = Buffer.alloc(12);
  prefix.write('Cr24', 0, 'latin1'); prefix.writeUInt32LE(3, 4); prefix.writeUInt32LE(header.length, 8);
  return Buffer.concat([prefix, header, zip]);
}

module.exports = { makeZip, makeCrx3, makeKey, makeSignedCrx3 };
