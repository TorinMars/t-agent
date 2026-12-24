import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Radio from '@mui/material/Radio';
import Select from '@mui/material/Select';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import searchEngines from '../main/search-engines.js';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { PageShell } from './PageShell.jsx';

const { ENGINES, CUSTOM, checkCustomUrl } = searchEngines;
const CHOICES = [...ENGINES, { id: CUSTOM, name: 'Custom' }];

function Section({ id, title, children }) {
  return (
    <Paper variant="outlined" component="section" aria-labelledby={id} sx={{ pt: 2, pb: 1, mb: 2 }}>
      <Typography id={id} variant="subtitle1" component="h2" sx={{ px: 2, pb: 1 }}>{title}</Typography>
      <List disablePadding>{children}</List>
    </Paper>
  );
}

// A row with its control at the right end.
function Row({ id, primary, secondary, children }) {
  return (
    <ListItem id={id} sx={{ gap: 2, minHeight: 56, py: 1 }}>
      <ListItemText primary={primary} secondary={secondary} secondaryTypographyProps={{ sx: { wordBreak: 'break-all' } }} sx={{ flex: 1 }} />
      <Box sx={{ flex: 'none', display: 'flex', gap: 1, alignItems: 'center' }}>{children}</Box>
    </ListItem>
  );
}

// A switch takes effect at once; the whole row presses it.
function SwitchRow({ id, primary, secondary, checked, onChange }) {
  return (
    <ListItemButton id={id} onClick={() => onChange(!checked)} sx={{ gap: 2, minHeight: 56, py: 1 }}>
      <ListItemText primary={primary} secondary={secondary} />
      <Switch edge="end" checked={checked} tabIndex={-1} disableRipple inputProps={{ 'aria-labelledby': id }} />
    </ListItemButton>
  );
}

function Choice({ id, label, value, options, onChange }) {
  return (
    <Select id={id} size="small" value={value} onChange={event => onChange(event.target.value)} inputProps={{ 'aria-label': label }} sx={{ minWidth: 240 }}>
      {options.map(option => <MenuItem key={option.value} value={option.value} translate={option.plain ? 'no' : undefined}>{option.label}</MenuItem>)}
    </Select>
  );
}

// A row that goes somewhere.
function LinkRow({ id, primary, onClick }) {
  return (
    <ListItemButton id={id} onClick={onClick} sx={{ minHeight: 48 }}>
      <ListItemText primary={primary} />
      <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name="keyArrowRight" size={20} /></Box>
    </ListItemButton>
  );
}

