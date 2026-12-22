'use strict';
// The slash commands a chat session offers ("Commands" in docs/design/claude-chat.md): what `supportedCommands()` and the `init` message report, each
// with where it comes from and whether it works without a terminal screen.
const fs = require('fs');
const path = require('path');

const NAME = /^[\w.-]+$/;
const has = (dir, name) => NAME.test(name) && ['commands', 'skills'].some(kind => fs.existsSync(path.join(dir, kind, kind === 'commands' ? `${name}.md` : name)));

// `commands`: the SDK's SlashCommand list (or bare names); `init`: { terminal: [names], skills: [names] } of the init message.
function describeCommands(commands, init = {}, { workDir = null, claudeHome = null } = {}) {
  const terminal = new Set(init.terminal || []);
  const skills = new Set(init.skills || []);
  return (Array.isArray(commands) ? commands : []).map(item => (typeof item === 'string' ? { name: item } : item)).filter(item => item && item.name).map(item => {
    const name = String(item.name);
    const source = item.builtin ? 'builtin'
      : name.includes(':') ? 'plugin'
        : workDir && has(path.join(workDir, '.claude'), name) ? 'project'
          : claudeHome && has(claudeHome, name) ? 'user'
            : skills.has(name) ? 'skill' : 'other';
    const usable = !terminal.has(name);
    return {
      name, description: String(item.description || ''), argument_hint: String(item.argumentHint || item.argument_hint || ''),
      aliases: Array.isArray(item.aliases) ? item.aliases.map(String) : [], source, usable_in_chat: usable, ...(usable ? {} : { reason: 'terminal_only' }),
    };
  });
}

module.exports = { describeCommands };
