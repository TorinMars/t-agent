// Schedule grants with real runs (background processes) ("Schedule grants" in docs/design/attention-schedule-runs.md): a script run on this engine gets the token of its
// schedule's grant in its shell's environment only (TA_SCHEDULE_TOKEN, never in a log, record, event, item or script file), a refused tcli call fails the run
// with the reason, the grant follows the save, change and delete of the task, and a task from before gets its grant when it first fires.
// A temporary data folder and HOME (an empty .zshrc, so the user's shell setup is never read), a task in a temporary folder, short scripts.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-schedule-grants-'));
process.env.T_AGENT_DATA_DIR = path.join(root, 'data');
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.HOME, '.zshrc'), '');
fs.writeFileSync(path.join(process.env.HOME, '.bashrc'), '');
for (const name of ['TA_HOOK_URL', 'TA_HOOK_TOKEN', 'TA_ATTENTION_URL', 'TA_ATTENTION_TOKEN', 'TA_SESSION_NAME', 'TA_PEER_URL', 'TA_TCLI', 'TA_SCHEDULE_TOKEN', 'TA_SCHEDULE_URL']) delete process.env[name];

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const terminal = require('../routes/terminal');
const { createAttentionService, AttentionError } = require('../services/attention');
const { getScheduleGrants } = require('../services/schedule-grants');

const work = path.join(root, 'work');
fs.mkdirSync(work);
const taskId = Number(db.prepare("INSERT INTO tasks (title, work_dir) VALUES ('Grant scripts', ?)").run(work).lastInsertRowid);
const INSTANCE = 'engine-test-1';
const grants = getScheduleGrants();
// The address a run's tcli calls (the server sets it when it listens): TA_SCHEDULE_URL is its origin.
terminal.setHookEndpoint('http://127.0.0.1:43999/hooks/terminal-activity');

test.after(() => {
  terminal.shutdownTerminals();
  db.close();
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a shell that is still ending writes its history */ }
});

function engine({ withGrants = true } = {}) {
  const service = createAttentionService({ db, timeZone: () => 'Asia/Taipei' });
  service.setSessions({ check: terminal.promptState, send: terminal.sendPrompt, scriptTask: terminal.scriptTaskState, runBackground: terminal.runBackgroundScript, liveLog: terminal.liveScriptLog, removeTerminal: terminal.removeScriptTerminal });
  if (withGrants) service.setGrants({ service: grants, instance: () => INSTANCE });
  return service;
}
const script = (text, extra = {}) => ({ kind: 'script', task_id: taskId, script: text, ...extra });
const ended = (service, id) => new Promise(resolve => {
  const stop = service.onChange(change => { if (change.item.id === id && change.event && ['script_done', 'script_failed'].includes(change.event.type)) { stop(); resolve(change); } });
});
const grantOf = id => grants.forItem(INSTANCE, id);
const everything = id => JSON.stringify([
  db.prepare('SELECT * FROM attention_items WHERE id = ?').all(id), db.prepare('SELECT * FROM attention_events WHERE item_id = ?').all(id), db.prepare('SELECT * FROM attention_runs WHERE item_id = ?').all(id),
]);

