// Speaking with the steward, joined to the page ("Voice conversation" in docs/design/attention-steward.md): a spoken message and the reading of its
// answer, and the voice conversation. The rules are steward-voice-model.mjs; the recorder is assignee-voice.mjs on the page's voice input, the
// speech speech-out.mjs, the chat the view's own controller (AttentionSteward.jsx hands it over while the conversation is shown). One for each page
// store (`stewardVoiceOf`). What it keeps is for this page only: the answer is read on the device that sent the words, once.
import { createRecorder } from './assignee-voice.mjs';
import { canReadAtAll, langOf, primeSpeech, readAloud } from './speech-out.mjs';
import { answerOf, createVoiceLoop, expectAnswer, speechText } from './steward-voice-model.mjs';
import { stewardOf } from './attention-steward-feed.mjs';
import { t } from './common.jsx';

const voices = new WeakMap();
export function stewardVoiceOf(ui) {
  if (!voices.has(ui)) voices.set(ui, createStewardVoice(ui, stewardOf(ui)));
  return voices.get(ui);
}

export function createStewardVoice(ui, store, { win = typeof window !== 'undefined' ? window : null, makeRecorder = createRecorder } = {}) {
  let state = { talk: null, reading: false }; // talk: { phase, text }
  const listeners = new Set();
  const emit = patch => { state = { ...state, ...patch }; for (const listener of [...listeners]) listener(); };
  let chat = null; // the controller of the conversation that is shown
  let pending = null; // the spoken message whose answer is waited for
  let reading = null;
  let loop = null;
  let mic = null;
  let toldApp = false;

  const setUp = () => ui.actions.openSettings('translation');
  const chatState = () => (chat ? chat.getSnapshot().chat : null);
  const readSetting = () => { const steward = store.get().steward; return !(steward && steward.voice && steward.voice.read === false); };

  // Why the microphone cannot be used, said to the person; true when it can.
  function voiceReady() {
    if (!win.VoiceInput) { ui.notify(t('Voice input is not available in this browser'), 'error'); return false; }
    if (win.VoiceInput.enabled === false) { ui.notify(t('Voice input is turned off'), 'warning', { action: { label: 'Set up', run: setUp } }); return false; }
    return true;
  }

  // ── The reading ──
  function stopReading() {
    const current = reading;
    reading = null;
    if (current && current.speech) current.speech.stop();
    if (state.reading) emit({ reading: false });
  }
  // Reads an answer; `done` when it is over by itself (not when it was stopped).
  function read(answer, done = () => {}) {
    stopReading();
    const words = speechText(answer, t('The rest is on the screen.'));
    if (!words || (win.document && win.document.hidden)) { Promise.resolve().then(done); return; }
    const mine = {};
    reading = mine;
    emit({ reading: true });
    mine.speech = readAloud(words, langOf(answer), {
      onEnd: (outcome, reason) => {
        if (outcome === 'unavailable' && reason === 'old-app' && !toldApp) { toldApp = true; ui.notify(t('Update the app to hear answers in Chinese'), 'info'); }
        if (reading !== mine) return;
        reading = null;
        emit({ reading: false });
        done();
      },
    });
  }

  // ── The answer to a spoken message ──
  function check() {
    const current = chatState();
    if (!current) return;
    if (loop && current.pending && current.pending.length) { loop.end('permission'); return; }
    if (!pending) return;
    const found = answerOf(current, pending);
    if (!found.done) return;
    pending = null;
    if (loop) loop.answer(speechText(found.text) ? found.text : '');
    else if (readSetting()) read(found.text);
  }

  // Sends spoken words (the message gets the voice header on the server) and waits for the answer. -> whether the server took them.
  async function send(text, { quiet = false } = {}) {
    stopReading();
    const mine = expectAnswer(text, chatState(), Date.now());
    pending = mine;
    const drop = () => { if (pending === mine) pending = null; };
    const ok = await store.say(mine.text, { quiet, taken: drop });
    if (!ok) drop();
    return ok;
  }

  // ── The voice conversation ──
  function recorder() {
    if (mic) return mic;
    mic = makeRecorder({ id: 'h5-steward-talk-voice' });
    if (!mic) return null;
    mic.onFail(detail => {
      if (!loop) return;
      ui.notify(t(detail.message || 'Voice input failed'), 'error', detail.notConfigured ? { action: { label: 'Set up', run: setUp } } : undefined);
      loop.end('error');
    });
    mic.onText(text => { if (loop) loop.heard(text); });
    mic.onIdle(() => { if (loop) loop.stopped(); });
    return mic;
  }
  const NOTICES = { silence: 'Voice conversation ended: nothing was heard', permission: 'Voice conversation ended: the steward needs your permission' };
  // Call from a click: the microphone and the speech are prepared inside the gesture.
  function startTalk() {
    if (loop || !canReadAtAll() || !voiceReady()) return false;
    const current = recorder();
    if (!current) return false;
    primeSpeech();
    stopReading();
    pending = null;
    toldApp = false;
    const made = createVoiceLoop({
      recorder: current,
      speaker: { speak: (text, done) => read(text, done), stop: stopReading },
      send: text => send(text, { quiet: true }),
      timers: { set: (fn, ms) => win.setTimeout(fn, ms), clear: id => win.clearTimeout(id) },
      onState: next => emit({ talk: next.phase === 'idle' ? null : next }),
      onEnd: reason => {
        if (loop === made) loop = null;
        pending = null;
        emit({ talk: null });
        if (NOTICES[reason]) ui.notify(t(NOTICES[reason]), 'info');
      },
    });
    loop = made;
    made.start();
    check();
    return true;
  }
  const endTalk = (reason = 'user') => { if (loop) loop.end(reason); };

  // Leaving the conversation (the pane, T-Attention or the page): nothing is recorded or read any more, and no answer is read later.
  function leave(reason = 'left') {
    endTalk(reason);
    stopReading();
    pending = null;
  }

  if (win && win.document) win.document.addEventListener('visibilitychange', () => { if (win.document.hidden) { endTalk('hidden'); stopReading(); } });

  return {
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    // The conversation is shown with this chat controller; returns what to call when it goes.
    attach(controller) {
      chat = controller;
      const off = controller.subscribe(check);
      check();
      return () => { off(); if (chat === controller) { chat = null; leave(); } };
    },
    send, voiceReady,
    startTalk, endTalk, leave, stopReading,
    speakNow: () => { if (loop) loop.speakNow(); },
    // The person starts to speak: what is read stops.
    speaking() { primeSpeech(); stopReading(); },
  };
}
