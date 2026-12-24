'use strict';
// The shape of one passkey request and its outcome, as the debug log writes it ("Passkey requests" in docs/design/browser-app-diagnostics.md):
// fixed words, small numbers and 8-character fingerprints only, never a credential id, challenge, user handle, name, key or response bytes. Pure.
const crypto = require('node:crypto');
const { scrubUrl, scrubText } = require('./diag-scrub');

const FINGERPRINT = /^[0-9a-f]{8}$/;
const RP_ID = /^(?=.{1,253}$)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*$/i;
const ERROR_NAME = /^[A-Za-z]{1,40}$/;
const LIMITS = Object.freeze({ fingerprints: 20, count: 10_000, algorithms: 10, errorMessage: 120, ms: 600_000 });
const WORDS = Object.freeze({
  mediation: ['silent', 'optional', 'conditional', 'required'],
  userVerification: ['required', 'preferred', 'discouraged'],
  residentKey: ['required', 'preferred', 'discouraged'],
  attachment: ['platform', 'cross-platform'],
  resultAttachment: ['platform', 'cross-platform'],
});

// The first 8 hex characters of the SHA-256 of an id's bytes (the observer gives them as hex); null for anything else.
function fingerprint(hex) {
  if (typeof hex !== 'string' || !hex.length || hex.length > 4096 || hex.length % 2 || !/^[0-9a-f]+$/.test(hex)) return null;
  return crypto.createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex').slice(0, 8);
}

const countOf = value => (Number.isInteger(value) && value >= 0 ? Math.min(value, LIMITS.count) : 0);
const print = value => (typeof value === 'string' && FINGERPRINT.test(value) ? value : null);

// What the observer saw, made of the listed fields only, ids replaced by fingerprints. `page` is the address the main process knows of the
// sender, never a word of the page. Null when it is not an observation.
function shapeObservation(seen, page) {
  if (!seen || typeof seen !== 'object' || !['create', 'get'].includes(seen.op)) return null;
  const out = {
    op: seen.op,
    page: typeof page === 'string' && page ? scrubUrl(page) : null,
    rpId: typeof seen.rpId === 'string' ? (RP_ID.test(seen.rpId) ? seen.rpId : '<invalid>') : null,
  };
  for (const [key, list] of Object.entries(WORDS)) if (list.includes(seen[key])) out[key] = seen[key];
  if (seen.op === 'get') {
    out.allow = countOf(seen.allow);
    out.allowed = Array.from(Array.isArray(seen.allowed) ? seen.allowed.slice(0, LIMITS.fingerprints) : []).map(id => print(fingerprint(id))).filter(Boolean);
  } else {
    out.exclude = countOf(seen.exclude);
    out.algorithms = Array.from(Array.isArray(seen.algorithms) ? seen.algorithms : []).filter(Number.isInteger).slice(0, LIMITS.algorithms);
    if (typeof seen.requireResidentKey === 'boolean') out.requireResidentKey = seen.requireResidentKey;
  }
  out.handledBy = seen.handledBy === 'extension' ? 'extension' : 'browser';
  if (seen.passedOn === true) out.passedOn = true;
  out.outcome = typeof seen.outcome === 'string' && ERROR_NAME.test(seen.outcome) ? seen.outcome : 'Error';
  const id = fingerprint(seen.id);
  if (id) out.id = id;
  const message = scrubText(seen.errorMessage, LIMITS.errorMessage);
  if (message) out.errorMessage = message;
  out.ms = Number.isInteger(seen.ms) && seen.ms >= 0 ? Math.min(seen.ms, LIMITS.ms) : 0;
  return out;
}

// One line: `https://example.org get rpId=example.org allow=2 [1a2b3c4d,9f8e7d6c] by=extension -> NotAllowedError (310 ms) | the message`.
function passkeyLine(request) {
  const parts = [request.page || '?', request.op, `rpId=${request.rpId === null ? '(none)' : request.rpId}`];
  if (request.op === 'get') {
    parts.push(`allow=${request.allow}`);
    if (request.allowed.length) parts.push(`[${request.allowed.join(',')}${request.allow > request.allowed.length ? `,+${request.allow - request.allowed.length}` : ''}]`);
    if (request.mediation) parts.push(`mediation=${request.mediation}`);
  } else {
    parts.push(`exclude=${request.exclude}`, `alg=${request.algorithms.join(',') || '(none)'}`);
    if (request.residentKey) parts.push(`residentKey=${request.residentKey}`);
    else if (request.requireResidentKey !== undefined) parts.push(`requireResidentKey=${request.requireResidentKey}`);
    if (request.attachment) parts.push(`attachment=${request.attachment}`);
  }
  if (request.userVerification) parts.push(`uv=${request.userVerification}`);
  parts.push(`by=${request.passedOn ? 'extension>browser' : request.handledBy}`, '->', request.outcome);
  if (request.id) parts.push(`id=${request.id}`);
  parts.push(`(${request.ms} ms)`);
  if (request.errorMessage) parts.push('|', request.errorMessage);
  return parts.join(' ');
}

module.exports = { LIMITS, fingerprint, shapeObservation, passkeyLine };
