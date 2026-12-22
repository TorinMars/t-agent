'use strict';
// Verification of a CRX3 package from the Chrome Web Store ("Chrome Web Store install and updates" in docs/design/browser-app-extensions.md).
// It does what Chromium's verifier does for its CRX3_WITH_PUBLISHER_PROOF format (components/crx_file/crx_verifier.cc, crx3.proto):
//   - every proof of the header (RSA PKCS#1 v1.5 and ECDSA P-256, both SHA-256) is checked over
//     "CRX3 SignedData\0" + uint32le(signed header length) + signed header data + zip archive,
//   - one proof's public key must give the crx id of the signed header (the developer key), and that id must be the one asked for,
//   - one proof must be Google's publisher key.
// Anything else throws; the caller installs nothing. Pure Node, tested with generated keys by test/browser-app-webstore.test.js.
const nodeCrypto = require('node:crypto');

// SHA-256 of the DER SubjectPublicKeyInfo of the Chrome Web Store publisher key ("ecdsa_2017_public"):
// kPublisherKeyHash in Chromium's components/crx_file/crx_verifier.cc. Only a test passes another one, as an argument.
const PUBLISHER_KEY_HASH = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';
const CONTEXT = Buffer.from('CRX3 SignedData\0', 'latin1');
const MAX_HEADER = 8 * 1024 * 1024;
// Chromium refuses a header that holds one of these zip end records (a reader could take it for the archive's).
const END_RECORDS = ['PK\x05\x06', 'PK\x06\x07', 'PK\x06\x06'].map(text => Buffer.from(text, 'latin1'));

const fail = reason => { throw new Error(`The package could not be verified: ${reason}`); };

// The length-delimited fields of one protobuf message as [{ field, bytes }]; other wire types are skipped.
function fields(buffer) {
  const out = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (let index = 0; index < 10; index += 1) {
      if (at >= buffer.length) fail('the header is cut off');
      const byte = buffer[at++];
      value += (byte & 0x7f) * scale;
      if (!(byte & 0x80)) return value;
      scale *= 128;
    }
    return fail('the header is damaged');
  };
  while (at < buffer.length) {
    const tag = varint();
    const wire = tag % 8;
    if (wire === 0) varint();
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const length = varint();
      if (length > buffer.length - at) fail('the header is cut off');
      out.push({ field: Math.floor(tag / 8), bytes: buffer.subarray(at, at + length) });
      at += length;
    } else fail('the header is damaged');
    if (at > buffer.length) fail('the header is cut off');
  }
  return out;
}

const last = (list, field) => { const found = list.filter(item => item.field === field).pop(); return found ? found.bytes : Buffer.alloc(0); };

// An extension id: the first 16 bytes as hex with 0-f written as a-p.
const idFromBytes = bytes => [...bytes.subarray(0, 16).toString('hex')].map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join('');
const idOfKey = publicKey => idFromBytes(nodeCrypto.createHash('sha256').update(publicKey).digest());

// verifyCrx3(buffer, { expectedId, publisherKeyHash }) -> { id, publicKey (DER, the developer key), zip }
function verifyCrx3(buffer, { expectedId, publisherKeyHash = PUBLISHER_KEY_HASH } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) fail('the file is cut off');
  if (buffer.toString('latin1', 0, 4) !== 'Cr24' || buffer.readUInt32LE(4) !== 3) fail('it is not a CRX3 package');
  const headerLength = buffer.readUInt32LE(8);
  if (headerLength > MAX_HEADER || headerLength >= buffer.length - 12) fail('the header is cut off');
  const header = buffer.subarray(12, 12 + headerLength);
  const zip = buffer.subarray(12 + headerLength);
  if (END_RECORDS.some(record => header.includes(record))) fail('the header is damaged');
  const list = fields(header);
  const signed = last(list, 10000);
  const crxId = last(fields(signed), 1);
  if (crxId.length !== 16) fail('it names no extension');
  const id = idFromBytes(crxId);
  if (!expectedId || id !== expectedId) fail('it is a different extension');

  const length = Buffer.alloc(4);
  length.writeUInt32LE(signed.length);
  let developerKey = null;
  let publisher = false;
  for (const [field, type] of [[2, 'rsa'], [3, 'ec']]) {
    for (const proof of list.filter(item => item.field === field)) {
      const parts = fields(proof.bytes);
      const publicKey = last(parts, 1);
      let valid = false;
      try {
        const key = nodeCrypto.createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
        if (key.asymmetricKeyType === type) {
          const verifier = nodeCrypto.createVerify('sha256');
          for (const part of [CONTEXT, length, signed, zip]) verifier.update(part);
          valid = verifier.verify(key, last(parts, 2));
        }
      } catch { valid = false; }
      if (!valid) fail('a signature does not match');
      if (idOfKey(publicKey) === id) developerKey = Buffer.from(publicKey);
      if (nodeCrypto.createHash('sha256').update(publicKey).digest('hex') === publisherKeyHash) publisher = true;
    }
  }
  if (!developerKey) fail('the signature of the extension is missing');
  if (!publisher) fail('the signature of the Chrome Web Store is missing');
  return { id, publicKey: developerKey, zip };
}

module.exports = { verifyCrx3, idOfKey, idFromBytes, PUBLISHER_KEY_HASH };
