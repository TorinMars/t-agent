import { Fragment, useContext, useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { Pill, DialogError, api, confirmAsk, errorText, named, t, keep } from './common.jsx';
import { Held } from './held-dialog.jsx';
import { Feedback, Field, Hint, Section, SettingsNav, useFeedback } from './Form.jsx';
import TextField from './TextField.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { Icon } from './Icons.jsx';
import { copyText } from './copy-text.mjs';
import { openWorkflowRun } from './lazy-screens.jsx';
import {
  REFRESH_MS, anyRunning, changed, countText, foundInputs, formState, lastRunLine, nameProblem, normalizeList, patchBody, recordingRow, runRow, sentenceParts,
  sourceLine, stepLines, suggestedName, warningLines, withValues,
} from './browser-workflows-model.mjs';
import { screenDialog } from './screen-dialog.mjs';

// "Browser workflows", a part of the Settings group "Plugin market" (`#h5-sec-browser-workflows`), directly above the Site library ("Settings: Browser
// workflows" in docs/design/browser-workflows.md): the steps an agent session runs again. The list (GET /api/browser-workflows, read each time the group
// opens and every 4 s while a run is open and the group is shown), the workflow dialog (name, the starting value of each input, the steps as sentences, the
// last runs; PATCH /:id, DELETE /:id), and "New from a recording" (the recordings of the engine that serves the page, then the preview of what the fixed
// converter would make, then Create). Run opens the Run dialog of lazy-screens.jsx (`openWorkflowRun`). The documents are shared across linked devices
// (scope "shared"). Names, sites, inputs and step texts are user content: drawn as text, never as HTML, and never translated (`translate="no"`).
const BASE = '/api/browser-workflows';
const MONO = { fontFamily: 'monospace', overflowWrap: 'anywhere' };
const lang = () => (typeof I18n !== 'undefined' && I18n.get ? I18n.get() : 'en');
const options = () => ({ t, lang: lang() });
const say = error => `${t('Failed')}: ${errorText(error)}`;
const useWide = () => { const nav = useContext(SettingsNav); return !nav || Boolean(nav.wide); };
const notify = (message, type = 'success') => { if (window.H5UI && window.H5UI.notify) window.H5UI.notify(message, type); };

// A step as a sentence with its inputs in the primary colour. The whole sentence is translated first, then cut at the inputs.
function Sentence({ text }) {
  return (
    <Box component="span" translate="no" sx={{ overflowWrap: 'anywhere' }}>
      {sentenceParts(t(text)).map((part, index) => (part.input
        ? <Box key={index} component="b" className="h5-workflow-input-mark" sx={{ fontWeight: 500, color: 'primary.main' }}>{part.text}</Box>
        : <Fragment key={index}>{part.text}</Fragment>))}
    </Box>
  );
}

function Steps({ workflow, texts }) {
  const lines = stepLines(workflow, texts);
  return (
    <Box component="ol" className="h5-workflow-steps" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column' }}>
      {lines.map(line => (
        <Box component="li" key={line.n} className="h5-workflow-step" sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start', minHeight: 28, py: 0.25, typography: 'body2' }}>
          <Box component="span" aria-hidden="true" sx={{ flex: '0 0 20px', textAlign: 'right', color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{line.n}</Box>
          <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
            <Sentence text={line.text} />
            {line.after ? <Typography variant="caption" color="text.secondary" component="span" className="h5-workflow-step-after" sx={{ display: 'block', overflowWrap: 'anywhere' }}><Box component="span" translate="no">{t(line.after)}</Box></Typography> : null}
          </Box>
        </Box>
      ))}
    </Box>
  );
}

const SubTitle = ({ children }) => <Typography variant="overline" color="text.secondary" component="div" sx={{ lineHeight: 1.5, mt: 0.5 }}>{children}</Typography>;

// The Warnings of a preview: one line each, the engine's English message translated by the dictionary.
function Warnings({ warnings }) {
  const lines = warningLines(warnings);
  if (!lines.length) return null;
  return (
    <Alert severity="warning" variant="outlined" className="h5-workflow-warnings" sx={{ overflowWrap: 'anywhere', '& .MuiAlert-message': { display: 'flex', flexDirection: 'column', gap: 0.5 } }}>
      {lines.map((line, index) => <Box key={index} component="span" className="h5-workflow-warning" data-code={line.code}>{t(line.message)}</Box>)}
    </Alert>
  );
}

// The chip of a run (`Pill`, common.jsx): green for Done, amber for a run that stopped, blue while it goes, grey for "Not run yet".
const TONES = { success: 'success', warning: 'warning', info: 'info', default: 'default' };
const Chip = ({ tone, text }) => <Pill className="h5-workflow-chip" data-tone={tone} tone={TONES[tone] || 'default'} filled={tone === 'success' || tone === 'warning'} label={text} sx={{ maxWidth: '100%' }} />;

// ---- The workflow dialog ----

function WorkflowDialog({ id, engine, onClose, onChanged, held }) {
  const wide = useWide();
  const close = onClose; // <Held> keeps the dialog until it has gone
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ name: '', values: {} });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const answer = await api('GET', `${BASE}/${encodeURIComponent(id)}`);
        if (!live) return;
        setData(answer);
        setForm(formState(answer.workflow));
      } catch (problem) { if (live) { setFailed(true); setError(say(problem)); } }
    })();
    return () => { live = false; };
  }, [id]);
  const workflow = data && data.workflow;
  const dirty = Boolean(workflow) && changed(workflow, form);
  const problem = workflow ? nameProblem(form.name) : '';
  const setValue = (name, value) => setForm(current => ({ ...current, values: { ...current.values, [name]: value } }));

  const save = async event => {
    if (event) event.preventDefault();
    if (!workflow || !dirty || busy) return;
    if (problem) { setError(t(problem)); return; }
    setBusy(true);
    setError('');
    try {
      await api('PATCH', `${BASE}/${encodeURIComponent(id)}`, patchBody(workflow, form));
      onChanged();
      notify(t('Saved'));
      close();
    } catch (failure) { setError(say(failure)); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!workflow || busy) return;
    if (!await confirmAsk({ title: t('Delete this workflow on every device?'), body: [{ raw: workflow.name }], confirmLabel: t('Delete'), destructive: true })) return;
    setBusy(true);
    setError('');
    try {
      await api('DELETE', `${BASE}/${encodeURIComponent(id)}`);
      onChanged();
      notify(t('Deleted'));
      close();
    } catch (failure) { setError(say(failure)); setBusy(false); }
  };
  const copy = async () => {
    if (!data || !data.run_prompt) return;
    notify(t((await copyText(data.run_prompt)) ? 'Copied' : 'Could not copy. Select the text and copy it by hand'));
  };
  const run = () => { if (workflow) openWorkflowRun(window.H5UI, { workflow: withValues(workflow, form), texts: data.texts }); };

  const runs = data && Array.isArray(data.runs) ? data.runs : [];
  const names = workflow && Array.isArray(workflow.vars) ? workflow.vars : [];
  const source = workflow ? sourceLine(workflow, Date.now(), { lang: lang() }) : '';
  return (
    <Dialog
      {...held} onClose={busy ? undefined : close} {...screenDialog(!wide)} fullWidth maxWidth="sm" id="h5-workflow-dialog" aria-labelledby="h5-workflow-title"
      slotProps={{ ...held.slotProps, paper: { component: 'form', noValidate: true, onSubmit: save, sx: wide ? null : { pt: 'env(safe-area-inset-top)', pb: 'env(safe-area-inset-bottom)' } } }}
    >
      <DialogTitle component="div" sx={wide ? undefined : { display: 'flex', alignItems: 'center', gap: 1, px: 0.5, py: 1, borderBottom: 1, borderColor: 'divider' }}>
        {wide ? null : <IconButton id="h5-workflow-close" {...named(t('Close'))} onClick={close} disabled={busy}><Icon name="close" size={22} /></IconButton>}
        <Typography id="h5-workflow-title" variant="h6" component="h2" sx={{ flex: 1, minWidth: 0 }}>{t('Workflow')}</Typography>
      </DialogTitle>
      <DialogContent dividers={wide} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: '20px !important' }}>
        {!workflow ? (failed ? <DialogError id="h5-workflow-error">{error}</DialogError> : <Hint id="h5-workflow-loading">{t('Loading…')}</Hint>) : (
          <>
            <Field id="h5-workflow-name" label="Name" value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} htmlInput={{ maxLength: 200 }} error={Boolean(problem)} helperText={problem ? t(problem) : undefined} />
            <Typography variant="body2" color="text.secondary" component="div" className="h5-workflow-meta" sx={{ mt: -0.5, overflowWrap: 'anywhere' }}>
              <Box component="span" translate="no" sx={MONO}>{workflow.site}</Box>
              {source ? ` · ${t(source)}` : null}
            </Typography>
            {names.length ? (
              <>
                <SubTitle>{t('Inputs')}</SubTitle>
                <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', '& > *': { flex: '1 1 140px', minWidth: 0 } }}>
                  {names.map(item => (
                    <TextField
                      key={item.name} id={`h5-workflow-input-${item.name}`} label={keep(item.label || item.name)} size="small" fullWidth autoComplete="off" className="h5-workflow-input"
                      value={form.values[item.name] === undefined ? '' : form.values[item.name]} onChange={event => setValue(item.name, event.target.value)}
                      slotProps={{ htmlInput: { maxLength: 500, autoCapitalize: 'off', spellCheck: false } }}
                    />
                  ))}
                </Box>
                <Hint sx={{ mt: -0.5 }}>{t('The values a run starts with. You can change them each time you run it. Passwords are never stored: such a step waits for you.')}</Hint>
              </>
            ) : null}
            <SubTitle>{t('Steps')}</SubTitle>
            <Steps workflow={workflow} texts={data.texts} />
            {runs.length ? (
              <>
                <SubTitle>{t('Last runs')}</SubTitle>
                <Box component="ul" className="h5-workflow-runs" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column' }}>
                  {runs.map(item => <RunLine key={item.id} row={runRow(item, { ...options(), thisEngine: engine && engine.instance_id })} />)}
                </Box>
              </>
            ) : null}
            {error ? <DialogError id="h5-workflow-error">{error}</DialogError> : null}
          </>
        )}
      </DialogContent>
      {/* Delete stands apart at the left; at the right the other actions, then Cancel, then Save, on a phone as on a computer. */}
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5, ...(wide ? {} : { borderTop: 1, borderColor: 'divider' }) }}>
        <Button id="h5-workflow-delete" color="error" onClick={remove} disabled={!workflow || busy} sx={{ mr: 'auto' }}>{t('Delete')}</Button>
        <Button id="h5-workflow-copy" onClick={copy} disabled={!workflow || busy}>{t('Copy run prompt')}</Button>
        <Button id="h5-workflow-dialog-run" onClick={run} disabled={!workflow || busy}>{t('Run')}</Button>
        {/* Cancel and Save wrap together on a narrow screen. */}
        <Box sx={{ display: 'flex', gap: 1, ml: 1 }}>
          <Button id="h5-workflow-cancel" onClick={close} disabled={busy}>{t('Cancel')}</Button>
          <Button id="h5-workflow-save" type="submit" variant="contained" disabled={!dirty || busy || Boolean(problem)}>{busy && dirty ? t('Saving…') : t('Save')}</Button>
        </Box>
      </DialogActions>
    </Dialog>
  );
}

