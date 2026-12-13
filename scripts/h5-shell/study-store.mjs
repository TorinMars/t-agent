// The one study session of the page ("The session" in docs/design/study-spelling.md): created at the first use with the page's real parts (the Learn API, this
// device's haptics and voice) and shared by the mouse handle (the fan's Study button, the wheel gestures) and the bubble. Kept in memory only: a reload starts fresh.
import { api } from './common.jsx';
import { mistakeTag } from './learn-grade.mjs';
import { keyBuzz, keyTick } from './Osk.jsx';
import { capStrength, readStrength } from './key-haptics.mjs';
import { createStudySession } from './study-session.mjs';
import { agentOf, createStudyAuto } from './study-auto.mjs';
import { setStudyMode, studyMode } from './handle-options.mjs';
import { canSpeak, isSpeaking, speakOnce, speechStatus, stopSpeaking, whenKnown } from './learn-speech.mjs';
import { beginMixedPlayback } from './learn-audio.mjs';
import { sharedServerVoice, voiceStatusOfPage } from './learn-voice.mjs';
import { createStudyReader } from './study-reader.mjs';
import { LEARN_SETTINGS_EVENT, announceLearnSettings } from './study-options.mjs';

// The haptics of the bubble: one tick for a right tile, a hint, a taken-back letter and a skip; the double buzz for a refused tile; a longer pulse for a finished
// word and a pattern for a finished round. Never stronger than Medium; a device that cannot vibrate plays nothing.
export const PATTERNS = Object.freeze({ reject: [20, 40, 20], word: [40], round: [30, 60, 30, 60, 60] });
const playHaptic = name => {
  if (PATTERNS[name]) keyBuzz(PATTERNS[name]);
  else keyTick(capStrength(readStrength()));
};

let session = null;
let host = null; // { notify } of the page's ui, given by the handle
// The word read aloud ("The speaker and the reading aloud" in docs/design/study-spelling.md): through the Learn page's own player and voices (study-reader.mjs): this
// device's voice, else the server's Bailian voice (learn-voice.mjs `pickVoiceWay`, shared with the Learn page: the Android app's WebView has no speechSynthesis, so its device voice is the phone's own text-to-speech).
// Made at the first use, so a page that never reads asks the server nothing.
function makeReader() {
  return createStudyReader({
    device: canSpeak, system: { speakOnce, cancel: stopSpeaking, speaking: isSpeaking }, server: sharedServerVoice(), status: voiceStatusOfPage(), beginMix: beginMixedPlayback,
    // The Android app's own text-to-speech: its status is asked at the first word (never at load) and awaited once before the voice is decided.
    pending: () => speechStatus().pending, whenKnown, deviceReason: () => speechStatus().reason,
  });
}
const lazyReader = () => {
  let reader = null;
  const listeners = new Set();
  let last = { playing: false, text: '', index: 0, total: 0, blocked: false };
  const real = () => {
    if (!reader) {
      reader = makeReader();
      reader.subscribe(next => { last = next; for (const listener of [...listeners]) listener(next); });
    }
    return reader;
  };
  return {
    peek: values => real().peek(values), ask: values => real().ask(values), play: (text, options) => real().play(text, options),
    stop: () => { if (reader) reader.stop(); }, state: () => last, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
};

// The session; `ui` is the page's (for the notice of a failed answer).
export function studySession(ui) {
  if (ui) host = ui;
  if (session) return session;
  session = createStudySession({
    api, random: Math.random, haptic: playHaptic, reader: lazyReader(),
    sharedSettings: () => (typeof window !== 'undefined' && window.LearnCollect && typeof window.LearnCollect.settings === 'function' ? window.LearnCollect.settings() : api('GET', '/api/learn/settings')),
    readMode: studyMode, writeMode: setStudyMode, // the fan's Study switch, kept per device (handle-options.mjs)
    // The first choice of the Study button with the setting off turns it on: the same save as the Learn settings (Learn.jsx `save`), announced so the page follows.
    saveSetting: async patch => { const next = await api('PUT', '/api/learn/settings', patch); if (next && typeof next === 'object') announceLearnSettings(next); return next; },
    tag: info => mistakeTag({ mode: info.mode, expected: info.expected, answer: info.answer, gaveUp: info.gaveUp }),
    notify: text => { if (host && typeof host.notify === 'function') host.notify(text, 'error'); },
  });
  if (typeof window !== 'undefined') {
    window.addEventListener(LEARN_SETTINGS_EVENT, event => session.setSettings(event.detail));
    // The page went to the background: whatever is being read stops (the bubble reads again when it is on the screen at a new word).
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') session.stopReading(); });
    window.addEventListener('pagehide', () => session.stopReading());
  }
  return session;
}

// The agent comes first ("The agent comes first" in docs/design/study-spelling.md): while the handle is on the screen, the agent of the shown session is read from the
// page's own state (`agentOf`: the same terminal activity and T-Attention items as the session header's dot and the Needs you look, nothing is asked of the server
// again) and the controller collapses the bubble into its chip when the agent asks or finishes. It never opens the bubble: that is a hand action ("Opening the
// bubble: by hand only"). A page whose handle is not drawn watches nothing. With Study mode on (this device's choice) the Learn settings are read once at the start, through the page's one shared read (learn-collect.js
// `settings`, so the page never asks twice), and the summary follows when Study is on (the ring needs it); with it off nothing is read until a finger touches the handle (step 1's rule).
// Returns the function that stops it.
const WATCHED = ['shownTarget', 'terminalAgent', 'terminalActivity', 'attention', 'notebook', 'pane', 'learnEnabled'];
export function watchStudy(ui) {
  const session = studySession(ui);
  const auto = createStudyAuto({ session });
  const seen = {};
  let first = true;
  const read = () => {
    const state = ui.get();
    if (!first && WATCHED.every(key => seen[key] === state[key])) return;
    first = false;
    for (const key of WATCHED) seen[key] = state[key];
    const shown = state.shownTarget;
    // A column of the multi-column view does not hold the terminal activity (the top page does): the bubble does not collapse there when the agent asks.
    auto.update({ target: shown ? `${shown.sourceKey}|${shown.taskId}|${shown.terminalId}` : '', agent: state.pane || state.learnEnabled === false ? 'none' : agentOf(state) });
  };
  const off = ui.subscribe ? ui.subscribe(read) : () => {};
  read();
  if (session.getState().mode && ui.get().learnEnabled !== false) void session.refreshSettings(true);
  return () => { off(); auto.stop(); };
}
