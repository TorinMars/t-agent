// The dim lines of the lists of Settings → Account and security (AccessLog.jsx, AttentionSettings.jsx `TokenList`; "Lists of things" in
// docs/design/settings-rows.md). Pure, for test/h5-account-words.test.js: `t` translates, `now` and `locale` fix the time words (ago.mjs).
import { dayWords, sinceWords, timeOf } from './ago.mjs';

// A visit through the tunnel on this machine shows the loopback address: it is named so, except for this device on this machine itself.
const ipText = (device, t) => (device.loopback && !device.current ? `${device.last_ip} ${t('(tunnel)')}` : device.last_ip || '');

// "Last seen 3 h ago · 192.168.1.5 · 3 addresses · since Dec 23". A device that is not confirmed begins "Not confirmed yet".
export function deviceLine(device, { t = text => text, now = Date.now(), locale } = {}) {
  const unconfirmed = device.confirmed === false;
  const seen = sinceWords(timeOf(device.last_seen), t, { now, locale });
  const since = dayWords(timeOf(device.first_seen), { now, locale });
  return [
    unconfirmed ? t('Not confirmed yet') : '',
    seen ? t(unconfirmed ? 'last seen {1}' : 'Last seen {1}').replace('{1}', seen) : '',
    ipText(device, t),
    device.ips_seen_count > 1 ? t('{1} addresses').replace('{1}', String(device.ips_seen_count)) : '',
    since ? t('since {1}').replace('{1}', since) : '',
  ].filter(Boolean).join(' · ');
}

// "Created Dec 21 · last used 2 min ago", or "never used".
export function tokenLine(token, { t = text => text, now = Date.now(), locale } = {}) {
  const created = dayWords(timeOf(token.created_at), { now, locale });
  const used = sinceWords(timeOf(token.last_used_at), t, { now, locale });
  return [created ? t('Created {1}').replace('{1}', created) : '', used ? t('last used {1}').replace('{1}', used) : t('never used')].filter(Boolean).join(' · ');
}
