'use strict';
// The plan windows of the account (plan usage bars, services/agent-usage.js), read from a Claude Code query that never runs a turn, and the path of the
// `claude` program that the English coach also uses (services/learn-coach-claude.js). They run on the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`).
const fs = require('fs');
const path = require('path');
const claudeManaged = require('./claude-managed');
const { claudeHome } = require('./claude-home');

// The `claude` program of this machine, or undefined (the SDK then falls back to the binary it ships with).
function executablePath(env = process.env) {
  const own = claudeManaged.preferredPath({ env }); // the copy T-Agent keeps itself, when there is one and the person did not switch it off
  if (own) return own;
  for (const dir of String(env.PATH || '').split(path.delimiter).concat([path.join(env.HOME || '', '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'])) {
    if (!dir) continue;
    const file = path.join(dir, 'claude');
    try { fs.accessSync(file, fs.constants.X_OK); return file; } catch { /* keep looking */ }
  }
  return undefined;
}

const loadSdk = () => import('@anthropic-ai/claude-agent-sdk');

// Runs `run(query)` on a query that never gets a prompt, and closes it afterwards.
async function withIdleQuery(deps, run, extra = {}) {
  const sdk = await (deps.loadSdk || loadSdk)();
  const idle = (async function* none() { await new Promise(() => {}); }());
  const query = sdk.query({
    prompt: idle,
    // The account is the one of T-Agent's sessions (the managed Claude home), so the plan bars and the sessions agree.
    options: { settingSources: [], env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome({ env: process.env, home: process.env.HOME }) }, ...extra, ...(deps.executable !== undefined ? { pathToClaudeCodeExecutable: deps.executable } : (executablePath() ? { pathToClaudeCodeExecutable: executablePath() } : {})) },
  });
  try { return await run(query); } finally { query.close(); }
}

// The plan windows of the account (5 hours, 7 days), read from a query that never runs a turn. The usage call is marked experimental in the SDK, so
// any failure (an SDK without it, an API-key or third-party account where plan limits do not apply) gives no limits instead of an error.
async function loadLimits({ deps = {} } = {}) {
  return withIdleQuery(deps, async query => {
    if (typeof query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET !== 'function') return [];
    const usage = await query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
    const windows = (usage && usage.rate_limits_available && usage.rate_limits) || {};
    return [['five_hour', '5h'], ['seven_day', '7d']].flatMap(([key, label]) => {
      const entry = windows[key];
      if (!entry || !Number.isFinite(entry.utilization)) return [];
      const resetsAt = entry.resets_at ? Date.parse(entry.resets_at) : NaN; // utilization is already a percent here
      return [{ id: label, label, usedPercent: entry.utilization, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null }];
    });
  });
}

module.exports = { executablePath, loadLimits };
