'use strict';
// The model, thinking effort and permission mode a Claude terminal runs with, read at a switch to the chat so that the chat goes on with them
// ("Switching between terminal and chat" in docs/design/claude-chat.md). Sources, newest truth first:
//   - permission mode: the mode line Claude Code draws under its input box (lib/claude-screen.js), which follows Shift+Tab at once; without one, the
//     transcript. `bypassPermissions` is carried from the screen only: a transcript can be older than a Shift+Tab.
//   - model and effort: the transcript (the newest answer, and a later /model or /effort).
// A transcript record older than `since` (when the terminal was started from the chat) does not replace a value the chat holds: the terminal was
// started with that value. A value that cannot be told is left out, and the chat keeps what it has.
const { MODEL_NAME } = require('./agent-backends');
const { isEffort, PERMISSIONS, NO_VALUE_PERMISSION } = require('./claude-session-defaults');
const { entriesFromEnd } = require('./claude-transcript');
const { readModeLine } = require('./claude-screen');

// How much of the end of a transcript is looked at.
const MAX_BYTES = 4 * 1024 * 1024;
// From the most careful mode to the widest one.
const CAREFUL = ['plan', 'dontAsk', NO_VALUE_PERMISSION, 'acceptEdits', 'auto', 'bypassPermissions'];
const ONE_M = /\[1m\]$/i;
const CLAUDE_MODEL = /^(?:claude-|opus|sonnet|haiku|fable|default$)/i;

