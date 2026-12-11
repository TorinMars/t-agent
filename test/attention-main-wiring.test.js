// The wiring of "Tasks on the main engine" in server.js ("Tasks on the main engine" in docs/design/attention-schedules.md): the page and command routes
// (/api/attention) are created with the main-engine module, so on an engine that is not the main one they go through the main instead of the local,
// empty task tables. test/attention-main.test.js hands `main` to the routes itself, so it cannot see a server.js that forgets it. Starting the whole
// server (database, links, listeners) is too heavy for a unit test, so this reads the call in server.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

// The text of the argument object of `createAttentionRoutes({ ... })`, found by matching braces.
function routeArguments(source) {
  const start = source.indexOf("require('./routes/attention').createAttentionRoutes(");
  assert.notEqual(start, -1, 'server.js creates the attention routes');
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') { depth -= 1; if (depth === 0) return source.slice(open, i + 1); }
  }
  throw new Error('the call of createAttentionRoutes is not closed');
}

test('server.js gives the page and command routes the main-engine module, read lazily', () => {
  const args = routeArguments(SERVER);
  const main = /(?:^|[\s,{])main:\s*(\(\s*\)\s*=>\s*)?require\('\.\/services\/attention-main'\)\.getAttentionMain\(\)/.exec(args);
  assert.ok(main, 'createAttentionRoutes in server.js has main: () => ...getAttentionMain()');
  // Lazy: getAttentionMain() needs the database, which is not ready where the routes are created.
  assert.ok(main[1], 'main is a function, so the module is read when a request comes');
});