test('the grant follows the task: made at save, kept by a title change, replaced when the text changes, ended when the action or the task goes', () => {
  const service = engine();
  const item = service.create({ title: 'Nightly', then_action: script('echo one', { grant_scopes: ['oss', 'notify'] }) });
  const first = grantOf(item.id);
  assert.deepEqual([first.scopes, first.item_title, first.task_id, first.revoked_at], [['oss', 'notify'], 'Nightly', taskId, null]);
  assert.deepEqual(service.get(item.id).then_action.grant_scopes, ['oss', 'notify']);
  // A title change updates the grant's name, and a note on the task does not touch it.
  service.update(item.id, { title: 'Nightly job' });
  assert.deepEqual([grantOf(item.id).id, grantOf(item.id).item_title], [first.id, 'Nightly job']);
  service.update(item.id, { notes: 'a note' });
  assert.equal(grantOf(item.id).id, first.id);
  // New scopes update the same grant.
  service.update(item.id, { then_action: script('echo one', { grant_scopes: ['mindmap'] }) });
  assert.deepEqual([grantOf(item.id).id, grantOf(item.id).scopes], [first.id, ['mindmap']]);
  // New text: a new grant, the old one revoked.
  service.update(item.id, { then_action: script('echo two', { grant_scopes: ['mindmap'] }) });
  const second = grantOf(item.id);
  assert.notEqual(second.id, first.id);
  assert.equal(grants.get(first.id).revoked_reason, 'The script changed');
  // A prompt in its place ends it; a script again gets a new one; removing the action ends it; deleting the task ends it.
  service.update(item.id, { then_action: { kind: 'prompt', task_id: taskId, terminal_id: 'default', text: 'hi' } });
  assert.equal(grants.get(second.id).revoked_reason, 'The action changed');
  service.update(item.id, { then_action: script('echo three') });
  const third = grantOf(item.id);
  assert.deepEqual([third.revoked_at, third.scopes], [null, ['browser', 'oss', 'notify', 'mindmap']]);
  service.update(item.id, { then_action: null });
  assert.equal(grants.get(third.id).revoked_reason, 'The script was removed');
  service.update(item.id, { then_action: script('echo four') });
  const fourth = grantOf(item.id);
  service.remove(item.id, { actor: 'user' });
  assert.equal(grants.get(fourth.id).revoked_reason, 'The scheduled task was deleted');
  assert.throws(() => grants.tokenFor('g_0000000000000000'), { code: 'GRANT_INVALID' });
});

test('a script run gets the token in its shell only, and it never reaches a log, a record, an event, an item or a script file', async () => {
  const service = engine();
  const item = service.create({ title: 'Prints its token', then_action: script('printf "%s" "$TA_SCHEDULE_TOKEN" > token.txt; printf "%s" "$TA_SCHEDULE_URL" > url.txt; echo "token: $TA_SCHEDULE_TOKEN"; echo "hook: ${TA_HOOK_TOKEN:-none}"') });
  const grant = grantOf(item.id);
  const token = grants.tokenFor(grant.id);
  const done = ended(service, item.id);
  const { run } = service.runNowRecord(item.id, { actor: 'user' });
  const change = await done;
  assert.equal(change.event.type, 'script_done');
  // The script saw it ...
  assert.equal(fs.readFileSync(path.join(work, 'token.txt'), 'utf8'), token, 'TA_SCHEDULE_TOKEN is the token of the grant');
  assert.equal(fs.readFileSync(path.join(work, 'url.txt'), 'utf8'), 'http://127.0.0.1:43999');
  // ... and it is nowhere stored.
  const tail = token.slice(-64);
  const log = service.runLog(item.id, run.id).log;
  assert.match(log, /token: /);
  assert.equal(log.includes(tail), false, 'the run log hides it');
  assert.equal(everything(item.id).includes(tail), false, 'no item, event or run record holds it');
  assert.equal(JSON.stringify(change).includes(tail), false);
  assert.equal(JSON.stringify(service.runs(item.id)).includes(tail), false);
  assert.equal(JSON.stringify(grants.get(grant.id)).includes(tail), false);
  assert.equal(grants.get(grant.id).last_used_at, null, 'a script that calls nothing has not used it');
  assert.deepEqual(fs.readdirSync(path.join(process.env.T_AGENT_DATA_DIR, 'attention-scripts')), [], 'no script file is left');
  // The terminal's own environment inherits nothing: a plain terminal of the task has no token.
  assert.equal(process.env.TA_SCHEDULE_TOKEN, undefined);
  const plain = await new Promise(resolve => terminal.runScript(taskId, { title: 'Plain', script: 'echo "plain:${TA_SCHEDULE_TOKEN:-none}"', onEnd: resolve }));
  assert.match(plain.log.log, /^plain:none$/m);
  // And a run without a grant (no grant id) has none either, in the background too.
  const bare = await new Promise(resolve => terminal.runBackgroundScript(taskId, { title: 'Bare', script: 'echo "bare:${TA_SCHEDULE_TOKEN:-none}"', onEnd: resolve }));
  assert.match(bare.log.log, /^bare:none$/m);
});

