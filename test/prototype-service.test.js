// The prototype files (services/prototype.js): validation and limits, versions and the cap of 30 snapshots, comments, trash, the hand-over record.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPrototypeService, PrototypeError, LIMITS } = require('../services/prototype');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'prototype-service-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true }));
const fresh = options => createPrototypeService({ dataDir: fs.mkdtempSync(path.join(work, 'd-')), log: () => {}, ...options });
const screens = (...ids) => ids.map(id => ({ id, name: id.toUpperCase(), html: `<h1>${id}</h1>` }));
const rejects = (promise, status, code) => assert.rejects(promise, error => error instanceof PrototypeError && error.statusCode === status && (!code || error.code === code), `${status} ${code || ''}`);
const ME = { instanceId: 'engine-a', taskId: 7, terminalId: 'term-1' };

test('a prototype is created empty, then every push is a numbered version', async () => {
  const service = fresh();
  const made = await service.create({ title: '  Checkout  flow ', device: 'tablet', createdBy: { ...ME, taskId: '7' } });
  assert.match(made.id, /^pr-[a-z0-9]{10}$/);
  assert.equal(made.title, 'Checkout flow');
  assert.equal(made.version, 0);
  assert.deepEqual(made.createdBy, ME, 'the task id is a number');
  const one = await service.push(made.id, { screens: screens('home', 'cart'), css: 'h1{}', message: 'first draft' }, { by: ME });
  assert.equal(one.version, 1);
  assert.equal(one.start, 'home');
  assert.equal(one.screens.length, 2);
  const two = await service.push(made.id, { screens: screens('cart', 'home'), start: 'cart', message: 'swap' });
  assert.equal(two.version, 2);
  assert.equal(two.start, 'cart');
  assert.deepEqual(two.versions.map(entry => [entry.n, entry.message]), [[1, 'first draft'], [2, 'swap']]);
  assert.deepEqual(two.versions[0].by, ME);
  const first = await service.getVersion(made.id, 1);
  assert.deepEqual(first.screens.map(screen => screen.id), ['home', 'cart'], 'the snapshot is the whole version');
  assert.equal(first.css, 'h1{}');
  const list = await service.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].screens, 2);
  assert.equal(list[0].version, 2);
  assert.ok(!('html' in list[0]) && !('css' in list[0]), 'the list carries no content');
  const head = await service.head(made.id);
  assert.deepEqual([head.version, head.comments], [2, { open: 0, total: 0 }]);
});

test('a push is checked: ids, sizes, counts, the start screen and the base version', async () => {
  const service = fresh();
  const { id } = await service.create({ title: 'T' });
  await rejects(service.push(id, { screens: [] }), 400, 'INVALID_PROTOTYPE');
  await rejects(service.push(id, { screens: [{ id: 'Bad Id', html: '' }] }), 400);
  await rejects(service.push(id, { screens: [{ id: 'a', html: '' }, { id: 'a', html: '' }] }), 400);
  await rejects(service.push(id, { screens: [{ id: 'a' }] }), 400);
  await rejects(service.push(id, { screens: [{ id: 'a', html: 'x'.repeat(LIMITS.screenHtmlBytes + 1) }] }), 413, 'PROTOTYPE_TOO_LARGE');
  await service.push(id, { screens: [{ id: 'a', html: 'x'.repeat(LIMITS.screenHtmlBytes) }] }); // exactly at the limit
  await rejects(service.push(id, { screens: screens('a'), css: 'x'.repeat(LIMITS.cssBytes + 1) }), 413);
  await rejects(service.push(id, { screens: Array.from({ length: LIMITS.screens + 1 }, (_, i) => ({ id: `s${i}`, html: '' })) }), 413);
  await service.push(id, { screens: Array.from({ length: LIMITS.screens }, (_, i) => ({ id: `s${i}`, html: '' })) });
  await rejects(service.push(id, { screens: screens('a'), start: 'zzz' }), 400);
  await rejects(service.push(id, { screens: screens('a'), message: 'x'.repeat(LIMITS.messageChars + 1) }), 400);
  await rejects(service.push(id, { screens: screens('a'), device: 'watch' }), 400);
  await rejects(service.push(id, { screens: screens('a'), baseVersion: 1 }), 409, 'PROTOTYPE_CONFLICT');
  const ok = await service.push(id, { screens: screens('a'), baseVersion: 2 });
  assert.equal(ok.version, 3, 'refused pushes made no version');
  await rejects(service.push('pr-aaaaaaaaaa', { screens: screens('a') }), 404, 'PROTOTYPE_NOT_FOUND');
  await rejects(service.push('../etc', { screens: screens('a') }), 404);
});

