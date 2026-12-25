// For the browser scripts: a dialog that closes plays its exit. It is still drawn a moment after the press and gone once the exit has played
// (`<Held>` of scripts/h5-shell/held-dialog.jsx). `button` and `dialog` are CSS selectors.
const assert = require('node:assert/strict');

async function closesWithExit(page, button, dialog) {
  const held = await page.evaluate(([press, shown]) => new Promise(resolve => {
    document.querySelector(press).click();
    setTimeout(() => resolve(Boolean(document.querySelector(shown))), 40);
  }), [button, dialog]);
  assert.ok(held, `${dialog} is still drawn while its exit plays`);
  await page.locator(dialog).waitFor({ state: 'detached' });
}

module.exports = { closesWithExit };
