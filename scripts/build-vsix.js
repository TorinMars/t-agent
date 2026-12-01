#!/usr/bin/env node
// Packs a VS Code extension folder into a .vsix (lib/vsix.js), with Node built-ins only ("Installing into VS Code" in
// docs/design/attention-cli-and-listener.md). The output is deterministic.
//
//   node scripts/build-vsix.js <extension folder> [--out <file or folder>]    prints the path of the .vsix it wrote
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { buildVsix, VsixError } = require('../lib/vsix');

function main(argv) {
  const args = argv.slice(2);
  const outAt = args.indexOf('--out');
  let out = null;
  if (outAt !== -1) { out = args[outAt + 1]; args.splice(outAt, 2); }
  if (args.length !== 1 || (outAt !== -1 && !out)) {
    process.stderr.write('Usage: node scripts/build-vsix.js <extension folder> [--out <file or folder>]\n');
    return 2;
  }
  try {
    const built = buildVsix(args[0]);
    let target = path.resolve(out || built.fileName);
    try { if (fs.statSync(target).isDirectory()) target = path.join(target, built.fileName); } catch { /* a new file */ }
    fs.writeFileSync(target, built.buffer);
    process.stdout.write(`${target}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`build-vsix: ${error.message}\n`);
    return error instanceof VsixError ? 1 : 3;
  }
}

if (require.main === module) process.exitCode = main(process.argv);

module.exports = require('../lib/vsix');
