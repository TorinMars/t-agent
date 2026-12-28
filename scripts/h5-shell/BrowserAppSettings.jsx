import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Link from '@mui/material/Link';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { api, keep, t, tfill } from './common.jsx';
import { Feedback, Hint, Section, SwitchRow, useFeedback } from './Form.jsx';
import { LocalOnly } from './DeviceTarget.jsx';
import { copyText } from './copy-text.mjs';
import { countdownText, secondsLeft } from './plugins-model.mjs';
import { agoText, defaultBody, defaultChoice, linkedChoices, newlyPaired, normalizeStatus, pairCodeText } from './browser-ext-model.mjs';
import { BrowserRow, RemoveDialog, RenameDialog, readStatus, say } from './BrowserExtSettings.jsx';

// "T-Agent Browser" in the page of the Browser app (item 2.7 of t-browser's docs/design/browser-app.md; "The settings of the app" in docs/design/browser-app-engine-connection.md): the app as a second kind
// of paired browser next to the Chrome extension. Three parts of the app's page, all about this computer (the app is a program on the computer that runs this T-Agent, so a linked device's
// own page has its own):
//   browser-app          the app's pairing state: its paired rows (Rename, Remove), "Pair T-Agent Browser" (POST /app-pairing-file: the app reads the one-time file in the data folder), a typed
//                        code as the fallback (POST /pair-code, the code the extension's options page takes too), and plain text when the app is not installed
//   browser-app-default  "Agent sessions use": Chrome extension, T-Agent Browser or the newest that connected, saved at once (PUT /default, browser_default_v1)
//   browser-app-profile  the app card: where its profile folder is, that it stays on this computer, and that the app is installed and updated from
//                        its own repository (docs/design/browser-app-updates.md)
//   browser-app-remote   "Other computers": the switch that lets linked computers use this computer's T-Agent Browser, and who used it last
//                        (docs/design/browser-app-remote.md). "Agent sessions use" also lists those computers' browsers (GET /linked).
// Each part reads GET /api/browser-ext when the page opens; an older server (404) shows nothing.
const BASE = '/api/browser-ext';
const REPOSITORY = 'https://github.com/TorinMars/t-browser';

