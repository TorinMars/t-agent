// Prototypes: the files of the UI prototypes models design through `tcli proto` (see "Prototypes" in docs/design/prototypes.md). Self-contained: no database
// table, and it never reads or changes tasks, terminals or sessions.
//
// One folder per prototype in <data folder>/prototypes/<id>/:
//   meta.json      { id, title, description, device, createdBy, createdAt, updatedAt, version, start, screens (the count), comments, nextComment,
//                    versions: [{ n, at, message, by, bytes, screens }] }: small, so the list reads this file only.
//   content.json   { screens: [{ id, name, html }], css }: the current version.
//   versions/<n>.json   the snapshot of version n: { n, at, message, by, title, description, device, start, screens, css } (comments are not part of it).
// Every push is a new version number and a new snapshot; the newest 30 snapshots are kept (and at most 40 MB of them), the oldest go first. The current version's
// snapshot always stays. A delete moves the folder to trash/<id>-<time>/. Writes go to a temp file in the same folder, are fsynced and renamed, and run one at a
// time per prototype (creates one at a time too, so the limit of 200 holds).
// The app has one user, so prototypes are not scoped per owner. Ids are `pr-` and ten lower-case letters or digits, checked before any path is built.
// Prototype content is never logged.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const dataHome = require('../lib/data-home');
const doc = require('../lib/prototype-doc');
const { AnchorError, readAnchor } = require('../lib/prototype-anchor');

const { LIMITS, DEVICE_NAMES, SCREEN_ID, PROTOTYPE_ID } = doc;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const TEMP_SUFFIX = '.tmp';
const CREATE_QUEUE = 'create';
const INSTANCE_ID = /^[A-Za-z0-9._-]{1,80}$/;
const TERMINAL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const COMMENT_ID = /^c[1-9]\d{0,5}$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

class PrototypeError extends Error {
  constructor(statusCode, code, message, extra = {}) {
    super(message);
    this.name = 'PrototypeError';
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}
const invalid = message => new PrototypeError(400, 'INVALID_PROTOTYPE', message);
const tooLarge = message => new PrototypeError(413, 'PROTOTYPE_TOO_LARGE', message);
const notFound = () => new PrototypeError(404, 'PROTOTYPE_NOT_FOUND', 'Prototype not found');
const commentNotFound = () => new PrototypeError(404, 'COMMENT_NOT_FOUND', 'Comment not found');
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const bytesOf = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
const isPrototypeId = value => typeof value === 'string' && PROTOTYPE_ID.test(value);
const KB = 1024;

function oneLine(value, max, what, { required = false } = {}) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) {
    if (required) throw invalid(`The ${what} is required`);
    return '';
  }
  if ([...text].length > max) throw invalid(`The ${what} is longer than ${max} characters`);
  return text;
}

// { instanceId, taskId, terminalId } of the session that made a prototype (engine-neutral: the engine's instance id and the task and terminal ids), or null.
function cleanSession(value) {
  if (value === null || value === undefined) return null;
  if (!isObject(value)) throw invalid('createdBy is not a session');
  const taskId = typeof value.taskId === 'string' && /^\d{1,15}$/.test(value.taskId) ? Number(value.taskId) : value.taskId;
  if (typeof value.instanceId !== 'string' || !INSTANCE_ID.test(value.instanceId) || !Number.isSafeInteger(taskId) || taskId < 1
    || typeof value.terminalId !== 'string' || !TERMINAL_ID.test(value.terminalId)) throw invalid('createdBy is not a session (instanceId, taskId, terminalId)');
  return { instanceId: value.instanceId, taskId, terminalId: value.terminalId };
}

function cleanDevice(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (!DEVICE_NAMES.includes(value)) throw invalid(`The device is one of ${DEVICE_NAMES.join(', ')}`);
  return value;
}

