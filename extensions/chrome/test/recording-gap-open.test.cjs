// Early actions in a recording, part 1: the first document of a recording and the tabs a recorded page opens ("Early actions" in
// docs/design/browser-recording.md). Real headless Chromium with the unpacked extension; the person's input is real (trusted) input.
const { test } = require('node:test');
const { launch } = require('./recording-gap-harness.cjs');
const { register } = require('./recording-gap-cases.cjs');
test('early actions are recorded: open --record, its own window, record.start while loading, target=_blank, window.open', { timeout: 240000 }, async t => {
  const h = await launch(t);
  await register(t, h, ['a', 'b', 'c', 'd', 'e']);
});
