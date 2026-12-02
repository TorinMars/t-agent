import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, Section, failure, useFeedback, useUnsavedGuard } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { useSettingsTab } from './DeviceTarget.jsx';
import { cardState, emptyDraft, saveBody } from './agent-backend.mjs';

// "Agent backends" in Settings, Shared ("Agent backends" in docs/design/agent-backends.md): where Claude Code and Codex sessions send their requests.
// Official is the person's own login and has nothing to set; DeepSeek and GLM each have a card with an own key, the Claude model, the Claude fast model
// and the Codex model (the server's defaults show as the placeholders). One shared setting: the settings sync copies it to every linked engine, so the
// cards read and save this machine's copy through /api/agent-backends/settings. A key is a secret: it goes to the server once and is never in an answer,
// so a key field is never filled back (the dots of a saved key are a placeholder text, not the key). Each card saves by itself: Save is off until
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
  glm: { own: 'Key saved.', none: 'No key yet. Sessions on GLM cannot start.' },
};
const LOOKS = {
  own: { icon: 'attentionDone', color: 'success.light' },
  translator: { icon: 'infoCircle', color: 'info.light' },
  none: { icon: 'infoCircle', color: 'warning.light' },
};
const SUBTITLE = { deepseek: 'Shared by all your engines', glm: 'Zhipu AI · shared by all your engines' };
const NOTE = {
  deepseek: 'Claude: /model opus switches to DeepSeek Pro (no images). Codex: deepseek-flash takes images, deepseek-v4-pro does not; web search is off.',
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
  const guard = useUnsavedGuard(draft, { title: label, group: 'tasks-files' });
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
      body: [t(id === 'deepseek'
        ? (syncs ? 'The saved key is removed from every linked device. The key of the Chinese-to-English input, if there is one, is used instead.' : 'The saved key is removed. The key of the Chinese-to-English input, if there is one, is used instead.')
        : (syncs ? 'The saved key is removed from every linked device. Sessions on GLM cannot start until you save a key again.' : 'The saved key is removed. Sessions on GLM cannot start until you save a key again.'))],
      confirmLabel: t('Clear key'), destructive: true,
    });
    if (ok) await run({ backend: id, clear: true }, 'Key cleared');
  };
  const look = LOOKS[state.line];
  const defaults = saved || { claude: {}, codex: {} };
  const regions = (saved && saved.regions) || [];
  const keyLabel = id === 'deepseek' ? (state.own ? 'Own DeepSeek key' : 'Own DeepSeek key (optional)') : 'GLM key';
  const keyHelp = id === 'deepseek'
    ? (state.own ? t('Type a new key to replace it. The saved one is never shown.') : t('Stored encrypted on the server. Never shown again after saving.'))
    : [state.own ? t('Type a new key to replace it. The saved one is never shown.') : '', t('A Coding Plan key uses your plan; a standard key is billed by use. Stored encrypted, never shown again.')].filter(Boolean).join(' ');
  const keyHolder = state.own ? DOTS : t(id === 'deepseek' ? 'Paste a key to use another one' : 'Paste a key');
  const field = (name, text, key, placeholder, help) => (
    <Field id={`h5-backend-${id}-${name}`} label={text} value={draft[key]} onChange={edit(key)} placeholder={placeholder || ''} disabled={busy || !saved} slotProps={RAISED} helperText={help} />
  );
  return (
    <Box id={`h5-backend-${id}`} sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
        <Typography variant="subtitle2" component="h4" translate="no">{label}</Typography>
        <Typography variant="caption" component="span" color="text.secondary">{t(SUBTITLE[id])}</Typography>
      </Box>
      {id === 'glm' && regions.length ? (
        <Box>
          <Typography id="h5-backend-glm-region-label" variant="caption" component="div" color="text.secondary">{t('Region (a key works in one region only)')}</Typography>
          <RadioGroup id="h5-backend-glm-region" aria-labelledby="h5-backend-glm-region-label" value={draft.region} onChange={edit('region')} sx={{ gap: 0 }}>
            {regions.map(item => (
              <FormControlLabel
                key={item.id} value={item.id} disabled={busy} control={<Radio size="small" />} data-region={item.id}
                label={<Box component="span" sx={{ display: 'inline-flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1 }}>
                  <Typography variant="body2" component="span">{t(item.label)}</Typography>
                  <Typography variant="caption" component="span" color="text.secondary" translate="no">{item.host}</Typography>
                </Box>}
              />
            ))}
          </RadioGroup>
        </Box>
      ) : null}
      <Typography id={`h5-backend-${id}-key-line`} className="h5-backend-line" data-source={state.line} variant="body2" component="p" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, color: look.color }}>
        <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name={look.icon} size={16} /></Box>
        <span>{t(LINES[id][state.line])}</span>
      </Typography>
      <Field
        id={`h5-backend-${id}-key`} label={keyLabel} type="password" autoComplete="new-password" value={draft.key} onChange={edit('key')}
        placeholder={keyHolder} disabled={busy || !saved} slotProps={RAISED} helperText={keyHelp}
      />
      {field('claude-model', 'Claude model', 'claudeModel', defaults.claude.default_model)}
      {field('claude-small', 'Claude fast model', 'claudeSmall', defaults.claude.default_small_model)}
      {field('codex-model', 'Codex model', 'codexModel', defaults.codex.default_model)}
      <Hint id={`h5-backend-${id}-note`}>{t(NOTE[id])}</Hint>
      <Actions>
        <Button id={`h5-backend-${id}-clear`} color={state.canClear ? 'error' : undefined} disabled={busy || !state.canClear} onClick={() => void clearKey()}>{t('Clear key')}</Button>
        <Button id={`h5-backend-${id}-save`} variant="contained" disabled={busy || !saved || !state.changed} onClick={() => void run(saveBody(id, draft), 'Saved')}>{t('Save')}</Button>
      </Actions>
      <Feedback id={`h5-backend-${id}-feedback`} feedback={feedback} />
      <SyncNote id={`h5-backend-${id}-sync`} note={synced} />
    </Box>
  );
}

export function AgentBackendsSection({ opened }) {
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
  return (
    <Section id="agent-backends" title="Agent backends" aside={<ScopeLabel id="agent-backends" scope="shared" />}>
      <Hint>{t('Where Claude and Codex sessions send their requests. Choose it in New session, or switch a running session from its More menu.')}</Hint>
      <Box className="h5-backend-official" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, px: 1.5, py: 1, borderRadius: 1, bgcolor: 'action.hover' }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1 }}>
          <Typography variant="subtitle2" component="span">{t('Official')}</Typography>
          <Typography variant="caption" component="span" color="text.secondary">{t('Nothing to set')}</Typography>
        </Box>
        <Typography variant="body2" component="p" color="text.secondary">{t('Claude: your Anthropic login. Codex: your OpenAI login and your own Codex config. Unchanged.')}</Typography>
      </Box>
      {!supported ? (
        <Hint id="h5-backend-older" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
          <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name="infoCircle" size={16} /></Box>
          <span>{t('This engine runs an older version that cannot keep this setting. Update it first.')}</span>
        </Hint>
      ) : (
        <>
          <BackendCard id="deepseek" label="DeepSeek" saved={backends && backends.deepseek} onAnswer={answer => setBackends(answer.backends)} />
          <BackendCard id="glm" label="GLM" saved={backends && backends.glm} onAnswer={answer => setBackends(answer.backends)} />
        </>
      )}
      <Feedback id="h5-backend-feedback" feedback={feedback} />
    </Section>
  );
}
