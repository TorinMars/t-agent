import { useState } from 'react';
import Button from '@mui/material/Button';
import TextField from './TextField.jsx';
import { api, confirmAsk, t, tfill } from './common.jsx';
import { Feedback, Field, SharedFrom, SwitchRow, failure, removedText, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { SharedLock, useSettingsTab } from './DeviceTarget.jsx';
import { KeyFrom } from './KeyFrom.jsx';
import { ChoiceRow, FieldGrid, FormActions, FormColumn, HowItWorks, RowState, SettingRow, SettingsPart } from './SettingRows.jsx';
import { translationRow } from './translation-rows.mjs';

// Where the key of each provider is typed (once): its own group ("One key per provider" in docs/design/settings-sync.md). Texts are whole sentences.
const KEY_PLACE = {
  deepseek: { group: 'deepseek', has: 'Key from DeepSeek settings', none: 'No DeepSeek key yet. Add it in DeepSeek settings.' },
  glm: { group: 'glm', has: 'Key from GLM settings', none: 'No GLM key yet. Add it in GLM settings.' },
};
// Whether the provider has a key (an older answer has only hasApiKey).
const hasKey = item => (item && item.has_key !== undefined ? item.has_key === true : Boolean(item && item.hasApiKey));

// The longest glossary the server takes (MAX_INSTRUCTIONS_CHARS in services/translator.js).
const INSTRUCTIONS_MAX = 2000;
const NO_EXTRA = { instructions: '', review: false };
// "When you press Send" and "When you release the mic": [value, words].
const TYPED_CHOICES = [['typed', 'Send as typed'], ['translated', 'Send translated'], ['box', 'Translate into the box, not sent']];
const VOICE_CHOICES = [['send_translated', 'Send, translated'], ['send_spoken', 'Send, as spoken'], ['box_translated', 'Into the box, translated'], ['box_spoken', 'Into the box, as spoken']];
// The send settings of GET /api/translate/config, null from an engine without them; `why`: why the translating choices have no effect.
const sendSettings = config => {
  if (typeof config.typed_send !== 'string') return null;
  const there = Boolean(config.shared_from || (config.enabled && config.hasApiKey));
  return { typed: config.typed_send, release: config.voice_release || 'send_spoken', why: there ? '' : 'No effect yet: translation is not set up, so everything goes as typed or as spoken.' };
};

// "Translation" (`#h5-sec-translate`), the first part of the Translation group: one row that says what is set up and opens its form (the service that
// translates what you type, with one key per provider, the person's glossary and preferences and the "Review before sending" switch; both belong to the
// person, not to a provider, and are saved with the form's Save like the rest). Says when a linked service provides it (SharedFrom).
export function TranslateSection({ opened }) {
  const [providers, setProviders] = useState({});
  const [current, setCurrent] = useState('');
  const [drafts, setDrafts] = useState({}); // input that is not saved yet survives switching providers
  const [shared, setShared] = useState(null);
  const [extra, setExtra] = useState(NO_EXTRA); // { instructions, review } as edited
  const [loadedExtra, setLoadedExtra] = useState(NO_EXTRA); // as stored
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState(null); // the stored provider, null before the answer is read
  const [sends, setSends] = useState(null); // the two send settings; null before the answer and on an engine that has none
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
  const editExtra = patch => { setExtra(all => ({ ...all, ...patch })); clearSaved(); };
  const guard = useUnsavedGuard({ current, pending, extra }, { title: 'Translation', group: 'translation' });
  const load = async () => {
    try {
      const config = await api('GET', '/api/translate/config');
      const ids = Object.keys(config.providers || {});
      const stored = { instructions: typeof config.instructions === 'string' ? config.instructions : '', review: config.review_before_send === true };
      guard.loaded({ current: config.provider || ids[0] || '', pending: [], extra: stored });
      setExtra(stored);
      setLoadedExtra(stored);
      setProviders(config.providers || {});
      setCurrent(config.provider || ids[0] || '');
      setDrafts({});
      setShared(config.shared_from || null);
      setChosen(config.provider || '');
      setSends(sendSettings(config));
      say('');
    } catch (error) { say(failure(error), true); }
  };
  // "When you press Send" and "When you release the mic": each is saved by itself when it is chosen.
  const saveSend = async patch => {
    const config = await api('PUT', '/api/translate/config', patch);
    setSends(all => ({ ...sendSettings(config), why: all && all.why }));
    if (window.H5UI && window.H5UI.actions.refreshSendFirst) void window.H5UI.actions.refreshSendFirst();
    void track();
  };
  const save = async remove => {
    if (remove && !await confirmAsk({ title: t('Delete the translation settings?'), body: [removedText('The keys and endpoints of every translation service', syncs)], confirmLabel: t('Delete'), destructive: true })) return;
    setBusy(true);
    try {
      if (remove) await api('DELETE', '/api/translate/config');
      else {
        // The glossary and the switch go only when they were changed, so a save never writes over a value another device changed meanwhile.
        await api('PUT', '/api/translate/config', {
          provider: current, baseUrl: field('baseUrl').trim(), model: field('model').trim(),
          ...(extra.instructions !== loadedExtra.instructions ? { instructions: extra.instructions } : {}),
          ...(extra.review !== loadedExtra.review ? { review_before_send: extra.review } : {}),
        });
      }
      await load();
      say(remove ? 'Translation settings deleted' : 'Translation settings saved');
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  useOnOpen(opened, () => (guard.unsaved() ? undefined : load()));
  const row = translationRow(chosen === null ? null : { provider: chosen, providers, review: loadedExtra.review, shared });
  const words = item => (item.args ? tfill(item.text, ...item.args) : t(item.text));
  const body = (
    <SharedLock part="translate">
      <FormColumn>
        <SharedFrom id="h5-tr-shared" from={shared} />
        <TextField id="h5-tr-provider" select label={t('Translation service')} size="small" fullWidth value={current} onChange={event => { setCurrent(event.target.value); clearSaved(); }} slotProps={{ select: { native: true } }}>
          {Object.keys(providers).map(id => <option key={id} value={id}>{`${providers[id].label}${hasKey(providers[id]) ? ` (${t('Key saved')})` : ''}`}</option>)}
        </TextField>
        {KEY_PLACE[current] ? <KeyFrom id="h5-tr-key" text={hasKey(saved) ? KEY_PLACE[current].has : KEY_PLACE[current].none} target={KEY_PLACE[current].group} /> : null}
        <FieldGrid>
          <Field id="h5-tr-url" label="Endpoint" value={field('baseUrl')} onChange={edit('baseUrl')} />
          <Field id="h5-tr-model" label="Model" value={field('model')} onChange={edit('model')} />
        </FieldGrid>
        <SwitchRow
          id="h5-tr-review-row" inputId="h5-tr-review" label={t('Review before sending')} secondary={t('Put the English in the box first; send it yourself')}
          checked={extra.review} onChange={review => editExtra({ review })}
        />
        <TextField
          id="h5-tr-instructions" label={t('Glossary and preferences')} size="small" fullWidth multiline minRows={3} maxRows={10} autoComplete="off"
          helperText={t('Words and style the translation follows, one per line, for example "<Chinese term> = <English term>". At most 2000 characters.')}
          value={extra.instructions} onChange={event => editExtra({ instructions: event.target.value })} slotProps={{ htmlInput: { maxLength: INSTRUCTIONS_MAX, spellCheck: false } }}
        />
        <HowItWorks><span id="h5-tr-hint">{t('The key of each provider is typed once, in its own group, stored encrypted and never sent to the browser. The selected provider is used after saving. Only input with Chinese is translated; terminals on remote engines work too.')}</span></HowItWorks>
        <FormActions start={<Button id="h5-tr-clear" color="error" disabled={busy} onClick={() => void save(true)}>{t('Delete all settings')}</Button>}>
          <Button id="h5-tr-save" variant="contained" disabled={busy || !guard.unsaved()} onClick={() => void save(false)}>{t('Save')}</Button>
        </FormActions>
        <Feedback id="h5-tr-feedback" feedback={feedback} />
        <SyncNote id="h5-tr-sync" note={synced} />
      </FormColumn>
    </SharedLock>
  );
  return (
    <SettingsPart sec="translate" title="Translation">
      <SettingRow
        rowKey="translate" title={t('Translation service')} titleId="h5-tr-row-title" side={<ScopeLabel id="translate" scope="shared" />}
        desc={row.desc ? words(row.desc) : null} state={row.state ? <RowState tone={row.state.tone}>{words(row.state)}</RowState> : null}
        unsaved={guard.unsaved()} more={body} moreId="h5-tr-form"
      />
      {sends ? (
        <SharedLock part="translate">
          <ChoiceRow
            id="h5-tr-typed-send" title={t('When you press Send')} desc={t(sends.why || 'EN and Option/Alt+Enter do the other send.')}
            value={sends.typed} options={TYPED_CHOICES} save={value => saveSend({ typed_send: value })}
          />
          <ChoiceRow
            id="h5-tr-voice-release" title={t('When you release the mic')} desc={t(sends.why || 'The other three are the targets you slide to.')}
            value={sends.release} options={VOICE_CHOICES} save={value => saveSend({ voice_release: value })}
          />
        </SharedLock>
      ) : null}
    </SettingsPart>
  );
}
