import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, t } from './common.jsx';
import { Feedback, Field, Hint, failure, useFeedback, useUnsavedGuard } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { SharedLock, useSettingsTab } from './DeviceTarget.jsx';
import { FieldGrid, FormActions, FormColumn, RowAnchor, RowNotes, RowState, SettingRow } from './SettingRows.jsx';
import { cardState, emptyDraft, saveBody } from './agent-backend.mjs';
import { backendState, backendSummary } from './keys-rows.mjs';

// The rows DeepSeek and GLM in Settings (each opens its form) ("Agent backends" in docs/design/agent-backends.md): where Claude Code sessions send their requests.
// Official is the person's own login and has nothing to set; DeepSeek and GLM each have a row with an own key, the Claude
// model and the Claude fast model (the server's defaults show as the placeholders). One shared setting: the settings sync copies it to every linked engine, so the
// rows read and save this machine's copy through /api/agent-backends/settings. A key is a secret: it goes to the server once and is never in an answer,
// so a key field is never filled back (the dots of a saved key are a placeholder text, not the key). Each form saves by itself: Save is off until
// something changes; Clear key is off without an own key and in the error colour when on. An older server without the route says so (nothing is hidden).
const SETTINGS = '/api/agent-backends/settings';
// The labels stay raised, so a placeholder (the dots of a saved key, a default model) is always readable.
const RAISED = { htmlInput: { autoCapitalize: 'off', spellCheck: false }, inputLabel: { shrink: true } };
const DOTS = '•'.repeat(16);
const LINES = {
  deepseek: {
    own: 'Own key saved. It is used before the translator key.',
    translator: 'Using the key from Chinese-to-English input.',
    none: 'No key yet. Save one here, or save one for the Chinese-to-English input.',
  },
  glm: { own: 'Key saved.', plan: 'Coding Plan key saved. Claude sessions use it first.', none: 'No key yet. Sessions on GLM cannot start.' },
};
const LOOKS = {
  own: { icon: 'attentionDone', color: 'success.light' },
  plan: { icon: 'attentionDone', color: 'success.light' },
  translator: { icon: 'infoCircle', color: 'info.light' },
  none: { icon: 'infoCircle', color: 'warning.light' },
};
const NOTE = {
  deepseek: 'Claude: /model opus switches to DeepSeek Pro (no images).',
  glm: 'Defaults are used while a field is empty.',
};
const CLEAR_TITLE = { deepseek: 'Clear the DeepSeek key?', glm: 'Clear the GLM key?' };
// The sync setting that carries each card: DeepSeek's key and Claude models still travel with the older group, so an older linked engine keeps getting them.
const SYNC = { deepseek: 'claude-backends', glm: 'agent-backends' };

