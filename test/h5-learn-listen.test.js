// Listen, the recent-words radio of the Learn page (scripts/h5-shell/learn-listen.mjs and learn-listen-api.mjs; "Listen" in
// docs/design/learn-english-page.md): the range, the playlist with its repeat, the line at a time, the recent words of a line with their simple
// inflections, the times, the summary, a set from the server, the mix of today, and the server calls with their errors.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/learn-listen.mjs');
const loadApi = () => import('../scripts/h5-shell/learn-listen-api.mjs');

test('the range is the shared setting when the server knows it, else 7 days', async () => {
  const m = await load();
  assert.equal(m.rangeOf(null), 7);
  assert.equal(m.rangeOf({ listen_days: 14 }), 14);
  assert.equal(m.rangeOf({ listen_days: 'due' }), 'due');
  assert.equal(m.rangeOf({ listen_days: 5 }), 7, 'an unknown value reads as the default');
  assert.equal(m.rangeKnown({ listen_days: 7 }), true);
  assert.equal(m.rangeKnown({ audio_speed: 'normal' }), false);
  assert.equal(m.rangeLabel(3), '3 days');
  assert.equal(m.rangeLabel('due'), 'Due words');
});

test('the playlist: auto-advance, next and previous with each repeat', async () => {
  const m = await load();
  assert.deepEqual(['off', 'all', 'track', 'line'].map(m.nextRepeat), ['all', 'track', 'line', 'off'], 'the cycle is Off, All, Track, Line');
  assert.deepEqual(m.REPEATS, ['off', 'all', 'track', 'line']);
  assert.equal(m.afterEnd(1, 3, 'line'), 1, 'a repeated line at the end of a track plays that track again');
  assert.equal(m.afterEnd(0, 3, 'off'), 1);
  assert.equal(m.afterEnd(2, 3, 'off'), -1, 'the end of the list stops');
  assert.equal(m.afterEnd(2, 3, 'all'), 0, 'repeat all starts again');
  assert.equal(m.afterEnd(1, 3, 'track'), 1, 'repeat track plays it again');
  assert.equal(m.afterEnd(0, 0, 'all'), -1);
  assert.equal(m.nextIndex(0, 3, 'off'), 1);
  assert.equal(m.nextIndex(2, 3, 'off'), -1);
  assert.equal(m.nextIndex(2, 3, 'track'), 0, 'Next leaves a repeated track');
  assert.equal(m.prevIndex(2, 3, 10, 'off'), 2, 'well into a track: start it again');
  assert.equal(m.prevIndex(2, 3, 1, 'off'), 1);
  assert.equal(m.prevIndex(0, 3, 1, 'off'), 0);
  assert.equal(m.prevIndex(0, 3, 1, 'all'), 2);
});

test('cues: the line at a time, a pause keeps the line just read, the start of a line, a guess without cues', async () => {
  const m = await load();
  const cues = [{ i: 0, start: 0, end: 2 }, { i: 1, start: 2.5, end: 4 }, { i: 2, start: 4.6, end: 7 }];
  assert.equal(m.cueAt(cues, 0), 0);
  assert.equal(m.cueAt(cues, 2.2), 0, 'the pause after line 0');
  assert.equal(m.cueAt(cues, 2.5), 1);
  assert.equal(m.cueAt(cues, 99), 2);
  assert.equal(m.cueAt([], 1), -1);
  assert.equal(m.cueStart(cues, 2), 4.6);
  assert.equal(m.cueStart(cues, 9), null);
  const guess = m.estimateCues([{ text: 'a'.repeat(28) }, { text: 'b'.repeat(8) }], 6);
  assert.equal(guess.length, 2);
  assert.equal(guess[0].start, 0);
  assert.ok(Math.abs(guess[1].end - 6) < 1e-9);
  assert.ok(guess[0].end > guess[1].end - guess[1].start, 'a longer line gets more time');
  assert.deepEqual(m.estimateCues([{ text: 'x' }], 0), []);
  assert.deepEqual(m.cleanCues({ cues: [{ i: 1, start: 2, end: 3 }, { i: 0, start: 0, end: 1 }, { i: 'x', start: 0, end: 1 }, { i: 2, start: 5, end: 4 }] }),
    [{ i: 0, start: 0, end: 1 }, { i: 1, start: 2, end: 3 }]);
});

