'use strict';
// Which permission requests of a Claude chat session the T-Attention steward may be asked about ("Approving for the person" in
// docs/design/attention-steward.md). `classify(request, { cwd }, level)` -> { who: 'person' | 'steward', rule, reason }.
//
// This is a list of forms, not a proof. It reads a command the way a careful person would at a glance; a program can always do more than its command
// line says (a test run, a build script, inline code at level `most`). What it refuses it refuses whatever the steward answers; what it lets through
// still rests on the steward's judgement, and at level `most` largely on it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LEVELS = Object.freeze(['off', 'safe', 'most']);

// What always asks the person, at every level. The page draws this same list.
const RULES = Object.freeze({
  ask: 'Questions and plans',
  outside: 'Anything outside the session\u2019s working folder',
  root_folder: 'Sessions that work in a home folder or on the whole disk',
  secret: 'Files that look like keys or credentials (.env, *.pem, *.key, SSH keys, .ssh, .aws and the like)',
  remove: 'Removing or overwriting in bulk (rm, rmdir, truncate, dd and the like)',
  git: 'Git push, hard reset, clean, rebase, amend, force, and deleting branches or tags',
  admin: 'Administrator rights, file permissions and ending processes',
  services: 'Services and containers (pm2, launchctl, systemctl, docker, kubectl)',
  remote: 'Reaching other computers',
  publish: 'Publishing and releasing',
  download: 'A download run as code',
  system: 'Scheduled jobs, system settings and global installs',
  config: 'Changing the session\u2019s permission settings or git hooks',
});
const ALWAYS_ASK = Object.freeze(Object.values(RULES));
const LEVEL_REASON = 'At this level only reading, testing and building in the folder are offered';
const OFF_REASON = 'Approving is turned off';

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const PEER_WRITES = /^mcp__t-agent-peers__(run_command|write_file)$/;
const PATH_KEY = /^(path|paths|file|files|dir|dirs|directory|folder|cwd|target|destination|source|filename)$|_(path|paths|file|dir|folder)$/i;
const BODY_KEY = /^(content|contents|old_string|new_string|new_source|prompt|text|body|description|query|pattern)$/i;
const HARMLESS_DEVICES = new Set(['/dev/null', '/dev/stdin', '/dev/stdout', '/dev/stderr']);
const PROGRAM_DIRS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/usr/sbin', '/sbin'];
const SECRET_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker']);
const SECRET_NAME = [/^\.env/i, /\.(pem|key|keystore|p12)$/i, /^id_(rsa|ed25519)/i, /credentials/i];
const SECRET_SAMPLES = ['x.pem', 'x.key', 'id_rsa', 'id_rsa.pub', 'id_ed25519', 'credentials', 'credentials.json', 'x.keystore', 'x.p12', '.env', '.env.local'];

const person = rule => ({ who: 'person', rule, reason: RULES[rule] });
const LEVEL_PERSON = { who: 'person', rule: 'level', reason: LEVEL_REASON };

