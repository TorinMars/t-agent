// The study session of the mouse handle's study bubble ("The session" in docs/design/study-spelling.md): everything that is not drawing. It holds the round in
// progress (study-round-model.mjs) in memory only, reads the words from the Learn deck, sends each answer to the Learn answer endpoint as soon as its word
// is finished, and tells its listeners when anything changed (`subscribe`, `getState`: the bubble reads it with useSyncExternalStore). The bubble can be
// closed and opened again at the same word (`close`, `open`), and a later step can pause the round (`close`) and bring it back (`open`) without losing a
// letter. No React and no DOM: the network, the timer, the haptics and the voice are handed in (`deps`), so node tests drive it (test/study-session.test.js).
// Step 2 ("The agent comes first" in the same file): `mode` is the fan's Study switch (kept per device through `deps.readMode` / `deps.writeMode`), `pause(reason)`
// collapses the bubble into its chip (the round stays), `agent` is what the agent of the shown session does (set by study-auto.mjs's controller, for the chip's words)
// and `today` the day's numbers of the Learn summary (the ring and the badge of the handle).
//
// deps: { api(method, url, body) -> promise (the page's JSON helper), random(), setTimer / clearTimer, haptic(name), reader (study-reader.mjs: the word read aloud;
//   `peek(values)`, `ask(values)`, `play(text, { auto })`, `stop()`, `state()`, `subscribe(fn)`; none = the bubble never reads), tag(info) (the Learn checker's mistake
//   tag), notify(text) (a failed answer), readMode() -> boolean, writeMode(on) }
import {
  ROUND_SIZE, advance, backCurrent, current, currentIndex, eligible, giveUp, hint as hintWord, isFinished, needsTap, newRound, pressTile, progress, resultOf, roundResult, setAnswer,
  skipCurrent, undo as undoWord, updateCurrent, pressChar,
} from './study-round-model.mjs';
import { sentenceFor } from './study-sentence.mjs';

export const ADVANCE_MS = 800; // a word finished right stays this long, then the next one comes; a revealed word (needsTap) waits for the tap instead
const QUEUE_URL = `/api/learn/queue?mode=spell&limit=${3 * ROUND_SIZE}`; // a few more than a round: the words too long for the bubble are left out
const SEND_TRIES = 3;
const REFRESH_MS = 30_000; // the Learn settings are read again after this long (a change made on another device shows at the next touch of the handle)

