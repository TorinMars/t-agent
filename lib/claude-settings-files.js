'use strict';
// The settings files of a session's Claude Code ("Command screens" in docs/design/claude-chat.md): the user's (in its Claude home), the project's and
// the project's "only me" one. Read for what a chat needs, and written for the few things its screens change (permission rules of "only me", some
// switches of the user's settings). Claude Code watches these files, so a change applies to a running session. Settings are never logged.
const fs = require('fs');
const path = require('path');

const SOURCES = ['user', 'project', 'local'];
function filesOf(claudeDir, cwd) {
  return {
    ...(claudeDir ? { user: path.join(claudeDir, 'settings.json') } : {}),
    ...(cwd ? { project: path.join(cwd, '.claude', 'settings.json'), local: path.join(cwd, '.claude', 'settings.local.json') } : {}),
  };
}

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// The file's object; {} when it is not there; null when it cannot be read as one (it is then never written).
function read(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { return error.code === 'ENOENT' ? {} : null; }
  if (!text.trim()) return {};
  try { const value = JSON.parse(text); return isObject(value) ? value : null; } catch { return null; }
}

// The value of a key as Claude Code would take it: local over project over user; undefined when no file says it.
function setting(claudeDir, cwd, key) {
  const files = filesOf(claudeDir, cwd);
  let value;
  for (const source of SOURCES) {
    const data = files[source] && read(files[source]);
    if (data && data[key] !== undefined) value = data[key];
  }
  return value;
}

// Changes a file: `change(data)` returns false when there is nothing to do. The owner of the file is kept; a new one is given to `runAs`.
function update(file, change, runAs = null) {
  const data = read(file);
  if (data === null) throw Object.assign(new Error('SETTINGS_UNREADABLE'), { statusCode: 409, detail: 'The settings file could not be read. Fix it first.' });
  if (change(data) === false) return data;
  const made = !fs.existsSync(path.dirname(file));
  const fresh = !fs.existsSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written in place, so an existing file keeps its owner and mode.
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  if (runAs) {
    try {
      if (made) fs.chownSync(path.dirname(file), runAs.uid, runAs.gid);
      if (fresh) fs.chownSync(file, runAs.uid, runAs.gid);
    } catch { /* not root */ }
  }
  return data;
}

const BEHAVIORS = ['allow', 'ask', 'deny'];
// Adds or removes one rule of "this project, only me".
function changeRule(cwd, { action, behavior, rule }, runAs = null) {
  const file = filesOf(null, cwd).local;
  update(file, data => {
    const permissions = isObject(data.permissions) ? data.permissions : {};
    const list = Array.isArray(permissions[behavior]) ? permissions[behavior] : [];
    if ((action === 'add') === list.includes(rule)) return false;
    const next = action === 'add' ? [...list, rule] : list.filter(item => item !== rule);
    data.permissions = { ...permissions, [behavior]: next };
    return true;
  }, runAs);
}

module.exports = { filesOf, read, setting, update, changeRule, BEHAVIORS };
