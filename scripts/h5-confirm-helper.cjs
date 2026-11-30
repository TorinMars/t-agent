// For the browser scripts: answer the one confirm dialog of the page (scripts/h5-shell/Confirm.jsx, `H5UI.confirm`) that replaced the browser's own confirm
// box. `autoConfirm(page)` answers every question at once (with Confirm, or with Cancel after `confirmNext(page, false)`) and keeps what was asked, so a script
// reads the question through `confirmSeen(page)` ({ title, body: [lines], confirm, destructive }). It works in the page and in every frame of it (a column).
// A script that wants to press the real buttons uses `answerConfirm(scope, accept)` instead.

const installed = () => {
  if (window.__confirmInstalled) return;
  window.__confirmInstalled = true;
  window.__confirmNext = true;
  window.__confirmSeen = [];
  let last = 0;
  setInterval(() => {
    const ui = window.H5UI;
    const ask = ui && ui.get().confirm;
    if (!ask || ask.id === last) return;
    last = ask.id;
    window.__confirmSeen.push({ title: ask.title, body: ask.body.map(line => (line.lead ? `${line.lead} ${line.text}` : line.text)), confirm: ask.confirmLabel, destructive: ask.destructive });
    ui.answerConfirm(window.__confirmNext, ask.id);
  }, 10);
};

async function autoConfirm(page) {
  if (typeof page.addInitScript === 'function') await page.addInitScript(installed); // a frame only gets the evaluate below
  try { await page.evaluate(installed); } catch { /* not loaded yet: the init script does it */ }
}
const confirmSeen = (scope) => scope.evaluate(() => window.__confirmSeen || []);
const confirmNext = (scope, accept) => scope.evaluate(value => { window.__confirmNext = value; }, Boolean(accept));
// The text of every question asked so far, one string each (title, then the lines).
const confirmTexts = async scope => (await confirmSeen(scope)).map(item => [item.title, ...item.body].join('\n'));

// Presses a button of the open dialog: Confirm (`accept`) or Cancel. Returns the text the dialog showed.
async function answerConfirm(scope, accept, { timeout = 5000, touch = false } = {}) {
  const box = scope.locator('#h5-confirm');
  await box.waitFor({ state: 'visible', timeout });
  const text = await box.innerText();
  const button = box.locator(accept ? '#h5-confirm-accept' : '#h5-confirm-cancel');
  if (touch) await button.tap(); else await button.click();
  await box.waitFor({ state: 'hidden', timeout });
  return text;
}

module.exports = { autoConfirm, confirmSeen, confirmNext, confirmTexts, answerConfirm };
