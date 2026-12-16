// `tcli browser ...` (scripts/tcli.js with scripts/tcli-browser.js), spawned as a terminal runs it, against the relay (routes/browser-ext.js), the
// bridge and a fake extension (no real browser): parsing (targets, flags, short options), the params sent, the readable output, --json, the
// screenshot file, record items to a file and with filters, record requests (also against an older T-Agent without the filters), the slim status
// and --verbose, exit codes, and the message outside a T-Agent terminal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const { bridgeServer, fakeExtension, memoryDb, FEATURES } = require('./helpers/fake-browser-ext');
const { createBrowserRecordings } = require('../services/browser-recordings');
const { createBrowserRelayRouter } = require('../routes/browser-ext');

const CLI = path.resolve(__dirname, '../scripts/tcli.js');
const TOKEN = 'd'.repeat(64);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-browser-'));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
let env;
let ext;
let behaviour = {};
let olderServer = false; // the relay answers like a T-Agent from before the recording filters
const postBodies = []; // every POST /cmd body as the relay parsed it (accept_pending)

const ELEMENTS = [
  { ref: 'e1', tag: 'a', role: 'link', name: 'Docs', href: 'https://shop.test/docs', rect: { x: 0, y: 0, w: 10, h: 10 }, in_viewport: true },
  { ref: 'e2', tag: 'input', role: 'textbox', name: 'Search', type: 'text', value: 'shoes', rect: { x: 0, y: 20, w: 10, h: 10 }, in_viewport: true },
  { ref: 'e3', tag: 'button', role: 'button', name: 'Sign in', disabled: true, rect: { x: 0, y: 900, w: 10, h: 10 }, in_viewport: false },
];

function handler(method, params, cmd) {
  if (behaviour[method]) return behaviour[method](params, cmd);
  switch (method) {
    case 'tabs.list': return { tabs: [{ tab_id: 11, window_id: 1, url: 'https://shop.test/', title: 'Shop', active: true, how: 'group', capturing: true, recording_id: null }, { tab_id: 12, window_id: 1, url: 'https://mail.test/', title: 'Mail', active: false, how: 'handed', capturing: false, recording_id: 'rec_a_b' }] };
    case 'tabs.open': return { tab: { tab_id: 13, url: params.url, title: '' } };
    case 'tabs.navigate': return { tab: { tab_id: params.tab_id || 11, url: params.url || 'https://shop.test/', title: 'Shop' } };
    case 'page.snapshot': return params.mode === 'text' ? { url: 'https://shop.test/', title: 'Shop', text: 'Hello shop', truncated: false } : { url: 'https://shop.test/', title: 'Shop', viewport: { w: 1280, h: 800 }, elements: ELEMENTS, truncated: true };
    case 'input.click': return { clicked: { ref: params.target.ref, tag: 'button', name: 'Sign in' } };
    case 'page.eval': return { value: { n: 2 }, type: 'object', truncated: false };
    case 'page.wait': return { matched: 'selector' };
    case 'page.screenshot': return { data_base64: PNG.toString('base64'), mime: 'image/png', width: 1280, height: 800 };
    case 'net.list': return { requests: [{ req_id: 'r7', at: 1, method: 'GET', url: 'https://api.shop.test/v1/cart?token=abc', type: 'XHR', status: 200, mime: 'application/json', size: 2048, duration_ms: 31, from_cache: false }] };
    case 'net.get': return { req_id: 'r7', method: 'GET', url: 'https://api.shop.test/v1/cart', type: 'XHR', status: 200, request: { headers: { Cookie: params.raw ? 'sid=real' : '<redacted:8>' } }, response: { headers: { 'Content-Type': 'application/json' }, mime: 'application/json', body: '{"items":[1]}', size: 13 }, timing: {} };
    case 'page.fetch': return { status: 201, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', truncated: false };
    case 'record.start': return { recording_id: 'rec_kz9_abcd', tab_id: 11 };
    case 'record.stop': return { recording_id: 'rec_kz9_abcd', items: 1, duration_ms: 4000 };
    default: return {};
  }
}

test.before(async () => {
  const db = memoryDb();
  db.prepare("INSERT INTO tasks (id, user_id) VALUES (21, 'owner')").run();
  const recordings = createBrowserRecordings({ dir: path.join(work, 'recordings') });
  const holder = {};
  const app = express();
  app.use('/api/tcli/browser/recordings', (req, res, next) => {
    if (!olderServer) return next();
    if (/\/requests$/.test(req.path)) return res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli browser has no such route; update tcli or T-Agent' });
    req.url = req.url.split('?')[0];
    req.query = {};
    return next();
  });
  // The route's own parser sees req._body and skips; this copy records the body for the accept_pending check.
  app.use('/api/tcli/browser', (req, res, next) => {
    if (req.method !== 'POST' || req.path !== '/cmd') return next();
    express.json({ limit: '8mb' })(req, res, error => {
      if (error) return next(error);
      postBodies.push(req.body);
      return next();
    });
  });
  app.use('/api/tcli/browser', createBrowserRelayRouter({ bridge: () => holder.bridge, recordings: () => recordings, db, isLocal: () => true, verifyToken: (task, terminal, token) => task === 21 && ['term-b', 'term-c'].includes(terminal) && token === TOKEN }));
  env = await bridgeServer({ app, db, bridgeOptions: { recordings } });
  holder.bridge = env.bridge;
  const { token } = env.bridge.pair({ code: env.bridge.createPairCode().code, name: 'Work Chrome' });
  ext = await fakeExtension(env.wsUrl, token, { handler, features: [...FEATURES, 'open.window', 'record.tabs', 'wait.idle_ignore', 'shot.region'] });
});
test.after(async () => {
  ext.close();
  await env.close();
  fs.rmSync(work, { recursive: true, force: true });
});
test.beforeEach(() => { behaviour = {}; ext.commands.length = 0; postBodies.length = 0; });

const terminalEnv = (overrides = {}) => ({ PATH: process.env.PATH, HOME: work, TA_HOOK_URL: `${env.base}/hooks/terminal-activity?task=21&terminal=term-b`, TA_HOOK_TOKEN: TOKEN, ...overrides });
function run(args, { envVars = terminalEnv(), cwd = work } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, 'browser', ...args], { env: envVars, cwd });
    const out = [];
    const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => resolve({ code, stdout: Buffer.concat(out), out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
  });
}
const last = () => ext.commands.at(-1);

