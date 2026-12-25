// The phone's sheet of the links and the Links dialog ("The page" in docs/design/task-links.md). In the lazy chunk screen-task-links.jsx: they open
// only from a task's links. h5.js loads the links (`state.linksDialog`), saves and removes them.
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Typography from '@mui/material/Typography';
import { BottomSheet } from './BottomSheet.jsx';
import { DialogError, keep, named, t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import { DRAG_SX, useListDrag } from './list-drag.jsx';
import { shallowEqual } from './store.mjs';
import { LinkGlyph, anchorProps, hostOf, useLinkMenu } from './TaskLinks.jsx';
import TextField from './TextField.jsx';
import { TOUCH } from './theme.mjs';
import { useStore } from './use-store.mjs';
import { addedByWords, moveRow, rowsChanged, rowsOfLinks, saveBody, takeLines } from './task-links-model.mjs';

const SHEET = state => ({ links: state.taskLinks, popup: state.linksPopup });

export function LinksSheet({ ui }) {
  const { links: info, popup } = useStore(ui, SHEET, shallowEqual);
  const open = Boolean(info && popup && popup.kind === 'sheet' && popup.ref === info.ref && info.links.length);
  const close = () => ui.set({ linksPopup: null });
  return (
    <BottomSheet
      id="h5-tasklinks-sheet" open={open} onClose={close} ModalProps={{ disableScrollLock: true }}
      slotProps={{ paper: { className: 'h5-tasklinks-paper', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'h5-tasklinks-title', sx: { maxHeight: '80vh', pb: 1, backgroundImage: 'none', bgcolor: 'background.paper' } } }}
    >
      <Typography id="h5-tasklinks-title" data-sheet-grip variant="h6" component="h2" sx={{ px: 2, pt: 2, pb: 1 }}>{t('Links')}</Typography>
      {open ? (
        <List disablePadding sx={{ overflowY: 'auto' }}>
          {info.links.map(link => <SheetRow key={link.id} ui={ui} taskRef={info.ref} link={link} close={close} />)}
          <ListItemButton id="h5-tasklinks-sheet-add" component="button" sx={SHEET_ROW} onClick={() => { close(); ui.actions.openTaskLinks(info.ref, { focus: 'paste' }); }}>
            <ListItemIcon><Icon name="add" size={20} /></ListItemIcon>
            <ListItemText primary={t('Add links…')} />
          </ListItemButton>
          <ListItemButton id="h5-tasklinks-sheet-edit" component="button" sx={SHEET_ROW} onClick={() => { close(); ui.actions.openTaskLinks(info.ref, { focus: 'first' }); }}>
            <ListItemIcon><Icon name="edit" size={20} /></ListItemIcon>
            <ListItemText primary={t('Edit links…')} />
          </ListItemButton>
        </List>
      ) : null}
    </BottomSheet>
  );
}

const SHEET_ROW = { width: '100%', minHeight: 48, textAlign: 'left' };

function SheetRow({ ui, taskRef, link, close }) {
  const { press, props } = useLinkMenu(ui, taskRef, link);
  const open = anchorProps(ui, taskRef, link);
  return (
    <ListItemButton
      {...open} {...props} className="h5-tasklinks-sheet-row" data-link-row={link.id}
      onClick={event => { if (press.clicked()) { event.preventDefault(); return; } open.onClick(event); close(); }}
      sx={{ ...SHEET_ROW, gap: 0, userSelect: 'none', WebkitTouchCallout: 'none' }}
    >
      <ListItemIcon sx={{ color: 'text.secondary' }}><LinkGlyph own={link.own} size={18} /></ListItemIcon>
      <ListItemText translate="no" slotProps={{ primary: { noWrap: true } }} sx={{ flex: '1 1 auto', minWidth: 0 }} primary={link.name} />
      <Box component="span" translate="no" sx={{ flex: '0 1 auto', minWidth: 0, maxWidth: '50%', pl: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'text.disabled', typography: 'caption' }}>{hostOf(link.url)}</Box>
    </ListItemButton>
  );
}

const DIALOG = state => ({ dialog: state.linksDialog, wide: state.wide });

export function LinksDialog({ ui }) {
  const { dialog, wide } = useStore(ui, DIALOG, shallowEqual);
  if (!dialog) return null;
  return <LinksForm key={dialog.seq} ui={ui} dialog={dialog} wide={wide} />;
}

const MONO = theme => theme.typography.chatMono.fontFamily;

function LinksForm({ ui, dialog, wide }) {
  const rules = window.TaskLink;
  const [rows, setRows] = useState(() => rowsOfLinks(dialog.links));
  const [loaded, setLoaded] = useState(() => rowsOfLinks(dialog.links));
  const [draft, setDraft] = useState('');
  const [bad, setBad] = useState('');
  const [full, setFull] = useState(false);
  const ready = dialog.stage === 'ready';
  // The links arrive after the dialog opened (`stage` 'loading' first): the rows start from them.
  useEffect(() => { if (ready) { const next = rowsOfLinks(dialog.links); setRows(next); setLoaded(next); } }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => ui.actions.closeTaskLinks();
  const take = text => {
    const out = takeLines(rows, text, rules);
    setRows(out.rows);
    setDraft(out.rest);
    setBad(out.bad);
    setFull(out.full);
  };
  const pending = draft.trim() ? takeLines(rows, draft, rules) : null;
  const changed = ready && (rowsChanged(loaded, rows) || Boolean(pending && pending.rows !== rows));
  // A press outside does not throw away what was added, changed or half typed; Cancel and Escape still close.
  const unsaved = ready && (changed || draft.trim() !== '');
  const requestClose = (event, reason) => { if (!(unsaved && reason === 'backdropClick')) close(); };
  const save = event => {
    event.preventDefault();
    if (!changed || dialog.busy) return;
    const out = pending || { rows, rest: '', bad: '' };
    setRows(out.rows); setDraft(out.rest); setBad(out.bad);
    void ui.actions.saveTaskLinks(saveBody(loaded, out.rows, rules));
  };

  // ── Focus: the paste field, or a row's name ──
  const paste = useRef(null);
  const list = useRef(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!ready || focused.current) return undefined;
    const frame = requestAnimationFrame(() => {
      focused.current = true;
      if (dialog.focus === 'paste') { paste.current?.focus(); return; }
      const wanted = dialog.focus === 'first' ? loaded[0] : loaded.find(row => row.id === dialog.focus);
      const node = list.current?.querySelector(wanted ? `[data-key="${wanted.key}"] .h5-tasklink-name input` : '.h5-tasklink-name input');
      (node || paste.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });

  // A refused save leaves the focus on the row at fault: the Save button that had it was off meanwhile, and Escape needs the focus in the dialog.
  useEffect(() => {
    if (!dialog.error || dialog.busy) return;
    const at = dialog.errorIndex === null ? null : list.current?.querySelectorAll('.h5-tasklink-url input')[dialog.errorIndex];
    (at || paste.current)?.focus();
  }, [dialog.error, dialog.busy, dialog.errorIndex]);

  // ── Reorder: drag the handle (list-drag.jsx, as the task list), or Arrow up and down on it ──
  const host = useRef(null);
  const live = useRef(null);
  const reorder = useRef(null);
  reorder.current = (key, index) => setRows(current => moveRow(current, key, index));
  const spec = {
    rows: node => [...node.querySelectorAll('.h5-tasklink-row')],
    key: el => el.dataset.key, group: () => 'links', row: handle => handle.closest('.h5-tasklink-row'),
    peers: node => [...node.querySelectorAll('.h5-tasklink-row')], head: el => el,
    floatClass: 'h5-task-float h5-tasklink-float', clamp: true,
    focus: (node, key) => node.querySelector(`[data-key="${key}"] .h5-tasklink-grip`),
    drop: (_ui, state, others) => { reorder.current(state.ref, state.index); },
  };
  const drag = useListDrag(list, host, live, ui, spec);
  const arrows = key => event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const at = rows.findIndex(row => row.key === key);
    reorder.current(key, at + (event.key === 'ArrowUp' ? -1 : 1));
  };
  const change = (key, field, value) => setRows(current => current.map(row => (row.key === key ? { ...row, [field]: value } : row)));
  const remove = key => { setRows(current => current.filter(row => row.key !== key)); setFull(false); };

  const helper = bad ? tfill('Not a link: {1}', bad) : t('http and https links. Up to 30 for a task.');
  return (
    <Dialog
      id="h5-tasklinks-dialog" open onClose={dialog.busy ? undefined : requestClose} fullWidth maxWidth="sm" aria-labelledby="h5-tasklinks-dialog-title"
      slotProps={{ paper: { sx: theme => ({ [theme.breakpoints.up('sm')]: { maxWidth: theme.taskLinks.dialog } }) } }}
    >
      <Box component="form" autoComplete="off" onSubmit={save} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <DialogTitle id="h5-tasklinks-dialog-title">{tfill('Links of {1}', keep(dialog.title))}</DialogTitle>
        <DialogContent sx={{ pt: 0 }}>
          {dialog.stage === 'loading' ? <Typography role="status" variant="body2" color="text.secondary" sx={{ py: 1 }}>{t('Loading…')}</Typography> : null}
          <Box sx={theme => ({ ...DRAG_SX(theme), '& .h5-tasklink-row[data-drag-slot] > *': { opacity: 0, pointerEvents: 'none' } })}>
          <Box ref={list} className="h5-tasklink-list" sx={{ position: 'relative', maxHeight: '45vh', overflowY: 'auto' }}>
            {rows.map((row, index) => (
              <LinkRow
                key={row.key} row={row} wide={wide} busy={dialog.busy} drag={drag} onArrows={arrows(row.key)} change={change} remove={remove}
                error={dialog.errorIndex === index ? dialog.error : ''}
              />
            ))}
          </Box>
          <Box ref={host} />
          </Box>
          <Box ref={live} aria-live="assertive" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }} />
          {ready ? (
            <TextField
              id="h5-tasklinks-paste" fullWidth multiline size="small" value={draft} placeholder={t('Paste a link, or several, one per line')} error={Boolean(bad) || full}
              helperText={helper} inputRef={paste} disabled={dialog.busy} sx={{ mt: 1 }}
              slotProps={{ htmlInput: { 'aria-label': t('Paste a link, or several, one per line'), autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } }}
              onChange={event => { setDraft(event.target.value); setBad(''); setFull(false); }}
              onPaste={event => {
                const text = event.clipboardData.getData('text/plain');
                if (!rules.parseLines(text).links.length) return;
                event.preventDefault();
                take(draft.trim() ? `${draft}\n${text}` : text);
              }}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (draft.trim()) take(draft);
              }}
            />
          ) : null}
          {dialog.stage === 'error' || (dialog.error && dialog.errorIndex === null) ? <DialogError id="h5-tasklinks-error">{t(dialog.error)}</DialogError> : null}
        </DialogContent>
        <DialogActions>
          <Button id="h5-tasklinks-cancel" onClick={close} disabled={dialog.busy}>{t('Cancel')}</Button>
          <Button id="h5-tasklinks-save" type="submit" variant="contained" disabled={!changed || dialog.busy}>{t('Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function LinkRow({ row, wide, busy, drag, onArrows, change, remove, error }) {
  const by = addedByWords(row.added_by);
  const mark = by ? <Typography component="span" variant="caption" color="text.disabled" noWrap className="h5-tasklink-by" sx={{ flex: '0 0 auto', pl: 0.5 }}>{t(by)}</Typography> : null;
  const gripProps = drag.grip();
  const grip = (
    <IconButton
      className="h5-tasklink-grip" {...named(t('Reorder'))} disabled={busy} {...gripProps}
      onKeyDown={event => { gripProps.onKeyDown(event); if (!event.defaultPrevented) onArrows(event); }}
      sx={{ color: 'text.disabled', cursor: 'grab', touchAction: 'none', p: 0.5, flex: '0 0 auto', [TOUCH]: { minWidth: 44, minHeight: 44 } }}
    >
      <Icon name="grip" size={18} />
    </IconButton>
  );
  const gone = (
    <IconButton className="h5-tasklink-remove" {...named(t('Remove'))} disabled={busy} onClick={() => remove(row.key)} sx={{ color: 'text.secondary', p: 0.5, flex: '0 0 auto' }}>
      <Icon name="close" size={16} />
    </IconButton>
  );
  const name = { value: row.name, disabled: busy, onChange: event => change(row.key, 'name', event.target.value), inputProps: { maxLength: 60, 'aria-label': t('Name') } };
  const url = { value: row.url, disabled: busy, onChange: event => change(row.key, 'url', event.target.value), inputProps: { 'aria-label': t('URL'), autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false }, translate: 'no' };
  const small = { fontSize: 12, fontFamily: MONO, color: 'text.secondary' };
  return (
    <Box className="h5-tasklink-row" data-key={row.key} data-link-row={row.id || undefined}>
      {wide ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 40, [TOUCH]: { minHeight: 48 } }}>
          {grip}
          <InputBase className="h5-tasklink-name" {...name} sx={[FIELD, { flex: '0 0 160px', width: 160, fontSize: 14 }]} />
          <InputBase className="h5-tasklink-url" {...url} endAdornment={mark} sx={[FIELD, small, { flex: '1 1 auto', minWidth: 0 }]} />
          {gone}
        </Box>
      ) : (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 88, borderBottom: 1, borderColor: 'divider' }}>
          {grip}
          <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
            <InputBase className="h5-tasklink-name" {...name} fullWidth sx={[LINE, { fontSize: 16, minHeight: 44, alignItems: 'flex-end' }]} />
            <InputBase className="h5-tasklink-url" {...url} fullWidth endAdornment={mark} sx={[LINE, small, { minHeight: 44, alignItems: 'flex-start' }]} />
          </Box>
          {gone}
        </Box>
      )}
      {error ? <Typography role="alert" variant="caption" color="error" component="p" sx={{ pl: 5, pb: 0.5 }}>{t(error)}</Typography> : null}
    </Box>
  );
}

// The computer's row fields: a small outlined box, one row high; the phone's: a line that shows under the focused one.
const FIELD = theme => ({
  height: 32, px: 1, border: 1, borderColor: 'divider', borderRadius: '8px', '&.Mui-focused': { borderColor: 'primary.main' },
  '& input': { textOverflow: 'ellipsis', p: 0 }, [TOUCH]: { height: 44 },
});
const LINE = { borderBottom: 2, borderColor: 'transparent', '&.Mui-focused': { borderColor: 'primary.main' }, '& input': { textOverflow: 'ellipsis' } };
