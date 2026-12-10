// The planner of delta updates (services/apk-delta.js, "Delta updates" in docs/design/android-app-delta.md): which bytes of a new APK come from the old
// one and which are fetched, on small zip files built here. The engine's fetch with it is tested in test/android-apk.test.js; the app's twin
// (ApkDelta.kt) in ApkDeltaTest.kt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const delta = require('../services/apk-delta');
const { makeZip, noise } = require('./helpers/zip-fixture');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-apk-delta-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
function onDisk(bytes) {
  counter += 1;
  const file = path.join(root, `old-${counter}.apk`);
  fs.writeFileSync(file, bytes);
  return file;
}

const CORE = noise(400 * 1024, 7);
const ARSC = noise(300 * 1024, 9);

// A remote file served from memory; `requests` records each [start, end).
function remote(bytes, { cut = null } = {}) {
  const requests = [];
  const range = async (start, end) => {
    requests.push([start, end]);
    assert.ok(start >= 0 && end <= bytes.length && start < end, `range ${start}-${end} inside the file`);
    const slice = bytes.subarray(start, end);
    return cut ? slice.subarray(0, Math.max(0, slice.length - cut)) : slice;
  };
  return { range, requests };
}

// The new file rebuilt from a plan: remote segments from `next`, the others from `old`.
function rebuild(plan, oldBytes, nextBytes) {
  return Buffer.concat(plan.segments.map(segment => (segment.from === undefined
    ? nextBytes.subarray(segment.start, segment.end)
    : oldBytes.subarray(segment.from, segment.from + segment.end - segment.start))));
}

test('a reused entry at another place with other padding: only the rest is fetched, and the rebuilt file is the new one byte for byte', async () => {
  const old = makeZip([
    { name: 'AndroidManifest.xml', data: Buffer.from('<manifest v1/>') },
    { name: 'classes.dex', data: noise(50 * 1024, 1) },
    { name: 'lib/arm64-v8a/libtagentcore.so', data: CORE, align: 4096 },
  ], { signingBlock: noise(4096, 3) });
  const next = makeZip([
    { name: 'AndroidManifest.xml', data: Buffer.from('<manifest version="2"/>') },
    { name: 'classes.dex', data: noise(70 * 1024, 2) },
    { name: 'lib/arm64-v8a/libtagentcore.so', data: CORE, align: 4096, extraPad: 12 },
  ], { signingBlock: noise(4096, 4) });
  const server = remote(next);
  const plan = await delta.planRemote({ size: next.length, range: server.range, oldFile: onDisk(old) });
  assert.deepEqual(plan.entries, ['lib/arm64-v8a/libtagentcore.so']);
  assert.deepEqual(rebuild(plan, old, next), next);
  assert.equal(plan.fetch + plan.reused, next.length);
  assert.ok(plan.reused >= CORE.length * 0.9, 'the core is not fetched');
  assert.equal(plan.segments.filter(segment => segment.from !== undefined).length, 1);
  // Requests: the tail (holding the central directory of this small file) and the reused entry's local header; nothing else before the writing.
  assert.equal(server.requests.length, 2);
});

test('changed, added and removed entries are fetched; a stored entry (resources.arsc) is reused like a deflated one', async () => {
  const old = makeZip([
    { name: 'resources.arsc', data: ARSC, store: true, align: 4 },
    { name: 'res/removed.png', data: noise(300 * 1024, 11), store: true },
    { name: 'lib/arm64-v8a/libtagentcore.so', data: CORE },
    { name: 'classes.dex', data: noise(300 * 1024, 5) },
  ]);
  const next = makeZip([
    { name: 'res/added.png', data: noise(300 * 1024, 12), store: true },
    { name: 'resources.arsc', data: ARSC, store: true, align: 4 },
    { name: 'classes.dex', data: noise(300 * 1024, 6) },
    { name: 'lib/arm64-v8a/libtagentcore.so', data: CORE },
  ], { signingBlock: noise(8192, 13), comment: Buffer.from('a comment') });
  const plan = await delta.planRemote({ size: next.length, range: remote(next).range, oldFile: onDisk(old) });
  assert.deepEqual(plan.entries.sort(), ['lib/arm64-v8a/libtagentcore.so', 'resources.arsc']);
  assert.deepEqual(rebuild(plan, old, next), next);
  // Segments are in file order, touch each other and cover the file.
  let at = 0;
  for (const segment of plan.segments) { assert.equal(segment.start, at); at = segment.end; }
  assert.equal(at, next.length);
});

