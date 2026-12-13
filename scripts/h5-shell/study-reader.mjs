// The voice of the study bubble ("The speaker and the reading aloud" in docs/design/study-spelling.md): the word read aloud as many times as asked, through the Learn
// page's own player (learn-audio.mjs `createPlayer`, which repeats, reports "Playing 1 of 3" and notices a browser that refuses sound before a tap) and the Learn page's
// voice engines (learn-voice.mjs `createVoiceEngine`). The decision of which voice reads is `pickVoiceWay` of learn-voice.mjs, the same rule as the Learn page's: this
// device's voice, else the server's Bailian voice for this device without changing the shared setting, else nothing (and then `peek` says why).
// Pure: everything of the page is handed in, so test/study-session.test.js and test/study-reader.test.js run it with fakes.
//
// deps: { device() -> boolean (the device can read aloud: canSpeak), system: { speakOnce, cancel, speaking }, server: createServerVoice or null,
//   status: { known() -> voiceState, ask() -> promise of voiceState } (createVoiceStatus), beginMix() -> release (optional), setTimer / clearTimer (optional),
//   and, for the Android app's own text-to-speech (learn-speech.mjs; "Which voice reads" in docs/design/study-spelling.md): pending() -> boolean (its status is awaited),
//   whenKnown() -> promise (resolves when it is known, at most 2 s), deviceReason() -> why the phone cannot read ('no-engine', 'no-english', 'init-failed') or null }
import { createPlayer } from './learn-audio.mjs';
import { createVoiceEngine, pickVoiceWay, voiceNoticeText, voiceOptions } from './learn-voice.mjs';

export const READ_TIMES = 3; // a word is read this many times when it appears and when the speaker is tapped
export const READ_PAUSE_MS = 1000; // the pause between two readings

export function createStudyReader(deps) {
  let chosen = voiceOptions(null);
  let way = { engine: 'system' };
  const listeners = new Set();
  let release = null;
  let state = { playing: false, text: '', index: 0, total: 0, blocked: false };
  const engine = createVoiceEngine({
    system: deps.system, server: deps.server,
    choice: () => ({ engine: way.engine === 'bailian' ? 'bailian' : 'system', bailianVoice: chosen.bailianVoice, region: chosen.region, slow: false }),
  });
  const player = createPlayer({
    speakOnce: engine.speakOnce, cancel: engine.cancel, speaking: engine.speaking, setTimer: deps.setTimer, clearTimer: deps.clearTimer,
    onChange: next => {
      if (next.playing && !release && deps.beginMix) release = deps.beginMix();
      if (!next.playing && release) { release(); release = null; }
      state = next;
      for (const listener of [...listeners]) listener(state);
    },
  });
  // The voice that reads now, with the settings' choice (`values`: the Learn settings, null while unknown). Synchronous (a play in a tap must start in the tap):
  // { can, pending, reason, text } where `can` is true (a voice reads), false (nothing reads: `reason` and `text`, the words for the person) or null (the server is being
  // asked whether its voice can read, once per page load, only by a device that cannot read).
  function peek(values) {
    chosen = voiceOptions(values);
    // The phone's own voice has not answered yet: wait for it before deciding (`ask` below), so the first word does not find "cannot read" only because the answer is late.
    if (deps.pending && deps.pending()) { way = { engine: 'none', ask: true, can: null, reason: null }; return { can: null, pending: true, ask: true, reason: null, text: '' }; }
    way = pickVoiceWay({ chosen, device: Boolean(deps.device()), status: deps.status.known(), audio: Boolean(deps.server), deviceReason: deps.deviceReason ? deps.deviceReason() : null });
    return { can: way.can, pending: way.ask && way.can !== true, ask: way.ask, reason: way.reason, text: way.can === false ? voiceNoticeText(way.reason, false) : '' };
  }
  return {
    peek,
    // Asks the server once for its voice, when `peek` said so; resolves with the answer of `peek` again.
    async ask(values) {
      const first = peek(values);
      if (!first.ask) return first;
      if (first.pending && deps.whenKnown) {
        try { await deps.whenKnown(); } catch { /* the answer below says it cannot */ }
        const second = peek(values);
        if (!second.ask || second.can === true) return second;
      }
      try { await deps.status.ask(); } catch { /* the answer below says it cannot */ }
      return peek(values);
    },
    // Reads `text` `times` times with a pause between; `auto`: started by the page (a refused first play shows "Tap to play"). Stops what was reading first.
    play(text, { times = READ_TIMES, pauseMs = READ_PAUSE_MS, auto = false } = {}) { player.play(text, { repeat: times, pauseMs, slow: false, auto }); },
    stop() { player.stop(); },
    state: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
