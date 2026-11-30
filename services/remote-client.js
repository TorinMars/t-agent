const http = require('http');
const https = require('https');
const { URL } = require('url');
const { TUNNEL_PROTOCOL, getHub } = require('../lib/service-link-tunnel');

const MAX_BYTES = 6 * 1024 * 1024;

// An address without a scheme (`192.168.1.20`, `192.168.1.20:14002`, `localhost:3000`) is read as http://. A value with `://` keeps its own scheme (and
// is refused below when it is not http or https), so `tunnel://` and `file://` still never pass.
function withScheme(value) {
  const text = typeof value === 'string' ? value.trim() : value;
  return typeof text === 'string' && text && !text.includes('://') ? `http://${text}` : text;
}

function normalizeBaseUrl(urlValue, port) {
  let url;
  try { url = new URL(withScheme(urlValue)); } catch { throw new Error('INVALID_REMOTE_URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('INVALID_REMOTE_URL');
  if (url.pathname !== '/' || url.search || url.hash) throw new Error('REMOTE_URL_MUST_NOT_HAVE_PATH');
  if (port !== undefined && port !== null && port !== '') {
    const number = Number(port);
    if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error('INVALID_REMOTE_PORT');
    url.port = String(number);
  }
  url.pathname = '/';
  return url.toString().replace(/\/$/, '');
}

function request(baseUrl, pathname, token, { expectText = false, method = 'GET', body, timeoutMs = 10_000, maxBytes = MAX_BYTES } = {}) {
  const target = new URL(pathname, `${baseUrl}/`);
  // A service link's Engine answers over its tunnel; the hub has the shape of http.request, so everything below is the same for both.
  const client = target.protocol === TUNNEL_PROTOCOL ? getHub() : target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Accept: expectText ? 'text/plain' : 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    const req = client.request(target, {
      method,
      headers,
      timeout: timeoutMs,
    }, res => {
      const chunks = [];
      let length = 0;
      res.on('data', chunk => {
        length += chunk.length;
        if (length > maxBytes) return req.destroy(new Error('REMOTE_RESPONSE_TOO_LARGE'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let code = `REMOTE_HTTP_${res.statusCode}`;
          let peerError = null;
          let peerBody = null;
          try {
            const parsed = JSON.parse(body);
            if (/^[A-Z0-9_]+$/.test(parsed.error || '')) code = parsed.error;
            if (typeof parsed.error === 'string') peerError = parsed.error;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) peerBody = parsed;
          } catch {}
          const error = new Error(code);
          error.statusCode = res.statusCode;
          // The peer's own words, which may be a sentence and not a code. Only services/linked-capabilities.js passes them on.
          error.peerError = peerError;
          // The whole JSON error body. A caller picks the fields it passes on (the mind map proxy: `message` and `current_revision`); never logged.
          error.peerBody = peerBody;
          return reject(error);
        }
        if (expectText) return resolve(body);
        try { resolve(JSON.parse(body)); } catch { reject(new Error('INVALID_REMOTE_RESPONSE')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('REMOTE_TIMEOUT')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function assertRemoteTerminal(baseUrl, token, taskId, terminalId) {
  if (terminalId == null || terminalId === 'default') return;
  const rows = await request(baseUrl, `/v1/tasks/${encodeURIComponent(taskId)}/terminals`, token);
  if (!Array.isArray(rows) || !rows.some(row => row.terminal_id === terminalId)) {
    throw Object.assign(new Error('TERMINAL_NOT_FOUND'), { statusCode: 404 });
  }
}

module.exports = { normalizeBaseUrl, request, assertRemoteTerminal };
