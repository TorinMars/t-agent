// The model of Listen, the recent-words radio of the Learn page ("Listen" in docs/design/learn-english-page.md): the range of words, the playlist
// (next / previous / repeat), the line that is being read (cues), the recent words of a line, the times and the summary of a mix. Pure, so
// test/h5-learn-listen.test.js runs it in Node; the player is LearnListen.jsx and the server calls are learn-listen-api.mjs.

// The ranges of words a mix is made from: the words learned in the last 3, 7 or 14 days, or the words due now ('due').
export const RANGES = [3, 7, 14, 'due'];
export const DEFAULT_RANGE = 7;
export const MAX_WORDS = 15;
// The range is a preference of the person: `listen_days` of the shared learning settings (learn_v1) when the server knows it, else the default.
export const rangeOf = settings => (settings && RANGES.includes(settings.listen_days) ? settings.listen_days : DEFAULT_RANGE);
export const rangeKnown = settings => Boolean(settings && Object.prototype.hasOwnProperty.call(settings, 'listen_days'));
// The label of a range chip (a dictionary key each).
export const rangeLabel = range => (range === 'due' ? 'Due words' : `${range} days`);

// ── The playlist ──
// Repeat: 'off' (stop after the last track), 'all' (start again with the first), 'track' (the same track again).
export const REPEATS = ['off', 'all', 'track'];
export const nextRepeat = repeat => REPEATS[(REPEATS.indexOf(repeat) + 1) % REPEATS.length];
// The track after `index` ended by itself: -1 stops.
export function afterEnd(index, count, repeat) {
  if (!count) return -1;
  if (repeat === 'track') return Math.min(Math.max(index, 0), count - 1);
  if (index + 1 < count) return index + 1;
  return repeat === 'all' ? 0 : -1;
}
// Next track (the button, a headphone press): the next one; after the last one the first again with any repeat, else -1 (nothing more).
export function nextIndex(index, count, repeat) {
  if (!count) return -1;
  if (index + 1 < count) return index + 1;
  return repeat === 'off' ? -1 : 0;
}
// Previous track: more than RESTART_S into a track starts it again (like a music player); else the one before (the last one with a repeat at the
// first, else the first again).
export const RESTART_S = 3;
export function prevIndex(index, count, time, repeat) {
  if (!count) return -1;
  if (time > RESTART_S) return Math.max(0, index);
  if (index > 0) return index - 1;
  return repeat === 'off' ? 0 : count - 1;
}

// ── Cues: when each line is read ──
// The line being read at `time` (seconds): the cue whose start is at or before it (a pause between two lines keeps the line just read); before the
// first cue, the first. -1 without cues.
export function cueAt(cues, time) {
  if (!Array.isArray(cues) || !cues.length) return -1;
  let found = cues[0];
  for (const cue of cues) {
    if (cue.start <= time + 0.05) found = cue;
    else break;
  }
  return found.i;
}
// The start of line `i`, or null.
export function cueStart(cues, i) {
  const cue = Array.isArray(cues) ? cues.find(one => one.i === i) : null;
  return cue ? cue.start : null;
}
// Cues guessed from the lengths of the lines when the server gave none: each line its share of the duration.
export function estimateCues(lines, duration) {
  const list = Array.isArray(lines) ? lines : [];
  if (!list.length || !(duration > 0)) return [];
  const weights = list.map(line => String((line && line.text) || '').length + 12);
  const total = weights.reduce((sum, value) => sum + value, 0);
  let at = 0;
  return weights.map((weight, i) => {
    const start = at;
    at += (weight / total) * duration;
    return { i, start, end: at };
  });
}
// The cues the server gave, sorted and checked (numbers, end after start); [] for anything else.
export function cleanCues(value) {
  const list = value && Array.isArray(value.cues) ? value.cues : Array.isArray(value) ? value : [];
  return list.filter(cue => cue && Number.isInteger(cue.i) && Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end >= cue.start)
    .map(cue => ({ i: cue.i, start: cue.start, end: cue.end })).sort((a, b) => a.start - b.start);
}

