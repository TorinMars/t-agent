// The choice bubbles of a held microphone ("The choice bubbles of the microphone" in docs/design/page-terminal-and-bottom-bar.md): which bubbles there are, where
// they go around the microphone, which one the pointer is on, and what the end of a press does. Pure: no React, no DOM (test/voice-bubbles.test.js). The press
// itself is voice-hold.mjs, the drawing VoiceBubbles.jsx, the recording public/js/voice-input.js.
//
// An outcome is '<translate|spoken>-<send|box>': translated or as spoken, sent or left in the input box. Rectangles are { left, top, right, bottom } in page px.

export const VOICE = Object.freeze({
  HOLD_MS: 350, // a press on the microphone shorter than this is a tap: with a pointer it starts a hands-free recording, on a touch screen it records nothing
  STILL: 8, // a pointer that has moved no farther than this from where it went down is on the microphone
  SHOW_MS: 150, // the bubbles come when the press has lasted this long, so a tap does not flash them
  PICK: 20, // a bubble is chosen while the pointer is on it or this near (px)
  KEEP: 28, // the chosen bubble stays chosen up to this far
  SWITCH: 6, // and another bubble takes over only when it is this much nearer
  CANCEL: 44, // farther than this from the microphone and from every bubble: a release cancels
  BACK: 36, // back from cancel: nearer than this
  GAP: 8, // between two bubbles
  RISE: 12, // between the microphone and the first bubble
  LEANS: Object.freeze([0, 8, 18, 30]), // how far each bubble's edge is to the side of the microphone's: a short fan that follows the thumb (the owner's prototype pr-obu4jjqt7n, version 6)
  LEAN_MORE: 12, // and the listening line beyond the last one
  EDGE: 8, // kept free at the screen's edges
  CLEAR_MAX: 64, // a tall draft is kept clear of the bubbles up to this far above the microphone
  STATUS_ROOM: 320, // the listening line has at least this much width (less only on a narrower screen): its longest sentence fits
});

export const OUTCOMES = Object.freeze(['spoken-send', 'spoken-box', 'translate-send', 'translate-box']); // the first is what a plain release does
const LABELS = { 'translate-send': 'Translate · Send', 'translate-box': 'Translate · To input box', 'spoken-send': 'As spoken · Send', 'spoken-box': 'As spoken · To input box' };
const PLAIN_LABELS = { 'spoken-send': 'Send', 'spoken-box': 'To input box' };

// What a release on the microphone itself does ("When you release the mic", `translation.release`); unknown or not told: send as spoken.
export const releaseOf = translation => (translation && translation.release) || 'spoken-send';
// The microphone's name, which says what letting go (or the next click) does. `clicking`: a hands-free recording that a click ends.
export function micTitle(release, pointer, clicking) {
  const plain = (release || 'spoken-send') === 'spoken-send';
  if (!pointer) return plain ? 'Voice input: hold to speak, release to send' : 'Voice input: hold to speak';
  if (!clicking) return 'Voice input: click or hold to speak';
  return plain ? 'Voice input: click to send' : 'Voice input: click to finish';
}

// The bubbles, the one nearest to the microphone first: every outcome but the one the microphone itself does. `translation`: what input-block.mjs
// `voiceTranslation` made of the Translation settings. Without a translator only the spoken pair; while the settings are not known (null: still asked,
// or the read failed) none.
export function bubbleList(translation) {
  if (!translation) return [];
  const ids = (translation.translate ? OUTCOMES : OUTCOMES.slice(0, 2)).filter(id => id !== releaseOf(translation));
  return ids.map(id => ({ id, label: (translation.translate ? LABELS : PLAIN_LABELS)[id] }));
}

export const AWAY_LABEL = 'Slide away: not sent';

// What letting go on the microphone itself does, and a click that ends a hands-free recording: voice-hold.mjs makes it the chosen outcome.
export const PLAIN_OUTCOME = 'plain';

const inside = (value, low, high) => Math.max(low, Math.min(Math.max(low, high), value));

