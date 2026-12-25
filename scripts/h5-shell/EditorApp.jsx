import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogTitle from '@mui/material/DialogTitle';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { gotoLine, openSearchPanel } from '@codemirror/search';
import { api, errorText, named, t, tfill, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { TopLayer } from './TopLayer.jsx';
import { trackSub } from './layer-subs.mjs';
import { NavMenuButton } from './NavMenuButton.jsx';
import { SHEET_HEADER_SX } from './top-sheet.jsx';
import { appById } from './apps-registry.mjs';
import { openAppSettings } from './app-open.mjs';
import { settingsIdOf } from './command-index.mjs';
import { appTarget, clearAppTarget, isApp } from './store.mjs';
import { kindOf, RAW_KINDS, editorLanguageOf } from './file-kinds.mjs';
import { SIDE_MAX, SIDE_MIN } from './editor-shared.mjs';
import { baseName, parentOf } from './editor-util.mjs';
import { othersOf, savedOf } from './editor-model.mjs';
import {
  allWorkspaces, guardUnload, readAutoSave, readLayout, readWrap, settleUnsaved, shared, unsavedOf, workspaceFor, writeLayout, writeWrap,
} from './editor-controller.mjs';
import { copyPath, downloadPath, insertPath } from './editor-actions.mjs';
import { fileExtensions } from './editor-cm.mjs';
import { LANGUAGE_LABELS } from './editor-languages.mjs';
import { addEditorExtension, addPanel, listPanels } from './editor-extensions.mjs';
import { EditorPane, revealPlace } from './EditorPane.jsx';
import { EditorTabs, TabMark, tabState } from './EditorTabs.jsx';
import { EditorTree } from './EditorTree.jsx';
import { EditorQuickOpen } from './EditorQuickOpen.jsx';
import { ConflictDialog, MoveDialog } from './EditorDialogs.jsx';
import { EditorCompare } from './EditorCompare.jsx';
import { EditorSearch } from './EditorSearch.jsx';
import { EditorChanges } from './EditorChanges.jsx';
import { EditorDiff } from './EditorDiff.jsx';
import { runSearch, searchOf } from './editor-search.mjs';
import { changeCount, loadChanges } from './editor-changes.mjs';
import { definitionExtension, findDefinition } from './editor-definition.mjs';
import { DiskBar, KeyboardBar, StatusBar } from './EditorBars.jsx';

addPanel({ id: 'files', label: 'Files', icon: 'folder', Component: EditorTree });
addPanel({ id: 'search', label: 'Search', icon: 'search', Component: EditorSearch });
addPanel({ id: 'changes', label: 'Changes', icon: 'sync', Component: EditorChanges, badge: changeCount });
addEditorExtension(definitionExtension);
guardUnload();

const AUTOSAVE_MS = 1000;
const WATCH_MS = 4000;
const UNDO_MS = 8000;
const CHANGES_MS = 15000;
const apple = () => /Mac|iPhone|iPad|iPod/.test(navigator.platform || '');
const useSharedValue = read => {
  const [value, setValue] = useState(read);
  useEffect(() => shared.subscribe(() => setValue(current => { const next = read(); return JSON.stringify(next) === JSON.stringify(current) ? current : next; })), [read]);
  return [value, setValue];
};
const blankStatus = { line: 1, column: 1, selected: 0 };
const statusOf = state => {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.head);
  return { line: line.number, column: range.head - line.from + 1, selected: state.selection.ranges.reduce((sum, item) => sum + item.to - item.from, 0) };
};

// The message instead of the editor when there is nothing it can edit ("What it edits" in docs/design/file-editor.md).
function unavailable(target) {
  if (!target || !target.taskId) return 'Choose a session first: the editor edits the folder of its task';
  if (target.hidden) return 'This task is hidden on this device';
  if (target.offline) return 'This engine is offline: its files cannot be read now';
  if (!target.dir) return 'This task has no working directory';
  return '';
}

