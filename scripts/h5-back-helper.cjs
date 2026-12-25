// For the browser scripts: the system's Back closes the small surface `gone` and nothing else: the address stays, `stays` is still there.
const assert = require('node:assert/strict');

async function backCloses(page, gone, stays) {
  await page.locator(gone).first().waitFor();
  // back.mjs pushes the entry of what opened in a timer after it appears: go back only once it exists, or Back leaves the page.
  await page.waitForTimeout(200);
  const url = page.url();
  await page.goBack();
  await page.locator(gone).first().waitFor({ state: 'detached' });
  assert.equal(page.url(), url, `Back closed ${gone} only: the address stays`);
  assert.ok(await page.locator(stays).first().isVisible(), `${stays} stays after Back`);
}

module.exports = { backCloses };
