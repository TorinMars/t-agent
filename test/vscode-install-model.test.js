// The pure logic of "Install into VS Code" on the marketplace page (scripts/h5-shell/vscode-install-model.mjs): the status line, the button label, the
// dialog caption, and the outcome of an install.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'vscode-install-model.mjs')).href);
const answer = (desktop, web) => ({ plugin: 'p', extension: { id: 'a.p', version: '1.0.0' }, cli: { found: true }, targets: web ? { desktop, web } : { desktop } });
const NO = { installed: false, version: null, up_to_date: false };
const CURRENT = { installed: true, version: '1.0.0', up_to_date: true };
const OLD = { installed: true, version: '0.9.0', up_to_date: false };

test('vscodeUrl uses the engine route, or the proxy route of a linked engine', async () => {
  const { vscodeUrl } = await load();
  assert.equal(vscodeUrl({ remote: false }, 'a b'), '/api/attention/market/plugins/a%20b/vscode');
  assert.equal(vscodeUrl({ remote: true, id: 7 }, 'p'), '/api/remote-servers/7/attention/market/plugins/p/vscode');
});

test('the status line names every state', async () => {
  const { vscodeLine, normalizeVscodeStatus, vscodeFailure } = await load();
  const line = (data, options) => vscodeLine(normalizeVscodeStatus(data), options);
  assert.equal(line(null).text, 'Checking VS Code…');
  assert.equal(line(answer(NO)).text, 'Not installed in VS Code');
  assert.equal(line(answer(CURRENT)).text, 'Installed 1.0.0');
  assert.equal(line(answer(CURRENT), { row: true }).text, 'Installed 1.0.0 in VS Code');
  assert.equal(line(answer(OLD)).text, 'Installed · update available');
  assert.equal(line(answer(OLD)).tone, 'warning');
  assert.equal(line(answer({ error: 'VSCODE_LIST_FAILED', detail: 'x' })).text, 'Could not check VS Code');
  assert.equal(line({ plugin: 'p', cli: { found: false }, targets: {} }).text, 'VS Code (code) not found');
  assert.equal(vscodeLine(vscodeFailure({ status: 409, data: { error: 'VSCODE_NOT_INSTALLED' } })).text, 'VS Code (code) not found');
  assert.equal(vscodeLine(vscodeFailure({ status: 500, data: { error: 'INTERNAL_ERROR' } })).text, 'Could not check VS Code');
  assert.equal(vscodeFailure({ status: 501, data: { error: 'VSCODE_INSTALL_UNSUPPORTED' } }).state, 'unsupported');
});

test('a linked engine on an older version also reports its VS Code in the browser: the page ignores it', async () => {
  const { vscodeLine, vscodeButton, normalizeVscodeStatus, installOutcome } = await load();
  const status = normalizeVscodeStatus(answer(CURRENT, OLD));
  assert.equal(vscodeLine(status).text, 'Installed 1.0.0');
  assert.equal(vscodeButton(status).label, 'Reinstall');
  const outcome = installOutcome({ data: { ok: true, results: [{ target: 'desktop', ok: true, version: '1.0.0' }, { target: 'web', ok: false }] } });
  assert.equal(outcome.kind, 'done');
});

test('the button label follows the state and is disabled only for an older engine', async () => {
  const { vscodeButton, vscodeActionLabel, normalizeVscodeStatus } = await load();
  const status = one => normalizeVscodeStatus(answer(one));
  assert.equal(vscodeButton(status(NO)).label, 'Install into VS Code');
  assert.equal(vscodeButton(status(CURRENT)).label, 'Reinstall');
  assert.equal(vscodeButton(status(OLD)).label, 'Update in VS Code');
  assert.equal(vscodeButton(null).label, 'Install into VS Code');
  assert.equal(vscodeButton(normalizeVscodeStatus({ cli: { found: false }, targets: {} })).disabled, false, 'with no code command the dialog says what to do');
  assert.deepEqual(vscodeButton(null, { remote: true, name: 'K01', supported: false }), { label: 'Install into VS Code', disabled: true, reason: 'K01 needs an update first' });
  assert.equal(vscodeActionLabel(status(OLD)), 'Update');
  assert.equal(vscodeActionLabel(status(CURRENT)), 'Reinstall');
  assert.equal(vscodeActionLabel(status(NO)), 'Install');
});

test('the dialog names the place for this engine and for a linked one', async () => {
  const { targetLabel, targetCaption, installBody, normalizeVscodeStatus } = await load();
  assert.equal(targetLabel({ remote: false, name: 'T01' }), 'This computer’s VS Code');
  assert.equal(targetLabel({ remote: true, id: 3, name: 'K01' }), 'K01’s VS Code');
  assert.equal(targetCaption(normalizeVscodeStatus(answer(NO))), 'Not installed');
  assert.equal(targetCaption(normalizeVscodeStatus(answer(OLD))), 'Installed 0.9.0 · update available');
  assert.deepEqual(installBody(), { target: 'desktop' });
});

test('installOutcome reads done, failed and the error answers', async () => {
  const { installOutcome } = await load();
  const done = installOutcome({ data: { ok: true, results: [{ target: 'desktop', ok: true, version: '1.0.0' }] } });
  assert.equal(done.kind, 'done');
  assert.deepEqual(done.row, { ok: true, text: 'Installed 1.0.0' });
  const failed = installOutcome({ error: { status: 502, data: { error: 'VSCODE_INSTALL_FAILED', message: 'x', results: [{ target: 'desktop', ok: false, detail: 'needs 1.85' }] } } });
  assert.equal(failed.kind, 'failed');
  assert.equal(failed.row.text, 'Failed: needs 1.85');
  assert.equal(installOutcome({ error: { status: 409, data: { error: 'VSCODE_NOT_INSTALLED', message: 'm' } } }).kind, 'no-cli');
  const invalid = installOutcome({ error: { status: 400, data: { error: 'VSCODE_EXTENSION_INVALID', message: 'package.json has no publisher' } } });
  assert.equal(invalid.kind, 'invalid');
  assert.equal(invalid.message, 'package.json has no publisher');
  assert.equal(installOutcome({ error: { status: 501, data: { error: 'VSCODE_INSTALL_UNSUPPORTED' } } }).kind, 'unsupported');
  assert.equal(installOutcome({ error: new Error('network') }).kind, 'error');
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
