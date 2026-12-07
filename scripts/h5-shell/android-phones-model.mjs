// The phones of the "Android app" notifier card (AndroidPhones.jsx): what GET /api/android-notices/devices answers, as the lines the card shows.
// The words are English; the dictionaries translate them (public/js/i18n-zh-ui.js, i18n-zh-extra.js: 'last seen {1} min ago' ...).

// When a phone was last seen: "last seen just now", "last seen 5 min ago", "last seen 3 h ago", "last seen yesterday", "last seen 3 days ago".
export function lastSeenText(iso, now = Date.now()) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return 'last seen a while ago';
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 1) return 'last seen just now';
  if (minutes < 60) return `last seen ${minutes} min ago`;
  if (minutes < 1440) return `last seen ${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / 1440);
  return days === 1 ? 'last seen yesterday' : `last seen ${days} days ago`;
}

// The answer of the server as rows: { name, version, state } where state is the words of "connected now" or "last seen <time>". Anything that is not a
// list of devices is no phones; a device without a text name is left out.
export function phoneRows(answer, now = Date.now()) {
  const list = answer && Array.isArray(answer.devices) ? answer.devices : [];
  return list
    .filter(device => device && typeof device.name === 'string' && device.name)
    .map(device => ({
      name: device.name,
      version: typeof device.app_version === 'string' ? device.app_version : '',
      connected: device.connected === true,
      state: device.connected === true ? 'connected now' : lastSeenText(device.last_seen, now),
    }));
}
