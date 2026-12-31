// The files kept on a computer, as the routes use them ("Files on a computer" in docs/design/upload-local.md): which computer keeps them, the
// signed links, the calls that go on to that computer over its service link, the backup and the index the page uses for old links.
'use strict';
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { UploadError, isKey } = require('./file-store');

const LINK_SECONDS = 24 * 60 * 60;
const ENGINE_BASE = '/v1/uploaded-files';
const META_TIMEOUT_MS = 20_000;
const IDLE_MS = 10 * 60_000;
const SMALL_ANSWER_BYTES = 16 * 1024 * 1024; // the index of a large store

const offline = name => new UploadError(`Could not reach ${name}, the computer that keeps the uploaded files. Check that it is on and linked`, 502);

function createUploads({
  store, images, owner, sessionSecret, backup,
  identity, // () => { engine_id, name }
  peers = () => [], // the live service links: services/service-links.js peers(), each with the instance id of its engine
  publicAddress = () => '',
  now = () => Date.now(),
} = {}) {
  const secret = () => crypto.createHmac('sha256', typeof sessionSecret === 'function' ? sessionSecret() : sessionSecret).update('t-agent uploaded file links v1').digest();
  const signatureOf = (key, expires) => crypto.createHmac('sha256', secret()).update(`${key}\n${expires}`).digest('base64url');
  function validSignature(key, expires, signature) {
    if (!isKey(key) || !/^\d{1,12}$/.test(String(expires)) || typeof signature !== 'string') return false;
    const seconds = Number(expires);
    if (seconds * 1000 < now() || seconds * 1000 > now() + (LINK_SECONDS + 300) * 1000) return false;
    const wanted = Buffer.from(signatureOf(key, seconds));
    const given = Buffer.from(signature);
    return wanted.length === given.length && crypto.timingSafeEqual(wanted, given);
  }
  // The link to a file of this computer: its public address when one is set, else `origin` (the address the upload came in on).
  function linkFor(key, origin) {
    const expires = Math.floor(now() / 1000) + LINK_SECONDS;
    const base = publicAddress() || origin;
    return { url: `${base}/files/${key}?e=${expires}&s=${signatureOf(key, expires)}`, expiresAt: new Date(expires * 1000).toISOString() };
  }

  // The computer that keeps the files: { self: true, name } for this one (also before any is chosen), else { self: false, name, peer|null }.
  function where() {
    const engine = images.getEngineChoice(owner());
    if (!engine || engine.instanceId === identity().engine_id) return { self: true, name: identity().name, chosen: Boolean(engine) };
    const peer = peers().find(item => item.instanceId === engine.instanceId) || null;
    return { self: false, chosen: true, name: (peer && peer.name) || engine.name, peer };
  }
  function livePeer(at) {
    if (!at.peer || !at.peer.online) throw offline(at.name);
    return at.peer;
  }

  // One request to the computer that keeps the files; resolves { upstream, response } with the response once its head has come.
  function open(peer, method, pathname, headers, timeoutMs) {
    const url = new URL(pathname, `${peer.baseUrl}/`);
    const { TUNNEL_PROTOCOL, getHub } = require('../lib/service-link-tunnel');
    const transport = url.protocol === TUNNEL_PROTOCOL ? getHub() : url.protocol === 'https:' ? https : http;
    let upstream;
    const response = new Promise((resolve, reject) => {
      upstream = transport.request(url, { method, headers: { Authorization: `Bearer ${peer.token}`, ...headers }, timeout: timeoutMs }, resolve);
      upstream.on('timeout', () => upstream.destroy(new Error('REMOTE_TIMEOUT')));
      upstream.on('error', reject);
    });
    response.catch(() => {});
    return { upstream, response };
  }
  const readJson = response => new Promise(resolve => {
    const chunks = [];
    let length = 0;
    response.on('data', chunk => { length += chunk.length; if (length <= SMALL_ANSWER_BYTES) chunks.push(chunk); });
    response.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); } });
    response.on('error', () => resolve(null));
  });
  // A small call with a JSON answer.
  async function ask(at, method, pathname) {
    const peer = livePeer(at);
    let response;
    try {
      const call = open(peer, method, `${ENGINE_BASE}${pathname}`, { Accept: 'application/json' }, META_TIMEOUT_MS);
      call.upstream.end();
      response = await call.response;
    } catch { throw offline(at.name); }
    const body = await readJson(response);
    if (response.statusCode === 404) throw new UploadError(`${at.name} runs a T-Agent without file storage. Update it`, 502);
    if (response.statusCode !== 200 || !body) throw offline(at.name);
    return body;
  }

  // POST of the page's bytes: kept here, or sent on to the computer that keeps the files, never held whole in memory.
  async function upload(req, { name, type, origin }) {
    const declared = Number(req.headers['content-length']);
    const at = where();
    if (at.self) {
      const saved = await store.save(req, { name, type, declaredLength: declared });
      return { ...linkFor(saved.key, origin), image: saved.image };
    }
    const peer = livePeer(at);
    const query = new URLSearchParams({ name: String(name || ''), type: String(type || ''), origin });
    let call;
    try { call = open(peer, 'POST', `${ENGINE_BASE}?${query}`, { 'Content-Type': 'application/octet-stream', Accept: 'application/json', ...(declared > 0 ? { 'Content-Length': String(declared) } : {}) }, IDLE_MS); }
    catch { throw offline(at.name); }
    const { upstream, response: pending } = call;
    let answered = false;
    pending.then(() => { answered = true; }, () => {});
    req.on('data', chunk => {
      if (upstream.write(chunk) === false) { req.pause(); upstream.once('drain', () => req.resume()); }
    });
    req.on('end', () => upstream.end());
    req.on('close', () => { if (!req.complete && !answered) upstream.destroy(new Error('CLIENT_GONE')); });
    let response;
    try { response = await pending; } catch { throw offline(at.name); }
    const body = await readJson(response);
    if (response.statusCode === 404) throw new UploadError(`${at.name} runs a T-Agent without file storage. Update it`, 502);
    if (response.statusCode !== 200) {
      if (body && typeof body.error === 'string' && [400, 413, 415].includes(response.statusCode)) throw new UploadError(body.error, response.statusCode);
      throw offline(at.name);
    }
    if (!body || typeof body.url !== 'string') throw offline(at.name);
    return { url: body.url, expiresAt: body.expiresAt || null, image: Boolean(body.image) };
  }

  // Every file kept here with a signed query, so a link the page points at its local copy also opens outside the signed-in page (the apps
  // open links in the default browser).
  function index() {
    const expires = Math.floor(now() / 1000) + LINK_SECONDS;
    return { files: store.list().map(({ key }) => [key, `e=${expires}&s=${signatureOf(key, expires)}`]) };
  }
  // Which old links have a copy ("Old links"): the bucket addresses of both services with their upload prefix, and the files kept.
  async function links() {
    const bases = images.linkBases(owner());
    const at = where();
    if (at.self) return { bases, ...index() };
    const answer = await ask(at, 'GET', '/index');
    const files = Array.isArray(answer.files) ? answer.files.filter(item => Array.isArray(item) && isKey(item[0]) && /^e=\d+&s=[A-Za-z0-9_-]+$/.test(item[1])) : [];
    return { bases, files };
  }
  // What the Settings row shows.
  function localStatus() { return { ...store.usage(), backup: backup.status() }; }
  async function status() {
    const at = where();
    const holder = { name: at.name, self: at.self, chosen: at.chosen };
    if (at.self) return { holder, ...localStatus() };
    try { return { holder, ...await ask(at, 'GET', '/status') }; }
    catch (error) { return { holder, unreachable: true, error: error.message }; }
  }
  async function backupNow() {
    const at = where();
    if (!at.self) return { holder: { name: at.name, self: false, chosen: true }, ...await ask(at, 'POST', '/backup') };
    if (!backup.status().available) throw new UploadError('A backup needs files stored on a computer and a cloud storage service that is set up', 409);
    void backup.run();
    return status();
  }

  return { store, where, open, validSignature, linkFor, upload, links, index, status, localStatus, backupNow, backup };
}

