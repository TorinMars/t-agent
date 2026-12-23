// The page's motion, measured in real Chromium through the DevTools protocol with every route mocked ("Motion" in
// docs/design/page-motion.md). At 390x844 with touch, three interactions: a destination switch (Settings from the bottom navigation and back
// to Sessions), a task removed from the open task list, and a task's sessions opened and closed.
//   (a) every animation of ours (`h5-motion:*`) changes only transform (scale, translate) and opacity, runs once and lasts at most 300ms; no animation
//       of the page (ours, MUI's or CSS) changes a size, a place, a margin, a shadow or a filter; each interaction plays what it should;
//   (b) once an interaction settled, no animation runs; then for 3 seconds of an idle page no animation starts and the browser lays out and paints
//       nothing (the DevTools Performance metrics, and Layout and Paint events of a trace);
//   (c) with `prefers-reduced-motion: reduce` nothing of ours moves or scales (a short fade at most) and no MUI transition moves;
//   (d) with the CPU slowed 4x (a mid-range phone): every animation of ours runs on the compositor (the trace's Animation events), and of the frames
//       that only compositor animations drove (the compositor's PipelineReporter events) at most MAX_DROPPED per interaction are dropped. Frames
//       dropped while the main thread builds the new screen (Settings' first drawing) are the screen's cost, not the motion's, and are printed only;
//   (e) on a hidden page a change of the list starts no animation;
//   (f) the two loops of a session's state border (the arc of a running one, the breathing border of one that waits for the person) are the only
//       animations that stay, change only transform and opacity, and are gone with reduced motion.
// H5_MOTION_REPORT=1 prints the numbers without the checks; H5_MOTION_PUBLIC=<dir> serves the page from another `public` folder (to measure a build
// without this motion: the numbers before and after). H5_SHOT_DIR=<dir> only saves a strip of frames of three interactions there (no checks).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const PUBLIC = process.env.H5_MOTION_PUBLIC ? path.resolve(process.env.H5_MOTION_PUBLIC) : path.join(root, 'public');
const REPORT_ONLY = process.env.H5_MOTION_REPORT === '1';
const SHOTS = process.env.H5_SHOT_DIR || '';
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const LOCAL_ID = '6c1d1c1e-0000-4000-8000-00000000000b';
const TASKS = Array.from({ length: 12 }, (_, index) => ({ id: index + 1, title: `Task ${String(index + 1).padStart(2, '0')}`, status: 'doing', work_dir: `/w/t${index + 1}`, archived_at: null }));
const MAX_MS = 300; // the longest animation of ours (MD2: a full-screen change on a phone)
const MAX_DROPPED = 2; // frames of compositor animations the compositor may drop per interaction at 4x (see (d) above): a busy test machine
const ALLOWED = new Set(['transform', 'scale', 'translate', 'opacity']);
const HEAVY = /^(width|height|top|left|right|bottom|inset|margin.*|padding.*|max[A-Z].*|min[A-Z].*|boxShadow|box-shadow|filter|backdropFilter|backdrop-filter)$/;
const pageErrors = [];
const removed = new Set(); // tasks removed by removeTask: the server leaves them out too, so a refresh does not bring them back

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
async function serve(route) {
  const url = new URL(route.request().url());
  const p = url.pathname;
  const method = route.request().method();
  if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(PUBLIC, 'h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(p)) {
    const file = path.join(PUBLIC, p);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
  }
  if (p === '/api/system/version') return json(route, { app_version: '2.200.0', boot_id: 'b1', engine_name: 'Phone', instance_id: LOCAL_ID });
  if (p === '/api/system/update-status' || p === '/api/system/check-update') return json(route, { status: 'current', local_version: '2.200.0', remote_version: '2.200.0', boot_id: 'b1', log: [] });
  if (p === '/api/remote-servers') return json(route, []);
  if (p === '/api/task-order') return json(route, { order: TASKS.map(item => `${LOCAL_ID}:${item.id}`), updated_at: 1 });
  if (p === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
  if (p === '/api/task-groups') return json(route, [{ key: 'doing', name: 'In progress', sort_order: 1 }]);
  if (p === '/api/tasks/terminal-activity' || p === '/api/tasks/terminal-subagents') return json(route, {});
  if (p === '/api/tasks' && method === 'GET') return json(route, url.searchParams.get('archived') === '1' ? [] : TASKS.filter(task => !removed.has(task.id)));
  const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
  if (terminals && method === 'GET') return json(route, [{ terminal_id: 'default', title: 'Shell' }, { terminal_id: `c${terminals[1]}`, title: 'Claude work', agent: 'claude' }, { terminal_id: `d${terminals[1]}`, title: 'Logs' }]);
  if (/\/terminal\/(ack|control)$/.test(p)) return json(route, {});
  if (p === '/api/attention' && method === 'GET') return json(route, { items: [], host: 'Phone' });
  return json(route, { error: 'not mocked' }, 404);
}

// Before the page's scripts: fake sockets, and the sampler. While it is on, every animation frame records the frame's time and every animation the
// document has (ours carry an `h5-motion:` id), with what it animates, its duration and its iterations.
function instrument() {
  window.sockets = [];
  window.WebSocket = class {
    constructor(url) { this.url = url; this.readyState = 0; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
    send() {}
    close() { this.readyState = 3; }
  };
  window.WebSocket.OPEN = 1;
  window.WebSocket.CONNECTING = 0;
  const SKIP = new Set(['offset', 'easing', 'composite', 'computedOffset']);
  const sampler = { on: false, seen: new Map(), frames: [] };
  const name = el => (!el ? '' : `${el.tagName ? el.tagName.toLowerCase() : el.type || '?'}${el.id ? `#${el.id}` : ''}${el.classList && el.classList.length ? `.${[...el.classList].slice(0, 3).join('.')}` : ''}${el.dataset && (el.dataset.ref || el.dataset.session) ? `[${el.dataset.ref || el.dataset.session}]` : ''}`);
  const describe = animation => {
    const effect = animation.effect;
    const props = new Set();
    try { for (const frame of effect.getKeyframes()) for (const key of Object.keys(frame)) if (!SKIP.has(key)) props.add(key); } catch { /* no keyframes */ }
    if (animation.transitionProperty) props.add(animation.transitionProperty);
    const timing = effect ? effect.getTiming() : {};
    const frames = (() => { try { return effect.getKeyframes(); } catch { return []; } })();
    return {
      id: animation.id || '', kind: animation.constructor.name, state: animation.playState, props: [...props], duration: Number(timing.duration) || 0, iterations: timing.iterations,
      target: name(effect && effect.target), transforms: frames.some(frame => frame.transform && frame.transform !== 'none' || frame.scale && frame.scale !== '1' || frame.translate),
    };
  };
  const tick = time => {
    if (!sampler.on) return;
    sampler.frames.push(time);
    for (const animation of document.getAnimations()) if (!sampler.seen.has(animation)) sampler.seen.set(animation, describe(animation));
    requestAnimationFrame(tick);
  };
  window.__motion = {
    start() { sampler.seen.clear(); sampler.frames = []; sampler.on = true; requestAnimationFrame(tick); },
    stop() { sampler.on = false; return { animations: [...sampler.seen.values()], frames: sampler.frames }; },
    running: () => document.getAnimations().filter(animation => animation.playState === 'running').map(describe),
  };
}

const settle = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))));
const METRICS = ['TaskDuration', 'ScriptDuration', 'LayoutCount', 'LayoutDuration', 'RecalcStyleCount', 'RecalcStyleDuration'];
async function metrics(cdp) {
  const { metrics: list } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(list.filter(item => METRICS.includes(item.name)).map(item => [item.name, item.value]));
}
const diff = (a, b) => Object.fromEntries(METRICS.map(key => [key, key.endsWith('Duration') ? Math.round((b[key] - a[key]) * 1000) : b[key] - a[key]]));

