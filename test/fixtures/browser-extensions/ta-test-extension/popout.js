// The page the extension opens with chrome.windows.create. It answers messages sent to its tab, and checks the listeners of an extension page.
const seen = { updatedOnce: 0 };
const onceUpdated = (id, change, tab) => {
  if (change.status !== 'complete' || !String(tab.url).includes('nav=')) return;
  seen.updatedOnce += 1;
  chrome.tabs.onUpdated.removeListener(onceUpdated);
};
chrome.tabs.onUpdated.addListener(onceUpdated);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message) return false;
  if (message.cmd === 'ping') { respond({ pong: location.search }); return false; }
  if (message.cmd === 'page-state') { respond({ updatedOnce: seen.updatedOnce, has: chrome.tabs.onUpdated.hasListener(onceUpdated) }); return false; }
  if (message.cmd === 'current') {
    Promise.all([chrome.windows.getCurrent(), chrome.tabs.getCurrent()]).then(([win, tab]) => respond({ windowId: win.id, type: win.type, tabId: tab.id }));
    return true;
  }
  return false;
});
document.getElementById('heading').dataset.ready = 'yes';
