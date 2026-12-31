// A server a test starts never fetches, writes a ref or runs npm for an update ("Where it never runs" in docs/design/update-check-and-versions.md): the real
// server.js, run from a copy of this checkout made into a Git install of its own, whose stand-in remote has a newer version. A preload in the server's
// process writes down every program it runs. Twice it must do nothing: started the usual way, and with the checks switched on again, where only the rule of
// the update code stands. With TA_UPDATE_IN_TESTS=1 too it prepares, which shows that the others could have.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { serverEnv } = require('../test-support/agent-homes');
const { PREPARED_REF } = require('../services/update-prepare');

const repository = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-update-test-server-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitEnv = serverEnv({ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).trim();

// The files of this checkout (as they are now) as one commit, and a remote that is one version ahead of it.
function standIn() {
  const install = path.join(root, 'install');
  for (const file of sh(repository, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')) {
    const from = path.join(repository, file);
    if (!file || file.startsWith('node_modules') || !fs.existsSync(from) || !fs.lstatSync(from).isFile()) continue;
    fs.mkdirSync(path.dirname(path.join(install, file)), { recursive: true });
    fs.copyFileSync(from, path.join(install, file));
  }
  sh(install, 'init', '-q', '-b', 'main');
  sh(install, 'add', '-A');
  sh(install, 'commit', '-qm', 'installed');
  const remote = path.join(root, 'remote');
  sh(root, 'clone', '-q', install, remote);
  sh(install, 'remote', 'add', 'origin', remote);
  sh(install, 'fetch', '-q', 'origin');
  const manifest = JSON.parse(fs.readFileSync(path.join(remote, 'VERSION.json'), 'utf8'));
  fs.writeFileSync(path.join(remote, 'VERSION.json'), JSON.stringify({ ...manifest, app_version: '9999.0.0' }));
  fs.writeFileSync(path.join(remote, 'server.js'), `${fs.readFileSync(path.join(remote, 'server.js'), 'utf8')}// newer\n`); // needs a restart, so it stays prepared
  sh(remote, 'commit', '-qam', 'newer');
  fs.symlinkSync(path.join(repository, 'node_modules'), path.join(install, 'node_modules'));
  return { install, remote };
}

const preload = path.join(root, 'record.cjs');
fs.writeFileSync(preload, `const childProcess = require('node:child_process');
const fs = require('node:fs');
const run = childProcess.execFile;
childProcess.execFile = function (file, args, ...rest) {
  if (process.env.RECORD_FILE) fs.appendFileSync(process.env.RECORD_FILE, [require('node:path').basename(String(file)), ...(Array.isArray(args) ? args : [])].join(' ') + '\\n');
  return run.call(this, file, args, ...rest);
};
`);

async function start(t, install, extra = {}) {
  const data = fs.mkdtempSync(path.join(root, 'data-'));
  const record = path.join(data, 'programs.log');
  fs.writeFileSync(record, '');
  // The environment a test gives a server it starts, nothing about updates in it.
  const env = serverEnv({ TAGENT_HOME: '', HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', T_AGENT_DATA_DIR: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(data, 'tasks'), SINGLE_USER_ID: 'local', ACCESS_MODE: 'local', RECORD_FILE: record, ...extra });
  const child = spawn(process.execPath, ['--require', preload, 'server.js'], { cwd: install, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => { if (child.exitCode === null) await new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); }); });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no start: ${output}`)), 60_000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`exited ${code}: ${output}`)); });
  });
  const api = async (method, route) => {
    const response = await fetch(`${url}${route}`, { method, headers: { 'Content-Type': 'application/json', Origin: url }, ...(method === 'GET' ? {} : { body: '{}' }) });
    const body = await response.json();
    assert.equal(response.status, 200, `${route}: ${JSON.stringify(body)}`);
    return body;
  };
  return { api, programs: () => fs.readFileSync(record, 'utf8').split('\n').filter(Boolean) };
}

test('a test server asked to check fetches nothing, keeps no ref and runs no npm, although its remote has a newer version', { timeout: 150_000 }, async t => {
  const { install } = standIn();
  const refs = () => sh(install, 'for-each-ref', '--format=%(refname) %(objectname)');
  const before = refs();

  // The usual way (serverEnv switches the checks off), then with them on.
  for (const extra of [{}, { UPDATE_CHECK_ENABLED: 'true' }]) {
    const server = await start(t, install, extra);
    await server.api('POST', '/api/system/check-update');
    await new Promise(resolve => setTimeout(resolve, 1500)); // a preparation would have started by now
    const state = await server.api('GET', '/api/system/update-status');
    assert.equal(state.prepared, null);
    assert.equal(state.preparing, false);
    assert.equal(state.background_updates.supported, false);
    assert.equal(refs(), before);
    assert.deepEqual(server.programs().filter(line => /^git (fetch|update-ref)\b|^npm/.test(line)), []);
    assert.ok(server.programs().some(line => line.startsWith('git show origin/main:VERSION.json')), 'the check did read the checkout');
  }

  const asked = await start(t, install, { UPDATE_CHECK_ENABLED: 'true', TA_UPDATE_IN_TESTS: '1' });
  await asked.api('POST', '/api/system/check-update');
  let prepared = null;
  for (let attempt = 0; attempt < 150 && !prepared; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 200));
    prepared = (await asked.api('GET', '/api/system/update-status')).prepared;
  }
  assert.equal(prepared?.version, '9999.0.0');
  assert.match(refs(), new RegExp(PREPARED_REF));
});
