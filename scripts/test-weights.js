#!/usr/bin/env node
'use strict';
// Writes scripts/test-weights.json, the committed weights that `node scripts/run-tests.js --shard <i>/<n>` cuts the files by
// ("Shards" in "Test runner" of docs/design/page-bundles-and-tests.md). Node built-ins only.
//
//   node scripts/test-weights.js [--from-log <file>] [--from-cache [<dir>]] [--min <s>] [--out <file>]
//     --from-log <file>    the log of a CI run (`gh run view <id> --log > file`): every `PASS  12.3 s  test/x.test.js` line is a weight
//     --from-cache [dir]   the timings of this machine's runs (node_modules/.cache/t-agent-tests/timings.json, or <dir>/timings.json)
//     --min <s>            leave out the files faster than this (default 2); they get the default weight of their kind
//     --out <file>         where to write (default scripts/test-weights.json)
//   Several sources may be given: a later source replaces the weight of a file an earlier one has; files the new sources do not mention keep
//   the weight of the file written before.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LINE = /\b(?:PASS|FAIL)\s+([\d.]+) s\s+(\S+)\s*$/;

function weightsFromLog(text) {
  const weights = {};
  for (const line of text.split('\n')) {
    const m = LINE.exec(line.trimEnd());
    if (m) weights[m[2]] = Number(m[1]);
  }
  return weights;
}

function weightsFromTimings(data) {
  const weights = {};
  for (const [file, entry] of Object.entries((data && data.files) || {})) if (Number.isFinite(Number(entry.seconds))) weights[file] = Number(entry.seconds);
  return weights;
}

// The file as it is written: the files at or above `min` seconds, rounded to 0.1 s, sorted by name; `defaults` is the weight of every other file.
function build(weights, { min = 2, defaults = { unit: 0.5, browser: 15 } } = {}) {
  const files = {};
  for (const file of Object.keys(weights).sort()) if (weights[file] >= min) files[file] = Math.round(weights[file] * 10) / 10;
  return { version: 1, default: defaults, files };
}

function main(argv) {
  let out = path.join(ROOT, 'scripts', 'test-weights.json');
  let min = 2;
  const sources = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from-log') sources.push(['log', argv[++i]]);
    else if (argv[i] === '--from-cache') sources.push(['cache', argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : path.join(ROOT, 'node_modules', '.cache', 't-agent-tests')]);
    else if (argv[i] === '--min') min = Number(argv[++i]);
    else if (argv[i] === '--out') out = path.resolve(argv[++i]);
    else { process.stderr.write(`unknown argument ${argv[i]}\n`); return 2; }
  }
  if (!sources.length) { process.stderr.write('give --from-log <file> or --from-cache\n'); return 2; }
  let previous = {};
  let defaults;
  try { const old = JSON.parse(fs.readFileSync(out, 'utf8')); previous = old.files || {}; defaults = old.default; } catch { /* a first file */ }
  const weights = { ...previous };
  for (const [kind, where] of sources) {
    const found = kind === 'log' ? weightsFromLog(fs.readFileSync(where, 'utf8')) : weightsFromTimings(JSON.parse(fs.readFileSync(path.join(where, 'timings.json'), 'utf8')));
    Object.assign(weights, found);
  }
  for (const file of Object.keys(weights)) if (!fs.existsSync(path.join(ROOT, file))) delete weights[file];   // a file that is gone has no weight
  const result = build(weights, { min, defaults });
  fs.writeFileSync(out, JSON.stringify(result, null, 1) + '\n');
  process.stdout.write(`wrote ${Object.keys(result.files).length} weights to ${path.relative(process.cwd(), out) || out}\n`);
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { weightsFromLog, weightsFromTimings, build };
