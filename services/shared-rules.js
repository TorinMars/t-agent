'use strict';
// Shared rules ("Shared rules" in docs/design/shared-rules.md): one text of Claude rules for every linked engine, edited in Settings > Claude (the
// Shared tab) and carried by the settings sync like any other shared setting. It replaced the rules and skills sync (a source that pushed files to
// receivers), which the user removed on 2026-12-05 because it set up Claude per device beside the shared Claude settings.
//   Stored   in the system_state key shared_rules_v1 as { content } (shared; settings sync group shared-rules, a core group, carried whole: the newest
//            save wins). No row = nothing was ever saved: this engine leaves its files alone.
//   Applied  by this engine to itself when the text is saved here, when it comes in from the sync, and once at server start:
//              <claude>/shared/CLAUDE.shared.md  the text, under one comment line that says where to edit it; written only when it differs, and the
//                                                text it replaces is kept first in <data>/shared-rules/replaced/ (the 20 newest)
//              <claude>/CLAUDE.md               one managed import line at the top; nothing else in the file changes
//            <claude> is the managed Claude home of the sessions (lib/claude-home.js). It also runs on a company computer. A failure is one
//            `[shared-rules]` log line with its code, is kept in memory (`last`), and is never thrown out of the save, the sync or the start.
//   Carried over once at start from the old sync: an engine that was its source (rule_sync_v1 role "source") and has no shared text yet saves the
//   text of its shared rules file as the shared text. The old rule_sync_v1 row is then removed; files the old sync wrote stay where they are.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');
const { claudeHome } = require('../lib/claude-home');

const KEY = 'shared_rules_v1';
const GROUP = 'shared-rules';
const OLD_KEY = 'rule_sync_v1'; // the role of the removed rules and skills sync, read once at start
const MAX_BYTES = 256 * 1024;
const KEEP_REPLACED = 20;
const PLACE = 'Settings > Claude > Shared rules';
const NOTICE = `<!-- Shared by T-Agent with every linked device. Edit it in the T-Agent page (${PLACE}); changes made here are replaced. -->`;
// Our notice, and the one the old sync put on a receiver ("Synced by T-Agent from <source>..."): neither is part of the text.
const NOTICE_LINE = /^<!-- (?:Shared|Synced) by T-Agent [^\n]*-->\r?\n(?:\r?\n)?/;
const IMPORT_COMMENT = `<!-- Managed by T-Agent (shared rules): the next line imports the rules shared by every linked device (${PLACE}). -->`;
// The comment the old sync wrote above the same line; replaced by the one above when found.
const OLD_IMPORT_COMMENT = '<!-- Managed by T-Agent (rules and skills sync): the next line imports the shared rules. Remove it in T-Agent Settings. -->';
const REVISION = /^[0-9a-f]{64}$/;

class SharedRulesError extends Error {
  constructor(code, statusCode = 400, extra = {}) { super(code); this.name = 'SharedRulesError'; this.code = code; this.statusCode = statusCode; this.extra = extra; }
}
const fail = (code, statusCode, extra) => { throw new SharedRulesError(code, statusCode, extra); };

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const isMissing = error => error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
const withoutNotice = text => String(text || '').replace(NOTICE_LINE, '');
const fileText = content => `${NOTICE}\n\n${content}`;

// Where the files are, for the Claude home of the sessions.
function layout({ env = process.env, home = os.homedir() } = {}) {
  const claudeDir = claudeHome({ env, home });
  const sharedRules = path.join(claudeDir, 'shared', 'CLAUDE.shared.md');
  return {
    claudeDir, sharedRules,
    claudeMd: path.join(claudeDir, 'CLAUDE.md'),
    // Claude Code resolves `~/` in an import; a config dir elsewhere is named by its absolute path.
    importLine: claudeDir === path.join(home, '.claude') ? '@~/.claude/shared/CLAUDE.shared.md' : `@${sharedRules}`,
  };
}

// The text as it travels and is stored: { content } with a string of at most MAX_BYTES, well-formed and without NUL; else null.
function validValue(value) {
  if (!isPlainObject(value) || typeof value.content !== 'string') return null;
  const { content } = value;
  if (content.includes('\0') || !content.isWellFormed() || Buffer.byteLength(content, 'utf8') > MAX_BYTES) return null;
  return { content };
}
const readValue = db => validValue(readState(db, KEY));

// Write to a temporary file next to the target, then rename it over the target: a reader sees the old or the new text, never half of it.
function writeAtomic(file, data, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.t-agent-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temp, data, { mode, flag: 'wx' });
    fs.chmodSync(temp, mode);
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* nothing was written */ }
    throw error;
  }
}