// ---- Paths ----
// The path as the system would follow it: links of the parts that exist are resolved before a following "..".
function resolveReal(base, value, depth = 0) {
  let current = path.isAbsolute(value) ? path.parse(value).root : base;
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { current = path.dirname(current); continue; }
    const next = path.join(current, part);
    let stat = null;
    try { stat = fs.lstatSync(next); } catch { stat = null; }
    if (!stat || !stat.isSymbolicLink()) { current = next; continue; }
    try { current = fs.realpathSync(next); }
    catch {
      // A link whose target is not there: where it would lead.
      if (depth > 8) return path.parse(next).root;
      try { current = resolveReal(current, fs.readlinkSync(next), depth + 1); } catch { current = next; }
    }
  }
  return current;
}
const within = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`);
const exists = file => { try { fs.lstatSync(file); return true; } catch { return false; } };

function folderOf(session) {
  const cwd = session && typeof session.cwd === 'string' && path.isAbsolute(session.cwd) ? session.cwd : null;
  return cwd ? resolveReal('/', cwd) : null;
}
function tooWide(root) {
  const home = resolveReal('/', os.homedir());
  return root === path.parse(root).root || within(root, home);
}

// `~`, $HOME and $PWD are read; any other variable makes a path unknown (null).
function expand(value, root) {
  let out = value.replace(/^~(?=\/|$)/, os.homedir()).replace(/\$\{?HOME\}?(?![A-Za-z0-9_])/g, os.homedir()).replace(/\$\{?PWD\}?(?![A-Za-z0-9_])/g, root);
  if (/^~[^/]/.test(out)) return null;
  if (out.includes('$')) return null;
  return out;
}

const hasGlob = value => /[*?[]/.test(value);
const globRegex = glob => new RegExp(`^${glob.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');

function secretParts(value) {
  const parts = value.split('/').filter(Boolean);
  if (parts.some(part => SECRET_DIRS.has(part.toLowerCase()))) return true;
  if (parts.some((part, at) => part === '.config' && parts[at + 1] === 'gh')) return true;
  const name = parts[parts.length - 1] || '';
  if (SECRET_NAME.some(form => form.test(name))) return true;
  if (!hasGlob(name)) return parts.some(part => part.startsWith('.') && hasGlob(part));
  if (parts.some(part => part.startsWith('.') && hasGlob(part))) return true;
  // A pattern with a name of its own ("id_*") that a key file would match.
  return name.replace(/[*?.[\]]/g, '').length >= 2 && SECRET_SAMPLES.some(sample => globRegex(name).test(sample));
}

// The parts of one word that could name a file: the word, what follows "=" or a revision's ":", a short option's attached value.
function candidates(value) {
  const out = [value.replace(/^file:\/\//i, '')];
  const equals = value.indexOf('=');
  if (equals >= 0) out.push(value.slice(equals + 1));
  if (/^-[A-Za-z][/~]/.test(value)) out.push(value.slice(2));
  if (!value.includes('://') && value.includes(':')) out.push(value.slice(value.lastIndexOf(':') + 1));
  return out.filter(Boolean);
}

// -> 'secret' | 'outside' | null for one word of a command or one path of a tool's input.
function pathRule(value, root, { isPath = false } = {}) {
  let outside = false;
  for (const candidate of candidates(value)) {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(candidate)) continue;
    const spaced = /\s/.test(candidate);
    const expanded = expand(candidate, root);
    const looksLikePath = isPath || /^(\/|~|\.\.(\/|$))/.test(candidate) || /\/\.\.(\/|$)/.test(candidate) || /^\$\{?(HOME|PWD)\b/.test(candidate);
    // A sentence (a commit message) is not a file name.
    if (!spaced || looksLikePath) { if (secretParts(candidate)) return 'secret'; }
    if (expanded === null) {
      if (candidate.includes('/') || candidate.startsWith('~')) outside = true;
      continue;
    }
    if (HARMLESS_DEVICES.has(expanded) || expanded.startsWith('-')) continue;
    let target = expanded;
    if (hasGlob(target)) {
      const parts = target.split('/');
      const at = parts.findIndex(hasGlob);
      target = parts.slice(0, at).join('/') || (path.isAbsolute(target) ? '/' : '.');
      if (parts.slice(at).includes('..')) outside = true;
    }
    if (!looksLikePath && !exists(path.resolve(root, target))) continue;
    const real = resolveReal(root, target);
    if (real !== resolveReal('/', '/dev/null') && !within(root, real)) outside = true;
    else if (secretParts(path.relative(root, real))) return 'secret';
  }
  return outside ? 'outside' : null;
}

const configPath = value => /(^|\/)\.claude\/(settings[^/]*\.json|hooks(\/|$))|(^|\/)\.claude\/?$|(^|\/)\.git\/(hooks(\/|$)|config$)|(^|\/)\.mcp\.json$/i.test(value);

// ---- A command line ----
// -> { segments: [{ words, redirects, after }], subs: [text], unsure, background, grouped, heredocs: [{ segment, body }] }
// words: { value, glob, brace, vars }. `after`: the operator in front of the segment.
function parseCommand(text) {
  const out = { segments: [], subs: [], unsure: null, background: false, grouped: false, heredocs: [] };
  let segment = { words: [], redirects: [], after: null };
  let word = null;
  let redirect = null;
  const pendingDocs = [];
  const unsure = why => { out.unsure = out.unsure || why; };
  const current = () => word || (word = { value: '', glob: false, brace: false, vars: false, quoted: false });
  const endWord = () => {
    if (!word) return;
    if (!word.quoted && (word.value === '{' || word.value === '}')) { out.grouped = true; word = null; endSegment(';'); return; }
    if (!word.quoted && /\{[^}]*(,|\.\.)[^}]*\}/.test(word.value)) word.brace = true;
    if (redirect) {
      if (redirect.op === '<<' || redirect.op === '<<-') pendingDocs.push({ end: word.value, strip: redirect.op === '<<-', segment });
      redirect.target = word;
      redirect = null;
    } else segment.words.push(word);
    word = null;
  };
  function endSegment(operator) {
    if (segment.words.length || segment.redirects.length) {
      out.segments.push(segment);
      segment = { words: [], redirects: [], after: operator };
    } else segment.after = segment.after || operator;
  }
  // The text of $( ... ) from its "(" at `at`: -> [inner, index of the ")"].
  function enclosed(at) {
    let depth = 0;
    let quote = null;
    for (let i = at; i < text.length; i += 1) {
      const c = text[i];
      if (quote) { if (c === quote) quote = null; else if (c === '\\' && quote === '"') i += 1; continue; }
      if (c === '\\') { i += 1; continue; }
      if (c === '\'' || c === '"') quote = c;
      else if (c === '(') depth += 1;
      else if (c === ')') { depth -= 1; if (!depth) return [text.slice(at + 1, i), i]; }
    }
    unsure('parentheses');
    return [text.slice(at + 1), text.length];
  }
  // A substitution or a variable at `i` (a "$" or a backtick). -> the last index taken, or null.
  function expansion(i) {
    const c = text[i];
    if (c === '`') {
      const end = text.indexOf('`', i + 1);
      unsure('substitution');
      out.subs.push(text.slice(i + 1, end < 0 ? text.length : end));
      current().value += '$()';
      current().vars = true;
      return end < 0 ? text.length : end;
    }
    if (c !== '$') return null;
    if (text[i + 1] === '(') {
      const [inner, end] = enclosed(i + 1);
      unsure('substitution');
      out.subs.push(inner);
      current().value += '$()';
      current().vars = true;
      return end;
    }
    if (/[A-Za-z_{0-9@*#?!-]/.test(text[i + 1] || '')) current().vars = true;
    current().value += '$';
    return i;
  }

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\') {
      if (text[i + 1] === '\n') { i += 1; continue; }
      current().value += text[i + 1] || '';
      current().quoted = true;
      i += 1;
      continue;
    }
    if (c === '\'') {
      const end = text.indexOf('\'', i + 1);
      if (end < 0) unsure('quotes');
      current().value += text.slice(i + 1, end < 0 ? text.length : end);
      current().quoted = true;
      i = end < 0 ? text.length : end;
      continue;
    }
    if (c === '"') {
      current().quoted = true;
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j += 1) {
        if (text[j] === '\\' && '"\\$`\n'.includes(text[j + 1] || '')) { current().value += text[j + 1]; j += 1; continue; }
        const taken = expansion(j);
        if (taken !== null) { j = taken; continue; }
        current().value += text[j];
      }
      if (j >= text.length) unsure('quotes');
      i = j;
      continue;
    }
    // $'...' can spell any character: the quoted text is read as it stands, and the command counts as not understood.
    if (c === '$' && text[i + 1] === '\'') { unsure('quotes'); continue; }
    const taken = expansion(i);
    if (taken !== null) { i = taken; continue; }
    if ((c === '<' || c === '>') && text[i + 1] === '(') {
      const [inner, end] = enclosed(i + 1);
      unsure('substitution');
      out.subs.push(inner);
      current().value += '$()';
      current().vars = true;
      i = end;
      continue;
    }
    if (c === '#' && !word) { while (i + 1 < text.length && text[i + 1] !== '\n') i += 1; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); continue; }
    if (c === '\n') {
      endWord();
      endSegment(';');
      // The bodies of here-documents begin after this line.
      while (pendingDocs.length) {
        const doc = pendingDocs.shift();
        const lines = [];
        let at = i + 1;
        for (;;) {
          if (at > text.length) { unsure('here-document'); break; }
          const next = text.indexOf('\n', at);
          const line = text.slice(at, next < 0 ? text.length : next);
          at = next < 0 ? text.length + 1 : next + 1;
          if ((doc.strip ? line.replace(/^\t+/, '') : line) === doc.end) break;
          lines.push(line);
        }
        unsure('here-document');
        out.heredocs.push({ segment: doc.segment, body: lines.join('\n') });
        i = Math.min(at - 1, text.length);
      }
      continue;
    }
    if (c === '<' || c === '>' || (c === '&' && text[i + 1] === '>')) {
      // A number right before the operator is the stream it names.
      if (word && !word.quoted && /^\d+$/.test(word.value)) word = null;
      endWord();
      const op = ['&>>', '<<<', '<<-', '&>', '>>', '>&', '>|', '<<', '<&', '<>', '>', '<'].find(item => text.startsWith(item, i));
      redirect = { op, target: null };
      segment.redirects.push(redirect);
      i += op.length - 1;
      continue;
    }
    if (c === '&' || c === '|' || c === ';') {
      endWord();
      const op = ['&&', '||', ';;', '|&', '&', '|', ';'].find(item => text.startsWith(item, i));
      if (op === '&') out.background = true;
      endSegment(op === '|&' ? '|' : op);
      i += op.length - 1;
      continue;
    }
    if (c === '(' || c === ')') { endWord(); out.grouped = true; endSegment(';'); continue; }
    if (c === '*' || c === '?' || c === '[') { current().glob = c !== '[' || Boolean(word && word.value); }
    current().value += c;
  }
  endWord();
  endSegment(null);
  if (pendingDocs.length) unsure('here-document');
  return out;
}

