// T-Agent's own Claude Code ("Claude Code of T-Agent" in docs/design/agent-homes.md; lib/claude-managed.js), for the Settings section "Claude Code" of this computer:
//   GET  /api/claude-code          -> { pinned, installed_version, source, using, system_path, state, error?, overridden }
//   POST /api/claude-code/install  -> 202 { ...status }  installs the pinned version in the background (it takes a minute or more); the page asks GET until `state` is 'idle'
//   PUT  /api/claude-code { source: 'managed' | 'system' } -> { ...status }  which `claude` the sessions of T-Agent start
// `using` is what the next session starts: 'managed' (the install), 'system' (a `claude` found on this computer) or 'none'. `overridden`: the operator named CLAUDE_PATH or an
// absolute CLAUDE_CONFIG_DIR, which wins over this choice. A failed install keeps its English message in `error` until the next try. The answer never holds a secret.
const express = require('express');
const clientOrigin = require('../middleware/client-origin');
const managed = require('../lib/claude-managed');
const { makeFinder } = require('../lib/find-program');

function createClaudeCodeRouter(options = {}) {
  const home = options.home;
  const env = options.env || process.env;
  const systemFinder = options.systemFinder || makeFinder('claude', { envVar: 'CLAUDE_PATH' }); // without the managed copy: this is the system's
  const install = options.install || managed.install;
  let failure = '';
  let running = false; // this route's own install (a replaced `install` is not seen by lib/claude-managed.js)
  const router = express.Router();
  router.use(options.clientOrigin || clientOrigin, options.requireAuth || require('../middleware/auth'), express.json({ limit: '4kb' }));

  function status() {
    const own = managed.preferredPath({ home, env });
    const system = systemFinder.executablePath(env) || '';
    const state = running || managed.isInstalling() ? 'installing' : failure ? 'failed' : 'idle';
    return {
      pinned: managed.PINNED_VERSION,
      installed_version: managed.installedVersion({ home }),
      source: managed.sourceChoice({ home }),
      using: own ? 'managed' : system ? 'system' : 'none',
      system_path: system,
      state,
      ...(failure ? { error: failure } : {}),
      overridden: Boolean(env.CLAUDE_PATH || (env.CLAUDE_CONFIG_DIR && require('path').isAbsolute(env.CLAUDE_CONFIG_DIR))),
    };
  }
  const send = (res, code = 200) => { res.set('Cache-Control', 'no-store'); res.status(code).json(status()); };

  router.get('/', (req, res) => send(res));
  router.post('/install', (req, res) => {
    if (!running && !managed.isInstalling()) {
      failure = '';
      running = true;
      install({ home, env }).then(() => { failure = ''; }, error => { failure = error && error.message ? String(error.message).slice(0, 400) : 'Claude Code could not be installed.'; }).finally(() => { running = false; });
    }
    send(res, 202);
  });
  router.put('/', (req, res) => {
    try { managed.setSourceChoice(req.body && req.body.source, { home }); } catch (error) { return res.status(error.statusCode || 400).json({ error: error.message }); }
    return send(res);
  });
  return router;
}

module.exports = { createClaudeCodeRouter };
