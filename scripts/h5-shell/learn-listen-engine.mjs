// The player of Listen ("Keeps playing while you work" in docs/design/learn-english-listen.md): ONE audio element for the whole page, the playlist,
// the cues, the Media Session and the remembered position, owned by this module and not by a screen. The Listen screen (LearnListen.jsx) is a view
// onto it, so the sound and the lock screen's controls go on when Listen or Learn closes; the shell's mini bar (ListenDock.jsx) reads and drives it
// through listen-dock.mjs. This module is in the Listen chunk (loaded when Listen first opens) and stays for the life of the page.
// - the server's WAV of each track is the element's source; the next track is set when one ends, so it goes on by itself, also with the screen locked;
// - the audio session type 'playback' while it plays (restored when it is closed), the Media Session (title, previous / next, seek, line seek);
// - the position (mix, track, time, speed, repeat) is written into the shared page state (POSITION_KEY) at most every POSITION_MS while it plays and
//   at once on a pause, a new track and when the page is hidden; after a reload nothing plays by itself (`resume` is called by a tap on Continue).
import { api, t } from './common.jsx';
import { readShared, writeShared } from './shared-store.mjs';
import { audioUrl, createListenApi } from './learn-listen-api.mjs';
import {
  POSITION_KEY, addLineWish, afterEnd, cleanCues, cueAt, cueStart, decodePosition, encodePosition, estimateCues, lineBack, lineLoopTo, lineStep, nextIndex, nextRepeat, resolveLineWish,
  prevIndex, restorePosition, trackSeconds,
} from './learn-listen.mjs';
import { dock } from './listen-dock.mjs';

export const listenApi = createListenApi(api);
export const POSITION_MS = 5000;
export const LINE_POLL_MS = 60;

const IDLE = { set: null, index: 0, playing: false, time: 0, length: 0, waiting: false, failed: '', started: false, cuesSeen: 0 };
let snap = { ...IDLE, speed: 'normal', repeat: 'all' }; // the playlist loops like music until the person changes it
const listeners = new Set();
let el = null;
const cues = new Map(); // `${set}|${track}|${speed}` -> { duration, cues } (or a promise while it is asked)
let loaded = ''; // the key of the track whose audio is the element's source
let pending = null; // { line, ratio, time }: where to go once the audio (and its cues) are known
let session = null;
let lastPosition = 0;
let lastRemembered = 0;
let lineTimer = null;
let wish = null; // { key, ops }: line moves asked for before the real cues of the loaded track arrived

const emit = change => {
  const was = snap.playing;
  snap = { ...snap, ...change };
  if (snap.playing !== was && loaded && sessionOn) { try { navigator.mediaSession.playbackState = snap.playing ? 'playing' : 'paused'; } catch { /* an older browser */ } }
  for (const listener of [...listeners]) listener();
  const track = snap.set ? snap.set.tracks[snap.index] : null;
  const total = durationNow();
  dock.patch({
    loaded: snap.started && Boolean(track), title: track ? track.title || '' : '', index: snap.index, playing: snap.playing,
    progress: total > 0 ? Math.round(Math.min(100, (snap.time / total) * 100) * 2) / 2 : 0,
  });
};
const keyOf = (track, at) => `${snap.set ? snap.set.id : ''}|${track ? track.id : ''}|${at}`;
const currentTrack = () => (snap.set ? snap.set.tracks[snap.index] : null);
const cuesOf = (track, at) => { const value = cues.get(keyOf(track, at)); return value && !value.then ? value : null; };
function durationNow() {
  if (el && Number.isFinite(el.duration) && el.duration > 0) return el.duration;
  const known = cuesOf(currentTrack(), snap.speed);
  return (known && known.duration) || 0;
}
// The cues of the track being played, or a guess from the lengths of its lines.
function startsNow() {
  const track = currentTrack();
  if (!track) return [];
  const known = cuesOf(track, snap.speed);
  if (known && known.cues.length) return known.cues;
  return estimateCues(track.lines, snap.length || trackSeconds(track, 0, snap.speed));
}

function ensureCues(track, at) {
  if (!snap.set || !track) return Promise.resolve(null);
  const key = `${snap.set.id}|${track.id}|${at}`;
  const have = cues.get(key);
  if (have) return have.then ? have : Promise.resolve(have);
  const asked = listenApi.cues(snap.set.id, track.id, at).then(value => {
    const out = { duration: Number(value && value.duration) || 0, cues: cleanCues(value) };
    cues.set(key, out);
    emit({ cuesSeen: snap.cuesSeen + 1 });
    return out;
  }, () => { cues.delete(key); return null; });
  cues.set(key, asked);
  return asked;
}

