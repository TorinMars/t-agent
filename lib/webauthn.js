// The parts of WebAuthn (https://www.w3.org/TR/webauthn-2/) a passkey login needs, with node:crypto only: a small CBOR decoder, the
// authenticator data, COSE public keys (ES256, RS256, EdDSA) and the checks of a registration and of an assertion. Attestation statements are not
// checked (attestation 'none'): only the credential's public key is kept. See "Passkey login" in docs/design/passkey-login.md.
const crypto = require('crypto');
const net = require('net');

const ALG = Object.freeze({ ES256: -7, EdDSA: -8, RS256: -257 });
const ALGS = Object.freeze([ALG.ES256, ALG.EdDSA, ALG.RS256]);
const FLAG = Object.freeze({ UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 });
const MAX_DEPTH = 16;

function invalid(detail) { const error = new Error('PASSKEY_INVALID'); error.status = 401; error.detail = detail; return error; }

// ---- CBOR (RFC 8949), definite lengths only: what authenticators send ----
// Returns { value, offset } (the offset after the item). Maps are returned as Map, so integer keys (COSE) stay integers.
function decodeCbor(buffer, offset = 0, depth = 0) {
  if (depth > MAX_DEPTH) throw invalid('cbor depth');
  const need = count => { if (offset + count > buffer.length) throw invalid('cbor truncated'); };
  need(1);
  const initial = buffer[offset++];
  const major = initial >> 5;
  const info = initial & 31;
  let length;
  if (info < 24) length = info;
  else if (info === 24) { need(1); length = buffer[offset]; offset += 1; }
  else if (info === 25) { need(2); length = buffer.readUInt16BE(offset); offset += 2; }
  else if (info === 26) { need(4); length = buffer.readUInt32BE(offset); offset += 4; }
  else if (info === 27) {
    need(8);
    const big = buffer.readBigUInt64BE(offset); offset += 8;
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid('cbor integer too large');
    length = Number(big);
  } else throw invalid('cbor indefinite or reserved length');
  switch (major) {
    case 0: return { value: length, offset };
    case 1: return { value: -1 - length, offset };
    case 2: need(length); return { value: buffer.subarray(offset, offset + length), offset: offset + length };
    case 3: need(length); return { value: buffer.subarray(offset, offset + length).toString('utf8'), offset: offset + length };
    case 4: {
      if (length > buffer.length) throw invalid('cbor array too long');
      const value = [];
      for (let index = 0; index < length; index += 1) { const item = decodeCbor(buffer, offset, depth + 1); value.push(item.value); offset = item.offset; }
      return { value, offset };
    }
    case 5: {
      if (length > buffer.length) throw invalid('cbor map too long');
      const value = new Map();
      for (let index = 0; index < length; index += 1) {
        const key = decodeCbor(buffer, offset, depth + 1);
        const item = decodeCbor(buffer, key.offset, depth + 1);
        value.set(key.value, item.value); offset = item.offset;
      }
      return { value, offset };
    }
    case 6: return decodeCbor(buffer, offset, depth + 1); // a tag: its content
    default: {
      if (info === 20) return { value: false, offset };
      if (info === 21) return { value: true, offset };
      if (info === 22) return { value: null, offset };
      if (info === 23) return { value: undefined, offset };
      if (info === 25) { // half float
        const half = length, exponent = (half >> 10) & 31, fraction = half & 1023;
        const magnitude = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? (fraction ? NaN : Infinity) : (fraction + 1024) * 2 ** (exponent - 25);
        return { value: half & 0x8000 ? -magnitude : magnitude, offset };
      }
      if (info === 26) { const raw = Buffer.alloc(4); raw.writeUInt32BE(length); return { value: raw.readFloatBE(0), offset }; }
      if (info === 27) { const raw = Buffer.alloc(8); raw.writeBigUInt64BE(BigInt(length)); return { value: raw.readDoubleBE(0), offset }; }
      return { value: length, offset };
    }
  }
}

// ---- base64url input from the page ----
function fromBase64url(value, label) {
  if (typeof value !== 'string' || !value || value.length > 65536 || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) throw invalid(`${label} is not base64url`);
  return Buffer.from(value.replace(/=+$/, ''), 'base64url');
}
const toBase64url = buffer => Buffer.from(buffer).toString('base64url');

