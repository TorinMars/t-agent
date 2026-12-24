// The defaults of a NEW Claude Code session ("Defaults for new Claude sessions" in docs/design/agent-backends.md): the model, the thinking effort and the
// approval level (permission mode) the person chose once, for every linked engine. They are the `model`, `effort` and `permission` keys of the shared
// agent-config defaults (services/agent-config.js). This file is pure: it checks a value and makes the flags a new session is started with. "No value"
// (a missing key or '') means T-Agent passes nothing and Claude Code decides.
//
// The values match the types of the Agent SDK 0.3.355 (Claude Code 2.1.355); the flags' behaviour was last checked with Claude Code 2.1.336 (`claude --help`,
// and the error of an invalid value): `--model <model>` (an alias such as opus, sonnet, haiku, fable, or a
// full name), `--effort <level>` (low, medium, high, xhigh, max; an unknown level is ignored with a warning) and `--permission-mode <mode>` (acceptEdits,
// auto, bypassPermissions, manual, dontAsk, plan; `default` is accepted too). The flags are typed into the shell of the terminal, so every value is
// checked against a strict pattern first.
const { MODEL_NAME } = require('./agent-backends');

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// `default` is the older name of "ask for each": it is no value (nothing is passed). `manual` is the same thing under its newer name and is not offered.
const PERMISSIONS = ['acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];
const NO_VALUE_PERMISSION = 'default';
const DANGEROUS_PERMISSION = 'bypassPermissions';
// The aliases the page offers (a full model name can be typed too, and is checked by MODEL_NAME).
const MODEL_ALIASES = ['fable', 'opus', 'sonnet', 'haiku'];

const text = value => (typeof value === 'string' ? value.trim() : '');
const isModel = value => MODEL_NAME.test(value);
const isEffort = value => EFFORTS.includes(value);
const isPermission = value => PERMISSIONS.includes(value) || value === NO_VALUE_PERMISSION;

// The usable part of the saved defaults: { model?, effort?, permission? } with only valid values that mean something (no '' and no `default`).
function cleanSessionDefaults(values) {
  const given = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  const clean = {};
  const model = text(given.model);
  const effort = text(given.effort);
  const permission = text(given.permission);
  if (model && isModel(model)) clean.model = model;
  if (effort && isEffort(effort)) clean.effort = effort;
  if (permission && PERMISSIONS.includes(permission)) clean.permission = permission;
  return clean;
}

// `[` and `]` are allowed in a model name (`sonnet[1m]`) but are glob characters in a shell.
const shellWord = value => (/^[A-Za-z0-9._:/-]+$/.test(value) ? value : `'${value}'`);

// The flags (with a leading space) a new session of `backend` (null: Official) is started with, or ''. A provider backend (DeepSeek, GLM) chooses its own
// models, so it gets no model and no effort (Claude Code sends the effort only for the Claude models); the permission mode is the CLI's own and applies everywhere.
function sessionFlags(values, { backend = null } = {}) {
  const defaults = cleanSessionDefaults(values);
  const flags = [];
  if (defaults.model && !backend) flags.push(`--model ${shellWord(defaults.model)}`);
  if (defaults.effort && !backend) flags.push(`--effort ${defaults.effort}`);
  if (defaults.permission) flags.push(`--permission-mode ${defaults.permission}`);
  return flags.length ? ` ${flags.join(' ')}` : '';
}

// The same choices as options of the Agent SDK, for a new Claude chat session (docs/design/claude-chat.md): { model?, effort?, permissionMode? }, by the
// rules of sessionFlags.
function sessionOptions(values, { backend = null } = {}) {
  const defaults = cleanSessionDefaults(values);
  return {
    ...(defaults.model && !backend ? { model: defaults.model } : {}),
    ...(defaults.effort && !backend ? { effort: defaults.effort } : {}),
    ...(defaults.permission ? { permissionMode: defaults.permission } : {}),
  };
}

module.exports = { sessionOptions, EFFORTS, PERMISSIONS, MODEL_ALIASES, NO_VALUE_PERMISSION, DANGEROUS_PERMISSION, isModel, isEffort, isPermission, cleanSessionDefaults, sessionFlags };