export function createStudySession(deps) {
  const random = deps.random || Math.random;
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const haptic = name => { try { if (deps.haptic) deps.haptic(name); } catch { /* the bubble works without its feel */ } };
  const listeners = new Set();
  // `phase`: 'idle' (nothing loaded), 'loading', 'round', 'end', 'empty', 'error'. `settings`: what the Learn settings say (null until read). `end`: { more }
  // (null while it is looked up, then whether another round has words and the new-word cap allows it). `empty`: { nextDue (ms or null), canAddNew }.
  // `mode`: the fan's Study switch (Study mode is on). `paused`: null, or 'asks' / 'finished' while the bubble is collapsed into its chip because the agent
  // asks or finished (the round stays). `agent`: 'none' | 'working' | 'asks' | 'finished' | 'idle'. `today`: { done, goal, due } of the Learn summary, null until read.
  let state = {
    open: false, anchor: null, settings: null, phase: 'idle', round: null, end: null, empty: null, error: '', busyMore: false,
    mode: Boolean(deps.readMode && deps.readMode()), paused: null, agent: 'none', today: null,
    // The speaker ("The speaker and the reading aloud" in docs/design/study-spelling.md). `voice`: { can, text, note }: whether anything can read the word (true; null while
    // the server is asked whether its voice can; false: nothing can, `text` says why for the speaker's name and `note` shows it as a line the first time). `reading`:
    // what the player of the word is doing: { playing, text, index, total, blocked } ("Playing 1 of 3", "Tap to play" after a refused automatic play).
    voice: { can: true, text: '', note: false }, reading: { playing: false, text: '', index: 0, total: 0, blocked: false },
  };
  let timer = 0;
  let loads = 0;
  let readAt = 0;
  let reading = null; // the read of the settings that is running (a promise), or null
  let todayAt = 0;
  let choosing = false; // the setting is being saved by `choose`
  const sent = new Map(); // entry index -> { tries, done }
  let sending = Promise.resolve();

  let shownKey = ''; // the word on the screen (its card id), '' when none: a change reads the new word aloud and stops the old one
  let noteGiven = false; // the line about a voice that cannot read is shown once, for the word it was found on (`noteKey`)
  let noteKey = '';
  let readRun = 0; // a reading being prepared (the server asked) is dropped when this moves on
  const emit = patch => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
    const key = shownCard() ? String(shownCard().card.id) : '';
    if (key !== shownKey) { shownKey = key; shown(); }
  };
  const stopTimer = () => { if (timer) clearTimer(timer); timer = 0; };

  // ── The word read aloud: 3 times when it appears (the Learn setting study_autoread), and when the speaker is tapped ──
  const reader = deps.reader || null;
  if (reader) reader.subscribe(reading => emit({ reading }));
  const shownCard = () => (state.open && state.phase === 'round' && state.round && !state.round.over ? current(state.round) : null);
  const values = () => (state.settings && state.settings.values) || null;
  const autoRead = () => { const set = values(); return !set || set.study_autoread !== false; };
  // The Learn setting `study_sentence` ("Spelling inside a sentence" in docs/design/study-spelling.md): a word with a usable example sentence is spelled inside it. On by default (also
  // while the settings are not read yet, and for a server that does not know the field); it is read when a round is made, so a round in progress keeps its look.
  const inSentence = () => { const set = values(); return !set || set.study_sentence !== false; };
  function stopReading() { readRun += 1; if (reader) reader.stop(); }
  // What the speaker can do now (`peek` of the reader); the line under it is given once, for the word it was found on.
  function setVoice(answer) {
    const can = answer.can === false ? false : answer.can === null ? null : true;
    if (can === false && !noteGiven && shownKey) { noteGiven = true; noteKey = shownKey; }
    const next = { can, text: can === false ? answer.text || '' : '', note: can === false && Boolean(shownKey) && noteKey === shownKey };
    const old = state.voice;
    if (old.can !== next.can || old.text !== next.text || old.note !== next.note) emit({ voice: next });
    return answer;
  }
  // A word appeared (or the bubble came back at it): stop the old reading, look whether anything can read, and read the word when it is still to be played.
  async function prepare(auto) {
    const entry = shownCard();
    if (!reader || !entry) return;
    const mine = readRun;
    let answer = setVoice(reader.peek(values()));
    if (answer.ask && answer.can !== true) {
      answer = await reader.ask(values());
      if (mine !== readRun) return;
      answer = setVoice(answer);
    }
    const again = shownCard();
    if (!auto || !answer.can || !again || again.card.id !== entry.card.id || again.word.status !== 'playing') return;
    reader.play(again.word.word, { auto: true });
  }
  function shown() {
    stopReading();
    if (!shownCard()) return;
    void prepare(autoRead());
  }

  // ── The words ──
  async function queue() {
    const data = await deps.api('GET', QUEUE_URL);
    return (data && Array.isArray(data.cards) ? data.cards : []).filter(eligible);
  }
  async function load() {
    stopTimer();
    loads += 1;
    const mine = loads;
    sent.clear();
    emit({ phase: 'loading', round: null, end: null, empty: null, error: '' });
    try {
      const cards = await queue();
      if (mine !== loads) return;
      if (cards.length) { emit({ phase: 'round', round: newRound(cards, random, ROUND_SIZE, inSentence() ? sentenceFor : null) }); return; }
      emit({ phase: 'empty', empty: await emptyInfo() });
    } catch (failure) {
      if (mine === loads) emit({ phase: 'error', error: failure && failure.message ? String(failure.message) : 'Could not load your study cards.' });
    }
  }
  // Nothing is due: when the next word comes (`next_due_at` of the summary) and whether the new-word cap allows learning more now (words exist, and the
  // server counts today's new words: the same rule as the Learn page's "5 more new words").
  async function emptyInfo() {
    let summary = null;
    try { summary = await deps.api('GET', '/api/learn/summary'); } catch { /* the bubble says nothing is due, without a time */ }
    const nextDue = summary && summary.next_due_at ? Date.parse(summary.next_due_at) : NaN;
    return { nextDue: Number.isFinite(nextDue) ? nextDue : null, canAddNew: Boolean(summary) && typeof summary.new_left === 'number' && Number(summary.words) > 0 };
  }

  // ── The answers: one request for each finished word, at once ──
  function send(index) {
    const round = state.round;
    const entry = round && round.entries[index];
    if (!entry || !entry.answer) return Promise.resolve();
    const record = sent.get(index) || { tries: 0, done: false };
    sent.set(index, record);
    if (record.done) return Promise.resolve();
    record.tries += 1;
    const run = async () => {
      if (record.done) return; // an earlier run of the chain sent it while this one waited (the end of the round tries again every answer that is not confirmed yet: Enter right after the last letter)
      try {
        const data = await deps.api('POST', `/api/learn/cards/${encodeURIComponent(entry.card.id)}/answer`, entry.answer.body);
        record.done = true;
        const due = data && data.card && data.card.due_at ? Date.parse(data.card.due_at) : NaN;
        const now = state.round && state.round.entries[index];
        if (now && now.card.id === entry.card.id) emit({ round: setAnswer(state.round, index, now.answer, due) });
        void refreshToday(true); // one more word done today: the ring of the handle
      } catch (failure) {
        const status = failure && failure.status;
        // A refusal the server will repeat (the card is gone, the answer is wrong) is not tried again.
        if (record.tries >= SEND_TRIES || (Number.isInteger(status) && status >= 400 && status < 500)) {
          record.done = true;
          if (deps.notify) deps.notify(failure && failure.message ? String(failure.message) : 'Could not save your answer.');
        }
      }
    };
    sending = sending.then(run);
    return sending;
  }
  // The day's numbers of the Learn summary (the same `done_today`, `goal` and `due` the Learn page shows): the handle's ring fills with done / goal and its badge says
  // how many words are due. Read at the start, after each answer and when a finger touches the handle (at most every REFRESH_MS, except after an answer).
  async function refreshToday(force = false) {
    const at = Date.now();
    if (!force && at - todayAt < REFRESH_MS) return;
    todayAt = at;
    try {
      const data = await deps.api('GET', '/api/learn/summary');
      if (!data || typeof data !== 'object') return;
      const goal = Number(data.goal);
      const today = { done: Math.max(0, Number(data.done_today) || 0), goal: Number.isFinite(goal) && goal >= 1 ? goal : 20, due: Math.max(0, Number(data.due) || 0) };
      const old = state.today;
      if (!old || old.done !== today.done || old.goal !== today.goal || old.due !== today.due) emit({ today });
    } catch { /* the ring and the badge keep what they showed */ }
  }
  // The answers that did not get through yet are tried again (before the next word and at the end of the round).
  const flush = () => { const round = state.round; if (round) round.entries.forEach((entry, index) => { if (entry.answer && !(sent.get(index) || {}).done) void send(index); }); return sending; };

  // ── The round ──
  // After any change of the shown word: a word that just finished is graded and sent. A word finished right: the next one is due in ADVANCE_MS. A revealed word
  // (needsTap: the answer is shown) starts no timer: the "Next word" button (`next`) or the wheel down moves on.
  function settle(before) {
    const round = state.round;
    const index = currentIndex(round);
    if (index < 0) return;
    const entry = round.entries[index];
    if (!isFinished(entry.word) || isFinished(before) || entry.answer) return;
    const entries = round.entries.slice();
    entries[index] = { ...entry, answer: resultOf(entry.word, deps.tag) };
    emit({ round: { ...round, entries } });
    void send(index);
    stopTimer();
    if (needsTap(entry.word)) return;
    timer = setTimer(() => { timer = 0; next(); }, ADVANCE_MS);
  }
  // The word shown, changed by `change`; the bubble and the haptics follow: a right tile one tick, a rejected one the double buzz, a finished word the longer pulse.
  function act(change, feel) {
    const round = state.round;
    if (state.phase !== 'round' || !round || round.over) return false;
    const before = current(round).word;
    const nextRound = updateCurrent(round, change);
    if (nextRound === round) return false;
    stopReading();
    emit({ round: nextRound });
    const word = current(nextRound).word;
    haptic(word.wrong > before.wrong ? 'reject' : word.status === 'done' && before.status === 'playing' ? 'word' : feel);
    settle(before);
    return true;
  }
  function next() {
    stopTimer();
    const round = state.round;
    if (state.phase !== 'round' || !round) return;
    const advanced = advance(round);
    emit({ round: advanced });
    if (advanced.over) finish();
  }
  function finish() {
    stopTimer();
    haptic('round');
    emit({ phase: 'end', end: { more: null } });
    const mine = ++loads;
    // The queue is read after the answers that are on their way were saved: a word that was answered a moment ago must not come back as "more" (Enter right after the last letter).
    flush().then(() => queue()).then(cards => { if (mine === loads && state.phase === 'end') emit({ end: { more: cards.length > 0 } }); }, () => { if (mine === loads && state.phase === 'end') emit({ end: { more: false } }); });
  }

  const session = {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },

    // The Learn setting "Study with the handle" (and the voice the speaker uses), read from GET /api/learn/settings; nothing changes on a failure. The handle asks
    // when a finger touches it (the long press takes 500 ms, so the answer is there when the fan opens) and never more than once in REFRESH_MS, so a page that
    // never uses the fan reads nothing.
    // `shared`: the first read of a page load goes through `deps.sharedSettings` (the page's one read of the settings, learn-collect.js), so Study adds no request of its own.
    // A read that is running is shared: a second caller (the fan's Study button chosen before the answer is there, `choose`) waits for it instead of asking again.
    // `force`: read now even within REFRESH_MS (only `choose` with nothing known after a failed read).
    refreshSettings(shared = false, force = false) {
      if (reading) return reading;
      const at = Date.now();
      if (!force && at - readAt < REFRESH_MS) return Promise.resolve();
      readAt = at;
      reading = (async () => {
        try {
          const data = shared && deps.sharedSettings ? await deps.sharedSettings() : await deps.api('GET', '/api/learn/settings');
          if (data && typeof data === 'object') {
            emit({ settings: { enabled: data.study_with_handle === true, values: data } });
            if (data.study_with_handle === true) void refreshToday();
          }
        } catch { /* the setting stays as it was known */ }
      })().finally(() => { reading = null; });
      return reading;
    },
    // The Learn page saved the settings: the fan follows at once.
    setSettings(values) {
      if (!values || typeof values !== 'object') return;
      emit({ settings: { enabled: values.study_with_handle === true, values } });
      if (values.study_with_handle === true) void refreshToday();
    },
    refreshToday: force => refreshToday(force === true),
    enabled: () => Boolean(state.settings && state.settings.enabled),
    // The fan offers its Study button while the Learn settings are not known yet (the first long press after a page load: the read is still running or failed; optimistic)
    // and after they were answered with the field, whether the setting is on or off. Only a server that answered without the field (an older one) has none: the button is
    // left out, not greyed ("The entry" in docs/design/study-spelling.md).
    available: () => !state.settings || Boolean(state.settings.values && typeof state.settings.values.study_with_handle === 'boolean'),
    // The fan's Study button was chosen. Settings not known yet: it first waits for the read (the touch's own, or one of its own when that failed). The field missing or the
    // read failed: the error, nothing opens. With the setting on it is the switch of Study mode (`toggleMode`). With the setting off the first choice turns the setting on
    // (`deps.saveSetting({ study_with_handle: true })`: PUT /api/learn/settings, the save of the Learn settings), then Study mode on and the bubble open now. Answers
    // 'toggled', 'enabled' (the setting was turned on now: the caller says so in a capsule), 'failed' (the error is shown, nothing opens) or 'none' (a save is running).
    async choose() {
      if (choosing) return 'none';
      choosing = true;
      const fail = message => { if (deps.notify) deps.notify(message ? String(message) : 'Could not turn on Study with the handle.'); return 'failed'; };
      try {
        if (!state.settings) await session.refreshSettings(false, true);
        if (!session.available() || !state.settings) return fail('');
        if (state.settings.enabled) { session.toggleMode(); return 'toggled'; }
        let next = null;
        try {
          next = deps.saveSetting ? await deps.saveSetting({ study_with_handle: true }) : null;
        } catch (failure) {
          return fail(failure && failure.message);
        }
        session.setSettings(next && typeof next === 'object' && next.study_with_handle === true ? next : { ...(state.settings.values || {}), study_with_handle: true });
        session.setMode(true);
        return 'enabled';
      } finally {
        choosing = false;
      }
    },

    // The bubble: opened by the fan's Study button, closed by its close button. The round in progress stays (a reload starts a new one); opened again it carries
    // on at the same word, and a round that was finished (or never loaded) starts fresh.
    open() {
      if (state.open) return;
      const resumed = state.paused;
      emit({ open: true, paused: null });
      if (state.phase === 'round' && state.round && !state.round.over) {
        const round = state.round;
        const word = current(round).word;
        if (isFinished(word) && !needsTap(word)) next(); // a right word whose pause ran out while the bubble was closed; a revealed word waits for the tap
        return;
      }
      if (resumed && (state.phase === 'end' || state.phase === 'empty')) return; // the end screen the person left is still there
      if (state.phase !== 'loading') void load();
    },
    close() {
      if (!state.open) return;
      stopTimer();
      emit({ open: false, paused: null });
      if (state.phase === 'end' || state.phase === 'empty' || state.phase === 'error') emit({ phase: 'idle', round: null, end: null, empty: null, error: '' });
    },
    // The agent asks or finished: the bubble collapses at once (no fade) into its chip. The round stays as it is (the word with its letters), the answers were sent
    // word by word. A bubble that is not up and has no chip is left alone. `open()` brings it back, `clearPause()` drops the chip.
    pause(reason) {
      if (reason !== 'asks' && reason !== 'finished') return;
      if (!state.open && !state.paused) return;
      if (!state.open) { if (state.paused !== reason) emit({ paused: reason }); return; }
      stopTimer();
      emit({ open: false, paused: reason });
    },
    clearPause() {
      if (!state.paused) return;
      emit({ paused: null });
      if (state.phase === 'end' || state.phase === 'empty' || state.phase === 'error') emit({ phase: 'idle', round: null, end: null, empty: null, error: '' });
    },
    isPaused: () => state.paused,
    // The fan's Study switch ("Opening the bubble: by hand only" in docs/design/study-spelling.md): on, the bubble opens now (the choice is a hand action); off, the
    // bubble and the chip go. Kept per device.
    setMode(on) {
      const mode = Boolean(on);
      if (mode === state.mode) { if (mode && !state.open) session.open(); return; }
      if (deps.writeMode) { try { deps.writeMode(mode); } catch { /* the choice stays for this page */ } }
      emit({ mode });
      if (mode) session.open();
      else { session.clearPause(); session.close(); }
    },
    toggleMode() { session.setMode(!state.mode); },
    // What the agent of the shown session does ('none', 'working', 'asks', 'finished', 'idle'): the chip's words follow it.
    setAgent(agent) { if (agent !== state.agent) emit({ agent }); },
    // A short tap on the handle with Study mode on and the bubble closed: the bubble opens (at the same word when a round is kept) with one tick. Nothing else
    // opens it but the fan's Study button, the chip's tap and this: no timer and no state of the agent ever does.
    openByTap() {
      if (state.open || !state.mode || !session.enabled()) return false;
      haptic('tick');
      session.open();
      return true;
    },
    toggle() { if (state.open) session.close(); else session.open(); },
    isOpen: () => state.open,
    // Where the handle is (the bubble sits next to it): { x, y, area } or null while there is no handle. Listeners hear only a real change.
    setAnchor(anchor) {
      const old = state.anchor;
      const same = (!old && !anchor) || (old && anchor && old.x === anchor.x && old.y === anchor.y && ['left', 'top', 'right', 'bottom'].every(key => old.area[key] === anchor.area[key]));
      if (!same) emit({ anchor });
    },

    // The words: a fresh round (the end screen's "Another round", the empty state's "5 more new words").
    load: () => load(),
    async moreNewWords() {
      emit({ busyMore: true });
      try {
        await deps.api('POST', '/api/learn/new-words', { count: 5 });
      } catch (failure) {
        if (deps.notify) deps.notify(failure && failure.message ? String(failure.message) : 'Could not add new words.');
        emit({ busyMore: false });
        return;
      }
      emit({ busyMore: false });
      await load();
    },

    // The word shown (a no-op while a word is finished, the round is over or nothing is loaded).
    press: tileId => act(word => pressTile(word, tileId), 'tile'),
    // A character of the physical keyboard ("The physical keyboard" in docs/design/study-spelling.md): the same as a tap on the first unused tile with that letter, or a wrong try
    // when there is none.
    type: ch => act(word => pressChar(word, ch), 'tile'),
    hint: () => act(hintWord, 'hint'),
    undo: () => act(undoWord, 'undo'),
    giveUp: () => act(giveUp, 'tick'),
    // The "Next word" button ("See result" on the last word): a finished word, a revealed one above all (it waits for this tap), gives way to the next one at once, one
    // tick. A word still to be played is not moved by it (a no-op); the answer of a finished word was sent when it finished.
    nextWord() {
      const round = state.round;
      if (state.phase !== 'round' || !round || round.over || !isFinished(current(round).word)) return false;
      haptic('tick');
      next();
      return true;
    },
    // The wheel: down skips (a finished word just gives way to the next), up goes to the previous word of this round.
    skip() {
      const round = state.round;
      if (state.phase !== 'round' || !round || round.over) return false;
      stopTimer();
      haptic('skip');
      const wasFinished = isFinished(current(round).word);
      const nextRound = skipCurrent(round);
      emit({ round: nextRound });
      if (nextRound.over) finish();
      else if (wasFinished) void flush();
      return true;
    },
    back() {
      const round = state.round;
      if (state.phase !== 'round' || !round || round.over) return false;
      const nextRound = backCurrent(round);
      if (nextRound === round) return false;
      stopTimer();
      haptic('skip');
      emit({ round: nextRound });
      // A word viewed again that was finished stays as it ended; the next word comes by the wheel (down) and not by itself.
      return true;
    },
    // The speaker button: reads the word on the screen 3 times; a tap while it reads stops it. The play starts inside the tap (a browser lets sound start only then);
    // nothing happens while nothing can read (the button is disabled). The voice is the Learn page's (this device's, else the server's Bailian one).
    speak() {
      const entry = shownCard();
      if (!reader || !entry) return false;
      const word = entry.word.word;
      const reading = reader.state();
      if (reading.playing && reading.text === word) { stopReading(); return true; }
      readRun += 1;
      const answer = setVoice(reader.peek(values()));
      if (!answer.can) return false;
      reader.play(word);
      return true;
    },
    // The page went to the background: whatever is being read stops.
    stopReading,
  };
  return session;
}

// What the screens read of a state: the counter and dots, the result of an ended round and the word shown.
export function viewOf(state) {
  const round = state.round;
  return {
    progress: round ? progress(round) : null,
    result: state.phase === 'end' && round ? roundResult(round) : null,
    entry: round && !round.over ? current(round) : null,
  };
}