let shared = null;
function getUploads() {
  if (shared) return shared;
  const db = require('../db');
  const config = require('../config');
  const { createOssImages } = require('./oss-images');
  const { createUploadBackup } = require('./upload-backup');
  const store = require('./file-store').getFileStore();
  const images = createOssImages({ db, sessionSecret: config.sessionSecret });
  const owner = () => require('./single-user').ensureSingleUser().login;
  const identity = () => require('./engine-identity').getEngineIdentity();
  const holder = () => {
    const engine = images.getEngineChoice(owner());
    return { active: Boolean(engine && engine.active && engine.instanceId === identity().engine_id), enabled: Boolean(engine && engine.backup) };
  };
  const peers = () => {
    const states = require('./settings-sync').getSettingsSync().peerStates();
    return require('./service-links').getServiceLinks().peers()
      .map(peer => ({ ...peer, instanceId: peer.instanceId || (states[peer.id] && states[peer.id].instance_id) || null }));
  };
  const backup = createUploadBackup({ db, store, images, owner, holder });
  shared = createUploads({
    store, images, owner, backup, identity, peers,
    sessionSecret: () => config.sessionSecret,
    publicAddress: () => require('./public-address').getPublicAddress().read().address,
  });
  return shared;
}

module.exports = { createUploads, getUploads, ENGINE_BASE, LINK_SECONDS };
