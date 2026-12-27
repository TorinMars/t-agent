// The assignees of T-Attention ("The page" in docs/design/attention-assignees.md): the column at the left edge of the panel (one button per assignee and
// one to add), the box a click opens (a popover, a bottom sheet in touch input mode), hold to speak, the dialog that adds or changes one, the menu "File
// under" of a capsule, and what a row of the list says about them. The requests are attention-assignees-feed.mjs, the pure rules
// attention-assignees-model.mjs, the recording assignee-voice.mjs.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Autocomplete from '@mui/material/Autocomplete';
import Badge from '@mui/material/Badge';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Fade from '@mui/material/Fade';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Popover from '@mui/material/Popover';
import Portal from '@mui/material/Portal';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { DialogError, api, errorText, keep, named, t, tfill } from './common.jsx';
import { coreFetch } from './core-fetch.mjs';
import { Icon } from './Icons.jsx';
import { BottomSheet } from './BottomSheet.jsx';
import { Held } from './held-dialog.jsx';
import { TileState } from './SessionIndicator.jsx';
import { TOUCH } from './theme.mjs';
import { itemWords } from './keep.mjs';
import { defaultShort, instanceLookup, openTasks, tileState } from './attention-assignees-model.mjs';
import { createAssigneeStore } from './attention-assignees-feed.mjs';
import { createRecorder } from './assignee-voice.mjs';
import { StewardTile } from './AttentionSteward.jsx';

