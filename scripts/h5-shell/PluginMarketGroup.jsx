import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { api, errorText, t } from './common.jsx';
import { Feedback, Group, Hint, useFeedback } from './Form.jsx';
import { BASE } from './attention-feed.mjs';
import { InTab, deviceTargets, useDeviceTargets, useMainShared } from './DeviceTarget.jsx';
import { devicePath } from './device-target.mjs';
import { setAttentionPluginPageOpener } from './attention-slots.mjs';
import { normalizePlugins } from './plugins-model.mjs';
import { applyUpdates, normalizeMarket, updatesSummary } from './market-model.mjs';
import { ConfirmInstallDialog, GitUrlDialog, LinkDialog, RemoveEverywhereDialog, SourcesDialog } from './MarketDialogs.jsx';
import { RULES_PAGE_ID, catalogEntries, engineRows, listEntryFor } from './plugin-catalog.mjs';
import { CatalogueList } from './CatalogueList.jsx';
import { catalogueItems, olderEngines } from './catalogue-model.mjs';
import { useAppActions } from './AppMenu.jsx';
import { appsUrl } from './android-apps.mjs';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { PluginPage } from './PluginPage.jsx';
import { notePagesChanged, pageIdOf, setPluginPageOpener } from './plugin-pages.mjs';
import { settingsTarget } from './settings-target.mjs';

// "Apps and plugins" (Settings › Apps; "Apps and plugins" in docs/design/plugin-market.md): one list of the apps of the registry and the plugins of the Plugin market
// (CatalogueList.jsx draws it, catalogue-model.mjs makes it), and the page of each (AppPage.jsx, PluginPage.jsx). An app is turned on and off (PUT /api/apps/<id>); a plugin
// is installed on every device: Install puts it into the shared list (PUT /api/plugin-market/installed, a core settings group kept on the main engine), and every linked
// engine installs it itself (services/plugins-everywhere.js). What the group reads each time it opens, and again while a page is open:
//   GET /api/apps                            the apps that are on and pinned
//   GET /api/plugin-market/status            this engine's plugins and their state (404 on an older server: the overview stands in)
//   GET /api/plugin-market/installed         the shared list
//   GET /api/attention/plugins               the listeners and notifiers with their setup (plugins-model.mjs)
//   GET /api/attention/market                every plugin of the indexes, merged with what is installed here (market-model.mjs)
//   GET /api/device-settings/<id>/plugin-market/status   each linked engine's state (404: an engine too old to install plugins from here)
// Plugin names, versions and descriptions from a manifest or an index are plugin content: not translated.

