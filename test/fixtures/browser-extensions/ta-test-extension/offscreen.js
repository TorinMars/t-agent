// The offscreen document: copies text to the clipboard when the service worker asks.
// It also answers a ping, which shows that its script runs.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message && message.target === 'offscreen' && message.cmd === 'ping') { respond({ pong: location.pathname }); return false; }
  if (!message || message.target !== 'offscreen' || message.cmd !== 'copy') return false;
  navigator.clipboard.writeText(message.text).then(() => respond('copied'), error => respond(`failed: ${error.name}: ${error.message}`));
  return true;
});
