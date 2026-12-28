const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

// The module in a small DOM with a fake clock, fake timers, a recording clipboard and a page host that records what it is asked to show.
function setup({ clipboardFails = false, input = 'touch', macApp = false, foreground = false } = {}) {
  const { document } = parseHTML('<html><body><div id="host"></div></body></html>');
  document.documentElement.dataset.input = input;
  const windowListeners = {};
  const writes = [];
  const notices = [];
  const shown = [];
  const timers = [];
  const clock = { now: 1000000 };
  const pasteboard = []; // what the Mac app's `tagentClipboard` handler was given
  const clipboard = { fails: clipboardFails, async writeText(text) { if (this.fails) throw new Error('NotAllowedError'); writes.push(text); } };
  document.execCommand = () => false; // the legacy fallback fails too, like iOS Safari outside a gesture
  const context = vm.createContext({
    document, window: { isSecureContext: true, ...(macApp ? { webkit: { messageHandlers: { tagentClipboard: { postMessage: text => pasteboard.push(text) } } } } : {}), addEventListener: (type, fn) => { windowListeners[type] = fn; }, removeEventListener: type => { delete windowListeners[type]; } }, navigator: { platform: 'MacIntel', clipboard }, TextDecoder, Uint8Array, atob, Promise,
    Date: { now: () => clock.now },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, at: clock.now + ms }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; },
    notify: (message, type) => notices.push([message, type]),
  });
  vm.runInContext(fs.readFileSync(require.resolve('../public/js/terminal-clipboard.js'), 'utf8') + '\nthis.clipboard = TerminalClipboard;', context);
  context.clipboard.setHost({ show: request => shown.push(request) });
  const term = { options: {}, selection: '中文\nsecond line', getSelection() { return this.selection; }, hasSelection() { return !!this.selection; }, attachCustomKeyEventHandler(fn) { this.key = fn; }, parser: { registerOscHandler(id, fn) { assert.equal(id, 52); term.osc = fn; return { dispose() { term.disposed = true; } }; } }, write(data, done) { this.osc(data); done(); } };
  const state = { active: true, foreground };
  const handle = context.clipboard.attach(term, document.getElementById('host'), { isActive: () => state.active, foreground: () => state.foreground });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const advance = ms => { clock.now += ms; for (const timer of timers) if (timer.fn && timer.at <= clock.now) { const fn = timer.fn; timer.fn = null; fn(); } };
  const last = () => shown[shown.length - 1];
  // A real (trusted) mouse press on the terminal, then the button goes up on the window (copy on select with a mouse).
  const trusted = (type, init = {}) => { const event = new document.defaultView.Event(type); Object.defineProperty(event, 'isTrusted', { value: true }); Object.assign(event, init); return event; };
  const mouse = { down(button = 0) { document.getElementById('host').dispatchEvent(trusted('pointerdown', { pointerType: 'mouse', button })); }, up() { windowListeners.mouseup({ button: 0 }); } };
  return { term, handle, context, document, writes, pasteboard, notices, shown, last, state, clock, clipboard, flush, advance, mouse, windowListeners };
}
const osc = text => 'c;' + Buffer.from(text).toString('base64');

// A page whose host can translate (the real page always can): a successful copy of text with a Latin letter shows the bar `copied`.
function withCopiedBar(env) { return withTranslate(env); }
const plainText = value => JSON.parse(JSON.stringify(value));

test('Cmd+C writes the current selection once; Ctrl+C and no-selection input remain available', async () => {
  const { term, writes, notices, flush } = setup();
  const key = { key: 'c', type: 'keydown', metaKey: true, preventDefault() {} };
  assert.equal(term.key(key), false);
  assert.equal(term.key({ ...key, type: 'keyup' }), false);
  await flush();
  assert.deepEqual(writes, ['中文\nsecond line']);
  assert.deepEqual(notices, [['Copied 14 characters', 'success']], 'the same notice as a program copy');
  assert.equal(term.key({ ...key, metaKey: false, ctrlKey: true }), true);
  term.selection = '';
  assert.equal(term.key(key), true);
  assert.equal(term.options.macOptionClickForcesSelection, true);
});

test('OSC 52 decoding is bounded, UTF-8 only, and never answers clipboard queries', () => {
  const { context } = setup();
  assert.equal(context.clipboard.decodeOsc52(osc('中文\ntext')), '中文\ntext');
  assert.equal(context.clipboard.decodeOsc52('c;' + Buffer.alloc(65536, 97).toString('base64')), 'a'.repeat(65536));
  for (const data of ['c;?', 'c;', 'c;%%', 'c;' + Buffer.alloc(65537, 97).toString('base64'), 'c;' + 'A'.repeat(90000), 'x;YQ==', 'c;' + Buffer.from([0xff, 0xfe]).toString('base64'), 'nosep']) {
    assert.equal(context.clipboard.decodeOsc52(data), null, data.slice(0, 20));
  }
});

