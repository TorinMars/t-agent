(() => {
  // The login page may live at /auth or under a hidden login entrance; API and page share the same prefix.
  const base = location.pathname.replace(/\/+$/, '').replace(/\/setup$/, '').replace(/^\/auth\/login$/, '/auth');
  const isSetupPage = /\/setup\/?$/.test(location.pathname);
  const content = document.getElementById('auth-content');
  const title = document.getElementById('auth-title');
  const description = document.getElementById('auth-description');
  const errorNode = document.getElementById('auth-error');
  // After logging in the page goes to `/` (the one page for computers and phones), or back to `/h5` when that address asked: an iPhone Home Screen app
  // starts at /h5 and stays there. `/web` (the old page) leads to `/`, anything else to a bare `/`. The query of a page address is kept, so a link with a
  // parameter (`/web?openTerminal=…`) keeps it. The same rule as `safeReturnTo` in services/client-auth.js; the path is always one of ours.
  const returnTo = (requested => {
    const pages = { '/': '/', '/web': '/', '/h5': '/h5' };
    if (typeof requested !== 'string' || !requested.startsWith('/') || requested.startsWith('//') || requested.includes('\\')) return '/';
    let url;
    try { url = new URL(requested, 'http://return.invalid'); } catch { return '/'; }
    const page = url.origin === 'http://return.invalid' && Object.prototype.hasOwnProperty.call(pages, url.pathname) ? pages[url.pathname] : '';
    if (!page) return '/';
    return url.search && url.search.length <= 2000 ? page + url.search : page;
  })(new URLSearchParams(location.search).get('return_to'));
  const messages = {
    AUTH_CODE_INVALID: 'The code is invalid or already used. Wait for the next code, or use an unused recovery code.',
    AUTHENTICATOR_BINDING_REQUIRED: 'You must bind an authenticator before using this.',
    AUTH_RATE_LIMITED: 'Too many attempts. Try again in 15 minutes.',
    SESSION_SECRET_TOO_WEAK: 'Insecure configuration: set SESSION_SECRET to a random key of at least 32 characters and restart the service.',
    AUTH_SETUP_EXPIRED: 'The binding info has expired. Refresh the page to generate it again.',
    AUTH_SETUP_CHANGED: 'The binding state changed. Refresh the page and verify again.',
    AUTH_REQUIRED: 'Log in with your current authenticator first.',
    LOCAL_ACCESS_REQUIRED: '“Local access only” can only be chosen on the server itself: open http://127.0.0.1:PORT/ in a browser on that machine, then choose it.',
    AUTH_RECENT_VERIFICATION_REQUIRED: 'Before replacing the authenticator, verify with the current code or a recovery code.',
    HANDOVER_USED: 'The sign-in from your other device was already used. Log in with your code here.',
    HANDOVER_EXPIRED: 'The sign-in from your other device took too long. Log in with your code here.',
    HANDOVER_OFF: 'This device does not accept sign-in from linked devices. Log in with your code here.',
    HANDOVER_CODE_REQUIRED: 'This device asks for its own code. Log in with your code here.',
  };
  // A sign-in handed over by a linked device ("One login for linked engines" in docs/design/failover-and-one-login.md): the other device's page opened
  // this one with `#handover=<token>&n=<nonce>`. The fragment is taken off the address at once (it never reaches a server, history or a Referer), and
  // the token is used only when this browser is not signed in here already.
  const handover = (() => {
    const hash = typeof location.hash === 'string' ? location.hash : '';
    const params = new URLSearchParams(hash.replace(/^#/, ''));
    const token = params.get('handover');
    const nonce = params.get('n');
    if (hash && typeof history !== 'undefined') history.replaceState(null, '', location.pathname + location.search);
    return token && nonce ? { token, nonce } : null;
  })();

  // The id of this browser (`TALocalKeys.deviceId()`, public/js/local-keys.js) goes with every request, so the login is tied to this device in
  // the access log ("Devices and sign-ins" in docs/design/page-files-and-settings.md).
  function deviceHeader() {
    try { const id = window.TALocalKeys && window.TALocalKeys.deviceId ? window.TALocalKeys.deviceId() : ''; return id ? { 'X-TA-Device': id } : {}; } catch { return {}; }
  }
  async function request(url, body) {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...deviceHeader() },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || 'AUTH_OPERATION_FAILED'); error.status = response.status; throw error; }
    return data;
  }
  // The 6-digit code fields: whatever is typed, pasted or autofilled ("123 456", "123-456") is cut down to its digits, at most 6. The field has no `maxlength`
  // (the browser would cut "123 456" to "123 45" before this runs). Recovery codes are another format and are never cleaned.
  const codeDigits = text => String(text).replace(/\D/g, '').slice(0, 6);
  function keepDigits(input) {
    input.addEventListener('input', () => { const clean = codeDigits(input.value); if (input.value !== clean) input.value = clean; });
  }
  // The one-time marker of a sign-in with an authenticator code (not a passkey, a recovery code or a hand-over): the page offers a passkey once after it
  // ("Sign in faster next time", scripts/h5-shell/passkey-hint.mjs). Kept in this tab only, read and removed by the page at start.
  function markCodeLogin() {
    try { if (window.TALocalKeys) window.TALocalKeys.set('ta-code-login', '1', 'session'); } catch { /* storage blocked: no hint */ }
  }
  // Six digits submit the form by themselves (typed, pasted or autofilled), once per value: a refused code is not sent again until the field changes.
  // `active()` is false in recovery-code mode, which never submits by itself. The button stays for people who prefer it.
  function autoSubmit(input, form, active = () => true) {
    let sent = null;
    form.addEventListener('submit', () => { sent = codeDigits(input.value); });
    input.addEventListener('input', () => {
      if (!active()) return;
      const digits = codeDigits(input.value);
      if (digits.length < 6) { sent = null; return; }
      if (digits !== sent && input.value === digits && !input.disabled && typeof form.requestSubmit === 'function') form.requestSubmit();
    });
  }
  // After a wrong code the field takes the focus with its content selected, so the next code replaces it.
  function reselect(field) {
    if (!field) return;
    if (typeof field.focus === 'function') field.focus();
    if (typeof field.select === 'function') field.select();
  }
  async function run(form, action, field) {
    const buttons = form.querySelectorAll('button');
    buttons.forEach(button => { button.disabled = true; });
    errorNode.hidden = true;
    let failed = false;
    try { await action(); }
    catch (error) { errorNode.textContent = messages[error.message] || 'Connection failed. Check your network and retry.'; errorNode.hidden = false; failed = true; }
    finally { buttons.forEach(button => { button.disabled = false; }); }
    if (failed) reselect(field); // after the buttons are enabled again, so the focus is not lost on a disabled control
  }

  // "Sign in with a passkey" ("The page" in docs/design/passkey-login.md): drawn above the code form only when this address has a passkey the server
  // can check (`passkeys` of GET <login path>/status) and this browser has WebAuthn; never on the page that replaces the authenticator.
  const KEY_ICON = '<svg class="passkey-icon" viewBox="0 0 1024 1024" width="22" height="22" aria-hidden="true" focusable="false"><path fill="currentColor" d="M608 112c-167.9 0-304 136.1-304 304 0 70.3 23.9 135 63.9 186.5l-41.1 41.1-62.3-62.3a8.15 8.15 0 00-11.4 0l-39.8 39.8a8.15 8.15 0 000 11.4l62.3 62.3-44.9 44.9-62.3-62.3a8.15 8.15 0 00-11.4 0l-39.8 39.8a8.15 8.15 0 000 11.4l62.3 62.3-65.3 65.3a8.03 8.03 0 000 11.3l42.3 42.3c3.1 3.1 8.2 3.1 11.3 0l253.6-253.6A304.06 304.06 0 00608 720c167.9 0 304-136.1 304-304S775.9 112 608 112zm161.2 465.2C726.2 620.3 668.9 644 608 644c-60.9 0-118.2-23.7-161.2-66.8-43.1-43-66.8-100.3-66.8-161.2 0-60.9 23.7-118.2 66.8-161.2 43-43.1 100.3-66.8 161.2-66.8 60.9 0 118.2 23.7 161.2 66.8 43.1 43 66.8 100.3 66.8 161.2 0 60.9-23.7 118.2-66.8 161.2z"/></svg>';
  let passkeys = { count: 0, usable: false };
  const passkeyShown = reauthenticate => !reauthenticate && passkeys.count > 0 && passkeys.usable === true
    && typeof window.TAPasskey !== 'undefined' && window.TAPasskey.supported(window);

  async function passkeySignIn(button, note) {
    button.disabled = true;
    note.hidden = true;
    errorNode.hidden = true;
    try {
      const options = await request(base + '/passkey/login/options', {});
      let credential;
      try { credential = await navigator.credentials.get({ publicKey: TAPasskey.requestOptions(options) }); }
      catch (error) { if (TAPasskey.cancelled(error)) return; throw error; } // closed by the person: the button simply comes back
      if (!credential) return;
      const data = await request(base + '/passkey/login/verify', { credential: TAPasskey.assertionResult(credential), return_to: returnTo });
      location.replace(data.redirect);
    } catch (error) {
      note.textContent = error.status === 429 || error.message === 'AUTH_RATE_LIMITED' ? messages.AUTH_RATE_LIMITED : 'Passkey sign-in failed. Use the code instead.';
      note.hidden = false;
    } finally { button.disabled = false; }
  }

  function showLogin(reauthenticate = false) {
    title.textContent = reauthenticate ? 'Verify, then replace the authenticator' : 'Log in with your authenticator';
    description.textContent = 'Enter the 6-digit code for T-Agent from your authenticator, or an unused recovery code.';
    const withPasskey = passkeyShown(reauthenticate);
    const passkeyPart = withPasskey ? `<div class="passkey-part"><button type="button" id="passkey-signin" class="passkey-button">${KEY_ICON}<span>Sign in with a passkey</span></button><p id="passkey-error" role="alert" hidden></p><div class="auth-divider" role="separator"><span>or use a code</span></div></div>` : '';
    // With a passkey button first, the code field does not take the focus (a phone would open its keyboard over the button).
    content.innerHTML = `${passkeyPart}<form id="login-form"><label for="login-code" id="login-code-label">6-digit code</label><input id="login-code" name="code" autocomplete="one-time-code" inputmode="numeric" autocapitalize="none" spellcheck="false" required${withPasskey ? '' : ' autofocus'}><button type="submit">Verify and continue</button><button type="button" class="secondary" id="toggle-recovery">Use recovery code</button></form>`;
    if (withPasskey) {
      const button = document.getElementById('passkey-signin');
      button.addEventListener('click', () => void passkeySignIn(button, document.getElementById('passkey-error')));
    }
    const form = document.getElementById('login-form');
    const codeInput = document.getElementById('login-code');
    let recoveryMode = false;
    codeInput.addEventListener('input', () => { if (!recoveryMode) { const clean = codeDigits(codeInput.value); if (codeInput.value !== clean) codeInput.value = clean; } });
    autoSubmit(codeInput, form, () => !recoveryMode);
    document.getElementById('toggle-recovery').addEventListener('click', event => {
      recoveryMode = !recoveryMode;
      const input = document.getElementById('login-code');
      input.value = '';
      if (recoveryMode) input.maxLength = 17; else input.removeAttribute('maxlength');
      input.setAttribute('inputmode', recoveryMode ? 'text' : 'numeric');
      input.setAttribute('autocomplete', recoveryMode ? 'off' : 'one-time-code');
      document.getElementById('login-code-label').textContent = recoveryMode ? 'One-time recovery code' : '6-digit code';
      event.target.textContent = recoveryMode ? 'Use authenticator code' : 'Use recovery code';
      input.focus();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      run(form, async () => {
        const entered = codeInput.value.trim();
        const data = await request(base + '/login', { code: recoveryMode ? entered : codeDigits(entered) || entered, return_to: returnTo });
        if (!recoveryMode && !reauthenticate) markCodeLogin();
        if (reauthenticate) await startSetup();
        else location.replace(data.redirect);
      }, codeInput);
    });
  }

  function showRecovery(data) {
    title.textContent = 'Bound. Please save your recovery codes';
    description.textContent = 'Recovery codes are shown only once and each can be used once. If you lose your authenticator, use a recovery code to log in and bind again.';
    content.innerHTML = `<label for="recovery-codes">One-time recovery code</label><textarea id="recovery-codes" class="recovery-codes" readonly></textarea><button type="button" class="secondary" id="download-codes">Download recovery codes</button><label class="saved-check"><input type="checkbox" id="saved-codes">I have saved the recovery codes somewhere safe</label><button id="continue" type="button" disabled>Open workspace</button>`;
    document.getElementById('recovery-codes').value = data.recovery_codes.join('\n');
    document.getElementById('download-codes').addEventListener('click', () => {
      const blob = new Blob([`${typeof I18n !== 'undefined' ? I18n.t('T-Agent one-time recovery codes\nKeep them safe; each code can be used only once.') : 'T-Agent one-time recovery codes\nKeep them safe; each code can be used only once.'}\n\n${data.recovery_codes.join('\n')}\n`], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = 't-agent-recovery-codes.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    document.getElementById('saved-codes').addEventListener('change', event => { document.getElementById('continue').disabled = !event.target.checked; });
    document.getElementById('continue').addEventListener('click', () => location.replace(data.redirect));
  }

  async function startSetup() {
    let data;
    try { data = await request(base + '/setup/start', {}); }
    catch (error) {
      if (error.message === 'AUTH_RECENT_VERIFICATION_REQUIRED') { showLogin(true); return; }
      throw error;
    }
    title.textContent = data.replacing ? 'Bind a new authenticator' : 'Bind an authenticator';
    description.textContent = 'Scan the QR code with Google Authenticator, Microsoft Authenticator or another authenticator. On the same phone, tap to open your authenticator or enter the key below manually.';
    content.innerHTML = `<img id="binding-qr" class="qr" alt="Authenticator binding QR code"><a id="open-authenticator" class="auth-link">Open in authenticator</a><label>Add key manually (time-based)</label><code id="binding-secret" class="secret"></code><p class="hint">Account: T-Agent; 6 digits, refreshed every 30 seconds. The binding info is valid for 10 minutes.</p><form id="binding-form"><label for="binding-code">6-digit code from your authenticator</label><input id="binding-code" name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" required><button type="submit">Verify and finish binding</button></form>`;
    document.getElementById('binding-qr').src = data.qr;
    document.getElementById('binding-secret').textContent = data.secret;
    document.getElementById('open-authenticator').href = data.uri;
    const form = document.getElementById('binding-form');
    const bindingCode = document.getElementById('binding-code');
    keepDigits(bindingCode);
    autoSubmit(bindingCode, form);
    form.addEventListener('submit', event => {
      event.preventDefault();
      run(form, async () => showRecovery(await request(base + '/setup/confirm', { code: codeDigits(bindingCode.value), return_to: returnTo })), bindingCode);
    });
  }

  // First open after a fresh install: choose the access mode.
  function showModeChoice() {
    title.textContent = 'Choose an access mode';
    description.textContent = 'Installation is done. Choose how to access T-Agent; you can change it any time under Settings → Account and security.';
    content.innerHTML = `<div class="mode-options">
      <button type="button" class="mode-option" id="mode-remote"><strong>Authenticator + allow external access</strong><span>Log in with authenticator codes; phones, other computers and remote clients can connect. Requires binding an authenticator first.</span></button>
      <button type="button" class="mode-option" id="mode-local"><strong>Local access only · no verification</strong><span>Only accepts access from this machine (127.0.0.1) with no code; other devices and remote clients cannot connect.</span></button>
    </div>`;
    const choose = mode => run(content, async () => {
      const data = await request(base + '/mode', { mode });
      if (mode === 'remote') await startSetup();
      else location.replace(data.redirect || '/');
    });
    document.getElementById('mode-remote').addEventListener('click', () => choose('remote'));
    document.getElementById('mode-local').addEventListener('click', () => choose('local'));
  }

  async function redeemHandover() {
    title.textContent = 'Signing in';
    description.textContent = 'Signing in with your login on your other device…';
    try {
      const data = await request(base + '/handover', { token: handover.token, nonce: handover.nonce, return_to: returnTo });
      location.replace(data.redirect);
    } catch (error) {
      showLogin(false);
      errorNode.textContent = messages[error.message] || 'The sign-in from your other device was not accepted. Log in with your code here.';
      errorNode.hidden = false;
    }
  }

  async function init() {
    try {
      const status = await request(base + '/status');
      if (status.passkeys && typeof status.passkeys === 'object') passkeys = { count: Number(status.passkeys.count) || 0, usable: status.passkeys.usable === true };
      if (status.mode === 'unset') showModeChoice();
      else if (!status.bound) {
        title.textContent = 'An authenticator is required';
        description.textContent = 'Scan the QR code below with your authenticator to bind it for the first time, or run node scripts/client-auth-setup.js in a terminal on the Client server. Works locally or remotely; no initial password or setup code is needed.';
        content.innerHTML = '';
        await startSetup();
      } else if (isSetupPage && status.authenticated) {
        title.textContent = 'Replace authenticator';
        description.textContent = 'Once the new binding completes, the old authenticator and all old recovery codes stop working, and other devices must log in again.';
        content.innerHTML = '<button type="button" id="replace-authenticator">Start binding a new authenticator</button><a id="cancel-setup" class="auth-link">Back to workspace</a>';
        document.getElementById('cancel-setup').href = returnTo;
        document.getElementById('replace-authenticator').addEventListener('click', () => run(content, () => startSetup()));
      } else if (status.authenticated) location.replace(returnTo);
      else if (handover && !isSetupPage) await redeemHandover();
      else showLogin(isSetupPage);
    } catch (error) { errorNode.textContent = messages[error.message] || 'Could not check the binding status. Refresh and retry.'; errorNode.hidden = false; }
  }
  init();
})();
