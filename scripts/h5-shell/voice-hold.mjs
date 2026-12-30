// A press on a microphone of the session's input ("The choice bubbles of the microphone" in docs/design/page-terminal-and-bottom-bar.md): holding it records,
// the choice bubbles come out around it, and where the pointer is let go says what happens with the spoken text. One controller for every microphone: the
// page's own button (`#h5-voice`: the phone's bar, the chat composer and the classic bar of a computer), whose presses public/js/voice-input.js hands over
// with the event `voice-press`, and a control that stands for it (`[data-voice-mic]`, the input line's mic), which calls `pressMic` from its pointerdown.
// The rules are pure (voice-bubbles.mjs), the drawing is VoiceBubbles.jsx, the recording is voice-input.js (`button.voiceInput`).
import { useSyncExternalStore } from 'react';
import { api, t } from './common.jsx';
import { voiceTranslation } from './input-block.mjs';
import { keyTick } from './Osk.jsx';
import { PLAIN_OUTCOME, VOICE, bubbleList, micTitle, pickNext, releaseAction } from './voice-bubbles.mjs';

// phase: 'idle', 'hold' (a microphone is held down) or 'tap' (a hands-free recording: the bubbles stay and are clicked). mic: the element the bubbles are
// drawn at. shown: the bubbles and the listening line are drawn. pick: 'mic', 'cancel' or the id of the bubble the held pointer is on. rec: the state of
// voice-input.js. sending: let go, waiting for the last words before the outcome. since: when the microphone went live (ms), 0 before.
const IDLE = Object.freeze({ phase: 'idle', mic: null, shown: false, pick: 'mic', bubbles: [], translation: null, rec: 'idle', sending: false, since: 0 });
let state = IDLE;
const listeners = new Set();
function set(patch) {
  const next = { ...state, ...patch };
  if (patch.translation !== undefined && patch.translation !== state.translation) next.bubbles = bubbleList(next.translation);
  state = next;
  for (const listener of [...listeners]) listener();
}
export const voiceHold = { get: () => state, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
export const useVoiceHold = () => useSyncExternalStore(voiceHold.subscribe, voiceHold.get, voiceHold.get);

let ui = null; // the page's store (entry.jsx `H5UI`)
let hold = null; // the press that is down: { mic, control, pointerId, at, target, tap, timer, off }
let rects = []; // the bubbles as drawn (VoiceBubbles.jsx tells), for the pick
let awayRect = null; // and the "Slide away" label
let pending = 0; // the outcome that still counts
let known = null; // the Translation settings as last read: the bubbles of the next press are there at once
const guards = new Set(); // each answers whether an outcome may still be done (the input line: not folded, no question)

const mainButton = () => document.getElementById('h5-voice');
const recording = () => { const button = mainButton(); return (button && button.voiceInput) || null; };
const box = () => document.getElementById('h5-translate-input');
const focusBox = () => { const input = box(); if (input && document.activeElement !== input) input.focus({ preventScroll: true }); };
const pointer = () => Boolean(ui && ui.get().input === 'pointer');
const shownSession = () => { const at = ui && ui.get().shownTarget; return at ? [at.sourceKey, at.taskId, at.terminalId].join('/') : ''; };
const drawn = node => Boolean(node && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
// The microphone a recording that was started elsewhere (the keyboard, a menu) is shown at: a control that stands for the button, else the button.
const anchor = () => [...document.querySelectorAll('[data-voice-mic]'), mainButton()].find(drawn) || null;
const rectOf = node => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };

export function setBubbleRects(next, away = null) { rects = next; awayRect = away; }
export function addVoiceGuard(guard) { guards.add(guard); return () => guards.delete(guard); }

// Read at each press, so the bubbles follow the settings; a read that fails leaves the microphone without bubbles.
function readTranslation() {
  const asked = state.mic;
  void api('GET', '/api/translate/config').then(voiceTranslation, () => null).then(value => {
    known = value;
    if (value && ui && ui.actions.refreshSendFirst) void ui.actions.refreshSendFirst();
    if (state.phase !== 'idle' && state.mic === asked) set({ translation: value });
  });
}

// The page's button says which of its looks the bubbles replace (voice-input.js: no floating wave), and its tooltip says what a press does.
function mark() {
  const button = mainButton();
  if (!button) return;
  button.toggleAttribute('data-voice-choices', state.phase !== 'idle');
  const title = micTitle(ui && ui.get().voiceRelease, pointer(), state.rec !== 'idle');
  if (button.title !== t(title)) button.title = t(title);
}

function setPick(next) {
  if (!hold || next === state.pick) return;
  hold.mic.toggleAttribute('data-voice-cancel', next === 'cancel');
  if (next !== 'mic' && next !== 'cancel') keyTick(); // a tick on entering a bubble
  set({ pick: next });
}

// The press is over: its listeners, its timer and the pointer go. The recording is not touched.
function drop() {
  const done = hold;
  hold = null;
  if (!done) return null;
  clearTimeout(done.timer);
  for (const [type, listener] of done.off) done.mic.removeEventListener(type, listener);
  done.mic.removeAttribute('data-voice-cancel');
  try { done.mic.releasePointerCapture(done.pointerId); } catch { /* the pointer is gone */ }
  return done;
}
const rest = () => { rects = []; awayRect = null; set({ phase: 'idle', shown: false, pick: 'mic' }); mark(); };

// What a release on the microphone does ("When you release the mic"): a voice outcome.
const chosen = () => (ui && ui.get().voiceRelease) || 'spoken-send';
// 'plain' (the release or click on the microphone) is that choice. 'enter' sends and translates as the choice does; 'other' (Option/Alt+Enter) sends with
// the opposite. A bubble's id is itself. -> { outcome, follow }: `follow` leaves a translated send to "Review before sending"; `auto`
// (the translation comes from the setting, not from a press that asked for it): text with nothing to translate goes as it is.
function resolve(outcome) {
  if (outcome === 'plain') return { outcome: chosen(), follow: true, auto: true };
  if (outcome !== 'enter' && outcome !== 'other') return { outcome, follow: false };
  return { outcome: `${chosen().startsWith('translate') !== (outcome === 'other') ? 'translate' : 'spoken'}-send`, follow: true, auto: outcome === 'enter' };
}
// Does `outcome` with the box as it is.
function run({ outcome, follow, auto = false }) {
  if (outcome === 'spoken-box') { focusBox(); return; } // the recognised text is in the box
  if (!ui || !ui.actions.sendSpoken) return;
  if (outcome === 'spoken-send') ui.actions.sendSpoken(false);
  else ui.actions.sendSpoken(true, outcome === 'translate-box' ? true : follow ? undefined : false, auto);
}

// Ends the recording, waits for the last words and does `outcome`. Nothing is done after a failure, in another session, or when a guard says no.
export function finishVoice(outcome) {
  const control = recording();
  const mine = (pending += 1);
  const from = shownSession();
  const what = resolve(outcome);
  drop();
  rects = [];
  set({ phase: 'idle', shown: false, pick: 'mic', sending: true });
  mark();
  // "To input box": the focus goes there now, inside the press, so a phone's keyboard may open.
  if (what.outcome.endsWith('-box')) focusBox();
  void (control ? control.finish() : Promise.resolve(true)).then(kept => {
    if (mine !== pending) return;
    set({ sending: false });
    if (!kept || shownSession() !== from || [...guards].some(guard => !guard())) return;
    run(what);
  });
}
// The outcome that is waited for is given up: nothing will be sent.
export function giveUpVoice() { pending += 1; if (state.sending) set({ sending: false }); }

// The press ended without an outcome (slid away, Escape, a cancelled touch, a lost pointer, a hidden page, another session): the recording stops, its text
// stays in the box, nothing is sent.
function lose() {
  if (!drop()) return;
  rest();
  recording()?.stop();
}
// A pointer that has not moved since it went down is on the microphone, also when the row has moved the microphone away from under it (the caption
// that comes, a draft that grows): no bubble does what the microphone does, so a bubble must be slid to.
const pickAt = event => (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) <= VOICE.STILL ? 'mic'
  : pickNext({ x: event.clientX, y: event.clientY }, rectOf(hold.mic), state.shown ? rects : [], state.pick, state.shown ? awayRect : null));

