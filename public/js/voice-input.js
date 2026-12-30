// Voice input for the text box above the terminal. The microphone is captured in the browser, resampled to 16 kHz mono 16-bit PCM and streamed over the browser's own WebSocket straight to the recognition engine of the settings, Alibaba Cloud real-time speech recognition (Fun-ASR) or Tencent Cloud real-time speech recognition, so the audio uses no bandwidth of the Client server.
// The server only keeps the settings and mints a short-lived token or signed address (POST /api/speech/token); the real key never reaches the browser.
// The recognized text is typed into the box (live while speaking); the user reads it and presses Enter as usual, so nothing is translated or sent to the terminal without a review.
const VoiceInput = (() => {
  const TARGET_RATE = 16000;
  const FRAME_SAMPLES = 1600; // 100 ms per WebSocket frame
  const MAX_SESSION_MS = 5 * 60 * 1000; // a forgotten microphone must not run up the bill
  // Audio kept while the token and the task are starting: at most 60 seconds, far more than either takes (a token request is given up on after 10). When it
  // is full the recording stops and keeps what it has; the first words are never dropped.
  const MAX_PENDING_BYTES = TARGET_RATE * 2 * 60;
  const FINISH_TIMEOUT_MS = 8000;
  const STOP_TIMEOUT_MS = 10000;
  const HIGH_PASS_HZ = 100;
  const HOLD_MS = 350; // a press shorter than this is a tap, not a long press
  const STAY_MS = 20000; // after a recording the microphone stays ready (but off) this long, so the next sentence starts at once
  const INTENT_REST_MS = 150; // a pointer that rests this long on a microphone button gets the microphone ready
  const INTENT_LEAVE_MS = 3000; // and it is let go this long after the pointer or the focus has left
  const INTENT_MAX_MS = 30000; // a button that left the page under the pointer sends no leave: an intent never lasts longer than this
  const NO_CLICK_MS = 400; // a press whose click has not come this long after it ended was not a click (released elsewhere)
  const SILENT_MS = 1000; // a recording live at least this long whose audio is all zeros had no sound from the microphone at all
  const NO_SOUND = 'No sound from the microphone. Check the input device in the system\'s sound settings.';
  // The worklet posts the microphone blocks only while it is on (a message `false` turns it off): a microphone that is only kept ready costs nothing.
  const WORKLET = 'registerProcessor("pcm-capture", class extends AudioWorkletProcessor { constructor() { super(); this.on = true; this.port.onmessage = event => { this.on = event.data !== false; }; } process(inputs) { if (!this.on) return true; const channel = inputs[0] && inputs[0][0]; if (channel) this.port.postMessage(channel.slice()); return true; } });';
  const MIC_CONSTRAINTS = { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } };
  // Kept in this browser, not in the shared page state: they are about this device's microphone and its permission (docs/design/shared-page-state.md).
  const KEEP_KEY = 'voice-keep-mic';
  const STAY_KEY = 'voice-stay-ready';
  const ENABLED_KEY = 'voice-enabled';
  const TIMINGS_KEY = 'voice-start-times'; // the start delays of this device's last recordings (numbers and fixed words only: no audio, no text)
  const TIMINGS_MAX = 20;
  // How the microphone was found at the press: not there yet, made ready by the pointer or the focus, still ready from the recording before, always ready.
  const KINDS = ['cold', 'intent', 'after', 'always'];

  const millis = value => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null);
  const within = (min, max) => value => (Number.isFinite(value) && value >= min && value <= max ? value : undefined);
  const count = value => (Number.isInteger(value) ? within(0, 1e7)(value) : undefined);
  const oneOf = words => value => (words.includes(value) ? value : undefined);
  const rounded = (check, digits) => value => (check(value) === undefined ? undefined : Math.round(value * 10 ** digits) / 10 ** digits);
  // What an entry may say about the audio and the results of its recording; each field is optional, and one of another type or out of range is left out.
  const DETAILS = {
    ms: rounded(within(0, 86400000), 0), // how long the recording was live
    peak: rounded(within(0, 1), 3), // the largest sample, 0 to 1
    blocks: count, zero: count, // blocks of audio, and how many of them held only zeros
    results: count, chars: count, // results with text from the service, and the length of the text (never the text)
    rate: within(1000, 768000), trackRate: within(1000, 768000),
    muted: oneOf([true]),
    ctx: oneOf(['suspended', 'interrupted', 'closed']), // the audio context's state at the end, when not running
    end: oneOf(['done', 'timeout', 'fail', 'cancel', 'reset']),
    provider: oneOf(['bailian', 'tencent']),
  };
  // One entry of the start delays: when, how the microphone was found, and the milliseconds from the press until the microphone was live (`mic`), the first
  // audio went to the service (`sent`) and the service was ready (`ready`); null for what did not happen. An entry without a live microphone is not kept.
  function timingEntry(value) {
    if (!value || !KINDS.includes(value.kind) || !Number.isFinite(value.at) || millis(value.mic) === null) return null;
    const entry = { at: value.at, kind: value.kind, mic: millis(value.mic), sent: millis(value.sent), ready: millis(value.ready) };
    for (const [name, check] of Object.entries(DETAILS)) {
      const kept = check(value[name]);
      if (kept !== undefined) entry[name] = kept;
    }
    return entry;
  }
  // The stored list, newest first; anything broken is left out.
  function parseTimings(text) {
    try { const list = JSON.parse(text); return Array.isArray(list) ? list.map(timingEntry).filter(Boolean).slice(0, TIMINGS_MAX) : []; } catch { return []; }
  }
  const addTiming = (list, value) => { const entry = timingEntry(value); return entry ? [entry, ...list].slice(0, TIMINGS_MAX) : list; };

  // Converts a stream of Float32 microphone blocks at inRate into Int16 samples at outRate (linear interpolation); the tail of a block is kept for the next call.
  function createResampler(inRate, outRate = TARGET_RATE) {
    const ratio = inRate / outRate;
    let rest = new Float32Array(0);
    let position = 0;
    return {
      push(input) {
        const joined = new Float32Array(rest.length + input.length);
        joined.set(rest);
        joined.set(input, rest.length);
        const out = [];
        while (position + 1 < joined.length) {
          const index = Math.floor(position);
          const fraction = position - index;
          const value = Math.max(-1, Math.min(1, joined[index] * (1 - fraction) + joined[index + 1] * fraction));
          out.push(value < 0 ? Math.round(value * 0x8000) : Math.round(value * 0x7fff));
          position += ratio;
        }
        // The next output position can lie beyond this block; keep it relative to the next block instead of losing the samples in between.
        const drop = Math.min(Math.floor(position), joined.length);
        rest = joined.slice(drop);
        position -= drop;
        return Int16Array.from(out);
      },
    };
  }

  // Text shown in the box: what was there before recording, the finished sentences and the sentence still being recognized.
  const compose = (base, committed, partial) => base + committed + partial;

  // The recognized text is one segment of the box, [start, start + length), placed at the caret when the recording starts. The person may type while
  // speaking: before each update the box is compared with what was last written there, and the segment follows the edit. An edit before the segment (or
  // right at its start) moves it, one after it changes nothing, and an edit inside it makes the text so far the person's own (`inside`: the segment
  // starts again, empty, where that edit ended). Returns { start, length, inside }.
  function follow(shown, current, start, length) {
    if (shown === current) return { start, length, inside: false };
    const tail = shown.slice(start); // the segment and everything after it
    if (current.endsWith(tail)) return { start: current.length - tail.length, length, inside: false };
    if (current.startsWith(shown.slice(0, start + length))) return { start, length, inside: false };
    let suffix = 0; // the end that is still as it was written: the segment starts again just before it
    const room = Math.min(shown.length, current.length);
    while (suffix < room && shown[shown.length - 1 - suffix] === current[current.length - 1 - suffix]) suffix += 1;
    return { start: Math.max(0, current.length - Math.min(suffix, shown.length - start - length)), length: 0, inside: true };
  }

  // The message of a failed Tencent Cloud answer (`code` not 0); the same table as services/speech-tencent.js.
  function tencentError(code, message) {
    const reason = String(message || '').slice(0, 200);
    if (code === 4002 && /permission|unauthorized|\bCAM\b|\u6743\u9650|\u672a\u6388\u6743/i.test(reason)) return 'The Tencent Cloud key has no permission for speech recognition: allow it in Tencent Cloud access management (a key limited to storage cannot use it)';
    if (code === 4002) return 'Tencent Cloud refused the key: check the SecretId, SecretKey and App ID';
    if (code === 4003) return 'Speech recognition is not enabled for this Tencent Cloud account: turn it on in the Tencent Cloud console';
    if (code === 4004 || code === 4005) return 'The Tencent Cloud account has no speech recognition quota left or is overdue';
    if (code === 4006) return 'Too many speech recognition connections at once; please retry later';
    return `Speech recognition failed: ${reason || `error ${code}`}`;
  }

  // One connection to Tencent Cloud (signed address → first answer with code 0 → audio → {"type":"end"} → final: 1). Same callbacks and methods as
  // createRecognizer. The service refuses audio that comes much faster than it was spoken, so what waited for the connection goes out at twice real time.
  function createTencentRecognizer({ url, WebSocketImpl, callbacks }) {
    let state = 'connecting'; // connecting → starting → ready → finishing → closed
    let queue = [];
    let queuedBytes = 0;
    let pace = null; // the timer that sends the next waiting block
    let finishRequested = false;
    let finishTimer;
    let lastFinal = ''; // the last finished sentence, to put a space between two English ones
    let sent = false;
    const ws = new WebSocketImpl(url);
    ws.binaryType = 'arraybuffer';

    function close() {
      if (state === 'closed') return;
      state = 'closed';
      clearTimeout(finishTimer);
      clearTimeout(pace);
      queue = [];
      try { ws.close(); } catch { /* already closed */ }
    }
    function fail(message) {
      if (state === 'closed') return;
      close();
      callbacks.onError(message);
    }
    function deliver(chunk) {
      ws.send(chunk);
      if (!sent) { sent = true; if (callbacks.onSent) callbacks.onSent(); }
    }
    function pump() {
      pace = null;
      if (state !== 'ready') return;
      const chunk = queue.shift();
      if (chunk) {
        queuedBytes -= chunk.byteLength;
        deliver(chunk);
        pace = setTimeout(pump, queue.length || finishRequested ? chunk.byteLength / (TARGET_RATE * 2) * 500 : 0);
      } else if (finishRequested) {
        state = 'finishing';
        ws.send(JSON.stringify({ type: 'end' }));
        finishTimer = setTimeout(() => fail('Speech recognition did not finish in time'), FINISH_TIMEOUT_MS);
      }
    }

    ws.onopen = () => { if (state === 'connecting') state = 'starting'; };
    ws.onmessage = event => {
      if (typeof event.data !== 'string' || state === 'closed') return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (!message || typeof message.code !== 'number') return;
      if (message.code !== 0) { fail(tencentError(message.code, message.message)); return; }
      if (state === 'connecting' || state === 'starting') {
        state = 'ready';
        callbacks.onReady();
        pump();
      }
      const result = message.result;
      if (result && typeof result.voice_text_str === 'string' && result.voice_text_str) {
        const space = /[A-Za-z0-9.,!?]$/.test(lastFinal) && /^[A-Za-z0-9]/.test(result.voice_text_str) ? ' ' : '';
        const final = result.slice_type === 2;
        callbacks.onResult({ text: space + result.voice_text_str, sentenceId: result.index, final });
        if (final) lastFinal = result.voice_text_str;
      }
      if (message.final === 1) { close(); callbacks.onDone(); }
    };
    ws.onerror = () => fail('Cannot reach the speech recognition service; check the network');
    ws.onclose = () => fail('The speech recognition connection closed unexpectedly');

    return {
      sendAudio(chunk) {
        if (state === 'closed' || state === 'finishing' || finishRequested || queuedBytes + chunk.byteLength > MAX_PENDING_BYTES) return;
        if (state === 'ready' && !pace && !queue.length) { deliver(chunk); return; }
        queue.push(chunk);
        queuedBytes += chunk.byteLength;
        if (state === 'ready' && !pace) pump();
      },
      finish() {
        if (finishRequested || state === 'closed') return;
        finishRequested = true;
        if (state === 'ready' && !pace) pump();
      },
      close,
    };
  }

  // One recognition task on the speech service (run-task → task-started → audio → finish-task → task-finished).
  // callbacks: onReady(), onResult({ text, sentenceId, final }), onDone(), onError(message), and optionally onSent() at the first audio sent. Returns { sendAudio, finish, close }.
  function createRecognizer({ provider, url, token, model, language, noiseThreshold, vocabularyId, hotwords, WebSocketImpl = WebSocket, callbacks }) {
    if (provider === 'tencent') return createTencentRecognizer({ url, WebSocketImpl, callbacks }); // the settings are part of the signed address
    const taskId = crypto.randomUUID();
    const frame = (action, payload) => JSON.stringify({ header: { action, task_id: taskId, streaming: 'duplex' }, payload });
    let state = 'connecting'; // connecting → starting → ready → finishing → closed
    let pending = [];
    let pendingBytes = 0;
    let finishRequested = false;
    let finishTimer;
    let sent = false;
    // The browser cannot set an Authorization header on a WebSocket, so the service accepts the token as a query parameter.
    const ws = new WebSocketImpl(`${url}?api_key=${encodeURIComponent(token)}`);
    ws.binaryType = 'arraybuffer';

    function close() {
      if (state === 'closed') return;
      state = 'closed';
      clearTimeout(finishTimer);
      pending = [];
      try { ws.close(); } catch { /* already closed */ }
    }
    function fail(message) {
      if (state === 'closed') return;
      const wasConnecting = state === 'connecting' || state === 'starting';
      close();
      callbacks.onError(wasConnecting && !message ? 'Cannot reach the speech recognition service' : message);
    }
    function deliver(chunk) {
      ws.send(chunk);
      if (!sent) { sent = true; if (callbacks.onSent) callbacks.onSent(); }
    }
    function sendFinish() {
      state = 'finishing';
      ws.send(frame('finish-task', { input: {} }));
      finishTimer = setTimeout(() => fail('Speech recognition did not finish in time'), FINISH_TIMEOUT_MS);
    }

    ws.onopen = () => {
      if (state !== 'connecting') return;
      state = 'starting';
      const parameters = { format: 'pcm', sample_rate: TARGET_RATE };
      if (language) parameters.language_hints = [language];
      if (typeof noiseThreshold === 'number') parameters.speech_noise_threshold = noiseThreshold; // how sure the service must be that a sound is speech, not noise
      if (vocabularyId) parameters.vocabulary_id = vocabularyId; // a hot word list made in advance
      // Words to favor go in as context: a user message of type input_text (the service reads at most 400 characters).
      const input = hotwords ? { context: [{ role: 'user', content: [{ type: 'input_text', text: hotwords }] }] } : {};
      ws.send(frame('run-task', { task_group: 'audio', task: 'asr', function: 'recognition', model, parameters, input }));
    };
    ws.onmessage = event => {
      if (typeof event.data !== 'string' || state === 'closed') return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      const name = message && message.header && message.header.event;
      if (name === 'task-started') {
        state = 'ready';
        for (const chunk of pending) deliver(chunk);
        pending = []; pendingBytes = 0;
        callbacks.onReady();
        if (finishRequested) sendFinish();
      } else if (name === 'result-generated') {
        const sentence = message.payload && message.payload.output && message.payload.output.sentence;
        if (!sentence || sentence.heartbeat || typeof sentence.text !== 'string') return;
        callbacks.onResult({ text: sentence.text, sentenceId: sentence.sentence_id, final: sentence.sentence_end === true });
      } else if (name === 'task-finished') {
        close();
        callbacks.onDone();
      } else if (name === 'task-failed') {
        const reason = String(message.header.error_message || message.header.error_code || 'unknown error').slice(0, 200);
        fail(`Speech recognition failed: ${reason}`);
      }
    };
    ws.onerror = () => fail('Cannot reach the speech recognition service; check the network');
    ws.onclose = () => fail('The speech recognition connection closed unexpectedly');

    return {
      sendAudio(chunk) {
        if (state === 'ready') deliver(chunk);
        else if ((state === 'connecting' || state === 'starting') && pendingBytes + chunk.byteLength <= MAX_PENDING_BYTES) { pending.push(chunk); pendingBytes += chunk.byteLength; }
      },
      finish() {
        if (finishRequested || state === 'closed') return;
        finishRequested = true;
        if (state === 'ready') sendFinish();
      },
      close,
    };
  }

  if (typeof document === 'undefined') return { createResampler, createRecognizer, tencentError, compose, follow, parseTimings, addTiming };

  const tell = (message, type) => (typeof notify === 'function' ? notify(message, type) : (typeof alert === 'function' ? alert(message) : undefined));
  // The page has no shared API helper, so the recording asks for its token with its own request.
  async function requestToken() {
    const res = await fetch('/api/speech/token', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: '{}' });
    const body = await res.text();
    let data = null;
    try { data = body ? JSON.parse(body) : null; } catch { /* plain-text error */ }
    // `linked`: nothing is wrong with the microphone, so the message is shown as it is.
    if (!res.ok) throw Object.assign(new Error((typeof I18n !== 'undefined' ? I18n.errorOf(data) : data && data.error) || body || `HTTP ${res.status}`), { linked: Boolean(data && data.error === 'LINKED_PROVIDER_OFFLINE') });
    return data;
  }
  const errorText = error => {
    let message = (error && error.message) || 'Voice input failed';
    try { message = JSON.parse(message).error || message; } catch { /* keep the original text */ }
    return message;
  };

  // A small sound wave that floats above the microphone button while a recording runs, so the person sees the voice is heard.
  // The choice bubbles of the page's shell replace it on the session's microphone.
  const WAVE_BARS = 16;
  function createWave(button) {
    let root, bars, levels = new Array(WAVE_BARS).fill(0);
    function build() {
      if (!document.getElementById('vi-wave-style')) {
        const style = document.createElement('style');
        style.id = 'vi-wave-style';
        style.textContent = '.vi-wave{position:fixed;z-index:2147483000;display:flex;align-items:center;gap:2px;height:32px;padding:0 10px;border-radius:16px;background:rgba(30,30,30,.92);box-shadow:0 2px 8px rgba(0,0,0,.35);pointer-events:none}.vi-wave[hidden]{display:none}.vi-wave i{display:block;width:3px;min-height:3px;border-radius:2px;background:#e5484d;transition:height 60ms linear}';
        document.head.append(style);
      }
      root = document.createElement('div');
      root.className = 'vi-wave';
      root.hidden = true;
      root.setAttribute('aria-hidden', 'true');
      bars = Array.from({ length: WAVE_BARS }, () => { const bar = document.createElement('i'); root.append(bar); return bar; });
      document.body.append(root);
    }
    function paint() { bars.forEach((bar, index) => { bar.style.height = `${Math.max(3, Math.round(levels[index] * 24))}px`; }); }
    function place() {
      const box = button.getBoundingClientRect();
      const width = root.offsetWidth || 90;
      root.style.left = `${Math.max(4, Math.min(window.innerWidth - width - 4, box.left + box.width / 2 - width / 2))}px`;
      root.style.top = `${Math.max(4, box.top - 38)}px`;
    }
    return {
      show() { // cosmetic only: a failure here must never stop the recording
        try { if (!root) build(); levels = new Array(WAVE_BARS).fill(0); paint(); root.hidden = false; place(); } catch { root = null; }
      },
      hide() { if (root) root.hidden = true; },
      // `rms` is the loudness of one audio block, 0 to 1.
      level(rms) {
        if (!root || root.hidden) return;
        levels.shift();
        levels.push(Math.min(1, Math.sqrt(rms) * 1.6));
        paint();
      },
    };
  }

  // The audio graph that connects a microphone stream to the capture worklet; it ends in a muted gain so the graph is pulled without playing the microphone back.
  function connectGraph(context, stream, node) {
    const silent = context.createGain();
    silent.gain.value = 0;
    // A high-pass filter at 100 Hz takes out the rumble of fans, traffic and handling noise, which carries no speech.
    const source = context.createMediaStreamSource(stream);
    if (context.createBiquadFilter) {
      const filter = context.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = HIGH_PASS_HZ;
      source.connect(filter);
      filter.connect(node);
    } else source.connect(node);
    node.connect(silent);
    silent.connect(context.destination);
    return silent;
  }

  // ── The "Voice input" setting (Settings, Voice input; saved on this device like keeping the microphone ready; on by default) ──
  // Off: `data-voice-off` on <html> hides every microphone button and the keep-ready switch (h5.css). The buttons stay in the page, because the terminal's
  // is attached only once, here. Nothing can start a recording (`start` and the press handler ask first), a running recording ends and keeps its text, and
  // a kept microphone is let go. The keep-ready choice itself is kept, so it comes back with voice input.
  const voice = { enabled: true, listeners: new Set(), recordings: new Set() };
  const LocalKeys = window.TALocalKeys || { get: () => null, set: () => false }; // the registry of browser storage (public/js/local-keys.js)
  voice.enabled = LocalKeys.get(ENABLED_KEY) !== '0'; // storage blocked: on
  function markPage() {
    const page = document.documentElement;
    if (page && page.toggleAttribute) page.toggleAttribute('data-voice-off', !voice.enabled);
  }
  markPage();

  // Asking for the microphone and loading the audio worklet take the most of the time between the press and the start of the recording, and nothing said in that
  // time is recorded. So one audio graph (microphone → worklet) can be kept running but off (the worklet posts nothing), and a recording just switches it on.
  // It is kept for as long as one of these holds: "Keep the microphone ready" (off by default: the browser's microphone indicator shows all the time), the 20
  // seconds after a recording ("Stay ready after speaking", on by default), or a pointer resting on a microphone button or its keyboard focus. Never while the
  // page is hidden or voice input is off.
  const pool = {
    wanted: LocalKeys.get(KEEP_KEY) === '1', // storage blocked: off
    stay: LocalKeys.get(STAY_KEY) !== '0', // storage blocked: on
    graph: null, building: null, context: null, // the kept graph; one being made, and its audio context
    claims: 0, // presses waiting for the one being made
    recording: 0, // buttons whose recording holds a microphone now: no second one is made for an intent meanwhile
    lingerUntil: 0, intents: new Map(), // button → { on, timer } of the pointer or focus on it
    listeners: new Set(), stayListeners: new Set(),
  };
  let timings = parseTimings(LocalKeys.get(TIMINGS_KEY));
  const timingListeners = new Set();
  function keepTiming(value) {
    const next = addTiming(timings, value);
    if (next === timings) return;
    timings = next;
    LocalKeys.set(TIMINGS_KEY, JSON.stringify(timings)); // storage blocked: kept until the page closes
    for (const listener of timingListeners) listener(timings);
  }

  const warmAvailable = () => Boolean(typeof navigator !== 'undefined' && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
  const hidden = () => typeof document !== 'undefined' && Boolean(document.hidden);
  // Other sound (music) makes way while the page records: the Android app is told over its `tagentMic` listener ("Other sound while the microphone
  // records" in docs/design/input.md). A browser has no such listener. Several may hold at once (a voice conversation and its recordings).
  const sound = { holds: 0, told: false };
  function tellSound() {
    const app = window.tagentMic;
    const wanted = sound.holds > 0 && !hidden();
    if (!app || wanted === sound.told) return;
    sound.told = wanted;
    app.postMessage(wanted ? 'hold' : 'release');
  }
  // Returns the function that lets go (calling it again does nothing).
  function holdSound() {
    let held = true;
    sound.holds += 1;
    tellSound();
    return () => { if (!held) return; held = false; sound.holds -= 1; tellSound(); };
  }
  const intended = () => [...pool.intents.values()].some(intent => intent.on);
  const keeps = () => voice.enabled && !hidden() && (pool.wanted || intended() || Date.now() < pool.lingerUntil);
  const tracksEnded = graph => graph.stream.getTracks().some(track => track.readyState !== 'live') || graph.context.state === 'closed';
  // A timer that does not keep a Node test process alive.
  function later(fn, ms) {
    const timer = setTimeout(fn, ms);
    if (timer && timer.unref) timer.unref();
    return timer;
  }
  const newContext = () => {
    const Context = window.AudioContext || window.webkitAudioContext;
    const context = new Context();
    context.resume().catch(() => {}); // made inside a press (iOS Safari needs that); one made outside stays suspended until the press resumes it
    return context;
  };
  // Asks for the microphone and loads the worklet, at the same time. The graph is not connected yet, so nothing is lost when the caller sets the listener first.
  let micGrantedHere = false;
  async function openGraph(context) {
    let stream = null;
    try {
      const loaded = context.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
      loaded.catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
      micGrantedHere = true;
      await loaded;
      const graph = { context, stream, node: new AudioWorkletNode(context, 'pcm-capture'), silent: null, inUse: false, kind: 'cold' };
      for (const track of stream.getTracks()) track.onended = () => { if (pool.graph === graph && !graph.inUse) dropGraph(); }; // the system took the microphone away
      return graph;
    } catch (error) {
      if (stream) for (const track of stream.getTracks()) track.stop();
      if (context.state !== 'closed') context.close().catch(() => {});
      throw error;
    }
  }
  function destroyGraph(graph) {
    graph.node.port.onmessage = null;
    try { graph.node.disconnect(); } catch { /* already disconnected */ }
    if (graph.silent) { try { graph.silent.disconnect(); } catch { /* already disconnected */ } }
    for (const track of graph.stream.getTracks()) { track.onended = null; track.stop(); }
    if (graph.context.state !== 'closed') graph.context.close().catch(() => {});
  }
  function dropGraph() {
    const graph = pool.graph;
    pool.graph = null;
    if (graph) destroyGraph(graph);
  }
  // Lets the kept graph go when nothing holds it any more.
  function sweep() { if (pool.graph && !pool.graph.inUse && !keeps()) dropGraph(); }
  // Makes the kept graph when something holds one. `manual`: the person has just turned "Keep the microphone ready" on; a refusal is then said and the option
  // turns itself off. Any other attempt fails quietly.
  function warmUp(manual = false) {
    if (!keeps() || pool.graph || pool.building || pool.recording || !warmAvailable()) return pool.building || Promise.resolve();
    const context = newContext();
    pool.context = context;
    pool.building = (async () => {
      try {
        const graph = await openGraph(context);
        if (!pool.claims && !keeps()) { destroyGraph(graph); return; }
        graph.kind = pool.wanted ? 'always' : 'intent';
        graph.node.port.postMessage(false);
        graph.silent = connectGraph(graph.context, graph.stream, graph.node);
        pool.graph = graph;
      } catch (error) {
        if (manual) {
          const denied = error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
          setKeepWarm(false);
          tell(denied ? 'Microphone access was denied; allow it in the browser settings' : `Cannot keep the microphone ready: ${errorText(error)}`, 'error');
        }
      } finally { pool.building = null; pool.context = null; }
    })();
    return pool.building;
  }
  // The kept graph for a recording (its microphone live, its context open), or null.
  function takeReady() {
    const graph = pool.graph;
    if (!graph || graph.inUse) return null;
    if (tracksEnded(graph)) { dropGraph(); return null; }
    graph.inUse = true;
    return graph;
  }
  // A recording (or a press that came to nothing) is done with `graph`: switch it off, and keep it or let the microphone go. `linger`: a recording ran.
  // `discard`: the graph gave no sound, so it is let go at once and the next recording gets a new one.
  function giveBack(graph, linger, discard = false) {
    graph.inUse = false;
    graph.node.port.onmessage = null;
    graph.node.port.postMessage(false);
    if (discard) pool.lingerUntil = 0;
    else if (linger && pool.stay) {
      pool.lingerUntil = Date.now() + STAY_MS;
      later(sweep, STAY_MS + 20);
    }
    if (discard || !keeps() || tracksEnded(graph) || (pool.graph && pool.graph !== graph)) {
      if (pool.graph === graph) pool.graph = null;
      destroyGraph(graph);
    } else {
      if (!graph.silent) graph.silent = connectGraph(graph.context, graph.stream, graph.node);
      graph.kind = pool.wanted ? 'always' : Date.now() < pool.lingerUntil ? 'after' : 'intent';
      pool.graph = graph;
    }
    void warmUp();
  }
  // A press has what the pointer or the focus were for: after the recording only the 20 seconds (or "keep ready") hold the microphone.
  function forgetIntents() {
    for (const intent of pool.intents.values()) clearTimeout(intent.timer);
    pool.intents.clear();
  }
  // The page is hidden or voice input is off: nothing holds the microphone ("keep ready" takes it again when the page is shown).
  function letGo() {
    pool.lingerUntil = 0;
    forgetIntents();
    if (pool.graph && !pool.graph.inUse) dropGraph();
  }
  // Only a microphone the person has already allowed is made ready without a press: resting a pointer must never bring up the permission question.
  async function micGranted() {
    try { return (await navigator.permissions.query({ name: 'microphone' })).state === 'granted'; } catch { return micGrantedHere; }
  }
  // The pointer or the keyboard focus came to a microphone button (`on`) or left it. `rest`: how long it has to stay before the microphone is made ready.
  function intend(owner, on, rest = INTENT_REST_MS) {
    const before = pool.intents.get(owner);
    const end = () => { pool.intents.delete(owner); sweep(); };
    if (!on) {
      if (!before) return;
      clearTimeout(before.timer);
      if (!before.on) pool.intents.delete(owner); // left before it had rested
      else before.timer = later(end, INTENT_LEAVE_MS);
      return;
    }
    if (before) clearTimeout(before.timer);
    if (!voice.enabled || !warmAvailable()) return;
    const intent = { on: Boolean(before && before.on), timer: null };
    pool.intents.set(owner, intent);
    intent.timer = later(async () => {
      if (!(await micGranted()) || pool.intents.get(owner) !== intent) return;
      intent.on = true;
      intent.timer = later(end, INTENT_MAX_MS);
      void warmUp();
    }, intent.on ? 0 : rest);
  }
  function setKeepWarm(on) {
    const value = Boolean(on) && warmAvailable();
    pool.wanted = value;
    LocalKeys.set(KEEP_KEY, value ? '1' : '0'); // storage blocked: kept until the page closes
    if (value) void warmUp(true);
    else sweep();
    for (const listener of pool.listeners) listener(value);
  }
  function setStayReady(on) {
    pool.stay = Boolean(on);
    LocalKeys.set(STAY_KEY, pool.stay ? '1' : '0'); // storage blocked: kept until the page closes
    if (!pool.stay) { pool.lingerUntil = 0; sweep(); }
    for (const listener of pool.stayListeners) listener(pool.stay);
  }
  function applyEnabled(value) {
    if (value === voice.enabled) return;
    voice.enabled = value;
    markPage();
    if (value) void warmUp();
    else {
      for (const recording of voice.recordings) recording.halt();
      letGo(); // a microphone that is still being requested is let go when it arrives (warmUp, start)
    }
    for (const listener of voice.listeners) listener(value);
  }
  function setEnabled(on) {
    const value = Boolean(on);
    LocalKeys.set(ENABLED_KEY, value ? '1' : '0'); // storage blocked: kept until the page closes
    applyEnabled(value);
  }
  if (typeof document !== 'undefined' && document.addEventListener && typeof window !== 'undefined' && window.addEventListener) {
    document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); else void warmUp(); tellSound(); });
    window.addEventListener('pagehide', letGo);
    // Turned off in another tab of this browser: this tab must not keep the microphone either.
    window.addEventListener('storage', event => { if (event.key === ENABLED_KEY) applyEnabled(event.newValue !== '0'); });
  }

  // textarea: the box to fill; button: the microphone toggle; onNotConfigured: called when the server has no speech key yet.
  // readySound: play a short chime once the microphone is live, so the person knows when to speak (nothing recorded is thrown away for it). The button
  // and a `voice-live` event (the shell's vibration) say the same moment.
  // refocus: put the focus in the box when a recording has ended (not for the page's own button: what happens then is the shell's choice).
  // The button is click to start, click to stop. A press is offered first as the event `voice-press` (detail `{ event }`, the pointerdown): a listener
  // that takes it (`preventDefault`) does everything for that press and its click through the controller. The page's shell takes the presses of the
  // session's microphone: hold to talk with the choice bubbles (scripts/h5-shell/voice-hold.mjs).
  function attach({ textarea, button, onNotConfigured, refocus = true, readySound = false }) {
    // idle → connecting (the microphone is not live yet: nothing is recorded) → listening (live: speech is kept) → stopping → idle
    let state = 'idle';
    let recognizer, graph, resampler, stopTimer, limitTimer;
    let holdsMic = false; // counted in pool.recording
    let unhush = null; // lets other sound go on again (holdSound)
    let live = false, startedAt = 0, timing = null; // this recording: whether a block has come, when it was pressed, and its start delays
    let liveAt = 0, noSound = false, unwatch = null; // when it went live, whether its audio was all zeros, and what takes the `mute` listener off
    let committed = '', partial = '';
    // Where the recognized text goes (see follow): the segment's start and length, the box as last written, and the part of the sentence being
    // recognized that the person has already taken over by editing inside it (it is not written twice).
    let segStart = 0, segLength = 0, written = null, taken = '';
    let frame = new Int16Array(FRAME_SAMPLES);
    let filled = 0;
    let run = 0; // identifies the current start; an older start that is still waiting must not touch a newer one
    const wave = createWave(button);
    void warmUp(); // when the person has kept the microphone ready on this device, it is ready as soon as a microphone button exists
    let early = [], earlyBytes = 0, stopAfterToken = false; // audio recorded before the recognizer exists (the token is still being fetched)
    let primed = null; // an audio context made inside a press for a recording that starts a moment later (`prime`)
    // A control that starts a recording only after a press was held (an assignee of T-Attention) makes the audio context inside the press, as iOS Safari
    // needs; `start` takes it, `unprime` lets it go after a short press.
    function prime() {
      if (voice.enabled && warmAvailable() && state === 'idle' && !primed && !pool.graph && !pool.building) primed = newContext();
    }
    function unprime() {
      if (primed && primed.state !== 'closed') primed.close().catch(() => {});
      primed = null;
    }
    const takePrimed = () => { const context = primed; primed = null; return context; };
    const waiters = []; // finish() calls that wait for the recording to be over
    const clock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    // A short, quiet tone. The microphone is not muted for it: speech that has begun would be lost.
    function chime(context) {
      try {
        const at = context.currentTime;
        const tone = context.createOscillator();
        const gain = context.createGain();
        tone.type = 'sine';
        tone.frequency.setValueAtTime(880, at);
        tone.frequency.setValueAtTime(1320, at + 0.05);
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.1, at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.11);
        tone.connect(gain);
        gain.connect(context.destination);
        tone.start(at);
        tone.stop(at + 0.12);
      } catch { /* no sound: the recording still works */ }
    }

    function render() {
      const active = state === 'listening' || state === 'connecting';
      // Three looks: starting (dimmed: do not speak yet), listening (red: speech is kept) and working (disabled, after the stop).
      button.classList.toggle('starting', state === 'connecting');
      button.classList.toggle('listening', state === 'listening');
      button.classList.toggle('working', state === 'stopping');
      button.setAttribute('aria-pressed', String(active));
      button.disabled = state === 'stopping';
      button.title = state === 'idle' ? 'Voice input: click to start speaking' : 'Voice input: click to stop';
      tellParts('voice-state', { state });
    }
    // Other parts of the page follow a recording through events on the button (the input line of InputLine.jsx draws its own control from them). Returns whether
    // a listener took the event over (`preventDefault`).
    function tellParts(type, detail) {
      if (typeof button.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return false;
      return !button.dispatchEvent(new CustomEvent(type, { detail, cancelable: true, bubbles: true }));
    }
    // Takes in what the person changed in the box since it was last written (see follow). Run before a new result is added.
    function track() {
      const current = String(textarea.value ?? '');
      if (written === null || current === written) return current;
      const moved = follow(written, current, segStart, segLength);
      segStart = Math.min(moved.start, current.length);
      segLength = moved.length;
      if (moved.inside) { committed = ''; taken = partial; partial = ''; }
      written = current;
      return current;
    }
    function show() {
      const current = track();
      const text = committed + partial;
      const before = segLength; // the segment's length in the box now
      const next = current.slice(0, segStart) + text + current.slice(segStart + before);
      segLength = text.length;
      written = next;
      if (next === current) return;
      // The caret stays where the person was typing: before the segment it stays, after it it moves with it, inside it it goes to its end.
      const caret = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : null;
      const focused = typeof document !== 'undefined' && document.activeElement === textarea;
      textarea.value = next;
      if (focused && caret !== null && typeof textarea.setSelectionRange === 'function') {
        const at = caret <= segStart ? caret : caret >= segStart + before ? caret + text.length - before : segStart + text.length;
        try { textarea.setSelectionRange(at, at); } catch { /* not a text box */ }
      }
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function release(linger) { // switch the microphone off; it is kept ready or let go (giveBack)
      wave.hide();
      if (unhush) { unhush(); unhush = null; }
      if (holdsMic) { holdsMic = false; pool.recording -= 1; }
      const done = graph;
      graph = null;
      if (!done) return;
      measureEnd(done);
      giveBack(done, linger, noSound);
    }
    // What can only be said when the microphone is switched off: how long it was live, the state of the audio context, and whether there was any sound.
    function measureEnd(done) {
      if (unwatch) unwatch();
      unwatch = null;
      if (!timing || !live) return;
      timing.ms = clock() - liveAt;
      if (done.context.state !== 'running') timing.ctx = done.context.state;
      noSound = timing.ms >= SILENT_MS && timing.blocks > 0 && timing.zero === timing.blocks;
    }
    // Notes a muted microphone, at the start or while the recording runs.
    function watchTrack(stream, times) {
      const mic = stream.getTracks().find(item => item.kind !== 'video');
      if (!mic) return;
      const settings = mic.getSettings ? mic.getSettings() : null;
      if (settings && settings.sampleRate) times.trackRate = settings.sampleRate;
      if (mic.muted) times.muted = true;
      if (!mic.addEventListener) return;
      const muted = () => { times.muted = true; };
      mic.addEventListener('mute', muted);
      unwatch = () => mic.removeEventListener('mute', muted);
    }
    // `kept`: the recognition ended normally and its text is in the box. `linger`: keep the microphone ready for a while. `end`: how it ended.
    function reset(kept = false, linger = false, end = 'reset') {
      run += 1;
      clearTimeout(stopTimer);
      clearTimeout(limitTimer);
      release(linger);
      if (recognizer) recognizer.close();
      recognizer = null;
      early = []; earlyBytes = 0; stopAfterToken = false;
      if (timing) keepTiming({ ...timing, end, chars: committed.length + partial.length });
      timing = null;
      const silent = noSound && end !== 'cancel';
      noSound = false;
      state = 'idle';
      render();
      while (waiters.length) waiters.shift()(kept);
      if (silent) sayNoSound();
    }
    function sayNoSound() {
      const detail = { message: NO_SOUND, silent: true, notConfigured: false, denied: false }; // the page shell may word the message
      if (tellParts('voice-fail', detail)) return; // shown where the person speaks
      // Translated whole here: the notice cuts a title off at ": ", and the halves of a sentence have no translation of their own.
      tell(typeof I18n !== 'undefined' ? I18n.t(detail.message) : detail.message, 'error');
    }
    function fail(message) {
      reset(false, false, 'fail');
      const notConfigured = /not configured/i.test(message);
      if (tellParts('voice-fail', { message, notConfigured, denied: /access was denied/i.test(message) })) return; // shown where the person speaks
      tell(message, 'error');
      if (notConfigured && onNotConfigured) onNotConfigured();
    }
    function finishText() { committed += partial; partial = ''; show(); }
    // The recognition ended normally: keep the text.
    function settle(end) {
      finishText();
      reset(true, live, end);
    }
    // Throw away what this recording recognized; what the person typed meanwhile stays. A press shorter than a long press was not a recording: nothing is
    // kept ready for it and no start delay is recorded (`short` forces that: the press ended without a click).
    function cancel(short = Date.now() - startedAt < HOLD_MS) {
      if (state === 'idle') return;
      committed = ''; partial = '';
      show();
      if (short) timing = null;
      reset(false, live && !short, 'cancel');
    }
    // Until the token has arrived and the recognizer exists, the audio waits here. Full: the recording stops, and what it holds, from the first word, is kept.
    function emit(chunk) {
      if (recognizer) recognizer.sendAudio(chunk);
      else if (earlyBytes + chunk.byteLength <= MAX_PENDING_BYTES) { early.push(chunk); earlyBytes += chunk.byteLength; }
      else if (state !== 'stopping') { tell('Speech recognition is taking too long to start, so the recording stopped', 'error'); stop(); }
    }
    function send(samples) {
      for (let i = 0; i < samples.length; i += 1) {
        frame[filled] = samples[i];
        filled += 1;
        if (filled === FRAME_SAMPLES) {
          emit(frame.buffer.slice(0));
          filled = 0;
        }
      }
    }

    async function start() {
      if (!voice.enabled || state !== 'idle') return;
      if (!warmAvailable()) {
        tell('Voice input needs a secure page: open this page over HTTPS or at localhost', 'error');
        return;
      }
      const pressed = clock();
      startedAt = Date.now();
      state = 'connecting';
      run += 1;
      const mine = run;
      committed = ''; partial = ''; taken = '';
      // The recognized text goes in at the caret (at the end when the box has no caret), not after everything that is there.
      written = String(textarea.value ?? '');
      segStart = typeof textarea.selectionEnd === 'number' ? Math.min(textarea.selectionEnd, written.length) : written.length;
      segLength = 0;
      filled = 0; early = []; earlyBytes = 0; stopAfterToken = false; live = false; timing = null; noSound = false;
      forgetIntents();
      if (!holdsMic) { holdsMic = true; pool.recording += 1; }
      if (!unhush) unhush = holdSound(); // before the microphone is live: the music is not in the recording
      render();
      try {
        // Everything slow runs at the same time: the microphone permission, the audio worklet and the token. The microphone is recording as soon as the
        // first two are ready, without waiting for the token; a kept-ready graph has both done already. The audio context is made (or resumed) before any
        // await, inside the press, so iOS Safari lets it run.
        let own = takeReady();
        let context = own ? own.context : pool.building ? pool.context : takePrimed() || newContext();
        unprime(); // not needed when a graph that was kept ready is used
        context.resume().catch(() => {});
        const tokenAt = Date.now();
        const tokenRequest = requestToken();
        tokenRequest.catch(() => {}); // handled when it is awaited below
        let kind = own ? own.kind : 'cold';
        if (!own && pool.building) { // the pointer or the focus is already getting it: wait for that one instead of asking twice
          pool.claims += 1;
          try { await pool.building; } finally { pool.claims -= 1; }
          if (mine !== run) { sweep(); return; }
          own = takeReady();
          if (own) kind = own.kind;
          context = own ? own.context : takePrimed() || newContext();
        }
        if (!own) {
          own = await openGraph(context);
          if (mine !== run) { giveBack(own, false); return; }
          own.inUse = true;
        }
        graph = own;
        const times = { at: startedAt, kind, mic: null, sent: null, ready: null, rate: context.sampleRate, blocks: 0, zero: 0, peak: 0, results: 0 };
        timing = times;
        watchTrack(own.stream, times);
        resampler = createResampler(context.sampleRate);
        own.node.port.onmessage = event => {
          if (!live) { // the microphone is really live: from here on speech is kept, and the page says so
            live = true;
            liveAt = clock();
            times.mic = liveAt - pressed;
            if (state === 'connecting') state = 'listening';
            // The input line (the input block of the page) and the choice bubbles of the shell (`data-voice-choices`) show the recording themselves: no
            // floating wave over the button.
            if (!(button.closest && button.closest('[data-block]')) && !(button.hasAttribute && button.hasAttribute('data-voice-choices'))) wave.show();
            render();
            tellParts('voice-live', {});
            if (readySound) chime(context);
          }
          let sum = 0, top = 0;
          for (let i = 0; i < event.data.length; i += 1) {
            sum += event.data[i] * event.data[i];
            top = Math.max(top, Math.abs(event.data[i]));
          }
          times.blocks += 1;
          if (top === 0) times.zero += 1;
          times.peak = Math.min(1, Math.max(times.peak, top));
          wave.level(Math.sqrt(sum / (event.data.length || 1)));
          send(resampler.push(event.data));
        };
        if (own.silent) own.node.port.postMessage(true); // switch the kept-ready graph on
        else own.silent = connectGraph(context, own.stream, own.node);
        limitTimer = setTimeout(stop, MAX_SESSION_MS);
        // The token is valid for about a minute: when the permission prompt took longer than that, ask for a new one.
        const grant = Date.now() - tokenAt > 40000 ? await requestToken() : await tokenRequest;
        if (mine !== run) return;
        times.provider = grant.provider;
        recognizer = createRecognizer({
          provider: grant.provider, url: grant.url, token: grant.token, model: grant.model, language: grant.language, noiseThreshold: grant.noiseThreshold, vocabularyId: grant.vocabularyId, hotwords: grant.hotwords,
          callbacks: {
            onReady() { if (mine === run) times.ready = clock() - pressed; },
            onSent() { if (mine === run) times.sent = clock() - pressed; },
            onResult(result) {
              if (mine !== run) return;
              if (result.text) times.results += 1;
              track();
              let text = result.text;
              if (taken) { if (text.startsWith(taken)) text = text.slice(taken.length); if (result.final) taken = ''; }
              if (result.final) { committed += text; partial = ''; } else partial = text;
              show();
            },
            onDone() { if (mine !== run) return; settle('done'); if (refocus) textarea.focus(); },
            onError(message) { if (mine === run) fail(message); },
          },
        });
        for (const chunk of early) recognizer.sendAudio(chunk);
        early = []; earlyBytes = 0;
        if (stopAfterToken) { stopAfterToken = false; recognizer.finish(); }
      } catch (error) {
        if (mine !== run) return;
        const denied = error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
        fail(denied ? 'Microphone access was denied; allow it in the browser settings' : (error && error.name && !error.linked ? `Cannot start the microphone: ${errorText(error)}` : errorText(error)));
      }
    }

    function stop() {
      if (state !== 'listening' && state !== 'connecting') return;
      if (!recognizer && !early.length && !filled) { reset(); return; } // nothing was recorded yet
      state = 'stopping';
      clearTimeout(limitTimer);
      render();
      release(live); // no more audio after this point
      if (filled) emit(frame.slice(0, filled).buffer); // the last partial frame
      filled = 0;
      if (recognizer) recognizer.finish(); else stopAfterToken = true; // the token has not arrived: finish as soon as the recognizer exists
      stopTimer = setTimeout(() => settle('timeout'), STOP_TIMEOUT_MS); // the service did not answer: keep what was recognized so far
    }

    // Ends the recording like a second click on the button and resolves when the recognition is over and the text is in the box (at once when idle). Used when
    // something else needs the final text while the person is still recording, for example the send button. Resolves with whether it ended normally (false: it
    // failed, was cancelled, or nothing was recorded).
    function finish() {
      if (state === 'idle') return Promise.resolve(true);
      const done = new Promise(resolve => waiters.push(resolve));
      stop();
      return done;
    }

    // The setting was turned off: end the recording like a second click (the text so far is kept).
    function halt() {
      endOpening();
      stop();
    }

    // The recording starts at the press, not at the click: what is said while the button is down is kept. A press that ends without a click (moved away,
    // cancelled) lets the microphone go at once.
    let opening = null; // the press that started a recording and whose click has not come yet
    let handed = false; // the last press was taken over (`voice-press`): its click says nothing new
    const global = typeof window !== 'undefined' && window.addEventListener ? window : null;
    function endOpening() {
      if (!opening) return;
      clearTimeout(opening.timer);
      for (const [type, listener] of opening.listeners) global.removeEventListener(type, listener, true);
      opening = null;
    }
    function discard() {
      endOpening();
      cancel(true);
    }
    // `ends`: the events after which a click would come at once; `cancels`: the ones after which none comes.
    function beginOpening(ends, cancels) {
      endOpening();
      opening = { timer: null, listeners: [] };
      if (!global) return;
      const ended = () => { if (opening) { clearTimeout(opening.timer); opening.timer = setTimeout(discard, NO_CLICK_MS); } };
      opening.listeners = [...ends.map(type => [type, ended]), ...cancels.map(type => [type, discard])];
      for (const [type, listener] of opening.listeners) global.addEventListener(type, listener, true);
    }
    button.addEventListener('pointerdown', event => {
      if (event.button || !voice.enabled) return;
      handed = tellParts('voice-press', { event });
      if (handed || state !== 'idle') return;
      beginOpening(['pointerup'], ['pointercancel']);
      void start();
    });
    // A held finger must not open the browser's menu over a press that was taken.
    button.addEventListener('contextmenu', event => { if (handed) event.preventDefault(); });
    button.addEventListener('keydown', event => {
      if ((event.key !== 'Enter' && event.key !== ' ') || event.repeat || state !== 'idle' || !voice.enabled) return;
      beginOpening(['keyup'], []);
      void start();
    });
    // A pointer's click after a press that was taken says nothing new; a click without a pointer (detail 0: the keyboard, the handle's menu) toggles.
    button.addEventListener('click', event => {
      if (handed && event.detail !== 0) return;
      if (opening) { endOpening(); return; } // the press already started it
      if (state === 'idle') void start(); else stop();
    });
    // A resting pointer or the keyboard focus gets the microphone ready (nothing is recorded or sent until a press).
    button.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') intend(button, true); });
    button.addEventListener('pointerleave', event => { if (event.pointerType !== 'touch') intend(button, false); });
    button.addEventListener('focus', () => { if (button.matches && button.matches(':focus-visible')) intend(button, true, 0); });
    button.addEventListener('blur', () => { intend(button, false); if (opening) discard(); });
    render();
    // A chat's microphone leaves with its chat: forget those, so the list does not grow while the page stays open.
    for (const recording of voice.recordings) if (recording.button.isConnected === false) voice.recordings.delete(recording);
    voice.recordings.add({ button, halt });
    // `intent`: for a control that stands for this button (the input line's mic): the pointer or focus is on it (true) or has left (false).
    const controller = { start, stop, finish, prime, unprime, cancel: () => cancel(), intent: on => intend(button, on), get state() { return state; }, get heard() { return Boolean(committed || partial); }, get enabled() { return voice.enabled; } };
    button.voiceInput = controller;
    return controller;
  }

  // The page: the microphone next to the draft box. Voice input is set up in the page's Settings (scripts/h5-shell/Settings.jsx `VoiceGroup`).
  const h5Input = document.getElementById('h5-translate-input');
  const h5Mic = document.getElementById('h5-voice');
  // The shell takes its presses (`voice-press`): hold to talk with the choice bubbles, and what is done with the text (scripts/h5-shell/voice-hold.mjs).
  if (h5Input && h5Mic) attach({ textarea: h5Input, button: h5Mic, onNotConfigured: () => tell('Set up voice input in Settings', 'info'), refocus: false });

  return {
    attach, createResampler, createRecognizer, tencentError, compose, follow, parseTimings, addTiming,
    holdSound, // a voice conversation holds other sound back from its start to its end (steward-voice.mjs)
    // Keeping the microphone ready, always or for a while after a recording: a switch reads and sets it; `onKeepWarm` and `onStayReady` follow changes.
    setKeepWarm, get keepWarm() { return pool.wanted; }, canKeepWarm: warmAvailable,
    onKeepWarm(listener) { pool.listeners.add(listener); return () => pool.listeners.delete(listener); },
    setStayReady, get stayReady() { return pool.stay; },
    onStayReady(listener) { pool.stayListeners.add(listener); return () => pool.stayListeners.delete(listener); },
    // The start delays of the last recordings of this device, newest first, with what each heard and got (Settings, Voice input).
    get timings() { return timings; },
    onTimings(listener) { timingListeners.add(listener); return () => timingListeners.delete(listener); },
    // The "Voice input" setting (Settings.jsx): `onEnabled` follows changes.
    setEnabled, get enabled() { return voice.enabled; },
    onEnabled(listener) { voice.listeners.add(listener); return () => voice.listeners.delete(listener); },
  };
})();
if (typeof window !== 'undefined') window.VoiceInput = VoiceInput;
if (typeof module !== 'undefined' && module.exports) module.exports = VoiceInput;