// A line move needs the exact start of a line: while the real cues of the loaded track are being asked for it is kept (see addLineWish) and applied
// when they arrive (applyWish); true when it was kept.
function deferLine(op) {
  if (!loaded) return false;
  const value = cues.get(loaded);
  if (!value || !value.then) return false;
  wish = { key: loaded, ops: addLineWish(wish && wish.key === loaded ? wish.ops : [], op) };
  return true;
}
function applyWish() {
  const mine = wish;
  if (!mine || mine.key !== loaded || !el) return;
  wish = null;
  const result = resolveLineWish(startsNow(), el.currentTime || 0, mine.ops);
  if (!result) return;
  if (result.next) { act.next(); return; }
  act.seek(result.time);
  if (el.paused) playNow();
}

// The audio session: 'playback' while Listen plays (music-like listening, not mixed), the previous type back when the player is closed.
function claimSession() {
  if (session) return;
  try {
    const value = navigator.audioSession;
    if (!value || value.type === 'play-and-record') return;
    const previous = value.type;
    value.type = 'playback';
    if (value.type === 'playback') session = { value, previous };
  } catch { /* the browser owns the audio session */ }
}
function releaseSession() {
  const entry = session;
  session = null;
  try { if (entry && entry.value.type === 'playback') entry.value.type = entry.previous; } catch { /* the browser owns the audio session */ }
}

// ── The remembered position ──
// Written into the shared page state: the same on every device, the newest write wins (mergePosition).
function remember(force) {
  if (!snap.set || !snap.started) return;
  const now = Date.now();
  if (!force && now - lastRemembered < POSITION_MS) return;
  lastRemembered = now;
  const text = encodePosition({ set: snap.set, index: snap.index, time: el ? el.currentTime || 0 : snap.time, speed: snap.speed, repeat: snap.repeat }, now);
  if (text) writeShared(POSITION_KEY, text);
}
export const rememberedPosition = () => decodePosition(readShared(POSITION_KEY));

// ── The element ──
function applyPending() {
  const want = pending;
  if (!want || !el || !(el.readyState >= 1)) return;
  const track = currentTrack();
  const known = cuesOf(track, snap.speed);
  let at = null;
  if (want.line !== null && want.line !== undefined) {
    at = known ? cueStart(known.cues, want.line) : null;
    if (at === null && !known) return; // wait for the cues
    if (at === null) at = cueStart(estimateCues(track.lines, durationNow()), want.line);
  }
  if (at === null && want.time > 0) at = Math.min(want.time, Math.max(0, durationNow() - 0.5) || want.time);
  if (at === null && want.ratio > 0) at = want.ratio * durationNow();
  pending = null;
  if (at !== null && at > 0) { try { el.currentTime = at; emit({ time: at }); } catch { /* not seekable yet */ } }
}

function position(force) {
  const ms = navigator.mediaSession;
  const total = durationNow();
  if (!ms || typeof ms.setPositionState !== 'function' || !(total > 0)) return;
  const now = Date.now();
  if (!force && now - lastPosition < 1000) return;
  lastPosition = now;
  try { ms.setPositionState({ duration: total, playbackRate: el.playbackRate || 1, position: Math.min(Math.max(0, el.currentTime || 0), total) }); } catch { /* an older browser */ }
}

// Repeat "Line": the player asks every LINE_POLL_MS while it plays whether the line being read has ended, and goes back to its start.
function watchLines(on) {
  if (!on) { if (lineTimer) { clearInterval(lineTimer); lineTimer = null; } return; }
  if (lineTimer) return;
  lineTimer = setInterval(() => {
    if (snap.repeat !== 'line' || !el || el.paused) return;
    const known = cuesOf(currentTrack(), snap.speed);
    const to = known && known.cues.length ? lineLoopTo(known.cues, el.currentTime || 0) : null;
    if (to !== null) act.seek(to);
  }, LINE_POLL_MS);
}

