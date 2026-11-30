// The one translation between the passkey JSON of the server and the WebAuthn objects of the browser ("The page" in docs/design/passkey-login.md).
// The server sends and takes every binary field (challenge, user id, credential ids, clientDataJSON, ...) as base64url text; navigator.credentials
// wants and gives ArrayBuffers. Pure functions, no network and no DOM: the login page (public/js/auth.js) uses it as `window.TAPasskey`, the page
// shell imports it through scripts/h5-shell/passkey-codec.mjs (esbuild takes the CommonJS export), and test/passkey-codec.test.js runs it in Node.
(function (root, factory) {
  const codec = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = codec;
  else root.TAPasskey = codec;
}(typeof self !== 'undefined' ? self : this, () => {
  // base64url text (with or without padding) to an ArrayBuffer. Anything else is refused, so a wrong field shows up at once.
  function toBuffer(text) {
    if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(text)) throw new TypeError('PASSKEY_BAD_BASE64URL');
    const plain = text.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(plain + '='.repeat((4 - (plain.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  // An ArrayBuffer or a typed array / DataView to base64url text without padding.
  function fromBuffer(buffer) {
    let bytes;
    if (buffer instanceof ArrayBuffer) bytes = new Uint8Array(buffer);
    else if (ArrayBuffer.isView(buffer)) bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    else throw new TypeError('PASSKEY_BAD_BUFFER');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // The options of the server come either as `{ publicKey: {...} }` or as the inner object itself.
  const inner = options => (options && typeof options === 'object' && options.publicKey && typeof options.publicKey === 'object' ? options.publicKey : options || {});
  const descriptors = list => (Array.isArray(list) ? list.map(item => ({ ...item, type: item.type || 'public-key', id: toBuffer(item.id) })) : list);

  // POST .../register/options -> the `publicKey` of navigator.credentials.create().
  function creationOptions(options) {
    const source = inner(options);
    const out = { ...source, challenge: toBuffer(source.challenge) };
    if (source.user) out.user = { ...source.user, id: toBuffer(source.user.id) };
    if (source.excludeCredentials) out.excludeCredentials = descriptors(source.excludeCredentials);
    return out;
  }

  // POST .../login/options -> the `publicKey` of navigator.credentials.get().
  function requestOptions(options) {
    const source = inner(options);
    const out = { ...source, challenge: toBuffer(source.challenge) };
    if (source.allowCredentials) out.allowCredentials = descriptors(source.allowCredentials);
    return out;
  }

  const base = credential => ({ id: credential.id, rawId: fromBuffer(credential.rawId), type: credential.type || 'public-key' });

  // The PublicKeyCredential of create() -> the `credential` of POST .../register/verify.
  function creationResult(credential) {
    const response = credential.response;
    const out = { ...base(credential), response: { clientDataJSON: fromBuffer(response.clientDataJSON), attestationObject: fromBuffer(response.attestationObject) } };
    if (typeof response.getTransports === 'function') {
      try { const transports = response.getTransports(); if (Array.isArray(transports) && transports.length) out.response.transports = transports.slice(); } catch { /* none */ }
    }
    return out;
  }

  // The PublicKeyCredential of get() -> the `credential` of POST .../login/verify. A missing user handle is null.
  function assertionResult(credential) {
    const response = credential.response;
    return {
      ...base(credential),
      response: {
        clientDataJSON: fromBuffer(response.clientDataJSON),
        authenticatorData: fromBuffer(response.authenticatorData),
        signature: fromBuffer(response.signature),
        userHandle: response.userHandle && response.userHandle.byteLength ? fromBuffer(response.userHandle) : null,
      },
    };
  }

  // Whether this browser can make and use passkeys at all (a secure address is still the server's call: `usable`).
  function supported(win) {
    const w = win || (typeof window !== 'undefined' ? window : null);
    return Boolean(w && typeof w.PublicKeyCredential === 'function' && w.navigator && w.navigator.credentials
      && typeof w.navigator.credentials.get === 'function' && typeof w.navigator.credentials.create === 'function');
  }

  // A rejection of navigator.credentials that is the person saying no (closed the sheet, timed out, another request took over): nothing to report.
  const cancelled = error => Boolean(error && (error.name === 'NotAllowedError' || error.name === 'AbortError'));

  return { toBuffer, fromBuffer, creationOptions, requestOptions, creationResult, assertionResult, supported, cancelled };
}));
