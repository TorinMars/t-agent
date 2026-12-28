// Reading aloud on this device, shared by the Learn page (learn-speech.mjs) and T-Attention's steward ("Voice conversation" in
// docs/design/attention-steward.md): the browser's speechSynthesis, or in the Android app the phone's own voice through the app's bridge
// `window.tagentSpeech` (Android System WebView has no speechSynthesis). One reading at a time: a new one stops the one before.

export const synth = () => (typeof window !== 'undefined' && window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function' ? window.speechSynthesis : null);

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

// ── The phone's own voice (the Android app) ──
// Android System WebView has no `speechSynthesis`, so the app's WebPage.kt gives the page a message listener `window.tagentSpeech` (`postMessage(text)` and `onmessage`,
// a JSON text each way) and reads with the phone's `android.speech.tts.TextToSpeech` engine (SpeechBridge.kt). It is the page's DEVICE voice there: when the browser has no
// speechSynthesis and the bridge exists, `canSpeak`, `speakOnce`, `isSpeaking` and `stopSpeaking` above go to it with the same signatures. A browser, or an older app without the
// bridge, is untouched. The contract (exact messages) is in "The phone's own voice" in docs/design/learn-english-voice.md:
//   page to app: {type:'status', lang?:'zh-CN'} | {type:'speak', id, text, lang:'en-US'|'en-GB'|'zh-CN', rate} | {type:'stop'} | {type:'settings'}
//   app to page: {type:'status', lang?, available, reason: null | 'no-engine' | 'no-english' | 'no-voice' | 'init-failed', voice} | {type:'event', id, event: 'start' | 'end' | 'error', code}
// A status question without `lang` is about English and is answered without it. A question that names a language is answered with the same `lang`; an
// older app answers it without, and that language then counts as not available in this app version (reason 'old-app').
// The status is asked once per page load, at the first use (`whenKnown`), and again when a reading is asked after a failure or the person comes back to the page; the answer is
// asynchronous, so a caller that decides the voice awaits `whenKnown()` (at most NATIVE_ASK_MS; a silent app counts as 'not available').
export const NATIVE_ASK_MS = 2000;
export const NATIVE_RATE_SLOW = 0.7;
export const NATIVE_REASONS = ['no-engine', 'no-english', 'init-failed'];
const LANG_REASONS = ['no-engine', 'no-voice', 'init-failed']; // of a language that is named
const CHINESE = 'zh-CN';

// `bridge()`: the app's object or null; `enabled()`: whether the page's device voice is the native one (no speechSynthesis); `setTimer` / `clearTimer`; `onVisible(fn)`: calls fn
// when the page comes back to the front. Pure of the page: test/h5-learn-speech.test.js runs it with a fake bridge.
export function createNativeVoice({ bridge, enabled = () => true, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), askMs = NATIVE_ASK_MS, onVisible = () => {} }) {
  let status = { known: false, available: false, reason: null, voice: '' };
  let asking = null; // { promise, resolve, timer } while the status is being asked
  let chinese = { known: false, available: false, reason: null, voice: '' };
  let askingChinese = null;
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
  const settleChinese = () => { if (!askingChinese) return; const { resolve, timer } = askingChinese; askingChinese = null; clearTimer(timer); resolve(); };

  function handle(data) {
    let message = data;
    if (typeof data === 'string') { try { message = JSON.parse(data); } catch { return; } }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'status') {
      const available = message.available === true;
      const voice = typeof message.voice === 'string' ? message.voice : '';
      if (message.lang === CHINESE) {
        chinese = { known: true, available, reason: available ? null : (LANG_REASONS.includes(message.reason) ? message.reason : 'init-failed'), voice };
        settleChinese();
        return;
      }
      // Without `lang` while only Chinese was asked: an app that does not know the question.
      if (askingChinese && !asking) { chinese = { known: true, available: false, reason: 'old-app', voice: '' }; settleChinese(); }
      set({ known: true, available, reason: available ? null : (NATIVE_REASONS.includes(message.reason) ? message.reason : 'init-failed'), voice });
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
    if (entry.lang === CHINESE) { if (LANG_REASONS.includes(code)) chinese = { known: true, available: false, reason: code, voice: '' }; }
    else if (NATIVE_REASONS.includes(code)) set({ known: true, available: false, reason: code, voice: '' });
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

  // The same question about Chinese, which names the language.
  function askChinese() {
    if (askingChinese) return askingChinese.promise;
    if (!present()) return Promise.resolve();
    attach();
    const mine = {};
    mine.promise = new Promise(resolve => { mine.resolve = resolve; });
    const fail = () => { if (!chinese.known) chinese = { known: true, available: false, reason: 'init-failed', voice: '' }; settleChinese(); };
    mine.timer = setTimer(() => { if (askingChinese === mine) fail(); }, askMs);
    askingChinese = mine;
    if (!post({ type: 'status', lang: CHINESE })) fail();
    return mine.promise;
  }
  // The reading in progress is replaced or stopped: the app sends nothing more for it.
  const drop = () => { const old = current; current = null; if (old && old.onDropped) safe(old.onDropped); };

  return {
    // What is known of a language: { known, available, reason, voice }; `ready(lang)` asks when it is not known or was not available.
    statusOf: lang => (lang === CHINESE ? chinese : status),
    ready(lang) {
      if (!active()) return Promise.resolve();
      const at = lang === CHINESE ? chinese : status;
      if (at.available || at.reason === 'old-app') return Promise.resolve();
      return lang === CHINESE ? askChinese() : ask();
    },
    active,
    canSpeak: () => active() && status.available,
    status: () => ({ native: active(), known: status.known, available: active() && status.available, reason: status.reason, voice: status.voice, pending: active() && !status.known }),
    // Resolves when the status is known (at once when it is, or when there is no native voice).
    whenKnown: () => (active() && !status.known ? ask() : Promise.resolve()),
    refresh: () => (active() ? ask() : Promise.resolve()),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    openSettings: () => active() && post({ type: 'settings' }),
    // Like speechSynthesis' speakOnce of this file; false when the phone cannot read (the status is asked again for the next try).
    speakOnce(text, { slow = false, lang = 'en-US', onStart = () => {}, onEnd = () => {}, onError = () => {}, onDropped = null } = {}) {
      if (!active() || !text) return false;
      if (lang === CHINESE) { if (!chinese.available) return false; }
      else if (!status.available) { void ask(); return false; }
      attach();
      counter += 1;
      const entry = { id: `n${counter}`, lang, onStart, onEnd, onError, onDropped };
      drop(); // the app replaces what it was reading
      current = entry;
      if (!post({ type: 'speak', id: entry.id, text: String(text), lang, rate: slow ? NATIVE_RATE_SLOW : 1 })) { current = null; return false; }
      return true;
    },
    speaking: () => Boolean(current),
    stop() { if (!current) return; drop(); post({ type: 'stop' }); },
  };
}

// The page's one native voice: the bridge has a single `onmessage`, so there is only ever one.
let nativeInstance = null;
export const nativeVoice = () => nativeInstance || (nativeInstance = createNativeVoice({
  bridge: () => (typeof window !== 'undefined' ? window.tagentSpeech || null : null),
  enabled: () => !synth(),
  onVisible: fn => { if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fn(); }); },
}));

