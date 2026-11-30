// Passkeys of this engine: the stored credentials (table client_passkeys), the challenges of the two ceremonies (kept in the browser session,
// single use, 5 minutes) and their checks (lib/webauthn.js). A passkey is bound to the host name of the page it was made on (the RP ID), so each
// engine and each address keeps its own list; nothing is synced. Logging in with one goes through the same rate limit and the same session as a
// code (routes/auth.js, services/client-auth.js authenticatePasskey). See "Passkey login" in docs/design/passkey-login.md.
const crypto = require('crypto');
const webauthn = require('../lib/webauthn');

const MAX_PASSKEYS = 10;
const CHALLENGE_TTL = 5 * 60 * 1000;
const NAME_MAX = 60;
const TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal', 'cable']);
// Control characters (C0, DEL, C1) and the line / paragraph separators: never in a name.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

function fault(code, status = 400, extra = {}) { return Object.assign(new Error(code), { status, ...extra }); }

// A name for a new passkey from the browser that made it, such as "iPhone Safari" or "Mac Chrome".
function nameFromUserAgent(userAgent) {
  const ua = String(userAgent || '');
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /CrOS/.test(ua) ? 'ChromeOS'
    : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg(?:e|A|iOS)?\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [system, browser].filter(Boolean).join(' ') || 'Passkey';
}

// A name the person typed: trimmed, 1 to 60 characters, no control characters. Throws PASSKEY_NAME_INVALID.
function cleanName(value) {
  if (typeof value !== 'string') throw fault('PASSKEY_NAME_INVALID');
  const name = value.trim();
  if (!name || [...name].length > NAME_MAX || CONTROL.test(name)) throw fault('PASSKEY_NAME_INVALID');
  return name;
}

