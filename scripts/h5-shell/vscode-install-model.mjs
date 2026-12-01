// The pure logic of "Install into VS Code" for a marketplace plugin of kind `vscode` (VSCodeInstall.jsx; the server side is "Installing into VS Code" in
// docs/design/vscode-extension-plugin.md): the status line of a plugin, the label of its button, the choices and the captions of the dialog, and the
// outcome of an install. No DOM, no requests, so test/vscode-install-model.test.js runs it in Node. The texts are English keys of
// public/js/i18n-zh-ui.js (templates with {1} in i18n-zh-extra.js); the component passes each whole text through `t`.

const str = value => (typeof value === 'string' ? value : '');

// The two places an extension can go: the person's VS Code on the engine's machine ("desktop") and the VS Code in the browser of that engine ("web").
export const TARGETS = ['desktop', 'web'];
export const DEFAULT_TARGET = 'both';
export const CAPABILITY = 'attention:vscode-install';

// The URL of the status read and the install of one plugin: the engine's own route, or the page server's proxy for a linked engine.
// `engine`: { remote: boolean, id }.
export function vscodeUrl(engine, name) {
  const plugin = encodeURIComponent(name);
  if (engine && engine.remote) return `/api/remote-servers/${encodeURIComponent(engine.id)}/attention/market/plugins/${plugin}/vscode`;
  return `/api/attention/market/plugins/${plugin}/vscode`;
}

// The engine's name where a text names it: "K01". `engine.name` is empty for this page's own engine until it is read.
export const engineName = engine => str(engine && engine.name) || 'this computer';

// The status of a plugin: the answer of GET .../vscode, or null while it is on its way.
//   { state: 'checking' | 'ready' | 'no-cli' | 'unsupported' | 'error', version, targets: { desktop, web } }
// A target is { installed, version, upToDate, error } (`error` is set when the list of that place could not be read).
export function normalizeVscodeStatus(data) {
  if (!data) return { state: 'checking', version: '', targets: {} };
  const extension = data.extension && typeof data.extension === 'object' ? data.extension : {};
  const raw = data.targets && typeof data.targets === 'object' ? data.targets : {};
  const targets = {};
  for (const key of TARGETS) {
    const one = raw[key];
    if (!one || typeof one !== 'object') continue;
    targets[key] = one.error
      ? { installed: false, version: '', upToDate: false, error: str(one.error), detail: str(one.detail) }
      : { installed: one.installed === true, version: str(one.version), upToDate: one.up_to_date === true, error: '', detail: '' };
  }
  const cli = data.cli && typeof data.cli === 'object' ? data.cli.found !== false : true;
  if (!cli || !Object.keys(targets).length) return { state: 'no-cli', version: str(extension.version), targets: {} };
  return { state: 'ready', version: str(extension.version), targets };
}

// A failed read of the status: 409 VSCODE_NOT_INSTALLED (no `code` command), 501 VSCODE_INSTALL_UNSUPPORTED (an older engine), else an error.
export function vscodeFailure(error) {
  const code = error && error.data && error.data.error;
  const status = error && error.status;
  if (code === 'VSCODE_NOT_INSTALLED' || status === 409) return { state: 'no-cli', version: '', targets: {} };
  if (code === 'VSCODE_INSTALL_UNSUPPORTED' || status === 501) return { state: 'unsupported', version: '', targets: {} };
  return { state: 'error', version: '', targets: {}, code: str(code) || str(error && error.message) };
}

// The places that could be read.
const readable = status => TARGETS.filter(key => status.targets[key] && !status.targets[key].error);
const hasIt = (status, key) => Boolean(status.targets[key] && status.targets[key].installed);
const older = (status, key) => hasIt(status, key) && status.targets[key].upToDate !== true;

// The place's name in the status line: "desktop" and "browser".
const SHORT = { desktop: 'desktop', web: 'browser' };

// The line above the button. { key, text, tone, icon }; `row` is the wording of a row in the Installed tab ("Installed 0.3.1 in VS Code").
//   keys: checking, none, installed, update, partial, no-cli, error. Tone: 'default', 'success' or 'warning'.
export function vscodeLine(status, { row = false } = {}) {
  const state = status ? status.state : 'checking';
  if (state === 'checking') return { key: 'checking', text: 'Checking VS Code…', tone: 'default', icon: 'sync' };
  if (state === 'no-cli') return { key: 'no-cli', text: 'VS Code (code) not found', tone: 'warning', icon: 'warning' };
  if (state === 'error' || state === 'unsupported') return { key: 'error', text: 'Could not check VS Code', tone: 'warning', icon: 'warning' };
  const places = readable(status);
  if (!places.length) return { key: 'error', text: 'Could not check VS Code', tone: 'warning', icon: 'warning' };
  const have = places.filter(key => hasIt(status, key));
  if (!have.length) return { key: 'none', text: 'Not installed in VS Code', tone: 'default', icon: 'code' };
  const stale = have.some(key => older(status, key));
  const missing = places.filter(key => !hasIt(status, key));
  if (missing.length) {
    return { key: 'partial', text: `Installed in ${have.map(key => SHORT[key]).join(' and ')} · not in ${missing.map(key => SHORT[key]).join(' and ')}`, tone: stale ? 'warning' : 'default', icon: stale ? 'warning' : 'check' };
  }
  const version = status.targets[have[0]].version;
  if (stale) return { key: 'update', text: 'Installed · update available', tone: 'warning', icon: 'warning' };
  return { key: 'installed', text: row ? `Installed ${version} in VS Code` : `Installed ${version}`, tone: 'success', icon: 'check' };
}

