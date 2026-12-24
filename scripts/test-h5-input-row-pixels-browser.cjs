// The input row over the prompt covers exactly the device pixels of the terminal's row ("The input row over the prompt" in
// docs/design/page-terminal-and-bottom-bar.md), checked on screenshots at fractional device pixel ratios: in the program's first input cell, one device pixel
// above and below included, nothing of the terminal's cursor is left, and the terminal rows above and below keep every pixel. Real headless Chromium with the
// real xterm (scripts/h5-input-row-kit.cjs): a phone with the system keyboard down and at several heights, and a computer. H5_SHOT_DIR=<dir> saves the place
// of each case, 4x enlarged.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SHOTS, CLEAR, pageErrors, useOrigin, openPage, drawFooter, drawPrompt, modeIs, claudeOn, settle, launch } = require('./h5-input-row-kit.cjs');
useOrigin('http://localhost:4613');

// xterm draws a cursor only once the terminal has had the focus, as it has on a device where the person has used it.
const woken = page => page.evaluate(() => { window.terms.at(-1).focus(); document.activeElement.blur(); });

const STORAGE = { ...CLEAR, 'h5-mouse-ball-hinted': 'shown' }; // the handle's first-time hint would lie over the pictures

const HANDLES = '#h5-mouse-handle, #h5-float-keys, #h5-study-chip { visibility: hidden !important; }';
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 60)))));

// The row of the terminal's cursor, the cursor's cell and the background, in CSS px as xterm drew them.
const placeOf = page => page.evaluate(() => {
  const term = window.terms.at(-1);
  const cursor = document.querySelector('.h5-xterm:not([hidden]) .xterm-rows .xterm-cursor');
  if (!cursor) return null;
  const row = cursor.parentElement.getBoundingClientRect();
  const cell = cursor.getBoundingClientRect();
  return { top: row.top, bottom: row.bottom, left: cell.left, right: cell.right, width: window.innerWidth, background: term.options.theme.background, dpr: window.devicePixelRatio };
});

// Compares the screenshot with our row against the one without it. -> { cursorSeen (without the row), leaked, above, below: device pixels that differ }.
const compare = (reader, withRow, without, at) => reader.evaluate(async ({ shown, hidden, at: place }) => {
  const load = async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    return pen.getImageData(0, 0, image.width, image.height);
  };
  const a = await load(shown);
  const b = await load(hidden);
  const colour = [1, 3, 5].map(i => parseInt(place.background.slice(i, i + 2), 16));
  const px = (image, x, y) => { const i = (y * image.width + x) * 4; return [image.data[i], image.data[i + 1], image.data[i + 2]]; };
  const off = (p, q) => Math.max(...p.map((v, i) => Math.abs(v - q[i]))) > 6;
  const top = Math.round(place.top * place.dpr);
  const bottom = Math.round(place.bottom * place.dpr);
  const left = Math.ceil(place.left * place.dpr) + 1;
  const right = Math.floor(place.right * place.dpr) - 1;
  let cursorSeen = 0;
  const leaked = [];
  for (let y = top - 1; y <= bottom; y += 1) for (let x = left; x < right; x += 1) {
    if (off(px(b, x, y), colour)) cursorSeen += 1;
    if (off(px(a, x, y), colour)) {
      const strength = Math.max(...px(a, x, y).map((v, i) => Math.abs(v - colour[i])));
      const line = leaked.find(item => item[0] === y - top);
      if (!line) leaked.push([y - top, strength]); else line[1] = Math.max(line[1], strength);
    }
  }
  // The rows above and below, over the width of the terminal (the right end, where the controls are, included).
  const changed = (from, to) => {
    const rows = [];
    for (let y = from; y < to; y += 1) for (let x = 0; x < a.width; x += 1) if (off(px(a, x, y), px(b, x, y))) { rows.push(y - top); break; }
    return rows;
  };
  const high = bottom - top;
  return { cursorSeen, leaked, height: high, above: changed(top - high, top), below: changed(bottom, bottom + high) };
}, { shown: withRow.toString('base64'), hidden: without.toString('base64'), at });

