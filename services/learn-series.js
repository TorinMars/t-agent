// The unfinished practice series of the English coach, kept with the learning data ("A series you can leave" in docs/design/learn-english-coach.md).
//
// At most ONE per owner. The page (scripts/h5-shell/learn-series.mjs `seriesToStored`) sends the series in an engine-neutral form: the cards are
// references { kind, en } (the ids of a card differ on every engine), the position and the answers so far. The row is one per owner like the coach's
// summary: `series_id` (made when the series starts), `started_at`, `progress` (the items passed), `ended` (the tombstone of a series that ended or
// was dropped), `data` (the JSON of the series), `updated_at` (the hybrid clock) and the sync fields. It syncs between the normal machines
// (services/learn-sync.js); a company computer asks its home for it (`coach-series`, `coach-series-save`, `coach-series-end`).
//
// Merge rule (`mergeSeries`, tested): of two different series the one that started later wins; of the same series an ended one wins, else the one that
// has passed more items (a person who answered on two devices at once keeps the further one), then the newer update, then the greater engine id.
// A series that was not touched for 7 days is dropped, and one whose words are gone (deleted, suspended) cannot be resumed and is dropped too.
const { normalize } = require('./learn');

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 400_000;
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const INSTANCE_ID = /^[A-Za-z0-9-]{1,64}$/;
const MODES = ['spell', 'direct_spell', 'study', 'review', 'fill', 'dictation', 'retest'];
const EXERCISES = ['spell', 'study', 'fill', 'dictation', 'build', 'say'];
const KINDS = ['word', 'sentence'];
const int = (value, max = Number.MAX_SAFE_INTEGER) => (Number.isSafeInteger(value) && value >= 0 ? Math.min(value, max) : 0);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

function cleanRef(raw) {
  if (!raw || typeof raw !== 'object' || !KINDS.includes(raw.kind) || typeof raw.en !== 'string' || !raw.en.trim()) return null;
  return { kind: raw.kind, en: raw.en.slice(0, 300) };
}
function cleanItem(raw) {
  const ref = cleanRef(raw);
  if (!ref || !MODES.includes(raw.mode) || !EXERCISES.includes(raw.exercise)) return null;
  const out = { ...ref, mode: raw.mode, exercise: raw.exercise, again: raw.again === true };
  for (const [field, max] of [['context', 600], ['context_zh', 600], ['context_source', 20]]) if (typeof raw[field] === 'string' && raw[field]) out[field] = raw[field].slice(0, max);
  return out;
}
function cleanAnswer(raw) {
  const ref = cleanRef(raw);
  if (!ref || !MODES.includes(raw.mode) || !EXERCISES.includes(raw.exercise)) return null;
  return { ...ref, mode: raw.mode, exercise: raw.exercise, again: raw.again === true, step: int(raw.step, 5), correct: raw.correct === true, skipped: raw.skipped === true, answer: text(raw.answer, 300) };
}

// A series as the page sends it, checked, or null: { id, kind, message_uid, proposal_id, started_at, run }.
function cleanSeries(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
  const run = raw.run;
  if (!run || typeof run !== 'object' || !Array.isArray(run.steps) || !Array.isArray(run.answers)) return null;
  const steps = run.steps.slice(0, 6).map(step => (step && MODES.includes(step.mode)
    ? { mode: step.mode, items: (Array.isArray(step.items) ? step.items : []).slice(0, 250).map(cleanItem).filter(Boolean) } : null));
  if (steps.includes(null) || !steps.some(step => step.items.length)) return null;
  const out = {
    id: raw.id, kind: text(raw.kind, 40), message_uid: text(raw.message_uid, 128), proposal_id: text(raw.proposal_id, 128), started_at: int(raw.started_at),
    run: {
      plan_id: typeof run.plan_id === 'string' ? text(run.plan_id, 128) : null, minutes: int(run.minutes, 600), steps,
      step: Math.min(int(run.step), steps.length), at: int(run.at, 250), startedAt: int(run.startedAt),
      answers: run.answers.slice(0, 1000).map(cleanAnswer).filter(Boolean),
    },
  };
  if (!out.started_at) return null;
  return JSON.stringify(out).length > MAX_BYTES ? null : out;
}

