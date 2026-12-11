import { useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import TextField from './TextField.jsx';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { NAV_WIDTH } from './columns.mjs';
import { DeviceGroups } from './Engines.jsx';
import { AppsGroup } from './AppsGroup.jsx';
import { Actions, Feedback, Field, Group, Hint, Section, SettingsNav, SwitchRow, digitsOnly, failure, useFeedback } from './Form.jsx';
import { GROUP_PAGES, groupInfo, settingsTarget } from './settings-target.mjs';
import { groupHasTabs, tabForTarget } from './settings-tabs.mjs';
import { ScopeLabel, refreshSettingsSync } from './ScopeLabel.jsx';
import { InTab, LocalOnly, chooseTab, refreshDeviceTargets, useDeviceTargets, useSettingsTab } from './DeviceTarget.jsx';
import { refreshMainEngine } from './main-engine-store.mjs';
import { queryTokens, searchSettings } from './settings-search.mjs';
import InputAdornment from '@mui/material/InputAdornment';
import { SettingsTabs } from './SettingsTabs.jsx';
import { UsageRecordingGroup } from './UsageData.jsx';
import { VersionUpdatesGroup } from './VersionUpdates.jsx';
import { AccessAlertsSection, AccessDevicesSection } from './AccessLog.jsx';
import { PasskeysSection } from './Passkeys.jsx';
import { TokenList } from './AttentionSettings.jsx';
import { useVoiceEnabled } from './VoiceSettings.jsx';
import { KeysStorageGroup, NewSessionsGroup, SoundGroup, TranslationGroup } from './SettingsGroups.jsx';
import { PluginsGroup } from './PluginMarketGroup.jsx';
import { homeSections } from './settings-home-model.mjs';
import { androidAppHandler } from './phone-apps.mjs';
import { onPagesChanged, openPluginPage } from './plugin-pages.mjs';
import ListSubheader from '@mui/material/ListSubheader';
import { refreshEnvironment, useEnvironmentSummary } from './EnvironmentCompare.jsx';
import { FadeThrough, MotionSlide } from './theme.mjs';
import { useLeaveWith, usePageMotion, usePresence } from './motion.mjs';

// The address this page was opened at, to come back to after a login or a switch: `/` or `/h5` (an iPhone Home Screen app starts at /h5).
const pagePath = () => (/^\/h5(\/|$)/.test(location.pathname) ? '/h5' : '/');

// "Account and security": the alerts about new devices (shared, the Shared tab), then the access mode of a device, the authenticator, the passkeys beside its code (Passkeys.jsx, not in local-access mode), the devices that used this service
// with their sign-ins (AccessLog.jsx) and the CLI tokens (AttentionSettings.jsx). Log out is a row under the home's list (LogoutRow).
function AccountGroup({ ui, request }) {
  const [opened, setOpened] = useState(0);
  const [info, setInfo] = useState({ local: false, loopbackOnly: false, host: '', bound: false });
  const [loaded, setLoaded] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const load = async () => {
    try {
      const user = await api('GET', '/auth/me');
      setInfo({ local: user.access_mode === 'local', loopbackOnly: ['127.0.0.1', '::1', 'localhost'].includes(user.listen_host), host: user.listen_host, bound: Boolean(user.authenticator_bound) });
      setLoaded(true);
      say('');
    } catch (error) { say(failure(error), true); }
  };
  const switchMode = async () => {
    if (!info.local && !await confirmAsk({
      title: t('Switch to local access only?'),
      body: [t('No code is needed after the switch.'), t('Phones, other computers and remote clients (including connections that use this Client as an engine) can no longer reach it.'), t('Sessions on other devices end immediately.')],
      confirmLabel: t('Switch'), destructive: true,
    })) return;
    setBusy(true);
    say('');
    try {
      const result = await api('POST', '/auth/mode', info.local ? { mode: 'remote', code: code.trim() } : { mode: 'local' });
      // A phone is not the local machine: switching to local access only locks this page out too.
      if (result.locked_out) { say('Switched to local access only. This device is not the local machine and can no longer connect; use the browser on the server itself.'); return; }
      location.replace(pagePath());
    } catch (error) {
      const data = error.data || {};
      if (data.error === 'AUTHENTICATOR_BINDING_REQUIRED') { location.href = (data.redirect || '/auth/setup?return_to=/').replace(/return_to=[^&]*/, `return_to=${pagePath()}`); return; }
      const known = { AUTH_CODE_INVALID: 'The code is invalid or already used. Wait for the next code.', AUTH_RATE_LIMITED: 'Too many attempts. Try again in 15 minutes.' }[data.error];
      say(known || `${t('Switch failed')}: ${error.message}`, true);
    } finally { setBusy(false); }
  };
  const hint = !loaded ? '' : t(info.local
    ? 'Only access from this machine is accepted, with no code; other devices and remote clients cannot reach this client.'
    : 'An authenticator login is required; phones, other computers and remote clients can connect.')
    + (!info.local && info.loopbackOnly ? ` ${t('Note: the service currently listens only on')} ${info.host}. ${t('To let other devices connect, set HOST=0.0.0.0 in .env and restart the service.')}` : '');
  return (
    <Group id="account-security" title="Account and security" onOpen={() => { setOpened(count => count + 1); void load(); }} request={request}>
      <InTab part="access-alerts"><AccessAlertsSection opened={opened} /></InTab>
      <InTab part="access">
        <Section id="access" title="Access mode" aside={<ScopeLabel id="access" />}>
          <LocalOnly id="h5-access-remote">
            <Typography id="h5-access-title" variant="body1" component="strong" className="h5-setting-minor">{loaded ? t(info.local ? 'Local access only' : 'Authenticator + allow external access') : ''}</Typography>
            <Hint id="h5-access-hint">{hint}</Hint>
            {info.local && info.bound ? (
              <Box id="h5-access-code-row">
                <Field id="h5-access-code" label="6-digit authenticator code (verified when switching back to external access)" value={code} onChange={event => setCode(digitsOnly(event.target.value, 6))} autoComplete="one-time-code" htmlInput={{ inputMode: 'numeric' }} />
              </Box>
            ) : <span id="h5-access-code-row" hidden />}
            <Actions>
              <Button id="h5-access-switch" variant="contained" disabled={busy || !loaded} onClick={() => void switchMode()}>{loaded ? t(info.local ? 'Switch to: authenticator + external access' : 'Switch to: local access only (no verification)') : ''}</Button>
            </Actions>
            <Feedback id="h5-access-feedback" feedback={feedback} />
          </LocalOnly>
        </Section>
      </InTab>
      <InTab part="authenticator">
        <Section id="authenticator" title="Authenticator" aside={<ScopeLabel id="authenticator" />}>
          <LocalOnly id="h5-authenticator-remote">
            <Hint>{t('Computer and phone share one binding. A login lasts 30 days and renews while in use. Replacing it ends the old authenticator, its recovery codes and other devices’ logins at once.')}</Hint>
            <Actions><Button id="h5-authenticator-replace" component="a" href={`/auth/setup?return_to=${pagePath()}`}>{t('Replace authenticator')}</Button></Actions>
          </LocalOnly>
        </Section>
      </InTab>
      <InTab part="passkeys"><PasskeysSection opened={opened} local={!loaded || info.local} ui={ui} /></InTab>
      <InTab part="access-devices"><AccessDevicesSection opened={opened} /></InTab>
      <InTab part="cli-tokens"><TokenList opened={opened} /></InTab>
    </Group>
  );
}

// ---- The page: the group list and one page per group -------------------------------------------------------------------------------------------

// The language of this page: the text button on the right shows the name of the OTHER language; switching reloads the page in it.
function LanguageRow() {
  const english = typeof I18n !== 'undefined' && I18n.get() === 'en';
  return (
    <ListItem className="h5-setting-row" secondaryAction={<Button id="h5-lang" translate="no" onClick={() => { if (typeof I18n !== 'undefined') I18n.toggle(); }}>{english ? '中文' : 'English'}</Button>} sx={{ minHeight: 48 }}>
      <ListItemText primary={<span className="h5-setting-label">{t('Language')}</span>} slotProps={{ primary: { variant: 'body2' } }} />
    </ListItem>
  );
}

// Log out: a row in the error colour (an exit action goes last, under the groups).
function LogoutRow({ ui }) {
  const logout = async () => {
    try {
      await api('POST', '/auth/logout', {});
      // The server puts the (hidden) login address of this install into the page.
      const meta = document.querySelector('meta[name="t-agent-login-path"]');
      location.replace(`${(meta && meta.content) || '/auth/login'}?return_to=${pagePath()}`);
    } catch { ui.notify(t('Log out failed. Please retry later.'), 'error'); }
  };
  return (
    <ListItemButton id="h5-logout" className="h5-setting-row" onClick={() => void logout()} sx={{ minHeight: 48, color: 'error.main' }}>
      <ListItemText primary={<span className="h5-setting-label">{t('Log out')}</span>} slotProps={{ primary: { variant: 'body2' } }} />
    </ListItemButton>
  );
}

// The version of this service at the bottom of the group list (GET /api/system/version, read when the page opens; nothing on an error).
function VersionLine() {
  const [version, setVersion] = useState('');
  useEffect(() => {
    let alive = true;
    api('GET', '/api/system/version').then(answer => { if (alive && answer && answer.app_version) setVersion(String(answer.app_version)); }).catch(() => { /* no line */ });
    return () => { alive = false; };
  }, []);
  if (!version) return <span id="h5-settings-version" hidden />;
  return <Typography id="h5-settings-version" variant="caption" component="p" color="text.secondary" translate="no" sx={{ m: 0, px: 2, py: 2 }}>{`T-Agent v${version.replace(/^v/, '')}`}</Typography>;
}

// The rows under the groups, on a computer and on a phone: Language, Log out, the version.
function PageFooter({ ui }) {
  return (
    <>
      <Divider />
      <List disablePadding aria-label={t('This browser')}>
        <LanguageRow />
        <LogoutRow ui={ui} />
      </List>
      <VersionLine />
    </>
  );
}

// The two switches people change most, on the first page of Settings on a phone: voice input of this device and the reminder sound of this page.
// The same settings as the switches in their groups (voice-input.js and the T-Attention reminders), so both always show the same.
function QuickSwitches({ ui }) {
  const Voice = typeof window !== 'undefined' ? window.VoiceInput : null;
  const voice = useVoiceEnabled(Voice);
  const prefs = ui.actions.attentionPrefs;
  const [sound, setSound] = useState(() => (prefs ? Boolean(prefs().sound) : null));
  if (!Voice && sound === null) return null;
  return (
    <Box component="section" id="h5-settings-quick" aria-labelledby="h5-settings-quick-title" sx={{ pt: 1 }}>
      <Typography id="h5-settings-quick-title" variant="overline" component="h3" color="text.secondary" sx={{ display: 'block', px: 2, pt: 1 }}>{t('Quick switches')}</Typography>
      {Voice ? <SwitchRow inputId="h5-quick-voice" label={t('Voice input')} checked={voice} onChange={on => Voice.setEnabled(on)} sx={{ px: 2 }} /> : null}
      {sound !== null ? (
        <SwitchRow
          inputId="h5-quick-sound" label={t('Reminder sound')} checked={sound} sx={{ px: 2 }}
          onChange={on => { ui.actions.attentionSetSound(on); setSound(Boolean(ui.actions.attentionPrefs().sound)); }}
        />
      ) : null}
    </Box>
  );
}

const Chevron = () => <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary', ml: 1 }}><Icon name="treeChevron" size={16} /></Box>;

// Up / Down (and Home / End) move the focus through the rows of the home's list; Enter, Space or a click choose a row.
function moveFocus(event) {
  const steps = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
  if (!Object.hasOwn(steps, event.key)) return;
  const items = [...event.currentTarget.querySelectorAll('.h5-settings-row')];
  const at = items.indexOf(document.activeElement);
  if (at < 0) return;
  event.preventDefault();
  const step = steps[event.key];
  const next = step === 'first' ? 0 : step === 'last' ? items.length - 1 : (at + step + items.length) % items.length;
  items[next].focus();
}

// The search field above the group list ("Find a setting" in docs/design/page-files-and-settings.md): always visible, on a computer and on a phone. Escape or
// the clear button empties it, which brings the group list back.
function SettingsSearch({ query, setQuery }) {
  const clear = () => setQuery('');
  return (
    <Box sx={{ px: 2, pt: 1.5, pb: 1, flexShrink: 0 }}>
      <TextField
        id="h5-settings-search" type="search" size="small" fullWidth value={query} placeholder={t('Search settings')} autoComplete="off"
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); clear(); } }}
        slotProps={{
          htmlInput: { 'aria-label': t('Search settings'), enterKeyHint: 'search', autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false },
          input: {
            startAdornment: <InputAdornment position="start"><Icon name="search" size={18} /></InputAdornment>,
            endAdornment: query ? <InputAdornment position="end"><IconButton id="h5-settings-search-clear" edge="end" size="small" onClick={clear} {...named(t('Clear search'))}><Icon name="close" size={16} /></IconButton></InputAdornment> : null,
          },
        }}
      />
    </Box>
  );
}