test('help, usage errors and outside a terminal', async () => {
  const help = await run(['help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /snapshot/);
  assert.match(help.out, /<target> is e12/);
  assert.equal((await run([])).code, 1);
  const unknown = await run(['fly']);
  assert.deepEqual([unknown.code, /Unknown command "browser fly"/.test(unknown.err)], [1, true]);
  const badTarget = await run(['click', 'button']);
  assert.equal(badTarget.code, 1);
  assert.match(badTarget.err, /is not a target/);
  assert.equal((await run(['snapshot', '--bogus'])).code, 1);
  assert.equal((await run(['net'])).code, 1);
  assert.equal((await run(['record', 'rm', 'rec_a_b'])).code, 1, 'rm needs --yes');
  const outside = await run(['tabs'], { envVars: { PATH: process.env.PATH } });
  assert.equal(outside.code, 2);
  assert.match(outside.err, /tcli works inside a T-Agent terminal/);
  assert.equal(ext.commands.length, 0, 'nothing reached the browser');
});

test('help topics: listed in the summary, each prints, an unknown one is a usage error, every command, option and error code is described', async () => {
  const { TOPIC_NAMES, MEANINGS } = require('../scripts/tcli-browser-help');
  const { HINTS } = require('../lib/browser-error-hints');
  const { EXTENSION_STATUS } = require('../services/browser-bridge');
  const group = require('../scripts/tcli').GROUPS.browser;
  const summary = (await run(['help'])).out;
  const texts = { summary };
  assert.deepEqual(TOPIC_NAMES, ['tabs', 'actions', 'read', 'network', 'record', 'downloads', 'workflow', 'panel', 'secrets', 'errors', 'site']);
  for (const name of TOPIC_NAMES) {
    assert.match(summary, new RegExp(`^  ${name} +\\S`, 'm'), `${name} is listed in the summary`);
    const topic = await run(['help', name]);
    assert.equal(topic.code, 0, name);
    assert.ok(topic.out.length > 500 && topic.out.startsWith(`tcli browser help ${name}`), name);
    texts[name] = topic.out;
  }
  assert.equal((await run(['help', 'ERRORS'])).code, 0, 'the topic name is not case sensitive');
  for (const bad of [['help', 'nope'], ['help', 'tabs', 'actions']]) {
    const answer = await run(bad);
    assert.equal(answer.code, 1);
    assert.match(answer.err, /Unknown help topic .*the topics are tabs, actions, read, network, record, downloads, workflow, panel, secrets, errors, site/);
  }
  assert.equal((await run(['help', 'tabs', '--json'])).code, 1, 'a second word is not a topic');
  assert.equal((await run(['click', '--help'])).out, summary, '--help after a command prints the summary');
  const all = Object.values(texts).join('\n');

  // Every command and sub-command, and every option, is named in the summary or in a topic.
  const word = name => new RegExp(`(?<![\\w-])${name}(?![\\w-])`);
  for (const name of Object.keys(group.commands)) assert.match(all, word(name), `command ${name}`);
  for (const [name, subs] of [['net', group.net], ['record', group.record], ['download', group.download], ['workflow', group.workflow]]) {
    for (const sub of Object.keys(subs)) assert.match(all, new RegExp(`${name} (?:[a-z]+ \\| )*${sub}(?![\\w-])`), `${name} ${sub}`);
  }
  const named = { method: '-X', header: '-H', data: '-d', output: '-o', gif: 'GIF' }; // options with a short name only, and --gif, which is refused
  const flags = new Set(['tab', 'browser', 'timeout', 'json']);
  for (const spec of [...Object.values(group.commands), ...Object.values(group.net), ...Object.values(group.record), ...Object.values(group.download), ...Object.values(group.workflow)]) {
    for (const flag of [...(spec.values || []), ...(spec.bools || []), ...(spec.multi || [])]) flags.add(flag);
  }
  for (const flag of flags) assert.ok(named[flag] ? all.includes(named[flag]) : all.includes(`--${flag}`), `option --${flag}`);

  // Every error code that has a hint is in the errors topic with its hint; the exit codes follow the HTTP status of the extension's codes.
  for (const [code, hint] of Object.entries(HINTS)) {
    assert.ok(texts.errors.includes(`${code}`) && texts.errors.includes(hint), code);
  }
  for (const [code, [exit]] of Object.entries(MEANINGS)) {
    assert.ok(HINTS[code], `${code} has a hint`);
    const status = EXTENSION_STATUS[code];
    if (status && exit !== null) assert.equal(exit, status === 403 || status === 401 ? 2 : status === 404 ? 3 : status >= 500 ? 4 : 1, code);
  }
  for (const code of ['TAB_HANDED_TO_OTHER', 'SITE_NOT_ALLOWED', 'STOPPED_BY_USER', 'TAB_NOT_SCRIPTABLE']) assert.ok(MEANINGS[code], code);
});

test('status, tabs, open, go, back, close', async () => {
  const status = await run(['status']);
  assert.equal(status.code, 0);
  assert.match(status.out, /^Connected: Work Chrome \(br_[0-9a-f]{12}\) · extension 1\.0\.0 · Chrome/);
  assert.match(status.out, /connected since \d{4}-\d\d-\d\d \d\d:\d\d · paired /);
  assert.doesNotMatch(status.out, /Methods:/);
  const slim = JSON.parse((await run(['status', '--json'])).out);
  assert.equal(slim.connected, true);
  assert.equal(typeof slim.method_count, 'number');
  assert.equal(slim.methods, undefined, 'the method names only with --verbose');
  assert.deepEqual(Object.keys(slim.browsers[0]).sort(), ['active', 'browser', 'browser_id', 'connected_at', 'last_seen_at', 'methods', 'name', 'online', 'paired_at', 'recent_event_count', 'version']);
  assert.equal(slim.browsers[0].name, 'Work Chrome');
  assert.equal(slim.browsers[0].recent_events, undefined);
  const full = JSON.parse((await run(['status', '--json', '--verbose'])).out);
  assert.ok(Array.isArray(full.methods) && full.methods.includes('tabs.list'));
  assert.ok(Array.isArray(full.browsers[0].recent_events));
  assert.equal(slim.method_count, full.methods.length);
  assert.ok((await run(['status', '--json'])).out.length < (await run(['status', '--json', '--verbose'])).out.length);
  assert.match((await run(['status', '--verbose'])).out, /\nMethods: .*tabs\.list/);
  const tabs = await run(['tabs']);
  assert.match(tabs.out, /11\* \[group, net\] Shop  https:\/\/shop\.test\//);
  assert.match(tabs.out, /12  \[handed, rec rec_a_b\] Mail/);
  const json = await run(['tabs', '--json']);
  assert.equal(JSON.parse(json.out).tabs.length, 2);
  assert.match((await run(['open', 'https://shop.test/new', '--active'])).out, /^Opened tab 13: https:\/\/shop\.test\/new/);
  assert.deepEqual(last().params, { url: 'https://shop.test/new', active: true });
  await run(['go', '12', 'https://mail.test/inbox']);
  assert.deepEqual(last().params, { tab_id: 12, url: 'https://mail.test/inbox', wait: 'load' });
  await run(['go', 'https://shop.test/a', '--no-wait', '--tab', '11']);
  assert.deepEqual(last().params, { tab_id: 11, url: 'https://shop.test/a', wait: 'none' });
  await run(['back']);
  assert.deepEqual([last().method, last().params], ['tabs.navigate', { action: 'back', wait: 'load' }]);
  behaviour['tabs.close'] = () => ({ released: true });
  assert.match((await run(['close', '12'])).out, /Released the tab/);
  assert.deepEqual(last().params, { tab_id: 12 });
});

test('snapshot outline and text, click by ref, type, press, eval, wait', async () => {
  const outline = await run(['snapshot']);
  assert.equal(outline.code, 0);
  const lines = outline.out.trim().split('\n');
  assert.equal(lines[0], 'Shop  https://shop.test/');
  assert.equal(lines[1], '3 elements · viewport 1280x800');
  assert.equal(lines[2], 'e1 link "Docs" -> https://shop.test/docs');
  assert.equal(lines[3], 'e2 textbox "Search" type=text value="shoes"');
  assert.equal(lines[4], 'e3 button "Sign in" [disabled] (off screen)');
  assert.match(lines[5], /cut at the size limit/);
  assert.deepEqual(last().params, { mode: 'outline' });
  assert.match((await run(['snapshot', '--text', '--selector', 'main', '--tab', '11'])).out, /Hello shop/);
  assert.deepEqual(last().params, { tab_id: 11, mode: 'text', selector: 'main' });

  assert.equal((await run(['click', 'e3'])).out.trim(), 'Clicked e3 button "Sign in"');
  await run(['click', 'css:#buy > .btn', '--right', '--modifiers', 'Shift,Meta']);
  assert.deepEqual(last().params, { target: { selector: '#buy > .btn' }, button: 'right', modifiers: ['Shift', 'Meta'] });
  await run(['click', 'text:Sign in', '--double']);
  assert.deepEqual(last().params, { target: { text: 'Sign in' }, count: 2 });
  await run(['click', '100,200.5']);
  assert.deepEqual(last().params.target, { x: 100, y: 200.5 });
  assert.match((await run(['type', 'e2', 'red shoes', '--clear', '--submit'])).out, /Typed 9 characters into e2 and submitted/);
  assert.deepEqual(last().params, { target: { ref: 'e2' }, text: 'red shoes', clear: true, submit: true });
  assert.equal((await run(['press', 'Enter'])).out.trim(), 'Pressed Enter');
  const evaled = await run(['eval', 'document.title']);
  assert.deepEqual(JSON.parse(evaled.out), { n: 2 });
  fs.writeFileSync(path.join(work, 'snippet.js'), 'return 1 + 1;');
  await run(['eval', '--file', 'snippet.js', '--no-await']);
  assert.deepEqual(last().params, { expression: 'return 1 + 1;', await_promise: false });
  assert.equal((await run(['wait', '--selector', '#done', '--timeout', '5000'])).out.trim(), 'Matched: selector');
  assert.deepEqual(last().params, { selector: '#done', timeout_ms: 5000 });
  assert.equal((await run(['wait'])).code, 1);
});

test('eval --arg calls the script as a function with the parsed JSON, and checks both before anything is sent', async () => {
  const vm = require('node:vm');
  fs.writeFileSync(path.join(work, 'fn.js'), '// doubles the items\n(arg) => arg.items.map(x => x * 2);\n');
  let r = await run(['eval', '--file', 'fn.js', '--arg', '{"items":[1,2,3]}']);
  assert.equal(r.code, 0, r.err);
  const { expression } = last().params;
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInNewContext(expression))), [2, 4, 6], 'the page runs the expression: the function gets the parsed JSON');
  assert.equal(last().params.await_promise, undefined);
  // An inline function, a function with a name, an async one, a quote and a line break in the JSON.
  r = await run(['eval', '(a) => a.t', '--arg', '{"t":"it\'s\\nok\\u2028"}']);
  assert.equal(r.code, 0, r.err);
  assert.equal(vm.runInNewContext(last().params.expression), 'it\'s\nok\u2028');
  fs.writeFileSync(path.join(work, 'fn2.js'), 'async function named(a) { return a === null ? "null" : a; }');
  await run(['eval', '--file', 'fn2.js', '--arg', 'null']);
  assert.equal(await vm.runInNewContext(last().params.expression), 'null');
  // Without --arg a file is a plain script, unchanged.
  fs.writeFileSync(path.join(work, 'plain.js'), 'const x = 2;\nx * 3');
  await run(['eval', '--file', 'plain.js']);
  assert.equal(last().params.expression, 'const x = 2;\nx * 3');
  // A script that is no function is told so by the page (here: the expression itself).
  await run(['eval', '42', '--arg', '1']);
  assert.throws(() => vm.runInNewContext(last().params.expression), /must be a function/);
  // Bad JSON and a script that cannot be a function expression fail at once, nothing sent.
  const count = ext.commands.length;
  for (const [args, message] of [[['eval', '(a) => a', '--arg', '{bad'], /--arg is not valid JSON/], [['eval', '--file', 'plain.js', '--arg', '1'], /must be a function expression/], [['eval', '(a) =>', '--arg', '1'], /must be a function expression/]]) {
    r = await run(args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.err, message);
  }
  assert.equal(ext.commands.length, count, 'no command was sent');
});

test('wait --idle-ignore and --idle-long (1.5.0) are sent with --idle only, checked before anything is sent', async () => {
  let r = await run(['wait', '--idle', '1000', '--idle-ignore', 'poll|analytics', '--idle-long', '3000', '--timeout', '9000']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(last().params, { network_idle_ms: 1000, idle_ignore: 'poll|analytics', idle_long_ms: 3000, timeout_ms: 9000 });
  await run(['wait', '--idle', '1000', '--idle-long', '0']);
  assert.equal(last().params.idle_long_ms, 0);
  behaviour['page.wait'] = () => ({ matched: 'network_idle', left_out: { long: 1, ignored: 2 } });
  r = await run(['wait', '--idle', '500']);
  assert.match(r.out.trim(), /^Matched: network_idle \(left out: 1 long-lived, 2 event stream, WebSocket or ignored\)$/);
  delete behaviour['page.wait'];
  const count = ext.commands.length;
  for (const args of [['wait', '--text', 'x', '--idle-ignore', 'a'], ['wait', '--idle', '500', '--idle-ignore', '('], ['wait', '--idle', '500', '--idle-ignore', ''], ['wait', '--text', 'x', '--idle-long', '5'], ['wait', '--idle', '500', '--idle-long', '-1']]) {
    assert.equal((await run(args)).code, 1, args.join(' '));
  }
  assert.equal(ext.commands.length, count, 'no command was sent');
});

test('shot writes the file (and -o - writes the bytes to stdout); console', async () => {
  const shot = await run(['shot', '-o', 'page.png']);
  assert.equal(shot.code, 0);
  assert.match(shot.out, /Saved .*page\.png \(1280x800, 7 B\)/);
  assert.deepEqual(fs.readFileSync(path.join(work, 'page.png')), PNG);
  assert.equal((await run(['shot', '-o', 'page.png'])).code, 1, 'no overwrite without --force');
  const json = JSON.parse((await run(['shot', '-o', 'page.png', '--force', '--json', '--full'])).out);
  assert.equal(json.data_base64, undefined, 'the image is in the file, not in the JSON');
  assert.equal(json.size, PNG.length);
  assert.deepEqual(last().params, { full_page: true });
  assert.deepEqual((await run(['shot', '-o', '-'])).stdout, PNG);
  behaviour['page.console'] = () => ({ entries: [{ at: Date.parse('2026-11-12T08:00:01.250Z'), level: 'error', text: 'Uncaught TypeError: x' }] });
  assert.equal((await run(['console'])).out.trim(), '08:00:01.250 error Uncaught TypeError: x');
});

test('net list / get (raw warns), fetch with -X -H -d, errors with exit codes', async () => {
  const list = await run(['net', 'list', '--type', 'XHR,Fetch', '--filter', '/v1/']);
  assert.match(list.out, /^r7\s+GET\s+200 XHR\s+2\.0 KB\s+31ms {2}https:\/\/api\.shop\.test\/v1\/cart\?token=<redacted:3>/, 'redacted again by the server');
  assert.deepEqual(last().params, { url_includes: '/v1/', types: ['XHR', 'Fetch'] });
  const get = await run(['net', 'get', 'r7']);
  assert.match(get.out, /Cookie: <redacted:8>/);
  assert.match(get.out, /Response body:\n\{"items":\[1\]\}/);
  const raw = await run(['net', 'get', 'r7', '--raw', '--body-out', 'body.json']);
  assert.match(raw.err, /--raw shows real cookies/);
  assert.match(raw.out, /Cookie: sid=real/);
  assert.equal(fs.readFileSync(path.join(work, 'body.json'), 'utf8'), '{"items":[1]}');
  await run(['net', 'start', '--filter', 'api', '--no-bodies']);
  assert.deepEqual(last().params, { bodies: false, filter: { url_includes: 'api' } });
  const fetched = await run(['fetch', '/api/cart', '-X', 'put', '-H', 'X-Thing: 1', '-H', 'Accept: application/json', '-d', '{"a":1}']);
  assert.match(fetched.out, /^Status 201/);
  assert.deepEqual(last().params, { url: '/api/cart', method: 'PUT', headers: { 'X-Thing': '1', Accept: 'application/json' }, body: '{"a":1}' });
  await run(['fetch', '/api/x', '-d', 'q=1']);
  assert.equal(last().params.method, 'POST', '-d alone means POST');

  behaviour['input.click'] = () => { throw Object.assign(new Error('Tab 9 is not a T-Agent tab'), { code: 'TAB_NOT_ALLOWED' }); };
  const refused = await run(['click', 'e1', '--tab', '9']);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /Tab 9 is not a T-Agent tab \(TAB_NOT_ALLOWED\)/);
  const refusedJson = await run(['click', 'e1', '--json']);
  assert.equal(JSON.parse(refusedJson.err).error, 'TAB_NOT_ALLOWED');
  behaviour['page.query'] = () => { throw Object.assign(new Error('Stale ref'), { code: 'REF_NOT_FOUND' }); };
  assert.equal((await run(['query', 'button'])).code, 3);
});

