// The content script: marks the page and tells the service worker it ran.
document.documentElement.setAttribute('data-ta-test-extension', 'content-ran');
chrome.runtime.sendMessage({ cmd: 'content', url: location.href, title: document.title });
