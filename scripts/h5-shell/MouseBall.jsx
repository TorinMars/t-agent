// The mouse ball of the terminal and the mouse handle ("Mouse ball" and "The mouse handle" in docs/design/page-terminal-mouse-ball.md), for a finger
// and a mouse alike (a mouse drags with the left button held; the lift is the mouseup; Escape cancels). A chunk of its own (screen-mouse-ball.jsx),
// drawn by App.jsx through lazy-screens.jsx in both input modes. The handle is a disc of its own, anywhere in the terminal (by default at the right edge), in the look
// of the Android app's former floating ball in its Wheel form (a slate disc, a light ring, a scroll wheel in the middle).
// Its first 10px of travel decide what a drag on it is (`handleAxis`):
// - Up or down: it turns like a wheel, as that ball's Wheel form did, and the disc stays in place. The terminal scrolls by 3 times the finger's travel
//   like a mouse wheel, finger down toward later (newer) lines, finger up toward older ones, with a detent tick every 20px of scroll and, from a fast
//   lift, a fling that slows down by itself. It glides: the finger and the fling move a target, the shown position eases toward it every frame (the normal
//   buffer with `term.scrollLines` and a sub-line offset of xterm's rows, the alternate buffer (Claude Code, vim, tmux) with wheel events on xterm's
//   screen, which xterm forwards to the program). A new touch on the handle stops it.
// - Sideways, to either side: the ball comes out. Under 40px of travel the handle stretches toward the finger like a bubble (a tail and a head that
//   grows into the 52px ball); lifted then, it glides back and nothing happens. Past 40px it lets go: the ball under the finger.
// - Held still for 500 ms: the fan opens (HandleFan.jsx, fan-model.mjs; "The long-press fan" in docs/design/page-terminal-mouse-ball.md): every action of the
//   page as round buttons around the handle and a column of the handle's own buttons on the other edge. The finger stays down and slides to a button; the lift on
//   a button runs it, the lift anywhere else cancels; Scroll, Mouse and Move are chosen by staying on them 300 ms and the same touch carries on as that tool.
//   With the option "Long press shows all actions" off (handle-options.mjs) the hold picks the handle up to move it instead (1.1 times larger, a primary
//   ring on its rim); the lift leaves it where the finger left it, kept inside the visible terminal; its place is kept per device as fractions of that area.
// - The ball (the Android floating ball's disc at 52px: slate, a light ring, empty in the middle; the notice blue with the button down): the cursor (a
//   mouse pointer arrow, its tip the mouse position, mirrored near the right and bottom edges so it is never cut off) shows 46px left of and above it, with a
//   dashed line between them; near the right and bottom edges that offset fades out (mouse-ball-model.mjs).
// - Keep still for 600 ms: a ring fills around the ball, then the left button goes down at the cursor (a haptic tick, the cursor turns blue).
//   Who gets the button is decided then and kept until the lift (`buttonMode`):
//   - page (no mouse reporting): moving selects from the press point to the cursor with xterm's own selection; near the top or bottom edge the
//     terminal scrolls and the selection stays anchored to its buffer cell. Lift: the selection is copied through the copy path of the double
//     tap (h5.js `mouseBallTarget().copy`, inside the pointerup, so the user activation is there; the same notice and refusal bar).
//   - program (unless this device's switch is off (it is on by default), More > "Mouse ball sends the mouse to programs", and the program turned mouse reporting on:
//     Claude Code in fullscreen, vim, tmux): real mouse events at the cursor go to xterm's screen, which reports them to the program in its own
//     encoding, in the order a real mouse makes them: hover moves with no button while the ball is out (mode 1003 only), the terminal's focus
//     (`ESC[I` when the program asked for focus reports), the press, the motion with the button held, wheel steps near the top or bottom edge,
//     the release at the lift. The program selects and copies by itself; the lift marks a gesture for terminal-clipboard.js, so its OSC 52 copy
//     that follows shows "Copied N characters" instead of the request bar.
//   Without a press nothing happens. A cancelled touch ends everything without a copy (a program still gets the release).
// - While the study bubble is open (the fan's Study button; study-session.mjs, StudyBubble.jsx, "The wheel and the ball" in docs/design/study-spelling.md) the
//   wheel is the bubble's: a vertical drag on the handle spins it (down skips the word, up goes back to the previous one) instead of scrolling the terminal, and a
//   tap on the handle is the hint. The long-press fan and the ball still work; closing the bubble gives the scroll back.
// - Lift (or cancel): the ball glides back into the handle (220 ms; at once with reduced motion). While it is out the handle says what is out in
//   `data-mouse` (stretch, ball, glide).
// The handle keeps the pointer capture of the finger, so the terminal under the ball never scrolls, pans, long-presses or double-tap-selects while it
// is used; this chunk follows that pointer on the document. The moving parts are set on the elements directly (a frame per finger move, no React
// render). The first time it can be used on a device a hint near the handle says how (`HINT_KEY`, 4 s, once).
// Inside the Android app the handle shows as in a browser on a phone; the app's own floating ball is a separate thing and the two know nothing of
// each other ("The page's own mouse ball" in docs/design/android-floating-ball.md; the bridge of v2.231 to v2.238 was removed on 2026-12-10).
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { keyTick } from './Osk.jsx';
import { localGet, localSet } from './local-keys.mjs';
import {
  BALL_SIZE, DWELL_IDLE, GLIDE_MS, HANDLE, HANDLE_LOOK, HOLD_MS, POINTER, SMOOTH, STALE_MS, addSample, ballFor, barAnchor, buttonMode, cellFromPoint, clampCentre,
  cursorFor, detentStep, dwellProgress, dwellStep, easeStep, fingerSpeed, flingStart, flingStep, gestureArea, glideTarget, handleAxis, handleCentre, heldStill, intersect,
  joinSelection, parsePlace, placeFor, pointerFlip, programReports, scrollSpeed, scrollStep, selectionRange, serializePlace, slideSide, stretchProgress, stretchShape,
  renderShift, ribLayout, settleTurn, splitShown, turnAfter, wheelContent,
} from './mouse-ball-model.mjs';
import { DURATION, EASING, REDUCED, isOurs, play, prefersReducedMotion as reducedMotion } from './motion.mjs';
import { isApp } from './store.mjs';
import { HandleFan } from './HandleFan.jsx';
import { FanButtons } from './FanButtons.jsx';
import { STAY_IDLE, hoverNext, isArmed, layoutFan, showAllLabels, stayProgress, stayStep } from './fan-model.mjs';
import { fanContent, flatItems } from './fan-items.mjs';
import { LAYOUT_KEY, parseLayout } from './fan-layout.mjs';
import { readShared } from './shared-store.mjs';
import { studySession, watchStudy } from './study-store.mjs';
import { StudyBubble } from './StudyBubble.jsx';
import { StudyChip, StudyMark, useStudyMark } from './StudyHandle.jsx';
import { fanEnv, runFan } from './fan-actions.mjs';
import { OPENS_KEY, OPTIONS_EVENT, countOpen, fadeIdle, fanOn, handleShown, setHandleShown } from './handle-options.mjs';
import { IDLE_OPACITY, createIdleFade } from './idle-fade.mjs';
import { setHandleBox } from './input-block-state.mjs';

const RING_R = 29; // the dwell ring, just outside the ball
const RING = 2 * Math.PI * RING_R;
const RECHECK_MS = 500; // how often it looks whether the terminal is still there and whether the first-time hint is due
// The cursor: the classic mouse pointer arrow (mouse-ball-model.mjs `POINTER`), its tip at the mouse position, a light fill (the blue of the pressed
// button) in a dark outline. The Android floating ball's own cursor is still a plus (MouseView.kt): a plus here until 2026-12-10.
const WHEEL_MAX = 40; // wheel steps sent to a program in one frame at most
const SCROLL_WHEEL_MAX = 200; // wheel steps sent in one step of the handle's scroll in the alternate buffer (one per line)
const FRAME_MAX_MS = 250; // a frame longer than this (a stalled page) counts as this long, so a fling does not leap
const SCROLL_CHECK_MS = 250; // while the handle scrolls: how often the terminal and a lost finger are checked
const TICK_GAP_MS = 30; // the detent ticks play at most this often (the Android ball's rule)
const HINT_KEY = 'h5-mouse-ball-hinted'; // per device (public/js/local-keys.js): the first-time hint was shown
const PROGRAM_KEY = 'h5-mouse-ball-program'; // per device: absent (the default) sends the mouse to a program that has mouse reporting on; 'off': the page always selects. A program without mouse reporting is always selected in the page. Set by the switch in the More menu (Header.jsx `PROGRAM_KEY`)
const PLACE_KEY = 'h5-mouse-handle'; // per device (public/js/local-keys.js): where the mouse handle sits, { x, y }, fractions of the terminal's visible area (mouse-ball-model.mjs `parsePlace`, which reads the first version's { edge, y } too)
const HINT_MS = 4000;
// One line on a 390px phone (the pill is at most the width of the screen less 32px); on a narrower screen it wraps to two lines.
const HINT_TEXT = 'Drag to scroll, slide sideways for the mouse';
const MOVE_TEXT = 'Let go to place it here'; // the pill while the handle is moved
const STATUS = { wait: 'Hold still to press', page: 'Selecting in the page', program: 'Mouse sent to the program' }; // what the ball is doing, shown at the top of the terminal
const trackingOf = term => (term.modes ? term.modes.mouseTrackingMode : 'none');
const rectOf = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
function viewportRect() {
  const vv = window.visualViewport;
  return vv ? { left: vv.offsetLeft, top: vv.offsetTop, right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height } : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
}
// The shown terminal and its visible part: `area` (the terminal box within the visual viewport), `screen` (xterm's cells, maybe wider than the box in
// Wide mode) and `bounds` (the visible cells). null while no terminal is shown or it is too small for the ball.
function geometry(ui) {
  const target = ui.actions.mouseBallTarget ? ui.actions.mouseBallTarget() : null;
  const box = document.getElementById('h5-terminal');
  if (!target || !box) return null;
  const area = intersect(rectOf(box), viewportRect());
  if (!area || area.bottom - area.top < BALL_SIZE + 16) return null;
  const screen = rectOf(target.screen);
  const bounds = intersect(area, screen);
  return bounds && target.term.cols && target.term.rows ? { target, area, screen, bounds } : null;
}

