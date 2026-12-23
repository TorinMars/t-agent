import { useEffect, useRef, useState } from 'react';
import { asyncDataLoaderFeature, hotkeysCoreFeature } from '@headless-tree/core';
import { useTree } from '@headless-tree/react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import LinearProgress from '@mui/material/LinearProgress';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { api, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { ROOT_ID, loadPage, noteId } from './file-tree.mjs';
import { baseName, joinPath, nameProblem, parentOf } from './editor-util.mjs';

const INDENT = 14;
const ROW = { minHeight: 28, py: 0, gap: 0.5, alignItems: 'center', [TOUCH]: { minHeight: 44 } };
const NAME = { minWidth: 0, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, [TOUCH]: { fontSize: 14 } };
const DRAG = 'text/x-t-agent-editor-path';
const idOf = folder => folder || ROOT_ID;

// The field of a new or renamed entry, in the tree: Enter or leaving it commits, Escape gives up.
function NameRow({ level, icon, initial, siblings, onCommit, onCancel }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const input = useRef(null);
  const problem = nameProblem(value, siblings.filter(name => name !== initial));
  useEffect(() => {
    const node = input.current;
    if (!node) return;
    node.focus();
    const dot = initial.lastIndexOf('.');
    node.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const finish = commit => {
    if (done.current) return;
    if (commit && value !== initial && !problem) { done.current = true; onCommit(value); return; }
    if (commit && value !== initial && value !== '') return; // the problem stays shown
    done.current = true;
    onCancel();
  };
  return (
    <Box className="h5-editor-name-row" sx={{ pl: `${8 + level * INDENT + 18}px`, pr: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ...ROW }}>
        <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary' }}><Icon name={icon} size={18} /></Box>
        <InputBase
          inputRef={input} value={value} onChange={event => setValue(event.target.value)} error={Boolean(problem) && value !== initial}
          inputProps={{ id: 'h5-editor-name', 'aria-label': t('Name'), autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false }}
          onBlur={() => { if (problem) { done.current = true; onCancel(); } else finish(true); }}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter') { event.preventDefault(); finish(true); } else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
          }}
          sx={{ flex: 1, fontSize: 13, border: 1, borderColor: problem && value !== initial ? 'error.main' : 'primary.main', borderRadius: 0.5, px: 0.5, [TOUCH]: { fontSize: 16, minHeight: 40 } }}
        />
      </Box>
      {problem && value !== initial ? <Typography className="h5-editor-name-error" variant="caption" color="error" role="alert" sx={{ display: 'block', pl: 3 }}>{t(problem)}</Typography> : null}
    </Box>
  );
}