function RunLine({ row }) {
  return (
    <Box component="li" className="h5-workflow-run-row" sx={{ display: 'flex', gap: 1, alignItems: 'center', minHeight: 30, py: 0.25, typography: 'body2', flexWrap: 'wrap' }}>
      <Box component="span" className="h5-workflow-run-when" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>{row.when}</Box>
      {row.where ? <Pill label={row.where} translate="no" className="h5-workflow-run-engine" /> : null}
      <Box component="span" translate="no" sx={{ flex: '1 1 8rem', minWidth: 0, overflowWrap: 'anywhere' }}>
        {row.who}{row.reason ? <Box component="span" sx={{ color: 'text.secondary' }}>{row.who ? ' · ' : ''}{row.reason}</Box> : null}
      </Box>
      <Chip tone={row.tone} text={row.text} />
    </Box>
  );
}

// ---- New from a recording ----

// A translated sentence with a device name in it drawn bold (the name is cut out of the translated text, so the word order is the translation's).
function WithName({ text, name }) {
  const at = name ? text.indexOf(name) : -1;
  if (at < 0) return text;
  return <>{text.slice(0, at)}<Box component="b" translate="no" sx={{ fontWeight: 500, color: 'text.primary' }}>{name}</Box>{text.slice(at + name.length)}</>;
}

