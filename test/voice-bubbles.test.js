// The choice bubbles of a held microphone (scripts/h5-shell/voice-bubbles.mjs; "The choice bubbles of the microphone" in
// docs/design/page-terminal-and-bottom-bar.md): which bubbles there are, where they go for a microphone at each corner of a 320 and a 390 wide phone and of a
// computer window, the pick with its hysteresis, the cancel distance, what the end of a press does, and the listening line. The real page is
// scripts/test-h5-voice-bubbles-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'voice-bubbles.mjs')).href);
const WITH = { translate: true, review: false };
const WITHOUT = { translate: false, review: false };
// The four pills as a phone draws them (36px high) and the listening line.
const SIZES = [{ width: 128, height: 36 }, { width: 178, height: 36 }, { width: 132, height: 36 }, { width: 182, height: 36 }];
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test('four bubbles with a translator, two without, none while the settings are not known', async () => {
  const { bubbleList, plainOutcome, OUTCOMES } = await load();
  assert.deepEqual(bubbleList(WITH).map(b => `${b.id}=${b.label}`), [
    'translate-send=Translate · Send', 'translate-box=Translate · To input box', 'spoken-send=As spoken · Send', 'spoken-box=As spoken · To input box',
  ]);
  assert.deepEqual(bubbleList(WITH).map(b => b.id), [...OUTCOMES]);
  assert.deepEqual(bubbleList({ translate: true, review: true }).map(b => b.id), [...OUTCOMES], '"Review before sending" changes no bubble');
  assert.deepEqual(bubbleList(WITHOUT).map(b => `${b.id}=${b.label}`), ['spoken-send=Send', 'spoken-box=To input box']);
  assert.deepEqual(bubbleList(null), []);
  assert.equal(plainOutcome(WITH), 'translate-send');
  assert.equal(plainOutcome({ translate: true, review: true }), 'translate-send', 'letting go in place sends, whatever "Review before sending" says');
  assert.equal(plainOutcome(WITHOUT), 'spoken-send');
  assert.equal(plainOutcome(null), 'default', 'not known: the Translate action as it is set up');
});

test('the bubbles are inside the screen, off the microphone and off each other for a microphone at every corner and width', async () => {
  const { bubbleLayout, VOICE } = await load();
  for (const [width, height] of [[320, 568], [390, 844], [1280, 720]]) {
    const screen = { left: 0, top: 0, right: width, bottom: height };
    const corners = {
      'bottom right': { left: width - 52, top: height - 52, right: width - 8, bottom: height - 8 },
      'bottom left': { left: 8, top: height - 52, right: 52, bottom: height - 8 },
      'top right': { left: width - 52, top: 8, right: width - 8, bottom: 52 },
      'top left': { left: 8, top: 8, right: 52, bottom: 52 },
      'bottom middle': { left: width / 2 - 22, top: height - 52, right: width / 2 + 22, bottom: height - 8 },
    };
    for (const [name, mic] of Object.entries(corners)) {
      const label = `${width} wide, ${name}`;
      const layout = bubbleLayout({ mic, screen, sizes: SIZES, status: 24 });
      assert.equal(layout.side, name.endsWith('left') ? 'left' : 'right', `${label}: the side`);
      assert.equal(layout.up, name.startsWith('bottom'), `${label}: above a low microphone, under a high one`);
      assert.equal(layout.rects.length, 4);
      layout.rects.forEach((rect, index) => {
        assert.ok(rect.left >= VOICE.EDGE && rect.right <= width - VOICE.EDGE && rect.top >= VOICE.EDGE && rect.bottom <= height - VOICE.EDGE, `${label}: bubble ${index} is inside the screen`);
        assert.equal(rect.right - rect.left, SIZES[index].width, `${label}: bubble ${index} keeps its width`);
        assert.ok(!overlap(rect, mic), `${label}: bubble ${index} is not under the finger`);
        if (index) assert.ok(!overlap(rect, layout.rects[index - 1]), `${label}: bubble ${index} does not cover the one before`);
      });
      // The first is the nearest: RISE from the microphone, then one GAP apart.
      const first = layout.rects[0];
      assert.equal(layout.up ? mic.top - first.bottom : first.top - mic.bottom, VOICE.RISE, `${label}: the first bubble`);
      assert.equal(layout.up ? first.top - layout.rects[1].bottom : layout.rects[1].top - first.bottom, VOICE.GAP, `${label}: the gap`);
      // The listening line is beyond the last bubble, inside the screen.
      const last = layout.rects[3];
      assert.equal(layout.up ? last.top - (layout.status.top + 24) : layout.status.top - last.bottom, VOICE.GAP, `${label}: the listening line`);
      assert.ok(layout.status.top >= VOICE.EDGE && layout.status.top + 24 <= height - VOICE.EDGE, `${label}: the listening line is inside`);
      assert.ok(layout.status.room >= Math.min(VOICE.STATUS_ROOM, width - 2 * VOICE.EDGE) - 0.5 && layout.status.room <= width - 2 * VOICE.EDGE, `${label}: the listening line's room ${layout.status.room}`);
    }
  }
});

