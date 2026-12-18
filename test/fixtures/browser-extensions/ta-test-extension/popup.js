// The popup page. The test calls window.cmd(...) from the main process to drive the service worker, and window.copyHere(text) to write to the
// clipboard from this extension page (no click: it needs the extension's clipboard permission).
window.cmd = message => chrome.runtime.sendMessage(message);
window.copyHere = text => navigator.clipboard.writeText(text).then(() => 'copied', error => `failed: ${error.name}: ${error.message}`);
document.getElementById('copy').addEventListener('click', () => window.copyHere('from the popup button'));
document.getElementById('heading').dataset.ready = 'yes';
