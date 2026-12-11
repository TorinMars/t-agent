import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { Pill, api, errorText, named, t } from './common.jsx';
import { Feedback, Field, Group, Hint, SettingsCard, useFeedback } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { BASE } from './attention-feed.mjs';
import { InTab, deviceTargets, useDeviceTargets, useMainShared } from './DeviceTarget.jsx';
import { devicePath } from './device-target.mjs';
import { setAttentionPluginPageOpener } from './attention-slots.mjs';
import { normalizePlugins } from './plugins-model.mjs';
import { applyUpdates, normalizeMarket, updatesSummary } from './market-model.mjs';
import { ConfirmInstallDialog, GitUrlDialog, LinkDialog, RemoveEverywhereDialog, SourcesDialog } from './MarketDialogs.jsx';
import { MARKET_KINDS, RULES_PAGE_ID, catalogEntries, engineRows, installedRows, listEntryFor, marketRows } from './plugin-catalog.mjs';
import { Chevron } from './PluginSettings.jsx';
import { PluginPage } from './PluginPage.jsx';
import { DevicePluginsSection } from './DevicePlugins.jsx';
import { notePagesChanged, pageIdOf, setPluginPageOpener } from './plugin-pages.mjs';

// "Plugin market" (Settings › Shared; "The Plugin market" in docs/design/plugin-market.md): two tabs, Installed (what every device has) and Market (every
// plugin, installed or not, with Install), and the page of each plugin (PluginPage.jsx), where its settings are. A plugin is installed on every device:
// Install puts it into the shared list (PUT /api/plugin-market/installed, a core settings group kept on the main engine), and every linked engine installs
// it itself (services/plugins-everywhere.js). What the group reads each time it opens, and again while a page is open:
//   GET /api/plugin-market/status            this engine's plugins and their state (404 on an older server: the overview stands in)
//   GET /api/plugin-market/installed         the shared list
//   GET /api/attention/plugins               the listeners and notifiers with their setup (plugins-model.mjs)
//   GET /api/attention/market                every plugin of the indexes, merged with what is installed here (market-model.mjs)
//   GET /api/device-settings/<id>/plugin-market/status   each linked engine's state (404: an engine too old to install plugins from here)
// Plugin names, versions and descriptions from a manifest or an index are plugin content: not translated.

const POLL_MS = 4000;
const soft = promise => promise.then(value => value, error => (error && error.status === 404 ? null : Promise.reject(error)));

// One row of either tab: title, chips and one line, opening the plugin's page; in the Market tab a plugin that is not installed has Install.
function CatalogRow({ entry, action, busy, locked, onOpen, onInstall }) {
  const install = action === 'install';
  return (
    <ListItem
      disablePadding divider className="h5-catalog-row" data-id={entry.id} data-kind={entry.kind} data-installed={entry.installed ? 'true' : 'false'}
      secondaryAction={install ? <Button size="small" variant="outlined" className="h5-catalog-install" disabled={busy || locked} onClick={() => onInstall(entry)}>{t('Install')}</Button> : null}
      sx={{ '& .MuiListItemSecondaryAction-root': { right: 8 } }}
    >
      <ListItemButton className="h5-catalog-open" onClick={() => onOpen(entry.id)} sx={{ minHeight: 72, px: 2, pr: install ? 13 : 2, gap: 1 }}>
        <ListItemText
          primary={<Box component="span" translate={entry.translate ? undefined : 'no'} sx={{ overflowWrap: 'anywhere' }}>{entry.title}</Box>}
          secondary={(
            <Box component="span" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mt: 0.5 }}>
              {entry.description ? <Box component="span" translate={entry.translate ? undefined : 'no'} sx={{ overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{entry.description}</Box> : null}
              {entry.chips.length ? <Box component="span" className="h5-plugin-chips" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>{entry.chips.map(chip => <Pill key={chip.key} className="h5-plugin-chip" data-chip={chip.key} label={chip.label} tone={chip.tone} />)}</Box> : null}
            </Box>
          )}
          slotProps={{ primary: { variant: 'body1' }, secondary: { variant: 'body2', component: 'span' } }}
        />
        {install ? null : <Chevron />}
      </ListItemButton>
    </ListItem>
  );
}

const ListCard = ({ id, label, children }) => (
  <SettingsCard id={id} sx={{ p: 0, gap: 0, overflow: 'hidden' }}>
    <List disablePadding aria-label={label} sx={{ '& > li:last-of-type': { borderBottom: 0 } }}>{children}</List>
  </SettingsCard>
);

