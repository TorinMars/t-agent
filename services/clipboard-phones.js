'use strict';
// The phones of the shared clipboard ("Phase 2: the Android app" in docs/design/shared-clipboard.md): which Android apps talk to this engine (the main
// engine, the only one a phone talks to) and each one's switch "Share this phone's clipboard". A phone is known by the random id its install made
// (header X-TA-Device); it is listed on the app's page next to the engines, as `phone:<id>`.
const { readState, writeState, isPlainObject } = require('./settings-sync-store');

// Device scope: it lists the phones paired with this engine.
const PHONES_KEY = 'clipboard_phones_v1';
const PREFIX = 'phone:';
const MAX_PHONES = 8;
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const SEEN_STEP_MS = 60 * 60 * 1000;
const ID = /^[A-Za-z0-9-]{1,64}$/;

const cleanName = value => [...String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, 60).join('');

// onChange(): a switch changed (the phone is woken to read it).
function createClipboardPhones({ db, now = Date.now, onChange = () => {} }) {
  const read = () => {
    const value = readState(db, PHONES_KEY);
    return isPlainObject(value) ? value : {};
  };
  // Keeps the newest MAX_PHONES that were seen in the last KEEP_MS (a reinstalled app has a new id, the old one goes by itself).
  const save = phones => {
    const kept = Object.entries(phones).filter(([, phone]) => now() - phone.seen_at < KEEP_MS).sort((a, b) => b[1].seen_at - a[1].seen_at).slice(0, MAX_PHONES);
    writeState(db, PHONES_KEY, Object.fromEntries(kept));
  };

  // A request of a phone: registers it, or notes its name and time (written at most once an hour). -> its { name, share }.
  function seen(id, name) {
    if (!ID.test(String(id || ''))) return null;
    const phones = read();
    const before = phones[id];
    const clean = cleanName(name) || (before && before.name) || 'Phone';
    if (!before || before.name !== clean || now() - before.seen_at > SEEN_STEP_MS) {
      phones[id] = { name: clean, share: before ? before.share !== false : true, seen_at: now() };
      save(phones);
      return { name: clean, share: phones[id].share };
    }
    return { name: before.name, share: before.share !== false };
  }
  const shares = id => { const phone = read()[id]; return !phone || phone.share !== false; };

  // The rows of the device list.
  const devices = () => Object.entries(read()).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name))).map(([id, phone]) => ({
    instance_id: `${PREFIX}${id}`, name: phone.name, self: false, online: true, supported: true, share: phone.share !== false, state: phone.share !== false ? 'running' : 'paused', error: '',
  }));

  // -> false when there is no such phone.
  function setShare(instanceId, share) {
    const id = String(instanceId).slice(PREFIX.length);
    const phones = read();
    if (!Object.hasOwn(phones, id)) return false;
    phones[id] = { ...phones[id], share };
    save(phones);
    onChange();
    return true;
  }

  return { seen, shares, devices, setShare };
}

const isPhoneDevice = instanceId => String(instanceId).startsWith(PREFIX);

let shared = null;
function getClipboardPhones() {
  if (!shared) shared = createClipboardPhones({ db: require('../db'), onChange: () => { require('./engine-events').emit('clipboard'); } });
  return shared;
}

module.exports = { createClipboardPhones, getClipboardPhones, isPhoneDevice, PHONES_KEY, MAX_PHONES };
