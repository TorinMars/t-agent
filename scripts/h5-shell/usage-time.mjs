// Page time ("Page time" in docs/design/usage-time-page.md): the small part of the first screen. It reads the switch "Record time"
// (`state.usageTimeRecording`: null until GET /api/usage-time/settings answered, then true or false; the Settings tab Time sets it) and loads the
// beat sender (usage-time-sender.mjs, a chunk of its own) only while it is on. It keeps the time of the last activity until then, so the sender
// starts with it.
// - A page that is framed (an embed) does nothing at all.
// The same as usage-beats.mjs `ACTIVITY` (test/h5-usage-beats.test.js checks it); not imported, so the sender chunk stays its own.
export const ACTIVITY = ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel'];

export function startUsageTime(ui, { doc = document, win = window, url = '/api/usage-time', now = () => Date.now(), load = () => import('./usage-time-sender.mjs') } = {}) {
  const framed = (() => { try { return win.top !== win; } catch { return true; } })();
  if (framed) return null; // an embed: nothing is measured
  let last = 0;
  let early = true; // until the sender is there
  for (const type of ACTIVITY) doc.addEventListener(type, () => { if (early) last = now(); }, { capture: true, passive: true });
  let loading = null;
  const start = () => {
    if (loading) return loading;
    loading = load().then(module => { early = false; return module.startSender(ui, { doc, win, url, now, last }); }).catch(() => { loading = null; return null; });
    return loading;
  };
  ui.subscribe(() => { if (ui.get().usageTimeRecording === true) void start(); });
  // The switch: read once the first screen is up, and again when the page comes back after ten minutes or more (it may have changed elsewhere).
  let checked = 0;
  const read = () => {
    checked = now();
    win.fetch(`${url}/settings`, { headers: { 'X-Requested-With': 'XMLHttpRequest' } }).then(res => (res.ok ? res.json() : null))
      .then(answer => ui.set({ usageTimeRecording: Boolean(answer && answer.usage_time_record) }), () => ui.set({ usageTimeRecording: false }));
  };
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible' && now() - checked > 600000) read(); });
  win.setTimeout(read, 1500);
  return { start };
}