// The compositor's own account of every frame it made (PipelineReporter events of a trace): presented, dropped, or presented without the main
// thread's part (partial); and whether a compositor or a main-thread animation drove it.
const FRAME_CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'blink.animations', 'benchmark', 'cc'];
function framesOf(events) {
  const frames = events.filter(event => event.name === 'PipelineReporter' && event.ph === 'b' && event.args && event.args.frame_reporter);
  const report = frames.map(event => event.args.frame_reporter);
  const made = report.filter(frame => frame.state !== 'STATE_NO_UPDATE_DESIRED');
  const animated = made.filter(frame => frame.has_compositor_animation || frame.has_main_animation);
  return {
    made: made.length, animated: animated.length, mainAnimated: made.filter(frame => frame.has_main_animation).length,
    dropped: made.filter(frame => frame.state === 'STATE_DROPPED').length, partial: made.filter(frame => frame.state === 'STATE_PRESENTED_PARTIAL').length,
    animatedDropped: animated.filter(frame => frame.state === 'STATE_DROPPED').length,
    // Frames that only compositor animations drove (ours are such): dropped ones are the stutter of our motion itself, not of the work around it.
    compositorDropped: animated.filter(frame => frame.has_compositor_animation && !frame.has_main_animation && frame.state === 'STATE_DROPPED').length,
  };
}
async function traced(browser, page, run) {
  const file = path.join(require('node:os').tmpdir(), `h5-motion-${process.pid}-${Date.now()}.json`);
  await browser.startTracing(page, { path: file, categories: FRAME_CATEGORIES });
  try { await run(); } finally { await browser.stopTracing(); }
  const events = JSON.parse(fs.readFileSync(file, 'utf8')).traceEvents || [];
  fs.rmSync(file, { force: true });
  const count = name => events.filter(event => event.name === name).length;
  // The Animation events: one per animation, `compositeFailed` 0 when the compositor runs it alone (else a mask of the reasons it cannot).
  const animations = new Map();
  for (const event of events) {
    if (event.name !== 'Animation' || !event.args || !event.args.data) continue;
    const key = (event.id2 && event.id2.local) || event.id;
    animations.set(key, { ...(animations.get(key) || {}), ...event.args.data });
  }
  const notComposited = [...animations.values()].filter(item => item.compositeFailed).map(item => ({ name: item.displayName, node: item.nodeName, failed: item.compositeFailed, props: item.unsupportedProperties }));
  const played = [...animations.values()].map(item => `${item.displayName || item.nodeName || '?'}${item.compositeFailed ? ' (main thread)' : ''}`);
  return { frames: framesOf(events), layout: count('Layout'), paint: count('Paint'), styles: count('UpdateLayoutTree'), notComposited, played };
}