test('the fan leans away from the microphone: to the left on the right side, mirrored on the left', async () => {
  const { bubbleLayout, VOICE } = await load();
  const screen = { left: 0, top: 0, right: 1280, bottom: 720 };
  const right = bubbleLayout({ mic: { left: 900, top: 600, right: 944, bottom: 644 }, screen, sizes: SIZES });
  assert.deepEqual(right.rects.map(rect => rect.right), [944, 944 - 8, 944 - 18, 944 - 30]);
  assert.equal(right.status, null, 'no listening line asked for');
  const left = bubbleLayout({ mic: { left: 300, top: 600, right: 344, bottom: 644 }, screen, sizes: SIZES });
  assert.deepEqual(left.rects.map(rect => rect.left), [300, 300 + 8, 300 + 18, 300 + 30]);
  // Two bubbles (no translator) and none.
  assert.equal(bubbleLayout({ mic: { left: 900, top: 600, right: 944, bottom: 644 }, screen, sizes: SIZES.slice(0, 2) }).rects.length, 2);
  assert.deepEqual(bubbleLayout({ mic: { left: 900, top: 600, right: 944, bottom: 644 }, screen, sizes: [], status: 24 }).status.top, 600 - VOICE.RISE - 24, 'the listening line alone');
});

test('the "Slide away" label is beside the first bubble: on the side the fan leans to, else the other, else beside the microphone, else not there', async () => {
  const { bubbleLayout, VOICE } = await load();
  const away = { width: 150, height: 36 };
  const wide = { left: 0, top: 0, right: 1280, bottom: 720 };
  const right = bubbleLayout({ mic: { left: 900, top: 600, right: 944, bottom: 644 }, screen: wide, sizes: SIZES, away });
  assert.deepEqual(right.away, { left: right.rects[0].left - VOICE.GAP - 150, top: right.rects[0].top, right: right.rects[0].left - VOICE.GAP, bottom: right.rects[0].bottom });
  const left = bubbleLayout({ mic: { left: 300, top: 600, right: 344, bottom: 644 }, screen: wide, sizes: SIZES, away });
  assert.equal(left.away.left, left.rects[0].right + VOICE.GAP, 'mirrored');
  // A phone, the microphone at the right end of the row: room on the left.
  const phone = { left: 0, top: 0, right: 390, bottom: 844 };
  const end = bubbleLayout({ mic: { left: 338, top: 780, right: 382, bottom: 824 }, screen: phone, sizes: SIZES, away });
  assert.equal(end.away.right, end.rects[0].left - VOICE.GAP);
  assert.ok(end.away.left >= VOICE.EDGE);
  // The microphone in the middle of the bar: no room in the first bubble's row, so beside the microphone.
  const middle = bubbleLayout({ mic: { left: 222, top: 780, right: 266, bottom: 824 }, screen: phone, sizes: SIZES, away });
  assert.deepEqual(middle.away, { left: 222 - VOICE.GAP - 150, top: 784, right: 222 - VOICE.GAP, bottom: 820 });
  // 320 wide, in the middle: no room anywhere.
  assert.equal(bubbleLayout({ mic: { left: 160, top: 500, right: 204, bottom: 544 }, screen: { left: 0, top: 0, right: 320, bottom: 568 }, sizes: SIZES, away }).away, null);
  assert.equal(bubbleLayout({ mic: { left: 900, top: 600, right: 944, bottom: 644 }, screen: wide, sizes: SIZES }).away, null, 'not asked for');
});