test('without a recent gesture a request asks first: nothing is written until Copy', async () => {
  const { term, context, writes, notices, last, flush } = setup();
  term.osc(osc('Remote program\nhello'));
  assert.deepEqual(writes, []);
  assert.equal(last().kind, 'ask');
  assert.equal(last().text, 'Remote program\nhello');
  assert.equal(last().chars, 20);
  assert.equal(last().preview, 'Remote program hello', 'a one-line preview');
  // A second request cannot replace the text already shown for approval.
  term.osc(osc('evil'));
  assert.equal(last().text, 'Remote program\nhello');
  assert.equal(await context.clipboard.confirm(), true);
  await flush();
  assert.deepEqual(writes, ['Remote program\nhello']);
  assert.equal(last(), null);
  assert.deepEqual(notices.at(-1), ['Copied 20 characters', 'success']);
});

test('Cancel copies nothing, and the bar hides by itself after 10 seconds like Cancel', () => {
  const { term, context, writes, notices, last, advance } = setup();
  assert.equal(context.clipboard.BAR_TTL_MS, 10000);
  term.osc(osc('one'));
  context.clipboard.cancel();
  assert.equal(last(), null);
  term.osc(osc('two'));
  assert.equal(last().kind, 'ask');
  assert.equal(last().ttl, 10000, 'the view says how long the bar stays (the countdown line)');
  assert.equal(last().holding, false);
  advance(context.clipboard.BAR_TTL_MS - 1);
  assert.equal(last().text, 'two');
  advance(1);
  assert.equal(last(), null);
  assert.deepEqual(writes, []);
  assert.deepEqual(notices, [], 'hiding gives no notice');
});

test('a refused copy (kind tap) hides after 10 seconds too, writing nothing', async () => {
  const { handle, context, writes, notices, last, advance, flush } = setup({ clipboardFails: true });
  await handle.copy('refused text');
  await flush();
  assert.equal(last().kind, 'tap');
  assert.equal(last().ttl, context.clipboard.BAR_TTL_MS);
  advance(context.clipboard.BAR_TTL_MS);
  assert.equal(last(), null);
  assert.deepEqual(writes, []);
  assert.deepEqual(notices, []);
});

test('hold stops the timer while the user is on the bar; releasing starts the full 10 seconds again', () => {
  const { term, context, writes, notices, shown, last, advance } = setup();
  context.clipboard.hold(true); // no bar: nothing happens
  assert.equal(shown.length, 0);
  term.osc(osc('held'));
  const first = last();
  assert.equal(first.round, 0);
  advance(6000);
  context.clipboard.hold(true);
  assert.equal(last().holding, true, 'the page is told the bar is held (its line stops)');
  assert.equal(last().id, first.id, 'the same bar');
  const count = shown.length;
  context.clipboard.hold(true); // a second hold changes nothing
  assert.equal(shown.length, count);
  advance(context.clipboard.BAR_TTL_MS * 3);
  assert.equal(last().text, 'held', 'a held bar does not hide');
  context.clipboard.hold(false);
  assert.equal(last().holding, false);
  assert.equal(last().round, 1, 'a new round restarts the line');
  advance(context.clipboard.BAR_TTL_MS - 1);
  assert.equal(last().text, 'held', 'the full 10 seconds start again after the release');
  advance(1);
  assert.equal(last(), null);
  assert.deepEqual(writes, []);
  assert.deepEqual(notices, []);
  // A release without a hold (the pointer leaves a bar it never entered) does not restart the timer.
  term.osc(osc('again'));
  advance(6000);
  context.clipboard.hold(false);
  assert.equal(last().round, 0);
  advance(4000);
  assert.equal(last(), null);
});

test('Copy and Cancel still act on a held bar, and a new request is not held', async () => {
  const { term, context, writes, last, advance, flush } = setup();
  term.osc(osc('first'));
  context.clipboard.hold(true);
  assert.equal(await context.clipboard.confirm(), true);
  await flush();
  assert.deepEqual(writes, ['first']);
  assert.equal(last(), null);
  advance(context.clipboard.DUPLICATE_WINDOW_MS + 1);
  term.osc(osc('second'));
  assert.equal(last().holding, false, 'the hold ended with its bar');
  context.clipboard.hold(true);
  context.clipboard.cancel();
  assert.equal(last(), null);
  context.clipboard.hold(false); // the pointer leaves after the bar went away: nothing happens
  assert.equal(last(), null);
});

// ---- Translate (the bar's third button): the page's `host.translate(text)` gets the whole text; the timer is held while it runs ----
const plain = value => JSON.parse(JSON.stringify(value)); // objects made inside the module's vm context have another prototype
// A host whose translation the test answers by hand: `calls` are the texts it was asked for, `settle(i, result)` / `fail(i, error)` answer call i.
function withTranslate(env) {
  const calls = [];
  const pending = [];
  env.context.clipboard.setHost({
    show: request => env.shown.push(request),
    translate: text => { calls.push(text); return new Promise((resolve, reject) => pending.push({ resolve, reject })); },
  });
  return { calls, settle: (index, result) => pending[index].resolve(result), fail: (index, error) => pending[index].reject(error) };
}