// ── One reading at a time across the page's readers ──
// The steward's cloud voice plays its own audio element, and so does Learn's server voice: a reader that starts says so, and the others stop.
const otherReaders = new Map();
export const onOtherReading = (name, stop) => { otherReaders.set(name, stop); };
export const claimReading = by => { for (const [name, stop] of otherReaders) if (name !== by) { try { stop(); } catch { /* nothing to stop */ } } };

// ── A reading in a language of its own (the steward's answers) ──
export const LANG_ZH = 'zh-CN';
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
export const langOf = text => (CJK.test(String(text || '')) ? LANG_ZH : 'en-US');

// Mandarin voices by name, natural ones first: Apple's (Tingting, Lili, Yu-shu, Li-mu), Google's, Microsoft's.
const NATURAL_ZH = [/^(tingting|ting-ting)/i, /^lili\b/i, /^yu-?shu/i, /^li-?mu/i, /google.*(\u666e\u901a\u8bdd|mandarin)/i, /microsoft (xiaoxiao|yunxi|xiaoyi|yunyang|yunjian)/i, /microsoft (huihui|yaoyao|kangkang)/i];
const PLAIN_ZH = /^(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i; // Apple's synthetic voices, after all others

// The voice for `lang` ('zh-CN' or 'en-US'), or null: the browser then picks its default of the language.
export function voiceFor(voices, lang) {
  if (lang !== LANG_ZH) return pickVoice(voices);
  const list = (Array.isArray(voices) ? voices : []).filter(voice => String(voice.lang || '').replace('_', '-').toLowerCase() === 'zh-cn');
  for (const pattern of NATURAL_ZH) {
    const found = list.find(voice => pattern.test(String(voice.name || '')));
    if (found) return found;
  }
  const rest = list.filter(voice => !PLAIN_ZH.test(String(voice.name || '')));
  return rest.find(voice => voice.default) || rest.find(voice => voice.localService) || rest[0] || list[0] || null;
}

// Whether this device can read aloud at all.
export const canReadAtAll = () => Boolean(synth()) || nativeVoice().active();

// Call inside a press or a release: iOS Safari lets a page speak later only after it has spoken in a gesture.
export function primeSpeech() {
  const speech = synth();
  if (!speech || speech.speaking || speech.pending) return;
  try { speech.speak(new window.SpeechSynthesisUtterance('')); } catch { /* nothing to prepare */ }
}

let keptUtterance = null; // Chrome drops the events of an utterance nothing holds

// Reads `text` in `lang`, stopping any other reading of the page. `onEnd(outcome)` once: 'end', 'stopped', 'error', or 'unavailable' (nothing was read;
// `reason` says why for the phone's own voice). -> { stop }.
export function readAloud(text, lang, { onEnd = () => {} } = {}) {
  let done = false;
  let speaking = false;
  const finish = (outcome, reason = null) => { if (done) return; done = true; onEnd(outcome, reason); };
  const speech = synth();
  const native = speech ? null : nativeVoice();
  if (speech) {
    try {
      speech.cancel();
      const utterance = new window.SpeechSynthesisUtterance(String(text));
      utterance.lang = lang;
      const voice = voiceFor(typeof speech.getVoices === 'function' ? speech.getVoices() : [], lang);
      if (voice) utterance.voice = voice;
      utterance.onend = () => finish('end');
      utterance.onerror = event => finish(/interrupted|canceled|cancelled/.test(String(event && event.error)) ? 'stopped' : 'error');
      keptUtterance = utterance;
      speaking = true;
      speech.speak(utterance);
    } catch { Promise.resolve().then(() => finish('unavailable')); }
  } else if (native.active()) {
    void native.ready(lang).then(() => {
      if (done) return;
      speaking = native.speakOnce(String(text), { lang, onEnd: () => finish('end'), onError: () => finish('error'), onDropped: () => finish('stopped') });
      if (!speaking) finish('unavailable', native.statusOf(lang).reason);
    });
  } else Promise.resolve().then(() => finish('unavailable'));
  return {
    stop() {
      if (done) return;
      done = true;
      if (!speaking) return;
      if (speech) { try { speech.cancel(); } catch { /* nothing to stop */ } } else native.stop();
      keptUtterance = null;
    },
  };
}
