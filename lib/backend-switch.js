// The switch of the backend of a running session ("Switch" in docs/design/agent-backends.md): the same Claude or Codex conversation continues on Official,
// DeepSeek or GLM. The CLI is restarted with resume on the same terminal row (same id, name, place, directory, Recent entry), and the new shell is started at
// once on the server, so a failure is in the answer. All the machinery of routes/terminal.js is injected, so this file is plain logic.
//   createBackendSwitch(deps) -> { options(taskId, id), run(taskId, id, body) }   (both async; options answers GET …/backends, run answers POST …/backend)
//   carryOf(agent, from, to, hasSession) -> 'resume' | 'fork' | 'fresh'                  how the conversation goes on ("Codex across providers" in docs/design/agent-backends.md)
//   errorBody(error) -> { error, message?, reason?, state? }                      (the JSON of a failed route: tasks.js and the Engine route both use it)
//
// deps (every call takes the task id and the terminal id as given by the route):
//   row(taskId, id)            -> { agent, backend, agent_session_id } | null      the terminal's row; null: no such row (or the default terminal)
//   backendConfig(taskId, b)   -> config                                            throws 409 <ID>_KEY_MISSING (with `detail`) when the provider has no usable key
//   keySet(taskId, b)          -> boolean                                           optional; default: backendConfig does not throw
//   pairAvailable(agent, b)    -> null | true | { reason, message }                 synchronous; a pair that cannot run on this engine now (the Codex version)
//   live(taskId, id)           -> null | { state: 'running' | 'done' | 'idle', awaiting: boolean }   the live shell's activity; null: no live shell
//   resumable(taskId, id)      -> boolean                                           the row names a session whose file exists (binds a Codex session first)
//   startDir(taskId, id)       -> { workDir, dirWarning }                           throws when no directory can be used
//   setBackend(taskId, id, b)  -> void                                              writes the row (null: Official)
//   dropPending(taskId, id)    -> void                                              forgets a first-start command that was never typed
//   detach(taskId, id, reason) -> session | null;  endShells(list);  ended(session) -> Promise (the old shell is gone, or a time limit)
//   start(taskId, id, dir)     -> { startupError? }                                 starts the shell now (getOrCreateSession)
//   forget(taskId, id)         -> previous | null                                   optional; Codex back to Official: the row starts a fresh conversation (no session id)
//   restore(taskId, id, prev)  -> void                                              optional; puts what `forget` took back
//   follow(taskId, id)         -> Promise                                           optional; Codex fork: waits briefly until the row is bound to the new thread
const registry = require('./agent-backends');

const FAIL = 'BACKEND_SWITCH_FAILED';
const error = (code, statusCode, extra = {}) => Object.assign(new Error(code), { statusCode, ...extra });
const labelOf = backend => (backend ? registry.BACKENDS[backend].label : 'Official');

// The JSON of a failed route. `message` is the readable English text (the error's `detail`), `reason` and `state` where the error has them.
function errorBody(failure) {
  return {
    // Only a code is passed on; any other message (a path, a system error) is not shown to the page.
    error: /^[A-Z0-9_]+$/.test(failure.message || '') ? failure.message : FAIL,
    ...(failure.detail ? { message: failure.detail } : {}),
    ...(failure.reason ? { reason: failure.reason } : {}),
    ...(failure.state ? { state: failure.state } : {}),
  };
}

// How the conversation of a row goes on when its backend changes. Claude resumes the same session on any backend. Codex keeps a thread under the provider it began on
// (a resume under another provider is refused), so it FORKS (a copy of the history in a new thread, the old one stays as an earlier session) onto DeepSeek or GLM, and
// starts a FRESH conversation back on Official (a fork onto Official cannot be made to use an Official model). Without a session everything starts fresh.
function carryOf(agent, from, to, hasSession) {
  if (!hasSession) return 'fresh';
  if (agent !== 'codex') return 'resume';
  return to ? 'fork' : 'fresh';
}

