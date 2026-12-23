import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { useSize } from './PrototypeFrame.jsx';
import { ComponentLibrary } from './PrototypeDesign.jsx';
import { canUnwrapAt, canWrapAt, htmlOf, NAME_CHARS } from './prototype-edit-model.mjs';
import { INDENT, ROW_HEIGHT, ancestorPaths, buildTree, canDrop, dropPosition, rowWindow, treeKey, visibleRows } from './prototype-layers.mjs';

// The left panel of a computer's prototype editor ("The layers panel" in docs/design/prototype-editing.md): the layers of the shown screen as a tree, and the
// component library in a second tab. The tree is the page's own source; a row's actions are changes of that source (useProtoEdit, PrototypeEdit.jsx).
export const LAYERS_WIDTH = 280;
const DRAG_SLOP = 4; // px before a press on a row is a drag
const KIND_ICONS = { container: 'kindContainer', text: 'kindText', image: 'image', action: 'kindAction', field: 'kindField', other: 'kindOther' };
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
const keys = text => (MAC ? text.replace('Mod+', '⌘').replace('Shift+', '⇧') : text.replace('Mod+', 'Ctrl+'));
const isField = el => Boolean(el && el.closest && el.closest('input, textarea, select, [contenteditable], [role="textbox"]'));
const coveredByModal = () => {
  const viewer = document.getElementById('h5-proto-viewer');
  return [...document.querySelectorAll('.MuiModal-root:not(.MuiModal-hidden)')].some(el => !(viewer && el.contains(viewer)));
};