// The items passed so far: monotonic while the series runs (items added at its end do not move it).
function progressOf(series) {
  const { steps, step, at } = series.run;
  let passed = at;
  for (let index = 0; index < step && index < steps.length; index += 1) passed += steps[index].items.length;
  return passed;
}
const finished = series => series.run.step >= series.run.steps.length;

// The winner of two rows { series_id, started_at, progress, ended, updated_at, by } (either may be null).
function mergeSeries(local, incoming) {
  if (!local) return incoming;
  if (!incoming) return local;
  if (local.series_id !== incoming.series_id) {
    if (local.started_at !== incoming.started_at) return incoming.started_at > local.started_at ? incoming : local;
    return String(incoming.series_id) > String(local.series_id) ? incoming : local;
  }
  if (Boolean(local.ended) !== Boolean(incoming.ended)) return incoming.ended ? incoming : local;
  if (local.progress !== incoming.progress) return incoming.progress > local.progress ? incoming : local;
  if (local.updated_at !== incoming.updated_at) return incoming.updated_at > local.updated_at ? incoming : local;
  return String(incoming.by) > String(local.by) ? incoming : local;
}

// A row as a peer sent it, checked, or null; and a row for a peer.
function seriesFromPeer(raw, sender) {
  if (!raw || typeof raw !== 'object' || typeof raw.series_id !== 'string' || !ID.test(raw.series_id)) return null;
  if (![raw.started_at, raw.progress, raw.updated_at].every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  const ended = raw.ended === true || raw.ended === 1;
  let data = '';
  if (!ended) {
    let parsed = null;
    try { parsed = cleanSeries(JSON.parse(String(raw.data))); } catch { parsed = null; }
    if (!parsed || parsed.id !== raw.series_id) return null;
    data = JSON.stringify(parsed);
  }
  return { series_id: raw.series_id, started_at: raw.started_at, progress: raw.progress, ended, data, updated_at: raw.updated_at, by: typeof raw.by === 'string' && INSTANCE_ID.test(raw.by) ? raw.by : sender };
}
const seriesToPeer = (row, me) => ({ series_id: row.series_id, started_at: row.started_at, progress: row.progress, ended: Boolean(row.ended), data: row.ended ? '' : row.data, updated_at: row.updated_at, by: row.by || me });

// The store on the database of the coach: read, save, end, drop what is too old.
function createSeriesStore({ db, stamp, seq, changed, now = Date.now }) {
  const row = owner => db.prepare('SELECT * FROM learn_coach_series WHERE owner = ?').get(owner) || null;
  function write(owner, fields) {
    const next = { owner, series_id: '', started_at: 0, progress: 0, ended: 1, data: '', updated_at: stamp(), by: '', sync_seq: seq(), ...fields };
    db.prepare(`INSERT INTO learn_coach_series (owner, series_id, started_at, progress, ended, data, updated_at, by, sync_seq) VALUES (@owner, @series_id, @started_at, @progress,
      @ended, @data, @updated_at, @by, @sync_seq) ON CONFLICT (owner) DO UPDATE SET series_id = excluded.series_id, started_at = excluded.started_at, progress = excluded.progress,
      ended = excluded.ended, data = excluded.data, updated_at = excluded.updated_at, by = excluded.by, sync_seq = excluded.sync_seq`).run(next);
    changed();
  }
  // The live series of the owner (the stored form, checked), or null. One that is too old is dropped here, silently.
  function get(owner) {
    const current = row(owner);
    if (!current || current.ended || !current.data) return null;
    if (now() - current.updated_at > MAX_AGE_MS) { end(owner, current.series_id); return null; }
    try {
      const series = cleanSeries(JSON.parse(current.data));
      return series && !finished(series) ? { ...series, updated_at: current.updated_at } : null;
    } catch { return null; }
  }
  // PUT: the page's series, checked and merged with the row (a series that is behind the kept one does not move it). Returns { ok, kept }.
  function save(owner, body) {
    const series = cleanSeries(body && body.series);
    if (!series) { const error = new Error('Invalid practice series'); error.statusCode = 400; throw error; }
    const incoming = { series_id: series.id, started_at: series.started_at, progress: progressOf(series), ended: false, data: JSON.stringify(series), updated_at: stamp(), by: '' };
    const local = row(owner);
    const winner = mergeSeries(local, incoming);
    if (winner !== incoming) return { ok: true, kept: false };
    write(owner, { ...incoming, ended: 0, by: '' });
    return { ok: true, kept: true };
  }
  // Ends the series `id` (any series when `id` is empty): the row becomes a tombstone, so every engine drops it. Another series (a newer one) stays.
  function end(owner, id = '') {
    const local = row(owner);
    if (!local || local.ended || (id && local.series_id !== id)) return { ok: true, ended: false };
    write(owner, { series_id: local.series_id, started_at: local.started_at, progress: local.progress, ended: 1, data: '' });
    return { ok: true, ended: true };
  }
  return { get, save, end, row };
}

// The kept series with its cards of THIS engine, as the page runs it ({ id, kind, message_uid, proposal_id, updated_at, run }), or null when a word
// is gone (then the series is dropped by the caller). `learn`: the Learn service (findCards, practiceCards).
async function resolveSeries(learn, owner, series, { now = Date.now } = {}) {
  if (!series) return null;
  const found = new Map(); // key -> the card of this engine
  const key = ref => `${ref.kind}|${normalize(ref.en)}`;
  const refs = [];
  for (const step of series.run.steps) for (const item of step.items) if (!found.has(key(item))) { found.set(key(item), null); refs.push(item); }
  for (const ref of refs) {
    const { cards } = learn.findCards(owner, { refs: [{ kind: ref.kind, en: ref.en }] });
    if (!cards.length) return null;
    found.set(key(ref), cards[0]);
  }
  const ids = [...new Set([...found.values()].filter(card => card.kind === 'word').map(card => card.id))];
  const practice = new Map((await learn.practiceCards(owner, ids)).map(card => [card.id, card]));
  const cardOf = ref => {
    const base = found.get(key(ref));
    return base ? practice.get(base.id) || null : null;
  };
  const steps = [];
  for (const step of series.run.steps) {
    const items = [];
    for (const item of step.items) {
      const card = cardOf(item);
      if (!card) return null;
      const context = item.context ? { context: item.context, context_zh: item.context_zh || '', context_source: item.context_source || '' } : {};
      items.push({ card: { ...card, ...context }, mode: item.mode, exercise: item.exercise, again: item.again });
    }
    steps.push({ mode: step.mode, items });
  }
  const answers = series.run.answers.map(answer => {
    const card = cardOf(answer) || found.get(key(answer));
    return { card: card ? { id: card.id, kind: card.kind, en: card.en } : { id: `ref:${key(answer)}`, kind: answer.kind, en: answer.en }, mode: answer.mode, exercise: answer.exercise, again: answer.again, step: answer.step, correct: answer.correct, skipped: answer.skipped, answer: answer.answer };
  });
  const { run } = series;
  // The time spent counts up to the last answer, not the days away: the run starts as if it had been going on without a break.
  const spent = Math.max(0, (series.updated_at || now()) - run.startedAt);
  return {
    id: series.id, kind: series.kind, message_uid: series.message_uid, proposal_id: series.proposal_id, updated_at: series.updated_at || 0,
    run: { planId: run.plan_id, minutes: run.minutes, steps, step: run.step, at: run.at, answers, startedAt: now() - spent },
  };
}

module.exports = { MAX_AGE_MS, cleanSeries, progressOf, mergeSeries, seriesFromPeer, seriesToPeer, createSeriesStore, resolveSeries };
