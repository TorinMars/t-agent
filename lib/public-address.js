'use strict';
// The "Public address" of an engine ("Public address" in docs/design/vscode-web-proxy.md): the web address people reach T-Agent at when it sits behind a
// reverse proxy, such as https://t01.example.com. Pure, so the server (services/public-address.js) and the settings card
// (scripts/h5-shell/PublicAddress.jsx) validate and normalise the same way.
//
// Accepted: http or https, a host name or address (with an optional port), no user name or password, no path other than "/", no query, no fragment.
// Stored without a trailing slash and with the host in lower case: `https://T01.Example.com/` -> `https://t01.example.com`. Empty means "not set".
const ERROR = 'INVALID_PUBLIC_ADDRESS';
const HOST = /^[A-Za-z0-9.\-[\]:]{1,255}$/; // the same characters as the proxy's PUBLIC_HOST (services/vscode-proxy.js)

// { ok: true, address, host, proto } (address '' when empty), or { ok: false, error }.
function normalizePublicAddress(input) {
  if (input === undefined || input === null) return { ok: true, address: '', host: '', proto: '' };
  if (typeof input !== 'string') return { ok: false, error: ERROR };
  const text = input.trim();
  if (!text) return { ok: true, address: '', host: '', proto: '' };
  if (text.length > 300 || /[\s\\]/.test(text) || /[?#]/.test(text)) return { ok: false, error: ERROR };
  const match = /^(https?):\/\/([^/]*)(\/*)$/i.exec(text);
  if (!match || match[3].length > 1 || match[2].includes('@')) return { ok: false, error: ERROR };
  let url;
  try { url = new URL(`${match[1].toLowerCase()}://${match[2]}`); } catch { return { ok: false, error: ERROR }; }
  if (!url.host || url.username || url.password || !HOST.test(url.host)) return { ok: false, error: ERROR };
  const proto = url.protocol.slice(0, -1);
  return { ok: true, address: `${proto}://${url.host}`, host: url.host, proto };
}

module.exports = { normalizePublicAddress, INVALID_PUBLIC_ADDRESS: ERROR };