function useStatus(opened) {
  const [status, setStatus] = useState(null);
  const [supported, setSupported] = useState(true);
  const [feedback, sayLine] = useFeedback();
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const load = async () => {
    try {
      const next = normalizeStatus(await readStatus());
      if (alive.current) { setStatus(next); setSupported(true); }
      return next;
    } catch (error) {
      if (!alive.current) return null;
      if (error.status === 404) setSupported(false);
      else sayLine(say(error), true);
      return null;
    }
  };
  useEffect(() => { if (opened) { sayLine(''); void load(); } }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the page opens
  return { status, supported, load, feedback, sayLine };
}

// The typed code, for a program that cannot read the pairing file: the same code the extension takes.
function CodeLine({ made, left }) {
  const expired = left <= 0;
  return (
    <Box id="h5-browser-app-code-box" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <Box id="h5-browser-app-code" translate="no" aria-label={t('Pairing code')} sx={{ typography: 'h5', fontWeight: 700, letterSpacing: 3, fontFamily: 'monospace', opacity: expired ? 0.4 : 1 }}>{pairCodeText(made.code)}</Box>
      <Typography id="h5-browser-app-code-left" role="timer" variant="body2" color={expired ? 'error' : 'text.secondary'}>{expired ? t('The code expired') : `${t('Valid for')} ${countdownText(left)}`}</Typography>
    </Box>
  );
}

function AppPairing({ status, load, sayLine }) {
  const [state, setState] = useState(null); // { file: bool, expiresAt, code? }
  const [left, setLeft] = useState(0);
  const [paired, setPaired] = useState('');
  const [busy, setBusy] = useState(false);
  const known = useRef([]);
  const watching = Boolean(state);
  useEffect(() => {
    if (!state) return undefined;
    const timer = setInterval(async () => {
      setLeft(secondsLeft(state.expiresAt));
      const now = await load();
      const fresh = now ? newlyPaired(known.current, now.browsers.filter(browser => browser.kind === 'app')) : null;
      if (fresh) { known.current.push(fresh.browser_id); setPaired(fresh.name); setState(null); }
    }, 1000);
    return () => clearInterval(timer);
  }, [watching, state && state.expiresAt]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const begin = async (path, extra) => {
    setBusy(true); setPaired('');
    try {
      known.current = status.browsers.map(browser => browser.browser_id);
      const made = await api('POST', `${BASE}/${path}`, extra || {});
      const expiresAt = new Date(Date.now() + made.expires_in_seconds * 1000).toISOString();
      setState({ file: path === 'app-pairing-file', expiresAt, code: made.code });
      setLeft(secondsLeft(expiresAt));
    } catch (failed) { sayLine(say(failed), true); setState(null); }
    finally { setBusy(false); }
  };
  const expired = Boolean(state) && left <= 0;
  return (
    <Box id="h5-browser-app-pair" sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <Button id="h5-browser-app-pair-button" variant="contained" disabled={busy} onClick={() => void begin('app-pairing-file')}>{t('Pair T-Agent Browser')}</Button>
        <Button id="h5-browser-app-code-button" disabled={busy} onClick={() => void begin('pair-code', { kind: 'app' })}>{t('Use a typed code instead')}</Button>
      </Box>
      {state && state.file ? (
        <Typography id="h5-browser-app-file-note" role="status" variant="body2" color={expired ? 'error' : 'text.secondary'}>
          {expired ? t('The code expired') : `${t('Open T-Agent Browser now. It pairs by itself.')} ${t('Valid for')} ${countdownText(left)}`}
        </Typography>
      ) : null}
      {state && !state.file ? <CodeLine made={state} left={left} /> : null}
      {state && !state.file ? <Hint>{t('Enter this code in T-Agent Browser when it asks to pair.')}</Hint> : null}
      {paired ? <Typography id="h5-browser-app-paired" role="status" variant="body2">{t('Paired:')} <span translate="no">{paired}</span></Typography> : null}
    </Box>
  );
}

function BrowserAppPart({ opened }) {
  const { status, supported, load, feedback, sayLine } = useStatus(opened);
  const [renaming, setRenaming] = useState(null);
  const [removing, setRemoving] = useState(null);
  if (!supported || (!status && !feedback.message)) return <span id="h5-browser-app" hidden />;
  if (!status) return <Section id="browser-app" title="T-Agent Browser"><Feedback id="h5-browser-app-feedback" feedback={feedback} /></Section>;
  const apps = status.browsers.filter(browser => browser.kind === 'app');
  const known = status.appInstalled || apps.length > 0;
  return (
    <Section id="browser-app" title="T-Agent Browser">
      <LocalOnly id="h5-browser-app-remote">
        <Box id="h5-browser-app" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0, '& > .h5-setting-hint:first-of-type': { mt: -0.75 } }}>
          <Hint>{t('The browser app of T-Agent for this computer. Agent sessions can use it like the Chrome extension, with the same permissions.')}</Hint>
          {apps.length ? (
            <Box component="ul" id="h5-browser-app-list" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
              {apps.map(browser => <BrowserRow key={browser.browser_id} browser={browser} onRename={() => setRenaming(browser)} onRemove={() => setRemoving(browser)} />)}
            </Box>
          ) : <Hint id="h5-browser-app-empty">{t(known ? 'T-Agent Browser is not paired yet.' : 'T-Agent Browser is not installed on this computer.')}</Hint>}
          {known ? <AppPairing status={status} load={load} sayLine={sayLine} /> : null}
          <Feedback id="h5-browser-app-feedback" feedback={feedback} />
        </Box>
        <RenameDialog browser={renaming} onClose={() => setRenaming(null)} onDone={() => { setRenaming(null); sayLine('Saved'); void load(); }} />
        <RemoveDialog browser={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); sayLine('Removed'); void load(); }} />
      </LocalOnly>
    </Section>
  );
}

const CHOICES = [
  ['extension', 'Chrome extension', null],
  ['app', 'T-Agent Browser', null],
  ['newest', 'The newest one that connected', 'The default: the browser of this computer that connected last.'],
];