test('the whole prototype is limited to 4 MB, with its comments', async () => {
  const service = fresh({ limits: { ...LIMITS, prototypeBytes: 20 * 1024, screenHtmlBytes: 15 * 1024 } });
  const { id } = await service.create({ title: 'Big' });
  const big = n => ({ id: `s${n}`, html: 'y'.repeat(9 * 1024) });
  await rejects(service.push(id, { screens: [big(1), big(2), big(3)] }), 413, 'PROTOTYPE_TOO_LARGE');
  await service.push(id, { screens: [big(1), big(2)] });
  await rejects(service.addComment(id, { screen: 's1', x: 0.1, y: 0.1, text: 'z'.repeat(1900) }).then(() => service.addComment(id, { screen: 's1', x: 0.1, y: 0.1, text: 'z'.repeat(1900) })), 413);
});

test('limits: 200 prototypes, and a refused create leaves no folder', async () => {
  const service = fresh({ limits: { ...LIMITS, prototypes: 2 } });
  await service.create({ title: 'a' });
  await service.create({ title: 'b' });
  await rejects(service.create({ title: 'c' }), 409, 'PROTOTYPE_LIMIT');
  await rejects(service.create({ title: '' }), 400);
  await rejects(service.create({ title: 'x', device: 'watch' }), 400);
  await rejects(service.create({ title: 'x', createdBy: { instanceId: 'e', taskId: 0, terminalId: 't' } }), 400);
  assert.equal((await service.list()).length, 2);
});

test('only the newest 30 snapshots are kept, the oldest go first', async () => {
  const service = fresh();
  const { id } = await service.create({ title: 'Many' });
  for (let n = 1; n <= 33; n += 1) await service.push(id, { screens: screens('a'), message: `v${n}` });
  const record = await service.get(id);
  assert.equal(record.version, 33);
  assert.deepEqual([record.versions[0].n, record.versions.at(-1).n, record.versions.length], [4, 33, 30]);
  await rejects(service.getVersion(id, 3), 404, 'PROTOTYPE_VERSION_NOT_FOUND');
  assert.equal((await service.getVersion(id, 4)).message, 'v4');
});

test('snapshots over the byte limit are dropped oldest first, the newest stays', async () => {
  const service = fresh({ limits: { ...LIMITS, snapshotBytes: 25 * 1024, screenHtmlBytes: 15 * 1024 } });
  const { id } = await service.create({ title: 'Heavy' });
  for (let n = 1; n <= 4; n += 1) await service.push(id, { screens: [{ id: 'a', html: String(n).repeat(9 * 1024) }] });
  const versions = (await service.get(id)).versions.map(entry => entry.n);
  assert.deepEqual(versions, [3, 4]);
  await service.push(id, { screens: [{ id: 'a', html: 'z'.repeat(14 * 1024) }] });
  assert.ok((await service.get(id)).versions.map(entry => entry.n).includes(5), 'the current version always stays');
});

test('comments: a pin, replies, resolve with a note, reopen, and the checks', async () => {
  const service = fresh();
  const { id } = await service.create({ title: 'C', device: 'phone' });
  await service.push(id, { screens: screens('home', 'cart') });
  await rejects(service.addComment(id, { screen: 'gone', x: 0.5, y: 0.5, text: 'x' }), 400);
  await rejects(service.addComment(id, { screen: 'home', x: 1.5, y: 0.5, text: 'x' }), 400);
  await rejects(service.addComment(id, { screen: 'home', x: 0.5, y: 0.5, text: '  ' }), 400);
  await rejects(service.addComment(id, { screen: 'home', x: 0.5, y: 0.5, text: 'x'.repeat(LIMITS.commentChars + 1) }), 400);
  const one = await service.addComment(id, { screen: 'home', x: 0.123456, y: 0.9, text: ' Make it bigger ', device: 'desktop' });
  assert.deepEqual([one.id, one.n, one.x, one.device, one.version, one.author, one.status, one.text], ['c1', 1, 0.1235, 'desktop', 1, 'person', 'open', 'Make it bigger']);
  const two = await service.addComment(id, { screen: 'cart', x: 0, y: 1, text: 'Label?' });
  assert.deepEqual([two.id, two.device], ['c2', 'phone']);
  const replied = await service.addReply(id, 'c1', { text: 'Done' }, { author: 'agent' });
  assert.deepEqual(replied.replies.map(reply => [reply.id, reply.author]), [['r1', 'agent']]);
  const resolved = await service.setStatus(id, 'c1', { status: 'resolved', note: 'In v2' }, { author: 'agent' });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.resolvedBy, 'agent');
  assert.equal(resolved.replies.length, 2);
  assert.deepEqual((await service.head(id)).comments, { open: 1, total: 2 });
  const reopened = await service.setStatus(id, 'c1', { status: 'open' });
  assert.equal(reopened.status, 'open');
  assert.ok(!('resolvedAt' in reopened));
  await rejects(service.setStatus(id, 'c1', { status: 'done' }), 400);
  await rejects(service.setStatus(id, 'c9', { status: 'open' }), 404, 'COMMENT_NOT_FOUND');
  await rejects(service.addReply(id, 'x1', { text: 'a' }), 404, 'COMMENT_NOT_FOUND');
  await rejects(service.addReply(id, 'c1', { text: '' }), 400);
  // A push keeps the comments; the numbers go on.
  await service.push(id, { screens: screens('home') });
  const three = await service.addComment(id, { screen: 'home', x: 0.2, y: 0.2, text: 'again' });
  assert.deepEqual([three.n, three.version], [3, 2]);
  assert.equal((await service.get(id)).comments.length, 3);
});

