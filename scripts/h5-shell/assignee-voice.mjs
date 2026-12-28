// The recording of a held assignee button ("Hold to speak" in docs/design/attention-assignees.md). It is the page's own voice input
// (public/js/voice-input.js, the same recognition service, permission and settings) attached to a text box and a button of its own that are never shown,
// so the recognised text comes here and not to a session's input. `createRecorder` answers null where the page has no voice input. The tiles of the
// Recent row use it the same way, with a hidden box of their own (`id`; "Recent row" in docs/design/session-switcher.md).
export function createRecorder({ Voice = typeof window !== 'undefined' ? window.VoiceInput : null, doc = typeof document !== 'undefined' ? document : null, id = 'h5-assignee-voice' } = {}) {
  if (!Voice || typeof Voice.attach !== 'function' || !doc) return null;
  const host = doc.createElement('div');
  host.id = id;
  host.hidden = true;
  const textarea = doc.createElement('textarea');
  const button = doc.createElement('button');
  button.type = 'button';
  button.setAttribute('data-voice-choices', ''); // the recording is shown by the overlay, not by the floating wave
  host.append(textarea, button);
  doc.body.append(host);
  let failure = null;
  let live = null;
  button.addEventListener('voice-fail', event => { event.preventDefault(); failure = event.detail || {}; });
  button.addEventListener('voice-live', () => { if (live) live(); });
  const control = Voice.attach({ textarea, button, refocus: false });
  return {
    get enabled() { return control.enabled !== false && Voice.enabled !== false; },
    prime: () => { if (control.prime) control.prime(); },
    unprime: () => { if (control.unprime) control.unprime(); },
    // Starts to record. `onLive`: the microphone is live. -> false when nothing was started (the recorder said why itself).
    start(onLive) {
      failure = null;
      live = onLive || null;
      textarea.value = '';
      void control.start();
      return control.state !== 'idle' || Boolean(failure);
    },
    // Ends the recording. -> { text, failure } once the last words are there.
    async finish() {
      await control.finish();
      return { text: textarea.value.trim(), failure };
    },
    cancel() { live = null; control.cancel(); textarea.value = ''; },
    get failure() { return failure; },
    onFail(listener) { button.addEventListener('voice-fail', event => listener(event.detail || {})); },
    // The words as they are recognised, and the recording being over (a voice conversation follows both).
    onText(listener) { textarea.addEventListener('input', () => listener(textarea.value)); },
    onIdle(listener) { button.addEventListener('voice-state', event => { if (event.detail && event.detail.state === 'idle') listener(); }); },
    dispose() { control.cancel(); host.remove(); },
  };
}