// One browser of a linked computer as a radio: its state at the right, and why it cannot be chosen.
function LinkedChoice({ item, busy, chosen }) {
  const refused = item.state === 'not_allowed';
  return (
    <FormControlLabel
      value={item.value} disabled={busy || (refused && !chosen)} data-choice={item.value} data-state={item.state} control={<Radio />} sx={{ minHeight: 44, m: 0, '& .MuiFormControlLabel-label': { flex: 1, minWidth: 0 } }}
      label={<Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Box component="span" sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <Typography variant="body1" component="span" sx={{ overflowWrap: 'anywhere' }}>{tfill('T-Agent Browser on {1}', keep(item.computer))}</Typography>
          {refused ? <Typography variant="caption" component="span" color="text.secondary">{tfill('Not allowed on {1}', keep(item.computer))}</Typography> : null}
        </Box>
        {refused ? null : <Typography variant="caption" component="span" sx={{ flexShrink: 0, color: item.state === 'online' ? 'success.main' : 'text.secondary' }}>{t(item.state === 'online' ? 'Online' : 'Offline')}</Typography>}
      </Box>}
    />
  );
}

function BrowserAppDefaultPart({ opened }) {
  const { status, supported, load, feedback, sayLine } = useStatus(opened);
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState(null);
  const [computers, setComputers] = useState([]);
  useEffect(() => { if (status) setValue(defaultChoice(status.defaultKind, status.defaultComputer)); }, [status]);
  const ready = Boolean(status);
  useEffect(() => {
    // Asked only once the status answered, so a server without these routes gets one request. A server without /linked has no linked browsers.
    if (!opened || !ready) return undefined;
    let live = true;
    api('GET', `${BASE}/linked`).then(answer => { if (live) setComputers((answer && answer.computers) || []); }, () => {});
    return () => { live = false; };
  }, [opened, ready]);
  if (!supported || !status) return <span id="h5-browser-app-default" hidden />;
  const { choices, older } = linkedChoices(computers, status.defaultComputer);
  if (!(status.appInstalled || choices.length || status.browsers.some(browser => browser.kind === 'app'))) return <span id="h5-browser-app-default" hidden />;
  const choose = async choice => {
    const before = value;
    setValue(choice); setBusy(true);
    try { await api('PUT', `${BASE}/default`, defaultBody(choice)); sayLine('Saved'); void load(); }
    catch (failed) { setValue(before); sayLine(say(failed), true); }
    finally { setBusy(false); }
  };
  // A browser of this computer says whether it is connected only when linked ones are listed beside it.
  const stateOf = id => (choices.length && id !== 'newest' ? (status.browsers.some(browser => browser.kind === id && browser.online) ? 'Online' : 'Offline') : null);
  const chosen = choices.find(item => item.value === value) || null;
  const refused = choices.filter(item => item.state === 'not_allowed');
  return (
    <Section id="browser-app-default" title="Agent sessions use">
      <LocalOnly id="h5-browser-app-default-remote">
        <Hint>{t('Which browser a session on this computer uses when both the Chrome extension and T-Agent Browser are connected. A command that names a browser still goes there.')}</Hint>
        <RadioGroup id="h5-browser-app-default-group" aria-label={t('Agent sessions use')} value={value || 'newest'} onChange={event => void choose(event.target.value)} sx={{ gap: 0 }}>
          {CHOICES.map(([id, label, note]) => (
            <FormControlLabel
              key={id} value={id} disabled={busy} data-choice={id} control={<Radio />} sx={{ minHeight: 44, m: 0, '& .MuiFormControlLabel-label': { flex: 1, minWidth: 0 } }}
              label={<Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box component="span" sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <Typography variant="body1" component="span">{t(label)}</Typography>
                  {note ? <Typography variant="caption" component="span" color="text.secondary">{t(note)}</Typography> : null}
                </Box>
                {stateOf(id) ? <Typography variant="caption" component="span" sx={{ flexShrink: 0, color: stateOf(id) === 'Online' ? 'success.main' : 'text.secondary' }}>{t(stateOf(id))}</Typography> : null}
              </Box>}
            />
          ))}
          {choices.map(item => <LinkedChoice key={item.value} item={item} busy={busy} chosen={item.value === value} />)}
        </RadioGroup>
        {chosen && chosen.state === 'offline' ? <Typography id="h5-browser-app-default-unreachable" role="alert" variant="body2" color="error">{tfill('{1} cannot be reached. Browser commands in sessions fail; no other browser is used.', keep(chosen.computer))}</Typography> : null}
        {chosen && chosen.state === 'online' ? <Hint id="h5-browser-app-default-across">{tfill('What needs your OK can be answered here and in the browser on {1}. Uploads, downloads, recordings and workflows do not work across computers.', keep(chosen.computer))}</Hint> : null}
        {refused.map(item => <Hint key={item.value}>{tfill('To use it, open the settings page of {1} and turn on the switch in “Browser extension”, under “Other computers”.', keep(item.computer))}</Hint>)}
        {older.map(name => <Hint key={name}>{tfill('{1} runs an older version of T-Agent: update it to use its browser here.', keep(name))}</Hint>)}
        <Feedback id="h5-browser-app-default-feedback" feedback={feedback} />
      </LocalOnly>
    </Section>
  );
}

