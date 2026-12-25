import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import TextField from './TextField.jsx';
import { api, t } from './common.jsx';
import { Feedback, Hint, failure, useFeedback } from './Form.jsx';
import { FormColumn, RowAnchor, RowState, SettingRow } from './SettingRows.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { SharedLock } from './DeviceTarget.jsx';
import { voiceRowState, voiceSummary } from './keys-rows.mjs';
import { emitVoiceStatus, onVoiceStatus } from './bailian-status.mjs';
import { REGIONS, fetchVoiceStatus, saveBailianKey, voiceState } from './learn-voice.mjs';

// The Bailian key of the Learn voice ("Bailian voice" in docs/design/learn-english-voice.md), in two places: the row "Bailian" of Settings → Keys and storage
// (`BailianSection`, the Shared tab) and the voice settings of the Learn page (Learn.jsx), which draw the same `BailianKey`. The key and the workspace are
// core settings (learn-voice.mjs: `coreFetch`); the region is the learning setting `voice_region`, shared like the rest of Audio.
const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));
const VOICE_FAILURE = 'The Bailian voice is not available right now';
const REGION_NAMES = { beijing: 'Beijing', singapore: 'Singapore' };

// The Bailian key: a workspace id and a write-only key with Save, or "Key saved" with Remove once the server has one (a key without a workspace id asks for it).
// `onDirty(on)`: told whether a field holds something that is not saved (the Settings row says so while it is closed).
export function BailianKey({ state, busy, onSaved, onDirty }) {
  const [workspace, setWorkspace] = useState('');
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = Boolean(workspace.trim() || key.trim());
  useEffect(() => { if (onDirty) onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => { if (onDirty) onDirty(false); }, [onDirty]);
  const send = async body => {
    setSaving(true);
    setError('');
    try {
      const next = await saveBailianKey(body);
      setKey('');
      if (body) setWorkspace('');
      onSaved(next);
    } catch (failure) {
      setError(failure && failure.message ? failure.message : 'The Bailian voice is not available right now');
    } finally {
      setSaving(false);
    }
  };
  // A key that was typed for the voice input first has no workspace id yet ("One key per provider" in docs/design/settings-sync.md): the Learn voice asks for it.
  if (state.hasKey && !state.workspace) {
    return (
      <Box id="h5-learn-voice-key-part" data-saved="partial" component="form" autoComplete="off"
        onSubmit={event => { event.preventDefault(); if (workspace.trim() && !saving) void send({ workspace }); }}
        sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Typography id="h5-learn-voice-key-saved" variant="body2">{t('Key saved. Enter the workspace ID to use the Bailian voice.')}</Typography>
        <TextField id="h5-learn-voice-workspace" size="small" label={t('Workspace ID')} value={workspace} disabled={busy || saving}
          onChange={event => setWorkspace(event.target.value)} autoComplete="off" spellCheck={false}
          helperText={t('From the API Host of your workspace in the Bailian console; you can paste the whole host.')} />
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
          <Button id="h5-learn-voice-key-remove" color="error" disabled={busy || saving} onClick={() => void send(null)} sx={{ minHeight: 44 }}>{t('Remove')}</Button>
          <Button id="h5-learn-voice-key-save" type="submit" variant="contained" disabled={busy || saving || !workspace.trim()} sx={{ minHeight: 44 }}>{saving ? t('Saving…') : t('Save')}</Button>
        </Box>
        {error ? <Typography id="h5-learn-voice-key-error" variant="body2" color="error">{t(error)}</Typography> : null}
      </Box>
    );
  }
  if (state.hasKey) {
    return (
      <Box id="h5-learn-voice-key-part" data-saved="true" sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minHeight: 44 }}>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Typography id="h5-learn-voice-key-saved" variant="body2">{t('Key saved')}</Typography>
          {state.workspace ? <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{tf('Workspace {1}', state.workspace)}</Typography> : null}
        </Box>
        <Button id="h5-learn-voice-key-remove" color="error" disabled={busy || saving} onClick={() => void send(null)} sx={{ minHeight: 44 }}>{t('Remove')}</Button>
        {error ? <Typography id="h5-learn-voice-key-error" variant="body2" color="error" sx={{ flexBasis: '100%' }}>{t(error)}</Typography> : null}
      </Box>
    );
  }
  const ready = Boolean(workspace.trim() && key.trim());
  return (
    <Box id="h5-learn-voice-key-part" data-saved="false" component="form" autoComplete="off"
      onSubmit={event => { event.preventDefault(); if (ready && !saving) void send({ api_key: key, workspace }); }}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <TextField id="h5-learn-voice-workspace" size="small" label={t('Workspace ID')} value={workspace} disabled={busy || saving}
        onChange={event => setWorkspace(event.target.value)} autoComplete="off" spellCheck={false}
        helperText={t('From the API Host of your workspace in the Bailian console; you can paste the whole host.')} />
      <TextField id="h5-learn-voice-key" size="small" type="password" label={t('Bailian API key')} value={key} disabled={busy || saving}
        onChange={event => setKey(event.target.value)} autoComplete="new-password" spellCheck={false}
        helperText={t('Kept on the server and never shown again.')} />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button id="h5-learn-voice-key-save" type="submit" variant="contained" disabled={busy || saving || !ready} sx={{ minHeight: 44 }}>{saving ? t('Saving…') : t('Save')}</Button>
      </Box>
      {error ? <Typography id="h5-learn-voice-key-error" variant="body2" color="error">{t(error)}</Typography> : null}
    </Box>
  );
}

