// The pure logic of "Install into VS Code" for a marketplace plugin of kind `vscode` (VSCodeInstall.jsx; the server side is "Installing into VS Code" in
// docs/design/vscode-extension-plugin.md): the status line of a plugin, the label of its button, the caption of the dialog and the outcome of an
// install. No DOM, no requests, so test/vscode-install-model.test.js runs it in Node. The texts are English keys of
// public/js/i18n-zh-ui.js (templates with {1} in i18n-zh-extra.js); the component passes each whole text through `t`.

const str = value => (typeof value === 'string' ? value : '');

// The place an extension goes: the person's VS Code on the engine's machine. A linked engine on an older version also reports its VS Code in the
// browser ("web"), a removed feature; the page reads and installs the desktop one only.
export const TARGET = 'desktop';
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
//   { state: 'checking' | 'ready' | 'no-cli' | 'unsupported' | 'error', version, desktop }
// `desktop` is { installed, version, upToDate, error } (`error` is set when the list of VS Code could not be read).
export function normalizeVscodeStatus(data) {
  if (!data) return { state: 'checking', version: '', desktop: null };
  const extension = data.extension && typeof data.extension === 'object' ? data.extension : {};
  const one = data.targets && typeof data.targets === 'object' ? data.targets[TARGET] : null;
  const cli = data.cli && typeof data.cli === 'object' ? data.cli.found !== false : true;
  if (!cli || !one || typeof one !== 'object') return { state: 'no-cli', version: str(extension.version), desktop: null };
  const desktop = one.error
    ? { installed: false, version: '', upToDate: false, error: str(one.error), detail: str(one.detail) }
    : { installed: one.installed === true, version: str(one.version), upToDate: one.up_to_date === true, error: '', detail: '' };
  return { state: 'ready', version: str(extension.version), desktop };
}

// A failed read of the status: 409 VSCODE_NOT_INSTALLED (no `code` command), 501 VSCODE_INSTALL_UNSUPPORTED (an older engine), else an error.
export function vscodeFailure(error) {
  const code = error && error.data && error.data.error;
  const status = error && error.status;
  if (code === 'VSCODE_NOT_INSTALLED' || status === 409) return { state: 'no-cli', version: '', desktop: null };
  if (code === 'VSCODE_INSTALL_UNSUPPORTED' || status === 501) return { state: 'unsupported', version: '', desktop: null };
  return { state: 'error', version: '', desktop: null, code: str(code) || str(error && error.message) };
}

// What VS Code has, or null while it is unknown (not read, or its list failed).
const known = status => (status && status.state === 'ready' && status.desktop && !status.desktop.error ? status.desktop : null);

// The line above the button. { key, text, tone, icon }; `row` is the wording of a row in the Installed tab ("Installed 0.3.1 in VS Code").
//   keys: checking, none, installed, update, no-cli, error. Tone: 'default', 'success' or 'warning'.
export function vscodeLine(status, { row = false } = {}) {
  const state = status ? status.state : 'checking';
  if (state === 'checking') return { key: 'checking', text: 'Checking VS Code…', tone: 'default', icon: 'sync' };
  if (state === 'no-cli') return { key: 'no-cli', text: 'VS Code (code) not found', tone: 'warning', icon: 'warning' };
  const has = known(status);
  if (!has) return { key: 'error', text: 'Could not check VS Code', tone: 'warning', icon: 'warning' };
  if (!has.installed) return { key: 'none', text: 'Not installed in VS Code', tone: 'default', icon: 'code' };
  if (!has.upToDate) return { key: 'update', text: 'Installed · update available', tone: 'warning', icon: 'warning' };
  return { key: 'installed', text: row ? `Installed ${has.version} in VS Code` : `Installed ${has.version}`, tone: 'success', icon: 'check' };
}

// Whether the button offers an update: VS Code has an older version.
export const vscodeNeedsUpdate = status => Boolean(known(status) && known(status).installed && !known(status).upToDate);
const vscodeCurrent = status => Boolean(known(status) && known(status).installed && known(status).upToDate);

// The button: its label follows the state, and it is disabled only for an engine that cannot do it (with the reason, which is also its title).
// `engine.supported === false`: an older linked engine.
export function vscodeButton(status, engine = {}) {
  if (engine && engine.supported === false) return { label: 'Install into VS Code', disabled: true, reason: `${engineName(engine)} needs an update first` };
  let label = 'Install into VS Code';
  if (vscodeNeedsUpdate(status)) label = 'Update in VS Code';
  else if (vscodeCurrent(status)) label = 'Reinstall';
  return { label, disabled: false, reason: '' };
}

// The text of the contained button of the dialog.
export function vscodeActionLabel(status) {
  if (vscodeNeedsUpdate(status)) return 'Update';
  if (vscodeCurrent(status)) return 'Reinstall';
  return 'Install';
}

// The name of the place in the dialog: "This computer’s VS Code", on a linked engine "K01’s VS Code".
export function targetLabel(engine = {}) {
  return engine && engine.remote ? `${engineName(engine)}’s VS Code` : 'This computer’s VS Code';
}

// The caption under it: "Not installed", "Installed 1.0.0", "Installed 0.9.0 · update available".
export function targetCaption(status) {
  const one = status && status.state === 'ready' ? status.desktop : null;
  if (!one) return '';
  if (one.error) return 'Could not check';
  if (!one.installed) return 'Not installed';
  return one.upToDate ? `Installed ${one.version}` : `Installed ${one.version} · update available`;
}

// The request body of the install: nothing but the target.
export const installBody = () => ({ target: TARGET });

// The outcome of an install, from the answer (`data`) or the failed request (`error`). The dialog draws it:
//   { kind: 'done' | 'failed' | 'no-cli' | 'invalid' | 'unsupported' | 'error', row: { ok, text } | null, message, code }
function rowOf(results) {
  const one = (Array.isArray(results) ? results : []).find(item => item && item.target === TARGET);
  if (!one) return null;
  return one.ok ? { ok: true, text: `Installed ${str(one.version)}`.trim() } : { ok: false, text: `Failed: ${str(one.detail) || str(one.error) || 'unknown error'}` };
}
export function installOutcome({ data = null, error = null } = {}) {
  if (!error) {
    const row = rowOf(data && data.results);
    return { kind: row && !row.ok ? 'failed' : 'done', row, message: '', code: '' };
  }
  const body = error.data && typeof error.data === 'object' ? error.data : {};
  const code = str(body.error) || str(error.message);
  const message = str(body.message);
  const kinds = { VSCODE_NOT_INSTALLED: 'no-cli', VSCODE_INSTALL_UNSUPPORTED: 'unsupported', VSCODE_EXTENSION_INVALID: 'invalid' };
  if (kinds[code]) return { kind: kinds[code], row: null, message, code };
  if (code === 'VSCODE_INSTALL_FAILED') return { kind: 'failed', row: rowOf(body.results), message, code };
  return { kind: 'error', row: null, message, code };
}

// The VS Code plugins of an Installed tab: the listing entries of kind vscode that are in place, built-in ones first.
export function installedVscode(entries) {
  return (Array.isArray(entries) ? entries : []).filter(entry => entry && entry.kind === 'vscode' && entry.installed)
    .sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
}
