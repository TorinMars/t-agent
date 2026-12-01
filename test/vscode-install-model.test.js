// The pure logic of "Install into VS Code" on the marketplace page (scripts/h5-shell/vscode-install-model.mjs): the status line, the button label, the
// dialog choices and captions, and the outcome of an install.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'vscode-install-model.mjs')).href);
const answer = (desktop, web, extra = {}) => ({ plugin: 'p', extension: { id: 'a.p', version: '1.0.0' }, cli: { found: true }, targets: { desktop, web }, ...extra });
const NO = { installed: false, version: null, up_to_date: false };
const CURRENT = { installed: true, version: '1.0.0', up_to_date: true };
const OLD = { installed: true, version: '0.9.0', up_to_date: false };

test('vscodeUrl uses the engine route, or the proxy route of a linked engine', async () => {
  const { vscodeUrl } = await load();
  assert.equal(vscodeUrl({ remote: false }, 'a b'), '/api/attention/market/plugins/a%20b/vscode');
  assert.equal(vscodeUrl({ remote: true, id: 7 }, 'p'), '/api/remote-servers/7/attention/market/plugins/p/vscode');
});

test('the status line names every state of the board', async () => {
  const { vscodeLine, normalizeVscodeStatus, vscodeFailure } = await load();
  const line = (data, options) => vscodeLine(normalizeVscodeStatus(data), options);
  assert.equal(line(null).text, 'Checking VS Code…');
  assert.equal(line(answer(NO, NO)).text, 'Not installed in VS Code');
  assert.equal(line(answer(CURRENT, CURRENT)).text, 'Installed 1.0.0');
  assert.equal(line(answer(CURRENT, CURRENT), { row: true }).text, 'Installed 1.0.0 in VS Code');
  assert.equal(line(answer(CURRENT, OLD)).text, 'Installed · update available');
  assert.equal(line(answer(CURRENT, OLD)).tone, 'warning');
  assert.equal(line(answer(CURRENT, NO)).text, 'Installed in desktop · not in browser');
  assert.equal(line(answer(NO, CURRENT)).text, 'Installed in browser · not in desktop');
  assert.equal(line(answer(CURRENT, { error: 'VSCODE_LIST_FAILED', detail: 'x' })).text, 'Installed 1.0.0', 'the place that could not be read is left out');
  assert.equal(line(answer({ error: 'VSCODE_LIST_FAILED' }, { error: 'VSCODE_LIST_FAILED' })).text, 'Could not check VS Code');
  assert.equal(line({ plugin: 'p', cli: { found: false }, targets: {} }).text, 'VS Code (code) not found');
  assert.equal(vscodeLine(vscodeFailure({ status: 409, data: { error: 'VSCODE_NOT_INSTALLED' } })).text, 'VS Code (code) not found');
  assert.equal(vscodeLine(vscodeFailure({ status: 500, data: { error: 'INTERNAL_ERROR' } })).text, 'Could not check VS Code');
  assert.equal(vscodeFailure({ status: 501, data: { error: 'VSCODE_INSTALL_UNSUPPORTED' } }).state, 'unsupported');
});

test('the button label follows the state and is disabled only for an older engine', async () => {
  const { vscodeButton, vscodeActionLabel, normalizeVscodeStatus } = await load();
  const status = (d, w) => normalizeVscodeStatus(answer(d, w));
  assert.equal(vscodeButton(status(NO, NO)).label, 'Install into VS Code');
  assert.equal(vscodeButton(status(CURRENT, CURRENT)).label, 'Reinstall');
  assert.equal(vscodeButton(status(CURRENT, OLD)).label, 'Update in VS Code');
  assert.equal(vscodeButton(status(CURRENT, NO)).label, 'Install into VS Code');
  assert.equal(vscodeButton(null).label, 'Install into VS Code');
  assert.equal(vscodeButton(normalizeVscodeStatus({ cli: { found: false }, targets: {} })).disabled, false, 'with no code command the dialog says what to do');
  assert.deepEqual(vscodeButton(null, { remote: true, name: 'K01', supported: false }), { label: 'Install into VS Code', disabled: true, reason: 'K01 needs an update first' });
  assert.equal(vscodeActionLabel(status(CURRENT, OLD)), 'Update');
  assert.equal(vscodeActionLabel(status(CURRENT, CURRENT)), 'Reinstall');
  assert.equal(vscodeActionLabel(status(NO, NO)), 'Install');
});

