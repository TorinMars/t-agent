// File names and text search in a working directory ("Search" in docs/design/file-editor-api.md). The routes call `names` and `search`, which run
// scripts/file-tools-child.js (as the terminal user, killed after a time limit, so a slow pattern never holds the server). The rest of this file is
// what runs there: the candidate files come from `rg`, else `git`, else a walk, and one matcher in Node reads them, so the three answer alike.
const fs = require('node:fs');
const path = require('node:path');
const { failure, inspectBuffer } = require('./file-content');
const { taskRoot, resolvePath, linkFree } = require('./task-files');
const { findProgram, cleanEnv, run } = require('./file-run');
const { runTool } = require('./file-tool-run');

const MAX_QUERY = 1000;
const DEFAULT_MATCHES = 2000;
const MAX_MATCHES = 5000;
const DEFAULT_NAMES = 50;
const MAX_NAMES = 200;
const SEARCH_TIME_MS = 8000;
const NAMES_TIME_MS = 8000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 20_000;
const MAX_LISTED = 200_000;
const LINE_CHARS = 400;
const IGNORED_ALWAYS = new Set(['.git', 'node_modules']);
const IGNORED_BY_WALK = new Set([...IGNORED_ALWAYS, '.hg', '.svn', 'target', 'build', 'dist', 'out', '__pycache__', '.venv', 'venv', '.gradle', '.next', '.cache']);
const BACKENDS = new Set(['rg', 'git', 'walk']);

const flag = value => value === true || value === '1' || value === 'true';

function limitOf(value, fallback, max) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value)) || Number(value) < 1) throw failure('FILE_LIMIT_INVALID', 400);
  return Math.min(Number(value), max);
}

// ---- Matching ----

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The pattern of a search as a global regular expression: with the `u` flag when the pattern allows it, else without.
function compile({ q, regex, matchCase, word }) {
  if (typeof q !== 'string' || !q || q.length > MAX_QUERY) throw failure('SEARCH_PATTERN_INVALID', 400);
  const source = regex ? q : escapeRegex(q);
  const flags = matchCase ? 'g' : 'gi';
  try { new RegExp(source, flags); } // eslint-disable-line no-new
  catch {
    try { new RegExp(source, `${flags}u`); } // eslint-disable-line no-new
    catch (error) { throw failure('SEARCH_PATTERN_INVALID', 400, error); }
  }
  const whole = (body, unicode) => {
    if (!word) return body;
    const letter = unicode ? '[\\p{L}\\p{N}_]' : '[A-Za-z0-9_]';
    return `(?<!${letter})(?:${body})(?!${letter})`;
  };
  try { return new RegExp(whole(source, true), `${flags}u`); }
  catch { return new RegExp(whole(source, false), flags); }
}

// Comma-separated globs relative to the working directory: `*`, `**`, `?`, `{a,b}`. A pattern without a slash matches a name at any depth; a pattern
// that matches a folder takes what is inside it.
function globsOf(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > MAX_QUERY) throw failure('FILE_PATH_INVALID', 400);
  const patterns = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i <= value.length; i += 1) {
    if (value[i] === '{') depth += 1;
    else if (value[i] === '}') depth -= 1;
    else if (i === value.length || (value[i] === ',' && depth <= 0)) { patterns.push(value.slice(from, i).trim()); from = i + 1; }
  }
  const compiled = [];
  for (let pattern of patterns) {
    pattern = pattern.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    if (!pattern) continue;
    if (pattern.startsWith('/') || pattern.includes('\\') || pattern.split('/').includes('..') || pattern.includes('\0')) throw failure('FILE_PATH_INVALID', 400);
    let source = '';
    let braces = 0;
    for (let i = 0; i < pattern.length; i += 1) {
      const c = pattern[i];
      if (c === '*' && pattern[i + 1] === '*') {
        while (pattern[i + 1] === '*') i += 1;
        if (pattern[i + 1] === '/') { source += '(?:.*/)?'; i += 1; } else source += '.*';
      } else if (c === '*') source += '[^/]*';
      else if (c === '?') source += '[^/]';
      else if (c === '{') { source += '(?:'; braces += 1; }
      else if (c === '}' && braces) { source += ')'; braces -= 1; }
      else if (c === ',' && braces) source += '|';
      else source += escapeRegex(c);
    }
    if (braces) throw failure('FILE_PATH_INVALID', 400);
    compiled.push(`${pattern.includes('/') ? '^' : '(?:^|/)'}${source}(?:$|/)`);
  }
  return compiled.length ? compiled.map(source => new RegExp(source, 'u')) : null;
}