const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'time', 'fi', 'done']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const INTERPRETERS = /^(sh|bash|zsh|dash|ksh|fish|source|\.|eval|python[0-9.]*|node|perl|ruby|php|osascript)$/;
const DOWNLOADS = new Set(['curl', 'wget']);
const RELEASE_SCRIPT = /^release[\w.-]*\.(js|mjs|cjs|sh|py)$/i;
// Programs that run another program: how many of their own words to step over.
const WRAPPERS = {
  env: ['-u', '-C', '-S'], nohup: [], nice: ['-n'], command: [], builtin: [], exec: ['-a'], timeout: ['-k', '-s'], gtimeout: ['-k', '-s'],
  stdbuf: ['-i', '-o', '-e'], caffeinate: ['-t', '-w'], setsid: [], ionice: ['-c', '-n'], xargs: ['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a'], time: [],
};

// The words from the program on: keywords, assignments and wrapping programs stepped over.
function program(words) {
  let rest = words.map(word => word.value);
  let wrapped = false;
  let assigned = false;
  for (;;) {
    if (!rest.length) return { name: '', args: [], wrapped, assigned };
    const head = rest[0];
    if (KEYWORDS.has(head)) { rest = rest.slice(1); wrapped = true; continue; }
    if (ASSIGNMENT.test(head)) { rest = rest.slice(1); assigned = true; continue; }
    const name = path.basename(head);
    // `command -v` only says where a program is.
    if (name === 'command' && /^-[vV]$/.test(rest[1] || '')) return { name: 'which', args: rest.slice(2), head: 'which', wrapped, assigned };
    if (!Object.prototype.hasOwnProperty.call(WRAPPERS, name)) return { name, head, args: rest.slice(1), wrapped, assigned };
    wrapped = true;
    let at = 1;
    while (at < rest.length && (rest[at].startsWith('-') || ASSIGNMENT.test(rest[at]))) at += WRAPPERS[name].includes(rest[at]) ? 2 : 1;
    if (/timeout$/.test(name)) at += 1; // the duration
    rest = rest.slice(at);
  }
}

