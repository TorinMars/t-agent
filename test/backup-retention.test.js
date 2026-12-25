const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planBackupPrune, pruneBackups } = require('../lib/backup-retention');

// The name backupDatabase (services/update-manager.js) gives the backup of a moment.
const update = iso => `db-${new Date(iso).toISOString().replace(/[:.]/g, '-')}.sqlite`;
const schema = (from, iso) => `db-schema-${from}-before-${from + 1}-${new Date(iso).toISOString().replace(/[:.]/g, '-')}.sqlite`;
const day = (date, hour = 12) => update(`2026-03-${String(date).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`);
const sorted = names => [...names].sort();

test('the newest 5 update backups are kept, by the time in the name', () => {
  const names = [3, 8, 1, 6, 2, 7, 4, 5].map(hour => day(1, hour));
  const { keep, remove } = planBackupPrune(names);
  assert.deepEqual(sorted(keep), [4, 5, 6, 7, 8].map(hour => day(1, hour)));
  assert.deepEqual(sorted(remove), [1, 2, 3].map(hour => day(1, hour)));
});

test('the newest backup of each of the 7 most recent days with a backup is kept', () => {
  // Days with gaps between them, two backups a day; the newest 5 are on the last three days.
  const dates = [1, 2, 4, 5, 9, 12, 15, 20, 28];
  const names = dates.flatMap(date => [day(date, 1), day(date, 2)]);
  const { keep, remove } = planBackupPrune(names);
  // The newest 5: both of the 28th and the 20th, and the later one of the 15th. The days: the 4th to the 28th.
  assert.deepEqual(sorted(keep), sorted([...[4, 5, 9, 12, 15, 20, 28].map(date => day(date, 2)), day(20, 1), day(28, 1)]));
  assert.ok([1, 2].every(date => remove.includes(day(date, 1)) && remove.includes(day(date, 2))));
  assert.equal(keep.length + remove.length, names.length);
});

test('at most 12 update backups are kept', () => {
  const names = [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap(date => Array.from({ length: 6 }, (_, hour) => day(date, hour)));
  const { keep } = planBackupPrune(names);
  assert.deepEqual(sorted(keep), sorted([
    ...[1, 2, 3, 4, 5].map(hour => day(9, hour)),
    ...[3, 4, 5, 6, 7, 8].map(date => day(date, 5)),
  ]));
});

test('the newest 3 schema backups are kept, apart from the update backups', () => {
  const schemas = [1, 2, 3, 4, 5].map(n => schema(n + 20, `2026-01-0${n}T00:00:00.000Z`));
  const updates = [1, 2].map(hour => day(1, hour));
  const { keep, remove } = planBackupPrune([...schemas, ...updates]);
  assert.deepEqual(sorted(keep), sorted([...schemas.slice(2), ...updates]));
  assert.deepEqual(sorted(remove), sorted(schemas.slice(0, 2)));
});

test('files with other names are never listed', () => {
  const others = [
    'db-before-k01-link-20261212T223938.sqlite', 'db.sqlite', 'db-2020-01-01.sqlite', `${day(1)}.partial`, `old-${day(1)}`,
    'db-schema-x-before-2-2020-01-01T00-00-00-000Z.sqlite', 'skills-2020-01-01T00-00-00-000Z', 'db-before-k01-link-20261212T223938.sqlite-wal',
  ];
  const names = [...others, ...[1, 2, 3, 4, 5, 6].map(hour => day(2, hour))];
  const { keep, remove } = planBackupPrune(names);
  assert.deepEqual(remove, [day(2, 1)]);
  assert.ok(others.every(name => !keep.includes(name)));
});

test('the -wal and -shm files go with their backup and stay with a kept one', () => {
  const names = [1, 2, 3, 4, 5, 6].map(hour => day(1, hour));
  const companions = [day(1, 1), day(1, 6)].flatMap(name => [`${name}-wal`, `${name}-shm`]);
  const { remove } = planBackupPrune([...names, ...companions, `${day(1, 1)}-journal`]);
  assert.deepEqual(remove, [day(1, 1), `${day(1, 1)}-wal`, `${day(1, 1)}-shm`]);
});

test('a protected backup stays whatever its time, and takes no place of the others', () => {
  const names = [1, 2, 3, 4, 5, 6].map(hour => day(2, hour));
  // The one just written by a machine whose clock went back.
  const written = update('2020-01-01T00:00:00.000Z');
  const { keep, remove } = planBackupPrune([...names, written, `${written}-wal`], { protect: [written] });
  assert.deepEqual(sorted(keep), sorted([written, ...names.slice(1)]));
  assert.deepEqual(remove, [names[0]]);
});

test('pruneBackups leaves a protected backup in place', t => {
  const names = [1, 2, 3, 4, 5].map(hour => day(2, hour));
  const written = update('2020-01-01T00:00:00.000Z');
  const dir = folder(t, [...names, written]);
  assert.deepEqual(pruneBackups(dir, { protect: [written] }).removed, []);
  assert.ok(fs.existsSync(path.join(dir, written)));
});

test('an empty list gives an empty plan', () => {
  assert.deepEqual(planBackupPrune([]), { keep: [], remove: [] });
});

function folder(t, names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-retention-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of names) fs.writeFileSync(path.join(dir, name), 'x');
  return dir;
}

test('pruneBackups removes the planned files and leaves the rest', t => {
  const names = [1, 2, 3, 4, 5, 6, 7].map(hour => day(1, hour));
  const dir = folder(t, [...names, `${names[0]}-wal`, 'db-before-something.sqlite']);
  const logged = [];
  const { removed, kept } = pruneBackups(dir, { log: message => logged.push(message) });
  assert.deepEqual(sorted(removed), sorted([names[0], `${names[0]}-wal`, names[1]]));
  assert.equal(kept.length, 5);
  assert.deepEqual(sorted(fs.readdirSync(dir)), sorted([...names.slice(2), 'db-before-something.sqlite']));
  assert.deepEqual(logged, []);
});

test('pruneBackups logs a file it cannot remove, keeps its companions and goes on', t => {
  const names = [3, 4, 5, 6, 7].map(hour => day(1, hour));
  const stuck = day(1, 2);
  const gone = day(1, 1);
  const dir = folder(t, [...names, `${stuck}-wal`, gone]);
  // A folder with the name of a backup cannot be unlinked.
  fs.mkdirSync(path.join(dir, stuck));
  const logged = [];
  const { removed } = pruneBackups(dir, { log: message => logged.push(message) });
  assert.deepEqual(removed, [gone]);
  assert.ok(fs.existsSync(path.join(dir, `${stuck}-wal`)));
  assert.equal(logged.length, 1);
  assert.match(logged[0], new RegExp(stuck));
});

test('pruneBackups does not throw for a missing folder', t => {
  const logged = [];
  const result = pruneBackups(path.join(folder(t, []), 'missing'), { log: message => logged.push(message) });
  assert.deepEqual(result, { removed: [], kept: [] });
  assert.equal(logged.length, 1);
});
