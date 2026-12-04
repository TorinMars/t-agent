import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, Section, failure, useFeedback, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { DANGEROUS, EFFORTS, MODELS, MODEL_EXAMPLE, PERMISSIONS, WARNING, changed, chooseModel, draftOf, modelChoice, modelProblem, needsConfirm, saveValues } from './session-defaults.mjs';

// "Defaults for new sessions", a part of the Settings group "Tasks and files" (`#h5-sec-agent-config`; "Defaults for new Claude sessions" in docs/design/agent-backends.md):
// the model, the thinking effort and the approval level T-Agent gives a NEW Claude session. One shared setting (the settings sync group `agent-config`): the
// choices are the `defaults.claude` of GET and PUT /api/agent-config, so the other keys saved there stay as they are. "Claude Code's default" is no value.
// The dangerous approval level is in the error colour, has a warning line under it, and asks once more before it is saved. Save is off until something changes.
const URL = '/api/agent-config';
// "Claude Code's default" is the empty value: displayEmpty shows its text, and the label stays raised above it.
const RAISED = { inputLabel: { shrink: true } };
const WIDE = { width: '100%' };

function Choice({ id, label, value, options, onChange, disabled, helperText, error }) {
  return (
    <TextField
      id={id} select size="small" label={t(label)} value={value} onChange={event => onChange(event.target.value)} disabled={disabled} helperText={helperText} error={error}
      slotProps={{ ...RAISED, select: { displayEmpty: true } }} sx={WIDE}
    >
      {options.map(([option, text]) => (
        <MenuItem key={option || 'none'} value={option} data-value={option} sx={option === DANGEROUS ? { color: 'error.main' } : undefined}>{t(text)}</MenuItem>
      ))}
    </TextField>
  );
}

export function SessionDefaultsSection({ opened }) {
  const [saved, setSaved] = useState(null); // the saved `claude` defaults, or null until they are read
  const [draft, setDraft] = useState(() => draftOf(null));
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const [synced, track] = useSyncAfterSave('agent-config');
  const guard = useUnsavedGuard(draft, { title: 'Defaults for new sessions', group: 'tasks-files' });
  const reset = claude => { const base = draftOf(claude); setSaved(claude); setDraft(base); guard.loaded(base); };
  const load = async () => {
    try {
      const answer = await api('GET', URL);
      const claude = answer && answer.defaults && answer.defaults.claude && typeof answer.defaults.claude === 'object' ? answer.defaults.claude : {};
      setSupported(true);
      if (!guard.unsaved()) reset(claude); // a form with typed edits keeps them when the group is opened again
      say('');
    } catch (error) {
      if (error.status === 404 || error.status === 501) { setSupported(false); say(''); return; }
      say(failure(error), true);
    }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const edit = patch => { setDraft(current => ({ ...current, ...patch })); clearSaved(); };
  const problem = modelProblem(draft);
  const dirty = saved !== null && changed(saved, draft);
  const save = async () => {
    if (needsConfirm(saved, draft)) {
      const ok = await confirmAsk({
        title: t('Skip all permission checks?'),
        body: [t(WARNING), t('You can change this back at any time. Running sessions are not changed.')],
        confirmLabel: t('Use it'), destructive: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const values = saveValues(saved, draft);
      await api('PUT', `${URL}/defaults`, { tool: 'claude', values });
      reset(values);
      say('Saved');
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const off = busy || saved === null;
  return (
    <Section id="agent-config" title="Defaults for new sessions" aside={<ScopeLabel id="agent-config" scope="shared" />}>
      <Hint>{t('What a new Claude session starts with. A session you resume keeps what it had. “Claude Code’s default” passes nothing, so Claude Code decides.')}</Hint>
      {!supported ? (
        <Hint id="h5-session-defaults-older">{t('This engine runs an older version that cannot keep this setting. Update it first.')}</Hint>
      ) : (
        <Box id="h5-session-defaults" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Choice id="h5-session-defaults-model" label="Default model" value={modelChoice(draft)} options={MODELS} disabled={off} onChange={choice => edit(chooseModel(draft, choice))} />
          {draft.custom ? (
            <Field
              id="h5-session-defaults-model-name" label="Model ID" value={draft.model} onChange={event => edit({ model: event.target.value })} placeholder={MODEL_EXAMPLE}
              disabled={off} error={Boolean(problem)} helperText={problem ? t(problem) : undefined} slotProps={{ htmlInput: { autoCapitalize: 'off', spellCheck: false }, inputLabel: { shrink: true } }}
            />
          ) : null}
          <Choice id="h5-session-defaults-effort" label="Default thinking effort" value={draft.effort} options={EFFORTS} disabled={off} onChange={effort => edit({ effort })} />
          <Choice id="h5-session-defaults-permission" label="Default approval level" value={draft.permission} options={PERMISSIONS} disabled={off} error={draft.permission === DANGEROUS} onChange={permission => edit({ permission })} />
          {draft.permission === DANGEROUS ? <Typography id="h5-session-defaults-warning" role="alert" variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{t(WARNING)}</Typography> : null}
          <Hint id="h5-session-defaults-note">{t('On DeepSeek and GLM the provider chooses the model and the thinking; only the approval level applies there.')}</Hint>
          <Actions>
            <Button id="h5-session-defaults-save" variant="contained" disabled={off || !dirty || Boolean(problem)} onClick={() => void save()}>{t('Save')}</Button>
          </Actions>
          <Feedback id="h5-session-defaults-feedback" feedback={feedback} />
          <SyncNote id="h5-session-defaults-sync" note={synced} />
        </Box>
      )}
    </Section>
  );
}