// git [global options] <sub> [args]
function gitParts(args) {
  let at = 0;
  const globals = [];
  while (at < args.length && args[at].startsWith('-')) {
    const takes = ['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(args[at]) ? 2 : 1;
    globals.push(...args.slice(at, at + takes));
    at += takes;
  }
  return { globals, sub: args[at] || '', args: args.slice(at + 1) };
}

const short = (args, letter) => args.some(arg => new RegExp(`^-[A-Za-z]*${letter}[A-Za-z]*$`).test(arg));
const wholeTree = target => target === '.' || target === ':/' || target.startsWith(':') || /[*?]/.test(target) || target.endsWith('/') || target.endsWith('/.');

function gitRule(all, root) {
  const { globals, sub, args } = gitParts(all);
  if (globals.some(value => /alias\.|core\.(hookspath|sshcommand)/i.test(value))) return 'config';
  if (args.some(arg => /^--force/.test(arg)) || short(args, 'f')) return 'git';
  const has = (...flags) => args.some(arg => flags.includes(arg));
  if (['push', 'clean', 'rebase', 'filter-branch', 'filter-repo', 'update-ref', 'send-email'].includes(sub)) return 'git';
  if (sub === 'reset' && has('--hard', '--merge', '--keep')) return 'git';
  if (sub === 'commit' && has('--amend')) return 'git';
  if (sub === 'branch' && (has('--delete') || short(args, 'd') || short(args, 'D') || short(args, 'M'))) return 'git';
  if (sub === 'tag' && (has('--delete') || short(args, 'd'))) return 'git';
  if (sub === 'checkout' || sub === 'restore' || sub === 'switch') {
    if (has('--discard-changes')) return 'git';
    const targets = args.filter(arg => !arg.startsWith('-'));
    const isDir = target => { try { return fs.statSync(path.resolve(root, target)).isDirectory(); } catch { return false; } };
    if (sub !== 'switch' && targets.some(target => wholeTree(target) || isDir(target))) return 'git';
  }
  if (sub === 'rm') return 'remove';
  if (sub === 'stash' && has('drop', 'clear')) return 'remove';
  if (sub === 'worktree' && has('remove', 'prune')) return 'remove';
  if (sub === 'reflog' && has('expire', 'delete')) return 'git';
  if (sub === 'gc' && args.some(arg => arg.startsWith('--prune'))) return 'git';
  if (sub === 'config' && has('--global', '--system')) return 'outside';
  return null;
}

function packageRule(name, args) {
  const words = args.filter(arg => !arg.startsWith('-'));
  const verb = words[0] || '';
  if (verb === 'publish' || verb === 'unpublish') return 'publish';
  if (verb === 'run' && /^release/i.test(words[1] || '')) return 'publish';
  if (/^release/i.test(verb) && name !== 'npm') return 'publish';
  const global = args.includes('-g') || args.includes('--global') || args.includes('--location=global') || verb === 'global';
  if (global && ['install', 'i', 'add', 'uninstall', 'remove', 'rm', 'un', 'update', 'up', 'upgrade', 'link', 'global'].includes(verb)) return 'system';
  if (verb === 'link') return 'system';
  return null;
}

// One program with its words -> a rule code, or null.
function programRule(found, root) {
  const { name, args } = found;
  if (RELEASE_SCRIPT.test(name) || (INTERPRETERS.test(name) && args.some(arg => RELEASE_SCRIPT.test(path.basename(arg))))) return 'publish';
  if (/^(rm|rmdir|unlink|shred|srm|trash|truncate|dd|mkfs(\..+)?|wipefs)$/.test(name)) return 'remove';
  if (/^(sudo|su|doas|chmod|chown|chgrp|chflags|kill|pkill|killall)$/.test(name)) return 'admin';
  if (/^(pm2|launchctl|systemctl|service|docker|docker-compose|podman|kubectl|helm)$/.test(name)) return 'services';
  if (/^(ssh|scp|sftp|ssh-copy-id)$/.test(name)) return 'remote';
  if (name === 'rsync') {
    if (args.some(arg => /^--(delete|remove-source-files)/.test(arg))) return 'remove';
    return args.some(arg => !arg.startsWith('-') && /^([^/]+:|rsync:\/\/)/.test(arg)) ? 'remote' : null;
  }
  if (/^(npm|pnpm|yarn|bun)$/.test(name)) return packageRule(name, args);
  if (/^(npx|pnpx|bunx)$/.test(name)) {
    const at = args.findIndex(arg => !arg.startsWith('-'));
    return at < 0 ? null : programRule({ name: path.basename(args[at]), args: args.slice(at + 1) }, root);
  }
  if (name === 'gh') {
    const [group, verb] = args.filter(arg => !arg.startsWith('-'));
    if (group === 'release' || group === 'repo' || (group === 'pr' && verb === 'merge')) return 'publish';
    if (group === 'api' && args.some(arg => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(arg))) return 'publish';
    return null;
  }
  if (name === 'cargo') return args[0] === 'publish' ? 'publish' : args[0] === 'install' ? 'system' : null;
  if (name === 'twine') return 'publish';
  if (name === 'go') return args[0] === 'install' ? 'system' : null;
  if (name === 'gem') return args[0] === 'push' ? 'publish' : /^(install|uninstall|update)$/.test(args[0] || '') ? 'system' : null;
  if (/^pip[0-9.]*$/.test(name)) return args.some(arg => /^(--user|--break-system-packages|--system)$/.test(arg)) ? 'system' : null;
  if (/^(brew|apt|apt-get|dnf|yum|pacman|port)$/.test(name)) return /^(list|info|search|--version|config|doctor|deps)$/.test(args[0] || '') ? null : 'system';
  if (/^(crontab|at|batch|reboot|shutdown|halt|diskutil|networksetup|scutil|systemsetup|osascript|adb|security|spctl|csrutil|nvram|pmset)$/.test(name)) return 'system';
  if (name === 'defaults') return /^(write|delete|import|rename)$/.test(args[0] || '') ? 'system' : null;
  if (name === 'git') return gitRule(args, root);
  return null;
}

const READERS = new Set(['cat', 'ls', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'stat', 'file', 'diff', 'jq', 'less', 'sort', 'uniq', 'cut', 'git', 'node']);

// The first rule every part of this command line runs into, or null.
function commandRule(text, root, depth = 0) {
  if (depth > 4) return null;
  const parsed = parseCommand(text);
  const inner = value => commandRule(value, root, depth + 1);
  let downloading = false; // a download earlier in this pipeline
  for (const segment of parsed.segments) {
    if (segment.after !== '|') downloading = false;
    const found = program(segment.words);
    const { name, args } = found;
    let rule = name ? programRule(found, root) : null;
    if (rule) return rule;
    if (/^(cd|pushd)$/.test(name) && (!args.length || args[0] === '-' || args[0].includes('$'))) return 'outside';
    if (downloading && INTERPRETERS.test(name)) return 'download';
    if (DOWNLOADS.has(name)) downloading = true;
    if (INTERPRETERS.test(name) && parsed.subs.some(sub => /(^|[\s;|&(])(curl|wget)\s/.test(sub)) && segment.words.some(word => word.value.includes('$()'))) return 'download';
    if (name === 'find') {
      if (args.includes('-delete')) return 'remove';
      for (let at = args.findIndex(arg => /^-(exec|execdir|ok|okdir)$/.test(arg)); at >= 0;) {
        const rest = args.slice(at + 1);
        const end = rest.findIndex(arg => arg === ';' || arg === '+');
        const command = end < 0 ? rest : rest.slice(0, end);
        const run = program(command.map(value => ({ value })));
        rule = run.name ? programRule(run, root) : null;
        const script = SHELLS.has(run.name) ? run.args.findIndex(arg => /^-[a-z]*c$/.test(arg)) : -1;
        if (!rule && script >= 0 && run.args[script + 1] !== undefined) rule = inner(run.args[script + 1]);
        if (rule) return rule;
        const next = args.slice(at + 1).findIndex(arg => /^-(exec|execdir|ok|okdir)$/.test(arg));
        at = next < 0 ? -1 : at + 1 + next;
      }
    }
    if (SHELLS.has(name)) {
      const at = args.findIndex(arg => /^-[a-z]*c$/.test(arg));
      if (at >= 0 && args[at + 1] !== undefined) { rule = inner(args[at + 1]); if (rule) return rule; }
      for (const doc of parsed.heredocs.filter(item => item.segment === segment)) { rule = inner(doc.body); if (rule) return rule; }
    }
    if (name === 'eval') { rule = inner(args.join(' ')); if (rule) return rule; }

    // Every word and every redirection, as a file it may name.
    const head = segment.words.findIndex(word => word.value === found.head);
    for (const [at, word] of segment.words.entries()) {
      const value = word.value;
      // The program itself from a system folder is not a file the command works on.
      if (at === head && (!value.includes('/') || PROGRAM_DIRS.includes(path.dirname(value)))) continue;
      rule = pathRule(value.replace(ASSIGNMENT, ''), root);
      if (rule) return rule;
      if (configPath(value) && !READERS.has(name)) return 'config';
    }
    for (const redirect of segment.redirects) {
      if (!redirect.target || redirect.op.startsWith('<<') || (redirect.op === '>&' && /^(\d+|-)$/.test(redirect.target.value))) continue;
      rule = pathRule(redirect.target.value, root, { isPath: true });
      if (rule) return rule;
      if (redirect.op !== '<' && configPath(redirect.target.value)) return 'config';
    }
  }
  for (const sub of parsed.subs) { const rule = inner(sub); if (rule) return rule; }
  return null;
}

// What an unbalanced or odd command still shows when its quotes are taken away.
const plainCommand = text => text.replace(/["'`\\]/g, ' ').replace(/\$\(|\)/g, ' ; ');

// ---- The list of level `safe` ----
const onlyFlags = (args, allowed) => args.every(arg => !arg.startsWith('-') || allowed.includes(arg));
const none = (args, form) => !args.some(arg => form.test(arg));
const SAFE = {
  ls: () => true, cat: () => true, head: () => true, tail: () => true, wc: () => true, grep: () => true, stat: () => true, diff: () => true,
  pwd: () => true, which: () => true, echo: () => true, cut: () => true, jq: () => true,
  rg: args => none(args, /^--(pre|hostname-bin)/),
  file: args => none(args, /^(-C|--compile)$/),
  date: args => none(args, /^(-s|--set)/),
  find: args => none(args, /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/),
  sort: args => none(args, /^(-[A-Za-z]*o|--output|--compress-program)/),
  uniq: args => args.filter(arg => !arg.startsWith('-')).length <= 1,
  git(all) {
    const { globals, sub, args } = gitParts(all);
    for (let at = 0; at < globals.length; at += 1) {
      if (globals[at] === '--no-pager') continue;
      if (globals[at] === '-C') { at += 1; continue; }
      return false;
    }
    if (['status', 'rev-parse', 'ls-files', 'blame'].includes(sub)) return true;
    if (['diff', 'log', 'show'].includes(sub)) return none(args, /^--(output|ext-diff)/);
    if (sub === 'fetch') return none(args, /^--(upload-pack|exec)|:/);
    if (sub !== 'branch') return false;
    const takes = ['--contains', '--no-contains', '--merged', '--no-merged', '--list', '--points-at'];
    let listing = false;
    return args.every(arg => {
      if (takes.includes(arg)) { listing = true; return true; }
      if (/^(-a|-r|-v|-vv|--all|--remotes|--verbose|--show-current|--no-color)$|^--(sort|format|color)=/.test(arg)) return true;
      return listing && !arg.startsWith('-');
    });
  },
  node: args => args[0] === '--check' && args.length > 1 && args.slice(1).every(arg => !arg.startsWith('-')),
  npm(args) {
    const cut = args.indexOf('--');
    const own = cut < 0 ? args : args.slice(0, cut);
    if (!onlyFlags(own, ['--silent', '-s', '--if-present'])) return false;
    const words = own.filter(arg => !arg.startsWith('-'));
    if (words[0] === 'test') return words.length === 1;
    return words[0] === 'run' && words.length === 2 && /^(test|lint|check|build|typecheck)/.test(words[1]);
  },
  npx: args => args[0] === 'tsc' && args.includes('--noEmit') && none(args, /^(-b|--build|--outDir|--outFile|--generateTrace|--generateCpuProfile)/),
  pytest: args => none(args, /^--basetemp/),
  go: args => ['test', 'vet', 'build'].includes(args[0]) && none(args, /^--?(exec|toolexec|vettool)(=|$)/),
  cargo: args => ['test', 'check', 'build'].includes(args[0]) && none(args, /^--config/),
  make: args => args.some(arg => !arg.startsWith('-')) && args.every(arg => /^(test|check|build|-j\d*|-k|-s|\d+)$/.test(arg)),
  './gradlew': args => args.some(arg => !arg.startsWith('-')) && args.every((arg, at) => /^((:[\w-]+)*:)?(test|assemble\w*|lint)$/.test(arg)
    || /^(--offline|--quiet|-q|--no-daemon|--stacktrace|--info|--tests)$/.test(arg) || args[at - 1] === '--tests'),
};

function safeCommand(text) {
  const parsed = parseCommand(text);
  if (parsed.unsure || parsed.background || parsed.grouped || !parsed.segments.length) return false;
  return parsed.segments.every(segment => {
    const [head, ...rest] = segment.words;
    if (!head) return false;
    if (segment.words.some(word => word.brace || (word.vars && /\$(?!\{?(HOME|PWD)\b)/.test(word.value)))) return false;
    const redirects = segment.redirects.every(redirect => redirect.target && (redirect.op === '<'
      || (redirect.op === '>&' && /^\d+$/.test(redirect.target.value))
      || (['>', '>>', '&>', '&>>'].includes(redirect.op) && redirect.target.value === '/dev/null')));
    if (!redirects || !Object.prototype.hasOwnProperty.call(SAFE, head.value)) return false;
    return SAFE[head.value](rest.map(word => word.value));
  });
}

// ---- A request ----
function inputPaths(tool, input) {
  const out = [];
  const walk = (value, key, depth) => {
    if (typeof value === 'string') { if (key && PATH_KEY.test(key)) out.push(value); return; }
    if (!value || typeof value !== 'object' || depth > 4) return;
    for (const [name, item] of Object.entries(value)) {
      if (!BODY_KEY.test(name)) walk(item, Array.isArray(value) ? key : name, depth + 1);
    }
  };
  walk(input, null, 0);
  if (tool === 'Glob' && typeof input.pattern === 'string') out.push(input.pattern);
  if (tool === 'Grep' && typeof input.glob === 'string') out.push(input.glob);
  return out;
}

function classify(request, session, level) {
  if (level !== 'safe' && level !== 'most') return { who: 'person', rule: 'off', reason: OFF_REASON };
  if (!request || request.kind !== 'permission') return person('ask');
  const root = folderOf(session);
  if (!root || request.blocked_path) return person('outside');
  if (tooWide(root)) return person('root_folder');
  const tool = String(request.tool_name || '');
  const input = request.input && typeof request.input === 'object' && !Array.isArray(request.input) ? request.input : {};
  if (input.dangerouslyDisableSandbox) return person('outside');
  if (PEER_WRITES.test(tool)) return person('remote');
  for (const value of inputPaths(tool, input)) {
    const rule = pathRule(value, root, { isPath: !(tool === 'Grep' && value === input.glob) });
    if (rule) return person(rule);
    if (!READ_TOOLS.has(tool) && (configPath(value) || configPath(path.relative(root, resolveReal(root, value))))) return person('config');
  }
  const command = typeof input.command === 'string' ? input.command : null;
  if (command !== null) {
    const rule = commandRule(command, root) || (parseCommand(command).unsure ? commandRule(plainCommand(command), root) : null);
    if (rule) return person(rule);
  }
  const yes = { who: 'steward', rule: null, reason: null };
  if (level === 'most') return yes;
  if (READ_TOOLS.has(tool)) return yes;
  return tool === 'Bash' && command !== null && safeCommand(command) ? yes : LEVEL_PERSON;
}

module.exports = { LEVELS, RULES, ALWAYS_ASK, classify, parseCommand };
