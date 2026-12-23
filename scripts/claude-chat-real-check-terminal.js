'use strict';
// The terminal of a session for scripts/claude-chat-real-check.js (step `views`): connected as a page connects, so the shell and its Claude start as
// for the person. A real Claude is read from the screen of a terminal emulator; the stand-in of --fake draws nothing, so its fake shell is asked and told.
const WebSocket = require('ws');
const { Terminal } = require('@xterm/headless');
const { readClaudeScreen, screenLines, createBoxWatch, BOX_STABLE_MS } = require('../lib/claude-screen');
const { INPUT_BOX } = require('../test-support/fake-pty'); // the stand-in's input box

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const COLS = 200;
const ROWS = 50;
const UP = '\x1b[A';
const DOWN = '\x1b[B';
// What the terminal draws, as one line of text without blanks: a word is found wherever the program placed it.
const bare = text => text.replace(/[\s'"\\]/g, '');

// A terminal emulator of the page's size. `write` feeds it what the server sends; `reply` gets what it answers to a program's queries, as a page's
// xterm answers them. `rows`: the visible screen; `all`: the screen and the history above it.
function createScreen(reply = () => {}, cols = COLS, rows = ROWS) {
  const terminal = new Terminal({ cols, rows, scrollback: 2000, allowProposedApi: true });
  terminal.onData(reply);
  const lines = (from, count) => Array.from({ length: count }, (row, at) => terminal.buffer.active.getLine(from + at)?.translateToString(true) || '');
  return {
    write: text => new Promise(resolve => terminal.write(text, resolve)),
    rows: () => screenLines(terminal).rows,
    solid: () => screenLines(terminal).solid,
    all: () => lines(0, terminal.buffer.active.length).join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(),
    // The text with its wrapped lines joined, for a command longer than the screen is wide.
    joined: () => lines(0, terminal.buffer.active.length).map((text, at) => (terminal.buffer.active.getLine(at)?.isWrapped ? '' : '\n') + text).join(''),
    reset: () => terminal.reset(),
  };
}

// Brings Claude to its input box. The question about the folder (this check's own temporary one) is answered with "Yes": the pointer is moved onto
// that row, read again there, and only then Enter. Any other question fails the check. `read`: the visible rows; `send`: keys.
async function reachInputBox({ read, send, solid = () => undefined, stableMs = BOX_STABLE_MS, log = () => {}, keep = () => {}, pause = sleep, rounds = 600, now = Date.now, slowMs = 20_000 }) {
  const since = now();
  let shown = null;   // the last line said about the screen
  let slow = false;
  const watch = createBoxWatch();
  let before = read();
  let moves = 0;
  let answered = false;
  let unknown = 0;
  for (let round = 0; round < rounds; round += 1) {
    const rows = read();
    const state = readClaudeScreen(rows, solid());
    const still = watch.see(state, now()) >= stableMs; // what is drawn elsewhere does not matter
    const waited = `${((now() - since) / 1000).toFixed(1)} s`;
    const about = state.box ? (still ? ', the box at rest' : ', the box not at rest yet') : '';
    const line = `waiting for the input box: the screen is ${state.kind}${about}`;
    if (line !== shown) { shown = line; log(line); }
    // A long wait is kept: the screen, and the rows that differ from the look before (what goes on drawing).
    if (!slow && now() - since > slowMs) {
      slow = true;
      const changed = rows.map((row, at) => (row === before[at] ? null : `${at}: ${row}`)).filter(Boolean);
      keep(`still waiting after ${waited}: ${state.kind}${about}`, `${rows.join('\n').trimEnd()}\n-- rows that just changed --\n${changed.join('\n')}`);
    }
    before = rows;
    if (state.kind === 'refused') throw new Error('Claude did not start: the folder was not trusted');
    unknown = state.kind === 'question' ? unknown + 1 : 0;
    if (unknown > 10) throw new Error('the terminal asks a question this check does not know'); // stayed for a few seconds: not a half drawn one
    if (state.kind === 'trust' && !answered) {
      if (state.yes < 0 || state.pointer < 0 || moves > 6) throw new Error('the question about the folder has no "Yes" row this check can choose');
      if (state.pointer !== state.yes) { moves += 1; send(state.yes < state.pointer ? UP : DOWN); } else {
        answered = true;
        send('\r');
        log('the folder question was answered with yes');
      }
    }
    if (state.kind === 'input' && still) {
      if (slow) keep(`ready after ${waited}`, rows.join('\n').trimEnd());
      return;
    }
    await pause(500);
  }
  throw new Error('no input box of Claude in the terminal in time');
}

async function openCheckTerminal({ base, task, terminal, server, messages, fake, until, log = () => {}, keep = () => {} }) {
  // The terminal is for a signed-in page: on this computer the first request of one gets its session.
  const cookie = ((await fetch(`${base}/h5`)).headers.get('set-cookie') || '').split(';')[0];
  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/terminal/ws?taskId=${task}&terminalId=${encodeURIComponent(terminal)}&clientId=real-check&takeover=1&proto=2`, { headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}) } });
  const screen = createScreen(data => { if (socket.readyState === 1) socket.send(data); });
  socket.on('message', (data, binary) => {
    let text = data.toString();
    if (binary) {
      let control = null;
      try { control = JSON.parse(text); } catch { return; }
      if (control.type !== 'history') return;
      text = String(control.data || '');
      screen.reset();
    }
    void screen.write(text);
  });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  socket.send(Buffer.from(JSON.stringify({ type: 'resize', cols: COLS, rows: ROWS })), { binary: true });

  async function shell(more = {}) {
    const count = messages.length;
    server.send({ type: 'shell', task, terminal, ...more });
    return until(() => messages.slice(count).find(message => message.type === 'shell'), 'answer of the fake shell', 10_000);
  }
  const reported = event => messages.filter(message => message.type === 'hook' && message.terminal === terminal && message.event === event).length;
  const stops = () => reported('stop');
  // The stand-in's Claude takes the foreground; the hooks of a turn are its to report.
  const turnOfStandIn = async write => {
    await shell({ foreground: 'claude', event: 'start' });
    write();
    await shell({ event: 'stop' });
  };

  return {
    close() { socket.close(); },
    // The last of what the terminal drew, for a failure.
    screen: (length = 4000) => screen.all().slice(-length),
    // The id the new session was started with (`claude --session-id <id>`).
    async started() {
      return until(async () => /--session-id([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/.exec(bare(fake ? (await shell()).typed : screen.joined()))?.[1], 'start of the new conversation', 30_000);
    },
    // Claude is there and has drawn nothing for a while: it takes input.
    async ready() {
      if (fake) {
        await until(async () => (await shell()).typed.includes('claude'), 'command in the terminal', 20_000);
        await shell({ foreground: 'claude' });
        return;
      }
      await reachInputBox({ read: screen.rows, solid: screen.solid, send: keys => socket.send(keys), log, keep });
      log('the input box is there');
    },
    // Types a prompt and waits for the end of its turn.
    async prompt(text, write) {
      const count = stops();
      const started = reported('start');
      socket.send(text);
      await sleep(500);
      socket.send('\r');
      log('prompt sent');
      if (fake) await turnOfStandIn(write);
      await until(() => reported('start') > started, 'report that the prompt was taken (the hook of its start)', 60_000);
      log('prompt taken');
      await until(() => stops() > count, 'end of the turn in the terminal (the hook of its stop)');
      log('turn ended');
      await sleep(fake ? 100 : 1500);
    },
    async resumed(sessionId) {
      const wanted = bare(`--resume ${sessionId}`);
      await until(async () => bare(fake ? (await shell()).typed : screen.joined()).includes(wanted), 'start with --resume of the same conversation', 30_000);
    },
    // The text the server types after a forced switch, and the end of the turn it starts.
    async continued(text, write) {
      let count = stops();
      if (fake) {
        await shell({ foreground: 'claude', say: INPUT_BOX });
        await until(async () => (await shell()).typed.includes(text), 'continue text in the terminal', 60_000);
        await turnOfStandIn(write);
      } else {
        // The folder may be asked about again; then the server types, and Claude draws what it was given. An earlier stop was not of this turn.
        await reachInputBox({ read: screen.rows, solid: screen.solid, send: keys => socket.send(keys), log, keep });
        await until(() => bare(screen.joined()).includes(bare(text.slice(0, 30))), 'continue text in the terminal', 200_000);
        count = stops();
      }
      await until(() => stops() > count, 'end of the continued turn');
      log('continued turn ended');
      await sleep(fake ? 100 : 1500);
    },
  };
}

module.exports = { openCheckTerminal, createScreen, reachInputBox };