test('Translate sends the whole text once, holds the timer while it runs and shows the result with a longer time', async () => {
  const env = setup();
  const { term, context, writes, last, advance } = env;
  const host = withTranslate(env);
  assert.equal(context.clipboard.RESULT_TTL_MS, 30000);
  const full = 'x'.repeat(300) + '\nsecond line';
  term.osc(osc(full));
  assert.equal(last().translating, false);
  assert.equal(last().translation, null);
  advance(4000);
  const answer = context.clipboard.translate();
  assert.deepEqual(host.calls, [full], 'the full text goes out, not the one-line preview');
  assert.equal(last().translating, true);
  assert.equal(last().holding, true, 'the bar is held while the call runs (the line stands still)');
  void context.clipboard.translate(); // a second press does nothing
  assert.equal(host.calls.length, 1);
  advance(60000);
  assert.equal(last().text, full, 'the bar stays while translating, however long it takes');
  host.settle(0, { text: '你好\n第二行', translated: true });
  assert.equal(await answer, true);
  assert.deepEqual(plain([last().translating, last().translation, last().holding, last().ttl]), [false, { state: 'done', text: '你好\n第二行' }, false, 30000]);
  assert.equal(last().text, full, 'the request text is still the original');
  assert.equal(last().round, 1, 'the line starts again');
  advance(29999);
  assert.notEqual(last(), null);
  advance(1);
  assert.equal(last(), null, 'it hides after the longer time, like Cancel');
  assert.deepEqual(writes, [], 'nothing is written');
});

test('after a result the bar is held while the user is on it, and leaving starts the 30 seconds again', async () => {
  const env = setup();
  const { term, context, last, advance } = env;
  const host = withTranslate(env);
  term.osc(osc('hello'));
  const answer = context.clipboard.translate();
  context.clipboard.hold(true); // the pointer is on the bar while the call runs
  host.settle(0, { text: '你好' });
  await answer;
  assert.equal(last().holding, true, 'still held: the pointer is on the bar');
  advance(120000);
  assert.equal(last().translation.text, '你好');
  context.clipboard.hold(false);
  assert.equal(last().holding, false);
  assert.equal(last().ttl, 30000);
  advance(29999);
  assert.notEqual(last(), null);
  advance(1);
  assert.equal(last(), null);
});

test('Copy still writes the ORIGINAL text after a translation, Copy translation writes the translation, Cancel writes nothing', async () => {
  const run = async action => {
    const env = setup();
    const host = withTranslate(env);
    env.term.osc(osc('Copy me'));
    const answer = env.context.clipboard.translate();
    host.settle(0, { text: '复制我' });
    await answer;
    await action(env.context.clipboard);
    await env.flush();
    return env;
  };
  let env = await run(clipboard => clipboard.confirm());
  assert.deepEqual(env.writes, ['Copy me']);
  assert.deepEqual(env.notices, [['Copied 7 characters', 'success']]);
  assert.equal(env.last(), null);
  env = await run(clipboard => clipboard.confirmTranslation());
  assert.deepEqual(env.writes, ['复制我']);
  assert.deepEqual(env.notices, [['Copied 3 characters', 'success']]);
  assert.equal(env.last(), null);
  env = await run(clipboard => clipboard.cancel());
  assert.deepEqual(env.writes, []);
  assert.deepEqual(env.notices, []);
  assert.equal(env.last(), null);
});

test('Copy translation does nothing without a result, and a second Translate after a result is ignored', async () => {
  const env = setup();
  const host = withTranslate(env);
  env.term.osc(osc('abc'));
  assert.equal(await env.context.clipboard.confirmTranslation(), false);
  assert.deepEqual(env.writes, []);
  const answer = env.context.clipboard.translate();
  assert.equal(await env.context.clipboard.confirmTranslation(), false, 'not while it runs');
  host.settle(0, { text: '甲乙丙' });
  await answer;
  assert.equal(await env.context.clipboard.translate(), false);
  assert.equal(host.calls.length, 1, 'one translation per request');
});

test('a failed translation shows its message, keeps the bar and its text, restarts the 10 seconds and can be tried again', async () => {
  const env = setup();
  const { term, context, writes, last, advance } = env;
  const host = withTranslate(env);
  term.osc(osc('hello'));
  const first = context.clipboard.translate();
  host.fail(0, Object.assign(new Error('Translation service not configured yet'), { status: 409 }));
  assert.equal(await first, false);
  assert.deepEqual(plain([last().translating, last().translation, last().holding, last().ttl]), [false, { state: 'error', message: 'Translation service not configured yet' }, false, 10000]);
  assert.equal(last().text, 'hello');
  advance(9999);
  assert.notEqual(last(), null);
  const second = context.clipboard.translate();
  assert.equal(last().translation, null, 'the message goes away while it tries again');
  host.settle(1, { text: '你好' });
  assert.equal(await second, true);
  assert.equal(last().translation.state, 'done');
  await context.clipboard.confirm();
  assert.deepEqual(writes, ['hello']);
});

