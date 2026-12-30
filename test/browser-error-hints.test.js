// lib/browser-error-hints.js ("Errors with a next step" in docs/design/browser-extension.md): every error code that the extension, the bridge,
// the recordings, the relay and tcli can answer has a hint. The codes are collected from the sources, so a new code without a hint fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { HINTS, hintFor } = require('../lib/browser-error-hints');
const { EXTENSION_STATUS } = require('../services/browser-bridge');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const all = (text, pattern) => [...text.matchAll(pattern)].map(match => match[1]);

function collectCodes() {
  const codes = new Set(Object.keys(EXTENSION_STATUS));
  // The extension: fail('CODE', ...), Error('CODE: ...'), and the codes its result envelope recognises.
  for (const file of fs.readdirSync(path.join(root, 'extensions/chrome')).filter(name => name.endsWith('.js'))) {
    const text = read(`extensions/chrome/${file}`);
    for (const code of all(text, /\bfail\('([A-Z][A-Z0-9_]+)'/g)) codes.add(code);
    for (const code of all(text, /Error\([`'"]([A-Z][A-Z0-9_]+):/g)) codes.add(code);
    for (const group of all(text, /e\.message\.match\(\/\(([A-Z_|]+)\)/g)) for (const code of group.split('|')) codes.add(code);
  }
  // The server: BridgeError / RecordingError codes, `error: 'CODE'` answers, the relay's TCLI_ codes, the filter errors, tcli's own.
  for (const file of ['services/browser-bridge.js', 'services/browser-recordings.js', 'routes/browser-ext.js', 'lib/browser-recording-query.js', 'scripts/tcli.js', 'scripts/tcli-browser.js', 'scripts/tcli-browser-records.js',
    'routes/browser-workflows.js', 'scripts/tcli-browser-workflows.js', 'lib/browser-workflow-schema.js', 'lib/browser-workflow-run.js', 'lib/browser-workflow-locate.js', 'services/browser-workflows.js']) {
    const text = read(file);
    for (const code of all(text, /(?:BridgeError|RecordingError|WorkflowError)\('([A-Z][A-Z0-9_]+)'/g)) codes.add(code);
    for (const code of all(text, /\berror: '([A-Z][A-Z0-9_]+)'/g)) codes.add(code);
    for (const code of all(text, /'(WORKFLOW_[A-Z_]+)'/g)) codes.add(code); // the runner names its own codes as strings
    for (const code of all(text, /this\.code = '([A-Z][A-Z0-9_]+)'/g)) codes.add(code);
    for (const code of all(text, /\? [^:;\n]+ : '([A-Z][A-Z0-9]*_[A-Z0-9_]+)'/g)) codes.add(code); // a fallback code: `... ? error.code : 'EXTENSION_ERROR'`
  }
  for (const key of all(read('lib/terminal-relay-auth.js'), /^\s+([A-Z_]+): \[\d{3}, /gm)) codes.add(`TCLI_${key}`);
  for (const code of ['TCLI_GRANT_REVOKED', 'TCLI_GRANT_SCOPE']) codes.add(code); // made from the grant by `refusal()`, not listed in REFUSALS
  // Not reachable from tcli browser: the pairing route's own refusal of a web page, and the OSS download of scripts/tcli.js.
  for (const code of ['ORIGIN_NOT_ALLOWED', 'INCOMPLETE_DOWNLOAD']) codes.delete(code);
  // Answered only to the page (the Run dialog of the browser workflows, the phones of the Browser app page), never to tcli: they have no hint and no meaning line.
  for (const code of ['WORKFLOW_NOT_SYNCED', 'BROWSER_WORKFLOWS_UNSUPPORTED', 'WORKFLOW_RUN_LOST', 'SESSION_BUSY', 'SESSION_NOT_RUNNING', 'SESSION_NOT_FOUND', 'VALIDATION_FAILED',
    'PHONE_NOT_FOUND']) codes.delete(code); // PHONE_NOT_FOUND: Remove of a phone on the Browser app page
  return codes;
}

test('every error code tcli browser can meet has a hint', () => {
  const codes = collectCodes();
  for (const expected of ['ELEMENT_NOT_INTERACTABLE', 'REF_NOT_FOUND', 'TAB_NOT_ALLOWED', 'BROWSER_TIMEOUT', 'DEBUGGER_BUSY', 'UNKNOWN_METHOD', 'ELEMENT_NOT_FOUND', 'BROWSER_NOT_CONNECTED', 'TIMEOUT', 'INTERNAL', 'BAD_FILTER', 'TCLI_AUTH_INVALID', 'NETWORK', 'FRAME_NOT_FOUND', 'EXTENSION_ERROR', 'INTERNAL_ERROR']) {
    assert.ok(codes.has(expected), `${expected} is found in the sources`);
  }
  const missing = [...codes].filter(code => !hintFor(code));
  assert.deepEqual(missing, [], `add a hint to lib/browser-error-hints.js for: ${missing.join(', ')}`);
});

// T-Agent Browser lives in t-browser: its commands fail('CODE', ...) like the extension's.
const BROWSER = process.env.T_BROWSER_DIR;
test('every error code of the commands of T-Agent Browser has a hint', { skip: !BROWSER && 'set T_BROWSER_DIR to a t-browser checkout' }, () => {
  const codes = all(fs.readFileSync(path.join(BROWSER, 'main', 'bridge-commands.js'), 'utf8'), /\bfail\('([A-Z][A-Z0-9_]+)'/g);
  assert.ok(codes.length > 0);
  assert.deepEqual([...new Set(codes)].filter(code => !hintFor(code)), []);
});

test('the hints: short single lines; unknown codes have none', () => {
  for (const [code, hint] of Object.entries(HINTS)) {
    assert.match(code, /^[A-Z][A-Z0-9_]+$/);
    assert.ok(hint.length > 10 && hint.length <= 220 && !/\n/.test(hint), code);
  }
  assert.match(hintFor('ELEMENT_NOT_INTERACTABLE'), /scroll to it .*close the dialog in front of it.*snapshot/);
  assert.match(hintFor('REF_NOT_FOUND'), /new one \(tcli browser snapshot\)/);
  assert.match(hintFor('BROWSER_TIMEOUT'), /--timeout/);
  assert.match(hintFor('UNKNOWN_METHOD'), /reload it in chrome:\/\/extensions/);
  assert.equal(hintFor('NOT_A_CODE'), null);
  assert.equal(hintFor('constructor'), null);
  assert.equal(hintFor(undefined), null);
});