// One interaction, `windowMs` long from the action: the animations the sampler saw, the frames of the trace, the main thread's time.
// `sample`: the sampler reads the animations every frame, which makes the main thread tick them: it is off where frames are counted.
async function measure(browser, page, cdp, label, action, { windowMs = 700, sample = true } = {}) {
  await settle(page);
  const before = await metrics(cdp);
  let sampled = null;
  const trace = await traced(browser, page, async () => {
    if (sample) await page.evaluate(() => window.__motion.start());
    const started = Date.now();
    await action();
    const rest = windowMs - (Date.now() - started);
    if (rest > 0) await page.waitForTimeout(rest);
    sampled = sample ? await page.evaluate(() => window.__motion.stop()) : { animations: [] };
  });
  const after = await metrics(cdp);
  return { label, animations: sampled.animations, ...trace.frames, layout: trace.layout, paint: trace.paint, notComposited: trace.notComposited, played: trace.played, main: diff(before, after) };
}

// A strip of frames of one interaction at phone size (H5_SHOT_DIR), for a person to look at; not measured. The page's animations run at 4% of
// their speed (DevTools' Animation.setPlaybackRate) so that screenshots catch their steps; the frames are put side by side in one picture.
const STRIP_FRAMES = 6;
async function strip(browser, page, cdp, dir, label, action) {
  fs.mkdirSync(dir, { recursive: true });
  await settle(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.04 });
  const shots = [];
  try {
    await action();
    for (let index = 0; index < STRIP_FRAMES; index++) {
      shots.push((await page.screenshot()).toString('base64'));
      await page.waitForTimeout(900);
    }
  } finally { await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 }); }
  const sheet = await browser.newPage({ viewport: { width: 200 * STRIP_FRAMES + 8 * (STRIP_FRAMES + 1), height: 450 } });
  await sheet.setContent(`<body style="margin:0;background:#444;display:flex;gap:8px;padding:8px">${shots.map(data => `<img src="data:image/png;base64,${data}" style="width:200px;height:433px">`).join('')}</body>`);
  await sheet.screenshot({ path: path.join(dir, `${label}.png`) });
  await sheet.close();
  await page.waitForTimeout(600);
}
async function strips(browser, dir) {
  const { context, page, cdp } = await openPhone(browser, 'no-preference');
  await closeTasks(page);
  await page.locator('#h5-bnav-settings').tap();
  await page.locator('#h5-settings').waitFor();
  await page.locator('#h5-bnav-sessions').tap();
  await page.waitForFunction(() => !document.getElementById('h5-settings'));
  await page.waitForTimeout(400);
  await strip(browser, page, cdp, dir, 'destination-switch', () => page.locator('#h5-bnav-settings').tap());
  await page.locator('#h5-bnav-sessions').tap();
  await page.waitForFunction(() => !document.getElementById('h5-settings'));
  await tasksOpen(page);
  await strip(browser, page, cdp, dir, 'expand', () => taskItem(page, 'Task 01').tap());
  await strip(browser, page, cdp, dir, 'list-remove', () => removeTask(page, 2));
  await context.close();
  console.log(`Strips of frames in ${dir}`);
}

