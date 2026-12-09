// The sign-in page of the iPhone and Android apps (public/app-pair.html; "Pairing" in docs/design/ios-app.md). The app opens
// `<login path>/app-pair#code=<code>` with the one-time code it scanned; this posts the code to `<login path>/app-pair` (same origin, so the login
// cookie lands in the app's web view) and goes to the page. The code leaves the address bar and the history at once. An engine that is not the main
// one refuses (409 APP_MAIN_ENGINE_ONLY, "Phone apps" in "Main engine" of docs/design/settings-sync.md): the page names the main engine.
(() => {
  const t = text => (window.I18n && typeof window.I18n.t === 'function' ? window.I18n.t(text) : text);
  const base = location.pathname.replace(/\/+$/, '').replace(/\/app-pair$/, '');
  const code = new URLSearchParams(location.hash.slice(1)).get('code') || '';
  try { history.replaceState(null, '', location.pathname); } catch { /* an old browser keeps the fragment; the code works once anyway */ }
  const messages = {
    APP_PAIR_CODE_INVALID: 'This code was used already or has expired. Make a new one on your computer: Settings › Apps.',
    APP_PAIR_NOT_AVAILABLE: 'This T-Agent has no login to sign in to: turn on access with an authenticator first.',
  };
  const mainOnly = name => `The T-Agent app works only with ${name}, the main engine. Make a pairing code in Settings › Apps on ${name} and scan it.`;
  function show(error, main) {
    document.getElementById('pair-title').textContent = t('Could not sign in');
    document.getElementById('pair-description').textContent = '';
    const node = document.getElementById('pair-error');
    const name = main && typeof main.name === 'string' && main.name ? main.name.slice(0, 80) : '';
    node.textContent = t(error === 'APP_MAIN_ENGINE_ONLY' && name ? mainOnly(name) : messages[error] || 'Could not sign in. Try again with a new code.');
    node.hidden = false;
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) { show('APP_PAIR_CODE_INVALID'); return; }
  fetch(`${base}/app-pair`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify({ code }),
  }).then(async response => {
    const answer = await response.json().catch(() => ({}));
    if (response.ok && answer.success) location.replace(answer.redirect || '/');
    else show(answer.error, answer.main);
  }).catch(() => show(''));
})();
