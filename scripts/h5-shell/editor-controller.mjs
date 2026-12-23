// What the Editor app keeps for as long as the page is open, also while its layer is closed: one workspace per task (editor-workspace.mjs), so unsaved
// text stays when another session is shown, the shared choices (side bar, word wrap, auto save) and the question before unsaved text is given up.
// "Saving and conflicts" and "State kept on the server" in docs/design/file-editor.md.
import { api, t } from './common.jsx';
import { createWorkspace } from './editor-workspace.mjs';
import { AUTOSAVE_KEY, LAYOUT_KEY, WRAP_KEY, decodeLayout, encodeLayout, taskKey } from './editor-shared.mjs';
import { keep } from './keep.mjs';

const memory = new Map(); // a page without the shared page state (a harness): kept for the page's life
export const shared = {
  get(name) { const state = window.TAPageState; return state ? state.get(name) : memory.get(name); },
  set(name, value) { const state = window.TAPageState; if (state) state.set(name, value); else memory.set(name, value); },
  subscribe(listener) { const state = window.TAPageState; return state ? state.subscribe(listener) : () => {}; },
};
export const readWrap = () => shared.get(WRAP_KEY) === true;
export const writeWrap = on => shared.set(WRAP_KEY, on);
export const readAutoSave = () => shared.get(AUTOSAVE_KEY) === true;
export const readLayout = () => decodeLayout(shared.get(LAYOUT_KEY));
export const writeLayout = layout => shared.set(LAYOUT_KEY, encodeLayout(layout));

const workspaces = new Map();
export const allWorkspaces = () => [...workspaces.values()];
export function workspaceFor(target, extensions) {
  let ws = workspaces.get(target.key);
  if (ws) { ws.retarget(target); return ws; }
  const key = taskKey(target.instanceId, target.taskId);
  ws = createWorkspace({ target, sharedKey: key, api, store: shared, extensions: (doc, text) => extensions(doc, text, ws) });
  ws.files = { expanded: new Set(), hidden: false, known: new Set() }; // the tree of this task, kept while the page is open
  ws.recentOpened = [];
  workspaces.set(target.key, ws);
  void ws.probe();
  return ws;
}
export const anyDirty = () => allWorkspaces().some(ws => ws.dirtyPaths().length > 0);

// The one question before unsaved text is given up: true when the caller may go on. `list`: [{ ws, path }] with unsaved text.
export async function settleUnsaved(ui, list) {
  const dirty = list.filter(item => item.ws.isDirty(item.path));
  if (!dirty.length) return true;
  const names = dirty.map(item => item.path);
  const answer = await ui.confirm({
    title: dirty.length === 1 ? t('Save the changes to this file?') : t('Save the changes to these files?'),
    body: [...names.slice(0, 6).map(raw => ({ raw })), ...(names.length > 6 ? [{ raw: '…' }] : []), t('Changes that are not saved are lost.')],
    cancelLabel: t('Cancel'), extraLabel: t('Don\'t save'), confirmLabel: t('Save'),
  });
  if (answer === false) return false;
  if (answer === 'extra') {
    for (const item of dirty) item.ws.revert([item.path]);
    return true;
  }
  for (const item of dirty) {
    const result = await item.ws.save(item.path);
    if (!result.ok && !result.skipped) {
      ui.notify(`${t('Could not save')}: ${keep(item.path)}`, 'error');
      return false;
    }
  }
  return true;
}
export const unsavedOf = list => list.flatMap(ws => ws.dirtyPaths().map(path => ({ ws, path })));

let guarded = false;
// Leaving the page with unsaved text asks (the browser's own question).
export function guardUnload() {
  if (guarded) return;
  guarded = true;
  window.addEventListener('beforeunload', event => {
    if (!anyDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  });
}