// The row "Bailian" (`#h5-sec-bailian`), which opens its form: the region of the voice, saved when it is chosen, then the key and the workspace. The
// status is read each time the group opens and follows a save made on the Learn page (bailian-status.mjs).
export function BailianSection({ opened }) {
  const [status, setStatus] = useState(null);
  const [region, setRegion] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [feedback, say] = useFeedback();
  useEffect(() => onVoiceStatus(setStatus), []);
  useEffect(() => {
    if (!opened) return;
    let live = true;
    fetchVoiceStatus().then(next => { if (live) setStatus(next); });
    api('GET', '/api/learn/settings').then(data => { if (live) setRegion(REGIONS.includes(data && data.voice_region) ? data.voice_region : 'beijing'); }, () => { if (live) setRegion(''); });
    return () => { live = false; };
  }, [opened]);
  const chooseRegion = async value => {
    setBusy(true);
    say('');
    try { await api('PUT', '/api/learn/settings', { voice_region: value }); setRegion(value); say('Saved'); }
    catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const state = voiceState(status);
  const missing = state.reason === 'unsupported' || state.reason === 'home_older';
  const rowState = voiceRowState(state);
  const summary = voiceSummary(state, REGION_NAMES[region]);
  return (
    <RowAnchor sec="bailian">
      <SettingRow
        rowKey="bailian" title={t('Bailian')} titleId="h5-sec-bailian-title" side={<ScopeLabel scope="shared" />}
        desc={summary ? [t(summary.region), summary.workspace ? tf('workspace {1}', summary.workspace) : ''].filter(Boolean).join(' · ') : null}
        state={rowState ? <RowState tone={rowState.tone}>{t(rowState.text)}</RowState> : null} unsaved={dirty}
        more={(
          <SharedLock part="bailian">
            <FormColumn>
              <Hint id="h5-bailian-hint">{t('The voice of Learn and voice input. The key and the workspace must belong to this region.')}</Hint>
              {region ? (
                <TextField id="h5-bailian-region" select size="small" fullWidth label={t('Region')} value={region} disabled={busy} slotProps={{ select: { native: true } }} onChange={event => { if (event.target.value !== region) void chooseRegion(event.target.value); }}>
                  {Object.entries(REGION_NAMES).map(([value, name]) => <option key={value} value={value}>{t(name)}</option>)}
                </TextField>
              ) : null}
              <Feedback id="h5-bailian-feedback" feedback={feedback} />
              {!missing && state.ready !== null ? <BailianKey state={state} busy={busy} onDirty={setDirty} onSaved={next => { setStatus(next); emitVoiceStatus(next); }} /> : null}
              {missing ? <Typography id="h5-bailian-unsupported" variant="body2" color="text.secondary">{t("This engine has no Bailian voice yet. This device's voices read until it is updated.")}</Typography> : null}
              {state.reason === 'offline' ? <Typography id="h5-bailian-offline" variant="body2" color="text.secondary">{t('The Bailian voice is on a normal computer, which cannot be reached right now')}</Typography> : null}
            </FormColumn>
          </SharedLock>
        )}
      />
    </RowAnchor>
  );
}