// The imperative part: the handle's touches (scroll, pull out, move), the stretch, the dwell clock, the selection, the scrolling, the glide back,
// the hint.
function control(nodes, ui) {
  const { ball, overlay, line, cursor, ring, tail, hint, hintText, status, handle, bar, movePill, fan: fanApi } = nodes;
  let drag = null;
  let frame = 0;
  let glide = null; // { timer } while the ball glides back into the handle
  let hintTimer = 0;
  let hinted = localGet(HINT_KEY) === 'shown';
  let place = parsePlace(localGet(PLACE_KEY)); // where the mouse handle sits on this device: fractions of the visible terminal
  let hold = null; // a finger on the handle that has not pulled the ball out: { id, from, last, side, axis, timer, moving, grab, area, centre, scroll }
  let smooth = null; // the smooth scroll of the handle (a finger turns it and a fling goes on): see glideOf
  let lastTick = 0; // when the last detent tick played
  const study = studySession(ui); // the study session of the page (its bubble is drawn by `MouseBall` below)
  const setState = (name, mode = '') => {
    ball.dataset.state = name; // idle, stretch, drag, pressed, glide
    overlay.dataset.state = name;
    ball.dataset.mode = mode; // 'page' or 'program' while the button is down
  };
  const setRing = progress => {
    // With reduced motion the ring does not fill; it shows whole once the button is down.
    const p = reducedMotion() ? (progress >= 1 ? 1 : 0) : progress;
    ring.style.strokeDashoffset = `${RING * (1 - p)}px`;
    ring.style.opacity = p > 0 ? '1' : '0';
  };
  // The status pill at the top of the terminal while the ball is out: waiting for the press, then who gets the button (the page's selection or the program).
  const setStatus = name => {
    if (!name || !drag) { status.style.display = 'none'; delete status.dataset.status; return; }
    status.dataset.status = name;
    status.textContent = t(STATUS[name]);
    status.style.display = 'flex';
    status.style.top = `${drag.geo.area.top + 8}px`;
  };
  const moveBall = (point, scale = 1) => { ball.style.transform = `translate(${point.x - BALL_SIZE / 2}px, ${point.y - BALL_SIZE / 2}px) scale(${scale})`; };
  // The handle while the ball is out of it: `data-mouse` says what (stretch, ball, glide; highlighted while it is stretched, by its CSS); null
  // puts it back.
  function mouseState(name) {
    if (name) handle.dataset.mouse = name;
    else delete handle.dataset.mouse;
  }
  function drawCursor(opacity) {
    // The pointer's body is mirrored where it would be cut off at the right or bottom edge of the visible terminal; the tip stays where the mouse is.
    const flip = pointerFlip(drag.cursor, drag.geo.area);
    cursor.setAttribute('transform', `translate(${drag.cursor.x} ${drag.cursor.y})${flip.x || flip.y ? ` scale(${flip.x ? -1 : 1} ${flip.y ? -1 : 1})` : ''}`);
    cursor.style.opacity = opacity;
    line.style.opacity = opacity;
    line.setAttribute('x1', drag.cursor.x);
    line.setAttribute('y1', drag.cursor.y);
    line.setAttribute('x2', drag.ball.x);
    line.setAttribute('y2', drag.ball.y);
  }
  function draw() {
    moveBall(drag.ball);
    drawCursor('1');
  }
  // How many cells of a row hold text (the cell after the last one that does).
  function usedCells(row, cols) {
    for (let x = cols - 1; x >= 0; x -= 1) {
      const cell = row.getCell(x);
      if (cell && cell.getChars()) return x + (cell.getWidth() || 1);
    }
    return 0;
  }
  // The copied text: the rows of the selection read from the buffer and joined by joinSelection (a line a program wrapped itself is one line again).
  function textOf(term, range) {
    const buffer = term.buffer.active;
    const cols = term.cols;
    const end = range.row * cols + range.col + range.length;
    const rows = [];
    for (let row = range.row; ; row += 1) {
      const current = buffer.getLine(row);
      if (!current) break;
      const from = row === range.row ? range.col : 0;
      const to = end < (row + 1) * cols ? end - row * cols : cols;
      const next = buffer.getLine(row + 1);
      rows.push({
        text: current.translateToString(!(next && next.isWrapped && to === cols), from, to),
        wrapped: row !== range.row && current.isWrapped,
        full: to === cols,
        length: usedCells(current, cols),
      });
      if (end <= (row + 1) * cols) break;
    }
    return joinSelection(rows, cols);
  }
  // The selection from the press point to the cell under the cursor, in buffer rows (so a scrolled view keeps the press point where it was).
  function select() {
    const { term } = drag.geo.target;
    const focus = cellFromPoint(drag.cursor, drag.geo.screen, term.cols, term.rows, term.buffer.active.viewportY);
    const range = selectionRange(drag.anchor, focus, term.cols);
    drag.range = range;
    if (range) term.select(range.col, range.row, range.length);
    else term.clearSelection();
  }
  // A mouse event for the program at the cursor: dispatched on xterm's screen, which turns it into the report of the program's tracking mode and
  // encoding (X10, SGR, ...) and sends it through the terminal's input (term.onData, like a real mouse). Only mouse and wheel events, never
  // pointer, touch or click events, so the page's tap, long press and copy-on-select handlers do not run (terminal-clipboard.js also counts only
  // trusted events).
  function report(type, buttons) {
    const { x, y } = drag.cursor;
    (drag.program ? drag.program.screen : drag.geo.target.screen).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, buttons }));
  }
  function wheel(lines) {
    const { x, y } = drag.cursor;
    for (let i = 0; i < Math.min(Math.abs(lines), WHEEL_MAX); i += 1) {
      drag.program.screen.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, view: window, deltaMode: 1, deltaY: Math.sign(lines), clientX: x, clientY: y }));
    }
  }
  // Before the press, with this device's switch on (`drag.hover`, read at the detach): the mouse moving with no button at the cursor, as a real
  // mouse is seen moving before its click. Only while the program asks for it (any, mode 1003); xterm reports one per changed cell.
  function hover() {
    if (drag.hover && !drag.anchor && !drag.program && programReports(trackingOf(drag.geo.target.term)).hover) report('mousemove', 0);
  }
  // The release for the program, once: at the lift (after its gesture mark) and when the touch ends any other way (the program must not be left
  // with its button down, and xterm drops its document listeners on it).
  function release() {
    const { program } = drag;
    if (!program || program.released) return;
    program.released = true;
    if (program.reports.release) report('mouseup', 0);
  }
  function press() {
    const { target } = drag.geo;
    const { term } = target;
    const tracking = trackingOf(term);
    if (localGet(PROGRAM_KEY) !== 'off' && buttonMode(tracking) === 'program') {
      term.clearSelection(); // an old page highlight goes, as a mouse press in the terminal clears it; the program draws its own
      drag.program = { screen: target.screen, gesture: target.gesture, reports: programReports(tracking), released: false };
      // As a real click: the terminal takes the focus first (xterm sends ESC[I when the program asked for focus reports), then the mouse is at the
      // cell of the press (a hover, sent by xterm only in mode 1003 and not twice for one cell), then the button goes down.
      // The haptic tick comes first: on iOS it toggles a hidden switch, which takes the focus from the terminal (ESC[O) and gives it back (ESC[I). Played
      // after the press, that pair of focus reports sat between the press and the first drag, which a real mouse never sends (found with `cat -v` on a phone).
      keyTick();
      if (term.textarea && document.activeElement !== term.textarea) term.focus();
      report('mousemove', 0);
      report('mousedown', 1);
      setState('pressed', 'program');
      setStatus('program');
      setRing(1);
      return;
    }
    drag.anchor = cellFromPoint(drag.cursor, drag.geo.screen, term.cols, term.rows, term.buffer.active.viewportY);
    term.clearSelection();
    target.hookSelection(); // h5.js clears the highlight on new output; ours draws it again right after (below)
    drag.output = term.onWriteParsed(() => { if (drag && drag.anchor) select(); });
    setState('pressed', 'page');
    setStatus('page');
    setRing(1);
    keyTick();
  }

  // ── Out of the handle: the stretch, then the ball ──
  // The handle stretched toward the finger at `at`; at DETACH px toward its side it lets go (detach).
  function stretch(at) {
    const p = stretchProgress(drag.from, at, drag.side);
    if (p >= 1) { detach(at); return; }
    const shape = stretchShape(drag.root, at, p, drag.side, drag.width);
    drag.ball = shape.head;
    drag.scale = shape.scale;
    drag.cursor = cursorFor(shape.head, drag.geo.area, drag.geo.bounds);
    ball.dataset.progress = p.toFixed(2);
    moveBall(shape.head, shape.scale);
    tail.setAttribute('x1', shape.tail.x1);
    tail.setAttribute('y1', shape.tail.y1);
    tail.setAttribute('x2', shape.tail.x2);
    tail.setAttribute('y2', shape.tail.y2);
    tail.style.strokeWidth = `${shape.tail.width}px`;
    tail.style.display = '';
    drawCursor(String(p)); // the cursor shows where it will be, fainter the less it is stretched
  }
  function detach(at) {
    const now = performance.now();
    const program = localGet(PROGRAM_KEY) !== 'off' && buttonMode(trackingOf(drag.geo.target.term)) === 'program'; // hover moves until the press
    Object.assign(drag, { phase: 'ball', start: at, grab: { x: 0, y: 0 }, scale: 1, last: now, hover: program, dwell: dwellStep(DWELL_IDLE, { type: 'down', x: at.x, y: at.y, t: now }) });
    delete ball.dataset.progress;
    ball.style.opacity = '';
    tail.style.display = 'none';
    mouseState('ball');
    setState('drag');
    setStatus('wait');
    if (!follow(at.x, at.y)) { end(); return; }
    frame = requestAnimationFrame(tick);
  }
  // The finger of a sideways slide on the handle: `id` its pointer (the handle keeps the capture), `from` the touch, `at` the finger now,
  // `side` the side of the slide ('left' or 'right'); `immediate`: the ball comes out under the finger with no stretch (the fan's Mouse). false when there is nothing to point at.
  function begin({ id, from, at, side = 'left', immediate = false }) {
    if (drag) return false;
    const geo = geometry(ui);
    if (!geo) return false;
    settle();
    hideHint();
    drag = {
      id, geo, from, side, width: HANDLE.width,
      root: barAnchor(rectOf(bar), from.y), phase: 'stretch', scale: 0, start: null, grab: null, dwell: DWELL_IDLE,
      anchor: null, range: null, program: null, hover: false, output: null, carry: 0, last: performance.now(), ball: null, cursor: null,
    };
    listen(true);
    mouseState('stretch');
    ball.style.display = 'flex';
    setState('stretch');
    if (immediate) detach(at); // chosen from the fan: the ball is under the finger at once, with no stretch
    else stretch(at);
    return true;
  }
  // The ball glides back into the handle (at once with reduced motion or without a shown handle to go to).
  function glideBack() {
    const geo = geometry(ui);
    tail.style.display = 'none';
    if (!geo || handle.style.display === 'none' || reducedMotion()) { settle(); return; }
    mouseState('glide');
    setState('glide');
    moveBall(glideTarget(rectOf(bar), geo.area), HANDLE.width / BALL_SIZE);
    ball.style.opacity = '0';
    glide = { timer: setTimeout(() => settle(), GLIDE_MS) };
  }
  // The ball is gone and the handle is at rest again. A touch during the glide ends it at once.
  function settle() {
    if (glide) clearTimeout(glide.timer);
    glide = null;
    ball.style.display = 'none';
    ball.style.opacity = '';
    delete ball.dataset.progress;
    if (!drag) setState('idle');
    if (!drag) mouseState(null);
  }
  function end() {
    if (!drag) return;
    if (drag.phase === 'ball') release();
    const { id, output } = drag;
    cancelAnimationFrame(frame);
    frame = 0;
    if (output) output.dispose();
    listen(false);
    setRing(0);
    setStatus(null);
    drag = null;
    glideBack();
    if (!glide) setState('idle');
    try { if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id); } catch { /* already released */ }
  }
  // Every frame while the ball is out: the dwell clock and the ring, then the scrolling near the top or bottom edge with the button down.
  function tick() {
    frame = 0;
    if (!drag || drag.phase !== 'ball') return;
    const now = performance.now();
    const dt = Math.max(0, Math.min(100, now - drag.last));
    drag.last = now;
    if (drag.dwell.phase === 'waiting') {
      drag.dwell = dwellStep(drag.dwell, { type: 'tick', t: now });
      if (drag.dwell.phase === 'pressed') press();
      else setRing(dwellProgress(drag.dwell, now));
    }
    // The page scrolls its own view (the selection grows with it); a program gets wheel steps at the cursor and scrolls its own view.
    if (drag.anchor || (drag.program && drag.program.reports.wheel)) {
      const step = scrollStep(drag.carry, scrollSpeed(drag.cursor.y, drag.geo.bounds), dt);
      drag.carry = step.carry;
      if (step.lines && drag.anchor) { drag.geo.target.term.scrollLines(step.lines); select(); } else if (step.lines) wheel(step.lines);
    }
    frame = requestAnimationFrame(tick);
  }
  // The terminal still the one of the touch: false when it went away (another session, the chat), and the touch ends.
  function same() {
    const geo = geometry(ui);
    if (!geo || geo.target.term !== drag.geo.target.term) return false;
    drag.geo = geo;
    return true;
  }
  // The ball under the finger at (x, y).
  function follow(x, y) {
    if (!same()) return false;
    const { geo } = drag;
    drag.ball = ballFor({ x, y }, drag.grab, drag.start, geo.area);
    drag.cursor = cursorFor(drag.ball, geo.area, geo.bounds);
    draw();
    aim();
    return true;
  }
  // The cursor moved: the selection follows it, or the program gets the motion (the hover before the press).
  function aim() {
    if (drag.anchor) select();
    else if (drag.program) { if (drag.program.reports.motion) report('mousemove', 1); } // xterm reports a motion only when the cell changes
    else hover();
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.id) return;
    if (event.cancelable) event.preventDefault();
    if (drag.phase === 'stretch') {
      if (same()) stretch({ x: event.clientX, y: event.clientY });
      else cancel();
      return;
    }
    const waiting = drag.dwell.phase === 'waiting';
    drag.dwell = dwellStep(drag.dwell, { type: 'move', x: event.clientX, y: event.clientY, t: performance.now() });
    if (waiting && drag.dwell.phase === 'pressed') press(); // the wait was over before this move: the press is where the ball stood
    if (!follow(event.clientX, event.clientY)) end();
  }
  function up(event) {
    if (!drag || event.pointerId !== drag.id) return;
    if (event.cancelable) event.preventDefault();
    if (drag.phase === 'stretch') { end(); return; } // not far enough: it springs back, nothing happens
    if (follow(event.clientX, event.clientY)) lift();
    end();
  }
  // The person lifted the finger with the button down: the program gets its release (this lift is the gesture for the copy it makes then), or the
  // page's selection is copied. Inside the pointerup, so the browser lets the page write the clipboard (in the Android app's web view too).
  function lift() {
    if (drag.program) {
      if (drag.program.gesture) drag.program.gesture();
      release();
    } else if (drag.anchor) {
      const { term, copy } = drag.geo.target;
      const text = term.hasSelection() && drag.range ? textOf(term, drag.range) : '';
      if (text) void copy(text);
    }
  }
  function cancel(event) {
    if (!drag || (event && event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    if (drag.anchor) drag.geo.target.term.clearSelection(); // nothing was copied, so nothing stays selected
    end();
  }
  // While the ball is out: the finger on the document (the handle has its capture); no callout, no scrolling, no context menu.
  const stop = event => { if (drag && event.cancelable) event.preventDefault(); };
  // Escape (a mouse, or a keyboard beside the finger) ends it like a cancelled touch, and the key does not reach the terminal.
  const escape = event => { if (drag && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); } };
  const following = [['pointermove', move], ['pointerup', up], ['pointercancel', cancel], ['lostpointercapture', cancel], ['contextmenu', stop], ['touchmove', stop], ['keydown', escape]];
  function listen(on) {
    for (const [type, handler] of following) {
      if (on) document.addEventListener(type, handler, { capture: true, passive: false });
      else document.removeEventListener(type, handler, { capture: true });
    }
  }
  // Any new touch: the glide is over at once (the handle is there for it) and the hint goes.
  const touched = () => { if (glide) settle(); hideHint(); };
  const away = () => { cancel(); cancelHold(); glideEnd(); };
  const hidden = () => { if (document.hidden) away(); };
  const blurred = event => { if (event.target === window) away(); };

  // ── The mouse handle: a drag up or down scrolls, a slide sideways pulls the ball out, a long press moves it anywhere in the terminal (the lift leaves
  // it where the finger left it) ──
  // The touch box (44 x 56, centred on the disc, kept inside `area`: at the edge the disc sits a little off its middle) and the drawn disc inside it, for
  // the disc's centre `c`; `moving` makes the disc 1.1 times larger.
  function setHandle(c, area, moving) {
    const left = Math.max(area.left, Math.min(area.right - HANDLE.hitWidth, c.x - HANDLE.hitWidth / 2));
    const top = c.y - HANDLE.hitHeight / 2;
    setHandleBox({ left, top, right: left + HANDLE.hitWidth, bottom: top + HANDLE.hitHeight }); // the input block keeps clear of it (input-block.mjs)
    if (!moving) reportGesture(gestureArea({ left, top, viewWidth: document.documentElement.clientWidth }));
    handle.style.transform = `translate(${left}px, ${top}px)`;
    bar.style.left = `${c.x - HANDLE.width / 2 - left}px`;
    bar.style.top = `${c.y - HANDLE.height / 2 - top}px`;
    bar.style.transform = moving ? `scale(${HANDLE.moveScale})` : '';
  }
  // The Android app (apps/android) keeps the handle's place free of the system's edge swipe (Back): it is told where the handle is, or 'none'
  // while it is hidden, through its `tagentGesture` web message listener (on the window); nothing in a browser or the other apps.
  let reported = '';
  function reportGesture(value) {
    if (value === reported) return;
    let app = null;
    try {
      app = Object.prototype.hasOwnProperty.call(window, 'tagentGesture') ? window.tagentGesture : null;
      if (!app || app === window || typeof app.postMessage !== 'function') return;
      reported = value;
      app.postMessage(value);
    } catch { /* the app went away */ }
  }
  // Where the handle may be: the visible terminal above the bottom bar, which grows up over the terminal's box (the draft box with its Send
  // buttons) without making the box smaller. null while no terminal is shown.
  function handleGeometry() {
    const geo = geometry(ui);
    const bottom = document.getElementById('h5-bottom');
    if (!geo || !bottom) return geo;
    if (bottom.hasAttribute('data-block')) return geo; // the input block floats over the terminal and reserves nothing: the handle keeps the whole area
    const top = bottom.getBoundingClientRect().top;
    if (top >= geo.area.bottom || top - geo.area.top < HANDLE.hitHeight) return geo;
    return { ...geo, area: { ...geo.area, bottom: top } };
  }
  // The idle fade ("The handle fades when idle" in docs/design/page-terminal-mouse-ball.md; the state machine is idle-fade.mjs): the resting disc goes to IDLE_OPACITY
  // after 3 seconds untouched, and any touch brings it back. `data-idle` holds the faded opacity (CSS); the short fade is one `play` of ours (opacity only; none with reduced
  // motion: the change is at once). One timer, cleared by any activity, none while the page is hidden. Only the resting disc: the fan, the ball and the study bubble are
  // other elements and never fade. A faded handle takes touches as before (no pointer-events change).
  const idle = createIdleFade({
    set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id), enabled: fadeIdle(),
    onChange: faded => {
      if (faded) handle.setAttribute('data-idle', ''); else handle.removeAttribute('data-idle');
      if (typeof handle.getAnimations === 'function') handle.getAnimations().filter(animation => isOurs(animation, 'handle-idle')).forEach(animation => animation.cancel()); // the one that still runs gives way
      play(handle, 'handle-idle', faded ? [{ opacity: 1 }, { opacity: IDLE_OPACITY }] : [{ opacity: IDLE_OPACITY }, { opacity: 1 }], { duration: faded ? DURATION.dim : DURATION.arrive, easing: faded ? EASING.accelerate : EASING.decelerate, exit: true });
    },
  });
  // Something holds the handle: a finger on it (`data-touch`), a scroll, a move, the fan (`data-state` is not 'idle'), the ball out (`data-mouse`) or the study bubble.
  const syncIdle = () => idle.setBusy(handle.dataset.state !== 'idle' || 'touch' in handle.dataset || 'mouse' in handle.dataset || study.isOpen());
  const idleWatch = typeof MutationObserver === 'function' ? new MutationObserver(syncIdle) : null;
  if (idleWatch) idleWatch.observe(handle, { attributes: true, attributeFilter: ['data-state', 'data-touch', 'data-mouse'] });
  const stopIdleStudy = study.subscribe ? study.subscribe(syncIdle) : () => {};
  const idleOptions = () => idle.setEnabled(fadeIdle());
  const idleHidden = () => idle.setHidden(document.hidden);

  // The handle at its place in the shown terminal (it follows the terminal's size, the bottom bar and the on-screen keyboard); hidden while no
  // terminal is shown.
  function placeHandle() {
    if (hold && hold.moving) return handleGeometry();
    const geo = handleGeometry();
    if (!geo || !handleShown()) { // no terminal, or the handle is hidden (handle-options.mjs: the fan's Hide the handle, the switch of the More menu)
      if (handle.style.display !== 'none') { cancelHold(); handle.style.display = 'none'; }
      setHandleBox(null);
      reportGesture('none');
      study.setAnchor(null);
      if (geo && !handleShown()) study.close(); // the handle is hidden: nothing turns the bubble's wheel any more
      return null;
    }
    const centre = handleCentre(place, geo.area);
    study.setAnchor({ x: centre.x, y: centre.y, area: geo.area }); // the study bubble sits next to the disc, inside the same free area (a keyboard open shortens it)
    handle.dataset.side = centre.x < (geo.area.left + geo.area.right) / 2 ? 'left' : 'right'; // the side of the terminal it is nearer to
    setHandle(centre, geo.area, false);
    if (handle.style.display !== 'block') { handle.style.display = 'block'; idle.activity(); } // a handle that comes into view starts at full opacity
    return geo;
  }
  let placing = 0;
  const schedulePlace = () => { if (!placing) placing = requestAnimationFrame(() => { placing = 0; placeHandle(); }); };
  // The terminal box changes size without a store change or a window resize too (the draft box or a menu growing the bottom bar): watched.
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePlace) : null;
  let watched = null;
  let watchedBar = null;
  const watchBox = () => {
    if (!sizes) return;
    const box = document.getElementById('h5-terminal');
    const bar = document.getElementById('h5-bottom');
    if (box !== watched) { if (watched) sizes.unobserve(watched); watched = box; if (box) sizes.observe(box); }
    if (bar !== watchedBar) { if (watchedBar) sizes.unobserve(watchedBar); watchedBar = bar; if (bar) sizes.observe(bar); }
  };
  // While it is moved: the pill that says so. It is at 35% of the terminal's height, 60px in from both edges, unless the disc is in its way: then it moves
  // below the disc (above it, near the bottom) so the person sees the disc they carry.
  function showMovePill(area, disc) {
    movePill.style.display = area ? 'flex' : 'none';
    if (!area) return;
    const height = 44;
    let top = area.top + (area.bottom - area.top) * 0.35;
    if (disc && disc.y > top - HANDLE.reach - 16 && disc.y < top + height + HANDLE.reach + 16) {
      const below = disc.y + HANDLE.reach + 16;
      top = below + height <= area.bottom ? below : disc.y - HANDLE.reach - 16 - height;
    }
    movePill.style.top = `${top}px`;
    movePill.style.left = `${area.left + 60}px`; // 60px in from both edges, as in the design
    movePill.style.right = `${Math.max(0, document.documentElement.clientWidth - area.right) + 60}px`;
  }
  function moveTo(at) {
    hold.centre = clampCentre({ x: at.x + hold.grab.x, y: at.y + hold.grab.y }, hold.area, 2 * HANDLE.reach, 2 * HANDLE.reach); // the whole disc stays inside
    setHandle(hold.centre, hold.area, true);
    showMovePill(hold.area, hold.centre);
  }
  // Held still for HOLD_MS: the fan opens, or (the option "Long press shows all actions" is off, or there is no fan to draw) the handle is picked up. The haptic
  // tick comes first (on iOS it toggles a hidden switch that takes the focus for a moment).
  function pickUp() {
    if (!hold || hold.axis || drag) return;
    hold.timer = 0;
    const geo = handleGeometry();
    if (!geo) { cancelHold(); return; }
    keyTick();
    if (fanOn() && openFan(geo)) return;
    const c = handleCentre(place, geo.area);
    startMove(hold.last, { x: c.x - hold.last.x, y: c.y - hold.last.y }, geo.area); // no jump: the bar keeps where the finger holds it
  }
  // The handle is picked up: it follows the finger from `grab` (the disc's centre less the finger's) inside `area`; the lift leaves it where it is.
  function startMove(at, grab, area) {
    Object.assign(hold, { moving: true, area, grab });
    handle.dataset.state = 'move';
    showMovePill(area);
    moveTo(at);
    document.addEventListener('keydown', escapeHold, true);
  }

  // ── The long-press fan ("The long-press fan" in docs/design/page-terminal-mouse-ball.md) ──
  // The finger stays down on the handle's pointer (the capture), so one touch carries across the whole screen: it slides to a button (the nearest centre within
  // reach, fan-model.mjs `hoverNext`; a tick on each button), the lift on a button runs it, the lift anywhere else cancels. Scroll, Mouse and Move are chosen by
  // staying on them (FAN.STAY_MS, a ring fills) and the same touch carries on as that tool.
  function openFan(geo) {
    const api = fanApi.current;
    if (!api) return false;
    const content = fanContent(fanEnv(ui, document, { study: study.available(), studyOn: study.enabled() && study.getState().mode }), parseLayout(readShared(LAYOUT_KEY))); // the person's own order of the arcs (the shared page state)
    const items = flatItems(content);
    const layout = layoutFan({ handle: handleCentre(place, geo.area), area: geo.area, count: content.arc.length, columnCount: content.column.length, reach: HANDLE.reach });
    const opens = localGet(OPENS_KEY);
    countOpen(opens);
    hideHint();
    hold.fan = { layout, items, hover: -1, stay: STAY_IDLE, frame: 0, armed: false };
    handle.dataset.state = 'fan'; // the disc is hidden: the open ring of the fan stands in its place
    api.open({ layout, items, area: geo.area, labels: showAllLabels(opens) });
    document.addEventListener('keydown', escapeHold, true);
    return true;
  }
  // The finger is at `at`: the button under it (if it changed: a tick, the pill, and the stay ring starts for a stay-down button).
  function fanMove(at) {
    const f = hold.fan;
    if (!f.armed && isArmed(hold.from, at)) f.armed = true; // a finger still where it pressed is on no button (the fan may have slid under it)
    if (!f.armed) return;
    const next = hoverNext(f.layout, at, f.hover);
    if (next === f.hover) return;
    f.hover = next;
    cancelAnimationFrame(f.frame);
    f.frame = 0;
    const stays = next >= 0 && f.items[next].stay;
    f.stay = stayStep(STAY_IDLE, { type: 'over', index: stays ? next : -1, t: performance.now() });
    fanApi.current.hover(next);
    fanApi.current.stay(0);
    if (next >= 0) keyTick();
    if (stays) f.frame = requestAnimationFrame(fanStayFrame);
  }
  // Every frame while the finger is on a stay-down button: the ring fills; at the end the button is chosen.
  function fanStayFrame() {
    const f = hold && hold.fan;
    if (!f) return;
    f.frame = 0;
    const now = performance.now();
    f.stay = stayStep(f.stay, { type: 'tick', t: now });
    if (fanApi.current) fanApi.current.stay(stayProgress(f.stay, now));
    if (f.stay.ready) { chooseStay(f.items[f.stay.index].id); return; }
    f.frame = requestAnimationFrame(fanStayFrame);
  }
  // The fan goes (a fade; at once when an action is about to run).
  function closeFan(fade = true) {
    const f = hold && hold.fan;
    if (!f) return;
    cancelAnimationFrame(f.frame);
    hold.fan = null;
    if (fanApi.current) fanApi.current.close({ fade });
    if (handle.dataset.state === 'fan') handle.dataset.state = 'idle';
  }
  // The same touch carries on as the chosen tool: Scroll turns the wheel with the finger's next drags, Mouse brings the ball out under the finger (the dwell
  // starts), Move picks the handle up under the finger.
  function chooseStay(id) {
    const at = hold.last;
    keyTick();
    closeFan(false);
    if (id === 'scroll') { hold.axis = 'scroll'; startScroll(at, performance.now()); return; }
    if (id === 'move') {
      const geo = handleGeometry();
      if (!geo) { cancelHold(); return; }
      startMove(at, { x: 0, y: 0 }, geo.area);
      return;
    }
    const pointer = hold.id;
    hold = null; // the ball has the finger from here (the handle keeps the capture)
    document.removeEventListener('keydown', escapeHold, true);
    delete handle.dataset.touch;
    if (!begin({ id: pointer, from: at, at, side: 'left', immediate: true })) { try { handle.releasePointerCapture(pointer); } catch { /* already released */ } }
  }
  // The lift of the fan's finger: a button that is not a stay-down one runs now, inside the pointerup (the file picker, the clipboard and the microphone want the
  // user activation); a stay-down button lifted early, the ball or empty space only close the fan.
  function fanLift(event) {
    const f = hold.fan;
    const index = f.armed ? hoverNext(f.layout, { x: event.clientX, y: event.clientY }, f.hover) : -1;
    const item = index >= 0 ? f.items[index] : null;
    const run = item && !item.stay ? item.id : null;
    closeFan(!run);
    endHold(true);
    if (run === 'hide') hideHandle();
    else if (run === 'study') chooseStudy();
    else if (run) runFan(ui, run);
  }
  // "Study mode": the switch of the mode; on, it also opens the bubble now (study-session.mjs `setMode`). With the Learn setting "Study with the handle" off, the first
  // choice turns the setting on and says so in a capsule with the way to the Learn settings ("The entry" in docs/design/study-spelling.md); a failed save shows the error.
  function chooseStudy() {
    void study.choose().then(result => {
      if (result === 'enabled') ui.notify(t('Study with the handle is on'), 'success', { action: { label: 'Learn settings', run: () => ui.actions.openLearn('settings-study') } });
    });
  }
  // "Hide the handle": turned off like the switch "Show the mouse handle" of the More menu; a capsule offers Undo (the switch brings it back too).
  function hideHandle() {
    setHandleShown(false);
    ui.notify(t('Handle hidden'), 'info', { action: { label: 'Undo', run: () => setHandleShown(true) } });
  }

  // The finger off the handle (or gone): a moved handle stays where the finger left it (its place is kept) or, cancelled, goes back where it was.
  function endHold(keep) {
    const was = hold;
    hold = null;
    if (!was) return;
    clearTimeout(was.timer);
    if (was.fan) { cancelAnimationFrame(was.fan.frame); if (fanApi.current) fanApi.current.close({ fade: true }); if (handle.dataset.state === 'fan') handle.dataset.state = 'idle'; }
    document.removeEventListener('keydown', escapeHold, true);
    try { if (handle.hasPointerCapture(was.id)) handle.releasePointerCapture(was.id); } catch { /* already released */ }
    delete handle.dataset.touch;
    if (was.spin) { handle.dataset.state = 'idle'; return; }
    if (was.scroll) { endScroll(was.scroll, keep); return; }
    if (!was.moving) return;
    showMovePill(null);
    if (keep && was.centre) {
      place = placeFor(was.centre, was.area).place;
      localSet(PLACE_KEY, serializePlace(place));
    }
    handle.dataset.state = 'idle';
    placeHandle();
  }
  const cancelHold = () => endHold(false);
  const escapeHold = event => { if (hold && (hold.moving || hold.fan) && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelHold(); } };
  // A new touch on the handle always takes over from one that is still open (its end was lost, or this is a second finger): the old one ends
  // as if cancelled (a scroll stops, a move goes back where it was), and a fling stops.
  function handleDown(event) {
    if (drag || (!event.isPrimary && !hold) || (event.pointerType === 'mouse' && event.button !== 0) || !handleGeometry()) return;
    event.preventDefault();
    event.stopPropagation();
    glideEnd();
    if (hold) cancelHold();
    void study.refreshSettings(); // "Study with the handle" may have changed on another device: asked while the long press runs (study-session.mjs)
    const from = { x: event.clientX, y: event.clientY };
    hold = { id: event.pointerId, from, last: from, side: null, axis: null, moving: false, grab: null, area: null, centre: null, timer: setTimeout(pickUp, HOLD_MS) };
    handle.dataset.touch = ''; // a finger is on it: the disc is opaque and a touch lighter
    idle.setBusy(true); // and fully visible at once (the observer below keeps it so while anything holds the handle)
    try { handle.setPointerCapture(event.pointerId); } catch { /* the pointer is gone already */ }
  }
  function handleMove(event) {
    if (!hold || event.pointerId !== hold.id) return;
    if (event.cancelable) event.preventDefault();
    const at = { x: event.clientX, y: event.clientY };
    hold.last = at;
    if (hold.moving) { moveTo(at); return; }
    if (hold.fan) { fanMove(at); return; }
    if (hold.timer && !heldStill(hold.from, at)) { clearTimeout(hold.timer); hold.timer = 0; } // it slides: no move
    if (hold.spin) { spinMove(at); return; }
    if (hold.scroll) { scrollMove(at, event.timeStamp); return; }
    if (hold.axis) return;
    hold.axis = handleAxis(at.x - hold.from.x, at.y - hold.from.y);
    if (hold.axis === 'mouse') hold.side = slideSide(at.x - hold.from.x);
    if (hold.axis === 'scroll') { if (study.isOpen()) startSpin(at); else startScroll(at, event.timeStamp); return; }
    if (hold.axis !== 'mouse') return;
    const { id, from, side } = hold;
    hold = null; // the ball has the finger from here (the handle keeps the capture)
    delete handle.dataset.touch; // while the ball is out the handle's `data-mouse` gives the disc its touched look
    if (!begin({ id, from, at, side })) { try { handle.releasePointerCapture(id); } catch { /* already released */ } }
  }
  const handleUp = event => {
    if (!hold || event.pointerId !== hold.id) return;
    if (hold.fan && event.type === 'pointerup') { fanLift(event); return; }
    // A short tap on the handle (the finger did not slide and the long press did not come): the hint while the study bubble is open; with Study mode on and the
    // bubble closed (the person closed it, or it waits behind the chip) it opens the bubble with one tick, one of the three hand ways in ("Opening the bubble: by hand only" in docs/design/study-spelling.md).
    if (event.type === 'pointerup' && hold.timer && !hold.axis && !hold.moving && !hold.scroll && !hold.spin) {
      if (study.isOpen()) study.hint();
      else study.openByTap();
    }
    if (hold.scroll && event.type === 'pointerup') hold.scroll.samples = addSample(hold.scroll.samples, event.clientY, event.timeStamp); // the lift's speed counts the lift itself
    endHold(event.type === 'pointerup');
  };
  const handleStop = event => event.preventDefault(); // no context menu, callout or focus change from a press on the handle
  // A tap on the handle does nothing: its click goes nowhere (it never reaches the terminal or the page under it).
  const handleClick = event => { event.preventDefault(); event.stopPropagation(); };
  // A mouse wheel or trackpad over the handle goes to the terminal under it at the same point, as if the handle were not there (xterm scrolls, or
  // reports the cell to the program; a sideways wheel moves the wide terminal). A pinch (ctrlKey) stays the browser's.
  function handleWheel(event) {
    if (event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    const old = handle.style.pointerEvents;
    handle.style.pointerEvents = 'none';
    const under = document.elementFromPoint(event.clientX, event.clientY);
    handle.style.pointerEvents = old;
    if (!under || handle.contains(under)) return;
    const { deltaX, deltaY, deltaZ, deltaMode, clientX, clientY, screenX, screenY, shiftKey, altKey, metaKey, buttons } = event;
    under.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, view: window, deltaX, deltaY, deltaZ, deltaMode, clientX, clientY, screenX, screenY, shiftKey, altKey, metaKey, buttons }));
  }
  const handleEvents = [
    ['pointerdown', handleDown], ['pointermove', handleMove], ['pointerup', handleUp], ['pointercancel', handleUp], ['lostpointercapture', handleUp],
    ['contextmenu', handleStop], ['mousedown', handleStop], ['click', handleClick], ['wheel', handleWheel],
  ];

  // ── Scrolling with the handle ("Scrolling" in "The mouse handle", docs/design/page-terminal-mouse-ball.md) ──
  // The Wheel form of the Android ball: the disc stays where it is, the finger's travel times 3 is the scroll (finger down: later lines, like a mouse wheel).
  // The terminal glides instead of jumping: the finger and the fling move a TARGET (in lines), a SHOWN position follows it every animation frame with a short
  // exponential ease (SMOOTH.tau, exact for the frame time), and whole lines are sent to the terminal as the shown position crosses them, so a fast drag
  // spreads its lines over frames. xterm draws whole rows, so in the normal buffer the rows layer is also moved by the part of a line the picture is
  // off (`shiftRows`, only while the handle moves it). One requestAnimationFrame loop runs only while there is distance left; with reduced motion
  // there is no ease (the lines go at once, as they did).
  const rowHeight = target => (target.screen.clientHeight && target.term.rows ? Math.max(8, target.screen.clientHeight / target.term.rows) : 16);
  // The wheel steps of `lines` (negative: older) on xterm's screen in the alternate buffer (Claude Code, vim, tmux), one per line, which xterm forwards
  // as the program's mouse wheel reports or, without mouse mode, as up / down arrows. They point at the middle of the visible terminal: a program that
  // scrolls the pane under the mouse has its main content there. At most SCROLL_WHEEL_MAX per frame; returns how many were sent (signed).
  function wheelSteps(target, lines) {
    const box = target.el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const count = Math.min(Math.abs(lines), SCROLL_WHEEL_MAX);
    for (let i = 0; i < count; i += 1) {
      target.screen.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, view: window, deltaMode: 1, deltaY: Math.sign(lines), clientX: x, clientY: y }));
    }
    return Math.sign(lines) * count;
  }
  // The terminal of the scroll (`sc`: { term, ... }), while it is still the one shown (null when it went away: the scroll ends).
  function scrollTarget(sc) {
    const target = ui.actions.mouseBallTarget ? ui.actions.mouseBallTarget() : null;
    return target && target.term === sc.term && handle.isConnected ? target : null;
  }
  // The detent ticks of a scroll of `distance` px, at most one per TICK_GAP_MS.
  function ticks(g, distance) {
    const step = detentStep(g.travel, distance);
    g.travel = step.travel;
    const now = performance.now();
    if (step.ticks && now - lastTick >= TICK_GAP_MS) { lastTick = now; keyTick(); }
  }
  // The smooth scroll of `term`: { term, target, shown (lines, from where the scroll began), applied (whole lines sent), speed (the fling, px/s), turn (the
  // wheel's ribs, in rib spacings), finger (it is on the handle), frame (the loop, 0 when it is not running), last (its last frame's time), travel (for the detent ticks), rendered (the line xterm last
  // drew), shifted (the rows layer is moved), watch (its onRender listener) }.
  function glideOf(term) {
    if (smooth && smooth.term === term) return smooth;
    glideEnd();
    const g = { term, target: 0, shown: 0, applied: 0, speed: 0, turn: 0, finger: false, frame: 0, last: 0, travel: 0, rendered: term.buffer.active.viewportY, screen: null, row: 16, shifted: false, watch: null };
    // xterm draws a frame after it is told the lines, and which frame callback comes first is not ours to know: the rows layers are re-aimed at each draw,
    // in the same task and before the paint, so the picture is never one draw behind its offset.
    if (typeof term.onRender === 'function') g.watch = term.onRender(() => { g.rendered = term.buffer.active.viewportY; shiftNow(g); });
    smooth = g;
    return g;
  }
  // The scroll is over, wherever it is: the loop stops, the rows layer goes back to 0 at once and what was not shown yet is dropped. (A new touch, a hidden
  // page, a switched terminal, the end of the motion.)
  function glideEnd() {
    const g = smooth;
    if (!g) return;
    smooth = null;
    cancelAnimationFrame(g.frame);
    g.frame = 0;
    if (g.watch) g.watch.dispose();
    if (g.shifted && g.screen && g.screen.isConnected) shiftRows(g, 0);
    if (g.turn) { g.turn = 0; paintRibs(0); }
  }
  // The ribs of the wheel in the handle's disc (the lines `.h5-mouse-disc-rib`, RIB_TOTAL of them), set directly with no React render: the height, the
  // thickness and the opacity of each rib for the wheel turned by `turn` spacings (ribLayout); a rib on the back half is not displayed.
  const ribLines = Array.from(bar.querySelectorAll('.h5-mouse-disc-rib'));
  function paintRibs(turn) {
    const layout = ribLayout(turn);
    ribLines.forEach((line, index) => {
      const rib = layout[index];
      if (!rib || rib.scale <= 0) { line.setAttribute('display', 'none'); return; }
      line.removeAttribute('display');
      line.setAttribute('y1', rib.y);
      line.setAttribute('y2', rib.y);
      line.setAttribute('stroke-width', HANDLE_LOOK.ribWidth * rib.scale);
      line.setAttribute('stroke-opacity', rib.scale);
    });
  }
  // The wheel turns with the shown position, one rib spacing for every detent (turnAfter), and settles to the rest layout once the scroll has stopped
  // (settleTurn, in the same frames); with reduced motion it does not turn. `moved`: px of scroll this frame.
  function turnStep(g, moved, dt) {
    if (reducedMotion()) { if (g.turn) { g.turn = 0; paintRibs(0); } return; }
    let next = g.turn;
    if (moved) next = turnAfter(g.turn, moved);
    else if (g.turn && !g.speed && g.shown === g.target) next = settleTurn(g.turn, dt);
    if (next === g.turn) return;
    g.turn = next;
    paintRibs(next);
  }
  function glideWake(g) {
    if (g.frame) return;
    g.last = performance.now();
    g.frame = requestAnimationFrame(glideFrame);
  }
  // The rows layers of xterm's screen (the DOM renderer's rows, selection and decorations; a canvas of another renderer) move together, so the cursor and the
  // selection stay with the text. Never `#h5-terminal` itself.
  const SHIFT_LAYERS = ':scope > .xterm-rows, :scope > .xterm-selection, :scope > .xterm-decoration-container, :scope > canvas';
  function shiftRows(g, px) {
    if (!px && !g.shifted) return;
    for (const layer of g.screen.querySelectorAll(SHIFT_LAYERS)) {
      layer.style.transform = px ? `translateY(${px}px)` : '';
      layer.style.willChange = px ? 'transform' : '';
    }
    g.shifted = px !== 0;
  }
  // `content` px of scroll more (positive: later lines) for the target of the scroll of `sc`. false when the terminal went away.
  function scrollBy(sc, content) {
    const target = scrollTarget(sc);
    if (!target) return false;
    const g = glideOf(sc.term);
    g.target += content / rowHeight(target);
    if (reducedMotion()) glideStep(g, target, 0); // no ease: the lines go at once
    else glideWake(g);
    return true;
  }
  // `dt` ms of the scroll: the fling moves the target, the shown position eases toward it, whole lines go to the terminal, and the rows layer takes the rest.
  function glideStep(g, target, dt) {
    const row = rowHeight(target);
    if (g.speed) {
      const step = flingStep(g.speed, dt);
      g.speed = step.speed;
      g.target += step.distance / row;
    }
    const before = g.shown;
    g.shown = reducedMotion() ? g.target : easeStep(g.shown, g.target, dt, SMOOTH.rest / row);
    ticks(g, (g.shown - before) * row);
    turnStep(g, (g.shown - before) * row, dt);
    const alt = g.term.buffer.active.type === 'alternate'; // read now, so a program that enters or leaves the alternate screen is followed
    const { lines } = splitShown(g.shown, g.applied);
    if (lines && alt) {
      g.applied += wheelSteps(target, lines);
    } else if (lines) {
      const buffer = g.term.buffer.active;
      const was = buffer.viewportY;
      g.term.scrollLines(lines);
      g.applied += buffer.viewportY - was;
      if (buffer.viewportY - was !== lines) Object.assign(g, { shown: g.applied, target: g.applied, speed: 0 }); // the end of the buffer: nothing more that way
    }
    if (!alt) { // the picture never goes past the first or the last line
      const buffer = g.term.buffer.active;
      if (buffer.viewportY >= buffer.baseY && g.shown > g.applied) Object.assign(g, { shown: g.applied, target: Math.min(g.target, g.applied), speed: Math.min(g.speed, 0) });
      if (buffer.viewportY <= 0 && g.shown < g.applied) Object.assign(g, { shown: g.applied, target: Math.max(g.target, g.applied), speed: Math.max(g.speed, 0) });
    }
    g.screen = target.screen;
    g.row = row;
    shiftNow(g);
  }
  // The rows layers moved by the part of a line the picture is off from the lines xterm has drawn (renderShift), only in the normal buffer, with motion, and
  // with no selection or mouse ball out; 0 otherwise.
  function shiftNow(g) {
    if (!g.screen) return;
    const buffer = g.term.buffer.active;
    const free = buffer.type !== 'alternate' && !reducedMotion() && !drag && !g.term.hasSelection();
    shiftRows(g, free ? renderShift(g.rendered, buffer.viewportY, g.shown - g.applied) * g.row : 0);
  }
  // One frame of the loop. It goes on while there is distance left (the fling, the shown position short of the target, lines not sent yet) and ends when
  // the target is reached (within SMOOTH.rest px), when the end of the buffer is hit, when the page is hidden and when the terminal went away. A finger that
  // is still on the handle keeps the position, as it is; once it is off, the last fraction of a line eases to the nearest line, so the rows layer is at 0.
  function glideFrame() {
    const g = smooth;
    if (!g) return;
    g.frame = 0;
    const target = scrollTarget(g);
    if (!target || document.hidden) {
      glideEnd();
      if (!target && hold && hold.scroll) cancelHold();
      return;
    }
    const now = performance.now();
    glideStep(g, target, Math.min(now - g.last, FRAME_MAX_MS));
    g.last = now;
    const lines = splitShown(g.shown, g.applied).lines;
    if (!g.speed && g.shown === g.target && !lines) {
      // The wheel's ribs settle first (a few frames), then the loop sleeps or ends.
      if (g.finger) { if (!g.turn) return; } // held: the loop sleeps until the finger moves again
      else if (g.shown === g.applied || g.term.buffer.active.type === 'alternate' || reducedMotion()) { if (!g.turn) { glideEnd(); return; } }
      else g.target = g.applied; // the finger is off: the last fraction of a line eases away
    }
    g.frame = requestAnimationFrame(glideFrame);
  }
  // The wheel of the study bubble ("The wheel and the ball" in docs/design/study-spelling.md): the finger's travel turns it, one step for each SPIN_STEP px: down
  // skips the word, up goes back to the previous one; the terminal does not scroll.
  const SPIN_STEP = 36;
  function startSpin(at) {
    hold.spin = { last: at.y };
    handle.dataset.state = 'scroll';
    hideHint();
  }
  function spinMove(at) {
    const spin = hold.spin;
    const dy = at.y - spin.last;
    if (Math.abs(dy) < SPIN_STEP) return;
    spin.last = at.y;
    if (dy > 0) study.skip(); else study.back();
  }
  function startScroll(at, t) {
    const geo = handleGeometry();
    if (!geo) { cancelHold(); return; }
    const now = performance.now();
    hold.scroll = { term: geo.target.term, last: at.y, samples: addSample([], at.y, t), seen: now, stale: false, watch: 0 };
    hold.scroll.watch = setInterval(scrollCheck, SCROLL_CHECK_MS);
    glideOf(geo.target.term).finger = true;
    handle.dataset.state = 'scroll';
    hideHint();
  }
  function scrollMove(at, t) {
    const sc = hold.scroll;
    sc.seen = performance.now();
    if (sc.stale) { // the finger moves again after a stale pause: from here, with no jump
      Object.assign(sc, { stale: false, last: at.y, samples: [] });
      handle.dataset.state = 'scroll';
      handle.dataset.touch = '';
      glideOf(sc.term).finger = true; // its smooth scroll ended when the finger went stale
    }
    sc.samples = addSample(sc.samples, at.y, t);
    const dy = at.y - sc.last;
    sc.last = at.y;
    if (dy && !scrollBy(sc, wheelContent(dy))) cancelHold();
  }
  // Every SCROLL_CHECK_MS while a finger scrolls: the terminal is still the one of the touch, and a finger with no pointer event for STALE_MS stops
  // the scrolling and the disc goes back to rest (the next move of the same finger brings it back).
  function scrollCheck() {
    const sc = hold && hold.scroll;
    if (!sc) return;
    if (!scrollTarget(sc)) { cancelHold(); return; }
    if (!sc.stale && performance.now() - sc.seen > STALE_MS) {
      sc.stale = true;
      handle.dataset.state = 'idle';
      delete handle.dataset.touch;
      if (smooth && smooth.term === sc.term) { smooth.finger = false; glideWake(smooth); }
    }
  }
  // The finger is off (`lifted`: it was lifted, not cancelled): a fast lift goes on as a fling, any other end just stops (and the last fraction of a line
  // eases away).
  function endScroll(sc, lifted) {
    clearInterval(sc.watch);
    handle.dataset.state = 'idle';
    const g = smooth;
    if (!g || g.term !== sc.term) return;
    g.finger = false;
    if (lifted && !sc.stale && scrollTarget(sc)) g.speed = flingStart(fingerSpeed(sc.samples));
    glideWake(g);
  }

  // ── The first-time hint (next to the handle) ──
  function hideHint() {
    clearTimeout(hintTimer);
    hintTimer = 0;
    hint.style.display = 'none';
  }
  function showHint(geo) {
    hinted = true;
    localSet(HINT_KEY, 'shown');
    const box = rectOf(bar);
    hintText.textContent = t(HINT_TEXT);
    hint.style.display = 'flex';
    // Above the handle (below it when there is no room above), centred on it as far as the terminal's area allows.
    const width = hint.offsetWidth || 318;
    const height = hint.offsetHeight || 44; // 44px on one line, taller when it wraps
    const at = (box.left + box.right) / 2;
    hint.style.right = 'auto';
    hint.style.left = `${Math.max(geo.area.left + 8, Math.min(geo.area.right - width - 8, at - width / 2))}px`;
    const above = box.top - height - 4;
    hint.style.top = `${above >= geo.area.top + 4 ? above : Math.min(geo.area.bottom - height - 4, box.bottom + 4)}px`;
    hintTimer = setTimeout(hideHint, HINT_MS);
  }
  function check() {
    watchBox();
    const geo = placeHandle();
    // A terminal that went away while the finger was still.
    if (drag) { if (!same()) cancel(); return; }
    if (hinted || hold || glide || !geo || handle.style.display === 'none') return;
    showHint(geo);
  }

  // Test hook: whether the handle is scrolling now (a finger turns it, or a fling goes on).
  window.__h5HandleScrolling = () => Boolean((hold && hold.scroll && !hold.scroll.stale) || (smooth && (smooth.speed || smooth.frame)));
  // Test hook: the smooth scroll's state, null when there is none: whether its loop runs and where the shown position and the target are (lines).
  window.__h5HandleGlide = () => (smooth ? { loop: smooth.frame !== 0, shown: smooth.shown, target: smooth.target, applied: smooth.applied, turn: smooth.turn, rendered: smooth.rendered, shifted: smooth.shifted } : null);
  document.addEventListener('pointerdown', touched, true);
  window.addEventListener('pagehide', away);
  window.addEventListener('blur', blurred);
  document.addEventListener('visibilitychange', hidden);
  const timer = setInterval(check, RECHECK_MS);
  for (const [type, handler] of handleEvents) handle.addEventListener(type, handler, { passive: false });
  const unsubscribe = ui.subscribe ? ui.subscribe(schedulePlace) : () => {};
  const vv = window.visualViewport;
  window.addEventListener('resize', schedulePlace);
  window.addEventListener(OPTIONS_EVENT, schedulePlace); // an option of the handle changed (hidden, shown again)
  window.addEventListener(OPTIONS_EVENT, idleOptions); // "Fade when idle"
  document.addEventListener('visibilitychange', idleHidden);
  idleHidden();
  if (vv) { vv.addEventListener('resize', schedulePlace); vv.addEventListener('scroll', schedulePlace); }
  setState('idle');
  setRing(0);
  const stopStudy = watchStudy(ui); // the agent comes first: the bubble gives way to the agent of the shown session, it never opens by itself (study-store.mjs)
  ball.style.display = 'none';
  tail.style.display = 'none';
  hint.style.display = 'none';
  handle.style.display = 'none';
  handle.dataset.state = 'idle';
  showMovePill(null);
  check();
  return {
    dispose() {
      stopStudy();
      study.close();
      cancel();
      settle();
      hideHint();
      reportGesture('none');
      document.removeEventListener('pointerdown', touched, true);
      window.removeEventListener('pagehide', away);
      window.removeEventListener('blur', blurred);
      document.removeEventListener('visibilitychange', hidden);
      clearInterval(timer);
      cancelHold();
      glideEnd();
      cancelAnimationFrame(placing);
      if (sizes) sizes.disconnect();
      for (const [type, handler] of handleEvents) handle.removeEventListener(type, handler);
      unsubscribe();
      window.removeEventListener('resize', schedulePlace);
      window.removeEventListener(OPTIONS_EVENT, schedulePlace);
      window.removeEventListener(OPTIONS_EVENT, idleOptions);
      document.removeEventListener('visibilitychange', idleHidden);
      if (idleWatch) idleWatch.disconnect();
      stopIdleStudy();
      idle.dispose();
      if (vv) { vv.removeEventListener('resize', schedulePlace); vv.removeEventListener('scroll', schedulePlace); }
      delete window.__h5HandleScrolling;
      delete window.__h5HandleGlide;
    },
  };
}

