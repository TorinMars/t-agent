// Waits for the headless browser scripts (scripts/test-*-browser.cjs). Not a test itself: the name stays outside the `test-*-browser.cjs` pattern of npm test.
// Wait for what the page does, never for a fixed time: a fixed sleep is longer than needed on an idle machine and too short on a loaded one (npm test
// runs four scripts at a time), which made taps land on a sheet that was still sliding in.

// No finite animation or transition is running: a sheet has finished sliding in, a dialog fading in, a menu growing. Call it after waiting for what the
// action shows (the sheet's first row, the dialog's first button): its transition has started by then. Endless animations (a spinner, a pulsing dot)
// are ignored, and so is the ripple of a pressed MUI button (550 ms, longer than the sheet or dialog itself, and it never moves anything).
async function settled(page, { timeout = 10000 } = {}) {
  await page.waitForFunction(() => !document.getAnimations().some(animation => {
    if (animation.playState !== 'running' || !animation.effect || animation.effect.getComputedTiming().iterations === Infinity) return false;
    const target = animation.effect.target;
    return !(target && target.closest && target.closest('.MuiTouchRipple-root'));
  }), null, { timeout });
}

// N animation frames have been drawn: what an action started in this frame (a class change, a transition, a scroll) has begun. Use it before `settled`.
async function frames(page, count = 2) {
  await page.evaluate(n => new Promise(resolve => { const tick = () => (--n > 0 ? requestAnimationFrame(tick) : resolve()); requestAnimationFrame(tick); }), count);
}

// What a short fixed sleep after an action stood for: the page has drawn the result and every finite animation or transition has ended (a list that
// slid, a sheet that closed, a menu that grew). A sleep for a time WINDOW of the page (a gesture window, a merge window) is not this: wait for that
// window by its own clock. A check that something does NOT happen keeps its fixed wait.
async function settledAfter(page, options) {
  await frames(page, 2);
  await settled(page, options);
}

// An element has stopped scrolling (a smooth scroll ended): its scroll position is the same on three frames in a row.
async function scrollRest(page, selector, { timeout = 10000 } = {}) {
  await page.waitForFunction(selector => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const now = `${el.scrollLeft},${el.scrollTop}`;
    el.__taScrollRun = el.__taScrollSeen === now ? (el.__taScrollRun || 0) + 1 : 0;   // three frames at the same place
    el.__taScrollSeen = now;
    return el.__taScrollRun >= 2;
  }, selector, { timeout, polling: 'raf' });
}

module.exports = { settled, frames, settledAfter, scrollRest };
