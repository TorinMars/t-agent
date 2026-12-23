// Puts a plugin of kind `vscode` (a VS Code extension, lib/vsix.js) into VS Code on this machine ("Installing into VS Code" in
// docs/design/attention-cli-and-listener.md).
//
//   installExtension({ plugin, target })  builds the .vsix into a temp file and runs `code --install-extension <file> --force` for the desktop VS Code
//       of the person on this machine (its own extensions folder). `target` is 'desktop' (the default); 'both', which older pages send, means
//       the same. 'web' (the VS Code in the browser, removed with that feature) is refused.
//   status({ plugin })    `code --list-extensions --show-versions`: what is installed, and whether it is this version.
//
// Code: an extension with `main` is accepted only from the plugins that are part of this repository (decided by the folder it comes from,
// never by its name or anything the plugin says). Installed and linked plugins stay declarative.
//
// `code` is found on VSCODE_CLI_PATH, then PATH, then the Mac app, and runs as the terminal user with that user's environment. Always execFile
// with an argument array, never a shell; no secrets are involved (nothing is put on a command line but paths).
// Errors (`error.code`, `error.statusCode`): VSCODE_NOT_INSTALLED (409, no `code` program), VSCODE_PLUGIN_NOT_FOUND (404), VSCODE_PLUGIN_KIND (400,
// not a vscode plugin), VSCODE_EXTENSION_INVALID (400), VSCODE_INVALID_TARGET (400), VSCODE_INSTALL_FAILED (502; the results are in
// `error.results`).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const store = require('../lib/plugin-store');
const vsix = require('../lib/vsix');

// Listed in /v1/info for the linked engines (routes/engine-v1.js): GET|POST /v1/attention/market/plugins/:name/vscode.
const CAPABILITY = 'attention:vscode-install';
const TARGETS = Object.freeze(['desktop']);
const INSTALL_TIMEOUT_MS = 120_000;
const LIST_TIMEOUT_MS = 30_000;
const OUTPUT_LIMIT = 1024;

class VscodeInstallError extends Error {
  constructor(code, message, statusCode = 400, extra = {}) {
    super(message);
    this.name = 'VscodeInstallError';
    this.code = code;
    this.statusCode = statusCode;
    Object.assign(this, extra);
  }
}

// Where `code` is (null: not installed), and the environment and user it runs with.
function defaultCliContext({ env = process.env } = {}) {
  let finder = null;
  return async () => {
    const programs = require('../lib/find-program');
    if (!finder) finder = programs.makeFinder('code', { envVar: 'VSCODE_CLI_PATH' });
    const inApps = 'Visual Studio Code.app/Contents/Resources/app/bin/code';
    const cli = (await finder.find(env)) || [path.join('/Applications', inApps), path.join(env.HOME || os.homedir(), 'Applications', inApps)]
      .find(file => programs.isExecutable(file)) || null;
    const terminalUser = require('../lib/terminal-user');
    const user = terminalUser.resolveTerminalUser().user || null;
    const base = { ...env };
    delete base.SESSION_SECRET;
    delete base.VSCODE_IPC_HOOK_CLI; // a CLI started inside another VS Code would talk to that one
    return { cli, env: user ? terminalUser.terminalEnvFor(user, base) : base, user };
  };
}