function ensureElement() {
  if (el || typeof window === 'undefined' || typeof window.Audio !== 'function') return el;
  el = new window.Audio();
  const on = {
    timeupdate: () => { emit({ time: el.currentTime || 0 }); position(false); remember(false); },
    loadedmetadata: () => { emit({ length: durationNow() }); applyPending(); position(true); },
    durationchange: () => emit({ length: durationNow() }),
    play: () => { emit({ playing: true }); watchLines(true); },
    playing: () => emit({ playing: true, waiting: false }),
    pause: () => { emit({ playing: false }); watchLines(false); remember(true); },
    waiting: () => emit({ waiting: true }),
    canplay: () => emit({ waiting: false }),
    seeked: () => position(true),
    error: () => { if (!loaded) return; emit({ playing: false, waiting: false, failed: t('This track could not be played.') }); },
    ended: () => {
      const set = snap.set;
      if (snap.repeat === 'line') {
        const list = startsNow();
        const last = list.length ? list[list.length - 1].start : 0;
        try { el.currentTime = last; } catch { /* reloads below */ }
        playNow();
        return;
      }
      const to = afterEnd(snap.index, set ? set.tracks.length : 0, snap.repeat);
      if (to < 0) { emit({ playing: false }); return; }
      if (to === snap.index) { try { el.currentTime = 0; } catch { /* reloads below */ } playNow(); return; }
      start(to);
    },
  };
  for (const [name, handler] of Object.entries(on)) el.addEventListener(name, handler);
  if (typeof window.addEventListener === 'function') window.addEventListener('pagehide', () => remember(true));
  return el;
}

