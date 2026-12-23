'use strict';
// A stand-in for node-pty: no shell and no program is started. A test (or the fake mode of the real check) sees what would have been typed.
const path = require('node:path');

// What Claude draws when it takes input: the server types a continue prompt only there (lib/claude-screen.js).
const RULE = '\u2500'.repeat(40);
const INPUT_BOX = `\r\n${RULE}\r\n\u276f \r\n${RULE}\r\n  ? for shortcuts\r\n`;

function installFakePty() {
  const nodePty = require('node-pty');
  const real = nodePty.spawn;
  const made = [];
  nodePty.spawn = (file, args, options) => {
    const exits = [];
    const data = [];
    const pty = {
      // As node-pty: the name of the program in the foreground, at the start the shell the server chose (bash where there is no zsh, as on Linux CI).
      pid: undefined, process: path.basename(file), cols: options.cols, rows: options.rows, typed: '', ended: false, env: options.env, cwd: options.cwd,
      onData(run) { data.push(run); return { dispose() {} }; },
      onExit(run) { exits.push(run); return { dispose() {} }; },
      write(text) { pty.typed += text; },
      resize() {}, pause() {}, resume() {}, clear() {},
      say(text) { for (const run of data) run(text); },
      kill() {
        if (pty.ended) return;
        pty.ended = true;
        setImmediate(() => { for (const run of exits) run({ exitCode: 0 }); });
      },
    };
    made.push(pty);
    setImmediate(() => pty.say('$ '));
    return pty;
  };
  return { made, restore() { nodePty.spawn = real; } };
}

module.exports = { installFakePty, INPUT_BOX };
