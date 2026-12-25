#!/usr/bin/env node
// Lists the task worktrees (the ones scripts/new-worktree.sh makes) and local branches that can go, and removes them only with --yes.
// The rules are in "Pruning task worktrees" in docs/design/page-bundles-and-tests.md.
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const USAGE = `Usage: node scripts/prune-worktrees.js [options]

Lists the worktrees in <main checkout>-worktrees/ that are merged into origin/main, clean, not locked and not used lately.
Without --yes it is a dry run.

  --yes                 remove the listed worktrees and delete their merged branches
  --branches            also list (with --yes: delete) the other merged local branches that have no worktree
  --min-age-hours <n>   keep a worktree whose HEAD moved less than n hours ago (default 24)
  --fetch               fetch origin first
  --sizes               show the size of each worktree on disk (slow)
  --json                print JSON
  --help                print this help`;

const BASE = 'refs/remotes/origin/main';
const REASONS = ['dirty', 'not merged', 'locked', 'recent', 'unreadable', 'outside the worktrees folder'];

class UsageError extends Error {}

function parseArgs(argv) {
  const options = { yes: false, branches: false, fetch: false, sizes: false, json: false, help: false, minAgeHours: 24 };
  const flags = { '--yes': 'yes', '--branches': 'branches', '--fetch': 'fetch', '--sizes': 'sizes', '--json': 'json', '--help': 'help', '-h': 'help' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (Object.hasOwn(flags, arg)) options[flags[arg]] = true;
    else if (arg === '--min-age-hours' || arg.startsWith('--min-age-hours=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!/^\d+(\.\d+)?$/.test(value || '')) throw new UsageError('--min-age-hours needs a number of hours, 0 or more');
      options.minAgeHours = Number(value);
    } else throw new UsageError(`Unknown argument: ${arg}`);
  }
  return options;
}

/** The decision for one worktree, from its facts alone. A fact that is not known keeps the worktree. */
function decide(facts, { minAgeHours, now }) {
  const keep = (reason, extra) => ({ remove: false, reason, ...extra });
  if (!facts.inside) return keep('outside the worktrees folder');
  if (facts.locked) return keep('locked');
  if (facts.changed === null) return keep('unreadable');
  if (facts.changed > 0) return keep('dirty', { files: facts.changed });
  if (!facts.merged) return keep('not merged');
  if (facts.movedAt === null || now - facts.movedAt < minAgeHours * 3600000) return keep('recent');
  return { remove: true, reason: null };
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

const gitError = error => String(error.stderr || error.message).trim();

function parseWorktrees(text) {
  return text.split('\n\n').filter(block => block.startsWith('worktree ')).map(block => {
    const entry = { path: '', head: '', branch: null, locked: false };
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) entry.path = line.slice(9);
      else if (line.startsWith('HEAD ')) entry.head = line.slice(5);
      else if (line.startsWith('branch ')) entry.branch = line.slice(7).replace(/^refs\/heads\//, '');
      else if (line === 'locked' || line.startsWith('locked ')) entry.locked = true;
    }
    return entry;
  });
}

const listWorktrees = cwd => parseWorktrees(git(cwd, ['worktree', 'list', '--porcelain']));

function isMerged(main, commit) {
  try { git(main, ['merge-base', '--is-ancestor', commit, BASE]); return true; } catch { return false; }
}

/** Changed and untracked files, or null when git cannot tell (a missing folder, a broken link). */
function changedFiles(folder) {
  try {
    // --no-optional-locks: looking must not write the index of a worktree someone is working in.
    return git(folder, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'])
      .split('\n').filter(Boolean).length;
  } catch { return null; }
}

/** When HEAD last moved, in ms: the time of the reflog entry itself (%ct would be the commit's date, old for a new worktree). */
function headMovedAt(folder) {
  try {
    const match = /@\{(\d+)\}/.exec(git(folder, ['log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD', '--']));
    if (match) return Number(match[1]) * 1000;
  } catch { /* no reflog: the folder's age below */ }
  try { return fs.statSync(folder).birthtimeMs || null; } catch { return null; }
}

const realPath = folder => { try { return fs.realpathSync(folder); } catch { return path.resolve(folder); } };

function isInside(folder, parent) {
  const relative = path.relative(parent, folder);
  return relative !== '' && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
}

function sizeKb(folder) {
  try { return Number(execFileSync('du', ['-sk', folder], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\t')[0]); } catch { return null; }
}

function inspect(main, root, entry, options, now) {
  const inside = isInside(realPath(entry.path), realPath(root));
  const look = inside && !entry.locked;
  const changed = look ? changedFiles(entry.path) : null;
  const facts = {
    inside,
    locked: entry.locked,
    changed,
    merged: look && isMerged(main, entry.head),
    movedAt: look ? headMovedAt(entry.path) : null,
  };
  return {
    name: inside ? path.relative(realPath(root), realPath(entry.path)) : entry.path,
    path: entry.path,
    branch: entry.branch,
    head: entry.head.slice(0, 9),
    ...decide(facts, { minAgeHours: options.minAgeHours, now }),
  };
}

/** Deletes a branch with -d (git may still refuse); the caller has checked that it is merged into origin/main. */
function deleteBranch(main, name) {
  try { git(main, ['branch', '-d', '--', name]); return { name, deleted: true }; }
  catch (error) { return { name, deleted: false, error: gitError(error) }; }
}

function localBranches(main, merged) {
  const args = ['for-each-ref', '--format=%(refname)', ...(merged ? [`--merged=${BASE}`] : []), 'refs/heads'];
  return git(main, args).split('\n').filter(Boolean).map(ref => ref.slice('refs/heads/'.length));
}

function run(options, { cwd = process.cwd(), now = Date.now() } = {}) {
  let entries;
  try { entries = listWorktrees(cwd); } catch (error) { throw new UsageError(gitError(error)); }
  const main = entries[0].path;
  const root = path.join(path.dirname(main), `${path.basename(main)}-worktrees`);
  try {
    if (options.fetch) git(main, ['fetch', '-q', 'origin']);
    git(main, ['rev-parse', '--verify', '-q', `${BASE}^{commit}`]);
  } catch (error) {
    throw new UsageError(options.fetch && error.stderr ? gitError(error) : 'There is no origin/main to compare with');
  }

  const protectedBranches = new Set(['main', entries[0].branch]);
  const worktrees = entries.slice(1).map(entry => {
    const item = inspect(main, root, entry, options, now);
    if (options.sizes) item.sizeKb = sizeKb(entry.path);
    return item;
  });

  let branches = null;
  let branchesKept = null;
  if (options.branches) {
    const held = new Set(entries.map(entry => entry.branch));
    const all = localBranches(main, false);
    const merged = new Set(localBranches(main, true));
    branches = [...merged].filter(name => !held.has(name) && !protectedBranches.has(name)).map(name => ({ name }));
    // Why the other branches stay; a branch of a removable worktree goes with it.
    const going = new Set(worktrees.filter(item => item.remove && merged.has(item.branch) && !protectedBranches.has(item.branch)).map(item => item.branch));
    const kept = all.filter(name => !going.has(name) && !branches.some(branch => branch.name === name));
    branchesKept = {
      'main or current': kept.filter(name => protectedBranches.has(name)).length,
      'not merged': kept.filter(name => !protectedBranches.has(name) && !merged.has(name)).length,
      'has a worktree': kept.filter(name => !protectedBranches.has(name) && merged.has(name)).length,
    };
  }
  const branchGoesWith = item => item.branch && !protectedBranches.has(item.branch) && isMerged(main, `refs/heads/${item.branch}`);
  for (const item of worktrees) if (item.remove) item.deletesBranch = Boolean(branchGoesWith(item));

  if (options.yes) {
    for (const [index, item] of worktrees.entries()) {
      if (!item.remove) continue;
      // The list took a while (du is slow): look again, and leave what changed in the meantime.
      const entry = listWorktrees(main).find(other => other.path === item.path);
      const fresh = entry && inspect(main, root, entry, options, now);
      if (!fresh?.remove) {
        worktrees[index] = { ...item, ...fresh, remove: false, reason: fresh ? fresh.reason : 'unreadable', deletesBranch: false };
        continue;
      }
      try { git(main, ['worktree', 'remove', '--', item.path]); item.removed = true; }
      catch (error) { item.removed = false; item.error = gitError(error); continue; }
      if (entry.branch && branchGoesWith(entry)) item.branchResult = deleteBranch(main, entry.branch);
    }
    if (branches) branches = branches.map(({ name }) => deleteBranch(main, name));
  }

  const kept = {};
  for (const reason of REASONS) {
    const count = worktrees.filter(item => item.reason === reason).length;
    if (count) kept[reason] = count;
  }
  const removable = worktrees.filter(item => item.remove);
  const totals = { worktrees: worktrees.length, removable: removable.length, kept };
  if (options.yes) {
    const results = [...worktrees.map(item => item.branchResult).filter(Boolean), ...(branches || [])];
    totals.removed = removable.filter(item => item.removed).length;
    totals.refused = removable.filter(item => !item.removed).length;
    totals.branchesDeleted = results.filter(result => result.deleted).length;
    totals.branchesRefused = results.filter(result => !result.deleted).length;
  } else {
    totals.branchesOfRemovableWorktrees = removable.filter(item => item.deletesBranch).length;
  }
  if (branches) {
    totals.otherBranches = branches.length;
    totals.branchesKept = branchesKept;
  }
  if (options.sizes) totals.removableSizeKb = removable.reduce((sum, item) => sum + (item.sizeKb || 0), 0);
  return { main, root, dryRun: !options.yes, worktrees, ...(branches ? { branches } : {}), totals };
}

const megabytes = kb => (kb === null || kb === undefined ? '?' : `${Math.round(kb / 1024)} MB`);

function format(result) {
  const { dryRun, totals } = result;
  const lines = result.worktrees.map(item => {
    let state = item.reason === 'dirty' ? `keep: dirty (${item.files} file${item.files === 1 ? '' : 's'})` : `keep: ${item.reason}`;
    if (item.remove) state = dryRun ? 'can be removed' : item.removed ? 'removed' : `git refused: ${item.error}`;
    if (item.branchResult) state += item.branchResult.deleted ? ', branch deleted' : `, branch kept: ${item.branchResult.error}`;
    const size = 'sizeKb' in item ? `  ${megabytes(item.sizeKb)}` : '';
    return `${item.name}  ${item.branch || '(detached)'}  ${item.head}  ${state}${size}`;
  });
  for (const branch of result.branches || []) {
    const state = dryRun ? 'can be deleted' : branch.deleted ? 'deleted' : `git refused: ${branch.error}`;
    lines.push(`branch ${branch.name}  ${state}`);
  }
  const counts = object => Object.entries(object).filter(([, count]) => count).map(([reason, count]) => `${reason} ${count}`).join(', ');
  const keptCount = Object.values(totals.kept).reduce((sum, count) => sum + count, 0);
  lines.push('');
  lines.push(`Worktrees: ${totals.worktrees}. ${dryRun ? `Would remove ${totals.removable}` : `Removed ${totals.removed}, git refused ${totals.refused}`}, `
    + `kept ${keptCount}${keptCount ? ` (${counts(totals.kept)})` : ''}.`);
  lines.push(dryRun
    ? `Branches of those worktrees that would be deleted: ${totals.branchesOfRemovableWorktrees}.`
    : `Branches deleted: ${totals.branchesDeleted}, git refused ${totals.branchesRefused}.`);
  if (result.branches) {
    lines.push(`Other merged branches without a worktree${dryRun ? ' that would be deleted' : ''}: ${totals.otherBranches}. Branches kept: ${counts(totals.branchesKept)}.`);
  }
  if ('removableSizeKb' in totals) lines.push(`Size of the ${dryRun ? 'removable' : 'selected'} worktrees: ${megabytes(totals.removableSizeKb)}.`);
  if (dryRun) lines.push('Dry run: nothing was changed. Run again with --yes to remove them.');
  return lines.join('\n');
}

function main(argv) {
  try {
    const options = parseArgs(argv);
    if (options.help) { console.log(USAGE); return 0; }
    const result = run(options);
    console.log(options.json ? JSON.stringify(result, null, 2) : format(result));
    return 0;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`${error.message}\n\n${USAGE}`);
    return 1;
  }
}

module.exports = { decide, parseArgs, parseWorktrees, run, format };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