test('the recent words of a line: whole words, any case, simple inflections and phrases', async () => {
  const m = await load();
  const words = [{ id: 1, word: 'deploy' }, { id: 2, word: 'expire' }, { id: 3, word: 'retry' }, { id: 4, word: 'stop' }, { id: 5, word: 'look up' }, { id: 6, word: 'cache' }];
  assert.deepEqual([...m.wordsIn('We Deployed it, then the token expired.', words)].sort(), [1, 2]);
  assert.deepEqual([...m.wordsIn('She retries and retried; it is retrying.', words)], [3]);
  assert.deepEqual([...m.wordsIn('He stopped stopping.', words)], [4]);
  assert.deepEqual([...m.wordsIn('Expiring soon. The cache’s size.', words)].sort(), [2, 6]);
  assert.deepEqual([...m.wordsIn('Redeploy the deployment.', words)], [], 'no part of another word');
  assert.deepEqual([...m.wordsIn('Please look it up, then looked up the word.', words)], [5], 'a phrase only with its words in a row');
  assert.ok(m.wordForms('visit').includes('visited'));
  assert.ok(!m.wordForms('visit').includes('visitted'), 'no doubled consonant for a longer word');
  assert.ok(m.wordForms('tie').includes('tying'));
  assert.deepEqual(m.lineParts('Deploy it now.', words), [{ text: 'Deploy', id: 1 }, { text: ' it now.', id: null }]);
  assert.deepEqual(m.lineParts('Nothing here', words), [{ text: 'Nothing here', id: null }]);
  assert.deepEqual(m.lineParts('', words), [{ text: '', id: null }]);
});

test('times, the length of a track and the summary of a mix', async () => {
  const m = await load();
  assert.equal(m.formatTime(0), '0:00');
  assert.equal(m.formatTime(42.9), '0:42');
  assert.equal(m.formatTime(725), '12:05');
  assert.equal(m.formatTime(3729), '1:02:09');
  assert.equal(m.formatTime(NaN), '0:00');
  const track = { id: 't1', lines: [{ text: 'one two three four five six seven eight nine ten eleven twelve thirteen' }, { text: 'a b' }] };
  assert.equal(m.estimateSeconds(track), Math.round(15 / 2.6 + 1));
  assert.ok(m.estimateSeconds(track, 'slow') > m.estimateSeconds(track));
  assert.equal(m.trackSeconds(track, 30), 30);
  const set = { words: [{ id: 1 }, { id: 2 }], tracks: [{ id: 't1', lines: [] }, { id: 't2', lines: [] }] };
  assert.deepEqual(m.mixSummary(set, { t1: 400, t2: 440 }), { words: 2, tracks: 2, minutes: 14 });
  assert.deepEqual(m.mixSummary({ words: [], tracks: [] }), { words: 0, tracks: 0, minutes: 0 });
});

