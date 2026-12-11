'use strict';
// The id of a message of the mail reader: it names the account, the folder, the UIDVALIDITY of the folder and the UID of the message, so an id that is
// older than a rebuilt folder is recognised as stale instead of pointing at another message ("Message ids" in docs/design/mail.md).
//   <account>.<folder, base64url>.<uidvalidity>.<uid>        for example ma-4k2x9q1d.SU5CT1g.1710000000.4521
// The parts never contain a dot, so a split is enough. Pure: no Node module, so the page may use it too.
const ACCOUNT = /^ma-[a-z0-9]{8}$/;
const b64 = text => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64 = value => {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, ch => ch.charCodeAt(0)));
};

function makeId({ account, folder, uidValidity, uid }) {
  return `${account}.${b64(String(folder))}.${String(uidValidity)}.${Number(uid)}`;
}
// -> { account, folder, uidValidity, uid } or null for text that is not an id.
function parseId(id) {
  if (typeof id !== 'string' || id.length > 600) return null;
  const parts = id.split('.');
  if (parts.length !== 4 || !ACCOUNT.test(parts[0]) || !/^[A-Za-z0-9_-]{1,500}$/.test(parts[1]) || !/^\d{1,20}$/.test(parts[2]) || !/^[1-9]\d{0,12}$/.test(parts[3])) return null;
  let folder;
  try { folder = unb64(parts[1]); } catch { return null; }
  if (!folder) return null;
  return { account: parts[0], folder, uidValidity: parts[2], uid: Number(parts[3]) };
}

module.exports = { makeId, parseId, ACCOUNT };