function BrowserAppRemotePart({ opened }) {
  const { status, supported, load, feedback, sayLine } = useStatus(opened);
  const [busy, setBusy] = useState(false);
  if (!supported || !status || !status.remoteAccess) return <span id="h5-browser-app-remote" hidden />;
  const { enabled, lastUse } = status.remoteAccess;
  // Only a computer that has the app has something to share; a switch left on is always shown.
  if (!(enabled || status.appInstalled || status.browsers.some(browser => browser.kind === 'app'))) return <span id="h5-browser-app-remote" hidden />;
  const flip = async next => {
    setBusy(true);
    try { await api('PUT', `${BASE}/remote-access`, { enabled: next }); sayLine('Saved'); await load(); }
    catch (failed) { sayLine(say(failed), true); }
    finally { setBusy(false); }
  };
  return (
    <Section id="browser-app-remote" title="Other computers">
      <LocalOnly id="h5-browser-app-remote-other">
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <SwitchRow id="h5-browser-remote-row" inputId="h5-browser-remote-switch" label={t('Let my other computers use this browser')} checked={enabled} disabled={busy} onChange={next => void flip(next)} />
          {enabled && lastUse ? (
            <Typography id="h5-browser-remote-last" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {tfill('Last used: {1} · session “{2}” · {3}', keep(lastUse.computer), keep(lastUse.session), agoText(lastUse.at, { t, tf: tfill }))}
            </Typography>
          ) : null}
          <Hint>{t('Agent sessions on linked computers can open and act on pages in this browser, including sites you are signed in to.')}</Hint>
          <Feedback id="h5-browser-app-remote-feedback" feedback={feedback} />
        </Box>
      </LocalOnly>
    </Section>
  );
}

function BrowserAppProfilePart({ opened }) {
  const { status, supported } = useStatus(opened);
  const [copied, setCopied] = useState(false);
  if (!supported || !status || !status.appInstalled) return <span id="h5-browser-app-profile" hidden />;
  return (
    <Section id="browser-app-profile" title="T-Agent Browser data">
      <LocalOnly id="h5-browser-app-profile-remote">
        <Hint>{t('Cookies, history, bookmarks and saved logins of T-Agent Browser stay on this computer. They are not synced and not sent to other devices.')}</Hint>
        <Typography id="h5-browser-app-source" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {t('T-Agent Browser is installed and updated from its own repository:')} <Link href={REPOSITORY} target="_blank" rel="noopener noreferrer" translate="no">{REPOSITORY}</Link>
        </Typography>
        {status.appProfileDir ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
            <Typography variant="body2" color="text.secondary">{t('Profile folder')}</Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
              <Box component="code" id="h5-browser-app-profile-dir" translate="no" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', userSelect: 'all', typography: 'body2', fontFamily: 'monospace', px: 1, py: 0.75, borderRadius: 1, bgcolor: 'action.hover' }}>{status.appProfileDir}</Box>
              <Button id="h5-browser-app-profile-copy" size="small" sx={{ flexShrink: 0 }} onClick={async () => setCopied(await copyText(status.appProfileDir))}>{copied ? t('Copied') : t('Copy')}</Button>
            </Box>
          </Box>
        ) : null}
      </LocalOnly>
    </Section>
  );
}

export const BrowserAppSection = props => <BrowserAppPart {...props} />;
export const BrowserAppDefaultSection = props => <BrowserAppDefaultPart {...props} />;
export const BrowserAppRemoteSection = props => <BrowserAppRemotePart {...props} />;
export const BrowserAppProfileSection = props => <BrowserAppProfilePart {...props} />;