test('a set from the server: tracks, words by id or object, the missing words; the mix of today', async () => {
  const m = await load();
  const known = [{ id: 1, word: 'deploy', zh: 'z1' }, { id: 2, word: 'expire', zh: 'z2' }, { id: 3, word: 'cache', zh: 'z3' }];
  const raw = {
    set: { id: 's1', days: 7, created_at: '2026-11-29T01:00:00Z', words: [1, { id: 2, word: 'expire', zh: 'z2' }],
      tracks: [{ id: 't1', kind: 'dialogue', title: 'At the desk', zh_gist: 'the gist', lines: [{ speaker: 'A', text: 'Hi.' }, { speaker: 'C', text: 'Yes.' }, { text: '' }], words_used: [1] },
        { id: 't2', kind: 'poem', title: 'Later', lines: [{ text: 'Done.' }] }, { title: 'broken' }] },
    missing: [3],
  };
  const set = m.normalizeSet(raw, null, known);
  assert.equal(set.id, 's1');
  assert.deepEqual(set.words.map(w => w.word), ['deploy', 'expire']);
  assert.equal(set.tracks.length, 2);
  assert.equal(set.tracks[0].kind, 'dialogue');
  assert.deepEqual(set.tracks[0].lines, [{ speaker: 'A', text: 'Hi.' }, { speaker: '', text: 'Yes.' }]);
  assert.equal(set.tracks[0].gist, 'the gist');
  assert.equal(set.tracks[1].kind, 'story', 'an unknown kind reads as a story');
  assert.deepEqual(set.missing, [{ id: 3, word: 'cache', zh: 'z3' }]);
  assert.equal(m.normalizeSet({ set: { id: 'x' } }), null);
  assert.equal(m.normalizeSet(null), null);
  const now = new Date(2026, 10, 29, 15, 0);
  const at = hours => new Date(2026, 10, 29, hours).toISOString();
  const sets = [{ id: 'a', days: 7, created_at: at(9) }, { id: 'b', days: 7, created_at: at(11) }, { id: 'c', days: 3, created_at: at(12) },
    { id: 'd', days: 7, created_at: new Date(2026, 10, 28, 23).toISOString() }];
  assert.equal(m.pickRecentSet(sets, 7, now).id, 'b');
  assert.equal(m.pickRecentSet(sets, 3, now).id, 'c');
  assert.equal(m.pickRecentSet(sets, 14, now), null);
  assert.equal(m.pickRecentSet([{ id: 'e', days: 'due', created_at: at(8) }], 'due', now).id, 'e');
  assert.equal(m.makingText(0), 'Writing your listening…');
  assert.equal(m.makingText(15000), 'Writing the stories and dialogues…');
  assert.equal(m.makingText(40000), 'Still writing: a mix can take a few minutes.');
});

test('the server calls: paths, bodies, the list of sets, the audio URL and what a failure means', async () => {
  const a = await loadApi();
  const calls = [];
  const request = (method, url, body) => { calls.push({ method, url, body }); return Promise.resolve(url.endsWith('/sets') ? { sets: [{ id: 1 }] } : { ok: true }); };
  const listen = a.createListenApi(request);
  await listen.words(7, 15);
  await listen.make({ days: 'due', max: 15, speed: 'slow' });
  await listen.make({ days: 7, max: 15, speed: 'normal', fresh: true });
  assert.deepEqual(await listen.sets(), [{ id: 1 }]);
  await listen.set('s 1');
  await listen.cues('s1', 't2', 'slow');
  assert.deepEqual(calls.map(call => `${call.method} ${call.url}`), [
    'GET /api/learn/listen/words?days=7&max=15', 'POST /api/learn/listen/make', 'POST /api/learn/listen/make', 'GET /api/learn/listen/sets',
    'GET /api/learn/listen/sets/s%201', 'GET /api/learn/listen/cues?set=s1&track=t2&speed=slow']);
  assert.deepEqual(calls[1].body, { days: 'due', max: 15, speed: 'slow' });
  assert.deepEqual(calls[2].body, { days: 7, max: 15, speed: 'normal', fresh: true });
  assert.deepEqual(await a.createListenApi(() => Promise.resolve([{ id: 2 }])).sets(), [{ id: 2 }]);
  assert.deepEqual(await a.createListenApi(() => Promise.resolve(null)).sets(), []);
  assert.equal(a.audioUrl('s1', 't1', 'slow'), '/api/learn/listen/audio?set=s1&track=t1&speed=slow');
  assert.equal(a.audioUrl('s1', 't1', 'fast'), '/api/learn/listen/audio?set=s1&track=t1&speed=normal');
  const fail = status => Object.assign(new Error('nope'), { status });
  assert.deepEqual([409, 503, 429, 404, 500].map(status => a.listenError(fail(status)).kind), ['voice', 'model', 'busy', 'older', 'other']);
  // The three 409s are told apart by the server's code; an older server without codes by the English text; any other 409 stays the voice.
  const conflict = extra => a.listenError({ status: 409, message: 'x', ...extra }).kind;
  assert.equal(conflict({ code: 'LISTEN_BUSY' }), 'making');
  assert.equal(conflict({ code: 'LISTEN_HOME_OLDER' }), 'older');
  assert.equal(conflict({ code: 'LISTEN_NO_VOICE' }), 'voice');
  assert.equal(conflict({ raw: 'A listening set is being made. Wait for it to finish.' }), 'making');
  assert.equal(conflict({ raw: 'The normal computer that keeps your learning data needs an update first' }), 'older');
  assert.equal(conflict({ raw: 'Set up the Bailian voice in Learn settings to listen' }), 'voice');
  assert.equal(conflict({ raw: 'something else' }), 'voice');
  assert.equal(conflict({ code: 'LISTEN_BUSY', raw: 'translated' }), 'making');
  assert.equal(a.listenError(new Error('offline')).message, 'offline');
  assert.equal(a.readyProblem({ ready: { voice: false, model: false } }).kind, 'voice');
  assert.equal(a.readyProblem({ ready: { voice: true, model: false } }).kind, 'model');
  assert.equal(a.readyProblem({ ready: { voice: true, model: true } }), null);
  assert.equal(a.readyProblem({}), null);
});