function BackendCard({ id, label, saved, onAnswer }) {
  const [draft, setDraft] = useState(() => emptyDraft(saved));
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const [synced, track] = useSyncAfterSave(SYNC[id]);
  const { shared: syncs } = useSettingsTab();
  const guard = useUnsavedGuard(draft, { title: label, group: id === 'glm' ? 'glm' : 'deepseek' });
  const reset = entry => { const base = emptyDraft(entry); setDraft(base); guard.loaded(base); };
  // A fresh answer replaces the form unless the person has typed something here (an answer to the other card must not wipe it).
  useEffect(() => { if (saved && !guard.unsaved()) reset(saved); }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps -- reset only reads
  const state = cardState(saved, draft);
  const edit = key => event => { setDraft(current => ({ ...current, [key]: event.target.value })); clearSaved(); };
  const run = async (body, done) => {
    setBusy(true);
    try {
      const answer = await api('PUT', SETTINGS, body);
      reset(answer && answer.backends ? answer.backends[id] : saved);
      onAnswer(answer);
      say(done);
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const clearKey = async () => {
    const ok = await confirmAsk({
      title: t(CLEAR_TITLE[id]),
      body: [id === 'deepseek'
        ? t(syncs ? 'The saved key is removed from every linked device. The key of the Chinese-to-English input, if there is one, is used instead.' : 'The saved key is removed. The key of the Chinese-to-English input, if there is one, is used instead.')
        : `${t(syncs ? 'The saved key is removed from every linked device.' : 'The saved key is removed.')} ${t(state.plan ? 'Claude sessions on GLM keep using the Coding Plan key.' : 'Sessions on GLM cannot start until you save a key again.')}`],
      confirmLabel: t('Clear key'), destructive: true,
    });
    if (ok) await run({ backend: id, clear: true }, 'Key cleared');
  };
  // The Coding Plan key of GLM goes the same way: Clear asks first, and says what the sessions use afterwards.
  const clearPlanKey = async () => {
    const ok = await confirmAsk({
      title: t('Clear the Coding Plan key?'),
      body: [`${t(syncs ? 'The saved Coding Plan key is removed from every linked device.' : 'The saved Coding Plan key is removed.')} ${t(state.own ? 'Claude sessions on GLM use the API key instead.' : 'Sessions on GLM cannot start until you save a key again.')}`],
      confirmLabel: t('Clear key'), destructive: true,
    });
    if (ok) await run({ backend: id, clear_coding_plan_key: true }, 'Key cleared');
  };
  const look = LOOKS[state.line];
  const defaults = saved || { claude: {} };
  const regions = (saved && saved.regions) || [];
  const region = regions.find(item => item.id === draft.region);
  const keyLabel = id === 'deepseek' ? (state.own ? 'Own DeepSeek key' : 'Own DeepSeek key (optional)') : 'API key';
  const keyHelp = id === 'deepseek'
    ? (state.own ? t('Type a new key to replace it. The saved one is never shown.') : t('Stored encrypted on the server. Never shown again after saving.'))
    : [state.own ? t('Type a new key to replace it. The saved one is never shown.') : '', t('A standard key is billed by use. Stored encrypted, never shown again.')].filter(Boolean).join(' ');
  const keyHolder = state.own ? DOTS : t(id === 'deepseek' ? 'Paste a key to use another one' : 'Paste a key');
  const field = (name, text, key, placeholder, help) => (
    <Field id={`h5-backend-${id}-${name}`} label={text} value={draft[key]} onChange={edit(key)} placeholder={placeholder || ''} disabled={busy || !saved} slotProps={RAISED} helperText={help} />
  );
  const keyField = (
    <Field
      className={id === 'deepseek' ? 'h5-field-wide' : undefined} id={`h5-backend-${id}-key`} label={keyLabel} type="password" autoComplete="new-password" value={draft.key} onChange={edit('key')}
      placeholder={keyHolder} disabled={busy || !saved} slotProps={RAISED} helperText={keyHelp}
    />
  );
  // The whole sentence about the key: DeepSeek always; GLM only without a key (the row says a saved one already).
  const keyLine = id === 'deepseek' || (saved && state.line === 'none') ? (
    <Typography id={`h5-backend-${id}-key-line`} className="h5-backend-line" data-source={state.line} variant="body2" component="p" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, color: look.color }}>
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name={look.icon} size={16} /></Box>
      <span>{t(LINES[id][state.line])}</span>
    </Typography>
  ) : null;
  const summary = backendSummary(id, saved);
  const rowState = backendState(id, saved);
  return (
    <SettingRow
      rowKey={id} title={label} titleId={`h5-sec-${id}-title`} side={<ScopeLabel id="agent-backends" scope="shared" />}
      desc={summary ? [summary.label ? t(summary.label) : '', summary.text].filter(Boolean).join(' · ') : null}
      state={rowState ? <RowState tone={rowState.tone}>{t(rowState.text)}</RowState> : null} unsaved={guard.unsaved()}
      more={(
        <SharedLock part={id}>
          <FormColumn id={`h5-backend-${id}`} data-source={saved ? state.line : undefined}>
            {keyLine}
            {id === 'glm' && regions.length ? (
              <Box>
                <Typography id="h5-backend-glm-region-label" variant="caption" component="div" color="text.secondary">{t('Region (a key works in one region only)')}</Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5 }}>
                  <ToggleButtonGroup
                    id="h5-backend-glm-region" exclusive size="small" color="primary" aria-labelledby="h5-backend-glm-region-label" value={draft.region} disabled={busy}
                    onChange={(event, value) => { if (value) edit('region')({ target: { value } }); }}
                  >
                    {regions.map(item => <ToggleButton key={item.id} value={item.id} data-region={item.id} className="h5-region-button">{t(item.label)}</ToggleButton>)}
                  </ToggleButtonGroup>
                  {region ? <Typography id="h5-backend-glm-host" variant="caption" color="text.secondary" translate="no">{region.host}</Typography> : null}
                </Box>
              </Box>
            ) : null}
            <FieldGrid>
              {keyField}
              {id === 'glm' ? (
                <Field
                  id="h5-backend-glm-plan-key" label={t('Coding Plan key')} type="password" autoComplete="new-password" value={draft.planKey} onChange={edit('planKey')}
                  placeholder={state.plan ? DOTS : t('Paste a key')} disabled={busy || !saved} slotProps={RAISED}
                  helperText={[state.plan ? t('Type a new key to replace it. The saved one is never shown.') : '', t('Claude sessions use this key first; other features use the API key.'), t('Stored encrypted, never shown again.')].filter(Boolean).join(' ')}
                />
              ) : null}
              {field('claude-model', 'Claude model', 'claudeModel', defaults.claude.default_model)}
              {field('claude-small', 'Claude fast model', 'claudeSmall', defaults.claude.default_small_model)}
            </FieldGrid>
            <Hint id={`h5-backend-${id}-note`}>{t(NOTE[id])}</Hint>
            <FormActions
              start={(
                <>
                  {id === 'glm' ? (
                    <Button id="h5-backend-glm-plan-clear" color={state.canClearPlan ? 'error' : undefined} disabled={busy || !state.canClearPlan} onClick={() => void clearPlanKey()}>{t('Clear Coding Plan key')}</Button>
                  ) : null}
                  <Button id={`h5-backend-${id}-clear`} color={state.canClear ? 'error' : undefined} disabled={busy || !state.canClear} onClick={() => void clearKey()}>{t('Clear key')}</Button>
                </>
              )}
            >
              <Button id={`h5-backend-${id}-save`} variant="contained" disabled={busy || !saved || !state.changed} onClick={() => void run(saveBody(id, draft), 'Saved')}>{t('Save')}</Button>
            </FormActions>
            <Feedback id={`h5-backend-${id}-feedback`} feedback={feedback} />
            <SyncNote id={`h5-backend-${id}-sync`} note={synced} />
          </FormColumn>
        </SharedLock>
      )}
    />
  );
}

