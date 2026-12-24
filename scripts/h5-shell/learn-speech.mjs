// Speech for the Learn page: reading English aloud with the browser's speechSynthesis (an en-US voice when there is one) or, in the Android app, with the
// phone's own text-to-speech engine through the app's bridge `window.tagentSpeech` (below: Android System WebView has no speechSynthesis), and hearing the person
// for "Say it": the page's own voice input (public/js/voice-input.js, `window.VoiceInput`, when it is turned on) or else the browser's
// SpeechRecognition in en-US. See "Speech" in docs/design/learn-english-page.md and "The phone's own voice" in docs/design/learn-english-voice.md.

const synth = () => (typeof window !== 'undefined' && window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function' ? window.speechSynthesis : null);

// The voice to read with: always American English (the user's rule: American pronunciation). Among the en-US voices the browser lists, a natural
// one by name first (Apple's Samantha / Ava / Allison / Tom, Google US English, Microsoft's natural Aria / Jenny / Guy), then the browser's default
// en-US voice, then any on this device, then any other en-US voice; the macOS novelty voices (Bells, Zarvox, ...) never. Never a British,
// Australian or Indian voice: without an en-US voice it is null and the utterance keeps lang en-US, so the browser picks its own American voice if
// it has one. Null as well while the browser has not listed its voices yet. See "Speech" in docs/design/learn-english-page.md.
const NATURAL_US = [/^samantha/i, /^ava\b/i, /^allison/i, /^susan/i, /^tom\b/i, /^alex\b/i, /google us english/i, /microsoft (aria|jenny|guy|ava|andrew|emma|brian)/i];
const NOVELTY = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|deranged|hysterical|pipe organ|junior|ralph|fred|kathy)\b/i;
export function pickVoice(voices) {
  const list = Array.isArray(voices) ? voices : [];
  const us = list.filter(voice => String(voice.lang || '').replace('_', '-').toLowerCase() === 'en-us' && !NOVELTY.test(String(voice.name || '')));
  for (const pattern of NATURAL_US) {
    const found = us.find(voice => pattern.test(String(voice.name || '')));
    if (found) return found;
  }
  return us.find(voice => voice.default) || us.find(voice => voice.localService) || us[0] || null;
}

// Whether the page can read aloud: the API is there and, once the voices are known, one of them is English.
export function canSpeak() {
  const speech = synth();
  if (!speech) return native().canSpeak(); // the phone's own voice (false until its status is known, and without the app's bridge)
  const voices = typeof speech.getVoices === 'function' ? speech.getVoices() : [];
  // Any English voice may read: with lang en-US the browser uses its American voice when it has one.
  return !voices.length || voices.some(voice => String(voice.lang || '').toLowerCase().startsWith('en'));
}

