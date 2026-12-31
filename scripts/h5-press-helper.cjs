// Holds the mouse button down on a control and says what lies over it while held and after release (the shared PRESS of theme.mjs; "The browser's
// tap highlight" in docs/design/page-shell.md). The button is released away from the control, so nothing is clicked. PRESS_SHOTS=<dir> saves a
// picture of the control and its surroundings in both states (`<name>-held.png`, `<name>-released.png`).
'use strict';
const path = require('node:path');

const SHOTS = process.env.PRESS_SHOTS || '';
const image = locator => locator.evaluate(node => getComputedStyle(node).backgroundImage);

// `also`: more locators to read while held (the parts that must not tint).
async function held(page, locator, name = '', also = []) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  const size = page.viewportSize();
  const clip = { x: Math.max(0, box.x - 24), y: Math.max(0, box.y - 24) };
  Object.assign(clip, { width: Math.min(size.width - clip.x, box.width + 48), height: Math.min(size.height - clip.y, box.height + 48) });
  const shot = async state => { if (SHOTS && name) await page.screenshot({ path: path.join(SHOTS, `${name}-${state}.png`), clip }); };
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const down = await image(locator);
  const others = [];
  for (const other of also) others.push(await image(other));
  await shot('held');
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await page.evaluate(() => window.getSelection().removeAllRanges()); // the drag away selects text
  const up = await image(locator);
  await shot('released');
  return { down, up, others };
}

module.exports = { held };