async function openPhone(browser, reducedMotion) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(instrument);
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, serve);
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(count => document.querySelectorAll('#h5-tasks .h5-task[data-ref]').length === count, TASKS.length);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  return { context, page, cdp };
}

const tasksOpen = async page => {
  if (!(await page.evaluate(() => Boolean(window.H5UI.get().tasksOpen)))) await page.locator('#h5-open-tasks').tap();
  await page.waitForFunction(() => window.H5UI.get().tasksOpen && !document.querySelector('#h5-tasks')?.closest('[aria-hidden="true"]'));
  await page.waitForTimeout(400); // the drawer's own slide
};
const closeTasks = async page => {
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await page.waitForTimeout(400);
};
// A task leaves the list (as when it is archived on another device): the list is set without it.
const removeTask = (page, id) => (removed.add(id), page.evaluate(gone => {
  const list = window.H5UI.get().taskList;
  window.H5UI.set({ taskList: { ...list, tasks: list.tasks.filter(task => String(task.id) !== String(gone)) } });
}, id));
const taskItem = (page, title) => page.locator('#h5-tasks .h5-task-item', { hasText: title });
const sessionsShown = (page, title, on) => page.waitForFunction(([name, want]) => Boolean(document.querySelector(`#h5-tasks .h5-terminal-list[aria-label="${name}"] .h5-terminal-row`)) === want, [title, on]);

// The three interactions, measured; `throttle` slows the CPU for them.
async function interactions(browser, { reducedMotion, throttle = 1, sample = true }) {
  removed.clear();
  const { context, page, cdp } = await openPhone(browser, reducedMotion);
  await closeTasks(page);
  // The Settings chunk is loaded once first, so the measured switch is the switch itself and not the download of its code.
  await page.locator('#h5-bnav-settings').tap();
  await page.locator('#h5-settings').waitFor();
  await page.locator('#h5-bnav-sessions').tap();
  await page.waitForFunction(() => !document.getElementById('h5-settings'));
  await page.waitForTimeout(400);
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  const results = [];
  const settled = {};
  const step = async (label, action, done) => {
    results.push(await measure(browser, page, cdp, label, action, { sample }));
    if (done) await done();
    await page.waitForTimeout(600);
    settled[label] = await page.evaluate(() => window.__motion.running());
  };
  await step('destination-in', async () => { await page.locator('#h5-bnav-settings').tap(); await page.locator('#h5-settings').waitFor(); });
  await step('destination-out', () => page.locator('#h5-bnav-sessions').tap(), () => page.waitForFunction(() => !document.getElementById('h5-settings')));
  await tasksOpen(page);
  await step('list-remove', () => removeTask(page, 3));
  await step('expand', async () => { await taskItem(page, 'Task 01').tap(); await sessionsShown(page, 'Task 01', true); });
  await step('collapse', async () => { await taskItem(page, 'Task 01').tap(); await sessionsShown(page, 'Task 01', false); });
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  return { context, page, cdp, results, settled };
}