function NewDialog({ engine, onClose, onCreated, held }) {
  const wide = useWide();
  const [step, setStep] = useState('pick'); // 'pick' | 'preview'
  const [list, setList] = useState(null); // { engine, recordings } once read
  const [picked, setPicked] = useState('');
  const [preview, setPreview] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const now = Date.now();
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const answer = await api('GET', `${BASE}/recordings`);
        if (!live) return;
        const recordings = Array.isArray(answer && answer.recordings) ? answer.recordings : [];
        setList({ engine: (answer && answer.engine) || engine || null, recordings });
        if (recordings.length) setPicked(recordings[0].recording_id);
      } catch (failure) { if (live) { setList({ engine: engine || null, recordings: [] }); setError(say(failure)); } }
    })();
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- read once when the dialog opens
  const device = (list && list.engine && list.engine.name) || (engine && engine.name) || '';
  const recording = list ? list.recordings.find(item => item.recording_id === picked) : null;

  const next = async () => {
    if (!recording || busy) return;
    setBusy(true);
    setError('');
    try {
      const answer = await api('POST', `${BASE}/preview`, { recording_id: recording.recording_id });
      setPreview(answer);
      setName(suggestedName(answer, recording, now, { lang: lang() }));
      setStep('preview');
    } catch (failure) { setError(say(failure)); }
    finally { setBusy(false); }
  };
  const create = async event => {
    if (event) event.preventDefault();
    if (step !== 'preview' || busy) return;
    const problem = nameProblem(name);
    if (problem) { setError(t(problem)); return; }
    setBusy(true);
    setError('');
    try {
      const answer = await api('POST', BASE, { recording_id: recording.recording_id, name: name.trim() });
      onCreated(answer && answer.workflow ? answer.workflow.id : null);
    } catch (failure) { setError(say(failure)); setBusy(false); }
  };

  const wf = preview && preview.workflow;
  const found = wf ? foundInputs(wf) : [];
  // A long form, so it fills the screen on a phone, as the edit form does.
  return (
    <Dialog
      {...held} onClose={busy ? undefined : onClose} {...screenDialog(!wide)} fullWidth maxWidth="sm" id="h5-workflow-new" aria-labelledby="h5-workflow-new-title"
      slotProps={{ ...held.slotProps, paper: { component: 'form', noValidate: true, onSubmit: event => { event.preventDefault(); if (step === 'pick') void next(); else void create(); }, sx: wide ? null : { pt: 'env(safe-area-inset-top)', pb: 'env(safe-area-inset-bottom)' } } }}
    >
      {wide ? <DialogTitle id="h5-workflow-new-title">{t('New workflow from a recording')}</DialogTitle> : (
        // Its own id: MUI would give the row the dialog's `aria-labelledby` id, which the heading inside carries.
        <DialogTitle id="h5-workflow-new-bar" component="div" sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 0.5, py: 1, borderBottom: 1, borderColor: 'divider' }}>
          <IconButton id="h5-workflow-new-close" {...named(t('Close'))} onClick={onClose} disabled={busy}><Icon name="close" size={22} /></IconButton>
          <Typography id="h5-workflow-new-title" variant="h6" component="h2" sx={{ flex: 1, minWidth: 0 }}>{t('New workflow from a recording')}</Typography>
        </DialogTitle>
      )}
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: wide ? '8px !important' : '20px !important' }}>
        {step === 'pick' ? (
          !list ? <Hint id="h5-workflow-new-loading">{t('Loading…')}</Hint> : (
            <>
              <Typography variant="body2" color="text.secondary" id="h5-workflow-new-engine">
                <WithName text={t(device ? `Recordings of the browser paired with ${device}. They are kept 14 days.` : 'Recordings of the browser paired with this device. They are kept 14 days.')} name={device} />
              </Typography>
              {list.recordings.length ? (
                <RadioGroup name="h5-workflow-recording" value={picked} onChange={event => setPicked(event.target.value)} id="h5-workflow-recordings" sx={{ gap: 0.25, mx: -1 }}>
                  {list.recordings.map(item => {
                    const row = recordingRow(item, now, options());
                    return (
                      <FormControlLabel
                        key={item.recording_id} value={item.recording_id} className="h5-workflow-recording" data-recording={item.recording_id}
                        sx={{ m: 0, minHeight: 56, pr: 1, borderRadius: 1, alignItems: 'center', gap: 0.5, ...(picked === item.recording_id ? { bgcolor: 'action.selected' } : null) }}
                        control={<Radio />}
                        label={(
                          <Box sx={{ minWidth: 0 }}>
                            <Typography variant="body1" translate="no" sx={{ ...MONO }}>{row.site || t('A recording')}</Typography>
                            <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>{row.detail}</Typography>
                          </Box>
                        )}
                      />
                    );
                  })}
                </RadioGroup>
              ) : <Hint id="h5-workflow-new-empty">{device ? t(`No recordings on ${keep(device)}`) : t('No recordings on this device')}</Hint>}
              <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>{t('No recording of what you want? Ask an agent session: “record what I do on this page”. It opens the page in its own window, you do the steps, it stops the recording.')}</Typography>
              {error ? <DialogError id="h5-workflow-new-error">{error}</DialogError> : null}
            </>
          )
        ) : (
          <>
            <Field id="h5-workflow-new-name" label="Name" value={name} autoFocus onChange={event => setName(event.target.value)} htmlInput={{ maxLength: 200 }} />
            <SubTitle>{t(`Steps found (${wf ? wf.steps.length : 0})`)}</SubTitle>
            <Steps workflow={wf} texts={preview.texts} />
            {found.length ? (
              <>
                <SubTitle>{t(`Inputs found (${found.length})`)}</SubTitle>
                <Box className="h5-workflow-found" sx={{ typography: 'body2' }}>
                  {found.map(item => (
                    <Box key={item.name} className="h5-workflow-found-row" sx={{ overflowWrap: 'anywhere' }}>
                      <Box component="b" translate="no" sx={{ fontWeight: 500, color: 'primary.main' }}>{item.label}</Box>{' '}
                      <Box component="span" sx={{ color: 'text.secondary' }}>{item.value ? t('starts as') : t('is asked for on each run')}</Box>
                      {item.value ? <>{' '}<Box component="span" translate="no">{item.value}</Box></> : null}
                    </Box>
                  ))}
                </Box>
              </>
            ) : null}
            <Warnings warnings={preview.warnings} />
            {error ? <DialogError id="h5-workflow-new-error">{error}</DialogError> : null}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        {step === 'preview' ? <Button id="h5-workflow-new-back" onClick={() => { setStep('pick'); setError(''); }} disabled={busy}>{t('Back')}</Button> : null}
        <Box sx={{ flex: 1 }} />
        <Button id="h5-workflow-new-cancel" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
        {step === 'pick'
          ? <Button id="h5-workflow-new-next" type="submit" disabled={!recording || busy}>{busy ? t('Reading…') : t('Continue')}</Button>
          : <Button id="h5-workflow-new-create" type="submit" variant="contained" disabled={busy}>{busy ? t('Creating…') : t('Create')}</Button>}
      </DialogActions>
    </Dialog>
  );
}