const passes = (file, include, exclude) => (!include || include.some(re => re.test(file))) && !(exclude && exclude.some(re => re.test(file)));

// A line cut to 400 characters around the match, never in the middle of a surrogate pair.
function cutLine(line, index, length) {
  if (line.length <= LINE_CHARS) return { text: line };
  let from = Math.max(0, index - Math.floor((LINE_CHARS - Math.min(length, LINE_CHARS)) / 2));
  from = Math.min(from, line.length - LINE_CHARS);
  let to = from + LINE_CHARS;
  const low = i => { const c = line.charCodeAt(i); return c >= 0xdc00 && c <= 0xdfff; };
  if (low(from)) from += 1;
  if (low(to)) to -= 1;
  return { text: line.slice(from, to), text_offset: from };
}

// The matches of one file's text: { line, column, length, text, text_offset? }, lines and columns from 1 (UTF-16 units, as the editor counts).
function* matchLines(content, pattern) {
  const lines = content.split('\n');
  for (let number = 0; number < lines.length; number += 1) {
    const line = lines[number];
    pattern.lastIndex = 0;
    for (let found = pattern.exec(line); found; found = pattern.exec(line)) {
      if (!found[0].length) {
        pattern.lastIndex += line.codePointAt(pattern.lastIndex) > 0xffff ? 2 : 1;
        if (pattern.lastIndex > line.length) break;
        continue;
      }
      yield { line: number + 1, column: found.index + 1, length: found[0].length, ...cutLine(line, found.index, found[0].length) };
    }
  }
}

// ---- Candidate files (in the child) ----

// A walk without following links: relative paths, sorted. -> { files, capped }
function walk(root, { ignored = IGNORED_BY_WALK, max = MAX_LISTED, deadline = Infinity, keep = () => true } = {}) {
  const files = [];
  const pending = [''];
  while (pending.length) {
    const folder = pending.pop();
    let entries;
    try { entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const name = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!ignored.has(entry.name)) pending.push(name); }
      else if (entry.isFile() && keep(name)) {
        files.push(name);
        if (files.length >= max) return { files: files.sort(), capped: true };
      }
    }
    if (Date.now() > deadline) return { files: files.sort(), capped: true };
  }
  return { files: files.sort(), capped: false };
}