test('a refused tcli call fails the run with the reason and sends the task to Needs you; a clean run after it is done', async () => {
  const service = engine();
  const item = service.create({ title: 'Watcher', then_action: script('sleep 2') });
  const grant = grantOf(item.id);
  const done = ended(service, item.id);
  service.runNow(item.id, { actor: 'user' });
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(grants.runOpen(grant.id), true, 'the run is open while the shell works');
  grants.noteRefusal(grant.id, { code: 'TCLI_GRANT_SCOPE', scope: 'oss', message: 'The scheduled task “Watcher” is not allowed to use oss' });
  const change = await done;
  assert.equal(change.event.type, 'script_failed');
  assert.equal(change.item.status, 'waiting_user');
  assert.match(change.item.attention_reason, /^tcli was refused at \d\d:\d\d: The scheduled task “Watcher” is not allowed to use oss$/);
  const [record] = service.runs(item.id).runs;
  assert.deepEqual([record.outcome, record.exit_code], ['failed', 0]);
  assert.match(record.summary, /tcli was refused at \d\d:\d\d/);
  assert.equal(grants.runOpen(grant.id), false);
  assert.equal(grants.get(grant.id).last_refusal.scope, 'oss');
  // The next run is clean: no refusal carried over.
  const again = ended(service, item.id);
  service.runNow(item.id, { actor: 'user' });
  assert.equal((await again).event.type, 'script_done');
});

test('a task from before gets its grant when it first fires; a grant the person revoked stays revoked and the run says so', async () => {
  const service = engine({ withGrants: false });
  const item = service.create({ title: 'Old', then_action: script('echo old') });
  assert.equal(grantOf(item.id), null, 'saved without grants: none');
  service.setGrants({ service: grants, instance: () => INSTANCE });
  const done = ended(service, item.id);
  service.runNow(item.id, { actor: 'user' });
  await done;
  const issued = grantOf(item.id);
  assert.deepEqual([issued.scopes, issued.revoked_at], [['browser', 'oss', 'notify', 'mindmap'], null]);
  assert.ok(service.events(item.id).some(event => event.type === 'grant_issued'), 'the timeline says it');
  // The page's view, and the person's revoke and new one.
  const info = await service.grantInfo(item.id);
  assert.deepEqual([info.state, info.action, info.engine.local, info.grant.id, info.scopes], ['active', 'script', true, issued.id, ['browser', 'oss', 'notify', 'mindmap']]);
  assert.equal(JSON.stringify(info).includes('tsg_'), false);
  assert.equal((await service.revokeGrant(item.id)).state, 'revoked');
  assert.ok(service.events(item.id).some(event => event.type === 'grant_revoked'));
  service.update(item.id, { title: 'Old, saved again' });
  assert.equal(grantOf(item.id).revoked_reason, 'Revoked by you', 'a save does not undo it');
  const printed = path.join(work, 'revoked.txt');
  const done2 = ended(service, item.id);
  service.update(item.id, { then_action: script(`printf "%s" "$TA_SCHEDULE_TOKEN" > ${printed}`) }); // new text: a new grant
  const fresh = grantOf(item.id);
  assert.notEqual(fresh.id, issued.id);
  service.runNow(item.id, { actor: 'user' });
  await done2;
  assert.equal(grants.verify(fs.readFileSync(printed, 'utf8')).grant.id, fresh.id);
  const reissued = await service.reissueGrant(item.id);
  assert.deepEqual([reissued.state, reissued.grant.id === fresh.id], ['active', false]);
  // A person only, also for an agent that may set scripts.
  await assert.rejects(() => service.revokeGrant(item.id, { tagent: { task_id: '1', terminal_id: 'x' } }), error => error instanceof AttentionError && error.code === 'SCRIPT_NEEDS_PERSON');
  await assert.rejects(() => service.reissueGrant(item.id, { tagent: { task_id: '1', terminal_id: 'x' } }), { code: 'SCRIPT_NEEDS_PERSON' });
  const remind = service.create({ title: 'Only a reminder' });
  assert.deepEqual([(await service.grantInfo(remind.id)).state], ['none']);
  await assert.rejects(() => service.revokeGrant(remind.id), { code: 'NOT_A_SCRIPT' });
});