test('open --record and the record filters: params, checks, output, the filters in record show', async () => {
  const help = await run(['help', 'record']);
  assert.match(help.out, /--record/);
  assert.match(help.out, /--types T/);
  assert.match(help.out, /--max-body N/);
  behaviour['tabs.open'] = params => ({ tab: { tab_id: 14, url: params.url, title: '' }, ...(params.record ? { recording_id: 'rec_kzo_abcd' } : {}) });
  const opened = await run(['open', 'https://shop.test/new', '--record', '--types', 'xhr,FETCH', '--max-body', '1000']);
  assert.equal(opened.code, 0, opened.err);
  assert.match(opened.out, /^Opened tab 14: https:\/\/shop\.test\/new\nOpened a new window in front for the recording: .*\nRecording rec_kzo_abcd from the first load/);
  assert.deepEqual(last().params, { url: 'https://shop.test/new', record: { types: ['XHR', 'Fetch'], max_body_bytes: 1000 }, window: 'front' });
  await run(['open', 'https://shop.test/plain', '--record']);
  assert.deepEqual(last().params, { url: 'https://shop.test/plain', record: {}, window: 'front' });
  const count = ext.commands.length;
  const without = await run(['open', 'https://shop.test/new', '--types', 'XHR']);
  assert.equal(without.code, 1);
  assert.match(without.err, /need --record/);

  behaviour['record.start'] = () => ({ recording_id: 'rec_kzf_abcd', tab_id: 11, url: 'https://shop.test/', options: { network: true, dom: true, bodies: true, types: ['document', 'xhr'], drop_other_types: true, max_body_bytes: 0 } });
  assert.equal((await run(['record', 'start', '--types', 'Document,xhr', '--drop-other-types', '--max-body', '0'])).code, 0);
  assert.deepEqual(last().params, { types: ['Document', 'XHR'], drop_other_types: true, max_body_bytes: 0 });
  await run(['record', 'start', '--type', 'XHR']);
  assert.deepEqual(last().params, { types: ['XHR'] }, '--type is the same as --types');
  const bogus = await run(['record', 'start', '--types', 'XHR,bogus']);
  assert.equal(bogus.code, 1);
  assert.match(bogus.err, /"bogus" is not a resource type/);
  assert.equal((await run(['record', 'start', '--drop-other-types'])).code, 1);
  assert.equal((await run(['record', 'start', '--max-body', '-5'])).code, 1);
  assert.equal(ext.commands.length, count + 2, 'refused options never reach the browser');
  assert.match((await run(['record', 'show', 'rec_kzf_abcd'])).out, /filters {3}only document,xhr · bodies cut at /);
});

test('open --record says when the page recorder was not confirmed', async () => {
  behaviour['tabs.open'] = params => ({ tab: { tab_id: 16, url: params.url, title: '' }, recording_id: 'rec_kzx_abcd', recorder: { ready: false, reason: 'not confirmed within 3000 ms' }, window: { window_id: 8, focused: true, own: true } });
  const slow = await run(['open', 'https://shop.test/slow', '--record']);
  assert.equal(slow.code, 0, slow.err);
  assert.match(slow.out, /Recording rec_kzx_abcd from the first load[^\n]*\nThe page recorder was not confirmed in the page yet: tell the person to wait a moment/);
  behaviour['tabs.open'] = params => ({ tab: { tab_id: 16, url: params.url, title: '' }, recording_id: 'rec_kzy_abcd', recorder: { ready: true, ready_state: 'loading' } });
  assert.doesNotMatch((await run(['open', 'https://shop.test/fast', '--record'])).out, /not confirmed/);
});

test('open --record opens its own window, in front or with --background behind', async () => {
  assert.match((await run(['help', 'record'])).out, /--background/);
  behaviour['tabs.open'] = params => ({ tab: { tab_id: 15, url: params.url, title: '' }, ...(params.record ? { recording_id: 'rec_kzw_abcd' } : {}), ...(params.window ? { window: { window_id: 7, focused: params.window === 'front', own: true } } : {}) });
  const front = await run(['open', 'https://shop.test/act', '--record']);
  assert.equal(front.code, 0, front.err);
  assert.deepEqual(last().params, { url: 'https://shop.test/act', record: {}, window: 'front' });
  assert.equal(front.out, 'Opened tab 15: https://shop.test/act\nOpened a new window in front for the recording: the person can use the page while it records.\nRecording rec_kzw_abcd from the first load. Use the page, then: tcli browser record stop\n');
  const back = await run(['open', 'https://shop.test/drive', '--record', '--background', '--types', 'XHR']);
  assert.equal(back.code, 0, back.err);
  assert.deepEqual(last().params, { url: 'https://shop.test/drive', record: { types: ['XHR'] }, window: 'back' });
  assert.match(back.out, /^Opened tab 15: .*\nOpened its own window in the background for the recording\.\nRecording rec_kzw_abcd/);
  const json = JSON.parse((await run(['open', 'https://shop.test/drive', '--record', '--background', '--json'])).out);
  assert.deepEqual(json.window, { window_id: 7, focused: false, own: true }, 'the JSON answer passes through');
  await run(['open', 'https://shop.test/plain']);
  assert.deepEqual(last().params, { url: 'https://shop.test/plain' }, 'a plain open sends no window');
  const count = ext.commands.length;
  const refused = await run(['open', 'https://shop.test/plain', '--background']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /--background needs --record/);
  assert.equal(ext.commands.length, count, 'the usage error never reaches the browser');
});

test('a recording of several tabs: record show lists them, --tab filters items and requests, the tab column', async () => {
  ext.event('record.items', { recording_id: 'rec_mt_abcd', items: [
    { seq: 1, at: 1000, kind: 'nav', tab: 11, tab_id: 11, url: 'https://shop.test/' },
    { seq: 2, at: 1001, kind: 'request', tab: 11, tab_id: 11, req_id: 'r1', method: 'GET', url: 'https://shop.test/api/a', type: 'XHR', status: 0 },
    { seq: 3, at: 1002, kind: 'tab', action: 'opened', tab: 16, tab_id: 16, opener: 11, url: 'https://pay.test/' },
    { seq: 4, at: 1003, kind: 'request', tab: 16, tab_id: 16, req_id: 'r9', method: 'POST', url: 'https://pay.test/api/pay', type: 'Fetch', status: 0 },
    { seq: 5, at: 1010, kind: 'response', tab: 16, tab_id: 16, req_id: 'r9', method: 'POST', url: 'https://pay.test/api/pay', type: 'Fetch', status: 200, response: {} },
  ] });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.match((await run(['record', 'show', 'rec_mt_abcd'])).out, /tabs {6}11 \(2 items\), 16 \(3 items\)/);
  const seqs = text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).seq);
  const reads = async () => ({
    tab: seqs((await run(['record', 'items', 'rec_mt_abcd', '--tab', '16'])).out),
    tabKind: seqs((await run(['record', 'items', 'rec_mt_abcd', '--tab', '16', '--kind', 'request'])).out),
    requests: (await run(['record', 'requests', 'rec_mt_abcd', '--tab', '11', '--json'])).out.trim().split('\n').map(line => JSON.parse(line).req_id),
    human: (await run(['record', 'requests', 'rec_mt_abcd'])).out.trim().split('\n'),
    one: (await run(['record', 'requests', 'rec_mt_abcd', '--tab', '16'])).out.trim().split('\n'),
  });
  const now = await reads();
  assert.deepEqual([now.tab, now.tabKind, now.requests], [[3, 4, 5], [4], ['r1']]);
  assert.match(now.human[0], /^tab 11 +r1 +GET/);
  assert.match(now.human[1], /^tab 16 +r9 +POST +200/);
  assert.match(now.one[0], /^r9 +POST/, 'one tab: no tab column');
  olderServer = true;
  try { assert.deepEqual(await reads(), now, 'the same against a T-Agent before --tab'); } finally { olderServer = false; }
  assert.equal((await run(['record', 'items', 'rec_mt_abcd', '--tab', 'x'])).code, 1);
});