export function EditorPage({ state, ui }) {
  const open = isApp(state, 'editor');
  const phone = !state.wide;
  const theme = useTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const [wrap, setWrap] = useSharedValue(readWrap);
  const [layout, setLayout] = useSharedValue(readLayout);
  const wrapRef = useRef(wrap);
  wrapRef.current = wrap;
  const target = state.editorTarget;

  const makeExtensions = useCallback((doc, text, ws) => fileExtensions({ doc, text, theme: themeRef.current, wrap: wrapRef.current, readOnly: !ws.writable }), []);

  // ---- Which task's folder is shown: it follows the session, and asks before it leaves unsaved text ----
  const [shownKey, setShownKey] = useState(null);
  const targets = useRef(new Map());
  if (target && target.key) targets.current.set(target.key, target);
  const declined = useRef(null);
  const asking = useRef(false);
  const wantedKey = target ? target.key : null;
  useEffect(() => {
    if (!open || wantedKey === shownKey || asking.current) return;
    if (declined.current === wantedKey) return;
    declined.current = null;
    const old = allWorkspaces().find(item => item.target.key === shownKey);
    if (!old || !old.dirtyPaths().length) { setShownKey(wantedKey); return; }
    asking.current = true;
    void settleUnsaved(ui, unsavedOf([old])).then(ok => {
      asking.current = false;
      if (ok) setShownKey(wantedKey); else { declined.current = wantedKey; clearAppTarget(ui, 'editor'); }
    });
  }, [open, wantedKey, shownKey, ui]);
  useEffect(() => { if (!open) declined.current = null; }, [open]);

  const shownTargetInfo = shownKey === wantedKey ? target : targets.current.get(shownKey) || null;
  const message = unavailable(shownTargetInfo);
  const ws = useMemo(() => (shownTargetInfo && !message ? workspaceFor(shownTargetInfo, makeExtensions) : null), [shownTargetInfo && shownTargetInfo.key, shownTargetInfo && shownTargetInfo.base, message]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ws && shownTargetInfo) ws.retarget(shownTargetInfo); }, [ws, shownTargetInfo && JSON.stringify(shownTargetInfo)]); // eslint-disable-line react-hooks/exhaustive-deps
  useSyncExternalStore(useCallback(listener => (ws ? ws.subscribe(listener) : () => {}), [ws]), () => (ws ? ws.version : 0));
  useEffect(() => {
    if (!ws) return undefined;
    ws.applyShared();
    void ws.ensureActive();
    return shared.subscribe(() => ws.applyShared());
  }, [ws]);

  const [quick, setQuick] = useState(false);
  const [conflict, setConflict] = useState(null); // the path of the open conflict dialog
  const [compare, setCompare] = useState(null);
  const [drawer, setDrawer] = useState(false);
  const [moving, setMoving] = useState(null);
  const [status, setStatus] = useState(blankStatus);
  const [panel, setPanel] = useState('files');
  const [diff, setDiff] = useState(null); // the changed file whose diff is shown
  const [choices, setChoices] = useState(null); // several definitions to choose from
  const [finding, setFinding] = useState(false);
  useEffect(() => { setQuick(false); setConflict(null); setCompare(null); setMoving(null); setDiff(null); setChoices(null); setFinding(false); }, [ws]);
  useEffect(() => { if (!open) { setQuick(false); setDrawer(false); setChoices(null); } }, [open]);

  const live = useRef({});
  live.current = { ws, ui, conflict, compare, phone };
  const editor = useMemo(() => ({ view: null, tree: null }), []);
  editor.ui = ui;
  editor.touch = state.input === 'touch';
  editor.workspace = ws;
  editor.openDocuments = () => (ws ? ws.model.tabs.map(tab => ws.doc(tab.path)).filter(Boolean) : []);

  const viewOf = () => (editor.view && editor.view.current) || null;
  const place = () => {
    const { ws: current } = live.current;
    const view = viewOf();
    if (!current || !current.model.active) return null;
    if (!view) return { path: current.model.active, line: 1, column: 1 };
    const at = statusOf(view.state);
    return { path: current.model.active, line: at.line, column: at.column };
  };
  // Opens a file at a place (`length` selects that much); `record` puts it into Back and forward.
  editor.openFile = async (path, { line = null, column = null, length = 0, preview = false, record = true } = {}) => {
    const current = live.current.ws;
    if (!current) return null;
    const kind = kindOf(path);
    if (kind === 'image' || RAW_KINDS.has(kind)) {
      if (current.target.key === (live.current.ui.get().editorTarget || {}).key) live.current.ui.actions.openTreeFile(path);
      else live.current.ui.notify(t('Show the session of this task to open this file'), 'info');
      return null;
    }
    if (record) current.history.go(place(), { path, line: line || 1, column: column || 1 });
    setDrawer(false);
    setCompare(null);
    setDiff(null);
    const doc = await current.open(path, { preview });
    current.recentOpened = [path, ...current.recentOpened.filter(item => item !== path)].slice(0, 20);
    if (doc && line) {
      if (doc.view) revealPlace(doc.view, { line, column, length }); else doc.reveal = { line, column, length };
    }
    // A preview (one click or Enter in the tree) leaves the focus on the row, so that F2, Delete and the arrows stay with the tree. And never out of a name
    // that is being typed: the file may arrive after the person has moved on, and the field gives up when it loses the focus.
    if (doc && !editor.touch && !preview) setTimeout(() => { if (!document.getElementById('h5-editor-name')) viewOf()?.focus(); }, 0);
    return doc;
  };
  const jump = next => { if (next) void editor.openFile(next.path, { line: next.line, column: next.column, record: false }); };
  const back = () => { const current = live.current.ws; if (current) jump(current.history.back(place())); };
  const forward = () => { const current = live.current.ws; if (current) jump(current.history.forward(place())); };

  // ---- The panels, the diff and Go to Definition ----
  editor.diffPath = diff ? diff.path : null;
  editor.openDiff = entry => { setCompare(null); setDrawer(false); setDiff(entry); };
  const showPanel = id => {
    const current = live.current.ws;
    if (!current) return;
    setPanel(id);
    if (live.current.phone) setDrawer(true);
    else if (!layout.shown) { const next = { ...layout, shown: true }; setLayout(next); writeLayout(next); }
  };
  // Search in files, with the selected text as what is searched.
  const searchFiles = replace => {
    const current = live.current.ws;
    if (!current) return;
    const view = viewOf();
    const range = view && view.state.selection.main;
    const selected = range && !range.empty ? view.state.sliceDoc(range.from, range.to) : '';
    const state = searchOf(current);
    if (selected && !selected.includes('\n') && selected.length <= 200) state.q = selected;
    if (replace) state.showReplace = true;
    state.focus += 1;
    showPanel('search');
    if (state.q) void runSearch(current, api);
    current.emit();
  };
  const sequence = useRef(0);
  const openDefinition = item => void editor.openFile(item.path, { line: item.line, column: item.column, length: item.end_column - item.column });
  editor.goToDefinition = async () => {
    const current = live.current.ws;
    const view = viewOf();
    const path = current && current.model.active;
    if (!view || !path || editorLanguageOf(path) !== 'java') return;
    if (!current.caps.java) { ui.notify(t('This engine is older and cannot do this'), 'info'); return; }
    const asked = sequence.current += 1;
    setFinding(true);
    let answer;
    try { answer = await findDefinition(current, api, { path, state: view.state }); }
    catch (error) {
      if (asked === sequence.current) { setFinding(false); ui.notify(`${t('Could not find the definition')}: ${errorText(error)}`, 'error'); }
      return;
    }
    if (asked !== sequence.current) return;
    setFinding(false);
    // The person has gone elsewhere meanwhile.
    if (live.current.ws !== current || current.model.active !== path) return;
    const found = answer.definitions || [];
    if (!found.length) ui.notify(t(answer.limited_by ? 'The search for the definition stopped before it found one' : 'No definition found in the sources of this folder'), 'info');
    else if (found.length === 1) openDefinition(found[0]);
    else setChoices(found);
  };

  // Git is asked again when the Editor is shown, on focus, after it wrote to the folder and now and then.
  const hasGit = Boolean(ws && ws.caps.git);
  useEffect(() => {
    if (!open || !hasGit) return undefined;
    const check = () => { if (document.visibilityState === 'visible') void loadChanges(ws, api); };
    const timer = setInterval(check, CHANGES_MS);
    window.addEventListener('focus', check);
    return () => { clearInterval(timer); window.removeEventListener('focus', check); };
  }, [open, ws, hasGit]);
  useEffect(() => {
    if (!open || !hasGit) return undefined;
    const soon = setTimeout(() => void loadChanges(ws, api), 300);
    return () => clearTimeout(soon);
  }, [open, ws, hasGit, ws && ws.writes]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Saving ----
  const saveError = (path, code) => {
    const reason = code === 'FILE_FORBIDDEN' || code === 'ENGINE_SCOPE_REQUIRED' ? t('You have no permission to write this file. Your text is kept.')
      : code === 'FILE_TOO_LARGE' ? t('The file is larger than 5 MB') : errorText({ message: code });
    ui.notify(`${t('Could not save')} ${keep(baseName(path))}: ${reason}`, 'error');
  };
  const save = async (path, options) => {
    const current = live.current.ws;
    if (!current || !path) return;
    const result = await current.save(path, options);
    if (result.conflict) setConflict(path);
    else if (result.error) saveError(path, result.error);
  };
  const saveAll = async () => {
    const current = live.current.ws;
    if (!current) return;
    for (const item of await current.saveAll()) {
      if (item.conflict) { setConflict(item.path); current.activate(item.path); return; }
      if (item.error) saveError(item.path, item.error);
    }
  };
  // The shared choice is read when it is used, so switching it on counts from the next keystroke.
  // Auto save never writes while a conflict is open or the file on disk is not the one that was read.
  const timers = useRef(new Map());
  const autoSaveFile = async (current, path) => {
    const doc = current.doc(path);
    if (!readAutoSave() || !doc || doc.disk || live.current.conflict || live.current.compare || !current.isDirty(path)) return;
    const result = await current.save(path);
    if (result.conflict) { doc.disk = 'changed'; doc.seen = doc.conflict && doc.conflict.revision; current.emit(); } else if (result.error) saveError(path, result.error);
  };
  const onEdit = doc => {
    const current = live.current.ws;
    clearTimeout(timers.current.get(doc));
    if (readAutoSave()) timers.current.set(doc, setTimeout(() => { if (current) void autoSaveFile(current, doc.path); }, AUTOSAVE_MS));
  };
  const onBlur = () => {
    const current = live.current.ws;
    if (current && readAutoSave()) for (const path of current.dirtyPaths()) void autoSaveFile(current, path);
  };

  // ---- Watching the disk while the Editor is shown ----
  useEffect(() => {
    if (!open || !ws) return undefined;
    const check = full => { if (document.visibilityState === 'visible') void ws.check({ full }); };
    check(true);
    const timer = setInterval(() => check(false), WATCH_MS);
    const focus = () => check(true);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus); };
  }, [open, ws]);

  // Closing the Editor, or another app taking its place, asks about unsaved text.
  useEffect(() => {
    ui.appLeave = { ...ui.appLeave, editor: () => {
      const list = unsavedOf(allWorkspaces());
      return list.length ? settleUnsaved(ui, list) : true;
    } };
  }, [ui]);

  // ---- Opened on a file (the viewer's Edit button) ----
  const wanted = appTarget(state, 'editor');
  useEffect(() => {
    // Not before the shown folder is the one of the session: the file belongs to that one, not to the folder shown before.
    if (!wanted || !ws || shownKey !== wantedKey) return;
    clearAppTarget(ui, 'editor');
    if (!wanted.path) return;
    const open = () => editor.openFile(wanted.path, { line: wanted.line, column: wanted.column });
    if (!wanted.diff) { void open(); return; }
    // With its changes against git, when git reports any.
    void loadChanges(ws, api).then(() => {
      const entry = ws.changes?.data?.files.find(file => file.path === wanted.path);
      if (entry) editor.openDiff(entry); else void open();
    });
  }, [wanted && wanted.seq, ws, shownKey, wantedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Tabs ----
  const closeFiles = async paths => {
    const current = live.current.ws;
    if (!current || !paths.length) return;
    if (await settleUnsaved(ui, paths.map(path => ({ ws: current, path })))) current.close(paths);
  };
  const onTabMenu = (name, path) => {
    const current = live.current.ws;
    if (name === 'close') void closeFiles([path]);
    else if (name === 'others') void closeFiles(othersOf(current.model, path));
    else if (name === 'saved') current.close(savedOf(current.model, current.isDirty));
    else if (name === 'copy') void copyPath(ui, current, path);
    else if (name === 'insert') insertPath(ui, current, path);
  };

  // ---- The tree's operations ----
  const failed = (text, error) => ui.notify(`${t(text)}: ${error.message === 'FILE_EXISTS' ? t('This name is already taken') : errorText(error)}`, 'error');
  editor.ops = {
    create: async (path, type) => {
      try {
        await ws.create(path, type);
        editor.tree?.refresh(parentOf(path));
        if (type === 'file') await editor.openFile(path);
      } catch (error) { failed('Could not create it', error); }
    },
    rename: async (from, to) => {
      try {
        await ws.rename(from, to);
        editor.tree?.refresh(parentOf(from));
        if (parentOf(to) !== parentOf(from)) editor.tree?.refresh(parentOf(to));
      } catch (error) { failed('Could not move it', error); }
    },
    remove: async (path, folder) => {
      const current = ws;
      const done = () => editor.tree?.refresh(parentOf(path));
      try {
        const result = await current.trash(path, folder);
        if (result.ask) {
          const ok = await ui.confirm({
            title: folder ? t('Delete this folder for good?') : t('Delete this file for good?'), destructive: true, confirmLabel: t('Delete'),
            body: [{ raw: path }, t('It cannot be moved to the trash, so this cannot be undone.')],
          });
          if (!ok) return;
          await current.destroy(path, folder);
        } else if (result.trashId) {
          ui.notify(tfill('Deleted {1}', keep(baseName(path))), 'info', { ms: UNDO_MS, action: { label: 'Undo', run: () => {
            void current.restore(result.trashId, path).then(done, error => ui.notify(`${t('Could not undo')}: ${error.message === 'FILE_EXISTS' ? t('This name is already taken') : errorText(error)}`, 'error'));
          } } });
        } else ui.notify(tfill('Deleted {1}', keep(baseName(path))), 'info');
        done();
      } catch (error) { failed('Could not delete it', error); }
    },
    pickMove: path => setMoving(path),
    copy: path => void copyPath(ui, ws, path),
    insert: path => insertPath(ui, ws, path),
    download: path => void downloadPath(ui, ws, path),
  };

  // ---- Keys ----
  const toggleSide = () => { const next = { ...layout, shown: !layout.shown }; setLayout(next); writeLayout(next); };
  const toggleWrap = () => { const next = !wrapRef.current; setWrap(next); writeWrap(next); };
  const goLine = () => { const view = viewOf(); if (view) gotoLine(view); };
  const find = () => { const view = viewOf(); if (view) openSearchPanel(view); };
  const onKey = event => {
    if (event.isComposing || event.keyCode === 229 || !ws) return;
    const mac = apple();
    const mod = mac ? event.metaKey : event.ctrlKey;
    let action = null;
    if (mod && event.code === 'KeyS' && !event.shiftKey) action = () => (event.altKey ? saveAll() : save(ws.model.active));
    else if (mod && !event.altKey && !event.shiftKey && event.code === 'KeyP') action = () => setQuick(true);
    else if (mod && !event.altKey && !event.shiftKey && event.code === 'KeyB') action = () => (phone ? setDrawer(value => !value) : toggleSide());
    else if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) action = event.key === 'ArrowLeft' ? back : forward;
    else if (mac && event.ctrlKey && !event.metaKey && event.code === 'Minus') action = event.shiftKey ? forward : back;
    else if (mod && event.shiftKey && !event.altKey && (event.code === 'KeyF' || event.code === 'KeyH')) action = () => searchFiles(event.code === 'KeyH');
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    void action();
  };
  // Listened on the document: after a menu or a dialog closes, the focus is often on the page itself (the row it came from is gone), and Mod+S must still
  // save. A key that comes from a dialog, a menu or a drawer above the app is left to it.
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    if (!open) return undefined;
    const listen = event => {
      const root = document.getElementById('h5-editor-page');
      if (root && (event.target === document.body || root.contains(event.target))) keyRef.current(event);
    };
    document.addEventListener('keydown', listen, true);
    return () => document.removeEventListener('keydown', listen, true);
  }, [open]);
  // Escape belongs to the editor's own panels and fields, never to the layer while the focus is in the text or the tree.
  const keepEscape = event => { if (event.key === 'Escape') event.stopPropagation(); };

  // ---- Menus ----
  const [more, setMore] = useState(null);
  const [files, setFiles] = useState(null);
  const active = ws && ws.model.active;
  const doc = active ? ws.doc(active) : null;
  const dirty = Boolean(active && ws.isDirty(active));
  const readOnly = Boolean(ws && !ws.writable);
  const saveState = !doc ? '' : readOnly ? t('Read only') : doc.saving ? t('Saving…') : dirty ? t('Unsaved changes') : t('Saved');
  const language = doc ? LANGUAGE_LABELS[editorLanguageOf(doc.path)] || t('Plain text') : '';
  const engine = shownTargetInfo && shownTargetInfo.engine;
  const dir = (shownTargetInfo && shownTargetInfo.dir) || '';
  const run = action => () => { setMore(null); setTimeout(action, 0); };
  const item = (id, label, icon, action, disabled = false) => (
    <MenuItem key={id} data-action={id} disabled={disabled} onClick={run(action)} sx={{ [TOUCH]: { minHeight: 44 } }}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon>
      <ListItemText>{t(label)}</ListItemText>
    </MenuItem>
  );
  const menu = (
    <Menu id="h5-editor-more-menu" anchorEl={more} open={Boolean(more)} onClose={() => setMore(null)} slotProps={{ list: { 'aria-label': t('More'), dense: state.input !== 'touch' } }}>
      {item('quick', 'Go to file', 'search', () => setQuick(true), !ws)}
      {item('find', 'Find and replace', 'search', find, !doc)}
      {item('search-files', 'Search in files', 'search', () => searchFiles(false), !ws)}
      {item('changes', 'Changes', 'sync', () => showPanel('changes'), !ws)}
      {doc && editorLanguageOf(doc.path) === 'java' ? item('definition', 'Go to definition', 'link', () => void editor.goToDefinition()) : null}
      {item('line', 'Go to line', 'outline', goLine, !doc)}
      {item('back', 'Back', 'chevronLeft', back, !ws || !ws.history.canBack())}
      {item('forward', 'Forward', 'treeChevron', forward, !ws || !ws.history.canForward())}
      {item('wrap', wrap ? 'Turn word wrap off' : 'Turn word wrap on', 'columnWidth', toggleWrap)}
      {item('save-all', 'Save all', 'save', saveAll, !ws || !ws.dirtyPaths().length)}
      {item('settings', 'App settings', 'setting', () => openAppSettings(ui, { settingsId: settingsIdOf(appById('editor')) }))}
    </Menu>
  );
  const close = () => ui.actions.closeEditor();

  // The views over the text (quick open, compare, diff) are steps inside the layer: Escape and the system's Back close the top one and the editor stays
  // (TopLayer `onStep`), and each has its own history entry while it is open (layer-subs.mjs).
  const quickShown = Boolean(open && quick && ws);
  const compareShown = Boolean(open && compare && ws && ws.doc(compare));
  const diffShown = Boolean(open && diff && ws);
  useEffect(() => (quickShown ? trackSub() : undefined), [quickShown]);
  useEffect(() => (compareShown ? trackSub() : undefined), [compareShown]);
  useEffect(() => (diffShown ? trackSub() : undefined), [diffShown]);
  const closeQuick = () => { setQuick(false); viewOf()?.focus(); };
  const closeCompare = () => { setCompare(null); viewOf()?.focus(); };
  const closeDiff = () => { setDiff(null); viewOf()?.focus(); };
  const stepBack = quickShown ? closeQuick : compareShown ? closeCompare : diffShown ? closeDiff : undefined;

  const panels = listPanels();
  const Panel = (panels.find(entry => entry.id === panel) || panels[0]).Component;
  const side = ws ? (
    <>
      {panels.length > 1 ? (
        <Tabs value={panel} onChange={(event, value) => setPanel(value)} variant="fullWidth" sx={{ flex: '0 0 auto', minHeight: 32, [TOUCH]: { minHeight: 44 } }}>
          {panels.map(entry => {
            const badge = entry.badge ? entry.badge(ws) : '';
            return (
              <Tab
                key={entry.id} value={entry.id} data-panel={entry.id} sx={{ minWidth: 0, minHeight: 32, px: 0.5, py: 0, textTransform: 'none', fontSize: 13, letterSpacing: 0, [TOUCH]: { minHeight: 44 } }}
                label={badge ? <Box component="span">{t(entry.label)}<Box component="span" className="h5-editor-badge" sx={{ ml: 0.5, px: 0.5, borderRadius: 1, bgcolor: 'action.selected', fontSize: 11 }}>{badge}</Box></Box> : t(entry.label)}
              />
            );
          })}
        </Tabs>
      ) : null}
      <Panel key={ws.target.key} editor={editor} workspace={ws} />
    </>
  ) : null;

  const drag = useRef(null);
  const onResizeDown = event => { drag.current = { x: event.clientX, width: layout.width }; event.currentTarget.setPointerCapture(event.pointerId); };
  const onResizeMove = event => {
    if (!drag.current) return;
    setLayout({ ...layout, width: Math.min(SIDE_MAX, Math.max(SIDE_MIN, drag.current.width + event.clientX - drag.current.x)) });
  };
  const onResizeUp = () => { if (drag.current) { drag.current = null; writeLayout(layout); } };
  const onResizeKey = event => {
    const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0;
    if (!step) return;
    event.preventDefault();
    const next = { ...layout, width: Math.min(SIDE_MAX, Math.max(SIDE_MIN, layout.width + step)) };
    setLayout(next);
    writeLayout(next);
  };

  const shortcuts = apple() ? '⌘' : 'Ctrl+';
  const main = (
    <Box sx={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
      {!phone && ws && ws.model.tabs.length ? <EditorTabs ws={ws} onActivate={path => { ws.history.go(place(), { path, line: 1, column: 1 }); ws.activate(path); }} onClose={path => void closeFiles([path])} onMenu={onTabMenu} /> : null}
      {(doc && doc.status === 'loading') || finding ? <LinearProgress id={finding ? 'h5-editor-finding' : undefined} aria-label={finding ? t('Searching…') : t('Loading…')} sx={{ flex: '0 0 auto' }} /> : null}
      <DiskBar
        doc={doc}
        onCompare={async () => { await ws.readDisk(active); setCompare(active); }}
        onReload={() => void ws.reload(active)}
        onKeep={() => ws.keepMine(active)}
      />
      {doc && doc.status === 'error' ? (
        <Box id="h5-editor-error" role="status" sx={{ flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 3, textAlign: 'center', color: 'text.secondary' }}>
          {t(doc.error === 'FILE_UNSUPPORTED' ? 'This is not a plain text file' : doc.error === 'FILE_TOO_LARGE' ? 'The file is larger than 5 MB' : doc.error === 'FILE_NOT_FOUND' ? 'This file no longer exists' : 'The file cannot be read')}
        </Box>
      ) : null}
      {ws ? <EditorPane ws={ws} doc={doc} editor={editor} wrap={wrap} readOnly={readOnly} onStatus={(open, next) => setStatus(statusOf(next))} onEdit={onEdit} onBlur={onBlur} /> : null}
      {ws && !doc ? (
        <Box id="h5-editor-empty" sx={{ flex: '1 1 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1, p: 3, textAlign: 'center', color: 'text.secondary' }}>
          <Typography variant="body1">{t('No file is open')}</Typography>
          {phone ? <Typography variant="body2">{t('Open a file from the folder button above')}</Typography> : [
            [`${shortcuts}P`, 'Go to file'], [`${shortcuts}S`, 'Save'], [`${shortcuts}F`, 'Find and replace'], [`${shortcuts}G`, 'Go to line'], [`${shortcuts}B`, 'Show or hide the side bar'],
          ].map(([key, label]) => <Typography key={label} variant="body2"><Box component="kbd" sx={{ fontFamily: 'ui-monospace, Menlo, monospace', mr: 1 }}>{key}</Box>{t(label)}</Typography>)}
        </Box>
      ) : null}
      {doc && state.input === 'touch' && state.softKeyboard ? <KeyboardBar viewOf={viewOf} /> : null}
      <StatusBar
        status={status} doc={doc} language={language} saveState={saveState} wrap={wrap} onWrap={toggleWrap} onGoLine={goLine} phone={phone}
        onBack={ws && ws.history.canBack() ? back : null}
        onDefinition={doc && editorLanguageOf(doc.path) === 'java' && ws.caps.java ? () => void editor.goToDefinition() : null}
      />
      {quick && ws ? <EditorQuickOpen ws={ws} onClose={closeQuick} onPick={(path, line, column) => { setQuick(false); void editor.openFile(path, { line, column }); }} /> : null}
      {compare && ws && ws.doc(compare) ? (
        <EditorCompare
          ws={ws} path={compare} phone={phone} onClose={closeCompare}
          onReload={() => { closeCompare(); void ws.reload(compare); }}
          onOverwrite={() => { closeCompare(); void save(compare, { force: true }); }}
        />
      ) : null}
      {diff && ws ? <EditorDiff ws={ws} entry={diff} phone={phone} onClose={closeDiff} onOpen={() => void editor.openFile(diff.path)} /> : null}
    </Box>
  );

  const header = (
    <Box data-layer-bar="" sx={{ ...SHEET_HEADER_SX, pl: 0.5, ...(phone ? null : { minHeight: 40, py: 0 }) }}>
      {phone ? <NavMenuButton ui={ui} id="h5-editor-menu" /> : null}
      {phone ? (
        <IconButton id="h5-editor-drawer-button" disabled={!ws} onClick={() => setDrawer(true)} {...named(t('Files'))}><Icon name="folder" size={22} /></IconButton>
      ) : (
        <IconButton id="h5-editor-side-toggle" disabled={!ws} onClick={toggleSide} aria-pressed={layout.shown} {...named(t('Show or hide the side bar'))}><Icon name={layout.shown ? 'sidebarFold' : 'sidebarUnfold'} size={22} /></IconButton>
      )}
      {phone ? (
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <ButtonBase id="h5-editor-file-name" disabled={!active} aria-haspopup="menu" onClick={event => setFiles(event.currentTarget)} sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', width: '100%', minHeight: 44, textAlign: 'left' }}>
            <Typography component="span" variant="h6" noWrap translate="no" sx={{ maxWidth: '100%', lineHeight: 1.3 }}>{active ? baseName(active) : t('Editor')}{dirty ? ' •' : ''}</Typography>
            <Typography component="span" variant="caption" color="text.secondary" noWrap translate="no" sx={{ maxWidth: '100%' }}>{active ? parentOf(active) || dir : dir}</Typography>
          </ButtonBase>
        </Box>
      ) : (
        <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 1 }}>
          <Typography id="h5-editor-title" variant="subtitle2" component="h1" noWrap sx={{ flex: '0 0 auto' }}>{t('Editor')}</Typography>
          <Typography id="h5-editor-folder" variant="caption" component="div" color="text.secondary" noWrap translate="no" title={dir} sx={{ minWidth: 0 }}>{dir}{engine ? ` · ${engine}` : ''}</Typography>
        </Box>
      )}
      {phone ? <IconButton id="h5-editor-save" disabled={!dirty || readOnly} onClick={() => void save(active)} {...named(t('Save'))} color={dirty ? 'primary' : 'default'}><Icon name="save" size={22} /></IconButton>
        : <IconButton id="h5-editor-quick-button" disabled={!ws} onClick={() => setQuick(true)} {...named(t('Go to file'))}><Icon name="search" size={22} /></IconButton>}
      <IconButton id="h5-editor-more" onClick={event => setMore(event.currentTarget)} aria-haspopup="menu" aria-expanded={Boolean(more)} {...named(t('More'))}><Icon name="taskMore" size={22} /></IconButton>
      <IconButton id="h5-editor-close" onClick={close} {...named(t('Close'))}><Icon name="close" size={22} /></IconButton>
    </Box>
  );

  // With the phone keyboard up the layer ends above it (--h5-height is the visible height, h5.js `fitViewport`).
  const paperProps = phone && state.softKeyboard ? { style: { height: 'var(--h5-height)', borderRadius: 0 } } : null;

  return (
    <TopLayer id="h5-editor-page" surface="editor" open={open} wide={!phone} onClose={close} onStep={stepBack} bar={false} label={t('Editor')} paperProps={paperProps} rootProps={{ className: 'h5-editor', 'data-app': 'editor' }} paperClassName="h5-editor-paper">
      <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {header}
        {message ? (
          <Box id="h5-editor-message" role="status" sx={{ flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 3, textAlign: 'center', color: 'text.secondary' }}>{t(message)}</Box>
        ) : (
          <Box onKeyDown={keepEscape} data-no-edge-swipe={phone ? '' : undefined} sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
            {!phone && layout.shown ? (
              <>
                <Box id="h5-editor-side" sx={{ flex: `0 0 ${layout.width}px`, minWidth: 0, display: 'flex', flexDirection: 'column', borderRight: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>{side}</Box>
                <Box
                  id="h5-editor-resize" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('Side bar width')} aria-valuenow={layout.width} aria-valuemin={SIDE_MIN} aria-valuemax={SIDE_MAX}
                  onPointerDown={onResizeDown} onPointerMove={onResizeMove} onPointerUp={onResizeUp} onKeyDown={onResizeKey}
                  sx={{ flex: '0 0 4px', ml: '-4px', cursor: 'col-resize', zIndex: 1, touchAction: 'none', '&:hover, &:focus-visible': { bgcolor: 'primary.main', outline: 'none' } }}
                />
              </>
            ) : null}
            {main}
          </Box>
        )}
      </Box>
      {menu}
      <Menu id="h5-editor-files-menu" anchorEl={files} open={Boolean(files)} onClose={() => setFiles(null)} slotProps={{ list: { 'aria-label': t('Open files') }, paper: { sx: { width: 'min(360px, calc(100vw - 32px))' } } }}>
        {ws ? ws.model.tabs.map(tab => (
          <MenuItem key={tab.path} data-path={tab.path} selected={tab.path === active} onClick={() => { setFiles(null); ws.activate(tab.path); }} sx={{ [TOUCH]: { minHeight: 44 }, gap: 1, pr: 0.5 }}>
            <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
              <Typography variant="body2" noWrap translate="no">{baseName(tab.path)}</Typography>
              <Typography variant="caption" color="text.secondary" noWrap translate="no" component="div">{parentOf(tab.path)}</Typography>
            </Box>
            <TabMark state={tabState(ws, tab.path)} />
            <IconButton className="h5-editor-files-close" {...named(t('Close file'))} onClick={event => { event.stopPropagation(); setFiles(null); void closeFiles([tab.path]); }}><Icon name="close" size={18} /></IconButton>
          </MenuItem>
        )) : null}
      </Menu>
      {phone ? (
        <Drawer anchor="left" id="h5-editor-drawer" open={drawer && open} onClose={() => setDrawer(false)} onKeyDown={keepEscape} slotProps={{ paper: { sx: { width: 'min(320px, 86vw)', display: 'flex', flexDirection: 'column', backgroundImage: 'none', pt: 'env(safe-area-inset-top)' } } }}>
          {side}
        </Drawer>
      ) : null}
      <ConflictDialog
        path={conflict} onCancel={() => setConflict(null)}
        onReload={() => { const path = conflict; setConflict(null); void ws.reload(path); }}
        onCompare={() => { const path = conflict; setConflict(null); ws.activate(path); setCompare(path); }}
        onOverwrite={() => { const path = conflict; setConflict(null); void save(path, { force: true }); }}
      />
      <Dialog id="h5-editor-definitions" open={Boolean(choices) && open} onClose={() => setChoices(null)} fullWidth maxWidth="sm">
        <DialogTitle>{t('Choose a definition')}</DialogTitle>
        <List dense sx={{ overflowY: 'auto' }}>
          {(choices || []).map(item => (
            <ListItemButton key={`${item.path}:${item.line}:${item.column}`} data-path={item.path} data-line={item.line} onClick={() => { setChoices(null); openDefinition(item); }} sx={{ px: 3, gap: 1, minHeight: 32, [TOUCH]: { minHeight: 44 } }}>
              <Typography variant="body2" translate="no" noWrap sx={{ flex: '0 0 auto' }}>{item.name}</Typography>
              <Typography variant="caption" color="text.secondary" translate="no" noWrap sx={{ minWidth: 0 }}>{`${item.path}:${item.line}`}</Typography>
            </ListItemButton>
          ))}
        </List>
        <DialogActions><Button onClick={() => setChoices(null)}>{t('Cancel')}</Button></DialogActions>
      </Dialog>
      {ws ? <MoveDialog ws={ws} path={moving} onClose={() => setMoving(null)} onMove={folder => { const from = moving; setMoving(null); void editor.ops.rename(from, folder ? `${folder}/${baseName(from)}` : baseName(from)); }} /> : null}
    </TopLayer>
  );
}