// Reads `text` aloud; `slow` reads it at about two thirds of the normal rate (Dictation's "Slow"). Stops what was being read first.
export function speak(text, { slow = false } = {}) {
  const speech = synth();
  if (!speech) return native().speakOnce(text, { slow });
  if (!text) return false;
  try {
    speech.cancel();
    const utterance = new window.SpeechSynthesisUtterance(String(text));
    utterance.lang = 'en-US';
    const voice = pickVoice(typeof speech.getVoices === 'function' ? speech.getVoices() : []);
    if (voice) utterance.voice = voice;
    utterance.rate = slow ? 0.65 : 1;
    speech.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
// Reads `text` once and reports it (the player of learn-audio.mjs repeats with this): `onStart`, `onEnd`, `onError(name)` ('not-allowed' when the
// browser refuses sound before a tap; 'interrupted' / 'canceled' when it was stopped). Returns false when the browser cannot read.
export function speakOnce(text, { slow = false, onStart = () => {}, onEnd = () => {}, onError = () => {} } = {}) {
  const speech = synth();
  if (!speech) return native().speakOnce(text, { slow, onStart, onEnd, onError });
  if (!text) return false;
  try {
    speech.cancel();
    const utterance = new window.SpeechSynthesisUtterance(String(text));
    utterance.lang = 'en-US';
    const voice = pickVoice(typeof speech.getVoices === 'function' ? speech.getVoices() : []);
    if (voice) utterance.voice = voice;
    utterance.rate = slow ? 0.65 : 1;
    utterance.onstart = () => onStart();
    utterance.onend = () => onEnd();
    utterance.onerror = event => onError(String((event && event.error) || 'error'));
    speech.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
// Whether the browser is still reading or has something queued (the Learn player waits for this before a repeat; see learn-audio.mjs).
export function isSpeaking() { const speech = synth(); return speech ? Boolean(speech.speaking || speech.pending) : native().speaking(); }
export function stopSpeaking() {
  const speech = synth();
  if (!speech) { native().stop(); return; }
  try { speech.cancel(); } catch { /* nothing to stop */ }
}

// ── The phone's own voice (the Android app) ──
// Android System WebView has no `speechSynthesis`, so the app's WebPage.kt gives the page a message listener `window.tagentSpeech` (`postMessage(text)` and `onmessage`,
// a JSON text each way) and reads with the phone's `android.speech.tts.TextToSpeech` engine (SpeechBridge.kt). It is the page's DEVICE voice there: when the browser has no
// speechSynthesis and the bridge exists, `canSpeak`, `speakOnce`, `isSpeaking` and `stopSpeaking` above go to it with the same signatures. A browser, or an older app without the
// bridge, is untouched. The contract (exact messages) is in "The phone's own voice" in docs/design/learn-english-voice.md:
//   page to app: {type:'status'} | {type:'speak', id, text, lang:'en-US', rate} | {type:'stop'} | {type:'settings'}
//   app to page: {type:'status', available, reason: null | 'no-engine' | 'no-english' | 'init-failed', voice} | {type:'event', id, event: 'start' | 'end' | 'error', code}
// The status is asked once per page load, at the first use (`whenKnown`), and again when a reading is asked after a failure or the person comes back to the page; the answer is
// asynchronous, so a caller that decides the voice awaits `whenKnown()` (at most NATIVE_ASK_MS; a silent app counts as 'not available').
export const NATIVE_ASK_MS = 2000;
export const NATIVE_RATE_SLOW = 0.7;
export const NATIVE_REASONS = ['no-engine', 'no-english', 'init-failed'];

// `bridge()`: the app's object or null; `enabled()`: whether the page's device voice is the native one (no speechSynthesis); `setTimer` / `clearTimer`; `onVisible(fn)`: calls fn
// when the page comes back to the front. Pure of the page: test/h5-learn-speech.test.js runs it with a fake bridge.
export function createNativeVoice({ bridge, enabled = () => true, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), askMs = NATIVE_ASK_MS, onVisible = () => {} }) {
  let status = { known: false, available: false, reason: null, voice: '' };
  let asking = null; // { promise, resolve, timer } while the status is being asked
  let attached = null;
  let current = null; // the reading in progress: { id, onStart, onEnd, onError }
  let counter = 0;
  let visibleHooked = false;
  const listeners = new Set();
  const present = () => { const door = bridge(); return door && typeof door.postMessage === 'function' ? door : null; };
  const active = () => Boolean(enabled() && present());
  const safe = fn => { try { fn(); } catch { /* a callback of the page failed: nothing to do here */ } };
  const notify = () => { for (const listener of [...listeners]) safe(() => listener(status)); };
  const set = next => { status = next; notify(); };
  const post = message => { const door = present(); if (!door) return false; try { door.postMessage(JSON.stringify(message)); return true; } catch { return false; } };
  const settle = () => { if (!asking) return; const { resolve, timer } = asking; asking = null; clearTimer(timer); resolve(); };

  function handle(data) {
    let message = data;
    if (typeof data === 'string') { try { message = JSON.parse(data); } catch { return; } }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'status') {
      const available = message.available === true;
      set({ known: true, available, reason: available ? null : (NATIVE_REASONS.includes(message.reason) ? message.reason : 'init-failed'), voice: typeof message.voice === 'string' ? message.voice : '' });
      settle();
      return;
    }
    if (message.type !== 'event' || !current || current.id !== message.id) return; // an old reading's event: nothing to tell
    const entry = current;
    if (message.event === 'start') { safe(entry.onStart); return; }
    current = null;
    if (message.event === 'end') { safe(entry.onEnd); return; }
    if (message.event !== 'error') return;
    const code = String(message.code || '');
    // The engine cannot read after all: the page learns it (the voice rule falls back to the server voice, the notice says why).
    if (NATIVE_REASONS.includes(code)) set({ known: true, available: false, reason: code, voice: '' });
    safe(() => entry.onError(code === 'interrupted' ? 'interrupted' : 'error'));
  }
  function attach() {
    const door = present();
    if (!door || attached === door) return;
    attached = door;
    door.onmessage = event => handle(event && event.data);
    if (!visibleHooked) {
      visibleHooked = true;
      // The person comes back (from Android's text-to-speech settings, for one): a voice that was missing may be there now.
      onVisible(() => { if (active() && status.known && !status.available) void ask(); });
    }
  }
  // Asks the app for its status (once at a time); resolves when the answer or the time limit has come.
  function ask() {
    if (asking) return asking.promise;
    if (!present()) return Promise.resolve();
    attach();
    const mine = {};
    mine.promise = new Promise(resolve => { mine.resolve = resolve; });
    mine.timer = setTimer(() => {
      if (asking !== mine) return;
      if (!status.known) set({ known: true, available: false, reason: 'init-failed', voice: '' });
      settle();
    }, askMs);
    asking = mine;
    if (!post({ type: 'status' })) { if (!status.known) set({ known: true, available: false, reason: 'init-failed', voice: '' }); settle(); }
    return mine.promise;
  }

  return {
    active,
    canSpeak: () => active() && status.available,
    status: () => ({ native: active(), known: status.known, available: active() && status.available, reason: status.reason, voice: status.voice, pending: active() && !status.known }),
    // Resolves when the status is known (at once when it is, or when there is no native voice).
    whenKnown: () => (active() && !status.known ? ask() : Promise.resolve()),
    refresh: () => (active() ? ask() : Promise.resolve()),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    openSettings: () => active() && post({ type: 'settings' }),
    // Like speechSynthesis' speakOnce of this file; false when the phone cannot read (the status is asked again for the next try).
    speakOnce(text, { slow = false, onStart = () => {}, onEnd = () => {}, onError = () => {} } = {}) {
      if (!active() || !text) return false;
      if (!status.available) { void ask(); return false; }
      attach();
      counter += 1;
      const entry = { id: `n${counter}`, onStart, onEnd, onError };
      current = entry; // the app replaces what it was reading; the old reading's callbacks are dropped
      if (!post({ type: 'speak', id: entry.id, text: String(text), lang: 'en-US', rate: slow ? NATIVE_RATE_SLOW : 1 })) { current = null; return false; }
      return true;
    },
    speaking: () => Boolean(current),
    stop() { if (!current) return; current = null; post({ type: 'stop' }); },
  };
}

let nativeVoice = null;
const native = () => nativeVoice || (nativeVoice = createNativeVoice({
  bridge: () => (typeof window !== 'undefined' ? window.tagentSpeech || null : null),
  enabled: () => !synth(),
  onVisible: fn => { if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fn(); }); },
}));
// Whether the page's device voice is the phone's own (the Android app, no speechSynthesis): then `canSpeak()` follows the app's status.
export const nativeSpeech = () => native().active();
// { native, known, available, reason, voice, pending }: `reason` is 'no-engine', 'no-english' or 'init-failed' when the phone cannot read; `pending` while its status is awaited.
export const speechStatus = () => native().status();
// Resolves when the phone's status is known (asks it the first time; at most NATIVE_ASK_MS); at once without the native voice. The code that decides the voice awaits it once.
export const whenKnown = () => native().whenKnown();
// Asks the phone's status again (after a failure), resolving with the answer.
export const refreshSpeech = () => native().refresh();
// `listener(status)` when the phone's status changes; returns the function that stops it.
export const onSpeechStatus = listener => native().subscribe(listener);
// Opens the phone's text-to-speech settings (Android settings, Text-to-speech); false without the native voice.
export const openVoiceSettings = () => native().openSettings();

