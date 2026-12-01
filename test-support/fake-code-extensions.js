#!/usr/bin/env node
// A fake `code` CLI for the tests of the VS Code extension install (services/vscode-extension-install.js). No test ever runs a real VS Code.
// It understands what the installer runs:
//   code [--extensions-dir D] --install-extension <file.vsix> --force
//   code [--extensions-dir D] --list-extensions --show-versions
// State lives in FAKE_CODE_DIR: calls.jsonl (one { args, cwd } per call), last.vsix (a copy of the package it was given) and
// ext-<default|hash of D>.json (the installed ids and versions per extensions folder, read from the package.json inside the .vsix).
// Switches: FAKE_CODE_FAIL=all|web|desktop (the install exits 1 with a message for those targets), FAKE_CODE_LIST_FAIL=1 (the list exits 1).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

// The shim `code` that runs this file with the node of the test; returns its path.
function writeCodeShim(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'code');
  const quote = value => `'${String(value).replace(/'/g, "'\\''")}'`;
  fs.writeFileSync(file, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(__filename)} "$@"\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

// The files of a zip, by name, from its central directory.
function readZip(buffer) {
  const end = buffer.length - 22;
  if (buffer.readUInt32LE(end) !== 0x06054b50) throw new Error('not a zip');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i += 1) {
    const method = buffer.readUInt16LE(at + 10);
    const packed = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const offset = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    const body = buffer.subarray(start, start + packed);
    out[name] = method === 8 ? zlib.inflateRawSync(body) : body;
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return out;
}

function run() {
  const argv = process.argv.slice(2);
  const state = process.env.FAKE_CODE_DIR;
  fs.mkdirSync(state, { recursive: true });
  fs.appendFileSync(path.join(state, 'calls.jsonl'), `${JSON.stringify({ args: argv, cwd: process.cwd() })}\n`);
  const value = flag => { const at = argv.indexOf(flag); return at === -1 ? null : argv[at + 1]; };
  const extDir = value('--extensions-dir');
  const target = extDir ? 'web' : 'desktop';
  const stateFile = path.join(state, `ext-${extDir ? crypto.createHash('sha1').update(extDir).digest('hex').slice(0, 8) : 'default'}.json`);
  const installed = (() => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } })();

  if (argv.includes('--list-extensions')) {
    if (process.env.FAKE_CODE_LIST_FAIL) { process.stderr.write('list failed\n'); process.exit(1); }
    for (const [id, version] of Object.entries(installed)) process.stdout.write(argv.includes('--show-versions') ? `${id}@${version}\n` : `${id}\n`);
    return;
  }
  const file = value('--install-extension');
  if (file) {
    const fail = process.env.FAKE_CODE_FAIL;
    if (fail === 'all' || fail === target) { process.stderr.write(`Failed Installing Extensions: ${file} (${target})\n`); process.exit(1); }
    if (!argv.includes('--force')) { process.stderr.write('missing --force\n'); process.exit(2); }
    const buffer = fs.readFileSync(file);
    fs.copyFileSync(file, path.join(state, 'last.vsix'));
    const files = readZip(buffer);
    const pkg = JSON.parse(files['extension/package.json'].toString('utf8'));
    installed[`${pkg.publisher}.${pkg.name}`] = pkg.version;
    fs.writeFileSync(stateFile, JSON.stringify(installed));
    process.stdout.write(`Installing extensions...\nExtension '${path.basename(file)}' was successfully installed.\n`);
    return;
  }
  process.stderr.write(`unknown arguments: ${argv.join(' ')}\n`);
  process.exit(2);
}

if (require.main === module) run();
else module.exports = { writeCodeShim, readZip };
