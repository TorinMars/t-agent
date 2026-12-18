// The offscreen document: copies text to the clipboard when the service worker asks.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || message.target !== 'offscreen' || message.cmd !== 'copy') return false;
  navigator.clipboard.writeText(message.text).then(() => respond('copied'), error => respond(`failed: ${error.name}: ${error.message}`));
  return true;
});
