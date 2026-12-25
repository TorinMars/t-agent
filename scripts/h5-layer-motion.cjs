// What the browser tests share about a surface that comes down from the top and goes back up: the frames of the moving element while something is done.
const assert = require('node:assert/strict');

// The runner gives a browser script reduced motion unless its source names `reducedMotion` (test-browser-preload.cjs): a script that measures with this
// helper must name it.
// Records `selector` on every frame for `ms` while `act` runs: its top, and the opacity it is seen with (its own times its ancestors').
async function travel(page, selector, act, ms = 900) {
  await page.evaluate(([query, time]) => {
    window.__travel = [];
    window.__travelDone = false;
    const end = performance.now() + time;
    const step = () => {
      const el = document.querySelector(query);
      if (el && getComputedStyle(el).visibility !== 'hidden') {
        let opacity = 1;
        for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        window.__travel.push({ top: Math.round(el.getBoundingClientRect().top), opacity: Math.round(opacity * 100) / 100 });
      }
      if (performance.now() < end) requestAnimationFrame(step);
      else window.__travelDone = true;
    };
    step();
  }, [selector, ms]);
  await act();
  await page.waitForFunction(() => window.__travelDone);
  return page.evaluate(() => window.__travel);
}

const tops = frames => frames.map(frame => frame.top).join(' ');
// It comes down from above the screen to `at`, without a fade.
async function opensFromTop(page, selector, act, label, at = 0) {
  const frames = await travel(page, selector, act, 1500);
  assert.ok(frames.length > 3 && frames[0].top < -100 && frames.some(f => f.top > frames[0].top + 20 && f.top < at - 20), `${label}: comes down from the top (${tops(frames)})`);
  assert.ok(Math.abs(frames.at(-1).top - at) <= 1, `${label}: ends in its place (${tops(frames)})`);
  assert.ok(frames.every(f => f.opacity === 1), `${label}: no fade while it comes`);
}
// It goes back up and is still there while it does.
async function closesToTop(page, selector, act, label, ms) {
  const frames = await travel(page, selector, act, ms);
  assert.ok(frames.length > 3 && frames.some(f => f.top < -100) && frames.some(f => f.top < -20 && f.top > -700), `${label}: goes back up (${tops(frames)})`);
  assert.ok(frames.every(f => f.opacity === 1), `${label}: no fade while it goes`);
}

module.exports = { travel, opensFromTop, closesToTop };
