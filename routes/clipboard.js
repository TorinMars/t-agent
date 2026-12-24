'use strict';
// The routes of the shared clipboard ("The API of the page and the Android app" in docs/design/shared-clipboard.md):
//   createClipboardRouter, mounted at /api/clipboard (the page) and /api/android-app/clipboard (the Android app; main engine only there).
//   createClipboardRelayRouter, mounted at /api/tcli (`tcli clip`: the terminal credential, this machine only).
const express = require('express');
const { isPhoneDevice } = require('../services/clipboard-phones');
const { fromThisMachine } = require('../lib/terminal-relay-auth');
const { ClipboardError, withoutEndNewline, MAX_TEXT_BYTES, MAX_IMAGE_BYTES } = require('../services/clipboard-store');

const MAX_WAIT_S = 25;
const BODY_LIMIT = '15mb';
const DEVICE_ID = /^[A-Za-z0-9-]{1,64}$/;
// The most entries one `tcli clip rm` or `restore` call takes.
const MAX_REMOVE = 500;

const defaultClipboard = () => require('../services/shared-clipboard').getSharedClipboard();
const defaultSync = () => require('../services/clipboard-sync').getClipboardSync();
const defaultPhones = () => require('../services/clipboard-phones').getClipboardPhones();
const defaultSelf = () => { const { engine_id: instanceId, name } = require('../services/engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; };

function sendError(res, error) {
  const status = Number.isInteger(error && error.statusCode) ? error.statusCode : 500;
  const code = (error && (error.code || (/^[A-Z0-9_]+$/.test(error.message || '') ? error.message : ''))) || 'CLIPBOARD_FAILED';
  if (status >= 500) console.warn(`Clipboard: ${error && error.message}`);
  res.status(status).set('Cache-Control', 'no-store').json({ error: code, message: status < 500 || error instanceof ClipboardError ? error.message : 'The request failed' });
}
const handle = work => (req, res) => Promise.resolve().then(() => work(req, res)).then(value => { if (value !== undefined) res.set('Cache-Control', 'no-store').json(value); }).catch(error => sendError(res, error));

// The body of a new entry as the store wants it.
function inputOf(body) {
  const value = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (value.kind === 'image') {
    if (typeof value.data !== 'string' || !/^[A-Za-z0-9+/\s]*={0,2}$/.test(value.data)) throw new ClipboardError('CLIPBOARD_INVALID', 'data is the image as base64');
    return { kind: 'image', data: Buffer.from(value.data, 'base64') };
  }
  return { kind: value.kind, text: value.text };
}

function sendImage(res, store, entry) {
  if (!entry || entry.deleted || entry.kind !== 'image' || !store.hasBlob(entry.blob)) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such image', 404);
  res.set('Cache-Control', 'private, max-age=86400').set('X-Content-Type-Options', 'nosniff').type(entry.mime).send(store.readBlob(entry.blob));
}

// Removes the whole history, or with `?keep=pins` everything that is not pinned. Any other `keep` removes nothing: a slip must not clear all.
function clearHistory(store, query) {
  if (query.keep === undefined) return store.clearAll();
  if (query.keep !== 'pins') throw new ClipboardError('VALIDATION_FAILED', 'keep must be pins');
  return store.clearUnpinned();
}

// `here`: made on this computer, so its edge line shows no bubble for it.
function createEntry(clipboard, body, source, here = false) {
  if (!clipboard.enabled()) throw new ClipboardError('CLIPBOARD_OFF', 'The app Shared clipboard is off', 409);
  const add = () => {
    const made = clipboard.store.add(inputOf(body), source);
    // The same content again is still written to this computer's clipboard.
    if (!made.added) clipboard.apply([made.row]);
    return made;
  };
  const { row, added } = here ? clipboard.quietly(add) : add();
  return { entry: clipboard.store.view(row), added };
}

function createClipboardRouter({
  clipboard = defaultClipboard, sync = defaultSync, self = defaultSelf, phones = defaultPhones, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin'),
  // Whether the desktop window of this Mac runs with the shortcut of the history panel on, for the page's hint.
  historyPanel = () => false,
} = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  const json = express.json({ limit: BODY_LIMIT });

  // A request of the Android app carries its install's id; its switch is in the answers as `phone: { share }`.
  const phoneOf = req => {
    const id = String(req.get('x-ta-device') || '');
    if (!DEVICE_ID.test(id)) return {};
    let name = String(req.get('x-ta-device-name') || '');
    try { name = decodeURIComponent(name); } catch { /* as sent */ }
    const phone = phones().seen(id, name);
    return { phone: { share: phone.share } };
  };
  router.get('/', handle(req => {
    const service = clipboard();
    // Only this Mac's own page (a local address) is told about its shortcut.
    const panel = fromThisMachine(req) && service.enabled() && service.device().share && historyPanel();
    return {
      ...service.store.list(req.query), seq: service.store.maxSeq(), device: service.device(), enabled: service.enabled(), ...phoneOf(req), ...(panel ? { history_panel: true } : {}),
      limits: { text_bytes: MAX_TEXT_BYTES, image_bytes: MAX_IMAGE_BYTES },
    };
  }));
  // Long poll: answers at once when something changed after `after`, else on the next change or after `wait` seconds.
  router.get('/changes', handle((req, res) => {
    const service = clipboard();
    const after = Math.max(0, Math.floor(Number(req.query.after)) || 0);
    const wait = Math.min(MAX_WAIT_S, Math.max(0, Number(req.query.wait) || 0));
    const answer = () => ({ ...service.store.changes(after), enabled: service.enabled(), ...phoneOf(req) });
    if (!wait || service.store.maxSeq() !== after) return answer();
    return new Promise(resolve => {
      let unsubscribe = () => {};
      let timer = null;
      const done = () => { clearTimeout(timer); unsubscribe(); res.off('close', done); resolve(res.writableEnded || res.destroyed ? undefined : answer()); };
      unsubscribe = service.store.onChange(() => setImmediate(done));
      timer = setTimeout(done, wait * 1000);
      res.on('close', done);
    });
  }));
  router.get('/entries/:id', handle(req => {
    const service = clipboard();
    const row = service.store.get(req.params.id);
    if (!row || row.deleted) throw new ClipboardError('CLIPBOARD_NOT_FOUND', 'There is no such entry', 404);
    return { entry: service.store.view(row, { full: true }) };
  }));
  router.get('/entries/:id/image', handle((req, res) => { const { store } = clipboard(); sendImage(res, store, store.get(req.params.id)); }));
  router.post('/', json, handle(req => {
    const me = self();
    const given = req.body && typeof req.body.source === 'object' && req.body.source ? req.body.source : {};
    const phone = given.kind === 'phone';
    const device = String(req.get('x-ta-device') || '');
    const source = phone
      ? { kind: 'phone', id: DEVICE_ID.test(device) ? device : 'phone', name: given.name || 'Phone' }
      : { kind: 'web', id: me.instance_id, name: given.name || 'Web page' };
    if (phone && !phones().shares(source.id)) throw new ClipboardError('CLIPBOARD_PAUSED', 'Sharing is off for this phone', 409);
    if (phone && DEVICE_ID.test(device)) phones().seen(device, given.name);
    return createEntry(clipboard(), req.body, source, !phone && fromThisMachine(req));
  }));
  router.delete('/entries/:id', handle(req => {
    const undo = clipboard().store.remove(req.params.id);
    return { ok: true, undo: require('../services/undo-deletes').undoJson(undo) };
  }));
  router.post('/entries/:id/restore', handle(req => {
    const { store } = clipboard();
    return { entry: store.view(store.restore(req.params.id)) };
  }));
  router.put('/entries/:id/pin', express.json({ limit: '4kb' }), handle(req => {
    const { store } = clipboard();
    const row = store.setPin(req.params.id, req.body ? req.body.pinned : undefined);
    return { entry: store.view(row), pins: store.pins() };
  }));
  router.delete('/', handle(req => ({ ok: true, removed: clearHistory(clipboard().store, req.query) })));
  // The engines, then the phones.
  router.get('/devices', handle(async () => ({ devices: [...await sync().devices(), ...phones().devices()] })));
  router.put('/devices/:instanceId', express.json({ limit: '4kb' }), handle(async req => {
    const share = req.body && req.body.share;
    const id = req.params.instanceId;
    if (!isPhoneDevice(id)) return { devices: [...await sync().setDevice(id, share), ...phones().devices()] };
    if (typeof share !== 'boolean') throw new ClipboardError('VALIDATION_FAILED', 'share must be true or false');
    if (!phones().setShare(id, share)) throw new ClipboardError('CLIPBOARD_DEVICE_UNKNOWN', 'There is no such device', 404);
    return { devices: [...await sync().devices(), ...phones().devices()] };
  }));
  return router;
}

function createClipboardRelayRouter({
  clipboard = defaultClipboard, self = defaultSelf, db = require('../db'), verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = require('../lib/terminal-relay-auth').fromThisMachine, grants = undefined,
} = {}) {
  const { isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');
  const router = express.Router();
  const gate = (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'clip', scope: null, what: 'tcli clip', grants });
    if (checked.error) { const { status, code, message } = refusal(checked); return res.status(status).json({ error: code, message }); }
    return next();
  };
  const find = id => {
    const { store } = clipboard();
    const row = id === 'latest' ? store.newest() : store.get(id);
    if (!row || row.deleted) throw new ClipboardError('CLIPBOARD_NOT_FOUND', id === 'latest' ? 'The history is empty' : 'There is no such entry', 404);
    return row;
  };
  router.get('/clip', gate, handle(req => clipboard().store.list(req.query)));
  router.get('/clip/:id', gate, handle(req => ({ entry: clipboard().store.view(find(req.params.id), { full: true }) })));
  router.get('/clip/:id/image', gate, handle((req, res) => { sendImage(res, clipboard().store, find(req.params.id)); }));
  router.post('/clip', gate, express.json({ limit: BODY_LIMIT }), handle(req => {
    const me = self();
    // `tcli clip set` sets the clipboard of this computer too, so its source is not the engine itself.
    return createEntry(clipboard(), req.body, { kind: 'web', id: me.instance_id, name: `${me.name} (tcli)` }, true);
  }));
  router.delete('/clip', gate, handle(req => ({ ok: true, removed: clearHistory(clipboard().store, req.query) })));
  // `tcli clip pin` and `unpin`.
  router.put('/clip/:id/pin', gate, express.json({ limit: '4kb' }), handle(req => {
    const { store } = clipboard();
    return { entry: store.view(store.setPin(req.params.id, req.body ? req.body.pinned : undefined)) };
  }));
  // `tcli clip rm` and `restore`: the delete and the Undo of the page, entry by entry. The ids are in the body and never in the path, where an
  // empty or dot id would end up at the route that clears everything.
  const idsOf = body => {
    const ids = body && body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_REMOVE || !ids.every(id => typeof id === 'string')) throw new ClipboardError('CLIPBOARD_INVALID', 'ids is a list of 1 to 500 entry ids');
    return [...new Set(ids)];
  };
  const json = express.json({ limit: BODY_LIMIT });
  router.post('/clip/remove', gate, json, handle(req => {
    const { store } = clipboard();
    const removed = [];
    const missing = [];
    for (const id of idsOf(req.body)) {
      const row = store.get(id);
      if (!row || row.deleted) { missing.push(id); continue; }
      store.remove(id);
      removed.push(store.view(row));
    }
    return { removed, missing };
  }));
  // Without `yes: true` it only counts.
  router.post('/clip/remove-text', gate, json, handle(req => {
    const { text, yes } = req.body || {};
    if (typeof text !== 'string' || !withoutEndNewline(text)) throw new ClipboardError('CLIPBOARD_INVALID', 'There is no text');
    const { store } = clipboard();
    const rows = store.withText(text);
    const taken = yes === true ? rows.slice(0, MAX_REMOVE) : [];
    for (const row of taken) store.remove(row.id);
    return {
      matched: rows.length, removed: taken.length, remaining: rows.length - taken.length, limit: MAX_REMOVE, ids: taken.map(row => row.id),
      oldest: rows.length ? rows[0].created_at : null, newest: rows.length ? rows[rows.length - 1].created_at : null,
    };
  }));
  router.post('/clip/restore', gate, json, handle(req => {
    const { store } = clipboard();
    const restored = [];
    const missing = [];
    for (const id of idsOf(req.body)) {
      try { restored.push(store.view(store.restore(id))); } catch (error) {
        if (!['DELETE_NOT_UNDOABLE', 'UNDO_EXPIRED', 'INVALID_UNDO_REF'].includes(error.message) && error.code !== 'DELETE_NOT_UNDOABLE') throw error;
        missing.push(id);
      }
    }
    return { restored, missing };
  }));
  return router;
}

module.exports = { createClipboardRouter, createClipboardRelayRouter };
