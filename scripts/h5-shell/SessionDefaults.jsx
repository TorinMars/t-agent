import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Reveal, api, confirmAsk, t } from './common.jsx';
import TextField from './TextField.jsx';
import { Feedback, Hint, failure, useFeedback } from './Form.jsx';
import { ChoiceRow, SavedMark, SettingRow, SettingsPart, useRowSave } from './SettingRows.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { DANGEROUS, EFFORTS, MODELS, MODEL_EXAMPLE, OTHER, PERMISSIONS, WARNING, draftOf, modelChoice, modelProblem, needsConfirm, saveValues } from './session-defaults.mjs';

// "Defaults for new sessions", a part of the Settings group "New sessions" (`#h5-sec-agent-config`; "Defaults for new Claude sessions" in
// docs/design/agent-backends.md): the model, the thinking effort and the approval level T-Agent gives a NEW Claude session. One shared setting (the
// settings sync group `agent-config`): the choices are the `defaults.claude` of GET and PUT /api/agent-config, so the other keys saved there stay as
// they are. "Claude Code's default" is no value. Each choice is saved when it is made (the request sends all three). The dangerous approval level is in
// the error colour, has a warning line under its row, and asks once more before it is saved.
const URL = '/api/agent-config';

// The full model name under "Other model ID…": saved when the person leaves the field or presses Enter.
function ModelName({ base, save }) {
  const row = useRowSave();
  const [typed, setTyped] = useState(null);
  const value = typed === null ? (base.custom ? base.model : '') : typed;
  const problem = modelProblem({ model: value });
  const commit = () => {
    if (typed === null || problem) return;
    const model = typed.trim();
    if (model === (base.custom ? base.model : '')) { setTyped(null); return; }
    void row.run(() => save({ custom: true, model })).then(() => setTyped(null));
  };
  return (
    <SettingRow
      ref={row.ref} titleId="h5-session-defaults-model-name-title" title={t('Model ID')} error={problem ? t(problem) : row.error} errorId="h5-session-defaults-model-name-error"
      control={(
        <>
          <SavedMark id="h5-session-defaults-model-name-saved" shown={row.saved} />
          <TextField
            id="h5-session-defaults-model-name" size="small" value={value} placeholder={MODEL_EXAMPLE} disabled={row.busy} error={Boolean(problem)}
            onChange={event => setTyped(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') commit(); }}
            slotProps={{ htmlInput: { autoCapitalize: 'off', spellCheck: false, autoComplete: 'off', 'aria-labelledby': 'h5-session-defaults-model-name-title' } }}
            sx={theme => ({ width: theme.settings.selectWidth, maxWidth: '55vw' })}
          />
        </>
      )}
    />
  );
}

export function SessionDefaultsSection({ opened }) {
  const [saved, setSaved] = useState(null); // the saved `claude` defaults, or null until they are read
  const [other, setOther] = useState(false); // "Other model ID…" chosen and not named yet
  const [supported, setSupported] = useState(true);
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('agent-config');
  const latest = useRef(null); // what the server holds: the base of the next save
  const queue = useRef(Promise.resolve()); // one save after the other, so none sends an older value of another row
  const keep = claude => { latest.current = claude; setSaved(claude); };
  const load = async () => {
    try {
      const answer = await api('GET', URL);
      const claude = answer && answer.defaults && answer.defaults.claude && typeof answer.defaults.claude === 'object' ? answer.defaults.claude : {};
      setSupported(true);
      keep(claude);
      say('');
    } catch (error) {
      if (error.status === 404 || error.status === 501) { setSupported(false); say(''); return; }
      say(failure(error), true);
    }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const put = patch => {
    const job = queue.current.then(async () => {
      const values = saveValues(latest.current, { ...draftOf(latest.current), ...patch });
      await api('PUT', `${URL}/defaults`, { tool: 'claude', values });
      keep(values);
      setOther(false);
      void track();
    });
    queue.current = job.catch(() => {});
    return job;
  };
  const base = draftOf(saved);
  const off = saved === null;
  const chooseModel = choice => {
    if (choice === OTHER) { setOther(true); return false; }
    setOther(false);
    return put({ custom: false, model: choice });
  };
  const choosePermission = async permission => {
    if (needsConfirm(latest.current, { permission })) {
      const ok = await confirmAsk({
        title: t('Skip all permission checks?'),
        body: [t(WARNING), t('You can change this back at any time. Running sessions are not changed.')],
        confirmLabel: t('Use it'), destructive: true,
      });
      if (!ok) return false;
    }
    await put({ permission });
    return true;
  };
  const custom = other || base.custom;
  return (
    <SettingsPart
      sec="agent-config" title="Defaults for new sessions" aside={<ScopeLabel id="agent-config" scope="shared" />}
      hint={supported ? (
        <>
          <Hint>{t('What a new Claude session starts with. A session you resume keeps what it had. “Claude Code’s default” passes nothing, so Claude Code decides.')}</Hint>
          <Hint id="h5-session-defaults-note">{t('On DeepSeek and GLM these model and thinking defaults do not apply, only the approval level does; a chat chooses them in its own menu.')}</Hint>
          <Feedback id="h5-session-defaults-feedback" feedback={feedback} />
          <SyncNote id="h5-session-defaults-sync" note={synced} />
        </>
      ) : null}
    >
      {!supported ? (
        <SettingRow title={t('This engine runs an older version that cannot keep this setting. Update it first.')} id="h5-session-defaults-older" />
      ) : (
        <Box id="h5-session-defaults" sx={{ minWidth: 0 }}>
          <ChoiceRow id="h5-session-defaults-model" title={t('Default model')} value={custom ? OTHER : modelChoice(base)} options={MODELS} disabled={off} save={chooseModel} />
          <Reveal in={custom} unmountOnExit><ModelName base={base} save={put} /></Reveal>
          <ChoiceRow id="h5-session-defaults-effort" title={t('Default thinking effort')} value={base.effort} options={EFFORTS} disabled={off} save={effort => put({ effort })} />
          <ChoiceRow
            id="h5-session-defaults-permission" title={t('Default approval level')} value={base.permission} options={PERMISSIONS} disabled={off} errorValue={DANGEROUS} save={choosePermission}
            extra={shown => (shown === DANGEROUS ? <Typography id="h5-session-defaults-warning" role="alert" variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{t(WARNING)}</Typography> : null)}
          />
        </Box>
      )}
    </SettingsPart>
  );
}