// ---- The list ----

function Row({ item, engine, onOpen, onRun }) {
  const last = lastRunLine(item.last_run, { ...options(), thisEngine: engine && engine.instance_id });
  const vars = Array.isArray(item.vars) ? item.vars.length : 0;
  return (
    <Box className="h5-workflow-row" data-id={item.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, border: 1, borderColor: 'divider', borderRadius: 1, minHeight: 64, minWidth: 0, '&:hover': { borderColor: 'primary.main' } }}>
      <ButtonBase
        className="h5-workflow-open" onClick={() => onOpen(item.id)}
        sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', gap: 0.5, py: 1.25, pl: 1.75, pr: 0, borderRadius: 1, minHeight: 64 }}
      >
        <Typography variant="subtitle2" component="span" className="h5-workflow-name" translate="no" sx={{ display: 'block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.9375rem' }}>{item.name}</Typography>
        <Typography variant="caption" color="text.secondary" component="span" className="h5-workflow-counts" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 0.75, rowGap: 0.25, alignItems: 'center', maxWidth: '100%' }}>
          <Box component="span" translate="no" className="h5-workflow-site" sx={MONO}>{item.site}</Box>
          <span>{`· ${countText(Number(item.steps) || 0, 'step', 'steps', t)} · ${countText(vars, 'input', 'inputs', t)}`}</span>
        </Typography>
        <Typography variant="caption" color="text.secondary" component="span" className="h5-workflow-last" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 0.75, rowGap: 0.25, alignItems: 'center', maxWidth: '100%' }}>
          <Chip tone={last.tone} text={last.text} />
          {last.when ? <span className="h5-workflow-when">{last.when}{last.where ? <> {'·'} <Box component="span" translate="no">{last.where}</Box></> : null}</span> : null}
        </Typography>
      </ButtonBase>
      <Button className="h5-workflow-run" onClick={() => onRun(item.id)} sx={{ flex: '0 0 auto', mr: 0.5 }}>{t('Run')}</Button>
    </Box>
  );
}

