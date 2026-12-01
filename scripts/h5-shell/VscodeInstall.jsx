import { useEffect, useId, useRef, useState } from 'react';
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
import { api, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { KIND_LABELS, versionText } from './market-model.mjs';
import {
  engineName, installBody, installOutcome, normalizeVscodeStatus, retryChoice, runningRows, targetLabel, vscodeActionLabel, vscodeButton, vscodeChoices,
  vscodeFailure, vscodeLine, vscodeUrl,
} from './vscode-install-model.mjs';

// "Install into VS Code" for a plugin of kind `vscode` ("Installing into VS Code" in docs/design/vscode-extension-plugin.md; the page in "Plugins tabs and
// Marketplace" in docs/design/page-attention.md). A second, explicit step after the plugin is in place: a status line, one outlined button (the card of the
// Marketplace, a row's page in Installed) and a dialog with the choice of the place. It asks the engine of the open Marketplace: GET|POST
// /api/attention/market/plugins/:name/vscode, or the page server's proxy /api/remote-servers/:id/attention/market/plugins/:name/vscode for a linked engine
// (vscode-install-model.mjs vscodeUrl). The status is read when the card is drawn and again after every install (and when `stamp` changes: the list was read
// again), so it is never stale. `engine`: { remote, id, name, supported } (the page's own engine by default; `supported` false: an older linked engine).

const LOCAL = { remote: false, id: '', name: '', supported: true };
const TONES = { default: 'text.secondary', primary: 'primary.main', success: 'success.main', warning: 'warning.main', error: 'error.main' };

// The name of this page's own engine ("T01"), read once from GET /api/system/version; '' while unknown or on an older server.
let ownName = null;
function useOwnEngineName(engine, wanted) {
  const [name, setName] = useState(ownName || '');
  useEffect(() => {
    if (engine.remote || !wanted || ownName !== null) return undefined;
    let live = true;
    api('GET', '/api/system/version').then(data => { ownName = (data && typeof data.engine_name === 'string' && data.engine_name) || ''; if (live) setName(ownName); }).catch(() => { ownName = ''; });
    return () => { live = false; };
  }, [engine.remote, wanted]);
  return engine.remote ? engine.name : name;
}

// One place of the dialog while it runs or after: an icon (the place, a spinner, a tick or a cross), its name and a line under it.
function PlaceRow({ target, icon, title, line, tone = 'default' }) {
  return (
    <Box className="h5-vscode-row" data-target={target} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
      <Box sx={{ flex: '0 0 auto', display: 'inline-flex', pt: 0.25, color: TONES[tone] }}>{icon}</Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body1" component="div" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        <Typography variant="caption" component="div" className="h5-vscode-row-line" color={TONES[tone]} sx={{ overflowWrap: 'anywhere' }}>{line}</Typography>
      </Box>
    </Box>
  );
}
const placeIcon = target => <Icon name={target === 'desktop' ? 'desktop' : 'globe'} size={20} />;

function NotFound({ name }) {
  return (
    <Alert id="h5-vscode-notfound" severity="warning" icon={<Icon name="warning" size={20} />} sx={{ overflowWrap: 'anywhere' }}>
      <AlertTitle>{t('VS Code (code) not found')}</AlertTitle>
      <Typography variant="body2" component="p" sx={{ m: 0 }}>
        {t('T-Agent installs the extension with the')} <Box component="code" sx={{ fontFamily: 'monospace' }}>code</Box> {t('command, and')} {name} {t('has none, so nothing was installed.')}
      </Typography>
      <Typography variant="subtitle2" component="p" sx={{ mt: 1, mb: 0.5 }}>{`${t('What to do on')} ${name}`}</Typography>
      <Box component="ol" sx={{ m: 0, pl: 2.5, typography: 'body2' }}>
        <li>{t('Install VS Code if it is not there.')}</li>
        <li>{t('In VS Code run')} <Box component="code" sx={{ fontFamily: 'monospace' }}>Shell Command: Install &#39;code&#39; command in PATH</Box>.</li>
        <li>{t('Or start T-Agent with')} <Box component="code" sx={{ fontFamily: 'monospace' }}>VSCODE_CLI_PATH</Box> {t('set to the command.')}</li>
      </Box>
    </Alert>
  );
}

function ResultBody({ outcome, engine }) {
  const name = engineName(engine);
  const rows = outcome.rows.map(row => (
    <PlaceRow key={row.target} target={row.target} icon={<Icon name={row.ok ? 'check' : 'closeCircle'} size={20} />} title={t(targetLabel(row.target, engine))}
      line={t(row.text)} tone={row.ok ? 'success' : 'error'} />
  ));
  const kind = outcome.kind;
  if (kind === 'no-cli') return <NotFound name={name} />;
  if (kind === 'invalid') {
    return (
      <Alert id="h5-vscode-invalid" severity="error" icon={<Icon name="closeCircle" size={20} />} sx={{ overflowWrap: 'anywhere' }}>
        <AlertTitle>{t('The extension is not valid')}</AlertTitle>
        <Typography variant="body2" component="p" sx={{ m: 0 }}>{t('The extension in this plugin cannot be packed:')} <span translate="no">{outcome.message}</span> {t('Fix or update the plugin, then try again.')}</Typography>
        <Typography variant="caption" component="p" sx={{ mt: 0.5, mb: 0 }}><Box component="code" sx={{ fontFamily: 'monospace' }}>{outcome.code}</Box> · {t('nothing was run')}</Typography>
      </Alert>
    );
  }
  if (kind === 'unsupported') return <Alert id="h5-vscode-unsupported" severity="error" icon={<Icon name="closeCircle" size={20} />}>{t(`${name} needs an update first`)}</Alert>;
  if (kind === 'error') return <Alert id="h5-vscode-error" severity="error" icon={<Icon name="closeCircle" size={20} />} sx={{ overflowWrap: 'anywhere' }}>{`${t('Failed')}: ${outcome.message ? t(outcome.message) : t(outcome.code || 'Unknown error')}`}</Alert>;
  return (
    <>
      {rows}
      {outcome.reload ? <Alert id="h5-vscode-reload" severity="info" icon={<Icon name="infoCircle" size={20} />}>{t('VS Code in the browser needs a page reload to see the new extension.')}</Alert> : null}
      {kind === 'partial' ? (
        <Alert id="h5-vscode-partial" severity="warning" icon={<Icon name="warning" size={20} />}>
          <AlertTitle>{t(`Installed in ${outcome.rows.filter(row => row.ok).length} of ${outcome.rows.length}`)}</AlertTitle>
          {t(outcome.failed[0] === 'web' ? 'The browser VS Code was not changed. Try again runs only the one that failed.' : 'The desktop VS Code was not changed. Try again runs only the one that failed.')}
        </Alert>
      ) : null}
      {kind === 'failed' ? (
        <Alert id="h5-vscode-failed" severity="error" icon={<Icon name="closeCircle" size={20} />}>
          <AlertTitle>{t('The install failed')}</AlertTitle>
          {outcome.rows.length ? t('Nothing was installed. The messages above come from VS Code as they are.') : (outcome.message ? t(outcome.message) : t('Nothing was installed.'))}
        </Alert>
      ) : null}
    </>
  );
}

// The dialog. `status` is the page's reading of the plugin (so the choices show what each place has); `onRecheck` reads it again (Check again);
// `onFinished` is called when an install ended, whatever the outcome, so the line and the button read the status again.
function VscodeDialog({ open, entry, engine, status, onClose, onRecheck, onFinished }) {
  const titleId = useId();
  const [choice, setChoice] = useState('both');
  const [phase, setPhase] = useState('choose'); // 'choose' | 'running' | 'result'
  const [running, setRunning] = useState([]);
  const [outcome, setOutcome] = useState(null);
  const [checking, setChecking] = useState(false);
  const live = useRef(true);
  const name = useOwnEngineName(engine, open);
  const shown = engine.remote ? engine : { ...engine, name };
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { if (open) { setChoice('both'); setPhase('choose'); setOutcome(null); setRunning([]); } }, [open]);
  const unavailable = status && status.state === 'no-cli';
  const run = async which => {
    setPhase('running'); setRunning(runningRows(which));
    let result;
    try { result = installOutcome({ data: await api('POST', vscodeUrl(engine, entry.name), installBody(which)) }); }
    catch (failure) { result = installOutcome({ error: failure }); }
    if (!live.current) return;
    setOutcome(result); setPhase('result');
    onFinished();
  };
  const recheck = async () => {
    setChecking(true);
    try { await onRecheck(); setPhase('choose'); setOutcome(null); } finally { if (live.current) setChecking(false); }
  };
  const busy = phase === 'running';
  const choices = vscodeChoices(status, shown);
  const where = name || (engine.remote ? engine.name : '');
  const done = phase === 'result' && outcome.kind === 'done';
  const retry = phase === 'result' && ['partial', 'failed', 'error'].includes(outcome.kind);
  const notFound = (phase === 'result' && outcome.kind === 'no-cli') || (phase === 'choose' && unavailable);
  return (
    <Dialog id="h5-vscode-dialog" open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t('Install into VS Code')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
            <Box component="strong" translate="no" sx={{ overflowWrap: 'anywhere' }}>{entry.name}</Box>
            <Typography variant="caption" component="span" color="text.secondary" translate="no">{versionText(entry)}</Typography>
            <Typography variant="caption" component="span" color="text.secondary">{t(KIND_LABELS[entry.kind] || KIND_LABELS.vscode)}</Typography>
          </Box>
          <Typography id="h5-vscode-engine" variant="caption" color="text.secondary">{where ? t(`On ${where} · the engine of this Marketplace`) : t('On this computer · the engine of this Marketplace')}</Typography>
        </Box>
        {phase === 'choose' && !unavailable ? (
          <>
            <Typography variant="overline" component="div" color="text.secondary" id="h5-vscode-into">{t('Install into')}</Typography>
            <RadioGroup id="h5-vscode-choices" aria-labelledby="h5-vscode-into" value={choice} onChange={event => setChoice(event.target.value)} sx={{ gap: 1 }}>
              {choices.map(item => (
                <FormControlLabel
                  key={item.value} value={item.value} control={<Radio size="small" inputProps={{ 'data-value': item.value }} />}
                  sx={{ alignItems: 'flex-start', mx: 0, '& .MuiRadio-root': { mt: -0.75, ml: -1 } }}
                  label={<Box><Box sx={{ typography: 'body1' }}>{t(item.label)}</Box>
                    {item.caption ? <Box className="h5-vscode-caption" sx={{ typography: 'caption', color: 'text.secondary' }}>{t(item.caption)}</Box> : null}</Box>}
                />
              ))}
            </RadioGroup>
          </>
        ) : null}
        {phase === 'choose' && unavailable ? <NotFound name={engineName(shown)} /> : null}
        {phase === 'running' ? running.map(row => (
          <PlaceRow key={row.target} target={row.target}
            icon={row.active ? <CircularProgress size={20} thickness={5} aria-hidden="true" /> : placeIcon(row.target)}
            title={t(targetLabel(row.target, shown))} line={t(row.text)} tone={row.active ? 'primary' : 'default'} />
        )) : null}
        {phase === 'result' && !notFound ? <ResultBody outcome={outcome} engine={shown} /> : null}
        {phase === 'result' && notFound ? <NotFound name={engineName(shown)} /> : null}
      </DialogContent>
      <DialogActions>
        {phase === 'choose' ? (
          <>
            <Button onClick={onClose}>{t('Cancel')}</Button>
            {unavailable
              ? <Button id="h5-vscode-recheck" variant="contained" disabled={checking} onClick={() => void recheck()}>{t('Check again')}</Button>
              : <Button id="h5-vscode-run" variant="contained" onClick={() => void run(choice)}>{t(vscodeActionLabel(status))}</Button>}
          </>
        ) : null}
        {phase === 'running' ? (
          <>
            <Button disabled>{t('Cancel')}</Button>
            <Button id="h5-vscode-run" variant="contained" disabled startIcon={<CircularProgress size={16} thickness={5} color="inherit" aria-hidden="true" />}>{t('Installing…')}</Button>
          </>
        ) : null}
        {done ? <Button id="h5-vscode-done" onClick={onClose}>{t('Done')}</Button> : null}
        {retry ? (
          <>
            <Button onClick={onClose}>{t('Close')}</Button>
            <Button id="h5-vscode-retry" variant="contained" onClick={() => void run(outcome.kind === 'error' ? choice : retryChoice(outcome))}>{t('Try again')}</Button>
          </>
        ) : null}
        {phase === 'result' && notFound ? (
          <>
            <Button onClick={onClose}>{t('Close')}</Button>
            <Button id="h5-vscode-recheck" variant="contained" disabled={checking} onClick={() => void recheck()}>{t('Check again')}</Button>
          </>
        ) : null}
        {phase === 'result' && !done && !retry && !notFound ? <Button onClick={onClose}>{t('Close')}</Button> : null}
      </DialogActions>
    </Dialog>
  );
}