// The colours of the slate disc with its light ring (and the wheel of the handle): `theme.mouseHandle`, shared by the handle and the ball (Disc below).
// `fill` is the disc's own; the ring and the wheel are always opaque.
const discStyle = theme => {
  const look = theme.mouseHandle;
  return {
    '& .h5-mouse-disc': { fill: look.disc, fillOpacity: look.discRest },
    '& .h5-mouse-disc-ring': { fill: 'none', stroke: look.ring },
    '& .h5-mouse-disc-light': { fill: look.ring },
    '& .h5-mouse-disc-outline': { fill: look.outline },
    '& .h5-mouse-disc-body': { fill: look.wheel },
    '& .h5-mouse-disc-rib': { stroke: look.outline, strokeLinecap: 'round' },
    '& .h5-mouse-disc-move': { fill: 'none', stroke: theme.palette.primary.main, display: 'none' },
  };
};
// The ball that comes out of the handle: the same disc (the Android floating ball scaled to 52px, no wheel in the middle), in the notice blue, opaque,
// with the button down. The dwell ring fills around it.
const BALL = theme => ({
  position: 'fixed', left: 0, top: 0, zIndex: theme.zIndex.speedDial, width: BALL_SIZE, height: BALL_SIZE, boxSizing: 'border-box',
  display: 'none', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', transformOrigin: 'center', // shown by control()
  transition: 'none',
  ...discStyle(theme),
  '& .h5-mouse-disc-svg': { display: 'block', overflow: 'visible' },
  '&[data-state="pressed"] .h5-mouse-disc': { fill: theme.palette.notice.main, fillOpacity: 1 },
  '&[data-state="glide"]': { transition: theme.transitions.create(['transform', 'opacity'], { duration: GLIDE_MS, easing: theme.transitions.easing.easeIn }) },
  '& .h5-mouse-ball-ring': { position: 'absolute', left: -6, top: -6, width: 64, height: 64, overflow: 'visible', pointerEvents: 'none', transform: 'rotate(-90deg)' },
  '& .h5-mouse-ball-ring circle': { fill: 'none', stroke: theme.palette.primary.main, strokeWidth: 3, strokeDasharray: RING, strokeDashoffset: RING, opacity: 0 },
  [REDUCED]: { '&[data-state="glide"]': { transition: 'none' } },
});
const OVERLAY = theme => ({
  position: 'fixed', left: 0, top: 0, width: '100%', height: '100%', zIndex: theme.zIndex.speedDial, pointerEvents: 'none', overflow: 'visible', display: 'none',
  color: theme.palette.common.white,
  '&[data-state="stretch"], &[data-state="drag"], &[data-state="pressed"]': { display: 'block' },
  '&[data-state="pressed"]': { color: theme.palette.primary.main },
  '& .h5-mouse-ball-line': { stroke: alpha(theme.palette.common.white, 0.45), strokeWidth: 1.5, strokeDasharray: '3 4' },
  '& .h5-mouse-ball-tail': { stroke: alpha(theme.mouseHandle.disc, theme.mouseHandle.discRest), strokeLinecap: 'round' }, // the stretched handle: the disc's slate
  '& .h5-mouse-pointer-fill': { fill: 'currentColor' },
  '& .h5-mouse-ball-outline': { fill: theme.palette.common.black, stroke: theme.palette.common.black, strokeLinejoin: 'round' },
});
// The status pill: centred at the top of the terminal while the ball is out, never taking a touch.
const STATUS_PILL = theme => ({
  position: 'fixed', left: '50%', transform: 'translateX(-50%)', zIndex: theme.zIndex.speedDial, minHeight: 32, boxSizing: 'border-box', display: 'none', alignItems: 'center', px: 2,
  borderRadius: '16px', pointerEvents: 'none', whiteSpace: 'nowrap', maxWidth: 'calc(100vw - 32px)', ...theme.typography.body2,
  '&[data-status="wait"]': { color: theme.palette.text.secondary },
  '&[data-status="page"], &[data-status="program"]': { bgcolor: theme.palette.notice.main, color: theme.palette.notice.contrastText },
});
// The first-time hint: a pill above the handle (below it when there is no room), never taking a touch.
const HINT = theme => ({
  position: 'fixed', zIndex: theme.zIndex.speedDial, minHeight: 44, boxSizing: 'border-box', display: 'none', alignItems: 'center', gap: 1, px: 2, py: 0.5,
  borderRadius: '22px', pointerEvents: 'none', maxWidth: 'calc(100vw - 32px)', ...theme.typography.body2,
});
// The mouse handle: a touch box with the drawn disc inside it (the Android floating ball's Wheel form: a slate disc, a light ring, a scroll
// wheel; the colours are `theme.mouseHandle`, no elevation shadow). The disc is 80% opaque at rest; while a finger or a mouse is on it (a scroll, a pull
// of the ball, a move) it is opaque and a touch lighter, and while it is moved it is 1.1 times larger with a 2px primary ring on its rim. It never
// moves while it scrolls, and it stays where the finger left it after a move.
// Drawn inside #h5-app (a portal), so it layers with the page's own parts: z-index 2 in that stacking context, over the terminal but under the bottom bar (3) with its
// saved commands menu over the terminal, the copy bar (3) and everything MUI layers (menus, drawers, dialogs, notices); the ball, its cursor and
// the pills stay at speedDial.
const HANDLE_BOX = theme => ({
  position: 'fixed', left: 0, top: 0, zIndex: 2, width: HANDLE.hitWidth, height: HANDLE.hitHeight, display: 'none',
  touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', WebkitTapHighlightColor: 'transparent',
  // The disc takes no touch itself, the box around it does.
  '& .h5-mouse-handle-bar': { position: 'absolute', width: HANDLE.width, height: HANDLE.height, display: 'block', lineHeight: 0, pointerEvents: 'none', transformOrigin: 'center' },
  '& .h5-mouse-disc-svg': { display: 'block', overflow: 'visible' },
  ...discStyle(theme),
  '&[data-touch] .h5-mouse-disc, &[data-mouse] .h5-mouse-disc, &[data-state="move"] .h5-mouse-disc': { fill: theme.mouseHandle.touched, fillOpacity: 1 },
  '&[data-state="move"] .h5-mouse-disc-move': { display: 'inline' },
  '&[data-state="fan"] .h5-mouse-handle-bar': { visibility: 'hidden' }, // the fan's open ring stands in the disc's place
  '&[data-idle]': { opacity: IDLE_OPACITY }, // untouched for a while: idle-fade.mjs (opacity only: the handle takes touches as before)
  // Study mode (the fan's Study button on): a blue-tinted disc and wheel, no light ring (the progress ring of StudyHandle.jsx takes its place).
  '&[data-study] .h5-mouse-disc': { fill: theme.mouseHandle.study.disc, fillOpacity: 1 },
  '&[data-study] .h5-mouse-disc-ring, &[data-study] .h5-mouse-disc-light': { display: 'none' },
  '&[data-study] .h5-mouse-disc-body': { fill: theme.mouseHandle.study.wheel },
  '&[data-study] .h5-mouse-disc-rib': { stroke: theme.mouseHandle.study.ring },
});
const MOVE_PILL = theme => ({
  position: 'fixed', zIndex: theme.zIndex.speedDial, minHeight: 44, boxSizing: 'border-box', display: 'none', alignItems: 'center',
  justifyContent: 'center', px: 2, borderRadius: '22px', pointerEvents: 'none', textAlign: 'center', ...theme.typography.body2,
});
// The disc's drawing (HANDLE_LOOK, the Android ball's numbers), shared by the handle and the ball: `size` px across (the drawing scales with it), its origin in
// the middle: the disc, the light ring and, with `wheel`, the wheel from the back to the front (dark outline shapes, light tabs and rims, the slate body) with
// its five ribs; `moveRing` adds the move mode's ring (shown only while the handle is moved).
const WHEEL_CLASS = { outline: 'h5-mouse-disc-outline', ring: 'h5-mouse-disc-light', wheel: 'h5-mouse-disc-body' };
function Disc({ size, wheel = false, moveRing = false }) {
  const look = HANDLE_LOOK;
  const box = 2 * look.radius;
  return (
    <svg className="h5-mouse-disc-svg" width={size} height={size} viewBox={`${-look.radius} ${-look.radius} ${box} ${box}`} aria-hidden="true" focusable="false">
      {wheel && (
        <defs>
          <clipPath id="h5-mouse-disc-clip">
            <rect x={-look.body.halfWidth} y={-look.body.halfHeight} width={2 * look.body.halfWidth} height={2 * look.body.halfHeight} rx={look.body.corner} />
          </clipPath>
        </defs>
      )}
      <circle className="h5-mouse-disc" r={look.radius} />
      <circle className="h5-mouse-disc-ring" r={look.ringMiddle} strokeWidth={look.ring} />
      {wheel && look.wheel.map((shape, index) => (
        <rect key={index} className={WHEEL_CLASS[shape.fill]} x={-shape.halfWidth} y={-shape.halfHeight} width={2 * shape.halfWidth} height={2 * shape.halfHeight} rx={shape.corner} />
      ))}
      {wheel && (
        <g clipPath="url(#h5-mouse-disc-clip)">
          {ribLayout(0).map((rib, index) => (rib.scale > 0
            ? <line key={index} className="h5-mouse-disc-rib" x1={-look.ribHalf} x2={look.ribHalf} y1={rib.y} y2={rib.y} strokeWidth={look.ribWidth} strokeOpacity={1} />
            : <line key={index} className="h5-mouse-disc-rib" x1={-look.ribHalf} x2={look.ribHalf} y1={0} y2={0} strokeWidth={look.ribWidth} strokeOpacity={0} display="none" />))}
        </g>
      )}
      {moveRing && <circle className="h5-mouse-disc-move" r={look.radius} strokeWidth={look.moveRing} />}
    </svg>
  );
}
// The handle's name. It stays role="img": it has no keyboard action (keyboard users scroll with the keys and select with the copy view), so it is
// not announced as a button; the name says what a finger or a mouse can do with it.
const HANDLE_LABEL = 'Mouse handle, drag to scroll';
// The handle goes into the page's own layer (#h5-app, drawn by App.jsx before this chunk loads), or here when there is none.
const inPage = node => { const app = document.getElementById('h5-app'); return app ? createPortal(node, app) : node; };

