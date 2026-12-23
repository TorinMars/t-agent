// The Run dialog of a browser workflow ("Run from the page" in docs/design/browser-workflows.md; the pure logic is workflow-run-model.mjs). A chunk of its own
// (screen-workflow-run.jsx), opened by lazy-screens.jsx `openWorkflowRun` from Settings (the workflow is given, the session is chosen) or with a session
// given (the workflow is chosen; no button on the page does this now).
//
// - The sessions come from `GET /api/browser-workflows/targets` of this engine and, for every linked engine of the page, the same path through its proxy:
//   the sessions of engines whose browser is connected, those that can take the run first and the one that used the browser last chosen. A session that
//   cannot take it is shown and cannot be chosen; an engine without workflows, or not reachable, is named, never left out.
// - Run posts one request to the engine of the chosen session, which types one prompt into it (nothing is queued). The dialog closes and the capsule says
//   "Sent to <session>". A refusal stays in the dialog in the error colour and the sessions are read again.
// - Enter runs, Escape cancels, "Check again" reads the sessions again. Nothing is remembered in the browser.
import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import AlertTitle from '@mui/material/AlertTitle';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import TextField from './TextField.jsx';
import { DeviceTag, SessionKindIcon } from './TaskDrawer.jsx';
import { DialogError, api, deviceText, errorText, t, keep } from './common.jsx';
import {
  LIST_PATH, buildList, engineList, engineNotes, failureText, fmt, initialValues, missingInputs, noBrowser, normalizeTargets, outcomeStatus, pickSession, runBody,
  runPath, sessionProblem, stateText, stepsText, targetsPath, workflowPath,
} from './workflow-run-model.mjs';

const tr = (template, ...values) => fmt(t(template), ...values);
const MONO = 'ui-monospace, Menlo, monospace';

// `text` with its `{1}` replaced by a node.
function Tpl({ text, node }) {
  const [before, after = ''] = String(text).split('{1}');
  return <>{before}{node}{after}</>;
}

const section = { fontSize: 12, letterSpacing: '.08em', textTransform: 'uppercase', color: 'text.secondary', mt: 0.5 };

// One choice of a list of radio rows (a session or a workflow): `selected` tints it, `disabled` dims it.
function ChoiceRow({ value, selected, disabled, children, kind }) {
  return (
    <FormControlLabel
      value={value} disabled={disabled} className={`h5-workflow-run-row h5-workflow-run-${kind}`} data-selected={selected ? 'true' : undefined}
      sx={{ m: 0, width: '100%', minHeight: 52, py: 0.5, pr: 1.25, borderRadius: 1, alignItems: 'center', bgcolor: selected ? theme => alpha(theme.palette.primary.main, 0.12) : undefined, '& .MuiFormControlLabel-label': { flex: 1, minWidth: 0, opacity: disabled ? 0.6 : 1 } }}
      control={<Radio size="small" sx={{ mx: 0.5 }} />}
      label={children}
    />
  );
}

function SessionRow({ row, selected, now, tag, sources }) {
  const device = sources.find(source => source.key === row.sourceKey) || row.engine.source;
  return (
    <ChoiceRow kind="session" value={row.id} selected={selected} disabled={!row.can_take}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }} data-session={row.name} data-engine={row.engine.name}>
        <SessionKindIcon agent={row.agent} size={28} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap translate="no" sx={{ fontSize: 15, lineHeight: '20px' }}>{row.task_title || row.name}</Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 12, color: 'text.secondary', minWidth: 0 }}>
            <Box component="span" noWrap translate="no" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.name}</Box>
            {tag && device ? <DeviceTag device={device} /> : null}
          </Box>
        </Box>
        <Typography component="span" className="h5-workflow-run-state" sx={{ fontSize: 12, color: row.can_take ? 'text.secondary' : 'warning.main', textAlign: 'right', maxWidth: '45%' }}>{stateText(row, now, tr)}</Typography>
      </Box>
    </ChoiceRow>
  );
}