// Group (Cmd/Ctrl+G), Add auto layout (Shift+A) and Ungroup (Cmd/Ctrl+Shift+G) wherever the focus is on the page, except a field (the screen relays its own).
export function useLayerKeys(edit, enabled) {
  const latest = useRef(edit);
  latest.current = edit;
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = event => {
      if (event.defaultPrevented || event.altKey || isField(event.target) || coveredByModal()) return;
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;
      const op = mod && key === 'g' ? (event.shiftKey ? 'ungroup' : 'group') : !mod && event.shiftKey && key === 'a' ? 'stack' : '';
      if (!op) return;
      event.preventDefault();
      const state = latest.current.now();
      if (!state.eid || state.typing || !state.about || state.about.tag === 'body' || (op === 'ungroup' && state.eids.length > 1)) return;
      latest.current.layer({ op, eids: state.eids });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}

function RowButton({ name, label, on = false, onClick, className }) {
  return (
    <IconButton className={className} tabIndex={-1} size="small" aria-pressed={name === 'taskMore' ? undefined : on} onMouseDown={event => event.preventDefault()}
      onClick={event => { event.stopPropagation(); onClick(event); }} onDoubleClick={event => event.stopPropagation()} {...named(label)} sx={{ p: 0.5, flex: '0 0 auto', color: on ? 'text.primary' : 'text.secondary' }}>
      <Icon name={name} size={16} />
    </IconButton>
  );
}

// `memory`: { closed: Map of screen id to the paths of the closed rows }, held by the viewer so that hiding the panel forgets nothing (it is not stored).
function LayerTree({ edit, screenId, screenName, memory }) {
  const html = htmlOf(edit.draft, screenId);
  const tree = useMemo(() => buildTree(html), [html]);
  const [, setOpened] = useState(0); // the closed rows changed
  if (!memory.closed.has(screenId)) memory.closed.set(screenId, new Set());
  const closed = memory.closed.get(screenId);
  const rows = visibleRows(tree, closed);
  const selected = edit.eids;
  const anchor = useRef(''); // where a Shift+click range starts
  const [activePath, setActivePath] = useState(''); // the current row while nothing is selected (else the screen's)
  const current = (edit.eid && tree.byEid.get(edit.eid)) || tree.byPath.get(activePath) || tree.root;
  const currentIndex = rows.indexOf(current);
  const treeRef = useRef(null);
  const size = useSize(treeRef);
  const [scrollTop, setScrollTop] = useState(0);
  const [menu, setMenu] = useState(null); // { path, top, left }
  const [rename, setRename] = useState(null); // { path, text, initial }
  const [drop, setDrop] = useState(null); // { path, position }
  const reveal = useRef('');
  const naming = useRef(false); // the name field is open: ending it once (Escape is followed by the field's blur) is enough
  const latest = useRef({});
  latest.current = { edit, tree, rows };
  const drag = useRef(null);
  const dragged = useRef(false);

  const toggle = useCallback(path => {
    if (closed.has(path)) closed.delete(path); else closed.add(path);
    setOpened(value => value + 1);
  }, [closed]);

  // A selection made anywhere (the screen, a key, the tree) opens the rows above it and brings it into sight.
  useEffect(() => {
    const node = latest.current.edit.eid ? latest.current.tree.byEid.get(latest.current.edit.eid) : null;
    if (!node) return;
    for (const path of ancestorPaths(node)) closed.delete(path);
    reveal.current = node.path;
    setActivePath(node.path);
    setOpened(value => value + 1);
  }, [edit.eid, screenId, closed]);
  useLayoutEffect(() => {
    const el = treeRef.current;
    if (!reveal.current || !el) return;
    const index = rows.findIndex(node => node.path === reveal.current);
    if (index < 0) return;
    reveal.current = '';
    const top = index * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
  });

  const hover = useCallback(eid => latest.current.edit.send({ type: 'tagent-proto-edit-hover', eid }), []);
  useEffect(() => () => hover(0), [hover, screenId]);
  const focusTree = () => { if (treeRef.current) treeRef.current.focus({ preventScroll: true }); };
  const pick = node => {
    anchor.current = node.path;
    setActivePath(node.path);
    reveal.current = node.path;
    if (node.eid !== edit.eid || selected.length > 1) edit.select(node.eid, true);
  };
  // A click on a row: Cmd or Ctrl adds or takes out one; Shift takes the siblings from the last row clicked to this one (this one is then the primary one).
  const clicked = (node, event) => {
    const from = tree.byPath.get(anchor.current) || (edit.eid ? tree.byEid.get(edit.eid) : null);
    if (event.shiftKey && from && node.parent && from.parent === node.parent) {
      const siblings = node.parent.children;
      const [a, b] = [siblings.indexOf(from), siblings.indexOf(node)];
      const range = siblings.slice(Math.min(a, b), Math.max(a, b) + 1).map(item => item.eid);
      anchor.current = from.path;
      edit.pickMany([...range.filter(eid => eid !== node.eid), node.eid]);
    } else if ((event.metaKey || event.ctrlKey) && node.parent) {
      anchor.current = node.path;
      edit.pickMany([node.eid], { toggle: true });
    } else pick(node);
  };
  // What a row's action is about: the whole selection when the row is in it, else the row.
  const subjects = node => (selected.includes(node.eid) ? selected : [node.eid]);

  // ---- The actions of a row ----
  const startRename = node => { if (!node.parent) return; naming.current = true; setRename({ path: node.path, text: node.name || node.label, initial: node.name || node.label }); };
  const endRename = keep => {
    const open = rename;
    if (!open || !naming.current) return;
    naming.current = false;
    setRename(null);
    const node = tree.byPath.get(open.path);
    if (keep && node && open.text.trim() !== open.initial) edit.layer({ op: 'name', eids: [node.eid], value: open.text });
  };
  const hide = (node, eids = [node.eid]) => edit.layer({ op: 'hide', eids, on: !node.hidden });
  const lock = (node, eids = [node.eid]) => edit.layer({ op: 'lock', eids, on: !node.locked });
  const openMenu = (node, top, left) => { if (!node.parent) return; if (!selected.includes(node.eid)) pick(node); setMenu({ path: node.path, top, left }); };
  const act = (node, action) => {
    if (!node.parent) return;
    if (action === 'rename') { startRename(node); return; }
    if (action === 'hide') { hide(node, subjects(node)); return; }
    if (action === 'lock') { lock(node, subjects(node)); return; }
    if (!edit.now().eids.includes(node.eid)) edit.select(node.eid);
    if (action === 'duplicate') edit.operate({ op: 'duplicate' });
    else if (action === 'delete') edit.operate({ op: 'remove' });
    else edit.layer({ op: action, eids: edit.now().eids });
  };

  const onKeyDown = event => {
    if (event.target !== treeRef.current) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const done = () => { event.preventDefault(); event.stopPropagation(); };
    if (event.altKey) return;
    const move = mod || event.shiftKey ? null : treeKey(event.key, rows, currentIndex, closed);
    if (move) {
      done();
      if (move.toggle) toggle(move.toggle); else pick(move.row);
      return;
    }
    if (!current.parent) return;
    let action = '';
    if (!mod && (key === 'F2' || (key === 'Enter' && !event.shiftKey))) action = 'rename';
    else if (!mod && (key === 'Delete' || key === 'Backspace')) action = 'delete';
    else if (mod && !event.shiftKey && key === 'd') action = 'duplicate';
    else if (mod && event.shiftKey && key === 'h') action = 'hide';
    else if (mod && event.shiftKey && key === 'l') action = 'lock';
    if (action) { done(); act(current, action); return; }
    if (key === 'ContextMenu' || (event.shiftKey && key === 'F10')) {
      done();
      const row = document.getElementById(`h5-proto-layer-${current.eid}`);
      const box = (row || treeRef.current).getBoundingClientRect();
      openMenu(current, box.bottom, box.left + 24);
    }
  };

  // ---- Dragging a row ----
  const stopDrag = useCallback(() => {
    const now = drag.current;
    if (!now) return;
    drag.current = null;
    window.removeEventListener('pointermove', now.move);
    window.removeEventListener('pointerup', now.up);
    window.removeEventListener('pointercancel', now.cancel);
    window.removeEventListener('keydown', now.key, true);
    setDrop(null);
  }, []);
  useEffect(() => stopDrag, [stopDrag, screenId]);
  const onPointerDown = node => event => {
    dragged.current = false;
    if (event.button !== 0 || !node.parent || rename || event.target.closest('button, input')) return;
    const start = { x: event.clientX, y: event.clientY, path: node.path, moving: false, at: null, eids: [] };
    start.move = moved => {
      const el = treeRef.current;
      if (!el) return;
      if (!start.moving) {
        if (Math.abs(moved.clientX - start.x) < DRAG_SLOP && Math.abs(moved.clientY - start.y) < DRAG_SLOP) return;
        start.moving = true;
        dragged.current = true;
        hover(0);
        const from = latest.current.tree.byPath.get(start.path);
        const chosenNow = latest.current.edit.now().eids;
        // A row of the selection takes the whole selection along.
        if (from && chosenNow.includes(from.eid)) start.eids = chosenNow;
        else if (from) { start.eids = [from.eid]; latest.current.edit.select(from.eid, true); }
      }
      const box = el.getBoundingClientRect();
      if (moved.clientY < box.top + ROW_HEIGHT) el.scrollTop -= ROW_HEIGHT / 2;
      else if (moved.clientY > box.bottom - ROW_HEIGHT) el.scrollTop += ROW_HEIGHT / 2;
      const y = moved.clientY - box.top + el.scrollTop;
      const target = latest.current.rows[Math.floor(y / ROW_HEIGHT)];
      let at = null;
      if (target && moved.clientX >= box.left && moved.clientX <= box.right && moved.clientY >= box.top && moved.clientY <= box.bottom) {
        const position = dropPosition(target, (y % ROW_HEIGHT) / ROW_HEIGHT);
        if (start.eids.length && start.eids.every(eid => canDrop(latest.current.tree.byEid.get(eid), target, position))) at = { path: target.path, position };
      }
      start.at = at;
      setDrop(at);
    };
    start.up = () => {
      const { at, moving } = start;
      stopDrag();
      if (!moving || !at) return;
      const { tree: now, edit: editing } = latest.current;
      const to = now.byPath.get(at.path);
      if (to) editing.layer({ op: 'drop', eids: start.eids, target: to.eid, position: at.position });
    };
    start.cancel = () => stopDrag();
    start.key = pressed => { if (pressed.key === 'Escape') { pressed.preventDefault(); pressed.stopPropagation(); stopDrag(); } };
    drag.current = start;
    window.addEventListener('pointermove', start.move);
    window.addEventListener('pointerup', start.up);
    window.addEventListener('pointercancel', start.cancel);
    window.addEventListener('keydown', start.key, true);
  };

  // The line or box that shows where a dragged row would go.
  let mark = null;
  if (drop) {
    const index = rows.findIndex(node => node.path === drop.path);
    const target = rows[index];
    if (target) {
      let last = index;
      if (drop.position === 'after') while (rows[last + 1] && rows[last + 1].depth > target.depth) last += 1;
      const left = 4 + target.depth * INDENT;
      mark = drop.position === 'inside'
        ? <Box className="h5-proto-layer-drop" data-position="inside" sx={{ position: 'absolute', left: 4, right: 4, top: index * ROW_HEIGHT, height: ROW_HEIGHT, boxSizing: 'border-box', border: 2, borderColor: 'primary.main', borderRadius: 0.5, pointerEvents: 'none' }} />
        : <Box className="h5-proto-layer-drop" data-position={drop.position} sx={{ position: 'absolute', left, right: 4, top: (drop.position === 'before' ? index : last + 1) * ROW_HEIGHT - 1, height: '2px', bgcolor: 'primary.main', pointerEvents: 'none' }} />;
    }
  }

  const renderRow = index => {
    const node = rows[index];
    // The screen row of a source without <body> has no number: it is marked when it was the row picked and nothing is selected.
    const chosen = node.eid ? selected.includes(node.eid) : activePath === node.path && !selected.length;
    const dim = node.hidden || node.inHidden;
    const renaming = rename && rename.path === node.path;
    const open = node.children.length > 0 && !closed.has(node.path);
    const label = node.parent ? node.label : screenName;
    return (
      <Box key={node.path} id={`h5-proto-layer-${node.eid}`} className="h5-proto-layer" role="treeitem" aria-level={node.depth + 1} aria-selected={chosen}
        aria-expanded={node.children.length ? open : undefined} aria-label={keep(label)} data-eid={node.eid} data-kind={node.kind} data-hidden={dim ? '' : undefined} data-locked={node.locked ? '' : undefined}
        onPointerDown={onPointerDown(node)} onPointerEnter={() => { if (!drag.current) hover(node.parent ? node.eid : 0); }}
        onClick={event => { if (dragged.current) { dragged.current = false; return; } clicked(node, event); if (!renaming) focusTree(); }}
        onDoubleClick={() => startRename(node)}
        onContextMenu={event => { event.preventDefault(); openMenu(node, event.clientY, event.clientX); }}
        sx={theme => ({ position: 'absolute', left: 0, right: 0, top: index * ROW_HEIGHT, height: ROW_HEIGHT, display: 'flex', alignItems: 'center', gap: 0.5, pl: `${4 + node.depth * INDENT}px`, pr: 0.5, cursor: 'default',
          bgcolor: chosen ? `rgba(${theme.vars ? theme.vars.palette.primary.mainChannel : '144, 202, 249'}, ${theme.palette.action.selectedOpacity * 2})` : 'transparent',
          '&:hover': { bgcolor: chosen ? undefined : 'action.hover' }, '& .h5-proto-layer-extra': { visibility: 'hidden' }, '&:hover .h5-proto-layer-extra': { visibility: 'visible' } })}>
        <Box component="span" sx={{ width: 20, flex: '0 0 auto', display: 'flex', justifyContent: 'center' }}>
          {node.children.length ? (
            <IconButton className="h5-proto-layer-chevron" tabIndex={-1} size="small" onMouseDown={event => event.preventDefault()} onDoubleClick={event => event.stopPropagation()}
              onClick={event => { event.stopPropagation(); toggle(node.path); }} {...named(open ? t('Collapse') : t('Expand'))} sx={{ p: 0.25, color: 'text.secondary' }}>
              <Box component="span" sx={{ display: 'flex', transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={12} /></Box>
            </IconButton>
          ) : null}
        </Box>
        <Box component="span" sx={{ display: 'flex', flex: '0 0 auto', color: 'text.secondary', opacity: dim ? 0.4 : 1 }}><Icon name={KIND_ICONS[node.kind]} size={16} /></Box>
        {renaming ? (
          <InputBase autoFocus value={rename.text} onChange={event => setRename({ ...rename, text: event.target.value })} onFocus={event => event.target.select()}
            onBlur={() => endRename(true)} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
            onKeyDown={event => {
              if (event.key !== 'Enter' && event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              endRename(event.key === 'Enter');
              focusTree();
            }}
            inputProps={{ id: 'h5-proto-layer-name', maxLength: NAME_CHARS, 'aria-label': t('Layer name'), spellCheck: false }}
            sx={{ flex: 1, minWidth: 0, typography: 'body2', px: 0.5, border: 1, borderColor: 'primary.main', borderRadius: 0.5, '& input': { py: '1px' } }} />
        ) : (
          <Typography className="h5-proto-layer-name" translate="no" variant="body2" noWrap component="span" sx={{ flex: 1, minWidth: 0, opacity: dim ? 0.4 : 1 }}>{label}</Typography>
        )}
        {node.parent && !renaming ? (
          <>
            <RowButton className={`h5-proto-layer-lock${node.locked ? '' : ' h5-proto-layer-extra'}`} name={node.locked ? 'lock' : 'unlock'} on={node.locked} label={node.locked ? t('Unlock') : t('Lock')} onClick={() => lock(node)} />
            <RowButton className={`h5-proto-layer-eye${node.hidden ? '' : ' h5-proto-layer-extra'}`} name={node.hidden ? 'eyeOff' : 'eye'} on={node.hidden} label={node.hidden ? t('Show element') : t('Hide element')} onClick={() => hide(node)} />
            <RowButton className="h5-proto-layer-more h5-proto-layer-extra" name="taskMore" label={t('Layer actions')} onClick={event => { const box = event.currentTarget.getBoundingClientRect(); openMenu(node, box.bottom, box.left); }} />
          </>
        ) : null}
      </Box>
    );
  };

  const target = menu ? tree.byPath.get(menu.path) : null;
  const eids = target ? subjects(target) : [];
  const item = (id, icon, label, shortcut, action, disabled = false) => (
    <MenuItem id={`h5-proto-layer-${id}`} dense disabled={disabled} onClick={() => { setMenu(null); if (action !== 'rename') focusTree(); act(target, action); }}>
      <ListItemIcon>{icon ? <Icon name={icon} size={18} /> : null}</ListItemIcon>
      <ListItemText primary={label} />
      <Typography variant="caption" color="text.secondary" sx={{ pl: 3 }}>{shortcut}</Typography>
    </MenuItem>
  );
  return (
    <>
      <Box ref={treeRef} id="h5-proto-layer-tree" role="tree" tabIndex={0} aria-label={t('Layers')} aria-multiselectable="true" aria-activedescendant={`h5-proto-layer-${current.eid}`}
        onKeyDown={onKeyDown} onScroll={event => setScrollTop(event.currentTarget.scrollTop)} onPointerLeave={() => hover(0)}
        sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', userSelect: 'none', outline: 'none', '&:focus-visible [aria-selected="true"]': { boxShadow: theme => `inset 0 0 0 1px ${theme.palette.primary.main}` } }}>
        <Box sx={{ position: 'relative', height: rows.length * ROW_HEIGHT }}>
          {rowWindow(rows.length, scrollTop, size.height, currentIndex).map(renderRow)}
          {mark}
        </Box>
      </Box>
      <Menu id="h5-proto-layer-menu" open={Boolean(target)} onClose={() => { setMenu(null); focusTree(); }} disableRestoreFocus anchorReference="anchorPosition" anchorPosition={menu ? { top: menu.top, left: menu.left } : undefined}>
        {target ? [
          <Box key="rename">{item('rename', 'edit', t('Rename'), 'F2', 'rename', eids.length > 1)}</Box>,
          <Box key="hide">{item('hide', target.hidden ? 'eye' : 'eyeOff', target.hidden ? t('Show element') : t('Hide element'), keys('Mod+Shift+H'), 'hide')}</Box>,
          <Box key="lock">{item('lock', target.locked ? 'unlock' : 'lock', target.locked ? t('Unlock') : t('Lock'), keys('Mod+Shift+L'), 'lock')}</Box>,
          <Divider key="one" />,
          <Box key="duplicate">{item('duplicate', 'copy', t('Duplicate'), keys('Mod+D'), 'duplicate')}</Box>,
          <Box key="group">{item('group', 'kindContainer', t('Group'), keys('Mod+G'), 'group', !canWrapAt(html, eids))}</Box>,
          <Box key="stack">{item('stack', '', t('Add auto layout'), keys('Shift+A'), 'stack', !canWrapAt(html, eids))}</Box>,
          <Box key="ungroup">{item('ungroup', '', t('Ungroup'), keys('Mod+Shift+G'), 'ungroup', eids.length > 1 || !canUnwrapAt(html, target.eid))}</Box>,
          <Divider key="two" />,
          <Box key="delete">{item('delete', 'delete', t('Delete'), MAC ? '⌫' : 'Del', 'delete')}</Box>,
        ] : null}
      </Menu>
    </>
  );
}

// The panel: Layers and Components. `memory`: { tab, closed }, kept by the viewer while it is open.
export function LayersPanel({ edit, frameRef, screenId, screenName, memory }) {
  const [tab, setTab] = useState(memory.tab);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Tabs id="h5-proto-layer-tabs" variant="fullWidth" value={tab} onChange={(event, value) => { memory.tab = value; setTab(value); }} sx={{ flex: '0 0 auto', borderBottom: 1, borderColor: 'divider' }}>
        <Tab id="h5-proto-tab-layers" value="layers" label={t('Layers')} sx={{ textTransform: 'none', minWidth: 0 }} />
        <Tab id="h5-proto-tab-components" value="components" label={t('Components')} sx={{ textTransform: 'none', minWidth: 0 }} />
      </Tabs>
      {tab === 'layers' ? <LayerTree key={screenId} edit={edit} screenId={screenId} screenName={screenName} memory={memory} /> : (
        <Box id="h5-proto-components" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', p: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
          <ComponentLibrary edit={edit} frameRef={frameRef} />
        </Box>
      )}
    </Box>
  );
}
