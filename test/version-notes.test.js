'use strict';
// lib/version-notes.js: the newest version notes stay in DESIGN.md, the older ones move to docs/versions-archive.md. The last test keeps the real
// DESIGN.md from growing back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { KEEP_RECENT, ARCHIVE_FILE, noteLines, appendNote, readNoteLines, appendVersionNote, archiveVersionNotes } = require('../lib/version-notes');

const line = patch => `> v1.0.${patch} note ${patch}`;
const design = count => `# Design\n\n## Recent versions\n\nOne line per release.\n\n${Array.from({ length: count }, (_, i) => `${line(i + 1)}\n`).join('')}`;

test('a new line is appended, and only the lines beyond the newest ones move, word for word and in order', () => {
  const kept = appendNote(design(2), null, '1.0.3', 'note 3', 3);
  assert.deepEqual(kept, { design: design(3), archive: null, moved: 0 });

  const first = appendNote(design(3), null, '1.0.4', 'note 4', 3);
  assert.equal(first.moved, 1);
  assert.equal(first.design, design(0) + `${line(2)}\n${line(3)}\n${line(4)}\n`);
  assert.match(first.archive, /^# Version notes: archive\n/);
  assert.deepEqual(noteLines(first.archive), [line(1)]);

  const second = appendNote(first.design, first.archive, '1.0.5', 'note 5', 3);
  assert.equal(second.archive, `${first.archive}${line(2)}\n`);
});

test('the files: reading is archive first; a missing archive is fine and is created by the first move', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-version-notes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(readNoteLines(root), [], 'no file at all');
  fs.writeFileSync(path.join(root, 'DESIGN.md'), design(KEEP_RECENT));
  assert.equal(readNoteLines(root).length, KEEP_RECENT);
  assert.equal(archiveVersionNotes(root), 0);
  assert.equal(fs.existsSync(path.join(root, ARCHIVE_FILE)), false);

  assert.equal(appendVersionNote(root, `1.0.${KEEP_RECENT + 1}`, `note ${KEEP_RECENT + 1}`), 1);
  assert.deepEqual(noteLines(fs.readFileSync(path.join(root, ARCHIVE_FILE), 'utf8')), [line(1)]);
  assert.deepEqual(readNoteLines(root), Array.from({ length: KEEP_RECENT + 1 }, (_, i) => line(i + 1)));
});

test('the real DESIGN.md stays small: the older version notes are in the archive', () => {
  const root = path.join(__dirname, '..');
  const text = fs.readFileSync(path.join(root, 'DESIGN.md'), 'utf8');
  assert.ok(noteLines(text).length <= 25, `${noteLines(text).length} version lines: scripts/release.js moves the older ones to ${ARCHIVE_FILE}`);
  assert.ok(Buffer.byteLength(text) < 100 * 1024, `DESIGN.md is ${Buffer.byteLength(text)} bytes: the text of an area belongs in docs/design/`);
});
