// Early actions in a recording, part 2: navigations inside a recorded tab ("Early actions" in docs/design/browser-recording.md). Real
// headless Chromium with the unpacked extension; the person's input is real (trusted) input.
const { test } = require('node:test');
const { launch } = require('./recording-gap-harness.cjs');
const { register } = require('./recording-gap-cases.cjs');
test('early actions are recorded: link click, location.assign, redirect chain, form submit', { timeout: 240000 }, async t => {
  const h = await launch(t);
  await register(t, h, ['f1', 'f2', 'g', 'h']);
});
