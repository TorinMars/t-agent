'use strict';
// The phones that sync their bookmarks with this engine ("Bookmark sync of the phone browser" in docs/design/browser-app-data.md): one row per install of
// the Android app, with the SHA-256 of the token the app got for it (the token itself is never stored). Apart from browser_ext_v1, so the desktop
// bridge's browser list and default choice are not touched. Routes: routes/phone-bookmarks.js.
const crypto = require('node:crypto');
const { readState, writeState, isPlainObject } = require('./settings-sync-store');

// Device scope: it lists the phones that sync with this engine.
const PHONE_BOOKMARKS_KEY = 'phone_bookmarks_v1';
const MAX_PHONES = 8;
const SEEN_STEP_MS = 60 * 1000;
const ID = /^[A-Za-z0-9-]{1,64}$/;

const cleanName = value => [...String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, 60).join('');
const hashOf = token => crypto.createHash('sha256').update(String(token)).digest('hex');

function createPhoneBookmarks({ db, now = Date.now, random = () => crypto.randomBytes(32).toString('base64url') }) {
  const read = () => {
    const value = readState(db, PHONE_BOOKMARKS_KEY);
    return isPlainObject(value) ? value : {};
  };
  const save = phones => writeState(db, PHONE_BOOKMARKS_KEY, Object.keys(phones).length ? phones : null);

  // A new token for one install; it replaces the install's earlier one. -> the token, or null for a bad id. The oldest phone goes when there are too many.
  function issue(id, name) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const phones = read();
    const token = random();
    phones[id] = { name: cleanName(name) || (phones[id] && phones[id].name) || 'Phone', hash: hashOf(token), created_at: now(), synced_at: null };
    const last = phone => phone.synced_at || phone.created_at || 0;
    const others = Object.keys(phones).filter(key => key !== id).sort((a, b) => last(phones[b]) - last(phones[a]));
    for (const key of others.slice(MAX_PHONES - 1)) delete phones[key];
    save(phones);
    return token;
  }

  // -> the install id of the phone this token belongs to, or null.
  function idOfToken(token) {
    const wanted = Buffer.from(hashOf(token), 'hex');
    let found = null;
    for (const [id, phone] of Object.entries(read())) {
      const hash = Buffer.from(String(phone.hash || ''), 'hex');
      if (hash.length === wanted.length && crypto.timingSafeEqual(hash, wanted)) found = id;
    }
    return found;
  }

  function synced(id) {
    const phones = read();
    if (!phones[id] || (phones[id].synced_at && now() - phones[id].synced_at < SEEN_STEP_MS)) return;
    phones[id] = { ...phones[id], synced_at: now() };
    save(phones);
  }

  const list = () => Object.entries(read())
    .map(([id, phone]) => ({ id, name: phone.name, created_at: phone.created_at || null, synced_at: phone.synced_at || null }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id));

  // -> false when there is no such phone.
  function remove(id) {
    const phones = read();
    if (!Object.hasOwn(phones, id)) return false;
    delete phones[id];
    save(phones);
    return true;
  }

  return { issue, idOfToken, synced, list, remove };
}

let shared = null;
function getPhoneBookmarks() {
  if (!shared) shared = createPhoneBookmarks({ db: require('../db') });
  return shared;
}

module.exports = { createPhoneBookmarks, getPhoneBookmarks, PHONE_BOOKMARKS_KEY, MAX_PHONES };
