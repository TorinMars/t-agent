'use strict';
// The web addresses this engine knows as its own and its linked engines', for the page to tell its own links from others ("Links to this T-Agent's own
// pages open in place" in docs/design/open-links.md): { port, urls, linked: [{ instance_id, urls }] }. Read from what is already kept: app.json's
// addresses (this computer, the local network, the notifier's page address; services/app-info.js), the public address, the private network's address
// of this computer, and the addresses the linked engines told (services/sign-in-handover.js). Asking also makes stale linked engines be asked again,
// without waiting for them: what they answer is in the next reading.
const attempt = (read, fallback) => { try { const value = read(); return value === undefined || value === null ? fallback : value; } catch { return fallback; } };

// This computer's address in the private network as a web address, or '' (not in one, or no port known).
function privateAddress({
  info = () => require('./app-info').sharedPublisher()?.current(),
  meshAddress = () => require('./mesh').sharedMesh().selfAddress(),
  configPort = () => require('../config').port,
} = {}) {
  const current = attempt(info, null);
  const port = attempt(() => Number(new URL(current.url).port) || null, null) || attempt(configPort, null);
  const mesh = attempt(meshAddress, '');
  return mesh && port ? `http://${mesh}:${port}` : '';
}

function ownAddresses({
  ownerId,
  info = () => require('./app-info').sharedPublisher()?.current(),
  publicAddress = () => require('./public-address').getPublicAddress().read().address,
  meshAddress = () => require('./mesh').sharedMesh().selfAddress(),
  linked = () => require('./sign-in-handover').getSignInHandover().linkedAddresses(ownerId, { withPrivate: true }),
  refresh = () => require('./sign-in-handover').getSignInHandover().refreshStale(ownerId),
  configPort = () => require('../config').port,
} = {}) {
  const current = attempt(info, null);
  const port = attempt(() => Number(new URL(current.url).port) || null, null) || attempt(configPort, null);
  const urls = [];
  if (current) urls.push(current.url, ...(current.addresses || []).map(entry => entry.url));
  urls.push(attempt(publicAddress, ''));
  urls.push(privateAddress({ info: () => current, meshAddress, configPort: () => port }));
  // Not waited for, and never a reason to fail.
  attempt(() => Promise.resolve(refresh()).catch(() => {}), null);
  return {
    port,
    urls: [...new Set(urls.filter(Boolean))],
    linked: attempt(linked, []).map(entry => ({ instance_id: entry.instance_id, urls: entry.urls })),
  };
}

module.exports = { ownAddresses, privateAddress };
