import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Portal from '@mui/material/Portal';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import TextField from './TextField.jsx';
import { TOUCH } from './theme.mjs';
import { tf } from './prototype-words.mjs';
import { COMPONENTS, componentOf } from './prototype-edit-model.mjs';
import { ElementActions } from './PrototypeEdit.jsx';

// The design canvas of a prototype's editor ("Built: the design canvas (P3)" in docs/design/prototype-editing.md): the component library, placing by drag or by
// a tap, and the screen list's tools. The draft and its operations are useProtoEdit's (PrototypeEdit.jsx); the screen says where something lands.

const SLOP = 6;
export const componentLabel = kind => { const entry = componentOf(kind); return entry ? t(entry.label) : ''; };

// The place of a pointer in the screen's own pixels (the frame is drawn scaled), or null outside the screen.
function placeIn(frame, event) {
  if (!frame) return null;
  const box = frame.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom || !box.width || !box.height) return null;
  return { x: (event.clientX - box.left) * (frame.offsetWidth / box.width), y: (event.clientY - box.top) * (frame.offsetHeight / box.height) };
}

// A drag of a tile onto the screen (a computer's pointer, or a sideways start of a finger). A press that does not move is the tile's click.
function useLibraryDrag(edit, frameRef) {
  const [ghost, setGhost] = useState(null); // { kind, x, y }: what follows the pointer
  const drag = useRef(null);
  const dragged = useRef(false);
  const release = () => {
    const frame = frameRef.current;
    if (frame) frame.style.pointerEvents = '';
    setGhost(null);
    drag.current = null;
  };
  const cancel = () => {
    if (!drag.current) return;
    if (drag.current.moving) { edit.send({ type: 'tagent-proto-edit-hit', end: true }); edit.setPlacing(null); }
    release();
  };
  const handlers = kind => ({
    onPointerDown: event => {
      dragged.current = false;
      if (event.button !== 0) return;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: false };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
    },
    onPointerMove: event => {
      const now = drag.current;
      if (!now || event.pointerId !== now.id) return;
      if (!now.moving) {
        if (Math.abs(event.clientX - now.x) < SLOP && Math.abs(event.clientY - now.y) < SLOP) return;
        now.moving = true;
        dragged.current = true;
        if (frameRef.current) frameRef.current.style.pointerEvents = 'none';
        edit.setPlacing({ kind, drag: true });
      }
      setGhost({ kind, x: event.clientX, y: event.clientY });
      const at = placeIn(frameRef.current, event);
      edit.send(at ? { type: 'tagent-proto-edit-hit', ...at, free: edit.free } : { type: 'tagent-proto-edit-hit', end: true });
    },
    onPointerUp: event => {
      const now = drag.current;
      if (!now || event.pointerId !== now.id) return;
      if (now.moving) {
        const at = placeIn(frameRef.current, event);
        // Over the screen it waits for the screen's answer; elsewhere the drag is given up.
        if (at) edit.send({ type: 'tagent-proto-edit-hit', ...at, free: edit.free, drop: true });
        else { edit.send({ type: 'tagent-proto-edit-hit', end: true }); edit.setPlacing(null); }
      }
      release();
    },
    onPointerCancel: cancel,
    onClick: event => {
      if (dragged.current) { dragged.current = false; return; }
      // From the keyboard there is nothing to tap with: it goes after the selected element, or to the end of the screen.
      if (event.detail === 0) edit.placement({ kind, target: edit.eid, position: 'after' });
      else edit.setPlacing(edit.placing && edit.placing.kind === kind ? null : { kind });
    },
  });
  useEffect(() => () => { if (frameRef.current) frameRef.current.style.pointerEvents = ''; }, [frameRef]);
  return { ghost, handlers };
}

// The library as tiles. `tap`: a phone's sheet, where a tile only arms (the sheet's own drag owns the finger).
function Tiles({ edit, drag = null, onPick = null }) {
  return (
    <Box id="h5-proto-library" sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
      {COMPONENTS.map(entry => {
        const armed = edit.placing && edit.placing.kind === entry.id;
        const handlers = drag ? drag.handlers(entry.id) : { onClick: () => { edit.setPlacing({ kind: entry.id }); if (onPick) onPick(); } };
        return (
          <Button key={entry.id} className="h5-proto-component" data-kind={entry.id} variant={armed ? 'contained' : 'outlined'} aria-pressed={Boolean(armed)} {...handlers}
            sx={{ minHeight: 44, px: 1, lineHeight: 1.25, touchAction: drag ? 'pan-y' : undefined, userSelect: 'none' }}>{t(entry.label)}</Button>
        );
      })}
    </Box>
  );
}