// The place as the person sees it, 4x: the row above, the input's row and the row below, from the terminal's left edge.
async function picture(reader, page, at, name) {
  if (!SHOTS) return;
  const high = at.bottom - at.top;
  const image = await page.screenshot({ clip: { x: 0, y: at.top - high, width: Math.min(at.width, 200), height: 3 * high } });
  const data = await reader.evaluate(async source => {
    const loaded = new Image();
    loaded.src = `data:image/png;base64,${source}`;
    await loaded.decode();
    const canvas = document.createElement('canvas');
    canvas.width = loaded.width * 4; canvas.height = loaded.height * 4;
    const pen = canvas.getContext('2d');
    pen.imageSmoothingEnabled = false;
    pen.drawImage(loaded, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  }, image.toString('base64'));
  fs.writeFileSync(path.join(SHOTS, `pixels-${name}.png`), Buffer.from(data, 'base64'));
}

async function check(reader, page, name, found) {
  await modeIs(page, 'open');
  await settle(page);
  // The terminal has come to rest (a keyboard moved it, a refit drew it anew): the same place twice in a row.
  let at = null;
  for (let i = 0; i < 30; i += 1) {
    await frames(page);
    const next = await placeOf(page);
    const same = next && JSON.stringify(next) === JSON.stringify(at);
    at = next;
    if (same) break;
  }
  assert.ok(at, `${name}: the terminal draws its cursor`);
  await picture(reader, page, at, name);
  // Our own words and caret are taken away: what is left in the cell is the terminal's.
  const bare = await page.addStyleTag({ content: `${HANDLES} #h5-translate-input { color: transparent !important; -webkit-text-fill-color: transparent !important; caret-color: transparent !important; } #h5-translate-input::placeholder { color: transparent !important; -webkit-text-fill-color: transparent !important; }` });
  await frames(page);
  const shown = await page.screenshot();
  const hide = await page.addStyleTag({ content: '#h5-bottom { opacity: 0 !important; }' }); // (not `visibility`: that would take the focus, and the keyboard with it)
  await frames(page);
  const without = await page.screenshot();
  assert.deepEqual(await placeOf(page), at, `${name}: the terminal did not move between the pictures`);
  await hide.evaluate(node => node.remove());
  await bare.evaluate(node => node.remove());
  const seen = await compare(reader, shown, without, at);
  if (SHOTS && (seen.leaked.length || seen.above.length || seen.below.length)) {
    fs.writeFileSync(path.join(SHOTS, `failed-${name}-with.png`), shown);
    fs.writeFileSync(path.join(SHOTS, `failed-${name}-without.png`), without);
  }
  assert.ok(seen.cursorSeen > 0, `${name}: without the row the cursor is in the cell ${JSON.stringify({ at, seen, now: await placeOf(page) })}`);
  if (seen.leaked.length || seen.above.length || seen.below.length) found.push(`${name}: of a row ${seen.height}px high, cursor left in line(s) (line:strength) [${seen.leaked.map(item => item.join(':'))}], changed above [${seen.above}], below [${seen.below}]`);
}

async function draw(page, at) {
  if (at === 'bottom') return drawFooter(page, 0);
  await page.evaluate(() => window.terms.at(-1).write('\x1b[2J'));
  await drawPrompt(page, Math.floor(await page.evaluate(() => window.terms.at(-1).rows) / 2));
}

// Nothing of ours is drawn (folded, or the program's own input holds text): the screen is the same with the row and without it.
async function undrawn(page, name, found) {
  await frames(page);
  const bare = await page.addStyleTag({ content: HANDLES });
  await frames(page);
  const shown = await page.screenshot();
  const hide = await page.addStyleTag({ content: '#h5-bottom { opacity: 0 !important; }' });
  await frames(page);
  const without = await page.screenshot();
  await hide.evaluate(node => node.remove());
  await bare.evaluate(node => node.remove());
  if (SHOTS && !shown.equals(without)) {
    fs.writeFileSync(path.join(SHOTS, `failed-${name}-with.png`), shown);
    fs.writeFileSync(path.join(SHOTS, `failed-${name}-without.png`), without);
  }
  if (!shown.equals(without)) found.push(`${name}: something of the row is drawn`);
}

// Our caret, blinking or not, stays in the row: the rows above and below keep their pixels with it.
async function caret(reader, page, name, found) {
  await page.locator('#h5-translate-input').focus();
  await frames(page);
  const at = await placeOf(page);
  const bare = await page.addStyleTag({ content: HANDLES });
  const shown = await page.screenshot({ caret: 'initial' });
  const hide = await page.addStyleTag({ content: '#h5-bottom { opacity: 0 !important; }' });
  await frames(page);
  const without = await page.screenshot();
  await hide.evaluate(node => node.remove());
  await bare.evaluate(node => node.remove());
  const seen = await compare(reader, shown, without, at);
  if (seen.above.length || seen.below.length) found.push(`${name}: the caret's row changed above [${seen.above}], below [${seen.below}]`);
}

async function phone(browser, reader, scale, found) {
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: { width: 393, height: 851 }, touch: true, reduced: true, scale, storage: { ...STORAGE } });
  await claudeOn(page);
  await woken(page);
  // The prompt at the bottom of the screen (under a footer) and in the middle of it: the further down the row, the more the rows' rounding has added up.
  for (const at of ['bottom', 'middle']) {
    await draw(page, at);
    await check(reader, page, `phone-${scale}-${at}`, found);
    // The field takes the focus as after a tap, so the system keyboard is believed (a tap itself is the phone script's subject).
    await page.locator('#h5-translate-input').focus();
    for (const height of [300, 317, 341]) {
      await page.evaluate(value => window.setKeyboard(value), height);
      await page.waitForFunction(() => window.H5UI.get().softKeyboard === true);
      await check(reader, page, `phone-${scale}-${at}-keyboard${height}`, found);
    }
    await page.evaluate(() => { window.setKeyboard(0); document.activeElement.blur(); });
    await page.waitForFunction(() => window.H5UI.get().softKeyboard === false);
  }
  // A prompt high up on the screen, a draft in the row, another font size, and the phone turned.
  await page.evaluate(() => window.terms.at(-1).write('\x1b[2J'));
  await drawPrompt(page, 8);
  await check(reader, page, `phone-${scale}-high`, found);
  await page.locator('#h5-translate-input').fill('Typed words');
  await check(reader, page, `phone-${scale}-typed`, found);
  await caret(reader, page, `phone-${scale}-caret`, found);
  await page.locator('#h5-translate-input').fill('');
  await page.evaluate(() => { document.activeElement.blur(); window.terms.at(-1).options.fontSize += 1; });
  // The page refits for another size of its box, as it does when the input mode changes the font.
  await page.setViewportSize({ width: 393, height: 790 });
  await frames(page);
  await drawFooter(page, 0);
  await check(reader, page, `phone-${scale}-font`, found);
  await page.setViewportSize({ width: 851, height: 393 });
  await frames(page);
  await drawFooter(page, 0);
  await check(reader, page, `phone-${scale}-turned`, found);
  // Folded on the mark, and text typed into the program's own input while our row is empty: the terminal is as it is.
  await page.evaluate(() => document.activeElement.blur());
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'collapsed');
  await page.locator('#h5-row-note').waitFor({ state: 'detached' });
  await undrawn(page, `phone-${scale}-folded`, found);
  await page.locator('#h5-row-prompt').tap();
  await modeIs(page, 'open');
  await page.evaluate(() => { document.activeElement.blur(); window.terms.at(-1).write('typed there'); });
  await page.waitForFunction(() => document.getElementById('h5-bottom').hasAttribute('data-hollow'));
  await undrawn(page, `phone-${scale}-program-input`, found);
  await context.close();
}

async function computer(browser, reader, scale, found) {
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: { width: 1280, height: 720 }, reduced: true, scale, storage: { ...STORAGE } });
  await claudeOn(page);
  await woken(page);
  for (const at of ['bottom', 'middle']) {
    await draw(page, at);
    await page.evaluate(() => document.activeElement.blur());
    await check(reader, page, `computer-${scale}-${at}`, found);
  }
  await context.close();
}

// Each ratio has its own browser, started with it: the layout is then in device pixels, as on a phone (a context's `deviceScaleFactor` alone only scales the
// painting, with soft edges no device has).
async function at(scale, run, found) {
  const browser = await launch([`--force-device-scale-factor=${scale}`]);
  try {
    await run(browser, await browser.newPage(), scale, found);
  } finally { await browser.close(); }
}

(async () => {
  const found = [];
  for (const scale of [2.75, 2.625, 3]) await at(scale, phone, found);
  for (const scale of [1, 1.25, 1.5, 2]) await at(scale, computer, found);
  assert.deepEqual(found, [], `the row does not cover exactly the terminal's row:\n${found.join('\n')}`);
  assert.deepEqual(pageErrors, []);
  console.log('input row pixels: ok');
})().catch(error => { console.error(error); process.exit(1); });