// Where the bubbles go. `mic` and `screen` are rectangles, `sizes` [{ width, height }] in the order of `bubbleList`, `status` the height of the listening line
// drawn with them (0: none), `away` the size of the "Slide away" label (null: none). A column that starts RISE above the microphone and leans away from it (LEANS): toward the left for a microphone in the
// right half of the screen (`side` 'right': the right edges step left, so a right thumb hides none), mirrored in the left half; under the microphone when
// there is no room above (`up` false); always inside the screen. `clear`: a rectangle
// the bubbles keep off when they can (the input line with its draft: they start beyond its edge, at most CLEAR_MAX from the microphone). -> { side, up, rects: [{ left, top, right, bottom }], status: { top, edge, room } | null, away }:
// the listening line beyond the last bubble, its right edge at `edge` for side 'right' (its left edge for 'left'), with `room` px of width; `away`, the
// label's rectangle: beside the first bubble on the side the fan leans to, on its other side when there is no room, then beside the microphone, null when it
// fits nowhere.
export function bubbleLayout({ mic, screen, sizes, status = 0, clear = null, away = null }) {
  const side = (mic.left + mic.right) / 2 >= (screen.left + screen.right) / 2 ? 'right' : 'left';
  const heights = sizes.map(size => size.height);
  const total = heights.reduce((sum, height) => sum + height, 0) + VOICE.GAP * Math.max(0, sizes.length - 1) + (status ? status + (sizes.length ? VOICE.GAP : 0) : 0);
  const above = clear ? Math.max(Math.min(mic.top, clear.top), mic.top - VOICE.CLEAR_MAX) : mic.top;
  const below = clear ? Math.min(Math.max(mic.bottom, clear.bottom), mic.bottom + VOICE.CLEAR_MAX) : mic.bottom;
  const up = above - VOICE.RISE - total >= screen.top + VOICE.EDGE || below + VOICE.RISE + total > screen.bottom - VOICE.EDGE;
  const low = screen.left + VOICE.EDGE;
  const high = screen.right - VOICE.EDGE;
  let at = up ? above - VOICE.RISE : below + VOICE.RISE;
  // Too tall for the room on that side: it starts where its far end touches the screen's edge.
  if (up) at = Math.max(at, screen.top + VOICE.EDGE + total); else at = Math.min(at, screen.bottom - VOICE.EDGE - total);
  const leanOf = index => (index < VOICE.LEANS.length ? VOICE.LEANS[index] : VOICE.LEANS[VOICE.LEANS.length - 1] + VOICE.LEAN_MORE * (index - VOICE.LEANS.length + 1));
  const edgeOf = index => (side === 'right' ? mic.right - leanOf(index) : mic.left + leanOf(index));
  const rects = sizes.map((size, index) => {
    const left = inside(side === 'right' ? edgeOf(index) - size.width : edgeOf(index), low, high - size.width);
    const top = up ? at - size.height : at;
    at = up ? top - VOICE.GAP : top + size.height + VOICE.GAP;
    return { left, top, right: left + size.width, bottom: top + size.height };
  });
  // The "Slide away" label: beside the first bubble, in its row.
  let label = null;
  if (away && rects.length) {
    const first = rects[0];
    const top = first.top + (first.bottom - first.top - away.height) / 2;
    const before = first.left - VOICE.GAP - away.width; // left of it
    const after = first.right + VOICE.GAP; // right of it
    const fits = left => left >= low && left + away.width <= high;
    const left = [side === 'right' ? before : after, side === 'right' ? after : before].find(fits);
    if (left !== undefined) label = { left, top, right: left + away.width, bottom: top + away.height };
    else {
      // No room in the first bubble's row: beside the microphone itself, on the side the fan leans to.
      const beside = side === 'right' ? mic.left - VOICE.GAP - away.width : mic.right + VOICE.GAP;
      const row = mic.top + (mic.bottom - mic.top - away.height) / 2;
      if (fits(beside)) label = { left: beside, top: row, right: beside + away.width, bottom: row + away.height };
    }
  }
  if (!status) return { side, up, rects, status: null, away: label };
  // The line keeps at least STATUS_ROOM of width: its edge does not lean farther than that allows.
  const least = Math.min(VOICE.STATUS_ROOM, high - low);
  const edge = side === 'right' ? inside(edgeOf(sizes.length), low + least, high) : inside(edgeOf(sizes.length), low, high - least);
  return { side, up, rects, status: { top: up ? at - status : at, edge, room: side === 'right' ? edge - low : high - edge }, away: label };
}

const distance = (point, rect) => Math.hypot(Math.max(rect.left - point.x, 0, point.x - rect.right), Math.max(rect.top - point.y, 0, point.y - rect.bottom));

