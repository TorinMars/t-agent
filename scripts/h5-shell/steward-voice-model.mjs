// The pure rules of speaking with the steward ("Voice conversation" in docs/design/attention-steward.md): the loop of a voice conversation as a state
// machine, what of an answer is read aloud, and how the answer to a spoken message is found in its chat. No DOM, no requests, no timers of its own
// (test/attention-steward-voice.test.js); steward-voice.mjs joins it to the recorder, the speech and the chat.

export const QUIET_MS = 1500; // recognised text that has not changed for this long is sent
export const SILENCE_MS = 30000; // this long of listening without any recognised text ends the conversation
export const SPEECH_MAX = 500; // characters of an answer that are read

// ── What is read ──
const SENTENCE_END = /[.!?;\u3002\uff01\uff1f\uff1b\u2026]/;
const ENDS_SENTENCE = /[.!?;:,\u3002\uff01\uff1f\uff1b\uff1a\uff0c\u2026]$/;
const CJK_END = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]$/;

function plainLine(line) {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<?\bhttps?:\/\/[^\s<>()\u3002\uff0c]+>?/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*]*\S)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_(?=\S)([^_]*\S)_(?!\w)/g, '$1$2')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

// Plain speech of a markdown answer: no marks, no code blocks, links read by their text, list items and headings as sentences, at most `max`
// characters cut at a sentence end and then `rest` ("The rest is on the screen.", translated by the caller). '' when nothing is left to say.
export function speechText(markdown, rest = '', max = SPEECH_MAX) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?(^ {0,3}\1[`~]* *$|(?![\s\S]))/gm, '').split('\n');
  const out = [];
  let open = false; // the last part is running text that the next line continues
  for (const raw of lines) {
    let line = raw.trim();
    if (!line || /^([-*_] *){3,}$/.test(line) || /^\|?[ :|-]*-{2,}[ :|-]*\|?$/.test(line)) { open = false; continue; }
    line = line.replace(/^(> *)+/, '');
    const item = /^(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)/.exec(line);
    const row = line.startsWith('|');
    if (item) line = line.slice(item[0].length);
    if (row) line = line.split('|').map(cell => cell.trim()).filter(Boolean).join(', ');
    line = plainLine(line);
    if (!line) continue;
    if (item || row) {
      if (!ENDS_SENTENCE.test(line)) line += CJK_END.test(line) ? '\u3002' : '.';
      out.push(line);
      open = false;
    } else if (open) {
      const last = out[out.length - 1];
      out[out.length - 1] = `${last}${CJK_END.test(last) ? '' : ' '}${line}`;
    } else { out.push(line); open = true; }
  }
  const join = parts => parts.reduce((text, part) => (!text ? part : `${text}${CJK_END.test(text) ? '' : ' '}${part}`), '');
  // A heading or paragraph without a mark still ends where the next part starts.
  const text = join(out.map((part, index) => (index < out.length - 1 && !ENDS_SENTENCE.test(part) ? `${part}${CJK_END.test(part) ? '\u3002' : '.'}` : part)));
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  let cut = -1;
  for (let index = 0; index < max; index += 1) {
    if (SENTENCE_END.test(chars[index]) && (chars[index] !== '.' || !chars[index + 1] || chars[index + 1] === ' ')) cut = index;
  }
  if (cut < 0) { const space = chars.slice(0, max).lastIndexOf(' '); cut = space > 0 ? space - 1 : max - 1; }
  return join([chars.slice(0, cut + 1).join('').trim(), rest].filter(Boolean));
}

// ── The answer to a spoken message ──
const ACTIVE = new Set(['starting', 'running', 'waiting']);
const CLOCK_SLACK_MS = 120000; // the clocks of the engine and of this device may differ
const topUser = item => item.kind === 'user' && !item.parent;
// The message the server made of the spoken words: the words, under T-Agent's header line.
const isSent = (item, text) => {
  const said = String(item.text || '').trim();
  return said === text || (said.startsWith('[T-Attention:') && said.endsWith(`\n${text}`));
};

// What to remember when the words are sent: the messages that are there already are never taken for this one.
export const expectAnswer = (text, chat, now) => ({ text: String(text).trim(), at: now, before: new Set(((chat && chat.items) || []).filter(topUser).map(item => item.key)), active: false });

// `sent` of expectAnswer against the chat's state (chat-state.mjs) -> { done, text }. `text`: what the turn that followed said after its last tool
// call. `sent.active` is noted here: a turn that was seen running is over when the chat is idle again, even with nothing said.
export function answerOf(chat, sent) {
  const items = (chat && chat.items) || [];
  let at = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (topUser(item) && !item.pending && !sent.before.has(item.key) && isSent(item, sent.text) && !(item.at && item.at < sent.at - CLOCK_SLACK_MS)) { at = index; break; }
  }
  if (at < 0) return { done: false, text: '' };
  let turn = items.slice(at + 1);
  const next = turn.findIndex(topUser);
  if (next >= 0) turn = turn.slice(0, next);
  turn = turn.filter(item => !item.parent);
  let tool = -1;
  turn.forEach((item, index) => { if (item.kind === 'tool') tool = index; });
  const text = turn.slice(tool + 1).filter(item => item.kind === 'text').map(item => item.text).join('\n\n').trim();
  const active = ACTIVE.has(chat.state);
  if (active) sent.active = true;
  const done = next >= 0 || (!active && (Boolean(text) || sent.active || chat.state === 'error'));
  return { done, text };
}

// ── The loop of a voice conversation ──
// phase: 'idle' | 'listening' | 'thinking' | 'speaking'.
// recorder: { start() -> boolean, finish() -> Promise<{ text, failure }>, cancel() }; what it hears and that it stopped come in with heard() and
// stopped(). speaker: { speak(text, done), stop() }. send(text) -> Promise<boolean>. timers: { set(fn, ms) -> id, clear(id) }.
// onState({ phase, text }); onEnd(reason): 'user' | 'left' | 'hidden' | 'silence' | 'permission' | 'error' | 'failed'.
export function createVoiceLoop({ recorder, speaker, send, timers, onState = () => {}, onEnd = () => {}, quietMs = QUIET_MS, silenceMs = SILENCE_MS }) {
  let phase = 'idle';
  let text = '';
  let turn = 0; // what an earlier turn still waits for is ignored
  let quiet = null;
  let silence = null;
  let ended = false;
  const tell = () => onState({ phase, text });
  const set = next => { phase = next; tell(); };
  const clear = () => { if (quiet !== null) timers.clear(quiet); if (silence !== null) timers.clear(silence); quiet = null; silence = null; };

  function record() {
    if (!recorder.start()) end('error');
  }
  function listen() {
    if (ended) return;
    turn += 1;
    clear();
    text = '';
    recorder.cancel();
    set('listening');
    silence = timers.set(() => { silence = null; end('silence'); }, silenceMs);
    record();
  }
  async function settle() {
    const mine = turn;
    clear();
    set('thinking');
    let heard;
    try { heard = await recorder.finish(); } catch { if (mine === turn) end('error'); return; }
    if (ended || mine !== turn) return;
    if (heard.failure) { end('error'); return; }
    const said = String(heard.text || '').trim();
    if (!said) { listen(); return; }
    text = said;
    tell();
    let ok = false;
    try { ok = await send(said); } catch { ok = false; }
    if (!ok && !ended && mine === turn) end('failed');
  }
  function end(reason = 'user') {
    if (ended) return;
    ended = true;
    turn += 1;
    clear();
    phase = 'idle';
    text = '';
    recorder.cancel();
    speaker.stop();
    tell();
    onEnd(reason);
  }

  return {
    get phase() { return phase; },
    start: listen,
    heard(next) {
      if (ended || phase !== 'listening') return;
      const value = String(next || '').trim();
      if (value === text) return;
      text = value;
      tell();
      if (quiet !== null) timers.clear(quiet);
      quiet = null;
      if (!value) return;
      if (silence !== null) timers.clear(silence);
      silence = null;
      quiet = timers.set(() => { quiet = null; void settle(); }, quietMs);
    },
    // The recording ended by itself (the service finished, or its time limit). A failure is told right after, so this waits one turn of the timers.
    stopped() {
      if (ended || phase !== 'listening') return;
      const mine = turn;
      timers.set(() => {
        if (ended || mine !== turn || phase !== 'listening') return;
        if (text) void settle(); else record();
      }, 0);
    },
    // The turn that followed the spoken message is over; `said` is what to read ('' when there is nothing to say).
    answer(said) {
      if (ended || phase !== 'thinking') return;
      if (!said) { listen(); return; }
      const mine = turn;
      text = speechText(said) || said; // the bar shows what is being read, as plain words
      set('speaking');
      speaker.speak(said, () => { if (!ended && mine === turn && phase === 'speaking') listen(); });
    },
    speakNow() {
      if (ended || phase !== 'speaking') return;
      speaker.stop();
      listen();
    },
    end,
  };
}