// The screens of a push, checked against the limits: [{ id, name, html }].
function cleanScreens(value) {
  if (!Array.isArray(value) || !value.length) throw invalid('A push needs at least one screen');
  if (value.length > LIMITS.screens) throw tooLarge(`A prototype has at most ${LIMITS.screens} screens`);
  const seen = new Set();
  return value.map(screen => {
    if (!isObject(screen) || typeof screen.id !== 'string' || !SCREEN_ID.test(screen.id)) throw invalid('A screen id is lower-case letters, digits, - and _ (at most 40 characters)');
    if (seen.has(screen.id)) throw invalid(`The screen id "${screen.id}" is used twice`);
    seen.add(screen.id);
    if (typeof screen.html !== 'string') throw invalid(`The screen "${screen.id}" has no html`);
    if (bytesOf(screen.html) > LIMITS.screenHtmlBytes) throw tooLarge(`The screen "${screen.id}" is larger than ${LIMITS.screenHtmlBytes / KB} KB`);
    const name = oneLine(screen.name === undefined ? screen.id : screen.name, LIMITS.screenNameChars, `name of the screen "${screen.id}"`) || screen.id;
    return { id: screen.id, name, html: screen.html };
  });
}

function cleanCss(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid('The css is text');
  if (bytesOf(value) > LIMITS.cssBytes) throw tooLarge(`The shared css is larger than ${LIMITS.cssBytes / KB} KB`);
  return value;
}

// A pin of a person or an agent: where (fractions of the screen; `anchor`: the element that was tapped, lib/prototype-anchor.js), on which device and version,
// and the text.
function cleanComment(body, { screens, device, version, author }) {
  if (!isObject(body)) throw invalid('The comment is not valid');
  const screen = typeof body.screen === 'string' ? body.screen : '';
  if (!SCREEN_ID.test(screen) || !screens.some(entry => entry.id === screen)) throw invalid('The comment names a screen that is not in the prototype');
  const fraction = (value, name) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw invalid(`${name} is a number from 0 to 1`);
    return Math.round(value * 10000) / 10000;
  };
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw invalid('The comment is empty');
  if ([...text].length > LIMITS.commentChars) throw invalid(`The comment is longer than ${LIMITS.commentChars} characters`);
  let anchor;
  try { anchor = readAnchor(body.anchor); } catch (error) {
    if (error instanceof AnchorError) throw invalid(error.message);
    throw error;
  }
  return { screen, x: fraction(body.x, 'x'), y: fraction(body.y, 'y'), device: cleanDevice(body.device, device), version, text, author, ...(anchor ? { anchor } : {}) };
}
// A comment of another engine's record: its anchor is checked like a new one; one that is not valid is left out (the fractions stay).
function importedComment(comment) {
  const { anchor: sent, ...rest } = comment;
  try { const anchor = readAnchor(sent); return anchor ? { ...rest, anchor } : rest; } catch { return rest; }
}

function cleanReply(body) {
  const text = isObject(body) && typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw invalid('The reply is empty');
  if ([...text].length > LIMITS.commentChars) throw invalid(`The reply is longer than ${LIMITS.commentChars} characters`);
  return text;
}

const commentCounts = comments => ({ open: comments.filter(comment => comment.status === 'open').length, total: comments.length });

function summaryOf(meta) {
  return {
    id: meta.id, title: meta.title, description: meta.description, device: meta.device, createdBy: meta.createdBy, createdAt: meta.createdAt, updatedAt: meta.updatedAt,
    version: meta.version, start: meta.start, screens: meta.screens, comments: commentCounts(meta.comments),
  };
}

function isMeta(value, id) {
  return isObject(value) && value.id === id && typeof value.title === 'string' && Number.isSafeInteger(value.version) && value.version >= 0
    && typeof value.createdAt === 'string' && typeof value.updatedAt === 'string' && Array.isArray(value.comments) && Array.isArray(value.versions)
    && DEVICE_NAMES.includes(value.device);
}

