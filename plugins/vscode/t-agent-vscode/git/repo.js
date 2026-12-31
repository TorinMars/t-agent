// What the Git view reads from and does to one repository. No VS Code here: git/view.js is the VS Code side.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { NETWORK_TIMEOUT } = require('./run');
const { REF_FORMAT, parseRefs, LOG_FORMAT, parseLog, parseNameStatus, zList } = require('./parse');

const PAGE = 500;
const HASH = /^[0-9a-f]{40,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PRESETS = { '24h': 1, '7d': 7, '30d': 30 };

class Refused extends Error {
  constructor(message) { super(message); this.name = 'Refused'; }
}

const realpath = file => { try { return fs.realpathSync(file); } catch { return path.resolve(file); } };

// The repositories of the workspace folders: the one that holds a folder, and those one level below it. `.git` may be a file (a worktree).
async function findRepositories(run, folders) {
  const found = [];
  const add = root => { const real = realpath(root); if (!found.includes(real)) found.push(real); };
  for (const folder of folders) {
    try { add((await run(folder, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')); } catch (error) { if (error.code === 'ENOENT') throw error; }
    let entries = [];
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { /* unreadable */ }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name === '.git' || entry.name === 'node_modules') continue;
      const child = path.join(folder, entry.name);
      if (fs.existsSync(path.join(child, '.git'))) add(child);
    }
  }
  return found;
}

const escapeRegex = text => text.replace(/[.[\]{}()*+?^$|\\]/g, '\\$&');

function createRepository(run, root) {
  const git = (args, options) => run(root, args, options);
  const line = async (args) => (await git(args)).replace(/\r?\n$/, '');
  const maybe = async (args) => { try { return await line(args); } catch (error) { if (error.code === 'ENOENT') throw error; return ''; } };
  let dirs = null;
  let reachable = { head: null, set: new Set() };

  async function gitDirs() {
    if (!dirs) {
      const [own, common] = (await git(['rev-parse', '--git-dir', '--git-common-dir'])).split('\n');
      dirs = { gitDir: path.resolve(root, own), commonDir: path.resolve(root, common) };
    }
    return dirs;
  }

  async function operation() {
    const { gitDir } = await gitDirs();
    const has = name => fs.existsSync(path.join(gitDir, name));
    if (has('MERGE_HEAD')) return 'merge';
    if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
    if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
    if (has('REVERT_HEAD')) return 'revert';
    return null;
  }

  async function state() {
    const [branchRef, hash, remoteText, email] = [
      await maybe(['symbolic-ref', '-q', 'HEAD']), await maybe(['rev-parse', '-q', '--verify', 'HEAD']), await maybe(['remote']), await maybe(['config', '--get', 'user.email']),
    ];
    const remotes = remoteText.split('\n').filter(Boolean);
    const refs = parseRefs(await git(['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags']), remotes);
    const branch = branchRef.startsWith('refs/heads/') ? branchRef.slice(11) : null;
    return { root, head: { branch, ref: branch ? branchRef : null, hash, detached: !branch && Boolean(hash), empty: !hash }, refs, remotes, email, operation: await operation() };
  }

  async function headSet(head) {
    if (!head) return new Set();
    if (reachable.head !== head) reachable = { head, set: new Set((await git(['rev-list', head])).split('\n').filter(Boolean)) };
    return reachable.set;
  }

  // The commit a text names, when it looks like a hash and git knows it.
  async function commitByHash(text) {
    if (!/^[0-9a-f]{4,64}$/i.test(text)) return '';
    return maybe(['rev-parse', '-q', '--verify', `${text}^{commit}`]);
  }

  // Filters: { text, regex, matchCase, branch (a full ref name or "HEAD"), user (an email), date: { preset } | { since, until }, path }.
  // `contiguous` is false when git leaves commits out of the middle of the history, so no graph can be drawn.
  async function log(filters, { skip = 0, limit = PAGE, headHash = '' } = {}) {
    const text = String(filters.text || '').trim();
    const byHash = text && !filters.regex ? await commitByHash(text) : '';
    if (byHash) {
      const commits = skip ? [] : parseLog(await git(['log', '-z', '-n', '1', `--format=${LOG_FORMAT}`, byHash, '--']));
      return { commits, more: false, contiguous: false };
    }
    const options = ['log', '-z', `--format=${LOG_FORMAT}`, '--date-order', `--skip=${Math.max(0, skip | 0)}`, '-n', String((limit | 0) + 1)];
    options.push(filters.regex ? '--extended-regexp' : '--fixed-strings');
    if (!filters.matchCase) options.push('--regexp-ignore-case');
    if (text) options.push(`--grep=${text}`);
    if (filters.user) {
      const who = `<${filters.user}>`;
      options.push(`--author=${filters.regex ? escapeRegex(who) : who}`);
    }
    const date = filters.date || {};
    if (PRESETS[date.preset]) options.push(`--since=${new Date(Date.now() - PRESETS[date.preset] * 86400000).toISOString()}`);
    if (DAY.test(date.since || '')) options.push(`--since=${date.since} 00:00:00`);
    if (DAY.test(date.until || '')) options.push(`--until=${date.until} 23:59:59`);
    const file = String(filters.path || '').trim();
    if (file) options.push('--parents');
    let revisions;
    if (filters.branch) revisions = [filters.branch];
    else revisions = ['--branches', '--remotes', '--tags', ...(headHash ? ['HEAD'] : [])];
    if (!headHash && filters.branch === 'HEAD') return { commits: [], more: false, contiguous: true };
    const args = [...(file ? ['--literal-pathspecs'] : []), ...options, ...revisions, '--', ...(file ? [file] : [])];
    const commits = parseLog(await git(args));
    const contiguous = !text && !filters.user && !date.preset && !date.since && !date.until;
    return { commits: commits.slice(0, limit), more: commits.length > limit, contiguous };
  }

  async function users() {
    const seen = new Map();
    const out = await maybe(['log', '-n', '5000', '--format=%aN%x00%aE', '--branches', '--remotes', '--tags']);
    for (const entry of out.split('\n')) {
      const [name, email] = entry.split('\0');
      if (email && !seen.has(email)) seen.set(email, name);
    }
    return [...seen].map(([email, name]) => ({ email, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function commit(hash) {
    const fields = (await git(['log', '-n', '1', '--format=%H%x00%h%x00%P%x00%aN%x00%aE%x00%at%x00%cN%x00%cE%x00%ct%x00%s%x00%b', hash, '--'])).split('\0');
    const [full, short, parents, author, email, time, committer, committerEmail, committed, subject, body] = fields;
    const branches = (await maybe(['for-each-ref', `--contains=${hash}`, '--format=%(refname)', 'refs/heads', 'refs/remotes'])).split('\n')
      .filter(name => name && !name.endsWith('/HEAD')).map(name => name.replace(/^refs\/(heads|remotes)\//, ''));
    return {
      hash: full, short, parents: parents ? parents.split(' ') : [], author, email, time: Number(time), committer, committerEmail,
      committed: Number(committed), subject, body: (body || '').replace(/\n+$/, ''), branches,
    };
  }

  // The files a commit changed against its parent `parent` (null: a root commit).
  async function commitFiles(hash, parent) {
    const range = parent ? [parent, hash] : ['--root', hash];
    return parseNameStatus(await git(['diff-tree', '-r', '-M', '-z', '--name-status', '--no-commit-id', ...range, '--']));
  }

  // The files that differ between `ref` (left) and the working tree (right), untracked files included.
  async function compareFiles(ref) {
    const hash = await line(['rev-parse', '--verify', `${ref}^{commit}`]);
    const files = parseNameStatus(await git(['diff', '--name-status', '-M', '-z', hash, '--']));
    const byPath = new Map(files.map(file => [file.path, file]));
    for (const name of zList(await git(['ls-files', '--others', '--exclude-standard', '-z']))) {
      const known = byPath.get(name);
      if (!known) byPath.set(name, { status: 'A', oldPath: name, path: name });
      else if (known.status === 'D') known.status = 'M'; // removed from the index, still on disk
    }
    return { hash, files: [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) };
  }

  async function fileAt(hash, file) {
    if (!HASH.test(hash)) throw new Refused('Not a commit');
    return git(['show', `${hash}:${file}`]);
  }

  // ----- Writes. Names come from state(); one that starts with "-" never reaches git. -----

  const safe = name => {
    if (!name || name.startsWith('-')) throw new Refused(`Git cannot use the name "${name}" here.`);
    return name;
  };
  const write = (args, options = {}) => git(args, { write: true, ...options });
  const network = args => write(args, { timeout: NETWORK_TIMEOUT });
  const stashTop = () => maybe(['rev-parse', '-q', '--verify', 'refs/stash']);

  const checkoutArgs = {
    local: ref => ['checkout', safe(ref.name), '--'],
    track: ref => ['checkout', '-b', safe(ref.branch), '--track', ref.ref, '--'],
    tag: ref => ['checkout', '--detach', ref.ref, '--'],
  };

  const refusedByChanges = error => /would be overwritten by checkout|Please commit your changes or stash them|would be removed by checkout/i.test(error.stderr || '');

  const checkout = (kind, ref) => write(checkoutArgs[kind](ref));

  // Stashes, checks out and puts the changes back. -> { popped } (false: the stash is kept).
  async function stashAndCheckout(kind, ref) {
    const before = await stashTop();
    await write(['stash', 'push', '-u', '-m', `T-Agent: before checkout of ${ref.name}`]);
    const stashed = (await stashTop()) !== before;
    try {
      await checkout(kind, ref);
    } catch (error) {
      if (stashed) await write(['stash', 'pop']);
      throw error;
    }
    if (!stashed) return { popped: true };
    try { await write(['stash', 'pop']); } catch (error) { return { popped: false, detail: error.message }; }
    return { popped: true };
  }

  const conflicts = async () => zList(await git(['diff', '--name-only', '--diff-filter=U', '-z']));

  // -> { ok: true, changed } | { ok: false, conflicts: [...] }. Any other failure is thrown.
  async function merge(ref) {
    // The short name gives the usual merge message; the full one only when the short name could mean something else.
    const short = ref.replace(/^refs\/(heads|remotes)\//, '');
    const name = !short.startsWith('-') && await maybe(['rev-parse', '-q', '--verify', '--symbolic-full-name', short]) === ref ? short : ref;
    const before = await maybe(['rev-parse', '-q', '--verify', 'HEAD']);
    try {
      await write(['merge', '--no-edit', name]);
    } catch (error) {
      if ((await operation()) === 'merge') return { ok: false, conflicts: await conflicts() };
      throw error;
    }
    return { ok: true, changed: before !== await maybe(['rev-parse', '-q', '--verify', 'HEAD']) };
  }

  async function updateCurrent(branch) {
    if (branch.upstreamRemote && branch.upstreamRemote !== '.') await network(['fetch', safe(branch.upstreamRemote)]);
    return merge(branch.upstream);
  }

  // Fast forward only: a fetch into a local branch refuses anything else.
  async function updateOther(branch) {
    const remote = branch.upstreamRemote === '.' ? '.' : safe(branch.upstreamRemote);
    try {
      await network(['fetch', remote, `${safe(branch.upstreamRef)}:${branch.ref}`]);
    } catch (error) {
      if (/non-fast-forward|\[rejected\]/i.test(error.stderr || '')) {
        throw new Refused(`"${branch.name}" cannot be updated: it has commits that its upstream does not have, so a fast-forward is not possible. Check it out and use Update to merge.`);
      }
      throw error;
    }
  }

  async function pullInto(remoteRef) {
    await network(['fetch', safe(remoteRef.remote), `refs/heads/${remoteRef.branch}`]);
    return merge(remoteRef.ref);
  }

  return {
    root, gitDirs, state, headSet, log, users, commit, commitFiles, compareFiles, fileAt,
    checkout, stashAndCheckout, refusedByChanges, updateCurrent, updateOther, pullInto, conflicts,
    fetchAll: () => network(['fetch', '--all']),
    abortMerge: () => write(['merge', '--abort']),
  };
}

module.exports = { createRepository, findRepositories, Refused, PAGE };
