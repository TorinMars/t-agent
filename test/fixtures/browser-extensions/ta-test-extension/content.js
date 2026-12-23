// The content script: marks the page and tells the service worker it ran.
document.documentElement.setAttribute('data-ta-test-extension', 'content-ran');
chrome.runtime.sendMessage({ cmd: 'content', url: location.href, title: document.title });
// The test sends commands to the service worker through the page (window.postMessage), so no popup has to stay open.
window.addEventListener('message', event => {
  if (event.source !== window || !event.data || !event.data.taCmd) return;
  const reply = result => window.postMessage({ taReply: event.data.taId, result }, '*');
  chrome.runtime.sendMessage(event.data.taCmd).then(reply, error => reply({ error: String(error && error.message ? error.message : error) }));
});