function FreeSwitch({ edit }) {
  return (
    <List disablePadding>
      <ListItem disableGutters sx={{ minHeight: 44 }}>
        <ListItemText id="h5-proto-free-label" primary={t('Free position')} secondary={t('Elements stay where they are dropped')} slotProps={{ primary: { variant: 'body2' }, secondary: { variant: 'caption' } }} />
        <Switch id="h5-proto-free" edge="end" checked={edit.free} onChange={event => edit.setFree(event.target.checked)} slotProps={{ input: { 'aria-labelledby': 'h5-proto-free-label' } }} />
      </ListItem>
    </List>
  );
}

// The component library: the hint, the Free position switch, the tiles and what follows the pointer while one is dragged. In the design panel of a wide touch
// screen, and in the Components tab of a computer's left panel (PrototypeLayers.jsx).
export function ComponentLibrary({ edit, frameRef }) {
  const drag = useLibraryDrag(edit, frameRef);
  return (
    <>
      <Typography id="h5-proto-design-hint" variant="body2" color="text.secondary">
        {edit.placing && !edit.placing.drag ? tf('Click the screen to place: {1}', componentLabel(edit.placing.kind)) : t('Drag a component onto the screen. Drag an element on the screen to move it.')}
      </Typography>
      <Box sx={{ flex: '0 0 auto' }}><FreeSwitch edit={edit} /></Box>
      <Box sx={{ flex: '0 0 auto' }}><Tiles edit={edit} drag={drag} /></Box>
      {drag.ghost ? (
        <Portal>
          <Box className="h5-proto-ghost" sx={{ position: 'fixed', left: 0, top: 0, transform: `translate(${drag.ghost.x + 12}px, ${drag.ghost.y + 12}px)`, zIndex: 1600, pointerEvents: 'none', px: 1.5, py: 0.5, borderRadius: 1, bgcolor: 'primary.main', color: 'primary.contrastText', boxShadow: 6, typography: 'button', textTransform: 'none' }}>
            {componentLabel(drag.ghost.kind)}
          </Box>
        </Portal>
      ) : null}
    </>
  );
}

// The side panel of a wide touch screen.
export function DesignPanel({ edit, frameRef, screenName }) {
  const about = edit.about;
  return (
    <Box className="h5-proto-design" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box sx={{ px: 2, pt: 1.5, pb: 0.5, flex: '0 0 auto' }}>
        <Typography variant="h6" component="h2">{t('Components')}</Typography>
        <Typography id="h5-proto-el-label" translate="no" variant="caption" color="text.secondary" noWrap component="div" sx={{ fontFamily: about ? 'monospace' : 'inherit' }}>{about ? about.label : screenName}</Typography>
      </Box>
      <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: 2, pb: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box sx={{ flex: '0 0 auto' }}><ElementActions edit={edit} /></Box>
        <ComponentLibrary edit={edit} frameRef={frameRef} />
      </Box>
    </Box>
  );
}

// The row under the screen of a phone.
export function DesignBar({ edit, onLibrary }) {
  if (edit.placing) {
    return (
      <>
        <Typography id="h5-proto-design-hint" variant="body2" sx={{ flex: 1, minWidth: 0, pl: 1 }}>{tf('Tap the screen to place: {1}', componentLabel(edit.placing.kind))}</Typography>
        <Button id="h5-proto-place-cancel" size="small" onClick={() => edit.setPlacing(null)} sx={{ flex: '0 0 auto', minHeight: 44 }}>{t('Cancel')}</Button>
      </>
    );
  }
  return (
    <>
      <ElementActions edit={edit} />
      <Button id="h5-proto-library-open" variant="outlined" size="small" onClick={onLibrary} startIcon={<Icon name="add" size={18} />} sx={{ flex: '0 0 auto', minHeight: 44, minWidth: 44 }}>{t('Add')}</Button>
    </>
  );
}

// The library in a phone's bottom sheet: a tap picks, then a tap on the screen places.
export function LibrarySheet({ edit, onClose }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box data-sheet-grip="" sx={{ display: 'flex', alignItems: 'center', px: 2, pt: 1.5, pb: 0.5, flex: '0 0 auto' }}>
        <Typography variant="h6" component="h2" sx={{ flex: 1 }}>{t('Components')}</Typography>
        <IconButton id="h5-proto-library-close" edge="end" onClick={onClose} {...named(t('Close'))} sx={{ width: 44, height: 44 }}><Icon name="close" size={20} /></IconButton>
      </Box>
      <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: 2, pb: 'max(16px, env(safe-area-inset-bottom))' }}>
        <Tiles edit={edit} onPick={onClose} />
        <FreeSwitch edit={edit} />
      </Box>
    </Box>
  );
}

