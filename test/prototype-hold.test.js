// The rules of the viewer's view while a comment is written on a phone (scripts/h5-shell/prototype-hold.mjs; "A comment being written on a phone" in
// docs/design/prototypes.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/prototype-hold.mjs');

test('a pin in sight does not move the screen; a hidden one moves it no further than needed', async () => {
  const { liftFor } = await load();
  const band = { top: 56, bottom: 325, margin: 24 };
  assert.equal(liftFor({ pin: 200, ...band }), 0);
  assert.equal(liftFor({ pin: 80, ...band }), 0); // on the margin
  assert.equal(liftFor({ pin: 600, ...band }), 301 - 600); // under the sheet: up
  assert.equal(liftFor({ pin: 30, ...band }), 80 - 30); // the page was pushed up past it: down
});

test('with no room for the margins the pin goes to the middle, and a number that is none moves nothing', async () => {
  const { liftFor } = await load();
  assert.equal(liftFor({ pin: 500, top: 100, bottom: 130, margin: 24 }), 115 - 500);
  assert.equal(liftFor({ pin: NaN, top: 0, bottom: 100 }), 0);
});

test('a held view lets go when the writing is over and the keyboard is gone, or the window turns', async () => {
  const { letsGo } = await load();
  const held = { width: 390, seen: 844 };
  assert.equal(letsGo({ active: true, held, now: { width: 390, seen: 500 } }), false);
  assert.equal(letsGo({ active: true, held, now: { width: 390, seen: 844 } }), false); // open, no keyboard yet
  assert.equal(letsGo({ active: false, held, now: { width: 390, seen: 500 } }), false); // closed, the keyboard still up
  assert.equal(letsGo({ active: false, held, now: { width: 390, seen: 844 } }), true);
  assert.equal(letsGo({ active: true, held, now: { width: 844, seen: 390 } }), true);
});
