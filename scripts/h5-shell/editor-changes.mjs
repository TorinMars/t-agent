// The files git reports as changed in the folder ("The changes panel" in docs/design/file-editor.md). No React and no DOM; the view is EditorChanges.jsx.
import { noRoute } from './editor-workspace.mjs';

export const STATUS_LETTERS = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflicted: 'C' };
export const STATUS_WORDS = { modified: 'Modified', added: 'Added', deleted: 'Deleted', renamed: 'Renamed', untracked: 'Untracked', conflicted: 'Conflicted' };

export function changesOf(ws) {
  ws.changes ||= { data: null, error: '', busy: false, pending: null };
  return ws.changes;
}
// The number on the panel's tab: '' while unknown or clean.
export function changeCount(ws) {
  const data = ws.changes && ws.changes.data;
  if (!data || !data.files.length) return '';
  return `${data.files.length}${data.truncated ? '+' : ''}`;
}

// One request at a time: a second ask while one runs is answered by one more run after it.
export function loadChanges(ws, api) {
  const state = changesOf(ws);
  if (!ws.caps.git) return Promise.resolve();
  if (state.pending) { state.again = true; return state.pending; }
  state.busy = true;
  ws.emit();
  state.pending = (async () => {
    do {
      state.again = false;
      try {
        const data = await api('GET', `${ws.base}/git/status`);
        state.data = data;
        state.error = '';
      } catch (error) {
        state.data = null;
        if (noRoute(error)) ws.caps = { ...ws.caps, git: false };
        else state.error = (error && error.message) || 'FILE_OPERATION_FAILED';
      }
    } while (state.again);
  })().finally(() => { state.busy = false; state.pending = null; ws.emit(); });
  return state.pending;
}

// The two sides of one file's diff: what HEAD holds and what is there now (the open text when the file is open, so unsaved edits are in it).
// -> { original, modified, unsaved } | { message: 'binary' | 'large' | 'unreadable' }
export async function diffSides(ws, api, entry) {
  const base = entry.status === 'untracked' || entry.status === 'added'
    ? { exists: false }
    : await api('GET', `${ws.base}/git/base?path=${encodeURIComponent(entry.old_path || entry.path)}`);
  if (base.binary) return { message: 'binary' };
  if (base.too_large) return { message: 'large' };
  const original = base.exists ? base.content : '';
  if (entry.status === 'deleted') return { original, modified: '', unsaved: false };
  const doc = ws.doc(entry.path);
  if (doc && doc.status === 'ready') return { original, modified: doc.state.doc.toString(), unsaved: ws.isDirty(entry.path) };
  try {
    const file = await api('GET', `${ws.base}/content?path=${encodeURIComponent(entry.path)}`);
    return { original, modified: file.content, unsaved: false };
  } catch (error) {
    if (error.message === 'FILE_UNSUPPORTED') return { message: 'binary' };
    if (error.message === 'FILE_TOO_LARGE') return { message: 'large' };
    if (error.message === 'FILE_NOT_FOUND') return { original, modified: '', unsaved: false };
    return { message: 'unreadable' };
  }
}
