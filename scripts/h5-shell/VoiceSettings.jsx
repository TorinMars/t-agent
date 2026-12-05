import { useState, useSyncExternalStore } from 'react';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import TextField from './TextField.jsx';
import { api, confirmAsk, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, Section, SharedFrom, SwitchRow, failure, removedText, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { CoreLock, useSettingsTab } from './DeviceTarget.jsx';
import { KeyFrom } from './KeyFrom.jsx';

// "Voice input" (`#h5-sec-voice`), the second card of the Translation group of the Shared tab: the service, language and hot words of voice input, and the switch
// that turns it on in this browser. Says when a linked service provides it (SharedFrom).
// Voice input on or off for this device (voice-input.js owns it; localStorage, like keeping the microphone ready), at once and without Save.
export const useVoiceEnabled = Voice => useSyncExternalStore(listener => (Voice ? Voice.onEnabled(listener) : () => {}), () => !Voice || Voice.enabled);

// The switch row at the top of the voice input card. The fields under it stay usable and can still be saved while it is off, like the fields under
// "Use for image and file upload".
function VoiceSwitch() {
  const Voice = window.VoiceInput;
  const enabled = useVoiceEnabled(Voice);
  if (!Voice) return null;
  return (
    <>
      {/* The switch is kept in this browser (voice-input.js), not on the server: it is this device's own even when the rest is shared. */}
      <SwitchRow
        inputId="h5-vi-enabled" label={t('Enable voice input')} checked={enabled} onChange={on => Voice.setEnabled(on)}
        secondary={t('Applies at once on this device, without Save. When off, the microphone buttons are hidden and the microphone is not used.')}
        aside={<ScopeLabel scope="device" subject="Voice input on or off" follow={false} />}
      />
      <Divider sx={{ mx: -2 }} />
    </>
  );
}

export function VoiceSection({ opened }) {
  const [config, setConfig] = useState({ regions: {}, languages: {}, keySource: 'none', keyFrom: null, hasKey: false, shared: null });
  const [form, setForm] = useState({ region: '', language: '', model: '', noise: '', hotwords: '', vocab: '', url: '' });
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const [synced, track] = useSyncAfterSave('voice');
  const { shared: syncs } = useSettingsTab();
  const guard = useUnsavedGuard(form, { title: 'Voice input', group: 'translation' });
  const set = key => event => { setForm(current => ({ ...current, [key]: event.target.value })); clearSaved(); };
  const load = async () => {
    try {
      const data = await api('GET', '/api/speech/config');
      setConfig({ regions: data.regions || {}, languages: data.languages || {}, keySource: data.keySource, keyFrom: data.key_from || null, hasKey: data.has_key !== undefined ? data.has_key === true : data.keySource !== 'none', shared: data.shared_from || null });
      const loaded = { region: data.region || '', language: data.language || '', model: data.model || '', noise: data.noiseThreshold === null || data.noiseThreshold === undefined ? '' : String(data.noiseThreshold), hotwords: data.hotwords || '', vocab: data.vocabularyId || '', url: data.endpoint || '' };
      guard.loaded(loaded);
      setForm(loaded);
      say('');
    } catch (error) { say(failure(error), true); }
  };
  const save = async remove => {
    if (remove && !await confirmAsk({ title: t('Delete the voice settings?'), body: [removedText('The key and the region', syncs)], confirmLabel: t('Delete'), destructive: true })) return;
    setBusy(true);
    try {
      if (remove) await api('DELETE', '/api/speech/config');
      else await api('PUT', '/api/speech/config', { region: form.region, language: form.language, model: form.model.trim(), endpoint: form.url.trim(), noiseThreshold: form.noise.trim(), hotwords: form.hotwords, vocabularyId: form.vocab.trim() });
      await load();
      say(remove ? 'Voice input settings deleted' : 'Voice input settings saved');
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  useOnOpen(opened, () => (guard.unsaved() ? undefined : load()));
  const labelOf = item => (typeof item === 'string' ? item : item.label);
  const region = config.regions[form.region];
  // The key is the Bailian key of Alibaba Cloud, typed once in Alibaba Cloud > Bailian. An old answer has only keySource ('saved' = a key of this row).
  const keyText = config.keySource === 'environment' && !config.keyFrom ? 'Using DASHSCOPE_API_KEY from the server. Add a key in Alibaba Cloud › Bailian to use that one instead.'
    : config.hasKey ? 'Key from Alibaba Cloud › Bailian' : 'No key yet. Add it in Alibaba Cloud › Bailian.';
  return (
    <Section id="voice" title="Voice input" aside={<ScopeLabel id="voice" scope="shared" />}>
      <SharedFrom id="h5-vi-shared" from={config.shared} />
      <VoiceSwitch />
      {/* The switch above is this browser's own and stays usable; the rest is core configuration (locked while shared settings cannot be changed). */}
      <CoreLock part="voice">
        <KeyFrom id="h5-vi-key" text={keyText} target="bailian" />
        <TextField id="h5-vi-region" select label={t('Region')} size="small" fullWidth value={form.region} onChange={set('region')} slotProps={{ select: { native: true } }}>
          {Object.entries(config.regions).map(([key, item]) => <option key={key} value={key}>{labelOf(item)}</option>)}
        </TextField>
        <TextField id="h5-vi-language" select label={t('Language')} size="small" fullWidth value={form.language} onChange={set('language')} slotProps={{ select: { native: true } }}>
          {Object.entries(config.languages).map(([key, item]) => <option key={key} value={key}>{labelOf(item)}</option>)}
        </TextField>
        <Field id="h5-vi-model" label="Model" value={form.model} onChange={set('model')} />
        <Field
          id="h5-vi-noise" label="Noise filter (-1 to 1, optional)" type="number" value={form.noise} onChange={set('noise')} placeholder={t('Service default')} htmlInput={{ inputMode: 'decimal', min: -1, max: 1, step: 0.1 }}
          helperText={t('Closer to 1 filters more noise (try 0.2 to 0.5 in a noisy room) but can cut quiet speech. It cannot tell your voice from other voices nearby.')}
        />
        <Field id="h5-vi-hotwords" label="Hot words (optional)" multiline minRows={3} value={form.hotwords} onChange={set('hotwords')} placeholder={t('One per line: names, product and code terms')} htmlInput={{ maxLength: 400 }} />
        <Field id="h5-vi-vocab" label="Hot word list ID (optional)" value={form.vocab} onChange={set('vocab')} placeholder={t('A list made in advance on Alibaba Cloud')} />
        <Field id="h5-vi-url" label="Endpoint (optional)" value={form.url} onChange={set('url')} />
        {/* While a linked service provides voice input, the address it uses is not known here. */}
        {config.shared ? null : <Hint id="h5-vi-effective">{`${t('Address in use:')} ${form.url.trim() || (region && region.endpoint) || ''}`}</Hint>}
        <Hint>{t('The browser gets a one-minute token and sends the audio straight to Alibaba Cloud Model Studio. A key works only in its region, so choose the region it was created in. Leave the endpoint empty to use the region’s address.')}</Hint>
        <Actions>
          <Button id="h5-vi-clear" color="error" disabled={busy} onClick={() => void save(true)}>{t('Delete all settings')}</Button>
          <Button id="h5-vi-save" variant="contained" disabled={busy || !guard.unsaved()} onClick={() => void save(false)}>{t('Save')}</Button>
        </Actions>
        <Feedback id="h5-vi-feedback" feedback={feedback} />
        <SyncNote id="h5-vi-sync" note={synced} />
      </CoreLock>
    </Section>
  );
}
