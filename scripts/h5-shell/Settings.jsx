import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import TextField from './TextField.jsx';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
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
import { SettingsIndex } from './SettingsIndex.jsx';
import { UsageRecordingGroup } from './UsageData.jsx';
import { VersionUpdatesGroup } from './VersionUpdates.jsx';
import { AgentChangesGroup } from './AgentChanges.jsx';
import { AccessAlertsSection, AccessDevicesSection } from './AccessLog.jsx';
import { PasskeysSection } from './Passkeys.jsx';
import { LinkedAnswersSection } from './LinkedAnswersSettings.jsx';
import { TokenList } from './AttentionSettings.jsx';
import { useVoiceEnabled } from './VoiceSettings.jsx';
import { KeysStorageGroup, NewSessionsGroup, SoundGroup, TranslationGroup } from './SettingsGroups.jsx';
import { PluginsGroup } from './PluginMarketGroup.jsx';
import { readPluginEntries } from './catalogue-read.mjs';
import { catalogueCounts, catalogueItems } from './catalogue-model.mjs';
import { homeSections } from './settings-home-model.mjs';
import { androidAppHandler } from './phone-apps.mjs';
import { onPagesChanged, openPluginPage, pageIdOf, setPluginPageOpener } from './plugin-pages.mjs';
import { setAttentionPluginPageOpener } from './attention-slots.mjs';
import { RULES_PAGE_ID, pageTitle } from './plugin-catalog.mjs';
import { hasRow, isNotifierPage } from './settings-pages.mjs';
import { useSettingsPages } from './use-settings-pages.mjs';
import ListSubheader from '@mui/material/ListSubheader';
import { refreshEnvironment, useEnvironmentSummary } from './EnvironmentCompare.jsx';
import { usePresence } from './motion.mjs';
import { LayerSub, TopLayer } from './TopLayer.jsx';
import { DenseTheme } from './PageTheme.jsx';
import { dense, DENSE_SIZES } from './theme.mjs';
import { SHEET_HEADER_SX } from './top-sheet.jsx';

// The address this page was opened at, to come back to after a login or a switch: `/` or `/h5` (an iPhone Home Screen app starts at /h5).
const pagePath = () => (/^\/h5(\/|$)/.test(location.pathname) ? '/h5' : '/');

// "Account and security": the alerts about new devices (shared, the Shared tab), then the access mode of a device, the authenticator, the passkeys beside its code (Passkeys.jsx, not in local-access mode), the devices that used this service
// with their sign-ins (AccessLog.jsx) and the CLI tokens (AttentionSettings.jsx). Log out is a button in the foot of the home's list (LogoutButton).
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
      <InTab part="linked-answers"><LinkedAnswersSection opened={opened} /></InTab>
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

// The foot of the list: the version, the language and Log out, one row ("The Settings home" in docs/design/apps-and-navigation.md). `phone` and touch
// input mode keep 44px buttons; `compact` (a computer with a pointer) has the dense theme's small text buttons in a 40px row.
const footButton = (compact, phone) => ({
  size: compact ? 'small' : 'medium',
  sx: theme => ({ flex: '0 0 auto', minWidth: phone ? theme.settingsFrame.footTouch : 0, ...(phone ? { minHeight: theme.settingsFrame.footTouch } : {}), ...(compact ? dense({ minHeight: DENSE_SIZES.button }) : {}) }),
});

// The language of this page: the button shows the name of the OTHER language; switching reloads the page in it.
function LanguageButton({ compact, phone }) {
  const english = typeof I18n !== 'undefined' && I18n.get() === 'en';
  return <Button id="h5-lang" {...footButton(compact, phone)} translate="no" title={t('Language')} onClick={() => { if (typeof I18n !== 'undefined') I18n.toggle(); }}>{english ? '中文' : 'English'}</Button>;
}

// Log out, in the error colour, last.
function LogoutButton({ ui, compact, phone }) {
  const logout = async () => {
    try {
      await api('POST', '/auth/logout', {});
      // The server puts the (hidden) login address of this install into the page.
      const meta = document.querySelector('meta[name="t-agent-login-path"]');
      location.replace(`${(meta && meta.content) || '/auth/login'}?return_to=${pagePath()}`);
    } catch { ui.notify(t('Log out failed. Please retry later.'), 'error'); }
  };
  return <Button id="h5-logout" color="error" {...footButton(compact, phone)} onClick={() => void logout()}>{t('Log out')}</Button>;
}