const CUES = [{ i: 0, start: 0, end: 1.8 }, { i: 1, start: 2.2, end: 4 }, { i: 2, start: 4.4, end: 6 }];

test('the newest mix of a range is found among those of any day; "From ..." says when it was made', async () => {
  const m = await load();
  const now = new Date(2026, 10, 30, 15, 0);
  const day = (d, h) => new Date(2026, 10, d, h).toISOString();
  const sets = [{ id: 'old', days: 7, created_at: day(20, 9) }, { id: 'yday', days: 7, created_at: day(29, 22) }, { id: 'other', days: 3, created_at: day(30, 8) },
    { id: 'bad', days: 7, created_at: 'nope' }, { id: 'week', days: 14, created_at: day(25, 9) }];
  assert.equal(m.pickLatestSet(sets, 7).id, 'yday', 'a mix of an earlier day is found');
  assert.equal(m.pickRecentSet(sets, 7, now), null, 'while today\'s mix still means today only');
  assert.equal(m.pickLatestSet(sets, 14).id, 'week');
  assert.equal(m.pickLatestSet(sets, 'due'), null);
  assert.equal(m.pickLatestSet([{ id: 'x', days: 'due', created_at: day(1, 1) }], 'due').id, 'x');
  assert.equal(m.pickLatestSet(null, 7), null);
  assert.deepEqual(m.fromWhen(day(30, 1), now), { text: 'From today' });
  assert.deepEqual(m.fromWhen(day(29, 23), now), { text: 'From yesterday' });
  assert.deepEqual(m.fromWhen(day(25, 9), now), { text: 'From {1}', date: '2026-11-25' });
  assert.deepEqual(m.fromWhen(new Date(2026, 11, 1, 1).toISOString(), new Date(2026, 11, 2, 9)), { text: 'From yesterday' }, 'across a month end');
  assert.deepEqual(m.fromWhen(new Date(2026, 11, 31, 9).toISOString(), new Date(2027, 0, 1, 9)), { text: 'From yesterday' }, 'across a year end');
  assert.deepEqual(m.fromWhen('nope', now), { text: 'From earlier' });
  assert.equal(m.isToday(day(30, 0), now), true);
  assert.equal(m.isToday(day(29, 23), now), false);
});

