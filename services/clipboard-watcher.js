'use strict';
// The Mac's clipboard, through the helper apps/clipboard-macos/main.swift ("The Mac helper" in docs/design/shared-clipboard.md). The helper is built
// on demand with swiftc and runs only while the engine asks for it. It speaks JSON lines: `ready`, `change`, `set`, `denied` out; `set` in.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn: spawnDefault, execFile } = require('node:child_process');
const { findSwiftToolchain } = require('../lib/swift-toolchain');

const SOURCE = path.join(__dirname, '..', 'apps', 'clipboard-macos', 'main.swift');
const RESTART_MS = 5_000;
const BUILD_TIMEOUT_MS = 180_000;
const PUT_TIMEOUT_MS = 2_000;
const MAX_LINE = 4 * 1024 * 1024;

const run = (file, args, options = {}) => new Promise(resolve => execFile(file, args, { maxBuffer: 4 * 1024 * 1024, ...options }, (error, stdout, stderr) => resolve({ error, stdout, stderr })));

// Builds the helper into `binDir`, named by the source's hash. -> its path, or null when the command line tools are missing. Throws when the build fails.
async function buildHelper({ binDir, source = SOURCE, exec = run }) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex').slice(0, 16);
  const out = path.join(binDir, `tagent-clipboard-${hash}`);
  if (fs.existsSync(out)) return out;
  const toolchain = await findSwiftToolchain(exec);
  if (!toolchain) return null;
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const temp = `${out}.part`;
  const result = await exec(toolchain.swiftc, ['-O', '-o', temp, source], { timeout: BUILD_TIMEOUT_MS, env: { ...process.env, ...(toolchain.sdkRoot ? { SDKROOT: toolchain.sdkRoot } : {}) } });
  if (result.error) throw new Error(`The clipboard helper could not be built: ${String(result.stderr || result.error.message).split('\n')[0]}`);
  fs.renameSync(temp, out);
  for (const name of fs.readdirSync(binDir)) if (name.startsWith('tagent-clipboard-') && path.join(binDir, name) !== out) fs.rmSync(path.join(binDir, name), { force: true });
  return out;
}

// options: platform, tempDir (where the helper puts the images it read), build() -> path|null, spawn, onChange({ kind, text?, path? }), log.
function createClipboardWatcher({
  platform = process.platform, tempDir, build, spawn = spawnDefault, onChange = () => {}, log = message => console.warn(message), restartMs = RESTART_MS,
}) {
  let child = null;
  let wanted = false;
  let starting = null;
  let timer = null;
  let state = platform === 'darwin' ? 'off' : 'unsupported';
  let error = '';
  let buffer = '';
  let buildFailed = false;
  let sets = []; // the writes the helper has not answered yet, oldest first: null, or the function that takes its answer

  const answerSets = () => { const open = sets; sets = []; for (const done of open) if (done) done(false); };
  function onLine(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.event === 'ready') { state = 'running'; error = ''; }
    else if (message.event === 'denied') state = 'denied';
    else if (message.event === 'set') { const done = sets.shift(); if (done) done(message.ok === true); }
    else if (message.event === 'change') {
      if (state === 'denied') state = 'running';
      try { onChange(message); } catch (caught) { log(`Clipboard: ${caught.message}`); }
      if (message.path) fs.rmSync(message.path, { force: true });
    }
  }
  function launch(binary) {
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    const current = spawn(binary, [tempDir], { stdio: ['pipe', 'pipe', 'ignore'] });
    child = current;
    buffer = '';
    current.stdout.setEncoding('utf8');
    current.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > MAX_LINE) buffer = '';
      let end = buffer.indexOf('\n');
      while (end >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (child === current) onLine(line); end = buffer.indexOf('\n'); }
    });
    current.stdin.on('error', () => {});
    const gone = caught => {
      if (child !== current) return;
      child = null;
      answerSets();
      if (!wanted) return;
      state = 'error';
      error = caught ? caught.message : 'The clipboard helper stopped';
      log(`Clipboard: ${error}`);
      timer = setTimeout(() => { timer = null; void start(); }, restartMs);
      if (timer.unref) timer.unref();
    };
    current.on('error', gone);
    current.on('exit', () => gone(null));
  }
  async function start() {
    wanted = true;
    if (platform !== 'darwin') return;
    if (child || timer || buildFailed) return;
    if (starting) return starting;
    if (state !== 'error') state = 'starting';
    starting = (async () => {
      try {
        const binary = await build();
        if (!wanted || child) return;
        if (!binary) { state = 'needs-tools'; return; }
        launch(binary);
      } catch (caught) {
        buildFailed = true;
        state = 'error';
        error = caught.message;
        log(`Clipboard: ${error}`);
        // A failed build is not tried again until the watcher is stopped and started.
      }
    })().finally(() => { starting = null; });
    return starting;
  }
  function stop() {
    wanted = false;
    buildFailed = false;
    if (timer) clearTimeout(timer);
    timer = null;
    const current = child;
    child = null;
    answerSets();
    if (current) { try { current.stdin.end(); current.kill('SIGTERM'); } catch { /* gone */ } }
    state = platform === 'darwin' ? 'off' : 'unsupported';
    error = '';
  }
  // Puts content on the clipboard: { kind: 'text', text } or { kind: 'image', path, mime }.
  function write(content, done = null) {
    if (!child || state === 'unsupported') return false;
    try { child.stdin.write(`${JSON.stringify({ cmd: 'set', ...content })}\n`); sets.push(done); return true; } catch { return false; }
  }
  // The same, answered once the helper says that the content is on the clipboard: -> Promise of true or false.
  function put(content) {
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), PUT_TIMEOUT_MS);
      const done = ok => { clearTimeout(timer); resolve(ok); };
      if (!write(content, done)) done(false);
    });
  }
  return { start, stop, write, put, get state() { return state; }, get error() { return error; }, get running() { return Boolean(child); } };
}

module.exports = { createClipboardWatcher, buildHelper, SOURCE };