// The matches of the search as list rows: the name of the part with the match marked, then "· group · tab" in the secondary colour. A row opens the tab, group
// and part (`ui.actions.openSettings(part)`, which places the tab; unsaved edits are asked about first when the tab changes).
function SearchResults({ ui, results, tokens, tab, onPick }) {
  if (!results.length) return <Typography id="h5-settings-no-result" variant="body2" color="text.secondary" sx={{ px: 2, py: 2 }}>{t('No setting matches')}</Typography>;
  return (
    <List id="h5-settings-results" aria-label={t('Search results')} disablePadding>
      {results.map(result => (
        <ListItem key={result.id} disablePadding divider>
          <ListItemButton id={`h5-settings-result-${result.id}`} className="h5-settings-result" data-part={result.id} onClick={() => onPick(result)} sx={{ minHeight: 56, px: 2 }}>
            <ListItemText
              slotProps={{ primary: { variant: 'body1', sx: { overflowWrap: 'anywhere' } } }}
              primary={<>
                {result.pieces.map((piece, index) => (piece.hit ? <Box key={index} component="mark" sx={{ bgcolor: 'transparent', color: 'primary.main', fontWeight: 500 }}>{piece.text}</Box> : <span key={index}>{piece.text}</span>))}
                <Box component="span" className="h5-settings-result-place" sx={{ color: 'text.secondary' }}>{` · ${result.groupTitle}${result.tabLabel ? ` · ${result.tabLabel}` : ''}`}</Box>
              </>}
            />
            <Chevron />
          </ListItemButton>
        </ListItem>
      ))}
    </List>
  );
}

