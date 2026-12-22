// The editor's trash ("Trash" in docs/design/file-editor-api.md): pruning after 7 days, the size limits, another disk. Temporary folders only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTrash, KEEP_MS } = require('../services/file-trash');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-trash-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function place(name) {
  const work = path.join(root, name, 'work');
  const bin = path.join(root, name, 'trash');
  fs.mkdirSync(work, { recursive: true });
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), content);
  };
  return { work, bin, write, task: { work_dir: work }, dir: () => bin };
}

test('an item is kept 7 days', () => {
  const { task, write, bin, dir } = place('age');
  let time = 1_000_000;
  const trash = createTrash({ dir, now: () => time });
  write('a', 'a');
  write('b', 'b');
  const first = trash.put(task, 'a').trash_id;
  time += KEEP_MS - 1;
  const second = trash.put(task, 'b').trash_id;
  time += 1;
  assert.throws(() => trash.restore(task, first), /TRASH_NOT_FOUND/);
  assert.deepEqual(fs.readdirSync(bin), [second]);
  assert.deepEqual(trash.restore(task, second), { path: 'b' });
});

test('limits: an item too large stays; the oldest leave when the trash is full', () => {
  const { task, work, write, bin, dir } = place('size');
  let time = 0;
  const trash = createTrash({ dir, now: () => (time += 1), maxItemBytes: 10, maxTotalBytes: 16, maxItemEntries: 3 });
  write('big', 'x'.repeat(11));
  assert.throws(() => trash.put(task, 'big'), error => error.message === 'TRASH_TOO_LARGE' && error.statusCode === 413);
  for (const file of ['1', '2', '3']) write(`many/${file}`, '');
  assert.throws(() => trash.put(task, 'many'), /TRASH_TOO_LARGE/);
  assert.ok(fs.existsSync(path.join(work, 'big')) && fs.existsSync(path.join(work, 'many/3')));
  for (const name of ['a', 'b', 'c']) write(name, 'x'.repeat(8));
  const [a, b, c] = ['a', 'b', 'c'].map(name => trash.put(task, name).trash_id);
  assert.deepEqual(fs.readdirSync(bin).sort(), [b, c].sort());
  assert.throws(() => trash.restore(task, a), /TRASH_NOT_FOUND/);
});

test('another disk: copied with its links, and nothing is lost when the copy cannot be made', () => {
  const { task, work, write, dir } = place('disk');
  const rename = () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); };
  const trash = createTrash({ dir, rename });
  write('d/e/f', 'content');
  fs.symlinkSync('/nowhere/at/all', path.join(work, 'd/link'));
  const { trash_id: id } = trash.put(task, 'd');
  assert.ok(!fs.existsSync(path.join(work, 'd')));
  trash.restore(task, id);
  assert.equal(fs.readFileSync(path.join(work, 'd/e/f'), 'utf8'), 'content');
  assert.equal(fs.readlinkSync(path.join(work, 'd/link')), '/nowhere/at/all');
  const large = createTrash({ dir, rename, maxItemBytes: 3 });
  assert.throws(() => large.put(task, 'd'), /TRASH_TOO_LARGE/);
  assert.ok(fs.existsSync(path.join(work, 'd/e/f')));
});

test('the trash itself, or a folder that holds it, is not moved into it', () => {
  const { work, write, task } = place('inside');
  write('home/.tagent/x', 'x');
  const trash = createTrash({ dir: () => path.join(work, 'home/.tagent/trash') });
  assert.throws(() => trash.put(task, 'home'), /FILE_PATH_INVALID/);
  assert.ok(fs.existsSync(path.join(work, 'home/.tagent/x')));
});