// The version of this service in the foot (GET /api/system/version, read when the page opens; nothing on an error).
function VersionLine() {
  const [version, setVersion] = useState('');
  useEffect(() => {
    let alive = true;
    api('GET', '/api/system/version').then(answer => { if (alive && answer && answer.app_version) setVersion(String(answer.app_version)); }).catch(() => { /* no line */ });
    return () => { alive = false; };
  }, []);
  if (!version) return <span id="h5-settings-version" hidden />;
  return <Typography id="h5-settings-version" variant="caption" component="p" color="text.disabled" noWrap translate="no" sx={{ m: 0 }}>{`T-Agent v${version.replace(/^v/, '')}`}</Typography>;
}

function PageFooter({ ui, compact = false, phone = false }) {
  return (
    <Box
      className="h5-settings-foot" role="group" aria-label={t('This browser')}
      sx={theme => ({ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 0.5, pl: 2, pr: 1, minHeight: theme.settingsFrame.row, borderTop: 1, borderColor: 'divider', ...(compact ? dense({ minHeight: theme.settingsFrame.foot }) : {}) })}
    >
      <Box sx={{ flex: '1 1 auto', minWidth: 0 }}><VersionLine /></Box>
      <LanguageButton compact={compact} phone={phone} />
      <LogoutButton ui={ui} compact={compact} phone={phone} />
    </Box>
  );
}

const QUICK_ROW = { px: 2, borderBottom: 1, borderColor: 'divider', boxSizing: 'border-box' };