// A name that no screen has.
const freeName = (screens, make) => { const taken = new Set(screens.map(screen => screen.name)); for (let n = 1; ; n += 1) { const name = make(n); if (!taken.has(name)) return name; } };

// The tools of the screen chips while editing: a new screen (blank or a copy of the shown one), and rename, order, start and delete of the shown one.
export function ScreenTools({ edit, current, ui }) {
  const [menu, setMenu] = useState(null); // { anchor, kind: 'add' | 'screen' }
  const [rename, setRename] = useState(null); // the text of the rename dialog
  const draft = edit.draft;
  if (!draft) return null;
  const screens = draft.screens;
  const index = screens.findIndex(screen => screen.id === current);
  const screen = screens[index];
  const close = () => setMenu(null);
  const run = action => { close(); edit.screens(action); };
  const remove = () => {
    close();
    if (!edit.screens({ op: 'delete', id: screen.id })) return;
    ui.notify(tf('Deleted the screen {1}', keep(screen.name)), 'info', { action: { label: t('Undo'), run: () => edit.history('undo') } });
  };
  const saveName = event => {
    event.preventDefault();
    edit.screens({ op: 'rename', id: current, name: rename });
    setRename(null);
  };
  const item = (id, icon, label, onClick, disabled = false) => (
    <MenuItem id={id} disabled={disabled} onClick={onClick} sx={{ [TOUCH]: { minHeight: 48 } }}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon><ListItemText primary={label} />
    </MenuItem>
  );
  return (
    <Box sx={{ display: 'flex', flex: '0 0 auto' }}>
      <IconButton id="h5-proto-screen-add" aria-haspopup="menu" onClick={event => setMenu({ anchor: event.currentTarget, kind: 'add' })} sx={{ [TOUCH]: { width: 44, height: 44 } }} {...named(t('New screen'))}><Icon name="add" size={22} /></IconButton>
      <IconButton id="h5-proto-screen-more" aria-haspopup="menu" disabled={!screen} onClick={event => setMenu({ anchor: event.currentTarget, kind: 'screen' })} sx={{ [TOUCH]: { width: 44, height: 44 } }} {...named(t('Screen actions'))}><Icon name="taskMore" size={22} /></IconButton>
      <Menu id="h5-proto-screen-menu" anchorEl={menu && menu.anchor} open={Boolean(menu)} onClose={close}>
        {menu && menu.kind === 'add' ? [
          <Box key="blank">{item('h5-proto-screen-blank', 'add', t('Blank screen'), () => run({ op: 'add', name: freeName(screens, n => tf('Screen {1}', screens.length + n)) }))}</Box>,
          <Box key="copy">{item('h5-proto-screen-copy', 'copy', t('Duplicate this screen'), () => run({ op: 'copy', from: current, name: freeName(screens, n => (n === 1 ? tf('{1} copy', screen.name) : `${tf('{1} copy', screen.name)} ${n}`)) }), !screen)}</Box>,
        ] : null}
        {menu && menu.kind === 'screen' && screen ? [
          <Box key="rename">{item('h5-proto-screen-rename', 'edit', t('Rename'), () => { close(); setRename(screen.name); })}</Box>,
          <Box key="left">{item('h5-proto-screen-left', 'chevronLeft', t('Move left'), () => run({ op: 'shift', id: current, delta: -1 }), index <= 0)}</Box>,
          <Box key="right">{item('h5-proto-screen-right', 'treeChevron', t('Move right'), () => run({ op: 'shift', id: current, delta: 1 }), index >= screens.length - 1)}</Box>,
          <Box key="start">{item('h5-proto-screen-start', 'star', t('Set as the start screen'), () => run({ op: 'start', id: current }), draft.start === current)}</Box>,
          <Box key="delete">{item('h5-proto-screen-delete', 'delete', t('Delete'), remove, screens.length < 2)}</Box>,
        ] : null}
      </Menu>
      <Dialog id="h5-proto-rename" open={rename !== null} onClose={() => setRename(null)} fullWidth maxWidth="xs" aria-labelledby="h5-proto-rename-title" sx={{ zIndex: 1500 }}>
        <Box component="form" onSubmit={saveName}>
          <DialogTitle id="h5-proto-rename-title">{t('Rename screen')}</DialogTitle>
          <DialogContent>
            <TextField id="h5-proto-rename-name" autoFocus fullWidth margin="dense" label={t('Name')} value={rename || ''} onChange={event => setRename(event.target.value)} slotProps={{ htmlInput: { maxLength: 80 } }} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setRename(null)}>{t('Cancel')}</Button>
            <Button id="h5-proto-rename-save" type="submit" variant="contained" disabled={!String(rename || '').trim()}>{t('Save')}</Button>
          </DialogActions>
        </Box>
      </Dialog>
    </Box>
  );
}
