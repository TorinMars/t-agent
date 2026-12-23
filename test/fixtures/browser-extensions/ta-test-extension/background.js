// The service worker of the test extension. It reports what it does to the test's local server (config.js) and answers commands that the
// popup page sends (the test drives it from there).
importScripts('config.js', 'api-checks.js');

async function report(kind, data) {
  if (!self.TA_REPORT) return;
  try { await fetch(self.TA_REPORT, { method: 'POST', body: JSON.stringify({ kind, ...data }) }); } catch (error) { /* the server is gone */ }
}

report('worker-started', {});

const brief = tab => ({ id: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title, active: tab.active, index: tab.index, status: tab.status });

async function copy(text) {
  if (!(await chrome.offscreen.hasDocument())) {
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: 'Copy text for the test' });
  }
  return chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'copy', text });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || message.target === 'offscreen') return false;
  (async () => {
    if (message.cmd === 'content') { await report('content-script', { url: message.url, title: message.title }); return { ok: true }; }
    if (message.cmd === 'tabs-query') return { tabs: (await chrome.tabs.query({})).map(brief) };
    if (message.cmd === 'windows-getAll') return { windows: (await chrome.windows.getAll({ populate: true })).map(win => ({ id: win.id, focused: win.focused, tabs: (win.tabs || []).map(brief) })) };
    if (message.cmd === 'tabs-create') return { tab: brief(await chrome.tabs.create({ url: message.url, active: message.active !== false })) };
    if (message.cmd === 'tabs-update') return { tab: brief(await chrome.tabs.update(message.id, message.props)) };
    if (message.cmd === 'tabs-remove') { await chrome.tabs.remove(message.id); return { ok: true }; }
    if (message.cmd === 'windows-create') { const win = await chrome.windows.create({ url: message.url }); return { id: win.id }; }
    if (message.cmd === 'copy') return { result: await copy(message.text) };
    if (message.cmd === 'badge') { await chrome.action.setBadgeText({ text: message.text }); return { ok: true }; }
    if (self.apiChecks[message.cmd]) return self.apiChecks[message.cmd](message);
    return { error: 'unknown command' };
  })().then(respond, error => respond({ error: String(error && error.message ? error.message : error) }));
  return true;
});

chrome.tabs.onCreated.addListener(tab => report('tab-created', { url: tab.url || tab.pendingUrl || '' }));
