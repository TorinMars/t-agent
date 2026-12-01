// The English coach on the Learn page: the pure parts in scripts/h5-shell/learn-series.mjs (the practice series: steps, the exercise of each card,
// the header's progress, the misses that come back, the result) and scripts/h5-shell/learn-coach.mjs (the stream lines, the proposal cards, the
// practice divider, the suggestions, the Remembered line and the notes). See docs/design/learn-english-coach-page.md.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tagent-learn-coach-'));

const test = require('node:test');
const assert = require('node:assert/strict');

const series = () => import('../scripts/h5-shell/learn-series.mjs');
const coach = () => import('../scripts/h5-shell/learn-coach.mjs');

const word = (id, en, extra = {}) => ({ id, kind: 'word', en, zh: `zh-${en}`, ...extra });
const sentence = (id, en) => ({ id, kind: 'sentence', en, zh: `zh-${id}` });

test('the exercise of a card in each step: spell, fill (a word inside its own sentence), dictation only with speech output, the retest as Spell', async () => {
  const { seriesExercise, exerciseCard, contextGap } = await series();
  const plain = word(1, 'separate');
  const inSentence = word(2, 'receive', { context: 'Did you receive the invoice?' });
  const line = sentence(3, 'The build failed again.');
  assert.equal(seriesExercise(plain, 'spell'), 'spell');
  assert.equal(seriesExercise(line, 'spell'), 'fill', 'a sentence gets the sentence exercise');
  assert.equal(seriesExercise(plain, 'retest'), 'spell');
  assert.equal(seriesExercise(plain, 'review'), 'spell', 'a Review plan step spells a word');
  assert.equal(seriesExercise(line, 'review'), 'fill', 'and gives a sentence the sentence exercise');
  assert.equal(seriesExercise(inSentence, 'fill'), 'fill');
  assert.equal(seriesExercise(plain, 'fill'), 'spell', 'a word without its sentence is spelled');
  assert.equal(seriesExercise(line, 'fill'), 'fill');
  assert.equal(seriesExercise(line, 'dictation', { tts: true }), 'dictation');
  assert.equal(seriesExercise(line, 'dictation', { tts: false }), null);
  assert.equal(seriesExercise(plain, 'build'), null, 'Build the sentence stays hidden');
  assert.deepEqual(contextGap(inSentence), { word: 'receive', before: 'Did you ', after: ' the invoice?' });
  const shown = exerciseCard(inSentence, 'fill');
  assert.equal(shown.id, 2);
  assert.equal(shown.en, 'Did you receive the invoice?');
  assert.deepEqual(shown.gap, { word: 'receive', before: 'Did you ', after: ' the invoice?' });
  assert.equal(exerciseCard(inSentence, 'spell'), inSentence);
});

function mistakesPlan() {
  const cards = [word(1, 'separate'), word(2, 'receive', { context: 'Did you receive it?' }), word(3, 'necessary', { context: 'It is necessary.' })];
  return {
    id: 'p1', minutes: 12,
    steps: [{ mode: 'spell', cards }, { mode: 'fill', cards: cards.slice(1) }, { mode: 'dictation', cards: [sentence(9, 'We shipped it.')] }, { mode: 'retest', cards: [] }],
  };
}

test('studying a preview advances the series without recording an answer or showing the sentence in direct spelling', async () => {
  const { createSeries, exerciseCard, seriesAnswer, seriesStudy, seriesCurrent, seriesProgress, seriesResult } = await series();
  const cards = [word(1, 'receive', { context: 'Did you receive it?', context_zh: 'translated context' }), word(2, 'separate')];
  let state = createSeries({ id: 'p1', steps: [{ mode: 'study', cards }, { mode: 'direct_spell', cards }] });
  assert.equal(seriesAnswer(state, { correct: true }), state);
  state = seriesStudy(state);
  assert.equal(seriesCurrent(state).card.id, 2);
  assert.equal(seriesProgress(state).share, 0.25);
  assert.equal(seriesResult(state).done, 0);
  state = seriesStudy(state);
  const current = seriesCurrent(state);
  assert.equal(current.exercise, 'spell');
  const shown = exerciseCard(current.card, current.exercise, current.mode);
  assert.deepEqual([shown.id, shown.en, shown.context, shown.context_zh], [1, 'receive', '', '']);
  assert.equal(seriesProgress(state).share, 0.5);
  state = seriesAnswer(state, { correct: true, answer: 'receive' });
  const result = seriesResult(state);
  assert.deepEqual([result.done, result.total, result.right], [1, 2, 1]);
  assert.deepEqual(result.steps, [{ mode: 'direct_spell', total: 2, done: 1, right: 1 }]);
});

