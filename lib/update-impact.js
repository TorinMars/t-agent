const { isDeepStrictEqual } = require('node:util');

function runtimeMetadata(file, text) {
  const value = JSON.parse(text);
  if (file === 'VERSION.json') {
    delete value.app_version;
    delete value.published_at;
    delete value.release_url;
  } else {
    delete value.version;
    if (file === 'package-lock.json' && value.packages?.['']) delete value.packages[''].version;
  }
  return value;
}

// Files under public/ that the running server itself loads and keeps in memory, so a change of one needs a restart like any server file. Every other file
// under public/ is read per request or re-read when its modification time changes. test/update-impact.test.js scans the server code for such loads.
const SERVER_LOADED = /^public\/(js\/(page-state|task-link)\.js|vendor\/xterm\/addon-unicode11-[^/]+\.js)$/;
// Never needs a restart: the page's files and the sources of its bundles (scripts/h5-shell/; the built files under public/js are committed, and the server
// loads nothing from the sources), documents and tests.
const PAGE_ONLY = /^(public\/|docs\/|test\/|scripts\/test-|scripts\/h5-shell\/)|^[^/]+\.md$/i;

// Compare against the running process's startup commit, not just the current
// checkout: an earlier failed update may already have changed server files.
async function requiresRestart(execGit, runningCommit, target) {
  if (!runningCommit) return true;
  const files = (await execGit(['diff', '--name-only', '-z', runningCommit, target])).split('\0').filter(Boolean);
  for (const file of files) {
    if (SERVER_LOADED.test(file)) return true;
    if (PAGE_ONLY.test(file)) continue;
    if (!['VERSION.json', 'package.json', 'package-lock.json'].includes(file)) return true;
    try {
      const previous = runtimeMetadata(file, await execGit(['show', `${runningCommit}:${file}`]));
      const next = runtimeMetadata(file, await execGit(['show', `${target}:${file}`]));
      if (!isDeepStrictEqual(previous, next)) return true;
    } catch { return true; }
  }
  return false;
}

module.exports = { requiresRestart, runtimeMetadata, SERVER_LOADED };