// ── The Media Session: the lock screen and the headphone buttons ──
let sessionOn = false;
function mediaOn() {
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
  if (sessionOn || !ms || typeof ms.setActionHandler !== 'function') return;
  sessionOn = true;
  const handlers = {
    play: () => act.play(),
    pause: () => act.pause(),
    previoustrack: () => act.prev(),
    nexttrack: () => act.next(),
    seekto: details => act.seek(details && details.seekTime),
    // The line rules: back goes to the start of the line, and to the line before when already within about a second of it; forward to the next line.
    seekbackward: () => act.lineBack(),
    seekforward: () => act.lineStep(1),
  };
  for (const [name, handler] of Object.entries(handlers)) { try { ms.setActionHandler(name, handler); } catch { /* not supported here */ } }
}
function mediaOff() {
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
  if (!sessionOn || !ms) { sessionOn = false; return; }
  sessionOn = false;
  for (const name of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward']) { try { ms.setActionHandler(name, null); } catch { /* not supported here */ } }
  try { ms.metadata = null; ms.playbackState = 'none'; } catch { /* an older browser */ }
}
function mediaTrack() {
  const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
  const track = currentTrack();
  if (!ms || !track || typeof window.MediaMetadata !== 'function') return;
  try { ms.metadata = new window.MediaMetadata({ title: track.title || t('Listen'), artist: 'T-Agent Learn', album: t('Listen · Recent words') }); } catch { /* an older browser */ }
}

function playNow() {
  if (!el) return;
  dock.played();
  claimSession();
  emit({ failed: '' });
  let result = null;
  try { result = el.play(); } catch (error) { result = Promise.reject(error); }
  if (result && typeof result.catch === 'function') {
    result.catch(error => {
      emit({ playing: false, waiting: false });
      if (!error || error.name !== 'AbortError') emit({ failed: error && error.name === 'NotAllowedError' ? t('Tap Play to start.') : t('This track could not be played.') });
    });
  }
}
// Track `to` at `at` speed: its audio as the source (from where `pending` says), its cues, and the cues of the next track asked for early (the
// server may still be making its audio).
function start(to, { at = snap.speed, play = true, line = null, ratio = 0, time = 0 } = {}) {
  const set = snap.set;
  const track = set && set.tracks[to];
  if (!ensureElement() || !track) return;
  mediaOn();
  pending = line !== null || ratio > 0 || time > 0 ? { line, ratio, time } : null;
  wish = null;
  snap = { ...snap, index: to, speed: at };
  loaded = keyOf(track, at);
  emit({ index: to, speed: at, time: 0, length: 0, started: true });
  mediaTrack();
  el.preload = 'auto';
  el.src = audioUrl(set.id, track.id, at);
  if (play) playNow();
  void ensureCues(track, at).then(() => { applyPending(); applyWish(); });
  const after = nextIndex(to, set.tracks.length, 'all');
  if (after >= 0 && after !== to) void ensureCues(set.tracks[after], at);
  lastRemembered = 0;
  remember(true);
}

// Nothing of the old mix keeps playing: a new mix is loaded (not started) or the player is closed.
function unload() {
  if (el) { el.pause(); el.removeAttribute('src'); try { el.load(); } catch { /* a stand-in element */ } }
  watchLines(false);
  loaded = '';
  pending = null;
  wish = null;
  cues.clear();
}

export const act = {
  // A mix made or read: it is the player's mix (not started), unless the same one is loaded already.
  load(set) {
    if (!set) return;
    if (snap.set && String(snap.set.id) === String(set.id)) return;
    unload();
    emit({ ...IDLE, set });
  },
  // The player has a mix playing or paused (not just one shown).
  holds: () => snap.started,
  toggle() {
    const set = snap.set;
    if (!ensureElement() || !set || !set.tracks.length) return;
    const track = set.tracks[snap.index];
    if (loaded !== keyOf(track, snap.speed)) { start(snap.index); return; }
    if (el.paused) playNow(); else el.pause();
  },
  play() { if (el && el.paused) act.toggle(); },
  pause() { if (el && !el.paused) el.pause(); },
  // Track `i` of `set` from its start (the set becomes the player's when it is another one).
  playSet(set, i) {
    if (!set) return;
    if (!snap.set || String(snap.set.id) !== String(set.id)) { unload(); emit({ ...IDLE, set }); }
    start(i);
  },
  playTrack(to) { start(to); },
  next() {
    const set = snap.set;
    if (!set) return;
    const to = nextIndex(snap.index, set.tracks.length, snap.repeat);
    if (to >= 0) start(to);
  },
  prev() {
    const set = snap.set;
    if (!set) return;
    const to = prevIndex(snap.index, set.tracks.length, el ? el.currentTime : 0, snap.repeat);
    if (to === snap.index && loaded) act.seek(0);
    else if (to >= 0) start(to);
  },
  seek(seconds) {
    if (!el || !loaded) return;
    const value = Math.max(0, Math.min(Number(seconds) || 0, durationNow() || Number(seconds) || 0));
    try { el.currentTime = value; } catch { /* not seekable yet */ }
    emit({ time: value });
  },
  seekBy(delta) { if (el) act.seek(el.currentTime + delta); },
  seekLine(line) {
    if (!snap.set || !currentTrack()) return;
    if (!loaded) { start(snap.index, { line }); return; }
    if (deferLine({ kind: 'line', line })) return;
    const at = cueStart(startsNow(), line);
    if (at !== null) act.seek(at);
    if (el.paused) playNow();
  },
  // Replay line: back to the start of the line being read.
  replayLine() {
    if (!el || !loaded || deferLine({ kind: 'replay' })) return;
    const list = startsNow();
    const at = list.length ? cueStart(list, cueAt(list, el.currentTime || 0)) : null;
    act.seek(at === null ? 0 : at);
    if (el.paused) playNow();
  },
  // The headset's back key: the start of this line, or the line before when within about a second of it.
  lineBack() {
    if (!el || !loaded || deferLine({ kind: 'back' })) return;
    const line = lineBack(startsNow(), el.currentTime || 0);
    act.seek(line === null ? 0 : cueStart(startsNow(), line) || 0);
  },
  // `step` lines on (1 / -1): the next line, or the next track after the last one; the first line stays at the start.
  lineStep(step) {
    if (!el || !loaded || deferLine({ kind: 'step', step })) return;
    const list = startsNow();
    const line = lineStep(list, el.currentTime || 0, step);
    if (line === null) { if (step > 0) act.next(); else act.seek(0); return; }
    act.seek(cueStart(list, line) || 0);
  },
  speed(next) {
    if (next === snap.speed) return;
    const wasPlaying = Boolean(el) && !el.paused;
    const track = currentTrack();
    const known = cuesOf(track, snap.speed);
    const line = known && known.cues.length ? cueAt(known.cues, el ? el.currentTime : 0) : null;
    const total = durationNow();
    const ratio = total > 0 && el ? el.currentTime / total : 0;
    if (loaded && track) start(snap.index, { at: next, play: wasPlaying, line, ratio });
    else emit({ speed: next });
  },
  repeat(value) { emit({ repeat: value || nextRepeat(snap.repeat) }); remember(true); },
  // Continue from a remembered position (a tap, so the sound may start): false when its mix or track is gone.
  resume(set, saved) {
    const where = restorePosition(saved, set);
    if (!where) return false;
    if (!snap.set || String(snap.set.id) !== String(set.id)) { unload(); emit({ ...IDLE, set }); }
    emit({ repeat: where.repeat, speed: where.speed });
    start(where.index, { at: where.speed, time: where.time });
    return true;
  },
  // Close: the sound stops, the audio and the Media Session are given back, nothing is loaded. The position stays remembered.
  close() {
    remember(true);
    unload();
    releaseSession();
    mediaOff();
    emit({ ...IDLE });
  },
};
dock.setActions({ toggle: act.toggle, pause: act.pause, close: act.close });

// What a view needs besides the state: the cues of the shown track and the durations known per track.
export const engine = {
  get: () => snap,
  subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  cuesOf,
  starts: startsNow,
  durations() {
    const out = {};
    if (snap.set) for (const one of snap.set.tracks) { const value = cuesOf(one, snap.speed); if (value && value.duration) out[one.id] = value.duration; }
    const track = currentTrack();
    if (track && snap.length) out[track.id] = snap.length;
    return out;
  },
};
