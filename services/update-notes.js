'use strict';
// What a newer version brings, before the restart ("Notes of a newer version" in docs/design/update-check-and-versions.md): the release notes of the
// versions after the running one, up to a target. They are read from what the update already brought: the files on disk when the code there is at the
// target (a restart is pending), else the objects of a fetched or prepared commit of a Git install. No request leaves this computer. An archive install has
// no new files before the update is applied, so it gives none.
const path = require('node:path');
const { compareSemver, parseSemver } = require('../lib/version-utils');
const { ARCHIVE_FILE, DESIGN_FILE, readNoteLines } = require('../lib/version-notes');
const { parseNotes, notesInRange } = require('./updated-notice');

const valid = version => typeof version === 'string' && Boolean(parseSemver(version));
const reaches = (version, target) => valid(version) && compareSemver(version, target) >= 0;

// `git(args)` reads the checkout; `revisions(target)` names the commits that may hold the target's files, best first; `diskVersion()` is the version of the
// files at `root`.
function createUpdateNotes({ git, isGit, root = path.join(__dirname, '..'), runningVersion, diskVersion, revisions }) {
  return async function notesFor(target) {
    const previous = runningVersion();
    if (!valid(previous) || !valid(target) || compareSemver(target, previous) <= 0) return [];
    const range = lines => notesInRange(parseNotes(lines), previous, target);
    if (reaches(diskVersion(), target)) return range(readNoteLines(root).join('\n'));
    if (!isGit()) return [];
    for (const revision of revisions(target).filter(Boolean)) {
      try {
        if (!reaches(JSON.parse(await git(['show', `${revision}:VERSION.json`])).app_version, target)) continue;
      } catch { continue; } // not a commit of this checkout
      // An older tree has no archive file.
      const texts = await Promise.all([ARCHIVE_FILE, DESIGN_FILE].map(file => git(['show', `${revision}:${file}`]).catch(() => '')));
      return range(texts.join('\n'));
    }
    return [];
  };
}

module.exports = { createUpdateNotes };
