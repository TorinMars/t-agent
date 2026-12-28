const { decryptToken } = require('../lib/token-crypto');
const { request } = require('./remote-client');

function remoteCredential(server, secret) {
  return decryptToken(server.token_cipher, secret);
}

async function getStatus(server, secret, requestFn = request) {
  return requestFn(server.base_url, '/v1/update/status', remoteCredential(server, secret));
}

async function check(server, secret, requestFn = request) {
  return requestFn(server.base_url, '/v1/update/check', remoteCredential(server, secret), {
    method: 'POST',
    body: {},
    // A Git install fetches first, so allow update-manager's 120 second limit.
    timeoutMs: 150_000,
  });
}

async function apply(server, secret, requestFn = request) {
  return requestFn(server.base_url, '/v1/update/apply', remoteCredential(server, secret), {
    method: 'POST',
    body: { confirm: true },
  });
}

// "Update all": the engine updates under its own idle rule. An engine older than the feature has no route: 501 UPDATE_WHEN_IDLE_UNSUPPORTED.
async function updateWhenIdle(server, secret, requestFn = request) {
  try {
    return await requestFn(server.base_url, '/v1/update/when-idle', remoteCredential(server, secret), { method: 'POST', body: { confirm: true }, timeoutMs: 150_000 });
  } catch (error) {
    if (error.message === 'REMOTE_HTTP_404') throw Object.assign(new Error('UPDATE_WHEN_IDLE_UNSUPPORTED'), { statusCode: 501 });
    throw error;
  }
}

// "Restart now": the engine restarts for code already on disk. An engine older than the route: 501 RESTART_UNSUPPORTED.
async function restart(server, secret, requestFn = request) {
  try {
    return await requestFn(server.base_url, '/v1/update/restart', remoteCredential(server, secret), { method: 'POST', body: { confirm: true } });
  } catch (error) {
    if (error.message === 'REMOTE_HTTP_404') throw Object.assign(new Error('RESTART_UNSUPPORTED'), { statusCode: 501 });
    throw error;
  }
}

function localVersion(status) {
  return status && (status.local_version || (status.local_manifest && status.local_manifest.app_version)) || null;
}

function syncServerVersion(database, serverId, status) {
  const version = localVersion(status);
  if (!version) return;
  database.prepare(`UPDATE remote_servers SET remote_version = ?, status = 'online',
    last_checked_at = CURRENT_TIMESTAMP, last_error = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?`).run(version, serverId);
}

module.exports = { apply, check, getStatus, localVersion, restart, syncServerVersion, updateWhenIdle };
