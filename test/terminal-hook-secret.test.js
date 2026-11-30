// The terminal hook token (TA_HOOK_TOKEN) is an HMAC with a secret kept in engine_identity, so it is the same after a service restart
// ("Terminal hook token" in docs/design/tcli.md). A fresh module load stands for a restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-hook-secret-'));
const script = `
const t = require(${JSON.stringify(path.resolve(__dirname, '../routes/terminal.js'))});
process.stdout.write(JSON.stringify({ ok: t.verifyHookToken(1, 'a', process.argv[1] || '') }));
`;

function run(token) {
  const out = execFileSync(process.execPath, ['-e', script, token || ''], {
    env: { ...process.env, T_AGENT_DATA_DIR: root, TASKS_BASE_DIR: path.join(root, 'tasks'), HOME: root },
    encoding: 'utf8',
  });
  return JSON.parse(out.trim().split('\n').pop());
}

test('the secret is made once, kept in engine_identity and is a 64 character hex value', () => {
  run('');
  const Database = require('better-sqlite3');
  const files = fs.readdirSync(root, { recursive: true }).filter(f => String(f).endsWith('.db') || String(f).endsWith('.sqlite'));
  assert.ok(files.length >= 1, 'a database file exists');
  const db = new Database(path.join(root, String(files[0])), { readonly: true });
  const row = db.prepare("SELECT value FROM engine_identity WHERE key = 'terminal_hook_secret_v1'").get();
  db.close();
  assert.match(row.value, /^[0-9a-f]{64}$/);
});

test('a token made before a restart is still valid after it', () => {
  const crypto = require('node:crypto');
  const Database = require('better-sqlite3');
  const files = fs.readdirSync(root, { recursive: true }).filter(f => String(f).endsWith('.db') || String(f).endsWith('.sqlite'));
  const db = new Database(path.join(root, String(files[0])), { readonly: true });
  const secret = Buffer.from(db.prepare("SELECT value FROM engine_identity WHERE key = 'terminal_hook_secret_v1'").get().value, 'hex');
  db.close();
  const token = crypto.createHmac('sha256', secret).update('1:a').digest('hex');
  assert.equal(run(token).ok, true);
  assert.equal(run('0'.repeat(64)).ok, false);
});