test('a draft of several lines is kept clear, up to a limit', async () => {
  const { bubbleLayout, VOICE } = await load();
  const screen = { left: 0, top: 0, right: 1280, bottom: 720 };
  const mic = { left: 1240, top: 600, right: 1264, bottom: 616 };
  const sizes = SIZES.map(size => ({ ...size, height: 28 }));
  assert.equal(bubbleLayout({ mic, screen, sizes, clear: { left: 24, top: 568, right: 1270, bottom: 616 } }).rects[0].bottom, 568 - VOICE.RISE, 'three rows of draft');
  assert.equal(bubbleLayout({ mic, screen, sizes, clear: { left: 24, top: 300, right: 1270, bottom: 616 } }).rects[0].bottom, 600 - VOICE.CLEAR_MAX - VOICE.RISE, 'a tall draft: never out of reach');
  assert.equal(bubbleLayout({ mic, screen, sizes, clear: { left: 24, top: 600, right: 1270, bottom: 616 } }).rects[0].bottom, 600 - VOICE.RISE);
});

test('the pick: on a bubble or near it, kept between two, the microphone in place, cancel past a clear distance', async () => {
  const { pickNext, VOICE } = await load();
  const mic = { left: 300, top: 500, right: 344, bottom: 544 };
  const rects = [
    { id: 'translate-send', left: 216, top: 452, right: 344, bottom: 488 },
    { id: 'translate-box', left: 152, top: 408, right: 330, bottom: 444 },
  ];
  const at = (x, y, current = 'mic', list = rects) => pickNext({ x, y }, mic, list, current);
  assert.equal(at(322, 522), 'mic', 'in place');
  assert.equal(at(322, 501), 'mic', 'on the microphone it wins, however near a bubble is');
  assert.equal(at(322, 495), 'translate-send', 'just off it, toward the first bubble');
  assert.equal(at(280, 470), 'translate-send');
  assert.equal(at(240, 426), 'translate-box');
  // Between the two (the gap is 444 to 452): the one it was on stays.
  assert.equal(at(300, 448, 'translate-send'), 'translate-send');
  assert.equal(at(300, 448, 'translate-box'), 'translate-box');
  assert.equal(at(300, 447, 'mic'), 'translate-box', 'from neither: the nearer');
  assert.equal(at(300, 449, 'mic'), 'translate-send');
  // Another takes over only when it is SWITCH nearer.
  assert.equal(at(300, 446, 'translate-send'), 'translate-send', '6px against 2px: not yet');
  assert.equal(at(300, 444, 'translate-send'), 'translate-box', 'on the other one');
  // Near a bubble: within PICK, and the chosen one up to KEEP.
  assert.equal(at(216 - VOICE.PICK, 470), 'translate-send');
  assert.equal(at(216 - VOICE.PICK - 1, 470), 'mic', 'past PICK and not far yet: the plain outcome');
  assert.equal(at(216 - VOICE.KEEP, 470, 'translate-send'), 'translate-send', 'kept');
  assert.equal(at(216 - VOICE.KEEP - 1, 470, 'translate-send'), 'mic');
  // Cancel: farther than CANCEL from the microphone and from every bubble, back only within BACK.
  assert.equal(at(344 + VOICE.CANCEL, 522), 'mic');
  assert.equal(at(344 + VOICE.CANCEL + 1, 522), 'cancel');
  assert.equal(at(344 + VOICE.BACK + 1, 522, 'cancel'), 'cancel', 'no flicker at the edge');
  assert.equal(at(344 + VOICE.BACK, 522, 'cancel'), 'mic');
  assert.equal(at(152 - VOICE.CANCEL - 1, 426), 'cancel', 'beyond a bubble too');
  assert.equal(at(152 - VOICE.CANCEL, 426), 'mic');
  assert.equal(at(100, 100), 'cancel');
  // On the "Slide away" label it is cancel at once, however near a bubble is.
  const label = { left: 58, top: 452, right: 208, bottom: 488 };
  assert.equal(pickNext({ x: 200, y: 470 }, mic, rects, 'mic', label), 'cancel');
  assert.equal(pickNext({ x: 200, y: 470 }, mic, rects, 'mic'), 'translate-send', 'without the label that point is the bubble');
  assert.equal(pickNext({ x: 212, y: 470 }, mic, rects, 'mic', label), 'translate-send', 'just off the label');
  // No bubbles drawn (the first moments of a press): only the microphone counts.
  assert.equal(at(280, 470, 'mic', []), 'mic');
  assert.equal(at(280, 400, 'mic', []), 'cancel');
});

