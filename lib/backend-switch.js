// The switch of the backend of a running session ("Switch" in docs/design/agent-backends.md). STUB of the base branch: package C (bk-c-switch) builds it.
//   createBackendSwitch(deps) -> { options(taskId, id), run(taskId, id, body) }
// `options` answers GET …/terminals/:id/backends, `run` POST …/terminals/:id/backend; the contract of both answers is "Terminal routes" in that document.
// `deps` are injected by routes/terminal.js (the row, the live sessions, detachSession, endShells, backendConfig, pairAvailable, the activity state, …).
const notImplemented = name => Object.assign(new Error(`NOT_IMPLEMENTED: lib/backend-switch.js ${name}`), { code: 'NOT_IMPLEMENTED' });

function createBackendSwitch() {
  return {
    options() { throw notImplemented('options'); },
    run() { throw notImplemented('run'); },
  };
}

module.exports = { createBackendSwitch };
