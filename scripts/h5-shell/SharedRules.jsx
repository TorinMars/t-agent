import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import TextField from './TextField.jsx';
import { api, confirmAsk, t } from './common.jsx';
import { discardQuestion } from './unsaved-cards.mjs';
import { Feedback, Hint, failure, useFeedback } from './Form.jsx';
import { ButtonRow, RowAnchor, RowNotes } from './SettingRows.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { screenDialog } from './screen-dialog.mjs';

// "Shared rules" (`#h5-sec-shared-rules`), a shared part of the Settings group "Claude": one text of Claude rules for every linked device (GET and PUT
// /api/shared-rules, settings sync group shared-rules, a core setting, so the page's `api` sends both to the main engine when one is marked). Every
// engine writes the text to its own shared rules file, which its CLAUDE.md imports. See "Shared rules" in docs/design/shared-rules.md.
const URL = '/api/shared-rules';
const ERRORS = {
  SHARED_RULES_TOO_LARGE: 'The text is over 256 KiB',
  SHARED_RULES_INVALID: 'The text cannot be saved',
  SHARED_RULES_CHANGED: 'The shared rules were changed meanwhile',
  SHARED_RULES_FILE_UNSAFE: 'A file is a link that points nowhere; fix it first',
};
const errorText = error => (ERRORS[error.message] ? t(ERRORS[error.message]) : failure(error));
const mono = { typography: 'body2', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', overflowWrap: 'anywhere' };
const lineCount = text => (text ? text.replace(/\n$/, '').split('\n').length : 0);

// The editor: full screen on a phone, a large dialog on a wide screen. Saves with the revision the text was read at; when the shared text changed
// meanwhile (409) the person chooses to load the latest text or to overwrite it. Ctrl+S / Cmd+S saves.
function SharedRulesDialog({ open, configured, wide, onClose, onSaved }) {
  const [loaded, setLoaded] = useState(null); // the last text read or saved: { content, content_revision }
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(null); // the current { content, content_revision } after a 409
  const [feedback, say] = useFeedback();
  const dirty = Boolean(loaded) && text !== loaded.content;

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setLoaded(null); setText(''); setConflict(null); say('');
    setBusy(true);
    api('GET', URL)
      .then(data => { if (live) { setLoaded(data); setText(data.content); } })
      .catch(error => { if (live) say(errorText(error), true); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [open]);

  const save = async base => {
    if (busy || !loaded) return;
    setBusy(true);
    const content = text;
    try {
      const answer = await api('PUT', URL, { content, base_revision: base || loaded.content_revision });
      setLoaded({ content: answer.content, content_revision: answer.content_revision });
      setConflict(null);
      say('Saved. Every linked device gets it within a few seconds. Running Claude sessions read it after a restart.');
      if (onSaved) onSaved(answer);
    } catch (error) {
      if (error.message === 'SHARED_RULES_CHANGED' && error.data && error.data.current) { setConflict(error.data.current); say(''); }
      else say(`${t('Not saved')}: ${errorText(error)}`, true);
    } finally { setBusy(false); }
  };
  const loadLatest = () => {
    setLoaded({ content: conflict.content, content_revision: conflict.content_revision });
    setText(conflict.content);
    setConflict(null);
    say('The latest version is loaded');
  };
  // The same question as the settings cards ask (unsaved-cards.mjs): the one confirm dialog.
  const requestClose = () => {
    if (busy) return;
    if (!dirty) { onClose(); return; }
    void confirmAsk(discardQuestion(['Shared rules'], t)).then(ok => { if (ok) onClose(); });
  };
  const onKeyDown = event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === 's' || event.key === 'S')) {
      event.preventDefault();
      if (dirty && !conflict) void save();
    }
  };

  return (
    <Dialog id="h5-shared-rules-editor" open={open} onClose={requestClose} onKeyDown={onKeyDown} {...screenDialog(!wide)} fullWidth maxWidth="md" aria-labelledby="h5-shared-rules-editor-title">
      <DialogTitle id="h5-shared-rules-editor-title" sx={{ pb: 0.5 }}>{t('Edit shared rules')}</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        <Hint id="h5-shared-rules-help">{t('Claude rules for every linked device. Each device writes them to its shared rules file, which its CLAUDE.md imports. The rest of CLAUDE.md stays each device\'s own.')}</Hint>
        {loaded && !configured ? <Hint id="h5-shared-rules-editor-new">{t('Not shared yet. The editor starts from this device\'s shared rules file; saving shares the text with every linked device.')}</Hint> : null}
        {loaded ? <Hint id="h5-shared-rules-editor-target">{t('Saved for every linked device')}</Hint> : null}
        {loaded ? (
          <TextField
            id="h5-shared-rules-editor-text" fullWidth multiline minRows={wide ? 20 : 14} value={text} onChange={event => setText(event.target.value)}
            sx={{ '& textarea': { ...mono, lineHeight: 1.5 } }}
            slotProps={{ htmlInput: { 'aria-label': t('Shared rules'), spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off', autoComplete: 'off' } }}
          />
        ) : (busy ? <Hint>{t('Loading')}</Hint> : null)}
        {conflict ? (
          <Paper id="h5-shared-rules-conflict" variant="outlined" sx={{ p: 1.25, display: 'flex', flexDirection: 'column', gap: 1, borderColor: 'warning.main' }}>
            <Typography variant="body2" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>{t('The shared rules were changed on another device while you edited them.')}</Typography>
            <Hint>{t('Load the latest replaces your text. Overwrite saves your text over the other change.')}</Hint>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              <Button id="h5-shared-rules-load-latest" disabled={busy} onClick={loadLatest}>{t('Load the latest')}</Button>
              <Button id="h5-shared-rules-overwrite" color="error" disabled={busy} onClick={() => void save(conflict.content_revision)}>{t('Overwrite')}</Button>
            </Box>
          </Paper>
        ) : null}
        <Feedback id="h5-shared-rules-editor-feedback" feedback={feedback} />
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button id="h5-shared-rules-editor-cancel" disabled={busy} onClick={requestClose}>{t(dirty ? 'Cancel' : 'Close')}</Button>
        <Button id="h5-shared-rules-editor-save" variant="contained" disabled={busy || !dirty || Boolean(conflict)} onClick={() => void save()}>{t('Save')}</Button>
      </DialogActions>
    </Dialog>
  );
}

// The hint under the surface of "Rules and skills on every device".
export function SharedRulesHint() {
  return <Hint>{t('Running Claude sessions read the new rules when they start again.')}</Hint>;
}

// The row: how long the shared text is, and the editor. `opened` goes up each time the group opens: the text is read again then.
export function SharedRulesSection({ state, opened }) {
  const [data, setData] = useState(null);
  const [supported, setSupported] = useState(true);
  const [editing, setEditing] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('shared-rules');
  const load = async () => {
    try { setData(await api('GET', URL)); setSupported(true); say(''); }
    catch (error) { if (error.status === 404) setSupported(false); else say(errorText(error), true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  if (!supported) return <span id="h5-shared-rules" hidden />; // an older engine: no shared rules
  const lines = data ? lineCount(data.content) : 0;
  const count = data && data.configured
    ? (lines === 1 ? t('1 line') : lines ? t('{1} lines').replace('{1}', String(lines)) : t('Empty'))
    : t('Not shared yet');
  return (
    <RowAnchor sec="shared-rules">
      <ButtonRow
        title={t('Shared rules')} titleId="h5-sec-shared-rules-title" side={<ScopeLabel id="shared-rules" scope="shared" />}
        desc={data ? <><span id="h5-shared-rules-state">{count}</span>{' · '}{t(data.configured ? 'For every linked device' : 'Saving shares it with every linked device')}</> : null}
        buttonId="h5-shared-rules-edit" buttonLabel={t('Edit shared rules')} disabled={!data} onClick={() => { clearSync(); setEditing(true); }}
      />
      <RowNotes>
        {data && data.last && data.last.action === 'failed' ? (
          <Typography id="h5-shared-rules-error" variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{`${t('The shared rules could not be written on this device')}: ${ERRORS[data.last.code] ? t(ERRORS[data.last.code]) : data.last.message || data.last.code}`}</Typography>
        ) : null}
        <Feedback id="h5-shared-rules-feedback" feedback={feedback} />
        <SyncNote id="h5-shared-rules-sync" note={synced} />
      </RowNotes>
      <SharedRulesDialog open={editing} configured={Boolean(data && data.configured)} wide={Boolean(state && state.wide)} onClose={() => setEditing(false)} onSaved={answer => { setData(answer); void track(); }} />
    </RowAnchor>
  );
}