function createPasskeys(database, { ownerId, now = Date.now, log = console } = {}) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS client_passkeys (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, rp_id TEXT NOT NULL, public_key BLOB NOT NULL, alg INTEGER NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, transports TEXT NOT NULL DEFAULT '[]', backed_up INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, last_used_at INTEGER
    );
  `);
  // The user handle of the one person: stable, not secret, the same for every passkey (a new passkey on the same authenticator replaces the old one
  // there, which excludeCredentials avoids).
  const userId = crypto.createHash('sha256').update(`t-agent-passkey-user:${ownerId}`).digest().subarray(0, 16);

  const rows = () => database.prepare('SELECT * FROM client_passkeys WHERE owner_id = ? ORDER BY created_at, id').all(ownerId);
  const rowOf = id => (typeof id === 'string' && id ? database.prepare('SELECT * FROM client_passkeys WHERE owner_id = ? AND id = ?').get(ownerId, id) : null);
  const iso = value => (value ? new Date(value).toISOString() : null);
  const shape = row => ({ id: row.id, name: row.name, rp_id: row.rp_id, created_at: iso(row.created_at), last_used_at: iso(row.last_used_at), backed_up: Boolean(row.backed_up) });
  const count = rpId => (rpId ? database.prepare('SELECT COUNT(*) AS n FROM client_passkeys WHERE owner_id = ? AND rp_id = ?').get(ownerId, rpId).n
    : database.prepare('SELECT COUNT(*) AS n FROM client_passkeys WHERE owner_id = ?').get(ownerId).n);
  const transportsOf = row => { try { return JSON.parse(row.transports); } catch { return []; } };

  function usableContext(context) {
    if (!context || !context.usable) throw fault('PASSKEY_UNAVAILABLE', 400, { reason: (context && context.reason) || webauthn.UNUSABLE_REASON });
    return context;
  }
  function newChallenge(session, purpose, context) {
    const challenge = crypto.randomBytes(32).toString('base64url');
    session.passkeyChallenge = { purpose, challenge, rpId: context.rpId, origin: context.origin, expiresAt: now() + CHALLENGE_TTL };
    return challenge;
  }
  // The pending challenge, taken off the session whatever happens next: each one is tried once.
  function takeChallenge(session, purpose, context, invalid) {
    const pending = session && session.passkeyChallenge;
    if (session) delete session.passkeyChallenge;
    if (!pending || pending.purpose !== purpose || !(pending.expiresAt > now()) || pending.rpId !== context.rpId || pending.origin !== context.origin) {
      throw invalid('challenge missing or expired');
    }
    return pending.challenge;
  }

  // ---- Registration (a logged-in session) ----
  function registrationOptions(session, context, { userName = 'T-Agent', displayName = 'T-Agent' } = {}) {
    usableContext(context);
    if (count() >= MAX_PASSKEYS) throw fault('PASSKEY_LIMIT', 409);
    const challenge = newChallenge(session, 'register', context);
    return {
      publicKey: {
        rp: { id: context.rpId, name: 'T-Agent' },
        user: { id: userId.toString('base64url'), name: userName, displayName },
        challenge,
        pubKeyCredParams: webauthn.ALGS.map(alg => ({ type: 'public-key', alg })),
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        excludeCredentials: rows().map(row => ({ type: 'public-key', id: row.id, ...(transportsOf(row).length ? { transports: transportsOf(row) } : {}) })),
        attestation: 'none',
        timeout: CHALLENGE_TTL,
      },
    };
  }

  function register(session, context, credential, { name, userAgent } = {}) {
    usableContext(context);
    // A registration that does not check out is a 400 (the session stays logged in), with the same code as a failed login.
    const invalid = detail => fault('PASSKEY_INVALID', 400, { detail });
    const challenge = takeChallenge(session, 'register', context, invalid);
    const label = name === undefined || name === null || name === '' ? nameFromUserAgent(userAgent) : cleanName(name);
    if (!credential || typeof credential !== 'object' || credential.type !== 'public-key' || !credential.response || typeof credential.response !== 'object') throw invalid('credential');
    let parsed;
    try {
      const clientData = webauthn.fromBase64url(credential.response.clientDataJSON, 'clientDataJSON');
      webauthn.checkClientData(clientData, { type: 'webauthn.create', challenge, origin: context.origin });
      const attestation = webauthn.decodeCbor(webauthn.fromBase64url(credential.response.attestationObject, 'attestationObject'));
      if (!(attestation.value instanceof Map) || !Buffer.isBuffer(attestation.value.get('authData'))) throw webauthn.invalid('attestation object');
      parsed = webauthn.parseAuthData(attestation.value.get('authData'));
    } catch (error) { throw invalid(error.detail || 'credential'); }
    if (!webauthn.sameText(parsed.rpIdHash.toString('hex'), webauthn.sha256(context.rpId).toString('hex'))) throw invalid('rp id');
    if (!parsed.up) throw invalid('user not present');
    if (!parsed.uv) throw invalid('user not verified');
    if (!parsed.at || !parsed.credentialId) throw invalid('no attested credential data');
    const id = parsed.credentialId.toString('base64url');
    if (credential.id !== id || (credential.rawId !== undefined && credential.rawId !== id)) throw invalid('credential id');
    let key;
    try { key = webauthn.coseToPublicKey(parsed.coseKey); } catch (error) { throw invalid(error.detail || 'public key'); }
    if (!webauthn.ALGS.includes(key.alg)) throw invalid('algorithm');
    const transports = Array.isArray(credential.response.transports)
      ? [...new Set(credential.response.transports.filter(item => typeof item === 'string' && TRANSPORTS.has(item)))] : [];
    if (rowOf(id)) throw fault('PASSKEY_EXISTS', 409);
    database.transaction(() => {
      if (count() >= MAX_PASSKEYS) throw fault('PASSKEY_LIMIT', 409);
      database.prepare(`INSERT INTO client_passkeys (id, owner_id, rp_id, public_key, alg, sign_count, name, transports, backed_up, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, ownerId, context.rpId, key.spki, key.alg, parsed.signCount, label, JSON.stringify(transports), parsed.bs ? 1 : 0, now());
    })();
    return shape(rowOf(id));
  }

  // ---- Login (a session before the login) ----
  function loginOptions(session, context) {
    usableContext(context);
    if (!count(context.rpId)) throw fault('PASSKEY_UNAVAILABLE', 400);
    const challenge = newChallenge(session, 'login', context);
    // allowCredentials empty: a discoverable credential, no user name asked.
    return { publicKey: { challenge, rpId: context.rpId, timeout: CHALLENGE_TTL, userVerification: 'required', allowCredentials: [] } };
  }

  // Checks an assertion; answers the passkey used (and updates its counter and last use), or throws PASSKEY_INVALID (401).
  function verifyLogin(session, context, credential) {
    const invalid = webauthn.invalid;
    if (!context || !context.usable) { if (session) delete session.passkeyChallenge; throw invalid('origin unusable'); }
    const challenge = takeChallenge(session, 'login', context, invalid);
    if (!credential || typeof credential !== 'object' || credential.type !== 'public-key' || !credential.response || typeof credential.response !== 'object') throw invalid('credential');
    const row = rowOf(credential.id);
    if (!row || (credential.rawId !== undefined && credential.rawId !== credential.id) || row.rp_id !== context.rpId) throw invalid('unknown credential');
    const response = credential.response;
    const clientData = webauthn.fromBase64url(response.clientDataJSON, 'clientDataJSON');
    const authData = webauthn.fromBase64url(response.authenticatorData, 'authenticatorData');
    const signature = webauthn.fromBase64url(response.signature, 'signature');
    if (response.userHandle !== undefined && response.userHandle !== null && response.userHandle !== '') {
      if (!webauthn.sameText(webauthn.fromBase64url(response.userHandle, 'userHandle').toString('hex'), userId.toString('hex'))) throw invalid('user handle');
    }
    webauthn.checkClientData(clientData, { type: 'webauthn.get', challenge, origin: context.origin });
    const parsed = webauthn.parseAuthData(authData);
    if (!webauthn.sameText(parsed.rpIdHash.toString('hex'), webauthn.sha256(context.rpId).toString('hex'))) throw invalid('rp id');
    if (!parsed.up) throw invalid('user not present');
    if (!parsed.uv) throw invalid('user not verified');
    if (!webauthn.verifySignature(row.alg, row.public_key, Buffer.concat([authData, webauthn.sha256(clientData)]), signature)) throw invalid('signature');
    if (row.sign_count && parsed.signCount && parsed.signCount <= row.sign_count) {
      try { log.warn(`[passkey] the passkey "${row.name}" sent a signature counter that did not increase (stored ${row.sign_count}, received ${parsed.signCount}): the login was refused; the passkey may have been copied`); } catch { /* the refusal stands */ }
      throw invalid('signature counter');
    }
    database.prepare('UPDATE client_passkeys SET sign_count = ?, last_used_at = ?, backed_up = ? WHERE owner_id = ? AND id = ?')
      .run(Math.max(parsed.signCount, row.sign_count), now(), parsed.bs ? 1 : 0, ownerId, row.id);
    return shape(rowOf(row.id));
  }

  function rename(id, name) {
    const label = cleanName(name);
    if (!rowOf(id)) throw fault('PASSKEY_NOT_FOUND', 404);
    database.prepare('UPDATE client_passkeys SET name = ? WHERE owner_id = ? AND id = ?').run(label, ownerId, id);
    return shape(rowOf(id));
  }
  function remove(id) {
    if (!rowOf(id)) throw fault('PASSKEY_NOT_FOUND', 404);
    database.prepare('DELETE FROM client_passkeys WHERE owner_id = ? AND id = ?').run(ownerId, id);
  }

  return {
    list: () => rows().map(shape), count, registrationOptions, register, loginOptions, verifyLogin, rename, remove, userId: () => userId.toString('base64url'),
  };
}

let singleton;
function getPasskeys() {
  if (!singleton) {
    const database = require('../db');
    singleton = createPasskeys(database, { ownerId: require('./single-user').ensureSingleUser(database).login });
  }
  return singleton;
}

const CAPABILITY = 'auth:passkey';
module.exports = { createPasskeys, getPasskeys, nameFromUserAgent, cleanName, MAX_PASSKEYS, CHALLENGE_TTL, CAPABILITY };