test('a series runs its steps in order; dictation is left out without speech output; the misses come back in the retest; the result counts words', async () => {
  const { createSeries, seriesCurrent, seriesAnswer, seriesProgress, seriesDone, seriesResult } = await series();
  let state = createSeries(mistakesPlan(), { tts: false, now: 1000 });
  assert.deepEqual(state.steps.map(step => [step.mode, step.items.length]), [['spell', 3], ['fill', 2], ['retest', 0]]);
  assert.deepEqual(seriesProgress(state), { step: 1, steps: 3, at: 1, of: 3, share: 0 });
  state = seriesAnswer(state, { correct: true, answer: 'separate' });
  state = seriesAnswer(state, { correct: false, answer: 'recieve' });
  assert.deepEqual(seriesProgress(state).at, 3);
  state = seriesAnswer(state, { correct: true, answer: 'necessary' });
  assert.equal(seriesCurrent(state).mode, 'fill');
  assert.equal(seriesCurrent(state).exercise, 'fill');
  assert.deepEqual(seriesProgress(state), { step: 2, steps: 3, at: 1, of: 2, share: 3 / 6 });
  state = seriesAnswer(state, { correct: false, answer: 'recieve' }); // the same card again: one retest item
  state = seriesAnswer(state, { correct: false, answer: 'neccesary' });
  assert.deepEqual(state.steps[2].items.map(one => one.card.en), ['receive', 'necessary']);
  assert.equal(seriesCurrent(state).mode, 'retest');
  assert.equal(seriesCurrent(state).exercise, 'spell');
  assert.deepEqual(seriesProgress(state), { step: 3, steps: 3, at: 1, of: 2, share: 5 / 7 });
  state = seriesAnswer(state, { correct: true, answer: 'receive' });
  state = seriesAnswer(state, { correct: false, answer: 'necesary' }); // missed in the retest: not again
  assert.equal(seriesDone(state), true);
  assert.equal(seriesCurrent(state), null);
  const result = seriesResult(state, { messageUid: 'm1', proposalId: 'prop-1', kind: 'mistakes_series', now: 1000 + 125000 });
  // Counted in words: receive and necessary are asked twice (Spell, Fill the gap) and are one word each; only separate was never wrong.
  assert.deepEqual(result, {
    plan_id: 'p1', message_uid: 'm1', proposal_id: 'prop-1', kind: 'mistakes_series',
    steps: [{ mode: 'spell', total: 3, done: 3, right: 2 }, { mode: 'fill', total: 2, done: 2, right: 0 }, { mode: 'retest', total: 2, done: 2, right: 1 }],
    done: 3, total: 3, right: 1,
    missed: [{ en: 'receive', typed: 'recieve' }, { en: 'necessary', typed: 'neccesary' }],
    seconds: 125,
  });
});

test('with speech output the dictation step runs; a retest with nothing missed is skipped', async () => {
  const { createSeries, seriesAnswer, seriesDone, seriesProgress } = await series();
  let state = createSeries(mistakesPlan(), { tts: true });
  assert.deepEqual(state.steps.map(step => step.mode), ['spell', 'fill', 'dictation', 'retest']);
  assert.equal(seriesProgress(state).steps, 4);
  for (let i = 0; i < 6; i += 1) state = seriesAnswer(state, { correct: true, answer: 'x' });
  assert.equal(seriesDone(state), true);
  assert.equal(seriesProgress(state).steps, 3, 'the empty retest does not count at the end');
});

