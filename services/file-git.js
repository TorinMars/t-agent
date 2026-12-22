// Read-only git for the editor ("Git" and "How git and rg are run" in docs/design/file-editor-api.md): which files changed against HEAD, and a file
// as it is at HEAD. Nothing is written (GIT_OPTIONAL_LOCKS=0) and nothing a repository configures is run: the hooks, the fsmonitor, the pager, the
// external diff, every content filter, the submodules and the network are switched off on the command line, which wins over the repository's config.
const fs = require('node:fs');
const path = require('node:path');
const { MAX_TEXT_BYTES, failure, inspectBuffer } = require('./file-content');
const { taskRoot, relativePath, linkFree } = require('./task-files');
const { dropUser, findProgram, cleanEnv, run } = require('./file-run');

const TIMEOUT_MS = 15_000;
const MAX_STATUS_BYTES = 8 * 1024 * 1024;
const MAX_STATUS_FILES = 2000;
const CONFLICTS = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

const FIXED_CONFIG = [
  'core.fsmonitor=false', 'core.untrackedCache=false', 'core.hooksPath=/dev/null', 'core.pager=cat', 'core.sshCommand=false', 'core.quotePath=false',
  'diff.external=', 'protocol.allow=never', 'submodule.recurse=false', 'status.submoduleSummary=false', 'log.showSignature=false', 'gc.auto=0',
  'maintenance.auto=false',
];

const gitEnv = user => cleanEnv(user, {
  LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat', GIT_ASKPASS: '', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_LITERAL_PATHSPECS: '1',
});

// A git that runs in `root` with the repository's programs switched off. Throws GIT_UNAVAILABLE (501) without git, FILE_FORBIDDEN for a repository
// whose configuration cannot be switched off. `user` is null inside a child process that already is the terminal user.
async function openGit(root, { user = null, signal, timeoutMs = TIMEOUT_MS } = {}) {
  const program = findProgram('git', { user, avoid: root });
  if (!program) throw failure('GIT_UNAVAILABLE', 501);
  const env = gitEnv(user);
  const deadline = Date.now() + timeoutMs;
  const exec = async (config, args, options = {}) => {
    const left = deadline - Date.now();
    if (left <= 0) throw failure('GIT_TIMEOUT', 504);
    const result = await run(program, ['--no-pager', ...config.flatMap(entry => ['-c', entry]), ...args], { cwd: root, env, user, signal, timeoutMs: left, ...options });
    if (result.error) throw failure('FILE_OPERATION_FAILED', 500, result.error);
    if (result.timedOut) throw failure('GIT_TIMEOUT', 504);
    return result;
  };

  // The person's own ignore list and line-ending choice keep working: two values read from their config, which runs nothing.
  const own = [];
  for (const key of ['core.excludesFile', 'core.autocrlf']) {
    const result = await run(program, ['config', '--global', '--get', key], { cwd: '/', env: { ...env, GIT_CONFIG_GLOBAL: path.join(env.HOME || '/', '.gitconfig') }, user, timeoutMs: 5000 });
    const value = result.code === 0 ? result.stdout.toString('utf8').replace(/\n$/, '') : '';
    if (value && !value.includes('\n')) own.push(`${key}=${value}`);
  }

  // Content filters (.gitattributes `filter=name` with filter.name.clean / process in a config) would run during `status`: each one is emptied.
  const listed = await exec(FIXED_CONFIG, ['config', '--list', '-z']);
  const filters = new Set();
  for (const entry of listed.stdout.toString('utf8').split('\0')) {
    const match = /^filter\.([\s\S]*)\.(?:clean|smudge|process|required)$/i.exec(entry.split('\n')[0]);
    if (match) filters.add(match[1]);
  }
  if (listed.overflow || [...filters].some(name => /[=\n]/.test(name))) throw failure('FILE_FORBIDDEN', 403);
  const config = [...own, ...FIXED_CONFIG];
  for (const name of filters) config.push(`filter.${name}.clean=`, `filter.${name}.smudge=`, `filter.${name}.process=`, `filter.${name}.required=false`);
  return (args, options) => exec(config, args, options);
}

// { prefix } (the working directory inside the repository, '' or 'a/b/'), or null when it is in no work tree.
async function locate(git) {
  const result = await git(['rev-parse', '--is-inside-work-tree', '--show-prefix']);
  if (result.code !== 0) {
    if (/dubious ownership|safe\.directory/.test(result.stderr)) throw failure('FILE_FORBIDDEN', 403);
    if (/not a git repository|must be run in a work tree/.test(result.stderr)) return null;
    throw failure('FILE_OPERATION_FAILED', 500);
  }
  const [inside, prefix = ''] = result.stdout.toString('utf8').split('\n');
  return inside === 'true' ? { prefix } : null;
}

