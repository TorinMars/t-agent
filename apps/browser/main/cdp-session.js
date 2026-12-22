'use strict';
// Item 2.3: the one place that attaches the Chrome DevTools Protocol to a tab (webContents.debugger). A tab has at most one attach, shared by
// every module that needs CDP, so a module never fails only because another one attached first. A domain is enabled once per attach.
// "Built: CDP methods (item 2.3)" in docs/design/browser-app-engine-connection.md.
const enabled = new WeakMap(); // contents -> Set of enabled domains
const watched = new WeakSet(); // contents whose 'detach' is heard

const problem = (code, message) => Object.assign(new Error(message), { code });

function attach(contents) {
  const dbg = contents.debugger;
  if (!watched.has(contents)) { watched.add(contents); dbg.on('detach', () => enabled.delete(contents)); }
  if (dbg.isAttached()) return;
  enabled.delete(contents);
  try { dbg.attach('1.3'); } catch { throw problem('DEBUGGER_BUSY', 'Another debugger is attached to this tab'); }
}

// One CDP command; TIMEOUT when the tab does not answer in time (a page that is not shown draws nothing, and a dialog blocks it).
async function send(contents, method, params = {}, { timeout = 15_000 } = {}) {
  attach(contents);
  let timer;
  try {
    return await Promise.race([
      contents.debugger.sendCommand(method, params),
      new Promise((_, reject) => { timer = setTimeout(() => reject(problem('TIMEOUT', `The tab did not answer ${method} in time`)), timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function enable(contents, domain) {
  attach(contents);
  const set = enabled.get(contents) || new Set();
  enabled.set(contents, set);
  if (set.has(domain)) return;
  set.add(domain);
  try { await send(contents, `${domain}.enable`); } catch (error) { set.delete(domain); throw error; }
}

// True when something was attached and is not any more.
function detach(contents) {
  enabled.delete(contents);
  if (contents.isDestroyed() || !contents.debugger.isAttached()) return false;
  try { contents.debugger.detach(); } catch { return false; }
  return true;
}

module.exports = { attach, send, enable, detach, problem };