test('without a retest step a missed word comes back once at the end of the last step', async () => {
  const { createSeries, seriesAnswer, seriesCurrent, seriesDone, seriesResult, seriesProgress } = await series();
  let state = createSeries({ id: 7, steps: [{ mode: 'spell', cards: [word(1, 'a1'), word(2, 'b2'), word(3, 'c3')] }] });
  state = seriesAnswer(state, { correct: false, answer: 'aa' });
  state = seriesAnswer(state, { correct: true, answer: 'b2' });
  state = seriesAnswer(state, { correct: true, answer: 'c3' });
  assert.deepEqual(seriesProgress(state), { step: 1, steps: 1, at: 4, of: 4, share: 3 / 4 });
  assert.equal(seriesCurrent(state).card.en, 'a1');
  assert.equal(seriesCurrent(state).again, true);
  state = seriesAnswer(state, { correct: false, answer: 'a' }); // missed again: not a third time
  assert.equal(seriesDone(state), true);
  const result = seriesResult(state, { now: state.startedAt });
  assert.equal(result.total, 3);
  assert.equal(result.done, 3);
  assert.equal(result.right, 2);
  assert.deepEqual(result.missed, [{ en: 'a1', typed: 'aa' }]);
});

test('leaving early: the answers so far and stopped: true; skipped cards are neither right nor missed', async () => {
  const { createSeries, seriesAnswer, seriesResult } = await series();
  const cards = Array.from({ length: 25 }, (_, i) => word(i + 1, `w${i + 1}`));
  let state = createSeries({ id: 'p', steps: [{ mode: 'spell', cards }] });
  for (let i = 0; i < 8; i += 1) state = seriesAnswer(state, { correct: true, answer: 'x' });
  state = seriesAnswer(state, { skipped: true });
  const result = seriesResult(state, { messageUid: 'u', stopped: true });
  assert.equal(result.stopped, true);
  assert.equal(result.done, 9);
  assert.equal(result.total, 25);
  assert.equal(result.right, 8);
  assert.deepEqual(result.missed, []);
});

test('an empty or broken plan is a series that is done at once; unknown modes and suspended cards are left out', async () => {
  const { createSeries, seriesDone } = await series();
  assert.equal(seriesDone(createSeries(null)), true);
  assert.equal(seriesDone(createSeries({ steps: [{ mode: 'build', cards: [sentence(1, 'A b c.')] }, { mode: 'spell', cards: [word(2, 'x', { suspended: true })] }] })), true);
});

test('the stream lines: delta, status, proposals, remembered, done with its messages and tools, error', async () => {
  const { coachLine } = await coach();
  assert.deepEqual(coachLine({ delta: 'Hi' }), { kind: 'delta', text: 'Hi' });
  assert.deepEqual(coachLine({ type: 'status', text: 'Looking at your answers' }), { kind: 'status', text: 'Looking at your answers' });
  assert.deepEqual(coachLine({ type: 'proposals', proposals: [{ id: 'a' }, null] }), { kind: 'proposals', proposals: [{ id: 'a' }] });
  assert.deepEqual(coachLine({ type: 'remembered', note: { uid: 'n', text: 'x' } }), { kind: 'remembered', note: { uid: 'n', text: 'x' } });
  assert.equal(coachLine({ type: 'remembered' }), null);
  assert.deepEqual(coachLine({ done: true, message: { uid: 'a1', role: 'assistant' }, user: { uid: 'q1', role: 'user' }, tools: false }),
    { kind: 'done', messages: [{ uid: 'q1', role: 'user' }, { uid: 'a1', role: 'assistant' }], tools: false, usage: null });
  assert.deepEqual(coachLine({ type: 'done', messages: [{ uid: 'x' }], usage: { calls: 2 } }), { kind: 'done', messages: [{ uid: 'x' }], tools: true, usage: { calls: 2 } });
  assert.deepEqual(coachLine({ error: 'Timed out', status: 504 }), { kind: 'error', message: 'Timed out', status: 504 });
  assert.equal(coachLine({ chat: { uid: 'x' } }), null);
  assert.equal(coachLine('text'), null);
});

