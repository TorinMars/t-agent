#!/usr/bin/env node
// Changes browser-app.pin.json, the t-browser release this T-Agent builds T-Agent Browser from ("Changing the pin" under "The app's source from a
// pinned t-browser release" in docs/design/browser-app-updates.md). A change is reviewed and committed by hand.
//
//   node scripts/browser-app-pin.js <X.Y.Z>        the pin of that GitHub release
//   node scripts/browser-app-pin.js --from <file>  the pin in a local file
//   node scripts/browser-app-pin.js --check        only check the committed pin (no network)
//
// The first two download the archive once, check its size, SHA-256 and source hash, write the pin and update lib/browser-app-contract/ from it.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBrowserAppFetch, validatePin, readPin, PIN_FILE } = require('../services/browser-app-fetch');
const { httpsRequest } = require('../services/vpn-core-binary');
const { run: syncContract } = require('./sync-browser-app-contract');

const ROOT = path.join(__dirname, '..');
const REPOSITORY = 'TorinMars/t-browser';
const MAX_PIN_BYTES = 8 * 1024;
const USAGE = 'usage: node scripts/browser-app-pin.js <X.Y.Z> | --from <file> | --check';
const pinUrl = version => `https://github.com/${REPOSITORY}/releases/download/v${version}/t-browser-${version}.pin.json`;

function parseArgs(args) {
  if (args.length === 1 && args[0] === '--check') return { check: true };
  if (args.length === 2 && args[0] === '--from') return { from: args[1] };
  if (args.length === 1 && /^\d+\.\d+\.\d+$/.test(args[0])) return { version: args[0] };
  return null;
}

async function releasedPin(version, request) {
  const answer = await request(pinUrl(version), { headers: { 'User-Agent': 't-agent-browser-app' } });
  if (answer.status !== 200) { answer.body.resume(); throw new Error(`The release v${version} has no pin (HTTP ${answer.status})`); }
  const chunks = [];
  let size = 0;
  for await (const chunk of answer.body) {
    size += chunk.length;
    if (size > MAX_PIN_BYTES) throw new Error('The pin file is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// The source hash of the unpacked release, by its own module (the archive passed the pin's checksum).
const releasedSourceHash = dir => require(path.join(dir, 'lib', 'browser-app-source.js')).browserAppSourceHash({ root: dir });

async function run({ check = false, version = null, from = null, root = ROOT, request = httpsRequest, sourceHash = releasedSourceHash, log = console.log, error = console.error } = {}) {
  let temp = null;
  try {
    if (check) {
      const pin = readPin(root);
      if (!pin) throw new Error(`There is no ${PIN_FILE}`);
      log(`${PIN_FILE}: ${pin.repository} ${pin.tag}, ${pin.size} bytes, source hash ${pin.source_hash.slice(0, 12)}`);
      return 0;
    }
    const pin = validatePin(JSON.parse(from ? fs.readFileSync(from, 'utf8') : await releasedPin(version, request)));
    if (version && pin.version !== version) throw new Error(`The release v${version} holds the pin of ${pin.version}`);
    if (pin.repository !== REPOSITORY) throw new Error(`The pin names ${pin.repository}, not ${REPOSITORY}`);
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-pin-'));
    const fetcher = createBrowserAppFetch({ root: temp, request, fromMain: async () => false, log });
    const { dir } = await fetcher.ensureSource(pin);
    if (sourceHash(dir) !== pin.source_hash) throw new Error('The unpacked source does not have the source hash of the pin');
    const synced = syncContract({ from: dir, root, env: {}, log, error });
    if (synced !== 0) return synced;
    fs.writeFileSync(path.join(root, PIN_FILE), `${JSON.stringify(pin, null, 2)}\n`);
    log(`wrote ${PIN_FILE}: ${pin.tag}`);
    return 0;
  } catch (failure) {
    error(failure.reason ? `${failure.message} (${failure.reason})` : failure.message);
    return 1;
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const options = parseArgs(process.argv.slice(2));
  if (!options) { console.error(USAGE); process.exitCode = 2; }
  else run(options).then(code => { process.exitCode = code; });
}

module.exports = { run, parseArgs, pinUrl };
