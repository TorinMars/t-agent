// The one helper that points links to uploaded files at their local copy (public/js/file-links.js, "Old links" in docs/design/upload-local.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const links = require('../public/js/file-links');
const OpenLink = require('../public/js/open-link');

const KEY = '2026-10-26/11111111-2222-3333-4444-555555555555.png';
const BUCKET = 'https://images.oss-cn-hangzhou.aliyuncs.com/terminal-images/';
const ORIGIN = 'http://10.8.8.10:3000';
const local = url => links.local(url, ORIGIN);

test('bucket, public-address and earlier signed links of a copied file point at the local copy', () => {
  links.load({ bases: [BUCKET, 'https://files.example.com/terminal-images/'], files: [[KEY, 'e=5&s=abc']] });
  const copy = `${ORIGIN}/files/${KEY}?e=5&s=abc`;
  assert.equal(local(`${BUCKET}${KEY}`), copy);
  assert.equal(local(`${BUCKET}${KEY}?x-oss-signature=1&Expires=2`), copy);
  assert.equal(local(`https://files.example.com/terminal-images/${KEY}`), copy);
  assert.equal(local(`https://t01.example.com/files/${KEY}?e=1&s=old`), copy);
  assert.equal(local(copy), copy);
  assert.equal(links.has(`${BUCKET}${KEY}`), true);
});

test('any other link stays as it is', () => {
  links.load({ bases: [BUCKET], files: [[KEY, 'e=5&s=abc']] });
  for (const url of [
    `${BUCKET}2026-10-26/99999999-2222-3333-4444-555555555555.png`, // no local copy
    `https://other.oss-cn-hangzhou.aliyuncs.com/terminal-images/${KEY}`,
    `${BUCKET}../secret`, 'https://example.com/a.png', 'not a link', '/files/x', `ftp://images/${KEY}`,
  ]) assert.equal(local(url), url, url);
  links.load(null);
  assert.equal(local(`${BUCKET}${KEY}`), `${BUCKET}${KEY}`);
});

test('a link just uploaded is known, and OpenLink opens the local copy', () => {
  links.load({ bases: [BUCKET], files: [] });
  links.add(`${ORIGIN}/files/${KEY}?e=9&s=z`);
  assert.equal(links.has(`${ORIGIN}/files/${KEY}`), true);
  assert.equal(local(`${ORIGIN}/files/${KEY}?e=9&s=z`), `${ORIGIN}/files/${KEY}?e=9&s=z`, 'its own signature stays');
  const opened = [];
  const win = { TAFileLinks: { local: url => url.replace('bucket.example', 'local.example') }, open: href => opened.push(href) };
  OpenLink.open('https://bucket.example/a', { app: false, standalone: false, platform: 'other' }, win);
  assert.deepEqual(opened, ['https://local.example/a']);
});