// The two switches people change most, on the first page of Settings on a phone: voice input of this device and the reminder sound of this page.
// The same settings as the switches in their groups (voice-input.js and the T-Attention reminders), so both always show the same.
function QuickSwitches({ ui }) {
  const Voice = typeof window !== 'undefined' ? window.VoiceInput : null;
  const voice = useVoiceEnabled(Voice);
  const prefs = ui.actions.attentionPrefs;
  const [sound, setSound] = useState(() => (prefs ? Boolean(prefs().sound) : null));
  if (!Voice && sound === null) return null;
  return (
    <Box component="section" id="h5-settings-quick" aria-labelledby="h5-settings-quick-title" sx={{ flexShrink: 0 }}>
      <Typography id="h5-settings-quick-title" component="h3" sx={theme => ({ ...SUBHEADER, m: 0, lineHeight: `${theme.settingsFrame.heading}px` })}>{t('Quick switches')}</Typography>
      {Voice ? <SwitchRow inputId="h5-quick-voice" label={t('Voice input')} checked={voice} onChange={on => Voice.setEnabled(on)} sx={QUICK_ROW} /> : null}
      {sound !== null ? (
        <SwitchRow
          inputId="h5-quick-sound" label={t('Reminder sound')} checked={sound} sx={QUICK_ROW}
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
    <Box sx={{ px: 2, pt: 1.5, pb: 1, flexShrink: 0, ...dense({ paddingTop: '8px', paddingBottom: '4px' }) }}>
      <TextField
        id="h5-settings-search" type="search" size="small" fullWidth value={query} placeholder={t('Search settings')} autoComplete="off"
        onChange={event => setQuery(event.target.value)}
        sx={dense({ '& .MuiOutlinedInput-root': { height: DENSE_SIZES.field }, '& input': { paddingTop: '4px', paddingBottom: '4px' } })}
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
function SearchResults({ results, onPick, compact = false }) {
  const mark = result => result.pieces.map((piece, index) => (piece.hit ? <Box key={index} component="mark" sx={{ bgcolor: 'transparent', color: 'primary.main', fontWeight: 500 }}>{piece.text}</Box> : <span key={index}>{piece.text}</span>));
  const place = result => `${result.groupTitle}${result.tabLabel ? ` · ${result.tabLabel}` : ''}`;
  if (!results.length) return <Typography id="h5-settings-no-result" variant="body2" color="text.secondary" sx={{ px: 2, py: 2 }}>{t('No setting matches')}</Typography>;
  return (
    <List id="h5-settings-results" aria-label={t('Search results')} disablePadding>
      {results.map(result => (
        <ListItem key={result.id} disablePadding divider>
          <ListItemButton
            id={`h5-settings-result-${result.id}`} className="h5-settings-result" data-part={result.id} onClick={() => onPick(result)}
            title={compact ? `${result.pieces.map(piece => piece.text).join('')} · ${place(result)}` : undefined} sx={compact ? ONE_LINE : { minHeight: 56, px: 2 }}
          >
            {compact ? (
              // With a pointer one line: the name, then where it is at the right.
              <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 1 }}>
                <Typography component="span" variant="body2" noWrap className="h5-settings-result-name" sx={{ flex: '0 0 auto', maxWidth: '75%' }}>{mark(result)}</Typography>
                <Typography component="span" variant="caption" color="text.secondary" noWrap className="h5-settings-result-place" sx={{ flex: '0 1 auto', minWidth: 0, ml: 'auto' }}>{place(result)}</Typography>
              </Box>
            ) : (
              <ListItemText
                slotProps={{ primary: { variant: 'body1', sx: { overflowWrap: 'anywhere' } } }}
                primary={<>
                  {mark(result)}
                  <Box component="span" className="h5-settings-result-place" sx={{ color: 'text.secondary' }}>{` · ${place(result)}`}</Box>
                </>}
              />
            )}
            {compact ? null : <Chevron />}
          </ListItemButton>
        </ListItem>
      ))}
    </List>
  );
}

// The home's list ("The Settings home" in docs/design/apps-and-navigation.md): four sections (General, Account and engines, Apps, Advanced), each under a list subheader.
// A row is a group page of this page (`type` group: on a computer a vertical tab list's row, the chosen one in the primary colour with a bar at its left edge; on a phone a
// row that opens the group's page), or a row whose page is drawn like a group's (T-Attention, an app: `page`), "All apps" (All apps) or the line "Android-only apps" (inside
// the Android app: it opens the app's own App settings, where the four apps are set up). Every row of a computer with a pointer and of a phone is one line. At its right:
// an app's short state, the count of "Apps and plugins" and of "All apps", and the badge of a row's note (the Environment row: how many things differ or are missing);
// the whole words are in the row's title and accessible name.
const SUBHEADER = { display: 'block', bgcolor: 'transparent', color: 'text.secondary', typography: 'overline', lineHeight: '40px', px: 2, position: 'static', ...dense({ lineHeight: '28px' }) };
// `compact` (a computer with a pointer): every row is one line of 32px. A second line's description moves to the row's `title`.
const ONE_LINE = { minHeight: 32, py: 0.25, px: 2, gap: 1 };

// The count of a row's note, a small badge in the warning colour on its faint tint.
const Badge = ({ count }) => (
  <Box
    component="span" className="h5-settings-group-note" aria-hidden="true"
    sx={theme => {
      const { height, fontSize, background } = theme.settingsFrame.badge;
      return { flex: '0 0 auto', boxSizing: 'border-box', minWidth: height, height, px: 0.5, borderRadius: `${height / 2}px`, bgcolor: background, color: 'warning.main', fontSize, fontWeight: 600, lineHeight: `${height}px`, textAlign: 'center' };
    }}
  >{count}</Box>
);
const RowState = ({ className, children }) => <Typography component="span" variant="caption" color="text.secondary" className={className} sx={{ flex: '0 0 auto' }}>{children}</Typography>;
// "2 differences · 1 missing" as it is read aloud: "Environment, 2 differences, 1 missing".
const spoken = (title, words) => [title, ...words.split(' · ')].join(', ');

function HomeList({ sections, current, page = null, wide, compact, counts, onRow }) {
  const notes = { environment: useEnvironmentSummary() };
  // "Apps and plugins" says how much there is, once it is read.
  const countLine = counts ? t(`${counts.installed} installed · ${counts.available} available`) : '';
  const rowText = row => {
    if (row.type === 'all-apps') return { title: t('All apps'), summary: t('Every app that is on, with pin and unpin') };
    if (row.type === 'android') return { title: t('Android-only apps'), summary: t('T-Music, VPN, Skip ads and Floating ball are set up in the Android app.') };
    if (row.type === 'app') return { title: t(row.title), summary: t(row.status) };
    return { title: t(row.title), summary: t(row.summary) };
  };
  // The words of a row that are only a number at its right (or a badge).
  const rowWords = row => {
    if (row.type === 'all-apps') return String(row.count);
    if (row.id === 'plugins') return countLine;
    return (notes[row.id] && notes[row.id].text) || '';
  };
  const rowId = row => (row.type === 'group' ? `h5-settings-group-${row.id}` : row.type === 'app' ? `h5-settings-app-${row.id}` : row.type === 'all-apps' ? 'h5-settings-all-apps' : row.type === 'android' ? 'h5-settings-android-only' : `h5-settings-page-${row.id}`);
  const icon = row => (row.type === 'app' || row.id === 'plugins' ? <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mr: compact ? 0 : 0.5, color: 'text.secondary' }}><Icon name={row.type === 'app' ? row.icon : 'apps'} size={compact || !wide ? 20 : 24} /></Box> : null);
  // What stands at the right of a row. `short`: an app's On or Off (the two-line row of a touch computer says it under the name).
  const aside = (row, short) => {
    if (row.type === 'app') return short ? <RowState className="h5-settings-row-state">{t(row.status === 'Off' ? 'Off' : 'On')}</RowState> : null;
    if (row.type === 'all-apps') return <RowState className="h5-settings-row-count">{row.count}</RowState>;
    if (row.id === 'plugins') return counts ? <RowState className="h5-settings-row-count">{counts.installed}</RowState> : null;
    return notes[row.id] && notes[row.id].count ? <Badge count={notes[row.id].count} /> : null;
  };
  return (
    <List component="div" id="h5-settings-groups" role={wide ? 'tablist' : undefined} aria-orientation={wide ? 'vertical' : undefined} aria-label={t('Settings groups')} onKeyDown={moveFocus} disablePadding sx={{ flexShrink: 0, py: compact ? 0 : wide ? 1 : 0 }}>
      {sections.map(section => [
        <ListSubheader key={`${section.id}-title`} component="div" id={`h5-settings-section-${section.id}`} className="h5-settings-section" disableSticky sx={wide ? SUBHEADER : theme => ({ ...SUBHEADER, lineHeight: `${theme.settingsFrame.heading}px` })}>{t(section.title)}</ListSubheader>,
        ...section.rows.map(row => {
          const text = rowText(row);
          const group = row.type === 'group';
          // The row of the group, or of the page with a row of its own, that the pane shows.
          const selected = group ? current === row.id : Boolean(page) && row.page === page;
          const words = rowWords(row);
          const common = { id: rowId(row), 'data-row': row.id || row.type, onClick: event => onRow(row, event.currentTarget), 'aria-label': words ? spoken(text.title, words) : undefined };
          if (wide) {
            // The title: the whole words of a number or a badge, else the description that a one-line row leaves out.
            const title = row.type === 'all-apps' ? spoken(text.title, words) : words || (compact ? text.summary : undefined);
            return (
              <ListItemButton
                key={row.key} {...common} className={`h5-settings-row ${group ? 'h5-settings-group-item' : 'h5-settings-page-item'}`} data-group={group ? row.id : undefined}
                role={group ? 'tab' : 'button'} aria-selected={group ? (selected ? 'true' : 'false') : undefined} aria-controls={group ? `h5-set-${row.id}` : undefined}
                aria-current={!group && selected ? 'page' : undefined} tabIndex={selected || (!current && !page && row.key === sections[0].rows[0].key) ? 0 : -1} selected={selected}
                sx={theme => ({ ...(compact ? ONE_LINE : { minHeight: 48, px: 2, gap: 1 }), '&.Mui-selected': { color: 'primary.main', boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` } })}
                title={title}
              >
                {icon(row)}
                <ListItemText primary={text.title} secondary={compact || group || row.type === 'all-apps' ? null : text.summary} sx={compact ? { my: 0 } : undefined} slotProps={{ primary: { variant: 'body2', noWrap: true, sx: { fontWeight: selected ? 500 : 400 } }, secondary: { variant: 'caption' } }} />
                {aside(row, compact)}
                {/* A page with a row of its own is drawn in the pane like a group: only "All apps" and the Android app's row lead elsewhere. */}
                {group || row.page ? null : <Chevron />}
              </ListItemButton>
            );
          }
          // A one-line row leaves its description out: it is there for assistive technology.
          const about = text.summary ? `${rowId(row)}-about` : undefined;
          return (
            <ListItemButton
              key={row.key} {...common} className={`h5-settings-row ${group ? 'h5-settings-group-item' : 'h5-settings-page-item'}`} data-group={group ? row.id : undefined}
              aria-controls={group ? `h5-set-${row.id}` : undefined} aria-describedby={about} title={words || undefined} divider sx={theme => ({ height: theme.settingsFrame.row, py: 0, px: 2, gap: 1, boxSizing: 'border-box' })}
            >
              {icon(row)}
              <ListItemText primary={text.title} sx={{ my: 0 }} slotProps={{ primary: { variant: 'body1', noWrap: true } }} />
              {aside(row, true)}
              <Chevron />
              {about ? <span id={about} hidden>{text.summary}</span> : null}
            </ListItemButton>
          );
        }),
      ])}
    </List>
  );
}

// The Settings page ("Settings page" in docs/design/page-files-and-settings.md, "The Settings home" in docs/design/apps-and-navigation.md). Opened by `state.settingsOpen`
// (`ui.actions.openSettings(id?)`, `ui.actions.closeSettings()`); `state.settingsTarget` ({ id, seq }, settings-target.mjs) shows one group and brings one part of it into view, or
// opens a page inside Settings (the page of an app, T-Attention's, a plugin's: use-settings-pages.mjs), and moves to the tab that holds the part in a page that has the tab row. The home has
// four sections (settings-groups.mjs). The group pages: New sessions, Translation and voice input, Touch, sound and vibration (SettingsGroups.jsx); Engines, Connection details,
// Environment (Engines.jsx); Keys and storage (SettingsGroups.jsx); Account and security (here); Phone and mac apps (AppsGroup.jsx); Apps and plugins (PluginMarketGroup.jsx, which
// also draws the pages opened from Settings); Usage recording (UsageData.jsx); Version and updates (VersionUpdates.jsx). Every group stays mounted while the page is
// open, so edits survive a change of group or device tab; each reads its data when it is shown. The Shared / device tab row is drawn inside the groups that have per-device parts
// (`nav.tabs`, Form.jsx).
// It is a layer (TopLayer.jsx, "The layers" in docs/design/page-navigation.md): pulled down from the top over the session page, which stays as it is under it.
// - Computer (`state.wide`): the panel right of the rail (the rail stays usable), with a title row (title, close button). Left, a 248px pane: the search, the home's list as a vertical tab list
//   under its four subheaders, which scrolls between them, and a foot that stays at the bottom (the version, the language, Log out). Right, the chosen group as cards in a column of at most 768px
//   and, where the pane has the room, "On this page" (SettingsIndex.jsx). Escape and the close button close it; the focus goes back to the button that opened it.
// - Phone: an 88dvh top sheet over the full width with the title row, a close button and a grip: the search, the quick switches, the home's list as one-line rows of 48px and the foot, which
//   scrolls with the list. A group opens as a sub-page that slides in inside the sheet (a back arrow in its own header), and Escape and the phone's back button return to the list first, then
//   close the layer.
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
  // The plugins, for the counts of "Apps and plugins".
  const [plugins, setPlugins] = useState(null);
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    void readPluginEntries(api, { t }).then(entries => { if (alive) setPlugins(entries); });
    return () => { alive = false; };
  }, [open, seq]);
  const counts = useMemo(() => (data && plugins ? catalogueCounts(catalogueItems({ data, entries: plugins, t })) : null), [data, plugins]);
  return { data, usage, counts };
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
  const requestFor = group => (passed && !passed.page && passed.group === group ? passed : null); // a page's request is the stack's (below)
  const groups = GROUP_PAGES;
  // The group chosen by the person or by a request. A computer always shows one (the first one of the list until another is chosen); a phone shows the list while it is null.
  const [chosen, setChosen] = useState(null);
  const focusTitle = useRef(false);
  // Each choice of a group from its row, also of the one that is chosen already under a page.
  const [visit, setVisit] = useState(0);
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
  const search = { query, setQuery, results, tokens, pick };
  // A group page that has the tab row opens on a tab that has something of it (Shared for a page of shared parts, a device for the one of per-device parts).
  const showGroup = id => { focusTitle.current = true; setChosen(id); setVisit(count => count + 1); };
  const choose = id => pages.clear({ done: () => {
    if (tab !== null && groupHasTabs(id)) { const wanted = tabForTarget({ group: id, section: '' }, tab, { shared }); if (wanted && wanted !== tab) chooseTab(wanted); }
    showGroup(id);
  } });
  // The home's rows: the apps and the usage of the last 30 days, then the four sections.
  const home = useHomeData(open);
  const sections = useMemo(() => homeSections({ data: home.data, usage: home.usage, android: Boolean(androidAppHandler()) }), [home.data, home.usage]);
  // The pages opened from here (use-settings-pages.mjs): drawn inside Settings, in the pane on a computer and as sub-pages of the layer on a phone.
  const pages = useSettingsPages({ ui, open, wide, sections, pane, onEmptied: list => { if (list && !wide) setChosen(null); } });
  const { stack } = pages;
  // A computer marks the row of the page at the bottom of the stack; on a phone a link to a page with a row of its own has the list under it.
  const bottom = stack.pages.length ? stack.pages[0] : null;
  const rootPage = wide && bottom && hasRow(sections, bottom.id) ? bottom.id : null;
  const listUnder = !wide && Boolean(bottom && bottom.link && hasRow(sections, bottom.id));
  const top = stack.pages.length ? stack.pages[stack.pages.length - 1] : null;
  const topHasBack = Boolean(top) && (stack.pages.length > 1 || !rootPage);
  const [host, setHost] = useState(null);
  const api = useRef(pages);
  api.current = pages;
  // The rows of the home and the links inside a page open a page through this (plugin-pages.mjs), and T-Attention's first-run guide opens Telegram's (attention-slots.mjs).
  useEffect(() => {
    const openPage = id => {
      if (!ui.get().settingsOpen) return false; // on its way out: the caller opens Settings on the page instead
      api.current.push(pageIdOf(id), { outside: true });
      return true;
    };
    const stopRows = setPluginPageOpener(openPage);
    const stopGuide = setAttentionPluginPageOpener(page => {
      const id = typeof page === 'string' ? page : page && page.kind === 'rules' ? RULES_PAGE_ID : page && page.name;
      return id ? openPage(id) : false;
    });
    return () => { stopRows(); stopGuide(); };
  }, [ui]);
  // A request (settings-target.mjs): a page, or a part of one, is opened inside Settings; a group takes the place of the pages that are open.
  const timers = useRef([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const bringIntoView = section => {
    const go = () => {
      const node = document.getElementById(`h5-sec-${section}`);
      const box = node && (wide ? pane.current : node.closest('.h5-plugin-page-body'));
      if (box) box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top; // by hand: scrollIntoView would move the sliding layer too
    };
    timers.current.forEach(clearTimeout);
    timers.current = [setTimeout(go, 150), setTimeout(go, 600)];
  };
  useEffect(() => {
    if (!passed) return;
    if (passed.page) {
      const id = pageIdOf(passed.page);
      // What is under the page: "Apps and plugins", and for a notifier's page or the rules T-Attention's page (on a phone: with the list under that).
      pages.link(id, { done: () => { setChosen(!wide && (isNotifierPage(id) || hasRow(sections, id)) ? null : 'plugins'); if (passed.section) bringIntoView(passed.section); } });
      return;
    }
    const info = groupInfo(passed.group);
    if (info && info.type === 'group') pages.clear({ done: () => showGroup(passed.group) });
  }, [passed && passed.seq]); // eslint-disable-line react-hooks/exhaustive-deps -- a new request
  // On a computer a page that comes starts at its top; a step back gives the place and the focus of before.
  const seen = useRef(0);
  useLayoutEffect(() => {
    if (!top || top.key <= seen.current) return;
    seen.current = top.key;
    if (wide && pane.current) pane.current.scrollTop = 0;
  }, [top && top.key]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new page
  useLayoutEffect(() => {
    if (!stack.returned || !stack.back) return;
    const { focus, scroll } = stack.back;
    if (wide && pane.current) pane.current.scrollTop = scroll;
    const usable = node => Boolean(node && node !== document.body && node.isConnected && node.getClientRects().length && !node.closest('[inert]'));
    const title = top ? document.getElementById(`h5-plugin-page-title-${top.id.replace(/[^a-z0-9-]/g, '-')}`) : document.getElementById(wide ? `h5-set-${current}-title` : 'h5-settings-page-title');
    const node = usable(focus) ? focus : title;
    if (usable(node)) node.focus({ preventScroll: true });
  }, [stack.returned]); // eslint-disable-line react-hooks/exhaustive-deps -- only a step back
  // What PluginsGroup draws: the stack, and on a phone the pages still on their way out, in the order they came.
  const drawn = [...stack.pages.map((entry, index) => ({ entry, index })), ...stack.leaving.map(entry => ({ entry, index: -1 }))]
    .sort((a, b) => a.entry.key - b.entry.key)
    .map(({ entry, index }) => {
      const leaving = index < 0;
      const under = index > 0 ? pageTitle(stack.pages[index - 1].id, { t }).text : '';
      const info = current ? groupInfo(current) : null;
      return {
        id: entry.id, key: entry.key, link: entry.link,
        frame: {
          wide, leaving, live: open && !leaving, covered: !leaving && index < stack.pages.length - 1, hasBack: !leaving && (index > 0 || !rootPage),
          backName: under || (info ? t(info.title) : ''), onBack: pages.pop, onExited: () => pages.forget(entry.key),
        },
      };
    });
  const pagesForGroup = { host, drawn, outside: stack.outside, popped: stack.popped, onOpen: id => pages.push(id), onNotifier: pages.under, onRemoved: pages.drop };
  const onRow = row => {
    if (row.type === 'group') choose(row.id);
    else if (row.type === 'all-apps') { if (ui.actions.openAllApps) ui.actions.openAllApps(); }
    else if (row.type === 'android') ui.actions.openSettings(); // posts `settings` to the Android app (h5.js openSettings)
    else if (row.page) { if (pane.current && wide) pane.current.scrollTop = 0; openPluginPage(row.page); }
  };
  // A newly chosen group starts at its top, and its title takes the focus when the person chose it (a screen reader reads where it is).
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
    if (!focusTitle.current || !current) return;
    focusTitle.current = false;
    const title = document.getElementById(wide ? `h5-set-${current}-title` : 'h5-settings-page-title');
    if (title && wide) title.focus({ preventScroll: true });
  }, [current, visit]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new showing of a group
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
      <PluginsGroup state={state} ui={ui} request={requestFor('plugins')} pages={pagesForGroup} />
      <UsageRecordingGroup ui={ui} request={requestFor('usage-recording')} />
      <AgentChangesGroup request={requestFor('agent-changes')} />
      <VersionUpdatesGroup ui={ui} request={requestFor('version-updates')} />
    </SettingsNav.Provider>
  );
  const compact = wide && state.input === 'pointer';
  const list = <HomeList sections={sections} current={rootPage ? null : current} page={rootPage} wide={wide} compact={compact} counts={home.counts} onRow={onRow} />;
  if (wide) {
    return (
      <WidePage ui={ui} list={list} current={current} compact={compact} close={close} pane={pane} search={search} open={open} done={done}
        pageKey={top ? top.key : 0} step={topHasBack ? pages.pop : undefined} setHost={setHost}>
        <DenseTheme on={compact}>{tree}</DenseTheme>
      </WidePage>
    );
  }
  return (
    <PhonePage state={state} ui={ui} list={list} current={listUnder ? null : current} back={() => setChosen(null)} close={close} pane={pane} search={search} open={open} done={done}
      covered={Boolean(top)} step={top ? pages.pop : undefined} setHost={setHost}>{tree}</PhonePage>
  );
}

function WidePage({ ui, list, current, compact, close, pane, search, open, done, pageKey, step, setHost, children }) {
  const root = useRef(null);
  // The focus moves into the page (the chosen group of the list) and goes back to the button that opened it when the layer closes (the layer's own focus return does the second).
  useEffect(() => {
    const tabNode = root.current && root.current.querySelector('.h5-settings-row[tabindex="0"]');
    if (tabNode && !root.current.contains(document.activeElement)) tabNode.focus({ preventScroll: true });
  }, []);
  // The layer (TopLayer.jsx): the panel right of the rail, the rail still usable. Two panes keep the group pages and the pages opened from them in it; Escape takes one step back from a page that
  // has a back line, else it closes the panel (back.mjs too).
  return (
    <TopLayer id="h5-settings" surface="settings" open={open} wide onClose={close} onStep={step} onExited={done} title={t('Settings')} titleId="h5-settings-title" closeId="h5-close-settings" paperClassName="h5-settings-page">
      <Box ref={root} role="region" aria-labelledby="h5-settings-title" className="h5-settings-layout" data-layout="wide" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
        <Box component="nav" aria-label={t('Settings')} className="h5-settings-list" sx={{ flex: '0 0 248px', width: 248, display: 'flex', flexDirection: 'column', minHeight: 0, borderRight: 1, borderColor: 'divider' }}>
          <SettingsSearch query={search.query} setQuery={search.setQuery} />
          <Box className="h5-settings-scroll" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
            {search.tokens.length ? <SearchResults results={search.results} onPick={search.pick} compact={compact} /> : list}
          </Box>
          <PageFooter ui={ui} compact={compact} />
        </Box>
        <Box ref={pane} className="h5-settings-body" sx={{ flex: '1 1 auto', minWidth: 0, overflowY: 'auto', px: 3, py: 2, ...dense({ paddingTop: '12px', paddingBottom: '12px' }) }}>
          <Box sx={{ display: 'flex', alignItems: 'flex-start' }}>
            <Box className="h5-settings-column" sx={theme => ({ flex: `0 1 ${theme.settingsFrame.column}px`, minWidth: 0 })}>
              {/* The groups stay mounted under an open page; the pages are drawn beside them (PluginMarketGroup.jsx). */}
              <Box sx={{ display: pageKey ? 'none' : 'contents' }}>{children}</Box>
              <Box ref={setHost} sx={{ display: 'contents' }} />
            </Box>
            <SettingsIndex paneRef={pane} group={current} page={pageKey} />
          </Box>
        </Box>
      </Box>
    </TopLayer>
  );
}

const AppTitle = ({ id, children, focusable = false }) => (
  <Typography id={id} variant="h6" component="h1" noWrap tabIndex={focusable ? -1 : undefined} sx={{ flex: '1 1 auto', minWidth: 0, outline: 'none' }}>{children}</Typography>
);

function PhonePage({ state, ui, list, current, back, close, pane, search, open, done, covered, step, setHost, children }) {
  const info = current ? groupInfo(current) : null;
  // The title of the group's page is what was last shown, so it does not go blank while the page slides away.
  const lastTitle = useRef('');
  if (info) lastTitle.current = info.title;
  const entered = () => { const title = document.getElementById('h5-settings-page-title'); if (title && !covered) title.focus({ preventScroll: true }); };
  // The layer (TopLayer.jsx): a top sheet with the list; a group opens as a sub-page that slides in inside it (LayerSub), with its own back arrow. Escape and the system's Back
  // go one step: the group first, then the layer.
  const sub = (
    <LayerSub id="h5-settings-page" surface="settings:group" open={Boolean(current)} keepMounted onEntered={entered} labelledBy="h5-settings-page-title">
      <Box inert={covered} sx={{ display: 'contents' }}>
      <Box className="h5-layer-bar" data-layer-bar sx={SHEET_HEADER_SX}>
        <IconButton id="h5-settings-back" onClick={back} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
        <AppTitle id="h5-settings-page-title" focusable>{lastTitle.current ? t(lastTitle.current) : ''}</AppTitle>
      </Box>
      <Box ref={pane} className="h5-settings-body" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', p: 2, pb: 4 }}>{children}</Box>
      </Box>
    </LayerSub>
  );
  return (
    <TopLayer id="h5-settings" surface="settings" open={open} onClose={close} onStep={step || (current ? back : undefined)} onExited={done} title={t('Settings')} titleId="h5-settings-title" closeId="h5-close-settings"
      paperClassName="h5-settings-page" sub={<>{sub}<Box ref={setHost} /></>}>
      <Box className="h5-settings-list" data-layout="phone" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        <SettingsSearch query={search.query} setQuery={search.setQuery} />
        {search.tokens.length ? <SearchResults results={search.results} onPick={search.pick} /> : (
          <>
            <QuickSwitches ui={ui} />
            {list}
          </>
        )}
        <Box sx={{ flex: '1 1 auto', minHeight: 16 }} />
        <PageFooter ui={ui} phone />
      </Box>
    </TopLayer>
  );
}
