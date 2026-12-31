#!/usr/bin/env node
'use strict';
// The one real check of Claude chat sessions before a release ("The real check" in docs/design/claude-chat.md): it starts a server of this checkout
// with temporary data and a temporary task folder, runs one chat session through it with a real Claude and says what it saw, one line per step.
//
//   node scripts/claude-chat-real-check.js --real --claude-home <absolute path> [--model <name>] [--claude-bin <path>] [--only <step,...>] [--keep] [--json <file>]
//   node scripts/claude-chat-real-check.js --fake [...]      the same steps against a scripted stand-in (what the tests run)
//   node scripts/claude-chat-real-check.js --page --shots <dir> (--real ...|--fake)  the page itself in headless Chromium, with pictures
//
// The Claude home given is the one whose login is used: it is run with real turns (it costs a little). Of it, only the transcript folder of the temporary
// task folder is read and removed; no credential file is opened. Nothing of an environment, a token or the home's content is printed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { serverEnv } = require('../test-support/agent-homes');
const { SWITCH_CONTINUE_TEXT } = require('../services/claude-chat-switch');
const { openCheckTerminal } = require('./claude-chat-real-check-terminal');
const { PAGE_STEPS, loadBrowser, createPageSteps } = require('./claude-chat-real-check-page');

const ROOT = path.resolve(__dirname, '..');
const PREFIX = 'ta-chat-check-';
const WORD = 'pineapple';
const STEPS = ['session', 'hooks', 'allow', 'deny', 'question', 'plan', 'queue', 'history', 'resume', 'compact', 'rename', 'commands', 'attach', 'search', 'export', 'switch', 'views', 'restart', 'suggestion', 'stop-task', 'stop-turn-keeps-tasks', 'branch', 'close'];
const USAGE = `Usage: claude-chat-real-check.js (--real --claude-home <absolute path> | --fake) [--model <name>] [--claude-bin <path>] [--only <step,...>] [--keep] [--verbose] [--json <file>] [--page --shots <dir>]\nSteps: ${STEPS.join(', ')}\nSteps of --page: ${PAGE_STEPS.join(', ')}`;

function readArgs(argv) {
  const out = { real: false, fake: false, home: null, model: 'haiku', bin: null, only: null, keep: false, verbose: false, json: null, page: false, shots: null };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    const value = () => { const next = argv[++i]; if (next === undefined) throw new Error(`${name} needs a value`); return next; };
    if (name === '--real') out.real = true;
    else if (name === '--fake') out.fake = true;
    else if (name === '--keep') out.keep = true;
    else if (name === '--verbose') out.verbose = true;
    else if (name === '--page') out.page = true;
    else if (name === '--shots') out.shots = value();
    else if (name === '--claude-home') out.home = value();
    else if (name === '--model') out.model = value();
    else if (name === '--claude-bin') out.bin = value();
    else if (name === '--json') out.json = value();
    else if (name === '--only') out.only = value().split(',').map(step => step.trim());
    else throw new Error(`Unknown argument ${name}`);
  }
  if (out.real === out.fake) throw new Error('Give exactly one of --real and --fake');
  if (out.real && !out.home) throw new Error('--real needs --claude-home <absolute path>');
  if (out.home && !path.isAbsolute(out.home)) throw new Error('--claude-home needs an absolute path');
  if (out.real && !fs.statSync(out.home, { throwIfNoEntry: false })?.isDirectory()) throw new Error('--claude-home is not a folder');
  if (out.page && !out.shots) throw new Error('--page needs --shots <dir>');
  const steps = out.page ? PAGE_STEPS : STEPS;
  if (out.only) out.only = out.only.map(step => steps[Number(step) - 1] || step);
  if (out.only && out.only.some(step => !steps.includes(step))) throw new Error('--only names an unknown step');
  return out;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const projectName = dir => dir.replace(/[^A-Za-z0-9]/g, '-');
class NotSeen extends Error {}
const must = (value, reason) => { if (!value) throw new Error(reason); return value; };
const seen = (value, reason) => { if (!value) throw new NotSeen(reason); return value; };

// The running processes: id, parent and command line.
function processRows() {
  try { return execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(([, id, parent, command]) => ({ id: Number(id), parent: Number(parent), command })); } catch { return []; }
}
// Those whose command line has `marker` (a file of this run's temporary folder), with all their descendants.
function processesOf(marker) {
  const rows = processRows();
  const tree = new Set(rows.filter(row => row.command.includes(marker)).map(row => row.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) if (tree.has(row.parent) && !tree.has(row.id)) { tree.add(row.id); grew = true; }
  }
  return rows.filter(row => tree.has(row.id));
}
// Which of `found` still run.
const stillRunning = found => { const rows = processRows(); return found.filter(one => rows.some(row => row.id === one.id && row.command === one.command)); };

// The descendants of `pid` that are a `claude` program.
function claudeChildren(pid) {
  let rows = [];
  try { rows = execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean); } catch { return []; }
  const tree = new Set([pid]);
  const found = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const [, id, parent, command] of rows) {
      if (tree.has(Number(parent)) && !tree.has(Number(id))) {
        tree.add(Number(id));
        grew = true;
        if (/(^|\/)claude(\s|$)|claude-code|claude-agent-sdk/.test(command.split(' --')[0])) found.push(Number(id));
      }
    }
  }
  return found;
}

