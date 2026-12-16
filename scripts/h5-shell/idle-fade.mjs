// The idle fade of the mouse handle ("The handle fades when idle" in docs/design/page-terminal-mouse-ball.md): after IDLE_MS with no touch on the handle, no fan, no
// ball out, no scrolling or moving and no study bubble, the resting disc fades to IDLE_OPACITY; any touch of it restores it at once. Pure (no DOM, no React; the
// timer is given in, test/idle-fade.test.js runs it on a fake clock): one timer, set when the handle comes to rest and cleared by any activity; nothing polls, and no
// timer runs while the option is off, a finger is on the handle or the page is hidden.
//   activity()     a touch of the handle, the fan opening, the study bubble: restores the disc at once and starts the wait again
//   setBusy(on)    something holds the handle (a finger, the fan, the ball, a scroll, a move, the study bubble): on restores and stops the wait, off starts it
//   setEnabled(on) the option "Fade when idle": off restores and stops the wait
//   setHidden(on)  the page is hidden: the wait stops (nothing would be seen); the disc keeps what it had
// `onChange(faded)` is called whenever the disc has to change (true: fade, false: restore). Only the state is decided here; the opacity and its short motion are
// MouseBall.jsx's (motion.mjs `play`).
export const IDLE_MS = 3000;
export const IDLE_OPACITY = 0.35;

export function createIdleFade({ set, clear, onChange, delay = IDLE_MS, enabled = true }) {
  let on = Boolean(enabled);
  let hidden = false;
  let busy = false;
  let faded = false;
  let timer = null;
  const stop = () => { if (timer !== null) { clear(timer); timer = null; } };
  const arm = () => {
    stop();
    if (on && !hidden && !busy && !faded) timer = set(fire, delay);
  };
  function fire() {
    timer = null;
    if (!on || hidden || busy || faded) return;
    faded = true;
    onChange(true);
  }
  function restore() {
    if (!faded) return;
    faded = false;
    onChange(false);
  }
  return {
    activity() { stop(); restore(); arm(); },
    setBusy(next) {
      const value = Boolean(next);
      if (value === busy) return;
      busy = value;
      if (busy) { stop(); restore(); } else arm();
    },
    setEnabled(next) {
      const value = Boolean(next);
      if (value === on) return;
      on = value;
      if (!on) { stop(); restore(); } else arm();
    },
    setHidden(next) {
      const value = Boolean(next);
      if (value === hidden) return;
      hidden = value;
      if (hidden) stop(); else arm();
    },
    isFaded: () => faded,
    isWaiting: () => timer !== null,
    dispose() { stop(); },
  };
}
