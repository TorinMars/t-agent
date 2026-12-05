import { useState } from 'react';
import Button from '@mui/material/Button';
import TextField from './TextField.jsx';
import { api, confirmAsk, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, Section, SharedFrom, failure, removedText, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { useSettingsTab } from './DeviceTarget.jsx';
import { KeyFrom } from './KeyFrom.jsx';

// Where the key of each provider is typed (once): its own group ("One key per provider" in docs/design/settings-sync.md). Texts are whole sentences.
const KEY_PLACE = {
  deepseek: { group: 'deepseek', has: 'Key from DeepSeek settings', none: 'No DeepSeek key yet. Add it in DeepSeek settings.' },
  glm: { group: 'glm', has: 'Key from GLM settings', none: 'No GLM key yet. Add it in GLM settings.' },
};
// Whether the provider has a key (an older answer has only hasApiKey).
const hasKey = item => (item && item.has_key !== undefined ? item.has_key === true : Boolean(item && item.hasApiKey));

// "Translation" (`#h5-sec-translate`), the first card of the Translation group of the Shared tab: the service that translates what you type, with one key per
// provider. Says when a linked service provides it (SharedFrom).
export function TranslateSection({ opened }) {
  const [providers, setProviders] = useState({});
  const [current, setCurrent] = useState('');
  const [drafts, setDrafts] = useState({}); // input that is not saved yet survives switching providers
  const [shared, setShared] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const [synced, track] = useSyncAfterSave('translate');
  const saved = providers[current] || {};
  const draft = drafts[current] || {};
  const field = key => (draft[key] !== undefined ? draft[key] : saved[key] || '');
  const edit = key => event => { setDrafts(all => ({ ...all, [current]: { ...all[current], [key]: event.target.value } })); clearSaved(); };
  // The edits that differ from what was loaded (a draft typed back to the saved value is no edit), and the chosen provider.
  const pending = Object.entries(drafts).map(([id, entries]) => [id, Object.entries(entries).filter(([key, value]) => value !== ((providers[id] || {})[key] || ''))])
    .filter(([, entries]) => entries.length);
  const { shared: syncs } = useSettingsTab();
  const guard = useUnsavedGuard({ current, pending }, { title: 'Translation', group: 'translation' });
  const load = async () => {
    try {
      const config = await api('GET', '/api/translate/config');
      const ids = Object.keys(config.providers || {});
      guard.loaded({ current: config.provider || ids[0] || '', pending: [] });
      setProviders(config.providers || {});
      setCurrent(config.provider || ids[0] || '');
      setDrafts({});
      setShared(config.shared_from || null);
      say('');
    } catch (error) { say(failure(error), true); }
  };
  const save = async remove => {
    if (remove && !await confirmAsk({ title: t('Delete the translation settings?'), body: [removedText('The keys and endpoints of every translation service', syncs)], confirmLabel: t('Delete'), destructive: true })) return;
    setBusy(true);
    try {
      if (remove) await api('DELETE', '/api/translate/config');
      else await api('PUT', '/api/translate/config', { provider: current, baseUrl: field('baseUrl').trim(), model: field('model').trim() });
      await load();
      say(remove ? 'Translation settings deleted' : 'Translation settings saved');
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  useOnOpen(opened, () => (guard.unsaved() ? undefined : load()));
  return (
    <Section id="translate" title="Translation" aside={<ScopeLabel id="translate" scope="shared" />}>
      <SharedFrom id="h5-tr-shared" from={shared} />
      <TextField id="h5-tr-provider" select label={t('Translation service')} size="small" fullWidth value={current} onChange={event => { setCurrent(event.target.value); clearSaved(); }} slotProps={{ select: { native: true } }}>
        {Object.keys(providers).map(id => <option key={id} value={id}>{`${providers[id].label}${hasKey(providers[id]) ? ` (${t('Key saved')})` : ''}`}</option>)}
      </TextField>
      {KEY_PLACE[current] ? <KeyFrom id="h5-tr-key" text={hasKey(saved) ? KEY_PLACE[current].has : KEY_PLACE[current].none} target={KEY_PLACE[current].group} /> : null}
      <Field id="h5-tr-url" label="Endpoint" value={field('baseUrl')} onChange={edit('baseUrl')} />
      <Field id="h5-tr-model" label="Model" value={field('model')} onChange={edit('model')} />
      <Hint>{t('The key of each provider is typed once, in its own group, stored encrypted and never sent to the browser. The selected provider is used after saving. Only input with Chinese is translated; terminals on remote engines work too.')}</Hint>
      <Actions>
        <Button id="h5-tr-clear" color="error" disabled={busy} onClick={() => void save(true)}>{t('Delete all settings')}</Button>
        <Button id="h5-tr-save" variant="contained" disabled={busy || !guard.unsaved()} onClick={() => void save(false)}>{t('Save')}</Button>
      </Actions>
      <Feedback id="h5-tr-feedback" feedback={feedback} />
      <SyncNote id="h5-tr-sync" note={synced} />
    </Section>
  );
}