// The tail of a command's output, one line of plain text.
const tail = text => String(text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(-OUTPUT_LIMIT);

function createVscodeExtensionInstaller({
  dataDir = null,
  builtInDir = store.BUILTIN_DIR,
  cliContext = defaultCliContext(),
  execFileImpl = execFile,
  tmpRoot = null,
  installTimeoutMs = INSTALL_TIMEOUT_MS,
  listTimeoutMs = LIST_TIMEOUT_MS,
  log = console,
} = {}) {
  const data = () => dataDir || require('../lib/data-home').paths().root;

  // The folder of a plugin of kind vscode: built in (plugins/vscode/<name>), installed (<data folder>/plugins/vscode/<name>) or linked.
  function resolvePlugin(name) {
    if (typeof name !== 'string' || !store.NAME.test(name)) throw new VscodeInstallError('VSCODE_PLUGIN_NOT_FOUND', 'No such plugin', 404);
    const builtIn = path.join(builtInDir, store.kindFolder('vscode'), name);
    let folder = null;
    let origin = null;
    try { if (fs.statSync(builtIn).isDirectory()) { folder = builtIn; origin = 'builtin'; } } catch { /* not built in */ }
    if (!folder) {
      const user = store.userFolders(data(), 'vscode').find(item => item.name === name);
      if (user) { folder = user.folder; origin = user.origin; }
    }
    if (!folder) {
      const other = [...store.KINDS.filter(kind => kind !== 'vscode')].some(kind => store.userFolders(data(), kind).some(item => item.name === name)
        || fs.existsSync(path.join(builtInDir, store.kindFolder(kind), name)));
      if (other) throw new VscodeInstallError('VSCODE_PLUGIN_KIND', `${name} is not a VS Code extension plugin`, 400);
      throw new VscodeInstallError('VSCODE_PLUGIN_NOT_FOUND', `${name} is not installed`, 404);
    }
    const manifest = store.readJson(path.join(folder, 'manifest.json'));
    if (!manifest || manifest.kind !== 'vscode') throw new VscodeInstallError('VSCODE_PLUGIN_KIND', `${name} is not a VS Code extension plugin`, 400);
    let pkg;
    try { pkg = vsix.readPackage(folder); } catch (error) { throw new VscodeInstallError('VSCODE_EXTENSION_INVALID', error.message, 400); }
    // A real folder in the repository's own plugins/ (a link there does not count).
    const shipped = origin === 'builtin' && fs.lstatSync(folder).isDirectory();
    const problem = vsix.declarativeProblem(pkg, { allowCode: shipped });
    if (problem) throw new VscodeInstallError('VSCODE_EXTENSION_INVALID', problem, 400);
    return { name, folder, origin, id: `${pkg.publisher}.${pkg.name}`, version: pkg.version };
  }

  function targetsOf(target) {
    if (target === undefined || target === null || target === '' || target === 'both' || TARGETS.includes(target)) return [...TARGETS];
    throw new VscodeInstallError('VSCODE_INVALID_TARGET', 'target must be desktop', 400);
  }

  // Runs `code` with the argument array; resolves { ok, stdout, stderr, error }.
  function runCode(context, args, timeout) {
    return new Promise(resolve => {
      const options = { env: context.env, timeout, maxBuffer: 1024 * 1024, windowsHide: true };
      if (context.user) Object.assign(options, { uid: context.user.uid, gid: context.user.gid, cwd: context.user.home });
      execFileImpl(context.cli, args, options, (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || ''), error }));
    });
  }

  async function context() {
    const found = await cliContext();
    if (!found.cli) throw new VscodeInstallError('VSCODE_NOT_INSTALLED', 'VS Code is not installed on this machine: the `code` command was not found (set VSCODE_CLI_PATH or install VS Code)', 409);
    return found;
  }

  // `publisher.name@version` lines to a map of lower-case id -> version.
  function parseList(text) {
    const out = new Map();
    for (const line of String(text).split('\n')) {
      const match = /^\s*([A-Za-z0-9][\w.-]*)@(\S+)\s*$/.exec(line);
      if (match) out.set(match[1].toLowerCase(), match[2]);
    }
    return out;
  }

  async function installedIn(ctx, target, id) {
    const result = await runCode(ctx, ['--list-extensions', '--show-versions'], listTimeoutMs);
    if (!result.ok) return { ok: false, error: 'VSCODE_LIST_FAILED', detail: tail(result.stderr || result.stdout || result.error.message) };
    const version = parseList(result.stdout).get(id.toLowerCase()) || null;
    return { ok: true, installed: Boolean(version), version };
  }

  // GET: what the plugin offers and what each target has. A missing `code` is an answer (cli.found false), not an error.
  async function status({ plugin }) {
    const info = resolvePlugin(plugin);
    const out = { plugin: info.name, extension: { id: info.id, version: info.version }, cli: { found: false }, targets: {} };
    const found = await cliContext();
    if (!found.cli) return out;
    out.cli = { found: true };
    for (const target of TARGETS) {
      const state = await installedIn(found, target, info.id);
      out.targets[target] = state.ok
        ? { installed: state.installed, version: state.version, up_to_date: state.installed && state.version === info.version }
        : { installed: false, version: null, up_to_date: false, error: state.error, detail: state.detail };
    }
    return out;
  }

  let queue = Promise.resolve();

  // POST: builds the .vsix and installs it. Installs run one at a time (two `code` runs on one extensions folder would race).
  function installExtension({ plugin, target } = {}) {
    const run = queue.then(() => install({ plugin, target }));
    queue = run.catch(() => {});
    return run;
  }

  async function install({ plugin, target }) {
    const info = resolvePlugin(plugin);
    const targets = targetsOf(target);
    const ctx = await context();
    let built;
    try { built = vsix.buildVsix(info.folder); } catch (error) { throw new VscodeInstallError('VSCODE_EXTENSION_INVALID', error.message, 400); }
    const dir = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), 'tagent-vsix-'));
    try {
      // The terminal user runs `code`, so the temp folder and file must be readable by it; the package holds no secret.
      fs.chmodSync(dir, ctx.user ? 0o755 : 0o700);
      const file = path.join(dir, built.fileName);
      fs.writeFileSync(file, built.buffer, { mode: ctx.user ? 0o644 : 0o600 });
      const results = [];
      for (const one of targets) {
        const result = await runCode(ctx, ['--install-extension', file, '--force'], installTimeoutMs);
        if (result.ok) {
          const state = await installedIn(ctx, one, info.id);
          results.push({ target: one, ok: true, version: state.ok ? state.version : null, detail: tail(result.stdout) });
        } else {
          const timedOut = Boolean(result.error && (result.error.killed || result.error.signal === 'SIGTERM'));
          results.push({ target: one, ok: false, error: timedOut ? 'VSCODE_INSTALL_TIMEOUT' : 'VSCODE_INSTALL_FAILED', detail: tail(result.stderr || result.stdout || (result.error && result.error.message)) });
        }
      }
      const answer = { ok: results.some(item => item.ok), plugin: info.name, extension: { id: info.id, version: info.version }, results };
      if (!answer.ok) {
        log.warn && log.warn(`[vscode] installing ${info.id} failed: ${results.map(item => `${item.target}: ${item.error}`).join(', ')}`);
        throw new VscodeInstallError('VSCODE_INSTALL_FAILED', `VS Code could not install ${info.id}: ${results[0].detail || results[0].error}`, 502, { results, extension: answer.extension });
      }
      return answer;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  return { CAPABILITY, status, installExtension, resolvePlugin };
}

