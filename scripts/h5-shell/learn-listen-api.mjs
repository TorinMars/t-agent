// The server calls of Listen ("Listen" in docs/design/learn-english-page.md; the routes are in docs/design/learn-english-listen.md). Every path and
// answer shape the page relies on is here, so a change on the server is one change on the page. `request(method, url, body)` is the page's `api`
// (common.jsx: the page login, JSON, `{ error }` with the status as error.status); a company computer's server asks its home itself, like the other
// learn routes. Pure apart from `request`, so test/h5-learn-listen.test.js runs it with a fake.
export const LISTEN_BASE = '/api/learn/listen';
const enc = value => encodeURIComponent(String(value));

export function createListenApi(request) {
  return {
    // { words: [{ id, word, zh, wrong }], days, ready: { voice, model } }
    words: (days, max) => request('GET', `${LISTEN_BASE}/words?days=${enc(days)}&max=${enc(max)}`),
    // { set, missing }; `fresh` asks for a new mix even when one of today exists.
    make: ({ days, max, speed, fresh = false }) => request('POST', `${LISTEN_BASE}/make`, { days, max, speed, ...(fresh ? { fresh: true } : {}) }),
    // The saved mixes, newest first: a list, or { sets: [...] }.
    sets: () => request('GET', `${LISTEN_BASE}/sets`).then(value => (Array.isArray(value) ? value : value && Array.isArray(value.sets) ? value.sets : [])),
    // One mix: { set, missing } or the set itself.
    set: id => request('GET', `${LISTEN_BASE}/sets/${enc(id)}`),
    // { duration, cues: [{ i, start, end }] } (seconds) of a track at a speed.
    cues: (set, track, speed) => request('GET', `${LISTEN_BASE}/cues?set=${enc(set)}&track=${enc(track)}&speed=${enc(speed)}`),
  };
}
// The WAV of a track (Range supported): the src of the page's audio element.
export const audioUrl = (set, track, speed) => `${LISTEN_BASE}/audio?set=${enc(set)}&track=${enc(track)}&speed=${enc(speed === 'slow' ? 'slow' : 'normal')}`;

// What a failure means for the page: 'voice' (409: the Bailian key is missing or wrong), 'model' (503: no chat / translation model), 'busy' (429),
// 'older' (404: an engine without Listen), else 'other' with the server's message.
export function listenError(failure) {
  const status = failure && failure.status;
  const message = (failure && failure.message) || '';
  if (status === 409) return { kind: 'voice', status, message };
  if (status === 503) return { kind: 'model', status, message };
  if (status === 429) return { kind: 'busy', status, message };
  if (status === 404) return { kind: 'older', status, message };
  return { kind: 'other', status: status || 0, message };
}
// The state the words answer names before anything is made: the voice first (nothing can be read without it), then the model.
export function readyProblem(words) {
  const ready = words && words.ready;
  if (ready && ready.voice === false) return { kind: 'voice', status: 409, message: '' };
  if (ready && ready.model === false) return { kind: 'model', status: 503, message: '' };
  return null;
}