test('small entries are not reused, and a file with nothing to reuse is refused (the caller downloads it whole)', async () => {
  const small = [{ name: 'a.txt', data: Buffer.from('same') }, { name: 'b.txt', data: noise(1000, 1) }];
  const file = makeZip(small);
  await assert.rejects(delta.planRemote({ size: file.length, range: remote(file).range, oldFile: onDisk(file) }), error => error instanceof delta.DeltaRefused && error.reason === 'nothing to reuse');
  // A lower threshold reuses them.
  const plan = await delta.planRemote({ size: file.length, range: remote(file).range, oldFile: onDisk(file), minBytes: 1 });
  assert.equal(plan.entries.length, 2);
  assert.deepEqual(rebuild(plan, file, file), file);
});

test('zip64 is refused; an entry with a data descriptor is never reused, but the others are', async () => {
  const zip64 = makeZip([{ name: 'lib/core.so', data: CORE }], { zip64: true });
  await assert.rejects(delta.planRemote({ size: zip64.length, range: remote(zip64).range, oldFile: onDisk(makeZip([{ name: 'lib/core.so', data: CORE }])) }), /zip64|central directory/);

  const withDescriptor = [{ name: 'lib/core.so', data: CORE, dataDescriptor: true }, { name: 'resources.arsc', data: ARSC, store: true }];
  const old = makeZip(withDescriptor);
  const next = makeZip([{ name: 'x', data: Buffer.from('new') }, ...withDescriptor]);
  const plan = await delta.planRemote({ size: next.length, range: remote(next).range, oldFile: onDisk(old) });
  assert.deepEqual(plan.entries, ['resources.arsc']);
  assert.deepEqual(rebuild(plan, old, next), next);
  const onlyDescriptor = makeZip([withDescriptor[0]]);
  await assert.rejects(delta.planRemote({ size: onlyDescriptor.length, range: remote(onlyDescriptor).range, oldFile: onDisk(onlyDescriptor) }), /nothing to reuse/);
});

test('bounds: a truncated range, a wrong size, a central directory past the file, a local header naming another entry are refused', async () => {
  const old = makeZip([{ name: 'lib/core.so', data: CORE }]);
  const next = makeZip([{ name: 'm', data: Buffer.from('1') }, { name: 'lib/core.so', data: CORE }]);
  const oldFile = onDisk(old);
  await assert.rejects(delta.planRemote({ size: next.length, range: remote(next, { cut: 3 }).range, oldFile }), delta.DeltaRefused);
  await assert.rejects(delta.planRemote({ size: next.length + 10, range: async (start, end) => Buffer.concat([next, Buffer.alloc(10)]).subarray(start, end), oldFile }), /central directory|end record/);
  await assert.rejects(delta.planRemote({ size: 10, range: async () => Buffer.alloc(10), oldFile }), /size/);
  // A local header that names another entry (a server that sends other bytes).
  const spoiled = Buffer.from(next);
  const at = spoiled.indexOf(Buffer.from('lib/core.so'));
  spoiled.write('lib/cOre.so', at);
  await assert.rejects(delta.planRemote({ size: spoiled.length, range: remote(spoiled).range, oldFile }), /local header name/);
  // An end record whose directory starts after the end record.
  const wild = Buffer.from(next);
  wild.writeUInt32LE(wild.length + 100, wild.length - 6);
  await assert.rejects(delta.planRemote({ size: wild.length, range: remote(wild).range, oldFile }), delta.DeltaRefused);
});

test('compareFiles: the bytes a delta between two files on disk fetches (the build\'s note)', () => {
  const old = makeZip([{ name: 'classes.dex', data: noise(1000, 1) }, { name: 'lib/core.so', data: CORE, align: 4096 }]);
  const next = makeZip([{ name: 'classes.dex', data: noise(1200, 2) }, { name: 'lib/core.so', data: CORE, align: 4096 }]);
  const result = delta.compareFiles(onDisk(old), onDisk(next));
  assert.deepEqual(result.entries, ['lib/core.so']);
  assert.equal(result.size, next.length);
  assert.equal(result.fetch + result.reused, next.length);
  assert.ok(result.fetch < 5000);
});

test('planSegments refuses overlapping spans and spans past the central directory', () => {
  assert.throws(() => delta.planSegments(100, 80, [{ start: 10, length: 20, from: 0 }, { start: 20, length: 5, from: 0 }]), /overlapping/);
  assert.throws(() => delta.planSegments(100, 80, [{ start: 70, length: 20, from: 0 }]), /overlapping/);
  assert.deepEqual(delta.planSegments(100, 80, [{ start: 10, length: 20, from: 5 }]), [{ start: 0, end: 10 }, { start: 10, end: 30, from: 5 }, { start: 30, end: 100 }]);
  assert.equal(delta.remoteBytes(delta.planSegments(100, 80, [{ start: 10, length: 20, from: 5 }]), 15), 70);
});
