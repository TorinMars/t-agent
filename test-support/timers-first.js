'use strict';
// Loaded with `node -r` (NODE_OPTIONS) by a test: a timer of 0 ms is always due before the next immediate, as it is by chance on a busy machine. What must
// be in place before a server acts has to be there without waiting for an immediate.
const timers = require('node:timers');
for (const holder of [timers, globalThis]) {
  const real = holder.setTimeout;
  const slow = function (run, ms, ...rest) {
    const timer = real.call(this, run, ms, ...rest);
    if (!ms) for (const end = Date.now() + 3; Date.now() < end;);
    return timer;
  };
  Object.assign(slow, real);
  holder.setTimeout = slow;
}