test('record start / stop / list / show / items / rm', async () => {
  assert.match((await run(['record', 'start', '--no-dom'])).out, /^Recording rec_kz9_abcd/);
  assert.deepEqual(last().params, { dom: false });
  ext.event('record.items', { recording_id: 'rec_kz9_abcd', items: [{ seq: 1, at: 1, kind: 'click', tab_id: 11, url: 'https://shop.test/', target: { tag: 'button', name: 'Buy' } }] });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.match((await run(['record', 'stop'])).out, /^Stopped rec_kz9_abcd: 1 items in 4 s/);
  const listed = await run(['record', 'list']);
  assert.match(listed.out, /^rec_kz9_abcd .* stopped\s+1 items/);
  const shown = await run(['record', 'show', 'rec_kz9_abcd']);
  assert.match(shown.out, /items {5}1/);
  assert.match(shown.out, /task {6}21 \(terminal term-b\)/, 'tagged with the terminal that started it');
  assert.match(shown.out, /kinds {5}click 1/);
  const items = await run(['record', 'items', 'rec_kz9_abcd']);
  assert.equal(JSON.parse(items.out.trim()).target.name, 'Buy');
  const saved = await run(['record', 'items', 'rec_kz9_abcd', '-o', 'rec.jsonl']);
  assert.match(saved.out, /^Saved .*rec\.jsonl/);
  assert.equal(fs.readFileSync(path.join(work, 'rec.jsonl'), 'utf8'), items.out);
  assert.equal((await run(['record', 'show', 'rec_none_0000'])).code, 3);
  assert.match((await run(['record', 'rm', 'rec_kz9_abcd', '--yes'])).out, /^Removed rec_kz9_abcd/);
  assert.equal((await run(['record', 'items', 'rec_kz9_abcd'])).code, 3);
});

test('record items filters and record requests, the same against an older T-Agent', async () => {
  ext.event('record.items', { recording_id: 'rec_rd_abcd', items: [
    { seq: 1, at: 1000, kind: 'nav', tab_id: 11, url: 'https://shop.test/' },
    { seq: 2, at: 1001, kind: 'request', tab_id: 11, req_id: 'r1', method: 'POST', url: 'https://shop.test/api/cart', type: 'Fetch', status: 0 },
    { seq: 3, at: 1002, kind: 'request', tab_id: 11, req_id: 'r2', method: 'GET', url: 'https://cdn.shop.test/app.js', type: 'Script', status: 0 },
    { seq: 4, at: 1003, kind: 'click', tab_id: 11, url: 'https://shop.test/', source: 'agent', target: { tag: 'button', name: 'Buy' } },
    { seq: 5, at: 1031, kind: 'response', tab_id: 11, req_id: 'r1', method: 'POST', url: 'https://shop.test/api/cart', type: 'Fetch', status: 201,
      request: { headers: { 'Content-Type': 'application/json' }, post_data: '{"sku":7}' }, response: { headers: { 'content-type': 'application/json' }, mime: 'application/json', size: 11, body: '{"ok":true}' }, timing: { started_at: 1001, finished_at: 1031 } },
    { seq: 6, at: 1040, kind: 'response', tab_id: 11, req_id: 'r2', url: 'https://cdn.shop.test/app.js', type: 'Script', status: 200, response: { body: 'code()' } },
    { seq: 7, at: 1050, kind: 'request', tab_id: 11, req_id: 'r3', method: 'GET', url: 'https://shop.test/api/stock', type: 'XHR', status: 0 },
    { seq: 8, at: 1060, kind: 'response', tab_id: 11, req_id: 'r4', method: 'GET', url: 'https://shop.test/api/me', type: 'XHR', status: 403, response: {} },
  ] });
  await new Promise(resolve => setTimeout(resolve, 50));
  const seqs = text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).seq);
  const reads = async () => ({
    net: seqs((await run(['record', 'items', 'rec_rd_abcd', '--kind', 'net', '--type', 'fetch'])).out),
    agent: seqs((await run(['record', 'items', 'rec_rd_abcd', '--source', 'agent'])).out),
    errors: seqs((await run(['record', 'items', 'rec_rd_abcd', '--url', '/\\/api\\//', '--status', '4xx,201'])).out),
    page: seqs((await run(['record', 'items', 'rec_rd_abcd', '--kind', 'request,response', '--offset', '1', '--limit', '2'])).out),
    requests: (await run(['record', 'requests', 'rec_rd_abcd', '--json'])).out,
    human: (await run(['record', 'requests', 'rec_rd_abcd'])).out,
  });
  const now = await reads();
  assert.deepEqual([now.net, now.agent, now.errors, now.page], [[2, 5], [4], [5, 8], [3, 5]]);
  const entries = now.requests.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(entries.map(entry => [entry.req_id, entry.status, entry.missing || '']), [['r1', 201, ''], ['r3', null, 'response'], ['r4', 403, 'request']]);
  assert.deepEqual([entries[0].request.post_data, entries[0].response.body, entries[0].duration_ms], ['{"sku":7}', '{"ok":true}', 30]);
  const human = now.human.trim().split('\n');
  assert.match(human[0], /^r1\s+POST\s+201 Fetch\s+11 B\s+30ms body 9 B {2}https:\/\/shop\.test\/api\/cart$/);
  assert.match(human[1], /^r3\s+GET\s+\.\.\. XHR .*\(no response\) {2}https:\/\/shop\.test\/api\/stock$/);
  assert.match(human[2], /^r4 .* 403 .*\(request not recorded\)/);
  assert.equal(human[3], '(1 static files left out: --all keeps them)');
  assert.match(human[4], /--json or -o file\.jsonl/);

  olderServer = true;
  try { assert.deepEqual(await reads(), now, 'tcli filters and merges itself when T-Agent cannot'); } finally { olderServer = false; }

  const all = (await run(['record', 'requests', 'rec_rd_abcd', '--all', '--json'])).out.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(all.map(entry => entry.req_id), ['r1', 'r2', 'r3', 'r4']);
  const scripts = (await run(['record', 'requests', 'rec_rd_abcd', '--type', 'script'])).out;
  assert.match(scripts, /^r2 .*app\.js\n/);
  assert.doesNotMatch(scripts, /left out/);
  const saved = await run(['record', 'requests', 'rec_rd_abcd', '--status', '2xx', '-o', 'req.jsonl']);
  assert.match(saved.out, /^Saved .*req\.jsonl \(1 requests, /);
  assert.equal(JSON.parse(fs.readFileSync(path.join(work, 'req.jsonl'), 'utf8')).req_id, 'r1');
  assert.equal((await run(['record', 'requests', 'rec_rd_abcd', '-o', 'req.jsonl'])).code, 1, 'no overwrite without --force');
  const filteredFile = await run(['record', 'items', 'rec_rd_abcd', '--kind', 'click', '-o', 'clicks.jsonl', '--json']);
  assert.equal(path.basename(JSON.parse(filteredFile.out).file), 'clicks.jsonl');
  assert.deepEqual(seqs(fs.readFileSync(path.join(work, 'clicks.jsonl'), 'utf8')), [4]);
  assert.match((await run(['record', 'requests', 'rec_rd_abcd', '--url', 'nothing-here'])).out, /^No requests match/);
  const bad = await run(['record', 'items', 'rec_rd_abcd', '--status', '6xx']);
  assert.deepEqual([bad.code, /--status takes codes like 200, 4xx/.test(bad.err)], [1, true]);
  assert.equal((await run(['record', 'items', 'rec_rd_abcd', '--source', 'robot'])).code, 1);
  assert.equal((await run(['record', 'requests', 'rec_none_0000'])).code, 3);
  assert.match((await run(['help', 'record'])).out, /record requests <id>/);
});