// The tree of the working directory with file management ("The Files panel" in docs/design/file-editor.md). `ops` does the changes (EditorApp.jsx).
export function EditorTree({ editor, workspace: ws }) {
  const [, setTick] = useState(0);
  const redraw = () => setTick(value => value + 1);
  const [hidden, setHidden] = useState(ws.files.hidden);
  const [expanded, setExpanded] = useState([...ws.files.expanded]);
  const [menu, setMenu] = useState(null); // { x, y, anchor, data }
  const [naming, setNaming] = useState(null); // { kind: 'new' | 'rename', folder, type, path }
  const [busy, setBusy] = useState(() => new Set());
  const [dragOver, setDragOver] = useState(null);
  const box = useRef(null);
  const listApi = async (method, url, body) => {
    const answer = await api(method, url, body);
    if (answer && answer.writable === false && ws.writable) { ws.writable = false; ws.emit(); }
    for (const entry of (answer && answer.entries) || []) if (entry.type === 'file') ws.files.known.add(entry.path);
    return answer;
  };
  const tree = useTree({
    rootItemId: ROOT_ID,
    getItemName: item => (item.getItemData() && item.getItemData().name) || '',
    isItemFolder: item => Boolean(item.getItemData() && item.getItemData().kind === 'dir'),
    createLoadingItemData: () => ({ kind: 'loading' }),
    state: { expandedItems: expanded },
    setExpandedItems: next => setExpanded(current => { const list = typeof next === 'function' ? next(current) : next; ws.files.expanded = new Set(list); return list; }),
    dataLoader: {
      getItem: id => (id === ROOT_ID ? { kind: 'dir', name: '', path: '' } : { kind: 'file', name: baseName(id), path: id }),
      getChildrenWithData: id => (ws.base ? loadPage(listApi, ws.base, id, 0, [], ws.files.hidden) : Promise.resolve([{ id: noteId(id), data: { kind: 'note', message: 'Choose a task first' } }])),
    },
    onPrimaryAction: item => {
      const data = item.getItemData();
      if (!data) return;
      if (data.kind === 'file') editor.openFile(data.path, { preview: true });
      else if (data.kind === 'more') void loadMore(data);
      else if (data.kind === 'other') editor.ui.notify(t(data.link ? 'Symbolic links are not opened' : 'This is not a plain file'));
    },
    features: [asyncDataLoaderFeature, hotkeysCoreFeature],
  });
  async function loadMore(data) {
    const parent = data.parent;
    if (busy.has(parent)) return;
    setBusy(previous => new Set(previous).add(parent));
    const previous = tree.retrieveChildrenIds(parent, true).map(id => ({ id, data: tree.retrieveItemData(id, true) }));
    const children = await loadPage(listApi, ws.base, parent, data.offset, previous, ws.files.hidden);
    const ref = tree.getDataRef();
    for (const child of children) ref.current.itemData[child.id] = child.data;
    tree.getItemInstance(parent).updateCachedChildrenIds(children.map(child => child.id));
    setBusy(current => { const next = new Set(current); next.delete(parent); return next; });
  }
  const refreshFolder = folder => {
    const item = tree.getItemInstance(idOf(folder));
    if (item) void item.invalidateChildrenIds(true).then(redraw);
  };
  const reload = () => { for (const id of [ROOT_ID, ...ws.files.expanded]) void tree.getItemInstance(id).invalidateChildrenIds(true).then(redraw); };
  editor.tree = { refresh: refreshFolder, reload };

  // The open file is shown: its folders are opened and its row scrolled into view.
  const active = ws.model.active;
  useEffect(() => {
    if (!active) return undefined;
    const parents = [];
    for (let folder = parentOf(active); folder; folder = parentOf(folder)) parents.push(folder);
    const missing = parents.filter(id => !ws.files.expanded.has(id));
    if (missing.length) setExpanded(current => { const list = [...new Set([...current, ...missing])]; ws.files.expanded = new Set(list); return list; });
    let tries = 0;
    const timer = setInterval(() => {
      const row = box.current && [...box.current.querySelectorAll('.h5-editor-row')].find(node => node.dataset.path === active);
      if (row || ++tries > 20) { clearInterval(timer); if (row) row.scrollIntoView({ block: 'nearest' }); }
    }, 100);
    return () => clearInterval(timer);
  }, [active, ws]); // eslint-disable-line react-hooks/exhaustive-deps

  const childNames = folder => (tree.retrieveChildrenIds(idOf(folder), true) || []).map(id => tree.retrieveItemData(id, true)).filter(data => data && data.path).map(data => data.name);
  const startNew = (folder, type) => {
    setMenu(null);
    if (folder && !ws.files.expanded.has(folder)) setExpanded(current => { const list = [...current, folder]; ws.files.expanded = new Set(list); return list; });
    setNaming({ kind: 'new', folder, type });
  };
  const commit = async name => {
    const current = naming;
    setNaming(null);
    if (current.kind === 'new') await editor.ops.create(joinPath(current.folder, name), current.type);
    else await editor.ops.rename(current.path, joinPath(parentOf(current.path), name));
  };

  const onKeyDown = event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || naming) return;
    const item = tree.getFocusedItem && tree.getFocusedItem();
    const data = item && item.getItemData();
    if (!data || !data.path) return;
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    if (event.key === 'F2') { event.preventDefault(); event.stopPropagation(); setNaming({ kind: 'rename', path: data.path }); }
    else if (event.key === 'Delete' || (mac && event.metaKey && event.key === 'Backspace')) { event.preventDefault(); event.stopPropagation(); void editor.ops.remove(data.path, data.kind === 'dir'); }
  };
  const openMenu = (data, position) => setMenu({ data, ...position });
  const drop = (event, folder) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(null);
    const from = event.dataTransfer.getData(DRAG);
    if (!from || parentOf(from) === folder || from === folder || folder.startsWith(`${from}/`)) return;
    void editor.ops.rename(from, joinPath(folder, baseName(from)));
  };
  const allow = (event, folder) => {
    if (!event.dataTransfer.types.includes(DRAG)) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(folder);
  };

  const rows = tree.getItems();
  const loading = (tree.getState().loadingItemChildrens || []).length > 0;
  const nameRow = (level, icon, initial, folder) => <NameRow key="naming" level={level} icon={icon} initial={initial} siblings={childNames(folder)} onCommit={name => void commit(name)} onCancel={() => setNaming(null)} />;
  const drawn = [];
  if (naming && naming.kind === 'new' && !naming.folder) drawn.push(nameRow(0, naming.type === 'directory' ? 'folder' : 'file', '', ''));
  for (const item of rows) {
    const data = item.getItemData() || { kind: 'loading' };
    const { level } = item.getItemMeta();
    const props = item.getProps();
    const pad = `${8 + level * INDENT}px`;
    if (data.kind === 'note' || data.kind === 'loading') {
      const { onClick: _click, ...rest } = props; // eslint-disable-line no-unused-vars
      drawn.push(<Box {...rest} key={item.getKey()} className="h5-editor-note" sx={{ pl: `calc(${pad} + 34px)`, pr: 1, minHeight: 28, display: 'flex', alignItems: 'center', fontSize: 12, color: data.error ? 'error.light' : 'text.secondary', outline: 'none' }}>{t(data.message || 'Loading…')}</Box>);
      continue;
    }
    if (data.kind === 'more') {
      drawn.push(<ListItemButton {...props} key={item.getKey()} className="h5-editor-more" sx={{ ...ROW, pl: `calc(${pad} + 34px)`, color: 'primary.light', fontSize: 13 }}>{t(busy.has(data.parent) ? 'Loading…' : data.failed ? 'Could not load more. Try again' : 'Load more')}</ListItemButton>);
      continue;
    }
    if (naming && naming.kind === 'rename' && naming.path === data.path) { drawn.push(nameRow(level, data.kind === 'dir' ? 'folder' : 'file', data.name, parentOf(data.path))); continue; }
    const folder = data.kind === 'dir';
    const open = folder && item.isExpanded();
    drawn.push(
      <ListItemButton
        {...props} key={item.getKey()} className="h5-editor-row" data-path={data.path} data-kind={data.kind} selected={active === data.path} title={keep(data.path)}
        draggable={!editor.touch} onDragStart={event => { event.dataTransfer.setData(DRAG, data.path); event.dataTransfer.effectAllowed = 'move'; }}
        onDragOver={folder ? event => allow(event, data.path) : undefined} onDrop={folder ? event => drop(event, data.path) : undefined}
        onDoubleClick={() => { if (data.kind === 'file') editor.openFile(data.path, { preview: false }); }}
        onContextMenu={event => { event.preventDefault(); openMenu(data, { x: event.clientX, y: event.clientY }); }}
        sx={{ ...ROW, pl: pad, pr: 0.5, color: folder || data.kind === 'file' ? 'text.primary' : 'text.disabled', ...(dragOver === data.path ? { bgcolor: 'action.hover', outline: '1px solid', outlineColor: 'primary.main' } : {}), '& .h5-editor-row-more': { visibility: 'hidden' }, '&:hover .h5-editor-row-more, &:focus-visible .h5-editor-row-more': { visibility: 'visible' }, [TOUCH]: { '& .h5-editor-row-more': { visibility: 'visible' } } }}
      >
        <Box component="span" aria-hidden="true" sx={{ flex: '0 0 14px', display: 'inline-flex', color: 'text.secondary', transform: open ? 'rotate(90deg)' : 'none', visibility: folder ? 'visible' : 'hidden' }}><Icon name="treeChevron" size={14} /></Box>
        <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: folder ? 'text.primary' : 'text.secondary' }}><Icon name={folder ? (open ? 'folderOpen' : 'folder') : 'file'} size={16} /></Box>
        <Box component="span" translate="no" sx={NAME}>{data.name}</Box>
        <IconButton className="h5-editor-row-more" size="small" tabIndex={-1} {...named(t('File actions'))} onClick={event => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); openMenu(data, { x: rect.left, y: rect.bottom }); }} sx={{ p: 0.25 }}><Icon name="taskMore" size={16} /></IconButton>
      </ListItemButton>,
    );
    if (naming && naming.kind === 'new' && naming.folder === data.path && open) drawn.push(nameRow(level + 1, naming.type === 'directory' ? 'folder' : 'file', '', data.path));
  }

  const target = menu && menu.data;
  const folderOfTarget = target ? (target.kind === 'dir' ? target.path : parentOf(target.path)) : '';
  const items = target ? [
    ...(target.kind === 'file' ? [['open', 'Open', () => editor.openFile(target.path, { preview: false })]] : []),
    ['new-file', 'New file', () => startNew(folderOfTarget, 'file')],
    ['new-folder', 'New folder', () => startNew(folderOfTarget, 'directory')],
    ...(target.path ? [
      ['rename', 'Rename', () => setNaming({ kind: 'rename', path: target.path })],
      ['move', 'Move to…', () => editor.ops.pickMove(target.path)],
      ['delete', 'Delete', () => editor.ops.remove(target.path, target.kind === 'dir')],
      ['copy', 'Copy path', () => editor.ops.copy(target.path)],
      ['insert', 'Insert path into terminal', () => editor.ops.insert(target.path)],
      ...(target.kind === 'file' ? [['download', 'Download', () => editor.ops.download(target.path)]] : []),
    ] : []),
  ] : [];
  const writeLess = new Set(['new-file', 'new-folder', 'rename', 'move', 'delete']);

  return (
    <Box className="h5-editor-files" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', px: 0.5, gap: 0.25 }}>
        <IconButton id="h5-editor-new-file" size="small" disabled={!ws.writable} {...named(t('New file'))} onClick={() => startNew('', 'file')}><Icon name="newFile" size={18} /></IconButton>
        <IconButton id="h5-editor-new-folder" size="small" disabled={!ws.writable} {...named(t('New folder'))} onClick={() => startNew('', 'directory')}><Icon name="newFolder" size={18} /></IconButton>
        <IconButton id="h5-editor-tree-reload" size="small" {...named(t('Reload'))} onClick={reload}><Icon name="reload" size={18} /></IconButton>
        <IconButton id="h5-editor-tree-collapse" size="small" {...named(t('Collapse all'))} onClick={() => { ws.files.expanded = new Set(); setExpanded([]); }}><Icon name="minusSquare" size={18} /></IconButton>
        <Box sx={{ flex: 1 }} />
        <FormControlLabel
          sx={{ m: 0, gap: 0.25, [TOUCH]: { minHeight: 44 } }} labelPlacement="start" label={<Typography variant="caption" color="text.secondary">{t('Hidden files')}</Typography>}
          control={<Switch id="h5-editor-hidden" size="small" checked={hidden} onChange={event => { ws.files.hidden = event.target.checked; setHidden(event.target.checked); setTimeout(reload, 0); }} />}
        />
      </Box>
      <LinearProgress aria-label={t('Loading…')} sx={{ flex: '0 0 auto', height: 2, visibility: loading ? 'visible' : 'hidden' }} />
      <Box
        ref={box} className="h5-editor-tree-body" onKeyDownCapture={onKeyDown}
        onDragOver={event => allow(event, '')} onDrop={event => drop(event, '')} onDragLeave={() => setDragOver(null)}
        onContextMenu={event => { if (event.target === event.currentTarget) { event.preventDefault(); openMenu({ kind: 'root', path: '' }, { x: event.clientX, y: event.clientY }); } }}
        sx={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', pb: 2 }}
      >
        <Box {...tree.getContainerProps(t('Files'))} id="h5-editor-tree" sx={{ outline: 'none' }}>{drawn}</Box>
      </Box>
      <Menu id="h5-editor-tree-menu" open={Boolean(menu)} onClose={() => setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined} slotProps={{ list: { 'aria-label': t('File actions'), dense: !editor.touch } }}>
        {items.map(([name, label, run]) => (
          <MenuItem key={name} data-action={name} disabled={writeLess.has(name) && !ws.writable} onClick={() => { setMenu(null); setTimeout(() => void run(), 0); }} sx={{ color: name === 'delete' ? 'error.main' : undefined }}>{t(label)}</MenuItem>
        ))}
      </Menu>
    </Box>
  );
}
