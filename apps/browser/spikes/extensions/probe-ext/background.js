// Calls the chrome.* APIs that the Bitwarden extension depends on and logs one "PROBE:{json}" line per step (the loader collects them).
const out = (step, value) => console.log('PROBE:' + JSON.stringify({ step, ...value }));
const attempt = async (step, run) => {
  try { out(step, { ok: true, result: JSON.stringify(await run() ?? null).slice(0, 300) }); }
  catch (e) { out(step, { ok: false, error: String(e && e.message || e).slice(0, 300) }); }
};
const NAMESPACES = ['runtime', 'tabs', 'windows', 'storage', 'alarms', 'idle', 'offscreen', 'sidePanel', 'scripting', 'webNavigation', 'webRequest', 'notifications', 'contextMenus', 'action', 'browserAction', 'i18n', 'permissions', 'commands', 'privacy', 'cookies', 'declarativeNetRequest', 'extension', 'management', 'identity', 'webAuthenticationProxy', 'clipboard', 'system', 'downloads', 'history', 'bookmarks', 'omnibox', 'tts', 'power', 'proxy', 'topSites', 'sessions'];

async function run() {
  out('namespaces', { present: NAMESPACES.filter(n => typeof chrome[n] !== 'undefined'), missing: NAMESPACES.filter(n => typeof chrome[n] === 'undefined') });
  out('globals', { crypto_subtle: !!(self.crypto && crypto.subtle), indexedDB: typeof indexedDB !== 'undefined', navigator_locks: !!(navigator && navigator.locks), wasm: typeof WebAssembly !== 'undefined', fetch: typeof fetch, BroadcastChannel: typeof BroadcastChannel, storage_session: !!(chrome.storage && chrome.storage.session), storage_managed: !!(chrome.storage && chrome.storage.managed), runtime_getContexts: typeof chrome.runtime.getContexts, scripting_registerContentScripts: !!(chrome.scripting && chrome.scripting.registerContentScripts) });
  const tab = (await chrome.tabs.query({})).find(t => /^http:\/\/(localhost|127\.0\.0\.1)/.test(t.url || ''));
  out('tab', { id: tab && tab.id, url: tab && tab.url });
  await attempt('tabs.query all', async () => (await chrome.tabs.query({})).length);
  await attempt('windows.getAll', async () => (await chrome.windows.getAll()).length);
  await attempt('storage.local set/get', async () => { await chrome.storage.local.set({ a: 1 }); return chrome.storage.local.get('a'); });
  await attempt('storage.session set/get', async () => { await chrome.storage.session.set({ a: 1 }); return chrome.storage.session.get('a'); });
  await attempt('storage.managed get', async () => chrome.storage.managed.get(null));
  await attempt('alarms.create', async () => { chrome.alarms.create('x', { delayInMinutes: 1 }); return chrome.alarms.getAll(); });
  await attempt('idle.queryState', async () => chrome.idle.queryState(60));
  await attempt('runtime.getContexts', async () => chrome.runtime.getContexts({}));
  await attempt('runtime.getPlatformInfo', async () => chrome.runtime.getPlatformInfo());
  await attempt('runtime.sendNativeMessage (no native messaging expected)', async () => chrome.runtime.sendNativeMessage('com.8bit.bitwarden', { command: 'ping' }));
  await attempt('permissions.contains', async () => chrome.permissions.contains({ permissions: ['privacy'] }));
  await attempt('notifications.create', async () => new Promise((res, rej) => chrome.notifications.create('n', { type: 'basic', iconUrl: 'probe.png', title: 't', message: 'm' }, id => (chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res(id)))));
  await attempt('contextMenus.create', async () => { chrome.contextMenus.create({ id: 'm', title: 'm', contexts: ['all'] }); return 'created'; });
  await attempt('sidePanel.setOptions', async () => chrome.sidePanel.setOptions({ enabled: false }));
  await attempt('offscreen.createDocument', async () => { await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: 'probe' }); return 'created'; });
  await attempt('webRequest.onAuthRequired.addListener', async () => { chrome.webRequest.onAuthRequired.addListener(() => ({}), { urls: ['<all_urls>'] }, ['asyncBlocking']); return 'added'; });
  await attempt('webNavigation.getAllFrames', async () => chrome.webNavigation.getAllFrames({ tabId: tab.id }));
  await attempt('tabs.sendMessage (no listener expected)', async () => chrome.tabs.sendMessage(tab.id, { x: 1 }));
  await attempt('scripting.executeScript ISOLATED func', async () => chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.__probeIsolated = 1; return document.title; } }));
  await attempt('scripting.executeScript MAIN func', async () => chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: () => { window.__probeMain = 'main-world func ran'; return document.title; } }));
  await attempt('scripting.executeScript files', async () => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['probe-main.js'], world: 'MAIN' }));
  await attempt('scripting.registerContentScripts MAIN', async () => chrome.scripting.registerContentScripts([{ id: 'probe-main', matches: ['http://localhost/*'], js: ['probe-main.js'], world: 'MAIN', runAt: 'document_start', persistAcrossSessions: false }]));
  await attempt('scripting.getRegisteredContentScripts', async () => chrome.scripting.getRegisteredContentScripts());
  await attempt('tabs.create (via host app)', async () => { const t = await chrome.tabs.create({ url: 'about:blank', active: false }); return t.id; });
  await attempt('fetch http://localhost', async () => (await fetch(tab.url)).status);
  out('done', {});
}
setTimeout(run, 6000);