let shared = null;
function getVscodeExtensionInstaller() {
  if (!shared) shared = createVscodeExtensionInstaller();
  return shared;
}

// The two Express handlers shared by /api/attention/market/plugins/:name/vscode (routes/attention.js) and the engine route of the same path under
// /v1 (routes/engine-v1.js). Answers: { error, message, results? } with the status of the error; an unexpected error is 500 INTERNAL_ERROR.
function createHandlers(getInstaller = getVscodeExtensionInstaller) {
  const fail = (res, error) => {
    if (error instanceof VscodeInstallError) {
      return res.status(error.statusCode).json({ error: error.code, message: error.message, ...(error.results ? { results: error.results, extension: error.extension } : {}) });
    }
    console.error(`VS Code extension install: ${error && (error.stack || error.message)}`);
    return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Installing the VS Code extension failed; see the server log' });
  };
  return {
    status: async (req, res) => {
      try { res.set('Cache-Control', 'no-store'); res.json(await getInstaller().status({ plugin: req.params.name })); } catch (error) { fail(res, error); }
    },
    install: async (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        res.set('Cache-Control', 'no-store');
        res.json(await getInstaller().installExtension({ plugin: req.params.name, target: body.target }));
      } catch (error) { fail(res, error); }
    },
  };
}

module.exports = { CAPABILITY, TARGETS, defaultCliContext, VscodeInstallError, createVscodeExtensionInstaller, getVscodeExtensionInstaller, createHandlers };