// A file of the person (CLAUDE.md, the shared rules): a symlink (a dotfiles setup) is written through, so the link stays, and the file keeps its mode.
// A link that points nowhere, or a folder at that name, is refused rather than replaced.
function userFile(file) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { if (isMissing(error)) return { file, mode: 0o644, text: null }; throw error; }
  if (stat.isSymbolicLink()) {
    let real;
    try { real = fs.realpathSync(file); } catch { fail('SHARED_RULES_FILE_UNSAFE', 409, { item: file }); }
    const target = fs.statSync(real);
    if (!target.isFile()) fail('SHARED_RULES_FILE_UNSAFE', 409, { item: file });
    return { file: real, mode: target.mode & 0o777, text: fs.readFileSync(real, 'utf8') };
  }
  if (!stat.isFile()) fail('SHARED_RULES_FILE_UNSAFE', 409, { item: file });
  return { file, mode: stat.mode & 0o777, text: fs.readFileSync(file, 'utf8') };
}

// The import line in CLAUDE.md: once, at the top, under the comment that marks it as ours. The old sync's comment above it is replaced; nothing else changes.
const lineMatches = (line, wanted) => line.replace(/\r$/, '').trim() === wanted;
const hasImportLine = (text, importLine) => typeof text === 'string' && text.split('\n').some(line => lineMatches(line, importLine));
function withImportLine(text, importLine) {
  if (hasImportLine(text, importLine)) {
    const lines = text.split('\n');
    const at = lines.findIndex(line => lineMatches(line, importLine));
    if (at > 0 && lineMatches(lines[at - 1], OLD_IMPORT_COMMENT)) { lines[at - 1] = IMPORT_COMMENT; return lines.join('\n'); }
    return text;
  }
  const head = `${IMPORT_COMMENT}\n${importLine}\n`;
  return text ? `${head}\n${text}` : head;
}

const errorCode = error => (error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'SHARED_RULES_FAILED');