// The entries of `status --porcelain=v1 -z` as one list against HEAD, paths as git printed them (from the repository's root).
function parseStatus(text) {
  const parts = text.split('\0');
  parts.pop(); // after the last NUL: nothing, or a record that was cut off
  const files = new Map();
  const put = entry => {
    const known = files.get(entry.path);
    // `git rm --cached` leaves "D " and "??" for one path: the file is still there, so it is changed.
    if (known && [known.status, entry.status].sort().join() === 'deleted,untracked') files.set(entry.path, { path: entry.path, status: 'modified' });
    else files.set(entry.path, entry);
  };
  for (let i = 0; i < parts.length; i += 1) {
    const xy = parts[i].slice(0, 2);
    const file = parts[i].slice(3);
    const [x, y] = xy;
    const from = x === 'R' || x === 'C' || y === 'R' || y === 'C' ? parts[i += 1] : undefined;
    if (from === undefined && (x === 'R' || x === 'C' || y === 'R' || y === 'C')) break;
    if (xy === '!!') continue;
    if (xy === '??') put({ path: file, status: 'untracked' });
    else if (CONFLICTS.has(xy)) put({ path: file, status: 'conflicted' });
    else if (x === 'R' || y === 'R') {
      if (y === 'D') put({ path: from, status: 'deleted' });
      else put({ path: file, status: 'renamed', old_path: from });
    } else if (x === 'A' || x === 'C' || y === 'A' || y === 'C') {
      if (y !== 'D') put({ path: file, status: 'added' });
    } else if (x === 'D' || y === 'D') put({ path: file, status: 'deleted' });
    else put({ path: file, status: 'modified' });
  }
  return [...files.values()];
}

async function status(task, { user = dropUser(), signal } = {}) {
  const root = taskRoot(task);
  const none = { repo: false, branch: null, detached: false, files: [], truncated: false };
  const git = await openGit(root, { user, signal });
  const found = await locate(git);
  if (!found) return none;
  const named = await git(['symbolic-ref', '-q', '--short', 'HEAD']);
  const detached = named.code !== 0;
  const head = detached ? await git(['rev-parse', '--short', 'HEAD']) : named;
  const result = await git(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all', '--renames', '--', '.'],
    { maxBytes: MAX_STATUS_BYTES },
  );
  if (result.code !== 0 && !result.overflow) throw failure('FILE_OPERATION_FAILED', 500);
  const { prefix } = found;
  const under = file => (file.startsWith(prefix) ? file.slice(prefix.length) : null);
  const allowed = file => file !== null && !file.endsWith('/') && linkFree(root, file);
  const files = [];
  let truncated = result.overflow;
  for (const entry of parseStatus(result.stdout.toString('utf8'))) {
    const file = under(entry.path);
    if (!allowed(file)) continue;
    if (files.length >= MAX_STATUS_FILES) { truncated = true; break; }
    const old = entry.old_path === undefined ? null : under(entry.old_path);
    if (entry.status === 'renamed' && old === null) files.push({ path: file, status: 'added' });
    else files.push({ path: file, status: entry.status, ...(old === null ? {} : { old_path: old }) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { repo: true, branch: head.stdout.toString('utf8').trim() || null, detached, files, truncated };
}

// The file at HEAD: { path, exists, content, binary, too_large }. `content` has LF line ends, as GET /content answers.
async function base(task, value, { user = dropUser(), signal } = {}) {
  const root = taskRoot(task);
  const file = relativePath(value);
  if (!linkFree(root, file)) throw failure('FILE_UNSUPPORTED', 415);
  const answer = { path: file, exists: false, content: null, binary: false, too_large: false };
  // The working directory itself must be a real folder (the files may be gone: a deleted file has a base).
  let stat;
  try { stat = fs.lstatSync(root); }
  catch { throw failure('FILE_NOT_FOUND', 404); }
  if (!stat.isDirectory()) throw failure('FILE_UNSUPPORTED', 415);
  const git = await openGit(root, { user, signal });
  if (!await locate(git)) return answer;
  const tree = await git(['ls-tree', '-z', 'HEAD', '--', file]);
  if (tree.code !== 0) {
    if (/Not a valid object name|unknown revision/.test(tree.stderr)) return answer; // no commit yet
    throw failure('FILE_OPERATION_FAILED', 500);
  }
  const match = /^(\d+) (\w+) ([0-9a-f]+)\t([^\0]*)\0$/.exec(tree.stdout.toString('utf8'));
  if (!match || match[2] !== 'blob' || match[4] !== file) return answer;
  if (!match[1].startsWith('100')) throw failure('FILE_UNSUPPORTED', 415);
  answer.exists = true;
  const size = await git(['cat-file', '-s', match[3]]);
  if (size.code !== 0) throw failure('FILE_OPERATION_FAILED', 500);
  if (Number(size.stdout.toString('utf8')) > MAX_TEXT_BYTES) return { ...answer, too_large: true };
  const blob = await git(['cat-file', 'blob', match[3]], { maxBytes: MAX_TEXT_BYTES });
  if (blob.code !== 0) throw failure('FILE_OPERATION_FAILED', 500);
  try { return { ...answer, content: inspectBuffer(blob.stdout, file).content }; }
  catch (error) {
    if (error.message === 'FILE_UNSUPPORTED') return { ...answer, binary: true };
    throw error;
  }
}

module.exports = { MAX_STATUS_FILES, openGit, locate, parseStatus, status, base };
