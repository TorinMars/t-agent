// The permissions of a scheduled script on the page (scripts/h5-shell/attention-grants.mjs and the grant scopes of attention-schedule.mjs; "Schedule grants" in
// docs/design/attention-schedules.md): the request URLs, what a failed read means, the state lines, and the scopes the edit form saves with the task.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = async () => ({
  ...(await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'attention-grants.mjs')).href)),
  ...(await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'attention-schedule.mjs')).href)),
});
const NOW = new Date(2026, 10, 30, 12, 0);
const at = (month, day, hour, minute) => new Date(2026, month - 1, day, hour, minute).toISOString();

test('the requests go to the engine of the task: the item routes of its base, nothing carries a token', async () => {
  const { grantUrl, fetchGrant, revokeGrant, reissueGrant } = await load();
  assert.equal(grantUrl('/api/attention', 5), '/api/attention/5/grant');
  assert.equal(grantUrl('/api/remote-servers/7/attention', 'a b', '/revoke'), '/api/remote-servers/7/attention/a%20b/grant/revoke');
  const seen = [];
  const request = async (method, url, body) => { seen.push([method, url, body]); return { state: 'active' }; };
  await fetchGrant(request, '/api/attention', 5);
  await revokeGrant(request, '/api/attention', 5);
  await reissueGrant(request, '/api/remote-servers/7/attention', 1);
  assert.deepEqual(seen, [['GET', '/api/attention/5/grant', undefined], ['POST', '/api/attention/5/grant/revoke', {}], ['POST', '/api/remote-servers/7/attention/1/grant/reissue', {}]]);
});

test('a failed read: an old engine or a missing route says nothing, an offline engine is named, anything else is an error', async () => {
  const { failureOf } = await load();
  const error = (status, code) => ({ status, data: { error: code } });
  assert.equal(failureOf(error(409, 'GRANT_ENGINE_OLD')), 'unsupported');
  assert.equal(failureOf(error(404, 'NOT_FOUND')), 'unsupported');
  assert.equal(failureOf(error(501, 'ATTENTION_SCHEDULE_UNSUPPORTED')), 'unsupported');
  assert.equal(failureOf(error(409, 'GRANT_ENGINE_OFFLINE')), 'offline');
  assert.equal(failureOf(error(409, 'ATTENTION_OWNER_OFFLINE')), 'offline');
  assert.equal(failureOf(error(500, 'GRANT_FAILED')), 'error');
  assert.equal(failureOf(null), 'error');
});

test('the state line: used today, used another day, not used yet, revoked with the reason; the last refusal', async () => {
  const { stateLine, refusalLine, momentText } = await load();
  assert.equal(momentText(at(11, 30, 10, 42), NOW), '10:42');
  assert.equal(momentText(at(11, 29, 9, 5), NOW), '11-29 09:05');
  assert.equal(momentText('nonsense', NOW), '');
  assert.deepEqual(stateLine({ last_used_at: at(11, 30, 10, 42), last_used_scope: 'browser' }, NOW), { key: 'Last used today {1}', values: ['10:42'], scope: 'browser' });
  assert.deepEqual(stateLine({ last_used_at: at(11, 29, 9, 0), last_used_scope: 'oss' }, NOW), { key: 'Last used {1}', values: ['11-29 09:00'], scope: 'files' });
  assert.deepEqual(stateLine({ last_used_at: at(11, 29, 9, 0), last_used_scope: 'mindmap' }, NOW).scope, 'mind maps');
  assert.deepEqual(stateLine({ last_used_at: null }, NOW), { key: 'Not used yet', values: [] });
  assert.deepEqual(stateLine({ revoked_at: at(12, 7, 10, 0), revoked_reason: 'The script changed' }, NOW), { key: 'Revoked on {1}: {2}', values: ['12-07 10:00', 'The script changed'] });
  assert.equal(stateLine(null, NOW), null);
  assert.deepEqual(refusalLine({ last_refusal: { at: at(11, 30, 10, 42), message: 'Not allowed' } }, NOW), { key: 'Last refused at {1}: {2}', values: ['10:42', 'Not allowed'] });
  assert.equal(refusalLine({ last_refusal: null }, NOW), null);
});

test('the scopes of the form: all four by default, the saved list otherwise, in the order of the server; all four is not sent', async () => {
  const { scopesOf, toggleScope, GRANT_SCOPES, scheduleForm, scheduleFromForm, schedulePatch } = await load();
  assert.deepEqual(GRANT_SCOPES, ['browser', 'oss', 'notify', 'mindmap']);
  assert.deepEqual(scopesOf(undefined), GRANT_SCOPES);
  assert.deepEqual(scopesOf(['mindmap', 'oss', 'other']), ['oss', 'mindmap']);
  assert.deepEqual(toggleScope(GRANT_SCOPES, 'oss', false), ['browser', 'notify', 'mindmap']);
  assert.deepEqual(toggleScope(['mindmap'], 'browser', true), ['browser', 'mindmap']);
  const base = { id: 1, title: 'T', status: 'todo', schedule: { kind: 'repeat', rule: { freq: 'daily', time: '03:00' }, tz: 'Asia/Taipei' }, then_action: { kind: 'script', task_id: '1', script: './run.sh', timeout_min: 30 } };
  assert.deepEqual(scheduleForm(base, NOW).grantScopes, GRANT_SCOPES, 'a script from before has all four');
  assert.deepEqual(scheduleForm({ ...base, then_action: { ...base.then_action, grant_scopes: ['notify'] } }, NOW).grantScopes, ['notify']);
  assert.deepEqual(scheduleForm({ id: 2, title: 'R', status: 'todo' }, NOW).grantScopes, GRANT_SCOPES);
  // The save body.
  const form = scheduleForm(base, NOW);
  assert.equal('grant_scopes' in scheduleFromForm(form).then_action, false, 'all four is not sent: an older engine does not know the field');
  const some = scheduleFromForm({ ...form, grantScopes: ['mindmap', 'browser'] }).then_action;
  assert.deepEqual(some.grant_scopes, ['browser', 'mindmap']);
  assert.deepEqual(scheduleFromForm({ ...form, grantScopes: [] }).then_action.grant_scopes, [], 'none is a choice too');
  // Compared by meaning: nothing changed sends nothing, a changed list sends the action.
  assert.deepEqual(schedulePatch(base, form), {});
  assert.deepEqual(schedulePatch(base, { ...form, grantScopes: ['oss'] }).then_action.grant_scopes, ['oss']);
  const restricted = { ...base, then_action: { ...base.then_action, grant_scopes: ['oss'] } };
  assert.deepEqual(schedulePatch(restricted, scheduleForm(restricted, NOW)), {});
  const widened = schedulePatch(restricted, { ...scheduleForm(restricted, NOW), grantScopes: GRANT_SCOPES });
  assert.equal('grant_scopes' in widened.then_action, false);
  // A prompt carries no scopes.
  assert.equal('grant_scopes' in scheduleFromForm({ ...form, then: 'prompt', session: '1|t1', prompt: 'hi', grantScopes: ['oss'] }).then_action, false);
});
