'use strict';
// The real server of this checkout for the browser scripts of the Claude chat: temporary data and agent homes, the scripted stand-in in the place of the
// Agent SDK and fake shells (scripts/claude-chat-real-check-server.js). Claude is never started. `prefix` names the temporary folder.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { serverEnv } = require('./agent-homes');

const root = path.resolve(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(50);
  }
}

// Resolves { base, work, claude (the Claude home of its sessions), api, output, stop }; `stop` also removes the temporary folder.
async function startChatServer(prefix) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const [data, claude, work, home] = ['data', 'claude-home', 'work', 'home'].map(name => path.join(temp, name));
  for (const made of [data, claude, work, home]) fs.mkdirSync(made);
  // None of the variables of the session that runs the test reaches the server.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TA_|TAGENT_|T_AGENT_|CLAUDE|ANTHROPIC_)/.test(key)));
  const child = spawn(process.execPath, ['-r', path.join(root, 'scripts', 'claude-chat-real-check-server.js'), path.join(root, 'server.js')], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: true,
    env: serverEnv({
      HOME: home, CLAUDE_CONFIG_DIR: claude, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', AUTH_USERS: '',
      UPDATE_CHECK_ENABLED: 'false', SETTINGS_SYNC_ENABLED: 'false', TA_WIDGET_DISABLED: '1', TA_MAC_APP_AUTOBUILD: '0', TA_MAC_INPUT_AUTOBUILD: '0', TA_CLAUDE_HOME_UNTOUCHED: '1',
      TA_CHAT_CHECK: '1', TA_CHAT_CHECK_FAKE: '1',
    }, env),
  });
  let output = '';
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', part => { output = (output + part).slice(-20_000); });
  const stop = async () => {
    if (child.exitCode === null) {
      const gone = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await Promise.race([gone, sleep(8000)]);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
    }
    fs.rmSync(temp, { recursive: true, force: true });
  };
  let base = '';
  try { base = `http://127.0.0.1:${await until(() => /Server running at http:\/\/localhost:(\d+)/.exec(output)?.[1], 'the server', 30_000)}`; }
  catch (error) { await stop(); throw new Error(`${error.message}\n${output}`); }
  const api = async (method, url, body) => {
    const response = await fetch(base + url, { method, headers: { Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    assert.ok(response.ok, `${method} ${url} answered ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  return { base, work, claude, api, output: () => output, stop };
}

module.exports = { startChatServer, until };