async function main() {
  let args;
  try { args = readArgs(process.argv.slice(2)); } catch (error) { console.error(`${error.message}\n${USAGE}`); process.exit(2); }

  const browserModule = args.page ? loadBrowser() : null;
  if (args.page && !browserModule) { console.error('--page needs Playwright and its Chromium (npm install, npx playwright install chromium)'); process.exit(4); }
  if (args.shots) fs.mkdirSync(path.resolve(args.shots), { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  const work = path.join(temp, 'work');
  const data = path.join(temp, 'data');
  fs.mkdirSync(work);
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(work, 'note.txt'), `${WORD} is the word of this note.\n`);
  const home = args.home ? path.resolve(args.home) : path.join(temp, 'claude-home');
  fs.mkdirSync(home, { recursive: true });
  // The T-Attention listener. A temporary home gets it installed as "Install on this machine" does (lib/listener-install.js). A given home is not
  // written to: one without the listener hooks gets them for this run only (claude-chat-real-check-server.js).
  let listener = 'installed';
  if (args.home) {
    let text = '';
    try { text = fs.readFileSync(path.join(home, 'settings.json'), 'utf8'); } catch { /* no settings */ }
    listener = text.includes('listeners/claude-hook.path') ? 'of the home' : 'added for this run';
    fs.mkdirSync(path.join(data, 'listeners'), { recursive: true });
    fs.writeFileSync(path.join(data, 'listeners', 'claude-hook.path'), `${path.join(ROOT, 'plugins', 'listeners', 'claude', 'hook.js')}\n`);
  } else {
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = home;
    try { require('../lib/listener-install').installClaudeHooks({ dataDir: data, home: os.homedir() }); } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
    }
  }
  // The `claude` program T-Agent itself would use for the person.
  const managed = path.join(os.homedir(), '.config', 't-agent', 'claude-cli', 'node_modules', '.bin', 'claude');
  let bin = args.bin || (!args.fake && fs.existsSync(managed) ? managed : '');
  // The stand-in never uses a Claude Code of this computer: a program that only tells a version and fails otherwise is named in its place, also on the
  // PATH, and HOME is a temporary folder, so that no installed program or login file is found.
  const fakeVariables = {};
  if (args.fake) {
    const programs = path.join(temp, 'programs');
    const stub = path.join(programs, 'claude');
    fs.mkdirSync(programs);
    fs.mkdirSync(path.join(temp, 'home'));
    fs.writeFileSync(stub, '#!/bin/sh\n[ "$1" = --version ] && { echo "0.0.0 (stand-in)"; exit 0; }\nexit 1\n', { mode: 0o755 });
    bin = bin || stub;
    Object.assign(fakeVariables, { HOME: path.join(temp, 'home'), PATH: `${programs}${path.delimiter}${process.env.PATH || ''}` });
  }

  const homes = [...new Set([home, fs.realpathSync(home)])];
  const clean = text => {
    let out = String(text);
    for (const dir of homes) out = out.split(dir).join('<claude-home>');
    for (const dir of [fs.existsSync(temp) ? fs.realpathSync(temp) : temp, temp]) out = out.split(dir).join('<tmp>');
    return out.split(os.homedir()).join('~').replace(/[A-Za-z0-9_\-+=]{40,}/g, '<x>').replace(/\s+/g, ' ').slice(0, 1200);
  };

  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^(TA_|TAGENT_|T_AGENT_|CLAUDE|ANTHROPIC_)/.test(name)) delete env[name];
  const serverVariables = serverEnv({
    CLAUDE_CONFIG_DIR: home, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    T_AGENT_DATA_DIR: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', AUTH_USERS: '',
    TA_CHAT_CHECK_FAKE_FAIL: args.fake && process.env.CHAT_CHECK_FAKE_FAIL === '1' ? '1' : '0',
    UPDATE_CHECK_ENABLED: 'false', SETTINGS_SYNC_ENABLED: 'false', TA_WIDGET_DISABLED: '1', TA_MAC_APP_AUTOBUILD: '0', TA_MAC_INPUT_AUTOBUILD: '0',
    TA_CLAUDE_HOME_UNTOUCHED: '1', TA_CHAT_CHECK: '1', TA_CHAT_CHECK_FAKE: args.fake ? '1' : '0', TA_CHAT_CHECK_BIN: bin,
    TA_CHAT_CHECK_LISTENER: listener === 'added for this run' ? '1' : '0',
    ...fakeVariables,
  }, env);

  const results = [];
  const messages = []; // from the server: hooks, starts, activity
  const events = [];   // of the chat stream
  let server = null;
  let output = '';
  let base = '';
  let task = null;
  let terminal = null;
  let stream = null;
  let lastSeq = 0;
  let watchFrom = 0; // the events of the running step: an error state among them ends its waits
  let autoAnswer = true; // requests a step does not expect are refused, so a turn never waits for good
  const expected = new Set();
  const limit = args.fake ? 20_000 : 180_000;

  let cleaned = false;
  let pageSteps = null;
  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    await pageSteps?.close().catch(() => {});
    stream?.abort();
    if (server && server.exitCode === null) {
      const children = claudeChildren(server.pid);
      const gone = new Promise(resolve => server.once('exit', resolve));
      server.kill('SIGTERM');
      await Promise.race([gone, sleep(8000)]);
      try { process.kill(-server.pid, 'SIGKILL'); } catch { /* the group is gone */ }
      for (const pid of children) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    }
    if (args.keep) { console.log(`Kept: ${temp}`); return; }
    // Only the transcript folder of this run's own task folder.
    for (const name of new Set([projectName(work), projectName(fs.realpathSync(work))])) {
      const folder = path.join(home, 'projects', name);
      if (!name.includes(PREFIX) || !name.endsWith(`-work`) || !fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) continue;
      fs.rmSync(folder, { recursive: true, force: true });
    }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { cleanup().finally(() => process.exit(130)); });

  async function call(method, url, body) {
    const response = await fetch(base + url, { method, headers: { Origin: base, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(limit) });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    if (!response.ok && !(method === 'GET' && url.includes('/by-ref/'))) throw new Error(`${method} answered ${response.status} ${parsed && /^[A-Z0-9_]+$/.test(parsed.error) ? parsed.error : ''}`);
    return response.ok ? parsed : null;
  }
  const chat = () => `/api/tasks/${task}/terminals/${terminal}/chat`;
  const snapshot = () => call('GET', chat());
  async function until(check, what, ms = limit) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (server.exitCode !== null) throw new Error('the server ended');
      const broken = events.slice(watchFrom).some(event => event.type === 'state' && event.state === 'error');
      if (broken) throw new Error('the session went to the error state');
      if (Date.now() > end) throw new Error(`no ${what} in time`);
      await sleep(100);
    }
  }

  function follow() {
    stream?.abort();
    const controller = stream = new AbortController();
    (async () => {
      const response = await fetch(`${base}${chat()}/events?after=${lastSeq}`, { signal: controller.signal });
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const part of response.body) {
        buffer += decoder.decode(part, { stream: true });
        for (let at; (at = buffer.indexOf('\n\n')) >= 0;) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          if (!block.startsWith('data: ')) continue;
          const event = JSON.parse(block.slice(6));
          lastSeq = event.seq;
          events.push(event);
          if (event.type === 'request' && autoAnswer && !expected.has(event.request.kind)) {
            call('POST', `${chat()}/requests/${event.request.id}`, { decision: 'deny', message: 'Not now. Answer without it.' }).catch(() => {});
          }
        }
      }
    })().catch(() => {});
  }

  const since = mark => events.slice(mark);
  const initOf = () => events.find(event => event.type === 'sdk' && event.message.type === 'system' && event.message.subtype === 'init')?.message
    || events.find(event => event.type === 'info' && event.info?.claude_code_version)?.info;
  // What the server says about the session and the chat when a step fails.
  async function cause() {
    const parts = [];
    try {
      const now = terminal ? await snapshot() : null;
      if (now) parts.push(`state ${now.state}${now.error ? ` ${now.error.code}${now.error.detail ? `: ${now.error.detail}` : ''}` : ''}`);
    } catch { /* the server cannot be asked */ }
    const line = output.split('\n').filter(text => text.includes('[claude-chat]')).pop();
    if (line) parts.push(`server: ${line.trim()}`);
    return parts.join('; ');
  }
  // The kinds of the events of a step, in order, with how often in a row: types and subtypes only.
  function kinds(mark) {
    const list = [];
    for (const event of since(mark)) {
      const kind = event.type === 'sdk' ? `sdk:${[event.message.type, event.message.subtype].filter(Boolean).join('/')}`
        : event.type === 'state' ? `state:${event.state}` : event.type === 'request' ? `request:${event.request.kind}` : event.type;
      if (list.at(-1)?.[0] === kind) list.at(-1)[1] += 1; else list.push([kind, 1]);
    }
    return list.map(([kind, count]) => (count > 1 ? `${kind} x${count}` : kind)).join(', ');
  }
  let headed = false;
  function header() {
    if (headed) return;
    headed = true;
    const version = initOf()?.claude_code_version;
    const program = messages.find(message => message.type === 'start')?.executable;
    console.log(`Claude chat check (${args.fake ? 'fake' : 'real'}, model ${args.model}, Claude Code ${version ? clean(version) : 'not reported'}, program ${program ? clean(program) : "the SDK's own"})`);
  }
  const sdkMessages = mark => since(mark).filter(event => event.type === 'sdk').map(event => event.message);
  const textOf = mark => sdkMessages(mark).filter(message => message.type === 'assistant' && !message.parent_tool_use_id)
    .flatMap(message => message.message.content).filter(block => block.type === 'text').map(block => block.text).join('\n');
  async function send(text, extra = {}) {
    const mark = events.length;
    const id = crypto.randomUUID();
    const answer = await call('POST', `${chat()}/messages`, { id, text, ...extra });
    return { id, mark, queued: answer.queued };
  }
  // The end of the turn that the message begins: a result after it, then the session idle with nothing queued.
  async function done(mark, id) {
    await until(() => {
      const list = since(mark);
      const at = list.findIndex(event => event.type === 'user' && event.id === id);
      return at >= 0 && list.slice(at).some(event => event.type === 'sdk' && event.message.type === 'result');
    }, 'result');
    await until(async () => { const now = await snapshot(); return now.state === 'idle' && !now.queue.length; }, 'idle state');
    await sleep(args.fake ? 100 : 1500); // the hooks of the end of the turn
  }
  const turn = async text => { const sent = await send(text); await done(sent.mark, sent.id); return sent.mark; };
  const request = (mark, kind) => until(() => {
    const found = since(mark).find(event => event.type === 'request' && event.request.kind === kind);
    if (found) return found.request;
    return since(mark).some(event => event.type === 'sdk' && event.message.type === 'result') ? { none: true } : null;
  }, `${kind} request`).then(found => seen(!found.none && found, `the turn ended without a ${kind} request (an allow rule or a mode of the home?)`));
  const answerRequest = (id, body) => call('POST', `${chat()}/requests/${id}`, body);
  const item = async sessionId => (await call('GET', `/api/attention/by-ref/${encodeURIComponent(`claude:${sessionId}`)}`))?.item || null;
  const hooks = () => messages.filter(message => message.type === 'hook' && message.terminal === terminal);

  // What a failure of the step `views` shows: what the terminal drew (in a file), what its conversation holds (kinds only) and the server's last messages.
  // The side file of the terminal, without this computer's paths, addresses and long tokens. `keep` adds a screen to it, `report` the last lines of a failure.
  const sideFile = () => (args.json ? `${path.resolve(args.json)}.terminal.txt` : path.join(os.tmpdir(), `ta-chat-terminal-${process.pid}.txt`));
  const masked = text => text.split(temp).join('<tmp>').split(os.homedir()).join('~')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>').replace(/[A-Za-z0-9_+=]{40,}/g, '<x>');
  function keep(label, text) {
    fs.appendFileSync(sideFile(), `== ${label} ==\n${masked(text)}\n\n`, { mode: 0o600 });
    console.log(`The terminal's screen (${label}) is in ${sideFile()}`);
  }
  function report(shell, conversation) {
    if (shell) {
      const file = sideFile();
      fs.appendFileSync(file, `== the last lines at the failure ==\n${masked(shell.screen())}\n`, { mode: 0o600 });
      console.log(`  the terminal's last lines: ${file}`);
    }
    if (conversation) {
      let entries = null;
      try {
        entries = fs.readFileSync(path.join(home, 'projects', projectName(fs.realpathSync(work)), `${conversation}.jsonl`), 'utf8').trim().split('\n')
          .map(line => JSON.parse(line)).map(entry => [entry.type, entry.message?.stop_reason].filter(Boolean).join(':'));
      } catch { /* no transcript */ }
      console.log(`  the conversation's transcript: ${entries ? `${entries.length} entries, last ${entries.slice(-8).join(', ')}` : 'none'}`);
    }
    const fields = ['type', 'event', 'kind', 'via', 'status', 'state', 'entry', 'resume', 'found'];
    for (const message of messages.slice(-20)) console.log(`  server: ${JSON.stringify(Object.fromEntries(fields.filter(name => message[name] !== undefined && message[name] !== '').map(name => [name, message[name]])))}`);
  }

  let opened = null; // the first turn, shared by the steps that need a conversation
  async function open() {
    if (opened) return opened;
    const created = await call('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat', title: 'Real check' });
    terminal = created.terminal_id;
    server.send({ type: 'watch', task, terminal });
    await call('POST', `${chat()}/settings`, { model: args.model, permission_mode: 'default' });
    const before = await snapshot();
    lastSeq = before.last_seq;
    follow();
    const sent = await send('Read note.txt in this folder and reply with its first word only.');
    opened = { before, mark: sent.mark, id: sent.id };
    await done(sent.mark, sent.id);
    return opened;
  }

  // Sends `text` and allows, once each, the Bash commands that have `marker`; every other request is refused. -> the message, after its turn ended.
  async function sendAllowing(text, marker) {
    expected.add('permission');
    const answered = new Set();
    try {
      const sent = await send(text);
      await until(async () => {
        for (const event of since(sent.mark)) {
          if (event.type !== 'request' || event.request.kind !== 'permission' || answered.has(event.request.id)) continue;
          answered.add(event.request.id);
          const wanted = event.request.tool_name === 'Bash' && String(event.request.input.command).includes(marker);
          await answerRequest(event.request.id, wanted ? { decision: 'allow' } : { decision: 'deny', message: 'Not this. Run only the command you were asked to run.' }).catch(() => {});
        }
        return since(sent.mark).some(event => event.type === 'sdk' && event.message.type === 'result');
      }, 'result');
      await done(sent.mark, sent.id);
      return sent;
    } finally { expected.delete('permission'); }
  }
  const runningTasks = async () => ((await snapshot()).tasks || []).filter(task => ['running', 'pending', 'paused'].includes(task.status));
  const stopRoute = id => call('POST', `${chat()}/tasks/${encodeURIComponent(id)}/stop`);
  // A background command of 120 seconds, a script in the work folder so that its command line names this run. It ends by itself in any case.
  async function startSleeper(name) {
    const file = `check-${name}.sh`;
    const script = path.join(work, file);
    fs.writeFileSync(script, 'sleep 120\ntrue\n');
    const before = new Set((await snapshot()).tasks.map(task => task.id));
    const sent = await sendAllowing(`Start a background command: use the Bash tool with run_in_background set to true to run exactly \`sh ${script}\`. Do not wait for it and do not check on it. Then reply with the word started.`, file);
    const asked = sdkMessages(sent.mark).some(message => message.type === 'assistant' && message.message.content.some(block => block.type === 'tool_use' && block.name === 'Bash' && block.input.run_in_background));
    seen(asked, 'Claude did not start the command in the background');
    const task = await until(async () => (await runningTasks()).find(item => !before.has(item.id)), 'running background task in the snapshot', 15_000);
    const found = await until(() => { const list = processesOf(`${path.basename(temp)}/work/${file}`); return list.length ? list : null; }, 'process of the background command', 10_000);
    return { task, processes: found };
  }
  // What a failed step leaves running is stopped through T-Agent, never by a signal of this script.
  const stopLeft = async () => { for (const task of await runningTasks().catch(() => [])) await stopRoute(task.id).catch(() => {}); };
  const statusOf = async id => (await snapshot()).tasks.find(task => task.id === id)?.status;
  const git = (...words) => execFileSync('git', words, { cwd: work, stdio: 'ignore', env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))) });

  const ACTIONS = {
    async session() {
      const { before, mark } = await open();
      const now = await snapshot();
      const info = now.info;
      must(before.state === 'none', `the state before was ${before.state}`);
      must(info.claude_code_version && info.model && info.permission_mode && info.tools.length, 'the init information is incomplete');
      must(info.commands.length, 'no commands were listed');
      must(since(mark).some(event => event.type === 'delta'), 'no streamed pieces arrived');
      must(sdkMessages(mark).some(message => message.type === 'assistant' && message.message.content.some(block => block.type === 'tool_use' && block.name === 'Read')), 'no Read call');
      must(sdkMessages(mark).some(message => message.type === 'user' && Array.isArray(message.message.content) && message.message.content.some(block => block.type === 'tool_result')), 'no tool result');
      must(textOf(mark).toLowerCase().includes(WORD), 'the answer does not have the word of the note');
      must(sdkMessages(mark).some(message => message.type === 'result' && message.subtype === 'success'), 'the result is not a success');
      const path_ = since(mark).filter(event => event.type === 'state').map(event => event.state).filter((state, i, list) => state !== list[i - 1]);
      must(path_.join(' > ') === 'starting > running > idle', `the states were ${path_.join(' > ')}`);
      const stateEvents = sdkMessages(mark).some(message => message.subtype === 'session_state_changed');
      return `version ${info.claude_code_version}, model ${info.model}, mode ${info.permission_mode}, ${info.tools.length} tools, state events ${stateEvents ? 'seen' : 'NOT seen'}`;
    },
    async hooks() {
      await open();
      const kinds = [...new Set(hooks().map(hook => hook.event))];
      must(kinds.includes('start') && kinds.includes('stop'), `activity hooks that arrived: ${kinds.join(', ') || 'none'}`);
      const activity = messages.filter(message => message.type === 'activity').map(message => message.state);
      must(activity.indexOf('running') >= 0 && activity.lastIndexOf('done') > activity.indexOf('running'), 'the activity state did not go running, then done');
      const sessionId = (await snapshot()).session_id;
      const found = await until(() => item(sessionId), `T-Attention task of the session (hooks arrived: ${kinds.join(', ')}; listener ${listener})`, 20_000);
      must(found.title, 'the task has no title');
      must(found.status === 'review', `after the turn the task was ${found.status}, not review`);
      return `hooks ${kinds.join(', ')}; listener ${listener}; task ${found.status}`;
    },
    async allow() {
      await open();
      expected.add('permission');
      const count = hooks().length;
      const sent = await send('Create a file named out.txt containing the text ok.');
      const asked = await request(sent.mark, 'permission');
      const sessionId = (await snapshot()).session_id;
      await until(async () => (await item(sessionId))?.status === 'waiting_user', 'waiting_user task', 15_000);
      await sleep(args.fake ? 100 : 7000); // a Notification hook comes a few seconds after the prompt
      const notification = hooks().slice(count).some(hook => hook.event === 'attention' && hook.via !== 'tool');
      expected.delete('permission');
      await answerRequest(asked.id, { decision: 'allow' });
      await done(sent.mark, sent.id);
      must(fs.existsSync(path.join(work, 'out.txt')), 'the file was not created');
      const after = await item(sessionId);
      must(['working', 'review'].includes(after?.status), `the task stayed ${after?.status || 'missing'}`);
      return `${asked.tool_name}, ${asked.suggestions.length} suggestions, Notification hook ${notification ? 'arrived' : 'did not arrive'}, task waiting then ${after.status}`;
    },
    async deny() {
      await open();
      expected.add('permission');
      const sent = await send('Create a file named out2.txt containing the text ok.');
      const asked = await request(sent.mark, 'permission');
      expected.delete('permission');
      await answerRequest(asked.id, { decision: 'deny', message: 'The owner does not want this file. Do not create it in any way.' });
      await done(sent.mark, sent.id);
      must(!fs.existsSync(path.join(work, 'out2.txt')), 'the file was created');
      must(/declin|denied|den(y|ied)|refus|not|n't|permission/i.test(textOf(sent.mark)), 'the answer does not mention the refusal');
      return 'no file';
    },
    async question() {
      await open();
      expected.add('question');
      const sent = await send('Use the AskUserQuestion tool to ask me to choose between red and blue, then reply with my choice only.');
      const asked = await request(sent.mark, 'question');
      expected.delete('question');
      const question = asked.input.questions?.[0];
      const label = question?.options?.map(option => option.label).find(text => /blue/i.test(text));
      must(label, 'the question has no option blue');
      await answerRequest(asked.id, { decision: 'allow', answers: { [question.question]: label } });
      await done(sent.mark, sent.id);
      must(/blue/i.test(textOf(sent.mark)), 'the answer does not say blue');
      return `${question.options.length} options`;
    },
    async plan() {
      await open();
      await call('POST', `${chat()}/settings`, { permission_mode: 'plan' });
      expected.add('plan');
      try {
        const sent = await send('Plan how to add a line to note.txt.');
        const first = await request(sent.mark, 'plan');
        must(typeof first.input.plan === 'string' && first.input.plan.length, 'the request has no plan text');
        const mark = events.length;
        await answerRequest(first.id, { decision: 'deny', message: 'Keep planning: say where the line goes, then present the plan again.' });
        const second = await request(mark, 'plan');
        await answerRequest(second.id, { decision: 'allow', mode_after: 'default' });
        expected.delete('plan');
        await done(sent.mark, sent.id);
        return `mode afterwards: ${(await snapshot()).info.permission_mode}`;
      } finally {
        expected.delete('plan');
        await call('POST', `${chat()}/settings`, { permission_mode: 'default' });
      }
    },
    async queue() {
      await open();
      const first = await send('Count from 1 to 60, one number per line, then say done. Use no tools.');
      await until(async () => (await snapshot()).state === 'running', 'running turn');
      const second = await send('Reply with the word queued.');
      must(second.queued, 'the second message was not queued');
      await until(() => since(second.mark).some(event => event.type === 'user' && event.id === second.id), 'delivery of the queued message');
      await done(second.mark, second.id);
      const long = await send('Write the numbers from 1 to 2000, one per line. Use no tools.');
      await until(() => since(long.mark).some(event => event.type === 'delta'), 'streamed text');
      const kept = await send('Reply with the word queued.', { priority: 'later' });
      must(kept.queued, 'the message for later was not queued');
      await call('POST', `${chat()}/interrupt`);
      await until(() => since(kept.mark).some(event => event.type === 'user' && event.id === kept.id), 'delivery after the interrupt');
      await done(kept.mark, kept.id);
      must(first.id, 'no first message');
      return 'queued, delivered, interrupted';
    },
    async history() {
      await open();
      const all = await call('GET', `${chat()}/history?limit=500`);
      must(all.messages.length >= 3, `only ${all.messages.length} messages`);
      const timed = all.messages.map((message, index) => ({ message, index })).filter(item => item.message.timestamp);
      const at = timed.findIndex((item, i) => i && item.message.timestamp < timed[i - 1].message.timestamp);
      const kind = ({ message, index }) => `message ${index} (${message.type}${message.parent_tool_use_id ? ' of a sub-agent' : ''})`;
      must(at < 0, at > 0 ? `the messages are not in order: ${kind(timed[at])} is older than ${kind(timed[at - 1])}` : '');
      const newest = await call('GET', `${chat()}/history?limit=2`);
      must(newest.messages.length === 2 && newest.next, 'the newest page has no cursor');
      const older = await call('GET', `${chat()}/history?limit=2&before=${encodeURIComponent(newest.next)}`);
      must(older.messages.length && older.messages.every(message => !newest.messages.some(other => other.uuid === message.uuid)), 'the older page is wrong');
      must(all.messages.some(message => Array.isArray(message.message.content) && message.message.content.some(block => block.type === 'tool_result')), 'no tool result in the history');
      return `${all.messages.length} messages`;
    },
    async resume() {
      await open();
      await sleep(500);
      server.send({ type: 'recycle', task, terminal });
      const answer = await until(() => messages.find(message => message.type === 'recycled'), 'answer of the server', 10_000);
      must(answer.ok, 'the process was not idle');
      must(!(await snapshot()).live, 'the process is still live');
      const count = messages.length;
      const mark = await turn('What was the first word of note.txt? Reply with the word only, and use no tools.');
      must(messages.slice(count).some(message => message.type === 'start' && message.resume), 'the start did not resume');
      must(textOf(mark).toLowerCase().includes(WORD), 'the answer does not know the word');
      return 'resumed, the word is known';
    },
    async compact() {
      await open();
      const before = (await snapshot()).session_id;
      const mark = events.length;
      const compact = await send('/compact');
      await done(compact.mark, compact.id);
      await send('/clear');
      await until(() => since(mark).some(event => event.type === 'reset' && event.reason === 'conversation_reset'), 'conversation_reset');
      await until(async () => (await snapshot()).state === 'idle', 'idle state');
      await sleep(args.fake ? 200 : 3000);
      const after = (await snapshot()).session_id;
      must(after && after !== before, 'the new session id was not stored');
      const order = since(mark).map(event => (event.type === 'reset' ? 'conversation_reset' : event.type === 'sdk' && ['compact_boundary', 'init'].includes(event.message.subtype) ? event.message.subtype : null)).filter(Boolean);
      await turn('Say hello. Use no tools.');
      seen(order.includes('compact_boundary'), `no compact_boundary; order: ${order.join(', ')}`);
      return `order: ${order.join(', ')}`;
    },
    async rename() {
      await open();
      const title = `Real check ${crypto.randomBytes(3).toString('hex')}`;
      await call('PATCH', `/api/tasks/${task}/terminals/${terminal}`, { title });
      const sessionId = (await snapshot()).session_id;
      const names = [projectName(fs.realpathSync(work)), projectName(work)];
      const read = () => {
        for (const name of names) {
          try {
            const rows = fs.readFileSync(path.join(home, 'projects', name, `${sessionId}.jsonl`), 'utf8').split('\n');
            const last = rows.filter(line => line.includes('"custom-title"')).pop();
            if (last) return JSON.parse(last).customTitle;
          } catch { /* not there */ }
        }
        return null;
      };
      await until(() => read() === title, 'new title in the transcript', 15_000);
      if (args.real) {
        process.env.CLAUDE_CONFIG_DIR = home;
        const sdk = await import('@anthropic-ai/claude-agent-sdk');
        if (typeof sdk.getSessionInfo === 'function') must((await sdk.getSessionInfo(sessionId, { dir: work }))?.customTitle === title, 'the SDK lists another title');
      }
      // A turn after it must not put an older name back.
      await turn('Say hello. Use no tools.');
      must(read() === title, 'the next turn brought the old title back');
      return 'the title is in the transcript';
    },
    async commands() {
      await open();
      const { commands, known } = await call('GET', `${chat()}/commands`);
      must(known === 'session' && commands.length, `the list is ${known}, ${commands.length} commands`);
      must(commands.some(item => item.name === 'compact' && item.usable_in_chat), 'compact is not listed');
      return `${commands.length} commands, ${commands.filter(item => !item.usable_in_chat).length} need a terminal, ${commands.filter(item => item.description).length} described`;
    },
    async attach() {
      await open();
      fs.writeFileSync(path.join(work, 'attach.txt'), 'The secret word of this attachment is kumquat.\n');
      const sent = await send('What is the secret word of the attached document? Reply with the word only, and use no tools.', { files: [{ path: 'attach.txt' }] });
      await done(sent.mark, sent.id);
      must(textOf(sent.mark).toLowerCase().includes('kumquat'), 'the answer does not know the word of the document');
      const usage = (await snapshot()).usage;
      must(usage.session.turns > 0 && usage.session.output_tokens > 0, 'no usage totals');
      must(usage.context && usage.context.percent >= 0, 'no context numbers');
      return `document read; context ${usage.context.percent}%, cost ${usage.session.cost_usd === null ? 'not reported' : 'reported'}`;
    },
    async search() {
      await open();
      await turn('Say hello. Use no tools.');
      const { matches } = await call('GET', `${chat()}/search?q=hello`);
      must(matches.length, 'no match for hello');
      must(matches.every(match => match.ranges.length), 'a match has no range');
      return `${matches.length} matches`;
    },
    async export() {
      await open();
      const response = await fetch(`${base}${chat()}/export?format=md`);
      const text = await response.text();
      must(response.ok && text.includes('## You') && text.includes('## Claude'), 'the Markdown file is incomplete');
      const json = await call('GET', `${chat()}/export?format=json`);
      must(json.messages.length > 2, 'the JSON file has no messages');
      return `${json.messages.length} messages`;
    },
    async switch() {
      await open();
      await turn('Read note.txt in this folder and reply with its first word only.');
      const sessionId = (await snapshot()).session_id;
      const toTerminal = await call('POST', `${chat()}/switch`, { ui: 'terminal' });
      must(toTerminal.ui === 'terminal' && toTerminal.changed, 'not switched to the terminal');
      await sleep(args.fake ? 100 : 15_000); // the terminal's Claude resumes the conversation
      const back = await call('POST', `${chat()}/switch`, { ui: 'chat', force: true });
      must(back.ui === 'chat' && back.changed, 'not switched back to the chat');
      follow();
      const mark = await turn('What was the first word of note.txt? Reply with the word only, and use no tools.');
      must(textOf(mark).toLowerCase().includes(WORD), 'the answer does not know the word');
      return `both ways, session id ${(await snapshot()).session_id === sessionId ? 'kept' : 'changed'}`;
    },
    // A session of its own that starts in the terminal: terminal, chat, terminal, and one forced switch during a turn (four turns).
    async views() {
      const before = { terminal, lastSeq };
      let shell = null;
      fs.rmSync(sideFile(), { force: true }); // of an earlier run
      const began = Date.now();
      const log = text => { if (args.verbose) console.log(`  +${((Date.now() - began) / 1000).toFixed(1)}s views: ${text}`); };
      let conversation = null;
      // A terminal's Claude takes its model from the defaults for new sessions, not from a chat's settings.
      const defaults = model => call('PUT', '/api/agent-config/defaults', { tool: 'claude', values: model ? { model } : {} });
      await defaults(args.model);
      const made = await call('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', title: 'Views check' });
      terminal = made.terminal_id;
      try {
        const attach = async () => { shell = await openCheckTerminal({ base, task, terminal, server, messages, fake: args.fake, until, log, keep }); log('attached to the terminal'); };
        const view = async (ui, force = false) => {
          log(`switching to the ${ui} view${force ? ', forced' : ''}`);
          const answer = await call('POST', `${chat()}/switch`, { ui, ...(force ? { force: true } : {}) });
          log(`switched to the ${ui} view`);
          must(answer.ui === ui && answer.changed, `not switched to the ${ui} view`);
          shell?.close();
          shell = null;
          if (ui === 'terminal') { stream?.abort(); await attach(); }
          else { lastSeq = (await snapshot()).last_seq; follow(); }
          return answer;
        };
        // What the stand-in's terminal would have written; a real Claude writes its own.
        const transcript = (sessionId, prompt, reply) => {
          const folder = path.join(home, 'projects', projectName(fs.realpathSync(work)));
          const file = path.join(folder, `${sessionId}.jsonl`);
          fs.mkdirSync(folder, { recursive: true });
          let parentUuid = null;
          try { parentUuid = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').pop()).uuid || null; } catch { /* a new file */ }
          for (const [type, content] of [['user', prompt], ['assistant', [{ type: 'text', text: reply }]]]) {
            const uuid = crypto.randomUUID();
            fs.appendFileSync(file, `${JSON.stringify({ uuid, parentUuid, type, message: { role: type, content }, cwd: work, sessionId, timestamp: new Date().toISOString() })}\n`);
            parentUuid = uuid;
          }
        };
        const history = async () => (await call('GET', `${chat()}/history?limit=500`)).messages;
        const words = message => (typeof message.message.content === 'string' ? message.message.content : message.message.content.filter(block => block.type === 'text').map(block => block.text).join(' '));
        const has = (list, type, text) => list.some(message => message.type === type && words(message).toLowerCase().includes(text.toLowerCase()));

        await attach();
        const sessionId = conversation = await shell.started();
        log(`started with session id ${sessionId}`);
        await shell.ready();
        const first = 'Read note.txt in this folder and reply with its first word only.';
        await shell.prompt(first, () => transcript(sessionId, first, WORD));

        await view('chat');
        const read = await history();
        must(has(read, 'user', first) && has(read, 'assistant', WORD), 'the history of the chat does not show the prompt and the answer of the terminal');
        const asked = await turn('What was the first word of note.txt? Reply with the word only, and use no tools.');
        // The stand-in remembers only what it said itself.
        must(args.fake || textOf(asked).toLowerCase().includes(WORD), 'the chat does not know the word');

        await view('terminal');
        await shell.resumed(sessionId);
        await shell.ready();
        await view('chat');
        must((await snapshot()).session_id === sessionId, 'the conversation id changed');

        const long = await send('Write the numbers from 1 to 2000, one per line. Use no tools.');
        await until(() => since(long.mark).some(event => event.type === 'delta'), 'streamed text');
        const forced = await view('terminal', true);
        must(forced.continued, 'the cut turn was not told to continue');
        await shell.resumed(sessionId);
        await shell.continued(SWITCH_CONTINUE_TEXT, () => transcript(sessionId, SWITCH_CONTINUE_TEXT, 'going on'));
        await view('chat');
        const all = await history();
        const at = all.findIndex(message => message.type === 'user' && words(message).includes(SWITCH_CONTINUE_TEXT));
        must(all.filter(message => message.type === 'user' && words(message).includes(SWITCH_CONTINUE_TEXT)).length === 1, 'the continue text is not in the conversation exactly once');
        must(all.slice(at + 1).some(message => message.type === 'assistant'), 'nothing was answered after the continue text');
        must((await snapshot()).session_id === sessionId, 'the conversation id changed');
        return 'terminal, chat, terminal and a forced switch; one conversation, continued once';
      } catch (error) {
        report(shell, conversation);
        throw error;
      } finally {
        await defaults(null).catch(() => {});
        shell?.close();
        stream?.abort();
        await call('POST', `/api/tasks/${task}/terminal/control`, { action: 'close', terminal_id: terminal }).catch(() => {});
        ({ terminal, lastSeq } = before);
        if (terminal) follow();
      }
    },
    async restart() {
      await open();
      const first = await send('Write the numbers from 1 to 2000, one per line. Use no tools.');
      await until(() => since(first.mark).some(event => event.type === 'delta'), 'streamed text');
      const kept = await send('Reply with the word queued.', { priority: 'later' });
      must(kept.queued, 'the message was not queued');
      stream?.abort();
      const gone = new Promise(resolve => server.once('exit', resolve));
      server.kill('SIGTERM');
      await Promise.race([gone, sleep(8000)]);
      try { process.kill(-server.pid, 'SIGKILL'); } catch { /* the group is gone */ }
      const booted = messages.length;
      await boot();
      server.send({ type: 'watch', task, terminal });
      const mark = events.length;
      lastSeq = 0;
      follow();
      await until(() => since(mark).some(event => event.type === 'user' && event.id === kept.id), 'delivery of the waiting message after the restart');
      await until(() => messages.slice(booted).some(message => message.type === 'sdk'), 'the SDK of the server that started again');
      await until(async () => { const now = await snapshot(); return now.state === 'idle' && !now.queue.length; }, 'idle state');
      return 'the waiting message was sent after the restart';
    },
    // A conversation of its own, in default mode and never interrupted: the SDK gives none on the first turn, in plan mode or after an interrupt
    // ("Suggested next message" in docs/design/claude-chat.md).
    async suggestion() {
      const kept = { terminal, lastSeq };
      const folder = path.join(work, 'ideas');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'plan.txt'), 'Water the plants on Friday.\n');
      fs.writeFileSync(path.join(folder, 'shopping.txt'), 'Bread and apples.\n');
      terminal = (await call('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat', title: 'Real check suggestion' })).terminal_id;
      try {
        await call('POST', `${chat()}/settings`, { model: args.model, permission_mode: 'default' });
        lastSeq = (await snapshot()).last_seq;
        follow();
        await turn('List the two files in the folder ideas.');
        // The suggestion is made by a request of its own after the result: the stream is read on for a while, long enough for a slow one.
        const wait = args.fake ? 3_000 : 45_000;
        let found = null;
        let mark = 0;
        let turns = 1;
        for (const text of ['What is in the first one?', 'And what is in the second one?']) {
          mark = await turn(text);
          turns += 1;
          found = await until(async () => (await snapshot()).info.suggestion, 'suggestion', wait).catch(() => null);
          if (found) break;
        }
        seen(found, `no prompt_suggestion came in ${turns} turns, each read for ${wait / 1000} s after its result (the SDK need not give one)`);
        must(since(mark).some(event => event.type === 'info' && event.info.suggestion), 'no info event carried it to the page');
        const next = await send('Reply with the word hello. Use no tools.');
        must(!(await snapshot()).info.suggestion, 'the suggestion stayed after the next turn began');
        await done(next.mark, next.id);
        return `a suggestion of ${found.length} characters after turn ${turns}, dropped when the next turn began`;
      } finally {
        await call('POST', `/api/tasks/${task}/terminal/control`, { action: 'close', terminal_id: terminal }).catch(() => {});
        ({ terminal, lastSeq } = kept);
        if (terminal) follow(); else stream?.abort();
      }
    },
    async 'stop-task'() {
      await open();
      try {
        const { task, processes } = await startSleeper('stop-task');
        await stopRoute(task.id);
        await until(async () => (await statusOf(task.id)) === 'stopped', 'stopped state of the task', 30_000);
        await until(() => !stillRunning(processes).length, 'end of the process of the command', 15_000);
        return `${task.type}: running, then stopped; ${processes.length} process(es) before, none after`;
      } finally { await stopLeft(); }
    },
    async 'stop-turn-keeps-tasks'() {
      await open();
      try {
        const { task, processes } = await startSleeper('keeps');
        const long = await send('Write the numbers from 1 to 2000, one per line. Use no tools.');
        await until(() => since(long.mark).some(event => event.type === 'delta'), 'streamed text');
        await call('POST', `${chat()}/interrupt`);
        await done(long.mark, long.id);
        await sleep(args.fake ? 200 : 3000);
        const status = await statusOf(task.id);
        must(status === 'running', `after Stop of the turn the task was ${status}`);
        must(stillRunning(processes).length, 'after Stop of the turn the process of the command was gone');
        // "Stop all tasks" of the panel: the stop of every running task.
        for (const one of await runningTasks()) await stopRoute(one.id);
        await until(async () => !(await runningTasks()).length, 'end of every task', 30_000);
        await until(() => !stillRunning(processes).length, 'end of the process of the command', 15_000);
        return 'the turn ended, the command went on; Stop all ended it';
      } finally { await stopLeft(); }
    },
    async branch() {
      await open();
      git('init', '-q');
      git('symbolic-ref', 'HEAD', 'refs/heads/check-one');
      await turn('Say hello. Use no tools.');
      const first = (await snapshot()).info.branch;
      must(first === 'check-one', `info.branch was ${first}`);
      await sendAllowing('Run the command `git checkout -b other` with the Bash tool, then reply with the word done.', 'git checkout -b other');
      seen(fs.readFileSync(path.join(work, '.git', 'HEAD'), 'utf8').includes('refs/heads/other'), 'Claude did not switch the branch');
      const second = (await snapshot()).info.branch;
      must(second === 'other', `info.branch stayed ${second}`);
      return 'check-one, then other';
    },
    async close() {
      await open();
      const running = claudeChildren(server.pid).length;
      await call('POST', `/api/tasks/${task}/terminal/control`, { action: 'close', terminal_id: terminal });
      must(!(await snapshot()).live, 'the session is still live');
      await until(() => !claudeChildren(server.pid).length, 'end of the child process', 10_000);
      return `${running} process before, none after`;
    },
  };

  async function boot() {
    if (cleaned) throw new Error('the run is being stopped');
    output = '';
    server = spawn(process.execPath, ['-r', path.join(__dirname, 'claude-chat-real-check-server.js'), path.join(ROOT, 'server.js')], { cwd: ROOT, env: serverVariables, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: true });
    server.on('message', message => messages.push(message));
    for (const pipe of [server.stdout, server.stderr]) pipe.on('data', part => { output = (output + part).slice(-20_000); });
    const port = await until(() => /Server running at http:\/\/localhost:(\d+)/.exec(output)?.[1], 'server start', 30_000);
    base = `http://127.0.0.1:${port}`;
  }

  try {
    await boot();
    task = (await call('POST', '/api/tasks', { title: 'Claude chat check', work_dir: work })).id;
    let steps = STEPS;
    let actions = ACTIONS;
    if (args.page) {
      pageSteps = createPageSteps({
        base: () => base, task: () => task, taskTitle: 'Claude chat check', call, until, must, seen, model: args.model, snapshot: () => snapshot(), mark: () => events.length, since, shots: path.resolve(args.shots), work, word: WORD, limit,
        expect: kind => expected.add(kind),
        // The chat the page made: the one whose events and state the script reports on.
        async adopt(id) {
          terminal = id;
          await call('POST', `${chat()}/settings`, { model: args.model, permission_mode: 'default' });
          lastSeq = (await snapshot()).last_seq;
          expected.clear();
          follow();
        },
      }, browserModule);
      steps = PAGE_STEPS;
      actions = pageSteps.actions;
    }
    let neverStarted = false;
    for (const [index, step] of steps.entries()) {
      if (args.only && !args.only.includes(step)) continue;
      let status = 'PASS';
      let note = '';
      const mark = events.length;
      const told = messages.length;
      watchFrom = mark;
      if (neverStarted) {
        status = 'SKIPPED';
        note = 'the session did not start';
      } else {
        try { note = await actions[step](); } catch (error) {
          status = error instanceof NotSeen ? 'NOT SEEN' : 'FAIL';
          note = error.message;
          const why = status === 'FAIL' ? await cause() : '';
          if (why) note = `${note} [${why}]`;
          // No `init` yet: Claude never ran, and the later steps would only time out.
          neverStarted = status === 'FAIL' && !initOf();
        }
      }
      watchFrom = events.length;
      // Which SDK served the step, as the server reports it: 'scripted' or 'real'.
      const sdk = [...new Set(messages.slice(told).filter(message => message.type === 'sdk').map(message => message.entry))];
      if (args.fake && sdk.includes('real')) {
        status = 'FAIL';
        note = `the real Agent SDK was asked for. ${note}`;
      }
      note = clean(note);
      header();
      results.push({ step: index + 1, name: step, status, note, ...(sdk.length ? { sdk } : {}) });
      console.log(status === 'SKIPPED' ? `SKIPPED ${index + 1} ${step} (${note})` : `${status} ${index + 1} ${step}${note ? `: ${note}` : ''}`);
      if (args.verbose && status !== 'SKIPPED') console.log(`  events: ${kinds(mark) || 'none'}`);
      if (neverStarted) continue;
      // A step that left a turn or a request open must not fail the ones after it.
      expected.clear();
      if (status !== 'PASS' && terminal) {
        watchFrom = events.length;
        await call('POST', `${chat()}/interrupt`).catch(() => {});
        await until(async () => ['idle', 'none', 'stopped', 'error'].includes((await snapshot()).state), 'quiet session', 15_000).catch(() => {});
      }
    }
  } catch (error) {
    results.push({ step: 0, name: 'server', status: 'FAIL', note: clean(error.message) });
    console.log(`FAIL 0 server: ${clean(error.message)}`);
  } finally {
    await cleanup();
  }
  const count = status => results.filter(result => result.status === status).length;
  console.log(`Summary: ${count('PASS')} passed, ${count('FAIL')} failed, ${count('NOT SEEN')} not seen${count('SKIPPED') ? `, ${count('SKIPPED')} skipped` : ''}`);
  if (args.json) fs.writeFileSync(path.resolve(args.json), `${JSON.stringify({ mode: args.fake ? 'fake' : 'real', model: args.model, results }, null, 2)}\n`);
  process.exit(count('FAIL') ? 1 : 0);
}

main();
