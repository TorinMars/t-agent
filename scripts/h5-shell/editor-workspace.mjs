// The files of one task as the Editor app holds them: the tabs, the text of every open file (a CodeMirror state, so its undo history stays while another
// file is shown), saving with its conflict check, the watch for changes on disk and the file operations of the tree ("Saving and conflicts", "Changes on
// disk" and "The Files panel" in docs/design/file-editor.md). No React and no DOM, so a Node test can drive it; the view is EditorPane.jsx.
import { EditorState } from '@codemirror/state';
import { closeTabs, createHistory, emptyTabs, keepTab, openTab, renameTabs } from './editor-model.mjs';
import { decodeTabs, encodeTabs } from './editor-shared.mjs';
import { diffStat, isInside, movedPath, parentOf, textChange } from './editor-util.mjs';

export const LARGE_FILE = 1024 * 1024; // above this the heavy extras are off
export const STAT_MAX = 200;

// What an engine can do. `capabilities`: null for the local engine (everything), else the list of its `/info`.
export function capabilitiesOf(capabilities) {
  const has = name => capabilities === null || (Array.isArray(capabilities) && capabilities.includes(name));
  return { stat: has('files:stat'), names: has('files:names'), trash: has('files:trash'), search: has('files:search'), git: has('files:git'), java: has('files:java-definition') };
}
// A route that does not exist at all (an engine older than it): a 404 that carries no error code of the file API.
export const noRoute = error => Boolean(error) && (error.status === 405 || (error.status === 501 && /^FILE_\w+_UNSUPPORTED$/.test(error.message)) || (error.status === 404 && !(error.data && error.data.error)));
// A server from before the Editor's routes has none of them.
const noCaps = () => capabilitiesOf([]);
const codeOf = error => (error && error.message) || 'FILE_OPERATION_FAILED';

