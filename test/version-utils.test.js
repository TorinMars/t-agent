const test = require('node:test');
const assert = require('node:assert/strict');
const {
  compareSemver,
  githubVersionUrlFromRemote,
  githubVersionUrlFromRepository,
  parseSemver,
  validateGithubVersionUrl,
  validateVersionManifest,
} = require('../lib/version-utils');
const { decryptToken, encryptToken } = require('../lib/token-crypto');
const { normalizeBaseUrl } = require('../services/remote-client');

test('compares stable and prerelease SemVer values', () => {
  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.11'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compareSemver('1.0.0+build.2', '1.0.0+build.1'), 0);
  assert.equal(parseSemver('1.0.0-01'), null);
});

test('derives a raw GitHub VERSION.json URL from common remotes', () => {
  assert.equal(githubVersionUrlFromRemote('git@github.com:TorinMars/t-agent.git', 'main'), 'https://api.github.com/repos/TorinMars/t-agent/contents/VERSION.json?ref=main');
  assert.equal(githubVersionUrlFromRemote('https://github.com/TorinMars/t-agent.git', 'release'), 'https://api.github.com/repos/TorinMars/t-agent/contents/VERSION.json?ref=release');
});

test('derives a version URL for archive installs without Git metadata', () => {
  assert.equal(
    githubVersionUrlFromRepository('TorinMars/t-agent', 'feature/component-engine-client-token'),
    'https://api.github.com/repos/TorinMars/t-agent/contents/VERSION.json?ref=feature%2Fcomponent-engine-client-token',
  );
  assert.equal(githubVersionUrlFromRepository('../invalid', 'main'), null);
  assert.equal(githubVersionUrlFromRepository('TorinMars/t-agent', '../main'), null);
});

test('only trusts HTTPS GitHub version hosts', () => {
  assert.equal(validateGithubVersionUrl('https://raw.githubusercontent.com/a/b/main/VERSION.json').hostname, 'raw.githubusercontent.com');
  assert.throws(() => validateGithubVersionUrl('http://raw.githubusercontent.com/a/b/main/VERSION.json'));
  assert.throws(() => validateGithubVersionUrl('https://example.com/VERSION.json'));
});

test('validates version manifest schema and release links', () => {
  const manifest = {
    app_version: '1.0.0', api_version: 1, schema_version: 1,
    min_remote_api_version: 1, max_remote_api_version: 1,
    release_url: 'https://github.com/a/b/releases/tag/v1.0.0',
  };
  assert.equal(validateVersionManifest(manifest), manifest);
  assert.throws(() => validateVersionManifest({ ...manifest, app_version: 'latest' }));
  assert.throws(() => validateVersionManifest({ ...manifest, release_url: 'https://example.com/release' }));
});

test('encrypts stored remote tokens with authenticated encryption', () => {
  const encrypted = encryptToken('txw_secret-value', 'session-secret');
  assert.notEqual(encrypted, 'txw_secret-value');
  assert.equal(decryptToken(encrypted, 'session-secret'), 'txw_secret-value');
  assert.throws(() => decryptToken(encrypted, 'wrong-secret'));
});

test('normalizes URL and port from the three-field remote form', () => {
  assert.equal(normalizeBaseUrl('http://192.168.1.20', '14002'), 'http://192.168.1.20:14002');
  assert.equal(normalizeBaseUrl('https://example.com', ''), 'https://example.com');
  assert.throws(() => normalizeBaseUrl('file:///tmp/tasks', ''));
  assert.throws(() => normalizeBaseUrl('https://example.com/path', ''));
});

test('an address without a scheme is read as http://, with or without a port', () => {
  assert.equal(normalizeBaseUrl('192.168.1.20:14002', ''), 'http://192.168.1.20:14002');
  assert.equal(normalizeBaseUrl(' 192.168.1.20 ', '14002'), 'http://192.168.1.20:14002');
  assert.equal(normalizeBaseUrl('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeBaseUrl('example.com'), 'http://example.com');
  assert.equal(normalizeBaseUrl('https://example.com:8443'), 'https://example.com:8443');
  // The Port field still overrides a port in the address, as before.
  assert.equal(normalizeBaseUrl('192.168.1.20:14002', '15000'), 'http://192.168.1.20:15000');
  for (const bad of ['', '   ', 'javascript:alert(1)', 'ftp://example.com', 'http://user:pw@example.com', 'a b', undefined]) assert.throws(() => normalizeBaseUrl(bad, ''), /INVALID_REMOTE_URL/, String(bad));
  assert.throws(() => normalizeBaseUrl('192.168.1.20', '99999'), /INVALID_REMOTE_PORT/);
  assert.throws(() => normalizeBaseUrl('192.168.1.20/tasks'), /REMOTE_URL_MUST_NOT_HAVE_PATH/);
});