const ours = animation => animation.id.startsWith('h5-motion:');
const summary = result => `${result.label}: ${result.made} frames (${result.animated} animated, ${result.mainAnimated} by the main thread), ${result.dropped} dropped (${result.animatedDropped} animated, ${result.compositorDropped} of compositor animations), ${result.partial} partial; layout ${result.layout}, paint ${result.paint}; not composited ${JSON.stringify(result.notComposited)}; main thread ${result.main.TaskDuration}ms (script ${result.main.ScriptDuration}ms, layout ${result.main.LayoutCount}x ${result.main.LayoutDuration}ms, style ${result.main.RecalcStyleCount}x ${result.main.RecalcStyleDuration}ms); traced: ${(result.played || []).join(', ')}; ours: ${result.animations.filter(ours).map(a => `${a.id.slice(10)} ${a.props.join('+')} ${a.duration}ms`).join(', ') || 'none'}`;

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  if (SHOTS) { try { await strips(browser, path.resolve(SHOTS)); } finally { await browser.close(); } return; }
  try {
    // ── (a), (b), (e): motion on, the CPU at full speed ──
    const run = await interactions(browser, { reducedMotion: 'no-preference' });
    for (const result of run.results) { console.log(`[motion] ${summary(result)}`); if (process.env.H5_MOTION_DEBUG) for (const a of result.animations) console.log("   ", JSON.stringify(a)); }
    const all = run.results.flatMap(result => result.animations.map(animation => ({ ...animation, during: result.label })));
    if (!REPORT_ONLY) {
      for (const animation of all.filter(ours)) {
        assert.deepEqual(animation.props.filter(prop => !ALLOWED.has(prop)), [], `${animation.id} on ${animation.target} animates only transform and opacity: ${animation.props}`);
        assert.ok(animation.duration > 0 && animation.duration <= MAX_MS, `${animation.id} lasts at most ${MAX_MS}ms: ${animation.duration}`);
        assert.equal(animation.iterations, 1, `${animation.id} runs once`);
      }
      for (const animation of all) {
        assert.ok(animation.iterations !== Infinity || animation.target.includes('MuiCircularProgress'), `nothing loops during ${animation.during}: ${JSON.stringify(animation)}`);
        const heavy = animation.props.filter(prop => HEAVY.test(prop));
        assert.deepEqual(heavy, [], `no layout, shadow or filter animation during ${animation.during}: ${JSON.stringify(animation)}`);
      }
      const played = label => run.results.find(result => result.label === label).animations.filter(ours).map(animation => animation.id.slice('h5-motion:'.length));
      // Settings is a top layer: it slides down with MUI's Drawer (a CSS transition of `transform`, not one of ours).
      assert.ok(all.some(animation => animation.during === 'destination-in' && animation.props.includes('transform')), 'Settings slides down as a top layer (transform)');
      assert.ok(played('list-remove').includes('row-exit') && played('list-remove').includes('row-move'), `a removed row fades out and the rows below move up: ${played('list-remove')}`);
      assert.ok(played('expand').includes('row-enter') && played('expand').includes('row-move'), `opened sessions fade in and the tasks below move down: ${played('expand')}`);
      assert.ok(played('collapse').includes('row-exit') && played('collapse').includes('row-move'), `closed sessions fade out and the tasks below move up: ${played('collapse')}`);
      // (b) settled: nothing runs.
      for (const [label, running] of Object.entries(run.settled)) assert.deepEqual(running, [], `nothing runs once ${label} settled`);
    }
    // (b) an idle page: no animation, no layout, no paint for 3 seconds.
    const idleBefore = await metrics(run.cdp);
    const trace = await traced(browser, run.page, () => run.page.waitForTimeout(3000));
    const idle = diff(idleBefore, await metrics(run.cdp));
    const idleRunning = await run.page.evaluate(() => window.__motion.running());
    console.log(`[motion] idle 3s: ${JSON.stringify({ trace, layouts: idle.LayoutCount, styles: idle.RecalcStyleCount, running: idleRunning.length })}`);
    if (!REPORT_ONLY) {
      assert.deepEqual(idleRunning, [], 'an idle page runs no animation');
      assert.equal(idle.LayoutCount, 0, `an idle page lays out nothing: ${JSON.stringify(idle)}`);
      assert.equal(trace.layout, 0, `an idle page has no Layout event: ${JSON.stringify(trace)}`);
      assert.equal(trace.paint, 0, `an idle page paints nothing: ${JSON.stringify(trace)}`);
      assert.equal(trace.frames.animated, 0, `an idle page makes no animation frame: ${JSON.stringify(trace)}`);
    }
    // (e) a hidden page: the list changes, nothing animates.
    await run.page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    });
    const hidden = await measure(browser, run.page, run.cdp, 'hidden-remove', () => removeTask(run.page, 5));
    console.log(`[motion] ${summary(hidden)}`);
    if (!REPORT_ONLY) assert.deepEqual(hidden.animations.filter(ours), [], 'a hidden page starts no animation of ours');
    await run.context.close();

    // ── (c) reduced motion: nothing of ours moves or scales, no MUI transition moves ──
    const reduced = await interactions(browser, { reducedMotion: 'reduce' });
    for (const result of reduced.results) console.log(`[reduced] ${summary(result)}`);
    if (!REPORT_ONLY) {
      for (const result of reduced.results) {
        for (const animation of result.animations) {
          if (ours(animation)) assert.equal(animation.transforms, false, `with reduced motion ${animation.id} only fades: ${JSON.stringify(animation)}`);
          else assert.ok(!animation.transforms || animation.target.includes('MuiCircularProgress'), `with reduced motion nothing moves during ${result.label}: ${JSON.stringify(animation)}`);
        }
      }
    }
    await reduced.context.close();

    // ── (d) the CPU slowed 4x: long frames during each interaction ──
    const slow = await interactions(browser, { reducedMotion: 'no-preference', throttle: 4, sample: false });
    for (const result of slow.results) console.log(`[4x] ${summary(result)}`);
    if (!REPORT_ONLY) {
      for (const result of slow.results) {
        assert.deepEqual(result.notComposited.filter(item => String(item.name).startsWith('h5-motion:')), [], `at 4x, every animation of ours in ${result.label} runs on the compositor`);
        assert.ok(result.compositorDropped <= MAX_DROPPED, `at 4x, ${result.label} drops at most ${MAX_DROPPED} frames of its compositor animations: ${summary(result)}`);
      }
    }
    await slow.context.close();

    // ── (f) the loops of the session states ──
    removed.clear();
    const busy = await openPhone(browser, 'no-preference');
    await tasksOpen(busy.page);
    await taskItem(busy.page, 'Task 01').tap();
    await sessionsShown(busy.page, 'Task 01', true);
    // The pushed activity: one session runs, one waits for the person, one is open and quiet.
    const snapshot = { activity: { 1: { default: 'running', c1: 'done' } }, subagents: {}, live: { 1: ['default', 'c1', 'd1'] } };
    await busy.page.waitForFunction(value => window.activityStream.push('/api/tasks/terminal-activity/stream', value), snapshot);
    const loops = () => busy.page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running').map(animation => ({
      name: animation.animationName || animation.id, loops: animation.effect.getTiming().iterations === Infinity,
      props: [...new Set(animation.effect.getKeyframes().flatMap(frame => Object.keys(frame)))].filter(key => !['offset', 'easing', 'composite', 'computedOffset'].includes(key)),
    })));
    await busy.page.locator('#h5-tasks .h5-terminal-row .h5-ind[data-look="need"]').waitFor();
    await busy.page.waitForTimeout(800); // the rows' own entrance is over
    const running = await loops();
    if (!REPORT_ONLY) {
      assert.deepEqual([...new Set(running.map(animation => animation.name))].sort(), ['h5-ind-breathe', 'h5-ind-turn'], `only the two loops stay: ${JSON.stringify(running)}`);
      for (const animation of running) {
        assert.ok(animation.loops, `${animation.name} loops while its state lasts`);
        assert.deepEqual(animation.props.filter(prop => !ALLOWED.has(prop)), [], `${animation.name} animates only transform and opacity`);
      }
    }
    await busy.page.emulateMedia({ reducedMotion: 'reduce' });
    await busy.page.waitForTimeout(300);
    if (!REPORT_ONLY) assert.deepEqual((await loops()).filter(animation => animation.loops), [], 'with reduced motion no border moves');
    await busy.context.close();

    assert.deepEqual(pageErrors, [], 'no browser runtime errors');
    console.log('Page motion: transform and opacity only, finite and short, nothing after it settles or on an idle or hidden page, fades only with reduced motion, smooth at 4x: passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