const Recognition = () => (typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition || null : null);
const pageVoice = () => (typeof window !== 'undefined' && window.VoiceInput && typeof window.VoiceInput.attach === 'function' && window.VoiceInput.enabled !== false ? window.VoiceInput : null);

// How "Say it" hears the person: 'page' (the page's voice input), 'browser' (SpeechRecognition) or null (the mode is hidden).
export function voiceWay() {
  if (pageVoice()) return 'page';
  if (Recognition()) return 'browser';
  return null;
}

// Starts listening into `box` (a text field) when `button` is pressed. Returns { stop, dispose }.
// - 'page': the page's voice input is attached to the box and the button (click to start and stop); its text is typed into the box. When the server
//   has no speech service (`onNotConfigured`) and the browser has SpeechRecognition, that is used from then on.
// - 'browser': SpeechRecognition in en-US, one phrase per press; the text replaces the box's content.
// `onText(text)` is called with the box's new text; `onState(listening)` follows the recording.
export function attachVoice({ box, button, onText, onState = () => {}, onMissing = () => {} }) {
  let fallback = !pageVoice();
  let recognition = null;
  let attached = null;
  const startBrowser = () => {
    const Impl = Recognition();
    if (!Impl) { onMissing(); return; }
    if (recognition) { try { recognition.stop(); } catch { /* already stopped */ } return; }
    recognition = new Impl();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = event => {
      const text = [...event.results].map(result => result[0] && result[0].transcript).join('').trim();
      onText(text);
    };
    recognition.onend = () => { recognition = null; onState(false); };
    recognition.onerror = () => { recognition = null; onState(false); };
    try { recognition.start(); onState(true); } catch { recognition = null; onState(false); }
  };
  const onClick = event => {
    if (!fallback) return; // the page's voice input handles its own clicks
    event.preventDefault();
    startBrowser();
  };
  button.addEventListener('click', onClick);
  if (!fallback) {
    try {
      attached = pageVoice().attach({ textarea: box, button, hold: false, onNotConfigured: () => { fallback = true; if (Recognition()) startBrowser(); else onMissing(); } });
    } catch { fallback = true; }
  }
  const onInput = () => onText(box.value);
  box.addEventListener('input', onInput);
  const watch = typeof MutationObserver === 'function' ? new MutationObserver(() => onState(button.classList.contains('starting') || button.classList.contains('listening'))) : null;
  if (watch && !fallback) watch.observe(button, { attributes: true, attributeFilter: ['class'] });
  const stop = () => {
    if (recognition) { try { recognition.stop(); } catch { /* already stopped */ } }
    if (attached && attached.state !== 'idle' && typeof attached.cancel === 'function') { try { attached.cancel(); } catch { /* already stopped */ } }
  };
  return {
    stop,
    dispose() { stop(); button.removeEventListener('click', onClick); box.removeEventListener('input', onInput); if (watch) watch.disconnect(); },
  };
}
