'use strict';
// Where a slash command of a chat goes ("Command screens" in docs/design/claude-chat-commands.md). Read by the server (lib/chat-commands.js) and by
// the page's chat chunk (chat-mount.jsx), so it needs nothing else.
//   screen: a screen of the chat · box: a menu under the input box · app: a part of T-Agent · terminal: it needs Claude Code's terminal screen
const PLACES = {
  mcp: 'screen', permissions: 'screen', hooks: 'screen', memory: 'screen', status: 'screen', login: 'screen', config: 'screen',
  model: 'box', plan: 'box',
  rename: 'app', export: 'app', resume: 'app', skills: 'app', tasks: 'app', rewind: 'app', fork: 'app',
  theme: 'terminal', plugin: 'terminal', logout: 'terminal', 'add-dir': 'terminal', vim: 'terminal',
  doctor: 'terminal', color: 'terminal', focus: 'terminal', 'reload-plugins': 'terminal',
};
// What is listed although Claude Code does not report it to a program.
const DESCRIPTIONS = {
  mcp: 'MCP servers', permissions: 'Allow and deny rules', hooks: 'Hooks of this folder', memory: 'CLAUDE.md and memory files',
  status: 'Version, account, model', login: 'Sign in to Claude', config: 'Claude Code settings', model: 'Model and effort', plan: 'Plan mode',
  rename: 'Name this session', export: 'Export the conversation', resume: 'Open another conversation', skills: 'Skills', tasks: 'Background tasks',
  rewind: 'Go back to an earlier message', fork: 'Copy this chat into a new session', theme: 'Terminal theme', plugin: 'Plugins', logout: 'Sign out of Claude', 'add-dir': 'Add a folder', vim: 'Vim keys',
};
const placeOf = name => (Object.hasOwn(PLACES, name) ? PLACES[name] : null);
// The name of a command typed alone ("/mcp"), else null.
const commandName = text => { const found = /^\/([a-z][a-z-]*)\s*$/.exec(String(text || '')); return found ? found[1] : null; };
// `/rename` and its alias `/name`, which T-Agent answers itself ("Rename" in docs/design/claude-chat.md): { name } ('' for the bare command), else null.
const renameCommand = text => { const found = /^\/(?:rename|name)(?:\s+([\s\S]*))?$/.exec(String(text || '').trim()); return found ? { name: (found[1] || '').trim() } : null; };
module.exports = { PLACES, DESCRIPTIONS, placeOf, commandName, renameCommand };