test('an empty result, a result without text and a host that throws are failures, not a blank bar', async () => {
  for (const answer of [{ text: '  ' }, {}, null, 'text']) {
    const env = setup();
    const host = withTranslate(env);
    env.term.osc(osc('hello'));
    const call = env.context.clipboard.translate();
    host.settle(0, answer);
    assert.equal(await call, false);
    assert.deepEqual(plain(env.last().translation), { state: 'error', message: 'Translation result is empty' }, JSON.stringify(answer));
  }
  const env = setup();
  env.context.clipboard.setHost({ show: request => env.shown.push(request), translate: () => { throw new Error('boom'); } });
  env.term.osc(osc('hello'));
  assert.equal(await env.context.clipboard.translate(), false);
  assert.deepEqual(plain(env.last().translation), { state: 'error', message: 'boom' });
  const bare = setup(); // a page without a translation call: the button does nothing
  bare.term.osc(osc('hello'));
  assert.equal(await bare.context.clipboard.translate(), false);
  assert.equal(bare.last().translating, false);
});

test('a result that arrives after the bar was cancelled, replaced, timed out or hidden is dropped', async () => {
  const env = setup();
  const { term, context, last, advance, state } = env;
  const host = withTranslate(env);
  term.osc(osc('first'));
  const late = context.clipboard.translate();
  context.clipboard.cancel();
  term.osc(osc('second'));
  const id = last().id;
  host.settle(0, { text: '第一' });
  assert.equal(await late, false);
  assert.deepEqual(plain([last().id, last().text, last().translation, last().translating]), [id, 'second', null, false], 'the new bar is untouched by the late result');
  advance(10000);
  assert.equal(last(), null);
  const failing = withTranslate(env);
  term.osc(osc('third'));
  const third = context.clipboard.translate();
  context.clipboard.cancel();
  failing.fail(0, new Error('late failure'));
  assert.equal(await third, false);
  assert.equal(last(), null, 'a late failure does not bring the bar back');
  term.osc(osc('fourth'));
  const fourth = context.clipboard.translate();
  state.active = false; // the terminal is hidden: its bar goes away
  context.clipboard.cancel();
  failing.settle(1, { text: '第四' });
  assert.equal(await fourth, false);
  assert.equal(last(), null);
});

test('Translate on a bar of a terminal that is hidden closes it and asks nothing', async () => {
  const env = setup();
  const host = withTranslate(env);
  env.term.osc(osc('hello'));
  env.state.active = false;
  assert.equal(await env.context.clipboard.translate(), false);
  assert.deepEqual(host.calls, []);
  assert.equal(env.last(), null);
});

test('the translation also works on a refused copy (kind tap), and the original text still waits for Copy', async () => {
  const env = setup({ clipboardFails: true });
  const host = withTranslate(env);
  await env.handle.copy('selected words');
  assert.equal(env.last().kind, 'tap');
  const answer = env.context.clipboard.translate();
  host.settle(0, { text: '选中的词' });
  await answer;
  assert.equal(env.last().kind, 'tap');
  assert.equal(env.last().text, 'selected words');
  env.clipboard.fails = false;
  await env.context.clipboard.confirm();
  assert.deepEqual(env.writes, ['selected words']);
});

test('right after a user gesture on the terminal the copy is written at once, once per gesture', async () => {
  const { term, handle, context, writes, notices, shown, last, advance, flush } = setup();
  handle.gesture();
  advance(context.clipboard.GESTURE_WINDOW_MS);
  term.osc(osc('selected in Claude Code'));
  await flush();
  assert.deepEqual(writes, ['selected in Claude Code']);
  assert.deepEqual(notices.at(-1), ['Copied 23 characters', 'success']);
  assert.equal(shown.length, 0, 'no question for a user-initiated copy');
  // The gesture is used up: a second request from the program asks.
  term.osc(osc('second'));
  await flush();
  assert.deepEqual(writes, ['selected in Claude Code']);
  assert.equal(last().kind, 'ask');
  context.clipboard.cancel();
  // A gesture too long ago asks too.
  handle.gesture();
  advance(context.clipboard.GESTURE_WINDOW_MS + 1);
  term.osc(osc('late'));
  await flush();
  assert.equal(last().kind, 'ask');
  assert.equal(writes.length, 1);
});

test('when the browser refuses the automatic write, the page offers the bar (kind tap) and its Copy writes', async () => {
  const { term, handle, context, clipboard, writes, last, flush } = setup({ clipboardFails: true });
  handle.gesture();
  term.osc(osc('needs a tap'));
  await flush();
  assert.equal(last().kind, 'tap');
  assert.equal(last().text, 'needs a tap');
  clipboard.fails = false; // inside the tap the browser allows it
  assert.equal(await context.clipboard.confirm(), true);
  assert.deepEqual(writes, ['needs a tap']);
  assert.equal(last(), null);
});

