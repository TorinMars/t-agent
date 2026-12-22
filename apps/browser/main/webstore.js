'use strict';
// The Chrome Web Store side of extension support, without Electron ("Chrome Web Store install and updates" in
// docs/design/browser-app-extensions.md): which addresses are a store page, the download and the update check at Google's update service, the
// check of what was downloaded, and when to look for updates. The network is the injected `fetch`; nothing about the person is sent (the caller's
// fetch sends no cookies, and the requests carry extension ids, their versions and the Chromium version only).
const { verifyCrx3 } = require('./crx-verify');
const { readZip } = require('./crx');

const SERVICE_URL = 'https://clients2.google.com/service/update2/crx';
const STORE_ORIGIN = 'https://chromewebstore.google.com';
const STORE_HOME = `${STORE_ORIGIN}/`;
const EXTENSION_ID = /^[a-p]{32}$/;
const MAX_PACKAGE = 200 * 1024 * 1024;
const MAX_ANSWER = 1024 * 1024;

// The extension id of a store detail page (https://chromewebstore.google.com/detail/<name>/<id>), or null for every other address.
function storeExtensionId(address) {
  let url;
  try { url = new URL(address); } catch { return null; }
  if (url.origin !== STORE_ORIGIN || url.username || url.password) return null;
  const match = /^\/detail\/(?:[^/]+\/)?([a-p]{32})\/?$/.exec(url.pathname);
  return match ? match[1] : null;
}

// Chrome's version strings: up to four numbers with dots. Returns -1, 0 or 1.
function compareVersions(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const x = left[index] || 0;
    const y = right[index] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
const VERSION = /^\d{1,10}(\.\d{1,10}){0,3}$/;

const attributes = text => Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map(match => [match[1], match[2].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')]));

// The XML answer of an update check: Map(id -> { available, version, codebase }). `available: false` means the store no longer offers it.
function parseUpdateCheck(xml) {
  const apps = new Map();
  if (!/<gupdate[\s>]/.test(xml)) throw new Error('The update service gave an unexpected answer');
  for (const match of xml.matchAll(/<app\s([^>]*?)(?:\/>|>([\s\S]*?)<\/app>)/g)) {
    const app = attributes(match[1]);
    const check = /<updatecheck\s([^>]*?)\/?>/.exec(match[2] || '');
    const update = check ? attributes(check[1]) : {};
    if (!EXTENSION_ID.test(app.appid || '')) continue;
    apps.set(app.appid, {
      available: app.status === 'ok',
      version: update.status === 'ok' && VERSION.test(update.version || '') ? update.version : null,
      codebase: update.status === 'ok' ? update.codebase || null : null,
    });
  }
  return apps;
}

async function readBody(response, limit) {
  if (!response.ok) throw new Error(`The download failed (HTTP ${response.status})`);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) throw new Error('The download is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// createWebStore({ fetch, prodVersion, serviceUrl, publisherKeyHash })
//   fetch             (url) => Promise<Response>, without cookies
//   prodVersion       the Chromium version of this browser (the service picks a package that runs in it)
//   serviceUrl        and publisherKeyHash: only a test passes others, as arguments
function createWebStore({ fetch, prodVersion, serviceUrl = SERVICE_URL, publisherKeyHash }) {
  const request = (response, extensions) => {
    const url = new URL(serviceUrl);
    url.searchParams.set('response', response);
    url.searchParams.set('acceptformat', 'crx3');
    url.searchParams.set('prodversion', prodVersion);
    for (const { id, version } of extensions) url.searchParams.append('x', new URLSearchParams({ id, ...(version ? { v: version } : {}), uc: '' }).toString());
    return url.href;
  };
  // The downloaded bytes are trusted only after verifyCrx3, so the address they come from matters less; it must still be https
  // (or the update service's own origin).
  const allowed = address => { const url = new URL(address); return url.protocol === 'https:' || url.origin === new URL(serviceUrl).origin; };

  // Downloads the package of `id` into memory and verifies it. Returns { id, publicKey, files, manifest }. Nothing is written to disk.
  async function download(id, codebase = null) {
    if (!EXTENSION_ID.test(id)) throw new Error('Unknown extension');
    if (codebase && !allowed(codebase)) throw new Error('The update service gave an unexpected address');
    const response = await fetch(codebase || request('redirect', [{ id }]));
    if (response.status === 204) throw new Error('The Chrome Web Store does not offer this extension');
    const { publicKey, zip } = verifyCrx3(await readBody(response, MAX_PACKAGE), { expectedId: id, publisherKeyHash });
    const files = readZip(zip);
    const source = files.find(file => file.name === 'manifest.json');
    if (!source) throw new Error('The package has no manifest.json');
    let manifest;
    try { manifest = JSON.parse(source.data.toString('utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('manifest.json is not valid JSON'); }
    if (!manifest || typeof manifest !== 'object') throw new Error('manifest.json is not an object');
    if (manifest.theme) throw new Error('Themes cannot be added to this browser');
    if (manifest.app) throw new Error('Chrome apps cannot be added to this browser');
    if (manifest.manifest_version !== 2 && manifest.manifest_version !== 3) throw new Error('Only extensions with manifest_version 2 or 3 can be installed');
    if (typeof manifest.name !== 'string' || !VERSION.test(manifest.version || '')) throw new Error('manifest.json needs a name and a version');
    // The extension keeps its store id wherever its folder is: the verified public key goes into the manifest.
    manifest.key = publicKey.toString('base64');
    source.data = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    return { id, publicKey, files, manifest };
  }

  // One request for all of them: [{ id, version }] -> Map(id -> { available, version, codebase }).
  async function check(extensions) {
    return parseUpdateCheck((await readBody(await fetch(request('updatecheck', extensions)), MAX_ANSWER)).toString('utf8'));
  }

  return { download, check };
}

const HOUR = 3600 * 1000;
// Looks for updates a short time after the start and then about every 6 hours (with some jitter).
function createUpdateSchedule({ run, random = Math.random, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let stopped = false;
  const later = delay => {
    timer = setTimer(async () => {
      try { await run(); } catch { /* the next round tries again */ }
      if (!stopped) later(6 * HOUR + Math.round((random() - 0.5) * HOUR));
    }, delay);
    if (timer && timer.unref) timer.unref();
  };
  return {
    start() { stopped = false; if (!timer) later(20000 + Math.round(random() * 40000)); },
    stop() { stopped = true; if (timer) clearTimer(timer); timer = null; },
  };
}

module.exports = { createWebStore, createUpdateSchedule, storeExtensionId, parseUpdateCheck, compareVersions, SERVICE_URL, STORE_HOME, EXTENSION_ID };
