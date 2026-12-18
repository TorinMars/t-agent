'use strict';
// Local pages for the Bitwarden check: a login form and a WebAuthn page, served on 127.0.0.1 (open them as http://localhost:<port>/...).
const http = require('node:http');

const PAGES = {
  '/login': `<!doctype html><meta charset="utf-8"><title>Login test</title>
<h1>Sign in to the test site</h1>
<form id="f" method="post" action="/submit" autocomplete="on">
  <label>Username <input id="user" name="username" type="text" autocomplete="username"></label><br>
  <label>Password <input id="pass" name="password" type="password" autocomplete="current-password"></label><br>
  <button id="go" type="submit">Sign in</button>
</form>`,
  '/submit': '<!doctype html><title>Submitted</title><p>submitted</p>',
  '/webauthn': `<!doctype html><meta charset="utf-8"><title>WebAuthn test</title>
<h1>WebAuthn test</h1>
<button id="create">Create passkey</button> <button id="get">Use passkey</button>
<pre id="out">idle</pre>
<script>
const out = t => { document.getElementById('out').textContent = t; };
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
let credId = null;
document.getElementById('create').onclick = async () => {
  try {
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Local test', id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'tester', displayName: 'Tester' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
      timeout: 60000, attestation: 'none' } });
    credId = cred.rawId; out('created ' + cred.type + ' id=' + b64(cred.rawId).slice(0, 16));
  } catch (e) { out('create failed: ' + e.name + ': ' + e.message); }
};
document.getElementById('get').onclick = async () => {
  try {
    const a = await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: location.hostname, userVerification: 'preferred', timeout: 60000 } });
    out('got ' + a.type + ' id=' + b64(a.rawId).slice(0, 16));
  } catch (e) { out('get failed: ' + e.name + ': ' + e.message); }
};
out('isSecureContext=' + isSecureContext + ' PublicKeyCredential=' + (typeof PublicKeyCredential));
</script>`,
};

function startServer(port = 0) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const body = PAGES[req.url.split('?')[0]];
      if (!body) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(body);
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { startServer };
