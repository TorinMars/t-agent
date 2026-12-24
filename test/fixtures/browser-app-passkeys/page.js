// Runs in the page's world. It keeps the browser's own functions for its fall-back, then replaces them by assignment. Everything it answers is made up.
(() => {
  const container = navigator.credentials;
  // Whether something was there before this script: an accessor on the object itself.
  const probe = window.__probe = { observerFirst: Boolean(Object.getOwnPropertyDescriptor(container, 'get')), answers: [] };
  const own = { create: container.create.bind(container), get: container.get.bind(container) };
  const bytes = text => new TextEncoder().encode(text).buffer;
  const answer = op => async options => {
    const { publicKey } = options;
    if (publicKey.timeout === 1) return own[op](options); // "use the browser instead"
    if (publicKey.timeout === 2) throw new DOMException('No passkey is saved for this site', 'NotAllowedError');
    const credential = { type: 'public-key', rawId: bytes('made-up-passkey-credential-id'), authenticatorAttachment: 'platform' };
    probe.answers.push(credential);
    return credential;
  };
  container.create = answer('create');
  container.get = answer('get');
})();