const validMode = mode => (mode === 'manual' ? NO_VALUE_PERMISSION : mode === NO_VALUE_PERMISSION || PERMISSIONS.includes(mode) ? mode : undefined);
const validModel = model => (typeof model === 'string' && MODEL_NAME.test(model) && CLAUDE_MODEL.test(model) ? model : undefined);
const base = model => String(model || '').replace(ONE_M, '').replace(/-\d{8}$/, '');
const carefulOf = (one, two) => (CAREFUL.indexOf(one) <= CAREFUL.indexOf(two) ? one : two);
const plain = text => String(text).replace(/\u001b\[[0-9;]*m/g, '').replace(/`/g, '');

// The model named by the answer of /model: an alias, a full id, or a display name such as "Opus 5.5 (1M context)". undefined: not known.
function namedModel(name) {
  const alias = /^([a-z]+(?:\[1m\])?) \(claude-[^)]*\)$/.exec(name);
  if (alias) return validModel(alias[1]);
  const shown = /^(Opus|Sonnet|Haiku|Fable) (\d{1,2})(?:\.(\d{1,2}))?( \(1M context\))?$/i.exec(name);
  if (shown) return validModel(`claude-${shown[1].toLowerCase()}-${shown[2]}${shown[3] ? `-${shown[3]}` : ''}${shown[4] ? '[1m]' : ''}`);
  return validModel(name);
}

// What the output of /model or /effort says: { model?: { value }, effort?: { value } }, or {} for other output. `value: undefined` means that the
// setting changed to something that cannot be named; `effort: null` that it went back to the model's own.
function commandOutput(content) {
  const found = /^\s*<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(content);
  if (!found) return {};
  const text = plain(found[1]).trim();
  const out = {};
  const model = /^Set model to (.+?)(?:\s+and saved\b|\s+\u00b7|\s+with |\s+for this session|\n|$)/.exec(text);
  if (model) {
    out.model = { value: namedModel(model[1].trim()), command: true };
    const effort = /(?:with |\u00b7 )(\w+) effort/.exec(text);
    if (effort && isEffort(effort[1])) out.effort = { value: effort[1] };
  }
  const effort = /^(?:Set effort level to|Effort level set to) (\w+)/.exec(text);
  if (effort) out.effort = { value: isEffort(effort[1]) ? effort[1] : effort[1] === 'auto' ? null : undefined };
  return out;
}

// What the entries of the end of a transcript (in file order) say: { model?, effort?, mode?: { value, at }, long: Set of ids used with 1M context }.
function evidenceOf(entries) {
  const out = { long: new Set() };
  let at = 0;
  let sdk = false; // whether the newest message was written by an SDK process, whose `permission-mode` lines do not follow its mode
  let userMode;
  let lineMode;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || entry.isSidechain) continue;
    const time = Date.parse(entry.timestamp);
    if (time) at = time;
    if (entry.entrypoint) sdk = entry.entrypoint.startsWith('sdk');
    if (entry.type === 'cost-state') {
      for (const id of Object.keys(entry.modelUsage || {})) if (ONE_M.test(id)) out.long.add(base(id));
    } else if (entry.type === 'permission-mode') {
      // The one written as a process ends (before its `cost-state`) does not say the mode it ran in.
      const exit = entries.slice(i + 1, i + 4).some(next => next && next.type === 'cost-state');
      if (!sdk && !exit) lineMode = validMode(entry.permissionMode) || lineMode;
    } else if (entry.type === 'assistant' && entry.message) {
      const model = validModel(entry.message.model);
      if (!model) {
        // A provider's model: its effort says nothing about Claude's. `<synthetic>` is no model at all.
        if (entry.message.model && !String(entry.message.model).startsWith('<')) { delete out.model; delete out.effort; }
        continue;
      }
      out.model = { value: model, at };
      if (isEffort(entry.effort)) out.effort = { value: entry.effort, at };
    } else {
      if (entry.type === 'user' && validMode(entry.permissionMode)) {
        userMode = { value: validMode(entry.permissionMode), at };
        lineMode = undefined;
      }
      const content = entry.message ? entry.message.content : entry.content;
      if (typeof content !== 'string' || entry.isMeta) continue;
      const said = commandOutput(content);
      if (said.model) out.model = { ...said.model, at };
      if (said.effort) out.effort = { ...said.effort, at };
    }
  }
  if (userMode) out.mode = { value: lineMode ? carefulOf(userMode.value, lineMode) : userMode.value, at: userMode.at };
  return out;
}

// The evidence of a transcript file, read from its end only as far as it takes to find an answer and a message with its mode.
function readEvidence(file) {
  let entries = [];
  let bytes = 0;
  if (file) {
    let answered = false;
    let asked = false;
    for (const part of entriesFromEnd(file)) {
      entries = part.entries.concat(entries);
      bytes += part.bytes;
      answered = answered || part.entries.some(entry => !entry.isSidechain && entry.type === 'assistant' && validModel(entry.message?.model));
      asked = asked || part.entries.some(entry => !entry.isSidechain && entry.type === 'user' && entry.permissionMode);
      if ((answered && asked) || bytes >= MAX_BYTES) break;
    }
  }
  return evidenceOf(entries);
}

// The model to keep for an answer's full id: an alias or a [1m] variant the session is known to use (`known`: the chat's saved one, the default of new
// sessions) when it stands for that id, so that it is not lost.
function variantOf(id, { known = [], models = null, long = new Set() }) {
  const family = String(id).replace(/^claude-/, '').split('-')[0];
  for (const name of known) {
    if (!validModel(name)) continue;
    if (base(name) === base(id)) return name;
    const listed = (models || []).find(model => model && model.id === name);
    if (listed && listed.resolved) { if (base(listed.resolved) === base(id)) return name; } else if (ONE_M.test(name) && base(name) === family) return name;
  }
  return long.has(base(id)) ? `${base(id)}[1m]` : id;
}

// { model?, effort?, permission_mode? }: what replaces the chat's saved values. `effort: null` removes the saved one. `backend`: a provider chooses its
// own model and effort, so only the mode is carried. `screenMode`: what the screen says, or null. `saved`: the chat's saved state.
function carriedSettings({ evidence = {}, screenMode = null, since = 0, saved = {}, backend = null, defaults = {}, models = null }) {
  const pick = (record, held) => (record && ((!since || record.at >= since) || held === undefined) ? record.value : undefined);
  const out = {};
  const mode = validMode(screenMode) || pick(evidence.mode, saved.permission_mode);
  // Without the screen a transcript cannot show that the terminal is still in the widest mode.
  if (mode && (screenMode || mode !== 'bypassPermissions')) out.permission_mode = mode;
  if (backend) return out;
  const model = pick(evidence.model, saved.model);
  if (model) out.model = evidence.model.command ? model : variantOf(model, { known: [saved.model, defaults.model], models, long: evidence.long });
  const effort = pick(evidence.effort, saved.effort);
  if (effort !== undefined) out.effort = effort;
  return out;
}

// The whole reading at a switch. `screen`: the rows of the terminal's visible screen while Claude is in its foreground, else null. It never throws: a
// switch carries nothing when something cannot be read.
function settingsAtSwitch({ file, screen = null, ...rest }, log = console) {
  try {
    return carriedSettings({ ...rest, evidence: readEvidence(file), screenMode: screen ? readModeLine(screen) : null });
  } catch (error) {
    log.warn(`[terminal] the settings of the terminal could not be carried to the chat: ${error.message}`);
    return {};
  }
}

// Whether a Claude command line carries an option that only a person adds by hand and that a chat would not take over (T-Agent's own are not among them).
const OWN_OPTION = /(?:^|\s)--(?:add-dir|append-system-prompt|system-prompt|allowed-?[tT]ools|disallowed-?[tT]ools|agents?|plugin-dir|chrome|strict-mcp-config|worktree|betas|fallback-model|setting-sources)(?=[\s=]|$)/;
const startedWithOwnOptions = commandLine => /claude/i.test(commandLine) && OWN_OPTION.test(commandLine);

module.exports = { settingsAtSwitch, carriedSettings, evidenceOf, readEvidence, startedWithOwnOptions };
