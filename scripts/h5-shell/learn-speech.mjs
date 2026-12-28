// Speech for the Learn page: reading English aloud with the browser's speechSynthesis (an en-US voice when there is one) or, in the Android app, with the
// phone's own text-to-speech engine through the app's bridge `window.tagentSpeech` (below: Android System WebView has no speechSynthesis), and hearing the person
// for "Say it": the page's own voice input (public/js/voice-input.js, `window.VoiceInput`, when it is turned on) or else the browser's
// SpeechRecognition in en-US. See "Speech" in docs/design/learn-english-page.md and "The phone's own voice" in docs/design/learn-english-voice.md.

import { claimReading, createNativeVoice, nativeVoice as native, pickVoice, synth, NATIVE_ASK_MS, NATIVE_RATE_SLOW, NATIVE_REASONS } from './speech-out.mjs';

// The voice choice and the phone's own voice are shared with the steward's answers (speech-out.mjs).
export { createNativeVoice, pickVoice, NATIVE_ASK_MS, NATIVE_RATE_SLOW, NATIVE_REASONS };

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
  claimReading('learn');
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
  claimReading('learn');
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