test('merging pages of messages keeps each once, oldest first, with meta read', async () => {
  const { mergeCoach, metaOf } = await coach();
  const merged = mergeCoach([{ uid: 'b', at: '2026-11-24T02:00:00Z', meta: '{"suggestions":["x"]}' }], [{ uid: 'a', at: '2026-11-24T01:00:00Z' }, { uid: 'b', at: '2026-11-24T02:00:00Z', text: 'B' }]);
  assert.deepEqual(merged.map(one => one.uid), ['a', 'b']);
  assert.equal(merged[1].text, 'B');
  assert.deepEqual(merged[1].meta, { suggestions: ['x'] });
  assert.deepEqual(metaOf({ meta: 'not json' }), {});
});

test('proposal cards: their type, the plan caption and steps, the settings rows, the card sections and the reminder line', async () => {
  const { proposalType, planOf, planCaption, settingRows, cardSections, cardsAction, chipList, reminderLine, zoneLabel, proposalsOf } = await coach();
  assert.equal(proposalType({ id: 1, kind: 'practice', plan: { steps: [] } }), 'plan');
  assert.equal(proposalType({ id: 1, kind: 'mistakes_series', steps: [] }), 'plan');
  assert.equal(proposalType({ id: 1, kind: 'settings', changes: { new_per_day: 15 } }), 'settings');
  assert.equal(proposalType({ id: 1, add: [{ en: 'x' }] }), 'cards');
  assert.equal(proposalType({ id: 1, kind: 'reminder', time: '20:00', text: 'x' }), 'reminder');
  assert.equal(proposalType({ id: 1, kind: 'memory', text: 'x' }), 'memory');
  assert.equal(proposalType({ id: 1, kind: 'other' }), null);
  const plan = planOf({ id: 1, kind: 'practice', plan: { kind: 'mistakes_series', title: 'Your mistakes', words: 9, minutes: 12, steps: [{ mode: 'spell', card_ids: [1, 2] }, { mode: 'retest', card_ids: [] }] } });
  assert.deepEqual(plan, { kind: 'mistakes_series', title: 'Your mistakes', steps: [{ mode: 'spell', count: 2 }, { mode: 'retest', count: 0 }], words: 9, minutes: 12, notes: '' });
  assert.deepEqual(planCaption(plan), [['{1} words', 9], ['about {1} minutes', 12]]);
  assert.deepEqual(planCaption({ words: 1, minutes: 0 }), [['1 word']]);
  assert.deepEqual(settingRows({ changes: { new_per_day: 15, audio_words: false, odd_key: 'x' } }, { new_per_day: 10, audio_words: true }), [
    { key: 'new_per_day', label: 'New words a day', name: 'new_per_day', from: { text: '10' }, to: { text: '15' } },
    { key: 'audio_words', label: 'Play words automatically', name: 'audio_words', from: { key: 'On' }, to: { key: 'Off' } },
    { key: 'odd_key', label: null, name: 'odd_key', from: null, to: { text: 'x' } },
  ]);
  assert.deepEqual(settingRows({ changes: { new_per_day: 15 }, before: { new_per_day: 5 } }, { new_per_day: 10 })[0].from, { text: '5' }, 'the card\'s own "before" wins');
  const sections = cardSections({ add: Array.from({ length: 6 }, (_, i) => ({ kind: 'word', en: `w${i}` })) });
  assert.deepEqual(sections.map(one => [one.part, one.title]), [['add', ['Add {1} words', 6]]]);
  assert.equal(cardsAction(sections), 'Add all');
  assert.deepEqual(chipList(sections[0].items), ['w0', 'w1', 'w2', '+3']);
  assert.deepEqual(chipList(sections[0].items.slice(0, 4)), ['w0', 'w1', 'w2', 'w3'], 'four fit without a +1');
  assert.deepEqual(cardSections({ remove: [5] }).map(one => [one.part, one.title, one.items[0].en]), [['remove', ['Remove 1 card'], '#5']]);
  assert.equal(cardsAction(cardSections({ add: [{ en: 'a' }], update: [{ id: 1, en: 'b', zh: 'c' }] })), 'Apply');
  assert.equal(zoneLabel('Asia/Taipei'), 'Taipei');
  assert.equal(zoneLabel('America/New_York'), 'New York');
  assert.deepEqual(reminderLine({ time: '20:00', text: "Today's English practice" }, { zone: 'Taipei' }), ['Every day at {1} ({2} time): "{3}".', '20:00', 'Taipei', "Today's English practice"]);
  assert.deepEqual(reminderLine({ time: '08:30', days: ['fri', 'mon', 3], text: 'x' }, { zone: 'Taipei' }), ['Every {1} at {2} ({3} time): "{4}".', 'mon, wed, fri', '08:30', 'Taipei', 'x']);
  const list = proposalsOf({ meta: { proposals: [{ id: 'a', kind: 'settings', changes: {}, state: 'open' }, { id: 'b', kind: 'weird' }, { kind: 'settings', changes: {} }] } }, { a: 'done' });
  assert.deepEqual(list.map(one => [one.id, one.state]), [['a', 'done']]);
});