export function PluginsGroup({ state, ui, request, pageRequest = null }) {
  const [opened, setOpened] = useState(0);
  const [tab, setTab] = useState('installed');
  const [local, setLocal] = useState(undefined); // undefined: not read; null: an older server
  const [list, setList] = useState(null);
  const [overview, setOverview] = useState(null);
  const [market, setMarket] = useState(null);
  const [statuses, setStatuses] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pages, setPages] = useState([]); // the open pages, the last on top
  const [loggingIn, setLoggingIn] = useState(false); // a Telegram login was left half way: the row says so
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState(null); // the request of ConfirmInstallDialog
  const [removing, setRemoving] = useState(null);
  const [dialog, setDialog] = useState(''); // 'git' | 'link' | 'sources'
  const [checking, setChecking] = useState(false);
  const [feedback, say] = useFeedback();
  const updates = useRef(null); // the last answer of GET /market/updates, laid over each listing
  const targets = useDeviceTargets();
  const main = useMainShared();
  const localSource = (state.sources || []).find(source => source.key === 'local');
  const localName = (localSource && localSource.name) || (local && typeof local.name === 'string' ? local.name : ''); // the engine that serves the page

  const loadEngines = async () => {
    const devices = deviceTargets().devices || [];
    const next = {};
    await Promise.all(devices.filter(device => device.online && device.supported !== false).map(async device => {
      try { next[String(device.id)] = (await api('GET', devicePath(device, '/api/plugin-market/status'))) || { failure: 'old' }; }
      catch (error) { next[String(device.id)] = { failure: error && error.status === 404 ? 'old' : 'error' }; }
    }));
    setStatuses(current => ({ ...Object.fromEntries(Object.entries(current).filter(([key]) => key === 'local')), ...next }));
  };
  const load = async () => {
    setLoading(true);
    const failures = [];
    const take = (promise, set) => promise.then(set, error => { failures.push(errorText(error)); });
    await Promise.all([
      take(soft(api('GET', '/api/plugin-market/status')), value => { setLocal(value); setStatuses(current => ({ ...current, local: value || { failure: 'old' } })); }),
      take(soft(api('GET', '/api/plugin-market/installed')), setList),
      take(soft(api('GET', `${BASE}/plugins`)).then(data => (data ? normalizePlugins(data) : null)), setOverview),
      take(soft(api('GET', `${BASE}/market`)).then(data => (data ? normalizeMarket(data) : null)), data => setMarket(data ? { ...data, plugins: applyUpdates(data.plugins, updates.current) } : null)),
      loadEngines(),
    ]);
    setLoaded(true); setLoading(false);
    if (failures.length) say(`${t('Failed')}: ${failures[0]}`, true);
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group opens
  // While a page is open the states of the engines are read again, so an install that runs elsewhere shows up.
  useEffect(() => {
    if (!pages.length) return undefined;
    const timer = setInterval(() => {
      void soft(api('GET', '/api/plugin-market/status')).then(value => { setLocal(value); setStatuses(current => ({ ...current, local: value || { failure: 'old' } })); }, () => {});
      void loadEngines();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pages.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps -- only whether a page is open
  // A page lives on top of the sheet: it cannot stay behind when the sheet closes by itself.
  useEffect(() => ui.subscribe(() => { if (!ui.get().settingsOpen) setPages(current => (current.length ? [] : current)); }), [ui]);
  // A deep link to a part of a page, or to a page itself, opens that page (settings-target.mjs `page`): the page of a plugin, of an app, T-Attention's or Manage apps. The
  // request is the one of any group (`pageRequest`), so the pages of the Apps section and of General open through the same stack. A part of the page is brought into view.
  const placed = useRef(null);
  useEffect(() => {
    if (!pageRequest || !pageRequest.page || placed.current === pageRequest.seq) return undefined;
    placed.current = pageRequest.seq;
    setOpened(count => count + 1);
    setPages([pageIdOf(pageRequest.page)]);
    if (!pageRequest.section) return undefined;
    const go = () => { const node = document.getElementById(`h5-sec-${pageRequest.section}`); if (node && node.scrollIntoView) node.scrollIntoView({ block: 'start' }); };
    const first = setTimeout(go, 150);
    const later = setTimeout(go, 600);
    return () => { clearTimeout(first); clearTimeout(later); };
  }, [pageRequest]);
  // The rows of the home open a page through the same stack (plugin-pages.mjs).
  useEffect(() => setPluginPageOpener(page => { setOpened(count => count + 1); setPages(current => [...current, page]); return true; }), []);
  // T-Attention's first-run guide opens Telegram's page (attention-slots.mjs).
  useEffect(() => setAttentionPluginPageOpener(page => {
    const id = typeof page === 'string' ? page : page && page.kind === 'rules' ? RULES_PAGE_ID : page && page.name;
    if (!id) return false;
    setPages(current => [...current, id]);
    return true;
  }), []);

  const engines = useMemo(() => engineRows({ localName, devices: targets.devices || [], statuses }), [localName, targets.devices, statuses]);
  const entries = useMemo(() => catalogEntries({ local: local || null, overview, market, list, engines, learn: state.learnEnabled !== false, t }), [local, overview, market, list, engines, state.learnEnabled]);
  // The features (T-Attention, Browser extension, Mail, Learn) are not plugins to install here: T-Attention is in General, the apps are in the Apps section.
  const plugins = useMemo(() => entries.filter(entry => !entry.feature), [entries]);
  const open = id => setPages(current => [...current, id]);
  const back = () => { setPages(current => current.slice(0, -1)); void load(); notePagesChanged(); };

  // ---- Install, update and remove ----
  const share = async (name, entry) => {
    if (list === null) return ''; // an older server: the plugin stays on this device
    try { await api('PUT', '/api/plugin-market/installed', { plugins: { [name]: entry } }); return ''; }
    catch (error) { return errorText(error); }
  };
  const setLearn = async on => {
    const data = await api('PUT', '/api/learn/enabled', { enabled: on });
    const now = !(data && data.enabled === false);
    if (ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(now);
  };
  const install = async entry => {
    if (entry.id === 'feature:learn') {
      setBusy(entry.id);
      try { await setLearn(true); say(`${t('Installed')}: ${entry.title}`); }
      catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
      finally { setBusy(''); }
      return;
    }
    if (!entry.market) return;
    setConfirming({ mode: 'install', name: entry.name });
  };
  const installed = async (result, request) => {
    setConfirming(null);
    const plugin = (result && result.plugin) || null;
    const name = (plugin && plugin.name) || request.name || '';
    const entry = listEntryFor(plugin);
    const shared = entries.find(item => item.id === name);
    const failed = entry && (request.mode !== 'update' || (shared && shared.shared)) ? await share(name, entry) : '';
    if (failed) say(`${t('Installed on this device, but the other devices could not be told')}: ${failed}`, true);
    else say(`${request.mode === 'update' ? t('Updated') : t('Installed')}: ${name}${entry && list !== null ? ` · ${t('Every linked device installs it too.')}` : ''}`);
    updates.current = null;
    void load();
  };
  const remove = entry => {
    if (entry.id === 'feature:learn') {
      setBusy(entry.id);
      void setLearn(false).then(() => say(`${t('Removed')}: ${entry.title}`), error => say(`${t('Failed')}: ${errorText(error)}`, true)).finally(() => setBusy(''));
      return;
    }
    const here = Boolean(local ? (local.plugins || []).some(item => item.name === entry.name && item.installed && !item.builtIn) : entry.installed && !entry.shared);
    setRemoving({ name: entry.name, here: here || entry.local, shared: entry.shared, dev: entry.local });
  };
  const retry = async (entry, key) => {
    setBusy(`retry:${key}`);
    const path = `/api/plugin-market/retry/${encodeURIComponent(entry.name)}`;
    try { await api('POST', key === 'local' ? path : devicePath({ id: key }, path)); }
    catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(''); void load(); }
  };
  const checkUpdates = async () => {
    setChecking(true);
    try { updates.current = await api('GET', `${BASE}/market/updates`); say(updatesSummary(updates.current, { t })); await load(); }
    catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setChecking(false); }
  };
  const locked = main.locked && list !== null; // the shared list lives on the main engine: while it cannot be reached nothing is installed from here
  const actions = { install: entry => void install(entry), update: entry => setConfirming({ mode: 'update', name: entry.name }), remove, retry: (entry, key) => void retry(entry, key), busy, locked, lockLine: main.line };
  const ctx = { wide: Boolean(state.wide), ui, opened, entries, overview, market, engines, localName, loaded, reload: () => void load(), loggingIn, setLoggingIn, actions };

  const installedList = installedRows(plugins);
  const shown = marketRows(plugins, { q: query, kind });
  return (
    <>
    <Group id="plugins" title="Plugins and market" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="plugin-market">
        <Box id="h5-sec-plugin-market" sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, scrollMarginTop: 24 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, borderBottom: 1, borderColor: 'divider' }}>
            <Tabs value={tab} onChange={(_, value) => setTab(value)} aria-label={t('Plugins and market')} sx={{ flex: '1 1 auto', minHeight: 48 }}>
              <Tab value="installed" id="h5-plugins-tab-installed" aria-controls="h5-plugins-panel-installed" label={t('Installed')} />
              <Tab value="market" id="h5-plugins-tab-market" aria-controls="h5-plugins-panel-market" label={t('Market')} />
            </Tabs>
            <IconButton id="h5-plugins-refresh" disabled={loading || !opened} onClick={() => void load()} {...named(t('Refresh'))}><Icon name="reload" size={22} /></IconButton>
          </Box>
          {locked ? <Hint id="h5-plugins-locked">{t(main.line)}</Hint> : null}
          <Feedback id="h5-plugins-feedback" feedback={feedback} />
          <Box id="h5-plugins-panel-installed" role="tabpanel" aria-labelledby="h5-plugins-tab-installed" hidden={tab !== 'installed'} aria-busy={loading ? 'true' : 'false'} sx={{ display: tab === 'installed' ? 'flex' : 'none', flexDirection: 'column', gap: 1.5 }}>
            <Hint>{t('Installed on every device. Open a plugin for its settings and its state on each device.')}</Hint>
            {!loaded ? <Hint id="h5-plugins-loading">{t('Loading…')}</Hint> : (
              <ListCard id="h5-plugins-installed" label={t('Installed')}>
                {installedList.map(entry => <CatalogRow key={entry.id} entry={entry} action="open" onOpen={open} />)}
              </ListCard>
            )}
          </Box>
          <Box id="h5-plugins-panel-market" role="tabpanel" aria-labelledby="h5-plugins-tab-market" hidden={tab !== 'market'} sx={{ display: tab === 'market' ? 'flex' : 'none', flexDirection: 'column', gap: 1.5 }}>
            <Field id="h5-market-search" label="Search plugins" type="search" value={query} onChange={event => setQuery(event.target.value)} />
            <Box id="h5-market-kinds" role="group" aria-label={t('Kind')} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {MARKET_KINDS.filter(option => option.key !== 'feature').map(option => (
                <Button
                  key={option.key || 'all'} size="small" className="h5-market-kind-filter" data-kind={option.key} aria-pressed={kind === option.key ? 'true' : 'false'}
                  variant={kind === option.key ? 'contained' : 'outlined'} onClick={() => setKind(option.key)} sx={{ borderRadius: 4, minWidth: 44, px: 1.5 }}
                >{t(option.label)}</Button>
              ))}
            </Box>
            {market && market.errors && market.errors.length ? (
              <Box id="h5-market-source-errors" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                {market.errors.map(text => <Typography key={text} variant="body2" color="warning.light" sx={{ overflowWrap: 'anywhere' }}>{t(text)}</Typography>)}
              </Box>
            ) : null}
            {!loaded ? <Hint id="h5-market-loading">{t('Loading…')}</Hint> : (
              <ListCard id="h5-market-list" label={t('Market')}>
                {shown.map(entry => <CatalogRow key={entry.id} entry={entry} action={entry.action} busy={busy === entry.id} locked={locked && entry.id !== 'feature:learn'} onOpen={open} onInstall={item => void install(item)} />)}
                {!shown.length ? <ListItem><Hint id="h5-market-empty">{query || kind ? t('No plugins match the search') : t('No plugins in the indexes')}</Hint></ListItem> : null}
              </ListCard>
            )}
            <Box id="h5-market-tools" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              <Button size="small" id="h5-market-git-open" disabled={locked} onClick={() => setDialog('git')}>{t('Install from Git URL…')}</Button>
              <Button size="small" id="h5-market-link-open" onClick={() => setDialog('link')}>{t('Link local folder…')}</Button>
              <Button size="small" id="h5-market-updates" disabled={checking} onClick={() => void checkUpdates()}>{t('Check for updates')}</Button>
              <Button size="small" id="h5-market-sources-open" onClick={() => setDialog('sources')}>{t('Sources')}</Button>
            </Box>
          </Box>
        </Box>
      </InTab>
      <InTab part="device-plugins"><DevicePluginsSection ui={ui} opened={opened} /></InTab>
    </Group>
      {pages.map((id, index) => <PluginPage key={`${index}:${id}`} id={id} ctx={ctx} onBack={back} onOpen={open} />)}
      <ConfirmInstallDialog request={confirming} onClose={() => setConfirming(null)} onInstalled={(result, request) => void installed(result, request)} />
      <RemoveEverywhereDialog entry={removing} onClose={() => setRemoving(null)} onRemoved={entry => { setRemoving(null); setPages(current => current.filter(id => id !== entry.name)); say(`${entry.dev ? t('Unlinked') : t('Removed')}: ${entry.name}`); void load(); }} />
      <GitUrlDialog open={dialog === 'git'} onClose={() => setDialog('')} onContinue={url => { setDialog(''); setConfirming({ mode: 'git', url }); }} />
      <LinkDialog open={dialog === 'link'} onClose={() => setDialog('')} onLinked={result => { setDialog(''); say(`${t('Linked')}: ${(result && result.plugin && result.plugin.name) || ''} · ${t('A linked folder stays on this device.')}`); void load(); }} />
      <SourcesDialog open={dialog === 'sources'} onClose={edited => { setDialog(''); if (edited) void load(); }} />
    </>
  );
}