// ---- Authenticator data ----
function parseAuthData(data) {
  if (!Buffer.isBuffer(data) || data.length < 37) throw invalid('authenticator data too short');
  const flags = data[32];
  const result = {
    rpIdHash: data.subarray(0, 32), flags, signCount: data.readUInt32BE(33),
    up: Boolean(flags & FLAG.UP), uv: Boolean(flags & FLAG.UV), be: Boolean(flags & FLAG.BE), bs: Boolean(flags & FLAG.BS),
    at: Boolean(flags & FLAG.AT), ed: Boolean(flags & FLAG.ED),
  };
  let offset = 37;
  if (result.at) {
    if (data.length < offset + 18) throw invalid('attested credential data too short');
    result.aaguid = data.subarray(offset, offset + 16);
    const idLength = data.readUInt16BE(offset + 16);
    offset += 18;
    if (!idLength || idLength > 1023 || data.length < offset + idLength) throw invalid('credential id length');
    result.credentialId = data.subarray(offset, offset + idLength);
    offset += idLength;
    const key = decodeCbor(data, offset);
    if (!(key.value instanceof Map)) throw invalid('credential public key is not a map');
    result.coseKey = key.value;
    result.coseKeyBytes = data.subarray(offset, key.offset);
    offset = key.offset;
  }
  if (result.ed) offset = decodeCbor(data, offset).offset;
  if (offset !== data.length) throw invalid('authenticator data has trailing bytes');
  return result;
}

// ---- COSE keys (RFC 9053) -> a node KeyObject ----
function coseToPublicKey(cose) {
  if (!(cose instanceof Map)) throw invalid('cose key');
  const kty = cose.get(1);
  const alg = cose.get(3);
  const bytes = label => { const value = cose.get(label); if (!Buffer.isBuffer(value) || !value.length) throw invalid('cose key part'); return toBase64url(value); };
  let jwk;
  if (alg === ALG.ES256) {
    if (kty !== 2 || cose.get(-1) !== 1) throw invalid('ES256 key must be EC2 P-256');
    jwk = { kty: 'EC', crv: 'P-256', x: bytes(-2), y: bytes(-3) };
  } else if (alg === ALG.RS256) {
    if (kty !== 3) throw invalid('RS256 key must be RSA');
    jwk = { kty: 'RSA', n: bytes(-1), e: bytes(-2) };
  } else if (alg === ALG.EdDSA) {
    if (kty !== 1 || cose.get(-1) !== 6) throw invalid('EdDSA key must be OKP Ed25519');
    jwk = { kty: 'OKP', crv: 'Ed25519', x: bytes(-2) };
  } else throw invalid('unsupported algorithm');
  let key;
  try { key = crypto.createPublicKey({ key: jwk, format: 'jwk' }); } catch { throw invalid('cose key does not import'); }
  if (alg === ALG.RS256 && key.asymmetricKeyDetails && key.asymmetricKeyDetails.modulusLength < 2048) throw invalid('RSA key too short');
  return { alg, key, spki: key.export({ type: 'spki', format: 'der' }) };
}

function verifySignature(alg, spki, data, signature) {
  const key = crypto.createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' });
  try {
    if (alg === ALG.ES256) return crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, signature);
    if (alg === ALG.RS256) return crypto.verify('sha256', data, key, signature);
    if (alg === ALG.EdDSA) return crypto.verify(null, data, key, signature);
  } catch { return false; }
  return false;
}

const sha256 = value => crypto.createHash('sha256').update(value).digest();
function sameText(a, b) {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// The clientDataJSON of a ceremony: its type, challenge (base64url of the bytes we sent) and origin must be ours.
function checkClientData(raw, { type, challenge, origin }) {
  let data;
  try { data = JSON.parse(raw.toString('utf8')); } catch { throw invalid('client data is not JSON'); }
  if (!data || typeof data !== 'object') throw invalid('client data');
  if (data.type !== type) throw invalid('client data type');
  if (typeof data.challenge !== 'string' || !sameText(data.challenge.replace(/=+$/, ''), challenge)) throw invalid('challenge');
  if (data.origin !== origin) throw invalid('origin');
  return data;
}

// ---- The origin a ceremony runs on ----
// The origin is the one middleware/client-origin.js already trusts (the request's protocol, after one trusted proxy hop, and its Host); the RP ID
// is its host name. An IP address cannot be an RP ID, and WebAuthn needs a secure context: https, or http only on localhost.
const UNUSABLE_REASON = 'Passkeys need the https address of this computer';
function originContext(req) {
  const protocol = req.protocol;
  const host = String(req.get('host') || '').toLowerCase();
  let url;
  try { url = new URL(`${protocol}://${host}`); } catch { return { usable: false, reason: UNUSABLE_REASON }; }
  const hostname = url.hostname;
  const ip = hostname.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || net.isIP(hostname) !== 0;
  const local = hostname === 'localhost';
  if (!host || !hostname || ip || (protocol !== 'https' && !(protocol === 'http' && local))) return { usable: false, reason: UNUSABLE_REASON };
  // url.origin drops a default port (https://host:443 is https://host), as the browser's origin does.
  return { usable: true, origin: url.origin, rpId: hostname };
}

module.exports = {
  ALG, ALGS, FLAG, UNUSABLE_REASON,
  decodeCbor, parseAuthData, coseToPublicKey, verifySignature, checkClientData, originContext, fromBase64url, toBase64url, sha256, sameText, invalid,
};