test('the practice divider, the suggestions, the Remembered line and the notes rows', async () => {
  const { practiceLine, practiceOf, suggestionsOf, rememberedLine, rememberedOf, noteLine, cleanNote, NOTE_MAX } = await coach();
  assert.deepEqual(practiceLine({ kind: 'today_spelling', total: 25, done: 25, seconds: 480 }), ['Spelling finished · {1} words · {2} min', 25, 8]);
  assert.deepEqual(practiceLine({ kind: 'mistakes_series', total: 9, done: 9, seconds: 20 }), ['Practice finished · {1} words · {2} min', 9, 1]);
  assert.deepEqual(practiceLine({ kind: 'spell', total: 1, seconds: 60 }), ['Spelling finished · 1 word · {1} min', 1]);
  assert.deepEqual(practiceLine({ total: 25, done: 9, stopped: true }), ['Stopped after {1} of {2}', 9, 25]);
  assert.deepEqual(practiceOf({ meta: { practice: { total: 3 } } }), { total: 3 });
  assert.deepEqual(suggestionsOf({ meta: { suggestions: ['Practise the 3 I missed', { text: '5 more new words' }, '', 'Practise the 3 I missed', 'a', 'b', 'c'] } }), ['Practise the 3 I missed', '5 more new words', 'a', 'b']);
  assert.deepEqual(rememberedLine({ text: 'job interview in March', until: '2027-03-31' }, () => '31 Mar'), ['Remembered: {1} (until {2})', 'job interview in March', '31 Mar']);
  assert.deepEqual(rememberedLine({ text: 'likes short answers' }), ['Remembered: {1}', 'likes short answers']);
  assert.deepEqual(rememberedOf({ meta: { remembered: { uid: 'n', text: 'x' } } }), [{ uid: 'n', text: 'x' }]);
  assert.deepEqual(noteLine({ created_at: 'c', until: 'u' }, { short: () => '11-24', day: () => '31 Mar' }), { made: '11-24', until: ['until {1}', '31 Mar'] });
  assert.deepEqual(noteLine({ created_at: 'c' }, { short: () => '11-24' }), { made: '11-24', until: null });
  assert.equal(cleanNote('  two\nlines  '), 'two lines');
  assert.equal(cleanNote('x'.repeat(300)).length, NOTE_MAX);
});