test('a write that fails inside the tap closes the bar with one error notice, by input mode', async () => {
  for (const [input, message] of [['touch', 'Could not copy. Use More, then Copy text, in the terminal menu'], ['pointer', 'Could not copy. Use More, then Copy text, in the terminal menu']]) {
    const { term, handle, context, notices, last } = setup({ clipboardFails: true, input });
    term.osc(osc('text'));
    assert.equal(await context.clipboard.confirm(), false);
    assert.equal(last(), null);
    assert.deepEqual(notices, [[message, 'error']]);
    // A refused page selection whose Copy on the bar fails ends the same way.
    context.clipboard.cancel();
    await handle.copy('selected');
    assert.equal(last().kind, 'tap');
    assert.equal(await context.clipboard.confirm(), false);
    assert.equal(last(), null);
    assert.deepEqual(notices, [[message, 'error'], [message, 'error']]);
  }
});

test('the preview is one line and bounded', () => {
  const { context } = setup();
  assert.equal(context.clipboard.previewOf('  a\n\tb  c \r\n'), 'a b c');
  assert.equal(context.clipboard.previewOf('x'.repeat(500)), `${'x'.repeat(120)}…`);
  assert.equal(context.clipboard.previewOf('中'.repeat(121)), `${'中'.repeat(120)}…`);
});

test('a page selection and a program copy after a gesture give the identical write, notice and bar', async () => {
  const runs = [];
  for (const source of ['page', 'program']) {
    const { term, handle, writes, notices, shown, flush } = setup();
    if (source === 'page') await handle.copy('same text');
    else { handle.gesture(); term.osc(osc('same text')); }
    await flush();
    runs.push({ writes, notices: [...notices], shown: [...shown] });
  }
  assert.deepEqual(runs[0], runs[1]);
  assert.deepEqual(runs[0], { writes: ['same text'], notices: [['Copied 9 characters', 'success']], shown: [] });
  // Refused by the browser: the same bar (kind tap, "Press Copy to finish copying") for both.
  const bars = [];
  for (const source of ['page', 'program']) {
    const { term, handle, notices, last, flush } = setup({ clipboardFails: true });
    if (source === 'page') await handle.copy('x');
    else { handle.gesture(); term.osc(osc('x')); }
    await flush();
    const { id, ...bar } = last();
    bars.push(bar);
    assert.deepEqual(notices, [], 'no notice while the bar waits');
  }
  assert.deepEqual(bars[0], bars[1]);
  assert.deepEqual(bars[0], { kind: 'tap', text: 'x', preview: 'x', chars: 1, ttl: 10000, holding: false, round: 0, translating: false, translation: null });
});

test('a page copy uses up the gesture, is ignored for a hidden terminal and merges with the program\'s copy of the same text', async () => {
  const { term, handle, context, writes, notices, shown, last, state, advance, flush } = setup();
  handle.gesture();
  await handle.copy('word');
  term.osc(osc('other'));
  await flush();
  assert.equal(last().kind, 'ask', 'the program cannot copy on the gesture the page copy used');
  context.clipboard.cancel();
  // The program copies the same text the page just copied (Claude Code with a forced selection, its pbcopy shim): one copy.
  advance(context.clipboard.DUPLICATE_WINDOW_MS + 1);
  await handle.copy('merged');
  handle.gesture();
  term.osc(osc('merged'));
  term.osc(osc('merged'));
  await flush();
  // And the other way round: the program first, then the page selects it.
  advance(context.clipboard.DUPLICATE_WINDOW_MS + 1);
  handle.gesture();
  term.osc(osc('first'));
  await handle.copy('first');
  await flush();
  assert.deepEqual(writes, ['word', 'merged', 'first']);
  assert.deepEqual(notices.map(([message]) => message), ['Copied 4 characters', 'Copied 6 characters', 'Copied 5 characters']);
  assert.equal(shown.length, 2, 'only the ask and its cancel');
  state.active = false;
  assert.equal(await handle.copy('hidden'), false);
  assert.equal(writes.length, 3);
});

test('mouse: copy on select when the button goes up; a plain click or an unchanged selection copies nothing; Cmd+C gives no second notice', async () => {
  const { term, handle, windowListeners, writes, notices, mouse, advance, flush } = setup({ input: 'pointer' });
  term.selection = '';
  mouse.down(); mouse.up(); // a plain click
  windowListeners.mouseup({ button: 0 }); // a button going up without a press on this terminal
  term.selection = 'dragged';
  windowListeners.mouseup({ button: 0 });
  await flush();
  assert.deepEqual(writes, []);
  mouse.down(); mouse.up(); // a drag, a double or triple click, an Option / Shift selection
  await flush();
  assert.deepEqual(writes, ['dragged']);
  assert.deepEqual(notices, [['Copied 7 characters', 'success']]);
  // Cmd+C on the text just copied: no second write or notice.
  term.key({ key: 'c', type: 'keydown', metaKey: true, preventDefault() {} });
  await flush();
  // A press that leaves the selection as it was (the scrollbar) copies nothing, even after the merge window.
  advance(5000);
  mouse.down(); mouse.up();
  await flush();
  assert.deepEqual(writes, ['dragged']);
  assert.equal(notices.length, 1);
  // A right button never copies.
  term.selection = 'right';
  mouse.down(2);
  windowListeners.mouseup({ button: 2 });
  windowListeners.mouseup({ button: 0 });
  await flush();
  assert.deepEqual(writes, ['dragged']);
  // A new selection copies; after the selection was cleared the same text copies again.
  term.selection = 'longer selection';
  mouse.down(); mouse.up();
  term.selection = '';
  mouse.down(); mouse.up();
  advance(5000);
  term.selection = 'longer selection';
  mouse.down(); mouse.up();
  await flush();
  assert.deepEqual(writes, ['dragged', 'longer selection', 'longer selection']);
  handle.dispose();
  assert.equal(windowListeners.mouseup, undefined, 'dispose removes the window listener');
});