test('line moves asked for before the cues arrived are kept and resolved at the real line starts', async () => {
  const m = await load();
  assert.equal(m.resolveLineWish(CUES, 0, []), null);
  assert.equal(m.resolveLineWish(CUES, 0, undefined), null);
  const one = m.addLineWish([], { kind: 'step', step: 1 });
  assert.deepEqual(m.resolveLineWish(CUES, 0.2, one), { time: 2.2 }, 'Right from the first line: the real start of the second');
  const two = m.addLineWish(one, { kind: 'step', step: 1 });
  assert.deepEqual(m.resolveLineWish(CUES, 0.2, two), { time: 4.4 }, 'two presses: the net two lines');
  assert.deepEqual(m.resolveLineWish(CUES, 0.2, m.addLineWish(two, { kind: 'step', step: -1 })), { time: 2.2 }, 'back and forth nets out');
  assert.deepEqual(m.resolveLineWish(CUES, 3, [{ kind: 'replay' }]), { time: 2.2 }, 'replay: the start of the line being read');
  assert.deepEqual(m.resolveLineWish(CUES, 3.5, [{ kind: 'back' }]), { time: 2.2 });
  assert.deepEqual(m.resolveLineWish(CUES, 2.5, [{ kind: 'back' }]), { time: 0 }, 'near the start: the line before');
  assert.deepEqual(m.resolveLineWish(CUES, 0, [{ kind: 'line', line: 2 }]), { time: 4.4 });
  assert.deepEqual(m.resolveLineWish(CUES, 5, [{ kind: 'step', step: 1 }]), { next: true }, 'past the last line: the next track');
  assert.deepEqual(m.resolveLineWish(CUES, 0.5, [{ kind: 'step', step: -1 }]), { time: 0 });
  const many = Array.from({ length: 40 }, () => ({ kind: 'step', step: 1 })).reduce((ops, op) => m.addLineWish(ops, op), []);
  assert.equal(many.length, m.WISH_MAX);
});

test('line seeks: back goes to the start of the line, then the line before; forward and the keys step by line', async () => {
  const m = await load();
  assert.equal(m.lineBack(CUES, 3.5), 1, 'well into a line: its start');
  assert.equal(m.lineBack(CUES, 2.8), 0, 'within a second of the start: the line before');
  assert.equal(m.lineBack(CUES, 0.4), 0, 'the first line stays');
  assert.equal(m.lineBack(CUES, 4.2), 1, 'the pause after a line keeps that line: within a second of its end it is the line itself');
  assert.equal(m.lineBack([], 1), null);
  assert.equal(m.lineStep(CUES, 3, 1), 2);
  assert.equal(m.lineStep(CUES, 5, 1), null, 'past the last line: the next track');
  assert.equal(m.lineStep(CUES, 3, -1), 0);
  assert.equal(m.lineStep(CUES, 0.5, -1), 0, 'the first line stays');
  assert.equal(m.lineStep([], 1, 1), null);
  // Repeat "Line": the start of the line once its end is reached, nothing before.
  assert.equal(m.lineLoopTo(CUES, 1.0), null);
  assert.equal(m.lineLoopTo(CUES, 1.8), 0);
  assert.equal(m.lineLoopTo(CUES, 2.0), 0, 'in the pause after the line');
  assert.equal(m.lineLoopTo(CUES, 3.99), 2.2);
  assert.equal(m.lineLoopTo([], 1), null);
});