test('the end of a press: each bubble, in place, a short press, cancel', async () => {
  const { releaseAction, OUTCOMES, VOICE } = await load();
  for (const id of OUTCOMES) assert.deepEqual(releaseAction({ pick: id, heldMs: 2000, translation: WITH }), { kind: 'outcome', outcome: id });
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: 2000, translation: WITH }), { kind: 'outcome', outcome: 'translate-send' }, 'in place: translate and send');
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: 2000, translation: WITHOUT }), { kind: 'outcome', outcome: 'spoken-send' });
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: 2000, translation: null }), { kind: 'outcome', outcome: 'default' });
  assert.deepEqual(releaseAction({ pick: 'cancel', heldMs: 2000, heard: true, translation: WITH }), { kind: 'stop' }, 'slid away: nothing is sent, the text stays');
  // A touch screen: a tap is not a recording, unless something was heard already.
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: VOICE.HOLD_MS - 1, translation: WITH }), { kind: 'cancel' });
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: VOICE.HOLD_MS - 1, heard: true, translation: WITH }), { kind: 'outcome', outcome: 'translate-send' });
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: VOICE.HOLD_MS, translation: WITH }), { kind: 'outcome', outcome: 'translate-send' });
  // A pointer: a click starts a hands-free recording; a hold is a hold.
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: 120, tap: true, translation: WITH }), { kind: 'tap' });
  assert.deepEqual(releaseAction({ pick: 'mic', heldMs: VOICE.HOLD_MS, tap: true, translation: WITH }), { kind: 'outcome', outcome: 'translate-send' });
  assert.deepEqual(releaseAction({ pick: 'cancel', heldMs: 120, tap: true, translation: WITH }), { kind: 'stop' });
  assert.deepEqual(releaseAction({ pick: 'spoken-box', heldMs: 200, tap: true, translation: WITH }), { kind: 'outcome', outcome: 'spoken-box' });
});

test('the listening line says what letting go does', async () => {
  const { statusText } = await load();
  const hold = { phase: 'hold', live: true, translation: WITH, clock: '0:07' };
  assert.deepEqual(statusText({ ...hold, live: false }), ['Starting…']);
  assert.deepEqual(statusText(hold), ['Listening {1} · release to translate and send', '0:07']);
  assert.deepEqual(statusText({ ...hold, translation: WITHOUT }), ['Listening {1} · release to send', '0:07']);
  assert.deepEqual(statusText({ ...hold, translation: null }), ['Listening {1} · release to send', '0:07']);
  assert.deepEqual(statusText({ ...hold, pick: 'translate-send' }), ['Release: translate and send']);
  assert.deepEqual(statusText({ ...hold, pick: 'translate-box' }), ['Release: translate, into the box']);
  assert.deepEqual(statusText({ ...hold, pick: 'spoken-send' }), ['Release: as spoken, send']);
  assert.deepEqual(statusText({ ...hold, pick: 'spoken-box', live: false }), ['Release: as spoken, into the box'], 'also before the microphone is live');
  assert.deepEqual(statusText({ ...hold, translation: WITHOUT, pick: 'spoken-send' }), ['Release: send']);
  assert.deepEqual(statusText({ ...hold, translation: WITHOUT, pick: 'spoken-box' }), ['Release: into the box']);
  assert.deepEqual(statusText({ ...hold, pick: 'cancel' }), ['Release: nothing is sent, the text stays']);
  assert.deepEqual(statusText({ ...hold, phase: 'tap' }), ['Listening {1} · click the microphone to translate and send', '0:07']);
  assert.deepEqual(statusText({ ...hold, phase: 'tap', translation: WITHOUT }), ['Listening {1} · click the microphone to send', '0:07']);
  assert.deepEqual(statusText({ ...hold, phase: 'tap', live: false }), ['Starting…']);
});