test('Cmd+C on the text of a refused copy writes it inside the key press', async () => {
  const { term, clipboard, writes, notices, last, mouse, flush } = setup({ clipboardFails: true, input: 'pointer' });
  term.selection = 'refused';
  mouse.down(); mouse.up();
  await flush();
  assert.equal(last().kind, 'tap');
  clipboard.fails = false;
  term.key({ key: 'c', type: 'keydown', metaKey: true, preventDefault() {} });
  await flush();
  assert.deepEqual(writes, ['refused']);
  assert.equal(last(), null);
  assert.deepEqual(notices, [['Copied 7 characters', 'success']]);
});

test('replayed history, a hidden terminal and a disposed one never copy or ask', async () => {
  const { term, handle, context, writes, shown, state, flush, advance } = setup();
  handle.gesture();
  handle.writeHistory(osc('replayed'));
  state.active = false;
  term.osc(osc('hidden'));
  assert.equal(term.key({ key: 'c', type: 'keydown', metaKey: true }), true);
  await flush();
  assert.deepEqual(writes, []);
  assert.equal(shown.length, 0);
  state.active = true;
  advance(context.clipboard.GESTURE_WINDOW_MS + 1);
  term.osc(osc('asks'));
  assert.equal(shown.at(-1).kind, 'ask');
  handle.dispose();
  assert.equal(shown.at(-1), null, 'disposing drops its waiting request');
  assert.equal(term.disposed, true);
});

test('a request of a terminal that is hidden goes away, and confirm then writes nothing', async () => {
  const { term, handle, context, writes, last, state } = setup();
  term.osc(osc('waiting'));
  state.active = false;
  assert.equal(await context.clipboard.confirm(), false);
  assert.deepEqual(writes, []);
  assert.equal(last(), null);
  state.active = true;
  term.osc(osc('again'));
  handle.dismiss();
  assert.equal(last(), null);
});

test('untrusted DOM events are not gestures', async () => {
  const { term, document, writes, last, flush } = setup();
  const host = document.getElementById('host');
  const event = new document.defaultView.Event('pointerup');
  host.dispatchEvent(event); // a script event (isTrusted is false)
  term.osc(osc('scripted'));
  await flush();
  assert.deepEqual(writes, []);
  assert.equal(last().kind, 'ask');
});

test('the same text twice within 2 seconds is one copy (pbcopy shim and the program\'s own OSC 52)', async () => {
  const { term, handle, context, writes, notices, shown, last, advance, flush } = setup();
  handle.gesture();
  term.osc(osc('twice'));
  await flush();
  term.osc(osc('twice')); // the gesture is used up, but the duplicate neither writes again nor asks
  await flush();
  assert.deepEqual(writes, ['twice']);
  assert.equal(notices.filter(([message]) => message === 'Copied 5 characters').length, 1);
  assert.equal(shown.length, 0);
  // Without a gesture: one bar; the duplicate does not open another after Cancel either.
  advance(context.clipboard.DUPLICATE_WINDOW_MS + 1);
  term.osc(osc('asked'));
  term.osc(osc('asked'));
  assert.equal(shown.length, 1);
  context.clipboard.cancel();
  term.osc(osc('asked'));
  assert.equal(shown.length, 2, 'only the cancel was shown');
  assert.equal(last(), null);
  // After the window the same text is a new request.
  advance(context.clipboard.DUPLICATE_WINDOW_MS + 1);
  term.osc(osc('asked'));
  assert.equal(last().kind, 'ask');
  // Another text is never merged.
  context.clipboard.cancel();
  handle.gesture();
  term.osc(osc('other'));
  await flush();
  assert.deepEqual(writes, ['twice', 'other']);
});