// The home's list ("The Settings home" in docs/design/apps-and-navigation.md): four sections (General, Account and engines, Apps, Advanced), each under a list subheader.
// A row is a group page of this page (`type` group: on a computer a vertical tab list's row, the chosen one in the primary colour with a bar at its left edge; on a phone a
// two-line row that opens the group's page), or a row that opens a page over the home (T-Attention, Manage apps, an app: `page`), "All apps (n)" (All apps) or the line
// "Android-only apps" (a note, no action yet). A row may carry a note in the warning colour under its title: the Environment row says how the machines' tools differ.
const SUBHEADER = { bgcolor: 'transparent', color: 'text.secondary', typography: 'overline', lineHeight: '40px', px: 2, position: 'static' };
function HomeList({ sections, current, wide, onRow }) {
  const notes = { environment: useEnvironmentSummary() };
  const note = row => (notes[row.id] ? <Box component="span" className="h5-settings-group-note" sx={{ display: 'block', color: 'warning.main' }}>{notes[row.id]}</Box> : null);
  const rowText = row => {
    if (row.type === 'all-apps') return { title: `${t('All apps')} (${row.count})`, summary: t('Every app that is on, with pin and unpin') };
    if (row.type === 'android') return { title: t('Android-only apps'), summary: t('T-Music, VPN, Skip ads and Floating ball are set up in the Android app.') };
    if (row.type === 'app') return { title: t(row.title), summary: t(row.status) };
    return { title: t(row.title), summary: t(row.summary) };
  };
  const rowId = row => (row.type === 'group' ? `h5-settings-group-${row.id}` : row.type === 'app' ? `h5-settings-app-${row.id}` : row.type === 'all-apps' ? 'h5-settings-all-apps' : row.type === 'android' ? 'h5-settings-android-only' : `h5-settings-page-${row.id}`);
  const icon = row => (row.type === 'app' ? <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mr: 2, color: 'text.secondary' }}><Icon name={row.icon} size={24} /></Box> : null);
  return (
    <List component="div" id="h5-settings-groups" role={wide ? 'tablist' : undefined} aria-orientation={wide ? 'vertical' : undefined} aria-label={t('Settings groups')} onKeyDown={moveFocus} disablePadding sx={{ py: wide ? 1 : 0 }}>
      {sections.map(section => [
        <ListSubheader key={`${section.id}-title`} component="div" id={`h5-settings-section-${section.id}`} className="h5-settings-section" disableSticky sx={SUBHEADER}>{t(section.title)}</ListSubheader>,
        ...section.rows.map(row => {
          const text = rowText(row);
          const group = row.type === 'group';
          const selected = group && current === row.id;
          const quiet = row.type === 'android';
          if (quiet) {
            return (
              <Box key={row.key} id={rowId(row)} className="h5-settings-android-row" sx={{ display: 'flex', minHeight: wide ? 48 : 72, px: 2, py: 1, alignItems: 'center', color: 'text.secondary' }}>
                <ListItemText primary={text.title} secondary={text.summary} slotProps={{ primary: { variant: wide ? 'body2' : 'body1' }, secondary: { variant: 'body2' } }} />
              </Box>
            );
          }
          const common = { id: rowId(row), 'data-row': row.id || row.type, onClick: event => onRow(row, event.currentTarget) };
          if (wide) {
            return (
              <ListItemButton
                key={row.key} {...common} className={`h5-settings-row ${group ? 'h5-settings-group-item' : 'h5-settings-page-item'}`} data-group={group ? row.id : undefined}
                role={group ? 'tab' : 'button'} aria-selected={group ? (selected ? 'true' : 'false') : undefined} aria-controls={group ? `h5-set-${row.id}` : undefined}
                tabIndex={selected || (!current && row.key === sections[0].rows[0].key) ? 0 : -1} selected={selected}
                sx={theme => ({ minHeight: 48, px: 2, '&.Mui-selected': { color: 'primary.main', boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` } })}
              >
                {icon(row)}
                <ListItemText primary={text.title} secondary={group ? note(row) : text.summary} slotProps={{ primary: { variant: 'body2', sx: { fontWeight: selected ? 500 : 400 } }, secondary: { variant: 'caption' } }} />
                {group ? null : <Chevron />}
              </ListItemButton>
            );
          }
          return (
            <ListItemButton
              key={row.key} {...common} className={`h5-settings-row ${group ? 'h5-settings-group-item' : 'h5-settings-page-item'}`} data-group={group ? row.id : undefined}
              aria-controls={group ? `h5-set-${row.id}` : undefined} sx={{ minHeight: 72, px: 2 }}
            >
              {icon(row)}
              <ListItemText primary={text.title} secondary={<>{text.summary}{note(row)}</>} slotProps={{ primary: { variant: 'body1' }, secondary: { variant: 'body2' } }} />
              <Chevron />
            </ListItemButton>
          );
        }),
      ])}
    </List>
  );
}

// The Settings page ("Settings page" in docs/design/page-files-and-settings.md, "The Settings home" in docs/design/apps-and-navigation.md). Opened by `state.settingsOpen`
// (`ui.actions.openSettings(id?)`, `ui.actions.closeSettings()`); `state.settingsTarget` ({ id, seq }, settings-target.mjs) shows one group and brings one part of it into view, or
// opens a page over the home (the page of an app, T-Attention's, Manage apps', a plugin's), and moves to the tab that holds the part in a page that has the tab row. The home has
// four sections (settings-groups.mjs). The group pages: New sessions, Translation and voice input, Sound and vibration (SettingsGroups.jsx); Engines, Connection details,
// Environment (Engines.jsx); Keys and storage (SettingsGroups.jsx); Account and security (here); Phone and mac apps (AppsGroup.jsx); Plugins and market (PluginMarketGroup.jsx, which
// also holds the stack of the pages that open over the home); Usage recording (UsageData.jsx); Version and updates (VersionUpdates.jsx). Every group stays mounted while the page is
// open, so edits survive a change of group or device tab; each reads its data when it is shown. The Shared / device tab row is drawn inside the groups that have per-device parts
// (`nav.tabs`, Form.jsx).
// - Computer (`state.wide`): the page fills the window to the right of the navigation rail (left NAV_WIDTH, no backdrop: the rail stays usable;
//   a column of the multi-column view has no rail and starts at its left edge). Left, a 280px pane: the title, the search, the home's list as a vertical tab list under its four
//   subheaders, Language, Log out and the version. Right, the chosen group as cards in a column of at most 720px. Escape (and the back button, entry.jsx) closes it; the focus goes
//   back to the button that opened it.
// - Phone: a full-screen page (a modal, so back.mjs closes it on the back button) with a 56px app bar and a back arrow: the search, the home's list as two-line rows, the quick
//   switches, Language, Log out and the version. A group opens its own full-screen page over it (a second modal, kept mounted), whose back arrow, Escape and the phone's back
//   button return to the list.
export function SettingsDrawer({ state, ui }) {
  // A target is used once: the page opened again later (the gear, or `settingsOpen` set directly) starts without it.
  useEffect(() => { if (!state.settingsOpen && state.settingsTarget) ui.set({ settingsTarget: null }); }, [state.settingsOpen]); // eslint-disable-line react-hooks/exhaustive-deps -- only a closed page drops it
  // A destination: it fades through in, and once closed it stays drawn (inert) for its short fade out ("The page's own motion" in docs/design/page-motion.md).
  const open = Boolean(state.settingsOpen);
  const [present, done] = usePresence(open);
  if (!present) return null;
  return <SettingsPage state={state} ui={ui} open={open} done={done} />;
}

// What the home reads each time it opens: the apps (GET /api/apps) and the use of the last 30 days (GET /api/usage-time/summary?range=30d, `surfaces`), for the rows of the
// Apps section. A refusal or an older engine leaves the defaults (every app on, no use).
function useHomeData(open) {
  const [data, setData] = useState(null);
  const [usage, setUsage] = useState({});
  const [seq, setSeq] = useState(0);
  useEffect(() => onPagesChanged(() => setSeq(count => count + 1)), []);
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    api('GET', '/api/apps').then(answer => { if (alive) setData(answer); }, () => {});
    api('GET', '/api/usage-time/summary?range=30d').then(answer => { if (alive && answer && answer.enabled !== false && answer.surfaces) setUsage(answer.surfaces); }, () => {});
    return () => { alive = false; };
  }, [open, seq]);
  return { data, usage };
}

function SettingsPage({ state, ui, open, done }) {
  const wide = Boolean(state.wide);
  const request = useMemo(() => {
    const target = state.settingsTarget && settingsTarget(state.settingsTarget.id);
    return target ? { ...target, seq: state.settingsTarget.seq } : null;
  }, [state.settingsTarget]);
  const { tab, scope, shared } = useSettingsTab();
  // A request is passed on once its tab is shown: the first time the tabs are known with it, the page moves to the tab that holds its part.
  const [placed, setPlaced] = useState(null);
  useEffect(() => {
    if (!request || tab === null || placed === request.seq) return;
    const wanted = tabForTarget(request, tab, { shared });
    if (wanted !== tab) chooseTab(wanted);
    setPlaced(request.seq);
  }, [request, tab, shared]); // eslint-disable-line react-hooks/exhaustive-deps -- `placed` only marks a request as done
  const passed = request && (tab === null || placed === request.seq) ? request : null;
  const requestFor = group => (passed && passed.group === group ? passed : null);
  const groups = GROUP_PAGES;
  // The group chosen by the person or by a request. A computer always shows one (the first one of the list until another is chosen); a phone shows the list while it is null.
  const [chosen, setChosen] = useState(null);
  const focusTitle = useRef(false);
  // A request for a group page chooses it; a request for a page that opens over the home (an app's, T-Attention's) leaves the list as it is.
  useEffect(() => { const info = passed ? groupInfo(passed.group) : null; if (info && info.type === 'group') { setChosen(passed.group); focusTitle.current = true; } }, [passed && passed.seq]); // eslint-disable-line react-hooks/exhaustive-deps -- a new request
  const fallback = groups.length ? groups[0].id : null;
  const current = chosen || (wide ? fallback : null);
  // The linked devices and the settings sync (whether a device is linked: the device tabs) are read each time the page opens.
  // The tools of every machine are read after the device list while a device is linked, for the summary on the Environment row (EnvironmentCompare.jsx).
  const localSource = (state.sources || []).find(source => source.key === 'local');
  useEffect(() => { void refreshDeviceTargets().then(() => refreshEnvironment({ localName: (localSource && localSource.name) || '', linkedOnly: true })); void refreshSettingsSync(); void refreshMainEngine(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- each opening of the page
  // The close button and Escape: while a card has edits that are not saved, "Discard changes?" is asked first (unsaved-cards.mjs); the answer is passed on.
  const close = () => {
    const leave = ui.settingsLeave ? ui.settingsLeave() : true;
    const go = () => ui.actions.closeSettings({ confirmed: true });
    if (leave === true) go(); else void leave.then(ok => { if (ok) go(); });
  };
  const pane = useRef(null);
  // The search: the home's list is replaced by the matches while there is a query.
  const [query, setQuery] = useState('');
  const targets = useDeviceTargets();
  const tokens = useMemo(() => queryTokens(query), [query]);
  const results = useMemo(
    () => searchSettings(query, { t, tab: targets.tab, shared: targets.shared, devices: targets.devices, localName: (localSource && localSource.name) || '' }),
    [query, targets.tab, targets.shared, targets.devices, localSource && localSource.name], // eslint-disable-line react-hooks/exhaustive-deps -- `t` follows the page language, which reloads the page
  );
  const pick = result => {
    const go = () => { ui.actions.openSettings(result.id); setQuery(''); };
    const leave = result.tab !== null && result.tab !== targets.tab ? ui.settingsLeave() : true;
    if (leave === true) go(); else void leave.then(ok => { if (ok) go(); });
  };
  const search = { query, setQuery, results, tokens, pick, tab: targets.tab };
  // A group page that has the tab row opens on a tab that has something of it (Shared for a page of shared parts, a device for the one of per-device parts).
  const choose = id => {
    focusTitle.current = true;
    if (tab !== null && groupHasTabs(id)) { const wanted = tabForTarget({ group: id, section: '' }, tab, { shared }); if (wanted && wanted !== tab) chooseTab(wanted); }
    setChosen(id);
  };
  // The home's rows: the apps and the usage of the last 30 days, then the four sections.
  const home = useHomeData(open);
  const sections = useMemo(() => homeSections({ data: home.data, usage: home.usage, android: Boolean(androidAppHandler()) }), [home.data, home.usage]);
  const onRow = row => {
    if (row.type === 'group') choose(row.id);
    else if (row.type === 'all-apps') { if (ui.actions.openAllApps) ui.actions.openAllApps(); } else if (row.page) openPluginPage(row.page);
  };
  // A newly chosen group starts at its top, and its title takes the focus when the person chose it (a screen reader reads where it is).
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
    if (!focusTitle.current || !current) return;
    focusTitle.current = false;
    const title = document.getElementById(wide ? `h5-set-${current}-title` : 'h5-settings-page-title');
    if (title && wide) title.focus({ preventScroll: true });
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new group
  const nav = useMemo(() => ({ current, wide, scope, tabs: <SettingsTabs state={state} /> }), [current, wide, scope, state.sources]); // eslint-disable-line react-hooks/exhaustive-deps -- the row reads the device names of `state.sources`
  const tree = (
    <SettingsNav.Provider value={nav}>
      <NewSessionsGroup state={state} request={requestFor('new-sessions')} />
      <TranslationGroup request={requestFor('translation')} />
      <SoundGroup ui={ui} request={requestFor('sound-vibration')} />
      <KeysStorageGroup request={requestFor('keys-storage')} />
      <DeviceGroups state={state} ui={ui} request={requestFor('engines')} detailsRequest={requestFor('connection-details')} envRequest={requestFor('environment')} />
      <AccountGroup ui={ui} request={requestFor('account-security')} />
      <AppsGroup request={requestFor('phone-mac-apps')} />
      <PluginsGroup state={state} ui={ui} request={requestFor('plugins')} pageRequest={passed && passed.page ? passed : null} />
      <UsageRecordingGroup ui={ui} request={requestFor('usage-recording')} />
      <VersionUpdatesGroup ui={ui} request={requestFor('version-updates')} />
    </SettingsNav.Provider>
  );
  const list = <HomeList sections={sections} current={current} wide={wide} onRow={onRow} />;
  return wide ? <WidePage state={state} ui={ui} list={list} current={current} close={close} pane={pane} search={search} open={open} done={done}>{tree}</WidePage>
    : <PhonePage state={state} ui={ui} list={list} current={current} back={() => setChosen(null)} close={close} pane={pane} search={search} open={open} done={done}>{tree}</PhonePage>;
}

function WidePage({ state, ui, list, current, close, pane, search, open, done, children }) {
  const root = useRef(null);
  usePageMotion(open, 'h5-settings', done);
  // The focus moves into the page (the chosen group of the list) and goes back to the button that opened it when the page closes.
  useEffect(() => {
    const opener = document.activeElement;
    const tabNode = root.current && root.current.querySelector('.h5-settings-group-item[tabindex="0"]');
    if (tabNode && !root.current.contains(document.activeElement)) tabNode.focus({ preventScroll: true });
    return () => { if (opener && opener.isConnected && typeof opener.focus === 'function') setTimeout(() => opener.focus({ preventScroll: true }), 0); };
  }, []);
  // Escape closes the page wherever the focus is (also on the rail), unless something above it (a dialog, a menu) takes it first.
  useEffect(() => {
    const onKey = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if ([...document.body.children].some(el => el.classList && el.classList.contains('MuiModal-root') && !el.classList.contains('MuiModal-hidden'))) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- close reads the store
  return (
    <Box
      ref={root} id="h5-settings" role="region" aria-labelledby="h5-settings-title" className="h5-settings-page" data-layout="wide"
      sx={theme => ({ position: 'fixed', top: 0, right: 0, bottom: 'var(--h5-listen-bar, 0px)', left: state.pane ? 0 : NAV_WIDTH, zIndex: theme.zIndex.drawer + 1, display: 'flex', bgcolor: 'background.default', color: 'text.primary' })}
    >
      <Box component="nav" aria-label={t('Settings')} className="h5-settings-list" sx={{ flex: '0 0 280px', width: 280, display: 'flex', flexDirection: 'column', minHeight: 0, overflowY: 'auto', borderRight: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, px: 2, gap: 1, justifyContent: 'space-between', flexShrink: 0 }}>
          <Typography id="h5-settings-title" variant="h6" component="h1">{t('Settings')}</Typography>
          <IconButton id="h5-close-settings" edge="end" onClick={close} {...named(t('Close'))}><Icon name="close" size={20} /></IconButton>
        </Toolbar>
        <SettingsSearch query={search.query} setQuery={search.setQuery} />
        {search.tokens.length ? <SearchResults ui={ui} results={search.results} tokens={search.tokens} tab={search.tab} onPick={search.pick} /> : list}
        <Box sx={{ flex: '1 1 auto' }} />
        <PageFooter ui={ui} />
      </Box>
      <Box ref={pane} className="h5-settings-body" sx={{ flex: '1 1 auto', minWidth: 0, overflowY: 'auto', px: 4, py: 3 }}>
        <Box sx={{ maxWidth: 720 }}>{children}</Box>
      </Box>
    </Box>
  );
}

const AppTitle = ({ id, children, focusable = false }) => (
  <Typography id={id} variant="h6" component="h1" noWrap tabIndex={focusable ? -1 : undefined} sx={{ flex: '1 1 auto', minWidth: 0, outline: 'none' }}>{children}</Typography>
);

const LEAVE_WITH = ['h5-settings-page']; // a group's page over the list fades out with Settings
function PhonePage({ state, ui, list, current, back, close, pane, search, open, done, children }) {
  useLeaveWith(open, LEAVE_WITH);
  const info = current ? groupInfo(current) : null;
  // The title of the group's page is what was last shown, so it does not go blank while the page slides away.
  const lastTitle = useRef('');
  if (info) lastTitle.current = info.title;
  const entered = () => { const title = document.getElementById('h5-settings-page-title'); if (title) title.focus({ preventScroll: true }); };
  return (
    <>
      <Dialog id="h5-settings" open={open} fullScreen onClose={close} aria-labelledby="h5-settings-title" slots={{ transition: FadeThrough }}
        slotProps={{ transition: { onExited: done }, paper: { className: 'h5-sheet-panel h5-settings-page', 'data-layout': 'phone', sx: { backgroundImage: 'none' } } }}>
        <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
          <Toolbar disableGutters sx={{ minHeight: 56, px: 0.5, gap: 0.5 }}>
            <IconButton id="h5-close-settings" onClick={close} {...named(t('Close'))}><Icon name="back" size={22} /></IconButton>
            <AppTitle id="h5-settings-title">{t('Settings')}</AppTitle>
          </Toolbar>
        </AppBar>
        <Box className="h5-settings-list" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
          <SettingsSearch query={search.query} setQuery={search.setQuery} />
          {search.tokens.length ? <SearchResults ui={ui} results={search.results} tokens={search.tokens} tab={search.tab} onPick={search.pick} /> : (
            <>
              {list}
              <QuickSwitches ui={ui} />
            </>
          )}
          <Box sx={{ flex: '1 1 auto', minHeight: 16 }} />
          <PageFooter ui={ui} />
        </Box>
      </Dialog>
      <Dialog
        id="h5-settings-page" open={Boolean(current)} keepMounted fullScreen onClose={back} aria-labelledby="h5-settings-page-title"
        slots={{ transition: MotionSlide }} slotProps={{ transition: { direction: 'left', onEntered: entered }, paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none', bgcolor: 'background.default' } } }}
      >
        <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
          <Toolbar disableGutters sx={{ minHeight: 56, px: 0.5, gap: 0.5 }}>
            <IconButton id="h5-settings-back" onClick={back} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
            <AppTitle id="h5-settings-page-title" focusable>{lastTitle.current ? t(lastTitle.current) : ''}</AppTitle>
          </Toolbar>
        </AppBar>
        <Box ref={pane} className="h5-settings-body" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', p: 2, pb: 4 }}>{children}</Box>
      </Dialog>
    </>
  );
}
