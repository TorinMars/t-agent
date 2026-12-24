'use strict';
// The observer of the passkey requests of pages ("Passkey requests" in docs/design/browser-app-diagnostics.md). Registered on the profile's session
// only while the debug log is on (debug-log-host.js), and it installs into web pages only. A preload runs before any script of the page and
// before an extension's content script in the main world at document_start (which replaces navigator.credentials.create and get), so the accessors
// below see the page's call whichever function is installed. Frames: preloads run in the main frame only.
const { contextBridge, ipcRenderer } = require('electron');

// Runs in the page's own world (executeInMainWorld sends its text there): self-contained, and it never throws into the page. It changes nothing the
// page or an extension gets: the same arguments and `this`, the same result or rejection. `report` receives no name, challenge or key; credential
// ids go to the main process as hex, only to be hashed there (webauthn-shape.js).
function observe(report) {
  try {
    const container = navigator.credentials;
    if (!container) return; // not a secure context
    const later = window.setTimeout.bind(window);
    const apply = Reflect.apply;
    const Bytes = Uint8Array;
    const clock = () => performance.now();
    const hex = source => {
      try {
        const bytes = ArrayBuffer.isView(source) ? new Bytes(source.buffer, source.byteOffset, source.byteLength) : new Bytes(source);
        if (!bytes.length || bytes.length > 2048) return null;
        let out = '';
        for (let i = 0; i < bytes.length; i += 1) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        return out;
      } catch { return null; }
    };
    const idsOf = list => (Array.isArray(list) ? list : []);
    // What must not come back inside an error's message: the names, and the bytes of the request in the usual encodings.
    const secretsOf = publicKey => {
      const out = [];
      try {
        const user = publicKey.user || {};
        for (const text of [user.name, user.displayName]) if (typeof text === 'string' && text.length > 1) out.push(text);
        for (const source of [publicKey.challenge, user.id, ...idsOf(publicKey.allowCredentials).map(item => item && item.id), ...idsOf(publicKey.excludeCredentials).map(item => item && item.id)]) {
          const found = hex(source);
          if (!found) continue;
          const binary = String.fromCharCode(...found.match(/../g).map(pair => parseInt(pair, 16)));
          const base64 = btoa(binary);
          out.push(found, found.toUpperCase(), base64, base64.replace(/=+$/, ''), base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
          if (/^[\x20-\x7e]{3,}$/.test(binary)) out.push(binary);
        }
      } catch { /* what could be read */ }
      return out;
    };
    const messageOf = (message, secrets) => {
      let out = String(message || '').slice(0, 2000);
      for (const secret of secrets.sort((a, b) => b.length - a.length)) out = out.split(secret).join('<redacted>');
      // Any long run that could be an id or a key.
      return out.replace(/[A-Za-z0-9+/_=-]{16,}/g, word => (/[0-9]/.test(word) || (/[a-z]/.test(word) && /[A-Z]{2}|^[A-Z]/.test(word)) ? '<redacted>' : word)).slice(0, 300);
    };

    const pending = new Set(); // the calls of the page that have not settled
    const send = record => {
      if (record.done) return;
      record.done = true;
      pending.delete(record);
      try { report({ ...record.data, ms: Math.round(clock() - record.start) }); } catch { /* nothing to tell */ }
    };
    const begin = (op, own, options) => {
      const publicKey = options && options.publicKey;
      if (!publicKey) return null; // a password or another kind of credential: not ours
      // An extension hands a call on with the same options, to the browser's own function or to another extension's: the same request.
      for (const record of pending) {
        if (record.replaced && record.data.op === op && (record.options === options || record.publicKey === publicKey || (record.challenge && record.challenge === publicKey.challenge))) {
          if (own && record.data.handledBy === 'extension') { record.data.handledBy = 'browser'; record.data.passedOn = true; }
          return null;
        }
      }
      const data = { op, handledBy: own ? 'browser' : 'extension', userVerification: undefined };
      const record = { data, replaced: !own, options, publicKey, challenge: publicKey.challenge, start: clock(), done: false, secrets: secretsOf(publicKey) };
      if (op === 'get') {
        const list = idsOf(publicKey.allowCredentials);
        data.rpId = typeof publicKey.rpId === 'string' ? publicKey.rpId : null;
        data.allow = list.length;
        data.allowed = list.slice(0, 20).map(item => hex(item && item.id));
        data.mediation = options.mediation;
        data.userVerification = publicKey.userVerification;
      } else {
        const selection = publicKey.authenticatorSelection || {};
        data.rpId = publicKey.rp && typeof publicKey.rp.id === 'string' ? publicKey.rp.id : null;
        data.residentKey = selection.residentKey;
        data.requireResidentKey = selection.requireResidentKey;
        data.userVerification = selection.userVerification;
        data.attachment = selection.authenticatorAttachment;
        data.exclude = idsOf(publicKey.excludeCredentials).length;
        data.algorithms = idsOf(publicKey.pubKeyCredParams).slice(0, 10).map(item => item && item.alg).filter(alg => typeof alg === 'number');
      }
      // The words are read once, as text: nothing of an object of the page goes over the bridge.
      for (const key of ['mediation', 'userVerification', 'residentKey', 'attachment']) if (typeof data[key] !== 'string') delete data[key];
      if (typeof data.requireResidentKey !== 'boolean') delete data.requireResidentKey;
      pending.add(record);
      later(() => { if (!record.done) { record.data.outcome = 'pending'; send(record); } }, 120000);
      return record;
    };
    const succeeded = (record, value) => {
      try {
        record.data.outcome = 'ok';
        if (value) {
          record.data.id = hex(value.rawId);
          if (typeof value.authenticatorAttachment === 'string') record.data.resultAttachment = value.authenticatorAttachment;
        }
      } catch { /* an odd result: the outcome stays */ }
      send(record);
    };
    const failed = (record, error) => {
      try {
        record.data.outcome = String((error && error.name) || 'Error').slice(0, 40);
        record.data.errorMessage = messageOf(error && error.message, record.secrets);
      } catch { record.data.outcome = 'Error'; }
      send(record);
    };

    for (const op of ['create', 'get']) {
      const browsers = container[op];
      if (typeof browsers !== 'function') continue;
      const wrappers = new WeakMap(); // one wrapper per function, so a reference taken before an assignment keeps calling what it meant
      const wrap = target => {
        if (typeof target !== 'function') return target;
        let wrapper = wrappers.get(target);
        if (wrapper) return wrapper;
        wrapper = function (...args) {
          let record = null;
          try { record = begin(op, target === browsers, args[0]); } catch { record = null; }
          let result;
          try { result = apply(target, this, args); } catch (error) { if (record) failed(record, error); throw error; }
          if (!record) return result;
          if (!result || typeof result.then !== 'function') { succeeded(record, result); return result; }
          return result.then(value => { succeeded(record, value); return value; }, error => { failed(record, error); throw error; });
        };
        wrappers.set(target, wrapper);
        wrappers.set(wrapper, wrapper); // assigned back: not wrapped again
        return wrapper;
      };
      let current = browsers;
      Object.defineProperty(container, op, { configurable: true, enumerable: true, get: () => wrap(current), set: value => { current = value; } });
    }
  } catch { /* the page stays as it was */ }
}

if (/^https?:$/.test(window.location.protocol)) {
  try {
    contextBridge.executeInMainWorld({ func: observe, args: [observation => ipcRenderer.send('passkeys:observed', observation)] });
  } catch { /* nothing is recorded on this page */ }
}