// `target`: { key, base, instanceId, taskId, capabilities }. `store`: the shared page state ({ get, set }). `api(method, url, body)`.
export function createWorkspace({ target, sharedKey, api, store, extensions = () => [], now = () => Date.now() }) {
  const listeners = new Set();
  const docs = new Map();
  let version = 0;
  const ws = {
    target, docs, history: createHistory(), sharedKey,
    model: emptyTabs(), synced: emptyTabs(),
    caps: capabilitiesOf(target.capabilities),
    writable: true,
    get base() { return ws.target.base; },
    get version() { return version; },
  };
  ws.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
  const emit = () => { version += 1; for (const listener of listeners) listener(); };
  ws.emit = emit;
  // Counts what changed files of the folder (a save, a file operation, a replace, a reload from disk): the changes panel reads git again.
  ws.writes = 0;
  ws.touched = () => { ws.writes += 1; emit(); };
  const url = suffix => `${ws.target.base}${suffix}`;
  const content = path => api('GET', url(`/content?path=${encodeURIComponent(path)}`));

  // The same task with newer facts: an engine's capabilities may be known only after its `/info` was read.
  ws.retarget = next => {
    const changed = JSON.stringify(next.capabilities) !== JSON.stringify(ws.target.capabilities);
    ws.target = next;
    if (changed) { ws.caps = capabilitiesOf(next.capabilities); emit(); }
  };

  ws.isDirty = path => {
    const doc = docs.get(path);
    return Boolean(doc && doc.state && doc.state.doc !== doc.saved && !doc.state.doc.eq(doc.saved));
  };
  ws.dirtyPaths = () => [...docs.keys()].filter(ws.isDirty);
  ws.doc = path => docs.get(path) || null;
  ws.activeDoc = () => (ws.model.active ? docs.get(ws.model.active) || null : null);

  // ---- The shared state ----
  function persist() {
    if (!sharedKey) return;
    const value = encodeTabs(store.get(sharedKey), ws.synced, ws.model, now());
    ws.synced = ws.model;
    if (value) store.set(sharedKey, value);
  }
  function setModel(model) {
    if (model === ws.model) return;
    ws.model = model;
    for (const path of [...docs.keys()]) if (!model.tabs.some(tab => tab.path === path)) docs.delete(path);
    persist();
    emit();
    ws.ensureActive();
  }
  // The tabs kept on the server (restored after a reload, or changed by another device). A tab with unsaved edits is never closed from there.
  ws.applyShared = () => {
    if (!sharedKey) return;
    const next = decodeTabs(store.get(sharedKey));
    const same = next.tabs.map(tab => `${tab.path}:${tab.preview}`).join('\n') === ws.synced.tabs.map(tab => `${tab.path}:${tab.preview}`).join('\n');
    if (same) return;
    const kept = ws.model.tabs.filter(tab => ws.isDirty(tab.path) && !next.tabs.some(item => item.path === tab.path));
    const tabs = [...next.tabs, ...kept];
    const active = ws.model.active && tabs.some(tab => tab.path === ws.model.active) ? ws.model.active : next.active;
    ws.synced = next;
    setModel({ tabs, active });
  };

  // ---- Reading ----
  function makeState(doc, text) {
    return EditorState.create({ doc: text, extensions: extensions(doc, text) });
  }
  async function load(doc) {
    doc.status = 'loading';
    emit();
    try {
      const file = await content(doc.path);
      doc.large = file.content.length > LARGE_FILE;
      doc.eol = file.eol === '\r\n' ? '\r\n' : '\n';
      doc.bom = Boolean(file.bom);
      doc.revision = file.revision;
      doc.state = makeState(doc, file.content);
      doc.saved = doc.state.doc;
      doc.status = 'ready';
      doc.disk = null;
    } catch (error) {
      doc.status = 'error';
      doc.error = codeOf(error);
    }
    emit();
  }
  // The active tab gets its text the first time it is shown (tabs restored from the shared state are read only when looked at).
  ws.ensureActive = () => {
    const path = ws.model.active;
    if (!path || docs.has(path)) return null;
    const doc = { path, status: 'new', state: null, saved: null, revision: null, eol: '\n', bom: false, disk: null, seen: null, large: false, view: null, saving: false, conflict: null, reloadedAt: 0, savedAt: 0 };
    docs.set(path, doc);
    return load(doc);
  };
  ws.open = async (path, { preview = false } = {}) => {
    setModel(openTab(ws.model, path, { preview, dirty: ws.isDirty }));
    const doc = docs.get(path);
    if (doc && doc.status === 'error') await load(doc);
    else await ws.ensureActive();
    while (docs.get(path) && docs.get(path).status === 'loading') await new Promise(resolve => { const stop = ws.subscribe(() => { stop(); resolve(); }); });
    return docs.get(path) || null;
  };
  ws.activate = path => { setModel(openTab(ws.model, path, { preview: Boolean(ws.model.tabs.find(tab => tab.path === path)?.preview), dirty: ws.isDirty })); };
  ws.keep = path => setModel(keepTab(ws.model, path));
  ws.close = paths => setModel(closeTabs(ws.model, paths));
  // Gives up the unsaved text of `paths` (the person chose "Don't save").
  ws.revert = paths => {
    for (const path of paths) {
      const doc = docs.get(path);
      if (doc && doc.state && ws.isDirty(path)) apply(doc, { changes: { from: 0, to: doc.state.doc.length, insert: doc.saved.toString() } });
    }
    emit();
  };
  function apply(doc, spec) {
    if (doc.view) doc.view.dispatch(spec);
    else doc.state = doc.state.update(spec).state;
  }
  // The view reports every new state of the file it shows.
  ws.update = (doc, state, edited) => {
    const before = ws.isDirty(doc.path);
    doc.state = state;
    if (!edited) return;
    const tab = ws.model.tabs.find(item => item.path === doc.path);
    if (tab && tab.preview && ws.isDirty(doc.path)) { ws.keep(doc.path); return; }
    if (before !== ws.isDirty(doc.path)) emit();
  };

  // ---- Saving ----
  async function makeParents(path) {
    const folders = [];
    for (let folder = parentOf(path); folder; folder = parentOf(folder)) folders.unshift(folder);
    for (const folder of folders) {
      try { await api('POST', ws.target.base, { path: folder, type: 'directory' }); } catch (error) { if (codeOf(error) !== 'FILE_EXISTS') throw error; }
    }
  }
  // -> { ok: true } | { conflict: true } | { error: code } | { skipped: true } (nothing to save).
  ws.save = async (path, { force = false } = {}) => {
    const doc = docs.get(path);
    if (!doc || doc.status !== 'ready') return { skipped: true };
    if (doc.saving) { await doc.saving; return ws.save(path, { force }); }
    if (!force && !ws.isDirty(path) && doc.disk !== 'deleted') return { skipped: true };
    if (!ws.writable) return { error: 'FILE_FORBIDDEN' };
    let done;
    doc.saving = new Promise(resolve => { done = resolve; });
    emit();
    const text = doc.state.doc;
    let result;
    try {
      let revision = doc.revision;
      let overwrite = force;
      if (doc.disk === 'deleted') {
        await makeParents(path);
        try { await api('POST', ws.target.base, { path, type: 'file' }); } catch (error) { if (codeOf(error) !== 'FILE_EXISTS') throw error; }
        overwrite = true;
      }
      const saved = await api('PUT', url('/content'), { path, content: text.toString(), revision, ...(overwrite ? { force: true } : {}) });
      doc.revision = saved.revision;
      doc.saved = text;
      doc.disk = null;
      doc.conflict = null;
      doc.savedAt = now();
      ws.writes += 1;
      result = { ok: true };
    } catch (error) {
      const code = codeOf(error);
      if (code === 'FILE_CONFLICT') result = { conflict: true };
      else if (code === 'FILE_NOT_FOUND' && doc.disk !== 'deleted') { doc.disk = 'deleted'; result = { error: code }; }
      else result = { error: code };
    }
    doc.saving = false;
    done();
    if (result.conflict) await ws.readDisk(path);
    emit();
    return result;
  };
  ws.saveAll = async () => {
    const results = [];
    for (const path of ws.dirtyPaths()) results.push({ path, ...await ws.save(path) });
    return results;
  };
  // The file as it is on disk now, for the conflict dialog and the compare view (`doc.conflict`).
  ws.readDisk = async path => {
    const doc = docs.get(path);
    if (!doc) return null;
    try {
      const file = await content(path);
      doc.conflict = { content: file.content, revision: file.revision };
    } catch (error) { doc.conflict = { content: null, error: codeOf(error), revision: null }; }
    emit();
    return doc.conflict;
  };

  // ---- Changes on disk ----
  // Reads the file again in place: only the changed range is replaced, so the selection and the scroll position stay where they can.
  ws.reload = async (path, { automatic = false } = {}) => {
    const doc = docs.get(path);
    if (!doc) return false;
    if (doc.status !== 'ready') { await load(doc); return doc.status === 'ready'; }
    const before = doc.state.doc;
    let file;
    try { file = await content(path); } catch (error) {
      doc.disk = codeOf(error) === 'FILE_NOT_FOUND' ? 'deleted' : 'changed';
      emit();
      return false;
    }
    // Typed while the file was read: the typed text is not replaced behind the person's back.
    if (automatic && doc.state.doc !== before) { doc.disk = 'changed'; doc.seen = file.revision; emit(); return false; }
    const change = textChange(doc.state.doc.toString(), file.content);
    if (change) apply(doc, { changes: change });
    doc.saved = doc.state.doc;
    doc.revision = file.revision;
    doc.eol = file.eol === '\r\n' ? '\r\n' : '\n';
    doc.bom = Boolean(file.bom);
    doc.disk = null;
    doc.conflict = null;
    if (change) { doc.reloadedAt = now(); ws.writes += 1; }
    emit();
    return true;
  };
  // "Keep mine": the bar goes, and saving writes over the version that was seen.
  ws.keepMine = path => {
    const doc = docs.get(path);
    if (!doc) return;
    if (doc.disk === 'changed' && doc.seen) doc.revision = doc.seen;
    if (doc.disk === 'changed') doc.disk = null;
    doc.dismissed = doc.disk === 'deleted';
    emit();
  };
  const watched = () => [...docs.values()].filter(doc => doc.status === 'ready' && !doc.saving);
  async function act(changes) {
    for (const change of changes) {
      const doc = docs.get(change.path);
      if (!doc) continue;
      if (change.action === 'deleted') { doc.disk = 'deleted'; doc.dismissed = false; emit(); }
      else if (change.action === 'clear') { doc.disk = null; emit(); }
      else if (change.action === 'changed') { doc.disk = 'changed'; doc.seen = change.revision; emit(); }
      else await ws.reload(change.path, { automatic: true });
    }
  }
  const snapshot = doc => ({ path: doc.path, revision: doc.revision, dirty: ws.isDirty(doc.path), disk: doc.disk, seen: doc.seen });
  let checking = null;
  // Asks what changed on disk. `full`: an engine without `files:stat` reads each open file (on focus only).
  ws.check = ({ full = false } = {}) => {
    if (checking) return checking;
    checking = (async () => {
      const list = watched().slice(0, STAT_MAX);
      if (!list.length) return;
      // An answer that was asked before a save or a reload of this file says nothing about it.
      const asked = new Map(list.map(doc => [doc, doc.revision]));
      const current = doc => !doc.saving && doc.revision === asked.get(doc);
      if (ws.caps.stat) {
        try {
          const answer = await api('POST', url('/stat'), { paths: list.map(doc => doc.path) });
          await act(diffStat(list.filter(current).map(snapshot), answer.files));
        } catch (error) { if (noRoute(error)) { ws.caps = noCaps(); emit(); } }
        return;
      }
      if (!full) return;
      for (const doc of list) {
        let files;
        try { const file = await content(doc.path); files = [{ path: doc.path, exists: true, type: 'file', revision: file.revision }]; }
        catch (error) {
          if (codeOf(error) !== 'FILE_NOT_FOUND') continue;
          files = [{ path: doc.path, exists: false }];
        }
        if (current(doc)) await act(diffStat([snapshot(doc)], files));
      }
    })().finally(() => { checking = null; });
    return checking;
  };
  // The local engine always has the new routes; a server that has not restarted yet does not. One empty stat tells.
  ws.probe = async () => {
    if (!ws.caps.stat) return;
    try { await api('POST', url('/stat'), { paths: [] }); } catch (error) { if (noRoute(error)) { ws.caps = noCaps(); emit(); } }
  };

  // ---- The tree's file operations ----
  ws.create = async (path, type) => { await api('POST', ws.target.base, { path, type }); ws.touched(); };
  ws.rename = async (from, to) => {
    await api('PATCH', ws.target.base, { path: from, newPath: to });
    for (const [path, doc] of [...docs]) {
      if (!isInside(path, from)) continue;
      docs.delete(path);
      doc.path = movedPath(path, from, to);
      docs.set(doc.path, doc);
    }
    ws.history.rename(from, to);
    setModel(renameTabs(ws.model, from, to));
    ws.touched();
  };
  const gone = path => {
    for (const [open, doc] of docs) if (isInside(open, path)) { doc.disk = 'deleted'; doc.dismissed = false; }
    ws.touched();
  };
  // Deletes to the engine's trash when it has one -> { trashId } | { ask: true } (deleting for good needs a confirmation).
  ws.trash = async (path, folder) => {
    if (!ws.caps.trash) return { ask: true };
    let answer;
    try { answer = await api('DELETE', ws.target.base, { path, recursive: folder, trash: true }); }
    catch (error) { if (['TRASH_TOO_LARGE', 'FILE_TRASH_UNSUPPORTED'].includes(codeOf(error))) return { ask: true }; throw error; }
    gone(path);
    return { trashId: answer && answer.trash_id ? answer.trash_id : null };
  };
  ws.destroy = async (path, folder) => { await api('DELETE', ws.target.base, { path, recursive: folder }); gone(path); };
  ws.restore = async (trashId, path) => {
    await api('POST', url('/restore'), { trash_id: trashId });
    for (const [open, doc] of docs) if (isInside(open, path)) doc.disk = null;
    ws.touched();
    await ws.check({ full: true });
  };

  ws.model = sharedKey ? decodeTabs(store.get(sharedKey)) : emptyTabs();
  ws.synced = ws.model;
  return ws;
}
