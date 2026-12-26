// The upload row and its queue (scripts/h5-shell/upload-model.mjs, "Upload without locking the page" in docs/design/upload-oss.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)).href);

test('the size text is "3.1 of 7.4 MB", in KB below 1 MB, and empty while the size is not known', async () => {
  const { sizeText } = await load('upload-model.mjs');
  const MB = 1024 * 1024;
  assert.equal(sizeText(3.1 * MB, 7.4 * MB), '3.1 of 7.4 MB');
  assert.equal(sizeText(0, 7.4 * MB), '0.0 of 7.4 MB');
  assert.equal(sizeText(500 * 1024, 900 * 1024), '500 of 900 KB');
  assert.equal(sizeText(9 * MB, 7 * MB), '7.0 of 7.0 MB', 'never more than the total');
  assert.equal(sizeText(1, 0), '');
});

test('a long name is cut in the middle and keeps its ending; one row says "2 of 3 · name" for several files', async () => {
  const { middleCut, rowLabel } = await load('upload-model.mjs');
  assert.equal(middleCut('short.png'), 'short.png');
  const cut = middleCut('screenshot-of-the-whole-page-1432.png', 20);
  assert.equal([...cut].length, 20);
  assert.ok(cut.includes('…') && cut.endsWith('1432.png') && cut.startsWith('screens'));
  assert.equal(rowLabel({ name: 'a.png', count: { index: 1, total: 1 } }), 'a.png');
  assert.equal(rowLabel({ name: 'a.png', count: { index: 2, total: 3 } }), '2 of 3 · a.png');
});

test('uploads run one at a time; a second one waits behind the first', async () => {
  const { createUploadQueue } = await load('upload-model.mjs');
  const started = [];
  const done = [];
  const gates = {};
  const seen = [];
  const queue = createUploadQueue({
    run: (job, signal) => new Promise(resolve => { started.push(job.name); gates[job.name] = () => { done.push(job.name + (signal.aborted ? ':aborted' : '')); resolve(); }; }),
    onChange: change => seen.push([change.running && change.running.name, change.waiting]),
  });
  queue.add({ name: 'one' });
  queue.add({ name: 'two' });
  assert.deepEqual(started, ['one'], 'the second does not start while the first runs');
  assert.equal(queue.waiting, 1);
  assert.equal(queue.busy, true);
  gates.one();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ['one', 'two']);
  assert.equal(queue.waiting, 0);
  gates.two();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queue.busy, false);
  assert.deepEqual(done, ['one', 'two']);
  assert.deepEqual(seen[seen.length - 1], [null, 0]);
  assert.ok(seen.some(([name, waiting]) => name === 'one' && waiting === 1), 'the row can say one is waiting');
});

test('cancel aborts the running job only; the waiting one still runs', async () => {
  const { createUploadQueue } = await load('upload-model.mjs');
  const log = [];
  const gates = {};
  const queue = createUploadQueue({ run: (job, signal) => new Promise(resolve => { gates[job.name] = () => { log.push(job.name + (signal.aborted ? ':aborted' : ':ok')); resolve(); }; signal.addEventListener('abort', () => gates[job.name]()); }) });
  queue.add({ name: 'one' });
  queue.add({ name: 'two' });
  assert.equal(queue.cancel(), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log, ['one:aborted']);
  assert.equal(queue.waiting, 0);
  gates.two();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log, ['one:aborted', 'two:ok']);
  assert.equal(queue.cancel(), false, 'nothing runs: nothing to cancel');
});

test('images of a paste or a drop are picked out; text and other files leave an empty list', async () => {
  const { imageFilesOf } = await load('upload-model.mjs');
  const image = { name: 'a.png', type: 'image/png' };
  const item = (kind, type, file) => ({ kind, type, getAsFile: () => file || null });
  assert.deepEqual(imageFilesOf(null), []);
  assert.deepEqual(imageFilesOf({ items: [item('string', 'text/plain')] }), []);
  assert.deepEqual(imageFilesOf({ items: [item('file', 'application/pdf', { name: 'a.pdf', type: 'application/pdf' })] }), []);
  assert.deepEqual(imageFilesOf({ items: [item('string', 'text/plain'), item('file', 'image/png', image)] }), [image]);
  assert.deepEqual(imageFilesOf({ files: [image, { name: 'b.txt', type: 'text/plain' }] }), [image]);
  assert.deepEqual(imageFilesOf({ items: [], files: [] }), []);
});

test('the active input: our row unless it is folded, gone or drawing nothing; the last of the two where both are on the screen', async () => {
  const { activeInput } = await load('upload-model.mjs');
  assert.equal(activeInput({ row: 'open' }), 'field');
  assert.equal(activeInput({ row: 'open', typedIn: 'terminal' }), 'field', 'the open row is ours wherever the focus was');
  assert.equal(activeInput({ row: 'open', hollow: true, typedIn: 'field' }), 'terminal', 'nothing is drawn over the terminal\'s own text');
  assert.equal(activeInput({ row: 'collapsed', typedIn: 'field' }), 'terminal');
  assert.equal(activeInput({ row: 'none', typedIn: 'field' }), 'terminal');
  assert.equal(activeInput({ row: 'chat' }), 'field');
  // A shell's row on a computer leaves the keyboard to the terminal: the input typed in last counts.
  assert.equal(activeInput({ row: 'open', both: true, typedIn: 'terminal' }), 'terminal');
  assert.equal(activeInput({ row: 'open', both: true, typedIn: 'field' }), 'field');
  assert.equal(activeInput({ row: 'open', both: true, hollow: true, typedIn: 'field' }), 'terminal');
  for (const row of [null]) {
    assert.equal(activeInput({ row, typedIn: 'field' }), 'field');
    assert.equal(activeInput({ row, typedIn: 'terminal' }), 'terminal');
    assert.equal(activeInput({ row }), 'terminal', 'a person who was in neither: the terminal');
  }
});

test('where the link goes: the field of the upload\'s own session when active, its terminal, or kept for copying', async () => {
  const { linkDestination } = await load('upload-model.mjs');
  const at = change => linkDestination({ active: 'field', shown: true, field: true, connected: true, ...change });
  assert.equal(at({}), 'field');
  assert.equal(at({ connected: false }), 'field', 'a draft takes it while the connection is down');
  assert.equal(at({ active: 'terminal' }), 'terminal');
  assert.equal(at({ active: 'terminal', connected: false }), 'retain');
  assert.equal(at({ active: 'terminal', intoBox: true }), 'field', 'pasted or dropped onto the field');
  assert.equal(at({ field: false }), 'terminal');
  // Another session is shown: never its field, not even for a paste onto the field.
  assert.equal(at({ shown: false, connected: false }), 'retain');
  assert.equal(at({ shown: false, connected: false, intoBox: true }), 'retain');
});
