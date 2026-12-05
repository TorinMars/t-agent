// Preload of every test process that scripts/run-tests.js starts ("Runner gone" in docs/design/page-bundles-and-tests.md). Not a test itself: the
// runner passes it with `--require` (never through NODE_OPTIONS, which every program a test starts would inherit).
//
// The runner starts each test file in its own process group, so that a time limit can kill the whole group. The other side of that: a runner that
// dies without its own clean-up (SIGKILL, a closed terminal, a tool that ends the command after its time limit) leaves the group running for good,
// idle, holding ports and temporary folders, and shown as a running command by the agent that started it. This watchdog checks once a second that
// the runner (TA_TEST_RUNNER_PID) is still alive; once it is gone, it kills its own process group (a signal to pid 0), which holds the test file,
// its `node --test` children and every program they started without a group of their own.
'use strict';

const runner = Number(process.env.TA_TEST_RUNNER_PID);

if (Number.isSafeInteger(runner) && runner > 1 && runner !== process.pid) {
  const timer = setInterval(() => {
    try {
      process.kill(runner, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') {
        try { process.kill(0, 'SIGKILL'); } catch { /* nothing more can be done */ }
      }
    }
  }, 1000);
  timer.unref();
}
