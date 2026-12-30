// The server's cloud voice for the steward's answers ("Voice conversation" in docs/design/attention-steward.md; "Reading for T-Attention" in
// docs/design/learn-english-voice.md): which voice reads, the request with its time limits, the playing on one shared audio element and the
// pause after a failure that does not go away by itself. No DOM of its own: fetch, the audio element, the object URLs and the clock are handed in
// (test/attention-steward-voice.test.js); `cloudVoice()` is the page's one.
import { claimReading, nativeVoice, onOtherReading, synth } from './speech-out.mjs';

export const STATUS_URL = '/api/speech/voice/status';
export const READ_URL = '/api/speech/voice/read';
export const MAX_CHARS = 500; // what the route takes
export const ANSWER_MS = 8000; // no answer in this time: this device reads
export const BODY_MS = 30000; // the audio of an answer that came
export const BACKOFF_MS = 5 * 60000; // after 402 or 409
export const STATUS_TTL_MS = 60000;
export const PROVIDER_NAMES = Object.freeze({ tencent: 'Tencent Cloud', bailian: 'Alibaba Cloud Bailian' });
// Why the status says the cloud voice cannot read (the server's reasons, and the two this page finds itself).
export const REASON_WORDS = Object.freeze({
  no_key: 'No key saved',
  offline: 'The computer that keeps the keys cannot be reached',
  home_older: 'The normal computer needs an update first',
  unsupported: 'This engine needs an update for the cloud voice',
  failed: 'The cloud voice cannot be reached right now',
});
// 24 kHz 16-bit mono silence: played inside a gesture, so that iOS lets the element play a reading that comes seconds later.
export const SILENCE = 'data:audio/wav;base64,UklGRlQAAABXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

// The voices of `lang` of the provider that would read; [] when there are none.
export const voicesOf = (status, lang) => {
  const list = status && status.ready && status.languages && status.languages[lang];
  return (list && Array.isArray(list.voices) && list.voices) || [];
};
// The stored choice ('<provider>:<voice id>') as the id of the provider that reads, or '' (the server's default).
export function chosenVoice(status, stored) {
  const text = String(stored || '');
  const at = text.indexOf(':');
  if (at < 1 || !status || text.slice(0, at) !== status.provider) return '';
  const id = text.slice(at + 1);
  return voicesOf(status, 'zh-CN').some(voice => voice.id === id) ? id : '';
}
// What to ask the cloud for a text in `lang`, or null when this device reads. A voice goes with its provider; the default voice goes without
// either, so the server can hand over to the other provider when the account of the first one refuses. English has the server's default voice.
export function cloudRequest({ source, status, stored = '', lang }) {
  if (source === 'device' || !voicesOf(status, lang).length) return null;
  const voice = lang === 'zh-CN' ? chosenVoice(status, stored) : '';
  return voice ? { lang, provider: status.provider, voice } : { lang };
}
// The text within the route's limit (`shorter(max)` cuts it again at a sentence end; the length is the server's, in UTF-16 units).
export function fitText(words, shorter) {
  if (words.length <= MAX_CHARS) return words;
  const again = shorter();
  return again.length <= MAX_CHARS ? again : again.slice(0, MAX_CHARS);
}

