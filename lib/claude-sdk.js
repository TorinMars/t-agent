'use strict';
// The plan windows of the account (plan usage bars, services/agent-usage.js), read from a Claude Code query that never runs a turn, and the path of the
// `claude` program that the English coach also uses (services/learn-coach-claude.js). They run on the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`).
const childProcess = require('child_process');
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

// The version of a `claude` program, '' when it cannot be told. From the package or the folder it lies in (the npm package, T-Agent's copy, the native
// installer), else from `--version`; kept per file until it changes.
const versions = new Map();
const versionInPath = file => {
  let dir = path.dirname(file);
  for (let i = 0; i < 4; i += 1, dir = path.dirname(dir)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (String(manifest.name).startsWith('@anthropic-ai/claude-code')) return String(manifest.version || '');
    } catch { /* no package file here */ }
  }
  // The native installer: .../claude/versions/<v>, on macOS .../claude/versions/bundles/<v>@<hash>/claude.app/...
  return (/[\\/]claude[\\/]versions[\\/](?:bundles[\\/])?(\d+\.\d+\.\d+)(?=$|[@\\/])/.exec(file) || [])[1] || '';
};
async function programVersion(executable, runAs = null) {
  let file;
  let key;
  try {
    file = fs.realpathSync(executable);
    key = `${file}:${fs.statSync(file).mtimeMs}`;
  } catch { return ''; }
  if (versions.has(key)) return versions.get(key);
  const version = versionInPath(file) || await new Promise(resolve => {
    childProcess.execFile(file, ['--version'], { timeout: 10_000, cwd: path.dirname(file), ...(runAs ? { uid: runAs.uid, gid: runAs.gid } : {}) },
      (error, stdout) => resolve(error ? '' : (/(\d+\.\d+\.\d+)/.exec(String(stdout)) || [])[1] || ''));
  });
  if (version) versions.set(key, version);
  return version;
}

// Runs `run(query)` on a query that never gets a prompt, and closes it afterwards.
async function withIdleQuery(deps, run, extra = {}) {
  // Through the export, so that a stand-in put there (the fake mode of the chat check) serves this query too.
  const sdk = await (deps.loadSdk || module.exports.loadSdk)();
  const idle = (async function* none() { await new Promise(() => {}); }());
  const query = sdk.query({
    prompt: idle,
    // The account is the one of T-Agent's sessions (the managed Claude home), so the plan bars and the sessions agree.
    options: { settingSources: [], env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome({ env: process.env, home: process.env.HOME }) }, ...extra, ...(deps.executable !== undefined ? { pathToClaudeCodeExecutable: deps.executable } : (executablePath() ? { pathToClaudeCodeExecutable: executablePath() } : {})) },
  });
  try { return await run(query); } finally { query.close(); }
}

// Why a plan limits reading failed, as the `code` of the error `loadLimits` throws ("States and reasons" in docs/design/plan-usage.md): the engine could
// not reach Anthropic (a connection error, a time-out, DNS, a 403 from a blocked route, a 5xx, an answer that is not the expected JSON), the login is
// missing or refused, or anything else. The message of the SDK's error comes from the `claude` program and may hold detail; only the code leaves this file.
const USAGE_NETWORK = 'USAGE_NETWORK';
const USAGE_SIGNED_OUT = 'USAGE_SIGNED_OUT';
const USAGE_FAILED = 'USAGE_FAILED';
const SIGNED_OUT_TEXT = /not (logged|signed) in|log ?in required|run \/?login|authenticat|unauthori[sz]ed|invalid api key|\b401\b/i;
const NETWORK_TEXT = new RegExp([
  'ECONN(?:REFUSED|RESET|ABORTED)', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPIPE', 'UND_ERR',
  'fetch failed', 'socket hang up', 'network', 'time(?:d)?[ -]?out', 'getaddrinfo', '\\bdns\\b', 'connect(?:ion)? (?:error|refused|reset|closed|failed)', 'unable to connect', 'could not connect',
  'proxy', 'tunnel', 'certificate', '\\b(?:tls|ssl)\\b', '\\b403\\b', 'forbidden', '\\b(?:http|status|error|code)\\W{0,3}5\\d\\d\\b', 'bad gateway', 'service unavailable', 'gateway',
  'unexpected (?:token|end of json|response)', 'not valid json', 'invalid json', 'json\\b.*\\bparse', 'unexpected html', '<!doctype', 'overloaded',
].join('|'), 'i');
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPIPE']);

function classifyUsageError(error) {
  const text = String((error && error.message) || error || '');
  const code = String((error && (error.code || error.errorCode)) || '');
  if (code === USAGE_NETWORK || code === USAGE_SIGNED_OUT || code === USAGE_FAILED) return code;
  if (SIGNED_OUT_TEXT.test(text)) return USAGE_SIGNED_OUT;
  if (NETWORK_CODES.has(code) || NETWORK_TEXT.test(text) || NETWORK_TEXT.test(code)) return USAGE_NETWORK;
  return USAGE_FAILED;
}

// The error of a failed reading: `code` says why. The message keeps a short, cleaned piece of the cause for the log (no URL, no long token-like string);
// it is never shown on the page ("States and reasons" in docs/design/plan-usage.md).
function usageError(code, cause) {
  const detail = String((cause && cause.message) || cause || '').replace(/https?:\/\/\S+/gi, '<url>').replace(/[A-Za-z0-9_\-.=+/]{24,}/g, '<x>').replace(/\s+/g, ' ').trim().slice(0, 160);
  const error = new Error(`Plan usage could not be read (${code.replace('USAGE_', '').toLowerCase()})${detail ? `: ${detail}` : ''}`);
  error.code = code;
  return error;
}

// The plan windows of the account (5 hours, 7 days), read from a query that never runs a turn. The usage call is marked experimental in the SDK.
// Three outcomes: no limits (`[]`: an SDK without the call, or an answer that says plan limits do not apply, an API-key or third-party account), the
// windows, or a thrown error with `code` USAGE_NETWORK / USAGE_SIGNED_OUT / USAGE_FAILED (`classifyUsageError`). The SDK throws a plain Error whose
// message is the error text of the `claude` program (control request "get_usage"; a closed query or an exited program throws too); it answers
// `rate_limits_available: false` for an API key AND for a signed-out login, so `subscription_type` (set from the stored login of a plan account) tells a
// plan account whose limits could not be fetched (the network) from an account that has no plan.
async function loadLimits({ deps = {} } = {}) {
  return withIdleQuery(deps, async query => {
    if (typeof query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET !== 'function') return [];
    let usage;
    try {
      usage = await query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
    } catch (error) { throw usageError(classifyUsageError(error), error); }
    if (!usage || typeof usage !== 'object') throw usageError(USAGE_NETWORK, 'the usage answer is not the expected JSON');
    if (!usage.rate_limits_available) {
      if (typeof usage.subscription_type === 'string' && usage.subscription_type.trim()) throw usageError(USAGE_NETWORK, 'a plan account answered without plan limits');
      return [];
    }
    const windows = usage.rate_limits || {};
    return [['five_hour', '5h'], ['seven_day', '7d']].flatMap(([key, label]) => {
      const entry = windows[key];
      if (!entry || !Number.isFinite(entry.utilization)) return [];
      const resetsAt = entry.resets_at ? Date.parse(entry.resets_at) : NaN; // utilization is already a percent here
      return [{ id: label, label, usedPercent: entry.utilization, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null }];
    });
  });
}

module.exports = { executablePath, loadSdk, programVersion, loadLimits, classifyUsageError, USAGE_NETWORK, USAGE_SIGNED_OUT, USAGE_FAILED };