// ── The recent words of a line ──
const VOWEL = /[aeiou]/g;
// The forms of a word a story may use: plural and third person (-s, -es, -ies), past (-d, -ed, -ied), -ing (with a final e dropped, a doubled
// last consonant, ie -> ying) and the possessive. Lower case.
export function wordForms(word) {
  const base = String(word || '').toLowerCase().replace(/’/g, "'").trim();
  if (!base) return [];
  const forms = new Set([base, `${base}s`, `${base}es`, `${base}ed`, `${base}d`, `${base}ing`, `${base}'s`]);
  if (base.endsWith('e')) forms.add(`${base.slice(0, -1)}ing`);
  if (base.endsWith('ie')) forms.add(`${base.slice(0, -2)}ying`);
  if (/[^aeiou]y$/.test(base)) { forms.add(`${base.slice(0, -1)}ies`); forms.add(`${base.slice(0, -1)}ied`); }
  // stop -> stopped, stopping (a short word ending in consonant, vowel, consonant; not w, x or y)
  if (/^[a-z]*[^aeiou][aeiou][b-df-hj-np-tvz]$/.test(base) && base.length <= 5 && (base.match(VOWEL) || []).length === 1) {
    const last = base.slice(-1);
    forms.add(`${base}${last}ed`); forms.add(`${base}${last}ing`);
  }
  return [...forms];
}
const TOKEN = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
const tokensOf = text => [...String(text || '').matchAll(TOKEN)].map(match => ({ text: match[0], lower: match[0].toLowerCase().replace(/’/g, "'"), start: match.index, end: match.index + match[0].length }));
// Each word of `words` ([{ id, word }]) as its token lists: a phrase ("look up") matches its words in a row, the first one in any of its forms.
function matchers(words) {
  return (Array.isArray(words) ? words : []).filter(item => item && item.word).map(item => {
    const parts = String(item.word).toLowerCase().replace(/’/g, "'").split(/\s+/).filter(Boolean);
    return { id: item.id, first: new Set(wordForms(parts[0])), rest: parts.slice(1) };
  });
}
// The places of the recent words in a text: [{ start, end, id }], in order, never overlapping. Whole words only, case-insensitive.
export function findWords(text, words) {
  const tokens = tokensOf(text);
  const list = matchers(words);
  const found = [];
  for (let k = 0; k < tokens.length; k += 1) {
    for (const item of list) {
      if (!item.first.has(tokens[k].lower)) continue;
      const rest = item.rest.every((part, n) => tokens[k + 1 + n] && wordForms(part).includes(tokens[k + 1 + n].lower));
      if (!rest) continue;
      const last = tokens[k + item.rest.length];
      found.push({ start: tokens[k].start, end: last.end, id: item.id });
      k += item.rest.length;
      break;
    }
  }
  return found;
}
// The ids of the recent words a text uses.
export const wordsIn = (text, words) => new Set(findWords(text, words).map(place => place.id));
// The text cut into parts for drawing: [{ text, id }] with `id` null outside the recent words.
export function lineParts(text, words) {
  const value = String(text || '');
  const out = [];
  let at = 0;
  for (const place of findWords(value, words)) {
    if (place.start > at) out.push({ text: value.slice(at, place.start), id: null });
    out.push({ text: value.slice(place.start, place.end), id: place.id });
    at = place.end;
  }
  if (at < value.length || !out.length) out.push({ text: value.slice(at), id: null });
  return out;
}