// tagent-browser://settings. Every switch and choice takes effect at once; the main process checks every change again.
export function Settings({ api }) {
  const [state, setState] = useState(null);
  const [picked, setPicked] = useState(null); // the engine row that is marked
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState(null); // how many lines the last Copy took

  const show = useCallback(next => { setState(next); setPicked(next.search.engine); setUrl(next.search.customUrl); }, []);
  const load = useCallback(() => api.settings.state().then(show).catch(() => setError('The settings cannot be read')), [api, show]);
  useEffect(() => { load(); return api.data.on('settings', load); }, [api, load]);

  const answer = result => {
    if (result.ok) { show(result); setError(''); } else { setError(result.error); show(result); }
  };
  const run = call => call.then(answer).catch(() => setError('The setting could not be saved'));
  const set = (key, value) => run(api.settings.set(key, value));
  const copyDebugLog = () => api.settings.copyDebugLog().then(result => { setCopied(result.copied); answer(result); }).catch(() => setError('The log could not be copied'));
  const send = choice => api.settings.setSearch(choice)
    .then(result => {
      if (result.ok) { show(result); setError(''); setDone(choice.customUrl !== undefined); } else { setError(result.error); setDone(false); if (choice.customUrl === undefined) show(result); }
    })
    .catch(() => setError('The setting could not be saved'));

  const pick = engine => {
    setPicked(engine);
    setError('');
    setDone(false);
    if (engine !== CUSTOM) send({ engine });
    else if (state.search.customUrl) send({ engine });
  };
  const save = event => {
    event.preventDefault();
    const checked = checkCustomUrl(url);
    if (!checked.ok) { setError(checked.error); setDone(false); return; }
    send({ engine: CUSTOM, customUrl: checked.url });
  };
  const goTo = address => { window.location.href = address; };
  const has = page => Boolean(state && state.pages && state.pages.includes(page));

  return (
    <PageShell title="Settings" icon="setting">
      {state && (
        <>
          <Section id="generalTitle" title="General">
            <Row id="languageRow" primary="Language">
              <Choice id="language" label="Language" value={state.language} onChange={value => set('language', value)}
                options={[{ value: 'system', label: 'System' }, { value: 'en', label: 'English', plain: true }, { value: 'zh', label: '\u4e2d\u6587', plain: true }]} />
            </Row>
            <Row id="startupRow" primary="On startup">
              <Choice id="startup" label="On startup" value={state.startup} onChange={value => set('startup', value)}
                options={[{ value: 'continue', label: 'Continue where you left off' }, { value: 'newtab', label: 'Open the New Tab page' }]} />
            </Row>
            <SwitchRow id="bookmarksBarRow" primary="Show the bookmarks bar" checked={state.bookmarksBar} onChange={value => set('bookmarksBar', value)} />
            <Row id="defaultBrowserRow" primary="Default browser"
              secondary={state.defaultBrowser === true ? 'T-Agent Browser is the default browser' : state.defaultBrowser === false ? 'T-Agent Browser is not the default browser' : undefined}>
              {state.defaultBrowser !== true && <Button id="makeDefault" variant="outlined" onClick={() => run(api.settings.makeDefault())}>Make default</Button>}
            </Row>
          </Section>

          <Section id="searchTitle" title="Search engine">
            <Box role="radiogroup" aria-labelledby="searchTitle">
              {CHOICES.map(choice => (
                <ListItemButton key={choice.id} className="engine" data-engine={choice.id} role="radio" aria-checked={picked === choice.id} onClick={() => pick(choice.id)} sx={{ minHeight: 48, py: 0.5 }}>
                  <ListItemIcon sx={{ minWidth: 56 }}><Radio edge="start" checked={picked === choice.id} tabIndex={-1} disableRipple inputProps={{ 'aria-hidden': true }} /></ListItemIcon>
                  <ListItemText primary={choice.name} />
                </ListItemButton>
              ))}
            </Box>
            {picked === CUSTOM && (
              <Box component="form" id="customForm" noValidate onSubmit={save} sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, pl: 9, pr: 2, py: 1 }}>
                <TextField
                  id="customUrl"
                  label="Search address"
                  placeholder="https://example.com/search?q=%s"
                  value={url}
                  onChange={event => { setUrl(event.target.value); setError(''); setDone(false); }}
                  error={Boolean(error)}
                  helperText={error || (done ? 'Saved' : 'Write %s where the search words go')}
                  autoComplete="off"
                  autoFocus={!state.search.customUrl}
                  fullWidth
                  size="small"
                  slotProps={{ htmlInput: { spellCheck: false }, inputLabel: { shrink: true } }}
                />
                <Button id="saveCustom" type="submit" variant="contained" disableElevation sx={{ height: 40, flex: 'none' }}>Save</Button>
              </Box>
            )}
            <Divider />
            <SwitchRow id="suggestionsRow" primary="Show search suggestions from the search engine" secondary="What you type in the address bar is sent to the search engine to get suggestions."
              checked={state.searchSuggestions} onChange={value => set('searchSuggestions', value)} />
          </Section>

          <Section id="downloadsTitle" title="Downloads">
            <Row id="folderRow" primary="Download folder" secondary={<span translate="no">{state.downloadFolder}</span>}>
              {state.downloads.folder && <Button id="resetFolder" color="inherit" onClick={() => run(api.settings.resetFolder())}>Use Downloads</Button>}
              <Button id="chooseFolder" variant="outlined" onClick={() => run(api.settings.chooseFolder())}>Choose…</Button>
            </Row>
            <SwitchRow id="askRow" primary="Ask where to save each file" checked={state.downloads.askEachTime} onChange={value => set('downloads.askEachTime', value)} />
          </Section>

          <Section id="appearanceTitle" title="Appearance">
            <Row id="zoomRow" primary="Page zoom">
              <Choice id="defaultZoom" label="Page zoom" value={state.defaultZoom} onChange={value => set('defaultZoom', value)}
                options={(state.zoomLevels || [state.defaultZoom]).map(level => ({ value: level, label: `${level}%`, plain: true }))} />
            </Row>
          </Section>

          <Section id="privacyTitle" title="Privacy and sites">
            {has('site-settings') && <LinkRow id="siteSettingsRow" primary="Site settings" onClick={() => goTo('tagent-browser://site-settings/')} />}
            {has('history') && <LinkRow id="clearDataRow" primary="Clear browsing data" onClick={() => goTo('tagent-browser://history/?clear=1')} />}
          </Section>

          {/* Without the value (an older main process) there is nothing to switch; the rest of the page stays. */}
          {state.diagnostics && (
            <Section id="diagnosticsTitle" title="Diagnostics">
              <SwitchRow id="diagnosticsRow" primary="Send diagnostic information"
                secondary={state.diagnostics.enabled
                  ? 'Diagnostic information is being sent to the main engine: errors of the browser and of extensions, failed calls of extensions, and extension changes. Web addresses are cut to the site name. Page contents, passwords, cookies and the clipboard are never recorded.'
                  : 'Diagnostic information is not recorded and not sent.'}
                checked={state.diagnostics.enabled} onChange={value => set('diagnostics.enabled', value)} />
              {/* Without the value (an older main process) there is no such switch. */}
              {state.debugLog && (
                <>
                  <SwitchRow id="debugLogRow" primary="Debug log"
                    secondary={(
                      <>
                        <span>Records passkey requests, console lines of the browser and of extensions, and warnings of pages in a file that stays on this computer. It keeps about the last hour and turns itself off after 24 hours. Reload open tabs.</span>
                        {state.debugLogPath && <Box component="span" translate="no" sx={{ display: 'block', wordBreak: 'break-all' }}>{state.debugLogPath}</Box>}
                      </>
                    )}
                    checked={state.debugLog.enabled} onChange={value => { setCopied(null); set('debugLog.enabled', value); }} />
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 1, px: 2, py: 1 }}>
                    {copied !== null && <Typography id="debugLogCopied" role="status" variant="body2" color="text.secondary">{copied ? 'Copied' : 'The log is empty'}</Typography>}
                    <Button id="showDebugLog" color="inherit" disabled={!state.debugLog.enabled} onClick={() => run(api.settings.showDebugLog())}>Show in Finder</Button>
                    <Button id="copyDebugLog" variant="outlined" disabled={!state.debugLog.enabled} onClick={copyDebugLog}>Copy the last 200 lines</Button>
                  </Box>
                </>
              )}
            </Section>
          )}

          <Section id="moreTitle" title="Extensions and connection">
            {has('extensions') && <LinkRow id="extensionsRow" primary="Extensions" onClick={() => goTo('tagent-browser://extensions/')} />}
            <LinkRow id="pairingRow" primary="T-Agent Connection…" onClick={() => run(api.settings.openPairing())} />
          </Section>
          {error && picked !== CUSTOM && <Typography role="alert" color="error" sx={{ px: 2, py: 1 }}>{error}</Typography>}
        </>
      )}
      {!state && error && <Typography role="alert" color="error">{error}</Typography>}
    </PageShell>
  );
}