// The status of one plugin on an engine, read when the plugin, the engine or `stamp` changes: [status, read]. `status` is null while it is on its way.
function useVscodeStatus(entry, engine, stamp) {
  const [status, setStatus] = useState(null);
  const seq = useRef(0);
  const supported = engine.supported !== false;
  const read = async () => {
    const run = ++seq.current;
    let next;
    try { next = normalizeVscodeStatus(await api('GET', vscodeUrl(engine, entry.name))); } catch (failure) { next = vscodeFailure(failure); }
    if (run === seq.current) setStatus(next);
    return next;
  };
  useEffect(() => { if (supported) { setStatus(null); void read(); } return () => { seq.current += 1; }; }, [entry.name, engine.remote, engine.id, supported, stamp]); // eslint-disable-line react-hooks/exhaustive-deps -- read again per plugin, engine and list
  return [status, read];
}

function Line({ line }) {
  return (
    <Box className="h5-vscode-line" data-state={line.key} role="status" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, color: TONES[line.tone], minWidth: 0 }}>
      {line.key === 'checking' ? <CircularProgress size={16} thickness={5} aria-hidden="true" color="inherit" /> : <Icon name={line.icon} size={16} />}
      <Typography variant="body2" component="span" className="h5-vscode-line-text" color="inherit" sx={{ overflowWrap: 'anywhere' }}>{t(line.text)}</Typography>
    </Box>
  );
}

