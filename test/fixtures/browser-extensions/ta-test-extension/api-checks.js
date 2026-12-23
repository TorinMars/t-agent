// Commands of the service worker for test/browser-app-extension-api-electron.test.js: events and their listeners, webRequest, the offscreen
// document and the windows the extension opens.
const navigated = url => String(url || '').includes('nav=');
const seen = { navigationOnce: 0, updatedOnce: 0, twice: 0, windowsRemoved: [], tabsRemoved: [] };

const onceNavigation = details => {
  if (details.frameId !== 0 || !navigated(details.url)) return;
  seen.navigationOnce += 1;
  chrome.webNavigation.onCompleted.removeListener(onceNavigation);
};
const onceUpdated = (id, change, tab) => {
  if (change.status !== 'complete' || !navigated(tab.url)) return;
  seen.updatedOnce += 1;
  chrome.tabs.onUpdated.removeListener(onceUpdated);
};
const twice = details => { if (details.frameId === 0 && navigated(details.url)) seen.twice += 1; };

chrome.windows.onRemoved.addListener(id => seen.windowsRemoved.push(id));
chrome.tabs.onRemoved.addListener(id => seen.tabsRemoved.push(id));

// Every webRequest event, for the addresses with "wr=".
const requests = {};
const record = name => details => { if (details.url.includes('wr=')) (requests[name] = requests[name] || []).push(details.url.replace(/^.*wr=/, '')); };
const ALL = { urls: ['http://127.0.0.1/*'] };
for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onAuthRequired', 'onBeforeRedirect', 'onResponseStarted', 'onCompleted', 'onErrorOccurred']) {
  try { chrome.webRequest[name].addListener(record(name), ALL); } catch (error) { requests[`${name}-failed`] = [String(error.message)]; }
}

self.apiChecks = {
  'listen-start': () => {
    const event = chrome.webNavigation.onCompleted;
    const before = [event.hasListener(onceNavigation), event.hasListener(twice)];
    event.addListener(onceNavigation);
    event.addListener(twice);
    event.addListener(twice);
    chrome.tabs.onUpdated.addListener(onceUpdated);
    return { before, after: [event.hasListener(onceNavigation), event.hasListener(twice), chrome.tabs.onUpdated.hasListener(onceUpdated)] };
  },
  'listen-state': () => ({
    navigationOnce: seen.navigationOnce, updatedOnce: seen.updatedOnce, twice: seen.twice,
    has: [chrome.webNavigation.onCompleted.hasListener(onceNavigation), chrome.webNavigation.onCompleted.hasListener(twice), chrome.tabs.onUpdated.hasListener(onceUpdated)],
  }),
  // One removal takes away a function that was added twice; adding it again after that works.
  'listen-stop': () => { chrome.webNavigation.onCompleted.removeListener(twice); return { has: chrome.webNavigation.onCompleted.hasListener(twice) }; },
  'listen-again': () => { chrome.webNavigation.onCompleted.addListener(twice); return { has: chrome.webNavigation.onCompleted.hasListener(twice) }; },
  requests: () => ({ requests }),
  'offscreen-open': async () => {
    const before = await chrome.offscreen.hasDocument();
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['DOM_PARSER'], justification: 'A test' });
    const answer = await chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'ping' });
    return { before, open: await chrome.offscreen.hasDocument(), answer };
  },
  'offscreen-close': async () => { await chrome.offscreen.closeDocument(); return { open: await chrome.offscreen.hasDocument() }; },
  'window-create': async message => ({ win: (await chrome.windows.create(message.details)) || null }),
  'window-get': async message => ({ win: await chrome.windows.get(message.id, { populate: true }) }),
  'window-all': async () => ({ windows: await chrome.windows.getAll({ populate: true }) }),
  'window-update': async message => ({ win: await chrome.windows.update(message.id, message.props) }),
  'window-remove': async message => { await chrome.windows.remove(message.id); return { ok: true }; },
  'window-removed': () => ({ windows: seen.windowsRemoved, tabs: seen.tabsRemoved }),
  'tab-message': async message => ({ answer: await chrome.tabs.sendMessage(message.id, { cmd: message.ask }) }),
  'tab-create': async message => ({ tab: await chrome.tabs.create({ url: message.url }) }),
};