// Whether the button offers an update: a place has an older version.
export const vscodeNeedsUpdate = status => Boolean(status && status.state === 'ready' && TARGETS.some(key => older(status, key)));
const vscodeAllCurrent = status => Boolean(status && status.state === 'ready' && readable(status).length && readable(status).every(key => hasIt(status, key) && !older(status, key)));

// The button: its label follows the state, and it is disabled only for an engine that cannot do it (with the reason, which is also its title).
// `engine.supported === false`: an older linked engine.
export function vscodeButton(status, engine = {}) {
  if (engine && engine.supported === false) return { label: 'Install into VS Code', disabled: true, reason: `${engineName(engine)} needs an update first` };
  let label = 'Install into VS Code';
  if (vscodeNeedsUpdate(status)) label = 'Update in VS Code';
  else if (vscodeAllCurrent(status)) label = 'Reinstall';
  return { label, disabled: false, reason: '' };
}

// The text of the contained button of the dialog.
export function vscodeActionLabel(status) {
  if (vscodeNeedsUpdate(status)) return 'Update';
  if (vscodeAllCurrent(status)) return 'Reinstall';
  return 'Install';
}

// The name of a place in the dialog. On this page's own engine: "This computer’s VS Code"; on a linked engine "K01’s VS Code" and
// "VS Code in the browser (K01)".
export function targetLabel(key, engine = {}) {
  const remote = Boolean(engine && engine.remote);
  if (key === 'desktop') return remote ? `${engineName(engine)}’s VS Code` : 'This computer’s VS Code';
  return remote ? `VS Code in the browser (${engineName(engine)})` : 'VS Code in the browser';
}

// The caption under one place: "Not installed", "Installed 1.0.0", "Installed 0.9.0 · update available".
export function targetCaption(status, key) {
  const one = status && status.state === 'ready' ? status.targets[key] : null;
  if (!one) return '';
  if (one.error) return 'Could not check';
  if (!one.installed) return 'Not installed';
  return one.upToDate ? `Installed ${one.version}` : `Installed ${one.version} · update available`;
}

// The choices of the radio group: desktop, web, both. `both` is the default; its caption says what it does.
export function vscodeChoices(status, engine = {}) {
  const any = status && status.state === 'ready' && TARGETS.some(key => hasIt(status, key));
  return [
    { value: 'desktop', label: targetLabel('desktop', engine), caption: targetCaption(status, 'desktop') },
    { value: 'web', label: targetLabel('web', engine), caption: targetCaption(status, 'web') },
    { value: 'both', label: 'Both', caption: any ? 'Default · updates what is older' : 'Default · both places, one after the other' },
  ];
}

// The places a choice installs, in order.
export const targetsOf = choice => (choice === 'desktop' ? ['desktop'] : choice === 'web' ? ['web'] : [...TARGETS]);

// The request body of the install: nothing but the target.
export const installBody = choice => ({ target: choice === 'desktop' || choice === 'web' ? choice : 'both' });

// The outcome of an install, from the answer (`data`) or the failed request (`error`). The dialog draws it:
//   { kind: 'done' | 'partial' | 'failed' | 'no-cli' | 'invalid' | 'unsupported' | 'error', rows: [{ target, ok, text }], reload, failed: [target], message, code }
// `reload`: the browser VS Code got the extension, and needs a page reload to see it.
function rowsOf(results) {
  return (Array.isArray(results) ? results : []).filter(one => one && TARGETS.includes(one.target)).map(one => (one.ok
    ? { target: one.target, ok: true, text: `Installed ${str(one.version)}`.trim() }
    : { target: one.target, ok: false, text: `Failed: ${str(one.detail) || str(one.error) || 'unknown error'}` }));
}
export function installOutcome({ data = null, error = null } = {}) {
  if (!error) {
    const rows = rowsOf(data && data.results);
    const failed = rows.filter(row => !row.ok).map(row => row.target);
    const reload = rows.some(row => row.ok && row.target === 'web');
    if (!failed.length) return { kind: 'done', rows, reload, failed, message: '', code: '' };
    return { kind: rows.some(row => row.ok) ? 'partial' : 'failed', rows, reload, failed, message: '', code: '' };
  }
  const body = error.data && typeof error.data === 'object' ? error.data : {};
  const code = str(body.error) || str(error.message);
  const message = str(body.message);
  if (code === 'VSCODE_NOT_INSTALLED') return { kind: 'no-cli', rows: [], reload: false, failed: [], message, code };
  if (code === 'VSCODE_INSTALL_UNSUPPORTED') return { kind: 'unsupported', rows: [], reload: false, failed: [], message, code };
  if (code === 'VSCODE_EXTENSION_INVALID') return { kind: 'invalid', rows: [], reload: false, failed: [], message, code };
  if (code === 'VSCODE_INSTALL_FAILED') {
    const rows = rowsOf(body.results);
    return { kind: 'failed', rows, reload: false, failed: rows.filter(row => !row.ok).map(row => row.target), message, code };
  }
  return { kind: 'error', rows: [], reload: false, failed: [], message, code };
}

// The rows shown while an install runs: the server runs one place at a time and cannot be stopped half way; the first is installing, the others wait.
export function runningRows(choice) {
  return targetsOf(choice).map((target, index) => ({ target, text: index === 0 ? 'Installing…' : 'Waiting · installs run one at a time', active: index === 0 }));
}

// The choice that "Try again" sends: only the places that failed (one place, or both again).
export function retryChoice(outcome) {
  const failed = outcome && Array.isArray(outcome.failed) ? outcome.failed : [];
  return failed.length === 1 ? failed[0] : 'both';
}

// The VS Code plugins of an Installed tab: the listing entries of kind vscode that are in place, built-in ones first.
export function installedVscode(entries) {
  return (Array.isArray(entries) ? entries : []).filter(entry => entry && entry.kind === 'vscode' && entry.installed)
    .sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
}