const stores = new WeakMap();
export function assigneesOf(ui) {
  let store = stores.get(ui);
  if (!store) {
    const keepalive = (method, url) => coreFetch(url, { method, keepalive: true, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    store = createAssigneeStore(ui, { api, keepalive, say: { t, tfill, keep, errorText } });
    stores.set(ui, store);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', () => store.flush());
  }
  return store;
}
const useAssignees = ui => { const store = assigneesOf(ui); return [useSyncExternalStore(store.subscribe, store.get, store.get), store]; };

// Draws again when what the page knows of the sessions changes (map-session-links.mjs).
function useLinks(links) {
  const [, redraw] = useState(0);
  useEffect(() => (links ? links.subscribe(() => redraw(count => count + 1)) : undefined), [links]);
  return links;
}
const sessionLine = found => (found && found.item ? [found.item.title, found.item.name].filter((part, index, all) => part && all.indexOf(part) === index).join(' · ') : '');

// ---- What a row of the list says (Attention.jsx) ----
// The assignee's name, with "+1" after it for a while on the task a command was just filed under.
export function AssigneeFact({ ui, id, itemKeyName }) {
  const [state] = useAssignees(ui);
  const assignee = id && state.list ? state.list.find(entry => entry.id === id) : null;
  if (!assignee) return null;
  return (
    <Box component="span" className="h5-attention-assignee" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flex: '0 1 auto', minWidth: 0, typography: 'caption', color: 'text.secondary' }}>
      <Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{assignee.name}</Box>
      {state.joined[itemKeyName] ? <Box component="span" className="h5-attention-joined" role="status" sx={{ flex: '0 0 auto', fontWeight: 600, color: 'primary.light' }}>+1</Box> : null}
    </Box>
  );
}
// A command the session does not have: "Not sent yet" and "Send now". While this page's own delivery waits for a busy session the button is left out.
export function NotSent({ ui, item, itemKeyName, sx }) {
  const [state, store] = useAssignees(ui);
  const waiting = Boolean(state.waiting[itemKeyName]);
  const assigneeId = item.context && (typeof item.context === 'object' ? item.context.assignee : null);
  const assignee = (state.list || []).find(entry => entry.id === assigneeId);
  return (
    <Box component="span" className="h5-attention-not-sent" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flex: '0 0 auto', typography: 'caption', color: 'warning.light', whiteSpace: 'nowrap' }}>
      {t('Not sent yet')}
      {waiting ? null : <Button className="h5-attention-send-now" size="small" variant="text" onClick={() => void store.sendNow(item, assignee ? assignee.name : t('the assignee'))} sx={sx}>{t('Send now')}</Button>}
    </Box>
  );
}
// ---- The column ----
// `steward`: { picked, onPick(view) } of the tile over the assignees (AttentionSteward.jsx).
export function AssigneeColumn({ ui, state: page, items, open, dense, steward }) {
  const [state, store] = useAssignees(ui);
  const links = useLinks(ui.mapSessions);
  const theme = useTheme();
  const sizes = theme.assignees;
  const touch = page.input !== 'pointer';
  const rev = (page.attention && page.attention.assigneesRev) || 0;
  useEffect(() => { if (open) void store.load(); }, [open, rev, store]);
  const [box, setBox] = useState(null); // { id, anchor }
  const [editing, setEditing] = useState(null); // { assignee } or {} for a new one
  const [voice, setVoice] = useState(null); // { id, name, cancel, since, rect, sending }
  const list = state.list || [];
  const instanceOf = useMemo(() => instanceLookup(page.sources, page.attention && page.attention.owner), [page.sources, page.attention && page.attention.owner]); // eslint-disable-line react-hooks/exhaustive-deps
  const column = useRef(null);
  const press = useRef(null);
  const suppress = useRef(false);
  const recorder = useRef(undefined);
  const voiceRef = useRef(null);
  const showVoice = next => { voiceRef.current = next; setVoice(next); };

  const setUp = () => ui.actions.openSettings('translation');
  const recorderNow = () => {
    if (recorder.current === undefined) {
      recorder.current = createRecorder();
      if (recorder.current) {
        recorder.current.onFail(detail => {
          showVoice(null);
          press.current = null;
          ui.notify(t(detail.message || 'Voice input failed'), 'error', detail.notConfigured ? { action: { label: 'Set up', run: setUp } } : undefined);
        });
      }
    }
    return recorder.current;
  };
  useEffect(() => () => { if (recorder.current) recorder.current.dispose(); }, []);

  const startVoice = () => {
    const held = press.current;
    if (!held) return;
    suppress.current = true;
    const mic = recorderNow();
    if (!mic) { ui.notify(t('Voice input is not available in this browser'), 'error'); return; }
    if (!mic.enabled) { ui.notify(t('Voice input is turned off'), 'warning', { action: { label: 'Set up', run: setUp } }); return; }
    held.recording = true;
    const started = mic.start(() => { if (voiceRef.current && voiceRef.current.id === held.assignee.id) showVoice({ ...voiceRef.current, since: Date.now() }); });
    if (!started) { held.recording = false; return; }
    if (!mic.failure) showVoice({ id: held.assignee.id, name: held.assignee.name, cancel: false, since: 0, rect: held.rect, sending: false });
  };
  // Ends the press: `send` when the pointer was let go on the button, else the recording is thrown away.
  const endPress = send => {
    const held = press.current;
    press.current = null;
    if (!held) return;
    clearTimeout(held.timer);
    const mic = recorder.current;
    if (!held.recording) { if (mic) mic.unprime(); return; }
    if (!send || (voiceRef.current && voiceRef.current.cancel)) { mic.cancel(); showVoice(null); return; }
    if (voiceRef.current) showVoice({ ...voiceRef.current, sending: true });
    void mic.finish().then(({ text, failure }) => {
      showVoice(null);
      if (failure) return; // said by onFail
      if (!text) { ui.notify(t('Nothing heard'), 'info'); return; }
      void store.send(held.assignee, { text: text.slice(0, state.limits.text), to: 'auto', via: 'voice' }, { voice: true });
    });
  };
  const away = event => {
    const rect = press.current.rect;
    const dx = Math.max(rect.left - event.clientX, 0, event.clientX - rect.right);
    const dy = Math.max(rect.top - event.clientY, 0, event.clientY - rect.bottom);
    return Math.hypot(dx, dy) > sizes.away;
  };
  const holdProps = assignee => ({
    onPointerDown: event => {
      if (event.button || press.current || voiceRef.current) return;
      suppress.current = false;
      const node = event.currentTarget;
      try { node.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
      const mic = recorderNow();
      if (mic && mic.enabled) mic.prime();
      press.current = { assignee, pointerId: event.pointerId, rect: node.getBoundingClientRect(), recording: false, timer: setTimeout(startVoice, sizes.holdMs) };
    },
    onPointerMove: event => {
      const held = press.current;
      if (!held || held.pointerId !== event.pointerId) return;
      const gone = away(event);
      if (!held.recording) { if (gone) { suppress.current = true; endPress(false); } return; }
      if (voiceRef.current && voiceRef.current.cancel !== gone) showVoice({ ...voiceRef.current, cancel: gone });
    },
    onPointerUp: event => { if (press.current && press.current.pointerId === event.pointerId) endPress(!away(event)); },
    onPointerCancel: event => { if (press.current && press.current.pointerId === event.pointerId) endPress(false); },
    onLostPointerCapture: event => { if (press.current && press.current.pointerId === event.pointerId) endPress(false); },
    onContextMenu: event => event.preventDefault(),
    onClick: event => {
      if (suppress.current) { suppress.current = false; return; }
      setBox({ id: assignee.id, anchor: event.currentTarget });
    },
  });
  // Escape and a hidden page end a recording without sending it.
  useEffect(() => {
    const key = event => { if (event.key === 'Escape' && press.current && press.current.recording) { event.preventDefault(); event.stopImmediatePropagation(); endPress(false); } };
    const hidden = () => { if (document.hidden) endPress(false); };
    window.addEventListener('keydown', key, true);
    document.addEventListener('visibilitychange', hidden);
    return () => { window.removeEventListener('keydown', key, true); document.removeEventListener('visibilitychange', hidden); };
  });
  useEffect(() => { if (!open) { endPress(false); setBox(null); setEditing(null); store.closePicker(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // The digits 1 to 9 with a pointer (Attention.jsx reads the keys).
  useEffect(() => {
    assigneeKeys.open = number => {
      const assignee = list[number - 1];
      if (!assignee || !dense) return false;
      const anchor = column.current && column.current.querySelector(`[data-assignee="${assignee.id}"]`);
      if (!anchor) return false;
      setBox({ id: assignee.id, anchor });
      return true;
    };
    return () => { assigneeKeys.open = null; };
  });

  if (!state.supported || !state.list) return null;
  const tile = touch ? sizes.touchTile : sizes.tile;
  const boxed = box ? list.find(entry => entry.id === box.id) : null;
  return (
    <Box
      id="h5-attention-assignees" ref={column} data-no-edge-swipe="" role="toolbar" aria-orientation="vertical" aria-label={t('Assignees')}
      sx={{ flex: `0 0 ${sizes.column}px`, width: sizes.column, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', display: 'flex', flexDirection: 'column', alignItems: 'center', py: 0.5, borderRight: 1, borderColor: 'divider', scrollbarWidth: 'none' }}
    >
      {steward ? <StewardTile ui={ui} page={page} open={open} picked={steward.picked} onPick={steward.onPick} /> : null}
      {list.map(assignee => {
        const found = links ? links.resolve(assignee.session) : null;
        const look = tileState(assignee, items, instanceOf, found);
        const label = t(`${keep(assignee.name)}: ${look.word}. Click to write, hold to speak`);
        return (
          <ButtonBase
            key={assignee.id} className="h5-assignee" data-assignee={assignee.id} data-look={look.look || undefined} data-dim={look.dim ? 'true' : undefined} {...named(label)} {...holdProps(assignee)} draggable={false}
            sx={{ flex: '0 0 auto', width: sizes.column, height: sizes.target, touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', '&:focus-visible': { bgcolor: 'action.focus' }, '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } } }}
          >
            <Badge badgeContent={look.badge} color="error" overlap="rectangular" sx={{ '& .MuiBadge-badge': { height: 16, minWidth: 16, fontSize: 10, px: 0.5 } }}>
              <Box component="span" className="h5-assignee-tile" sx={{ position: 'relative', width: tile, height: tile, borderRadius: sizes.radius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'action.hover', opacity: look.dim ? 0.4 : 1, typography: 'caption', fontSize: sizes.label, fontWeight: 700, textTransform: 'uppercase', whiteSpace: 'nowrap', overflow: 'visible' }}>
                <span translate="no">{assignee.short}</span>
                <TileState look={look.look === 'off' ? null : look.look} />
              </Box>
            </Badge>
          </ButtonBase>
        );
      })}
      {list.length < state.limits.assignees ? (
        <IconButton id="h5-assignee-add" {...named(t('Add an assignee'))} onClick={() => setEditing({})} sx={{ flex: '0 0 auto', width: sizes.target, height: sizes.target, color: 'text.secondary' }}><Icon name="add" size={20} /></IconButton>
      ) : null}

      <CommandBox
        ui={ui} store={store} state={state} assignee={boxed} anchor={box && box.anchor} touch={touch} items={items} instanceOf={instanceOf} links={links}
        onClose={() => setBox(null)} onEdit={assignee => { setBox(null); setEditing({ assignee }); }}
      />
      <Held value={editing}>{(shown, held) => <AssigneeDialog store={store} state={state} links={links} assignee={shown.assignee || null} held={held} onClose={() => setEditing(null)} />}</Held>
      <FilePicker store={store} state={state} items={items} instanceOf={instanceOf} touch={touch} column={column} />
      <Listening voice={voice} touch={touch} />
    </Box>
  );
}
export const assigneeKeys = { open: null };

// ---- The command box ----
function CommandBox({ assignee, anchor, touch, onClose, ...props }) {
  const theme = useTheme();
  if (!assignee) return null;
  const form = <CommandForm assignee={assignee} touch={touch} onClose={onClose} {...props} />;
  if (touch) {
    return (
      <BottomSheet
        id="h5-assignee-sheet" open onClose={onClose} ModalProps={{ disableScrollLock: true }} aria-labelledby="h5-assignee-title"
        slotProps={{ paper: { sx: { bgcolor: 'background.paper', backgroundImage: 'none', bottom: 'calc(100dvh - var(--h5-height, 100dvh))' } } }}
      >
        {form}
      </BottomSheet>
    );
  }
  return (
    <Popover
      id="h5-assignee-popover" open anchorEl={anchor} onClose={onClose} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      slotProps={{ paper: { role: 'dialog', 'aria-labelledby': 'h5-assignee-title', sx: { width: theme.assignees.box, maxWidth: 'calc(100vw - 64px)' } } }}
    >
      {form}
    </Popover>
  );
}

function CommandForm({ ui, store, state, assignee, touch, items, instanceOf, links, onClose, onEdit }) {
  const saved = store.drafts.get(assignee.id) || {};
  const [text, setText] = useState(saved.text || '');
  const [tag, setTag] = useState(assignee.tags && assignee.tags.includes(saved.tag) ? saved.tag : null);
  const [to, setTo] = useState(saved.to || 'auto');
  const [more, setMore] = useState(null);
  const [filing, setFiling] = useState(null);
  const sending = useRef(false);
  const keepDraft = patch => store.drafts.set(assignee.id, { text, tag, to, ...patch });
  const tasks = openTasks(assignee, items, instanceOf);
  const target = to && typeof to === 'object' ? tasks.find(item => item.id === to.item) : null;
  const effective = to && typeof to === 'object' && !target ? 'auto' : to;
  const choose = value => { setTo(value); keepDraft({ to: value }); setFiling(null); };
  const found = links ? links.resolve(assignee.session) : null;
  const at = (state.list || []).findIndex(entry => entry.id === assignee.id);
  const toLabel = effective === 'new' ? t('New task') : target ? keep(target.title) : t('Auto');

  const submit = event => {
    if (event) event.preventDefault();
    const value = text.trim();
    if (!value || sending.current) return;
    sending.current = true;
    store.drafts.delete(assignee.id);
    onClose();
    void store.send(assignee, { text: value, ...(tag ? { tag } : {}), to: effective, via: 'text' }).then(ok => { if (!ok && !store.drafts.has(assignee.id)) store.drafts.set(assignee.id, { text, tag, to }); });
  };
  const act = run => () => { setMore(null); run(); };

  return (
    <Box component="form" id="h5-assignee-form" onSubmit={submit} sx={{ display: 'flex', flexDirection: 'column', gap: 1, p: touch ? 2 : 1.5, pt: touch ? 0.5 : 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Typography id="h5-assignee-title" variant="subtitle1" component="h2" noWrap translate="no" sx={{ fontWeight: 500, lineHeight: 1.4 }}>{tfill('Send to {1}', keep(assignee.name))}</Typography>
          <Typography id="h5-assignee-session" variant="caption" component="div" color="text.secondary" noWrap translate="no">{found && found.state === 'missing' ? t('Session not found') : sessionLine(found)}</Typography>
        </Box>
        <IconButton id="h5-assignee-more" {...named(t('More'))} aria-haspopup="menu" onClick={event => setMore(event.currentTarget)} sx={{ flex: '0 0 auto', color: 'text.secondary' }}><Icon name="taskMore" size={20} /></IconButton>
        <Menu id="h5-assignee-more-menu" anchorEl={more} open={Boolean(more)} onClose={() => setMore(null)}>
          <MenuItem data-action="edit" onClick={act(() => onEdit(assignee))}>{t('Edit')}</MenuItem>
          <MenuItem data-action="open" disabled={!found || found.state !== 'ok'} onClick={act(() => { onClose(); ui.actions.closeAttention(); links.open(assignee.session); })}>{t('Open session')}</MenuItem>
          <MenuItem data-action="up" disabled={at <= 0} onClick={act(() => void store.move(assignee.id, -1))}>{t('Move up')}</MenuItem>
          <MenuItem data-action="down" disabled={at < 0 || at >= state.list.length - 1} onClick={act(() => void store.move(assignee.id, 1))}>{t('Move down')}</MenuItem>
          <MenuItem data-action="remove" onClick={act(() => { onClose(); store.remove(assignee); })}>{t('Remove')}</MenuItem>
        </Menu>
      </Box>
      {assignee.tags && assignee.tags.length ? (
        <Box role="group" aria-label={t('Tags')} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {assignee.tags.map(name => (
            <Chip
              key={name} className="h5-assignee-tag" label={<span translate="no">{name}</span>} clickable variant="outlined" color={tag === name ? 'primary' : 'default'} aria-pressed={tag === name}
              onClick={() => { const next = tag === name ? null : name; setTag(next); keepDraft({ tag: next }); }} sx={{ borderRadius: 2 }}
            />
          ))}
        </Box>
      ) : null}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <Button
          id="h5-assignee-to" size="small" variant="text" color="inherit" aria-haspopup="menu" aria-expanded={Boolean(filing)} onClick={event => setFiling(event.currentTarget)}
          sx={{ minWidth: 0, maxWidth: '100%', color: 'text.secondary', justifyContent: 'flex-start', whiteSpace: 'nowrap' }}
        >
          <Box component="span" sx={{ flex: '0 0 auto', mr: 0.75 }}>{t('File under')}</Box>
          <Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: 'text.primary' }}>{toLabel}</Box>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', ml: 0.5 }}><Icon name="chevronDown" size={14} /></Box>
        </Button>
        <Menu id="h5-assignee-to-menu" anchorEl={filing} open={Boolean(filing)} onClose={() => setFiling(null)} slotProps={{ paper: { sx: { maxWidth: 'min(360px, calc(100vw - 32px))' } } }}>
          <MenuItem data-to="auto" selected={effective === 'auto'} onClick={() => choose('auto')}>{t('Auto')}</MenuItem>
          <MenuItem data-to="new" selected={effective === 'new'} onClick={() => choose('new')}>{t('New task')}</MenuItem>
          {tasks.map(item => (
            <MenuItem key={item.id} data-to={item.id} selected={Boolean(target) && target.id === item.id} onClick={() => choose({ item: item.id })}>
              <Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{itemWords(item, item.title, t)}</Box>
            </MenuItem>
          ))}
        </Menu>
      </Box>
      <TextField
        id="h5-assignee-text" multiline maxRows={6} minRows={touch ? 2 : 1} size="small" fullWidth autoFocus value={text} placeholder={tfill('What should {1} do?', keep(assignee.name))}
        onChange={event => { setText(event.target.value); keepDraft({ text: event.target.value }); }}
        onKeyDown={event => { if (!touch && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event); }}
        slotProps={{ htmlInput: { maxLength: state.limits.text, 'aria-label': tfill('What should {1} do?', keep(assignee.name)) } }}
      />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button id="h5-assignee-send" type="submit" variant="contained" size={touch ? 'medium' : 'small'} disabled={!text.trim()} sx={{ [TOUCH]: { minHeight: 44, minWidth: 88 } }}>{t('Send')}</Button>
      </Box>
    </Box>
  );
}

// ---- "File under…" of a capsule ----
function FilePicker({ store, state, items, instanceOf, touch, column }) {
  const record = state.picker;
  const assignee = record ? (state.list || []).find(entry => entry.id === record.assigneeId) : null;
  const tasks = assignee ? openTasks(assignee, items, instanceOf, { except: record.itemId }) : [];
  const [anchor, setAnchor] = useState(null);
  useEffect(() => { setAnchor(record && column.current ? column.current.querySelector(`[data-assignee="${record.assigneeId}"]`) || column.current : null); }, [record, column]);
  if (!record || !anchor) return null;
  const rows = tasks.length ? tasks.map(item => ({ id: item.id, title: itemWords(item, item.title, t), run: () => void store.join(record, item) })) : [];
  const empty = t('No open tasks');
  if (touch) {
    return (
      <BottomSheet id="h5-assignee-file" open onClose={store.closePicker} ModalProps={{ disableScrollLock: true }} aria-labelledby="h5-assignee-file-title" slotProps={{ paper: { sx: { maxHeight: '70dvh', bgcolor: 'background.paper', backgroundImage: 'none' } } }}>
        <Typography id="h5-assignee-file-title" variant="h6" component="h2" sx={{ px: 2, py: 0.5 }}>{t('File under')}</Typography>
        <Box sx={{ overflowY: 'auto', pb: 1 }}>
          {rows.length ? rows.map(row => <ListItemButton key={row.id} data-to={row.id} onClick={row.run}><ListItemText primary={<span translate="no">{row.title}</span>} primaryTypographyProps={{ noWrap: true }} /></ListItemButton>) : <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1 }}>{empty}</Typography>}
        </Box>
      </BottomSheet>
    );
  }
  return (
    <Menu id="h5-assignee-file" anchorEl={anchor} open onClose={store.closePicker} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} slotProps={{ paper: { sx: { maxWidth: 360 } } }}>
      {rows.length ? rows.map(row => <MenuItem key={row.id} data-to={row.id} onClick={row.run}><Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.title}</Box></MenuItem>) : <MenuItem disabled>{empty}</MenuItem>}
    </Menu>
  );
}

// ---- While a button is held ----
function Listening({ voice, touch }) {
  const theme = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const since = voice ? voice.since : 0;
  useEffect(() => {
    if (!since) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [since]);
  if (!voice) return null;
  const seconds = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const place = touch
    ? { top: 'calc(env(safe-area-inset-top, 0px) + 8px)', left: 8, right: 8 }
    : { top: Math.max(8, Math.min(voice.rect.top, window.innerHeight - 140)), left: voice.rect.right + 8, width: theme.assignees.listening };
  return (
    <Portal>
      <Fade in appear>
        <Paper
          id="h5-assignee-listening" role="status" elevation={8} data-cancel={voice.cancel ? 'true' : undefined}
          sx={{ position: 'fixed', zIndex: theme.zIndex.tooltip, px: 2, py: 1.5, textAlign: 'center', pointerEvents: 'none', ...place }}
        >
          <Typography variant="subtitle1" component="p" translate="no">{tfill('Listening to {1}\u2026', keep(voice.name))}</Typography>
          <Typography variant="h6" component="p" className="h5-assignee-timer" sx={{ fontVariantNumeric: 'tabular-nums', color: since ? 'primary.light' : 'text.disabled' }}>{clock}</Typography>
          <Typography variant="caption" component="p" sx={{ color: voice.cancel ? 'error.light' : 'text.secondary' }}>
            {voice.sending ? t('Sending\u2026') : voice.cancel ? t('Release to cancel') : t('Release to send · slide away to cancel')}
          </Typography>
        </Paper>
      </Fade>
    </Portal>
  );
}

// ---- Add and Edit ----
const refKey = ref => (ref ? `${ref.instance}|${ref.task}|${ref.terminal}` : '');
const ERROR_FIELDS = { NAME_TAKEN: 'name' };
const fieldOf = error => {
  const data = (error && error.data) || {};
  if (ERROR_FIELDS[data.error]) return ERROR_FIELDS[data.error];
  const message = String(data.message || '').toLowerCase();
  return /short/.test(message) ? 'short' : /tag/.test(message) ? 'tags' : /session/.test(message) ? 'session' : /name/.test(message) ? 'name' : 'form';
};

function AssigneeDialog({ store, state, links, assignee, held, onClose }) {
  const limits = state.limits;
  const [name, setName] = useState(assignee ? assignee.name : '');
  const [short, setShort] = useState(assignee ? assignee.short : null); // null: it follows the name
  const [session, setSession] = useState(assignee ? assignee.session : null);
  const [tags, setTags] = useState(assignee ? assignee.tags || [] : []);
  const [tag, setTag] = useState('');
  const [error, setError] = useState(null); // { field, text }
  const [busy, setBusy] = useState(false);
  const options = links ? links.list().map(entry => ({ ref: entry.ref, title: entry.title, name: entry.name })) : [];
  // One group per task, in the order of the newest session of each.
  const groups = [...new Set(options.map(entry => entry.title))];
  options.sort((a, b) => groups.indexOf(a.title) - groups.indexOf(b.title));
  const found = session && links ? links.resolve(session) : null;
  const value = session ? options.find(entry => refKey(entry.ref) === refKey(session)) || { ref: session, title: (found && found.item && found.item.title) || '', name: (found && found.item && found.item.name) || t(found && found.state === 'loading' ? 'Loading\u2026' : 'Session not found') } : null;
  const shown = short === null ? defaultShort(name) : short;
  const addTag = () => {
    const next = tag.trim();
    if (next && !tags.includes(next) && tags.length < limits.tags) setTags([...tags, next]);
    setTag('');
  };
  const submit = async event => {
    event.preventDefault();
    if (busy) return;
    const pending = tag.trim();
    const allTags = pending && !tags.includes(pending) && tags.length < limits.tags ? [...tags, pending] : tags;
    if (!name.trim()) { setError({ field: 'name', text: t('Enter a name') }); return; }
    if (!session) { setError({ field: 'session', text: t('Choose a session') }); return; }
    setBusy(true);
    setError(null);
    try {
      await store.save(assignee ? assignee.id : null, { name: name.trim(), ...(shown.trim() || assignee ? { short: shown.trim() } : {}), session, tags: allTags });
      onClose();
    } catch (failed) { setError({ field: fieldOf(failed), text: errorText(failed) }); setBusy(false); }
  };
  const help = field => (error && error.field === field ? { error: true, helperText: error.text } : {});
  return (
    <Dialog {...held} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="h5-assignee-dialog-title">
      <Box component="form" id="h5-assignee-dialog" onSubmit={submit} noValidate>
        <DialogTitle id="h5-assignee-dialog-title">{t(assignee ? 'Edit assignee' : 'Add an assignee')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: '8px !important' }}>
          <TextField id="h5-assignee-name" label={t('Name')} value={name} autoFocus={!assignee} onChange={event => { setName(event.target.value); setError(null); }} size="small" fullWidth slotProps={{ htmlInput: { maxLength: limits.name } }} {...help('name')} />
          <TextField id="h5-assignee-short" label={t('Short label')} value={shown} onChange={event => { setShort(event.target.value); setError(null); }} size="small" fullWidth slotProps={{ htmlInput: { maxLength: limits.short } }} {...help('short')} />
          <Autocomplete
            id="h5-assignee-session-field" size="small" options={options} value={value} onChange={(event, next) => { setSession(next ? next.ref : null); setError(null); }}
            groupBy={entry => entry.title} getOptionLabel={entry => entry.name} isOptionEqualToValue={(a, b) => refKey(a.ref) === refKey(b.ref)}
            renderOption={(props, entry) => { const { key, ...rest } = props; return <li key={refKey(entry.ref)} {...rest}><span translate="no">{entry.name}</span></li>; }}
            noOptionsText={t('No agent sessions')} renderInput={params => <TextField {...params} label={t('Session')} {...help('session')} />}
          />
          <Box>
            <TextField
              id="h5-assignee-tag-field" label={t('Tags')} value={tag} size="small" fullWidth onChange={event => { setTag(event.target.value); setError(null); }}
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addTag(); } }}
              slotProps={{ htmlInput: { maxLength: limits.tag, enterKeyHint: 'enter' } }} {...help('tags')}
              helperText={error && error.field === 'tags' ? error.text : t('Type a tag and press Enter')}
            />
            {tags.length ? (
              <Box id="h5-assignee-tags" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                {tags.map(entry => <Chip key={entry} label={<span translate="no">{entry}</span>} onDelete={() => setTags(tags.filter(other => other !== entry))} sx={{ borderRadius: 2, [TOUCH]: { height: 44 } }} />)}
              </Box>
            ) : null}
          </Box>
          {error && error.field === 'form' ? <DialogError id="h5-assignee-error">{error.text}</DialogError> : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button id="h5-assignee-save" type="submit" variant="contained" disabled={busy}>{t('Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