// options: db, env, home (the home of the terminal user), dataDir (<data>, for the replaced copies), log { info, warn }, schedule(fn), now() -> ms.
function createSharedRules({ db, env = process.env, home = os.homedir(), dataDir = null, log = console, schedule = setImmediate, now = Date.now } = {}) {
  let last = null; // what the latest apply did: { at, action, code?, message?, replaced? }, in memory only
  const paths = () => layout({ env, home });
  const stamp = () => new Date(now()).toISOString();

  // The text of the shared rules file on this machine without its notice, or null when there is none (or it cannot be read).
  function localText() {
    try { const { text } = userFile(paths().sharedRules); return text === null ? null : withoutNotice(text); } catch { return null; }
  }

  function view() {
    const stored = readValue(db);
    const p = paths();
    const content = stored ? stored.content : (localText() || '');
    let importPresent = false;
    try { importPresent = hasImportLine(userFile(p.claudeMd).text, p.importLine); } catch { /* shown as missing */ }
    return {
      configured: Boolean(stored), content, content_revision: sha256(content), size: Buffer.byteLength(content, 'utf8'), max_bytes: MAX_BYTES,
      path: p.sharedRules, claude_md_path: p.claudeMd, import_line: p.importLine, import_line_present: importPresent, last,
    };
  }

  // Saves the text from the page. `base_revision` is the revision the editor started from: when the stored text changed meanwhile the answer is
  // 409 SHARED_RULES_CHANGED with the current text. Throws a 400 for a bad body, 413 over the size limit.
  function save(body) {
    if (!isPlainObject(body)) fail('SHARED_RULES_INVALID', 400, { field: 'body' });
    const { content, base_revision: base } = body;
    if (typeof content !== 'string') fail('SHARED_RULES_INVALID', 400, { field: 'content' });
    if (typeof base !== 'string' || !REVISION.test(base)) fail('SHARED_RULES_INVALID', 400, { field: 'base_revision' });
    if (content.includes('\0')) fail('SHARED_RULES_INVALID', 400, { field: 'content', reason: 'nul' });
    if (!content.isWellFormed()) fail('SHARED_RULES_INVALID', 400, { field: 'content', reason: 'utf8' });
    if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) fail('SHARED_RULES_TOO_LARGE', 413, { max_bytes: MAX_BYTES });
    const current = view();
    if (base !== current.content_revision) fail('SHARED_RULES_CHANGED', 409, { current: { content: current.content, content_revision: current.content_revision } });
    writeState(db, KEY, { content });
    settingChanged(GROUP);
    apply('save');
    return view();
  }

  // Keeps the text a write is about to replace, unless it is only the notice or empty. Returns the copy's path, or null.
  function keepReplaced(text) {
    if (!dataDir || !withoutNotice(text).trim()) return null;
    const dir = path.join(dataDir, 'shared-rules', 'replaced');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${stamp().replace(/:/g, '-')}-CLAUDE.shared.md`);
    fs.writeFileSync(file, text, { mode: 0o600 });
    const old = fs.readdirSync(dir).filter(name => name.endsWith('-CLAUDE.shared.md')).sort();
    for (const name of old.slice(0, Math.max(0, old.length - KEEP_REPLACED))) fs.rmSync(path.join(dir, name), { force: true });
    return file;
  }

  // Writes the stored text to this machine. All synchronous, so two runs never overlap. Returns { skipped } or { action, replaced? }.
  function apply(reason = 'manual') {
    const stored = readValue(db);
    if (!stored) return { skipped: 'no-value' };
    const p = paths();
    try {
      const wanted = fileText(stored.content);
      const target = userFile(p.sharedRules);
      let action = 'unchanged';
      let replaced = null;
      if (target.text !== wanted) {
        // A text that differs from the new one (an edit by hand, or the text before this change) is kept first.
        if (target.text !== null && withoutNotice(target.text) !== stored.content) replaced = keepReplaced(target.text);
        writeAtomic(target.file, wanted, target.mode);
        action = 'written';
      }
      const md = userFile(p.claudeMd);
      const next = withImportLine(md.text, p.importLine);
      if (next !== md.text) writeAtomic(md.file, next, md.mode);
      last = { at: stamp(), action, ...(replaced ? { replaced } : {}) };
      if (action === 'written') log.info(`[shared-rules] wrote ${p.sharedRules} (${reason})`);
      return { action, ...(replaced ? { replaced } : {}) };
    } catch (error) {
      const code = errorCode(error);
      last = { at: stamp(), action: 'failed', code, message: (error && error.message) || 'The shared rules could not be written' };
      log.warn(`[shared-rules] the shared rules could not be written (${reason}) [${code}]: ${error && error.message}`);
      return { action: 'failed', code };
    }
  }

  // After a change the sync stored, or at the start: later, outside the caller, never thrown.
  function scheduleApply(reason) {
    schedule(() => { try { apply(reason); } catch (error) { log.warn(`[shared-rules] applying the shared rules failed: ${error && error.message}`); } });
  }

  // Once at start: an engine that was the source of the old rules and skills sync carries its shared rules file over as the shared text, when there is
  // none yet; then the old sync's row goes. Returns what it did.
  function carryOver() {
    const old = readState(db, OLD_KEY);
    if (old === null) return { carried: false };
    let carried = false;
    if (isPlainObject(old) && old.role === 'source' && !readValue(db)) {
      const text = localText();
      if (text !== null && validValue({ content: text })) {
        writeState(db, KEY, { content: text });
        settingChanged(GROUP);
        carried = true;
        log.info('[shared-rules] the shared rules of the former rules and skills sync are now the shared rules of every linked device');
      }
    }
    writeState(db, OLD_KEY, null);
    return { carried };
  }

  // At server start: carry the old sync over, then write the stored text here. Never thrown.
  function start() {
    try { carryOver(); } catch (error) { log.warn(`[shared-rules] the former rules and skills sync could not be carried over: ${error && error.message}`); }
    return apply('start');
  }

  return { view, save, apply, scheduleApply, carryOver, start, paths };
}

let shared = null;
function getSharedRules() {
  if (!shared) {
    const { terminalUserHome } = require('../lib/terminal-user');
    shared = createSharedRules({ db: require('../db'), home: terminalUserHome({ env: process.env }), dataDir: require('../lib/data-home').paths().root });
  }
  return shared;
}
const setSharedRules = service => { shared = service; };

// The settings sync group shared-rules (services/settings-sync.js): the value, or null while nothing was saved. A value received from the sync is
// written to this machine right after it is stored (never inside the sync's own call).
function exportForSync({ db }) {
  return readValue(db);
}
function importFromSync({ db }, owner, value) {
  if (value !== null && validValue(value) === null) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  writeState(db, KEY, value && validValue(value));
  if (shared) shared.scheduleApply('sync');
}

module.exports = {
  createSharedRules, getSharedRules, setSharedRules, exportForSync, importFromSync, validValue, layout, withImportLine, hasImportLine, withoutNotice,
  SharedRulesError, KEY, GROUP, OLD_KEY, MAX_BYTES, NOTICE, IMPORT_COMMENT, OLD_IMPORT_COMMENT,
};
