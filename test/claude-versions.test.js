// One Claude Code version for the terminals and the Agent SDK ("One version for the terminals and the SDK" in docs/design/agent-homes.md): sessions move
// between T-Agent's own copy of Claude Code (PINNED_VERSION, lib/claude-managed.js) and `@anthropic-ai/claude-agent-sdk`, and each SDK release is built
// for one Claude Code version (`claudeCodeVersion` in its package.json). Neither moves by itself, so both are pinned here and checked against each other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const managed = require('../lib/claude-managed');

const SDK = '@anthropic-ai/claude-agent-sdk';
const read = file => JSON.parse(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
const HOW = 'move both together: set the SDK in package.json to the exact version whose `claudeCodeVersion` is PINNED_VERSION (lib/claude-managed.js), '
  + 'run `npm install`, and see "One version for the terminals and the SDK" in docs/design/agent-homes.md';

test('package.json pins the Agent SDK to an exact version', () => {
  assert.match(read('package.json').dependencies[SDK], /^\d+\.\d+\.\d+$/, `no range: ${HOW}`);
});

test('the lock has the pinned SDK and its platform packages at the same version', () => {
  const wanted = read('package.json').dependencies[SDK];
  const { packages } = read('package-lock.json');
  assert.equal(packages[''].dependencies[SDK], wanted, HOW);
  assert.equal(packages[`node_modules/${SDK}`].version, wanted, HOW);
  const platforms = Object.keys(packages[`node_modules/${SDK}`].optionalDependencies || {});
  for (const system of ['darwin', 'linux']) {
    for (const cpu of ['arm64', 'x64']) assert.ok(platforms.includes(`${SDK}-${system}-${cpu}`), `the SDK has a binary for ${system} ${cpu}`);
  }
  for (const name of platforms) assert.equal(packages[`node_modules/${name}`]?.version, wanted, `${name}: ${HOW}`);
});

test('the installed Agent SDK is built for the Claude Code version that T-Agent pins', () => {
  const installed = read(`node_modules/${SDK}/package.json`);
  assert.equal(installed.version, read('package.json').dependencies[SDK], `node_modules is behind package.json: run \`npm install\`. ${HOW}`);
  assert.equal(installed.claudeCodeVersion, managed.PINNED_VERSION, `the SDK runs Claude Code ${installed.claudeCodeVersion}, T-Agent pins ${managed.PINNED_VERSION}: ${HOW}`);
});