// `state`: the store keys of App.jsx `BALL_KEYS` (`input` too: the study bubble takes the keyboard focus only on a computer). With the terminal covered or replaced it draws nothing; a finger and a mouse use it alike.
export function MouseBall({ state, ui }) {
  const covered = Boolean(state.empty) || Boolean(state.notebook || state.chat) || state.copyText !== null || isApp(state, 'maps') || isApp(state, 'learn');
  const live = !covered;
  const ball = useRef(null);
  const overlay = useRef(null);
  const line = useRef(null);
  const cursor = useRef(null);
  const ring = useRef(null);
  const tail = useRef(null);
  const hint = useRef(null);
  const hintText = useRef(null);
  const status = useRef(null);
  const handle = useRef(null);
  const bar = useRef(null);
  const movePill = useRef(null);
  const session = studySession(ui);
  const mark = useStudyMark(session); // the handle's look: Study mode tints the disc
  const fan = useRef(null); // HandleFan's door (open, hover, stay, close), filled when it is drawn
  useEffect(() => {
    if (!live) return undefined;
    const nodes = {
      ball: ball.current, overlay: overlay.current, line: line.current, cursor: cursor.current, ring: ring.current, tail: tail.current, hint: hint.current,
      hintText: hintText.current, status: status.current, handle: handle.current, bar: bar.current, movePill: movePill.current, fan,
    };
    const controller = control(nodes, ui);
    return () => controller.dispose();
  }, [live, ui]);
  if (!live) return null;
  return (
    <>
      {inPage(
        <Box ref={handle} id="h5-mouse-handle" role="img" aria-label={t(HANDLE_LABEL)} sx={HANDLE_BOX} data-study={mark.look === 'study' ? '' : undefined}>
          <span ref={bar} className="h5-mouse-handle-bar"><Disc size={HANDLE.width} wheel moveRing /><StudyMark session={session} /></span>
        </Box>,
      )}
      {inPage(<HandleFan api={fan} />)}
      <FanButtons ui={ui} />
      {inPage(<StudyBubble session={session} touch={state.input !== 'pointer'} focusBack={() => { if (ui.actions && ui.actions.focusTerminal) ui.actions.focusTerminal(); }} />)}
      {inPage(<StudyChip session={session} />)}
      <Paper ref={movePill} id="h5-mouse-handle-pill" role="status" elevation={6} sx={MOVE_PILL}>{t(MOVE_TEXT)}</Paper>
      <Box component="svg" ref={overlay} className="h5-mouse-ball-overlay" aria-hidden="true" focusable="false" sx={OVERLAY}>
        <line ref={tail} className="h5-mouse-ball-tail" />
        <line ref={line} className="h5-mouse-ball-line" />
        <g ref={cursor} className="h5-mouse-ball-cursor">
          <path d={POINTER.path} className="h5-mouse-ball-outline" strokeWidth={2 * POINTER.outline} />
          <path d={POINTER.path} className="h5-mouse-pointer-fill" />
        </g>
      </Box>
      <Box ref={ball} id="h5-mouse-ball" aria-hidden="true" sx={BALL}>
        <svg className="h5-mouse-ball-ring" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><circle ref={ring} cx="32" cy="32" r={RING_R} /></svg>
        <Disc size={BALL_SIZE} />
      </Box>
      <Paper ref={status} id="h5-mouse-ball-status" role="status" elevation={6} sx={STATUS_PILL} />
      <Paper ref={hint} id="h5-mouse-ball-hint" role="status" elevation={6} sx={HINT}>
        <span ref={hintText}>{t(HINT_TEXT)}</span>
      </Paper>
    </>
  );
}