// The saved settings of both backends, read each time the group opens (`opened`); an older server without the route says so. Each card of a group reads them for itself.
function useBackends(opened) {
  const [backends, setBackends] = useState(null);
  const [supported, setSupported] = useState(true);
  const [feedback, say] = useFeedback();
  const load = async () => {
    try { setBackends((await api('GET', SETTINGS)).backends); setSupported(true); say(''); }
    catch (error) {
      if (error.status === 404 || error.status === 501) { setSupported(false); say(''); return; }
      say(failure(error), true);
    }
  };
  // Opened again: read again (a card with typed text keeps it, see BackendCard).
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  return { backends, setBackends, supported, feedback };
}

function BackendSection({ id, label, opened }) {
  const { backends, setBackends, supported, feedback } = useBackends(opened);
  return (
    <RowAnchor sec={id}>
      {supported ? <BackendCard id={id} label={label} saved={backends && backends[id]} onAnswer={answer => setBackends(answer.backends)} /> : (
        <SettingRow
          rowKey={id} title={label} titleId={`h5-sec-${id}-title`} side={<ScopeLabel id="agent-backends" scope="shared" />}
          more={(
            <Hint id={`h5-backend-${id}-older`} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
              <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name="infoCircle" size={16} /></Box>
              <span>{t('This engine runs an older version that cannot keep this setting. Update it first.')}</span>
            </Hint>
          )}
        />
      )}
      <RowNotes><Feedback id={`h5-backend-${id}-load-feedback`} feedback={feedback} /></RowNotes>
    </RowAnchor>
  );
}

// The row DeepSeek (`#h5-sec-deepseek`) and the row GLM (`#h5-sec-glm`).
export const DeepSeekSection = ({ opened }) => <BackendSection id="deepseek" label="DeepSeek" opened={opened} />;
export const GlmSection = ({ opened }) => <BackendSection id="glm" label="GLM" opened={opened} />;
