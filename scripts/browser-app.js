#!/usr/bin/env node
// `npm run build:browser-app`: builds T-Agent Browser by hand from the pinned t-browser release ("By hand" under "Automatic rebuild after an
// update" in docs/design/browser-app-updates.md). The source is the pinned release's in the data home (downloaded when needed), or the t-browser
// checkout in TA_BROWSER_APP_SOURCE (development). The build tools are installed when needed, then that source's scripts/build-browser-app.js runs
// with the arguments given; its exit code is returned.
'use strict';
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { toolsReady, reusableTools, copyCommand, npmFor, NPM_CI } = require('../lib/browser-app-tools');
const { sourcesDir } = require('../lib/browser-app-archives');

const ROOT = path.join(__dirname, '..');
const BUILD_SCRIPT = path.join('scripts', 'build-browser-app.js');
// Runs of the build script that build nothing and so need no tools.
const NO_TOOLS = new Set(['--help', '-h', '--install-only', '--stage-only', '--finish-only']);

// Runs a command in this terminal and resolves its exit code (1 when it could not start or was ended by a signal).
const inherit = (file, args, options = {}) => new Promise(resolve => {
  const child = childProcess.spawn(file, args, { stdio: 'inherit', ...options });
  child.on('error', error => { console.error(`${path.basename(file)}: ${error.message}`); resolve(1); });
  child.on('close', code => resolve(code === null ? 1 : code));
});

// The source folder to build from, and the data home's sources when it is the pinned one (tools are copied only between those).
async function findSource({ env, root, dataRoot, fetcher }) {
  const own = String(env.TA_BROWSER_APP_SOURCE || '').trim();
  if (own) return { dir: path.resolve(own), sources: null };
  const { createBrowserAppFetch, readPin } = require('../services/browser-app-fetch');
  const pin = readPin(root);
  if (!pin) throw new Error('There is no pin for the browser app in this install (browser-app.pin.json)');
  const home = dataRoot || require('../lib/data-home').paths().root;
  const made = fetcher || createBrowserAppFetch({ root: home });
  const { dir } = await made.ensureSource(pin, { due: true });
  return { dir, sources: sourcesDir(home) };
}

async function main(argv = process.argv.slice(2), { env = process.env, root = ROOT, dataRoot = null, fetcher = null, run = inherit, platform = process.platform, log = console.log, error = console.error } = {}) {
  try {
    if (platform !== 'darwin') throw new Error('T-Agent Browser can only be built on macOS');
    const { dir, sources } = await findSource({ env, root, dataRoot, fetcher });
    const script = path.join(dir, BUILD_SCRIPT);
    if (!fs.existsSync(script)) throw new Error(`No T-Agent Browser source in ${dir}: ${BUILD_SCRIPT} is missing`);
    log(`T-Agent Browser source: ${dir}`);
    if (!argv.some(arg => NO_TOOLS.has(arg)) && !toolsReady(dir)) {
      const from = sources && reusableTools(sources, dir);
      if (from) {
        const target = path.join(dir, 'node_modules');
        const temp = path.join(sources, `.tools.partial-${process.pid}`);
        log(`Copying the build tools of ${path.basename(from)}`);
        fs.rmSync(temp, { recursive: true, force: true });
        const [file, ...args] = copyCommand(path.join(from, 'node_modules'), temp, platform);
        if (await run(file, args) === 0) { fs.rmSync(target, { recursive: true, force: true }); fs.renameSync(temp, target); }
        fs.rmSync(temp, { recursive: true, force: true });
      }
      if (!toolsReady(dir)) {
        log('Installing the build tools (npm ci)');
        const code = await run(npmFor(process.execPath), [...NPM_CI], { cwd: dir });
        if (code !== 0) return code;
      }
    }
    // The working folder stays the caller's, so that a relative --install-dir means what was typed.
    return await run(process.execPath, [script, ...argv]);
  } catch (failure) {
    error(failure.message);
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { main };