test('the usage caption: lookups, calls and tokens, nothing without lookups or tokens', async () => {
  const { usageParts, usageOf } = await coach();
  const number = n => n.toLocaleString('en-US');
  assert.deepEqual(usageParts({ calls: 4, tool_rounds: 3 }, number), [['Looked at your data {1} times', 3]]);
  assert.deepEqual(usageParts({ calls: 2, tool_rounds: 1 }, number), [['Looked at your data once']]);
  assert.deepEqual(usageParts({ calls: 3, tool_rounds: 2, prompt_tokens: 18000, completion_tokens: 400 }, number), [['Looked at your data {1} times', 2], ['{1} calls', 3], ['{1} tokens', '18,400']]);
  assert.deepEqual(usageParts({ calls: 1, tool_rounds: 0, prompt_tokens: 900, completion_tokens: 100 }, number), [['1 call'], ['{1} tokens', '1,000']]);
  assert.deepEqual(usageParts({ calls: 1, tool_rounds: 0 }), []);
  assert.deepEqual(usageParts(null), []);
  assert.deepEqual(usageOf({ meta: { usage: { calls: 1 } } }), { calls: 1 });
});

test('a Review plan (step mode review) runs: words are spelled, sentences get the sentence exercise', async () => {
  const { createSeries, seriesCurrent } = await series();
  const state = createSeries({ id: 'r', steps: [{ mode: 'review', cards: [word(1, 'merge'), sentence(2, 'We merged it.')] }] });
  assert.deepEqual(state.steps.map(step => [step.mode, step.items.map(one => one.exercise)]), [['review', ['spell', 'fill']]]);
  assert.equal(seriesCurrent(state).card.en, 'merge');
});

test('the screens a coach answer opens: each once, at most 3, only those this browser can run; the views of the links', async () => {
  const { screensOf, screenView, COACH_SCREENS } = await coach();
  const message = { meta: { screens: ['mistakes', 'mistakes', 'dictation', 'admin', 'progress', 'how', 'settings'] } };
  assert.deepEqual(screensOf(message).map(one => one.name), ['mistakes', 'progress', 'how'], 'Dictation needs speech output');
  assert.deepEqual(screensOf(message, { tts: true }).map(one => one.name), ['mistakes', 'dictation', 'progress']);
  assert.deepEqual(screensOf({ meta: JSON.stringify({ screens: ['material'] }) })[0], { name: 'material', label: 'Your material', icon: 'learnMaterial' });
  assert.deepEqual(screensOf({ meta: {} }), []);
  assert.deepEqual(screenView('coach'), { kind: 'chat' });
  assert.deepEqual(screenView('review'), { kind: 'session', mode: 'review' });
  assert.deepEqual(screenView('practice'), { kind: 'session', mode: 'mixed' });
  assert.equal(screenView('say'), null);
  assert.deepEqual(screenView('say', { voice: true }), { kind: 'session', mode: 'say' });
  assert.equal(screenView('toString'), null);
  assert.equal(screenView('nope'), null);
  // The same names as the server's readable list; the coach offers word spelling only now (a smaller list), the rest stays openable for answers saved before.
  assert.deepEqual(Object.keys(COACH_SCREENS).sort(), [...require('../services/learn-merge').READABLE_SCREENS].sort());
});

test('the Claude engine on the page: the notice line, "Answered by Claude" in the caption, the engine of the settings and the state line under it', async () => {
  const { coachLine, usageParts, engineOf, claudeState } = await coach();
  assert.deepEqual(coachLine({ type: 'notice', text: 'Claude could not answer. The translation service answered this time.' }), { kind: 'notice', text: 'Claude could not answer. The translation service answered this time.' });
  assert.equal(coachLine({ type: 'notice' }), null);
  assert.deepEqual(usageParts({ calls: 2, tool_rounds: 1, prompt_tokens: 100, completion_tokens: 20, engine: 'claude' }, String),
    [['Looked at your data once'], ['{1} calls', 2], ['{1} tokens', '120'], ['Answered by Claude']]);
  assert.deepEqual(usageParts({ engine: 'claude' }, String), [['Answered by Claude']]);
  assert.equal(engineOf({ coach_engine: 'claude' }), 'claude');
  assert.equal(engineOf({}), 'translator');
  assert.equal(engineOf({ coach_engine: 'other' }), 'translator');
  assert.equal(claudeState(null).state, 'checking');
  assert.deepEqual(claudeState({ claude_ready: true, claude_reason: '' }), { state: 'ready', text: 'Claude is ready on the computer that keeps your coach' });
  assert.deepEqual(claudeState({ claude_ready: false, claude_reason: 'signed_out' }), { state: 'signed_out', text: 'Claude is not signed in on this computer' });
  assert.equal(claudeState({ claude_ready: false, claude_reason: 'quota' }).state, 'quota');
  assert.equal(claudeState({ claude_ready: false, claude_reason: 'nonsense' }).state, 'failed');
  assert.equal(claudeState({ claude_ready: null, claude_reason: 'checking' }).state, 'checking');
  assert.equal(claudeState({ offline: true }).state, 'away');
  assert.equal(claudeState({ claude_ready: null, claude_reason: 'away' }).state, 'away');
});

