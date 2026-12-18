// Isolated-world content script: hands the URL that chrome.runtime.getURL gives for a use_dynamic_url resource to the page.
document.documentElement.dataset.probeGetUrl = chrome.runtime.getURL('probe-dyn.js');