const listed = (buffer, capped) => {
  const parts = buffer.toString('utf8').split('\0');
  parts.pop();
  const files = parts.map(file => file.replace(/^\.\//, ''))
    .filter(file => file && !file.endsWith('/') && !file.split('/').some(part => IGNORED_ALWAYS.has(part)));
  files.sort();
  return { files: files.slice(0, MAX_LISTED), capped: capped || files.length > MAX_LISTED };
};

async function inRepository(root) {
  const { openGit, locate } = require('./file-git');
  try {
    const git = await openGit(root);
    return await locate(git) ? git : null;
  } catch { return null; }
}

// rg, else git when the folder is in a repository, else the walk. `prefilter` ({ q, matchCase }) lets rg leave out files that cannot match a plain
// text. -> { files, capped, backend }
async function listFiles(root, { backend, rgProgram, prefilter, deadline }) {
  const time = () => Math.max(100, deadline - Date.now());
  const wanted = BACKENDS.has(backend) ? backend : null;
  const rg = !wanted || wanted === 'rg' ? rgProgram || findProgram('rg', { avoid: root }) : null;
  const git = !rg && wanted !== 'walk' ? await inRepository(root) : null;
  if (rg) {
    const args = ['--no-config', '--no-messages', '--hidden', '--no-ignore-dot', '--glob', '!.git', '--glob', '!node_modules', '-0'];
    // Outside a repository the project's .gitignore files still count, and only the project's: nothing above the working directory.
    if (!await inRepository(root)) args.push('--no-require-git', '--no-ignore-parent');
    if (prefilter) args.push('-l', '-F', ...(prefilter.matchCase ? [] : ['-i']), '--max-filesize', String(MAX_FILE_BYTES), '-e', prefilter.q, '--', '.');
    else args.push('--files', '--', '.');
    const result = await run(rg, args, { cwd: root, env: cleanEnv(null), timeoutMs: time(), maxBytes: 32 * 1024 * 1024 });
    // 1: nothing matched; 2: some folder could not be read.
    if (!result.error && (result.code === 0 || result.code === 1 || (result.code === 2 && result.stdout.length) || result.timedOut || result.overflow)) {
      return { ...listed(result.stdout, result.timedOut || result.overflow), timedOut: result.timedOut, backend: 'rg' };
    }
  }
  if (git) {
    const result = await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', '.'], { maxBytes: 32 * 1024 * 1024 });
    if (result.code === 0 || result.overflow) return { ...listed(result.stdout, result.overflow), backend: 'git' };
  }
  return { ...walk(root, { deadline }), backend: 'walk' };
}

// The text of a candidate file, or null: not a plain file inside the working directory, over 1 MiB, or not text.
function textOf(root, file) {
  if (!linkFree(root, file)) return null;
  let descriptor;
  try {
    descriptor = fs.openSync(path.join(root, file), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    const buffer = Buffer.alloc(stat.size);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(descriptor, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    return inspectBuffer(buffer.subarray(0, length), file).content;
  } catch { return null; }
  finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

// In the child: `emit(match)` for each match as it is found, so a killed search still has them. -> { truncated, limited_by, backend }
async function searchFiles(root, request, emit) {
  const deadline = Date.now() + request.timeMs;
  const pattern = compile(request);
  const include = globsOf(request.include);
  const exclude = globsOf(request.exclude);
  const prefilter = !request.regex && !request.q.includes('\n') ? { q: request.q, matchCase: request.matchCase } : null;
  const list = await listFiles(root, { backend: request.backend, rgProgram: request.rg, prefilter, deadline });
  let matches = 0;
  let searched = 0;
  const done = by => ({ truncated: by !== null, limited_by: by, backend: list.backend });
  for (const file of list.files) {
    if (!passes(file, include, exclude)) continue;
    if (Date.now() > deadline) return done('time');
    if (searched >= (request.maxFiles || MAX_FILES)) return done('files');
    searched += 1;
    const content = textOf(root, file);
    if (content === null) continue;
    for (const match of matchLines(content, pattern)) {
      if (matches >= request.limit) return done('matches');
      matches += 1;
      emit({ path: file, ...match });
      if (Date.now() > deadline) return done('time');
    }
  }
  return done(list.timedOut ? 'time' : list.capped ? 'files' : null);
}

// How well a path answers a query (both lower case): a tier, lower is better, or null. The file name before the folders.
function nameRank(file, q) {
  const inOrder = text => {
    let at = 0;
    for (const c of q) {
      at = text.indexOf(c, at);
      if (at < 0) return false;
      at += c.length;
    }
    return true;
  };
  if (!inOrder(file)) return null;
  const name = file.slice(file.lastIndexOf('/') + 1);
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.includes(q)) return 2;
  if (inOrder(name)) return 3;
  return file.includes(q) ? 4 : 5;
}

// In the child: the best `limit` files for `q`; with an empty `q` the most recently changed ones. -> { files, truncated, backend }
async function nameFiles(root, request) {
  const deadline = Date.now() + request.timeMs;
  const list = await listFiles(root, { backend: request.backend, rgProgram: request.rg, deadline });
  const q = request.q.toLowerCase().replace(/\s+/g, '');
  let ranked;
  if (q) {
    ranked = [];
    for (const file of list.files) {
      const tier = nameRank(file.toLowerCase(), q);
      if (tier !== null) ranked.push({ file, tier });
    }
    ranked.sort((a, b) => a.tier - b.tier || a.file.length - b.file.length || (a.file < b.file ? -1 : 1));
  } else {
    ranked = [];
    for (const file of list.files) {
      try {
        const stat = fs.lstatSync(path.join(root, file));
        if (stat.isFile()) ranked.push({ file, at: stat.mtimeMs });
      } catch { /* gone */ }
      if (Date.now() > deadline) break;
    }
    ranked.sort((a, b) => b.at - a.at || (a.file < b.file ? -1 : 1));
  }
  const files = [];
  let more = false;
  for (const { file } of ranked) {
    // Only real files inside the working directory are answered.
    if (!linkFree(root, file)) continue;
    try { if (!fs.lstatSync(path.join(root, file)).isFile()) continue; } catch { continue; }
    if (files.length >= request.limit) { more = true; break; }
    files.push({ path: file });
  }
  return { files, truncated: more || list.capped || Boolean(list.timedOut), backend: list.backend };
}

// ---- The routes' side ----

// The test hooks: a forced back end, the program used as `rg`, and the limits.
const overrides = () => ({
  backend: process.env.TAGENT_FILE_SEARCH_BACKEND || undefined,
  rg: process.env.TAGENT_RG || undefined,
});
const timeOf = fallback => Number(process.env.TAGENT_FILE_SEARCH_TIME_MS) || fallback;

async function names(task, query = {}, { signal } = {}) {
  const root = resolvePath(task, '', { allowRoot: true }).root;
  const q = query.q === undefined ? '' : query.q;
  if (typeof q !== 'string' || q.length > MAX_QUERY) throw failure('SEARCH_PATTERN_INVALID', 400);
  const timeMs = timeOf(NAMES_TIME_MS);
  const result = await runTool({ op: 'names', root, q, limit: limitOf(query.limit, DEFAULT_NAMES, MAX_NAMES), timeMs, ...overrides() }, { timeMs, signal });
  if (!result.done) return { files: [], truncated: true };
  return { files: result.done.files, truncated: result.done.truncated };
}

async function search(task, query = {}, { signal } = {}) {
  taskRoot(task);
  const root = resolvePath(task, '', { allowRoot: true }).root;
  const request = { q: query.q, regex: flag(query.regex), matchCase: flag(query.case), word: flag(query.word) };
  compile(request);
  for (const value of [query.include, query.exclude]) globsOf(value);
  const limit = limitOf(query.limit, DEFAULT_MATCHES, MAX_MATCHES);
  const timeMs = timeOf(SEARCH_TIME_MS);
  const result = await runTool({
    op: 'search', root, ...request, include: query.include, exclude: query.exclude, limit, timeMs,
    maxFiles: Number(process.env.TAGENT_FILE_SEARCH_MAX_FILES) || undefined, ...overrides(),
  }, { timeMs, signal });
  const matches = result.items.slice(0, limit);
  const limited = result.done ? result.done.limited_by : 'time';
  return { matches, files: new Set(matches.map(match => match.path)).size, truncated: limited !== null, limited_by: limited };
}

module.exports = {
  MAX_MATCHES, DEFAULT_MATCHES, MAX_NAMES, MAX_FILE_BYTES, MAX_FILES, LINE_CHARS,
  compile, globsOf, passes, cutLine, matchLines, nameRank, walk, listFiles, searchFiles, nameFiles, names, search,
};
