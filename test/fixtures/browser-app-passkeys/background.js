// A made-up password manager: like the real ones it replaces navigator.credentials in the page's own world, from a script registered at document_start.
chrome.scripting.registerContentScripts([{ id: 'passkeys', matches: ['http://localhost/*'], js: ['page.js'], runAt: 'document_start', world: 'MAIN' }])
  .catch(() => {});
// Ordinary lines of an extension: the diagnostics leave them out, the debug log keeps them.
setInterval(() => {
  console.log('ta-debuglog worker log token=made-up-token-value');
  console.info('ta-debuglog worker info');
  console.debug('ta-debuglog worker debug');
}, 700);