function Note({ title, text, id }) {
  return (
    <Alert id={id} severity="warning" role="alert" sx={{ alignItems: 'flex-start' }}>
      <AlertTitle sx={{ mb: text ? 0.25 : 0 }}>{title}</AlertTitle>
      {text ? <Typography sx={{ fontSize: 13, lineHeight: '18px', color: 'text.secondary' }}>{text}</Typography> : null}
    </Alert>
  );
}

// `options`: { workflow } (a workflow or its id: the session is chosen) or { session: { sourceKey, taskId, terminalId } } (the workflow is chosen).
export function WorkflowRunDialog({ ui, options = {}, onExited }) {
  const fixed = options.session || null;
  const given = typeof options.workflow === 'string' ? { id: options.workflow } : (options.workflow || null);
  const [open, setOpen] = useState(true);
  const [sources] = useState(() => ui.get().sources || []);
  const [engines] = useState(() => {
    const all = engineList(fixed ? sources.map(source => ({ ...source, hidden: false })) : sources, deviceText);
    return fixed ? all.filter(engine => engine.key === fixed.sourceKey) : all;
  });
  const fixedId = fixed ? `${fixed.sourceKey}|${fixed.taskId}|${fixed.terminalId}` : null;
  const [entries, setEntries] = useState(null);
  const [readAt, setReadAt] = useState(Date.now());
  const [checking, setChecking] = useState(false);
  const [workflows, setWorkflows] = useState(null);
  const [workflowId, setWorkflowId] = useState(given ? given.id : null);
  // Settings hands in the whole document with the defaults the person edited and has not saved yet: the dialog starts from that, and reads the engine's own
  // copy only for a workflow it was given by id (or by name and id, as the session menu's list does).
  const complete = Boolean(given && Array.isArray(given.vars) && Array.isArray(given.steps));
  const [details, setDetails] = useState(() => (complete ? { [given.id]: given } : {}));
  const [loadError, setLoadError] = useState('');
  const [values, setValues] = useState(() => (complete ? { [given.id]: initialValues(given) } : {}));
  const [chosen, setChosen] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const seq = useRef(0);
  useEffect(() => () => { live.current = false; }, []);

  const ask = async engine => {
    if (engine.skip) return { engine, status: engine.skip, targets: null };
    try {
      const targets = normalizeTargets(await api('GET', targetsPath(engine.key)));
      return targets ? { engine, status: 'ok', targets } : { engine, status: 'older', targets: null };
    } catch (failure) { return { engine, status: outcomeStatus(failure), targets: null }; }
  };
  const read = async () => {
    const mine = ++seq.current;
    setChecking(true);
    const next = await Promise.all(engines.map(ask));
    if (mine !== seq.current || !live.current) return;
    setEntries(next);
    setReadAt(Date.now());
    setChecking(false);
    setChosen(current => pickSession(buildList(next).rows, current));
  };
  useEffect(() => { void read(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The workflows of the person (when the session is fixed), newest change first: the first is chosen.
  useEffect(() => {
    if (!fixed) return;
    api('GET', LIST_PATH).then(answer => {
      if (!live.current) return;
      const list = answer && Array.isArray(answer.workflows) ? answer.workflows : [];
      setWorkflows(list);
      setWorkflowId(current => current || (list[0] ? list[0].id : null));
    }, failure => { if (live.current) { setWorkflows([]); setLoadError(errorText(failure)); } });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The chosen workflow in full (its inputs and their defaults).
  useEffect(() => {
    if (!workflowId || details[workflowId]) return;
    api('GET', workflowPath(workflowId)).then(answer => {
      if (!live.current || !answer || !answer.workflow) return;
      setDetails(all => ({ ...all, [workflowId]: answer.workflow }));
      setValues(all => ({ ...all, [workflowId]: initialValues(answer.workflow) }));
    }, failure => { if (live.current) setLoadError(errorText(failure)); });
  }, [workflowId]); // eslint-disable-line react-hooks/exhaustive-deps

  const workflow = workflowId ? details[workflowId] || null : null;
  const current = (workflowId && values[workflowId]) || {};
  const list = useMemo(() => (entries ? buildList(entries) : null), [entries]);
  const row = list ? list.rows.find(item => item.id === (fixed ? fixedId : chosen)) || null : null;
  const problem = fixed && entries ? sessionProblem(entries[0] || null, row, tr) : null;
  const missing = workflow ? missingInputs(workflow, current) : [];
  const canRun = Boolean(workflow && row && row.can_take && !missing.length && !busy && !problem);
  const manyDevices = sources.length > 1;
  const now = readAt;

  const close = () => setOpen(false);
  const submit = async event => {
    if (event) event.preventDefault();
    if (!canRun) return;
    setBusy(true);
    setError('');
    try {
      const answer = await api('POST', runPath(row.sourceKey, workflow.id), runBody(workflow, current, row));
      live.current = false;
      close();
      ui.notify(tr('Sent to {1}', (answer && answer.session && answer.session.name) || row.name), 'success');
    } catch (failure) {
      setError(failureText(failure, row, tr) || errorText(failure));
      void read();
    } finally { setBusy(false); }
  };

  const title = fixed ? t('Run a browser workflow') : tr('Run “{1}”', (workflow || given || {}).name || '');
  const shown = ui.get();
  const sessionName = row ? row.name : shown.sessionName || '';
  const taskTitle = row ? row.task_title : shown.taskName || '';
  const fixedDevice = fixed ? sources.find(source => source.key === fixed.sourceKey) : null;
  const fields = workflow ? (workflow.vars || []).map((input, index) => (
    <TextField
      key={input.name} id={`h5-workflow-run-input-${input.name}`} label={keep(input.label || input.name)} value={current[input.name] ?? ''} fullWidth required={typeof input.default !== 'string'}
      autoFocus={index === 0 && !fixed} onChange={event => setValues(all => ({ ...all, [workflowId]: { ...all[workflowId], [input.name]: event.target.value } }))}
      slotProps={{ htmlInput: { maxLength: 500, autoComplete: 'off' } }}
    />
  )) : null;

  return (
    <Dialog
      id="h5-workflow-run" open={open} onClose={close} fullWidth maxWidth="xs" aria-labelledby="h5-workflow-run-title" data-mode={fixed ? 'session' : 'workflow'}
      slotProps={{ transition: { onExited }, paper: { component: 'form', onSubmit: submit, noValidate: true } }}
    >
      <DialogTitle id="h5-workflow-run-title">{title}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: '8px !important' }}>
        {fixed ? (
          <Box id="h5-workflow-run-where" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', color: 'text.secondary' }}>
            <Tpl text={t('In {1}')} node={<Box component="b" sx={{ fontWeight: 500, color: 'text.primary' }} translate="no">{sessionName}</Box>} />
            {taskTitle ? <span translate="no">· {taskTitle}</span> : null}
            {manyDevices && fixedDevice ? <DeviceTag device={fixedDevice} /> : null}
          </Box>
        ) : (
          <Typography id="h5-workflow-run-on" component="div" sx={{ color: 'text.secondary' }}>
            {workflow
              ? <><Tpl text={t('On {1}')} node={<Box component="span" sx={{ fontFamily: MONO, fontSize: 13 }}>{workflow.site}</Box>} /> · {stepsText((workflow.steps || []).length, tr)}</>
              : ' '}
          </Typography>
        )}

        {fixed ? (
          <>
            {workflows === null ? <Typography sx={{ color: 'text.secondary' }}>{t('Looking for workflows…')}</Typography> : null}
            {workflows && !workflows.length ? <Typography id="h5-workflow-run-none" sx={{ color: 'text.secondary' }}>{t('There are no workflows yet. Make one in Settings, under Browser workflows.')}</Typography> : null}
            {workflows && workflows.length ? (
              <RadioGroup id="h5-workflow-run-picks" aria-label={t('Workflows to run')} value={workflowId || ''} onChange={event => { setWorkflowId(event.target.value); setError(''); }} sx={{ gap: '2px', mx: -1.25 }}>
                {workflows.map(item => (
                  <ChoiceRow key={item.id} kind="pick" value={item.id} selected={item.id === workflowId}>
                    <Typography noWrap translate="no" sx={{ fontSize: 15, lineHeight: '20px' }}>{item.name}</Typography>
                    <Typography noWrap sx={{ fontSize: 12, color: 'text.secondary' }}><span style={{ fontFamily: MONO }}>{item.site}</span> · {stepsText(item.steps, tr)}</Typography>
                  </ChoiceRow>
                ))}
              </RadioGroup>
            ) : null}
          </>
        ) : null}

        {fields}
        {loadError ? <DialogError id="h5-workflow-run-load-error" sx={{ mt: 0 }}>{loadError}</DialogError> : null}

        {!fixed ? (
          <>
            <Typography sx={section}>{t('Run in')}</Typography>
            {!list ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.secondary' }}><CircularProgress size={16} /> {t('Looking for sessions…')}</Box> : null}
            {list && !list.anyBrowser ? <Note id="h5-workflow-run-nobrowser" {...noBrowser(list, tr)} /> : null}
            {list && list.anyBrowser ? (
              <>
                <RadioGroup id="h5-workflow-run-sessions" aria-label={t('Run in')} value={chosen || ''} onChange={event => { setChosen(event.target.value); setError(''); }} sx={{ gap: '2px', mx: -1.25 }}>
                  {list.rows.map(item => <SessionRow key={item.id} row={item} selected={item.id === chosen} now={now} tag={manyDevices} sources={sources} />)}
                </RadioGroup>
                {!list.rows.length ? <Note id="h5-workflow-run-nosession" title={t('No agent session is running')} text={t('Start a Claude session in a task, then try again.')} /> : null}
                {list.rows.length && !list.rows.some(item => item.can_take) ? (
                  <Note id="h5-workflow-run-nosession" title={t('No session can take it now')} text={tr('A session takes the run only while it is idle. Wait for {1}, or start a Claude session in a task.', list.rows[0].name)} />
                ) : null}
                {engineNotes(list, tr).map(text => <Typography key={text} className="h5-workflow-run-engine-note" sx={{ fontSize: 12, color: 'text.secondary' }}>{text}</Typography>)}
              </>
            ) : null}
          </>
        ) : null}
        {fixed && problem ? <Note id="h5-workflow-run-problem" title={problem.title} text={problem.text} /> : null}
        {fixed && !entries ? <Typography sx={{ color: 'text.secondary' }}>{t('Looking for the session…')}</Typography> : null}

        {error ? <DialogError id="h5-workflow-run-error" sx={{ mt: 0 }}>{error}</DialogError> : null}
        {!fixed ? <Typography sx={{ fontSize: 12, lineHeight: '17px', color: 'text.secondary' }}>{t('The session runs the steps in the browser paired with its device. Risky steps still ask you, and Stop in the browser’s side panel works as always.')}</Typography> : null}
      </DialogContent>
      <DialogActions>
        <Button id="h5-workflow-run-cancel" onClick={close}>{t('Cancel')}</Button>
        {list && !list.anyBrowser ? <Button id="h5-workflow-run-again" disabled={checking} onClick={() => { setError(''); void read(); }}>{t('Check again')}</Button> : null}
        <Button id="h5-workflow-run-go" type="submit" variant="contained" disabled={!canRun}>{t('Run')}</Button>
      </DialogActions>
    </Dialog>
  );
}
