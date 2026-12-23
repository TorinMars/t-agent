'use strict';
// The web addresses this engine knows as its own and its linked engines', for the page to tell its own links from others ("Links to this T-Agent's own
// pages open in place" in docs/design/open-links.md): { port, urls, linked: [{ instance_id, urls }] }. Read from what is already kept: app.json's
// addresses (this computer, the local network, the notifier's page address; services/app-info.js), the public address, the private network's address
// of this computer, and the addresses the linked engines told (services/sign-in-handover.js).
const attempt = (read, fallback) => { try { const value = read(); return value === undefined || value === null ? fallback : value; } catch { return fallback; } };

function ownAddresses({
  ownerId,
  info = () => require('./app-info').sharedPublisher()?.current(),
  publicAddress = () => require('./public-address').getPublicAddress().read().address,
  meshAddress = () => require('./mesh').sharedMesh().selfAddress(),
  linked = () => require('./sign-in-handover').getSignInHandover().linkedAddresses(ownerId),
  configPort = () => require('../config').port,
} = {}) {
  const current = attempt(info, null);
  const port = attempt(() => Number(new URL(current.url).port) || null, null) || attempt(configPort, null);
  const urls = [];
  if (current) urls.push(current.url, ...(current.addresses || []).map(entry => entry.url));
  urls.push(attempt(publicAddress, ''));
  const mesh = attempt(meshAddress, '');
  if (mesh && port) urls.push(`http://${mesh}:${port}`);
  return {
    port,
    urls: [...new Set(urls.filter(Boolean))],
    linked: attempt(linked, []).map(entry => ({ instance_id: entry.instance_id, urls: entry.urls })),
  };
}

module.exports = { ownAddresses };
