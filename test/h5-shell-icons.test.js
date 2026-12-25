'use strict';
// The page's icons come from scripts/h5-shell/Icons.jsx ("UI icons" in AGENTS.md). The one import left from @mui/icons-material has no counterpart there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'scripts', 'h5-shell');

test('no screen takes an icon from @mui/icons-material where Icons.jsx has one', () => {
  const found = fs.readdirSync(root, { recursive: true }).filter(name => /\.(jsx|mjs)$/.test(name))
    .flatMap(name => [...fs.readFileSync(path.join(root, name), 'utf8').matchAll(/from '@mui\/icons-material\/(\w+)'/g)].map(match => match[1]));
  assert.deepEqual([...new Set(found)], ['SystemUpdateAlt']);
});
