'use strict';
// The terminal of a session for scripts/claude-chat-real-check.js (step `views`): connected as a page connects, so the shell and its Claude start as
// for the person. A real Claude is read from what the terminal draws; the stand-in of --fake draws nothing, so its fake shell is asked and told.
const WebSocket = require('ws');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const CONTROL = /\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[@-_()#][0-9A-Za-z]?/g;
// What is drawn, without control sequences and blanks: a full-screen program places its words with cursor movements.
const bare = text => text.replace(CONTROL, '').replace(/[\s'"\\]/g, '');
// What is drawn, readable: a move to another place is a new line, a move to the right is blanks.
const readable = text => text.replace(/\x1b\[(\d*)C/g, (all, n) => ' '.repeat(Math.min(Number(n) || 1, 40))).replace(/\x1b\[[0-9;]*[Hfd]/g, '\n')
  .replace(CONTROL, '').replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');

// The question of Claude about the folder it starts in, and the input box it shows when it takes input ("?" for shortcuts, the line about the mode, or
// the box's own mark, which is no numbered choice of a question).
const asksTrust = text => /trust/i.test(text) && /1\.Yes/i.test(text);
const hasInputBox = text => /\?forshortcuts|shift\+tab|\u276f(?!\d)|\u2502>/.test(text);

async function openCheckTerminal({ base, task, terminal, server, messages, fake, until, log = () => {} }) {
  // The terminal is for a signed-in page: on this computer the first request of one gets its session.
  const cookie = ((await fetch(`${base}/h5`)).headers.get('set-cookie') || '').split(';')[0];
  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/terminal/ws?taskId=${task}&terminalId=${encodeURIComponent(terminal)}&clientId=real-check&takeover=1&proto=2`, { headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}) } });
  let drawn = '';
  let drawnAt = Date.now();
  let asked = false;     // the question about the folder is on the screen
  let answered = -1;     // where the drawing stood when it was answered
  socket.on('message', (data, binary) => {
    let text = data.toString();
    if (binary) {
      let control = null;
      try { control = JSON.parse(text); } catch { return; }
      if (control.type !== 'history') return;
      text = String(control.data || '');
    }
    drawn = (drawn + text).slice(-200_000);
    drawnAt = Date.now();
    // Claude asks once whether the folder it starts in is trusted; the folder is this check's own temporary one, and "yes" is the chosen answer.
    if (!asked && asksTrust(bare(drawn))) {
      asked = true;
      log('the terminal asks whether the folder is trusted');
      setTimeout(() => { answered = drawn.length; socket.send('\r'); log('answered yes'); }, 1000);
    }
  });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  socket.send(Buffer.from(JSON.stringify({ type: 'resize', cols: 200, rows: 50 })), { binary: true });

  async function shell(more = {}) {
    const count = messages.length;
    server.send({ type: 'shell', task, terminal, ...more });
    return until(() => messages.slice(count).find(message => message.type === 'shell'), 'answer of the fake shell', 10_000);
  }
  const reported = event => messages.filter(message => message.type === 'hook' && message.terminal === terminal && message.event === event).length;
  const stops = () => reported('stop');
  // What is drawn since the question about the folder, else since the command that started Claude (a shell's prompt may look like an input box).
  const sinceStart = () => {
    if (answered >= 0) return bare(drawn.slice(answered));
    const all = bare(drawn);
    const command = all.lastIndexOf('--settings');
    return command < 0 ? all : all.slice(command);
  };
  // The stand-in's Claude takes the foreground; the hooks of a turn are its to report.
  const turnOfStandIn = async write => {
    await shell({ foreground: 'claude', event: 'start' });
    write();
    await shell({ event: 'stop' });
  };

  return {
    close() { socket.close(); },
    // The last of what the terminal drew, for a failure.
    screen: (length = 4000) => readable(drawn).slice(-length),
    // The id the new session was started with (`claude --session-id <id>`).
    async started() {
      return until(async () => /--session-id([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/.exec(bare(fake ? (await shell()).typed : drawn))?.[1], 'start of the new conversation', 30_000);
    },
    // Claude is there and has drawn nothing for a while: it takes input.
    async ready() {
      if (fake) {
        await until(async () => (await shell()).typed.includes('claude'), 'command in the terminal', 20_000);
        await shell({ foreground: 'claude' });
        return;
      }
      await until(() => (!asked || answered >= 0) && hasInputBox(sinceStart()) && Date.now() - drawnAt > 5000, 'input box of Claude in the terminal');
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
      await until(async () => bare(fake ? (await shell()).typed : drawn).includes(wanted), 'start with --resume of the same conversation', 30_000);
    },
    // The text the server types after a forced switch, and the end of the turn it starts.
    async continued(text, write) {
      let count = stops();
      if (fake) {
        await shell({ foreground: 'claude' });
        await until(async () => (await shell()).typed.includes(text), 'continue text in the terminal', 60_000);
        await turnOfStandIn(write);
      } else {
        // Claude draws what it was given; a stop reported before that was not of this turn.
        await until(() => bare(drawn).includes(bare(text.slice(0, 30))), 'continue text in the terminal', 180_000);
        count = stops();
      }
      await until(() => stops() > count, 'end of the continued turn');
      log('continued turn ended');
      await sleep(fake ? 100 : 1500);
    },
  };
}

module.exports = { openCheckTerminal };
