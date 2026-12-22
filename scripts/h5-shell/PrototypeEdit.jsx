import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { api, errorText, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { overlay } from './overlay.mjs';
import TextField from './TextField.jsx';
import { TOUCH } from './theme.mjs';
import { tf } from './prototype-words.mjs';
import { applyOperation, cleanValue, describeElement, htmlOf, isDirty, markSource, rebase, saveBody, startDraft, stepHistory } from './prototype-edit-model.mjs';

// The edit mode of a prototype's viewer ("Editing in the page" in docs/design/prototype-editing.md). The truth is the draft of the screens' source held here
// (prototype-edit-model.mjs); the sandboxed screen is only a picture of it: it reports which element was tapped and what was typed, and is told what to show.

// `frameRef`: the iframe that is shown; `screenId`: its screen; `onScreen(id)` shows another screen (undo can go there); `onSaved(prototype)`.
export function useProtoEdit({ id, ui, frameRef, screenId, onScreen, onSaved }) {
  const [draft, setDraft] = useState(null);
  const [eid, setEid] = useState(0);
  const [computed, setComputed] = useState({});
  const [typing, setTyping] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(null); // { latest, result }: a save met a newer version
  const [epoch, setEpoch] = useState(0); // the screen is drawn again from the draft
  const live = useRef({});
  live.current = { draft, eid, screenId, typing };
  const editing = Boolean(draft);
  const dirty = isDirty(draft);

  const send = useCallback(message => {
    const shown = frameRef.current;
    if (shown && shown.contentWindow) shown.contentWindow.postMessage(message, '*');
  }, [frameRef]);

  const select = useCallback((next, reveal = false) => {
    live.current = { ...live.current, eid: next, typing: false };
    setEid(next);
    setTyping(false);
    send({ type: 'tagent-proto-edit-select', eid: next, reveal });
  }, [send]);

  const stop = useCallback(() => {
    setDraft(null);
    setEid(0);
    setTyping(false);
    setConflict(null);
    live.current = { ...live.current, draft: null };
  }, []);
  const start = useCallback(proto => { setDraft(startDraft(proto)); setEid(0); setComputed({}); setTyping(false); setEpoch(value => value + 1); }, []);

  // Leaving: asks first when there is something unsaved (it cannot be brought back). true when the edit mode is over, else a promise of that.
  const leave = useCallback(() => {
    if (!live.current.draft) return true;
    if (!isDirty(live.current.draft)) { stop(); return true; }
    return ui.confirm({ title: t('Discard your changes?'), body: [{ text: t('The edits are not saved. This cannot be undone.') }], confirmLabel: t('Discard'), destructive: true })
      .then(ok => { if (ok) stop(); return Boolean(ok); });
  }, [ui, stop]);
  // The page and the viewer close through this while edits are unsaved (store.mjs openApp/closeApp ask it); a reload asks too.
  useEffect(() => {
    if (!dirty) return undefined;
    ui.appLeave = { ...ui.appLeave, protos: leave };
    const before = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', before);
    return () => { window.removeEventListener('beforeunload', before); if (ui.appLeave) delete ui.appLeave.protos; };
  }, [dirty, leave, ui]);

  const operate = useCallback(action => {
    const now = live.current;
    if (!now.draft || !now.eid) return;
    const result = applyOperation(now.draft, now.screenId, now.eid, action);
    if (!result.changed) return;
    setDraft(result.draft);
    live.current = { ...now, draft: result.draft, eid: result.eid };
    const html = htmlOf(result.draft, now.screenId);
    if (action.op === 'style' || action.op === 'text') {
      const about = describeElement(html, result.eid);
      const style = about ? Object.entries(about.style).map(([name, value]) => `${name}: ${value}`).join('; ') : '';
      send({ type: 'tagent-proto-edit-apply', eid: result.eid, style, ...(action.op === 'text' && !action.typed ? { text: action.value } : {}) });
    } else {
      setEid(result.eid);
      setTyping(false);
      send({ type: 'tagent-proto-edit-render', html: markSource(html), eid: result.eid });
    }
  }, [send]);

  const lastScreen = useRef(screenId);
  const history = useCallback(direction => {
    const now = live.current;
    if (!now.draft) return;
    const step = stepHistory(now.draft, direction, now.screenId, now.eid);
    if (!step) return;
    setDraft(step.draft);
    live.current = { ...now, draft: step.draft, eid: step.eid, screenId: step.screen };
    setEid(step.eid);
    setTyping(false);
    if (step.screen !== now.screenId) { lastScreen.current = step.screen; onScreen(step.screen); } // the frame of the other screen is drawn from the draft when it loads
    else send({ type: 'tagent-proto-edit-render', html: markSource(htmlOf(step.draft, step.screen)), eid: step.eid });
  }, [send, onScreen]);

  // What the shown screen says in edit mode. The caller has checked that the message comes from the shown iframe.
  const handle = useCallback(data => {
    const now = live.current;
    if (!now.draft) return;
    if (data.type === 'tagent-proto-edit-selected') {
      const next = Number.isSafeInteger(data.eid) && describeElement(htmlOf(now.draft, now.screenId), data.eid) ? data.eid : 0;
      const values = data.computed && typeof data.computed === 'object' ? data.computed : {};
      live.current = { ...now, eid: next };
      setEid(next);
      setComputed(Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'string').map(([name, value]) => [name, value.slice(0, 80)])));
    } else if (data.type === 'tagent-proto-edit-text' && now.typing && data.eid === now.eid && typeof data.text === 'string') {
      operate({ op: 'text', value: data.text.slice(0, 20000), typed: true });
    } else if (data.type === 'tagent-proto-edit-inline' && data.eid === now.eid) {
      live.current = { ...now, typing: data.active === true };
      setTyping(data.active === true);
    }
    else if (data.type === 'tagent-proto-edit-key') {
      if (data.key === 'undo' || data.key === 'redo') history(data.key);
      else if (data.key === 'escape') select(0);
      else if (data.key === 'delete') operate({ op: 'remove' });
    }
  }, [operate, history, select]);

  // Undo, redo and Delete on a computer's keyboard while the focus is on the page (the screen relays its own).
  useEffect(() => {
    if (!editing) return undefined;
    const onKey = event => {
      if (event.defaultPrevented || (event.target.closest && event.target.closest('input, textarea, select, [contenteditable]'))) return;
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;
      if (mod && (key === 'z' || key === 'y')) { event.preventDefault(); history(key === 'y' || event.shiftKey ? 'redo' : 'undo'); }
      else if (!mod && (key === 'delete' || key === 'backspace') && live.current.eid) { event.preventDefault(); operate({ op: 'remove' }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, history, operate]);

  // A screen that is shown (again) is told the selection again; another screen starts with none.
  useEffect(() => {
    if (lastScreen.current === screenId) return;
    lastScreen.current = screenId;
    setEid(0);
    setTyping(false);
  }, [screenId]);
  const loaded = useCallback(() => { if (live.current.draft && live.current.eid) send({ type: 'tagent-proto-edit-select', eid: live.current.eid }); }, [send]);

  const saveDraft = useCallback(async current => {
    setSaving(true);
    try {
      const saved = await api('PUT', `/api/prototypes/${encodeURIComponent(id)}`, saveBody(current));
      // The draft goes on from the saved version; undo still goes back past the save.
      const next = startDraft(saved);
      setDraft(previous => (previous ? { ...next, past: previous.past, future: previous.future } : previous));
      setConflict(null);
      onSaved(saved);
      ui.notify(tf('Saved as version {1}', saved.version), 'success');
    } catch (error) {
      if (error && error.data && error.data.error === 'PROTOTYPE_CONFLICT') {
        try {
          const latest = await api('GET', `/api/prototypes/${encodeURIComponent(id)}`);
          setConflict({ latest, result: rebase(current, latest) });
        } catch (failed) { ui.notify(errorText(failed), 'error'); }
      } else ui.notify(errorText(error), 'error');
    } finally { setSaving(false); }
  }, [id, ui, onSaved]);
  const save = () => { if (draft && dirty && !saving) void saveDraft(draft); };

  const about = useMemo(() => (draft && eid ? describeElement(htmlOf(draft, screenId), eid) : null), [draft, eid, screenId]);

  const conflictDialog = (
    <Dialog id="h5-proto-conflict" open={Boolean(conflict)} onClose={() => setConflict(null)} fullWidth maxWidth="xs" aria-labelledby="h5-proto-conflict-title" sx={{ zIndex: 1500 }}>
      <DialogTitle id="h5-proto-conflict-title">{t('A newer version was pushed')}</DialogTitle>
      {conflict ? (
        <DialogContent>
          <DialogContentText variant="body2">
            {conflict.result.draft
              ? tf('The screens you edited did not change in version {1}. Your changes can be saved on top of it.', conflict.latest.version)
              : tf('Version {1} changed screens you edited too: {2}. Your changes are not saved. Discard them to see the new version, or keep editing and copy what you need.', conflict.latest.version, conflict.result.conflicts.join(', '))}
          </DialogContentText>
        </DialogContent>
      ) : null}
      <DialogActions>
        <Button id="h5-proto-conflict-keep" onClick={() => setConflict(null)}>{t('Keep editing')}</Button>
        {conflict && conflict.result.draft ? (
          <Button id="h5-proto-conflict-apply" variant="contained" disabled={saving} onClick={() => {
            const next = conflict.result.draft;
            onSaved(conflict.latest);
            setDraft(next);
            select(0);
            setEpoch(value => value + 1);
            void saveDraft(next);
          }}>{tf('Save on version {1}', conflict.latest.version)}</Button>
        ) : null}
        {conflict && !conflict.result.draft ? (
          <Button id="h5-proto-conflict-discard" color="error" onClick={() => { onSaved(conflict.latest); stop(); }}>{t('Discard my changes')}</Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );

  return { editing, draft, dirty, eid, about, computed, typing, saving, epoch, start, leave, stop, select, operate, history, handle, loaded, save, conflictDialog, send };
}

// The app bar of the edit mode (it takes the place of the viewer's).
export function EditBar({ edit, title, phone, deviceControls }) {
  return (
    <AppBar position="static" color="inherit" elevation={0} sx={{ backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', flex: '0 0 auto' }}>
      <Toolbar id="h5-proto-edit-bar" sx={{ gap: 0.5, minHeight: phone ? 56 : 48, [TOUCH]: { minHeight: 56 }, px: { xs: 1, sm: 2 } }}>
        <IconButton id="h5-proto-edit-leave" onClick={() => void edit.leave()} sx={{ ml: -0.5 }} {...named(t('Stop editing'))}><Icon name="close" size={22} /></IconButton>
        <Box sx={{ flex: 1, minWidth: 0, mx: 0.5 }}>
          <Typography variant="subtitle1" component="h1" noWrap sx={{ fontWeight: 500, lineHeight: 1.3 }}>{title}</Typography>
          <Typography id="h5-proto-edit-state" variant="caption" color={edit.dirty ? 'warning.main' : 'text.secondary'} noWrap component="div">{edit.dirty ? t('Unsaved changes') : t('Editing')}</Typography>
        </Box>
        {phone ? null : deviceControls}
        <IconButton id="h5-proto-undo" disabled={!edit.draft || !edit.draft.past.length} onClick={() => edit.history('undo')} {...named(t('Undo'))}><Icon name="undo" size={22} /></IconButton>
        <IconButton id="h5-proto-redo" disabled={!edit.draft || !edit.draft.future.length} onClick={() => edit.history('redo')} {...named(t('Redo'))}><Icon name="redo" size={22} /></IconButton>
        <Button id="h5-proto-save" variant="contained" size="small" disabled={!edit.dirty || edit.saving} onClick={edit.save} sx={{ ml: 0.5, [TOUCH]: { minHeight: 44 } }}>{t('Save')}</Button>
      </Toolbar>
    </AppBar>
  );
}

const BIG = { [TOUCH]: { width: 44, height: 44 } };
// What can be done with the selected element as a whole.
export function ElementActions({ edit }) {
  const about = edit.about;
  return (
    <Box className="h5-proto-element-actions" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
      <IconButton id="h5-proto-el-parent" disabled={!about || !about.parent} onClick={() => edit.select(about.parent)} sx={BIG} {...named(t('Select the parent'))}><Icon name="selectParent" size={22} /></IconButton>
      <IconButton id="h5-proto-el-up" disabled={!about || !about.canUp} onClick={() => edit.operate({ op: 'move', delta: -1 })} sx={BIG} {...named(t('Move up'))}><Icon name="chevronUp" size={22} /></IconButton>
      <IconButton id="h5-proto-el-down" disabled={!about || !about.canDown} onClick={() => edit.operate({ op: 'move', delta: 1 })} sx={BIG} {...named(t('Move down'))}><Icon name="chevronDown" size={22} /></IconButton>
      <IconButton id="h5-proto-el-duplicate" disabled={!about || !about.canDuplicate} onClick={() => edit.operate({ op: 'duplicate' })} sx={BIG} {...named(t('Duplicate'))}><Icon name="copy" size={22} /></IconButton>
      <IconButton id="h5-proto-el-delete" disabled={!about || !about.canRemove} onClick={() => edit.operate({ op: 'remove' })} sx={BIG} {...named(t('Delete'))}><Icon name="delete" size={22} /></IconButton>
    </Box>
  );
}

const hex = color => {
  const text = String(color || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(text);
  return rgb ? `#${rgb.slice(1, 4).map(part => Number(part).toString(16).padStart(2, '0')).join('')}` : '#000000';
};

// A field of one style property. It keeps what was typed while that says what the source says ("12" is written as "12px").
function StyleField({ edit, property, label, computed, color = false }) {
  const value = edit.about.style[property] || '';
  const [text, setText] = useState(value);
  useEffect(() => { setText(previous => (cleanValue(property, previous) === value ? previous : value)); }, [value, property]);
  const change = next => { setText(next); edit.operate({ op: 'style', property, value: next }); };
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      {color ? (
        <Box component="input" type="color" id={`h5-proto-style-${property}-swatch`} {...named(t(label))} value={hex(value || computed)} onChange={event => change(event.target.value)}
          sx={{ flex: '0 0 auto', width: 44, height: 40, p: 0.25, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'transparent', cursor: 'pointer', [TOUCH]: { height: 44 } }} />
      ) : null}
      <TextField id={`h5-proto-style-${property}`} size="small" fullWidth label={t(label)} value={text} onChange={event => change(event.target.value)}
        placeholder={computed || ''} slotProps={{ inputLabel: { shrink: true }, htmlInput: { maxLength: 200, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } }} />
    </Box>
  );
}

function TextContent({ edit }) {
  const value = edit.about.text;
  const [text, setText] = useState(value);
  useEffect(() => { setText(previous => (previous.trim() === value ? previous : value)); }, [value]);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <TextField id="h5-proto-text" size="small" fullWidth multiline maxRows={5} label={t('Text')} value={text} onChange={event => { setText(event.target.value); edit.operate({ op: 'text', value: event.target.value }); }}
        slotProps={{ inputLabel: { shrink: true } }} />
      {edit.about.leaf ? <Button id="h5-proto-text-inline" size="small" onClick={() => edit.send({ type: 'tagent-proto-edit-inline', eid: edit.eid, active: true })} sx={{ alignSelf: 'flex-start', [TOUCH]: { minHeight: 44 } }}>{t('Type on the screen')}</Button> : null}
    </Box>
  );
}

const ALIGNS = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];
const WEIGHTS = ['300', '400', '500', '600', '700', '800'];

// The side panel of a computer, and the sheet of a phone.
export function EditPanel({ edit, screenName, sheet = false, onClose = null }) {
  const about = edit.about;
  const computed = edit.computed;
  const align = about ? about.style['text-align'] || '' : '';
  return (
    <Box className="h5-proto-editor" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box data-sheet-grip={sheet ? '' : undefined} sx={{ display: 'flex', alignItems: 'center', px: 2, pt: 1.5, pb: 0.5, flex: '0 0 auto' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" component="h2">{t('Style')}</Typography>
          <Typography id="h5-proto-el-label" variant="caption" color="text.secondary" noWrap component="div" sx={{ fontFamily: about ? 'monospace' : 'inherit' }}>{about ? about.label : screenName}</Typography>
        </Box>
        {onClose ? <IconButton id="h5-proto-edit-sheet-close" edge="end" onClick={onClose} {...named(t('Close'))}><Icon name="close" size={20} /></IconButton> : null}
      </Box>
      {!about ? (
        <Typography id="h5-proto-el-none" variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>{t('Tap an element on the screen to select it. Tap it again to type in it.')}</Typography>
      ) : (
        <Box key={`${edit.eid}:${about.tag}`} sx={{ flex: '1 1 auto', overflowY: 'auto', minHeight: 0, px: 2, pb: 'max(16px, env(safe-area-inset-bottom))', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {sheet ? null : <ElementActions edit={edit} />}
          <Box sx={{ pt: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {about.text !== null ? <TextContent edit={edit} /> : null}
            <StyleField edit={edit} property="color" label="Text color" computed={computed.color} color />
            <StyleField edit={edit} property="background-color" label="Background" computed={computed.backgroundColor} color />
            <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
              <StyleField edit={edit} property="font-size" label="Font size" computed={computed.fontSize} />
              <TextField id="h5-proto-style-font-weight" select size="small" label={t('Font weight')} value={about.style['font-weight'] || ''} onChange={event => edit.operate({ op: 'style', property: 'font-weight', value: event.target.value })} slotProps={{ inputLabel: { shrink: true } }}>
                <option value="">{computed.fontWeight ? tf('Default ({1})', computed.fontWeight) : t('Default')}</option>
                {[...new Set([...WEIGHTS, about.style['font-weight']].filter(Boolean))].map(weight => <option key={weight} value={weight}>{weight}</option>)}
              </TextField>
              <StyleField edit={edit} property="padding" label="Padding" computed={computed.padding} />
              <StyleField edit={edit} property="margin" label="Margin" computed={computed.margin} />
              <StyleField edit={edit} property="width" label="Width" computed={computed.width} />
              <StyleField edit={edit} property="height" label="Height" computed={computed.height} />
              <StyleField edit={edit} property="border-radius" label="Corner radius" computed={computed.borderRadius} />
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>{t('Alignment')}</Typography>
              <ToggleButtonGroup id="h5-proto-align" exclusive fullWidth size="small" value={align} aria-label={t('Alignment')} onChange={(event, value) => edit.operate({ op: 'style', property: 'text-align', value: value || '' })}>
                {ALIGNS.map(([value, label]) => <ToggleButton key={value} value={value} sx={{ textTransform: 'none', [TOUCH]: { minHeight: 44 } }}>{t(label)}</ToggleButton>)}
              </ToggleButtonGroup>
            </Box>
          </Box>
        </Box>
      )}
    </Box>
  );
}