function release(event) {
  if (!hold || event.pointerId !== hold.pointerId) return;
  const pick = pickAt(event);
  const done = drop();
  const control = done.control;
  if (control.state === 'idle') { rest(); return; } // it never started, or it failed
  const action = releaseAction({ pick, heldMs: Date.now() - done.at, heard: control.heard, tap: done.tap });
  if (action.kind === 'stop') { rest(); control.stop(); return; }
  if (action.kind === 'cancel') { rest(); control.cancel(); return; }
  if (action.kind === 'tap') { set({ phase: 'tap', shown: true, pick: 'mic' }); return; }
  finishVoice(action.outcome);
}

// A pointerdown on a microphone. `mic`: the element that was pressed (the bubbles are drawn at it and it keeps the pointer).
export function pressMic(event, mic = event.currentTarget) {
  if (event.button || !mic) return;
  const control = recording();
  if (!control || !control.enabled) return;
  if (event.cancelable) event.preventDefault(); // the focus stays where it is
  if (hold || state.sending || (ui && ui.get().translating)) return;
  // A hands-free recording: the microphone itself is the plain outcome, as a release on it is.
  if (state.phase === 'tap' && control.state === 'listening') { finishVoice(PLAIN_OUTCOME); return; }
  if (control.state !== 'idle') { control.stop(); return; }
  const tap = pointer();
  const mine = { mic, control, pointerId: event.pointerId, x: event.clientX, y: event.clientY, at: Date.now(), target: shownSession(), tap, timer: 0, off: [] };
  hold = mine;
  try { mic.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
  mine.off = [['pointermove', moved => { if (hold === mine && moved.pointerId === mine.pointerId) setPick(pickAt(moved)); }], ['pointerup', release], ['pointercancel', lose], ['lostpointercapture', lose]];
  for (const [type, listener] of mine.off) mic.addEventListener(type, listener);
  rects = [];
  set({ phase: 'hold', mic, shown: false, pick: 'mic', translation: known, since: 0 });
  mark();
  mine.timer = setTimeout(() => { if (hold === mine) set({ shown: true }); }, VOICE.SHOW_MS);
  readTranslation();
  if (tap) focusBox(); // a computer: the caret is in the box while its text arrives
  void control.start();
}

// A click on a bubble of a hands-free recording.
export function chooseBubble(id) {
  if (state.phase !== 'tap') return;
  finishVoice(id);
}

// Wires the controller to the page once (VoiceBubbles.jsx `VoiceHold`). -> the function that takes it out again.
export function installVoiceHold(store) {
  ui = store;
  const fromButton = event => event.target === mainButton();
  const pressed = event => {
    if (!fromButton(event)) return; // another page's microphone (Learn) keeps its own click
    event.preventDefault(); // taken over: voice-input.js does nothing for this press and its click
    pressMic(event.detail.event, event.target);
  };
  const changed = event => {
    if (!fromButton(event)) return;
    const rec = event.detail.state;
    const patch = { rec };
    if (rec === 'listening' && state.rec !== 'listening') patch.since = Date.now();
    if (rec === 'connecting' && state.phase === 'idle' && !hold) {
      // Started without a press (the keyboard, a menu): the bubbles come at the microphone that is drawn, to be clicked.
      const mic = anchor();
      if (mic) { rects = []; Object.assign(patch, { phase: 'tap', mic, shown: true, pick: 'mic', translation: known, since: 0 }); }
      set(patch);
      if (mic) readTranslation();
    } else if ((rec === 'stopping' || rec === 'idle') && (hold || state.phase !== 'idle')) {
      // It ended by itself (a failure, the time limit, the setting turned off, the button's own click).
      drop();
      rects = [];
      set({ ...patch, phase: 'idle', shown: false, pick: 'mic' });
    } else set(patch);
    mark();
  };
  const failed = () => { if (hold) { drop(); rest(); } };
  const key = event => {
    if (event.key !== 'Escape' || event.isComposing || !hold) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    lose();
  };
  const hidden = () => { if (document.hidden) lose(); };
  let last = shownSession();
  const off = store.subscribe(() => {
    const now = shownSession();
    if (now === last) return;
    last = now;
    lose(); // another session while the microphone is held
  });
  document.addEventListener('voice-press', pressed);
  document.addEventListener('voice-state', changed);
  document.addEventListener('voice-fail', failed);
  document.addEventListener('visibilitychange', hidden);
  window.addEventListener('keydown', key, true);
  mark();
  return () => {
    off();
    document.removeEventListener('voice-press', pressed);
    document.removeEventListener('voice-state', changed);
    document.removeEventListener('voice-fail', failed);
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('keydown', key, true);
  };
}