// The one line of a row of the Installed tab ("Installed 0.3.1 in VS Code"): phrasing content, so it can sit inside the row's button.
export function VscodeRowLine({ entry, engine = LOCAL, stamp = 0 }) {
  const [status] = useVscodeStatus(entry, engine, stamp);
  const line = vscodeLine(status, { row: true });
  return <Typography variant="body2" component="span" className="h5-vscode-row-status" data-state={line.key} color={TONES[line.tone]} sx={{ overflowWrap: 'anywhere' }}>{t(line.text)}</Typography>;
}

// The status line and the button of one plugin. `row`: the wording of the Installed tab ("Installed 0.3.1 in VS Code"). `onChanged`: an install ended
// (a place now has the extension).
export default function VscodeInstall({ entry, engine = LOCAL, stamp = 0, row = false, onChanged }) {
  const [status, read] = useVscodeStatus(entry, engine, stamp);
  const [open, setOpen] = useState(false);
  const reasonId = useId();
  const supported = engine.supported !== false;
  const line = vscodeLine(status, { row });
  const button = vscodeButton(status, engine);
  const label = t(button.label);
  return (
    <Box className="h5-vscode" data-name={entry.name} data-state={supported ? line.key : 'unsupported'} sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, alignItems: 'flex-start', minWidth: 0 }}>
      {supported ? <Line line={line} /> : null}
      <Box component="span" title={button.disabled ? t(button.reason) : undefined} sx={{ display: 'inline-flex' }}>
        <Button
          size="small" variant="outlined" className="h5-vscode-button" disabled={button.disabled} startIcon={<Icon name="code" size={18} />}
          aria-describedby={button.disabled ? reasonId : undefined} title={button.disabled ? t(button.reason) : undefined} onClick={() => setOpen(true)}
        >{label}</Button>
      </Box>
      {button.disabled ? (
        <Box id={reasonId} className="h5-vscode-reason" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, color: 'text.secondary' }}>
          <Icon name="infoCircle" size={16} /><Typography variant="caption">{t(button.reason)}</Typography>
        </Box>
      ) : null}
      {open ? (
        <VscodeDialog
          open entry={entry} engine={engine} status={status} onClose={() => setOpen(false)}
          onRecheck={read}
          onFinished={() => { void read(); if (onChanged) onChanged(); }}
        />
      ) : null}
    </Box>
  );
}