test('the dialog names the places for this engine and for a linked one', async () => {
  const { vscodeChoices, normalizeVscodeStatus } = await load();
  const local = vscodeChoices(normalizeVscodeStatus(answer(NO, NO)), { remote: false, name: 'T01' });
  assert.deepEqual(local.map(choice => choice.value), ['desktop', 'web', 'both']);
  assert.deepEqual(local.map(choice => choice.label), ['This computer’s VS Code', 'VS Code in the browser', 'Both']);
  assert.deepEqual(local.map(choice => choice.caption), ['Not installed', 'Not installed', 'Default · both places, one after the other']);
  const linked = vscodeChoices(normalizeVscodeStatus(answer(CURRENT, OLD)), { remote: true, id: 3, name: 'K01' });
  assert.deepEqual(linked.map(choice => choice.label), ['K01’s VS Code', 'VS Code in the browser (K01)', 'Both']);
  assert.deepEqual(linked.map(choice => choice.caption), ['Installed 1.0.0', 'Installed 0.9.0 · update available', 'Default · updates what is older']);
});

test('installOutcome reads done, partly done, failed and the error answers', async () => {
  const { installOutcome, installBody, retryChoice, runningRows, targetsOf } = await load();
  const done = installOutcome({ data: { ok: true, results: [{ target: 'desktop', ok: true, version: '1.0.0' }, { target: 'web', ok: true, version: '1.0.0' }] } });
  assert.equal(done.kind, 'done');
  assert.equal(done.reload, true);
  assert.deepEqual(done.rows.map(row => row.text), ['Installed 1.0.0', 'Installed 1.0.0']);
  const desktopOnly = installOutcome({ data: { ok: true, results: [{ target: 'desktop', ok: true, version: '1.0.0' }] } });
  assert.equal(desktopOnly.reload, false, 'no reload note when the browser VS Code was not touched');
  const partial = installOutcome({ data: { ok: true, results: [{ target: 'desktop', ok: true, version: '1.0.0' }, { target: 'web', ok: false, error: 'VSCODE_INSTALL_FAILED', detail: 'needs 1.85' }] } });
  assert.equal(partial.kind, 'partial');
  assert.deepEqual(partial.failed, ['web']);
  assert.equal(partial.rows[1].text, 'Failed: needs 1.85');
  assert.equal(retryChoice(partial), 'web');
  const failed = installOutcome({ error: { status: 502, data: { error: 'VSCODE_INSTALL_FAILED', message: 'x', results: [{ target: 'desktop', ok: false, detail: 'a' }, { target: 'web', ok: false, detail: 'b' }] } } });
  assert.equal(failed.kind, 'failed');
  assert.equal(retryChoice(failed), 'both');
  assert.equal(installOutcome({ error: { status: 409, data: { error: 'VSCODE_NOT_INSTALLED', message: 'm' } } }).kind, 'no-cli');
  const invalid = installOutcome({ error: { status: 400, data: { error: 'VSCODE_EXTENSION_INVALID', message: 'package.json has no publisher' } } });
  assert.equal(invalid.kind, 'invalid');
  assert.equal(invalid.message, 'package.json has no publisher');
  assert.equal(installOutcome({ error: { status: 501, data: { error: 'VSCODE_INSTALL_UNSUPPORTED' } } }).kind, 'unsupported');
  assert.equal(installOutcome({ error: new Error('network') }).kind, 'error');
  assert.deepEqual(installBody('web'), { target: 'web' });
  assert.deepEqual(installBody('x'), { target: 'both' });
  assert.deepEqual(targetsOf('both'), ['desktop', 'web']);
  assert.deepEqual(runningRows('both').map(row => [row.target, row.active]), [['desktop', true], ['web', false]]);
});

test('installedVscode lists the extensions that are in place, built-in first', async () => {
  const { installedVscode } = await load();
  const names = installedVscode([
    { name: 'yaml', kind: 'vscode', installed: true, builtIn: false }, { name: 'tel', kind: 'notifier', installed: true },
    { name: 'off', kind: 'vscode', installed: false }, { name: 'proto', kind: 'vscode', installed: true, builtIn: true },
  ]).map(entry => entry.name);
  assert.deepEqual(names, ['proto', 'yaml']);
  assert.deepEqual(installedVscode(null), []);
});
