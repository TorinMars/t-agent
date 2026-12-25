// The version notes, one `> vX.Y.Z note` line per release ("Notice after an update" in docs/design/update-check-and-versions.md). DESIGN.md keeps
// the newest KEEP_RECENT of them under "Recent versions", its last section, so the index stays small to read; the older ones are in ARCHIVE_FILE.
// Both files are in file order, oldest first. Used by scripts/release.js (append and move), scripts/release-publish.js and
// services/updated-notice.js (read).
const fs = require('node:fs');
const path = require('node:path');

const KEEP_RECENT = 20;
const DESIGN_FILE = 'DESIGN.md';
const ARCHIVE_FILE = 'docs/versions-archive.md'; // relative to the root of an install
const NOTE_LINE = /^> v\d+\.\d+\.\d+/;

const ARCHIVE_HEAD = `# Version notes: archive

The older "Recent versions" lines of \`DESIGN.md\`, one per release, oldest first. \`scripts/release.js\` moves lines here, so that \`DESIGN.md\` keeps only the newest ${KEEP_RECENT} (\`lib/version-notes.js\`).

`;

const noteLines = text => String(text || '').split(/\r?\n/).filter(line => NOTE_LINE.test(line));
const ended = text => (text === '' || text.endsWith('\n') ? text : `${text}\n`);

// Moves the note lines of `design` beyond the newest `keep` to the end of `archive` (null: there is none yet). Every other line stays as it is.
// Returns { design, archive, moved }; with nothing to move, `archive` is what was given.
function archiveOlder(design, archive, keep = KEEP_RECENT) {
  const rows = String(design).split('\n');
  const notes = rows.map((row, index) => (NOTE_LINE.test(row) ? index : -1)).filter(index => index >= 0);
  const older = new Set(notes.slice(0, Math.max(0, notes.length - keep)));
  if (!older.size) return { design, archive, moved: 0 };
  return {
    design: rows.filter((row, index) => !older.has(index)).join('\n'),
    archive: `${ended(archive ?? ARCHIVE_HEAD)}${[...older].map(index => rows[index]).join('\n')}\n`,
    moved: older.size,
  };
}

// The two texts with the line of a new version added to `design` and the lines it pushes out moved to `archive`.
function appendNote(design, archive, version, note, keep = KEEP_RECENT) {
  return archiveOlder(`${ended(String(design))}> v${version} ${note}\n`, archive, keep);
}

const readOptional = file => {
  try { return fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

// The files that hold the notes, in reading order. `design` is for a DESIGN.md that is named by itself (its archive is beside it).
const noteFiles = (root, design = path.join(root, DESIGN_FILE)) => [path.join(root, ARCHIVE_FILE), design];

// Every note line of an install, oldest first; a file that is not there adds nothing.
function readNoteLines(root, design) {
  return noteFiles(root, design).flatMap(file => noteLines(readOptional(file)));
}

// Writes what archiveOlder or appendNote returned. The archive first: an interrupted run leaves a line twice, never none.
function write(root, result) {
  if (result.moved) {
    const file = path.join(root, ARCHIVE_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, result.archive);
  }
  fs.writeFileSync(path.join(root, DESIGN_FILE), result.design);
  return result.moved;
}

// Adds the line of a new version to the DESIGN.md of `root`; returns how many older lines went to the archive.
function appendVersionNote(root, version, note) {
  const design = fs.readFileSync(path.join(root, DESIGN_FILE), 'utf8');
  return write(root, appendNote(design, readOptional(path.join(root, ARCHIVE_FILE)), version, note));
}

// The same move without a new line.
function archiveVersionNotes(root) {
  const design = fs.readFileSync(path.join(root, DESIGN_FILE), 'utf8');
  return write(root, archiveOlder(design, readOptional(path.join(root, ARCHIVE_FILE))));
}

module.exports = { KEEP_RECENT, DESIGN_FILE, ARCHIVE_FILE, noteLines, archiveOlder, appendNote, noteFiles, readNoteLines, appendVersionNote, archiveVersionNotes };