test('open --keep, dialogs on stderr, the help on focus and closing, an older extension in status', async () => {
  const help = await run(['help', 'tabs']);
  assert.match(help.out, /--keep +keep it open after your/);
  assert.match(help.out, /T-Agent's own window/);
  assert.match(help.out, /close by themselves 2 minutes after/);
  assert.match((await run(['help', 'read'])).out, /the tab need\s+not be active/);
  const kept = await run(['open', 'https://shop.test/keep', '--keep']);
  assert.equal(kept.code, 0);
  assert.deepEqual(last().params, { url: 'https://shop.test/keep', keep: true });
  assert.match(kept.out, /^Opened tab 13: https:\/\/shop\.test\/keep\nIt stays open after your turn: tell the person/);
  assert.deepEqual(ext.commands.filter(cmd => cmd.method === 'tabs.open').length, 1);
  behaviour['input.click'] = () => ({ clicked: { ref: 'e1', tag: 'button', name: 'Delete' }, dialogs: [{ at: 1, type: 'confirm', message: 'Delete\nall?', url: 'https://shop.test/', handled: 'dismissed' }] });
  const click = await run(['click', 'e1']);
  assert.equal(click.code, 0);
  assert.equal(click.out, 'Clicked e1 button "Delete"\n');
  assert.equal(click.err, 'dialog: confirm "Delete all?" (dismissed)\n');
  assert.equal(JSON.parse((await run(['click', 'e1', '--json'])).out).dialogs[0].type, 'confirm');
  behaviour['tabs.list'] = () => ({ tabs: [{ tab_id: 13, url: 'https://shop.test/keep', title: 'Keep', active: false, how: 'group', keep: true }] });
  assert.match((await run(['tabs'])).out, /13  \[group, keep\] Keep/);
  const status = await run(['status']);
  assert.match(status.out, new RegExp(`T-Agent has extension ${require('../extensions/chrome/manifest.json').version.replace(/\./g, '\\.')}: .*reload it once in chrome://extensions if it stays at 1\\.0\\.0`));
});

// ── Tab ownership (extension 1.0.9, "Tab ownership" in docs/design/browser-extension.md) ──

// A second browser (the newest connection is the one commands go to) that answers like extension 1.0.9: the result envelope's `tab`, so the
// bridge's tab care knows which tab each command used. `guess` is the tab it picks itself when a command names none.
async function envelopeBrowser(guess = 99) {
  const { token, browser_id: browserId } = env.bridge.pair({ code: env.bridge.createPairCode().code, name: 'Second Chrome' });
  const second = await fakeExtension(env.wsUrl, token, { features: [...FEATURES, 'close.auto', 'tab.replaced'], version: '1.0.9' });
  second.ws.removeAllListeners('message');
  second.ws.on('message', data => {
    const message = JSON.parse(data.toString());
    if (message.type !== 'cmd') return;
    second.commands.push(message);
    const id = message.params.tab_id ?? guess;
    const tab = { tab_id: id, how: 'group', url: `https://t${id}.test/` };
    if (behaviour[message.method]) {
      try { return second.send({ type: 'result', id: message.id, ok: true, result: behaviour[message.method](message.params) }); } catch (error) { return second.send({ type: 'result', id: message.id, ok: false, error: { code: error.code, message: error.message }, tab }); }
    }
    if (message.method === 'tabs.list') return second.send({ type: 'result', id: message.id, ok: true, result: { tabs: [] } });
    return second.send({ type: 'result', id: message.id, ok: true, result: message.method === 'page.eval' ? { value: 1, type: 'number', truncated: false } : {}, tab });
  });
  return { second, browserId };
}

test('Using tab: one line on stderr when a command without --tab went to another tab than the terminal\'s last one, never on stdout or with --json or --tab', async () => {
  const { second, browserId } = await envelopeBrowser(99);
  try {
    // The terminal has no tab yet: the extension picks one, and the line says which.
    const first = await run(['eval', '1']);
    assert.equal(first.code, 0);
    assert.equal(first.err, 'Using tab 99 · https://t99.test/\n');
    assert.ok(!/Using tab/.test(first.out), 'stdout is untouched');
    assert.equal(second.commands.at(-1).params.tab_id, undefined);
    // The next command names that tab itself (the bridge fills it in): the same tab, nothing printed.
    const again = await run(['eval', '1']);
    assert.equal(again.err, '');
    assert.equal(second.commands.at(-1).params.tab_id, 99);
    // An explicit --tab: nothing printed.
    const explicit = await run(['eval', '1', '--tab', '71']);
    assert.equal(explicit.err, '');
    assert.equal(second.commands.at(-1).params.tab_id, 71);
    // The tab the terminal used last is gone: the next command without --tab is a switch again, and --json stays valid JSON without the field.
    second.event('tab.closed', { tab_id: 71 });
    await new Promise(resolve => setTimeout(resolve, 100));
    const json = await run(['eval', '1', '--json']);
    assert.equal(json.err, 'Using tab 99 · https://t99.test/\n');
    const answer = JSON.parse(json.out);
    assert.deepEqual(Object.keys(answer).sort(), ['truncated', 'type', 'value']);
    assert.equal(answer.used_tab, undefined);
    const plain = await run(['eval', '1', '--json', '--tab', '99']);
    assert.equal(plain.err, '');
    assert.deepEqual(JSON.parse(plain.out), answer);
  } finally {
    second.close();
    env.bridge.remove(browserId);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
});

test('tabs: the tabs a person may have moved out of T-Agent\'s control are listed after the tabs, in --json too', async () => {
  behaviour['tabs.list'] = () => ({
    tabs: [{ tab_id: 11, window_id: 1, url: 'https://shop.test/', title: 'Shop', active: true, how: 'group' }],
    unmanaged: [{ tab_id: 41, url: 'https://a.test/x', title: 'A', window_id: 2 }, { tab_id: 42, url: 'https://b.test/', title: 'B', window_id: 2 }],
  });
  const text = (await run(['tabs'])).out.trim().split('\n');
  assert.match(text[1], /^ +11\* \[group\] Shop/);
  assert.equal(text[2], '2 more tabs in a T-Agent group are not under T-Agent\'s control (the person may have moved them): 41 https://a.test/x, 42 https://b.test/');
  const json = JSON.parse((await run(['tabs', '--json'])).out);
  assert.deepEqual(json.unmanaged.map(tab => tab.tab_id), [41, 42]);
  behaviour['tabs.list'] = () => ({ tabs: [], unmanaged: [{ tab_id: 43, url: 'https://c.test/', title: '', window_id: 2 }] });
  const one = (await run(['tabs'])).out.trim().split('\n');
  assert.match(one[0], /^No tabs T-Agent may use/);
  assert.equal(one[1], '1 more tab in a T-Agent group is not under T-Agent\'s control (the person may have moved it): 43 https://c.test/');
  behaviour['tabs.list'] = () => ({ tabs: [{ tab_id: 11, url: 'https://shop.test/', title: 'Shop', active: true, how: 'group' }], unmanaged: [] });
  assert.doesNotMatch((await run(['tabs'])).out, /not under T-Agent's control/);
});

test('tab.used keeps its reason: status --verbose prints how, host and the time since the last command, --json has the fields', async () => {
  ext.event('tab.used', { tab_id: 861457501, how: 'activated', host: 'passwords.google.com', since_command_ms: 2300 });
  ext.event('tab.used', { tab_id: 861457502, how: 'input', host: 'a.test', since_command_ms: null });
  ext.event('tab.touched', { tab_id: 861457503, how: 'activated' });
  ext.event('tab.used', { tab_id: 861457504 }); // an older extension: no reason
  const { waitFor } = require('./helpers/fake-browser-ext');
  await waitFor(() => env.bridge.status().browsers[0].recent_events.some(event => event.tab_id === 861457504));
  const text = (await run(['status', '--verbose'])).out;
  assert.match(text, /\n {2}\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)? tab\.used tab 861457501 how=activated host=passwords\.google\.com since_command=2300ms\n/);
  assert.match(text, / tab\.used tab 861457502 how=input host=a\.test since_command=none\n/);
  assert.match(text, / tab\.touched tab 861457503 how=activated\n/);
  assert.match(text, / tab\.used tab 861457504\n/);
  const json = JSON.parse((await run(['status', '--json', '--verbose'])).out);
  const used = json.browsers[0].recent_events.find(event => event.tab_id === 861457501);
  assert.deepEqual([used.event, used.how, used.host, used.since_command_ms], ['tab.used', 'activated', 'passwords.google.com', 2300]);
});

test('tab.used with how take-control: status --verbose prints it, and a bridge that does not know a how drops it', async () => {
  ext.event('tab.used', { tab_id: 861457601, how: 'take-control', host: 'shop.test', since_command_ms: 900 });
  ext.event('tab.used', { tab_id: 861457602, how: 'something-new', host: 'shop.test', since_command_ms: 1 });
  const { waitFor } = require('./helpers/fake-browser-ext');
  await waitFor(() => env.bridge.status().browsers[0].recent_events.some(event => event.tab_id === 861457602));
  const text = (await run(['status', '--verbose'])).out;
  assert.match(text, / tab\.used tab 861457601 how=take-control host=shop\.test since_command=900ms\n/);
  assert.match(text, / tab\.used tab 861457602 host=shop\.test since_command=1ms\n/, 'an unknown how is not passed on');
});

test('status says when the extension has no tab cover (before 1.6.0) and nothing when it has one', async () => {
  const { token } = env.bridge.pair({ code: env.bridge.createPairCode().code, name: 'Cover Chrome' });
  const withCover = await fakeExtension(env.wsUrl, token, { features: [...FEATURES, 'close.auto', 'tab.released', 'tab.cover'], version: '1.6.0' });
  try {
    const text = (await run(['status'])).out;
    assert.match(text, /^Connected: Cover Chrome .* extension 1\.6\.0/);
    assert.doesNotMatch(text, /no tab cover/);
  } finally { withCover.close(); }
  const { waitFor } = require('./helpers/fake-browser-ext');
  await waitFor(() => env.bridge.status().browsers.find(browser => browser.active)?.name === 'Work Chrome');
  const old = (await run(['status'])).out;
  assert.match(old, /^Connected: Work Chrome/);
  assert.match(old, /This extension has no tab cover \(it needs extension 1\.6\.0 or newer\): a tab the person uses is still let go of \(TAB_RELEASED\)\. Reload the extension in chrome:\/\/extensions/);
});

test('tabs: the tabs T-Agent let go of because the person took control of them or used them are listed after the tabs, in --json too; nothing is printed when there are none', async () => {
  behaviour['tabs.list'] = () => ({
    tabs: [{ tab_id: 11, window_id: 1, url: 'https://shop.test/', title: 'Shop', active: true, how: 'group' }],
    released: [{ tab_id: 861457501, url_host: 'passwords.google.com', how: 'take-control', ago_s: 41 }, { tab_id: 861457502, url_host: null, how: 'input', ago_s: 3 }],
    unmanaged: [],
  });
  const lines = (await run(['tabs'])).out.trim().split('\n');
  assert.equal(lines.at(-1), '2 tabs were released because the person took control of them or used them: 861457501 passwords.google.com (take-control, 41s ago), 861457502 - (input, 3s ago)');
  const json = JSON.parse((await run(['tabs', '--json'])).out);
  assert.deepEqual(json.released.map(tab => tab.tab_id), [861457501, 861457502]);
  behaviour['tabs.list'] = () => ({ tabs: [], released: [{ tab_id: 7, url_host: 'a.test', how: 'ungrouped', ago_s: 0 }] });
  const one = (await run(['tabs'])).out.trim().split('\n');
  assert.match(one[0], /^No tabs T-Agent may use/);
  assert.equal(one[1], '1 tab was released because the person took control of it or used it: 7 a.test (ungrouped, 0s ago)');
  behaviour['tabs.list'] = () => ({ tabs: [{ tab_id: 11, url: 'https://shop.test/', title: 'Shop', active: true, how: 'group' }], released: [] });
  assert.doesNotMatch((await run(['tabs'])).out, /released/);
  behaviour['tabs.list'] = () => ({ tabs: [{ tab_id: 11, url: 'https://shop.test/', title: 'Shop', active: true, how: 'group' }] });
  assert.doesNotMatch((await run(['tabs'])).out, /released/, 'an older extension has no released list');
});

test('TAB_RELEASED: exit code 1, the message with how and seconds, a hint that does not say the tab is gone, in --json too', async () => {
  const message = 'The person took control of this tab, so T-Agent let go of it';
  behaviour['page.snapshot'] = () => { throw Object.assign(new Error(message), { code: 'TAB_RELEASED' }); };
  const failed = await run(['snapshot', '--tab', '861457501']);
  assert.equal(failed.code, 1);
  assert.ok(failed.err.includes(`${message} (TAB_RELEASED)`));
  assert.match(failed.err, /hint: Open a new tab with tcli browser open <url>, or ask the person to hand the tab over with the extension button\./);
  assert.doesNotMatch(failed.err, /reclaim|is gone/);
  const asJson = JSON.parse((await run(['snapshot', '--tab', '861457501', '--json'])).err);
  assert.equal(asJson.error, 'TAB_RELEASED');
  assert.equal(asJson.hint, 'Open a new tab with tcli browser open <url>, or ask the person to hand the tab over with the extension button.');
});

test('TAB_AMBIGUOUS and TAB_NOT_CLOSED: usage-class exit code, a hint, and "Closed the tab" only for a verified close', async () => {
  const fail = (code, message) => () => { throw Object.assign(new Error(message), { code }); };
  behaviour['page.snapshot'] = fail('TAB_AMBIGUOUS', 'Several T-Agent tabs are open. Pass --tab (see tcli browser tabs)');
  const ambiguous = await run(['snapshot']);
  assert.equal(ambiguous.code, 1);
  assert.match(ambiguous.err, /Several T-Agent tabs are open\. Pass --tab \(see tcli browser tabs\) \(TAB_AMBIGUOUS\)/);
  assert.match(ambiguous.err, /hint: Several T-Agent tabs are open and no tab was named: .*--tab/);
  const asJson = await run(['snapshot', '--json']);
  assert.equal(asJson.code, 1);
  assert.equal(JSON.parse(asJson.err).hint.slice(0, 20), 'Several T-Agent tabs');
  behaviour['tabs.close'] = fail('TAB_NOT_CLOSED', 'The page did not close (it may be asking to confirm leaving). Close it in Chrome, or answer the dialog with tcli browser dialog accept');
  const stuck = await run(['close', '11']);
  assert.equal(stuck.code, 1);
  assert.doesNotMatch(stuck.out, /Closed the tab/);
  assert.match(stuck.err, /\(TAB_NOT_CLOSED\)/);
  assert.match(stuck.err, /hint: The page stayed open .*tcli browser dialog accept/);
  behaviour['tabs.close'] = () => ({ closed: true });
  const done = await run(['close', '11']);
  assert.equal(done.code, 0);
  assert.equal(done.out.trim(), 'Closed the tab');
});


// ── Waiting for the person (extension 1.2.0, "Wire: approvals" in docs/design/browser-permissions.md) ──

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const HELD_BRIEF = { verb: 'click', name: 'Send invoice', n: null, http_method: null, site: 'acme.example' };
// The shared handler holds the command: cmd.held, a short wait, cmd.resumed, then the result (or the error `finish` throws).
const holdThen = ({ holdMs = 60, brief = HELD_BRIEF, finish = () => ({ clicked: { ref: 'e1', tag: 'button', name: 'Send invoice' } }) } = {}) => async (params, cmd) => {
  ext.event('cmd.held', { id: cmd.id, approval_id: 'ap_abcdefghij', expires_at: Date.now() + 300_000, brief });
  await sleep(holdMs);
  ext.event('cmd.resumed', { id: cmd.id });
  return finish();
};

test('a held click: exit 0, the normal answer on stdout, the waiting line on stderr', async () => {
  behaviour['input.click'] = holdThen({ holdMs: 80 });
  const answer = await run(['click', 'e1']);
  assert.equal(answer.code, 0, answer.err);
  assert.equal(answer.out, 'Clicked e1 button "Send invoice"\n');
  assert.match(answer.err, /^Waiting for the person to allow clicking “Send invoice” on acme\.example \(\d+:\d\d left\)\.\.\.\n$/);
});

test('a held command that fails when it ends: each code reaches tcli with its exit code and hint', async () => {
  const cases = [
    ['ACTION_DENIED', 'The person did not allow clicking “Send invoice”', 2],
    ['ACTION_TIMEOUT', 'No answer in 5 minutes; the click was not done.', 1],
    ['TARGET_CHANGED', 'The page changed while the person was deciding; nothing was done', 1],
    ['STOPPED_BY_USER', 'The person pressed Stop for your session', 1],
  ];
  for (const [code, message, exit] of cases) {
    behaviour['input.click'] = holdThen({ holdMs: 40, finish: () => { throw Object.assign(new Error(message), { code }); } });
    const answer = await run(['click', 'e1']);
    assert.equal(answer.code, exit, code);
    assert.equal(answer.out, '', code);
    assert.match(answer.err, new RegExp(`\\(${code}\\)`), code);
    assert.match(answer.err, /hint: /, `${code} has a hint`);
    assert.match(answer.err, /^Waiting for the person to allow clicking “Send invoice”/, code);
  }
});

test('--json of a held command: only the final answer or the error with its hint; the waiting lines stay on stderr', async () => {
  behaviour['input.click'] = holdThen({ holdMs: 40 });
  const ok = await run(['click', 'e1', '--json']);
  assert.equal(ok.code, 0);
  assert.deepEqual(JSON.parse(ok.out), { clicked: { ref: 'e1', tag: 'button', name: 'Send invoice' } });
  assert.match(ok.err, /^Waiting for the person to allow clicking/);
  behaviour['input.click'] = holdThen({ holdMs: 40, finish: () => { throw Object.assign(new Error('The person did not allow clicking “Send invoice”'), { code: 'ACTION_DENIED' }); } });
  const refused = await run(['click', 'e1', '--json']);
  assert.equal(refused.code, 2);
  assert.equal(refused.out, '');
  const body = JSON.parse(refused.err.trim().split('\n').pop());
  assert.equal(body.error, 'ACTION_DENIED');
  assert.equal(body.exit, 2);
  assert.ok(body.hint, 'the hint is in the JSON error');
  assert.match(refused.err, /^Waiting for the person to allow clicking/);
});

test('GET /cmd/:wait_id of another terminal answers 404 WAIT_NOT_FOUND; the terminal that sent it gets the result; wait_ms is checked', async () => {
  behaviour['input.click'] = holdThen({ holdMs: 250 });
  const headers = { 'content-type': 'application/json', 'x-t-agent-task': '21', 'x-t-agent-terminal': 'term-b', 'x-t-agent-token': TOKEN };
  const response = await fetch(`${env.base}/api/tcli/browser/cmd`, { method: 'POST', headers, body: JSON.stringify({ method: 'input.click', params: { target: { ref: 'e1' } }, accept_pending: true }) });
  assert.equal(response.status, 202);
  const { pending } = await response.json();
  assert.match(pending.wait_id, /^w_[0-9a-f]{16}$/);
  assert.deepEqual([pending.approval.id, pending.approval.verb, pending.approval.name, pending.approval.site], ['ap_abcdefghij', 'click', 'Send invoice', 'acme.example']);
  assert.ok(Number.isInteger(pending.approval.seconds_left) && pending.approval.seconds_left > 0);
  const other = await fetch(`${env.base}/api/tcli/browser/cmd/${pending.wait_id}?wait_ms=0`, { headers: { ...headers, 'x-t-agent-terminal': 'term-c' } });
  assert.equal(other.status, 404);
  assert.deepEqual(await other.json(), { error: 'WAIT_NOT_FOUND', message: 'There is no such waiting command of this terminal' });
  const mine = await fetch(`${env.base}/api/tcli/browser/cmd/${pending.wait_id}?wait_ms=2000`, { headers });
  assert.equal(mine.status, 200);
  assert.deepEqual(await mine.json(), { clicked: { ref: 'e1', tag: 'button', name: 'Send invoice' } });
  for (const waitMs of ['30001', '-1', 'x', '']) {
    const bad = await fetch(`${env.base}/api/tcli/browser/cmd/${pending.wait_id}?wait_ms=${waitMs}`, { headers });
    assert.equal(bad.status, 400, waitMs);
    assert.equal((await bad.json()).error, 'BAD_PARAMS');
  }
});

test('the POST of tcli carries accept_pending; without it a held command answers 200 only at the end', async () => {
  behaviour['input.click'] = holdThen({ holdMs: 40 });
  await run(['click', 'e1']);
  assert.equal(postBodies.at(-1).accept_pending, true);
  assert.deepEqual([postBodies.at(-1).method, postBodies.at(-1).params], ['input.click', { target: { ref: 'e1' } }]);
  behaviour['input.click'] = holdThen({ holdMs: 300 });
  const started = Date.now();
  const response = await fetch(`${env.base}/api/tcli/browser/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-t-agent-task': '21', 'x-t-agent-terminal': 'term-b', 'x-t-agent-token': TOKEN },
    body: JSON.stringify({ method: 'input.click', params: { target: { ref: 'e1' } } }),
  });
  assert.equal(response.status, 200, 'no 202 without accept_pending');
  assert.ok(Date.now() - started >= 250, `${Date.now() - started} ms`);
  assert.deepEqual(await response.json(), { clicked: { ref: 'e1', tag: 'button', name: 'Send invoice' } });
  assert.equal(postBodies.at(-1).accept_pending, undefined);
});

test('the waiting lines: every phrase, the site and the remaining time; "Still waiting" once a minute', () => {
  const { waitingLine } = require('../scripts/tcli-browser');
  const approval = (extra = {}) => ({ verb: 'click', name: 'Send invoice', n: null, http_method: null, site: 'acme.example', seconds_left: 298, ...extra });
  const line = (extra, lastAt = 0, at = 1_000_000) => waitingLine(approval(extra), lastAt, at);
  assert.equal(line({}), 'Waiting for the person to allow clicking “Send invoice” on acme.example (4:58 left)...');
  assert.equal(line({ site: null }), 'Waiting for the person to allow clicking “Send invoice” (4:58 left)...');
  assert.equal(line({ name: null }), 'Waiting for the person to allow a click on the page on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'type' }), 'Waiting for the person to allow typing into “Send invoice” on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'type', name: null }), 'Waiting for the person to allow typing into a field on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'press' }), 'Waiting for the person to allow pressing Enter in “Send invoice” on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'press', name: null }), 'Waiting for the person to allow pressing Enter on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'check' }), 'Waiting for the person to allow changing “Send invoice” on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'check', name: null }), 'Waiting for the person to allow changing a setting on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'select' }), 'Waiting for the person to allow choosing in “Send invoice” on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'select', name: null }), 'Waiting for the person to allow choosing an option on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'drag' }), 'Waiting for the person to allow dragging to “Send invoice” on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'drag', name: null }), 'Waiting for the person to allow a drag on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'fill', n: 1 }), 'Waiting for the person to allow filling 1 field on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'fill', n: 3, name: null }), 'Waiting for the person to allow filling 3 fields on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'upload', n: 1 }), 'Waiting for the person to allow uploading 1 file on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'upload', n: 2 }), 'Waiting for the person to allow uploading 2 files on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'request', http_method: 'POST' }), 'Waiting for the person to allow a POST request on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'request' }), 'Waiting for the person to allow a request on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'script' }), 'Waiting for the person to allow running a script in the page on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'dialog' }), 'Waiting for the person to allow accepting a page dialog on acme.example (4:58 left)...');
  assert.equal(line({ verb: 'nope' }), 'Waiting for the person to allow this action on acme.example (4:58 left)...');
  assert.equal(line({ seconds_left: 7 }), 'Waiting for the person to allow clicking “Send invoice” on acme.example (0:07 left)...');
  assert.equal(line({ seconds_left: 0 }), 'Waiting for the person to allow clicking “Send invoice” on acme.example (0:00 left)...');
  assert.equal(waitingLine(null, 0, 1_000_000), null, 'no approval: nothing to say');
  assert.equal(waitingLine(approval(), 1_000_000, 1_059_999), null, 'less than a minute since the last line');
  assert.equal(waitingLine(approval(), 1_000_000, 1_060_000), 'Still waiting (4:58 left)...');
  assert.equal(waitingLine(approval({ seconds_left: 7 }), 1_000_000, 1_060_000), 'Still waiting (0:07 left)...');
});

test('status when nothing is connected: exit 4 and how to pair', async () => {
  ext.close();
  await new Promise(resolve => setTimeout(resolve, 100));
  const status = await run(['status']);
  assert.equal(status.code, 4);
  assert.match(status.out, /No browser is connected/);
  assert.match(status.out, /Work Chrome \(br_[0-9a-f]{12}\): offline/);
  const tabs = await run(['tabs']);
  assert.equal(tabs.code, 4);
  assert.match(tabs.err, /BROWSER_NOT_CONNECTED/);
});

// Extension 1.3.0 ("Keys, typing, pasting and focus" in docs/design/browser-extension.md): type --keys / --focused, paste, click --expect-text and the
// focus in a snapshot. `newExtension` is a fake extension of that version (its hello lists the features); `features: FEATURES` makes it an older one.
const NEW_FEATURES = ['input.keys', 'input.focused', 'input.paste', 'snapshot.focus', 'click.expect'];
async function newExtension(name, options = {}) {
  const { token, browser_id: browserId } = env.bridge.pair({ code: env.bridge.createPairCode().code, name });
  const fake = await fakeExtension(env.wsUrl, token, { handler, features: [...FEATURES, 'snapshot.diff', ...NEW_FEATURES], ...options });
  return { fake, browserId };
}

test('type --focused, type with one argument and --keys: the params, the guard against a forgotten text, the output', async () => {
  const { fake, browserId } = await newExtension('New Chrome');
  try {
    const on = args => run([...args, '--browser', browserId]);
    const sent = () => fake.commands.at(-1);
    const focusedAnswer = await on(['type', '--focused', 'Hello world', '--keys']);
    assert.equal(focusedAnswer.code, 0, focusedAnswer.err);
    assert.equal(focusedAnswer.out.trim(), 'Typed 11 characters key by key into the focused element');
    assert.deepEqual(sent().params, { focused: true, text: 'Hello world', keys: true });
    // One argument that is not a target: the text, for the focused element.
    assert.equal((await on(['type', 'plain words', '--clear', '--submit'])).out.trim(), 'Typed 11 characters into the focused element and submitted');
    assert.deepEqual(sent().params, { focused: true, text: 'plain words', clear: true, submit: true });
    // A target and a text, with --keys.
    await on(['type', 'e2', 'red shoes', '--keys']);
    assert.deepEqual(sent().params, { target: { ref: 'e2' }, text: 'red shoes', keys: true });
    // A lone ref is a forgotten text: refused, nothing sent; --focused says it is the text.
    const count = fake.commands.length;
    const forgotten = await on(['type', 'e12']);
    assert.equal(forgotten.code, 1);
    assert.match(forgotten.err, /looks like a target.*--focused/);
    assert.equal(fake.commands.length, count, 'nothing was sent');
    await on(['type', '--focused', 'e12']);
    assert.deepEqual(sent().params, { focused: true, text: 'e12' });
    assert.equal((await on(['type', '--focused', 'e2', 'text'])).code, 1, '--focused takes no target');
    assert.equal((await on(['type'])).code, 1);
    // Chinese text goes through unchanged.
    await on(['type', '--focused', '\u4f60\u597d', '--keys']);
    assert.equal(sent().params.text, '\u4f60\u597d');
  } finally { fake.close(); }
});

test('an extension before 1.3.0 is told to update for --keys, --focused, --expect-text and paste', async () => {
  const { fake, browserId } = await newExtension('Old Chrome', { features: FEATURES, methods: require('../services/browser-bridge').METHODS.filter(method => method !== 'input.paste') });
  try {
    const old = args => run([...args, '--browser', browserId]);
    const keys = await old(['type', 'e2', 'x', '--keys']);
    assert.equal(keys.code, 1);
    assert.match(keys.err, /older than this command .*does not support type --keys\): reload it in chrome:\/\/extensions/);
    assert.match((await old(['type', '--focused', 'x'])).err, /does not support type --focused/);
    assert.match((await old(['click', '10,20', '--expect-text', 'Save'])).err, /does not support click --expect-text/);
    const paste = await old(['paste', '--text', 'x']);
    assert.equal(paste.code, 1);
    assert.match(paste.err, /does not support input\.paste; update it/);
    assert.match(paste.err, /hint: /);
    assert.equal(fake.commands.length, 0, 'nothing reached the extension');
    // What the old extension does know still works.
    assert.equal((await old(['type', 'e2', 'x'])).code, 0);
  } finally { fake.close(); }
});

test('paste: text, html and --file, the target, what the answer says, and what is refused before anything is sent', async () => {
  const { fake, browserId } = await newExtension('Paste Chrome');
  try {
    const on = args => run([...args, '--browser', browserId]);
    const sent = () => fake.commands.at(-1);
    const own = newOwn(fake, () => ({ handled: true, target: { ref: 'e9', tag: 'body', name: 'Editor' }, types: ['text/plain', 'text/html'] }));
    const answer = await on(['paste', '--text', 'a b', '--html', '<b>a b</b>']);
    assert.equal(answer.code, 0, answer.err);
    assert.deepEqual(sent().params, { text: 'a b', html: '<b>a b</b>' });
    assert.match(answer.out, /^Pasted 3 characters of text and 10 characters of html into e9 body "Editor": the page handled the paste/);
    await on(['paste', '--text', 'x', '--target', 'css:#box']);
    assert.deepEqual(sent().params, { target: { selector: '#box' }, text: 'x' });
    // --file: text for any file, html for .html.
    fs.writeFileSync(path.join(work, 'note.txt'), 'line one\nline two');
    fs.writeFileSync(path.join(work, 'page.html'), '<p>\u4f60\u597d</p>');
    await on(['paste', '--file', 'note.txt']);
    assert.deepEqual(sent().params, { text: 'line one\nline two' });
    await on(['paste', '--file', 'page.html']);
    assert.deepEqual(sent().params, { html: '<p>\u4f60\u597d</p>' });
    await on(['paste', '--file', 'page.html', '--text', 'plain']);
    assert.deepEqual(sent().params, { text: 'plain', html: '<p>\u4f60\u597d</p>' });
    // An answer that says the page did not handle it says what that means.
    own.set(() => ({ handled: false, target: { ref: 'e9', tag: 'body' }, types: ['text/plain'] }));
    const unhandled = await on(['paste', '--text', 'x']);
    assert.equal(unhandled.code, 0);
    assert.match(unhandled.out, /the page did not handle it .*nothing was inserted.*type --focused/);
    assert.equal(JSON.parse((await on(['paste', '--text', 'x', '--json'])).out).handled, false);
    // Refused before anything is sent.
    const count = fake.commands.length;
    fs.writeFileSync(path.join(work, '.env'), 'TOKEN=secret');
    fs.writeFileSync(path.join(work, 'big.txt'), 'x'.repeat(1024 * 1024 + 1));
    for (const args of [['paste'], ['paste', 'extra'], ['paste', '--file', 'missing.txt'], ['paste', '--file', '.env'], ['paste', '--file', 'big.txt'], ['paste', '--file', 'note.txt', '--text', 'x'], ['paste', '--html', 'x', '--file', 'page.html']]) {
      const refused = await on(args);
      assert.equal(refused.code, 1, args.join(' '));
      assert.equal(refused.out, '');
    }
    assert.match((await on(['paste', '--file', '.env'])).err, /looks like a credential/);
    assert.equal(fake.commands.length, count, 'nothing was sent');
  } finally { fake.close(); }
});

// A handler for one fake extension that the test can swap.
function newOwn(fake, first) {
  let current = first;
  fake.ws.removeAllListeners('message');
  fake.ws.on('message', data => {
    const message = JSON.parse(data.toString());
    if (message.type !== 'cmd') return;
    fake.commands.push(message);
    let result;
    try { result = current(message.method, message.params); } catch (error) {
      fake.ws.send(JSON.stringify({ type: 'result', id: message.id, ok: false, error: { code: error.code || 'INTERNAL', message: error.message } }));
      return;
    }
    fake.ws.send(JSON.stringify({ type: 'result', id: message.id, ok: true, result }));
  });
  return { set: next => { current = next; } };
}

test('click x,y --expect-text: sent with the point only, EXPECT_MISMATCH is a usage-class error with a hint, the line names what was hit', async () => {
  const { fake, browserId } = await newExtension('Expect Chrome');
  try {
    const own = newOwn(fake, (method, params) => ({ clicked: { ref: 'e5', tag: 'span', name: '', text: 'Save draft' } }));
    const on = args => run([...args, '--browser', browserId]);
    const answer = await on(['click', '120,340', '--expect-text', 'Save']);
    assert.equal(answer.code, 0, answer.err);
    assert.equal(answer.out.trim(), 'Clicked e5 span "Save draft"');
    assert.deepEqual(fake.commands.at(-1).params, { target: { x: 120, y: 340 }, expect_text: 'Save' });
    own.set(() => { throw Object.assign(new Error('The element at 120,340 is button "Cancel" with the text "Cancel", not "Save"; nothing was clicked'), { code: 'EXPECT_MISMATCH' }); });
    const mismatch = await on(['click', '120,340', '--expect-text', 'Save']);
    assert.equal(mismatch.code, 1);
    assert.equal(mismatch.out, '');
    assert.match(mismatch.err, /The element at 120,340 is button "Cancel".*\(EXPECT_MISMATCH\)/);
    assert.match(mismatch.err, /hint: Nothing was clicked/);
    const json = JSON.parse((await on(['click', '120,340', '--expect-text', 'Save', '--json'])).err || '{}');
    assert.equal(json.error, 'EXPECT_MISMATCH');
    // Only with a point; and a text is needed.
    const count = fake.commands.length;
    assert.equal((await on(['click', 'e5', '--expect-text', 'Save'])).code, 1);
    assert.equal((await on(['click', '1,2', '--expect-text', ''])).code, 1);
    assert.equal(fake.commands.length, count);
  } finally { fake.close(); }
});

test('snapshot marks the focused element and says where the caret is; without a focus the output is what it was', async () => {
  const { fake, browserId } = await newExtension('Focus Chrome');
  try {
    const base = { url: 'https://docs.test/', title: 'Doc', viewport: { width: 1280, height: 800 }, truncated: false };
    const editor = { ref: 'e4', tag: 'body', role: 'textbox', name: 'Editor', frame: 1, focused: true, rect: { x: 0, y: 0, w: 10, h: 10 }, in_viewport: true };
    const own = newOwn(fake, () => ({ ...base, elements: ELEMENTS.slice(0, 1).concat([editor]), caret: { ref: 'e5', text: 'Start of the text', offset: 5 } }));
    const on = args => run([...args, '--browser', browserId]);
    const focused = await on(['snapshot']);
    assert.deepEqual(focused.out.trim().split('\n'), [
      'Doc  https://docs.test/',
      '2 elements · viewport 1280x800',
      'e1 link "Docs" -> https://shop.test/docs',
      'e4 textbox "Editor" (in frame) *focused',
      'caret in e5 "Start of the text"@5',
    ]);
    // A selection, and a focused element that the list does not hold.
    own.set(() => ({ ...base, elements: ELEMENTS.slice(0, 1), focus: editor, caret: { ref: 'e5', text: 'Start', offset: 2, end: 4 } }));
    assert.deepEqual((await on(['snapshot'])).out.trim().split('\n').slice(3), ['focus (not in the element list): e4 textbox "Editor" (in frame) *focused', 'selection in e5 "Start"@2-4']);
    // Without a focus: exactly the earlier lines.
    own.set(() => ({ ...base, elements: ELEMENTS.slice(0, 1) }));
    assert.deepEqual((await on(['snapshot'])).out.trim().split('\n'), ['Doc  https://docs.test/', '1 elements · viewport 1280x800', 'e1 link "Docs" -> https://shop.test/docs']);
    // --diff: the focus move shows as a change, and the caret line follows.
    own.set(() => ({ ...base, elements: [], diff: { base: true, added: [], removed: [], changed: [{ ...editor, was: { focused: null } }, { ...ELEMENTS[1], was: { focused: true } }], same: 3 }, caret: { ref: 'e5', text: 'Start', offset: 0 } }));
    assert.deepEqual((await on(['snapshot', '--diff'])).out.trim().split('\n').slice(1), [
      '0 added, 0 removed, 2 changed, 3 the same',
      '~ e4 textbox "Editor" (in frame) *focused  (was not focused)',
      '~ e2 textbox "Search" type=text value="shoes"  (was focused)',
      'caret in e5 "Start"@0',
    ]);
    assert.equal(JSON.parse((await on(['snapshot', '--json'])).out).elements.length, 0);
  } finally { fake.close(); }
});

// Extension 1.4.0 ("Marks" and "Recording keyboard input" in docs/design/browser-extension.md): record mark, and record requests --decode.
test('record mark: one line for the recording of the terminal\'s tab; the checks run before anything is sent; an older extension is told to update', async () => {
  const { fake, browserId } = await newExtension('Mark Chrome', { features: [...FEATURES, 'snapshot.diff', ...NEW_FEATURES, 'record.input', 'record.mark'] });
  try {
    const on = args => run([...args, '--browser', browserId]);
    const sent = () => fake.commands.at(-1);
    behaviour['record.mark'] = params => ({ recording_id: 'rec_kz9_abcd', tab_id: 11, seq: 12, at: 1, text: params.text });
    const marked = await on(['record', 'mark', '  Open  the\n menu ', '--tab', '11']);
    assert.equal(marked.code, 0, marked.err);
    assert.equal(marked.out.trim(), 'Marked rec_kz9_abcd (item 12): Open the menu');
    assert.deepEqual(sent().params, { tab_id: 11, text: 'Open the menu' });
    assert.equal(JSON.parse((await on(['record', 'mark', 'x', '--json'])).out).seq, 12);
    // Chinese text goes through unchanged.
    await on(['record', 'mark', '\u70b9\u51fb\u4fdd\u5b58']);
    assert.equal(sent().params.text, '\u70b9\u51fb\u4fdd\u5b58');
    const count = fake.commands.length;
    for (const args of [['record', 'mark'], ['record', 'mark', ''], ['record', 'mark', '   '], ['record', 'mark', 'a', 'b'], ['record', 'mark', 'x'.repeat(201)]]) {
      const bad = await on(args);
      assert.equal(bad.code, 1, args.join(' '));
      assert.match(bad.err, /record mark|at most 200/);
    }
    assert.equal((await on(['record', 'mark', 'x'.repeat(200)])).code, 0);
    assert.equal(fake.commands.length, count + 1, 'the refused marks sent nothing');
    assert.match((await run(['help', 'record'])).out, /record mark "<text>"/);
  } finally { delete behaviour['record.mark']; fake.close(); }
  const old = await newExtension('Old Chrome', { features: FEATURES, methods: require('../services/browser-bridge').METHODS.filter(method => method !== 'record.mark') });
  try {
    const refused = await run(['record', 'mark', 'x', '--browser', old.browserId]);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /does not support record\.mark; update it/);
    assert.equal(old.fake.commands.length, 0);
  } finally { old.fake.close(); }
});

test('record requests --decode: forms, JSON and JSON in a field become fields; long strings are cut; what cannot be read stays', async () => {
  const { fake: source } = await newExtension('Decode Chrome');
  test.after(() => source.close());
  const mb = JSON.stringify({ doc: { id: 7, body: JSON.stringify({ ops: [{ insert: 'Hello' }], deep: JSON.stringify({ level: 3 }) }) } });
  const form = `mb=${encodeURIComponent(mb)}&sl=${encodeURIComponent('[1,2]')}&name=${encodeURIComponent('Plan \u4f60\u597d')}&name=second`;
  source.event('record.items', { recording_id: 'rec_dec_abcd', items: [
    { seq: 1, at: 1000, kind: 'request', tab_id: 11, req_id: 'd1', method: 'POST', url: 'https://docs.test/save', type: 'XHR', status: 0 },
    { seq: 2, at: 1010, kind: 'response', tab_id: 11, req_id: 'd1', method: 'POST', url: 'https://docs.test/save', type: 'XHR', status: 200,
      request: { headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, post_data: form }, response: { headers: {}, body: '{}' } },
    { seq: 3, at: 1020, kind: 'request', tab_id: 11, req_id: 'd2', method: 'POST', url: 'https://docs.test/json', type: 'Fetch', status: 0 },
    { seq: 4, at: 1030, kind: 'response', tab_id: 11, req_id: 'd2', method: 'POST', url: 'https://docs.test/json', type: 'Fetch', status: 200,
      request: { headers: { 'content-type': 'application/json' }, post_data: JSON.stringify({ list: [JSON.stringify({ a: 1 }), 'plain'], long: 'z'.repeat(50), token: 'secret-value-here' }) }, response: { headers: {}, body: '{}' } },
    { seq: 5, at: 1040, kind: 'request', tab_id: 11, req_id: 'd3', method: 'POST', url: 'https://docs.test/raw', type: 'XHR', status: 0 },
    { seq: 6, at: 1050, kind: 'response', tab_id: 11, req_id: 'd3', method: 'POST', url: 'https://docs.test/raw', type: 'XHR', status: 200,
      request: { headers: { 'content-type': 'text/plain' }, post_data: 'just some words, not a form' }, response: { headers: {}, body: '{}' } },
    { seq: 7, at: 1060, kind: 'request', tab_id: 11, req_id: 'd4', method: 'POST', url: 'https://docs.test/cut', type: 'XHR', status: 0 },
    { seq: 8, at: 1070, kind: 'response', tab_id: 11, req_id: 'd4', method: 'POST', url: 'https://docs.test/cut', type: 'XHR', status: 200,
      request: { headers: { 'content-type': 'application/json' }, post_data: '{"a":"half of a documen', post_data_truncated: true }, response: { headers: {}, body: '{}' } },
  ] });
  await new Promise(resolve => setTimeout(resolve, 50));
  const json = async extra => {
    const result = await run(['record', 'requests', 'rec_dec_abcd', '--json', ...extra]);
    assert.equal(result.code, 0, result.err);
    return result.out.trim().split('\n').map(line => JSON.parse(line));
  };
  const plain = await json([]);
  assert.equal(plain[0].request.post_data_decoded, undefined, 'without --decode nothing is added');
  const decoded = await json(['--decode']);
  assert.equal(decoded[0].request.post_data, form, 'post_data stays next to it');
  assert.deepEqual(decoded[0].request.post_data_decoded, {
    mb: { doc: { id: 7, body: { ops: [{ insert: 'Hello' }], deep: { level: 3 } } } },
    sl: [1, 2],
    name: ['Plan \u4f60\u597d', 'second'],
  });
  assert.deepEqual(decoded[1].request.post_data_decoded, { list: [{ a: 1 }, 'plain'], long: 'z'.repeat(50), token: '<redacted:17>' }, 'a secret key is hidden again');
  assert.equal(decoded[2].request.post_data_decoded, undefined, 'plain text stays as it is');
  assert.equal(decoded[2].request.post_data, 'just some words, not a form');
  assert.equal(decoded[3].request.post_data_decoded, undefined, 'a body cut by the recording cannot be parsed and stays');
  // --max-body cuts every long string, in bytes.
  const cut = await json(['--decode', '--max-body', '10']);
  assert.equal(cut[1].request.post_data_decoded.long, `${'z'.repeat(10)}… (50 bytes)`);
  assert.equal(cut[0].request.post_data_decoded.mb.doc.body.ops[0].insert, 'Hello');
  // The depth stops at 4 levels: a JSON string inside is then plain text.
  const nested = [1, 2, 3, 4, 5].reduce(inner => JSON.stringify({ n: inner }), 'end');
  source.event('record.items', { recording_id: 'rec_dec_abcd', items: [
    { seq: 9, at: 1080, kind: 'response', tab_id: 11, req_id: 'd5', method: 'POST', url: 'https://docs.test/deep', type: 'XHR', status: 200, request: { headers: { 'content-type': 'application/json' }, post_data: nested }, response: { headers: {}, body: '{}' } },
  ] });
  await new Promise(resolve => setTimeout(resolve, 50));
  const deep = (await json(['--decode', '--url', '/deep'])).at(-1).request.post_data_decoded;
  assert.equal(typeof deep.n.n.n.n, 'string', 'the fifth level is text');
  // Human output: the decoded body under its line. A file keeps the field too.
  const human = (await run(['record', 'requests', 'rec_dec_abcd', '--decode', '--url', '/save'])).out;
  assert.match(human, /^r?d1\s+POST\s+200 XHR/m);
  assert.match(human, /\n {6}"mb": \{/);
  assert.match(human, /"insert": "Hello"/);
  const saved = await run(['record', 'requests', 'rec_dec_abcd', '--decode', '--url', '/save', '-o', 'decoded.jsonl']);
  assert.equal(saved.code, 0, saved.err);
  assert.equal(JSON.parse(fs.readFileSync(path.join(work, 'decoded.jsonl'), 'utf8')).request.post_data_decoded.sl[1], 2);
  // Checks.
  assert.equal((await run(['record', 'requests', 'rec_dec_abcd', '--max-body', '5'])).code, 1, '--max-body needs --decode');
  assert.equal((await run(['record', 'requests', 'rec_dec_abcd', '--decode', '--max-body', 'ten'])).code, 1);
  // The same against an older T-Agent that has no requests route.
  const current = await json(['--decode']);
  olderServer = true;
  try { assert.deepEqual(await json(['--decode']), current, 'tcli merges and decodes itself when T-Agent cannot'); } finally { olderServer = false; }
});