test('a delete moves the folder to trash, and a missing or corrupt prototype is not found', async () => {
  const dataDir = fs.mkdtempSync(path.join(work, 'd-'));
  const service = createPrototypeService({ dataDir, log: () => {} });
  const { id } = await service.create({ title: 'Gone' });
  await service.push(id, { screens: screens('a') });
  await service.remove(id);
  await rejects(service.get(id), 404);
  await rejects(service.remove(id), 404);
  const trash = fs.readdirSync(path.join(dataDir, 'prototypes', 'trash'));
  assert.equal(trash.length, 1);
  assert.ok(trash[0].startsWith(`${id}-`));
  assert.deepEqual(await service.list(), []);
  const other = await service.create({ title: 'Corrupt' });
  fs.writeFileSync(path.join(dataDir, 'prototypes', other.id, 'meta.json'), '{ not json');
  await rejects(service.get(other.id), 404);
  assert.deepEqual(await service.list(), []);
});

test('the anchor of a comment: kept through replies, resolving and pushes, checked, and never needed', async () => {
  const service = fresh();
  const { id } = await service.create({ title: 'Anchors', device: 'phone' });
  await service.push(id, { screens: screens('home') });
  const pin = { screen: 'home', x: 0.5, y: 0.5, text: 'here' };
  const anchor = { path: 'body > h1', tag: 'h1', name: 'h1.big', text: 'home', ox: 0.5, oy: 0.25, scrolls: [], frame: { width: 390, height: 844 } };
  const made = await service.addComment(id, { ...pin, anchor: { ...anchor, script: 'x' } });
  assert.deepEqual(made.anchor, anchor);
  await service.addReply(id, 'c1', { text: 'ok' }, { author: 'agent' });
  await service.setStatus(id, 'c1', { status: 'resolved' });
  await service.push(id, { screens: screens('home', 'cart') });
  assert.deepEqual((await service.get(id)).comments[0].anchor, anchor);
  const old = await service.addComment(id, pin);
  assert.ok(!('anchor' in old), 'a comment without one is as it always was');
  assert.ok(!('anchor' in await service.addComment(id, { ...pin, anchor: null })));
  for (const bad of ['x', [], { ...anchor, path: 'a:hover' }, { ...anchor, ox: '1' }, { ...anchor, junk: 'x'.repeat(20000) }]) await rejects(service.addComment(id, { ...pin, anchor: bad }), 400, 'INVALID_PROTOTYPE');
  // The hand-over keeps it; one that is not valid is left out, and its comment stays.
  const record = await service.exportRecord(id);
  record.meta.comments[1] = { ...record.meta.comments[1], anchor: { path: '*' } };
  const to = fresh();
  await to.importRecord({ meta: record.meta, content: record.content });
  const moved = (await to.get(id)).comments;
  assert.deepEqual([moved.length, moved[0].anchor, 'anchor' in moved[1], moved[1].text], [3, anchor, false, 'here']);
});

test('the hand-over: a record exported here is imported there with its id, comments and current version', async () => {
  const from = fresh();
  const to = fresh();
  const { id } = await from.create({ title: 'Moves', createdBy: ME });
  await from.push(id, { screens: screens('a', 'b'), css: 'p{}', message: 'm' });
  await from.addComment(id, { screen: 'a', x: 0.5, y: 0.5, text: 'hi' });
  const record = await from.exportRecord(id);
  const summary = await to.importRecord({ meta: record.meta, content: record.content });
  assert.equal(summary.id, id);
  const moved = await to.get(id);
  assert.deepEqual([moved.version, moved.screens.length, moved.css, moved.comments.length, moved.createdBy], [1, 2, 'p{}', 1, ME]);
  assert.equal((await to.getVersion(id, 1)).screens.length, 2);
  await rejects(to.importRecord({ meta: record.meta, content: record.content }), 409, 'PROTOTYPE_EXISTS');
  const next = await to.addComment(id, { screen: 'b', x: 0.1, y: 0.1, text: 'next' });
  assert.equal(next.n, 2, 'the comment numbers go on');
  await from.release(id);
  assert.deepEqual(await from.list(), []);
});

