import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, Section, failure, useFeedback, useUnsavedGuard } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { useSettingsTab } from './DeviceTarget.jsx';
import { cardState, emptyDraft, saveBody } from './claude-backend.mjs';

// "Claude backends" in Settings, Shared ("Claude backends" in docs/design/claude-backends.md): where a Claude session sends its requests. Anthropic is today's
// login and has nothing to set; DeepSeek has an own key (optional: the key of the Chinese-to-English input is used when there is none), and the two models
// (their defaults, which the server names, show as the placeholders). One shared setting: the settings sync copies it to every linked engine, so this card
// reads and saves this machine's copy through /api/claude-backends/settings. The key is a secret: it goes to the server once and is never in an answer, so
// the field is never filled back (the dots of a saved key are a placeholder text, not the key). Save is off until something changes; Clear key is off
// without an own key and in the error colour when on. An older server without the route says so (nothing is hidden).
const SETTINGS = '/api/claude-backends/settings';
// The labels stay raised, so a placeholder (the dots of a saved key, a default model) is always readable.
const RAISED = { htmlInput: { autoCapitalize: 'off', spellCheck: false }, inputLabel: { shrink: true } };
const DOTS = '•'.repeat(16);

export function ClaudeBackendsSection({ opened }) {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState({ key: '', model: '', small: '' });
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const [synced, track] = useSyncAfterSave('claude-backends');
  const { shared: syncs } = useSettingsTab();
  const guard = useUnsavedGuard(draft, { title: 'Claude backends', group: 'tasks-files' });
  const apply = data => {
    const next = data && data.deepseek ? data.deepseek : null;
    const base = emptyDraft(next);
    setSaved(next);
    setDraft(base);
    guard.loaded(base);
  };
  const load = async () => {
    try { apply(await api('GET', SETTINGS)); setSupported(true); say(''); }
    catch (error) {
      if (error.status === 404 || error.status === 501) { setSupported(false); say(''); return; }
      say(failure(error), true);
    }
  };
  useEffect(() => { if (opened && !guard.unsaved()) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const state = cardState(saved, draft);
  const edit = key => event => { setDraft(current => ({ ...current, [key]: event.target.value })); clearSaved(); };
  const run = async (body, done) => {
    setBusy(true);
    try { apply(await api('PUT', SETTINGS, body)); say(done); void track(); }
    catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const clearKey = async () => {
    const ok = await confirmAsk({
      title: t('Clear the DeepSeek key?'),
      body: [t(syncs ? 'The saved key is removed from every linked device. The key of the Chinese-to-English input, if there is one, is used instead.' : 'The saved key is removed. The key of the Chinese-to-English input, if there is one, is used instead.')],
      confirmLabel: t('Clear key'), destructive: true,
    });
    if (ok) await run({ backend: 'deepseek', clear: true }, 'Key cleared');
  };
  const line = {
    own: { icon: 'attentionDone', color: 'success.light', text: 'Own key saved. It is used before the translator key.' },
    translator: { icon: 'infoCircle', color: 'info.light', text: 'Using the key from Chinese-to-English input.' },
    none: { icon: 'infoCircle', color: 'warning.light', text: 'No key yet. Save one here, or save one for the Chinese-to-English input.' },
  }[state.line];
  const placeholders = saved ? { model: saved.default_model, small: saved.default_small_model } : { model: '', small: '' };
  return (
    <Section id="claude-backends" title="Claude backends" aside={<ScopeLabel id="claude-backends" scope="shared" />}>
      <Hint>{t('Where a Claude session sends its requests. Choose it in New session.')}</Hint>
      <Box className="h5-backend-anthropic" sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, px: 1.5, py: 1, borderRadius: 1, bgcolor: 'action.hover' }}>
        <Typography variant="subtitle2" component="span">{t('Anthropic')}</Typography>
        <Typography variant="caption" component="span" color="text.secondary">{t('Today’s login, unchanged')}</Typography>
      </Box>
      <Box id="h5-backend-deepseek" sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
          <Typography variant="subtitle2" component="h4" translate="no">DeepSeek</Typography>
          <Typography variant="caption" component="span" color="text.secondary">{t('Shared by all your engines')}</Typography>
        </Box>
        {!supported ? (
          <Hint id="h5-backend-older" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name="infoCircle" size={16} /></Box>
            <span>{t('This engine runs an older version that cannot keep this setting. Update it first.')}</span>
          </Hint>
        ) : (
          <>
            <Typography id="h5-backend-key-line" className="h5-backend-line" data-source={state.line} variant="body2" component="p" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, color: line.color }}>
              <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name={line.icon} size={16} /></Box>
              <span>{t(line.text)}</span>
            </Typography>
            <Field
              id="h5-backend-key" label={state.own ? 'Own DeepSeek key' : 'Own DeepSeek key (optional)'} type="password" autoComplete="new-password" value={draft.key} onChange={edit('key')}
              placeholder={state.own ? DOTS : t('Paste a key to use another one')} disabled={busy || !saved} slotProps={RAISED}
              helperText={state.own ? t('Type a new key to replace it. The saved one is never shown.') : t('Stored encrypted on the server. Never shown again after saving.')}
            />
            <Field id="h5-backend-model" label="Model" value={draft.model} onChange={edit('model')} placeholder={placeholders.model} disabled={busy || !saved} slotProps={RAISED} />
            <Field id="h5-backend-small" label="Fast model" value={draft.small} onChange={edit('small')} placeholder={placeholders.small} disabled={busy || !saved} slotProps={RAISED} helperText={t('Defaults are used while a field is empty. Fast model handles background work.')} />
            <Hint id="h5-backend-images">{t('A session starts on DeepSeek Flash. Inside it, /model opus switches to DeepSeek Pro (deepseek-v4-pro, billed at the Pro price) and /model sonnet goes back to Flash. Pro does not process images: it replaces them with text. To start on Pro, set Model to deepseek-v4-pro[1m].')}</Hint>
          </>
        )}
      </Box>
      <Actions>
        <Button id="h5-backend-clear" color={state.canClear ? 'error' : undefined} disabled={busy || !supported || !state.canClear} onClick={() => void clearKey()}>{t('Clear key')}</Button>
        <Button id="h5-backend-save" variant="contained" disabled={busy || !supported || !saved || !state.changed} onClick={() => void run(saveBody(draft), 'Saved')}>{t('Save')}</Button>
      </Actions>
      <Feedback id="h5-backend-feedback" feedback={feedback} />
      <SyncNote id="h5-backend-sync" note={synced} />
    </Section>
  );
}