export function createCloudVoice({
  fetchImpl, makeAudio = null, createUrl, revokeUrl = () => {}, now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), silenceDevice = () => {},
}) {
  let status = null; // the last answer of the status route
  let askedAt = 0;
  let asking = null;
  let audio = null;
  let current = null; // the reading in progress: { stop(tell) }
  let blockedUntil = 0;
  let failure = null; // the server's message of a 402 or 409, while blocked
  let told = false;
  const listeners = new Set();
  const notify = () => { for (const listener of [...listeners]) listener(); };

  const element = () => {
    if (!audio && makeAudio) audio = makeAudio();
    return audio;
  };
  const blocked = () => now() < blockedUntil;

  async function ask() {
    let next;
    try {
      const res = await timed(STATUS_URL, { headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      if (res.status === 404) next = { ready: false, reason: 'unsupported' };
      else next = res.ok ? await res.json() : null;
    } catch { next = null; }
    status = next && typeof next === 'object' ? next : { ready: false, reason: 'failed' };
    askedAt = now();
    notify();
    return status;
  }
  // The status, asked again when it is older than STATUS_TTL_MS or `force`.
  function load(force = false) {
    if (!force && status && now() - askedAt < STATUS_TTL_MS) return Promise.resolve(status);
    if (!asking) asking = ask().finally(() => { asking = null; });
    return asking;
  }

  // A request given up after ANSWER_MS; `signal` of the caller gives it up too.
  async function timed(url, init, outer = null) {
    const control = new AbortController();
    const stop = () => control.abort();
    if (outer) outer.addEventListener('abort', stop);
    const timer = setTimer(stop, ANSWER_MS);
    try {
      return await fetchImpl(url, { ...init, signal: control.signal });
    } finally {
      clearTimer(timer);
    }
  }

  const quiet = el => {
    el.onplaying = null;
    el.onended = null;
    el.onerror = null;
    try { el.pause(); } catch { /* not started */ }
  };

  function stop() { if (current) current.stop(); }

  // Call inside a press or a click.
  function prime() {
    if (current) return;
    const el = element();
    if (!el) return;
    try {
      el.src = SILENCE;
      const played = el.play();
      if (played && typeof played.catch === 'function') played.catch(() => {});
    } catch { /* refused: the reading says so */ }
  }

  // Reads `text` in `lang`. `onStart` when the sound starts; `onEnd` when it is over, or another reader of the page took over; `onFallback({
  // message, notice })` when the cloud voice cannot read it: the device reads. Nothing is called after `stop()`.
  // `trial`: the person's own "Try the voice": asked whatever the pause says, with this voice.
  function read(text, lang, { source = 'cloud', stored = '', trial = false, onStart = () => {}, onEnd = () => {}, onFallback = () => {} } = {}) {
    stop();
    const control = new AbortController();
    let url = '';
    let done = false;
    let started = false;
    const release = () => {
      done = true;
      control.abort();
      if (current === mine) current = null;
      if (audio && url) quiet(audio);
      if (url) { try { revokeUrl(url); } catch { /* gone */ } url = ''; }
    };
    const mine = { stop: tell => { if (done) return; release(); if (tell) onEnd(); } };
    const fall = (info = {}) => { if (done) return; release(); onFallback(info); };
    current = mine;
    claimReading('cloud');
    silenceDevice();
    void (async () => {
      const known = await load();
      if (done) return;
      const request = cloudRequest({ source: trial ? 'cloud' : source, status: known, stored, lang });
      const el = request && element();
      if (!el || (!trial && blocked())) { fall({ reason: known.reason || null }); return; }
      let res;
      try {
        res = await timed(READ_URL, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
          body: JSON.stringify({ text, ...request }),
        }, control.signal);
      } catch { fall({ reason: 'failed' }); return; }
      if (done) return;
      if (!res.ok) {
        let data = null;
        try { data = await res.json(); } catch { /* no body */ }
        if (done) return;
        const message = (data && (data.message || data.error)) || '';
        let notice = false;
        if (res.status === 402 || res.status === 409) {
          blockedUntil = now() + BACKOFF_MS;
          failure = message;
          notice = !told && Boolean(message);
          if (notice) told = true;
          notify();
        }
        fall({ status: res.status, message, notice });
        return;
      }
      let blob;
      const timer = setTimer(() => fall({ reason: 'failed' }), BODY_MS);
      try { blob = await res.blob(); } catch { fall({ reason: 'failed' }); return; } finally { clearTimer(timer); }
      if (done) return;
      if (blockedUntil) { blockedUntil = 0; failure = null; told = false; notify(); }
      url = createUrl(blob);
      el.onplaying = () => { if (!done && !started) { started = true; onStart(); } };
      el.onended = () => { if (done) return; release(); onEnd(); };
      el.onerror = () => fall({ reason: 'media' });
      try {
        el.src = url;
        const played = el.play();
        if (played && typeof played.catch === 'function') played.catch(error => { if (!error || error.name !== 'AbortError') fall({ reason: 'media' }); });
      } catch { fall({ reason: 'media' }); }
    })();
    return { stop: () => mine.stop(false) };
  }

  onOtherReading('cloud', () => { if (current) current.stop(true); });

  return {
    read, stop, prime, load,
    status: () => status,
    // The server's message of the last 402 or 409 while the cloud is not asked, else null.
    failure: () => (blocked() ? failure : null),
    // Whether this device reads at once, with no request: the person's choice, the pause, or a fresh status that says no.
    skips(lang, source) {
      if (source === 'device' || !makeAudio || blocked()) return true;
      return Boolean(status && now() - askedAt < STATUS_TTL_MS && !voicesOf(status, lang).length);
    },
    // Whether the cloud voice can read at all, as far as the page knows.
    usable: source => source !== 'device' && Boolean(makeAudio) && Boolean(status && status.ready) && !blocked(),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

// The "audio element" of the Android app. A WebView's <audio> takes the phone's audio focus for good with a sound of more than a few seconds, so music
// would never come back after an answer. Web Audio takes none: `hold()` pauses other sound while the answer plays and returns what lets it go on
// ("Other sound while the microphone records" in docs/design/input.md). It takes the reading's Blob as `src`, with the surface `read` and `prime` use.
export function webAudioElement({ Context, hold }) {
  let context = null;
  let source = null;
  let unhold = null;
  let turn = 0;
  const halt = () => {
    turn += 1;
    if (source) {
      source.onended = null;
      try { source.stop(); } catch { /* over */ }
      source = null;
    }
    if (unhold) { unhold(); unhold = null; }
  };
  const element = {
    src: '', onplaying: null, onended: null, onerror: null,
    pause: halt,
    async play() {
      halt();
      const mine = turn;
      const data = element.src;
      if (!context) context = new Context();
      void context.resume();
      if (!data || typeof data.arrayBuffer !== 'function') return; // the silence of `prime`: the context is running now
      const buffer = await context.decodeAudioData(await data.arrayBuffer());
      if (mine !== turn) return;
      source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        if (mine !== turn) return;
        halt();
        if (element.onended) element.onended();
      };
      unhold = hold();
      source.start();
      if (element.onplaying) element.onplaying();
    },
  };
  return element;
}

// The page's one.
let shared = null;
export function cloudVoice() {
  if (shared) return shared;
  const able = typeof window !== 'undefined' && typeof window.Audio === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  // The Android app (it has the `tagentMic` listener): see webAudioElement.
  const inApp = typeof window !== 'undefined' && Boolean(window.tagentMic && window.VoiceInput && window.AudioContext);
  const player = inApp
    ? { makeAudio: () => webAudioElement({ Context: window.AudioContext, hold: window.VoiceInput.holdSound }), createUrl: blob => blob, revokeUrl: () => {} }
    : { makeAudio: able ? () => new window.Audio() : null, createUrl: blob => URL.createObjectURL(blob), revokeUrl: url => URL.revokeObjectURL(url) };
  shared = createCloudVoice({
    fetchImpl: (...args) => window.fetch(...args), ...player,
    silenceDevice: () => {
      const speech = synth();
      try { if (speech) speech.cancel(); else nativeVoice().stop(); } catch { /* nothing to stop */ }
    },
  });
  return shared;
}