export function BrowserWorkflowsSection({ opened }) {
  const [data, setData] = useState(null);
  const [older, setOlder] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [feedback, tell] = useFeedback();
  const root = useRef(null);
  const reading = useRef(0);
  const load = async (quiet = false) => {
    const mine = ++reading.current;
    try {
      const answer = normalizeList(await api('GET', BASE));
      if (mine === reading.current) { setData(answer); setOlder(false); }
    } catch (failure) {
      if (mine !== reading.current) return;
      if (failure.status === 404) { setOlder(true); setData(normalizeList(null)); } else if (!quiet) tell(say(failure), true);
    }
  };
  useEffect(() => { if (opened) { tell(''); void load(); } }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group is opened
  const running = Boolean(data) && anyRunning(data.workflows);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => {
      const shown = root.current && root.current.offsetParent !== null; // the group of the part is hidden while another group is chosen
      if (shown && !document.hidden) void load(true);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps -- one timer while a run is open
  const list = data ? data.workflows : [];
  const run = async id => {
    tell('');
    try {
      const answer = await api('GET', `${BASE}/${encodeURIComponent(id)}`);
      openWorkflowRun(window.H5UI, { workflow: answer.workflow, texts: answer.texts });
    } catch (failure) { tell(say(failure), true); }
  };
  return (
    <Section id="browser-workflows" title="Browser workflows" aside={<ScopeLabel id="browser-workflows" scope="shared" />}>
      <Box ref={root} id="h5-browser-workflows" aria-busy={data ? 'false' : 'true'} sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        <Hint>{t('Steps recorded in your browser that an agent session runs again, with other input. An agent makes one with tcli browser workflow make, or you make one here from a recording.')}</Hint>
        {!data ? <Hint id="h5-browser-workflows-loading">{t('Loading…')}</Hint> : older ? (
          <Hint id="h5-browser-workflows-older">{t('This device runs an older version without browser workflows; update it first')}</Hint>
        ) : list.length ? list.map(item => <Row key={item.id} item={item} engine={data.engine} onOpen={setOpenId} onRun={run} />) : (
          <Box id="h5-browser-workflows-empty" sx={{ border: 1, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 1, px: 2, py: 2.5, typography: 'body2', color: 'text.secondary' }}>
            {t('No workflows yet. Ask an agent session to record what you do in the browser, then make a workflow from the recording.')}
          </Box>
        )}
        {data && !older ? (
          <Box sx={{ display: 'flex' }}>
            <Button id="h5-browser-workflows-new" variant="outlined" onClick={() => setCreating(true)}>{t('New from a recording')}</Button>
          </Box>
        ) : null}
      </Box>
      <Feedback id="h5-browser-workflows-feedback" feedback={feedback} />
      <Held value={openId}>{(id, held) => <WorkflowDialog id={id} engine={data && data.engine} onClose={() => setOpenId(null)} onChanged={() => void load()} held={held} />}</Held>
      <Held value={creating}>{(shown, held) => <NewDialog engine={data && data.engine} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); void load(); if (id) setOpenId(id); }} held={held} />}</Held>
    </Section>
  );
}