function createBackendSwitch(deps) {
  // The row of an agent terminal that can have a backend; INVALID_BACKEND (400) for any other, 404 for none.
  function agentRow(taskId, id) {
    const row = deps.row(taskId, id);
    if (!row) throw error('TERMINAL_NOT_FOUND', 404);
    if (!registry.AGENTS_WITH_BACKENDS.includes(row.agent)) throw error('INVALID_BACKEND', 400);
    return { ...row, backend: registry.isBackend(row.backend) ? row.backend : null };
  }
  const unavailable = (agent, backend) => {
    const verdict = deps.pairAvailable ? deps.pairAvailable(agent, backend) : null;
    if (!verdict || verdict === true) return null;
    return { reason: verdict.reason || 'BACKEND_UNAVAILABLE', message: verdict.message || `${labelOf(backend)} cannot run here now.` };
  };
  const keySet = (taskId, backend) => {
    if (deps.keySet) return Boolean(deps.keySet(taskId, backend));
    try { return Boolean(deps.backendConfig(taskId, backend)); } catch { return false; }
  };
  const configOrNull = (taskId, backend) => { try { return deps.backendConfig(taskId, backend) || null; } catch { return null; } };

  function activity(taskId, id) {
    const live = deps.live(taskId, id);
    if (!live) return { live: false, state: 'idle', busy: null };
    if (live.awaiting) return { live: true, state: 'waiting', busy: 'waiting' };
    if (live.state === 'running') return { live: true, state: 'running', busy: 'running' };
    return { live: true, state: live.state === 'done' ? 'done' : 'idle', busy: null };
  }

  // GET …/terminals/:id/backends
  async function options(taskId, id) {
    const row = agentRow(taskId, id);
    const act = activity(taskId, id);
    const list = [{ id: null, label: 'Official', available: true }];
    for (const backend of Object.keys(registry.BACKENDS)) {
      const spec = registry.BACKENDS[backend];
      const config = configOrNull(taskId, backend);
      const entry = { id: backend, label: spec.label };
      const defaults = spec[row.agent];
      entry.model = (row.agent === 'codex' ? config && config.codexModel : config && config.claudeModel) || defaults.model;
      entry.key_set = Boolean(config) || keySet(taskId, backend);
      if (spec.regions) entry.region = registry.regionOf(backend, config || {}).id;
      const missing = unavailable(row.agent, backend);
      entry.available = !missing;
      if (missing) Object.assign(entry, missing);
      list.push(entry);
    }
    const has = Boolean(deps.resumable(taskId, id));
    // What each choice does with the conversation: the dialog says it before the switch ("Codex across providers" in docs/design/agent-backends.md).
    for (const entry of list) entry.session = entry.id === row.backend ? (has ? 'resume' : 'fresh') : carryOf(row.agent, row.backend, entry.id, has);
    return { agent: row.agent, current: row.backend, state: act.state, session: has ? 'resume' : 'fresh', options: list };
  }

  // POST …/terminals/:id/backend { backend: null | 'official' | 'deepseek' | 'glm', force? }
  async function run(taskId, id, body) {
    const row = agentRow(taskId, id);
    if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'backend')) throw error('INVALID_BACKEND', 400);
    if (body.force !== undefined && typeof body.force !== 'boolean') throw error('INVALID_FORCE', 400);
    const to = registry.cleanBackend(row.agent, body.backend); // INVALID_BACKEND for an unknown id
    const from = row.backend;
    const answer = (changed, resumed) => ({ terminal_id: id, agent: row.agent, backend: to, changed, resumed });
    if (to === from) return answer(false, false);

    // 2. Everything that can fail is checked before anything is stopped.
    if (to) {
      deps.backendConfig(taskId, to); // 409 <ID>_KEY_MISSING
      const missing = unavailable(row.agent, to);
      if (missing) throw error('BACKEND_UNAVAILABLE', 409, { reason: missing.reason, detail: missing.message });
    }
    const dir = deps.startDir(taskId, id);

    // 3. Busy: a live shell that works or waits for an answer.
    const act = activity(taskId, id);
    if (act.busy && !body.force) {
      throw error('AGENT_BUSY', 409, { state: act.busy, detail: `${row.agent === 'codex' ? 'Codex' : 'Claude'} is working. Switching stops the current turn.` });
    }

    // 4. A Codex row without a session id binds one now; still none: the session starts fresh on the new backend (nothing exists to lose).
    const hasSession = Boolean(deps.resumable(taskId, id));
    const carry = carryOf(row.agent, from, to, hasSession);
    const resumed = carry !== 'fresh';

    // 5. The row, then the old shell (as "Restart session" does: the terminal stays in the live list). A first-start command that was never typed is dropped,
    // so the new shell types the resume command of the row's new backend.
    deps.setBackend(taskId, id, to);
    deps.dropPending(taskId, id);
    const forgotten = hasSession && carry === 'fresh' && deps.forget ? deps.forget(taskId, id) : null;
    const old = deps.detach(taskId, id, 'backend switch');
    if (old) { deps.endShells([old]); await deps.ended(old); }

    // 6. The new shell now, only when the terminal had one: a closed terminal starts on the new backend with its next connection, as it would on any restart.
    const done = () => ({ ...answer(true, resumed), ...(carry === 'fork' ? { forked: true } : {}) });
    if (!old) return done();
    const started = tryStart(taskId, id, dir);
    if (!started.startupError) {
      if (carry === 'fork' && deps.follow) { try { await deps.follow(taskId, id); } catch { /* the next listing binds the new thread */ } }
      return done();
    }

    // 7. It did not start: the row goes back, a shell is started on the old backend, and the person is told.
    deps.detach(taskId, id, 'backend switch failed'); // a half-started shell, if any
    deps.setBackend(taskId, id, from);
    if (forgotten && deps.restore) deps.restore(taskId, id, forgotten);
    deps.dropPending(taskId, id);
    const back = tryStart(taskId, id, dir);
    const tail = back.startupError ? `It could not be started again on ${labelOf(from)} either.` : `It is back on ${labelOf(from)}.`;
    throw error(FAIL, 500, { detail: `The session could not start on ${labelOf(to)}. ${tail}` });
  }

  function tryStart(taskId, id, dir) {
    try { return deps.start(taskId, id, dir) || {}; } catch (failure) { return { startupError: failure }; }
  }

  return { options, run };
}

module.exports = { createBackendSwitch, errorBody, carryOf };
