// What a newer version brings before the restart (services/update-notes.js; "Notes of a newer version" in docs/design/update-check-and-versions.md): the
// versions after the running one up to the target, from the files on disk or from the fetched commit, and nothing where no new files are here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-update-notes-data-'));
const { createUpdateNotes } = require('../services/update-notes');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-update-notes-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(process.env.T_AGENT_DATA_DIR, { recursive: true, force: true }); });
fs.writeFileSync(path.join(root, 'DESIGN.md'), '> v1.0.0 Old\n> v1.1.0 From disk\n');

const tree = (version, files) => ({ 'VERSION.json': JSON.stringify({ app_version: version }), ...files });
const COMMITS = {
  prepared: tree('1.3.0', { 'docs/versions-archive.md': '> v1.0.0 Old\n> v1.1.0 One\n', 'DESIGN.md': '> v1.2.0 Two\n> v1.3.0 Three\n' }),
  stale: tree('1.1.0', { 'DESIGN.md': '> v1.1.0 One\n' }),
  plain: tree('1.2.0', { 'DESIGN.md': '> v1.2.0 Without an archive\n' }),
};
function notes({ isGit = true, running = '1.0.0', disk = '1.0.0', revisions = ['prepared'] } = {}) {
  const calls = [];
  const read = createUpdateNotes({
    root, isGit: () => isGit, runningVersion: () => running, diskVersion: () => disk, revisions: () => revisions,
    git: async ([, spec]) => {
      calls.push(spec);
      const [revision, file] = spec.split(':');
      const text = COMMITS[revision]?.[file];
      if (text === undefined) throw new Error('GIT_SHOW_FAILED');
      return text;
    },
  });
  return { read, calls };
}
const versions = list => list.map(row => row.version);

test('the versions after the running one up to the target, newest first, from the archive and DESIGN.md of the prepared commit', async () => {
  const { read } = notes();
  assert.deepEqual(versions(await read('1.3.0')), ['1.3.0', '1.2.0', '1.1.0']);
  assert.deepEqual(versions(await read('1.2.0')), ['1.2.0', '1.1.0']);
  assert.equal((await read('1.3.0'))[0].note, 'Three');
});

test('a commit that is missing or behind the target is passed over; an old tree has no archive', async () => {
  assert.deepEqual(versions(await notes({ revisions: [null, 'gone', 'stale', 'plain'] }).read('1.2.0')), ['1.2.0']);
  assert.deepEqual(await notes({ revisions: ['stale'] }).read('1.2.0'), []);
});

test('the files on disk when the code there is at the target: a restart is pending', async () => {
  const { read, calls } = notes({ disk: '1.1.0', isGit: false });
  assert.deepEqual(await read('1.1.0'), [{ version: '1.1.0', note: 'From disk' }]);
  assert.deepEqual(calls, []);
});

test('nothing where no new files are here (an archive install), for a target that is not newer, or for no version', async () => {
  const archive = notes({ isGit: false });
  assert.deepEqual(await archive.read('1.3.0'), []);
  assert.deepEqual(archive.calls, []);
  assert.deepEqual(await notes({ running: '1.3.0', disk: '1.3.0' }).read('1.3.0'), []);
  assert.deepEqual(await notes({ running: null }).read('1.3.0'), []);
  assert.deepEqual(await notes().read('nonsense'), []);
});