test('the remembered position: encoded, decoded, merged (the newest wins) and restored into a mix', async () => {
  const m = await load();
  const set = { id: 's9', tracks: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] };
  const text = m.encodePosition({ set, index: 2, time: 72.04, speed: 'slow', repeat: 'line' }, 1000);
  assert.deepEqual(m.decodePosition(text), { set: 's9', track: 't3', index: 2, time: 72, speed: 'slow', repeat: 'line', at: 1000 });
  assert.equal(m.encodePosition({ set: null, index: 0, time: 0 }), null, 'nothing loaded: nothing to remember');
  assert.equal(m.encodePosition({ set, index: 5, time: 0 }), null);
  assert.equal(m.decodePosition('{'), null);
  assert.equal(m.decodePosition(null), null);
  assert.equal(m.decodePosition(JSON.stringify({ set: 'a', track: 'b', index: -1 })), null);
  const odd = m.decodePosition(JSON.stringify({ set: 'a', track: 'b', index: 0, time: -3, speed: 'fast', repeat: 'x', at: 'z' }));
  assert.deepEqual(odd, { set: 'a', track: 'b', index: 0, time: 0, speed: 'normal', repeat: 'all', at: 0 }, 'bad fields read as defaults');
  const older = m.encodePosition({ set, index: 0, time: 5, speed: 'normal', repeat: 'all' }, 500);
  const newer = m.encodePosition({ set, index: 1, time: 9, speed: 'normal', repeat: 'all' }, 900);
  assert.equal(m.mergePosition(older, newer).track, 't2');
  assert.equal(m.mergePosition(newer, older).track, 't2', 'order does not matter');
  assert.equal(m.mergePosition(null, older).at, 500);
  assert.equal(m.mergePosition(null, null), null);
  const tie = [m.encodePosition({ set, index: 0, time: 5, speed: 'normal', repeat: 'all' }, 700), m.encodePosition({ set, index: 1, time: 5, speed: 'normal', repeat: 'all' }, 700)];
  assert.deepEqual(m.mergePosition(tie[0], tie[1]), m.mergePosition(tie[1], tie[0]), 'a tie picks the same one everywhere');
  const saved = m.decodePosition(text);
  assert.deepEqual(m.restorePosition(saved, set), { index: 2, time: 72, speed: 'slow', repeat: 'line' });
  assert.equal(m.restorePosition(saved, { id: 'other', tracks: set.tracks }), null, 'another mix');
  assert.equal(m.restorePosition(saved, { id: 's9', tracks: [{ id: 't1' }] }), null, 'the track is gone');
  assert.deepEqual(m.continueParts(saved), [3, '1:12']);
  assert.equal(m.continueParts(null), null);
});

test('the word sheet: the meaning split from its part of speech, the sentence of the track, the review state; a missing field is left out', async () => {
  const m = await load();
  assert.deepEqual(m.splitMeaning('adj. m-one'), { pos: 'adj.', meaning: 'm-one' });
  assert.deepEqual(m.splitMeaning('v.  m-two'), { pos: 'v.', meaning: 'm-two' });
  assert.deepEqual(m.splitMeaning('m-two'), { pos: '', meaning: 'm-two' });
  assert.deepEqual(m.splitMeaning(''), { pos: '', meaning: '' });
  const words = [{ id: 1, word: 'reluctant', zh: 'adj. m-one' }, { id: 2, word: 'stall', zh: 'm-three' }];
  const track = { title: 'The night market', lines: [{ speaker: '', text: 'The market opened after dark.' }, { speaker: '', text: 'Every stall had steam.' }, { speaker: '', text: 'Mei was reluctant to try the fried squid.' }] };
  const card = { id: 7, en: 'reluctant', zh: 'adj. m-one', phonetic: '/rɪˈlʌktənt/', suspended: false };
  const full = m.wordSheet(words[0], card, track, words, 2);
  assert.deepEqual(full, { id: 1, word: 'reluctant', phonetic: '/rɪˈlʌktənt/', pos: 'adj.', meaning: 'm-one', sentence: 'Mei was reluctant to try the fried squid.', track: 'The night market', inReview: true, cardId: 7, suspended: false });
  const noCard = m.wordSheet(words[1], null, track, words, 2);
  assert.equal(noCard.sentence, 'Every stall had steam.', 'the first line with the word when the current line has none');
  assert.equal(noCard.phonetic, '', 'a missing phonetic is left out');
  assert.equal(noCard.pos, '');
  assert.equal(noCard.meaning, 'm-three', 'the mix\'s own meaning when there is no card');
  assert.equal(noCard.inReview, false);
  assert.equal(m.wordSheet(words[1], { id: 8, en: 'stall', zh: '', suspended: true }, track, words, 0).inReview, false, 'a suspended card is not in the review');
  assert.equal(m.wordSheet(words[0], card, null, words, 0).sentence, '');
});
