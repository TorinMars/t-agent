import { useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import TextField from './TextField.jsx';
import { api, confirmAsk, t, tfill } from './common.jsx';
import { Feedback, Field, Hint, SharedFrom, SwitchRow, failure, removedText, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { SharedLock, useSettingsTab } from './DeviceTarget.jsx';
import { KeyFrom } from './KeyFrom.jsx';
import { FieldGrid, FormActions, FormColumn, HowItWorks, RowState, SettingRow, SettingsPart, SwitchSettingRow } from './SettingRows.jsx';
import { recognitionRow } from './translation-rows.mjs';

// "Voice input" (`#h5-sec-voice`), the second part of the Translation group: the switch that turns it on in this browser, the row "Recognition" that opens
// the form of the engine, its fields, the language and the hot words, and the row "Microphone" with this device's readiness switches and start delays.
// Says when a linked service provides it (SharedFrom).
// Voice input on or off for this device (voice-input.js owns it; localStorage, like keeping the microphone ready), at once and without Save.
export const useVoiceEnabled = Voice => useSyncExternalStore(listener => (Voice ? Voice.onEnabled(listener) : () => {}), () => !Voice || Voice.enabled);

// The switch row at the top of the part. The form of "Recognition" stays usable and can still be saved while it is off, like the fields under
// "Use for image and file upload".
function VoiceSwitch() {
  const Voice = window.VoiceInput;
  const enabled = useVoiceEnabled(Voice);
  if (!Voice) return null;
  return (
    // The switch is kept in this browser (voice-input.js), not on the server: it is this device's own even when the rest is shared.
    <SwitchSettingRow
      inputId="h5-vi-enabled" title={t('Enable voice input')} checked={enabled} save={on => { Voice.setEnabled(on); }}
      desc={t('When off, the microphone buttons are hidden and the microphone is not used.')}
      side={<ScopeLabel scope="device" follow={false} />}
    />
  );
}

// Keeping the microphone ready (voice-input.js): for a while after a recording, or all the time. Both belong to this device and apply at once.
function ReadySwitches() {
  const Voice = window.VoiceInput;
  const stay = useSyncExternalStore(listener => (Voice ? Voice.onStayReady(listener) : () => {}), () => Boolean(Voice && Voice.stayReady));
  const keep = useSyncExternalStore(listener => (Voice ? Voice.onKeepWarm(listener) : () => {}), () => Boolean(Voice && Voice.keepWarm));
  if (!Voice || !Voice.canKeepWarm()) return null;
  return (
    <>
      <SwitchRow
        inputId="h5-vi-stay" label={t('Stay ready after speaking')} checked={stay} onChange={on => Voice.setStayReady(on)}
        secondary={t('For 20 seconds after a recording the microphone stays ready, so the next one starts at once. The browser’s microphone indicator stays on for those seconds.')}
        aside={<ScopeLabel scope="device" subject="Staying ready after speaking" follow={false} />}
      />
      <SwitchRow
        inputId="h5-vi-keep" label={t('Keep the microphone ready')} checked={keep} onChange={on => Voice.setKeepWarm(on)}
        secondary={t('Recording always starts at once, but the browser’s microphone indicator stays on all the time and other sound on this device may be affected. The microphone is let go while the page is hidden.')}
        aside={<ScopeLabel scope="device" subject="Keeping the microphone ready" follow={false} />}
      />
    </>
  );
}

const KIND_TEXT = { cold: 'cold start', intent: 'ready on approach', after: 'still ready', always: 'always ready' };
const END_TEXT = { done: 'Finished', timeout: 'No answer in time', fail: 'Failed', cancel: 'Cancelled', reset: 'Stopped' };
// The rest of an entry, as the tooltip of its row.
function detailText(item) {
  const has = name => item[name] !== undefined;
  return [
    has('end') && t(END_TEXT[item.end]),
    has('ms') && tfill('Recorded {1} ms', item.ms),
    has('blocks') && has('zero') && tfill('{1} audio blocks, {2} silent', item.blocks, item.zero),
    has('chars') && tfill('Text: {1} characters', item.chars),
    has('rate') && tfill('Audio {1} Hz', item.rate),
    has('trackRate') && tfill('Microphone {1} Hz', item.trackRate),
    has('muted') && t('Microphone muted'),
    has('ctx') && tfill('Audio context: {1}', item.ctx),
    has('provider') && tfill('Speech service: {1}', item.provider),
  ].filter(Boolean).join(' · ');
}
// How long the last recordings of this device took to start, how loud each was and how many results it got: one line each, newest first, in columns.
// Numbers and fixed words only (voice-input.js keeps no audio and no text).
function StartTimes() {
  const Voice = window.VoiceInput;
  const list = useSyncExternalStore(listener => (Voice ? Voice.onTimings(listener) : () => {}), () => (Voice ? Voice.timings : null));
  if (!list || !list.length) return null;
  const ms = value => (value === null ? '–' : value);
  const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const level = item => (item.peak === undefined ? '' : `${Math.round(item.peak * 100)}%`);
  const silent = item => item.blocks > 0 && item.zero === item.blocks;
  return (
    <>
      <Typography variant="subtitle2" component="h4">{t('Start delay')}</Typography>
      <Hint>{t('Milliseconds from the press until the microphone recorded, the first audio was sent and the service was ready.')}</Hint>
      <Box component="table" id="h5-vi-times" sx={TIMES}>
        <thead><tr><th>{t('Time')}</th><th>{t('Start')}</th><th>{t('mic')}</th><th>{t('sent')}</th><th>{t('ready')}</th><th>{t('Level')}</th><th>{t('Text')}</th></tr></thead>
        <tbody>
          {list.map(item => (
            <tr key={item.at} title={detailText(item) || undefined}>
              <td>{clock(item.at)}</td><td>{t(KIND_TEXT[item.kind])}</td><td>{ms(item.mic)}</td><td>{ms(item.sent)}</td><td>{ms(item.ready)}</td>
              <Box component="td" sx={silent(item) ? { color: 'error.main' } : undefined}>{level(item)}</Box><td>{item.results}</td>
            </tr>
          ))}
        </tbody>
      </Box>
    </>
  );
}
const TIMES = {
  width: '100%', maxWidth: 440, borderCollapse: 'collapse', typography: 'caption', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
  '& th, & td': { p: 0, pl: 0.75, lineHeight: '20px', textAlign: 'right' },
  '& th': { color: 'text.secondary', fontWeight: 500 },
  '& th:nth-of-type(-n+2), & td:nth-of-type(-n+2)': { textAlign: 'left' },
  '& th:first-of-type, & td:first-of-type': { pl: 0 },
};

// What this device does with its microphone, outside the lock and the form of the shared settings: a row that opens the two readiness switches and
// the start delays. Not drawn when the browser has neither.
function MicrophoneRow() {
  const Voice = window.VoiceInput;
  const list = useSyncExternalStore(listener => (Voice ? Voice.onTimings(listener) : () => {}), () => (Voice ? Voice.timings : null));
  if (!Voice || !(Voice.canKeepWarm() || (list && list.length))) return null;
  return (
    <SettingRow
      title={t('Microphone')} titleId="h5-vi-mic-title" side={<ScopeLabel scope="device" follow={false} />} moreId="h5-vi-mic-form"
      more={<FormColumn><ReadySwitches /><StartTimes /></FormColumn>}
    />
  );
}

export function VoiceSection({ opened }) {
  const [config, setConfig] = useState({ providers: {}, regions: {}, languages: {}, keySource: 'none', keyFrom: null, hasKey: false, shared: null, provider: 'bailian', effectiveTencentModel: '', effectiveTencentAppId: '' });
  const [form, setForm] = useState({ provider: 'bailian', region: '', language: '', model: '', noise: '', hotwords: '', vocab: '', url: '', tencentModel: '', tencentAppId: '' });
  const [testing, setTesting] = useState(false);
  const [stored, setStored] = useState(null); // what the row's line says, null before the answer is read
  const [testResult, setTestResult] = useState({ message: '', ok: false });
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const [synced, track] = useSyncAfterSave('voice');
  const { shared: syncs } = useSettingsTab();
  const guard = useUnsavedGuard(form, { title: 'Voice input', group: 'translation' });
  const set = key => event => { setForm(current => ({ ...current, [key]: event.target.value })); clearSaved(); setTestResult({ message: '', ok: false }); };
  const load = async () => {
    try {
      const data = await api('GET', '/api/speech/config');
      setConfig({ providers: data.providers || {}, provider: data.provider || 'bailian', effectiveTencentModel: data.effectiveTencentModel || '', effectiveTencentAppId: data.effectiveTencentAppId || '', regions: data.regions || {}, languages: data.languages || {}, keySource: data.keySource, keyFrom: data.key_from || null, hasKey: data.has_key !== undefined ? data.has_key === true : data.keySource !== 'none', shared: data.shared_from || null });
      const loaded = { provider: data.provider || 'bailian', tencentModel: data.tencentModel || '', tencentAppId: data.tencentAppId || '', region: data.region || '', language: data.language || '', model: data.model || '', noise: data.noiseThreshold === null || data.noiseThreshold === undefined ? '' : String(data.noiseThreshold), hotwords: data.hotwords || '', vocab: data.vocabularyId || '', url: data.endpoint || '' };
      guard.loaded(loaded);
      setForm(loaded);
      const labelled = (list, key) => { const item = list && list[key]; return item ? labelOf(item) : key; };
      const engine = data.provider === undefined ? 'bailian' : data.provider; // an older server answers no engine: Bailian
      const tencent = engine === 'tencent';
      setStored({
        engine: engine ? (data.providers && data.providers[engine]) || (tencent ? 'Tencent Cloud' : 'Alibaba Cloud Bailian') : '',
        hasKey: data.has_key !== undefined ? data.has_key === true : data.keySource !== 'none', shared: data.shared_from || null,
        region: tencent || !loaded.region ? '' : labelled(data.regions, loaded.region), language: loaded.language ? labelled(data.languages, loaded.language) : '',
        model: tencent ? loaded.tencentModel || data.effectiveTencentModel || '' : loaded.model,
      });
      say('');
    } catch (error) { say(failure(error), true); }
  };
  const save = async remove => {
    if (remove && !await confirmAsk({ title: t('Delete the voice settings?'), body: [removedText('The key and the region', syncs)], confirmLabel: t('Delete'), destructive: true })) return;
    setBusy(true);
    try {
      if (remove) await api('DELETE', '/api/speech/config');
      else {
        // Only the chosen engine's fields are sent; the other engine's stay as saved.
        const own = form.provider === 'tencent'
          ? { tencentModel: form.tencentModel.trim(), tencentAppId: form.tencentAppId.trim() }
          : { region: form.region, model: form.model.trim(), endpoint: form.url.trim() };
        await api('PUT', '/api/speech/config', { provider: form.provider, ...own, language: form.language, noiseThreshold: form.noise.trim(), hotwords: form.hotwords, vocabularyId: form.vocab.trim() });
      }
      setTestResult({ message: '', ok: false });
      await load();
      say(remove ? 'Voice input settings deleted' : 'Voice input settings saved');
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  // "Test": the server tries the saved settings, so the button waits while there are unsaved edits.
  const runTest = async () => {
    setTesting(true);
    setTestResult({ message: '', ok: false });
    try {
      await api('POST', '/api/speech/test', {});
      setTestResult({ message: t('Works'), ok: true });
    } catch (error) { setTestResult({ message: failure(error), ok: false }); }
    finally { setTesting(false); }
  };
  useOnOpen(opened, () => (guard.unsaved() ? undefined : load()));
  const labelOf = item => (typeof item === 'string' ? item : item.label);
  const region = config.regions[form.region];
  // The key is the Bailian key of Alibaba Cloud, typed once in Alibaba Cloud > Bailian. An old answer has only keySource ('saved' = a key of this row).
  const onTencent = form.provider === 'tencent';
  // Until an engine change is saved, the answer's key state is the other engine's: nothing is claimed about it.
  const sameEngine = config.provider === form.provider;
  const tencentKey = !sameEngine ? 'Uses the Tencent Cloud key of Keys and storage' : config.hasKey ? 'Uses the Tencent Cloud key of Keys and storage' : 'No Tencent Cloud key yet. Add it in Keys and storage.';
  const bailianKey = !sameEngine ? 'Uses the Bailian key of Alibaba Cloud › Bailian' : config.keySource === 'environment' && !config.keyFrom ? 'Using DASHSCOPE_API_KEY from the server. Add a key in Alibaba Cloud › Bailian to use that one instead.'
    : config.hasKey ? 'Key from Alibaba Cloud › Bailian' : 'No key yet. Add it in Alibaba Cloud › Bailian.';
  const row = recognitionRow(stored);
  const words = item => (item.args ? tfill(item.text, ...item.args) : t(item.text));
  const body = (
    <SharedLock part="voice">
      <FormColumn>
        <SharedFrom id="h5-vi-shared" from={config.shared} />
        <TextField id="h5-vi-provider" select label={t('Recognition engine')} size="small" fullWidth value={form.provider} onChange={set('provider')} slotProps={{ select: { native: true } }}>
          {Object.entries(config.providers).map(([key, item]) => <option key={key} value={key}>{t(item)}</option>)}
        </TextField>
        <KeyFrom id="h5-vi-key" text={onTencent ? tencentKey : bailianKey} target={onTencent ? 'cos' : 'bailian'} />
        <FieldGrid>
          {onTencent ? null : (
            <TextField id="h5-vi-region" select label={t('Region')} size="small" fullWidth value={form.region} onChange={set('region')} slotProps={{ select: { native: true } }}>
              {Object.entries(config.regions).map(([key, item]) => <option key={key} value={key}>{labelOf(item)}</option>)}
            </TextField>
          )}
          <TextField id="h5-vi-language" select label={t('Language')} size="small" fullWidth value={form.language} onChange={set('language')} slotProps={{ select: { native: true } }}>
            {Object.entries(config.languages).map(([key, item]) => <option key={key} value={key}>{labelOf(item)}</option>)}
          </TextField>
          {onTencent ? <Field id="h5-vi-tencent-model" label="Model" value={form.tencentModel} onChange={set('tencentModel')} placeholder={config.effectiveTencentModel} helperText={t('Empty: follows the language (16k_zh_en for Chinese with English words).')} /> : null}
          {onTencent ? <Field id="h5-vi-tencent-appid" label="App ID" value={form.tencentAppId} onChange={set('tencentAppId')} placeholder={config.effectiveTencentAppId} helperText={t('Empty: the number at the end of the COS bucket name.')} htmlInput={{ inputMode: 'numeric' }} /> : null}
          {onTencent ? null : <Field id="h5-vi-model" label="Model" value={form.model} onChange={set('model')} />}
          <Field
            id="h5-vi-noise" label="Noise filter (-1 to 1, optional)" type="number" value={form.noise} onChange={set('noise')} placeholder={t('Service default')} htmlInput={{ inputMode: 'decimal', min: -1, max: 1, step: 0.1 }}
            helperText={t('Closer to 1 filters more noise (try 0.2 to 0.5 in a noisy room) but can cut quiet speech. It cannot tell your voice from other voices nearby.')}
          />
          <Field id="h5-vi-hotwords" className="h5-field-wide" label="Hot words (optional)" multiline minRows={3} value={form.hotwords} onChange={set('hotwords')} placeholder={t('One per line: names, product and code terms')} htmlInput={{ maxLength: 400 }} />
          <Field id="h5-vi-vocab" label="Hot word list ID (optional)" value={form.vocab} onChange={set('vocab')} placeholder={t(onTencent ? 'A list made in advance on Tencent Cloud' : 'A list made in advance on Alibaba Cloud')} />
          {onTencent ? null : <Field id="h5-vi-url" label="Endpoint (optional)" value={form.url} onChange={set('url')} />}
        </FieldGrid>
        {/* While a linked service provides voice input, the address it uses is not known here. */}
        {onTencent || config.shared ? null : <Hint id="h5-vi-effective">{`${t('Address in use:')} ${form.url.trim() || (region && region.endpoint) || ''}`}</Hint>}
        <HowItWorks>
          <span id="h5-vi-hint">{t(onTencent ? 'The browser gets a signed address valid for one minute and sends the audio straight to Tencent Cloud speech recognition. Hot words with spaces are not used.' : 'The browser gets a one-minute token and sends the audio straight to Alibaba Cloud Model Studio. A key works only in its region, so choose the region it was created in. Leave the endpoint empty to use the region’s address.')}</span>
        </HowItWorks>
        <FormActions start={<Button id="h5-vi-clear" color="error" disabled={busy} onClick={() => void save(true)}>{t('Delete all settings')}</Button>}>
          <Button id="h5-vi-test" disabled={busy || testing || guard.unsaved()} onClick={() => void runTest()}>{t(testing ? 'Testing…' : 'Test')}</Button>
          <Button id="h5-vi-save" variant="contained" disabled={busy || !guard.unsaved()} onClick={() => void save(false)}>{t('Save')}</Button>
        </FormActions>
        {testResult.message ? <Typography id="h5-vi-test-result" role="status" variant="body2" color={testResult.ok ? 'success.main' : 'error.main'} sx={{ overflowWrap: 'anywhere' }}>{testResult.message}</Typography> : <span id="h5-vi-test-result" hidden />}
        <Feedback id="h5-vi-feedback" feedback={feedback} />
        <SyncNote id="h5-vi-sync" note={synced} />
      </FormColumn>
    </SharedLock>
  );
  return (
    <SettingsPart sec="voice" title="Voice input">
      <VoiceSwitch />
      {/* The switch above and the microphone row below are this browser's own and stay usable; the form is core configuration (locked while shared settings cannot be changed). */}
      <SettingRow
        rowKey="voice" title={t('Recognition')} titleId="h5-vi-row-title" side={<ScopeLabel id="voice" scope="shared" />}
        desc={row.desc ? words(row.desc) : null} state={row.state ? <RowState tone={row.state.tone}>{words(row.state)}</RowState> : null}
        unsaved={guard.unsaved()} more={body} moreId="h5-vi-form"
      />
      <MicrophoneRow />
    </SettingsPart>
  );
}