const POLL_MS = 4000;
const soft = promise => promise.then(value => value, error => (error && error.status === 404 ? null : Promise.reject(error)));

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
  const [apps, setApps] = useState(null); // GET /api/apps; null until read
  const [appsFailed, setAppsFailed] = useState(false);
  const [kept, setKept] = useState(() => new Set()); // apps switched off on this visit of the Installed tab: their rows stay, greyed
  const [oldEngines, setOldEngines] = useState([]); // names of the linked engines that ignore the list of apps
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState(null); // the request of ConfirmInstallDialog
  const [removing, setRemoving] = useState(null);
  const [dialog, setDialog] = useState(''); // 'git' | 'link' | 'sources'
  const [checking, setChecking] = useState(false);
  const [feedback, say] = useFeedback();
  const updates = useRef(null); // the last answer of GET /market/updates, laid over each listing
  const targets = useDeviceTargets();
  const main = useMainShared();
  const [synced, track, clearSync] = useSyncAfterSave('apps-enabled');
  const actionsOfApps = useAppActions(ui, answer => { if (answer) { setApps(answer); setAppsFailed(false); notePagesChanged(); } });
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
      api('GET', appsUrl()).then(answer => { setApps(answer); setAppsFailed(false); if (ui.actions.setAppsData) ui.actions.setAppsData(answer); }, () => setAppsFailed(true)),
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
  // The engines that are online and have no list of apps (a 404 of the route, or a version without per-device settings at all).
  useEffect(() => {
    if (!opened) return undefined;
    let live = true;
    const devices = (deviceTargets().devices || []).filter(device => device.online);
    void Promise.all(devices.map(async device => {
      if (device.supported === false) return { name: device.name, old: true };
      try { await api('GET', devicePath(device, '/api/apps')); return { name: device.name, old: false }; }
      catch (error) { return { name: device.name, old: Boolean(error && error.status === 404) }; }
    })).then(results => { if (live) setOldEngines(olderEngines(results)); });
    return () => { live = false; };
  }, [opened, targets.devices]);
  // While a page is open the states of the engines are read again, so an install that runs elsewhere shows up.
  useEffect(() => {
    if (!pages.length) return undefined;
    const timer = setInterval(() => {
      void soft(api('GET', '/api/plugin-market/status')).then(value => { setLocal(value); setStatuses(current => ({ ...current, local: value || { failure: 'old' } })); }, () => {});
      void loadEngines();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pages.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps -- only whether a page is open
  // A request for a view of the list (settings-target.mjs): the apps (the old "Manage apps"), what can be added ("Add or manage"), or the list as it is.
  const viewed = useRef(null);
  useEffect(() => {
    if (!request || request.page || viewed.current === request.seq) return;
    viewed.current = request.seq;
    setPages([]);
    if (request.section === 'apps-manage') { setTab('installed'); setKind('app'); setQuery(''); }
    else if (request.section === 'apps-available') { setTab('available'); setKind(''); setQuery(''); }
    else if (request.section === 'plugin-market') { setTab('installed'); setKind(''); setQuery(''); }
  }, [request]);
  // A page lives on top of the sheet: it cannot stay behind when the sheet closes by itself. On a computer it goes up with the sheet (PanelPage.jsx) and goes
  // with its content; the stack is emptied if Settings is opened again before that.
  useEffect(() => {
    let was = Boolean(ui.get().settingsOpen);
    return ui.subscribe(() => {
      const { settingsOpen, wide } = ui.get();
      const reopened = Boolean(settingsOpen) && !was;
      was = Boolean(settingsOpen);
      if (reopened || (!settingsOpen && !wide)) setPages(current => (current.length ? [] : current));
    });
  }, [ui]);
  const openPages = useRef(0);
  openPages.current = pages.length;
  // A link from a page into a group of Settings ("Usage recording" on Usage time's page) opens that group under the pages: they close, so it is on top.
  useEffect(() => {
    let seen = ui.get().settingsTarget;
    return ui.subscribe(() => {
      const next = ui.get().settingsTarget;
      if (next === seen) return;
      seen = next;
      const target = next && settingsTarget(next.id);
      // With no page on top nothing closes, so there is nothing to ask about (a link to a part of the group that is shown keeps the cards as they are).
      if (!target || target.page || !openPages.current) return;
      const close = () => setPages(current => (current.length ? [] : current));
      const leave = ui.settingsLeave ? ui.settingsLeave() : true;
      if (leave === true) close(); else void leave.then(ok => { if (ok) close(); });
    });
  }, [ui]);
  // A deep link to a part of a page, or to a page itself, opens that page (settings-target.mjs `page`): the page of a plugin, of an app or T-Attention's. The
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
  const items = useMemo(() => catalogueItems({ data: apps, entries, t }), [apps, entries]);
  const open = id => setPages(current => [...current, id]);
  // On a computer the page that was left stays drawn while it goes back up (PanelPage.jsx).
  const [leaving, setLeaving] = useState(null); // { id, index }
  const back = () => {
    if (state.wide && pages.length) setLeaving({ id: pages[pages.length - 1], index: pages.length - 1 });
    setPages(current => current.slice(0, -1));
    void load();
    notePagesChanged();
  };
  const leaveTab = value => { setKept(new Set()); setTab(value); };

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
    void load().then(notePagesChanged);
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

  // An app's switch and Turn on: at once on the server (apps-actions.mjs); turning off has the Undo capsule.
  const changeApp = async (item, on) => {
    setBusy(item.key);
    clearSync();
    if (!on) setKept(current => new Set(current).add(item.key));
    const answer = await (on ? actionsOfApps.turnOn(item.app) : actionsOfApps.turnOff(item.app));
    setBusy('');
    if (answer) void track(); else void load();
  };
  const tools = (
    <Box id="h5-market-tools" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <Button size="small" id="h5-market-git-open" disabled={locked} onClick={() => setDialog('git')}>{t('Install from Git URL…')}</Button>
      <Button size="small" id="h5-market-link-open" onClick={() => setDialog('link')}>{t('Link local folder…')}</Button>
      <Button size="small" id="h5-market-updates" disabled={checking} onClick={() => void checkUpdates()}>{t('Check for updates')}</Button>
      <Button size="small" id="h5-market-sources-open" onClick={() => setDialog('sources')}>{t('Sources')}</Button>
    </Box>
  );
  const errors = market && market.errors && market.errors.length ? (
    <Box id="h5-market-source-errors" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
      {market.errors.map(text => <Typography key={text} variant="body2" color="warning.light" sx={{ overflowWrap: 'anywhere' }}>{t(text)}</Typography>)}
    </Box>
  ) : null;
  // What every engine shares, under the list.
  const notes = (
    <Box id="h5-catalog-notes" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5, pt: 1 }}>
      <Hint>{t('Installed on every device. Open a plugin for its settings and its state on each device.')}</Hint>
      <Button size="small" id="h5-apps-manage-all" onClick={() => ui.actions.openAllApps && ui.actions.openAllApps()}>{t('All apps')}</Button>
      <Hint id="h5-apps-manage-hint">{t('Apps you turn off keep their data, and agent sessions can still use them with tcli. The same choice applies on every linked device.')}</Hint>
      <ScopeLabel id="apps-enabled" scope="shared" />
      <SyncNote id="h5-apps-manage-sync" note={synced} />
      {oldEngines.length ? <Hint id="h5-apps-manage-old">{`${oldEngines.join(', ')}: ${t('runs an older version that does not know this list yet, so it ignores this choice.')}`}</Hint> : null}
    </Box>
  );
  return (
    <>
    <Group id="plugins" title="Apps and plugins" onOpen={() => { setKept(new Set()); setOpened(count => count + 1); }} request={request}>
      <InTab part="plugin-market">
        <Box id="h5-sec-plugin-market" sx={{ minWidth: 0, scrollMarginTop: 24 }}>
          <CatalogueList
            items={items} loaded={loaded} loading={loading} opened={opened} tab={tab} setTab={leaveTab} kind={kind} setKind={setKind} query={query} setQuery={setQuery} kept={kept}
            onRefresh={() => void load()} lockLine={main.locked ? t(main.line) : ''} appsFailed={appsFailed} busy={busy} locked={main.locked} pluginLocked={locked}
            onOpen={open} onSwitch={(item, on) => void changeApp(item, on)} onTurnOn={item => void changeApp(item, true)} onInstall={item => void install(item.entry)}
            errors={errors} tools={tools} notes={notes} feedback={<Feedback id="h5-plugins-feedback" feedback={feedback} />}
          />
        </Box>
      </InTab>
    </Group>
      {(leaving && leaving.index === pages.length ? [...pages, leaving.id] : pages).map((id, index) => <PluginPage key={`${index}:${id}`} id={id} ctx={ctx} onBack={back} onOpen={open} open={index < pages.length} onExited={() => setLeaving(null)} />)}
      <ConfirmInstallDialog request={confirming} onClose={() => setConfirming(null)} onInstalled={(result, request) => void installed(result, request)} />
      <RemoveEverywhereDialog entry={removing} onClose={() => setRemoving(null)} onRemoved={entry => { setRemoving(null); setPages(current => current.filter(id => id !== entry.name)); say(`${entry.dev ? t('Unlinked') : t('Removed')}: ${entry.name}`); void load(); }} />
      <GitUrlDialog open={dialog === 'git'} onClose={() => setDialog('')} onContinue={url => { setDialog(''); setConfirming({ mode: 'git', url }); }} />
      <LinkDialog open={dialog === 'link'} onClose={() => setDialog('')} onLinked={result => { setDialog(''); say(`${t('Linked')}: ${(result && result.plugin && result.plugin.name) || ''} · ${t('A linked folder stays on this device.')}`); void load(); }} />
      <SourcesDialog open={dialog === 'sources'} onClose={edited => { setDialog(''); if (edited) void load(); }} />
    </>
  );
}