test('a series you can leave: the stored form has references instead of cards, keeps a plan example, and the result names the series it ends', async () => {
  const { createSeries, seriesAnswer, seriesStudy, seriesToStored, seriesResult, seriesWorthKeeping, seriesTitle, seriesProgress, newSeriesId } = await series();
  const plan = { id: 'plan-1', minutes: 2, steps: [{ mode: 'study', cards: [word(1, 'separate')] }, { mode: 'spell', cards: [word(1, 'separate', { context: 'A separate room.', context_zh: 'z', context_source: 'generated' }), word(2, 'receive')] }] };
  let state = createSeries(plan, { tts: false, now: 1000 });
  assert.equal(seriesWorthKeeping(state), false, 'nothing answered, at the first item: nothing to keep');
  state = seriesStudy(state);
  assert.equal(seriesWorthKeeping(state), true, 'a step was passed');
  state = seriesAnswer(state, { correct: false, answer: 'seperate' });
  assert.equal(seriesWorthKeeping(state), true);
  const id = newSeriesId();
  assert.match(id, /^[A-Za-z0-9_.:-]{1,128}$/);
  const stored = seriesToStored(state, { id, kind: 'today_spelling', messageUid: 'm-1', proposalId: 'p-1' });
  assert.deepEqual([stored.id, stored.kind, stored.message_uid, stored.proposal_id, stored.started_at], [id, 'today_spelling', 'm-1', 'p-1', 1000]);
  assert.deepEqual([stored.run.step, stored.run.at], [state.step, state.at]);
  assert.deepEqual(stored.run.steps[1].items[0], { kind: 'word', en: 'separate', mode: 'spell', exercise: 'spell', again: false, context: 'A separate room.', context_zh: 'z', context_source: 'generated' });
  assert.deepEqual(stored.run.steps[1].items[1], { kind: 'word', en: 'receive', mode: 'spell', exercise: 'spell', again: false });
  assert.ok(stored.run.steps.every(step => step.items.every(one => !('card' in one) && !('id' in one))), 'no card ids: they differ on every engine');
  assert.deepEqual(stored.run.answers, [{ kind: 'word', en: 'separate', mode: 'spell', exercise: 'spell', again: false, step: 1, correct: false, skipped: false, answer: 'seperate' }]);
  assert.equal(JSON.parse(JSON.stringify(stored)).run.steps.length, 2, 'plain JSON');

  const result = seriesResult(state, { messageUid: 'm-1', stopped: true, seriesId: id, now: 61_000 });
  assert.deepEqual([result.series_id, result.stopped, result.seconds, result.done], [id, true, 60, 1]);
  assert.equal('series_id' in seriesResult(state, { messageUid: 'm-1' }), false);

  assert.equal(seriesTitle('today_spelling'), 'Spelling');
  assert.equal(seriesTitle('mistakes_series'), 'Mistakes');
  assert.equal(seriesTitle('anything'), 'Practice');
  // "9 of 25": the question the person is at, of the step (the header's numbers).
  const long = createSeries({ id: 'p', steps: [{ mode: 'spell', cards: Array.from({ length: 25 }, (_, i) => word(100 + i, `w${i}`)) }] }, { tts: false });
  let at9 = long;
  for (let i = 0; i < 8; i += 1) at9 = seriesAnswer(at9, { correct: true, answer: 'x' });
  const progress = seriesProgress(at9);
  assert.deepEqual([progress.at, progress.of], [9, 25]);
});