function createPrototypeService({ dataDir, now = () => new Date(), log = message => console.warn(message), randomId = null, limits = LIMITS } = {}) {
  if (!dataDir) throw new Error('createPrototypeService needs the data folder');
  const dir = dataHome.layout(dataDir, {}).prototypesDir;
  const trashDir = path.join(dir, 'trash');
  const queues = new Map();
  const newId = randomId || (() => `pr-${[...crypto.randomBytes(10)].map(byte => ALPHABET[byte % ALPHABET.length]).join('')}`);
  const stamp = () => now().toISOString();

  function serial(key, task) {
    const previous = queues.get(key) || Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
  }

  const folder = id => path.join(dir, id);
  const metaFile = id => path.join(folder(id), 'meta.json');
  const contentFile = id => path.join(folder(id), 'content.json');
  const versionFile = (id, n) => path.join(folder(id), 'versions', `${n}.json`);

  async function syncFolder(target) {
    let handle;
    try { handle = await fs.open(target, 'r'); await handle.sync(); } catch { /* not every platform can fsync a folder */ } finally { if (handle) await handle.close().catch(() => {}); }
  }
  async function writeAtomic(target, value) {
    const temp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}${TEMP_SUFFIX}`;
    const handle = await fs.open(temp, 'w', FILE_MODE);
    try {
      await handle.writeFile(typeof value === 'string' ? value : JSON.stringify(value));
      await handle.sync();
    } finally { await handle.close(); }
    try { await fs.rename(temp, target); } catch (error) { await fs.unlink(temp).catch(() => {}); throw error; }
    await syncFolder(path.dirname(target));
  }
  async function readJson(file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      // Only the id of the file: the message of a JSON error can quote the content.
      log(`Prototypes: a file could not be read (${path.basename(path.dirname(file))}/${path.basename(file)}, ${error && (error.code || error.name)})`);
      return null;
    }
  }
  async function readMeta(id) {
    if (!isPrototypeId(id)) throw notFound();
    const meta = await readJson(metaFile(id));
    if (!isMeta(meta, id)) throw notFound();
    return meta;
  }
  async function readContent(id) {
    const content = await readJson(contentFile(id));
    return isObject(content) && Array.isArray(content.screens) ? { screens: content.screens, css: typeof content.css === 'string' ? content.css : '' } : { screens: [], css: '' };
  }
  async function ids() {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (error) { if (error && error.code === 'ENOENT') return []; throw error; }
    return entries.filter(entry => entry.isDirectory() && isPrototypeId(entry.name)).map(entry => entry.name);
  }
  async function ensureDir(target) { await fs.mkdir(target, { recursive: true, mode: DIR_MODE }); }

  const recordOf = (meta, content) => ({
    ...summaryOf(meta), screens: content.screens, css: content.css, comments: meta.comments, versions: meta.versions, commentsAt: meta.commentsAt || meta.updatedAt,
  });
  const sizeOf = (meta, content) => bytesOf({ ...meta, versions: undefined }) + bytesOf(content);
  function checkSize(meta, content) {
    if (sizeOf(meta, content) > limits.prototypeBytes) throw tooLarge(`The prototype is larger than ${limits.prototypeBytes / KB / KB} MB`);
  }

  async function list() {
    const rows = [];
    for (const id of await ids()) {
      const meta = await readJson(metaFile(id));
      if (isMeta(meta, id)) rows.push(summaryOf(meta));
    }
    rows.sort((a, b) => (a.updatedAt === b.updatedAt ? a.id.localeCompare(b.id) : a.updatedAt < b.updatedAt ? 1 : -1));
    return rows;
  }

  async function get(id) {
    const meta = await readMeta(id);
    return recordOf(meta, await readContent(id));
  }
  // What an open page asks about every few seconds: whether anything changed, without the screens.
  async function head(id) {
    const meta = await readMeta(id);
    return { id: meta.id, title: meta.title, version: meta.version, updatedAt: meta.updatedAt, comments: commentCounts(meta.comments), commentsAt: meta.commentsAt || meta.updatedAt };
  }

  function create(body = {}) {
    return serial(CREATE_QUEUE, async () => {
      const input = isObject(body) ? body : {};
      const title = oneLine(input.title, limits.titleChars, 'title', { required: true });
      const description = oneLine(input.description, limits.descriptionChars, 'description');
      const device = cleanDevice(input.device, 'phone');
      const createdBy = cleanSession(input.createdBy);
      if ((await ids()).length >= limits.prototypes) throw new PrototypeError(409, 'PROTOTYPE_LIMIT', `There are already ${limits.prototypes} prototypes; remove one first`);
      let id = newId();
      while ((await ids()).includes(id)) id = newId();
      const at = stamp();
      const meta = { id, title, description, device, createdBy, createdAt: at, updatedAt: at, version: 0, start: null, screens: 0, comments: [], nextComment: 1, versions: [] };
      await ensureDir(path.join(folder(id), 'versions'));
      await writeAtomic(contentFile(id), { screens: [], css: '' });
      await writeAtomic(metaFile(id), meta);
      return recordOf(meta, { screens: [], css: '' });
    });
  }

  // Which snapshots to drop: the oldest beyond `limits.snapshots`, then the oldest while all together are over the byte limit (the newest one stays always).
  function snapshotsToDrop(versions) {
    const keep = versions.slice();
    const dropped = [];
    while (keep.length > limits.snapshots) dropped.push(keep.shift());
    let total = keep.reduce((sum, entry) => sum + (entry.bytes || 0), 0);
    while (keep.length > 1 && total > limits.snapshotBytes) { const old = keep.shift(); total -= old.bytes || 0; dropped.push(old); }
    return { keep, dropped };
  }

  // A push: replaces every screen and the shared css, and is a new version. body: { screens, css?, start?, message?, title?, description?, device?, baseVersion? }.
  // `by`: the session of an agent ({ instanceId, taskId, terminalId }) or null.
  function push(id, body, { by = null } = {}) {
    if (!isPrototypeId(id)) return Promise.reject(notFound());
    return serial(id, async () => {
      const meta = await readMeta(id);
      const input = isObject(body) ? body : null;
      if (!input) throw invalid('The push is not valid');
      if (input.baseVersion !== undefined && input.baseVersion !== null && input.baseVersion !== meta.version) {
        throw new PrototypeError(409, 'PROTOTYPE_CONFLICT', `The prototype is at version ${meta.version}, not ${input.baseVersion}; pull it again`, { current_version: meta.version });
      }
      const screens = cleanScreens(input.screens);
      const css = cleanCss(input.css);
      let start = meta.start && screens.some(screen => screen.id === meta.start) ? meta.start : screens[0].id;
      if (input.start !== undefined && input.start !== null && input.start !== '') {
        if (typeof input.start !== 'string' || !screens.some(screen => screen.id === input.start)) throw invalid(`The start screen "${String(input.start)}" is not one of the screens`);
        start = input.start;
      }
      const message = oneLine(input.message, limits.messageChars, 'message');
      const title = input.title === undefined ? meta.title : oneLine(input.title, limits.titleChars, 'title', { required: true });
      const description = input.description === undefined ? meta.description : oneLine(input.description, limits.descriptionChars, 'description');
      const device = cleanDevice(input.device, meta.device);
      const at = stamp();
      const version = meta.version + 1;
      const content = { screens, css };
      const snapshot = { n: version, at, message, by: cleanSession(by), title, description, device, start, screens, css };
      const snapshotBytes = bytesOf(snapshot);
      const next = {
        ...meta, title, description, device, start, version, updatedAt: at, screens: screens.length,
        versions: [...meta.versions, { n: version, at, message, by: snapshot.by, bytes: snapshotBytes, screens: screens.length }],
      };
      checkSize(next, content);
      await ensureDir(path.join(folder(id), 'versions'));
      await writeAtomic(versionFile(id, version), snapshot);
      const { keep, dropped } = snapshotsToDrop(next.versions);
      next.versions = keep;
      await writeAtomic(contentFile(id), content);
      await writeAtomic(metaFile(id), next);
      for (const old of dropped) await fs.unlink(versionFile(id, old.n)).catch(() => {});
      return recordOf(next, content);
    });
  }

  // Title, description and device without a new version.
  function update(id, body) {
    if (!isPrototypeId(id)) return Promise.reject(notFound());
    return serial(id, async () => {
      const meta = await readMeta(id);
      const input = isObject(body) ? body : {};
      const next = { ...meta };
      if (input.title !== undefined) next.title = oneLine(input.title, limits.titleChars, 'title', { required: true });
      if (input.description !== undefined) next.description = oneLine(input.description, limits.descriptionChars, 'description');
      if (input.device !== undefined) next.device = cleanDevice(input.device, meta.device);
      next.updatedAt = stamp();
      await writeAtomic(metaFile(id), next);
      return recordOf(next, await readContent(id));
    });
  }

  function remove(id) {
    if (!isPrototypeId(id)) return Promise.reject(notFound());
    return serial(id, async () => {
      await readMeta(id);
      await ensureDir(trashDir);
      await fs.rename(folder(id), path.join(trashDir, `${id}-${stamp().replace(/[:.]/g, '-')}`));
    });
  }

  // The index of the kept versions, oldest first. An entry made before the screen count was kept gets it from its snapshot once (and is written back).
  async function versionsOf(id) {
    const meta = await readMeta(id);
    if (meta.versions.every(entry => Number.isSafeInteger(entry.screens))) return meta.versions;
    return serial(id, async () => {
      const fresh = await readMeta(id);
      let changed = false;
      const versions = [];
      for (const entry of fresh.versions) {
        if (Number.isSafeInteger(entry.screens)) { versions.push(entry); continue; }
        const snapshot = await readJson(versionFile(id, entry.n));
        versions.push({ ...entry, screens: isObject(snapshot) && Array.isArray(snapshot.screens) ? snapshot.screens.length : 0 });
        changed = true;
      }
      if (changed) await writeAtomic(metaFile(id), { ...fresh, versions });
      return versions;
    });
  }
  async function getVersion(id, n) {
    const meta = await readMeta(id);
    const number = Number(n);
    if (!Number.isSafeInteger(number) || !meta.versions.some(entry => entry.n === number)) throw new PrototypeError(404, 'PROTOTYPE_VERSION_NOT_FOUND', 'That version is not kept (the newest 30 are)');
    const snapshot = await readJson(versionFile(id, number));
    if (!isObject(snapshot)) throw new PrototypeError(404, 'PROTOTYPE_VERSION_NOT_FOUND', 'That version is not kept (the newest 30 are)');
    return snapshot;
  }

  // Restore: the snapshot of version n is pushed again as a new version (the history keeps the old latest). body: { baseVersion? }; without it the version that
  // is the latest when the call starts is the base, so a push in between gives the usual 409 PROTOTYPE_CONFLICT.
  async function restore(id, n, body = {}, { by = null } = {}) {
    const meta = await readMeta(id);
    const snapshot = await getVersion(id, n);
    const input = isObject(body) ? body : {};
    const baseVersion = input.baseVersion === undefined || input.baseVersion === null ? meta.version : input.baseVersion;
    return push(id, {
      screens: snapshot.screens, css: snapshot.css, start: snapshot.start || undefined, title: snapshot.title, description: snapshot.description, device: snapshot.device,
      message: `Restored version ${snapshot.n}`, baseVersion,
    }, { by });
  }

  // ---- Comments ----
  // `change(meta)` edits a copy of the meta in place and returns what the call answers.
  function editMeta(id, change) {
    if (!isPrototypeId(id)) return Promise.reject(notFound());
    return serial(id, async () => {
      const meta = await readMeta(id);
      const next = { ...meta, comments: meta.comments.map(comment => ({ ...comment, replies: comment.replies.slice() })) };
      const answer = await change(next);
      next.commentsAt = stamp();
      checkSize(next, await readContent(id));
      await writeAtomic(metaFile(id), next);
      return answer;
    });
  }
  const findComment = (meta, commentId) => {
    const comment = typeof commentId === 'string' && COMMENT_ID.test(commentId) ? meta.comments.find(entry => entry.id === commentId) : null;
    if (!comment) throw commentNotFound();
    return comment;
  };

  function addComment(id, body, { author = 'person' } = {}) {
    return editMeta(id, async meta => {
      if (meta.comments.length >= limits.comments) throw new PrototypeError(409, 'COMMENT_LIMIT', `A prototype has at most ${limits.comments} comments`);
      const content = await readContent(id);
      const fields = cleanComment(body, { screens: content.screens, device: meta.device, version: meta.version, author });
      const n = meta.nextComment || meta.comments.length + 1;
      const comment = { id: `c${n}`, n, ...fields, status: 'open', replies: [], at: stamp() };
      meta.nextComment = n + 1;
      meta.comments.push(comment);
      return comment;
    });
  }
  function addReply(id, commentId, body, { author = 'person' } = {}) {
    return editMeta(id, meta => {
      const comment = findComment(meta, commentId);
      if (comment.replies.length >= limits.replies) throw new PrototypeError(409, 'COMMENT_LIMIT', `A comment has at most ${limits.replies} replies`);
      comment.replies.push({ id: `r${comment.replies.length + 1}`, text: cleanReply(body), author, at: stamp() });
      return comment;
    });
  }
  // body: { status: 'open' | 'resolved', note? }: a note becomes a reply of the same author.
  function setStatus(id, commentId, body, { author = 'person' } = {}) {
    return editMeta(id, meta => {
      const comment = findComment(meta, commentId);
      const status = isObject(body) ? body.status : '';
      if (status !== 'open' && status !== 'resolved') throw invalid('The status is open or resolved');
      if (isObject(body) && typeof body.note === 'string' && body.note.trim()) {
        if (comment.replies.length >= limits.replies) throw new PrototypeError(409, 'COMMENT_LIMIT', `A comment has at most ${limits.replies} replies`);
        comment.replies.push({ id: `r${comment.replies.length + 1}`, text: cleanReply({ text: body.note }), author, at: stamp() });
      }
      comment.status = status;
      if (status === 'resolved') { comment.resolvedAt = stamp(); comment.resolvedBy = author; } else { delete comment.resolvedAt; delete comment.resolvedBy; }
      return comment;
    });
  }

  // ---- The hand-over to the main engine ("Where prototypes live" in docs/design/prototypes.md) ----
  // The whole record of a prototype for another engine's folder ({ meta, content }), and the other way round. An import keeps the id; it refuses an id
  // that is here already (the caller decides what that means).
  async function exportRecord(id) {
    const meta = await readMeta(id);
    return { meta, content: await readContent(id), snapshot: meta.versions.length ? await readJson(versionFile(id, meta.versions[meta.versions.length - 1].n)) : null };
  }
  function importRecord(input) {
    return serial(CREATE_QUEUE, async () => {
      if (!isObject(input) || !isObject(input.meta) || !isObject(input.content)) throw invalid('The import is not a prototype');
      const id = input.meta.id;
      if (!isPrototypeId(id)) throw invalid('The import has no prototype id');
      if ((await ids()).includes(id)) throw new PrototypeError(409, 'PROTOTYPE_EXISTS', 'That prototype is here already', { current_version: (await readMeta(id)).version });
      if ((await ids()).length >= limits.prototypes) throw new PrototypeError(409, 'PROTOTYPE_LIMIT', `There are already ${limits.prototypes} prototypes; remove one first`);
      const screens = input.content.screens.length ? cleanScreens(input.content.screens) : [];
      const css = cleanCss(input.content.css);
      const comments = Array.isArray(input.meta.comments) ? input.meta.comments.filter(isObject).map(importedComment) : [];
      const at = stamp();
      const meta = {
        id, title: oneLine(input.meta.title, limits.titleChars, 'title', { required: true }), description: oneLine(input.meta.description, limits.descriptionChars, 'description'),
        device: cleanDevice(input.meta.device, 'phone'), createdBy: cleanSession(input.meta.createdBy), createdAt: typeof input.meta.createdAt === 'string' ? input.meta.createdAt : at,
        updatedAt: typeof input.meta.updatedAt === 'string' ? input.meta.updatedAt : at, version: Math.max(0, Number(input.meta.version) || 0),
        start: screens.some(screen => screen.id === input.meta.start) ? input.meta.start : screens.length ? screens[0].id : null, screens: screens.length,
        comments, nextComment: Math.max(Number(input.meta.nextComment) || 1, comments.length + 1), versions: [],
      };
      if (meta.version > 0) {
        const snapshot = { n: meta.version, at: meta.updatedAt, message: 'Moved to this engine', by: null, title: meta.title, description: meta.description, device: meta.device, start: meta.start, screens, css };
        meta.versions = [{ n: meta.version, at: meta.updatedAt, message: snapshot.message, by: null, bytes: bytesOf(snapshot), screens: screens.length }];
        checkSize(meta, { screens, css });
        await ensureDir(path.join(folder(id), 'versions'));
        await writeAtomic(versionFile(id, meta.version), snapshot);
      } else await ensureDir(path.join(folder(id), 'versions'));
      await writeAtomic(contentFile(id), { screens, css });
      await writeAtomic(metaFile(id), meta);
      return summaryOf(meta);
    });
  }
  // A prototype that moved to another engine leaves this folder for trash/ (never deleted).
  const release = id => remove(id);

  return { list, get, head, create, push, update, remove, versions: versionsOf, getVersion, restore, addComment, addReply, setStatus, ids, exportRecord, importRecord, release, limits };
}

let shared = null;
function getPrototypeService() {
  if (!shared) shared = createPrototypeService({ dataDir: require('../lib/data-home').paths().root });
  return shared;
}

module.exports = { createPrototypeService, getPrototypeService, PrototypeError, isPrototypeId, cleanSession, cleanScreens, cleanCss, cleanComment, LIMITS };