test('writes of one prototype run one at a time', async () => {
  const service = fresh();
  const { id } = await service.create({ title: 'Race' });
  await Promise.all(Array.from({ length: 8 }, (_, n) => service.push(id, { screens: screens('a'), message: `m${n}` })));
  const record = await service.get(id);
  assert.equal(record.version, 8);
  assert.deepEqual(record.versions.map(entry => entry.n), [1, 2, 3, 4, 5, 6, 7, 8]);
  await Promise.all(Array.from({ length: 6 }, () => service.addComment(id, { screen: 'a', x: 0.1, y: 0.1, text: 't' })));
  assert.deepEqual((await service.get(id)).comments.map(comment => comment.n), [1, 2, 3, 4, 5, 6]);
});

test('versions carry their screen count, and an entry without one gets it from its snapshot', async () => {
  const dir = fs.mkdtempSync(path.join(work, 'd-'));
  const service = createPrototypeService({ dataDir: dir, log: () => {} });
  const { id } = await service.create({ title: 'Counts' });
  await service.push(id, { screens: screens('a', 'b'), message: 'two' });
  await service.push(id, { screens: screens('a'), message: 'one' });
  assert.deepEqual((await service.versions(id)).map(entry => [entry.n, entry.screens]), [[1, 2], [2, 1]]);
  // An index written before the count was kept (phase 1): read from the snapshots once, then written back.
  const metaFile = path.join(dir, 'prototypes', id, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  for (const entry of meta.versions) delete entry.screens;
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  assert.deepEqual((await service.versions(id)).map(entry => [entry.n, entry.screens]), [[1, 2], [2, 1]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(metaFile, 'utf8')).versions.map(entry => entry.screens), [2, 1], 'written back');
});

test('restore pushes an old snapshot as a new version with its message, and keeps the history and the comments', async () => {
  const service = fresh();
  const { id } = await service.create({ title: 'Restore me', device: 'phone' });
  await service.push(id, { screens: screens('home', 'cart'), css: 'a{}', start: 'cart', title: 'Old title', device: 'tablet', message: 'one' }, { by: ME });
  await service.push(id, { screens: screens('home'), css: 'b{}', title: 'New title', device: 'desktop', message: 'two' });
  await service.addComment(id, { screen: 'home', x: 0.1, y: 0.2, text: 'keep me' });
  const restored = await service.restore(id, 1, {}, { by: null });
  assert.equal(restored.version, 3);
  assert.deepEqual(restored.screens.map(screen => screen.id), ['home', 'cart']);
  assert.equal(restored.css, 'a{}');
  assert.equal(restored.start, 'cart');
  assert.equal(restored.title, 'Old title');
  assert.equal(restored.device, 'tablet');
  assert.equal(restored.versions.at(-1).message, 'Restored version 1');
  assert.equal(restored.versions.at(-1).by, null, 'a restore by the person has no session');
  assert.equal(restored.versions.length, 3, 'the old latest stays in the history');
  assert.equal((await service.getVersion(id, 2)).message, 'two');
  assert.equal(restored.comments.length, 1, 'comments stay as they are');
  const again = await service.restore(id, 2, {}, { by: ME });
  assert.deepEqual([again.version, again.versions.at(-1).message, again.versions.at(-1).by], [4, 'Restored version 2', ME]);
});

test('restore: a version that is not kept is 404, a base version that moved is 409, and the cap of 30 still holds', async () => {
  const service = fresh();
  const { id } = await service.create({ title: 'Edge' });
  await service.push(id, { screens: screens('a'), message: 'one' });
  await service.push(id, { screens: screens('a', 'b'), message: 'two' });
  await rejects(service.restore(id, 9), 404, 'PROTOTYPE_VERSION_NOT_FOUND');
  await rejects(service.restore('pr-aaaaaaaaaa', 1), 404, 'PROTOTYPE_NOT_FOUND');
  await rejects(service.restore(id, 1, { baseVersion: 1 }), 409, 'PROTOTYPE_CONFLICT');
  assert.equal((await service.get(id)).version, 2, 'nothing was pushed');
  assert.equal((await service.restore(id, 1, { baseVersion: 2 })).version, 3);
  for (let n = 4; n <= 33; n += 1) await service.push(id, { screens: screens('a'), message: `v${n}` });
  const record = await service.get(id);
  assert.equal(record.versions.length, 30);
  const last = await service.restore(id, record.versions[0].n);
  assert.equal(last.version, 34);
  assert.equal(last.versions.length, 30, 'the oldest was dropped');
  assert.equal(last.versions.at(-1).message, `Restored version ${record.versions[0].n}`);
});
