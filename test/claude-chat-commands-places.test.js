// Where the slash commands of a chat go (lib/chat-command-places.js; "Command screens" in docs/design/claude-chat-commands.md).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { commandName, placeOf } = require('../lib/chat-command-places');
const { withPlaces } = require('../lib/chat-commands');

test('each command has its place, and what Claude Code does not report is listed too', () => {
  assert.deepEqual([commandName('/mcp '), commandName('/mcp add x'), commandName('!ls'), placeOf('mcp'), placeOf('review'), placeOf('constructor')], ['mcp', null, null, 'screen', null, null]);
  const listed = withPlaces([{ name: 'review', description: 'Review', usable_in_chat: true }, { name: 'ide', usable_in_chat: false }, { name: 'mcp', description: 'x', usable_in_chat: true }]);
  assert.deepEqual(listed.slice(0, 3).map(command => [command.name, command.place || null]), [['review', null], ['ide', 'terminal'], ['mcp', 'screen']]);
  assert.equal(listed.filter(command => command.name === 'mcp').length, 1);
  assert.equal(listed.find(command => command.name === 'theme').usable_in_chat, false);
});
