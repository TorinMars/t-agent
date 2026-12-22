// T-Agent's own Claude Code ("Claude Code of T-Agent" in docs/design/agent-homes.md; lib/claude-managed.js), for the Settings section "Claude Code" of this computer:
//   GET  /api/claude-code          -> { pinned, installed_version, source, using, system_path, state, error?, overridden, auto_update, update? }
//   POST /api/claude-code/install  -> 202 { ...status }  installs the pinned version in the background (it takes a minute or more); the page asks GET until `state` is 'idle'
//   PUT  /api/claude-code { source?: 'managed' | 'system', auto_update?: boolean } -> { ...status }  which `claude` the sessions of T-Agent start, and whether
//                                     T-Agent updates its copy by itself (lib/claude-managed-update.js)
// `using` is what the next session starts: 'managed' (the install), 'system' (a `claude` found on this computer) or 'none'. `overridden`: the operator named CLAUDE_PATH or an
// absolute CLAUDE_CONFIG_DIR, which wins over this choice. A failed install keeps its English message in `error` until the next try. `update` is there when the
// installed version differs from the pinned one: 'running', or 'pending' when T-Agent will install it by itself. The answer never holds a secret.
const express = require('express');
const clientOrigin = require('../middleware/client-origin');
const managed = require('../lib/claude-managed');
const { makeFinder } = require('../lib/find-program');
const { createUpdater, shared } = require('../lib/claude-managed-update');

function createClaudeCodeRouter(options = {}) {
  const home = options.home;
  const env = options.env || process.env;
  const systemFinder = options.systemFinder || makeFinder('claude', { envVar: 'CLAUDE_PATH' }); // without the managed copy: this is the system's
  // The server's routes share one updater; a test that replaces the home or `install` gets its own.
  const updater = options.updater || (options.home || options.env || options.install ? createUpdater({ home, env, install: options.install }) : shared());
  const router = express.Router();
  router.use(options.clientOrigin || clientOrigin, options.requireAuth || require('../middleware/auth'), express.json({ limit: '4kb' }));

  function status() {
    const own = managed.preferredPath({ home, env });
    const system = systemFinder.executablePath(env) || '';
    const failure = updater.failure();
    const installed = managed.installedVersion({ home });
    const state = updater.installing() ? 'installing' : failure ? 'failed' : 'idle';
    const update = !installed || installed === managed.PINNED_VERSION ? '' : state === 'installing' ? 'running' : updater.wanted() ? 'pending' : '';
    return {
      pinned: managed.PINNED_VERSION,
      installed_version: installed,
      source: managed.sourceChoice({ home }),
      using: own ? 'managed' : system ? 'system' : 'none',
      system_path: system,
      state,
      ...(failure ? { error: failure } : {}),
      overridden: managed.overridden(env),
      auto_update: managed.autoUpdate({ home }),
      ...(update ? { update } : {}),
    };
  }
  const send = (res, code = 200) => { res.set('Cache-Control', 'no-store'); res.status(code).json(status()); };

  router.get('/', (req, res) => send(res));
  router.post('/install', (req, res) => {
    if (!updater.installing()) updater.update().catch(() => { /* the status says why */ });
    send(res, 202);
  });
  router.put('/', (req, res) => {
    const { source, auto_update: auto } = req.body || {};
    try {
      if (auto !== undefined) managed.setAutoUpdate(auto, { home });
      if (source !== undefined || auto === undefined) managed.setSourceChoice(source, { home });
    } catch (error) { return res.status(error.statusCode || 400).json({ error: error.message }); }
    if (auto === true || source === 'managed') updater.recheck();
    return send(res);
  });
  return router;
}

module.exports = { createClaudeCodeRouter };
