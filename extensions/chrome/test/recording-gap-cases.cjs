// The cases of "Early actions" in docs/design/browser-recording.md: each opens a recording, sends the page to the slow page of
// recording-gap-harness.cjs in one way, and has the person click #b and type into #f as soon as they exist. Every case runs with both
// modes of the slow page (`script`: DOMContentLoaded and load late; `img`: DOMContentLoaded early, load late) and ends with the same
// assertions: the click and the typed text are in the recording, with the right tab and `source: 'user'`.
const assert = require('node:assert/strict');
const { early, delay, SLOW } = require('./recording-gap-harness.cjs');
const results = [];
// Opens a recorded tab on /start (a fast page with the links and forms that lead to the slow page) and waits until it is usable.
async function openStart(h, m, c, extra = {}) {
  const opened = await h.ok('tabs.open', { url: `${h.base}/start?m=${m}&case=${c}`, active: true, record: {}, ...extra });
  await h.ok('page.wait', { tab_id: opened.tab.tab_id, selector: '#go' });
  await delay(300);
  return opened;
}
async function tabOf(h, recordingId, n = 20) {
  for (let i = 0; i < 60; i++) {
    const e = h.events.find(x => x.event === 'tab.opened' && x.data.recording_id === recordingId);
    if (e) return e.data.tab_id;
    await delay(50);
  }
  return null;
}
// Stops the recording and judges it. `tab` is the tab the person's actions must be attributed to.
async function judge(h, label, m, c, recordingId, tab, acted, closeTabs) {
  await delay(1500);
  const stopped = await h.ok('record.stop', { recording_id: recordingId });
  const items = h.itemsOf(recordingId);
  const r = early(items, tab, acted, `/slow?m=${m}&case=${c}`);
  const row = { case: label, mode: m, person_saw: acted?.ready_state, click: r.click, typed: r.typed, first_char: r.first_char, recorder: r.recorder, items: stopped.items };
  results.push(row);
  console.log(`GAP ${JSON.stringify(row)}`);
  h.release();
  for (const id of closeTabs) await h.cmd('tabs.close', { tab_id: id, auto: true });
  assert(acted && !acted.error, `the person could act: ${JSON.stringify(acted)}`);
  assert(r.recorder, 'the recording says when the page recorder was listening in that document');
  // The click is the fastest a person could be: it is kept when the recorder was listening before it, and when it was not, the recorder
  // item shows why (it names the moment the recorder began).
  if (acted.clicked_at > r.recorder.at_ms + 2) assert(r.click, `the click after the recorder began is in the recording (${label}, ${m}): ${JSON.stringify(row)}`);
  // The typing comes 300 ms later: that must always be kept.
  assert(r.typed && r.first_char, `the early typing is in the recording (${label}, ${m}): ${JSON.stringify(row)}`);
  return r;
}
const cases = {
  // (a) tabs.open with record: the first document of the recording.
  a: (h, m) => async () => {
    const [opened, acted] = await Promise.all([
      h.ok('tabs.open', { url: `${h.base}${SLOW(m, 'a')}`, active: true, record: {} }),
      h.person(`${h.base}/slow?m=${m}&case=a`)
    ]);
    await judge(h, 'a open --record', m, 'a', opened.recording_id, opened.tab.tab_id, acted, [opened.tab.tab_id]);
  },
  // (b) the same in its own window, in front.
  b: (h, m) => async () => {
    const [opened, acted] = await Promise.all([
      h.ok('tabs.open', { url: `${h.base}${SLOW(m, 'b')}`, record: {}, window: 'front' }),
      h.person(`${h.base}/slow?m=${m}&case=b`)
    ]);
    await judge(h, 'b own window', m, 'b', opened.recording_id, opened.tab.tab_id, acted, [opened.tab.tab_id]);
  },
  // (c) record.start on a tab that is loading the slow page.
  c: (h, m) => async () => {
    const tab = (await h.ok('tabs.open', { url: `${h.base}/plain` })).tab.tab_id;
    await delay(300);
    const started = h.setup.evaluate(([id, url]) => chrome.tabs.update(id, { url }).then(() => 1), [tab, `${h.base}${SLOW(m, 'c')}`]).then(() => h.ok('record.start', { tab_id: tab }));
    const [rec, acted] = await Promise.all([started, h.person(`${h.base}/slow?m=${m}&case=c`)]);
    await judge(h, 'c record.start while loading', m, 'c', rec.recording_id, tab, acted, [tab]);
  },
  // (d) a link with target=_blank in a recorded tab, then the person acts in the new tab.
  d: (h, m) => async () => {
    const opened = await openStart(h, m, 'd');
    const [, acted] = await Promise.all([h.ok('input.click', { tab_id: opened.tab.tab_id, target: { selector: '#blank' } }), h.person(`${h.base}/slow?m=${m}&case=d`)]);
    const tab = await tabOf(h, opened.recording_id);
    assert(Number.isInteger(tab), 'the new tab joined the recording');
    await judge(h, 'd target=_blank', m, 'd', opened.recording_id, tab, acted, [tab, opened.tab.tab_id]);
  },
  // (e) window.open popup.
  e: (h, m) => async () => {
    const opened = await openStart(h, m, 'e');
    const [, acted] = await Promise.all([h.ok('input.click', { tab_id: opened.tab.tab_id, target: { selector: '#pop' } }), h.person(`${h.base}/slow?m=${m}&case=e`)]);
    const tab = await tabOf(h, opened.recording_id);
    assert(Number.isInteger(tab), 'the popup joined the recording');
    await judge(h, 'e window.open popup', m, 'e', opened.recording_id, tab, acted, [tab, opened.tab.tab_id]);
  },
  // (f) a navigation of the recorded tab: a link click (f1) and location.assign (f2).
  f1: (h, m) => async () => navigation(h, m, 'f1', 'f1 link click', '#go'),
  f2: (h, m) => async () => navigation(h, m, 'f2', 'f2 location.assign', '#assign'),
  // (g) a redirect chain, (h) a form submit.
  g: (h, m) => async () => navigation(h, m, 'g', 'g redirect chain', '#chain'),
  h: (h, m) => async () => navigation(h, m, 'h', 'h form submit', '#sub')
};
async function navigation(h, m, c, label, selector) {
  const opened = await openStart(h, m, c);
  const [, acted] = await Promise.all([h.ok('input.click', { tab_id: opened.tab.tab_id, target: { selector } }), h.person(`${h.base}/slow?m=${m}&case=${c}`)]);
  await judge(h, label, m, c, opened.recording_id, opened.tab.tab_id, acted, [opened.tab.tab_id]);
}
// Registers the named cases for both modes of the slow page.
function register(t, h, names) {
  return (async () => {
    for (const name of names) for (const m of ['script', 'img']) await t.test(`${name} (${m})`, { timeout: 40000 }, cases[name](h, m));
  })();
}
module.exports = { cases, register, results, openStart, tabOf, judge };
