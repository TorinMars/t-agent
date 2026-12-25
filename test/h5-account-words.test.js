// The time words of Settings → Account and security (scripts/h5-shell/ago.mjs) and the dim lines of its lists (account-words.mjs, settings-tabs.mjs
// `optionText`).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)));
const now = new Date(2026, 11, 25, 12, 0).getTime();
const minute = 60000;
const identity = text => text;

test('how long ago within a week, then the day, with the year when it is not this one', async () => {
  const { sinceWords, dayWords } = await load('ago.mjs');
  const since = at => sinceWords(at, identity, { now, locale: 'en-US' });
  assert.equal(since(now - 10000), 'just now');
  assert.equal(since(now - 5 * minute), '5 min ago');
  assert.equal(since(now - 3 * 60 * minute), '3 h ago');
  assert.equal(since(now - 1440 * minute), '1 day ago');
  assert.equal(since(now - 2 * 1440 * minute), '2 days ago');
  assert.equal(since(new Date(2026, 11, 5, 9).getTime()), 'Dec 5');
  assert.equal(since(new Date(2025, 11, 21, 9).getTime()), 'Dec 21, 2025');
  assert.equal(since(NaN), '');
  assert.equal(dayWords(new Date(2026, 11, 21).getTime(), { now, locale: 'zh-CN' }), '12\u670821\u65e5');
  assert.equal(dayWords(new Date(2025, 11, 21).getTime(), { now, locale: 'zh-CN' }), '2025\u5e7412\u670821\u65e5');
});

test('an event is exact: the clock today, the day and the clock before', async () => {
  const { clockWords } = await load('ago.mjs');
  assert.equal(clockWords(new Date(2026, 11, 25, 9, 5).getTime(), { now, locale: 'en-US' }), '09:05');
  assert.equal(clockWords(new Date(2026, 11, 24, 23, 58).getTime(), { now, locale: 'en-US' }), 'Dec 24, 23:58');
  assert.equal(clockWords(new Date(2025, 11, 24, 23, 58).getTime(), { now, locale: 'en-US' }), 'Dec 24, 2025, 23:58');
  assert.equal(clockWords(new Date(2026, 11, 24, 23, 58).getTime(), { now, locale: 'zh-CN' }), '12\u670824\u65e5 23:58');
  assert.equal(clockWords(NaN), '');
});

test('the lists of the other apps keep their words', async () => {
  const { agoWords } = await load('ago.mjs');
  assert.equal(agoWords(new Date(now - 30000).toISOString(), identity, now), 'just now');
  assert.equal(agoWords(new Date(now - 4 * minute).toISOString(), identity, now), '4 min ago');
  assert.equal(agoWords(new Date(2026, 11, 10).toISOString(), identity, now), new Date(2026, 11, 10).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
});

test('the line of a device and of a token', async () => {
  const { deviceLine, tokenLine } = await load('account-words.mjs');
  const options = { now, locale: 'en-US' };
  const device = { last_seen: now - 2 * minute, first_seen: new Date(2026, 10, 15).getTime(), last_ip: '192.168.1.5', ips_seen_count: 1, confirmed: true };
  assert.equal(deviceLine(device, options), 'Last seen 2 min ago · 192.168.1.5 · since Nov 15');
  assert.equal(deviceLine({ ...device, confirmed: false, loopback: true, ips_seen_count: 3 }, options), 'Not confirmed yet · last seen 2 min ago · 192.168.1.5 (tunnel) · 3 addresses · since Nov 15');
  assert.equal(deviceLine({ ...device, loopback: true, current: true }, options), 'Last seen 2 min ago · 192.168.1.5 · since Nov 15', 'this device keeps its plain address');
  assert.equal(tokenLine({ created_at: '2026-12-21 10:00:00', last_used_at: null }, options), 'Created Dec 21 · never used');
  assert.equal(tokenLine({ created_at: '2026-12-21T10:00:00Z', last_used_at: new Date(now - 2 * minute).toISOString() }, options), 'Created Dec 21 · last used 2 min ago');
});

test('an entry of the phone select: the name with its state', async () => {
  const { optionText } = await load('settings-tabs.mjs');
  assert.equal(optionText({ label: 'Home Mac', note: 'This device' }), 'Home Mac · this device');
  assert.equal(optionText({ label: 'Old Mac', note: 'Update Old Mac first' }), 'Old Mac · update Old Mac first');
  assert.equal(optionText({ label: 'Shared', note: '' }), 'Shared');
  assert.equal(optionText({ label: 'K01', note: '\u79bb\u7ebf' }), 'K01 · \u79bb\u7ebf');
});