// ── Paste: one clipboard read per tap (readClipboard / pickClipboard) ──
function pasteModule() {
  const context = vm.createContext({ TextDecoder, Uint8Array, atob, Promise, Response, Blob, Date, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(require.resolve('../public/js/terminal-clipboard.js'), 'utf8') + '\nthis.clipboard = TerminalClipboard;', context);
  return context.clipboard;
}
const item = parts => ({ types: Object.keys(parts), async getType(type) { if (!(type in parts)) throw new Error('NotFoundError'); return new Blob([parts[type]], { type }); } });
const recordingClipboard = ({ items, readFails, noRead, text } = {}) => {
  const calls = [];
  return {
    calls,
    clipboard: {
      ...(noRead ? {} : { read() { calls.push('read'); return readFails ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve(items || []); } }),
      readText() { calls.push('readText'); return Promise.resolve(text || ''); },
    },
  };
};

test('paste reads the clipboard once with read() and takes text/plain from the same items', async () => {
  const { readClipboard } = pasteModule();
  const { clipboard, calls } = recordingClipboard({ items: [item({ 'text/html': '<b>x</b>', 'text/plain': '中文 vim :wq\nline 2' })] });
  const reading = readClipboard(clipboard);
  assert.deepEqual(calls, ['read'], 'the read starts synchronously, inside the tap');
  const result = await reading;
  assert.equal(result.kind, 'text');
  assert.equal(result.text, '中文 vim :wq\nline 2');
  assert.deepEqual(calls, ['read'], 'readText is never called after read()');
});

test('paste prefers an image of any item over text', async () => {
  const { readClipboard } = pasteModule();
  const { clipboard, calls } = recordingClipboard({ items: [item({ 'text/plain': 'name.png' }), item({ 'image/png': 'PNGDATA' })] });
  const result = await readClipboard(clipboard);
  assert.equal(result.kind, 'image');
  assert.equal(result.type, 'image/png');
  assert.equal(await result.blob.text(), 'PNGDATA');
  assert.deepEqual(calls, ['read']);
});

test('a refused read() is reported as denied and does not fall back to readText', async () => {
  const { readClipboard } = pasteModule();
  const { clipboard, calls } = recordingClipboard({ readFails: true, text: 'never' });
  const result = await readClipboard(clipboard);
  assert.equal(result.kind, 'denied');
  assert.deepEqual(calls, ['read'], 'a second read would have no user gesture left on WebKit');
});

test('a read() that throws at once is denied, an empty clipboard is empty, no API is unsupported', async () => {
  const { readClipboard } = pasteModule();
  assert.equal((await readClipboard({ read() { throw new Error('SecurityError'); } })).kind, 'denied');
  assert.equal((await readClipboard(recordingClipboard({ items: [item({ 'text/html': '<i></i>' })] }).clipboard)).kind, 'empty');
  assert.equal((await readClipboard(recordingClipboard({ items: [item({ 'text/plain': '' })] }).clipboard)).kind, 'empty');
  assert.equal((await readClipboard(undefined)).kind, 'unsupported', 'plain HTTP has no navigator.clipboard');
  assert.equal((await readClipboard({})).kind, 'unsupported');
});

test('readText is used only when read() does not exist', async () => {
  const { readClipboard } = pasteModule();
  const { clipboard, calls } = recordingClipboard({ noRead: true, text: 'plain' });
  const result = await readClipboard(clipboard);
  assert.deepEqual({ kind: result.kind, text: result.text }, { kind: 'text', text: 'plain' });
  assert.deepEqual(calls, ['readText']);
  assert.equal((await readClipboard(recordingClipboard({ noRead: true, text: '' }).clipboard)).kind, 'empty');
});

// ---- The bar `copied` (a successful user copy offers Translate) and the Mac app's native write ----

test('a successful copy of text with a Latin letter shows the bar copied (title count, preview, Translate / Dismiss) instead of the notice', async () => {
  const env = setup();
  const host = withCopiedBar(env);
  const { term, handle, context, writes, notices, last, advance, flush } = env;
  handle.gesture();
  term.osc(osc('selected in Claude Code'));
  await flush();
  assert.deepEqual(writes, ['selected in Claude Code']);
  assert.deepEqual(notices, [], 'the bar is the notice');
  assert.deepEqual(plainText({ ...last(), id: 0 }), { id: 0, kind: 'copied', text: 'selected in Claude Code', preview: 'selected in Claude Code', chars: 23, ttl: 10000, holding: false, round: 0, translating: false, translation: null });
  // Translate and Copy translation work from it; the original is not written again.
  const answer = context.clipboard.translate();
  assert.deepEqual(host.calls, ['selected in Claude Code']);
  assert.equal(last().translating, true);
  host.settle(0, { text: '在 Claude Code 中选中' });
  assert.equal(await answer, true);
  assert.deepEqual(plainText([last().translation, last().ttl]), [{ state: 'done', text: '在 Claude Code 中选中' }, 30000]);
  assert.equal(await context.clipboard.confirmTranslation(), true);
  assert.deepEqual(writes, ['selected in Claude Code', '在 Claude Code 中选中']);
  assert.equal(last(), null);
  assert.deepEqual(notices.at(-1), ['Copied 17 characters', 'success']);
  // The same bar from a page selection; it has no Copy to press, Dismiss writes nothing and a timeout hides it like Dismiss.
  await handle.copy('page selection');
  assert.equal(last().kind, 'copied');
  assert.equal(await context.clipboard.confirm(), false, 'nothing to confirm on this bar');
  assert.notEqual(last(), null);
  context.clipboard.cancel();
  assert.equal(last(), null);
  await handle.copy('another selection');
  advance(10000);
  assert.equal(last(), null);
  assert.equal(writes.length, 4, 'only the copies themselves were written');
});

test('the bar copied is for text with a Latin letter only; other text and a page without translation keep the notice', async () => {
  const env = setup();
  withCopiedBar(env);
  const { handle, notices, shown, last, flush } = env;
  for (const text of ['12345 + 67', '中文内容', '——']) { await handle.copy(text); env.advance(2001); }
  await flush();
  assert.deepEqual(plainText(notices.map(item => item[0])), ['Copied 10 characters', 'Copied 4 characters', 'Copied 2 characters']);
  assert.equal(shown.filter(Boolean).length, 0);
  await handle.copy('a');
  assert.equal(last().kind, 'copied');
  assert.equal(last().chars, 1);
  // A host without translate (an old page) gets the notice as before.
  const bare = setup();
  await bare.handle.copy('hello');
  assert.deepEqual(bare.notices, [['Copied 5 characters', 'success']]);
  assert.equal(bare.shown.length, 0);
});

test('the same text within 2 seconds shows the bar copied once; a failed write still gives the bar tap', async () => {
  const env = setup();
  withCopiedBar(env);
  const { term, handle, context, shown, last, advance, flush } = env;
  handle.gesture();
  term.osc(osc('same words'));
  await flush();
  const id = last().id;
  term.osc(osc('same words')); // the pbcopy shim and the program's own OSC 52
  await handle.copy('same words');
  await flush();
  assert.equal(shown.length, 1);
  advance(context.clipboard.DUPLICATE_WINDOW_MS + 1);
  await handle.copy('same words');
  assert.notEqual(last().id, id, 'after the window it is a new copy and a new bar');
  const refused = setup({ clipboardFails: true });
  withCopiedBar(refused);
  await refused.handle.copy('refused text');
  assert.equal(refused.last().kind, 'tap');
});

test('Mac app: a program\'s copy of the foreground terminal is written at once through the app, with no gesture, and shows the bar copied', async () => {
  const env = setup({ macApp: true, foreground: true });
  withCopiedBar(env);
  const { term, context, writes, pasteboard, notices, last, advance, flush } = env;
  advance(60000); // no gesture for a long time
  term.osc(osc('selected inside Claude'));
  await flush();
  assert.deepEqual(pasteboard, ['selected inside Claude'], 'the app writes the pasteboard');
  assert.deepEqual(writes, [], 'not the web view clipboard, which refuses it outside a gesture');
  assert.deepEqual(notices, []);
  assert.equal(last().kind, 'copied');
  // Copy translation goes through the app too.
  const host = withTranslate(env);
  const answer = context.clipboard.translate();
  assert.deepEqual(host.calls, ['selected inside Claude']);
  host.settle(0, { text: '在 Claude 内选中' });
  await answer;
  await context.clipboard.confirmTranslation();
  assert.deepEqual(pasteboard, ['selected inside Claude', '在 Claude 内选中']);
});

test('Mac app: the person is not using the terminal (not foreground) or it is a browser: a program copy without a gesture still asks', async () => {
  const away = setup({ macApp: true, foreground: false });
  withCopiedBar(away);
  away.term.osc(osc('asked in the background'));
  await away.flush();
  assert.equal(away.last().kind, 'ask');
  assert.deepEqual(away.pasteboard, []);
  // A normal browser (no handler), even for the foreground terminal.
  const browser = setup({ macApp: false, foreground: true });
  withCopiedBar(browser);
  browser.advance(60000);
  browser.term.osc(osc('asked in a browser'));
  await browser.flush();
  assert.equal(browser.last().kind, 'ask');
  assert.deepEqual(browser.writes, []);
  assert.equal(await browser.context.clipboard.confirm(), true);
  assert.deepEqual(browser.writes, ['asked in a browser']);
  // A hidden terminal never copies, even in the app.
  const hidden = setup({ macApp: true, foreground: true });
  hidden.state.active = false;
  hidden.term.osc(osc('hidden'));
  await hidden.flush();
  assert.deepEqual(hidden.pasteboard, []);
  assert.equal(hidden.shown.length, 0);
});

test('Mac app: replayed history never copies, and a gesture copy is still written once per gesture', async () => {
  const env = setup({ macApp: true, foreground: true });
  withCopiedBar(env);
  env.handle.writeHistory(osc('replayed'));
  await env.flush();
  assert.deepEqual(env.pasteboard, []);
  env.handle.gesture();
  env.term.osc(osc('first one'));
  env.advance(2001);
  env.term.osc(osc('second one'));
  await env.flush();
  assert.deepEqual(env.pasteboard, ['first one', 'second one']);
});

test('a copy of a program without a terminal (a chat session) asks first, is written at once in the Mac app, and goes with its source', async () => {
  const env = setup();
  let active = true;
  const source = env.context.clipboard.source({ isActive: () => active });
  source.copy('git log -1');
  assert.equal(env.last().kind, 'ask');
  assert.equal(env.last().text, 'git log -1');
  assert.deepEqual(env.writes, []);
  source.dispose();
  assert.equal(env.last(), null);
  const mac = setup({ macApp: true });
  mac.context.clipboard.source({ isActive: () => active, foreground: () => true }).copy('now');
  await mac.flush();
  assert.deepEqual(mac.pasteboard, ['now']);
  active = false;
  const hidden = setup();
  hidden.context.clipboard.source({ isActive: () => active }).copy('no');
  assert.equal(hidden.shown.length, 0);
});