// ── Times and the summary ──
// 0:42, 12:05, 1:02:09.
export function formatTime(seconds) {
  const value = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(value / 3600);
  const m = Math.floor((value % 3600) / 60);
  const s = String(value % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
// A guess of a track's length before its audio is known: 2.6 words a second (1.9 slow) and half a second between lines.
export function estimateSeconds(track, speed = 'normal') {
  const lines = track && Array.isArray(track.lines) ? track.lines : [];
  const words = lines.reduce((sum, line) => sum + (String((line && line.text) || '').match(TOKEN) || []).length, 0);
  return Math.round(words / (speed === 'slow' ? 1.9 : 2.6) + lines.length * 0.5);
}
// The length of each track: the known one (from its cues or its audio), else the guess.
export const trackSeconds = (track, known, speed) => (known > 0 ? known : estimateSeconds(track, speed));
// The summary line of a mix: the number of words, tracks and minutes (at least 1).
export function mixSummary(set, durations = {}, speed = 'normal') {
  const tracks = set && Array.isArray(set.tracks) ? set.tracks : [];
  const seconds = tracks.reduce((sum, track) => sum + trackSeconds(track, durations[track.id], speed), 0);
  return { words: set && Array.isArray(set.words) ? set.words.length : 0, tracks: tracks.length, minutes: tracks.length ? Math.max(1, Math.round(seconds / 60)) : 0 };
}

// ── A set from the server ──
const wordOf = (value, known) => {
  if (value && typeof value === 'object' && value.word) return { id: value.id, word: String(value.word), zh: String(value.zh || '') };
  const hit = known.find(item => item.id === value);
  return hit ? { id: hit.id, word: String(hit.word), zh: String(hit.zh || '') } : null;
};
// The set the page draws: { id, days, createdAt, words: [{ id, word, zh }], tracks: [{ id, kind, title, gist, lines: [{ speaker, text }], wordsUsed }],
// missing: [{ id, word }] }. `known`: the words of GET /words, for a set that names its words by id. Null for anything without tracks.
export function normalizeSet(raw, missing = null, known = []) {
  const set = raw && raw.set && typeof raw.set === 'object' ? raw.set : raw;
  if (!set || typeof set !== 'object' || !Array.isArray(set.tracks) || set.id === undefined || set.id === null) return null;
  const list = Array.isArray(known) ? known : [];
  const words = (Array.isArray(set.words) ? set.words : []).map(value => wordOf(value, list)).filter(Boolean);
  const all = [...words, ...list];
  const gone = Array.isArray(missing) ? missing : raw && Array.isArray(raw.missing) ? raw.missing : Array.isArray(set.missing) ? set.missing : [];
  const tracks = set.tracks.filter(track => track && track.id !== undefined && Array.isArray(track.lines)).map(track => ({
    id: track.id,
    kind: track.kind === 'dialogue' ? 'dialogue' : 'story',
    title: String(track.title || ''),
    gist: String(track.zh_gist || ''),
    grammar: String(track.grammar || ''),
    grammarZh: String(track.zh_grammar || ''),
    lines: track.lines.filter(line => line && line.text).map(line => ({ speaker: line.speaker === 'A' || line.speaker === 'B' ? line.speaker : '', text: String(line.text) })),
    wordsUsed: Array.isArray(track.words_used) ? track.words_used : [],
  }));
  return {
    id: set.id, days: set.days, createdAt: set.created_at || '', words, tracks,
    missing: gone.map(value => wordOf(value, all)).filter(Boolean),
  };
}
// The mix of today for a range among the saved ones (GET /sets): the newest of that range made on the same day (local time) as `now`.
export function pickRecentSet(sets, range, now = new Date()) {
  const day = date => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  const today = day(now);
  const list = (Array.isArray(sets) ? sets : []).filter(one => one && one.id !== undefined && String(one.days) === String(range) && one.created_at)
    .filter(one => { const at = new Date(one.created_at); return !Number.isNaN(at.getTime()) && day(at) === today; })
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  return list[0] || null;
}

// What the loading card says while the server writes a mix (usually one to three minutes): a dictionary key.
export function makingText(ms) {
  if (ms >= 35000) return 'Still writing: a mix can take a few minutes.';
  if (ms >= 12000) return 'Writing the stories and dialogues…';
  return 'Writing your listening…';
}