// Where the pointer of the held microphone is: a bubble's id, 'mic' (a release does the plain outcome) or 'cancel'. `rects`: the drawn bubbles with their
// `id`, [] while none is shown; `current`: what it was on before. The nearest bubble within PICK wins, but the one it is on is kept up to KEEP and until
// another is SWITCH nearer, so a finger between two does not flicker (the handle's fan does the same: fan-model.mjs `hoverNext`). On the microphone itself
// the microphone wins. Past CANCEL from the microphone and from every bubble it is 'cancel', and it stays so until it is back within BACK; on the
// "Slide away" label (`away`, its rectangle as drawn) it is 'cancel' at once.
export function pickNext(point, mic, rects = [], current = 'mic', away = null) {
  const onMic = distance(point, mic);
  let nearest = null;
  for (const rect of rects) {
    const away = distance(point, rect);
    if (!nearest || away < nearest.away) nearest = { id: rect.id, away };
  }
  if (away && onMic > 0 && distance(point, away) === 0 && !(nearest && nearest.away === 0)) return 'cancel';
  if (onMic > 0 || (nearest && nearest.away === 0)) {
    const held = rects.find(rect => rect.id === current);
    if (held) {
      const away = distance(point, held);
      if (away <= VOICE.KEEP && (nearest.id === current || nearest.away + VOICE.SWITCH >= away)) return current;
    }
    if (nearest && nearest.away <= VOICE.PICK) return nearest.id;
  }
  const far = Math.min(onMic, nearest ? nearest.away : Infinity);
  return far > (current === 'cancel' ? VOICE.BACK : VOICE.CANCEL) ? 'cancel' : 'mic';
}

// What the end of a press does. `pick`: where the pointer was let go (`pickNext`); `heldMs`: how long it was down; `heard`: something was recognised;
// `tap`: a short press starts a hands-free recording here (a pointer; on a touch screen it is not a recording).
// -> { kind: 'outcome', outcome } | { kind: 'stop' } (slid away: nothing is sent, the text stays) | { kind: 'cancel' } (not a recording: thrown away) |
// { kind: 'tap' } (it goes on, hands-free).
export function releaseAction({ pick, heldMs, heard = false, tap = false }) {
  if (pick === 'cancel') return { kind: 'stop' };
  if (pick !== 'mic') return { kind: 'outcome', outcome: pick };
  if (heldMs < VOICE.HOLD_MS) {
    if (tap) return { kind: 'tap' };
    if (!heard) return { kind: 'cancel' };
  }
  return { kind: 'outcome', outcome: PLAIN_OUTCOME };
}

// What the listening line says while a release (or a click) on the microphone is what would happen: [held, hands-free].
const MIC_WORDS = {
  'spoken-send': ['Listening {1} · release to send', 'Listening {1} · click the microphone to send'],
  'translate-send': ['Listening {1} · release to translate and send', 'Listening {1} · click the microphone to translate and send'],
  'spoken-box': ['Listening {1} · release for the input box', 'Listening {1} · click the microphone for the input box'],
  'translate-box': ['Listening {1} · release to translate into the box', 'Listening {1} · click the microphone to translate into the box'],
};
// The listening line: what a release (or, hands-free, a click) does now. -> [text, value?]: an English sentence of the dictionaries and what fills its {1}.
// `phase` 'hold' or 'tap', `live`: the microphone records, `pick` as above, `clock`: the recording's time as text.
const RELEASE = {
  'translate-send': 'Release: translate and send', 'translate-box': 'Release: translate, into the box',
  'spoken-send': 'Release: as spoken, send', 'spoken-box': 'Release: as spoken, into the box',
};
const PLAIN_RELEASE = { 'spoken-send': 'Release: send', 'spoken-box': 'Release: into the box' };
export function statusText({ phase, live, pick = 'mic', translation = null, clock = '0:00' }) {
  if (pick === 'cancel') return ['Release: nothing is sent, the text stays'];
  const translate = Boolean(translation && translation.translate);
  if (phase === 'hold' && pick !== 'mic') return [(translate ? RELEASE : PLAIN_RELEASE)[pick] || RELEASE[pick]];
  if (!live) return ['Starting…'];
  const words = MIC_WORDS[releaseOf(translation)];
  return [phase === 'hold' ? words[0] : words[1], clock];
}
