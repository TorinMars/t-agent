// The phone's copy of the shared domain endings (apps/android, core/OwnRules.kt) is the engine's (services/vpn-rules.js), so both offer the same whole domain.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SHARED_SUFFIXES } = require('../services/vpn-rules');

test('the phone has the same shared endings as the engine', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'apps/android/app/src/main/java/local/tagent/android/core/OwnRules.kt'), 'utf8');
  const list = /val SHARED: Set<String> = setOf\(([\s\S]*?)\)\n/.exec(source)[1];
  assert.deepEqual([...list.matchAll(/"([^"]+)"/g)].map(match => match[1]).sort(), [...SHARED_SUFFIXES].sort());
});
