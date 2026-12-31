require('dotenv').config();
// First of all, before any child process or request: an engine started without proxy variables uses the person's local proxy app (lib/local-proxy.js,
// "Local proxy app" in docs/design/update-check-and-versions.md). NODE_ENV=test never looks.
if (process.env.NODE_ENV !== 'test') require('./lib/local-proxy').applyAtStartSync();
const express = require('express');
const compression = require('compression');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const WebSocket = require('ws');
const config = require('./config');
// The data folder first: one server per folder (server.lock), then the database (the one-time copy and the schema check run there).
// These failures are expected situations, so they print one clear line instead of a stack.
const dataHome = require('./lib/data-home');
let serverLock;
let db;
try {
  serverLock = dataHome.acquireServerLock({ port: config.port, host: config.host });
  db = require('./db');
} catch (error) {
  if (!dataHome.isStartupError(error)) throw error;
  console.error(`T-Agent cannot start: ${error.message}`);
  process.exit(1);
}
console.log(`Data folder: ${dataHome.paths().root}`);
const SqliteStore = require('./db/session-store');
const terminal = require('./routes/terminal');
const updates = require('./services/update-manager');
const { consumeTerminalTicket, pruneExpiredTickets } = require('./services/terminal-tickets');
const { handleRemoteTerminalUpgrade } = require('./services/remote-terminal-proxy');
const { ensureSingleUser } = require('./services/single-user');
const { getClientAuth, safeReturnTo, isSecureClientCookie, SESSION_TTL } = require('./services/client-auth');
const requireAuth = require('./middleware/auth');
const clientOrigin = require('./middleware/client-origin');
const { frameAncestors, clientCookieSameSite } = require('./lib/client-embedding');
const { createLoginGate, createUnknownPageRedirect } = require('./lib/login-gate');
const { createStaticAssets, wantsChinese } = require('./lib/static-assets');
const { createAccessGate, upgradeAllowed } = require('./lib/access-gate');
const serviceLinks = require('./services/service-links').getServiceLinks();
const { getTaskVisibility, MISSING_TASK_ID } = require('./services/task-visibility');
const { getHub: getLinkHub, TUNNEL_WS_OPTIONS } = require('./lib/service-link-tunnel');

const app = express();

// When BT Panel/Nginx forwards to this service after terminating HTTPS, it passes the original protocol
// in X-Forwarded-Proto. Trust one proxy hop so that secure session cookies
// are written correctly when the site is accessed through an HTTPS domain.
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set('Content-Security-Policy', frameAncestors(config.clientFrameOrigins));
  next();
});

function getLocalIP() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return 'localhost';
}

// Agent hooks inside a terminal report activity here; authenticated by the
// per-terminal token in the PTY environment, so it sits outside the session/API auth.
// event=session carries a small JSON body (the Claude session the terminal now runs; scripts/claude-session-hook.js). event=attention may carry
// kind=select|accept and via=tool ("Two waiting kinds" in docs/design/terminals.md).
app.post('/hooks/terminal-activity', express.json({ limit: '64kb' }), (req, res) => {
  const options = { kind: String(req.query.kind || ''), via: String(req.query.via || '') };
  const status = terminal.reportHook(Number(req.query.task), req.query.terminal, req.get('x-ta-token'), String(req.query.event || ''), req.body, options);
  res.status(status).end();
});

// T-Attention (routes/attention.js). A request with `Authorization: Bearer tatt_...` to /api/attention* is answered here, before the session, the access
// gate and the login gate: the token is its only credential, and it reaches the T-Attention API and nothing else (not /api/attention/tokens*, no other route,
// no page). Requests without a Bearer header go on to the browser session path below.
const attentionService = require('./services/attention').defaultService();
// The AI summary (off by default) uses the translator's providers and saved keys.
const attentionSummary = require('./services/attention-summary').createAttentionSummary({
  db, sessionSecret: config.sessionSecret, attention: attentionService,
  translator: require('./services/translator').createTranslator({ db, sessionSecret: config.sessionSecret }),
});
// The same summary behind /v1/attention/:id/summarize (routes/engine-v1.js), for the other services connected to this one.
require('./services/attention-summary').setSharedSummary(attentionSummary);
// T-Attention notifiers (Telegram ...): subscribes to the onChange bus of services/attention.js; without that module it only serves its settings.
// It gets the same service instance as the routes and the summary: its public onChange bus (never the excerpt) and get(id) for delayed calls.
// Made here, before the routes, because the plugin overview (GET /api/attention/plugins) reads it; its router is mounted further down.
// User plugins (the marketplace, lib/plugin-store.js) live in <data folder>/plugins/ next to the built-in ones of the install.
const attentionPluginStore = require('./lib/plugin-store');
const attentionDataDir = dataHome.paths().root;
// The updates of agent sessions (services/attention-updates.js), made on first use: it needs the home of personal data, set up further down.
const attentionUpdates = () => require('./services/attention-updates').getAttentionUpdates();
// The Android app's notices survive a restart and are kept for a phone that is not connected (services/android-notices.js); set up before their first use.
const androidNotices = require('./services/android-notices');
androidNotices.defaultNotices().configure({
  store: androidNotices.createNoticesStore({ db, sessionSecret: config.sessionSecret }),
  getItem: id => attentionService.get(id),
  mayHold: () => !require('./middleware/phone-apps-main-only').appsMain(),
});
const attentionNotify = require('./services/attention-notify').start({
  updates: { add: input => attentionUpdates().add(input) },
  // For the ask of an item: its session can be opened, and takes a reply while its terminal runs here.
  sessionOf: item => {
    const { task_id: taskId, terminal_id: terminalId, instance } = item.context.tagent;
    let live = false;
    try { live = (!instance || instance === require('./services/engine-identity').getEngineIdentity().engine_id) && terminal.terminalInfo(String(taskId), String(terminalId)).live === true; } catch { live = false; }
    return { open: Boolean(taskId && terminalId), live };
  },
  db, sessionSecret: config.sessionSecret, onChange: attentionService.onChange, getItem: id => attentionService.get(id),
  extraFolders: () => attentionPluginStore.userFolders(attentionDataDir, 'notifier'),
  // Nothing is sent for a session that is open on a screen: its terminal (the page reports presence over the terminal WebSocket; a terminal of this
  // server counts whatever host name the listener wrote).
  isForeground: (taskId, terminalId, since) => terminal.isTerminalForeground(taskId, terminalId, since),
  isLocalTerminal: (taskId, terminalId) => terminal.isLocalTerminal(taskId, terminalId),
});
// One Telegram sender for the linked devices (services/attention-relay.js): a device that is not the sender relays its deliveries over the service link
// (POST /v1/attention/notify-relay on the sender, routes/engine-v1.js). It watches the links once the server listens.
const attentionRelay = require('./services/attention-relay').createAttentionRelay({
  db, notify: attentionNotify, serviceLinks: require('./services/service-links').getServiceLinks(), request: require('./services/remote-client').request,
  identity: () => { const { engine_id: instanceId, name } = require('./services/engine-identity').getEngineIdentity(); return { instance_id: instanceId, name }; },
  // The main engine this one keeps its tasks on: a task of its desktop window notices is `local:<id>` here.
  mainEngine: () => { const main = require('./services/attention-main').getAttentionMain(); return main.mode() === 'through' ? main.where().instance_id : null; },
  readInfo: peer => require('./services/remote-info').readRemoteInfo({ baseUrl: peer.baseUrl, token: peer.token, serverId: peer.remoteServerId }, { timeoutMs: 3000 }),
});
attentionNotify.setRelay(attentionRelay);
require('./services/attention-relay').setDefaultRelay(attentionRelay);
// The plugin marketplace (services/attention-market.js): the official index is marketplace.json of this install (its URL names it in the install records, and
// is fetched only when the file is not there).
const attentionMarket = require('./services/attention-market').createMarket({
  dataDir: attentionDataDir, notify: attentionNotify,
  officialIndexUrl: `https://raw.githubusercontent.com/${config.updateRepository}/${config.updateRef}/marketplace.json`,
  officialIndexFile: path.join(__dirname, 'marketplace.json'),
});
// "Plugins on every device" (services/plugins-everywhere.js) installs and removes the plugins of the shared list through this market.
require('./services/plugins-everywhere').useMarket(attentionMarket);
// The loopback address of this server (set when it listens): the claude listener install and the T-Agent terminals report to it.
let attentionLocalUrl = null;
const attentionPluginsService = require('./services/attention-plugins');
const attentionPlugins = attentionPluginsService.createPluginOverview({ service: attentionService, notify: attentionNotify, autoTerminal: () => Boolean(attentionLocalUrl), userListeners: () => attentionPluginStore.userFolders(attentionDataDir, 'listener') });
const attentionInstaller = attentionPluginsService.createListenerInstaller({ service: attentionService, overview: attentionPlugins, localUrl: () => attentionLocalUrl });
// `instance_id` in the list answer: this Engine's own identity, as the shared task order uses it (services/task-order.js).
const attentionRoutes = require('./routes/attention').createAttentionRoutes({ service: attentionService, summary: attentionSummary, plugins: attentionPlugins, installer: attentionInstaller, market: attentionMarket, instanceId: () => require('./services/engine-identity').getEngineIdentity().engine_id, copies: () => require('./services/attention-copy').sharedCopy(), main: () => require('./services/attention-main').getAttentionMain(), updates: attentionUpdates,
  // Assignees and commands ("Routes" in docs/design/attention-assignees.md), made on first use: they need the session messages and the main-engine module.
  assignees: () => require('./services/attention-assignees').getAttentionAssignees(), commands: () => require('./services/attention-commands').getAttentionCommands(),
  // The steward (docs/design/attention-steward.md).
  steward: () => require('./services/attention-steward').getAttentionSteward() });
// Pairing claims (`t-attention pair`) come from other machines without a session or token: answered here, before the Bearer path and the gates.
app.use('/api/attention/pairing/claim', attentionRoutes.claim);
// The T-Attention desktop window (macOS; services/attention-widget.js, routes/attention-widget.js): its API takes only the token of the window this
// server started, from this machine, so it is answered here, before the attention Bearer path and the gates. Its settings (/settings) take the browser
// session and go on to the session path. The window is built and started after the server listens.
const attentionWidgetService = require('./services/attention-widget');
const attentionWidgetSettings = attentionWidgetService.createWidgetSettings({ db });
const attentionWidget = attentionWidgetService.createWidgetLauncher({ settings: attentionWidgetSettings, dataDir: attentionDataDir });
// The widget notifier (plugins/notifiers/widget) shows bubbles only while this Mac's window can show them (services/widget-notices.js).
require('./services/widget-notices').setWidgetState(() => attentionWidget.state());
const attentionWidgetRoutes = require('./routes/attention-widget').createAttentionWidgetRoutes({ service: require('./services/attention-main').getAttentionMain().reader(attentionService), launcher: attentionWidget, settings: attentionWidgetSettings, db, updates: attentionUpdates });
// The window switch of this Mac for a linked device's page (GET / PUT /v1/device-settings/attention/widget/settings, routes/device-settings.js).
require('./routes/device-settings').registerWidgetSettings(attentionWidgetRoutes.peerSettings);
app.use('/api/attention/widget', attentionWidgetRoutes.bearer);
app.use('/api/attention', attentionRoutes.bearer);
// The peer file relay (routes/peer-fs.js) for the `t-agent-peers` MCP server of a session in a T-Agent terminal: authenticated by that terminal's hook
// token in X-T-Agent-* headers and taken only from this machine, so it sits before the session and the gates. A request without those headers goes on.
const peerFsRoutes = require('./routes/peer-fs');
app.use('/api/peer-fs', peerFsRoutes.createPeerFsRelayRouter());
// The relay of `tcli engine` and the run_command and write_file tools of `t-agent-peers` (routes/engine-exec.js, "Running commands on linked engines" in
// docs/design/engine-exec.md): the same terminal credential and this-machine rule, before the body parsers so a copied file is streamed.
const engineExecRoutes = require('./routes/engine-exec');
app.use('/api/engine-exec', engineExecRoutes.createEngineExecRelayRouter());
app.use('/api/deepseek-compat', require('./routes/deepseek-compat').createDeepSeekCompatRouter());
// The browser extension (services/browser-bridge.js, routes/browser-ext.js): its pairing (the one-time code is the credential, this machine only) and
// the relay of `tcli browser` (the terminal credential, this machine only) come before the session and the gates; its WebSocket is in the upgrade below.
const browserBridge = require('./services/browser-bridge').getBrowserBridge();
const browserRecordings = require('./services/browser-recordings').getBrowserRecordings();
const browserExtRoutes = require('./routes/browser-ext');
app.use('/api/browser-ext/pair', browserExtRoutes.createBrowserPairRouter({ bridge: () => browserBridge }));
// The bookmark sync of T-Browser: the app's pairing token is the credential, this machine only.
app.use('/api/browser-ext/bookmarks', browserExtRoutes.createBrowserBookmarksRouter({ bridge: () => browserBridge, bookmarks: () => require('./services/browser-bookmarks').getBrowserBookmarks() }));
// The bookmark sync of the phone browser (routes/phone-bookmarks.js): reachable over the network, a per-phone token is the credential; before the session.
app.use('/api/phone-bookmarks', require('./routes/phone-bookmarks').createPhoneBookmarksSyncRouter({
  phones: () => require('./services/phone-bookmarks').getPhoneBookmarks(),
  bookmarks: () => require('./services/browser-bookmarks').getBrowserBookmarks(),
  allowed: req => getClientAuth().accessMode() === 'remote' || require('./services/client-auth').isLocalInitialization(req),
  addressOf: req => require('./lib/client-ip').clientIp(req, { trusted: trustedProxy() }),
}));
// `tcli browser diag` (routes/browser-diag.js): what T-Browser recorded, read from the main engine; before the relay of `tcli browser`.
app.use('/api/tcli', require('./routes/browser-diag').createBrowserDiagRelayRouter());
// Another computer's browser (docs/design/browser-app-remote.md): the switch's state, and the client of linked computers' browsers.
const browserRemote = {
  access: () => require('./services/browser-remote-access').getBrowserRemoteAccess(),
  remote: () => require('./services/browser-remote-client').getBrowserRemoteClient(),
};
app.use('/api/tcli/browser', browserExtRoutes.createBrowserRelayRouter({ bridge: () => browserBridge, recordings: () => browserRecordings, remote: browserRemote.remote }));
// The tcli relay (routes/tcli.js, `tcli oss` in a T-Agent terminal): the same terminal credential and this-machine rule, before the body parsers too,
// so an upload is streamed as it comes. A request without the X-T-Agent-* headers goes on.
app.use('/api/tcli', require('./routes/tcli').createTcliRelayRouter());
// The site library relay (routes/browser-sites.js, `tcli site` in a T-Agent terminal): same terminal credential and this-machine rule, so it sits
// here with the other tcli relays. A request without the X-T-Agent-* headers (and every /api/tcli/oss request) is passed on untouched.
app.use('/api/tcli', require('./routes/browser-sites').createSiteRelayRouter());
// The notify relay (routes/tcli-notify.js, `tcli notify` in a T-Agent terminal): a direct message to the user through the notifiers, same credential
// and this-machine rule; the message is sent by the T-Attention notifiers made above.
app.use('/api/tcli', require('./routes/tcli-notify').createNotifyRelayRouter({ notify: () => attentionNotify }));
// The agent reports relay (routes/tcli-report.js, `tcli report` in a T-Agent terminal): agents report problems with T-Agent and missing features; same
// credential and this-machine rule. The reports sync to every linked engine (settings sync group agent-reports).
app.use('/api/tcli', require('./routes/tcli-report').createReportRelayRouter());
// The release store's relay (routes/release-store.js, `scripts/release-publish.js` in a T-Agent terminal): same credential and this-machine rule; the body
// is the asset itself, so it sits here, before the body parsers.
app.use('/api/tcli', require('./routes/release-store').createReleaseRelayRouter());
// The quick phrases relay (routes/tcli-phrases.js, `tcli phrases` in a T-Agent terminal): the chat view's common phrases; same credential and this-machine rule.
app.use('/api/tcli', require('./routes/tcli-phrases').createPhraseRelayRouter());
// The mind map relay (routes/tcli-mindmap.js, `tcli mindmap` in a T-Agent terminal): same credential and this-machine rule; behind the gate it is the page's
// own mind map router over the same service and the same sync as /api/mindmaps below, and it reads its own bodies after the credential check.
const mindmapSyncOf = () => (config.mindmapSyncEnabled ? require('./services/mindmap-sync').getMindmapSync() : null);
app.use('/api/tcli', require('./routes/tcli-mindmap').createMindmapRelayRouter({ service: require('./services/mindmap').getMindmapService(), sync: mindmapSyncOf }));
// The prototype relay (routes/tcli-prototype.js, `tcli proto` in a T-Agent terminal): same credential and this-machine rule; behind the gate it is the page's own
// prototype router over the same backend as /api/prototypes below (services/prototype-home.js: on the main engine, or through it), reads its own bodies.
app.use('/api/tcli', require('./routes/tcli-prototype').createPrototypeRelayRouter({ getBackend: () => require('./services/prototype-home').getPrototypeBackend() }));
// The mail relay (routes/tcli-mail.js, `tcli mail` in a T-Agent terminal): same credential and this-machine rule; behind the gate it is the page's own mail router
// without the account management, over the same backend as /api/mail below (services/mail-home.js: on the main engine, or through it), reads its own bodies.
app.use('/api/tcli', require('./routes/tcli-mail').createMailRelayRouter({ getBackend: () => require('./services/mail-home').getMailBackend() }));
// The VPN log relay (routes/vpn-log.js, `tcli vpn` in a T-Agent terminal): same credential and this-machine rule; reads the log of the main engine.
app.use('/api/tcli', require('./routes/vpn-log').createVpnLogRelayRouter());
// The private network's relay (routes/mesh.js, `tcli mesh` in a T-Agent terminal): same credential and this-machine rule.
app.use('/api/tcli', require('./routes/mesh').createMeshRelayRouter());
// The shared clipboard's relay (routes/clipboard.js, `tcli clip` in a T-Agent terminal): same credential and this-machine rule.
app.use('/api/tcli', require('./routes/clipboard').createClipboardRelayRouter());
// The crash store relay (routes/android-crashes.js, `tcli crash` in a T-Agent terminal): same credential and this-machine rule; reads the main engine's grouped crashes of the Android app.
app.use('/api/tcli', require('./routes/android-crashes').createCrashRelayRouter());
// The Remote ADB relay (routes/remote-adb.js, `tcli adb` in a T-Agent terminal): same credential and this-machine rule; asks the main engine where the phone is.
app.use('/api/tcli', require('./routes/remote-adb').createAdbRelayRouter());
// The link relay (routes/open-link.js): a web link a program in a T-Agent terminal opens (the open / xdg-open / $BROWSER shims) goes to the page
// that shows that terminal; same credential and this-machine rule.
app.use('/api/tcli', require('./routes/open-link').createOpenLinkRelayRouter());
// The clipboard relay (routes/clipboard-copy.js): a copy by a program without a terminal (a chat session's commands) goes to the session's pages.
app.use('/api/tcli', require('./routes/clipboard-copy').createClipboardCopyRelayRouter());
// The progress relay (routes/tcli-progress.js, `tcli progress` and scripts/progress-report.js in a session): a background command says how far it is;
// same credential and this-machine rule.
app.use('/api/tcli', require('./routes/tcli-progress').createProgressRelayRouter());
// The session relay (routes/tcli-session.js, `tcli session` in a T-Agent terminal): a message to another session of the person, opened when it is not running;
// same credential and this-machine rule, its own body parser after the credential check.
app.use('/api/tcli', require('./routes/tcli-session').createSessionRelayRouter());
// The relay of `tcli settings`, `app`, `system` and `task` (routes/tcli-settings.js, docs/design/agent-settings.md): same credential and this-machine rule.
app.use('/api/tcli', require('./routes/tcli-settings').createAgentRelayRouter());
// The relay of `tcli notebook` (routes/tcli-notebook.js, docs/design/shell-notebook.md): the page's notebook routes behind the terminal credential, this machine only.
app.use('/api/tcli', require('./routes/tcli-notebook').createNotebookRelayRouter());

// The mind map routes (routes/mindmap.js: /api/mindmaps, /v1/mindmaps and the proxy /api/remote-servers/:id/mindmaps), /v1/attention (routes/attention.js,
// the token is checked first), /v1/linked-services (routes/linked-services.js) and /v1/oss/files (routes/tcli.js, a streamed upload of any type) parse their
// own bodies after the gates or the token check, with their own limits: a body this parser has read would make theirs do nothing. Every other route keeps
// these parsers. Case-insensitive, like Express routing. The chat routes
// (routes/claude-chat.js) read their own after the login, a message with its images being larger than the limit here.
const OWN_PARSERS = /^\/(?:api\/speech\/voice|api\/mindmaps|api\/prototypes|api\/remote-servers\/[^/]+\/mindmaps|v1\/mindmaps|v1\/attention|v1\/linked-services|v1\/browser-remote|v1\/oss\/files|api\/files|v1\/uploaded-files|v1\/exec|v1\/files|api\/(?:remote-servers\/[^/]+\/)?tasks\/[^/]+\/terminals\/[^/]+\/chat|v1\/tasks\/[^/]+\/terminals\/[^/]+\/chat)(?:\/|$)/i;
const exceptOwnParsers = parser => (req, res, next) => (OWN_PARSERS.test(req.path) ? next() : parser(req, res, next));
app.use(exceptOwnParsers(express.json({ limit: '32mb' })));
app.use(exceptOwnParsers(express.urlencoded({ extended: true })));

const sessionMiddleware = session({
  name: config.clientSessionCookieName,
  store: new SqliteStore(db),
  secret: config.sessionSecret,
  resave: false,
  rolling: true,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_TTL,
  },
});

// The input method of this computer asks for a speech token, without a login: only a direct request from this computer with the token of this run
// (routes/input.js, "Voice input" in docs/design/input.md). Before the session, so that it makes none.
app.use('/api/input', require('./routes/input').createInputRouter());
app.use(sessionMiddleware);
app.use((req, res, next) => {
  // Local enrollment also works in production over direct loopback HTTP.
  // Remote HTTP requires an explicit opt-in; HTTPS always keeps Secure cookies.
  req.session.cookie.secure = isSecureClientCookie(req);
  req.session.cookie.sameSite = clientCookieSameSite(req, config.clientFrameOrigins);
  getClientAuth().renew(req.session);
  next();
});
// In local-only / mode-not-chosen state, non-local requests always get 404; in local-only mode sessions from this machine are trusted automatically.
app.use(createAccessGate({ getMode: () => getClientAuth().accessMode() }));
// The access log (services/access-log.js, "Access log" in docs/design/access-log.md): which devices use this server and from where, on this machine
// only. The client address of a request through a tunnel (a loopback peer) is the one the VPS's proxy appended, while a public page address is set up
// (TRUSTED_PROXY=auto) or TRUSTED_PROXY=on (lib/client-ip.js).
let trustedProxyCache = { at: 0, value: false };
function trustedProxy() {
  if (config.trustedProxy !== 'auto') return config.trustedProxy === 'on';
  if (Date.now() - trustedProxyCache.at < 30000) return trustedProxyCache.value;
  let value = false;
  try { value = Boolean(attentionNotify.getRules(attentionNotify.defaultOwner()).publicUrl); } catch { /* no rules */ }
  trustedProxyCache = { at: Date.now(), value };
  return value;
}
const accessLogService = require('./services/access-log');
const accessLog = accessLogService.createAccessLog({
  db, attention: () => require('./services/attention-main').getAttentionMain().writer(attentionService), mode: () => getClientAuth().accessMode(), trusted: trustedProxy,
  endSession: sid => app.locals.disconnectClientSession && app.locals.disconnectClientSession(sid),
});
accessLogService.setAccessLog(accessLog);
{
  const attentionMain = require('./services/attention-main').getAttentionMain();
  accessLog.watchAttention(attentionMain.reader(attentionService), { idOf: id => (attentionMain.mode() === 'through' ? attentionMain.mapId(id) : id) });
}
// A change of the updates list on the main engine reaches the engines that go through it on the task change feed.
attentionUpdates().onChange(change => require('./services/attention-main').getAttentionMain().publish(change));
accessLogService.startRetention(accessLog);
// Every signed-in request: binds the session to its device, touches the device (at most every 10 minutes per address) and takes the login off a
// session of a device that was signed out from Settings, before the login gate below, so such a request is treated as logged out.
app.use((req, res, next) => {
  try {
    if (getClientAuth().authenticated(req.session)) accessLog.onRequest(req, req.session);
  } catch (error) { console.warn(`Access log: ${error.message}`); }
  next();
});
// The routes only the phone apps call refuse an app while another engine is the main one: 409 APP_MAIN_ENGINE_ONLY (middleware/phone-apps-main-only.js,
// "Phone apps" in "Main engine" of docs/design/settings-sync.md). Before the VPN profile below; a request without a login, the page's and a Clash app's pass.
app.use(['/api/android-notices', '/api/android-app', '/api/system/android-app'], require('./middleware/phone-apps-main-only').createPhoneAppsMainOnly());
// The VPN profile of the Android app (routes/vpn.js, docs/design/android-vpn.md): before the login gate because a Clash app that was given the profile address
// comes with a token and no login; the route checks the token or the login itself and answers anything else with the gate's 404.
// Remote ADB (routes/remote-adb.js, "Routes" in docs/design/android-remote-adb.md): the state and the ports; the phone's WebSocket is in the upgrade below.
app.use('/api/android-app/adb', require('./routes/remote-adb').createAndroidAdbRouter());
// The private network's routes for the Android app (join and state; routes/mesh-phone.js, docs/design/private-network.md): behind the login and the main-engine gate above.
app.use('/api/android-app/mesh', require('./routes/mesh-phone').createMeshAppRouter());
// The shared clipboard of the Android app (routes/clipboard.js, "The API of the page and the Android app" in docs/design/shared-clipboard.md): behind the main-engine gate above.
app.use('/api/android-app/clipboard', require('./routes/clipboard').createClipboardRouter());
app.use('/api/android-app/vpn-profile', require('./routes/vpn').createVpnProfileRouter());
// A short-lived speech token for the Android keyboard (and nothing else of the voice settings; "Voice input" in docs/design/input.md). Behind the main-engine gate above.
app.use('/api/android-app/speech', require('./routes/speech').createSpeechRouter({ tokenOnly: true }));
// The token of the phone browser's bookmark sync (routes/phone-bookmarks.js): the app's main process asks with its cookie. Behind the main-engine gate above.
app.use('/api/android-app/browser-bookmarks', require('./routes/phone-bookmarks').createPhoneBookmarksTokenRouter({ phones: () => require('./services/phone-bookmarks').getPhoneBookmarks() }));
// The handoff page of app-first links (routes/open.js, "App-first links" in docs/design/open-links.md): GET /open?to=<page path of this engine>. It holds no data and needs
// no login (the target page asks for it), so it is before the login gate; only a page path of this engine is accepted, anything else is 400.
app.use('/open', require('./routes/open').createOpenRouter());
// The files a computer keeps (routes/files.js, docs/design/upload-local.md): a signed link opens them without a login, so before the gate.
app.use('/files', require('./routes/files').createFileServeRouter({ uploads: () => require('./services/uploads').getUploads(), isAuthenticated: session => getClientAuth().authenticated(session) }));
// When logged out only the login entrance and machine endpoints are open; everything else returns 404.
app.use(createLoginGate({ loginPath: config.loginPath, isAuthenticated: session => getClientAuth().authenticated(session) }));

// VS Code in the browser was removed: an old link or tab of it gets a page that says so (routes/vscode-gone.js).
app.use('/vscode', require('./routes/vscode-gone'));

// Only browser-facing APIs require the Client session; the legacy /api/remote/v1
// and standard /v1 Engine APIs retain independent Bearer-token authentication.
app.use('/api', (req, res, next) => {
  if (req.path === '/remote/v1' || req.path.startsWith('/remote/v1/')) return next();
  clientOrigin(req, res, () => requireAuth(req, res, next));
});

// Once a main engine is marked, a write of a core setting is made on it: any other engine refuses it with 409 MAIN_ENGINE_ONLY (middleware/main-engine-only.js,
// "Main engine" in docs/design/settings-sync.md). Behind the gate above, so only a signed-in page gets here.
app.use('/api', require('./middleware/main-engine-only').createMainEngineOnly());

const authRouter = require('./routes/auth');
app.use('/auth', authRouter);
app.use(config.loginPath, authRouter);
// Shell notebooks of a task (routes/notebooks.js, docs/design/shell-notebook.md); before /api/tasks.
app.use('/api/tasks/:id/notebooks', require('./routes/notebooks').createNotebookRouter());
// Claude chat sessions (routes/claude-chat.js, docs/design/claude-chat.md); before /api/tasks too.
app.use('/api/tasks/:id/terminals/:tid/chat', require('./routes/claude-chat').createClaudeChatRouter());
// The plan usage bars of the page header (GET /api/agent-usage, POST /api/agent-usage/refresh; docs/design/plan-usage.md).
app.use('/api/agent-usage', require('./routes/agent-usage').createAgentUsageRouter());
app.use('/api/tasks', require('./routes/tasks'));
// Read-only preview of a file at any path, as the terminal user (services/fs-read.js); the session check is the /api gate above.
app.use('/api/fs', require('./routes/fs-read').createFsReadRouter());
// The switch of peer file access (GET / PUT /api/peer-fs/settings), behind the login like every setting.
app.use('/api/peer-fs', peerFsRoutes.createPeerFsSettingsRouter());
// The switch of running commands from the main engine and the runs of this engine (GET / PUT /api/engine-exec/settings, GET /api/engine-exec/recent), behind the login.
app.use('/api/engine-exec', engineExecRoutes.createEngineExecPageRouter());
// The "Company computer" flag of this machine (GET / PUT /api/device-tier, routes/device-tier.js), behind the login like every setting.
app.use('/api/device-tier', require('./routes/device-tier').createDeviceTierRouter());
// Settings → Plugin market → Browser extension: paired browsers, pairing codes, rename and remove.
app.use('/api/browser-ext', browserExtRoutes.createBrowserPageRouter({ bridge: () => browserBridge, localUrl: () => attentionLocalUrl, ...browserRemote }));
// A base line of Release 2 (browser requests).
app.use('/api/browser-approvals', require('./routes/browser-approvals').createBrowserApprovalsPageRouter());
app.use('/api/task-groups', require('./routes/task-groups'));
app.use('/api/bookmarks', require('./routes/bookmarks'));
// The agent skills installer (routes/agent-skills.js: t-attention and tcli).
app.use('/api/agent-skills', require('./routes/agent-skills').createAgentSkillsRouter());
// The plugins of the market installed on every linked engine (routes/plugin-market.js, services/plugins-everywhere.js).
app.use('/api/plugin-market', require('./routes/plugin-market').createPluginMarketRouter());
// Which apps are on and which are pinned to the bar and the rail (routes/apps.js, services/apps-enabled.js, "Migration" step 3 in docs/design/apps-and-navigation.md).
app.use('/api/apps', require('./routes/apps').createAppsRouter());
// The record of changes by agent sessions, its Undo and the person's answer to a waiting request (routes/tcli-settings.js).
app.use('/api/agent-changes', require('./routes/tcli-settings').createAgentChangesPageRouter());
app.use('/api/attention/widget/settings', attentionWidgetRoutes.settings);
// The buttons of the Android app's notifications (routes/android-notices.js): before the T-Attention routes.
app.use('/api/attention/plugins/android', require('./routes/android-notices').createAndroidItemsRouter({ db, service: require('./services/attention-main').getAttentionMain().reader(attentionService) }));
app.use('/api/attention', attentionRoutes.router);
// The same service instance as /v1/mindmaps (routes/engine-v1.js), so writes of one map run one at a time whichever path they come in by.
// The page's list, reads and writes go through the sync (services/mindmap-sync.js): a company computer reads through its home; off, the service alone.
app.use('/api/mindmaps', require('./routes/mindmap').createMindmapRouter({ service: require('./services/mindmap').getMindmapService(), sync: mindmapSyncOf }));
// The sessions of mind map topics and the sending of a topic into one (routes/mindmap-sessions.js).
app.use('/api/mindmap-sessions', require('./routes/mindmap-sessions').createMindmapSessionRouter({
  person: true,
  caller: () => ({ owner: require('./services/single-user').ensureSingleUser().login, task_id: 0, terminal_id: 'page' }),
}));
// A spoken message of the Recent row, sent to a session without switching to it (routes/session-voice.js).
app.use('/api/session-voice', require('./routes/session-voice').createSessionVoiceRouter({
  caller: () => ({ owner: require('./services/single-user').ensureSingleUser().login, task_id: 0, terminal_id: 'page' }),
}));
// The prototypes (routes/prototype.js): the main engine's folder, or through it (services/prototype-home.js); /sessions and /:id/revise send a message into a session.
app.use('/api/prototypes', require('./routes/prototype').createPrototypeRouter({
  getBackend: () => require('./services/prototype-home').getPrototypeBackend(),
  page: { messages: () => require('./services/session-messages').getSessionMessages(), owner: () => require('./services/single-user').ensureSingleUser().login },
}));
// The mail reader (routes/mail.js): the accounts and the mail of the main engine, or through it (services/mail-home.js); the page manages the accounts.
app.use('/api/mail', require('./routes/mail').createMailRouter({ getBackend: () => require('./services/mail-home').getMailBackend() }));
// The news reader (routes/news.js): the feeds of the main engine, or through it (services/news-home.js).
app.use('/api/news', require('./routes/news').createNewsRouter({ getBackend: () => require('./services/news-home').getNewsBackend() }));
app.use('/api/system', require('./routes/system'));
app.use('/api/oss', require('./routes/oss').createOssRouter());
app.use('/api/files', require('./routes/files').createFilesApiRouter({ uploads: () => require('./services/uploads').getUploads() }));
// The site capability library the Settings "Site library" viewer reads (routes/browser-sites.js); the session check is the /api gate above.
app.use('/api/browser-sites', require('./routes/browser-sites').createBrowserSitesRouter());
// The rule sets of the Android app's skipping of splash ads and pop-ups: the page's card and the phone's fetch (routes/android-skip-rules.js).
app.use('/api/android-app/skip-rules', require('./routes/android-skip-rules').createAndroidSkipRulesRouter());
// The subscription of the Android app's VPN: the page's card (routes/vpn.js). The profile route is mounted before the login gate above.
// The engine proxy's status and switch for the page (docs/design/vpn-engine-proxy.md "The engine proxy"); before the router of /api/vpn below.
// The private network of this engine (routes/mesh.js, docs/design/private-network.md): its status, settings and ping for the page.
app.use('/api/mesh', require('./routes/mesh').createMeshRouter());
// The shared clipboard's history and devices for the page (routes/clipboard.js, docs/design/shared-clipboard.md).
app.use('/api/clipboard', require('./routes/clipboard').createClipboardRouter({ historyPanel: () => attentionWidgetSettings.prefs().clip_history && attentionWidget.state().running }));
app.use('/api/vpn/engine-core', require('./routes/vpn-engine-core').createVpnPageEngineCoreRouter());
// The VPN log (services/vpn-log.js, "The VPN log" in docs/design/vpn-log.md): read for the page; before the router of /api/vpn.
app.use('/api/vpn/log', require('./routes/vpn-log').createVpnLogReadRouter());
app.use('/api/vpn', require('./routes/vpn').createVpnRouter());
// The apps the Android app's VPN carries, read and set by the phone (routes/vpn.js); the same cookie as the rule files.
app.use('/api/android-app/vpn-apps', require('./routes/vpn').createVpnAppsRouter());
// The subscription itself, edited in the Android app (Settings › VPN; routes/vpn.js createVpnAppConfigRouter): read whole, saved, the profile address for other
// Clash apps. Behind the login and the main-engine gate of /api/android-app above.
app.use('/api/android-app/vpn-config', require('./routes/vpn').createVpnAppConfigRouter());
// The phone's events for the VPN log (docs/design/vpn-log.md), behind the login and the main-engine gate of /api/android-app above.
// The settings of the Android app, reported and taken by the app (docs/design/phone-settings.md), behind the same gates.
// The keyboard's dictionary, fetched by this engine for the app ("The dictionary" in docs/design/input.md); nothing about the person is sent.
app.use('/api/android-app/dictionary', require('./routes/input-dictionary').createInputDictionaryRouter());
// The keyboard's synced words (routes/input-words.js, "Word sync" in docs/design/input-t-agent.md), behind the login and the main-engine gate above.
const inputWords = require('./routes/input-words');
app.use('/api/android-app/words', inputWords.createInputWordsRouter({ allowed: inputWords.securedTransport }));
app.use('/api/android-app/config', require('./routes/phone-config').createPhoneConfigRouter());
app.use('/api/android-app/vpn-log', require('./routes/vpn-log').createVpnLogUploadRouter());
app.use('/api/browser-workflows', require('./routes/browser-workflows').createBrowserWorkflowsRouter({ bridge: () => browserBridge, recordings: () => browserRecordings }));
app.use('/api/environment', require('./routes/environment').createEnvironmentRouter());
app.use('/api/translate', require('./routes/translate').createTranslateRouter());
// The backends of Claude terminals (a saved DeepSeek key and the models; status only, docs/design/claude-backends.md).
app.use('/api/claude-backends', require('./routes/claude-backends').createClaudeBackendsRouter());
app.use('/api/agent-backends', require('./routes/agent-backends').createAgentBackendsRouter());
// T-Agent's own Claude Code on this computer: status, install, and which `claude` the sessions start (docs/design/agent-homes.md).
app.use('/api/claude-code', require('./routes/claude-code').createClaudeCodeRouter());
// The cloud voice reading a text aloud (routes/speech-voice.js, "Reading for T-Attention" in docs/design/learn-english-voice.md); before /api/speech.
app.use('/api/speech/voice', require('./routes/speech-voice').createSpeechVoiceRouter());
app.use('/api/speech', require('./routes/speech').createSpeechRouter());
// T-Attention notifiers (made above, next to the attention routes).
app.use('/api/attention-notify', attentionNotify.createRouter());
// The live connection of the Android app (a long poll of its notifications, routes/android-notices.js; the notifier is plugins/notifiers/android).
app.use('/api/android-notices', require('./routes/android-notices').createAndroidNoticesRouter());
app.use('/api/agent-config', require('./routes/agent-config').createClientRouter({ db: require('./db'), sessionSecret: require('./config').sessionSecret }));
// The Claude rules shared by every linked engine (services/shared-rules.js, docs/design/shared-rules.md); a core setting of the settings sync.
app.use('/api/shared-rules', require('./routes/shared-rules').createSharedRulesRouter());
app.use('/api/restart-continue', require('./routes/restart-continue').createRestartContinueRouter());
// The switch "Accept answers to requests from linked devices" (routes/setting-requests.js).
app.use('/api/linked-answers', require('./routes/setting-requests').createLinkedAnswersRouter());
app.use('/api/claude-chat-settings', require('./routes/claude-chat-settings').createClaudeChatSettingsRouter());
app.use('/api/remote-servers', require('./routes/remote-servers'));
app.use('/api/task-list/hidden-devices', require('./routes/task-list-prefs').createTaskListPrefsRouter());
// Usage data of the page (services/ui-events.js, docs/design/usage-data.md): button presses recorded here, one set with the linked normal engines
// (services/ui-events-sync.js, off with USAGE_SYNC_ENABLED=false), old rows deleted at start and daily.
const uiEvents = require('./services/ui-events').createUiEvents({ db });
require('./services/ui-events').startRetention(uiEvents);
const usageSync = () => (config.usageSyncEnabled ? require('./services/ui-events-sync').getUsageSync({ service: uiEvents }) : null);
app.use('/api/ui-events', require('./routes/ui-events').createUiEventsRouter({ service: uiEvents, sync: usageSync }));
// Usage time and memories (services/usage-time.js, services/usage-memories.js, docs/design/usage-time.md): the page's time and the session clocks,
// the memories' events, notes and weekly digest; one set with the linked normal engines (services/usage-time-sync.js, off with USAGE_SYNC_ENABLED=false).
const usageTimeSync = () => (config.usageSyncEnabled ? require('./services/usage-time-sync').getUsageTimeSync({ usage: usageTime, memories }) : null);
const usageTime = require('./services/usage-time').createUsageTime({ db, linked: () => { const current = usageTimeSync(); return current ? current.linked() : []; } });
require('./services/usage-time').startRetention(usageTime);
const memories = require('./services/usage-memories').createMemories({ db, usage: usageTime, undo: require('./services/undo-deletes').getUndoDeletes() });
const usageDigest = require('./services/usage-digest').createDigest({
  db, memories,
  converse: (...args) => require('./services/translator').createTranslator({ db, sessionSecret: config.sessionSecret }).converse(...args),
  isCompany: () => { const current = usageTimeSync(); return Boolean(current && current.handsOver()); },
});
const usageTimeRouters = require('./routes/usage-time').createUsageTimeRouters({ usage: usageTime, memories, digest: usageDigest, sync: usageTimeSync });
app.use('/api/usage-time', usageTimeRouters.time);
app.use('/api/memories', usageTimeRouters.memories);
// The session clocks: agent_working and waiting_you of this engine's terminals, from the same activity the task list shows (services/usage-time-clock.js).
const usageMemoryHooks = { longTurn: () => {} };
const usageClock = require('./services/usage-time-clock').createUsageClock({
  feed: () => terminal.clockSnapshot(),
  record: entry => usageTime.recordSession(entry),
  instanceId: () => { try { return require('./services/engine-identity').getEngineIdentity().engine_id; } catch { return ''; } },
  onLongTurn: turn => usageMemoryHooks.longTurn(turn),
});
terminal.onActivityChanged(() => usageClock.observe());
terminal.onTerminalInput((taskId, terminalId) => usageClock.input(taskId, terminalId));
terminal.onTerminalEnded(() => usageClock.ended());
// English learning (services/learn.js, docs/design/learn-english.md): cards, spaced review and meanings of the person's own material, per owner.
app.use('/api/learn', require('./routes/learn').createLearnRouter());
app.use('/api/task-order', require('./routes/task-order').createTaskOrderRouter());
// The shared page state (services/page-state.js, docs/design/shared-page-state.md): the recent sessions and the page's remembered choices, per owner.
app.use('/api/page-state', require('./routes/page-state').createPageStateRouter());
app.use('/api/settings-sync', require('./routes/settings-sync').createSettingsSyncRouter());
// The main engine (routes/main-engine.js) and the writes of core settings forwarded to it (routes/main-settings.js).
app.use('/api/main-engine', require('./routes/main-engine').createMainEngineRouter());
app.use('/api/main-settings', require('./routes/main-settings').createMainSettingsRouter());
// The per-device settings of a linked device, read and written from this page (routes/device-settings.js).
app.use('/api/device-settings', require('./routes/device-settings').createDeviceSettingsRouter());
app.use('/api/remote-tokens', require('./routes/remote-tokens'));
// Settings → Account and security → Devices and sign-ins (routes/access.js).
app.use('/api/access', require('./routes/access').createAccessRouter({ service: () => accessLog, mode: () => getClientAuth().accessMode() }));
app.use('/api/service-links', require('./routes/service-links'));
// One login for linked engines (routes/sign-in-handover.js): the switch, the linked engines' addresses and the hand-over a page asks for.
app.use('/api/sign-in-handover', require('./routes/sign-in-handover').createSignInHandoverRouter());
// The public address of this engine (routes/public-address.js): the web address links use behind a reverse proxy.
app.use('/api/public-address', require('./routes/public-address').createPublicAddressRouter());
// A second copy of the routers of the core settings for the requests that come to this engine as the main one (routes/main-settings.js): the same services,
// the session check replaced (the request is the page of a linked engine's person, authenticated by the service link and its sealed envelope).
{
  const noAuth = (req, res, next) => next();
  const mainSettings = require('./routes/main-settings');
  mainSettings.registerApp(mainSettings.createInnerApp([
    ['/translate', require('./routes/translate').createTranslateRouter({ requireAuth: noAuth })],
    ['/speech', require('./routes/speech').createSpeechRouter({ requireAuth: noAuth })],
    ['/oss', require('./routes/oss').createOssRouter({ requireAuth: noAuth })],
    ['/claude-backends', require('./routes/claude-backends').createClaudeBackendsRouter({ requireAuth: noAuth })],
    ['/agent-backends', require('./routes/agent-backends').createAgentBackendsRouter({ requireAuth: noAuth })],
    ['/agent-config', require('./routes/agent-config').createClientRouter({ db: require('./db'), sessionSecret: require('./config').sessionSecret, requireAuth: noAuth })],
    ['/attention-notify', attentionNotify.createRouter({ requireAuth: noAuth })],
    // The window's card without noting the page language (it is the other engine's page that asks).
    ['/attention/widget/settings', attentionWidgetRoutes.peerSettings],
    ['/attention', attentionRoutes.router],
    ['/access', require('./routes/access').createAccessRouter({ service: () => accessLog, mode: () => getClientAuth().accessMode() })],
    ['/learn', require('./routes/learn').createLearnRouter({ requireAuth: noAuth })],
    // Which of T-Agent's skills every engine installs, and the shared rules (their table entries in lib/main-settings-routes.js).
    ['/agent-skills', require('./routes/agent-skills').createAgentSkillsRouter({ requireAuth: noAuth, clientOrigin: noAuth })],
    ['/shared-rules', require('./routes/shared-rules').createSharedRulesRouter({ requireAuth: noAuth, clientOrigin: noAuth })],
    // The list of plugins every engine installs (its table entries in lib/main-settings-routes.js).
    ['/plugin-market', require('./routes/plugin-market').createPluginMarketRouter({ requireAuth: noAuth, clientOrigin: noAuth })],
    // Which apps are on (its table entries in lib/main-settings-routes.js).
    ['/apps', require('./routes/apps').createAppsRouter({ requireAuth: noAuth, clientOrigin: noAuth })],
    // The T-Attention tasks the main engine serves to the other engines' pages, commands and listeners (services/attention-main.js): the item routes of /attention.
    ['/attention-home', require('./routes/attention-home').createAttentionHomeRouter({ items: () => attentionRoutes.router, main: require('./services/attention-main').getAttentionMain() })],
    ['/attention-updates', require('./routes/attention-updates').createUpdatesHomeRouter(attentionUpdates)],
    // The words of another engine's input method (routes/input-words.js).
    ['/input-words', require('./routes/input-words').createInputWordsRouter()],
    // The person's own data the main engine serves to the others' pages (services/personal-home.js): the mind maps, through the same router as /api/mindmaps.
    ['/mindmaps', require('./routes/mindmap').createMindmapRouter({ service: require('./services/mindmap').getMindmapService(), sync: mindmapSyncOf })],
    // The prototypes the main engine serves to the others' pages and tcli (services/prototype-home.js): the same router, the caller's author and session in the body.
    ['/prototypes', require('./routes/prototype').createPrototypeRouter({ getBackend: () => require('./services/prototype-home').getPrototypeBackend(), trustForwarded: true })],
    // The mail reader the main engine serves to the others' pages and tcli (services/mail-home.js): the same router, /import hands accounts over.
    ['/mail', require('./routes/mail').createMailRouter({ getBackend: () => require('./services/mail-home').getMailBackend(), trustForwarded: true })],
    // The news reader the main engine serves to the others' pages (services/news-home.js).
    ['/news', require('./routes/news').createNewsRouter({ getBackend: () => require('./services/news-home').getNewsBackend() })],
  ]));
  // What the main engine runs for another engine's page, per feature (POST /v1/personal-home; the next features register here too).
  require('./services/personal-home').getPersonalHome().register(require('./services/mindmap-sync').FEATURE, { allow: require('./services/mindmap-sync').allowsHomeRequest });
  // T-Input's synced words of another engine's input method (routes/input-words.js): only its own routes.
  require('./services/personal-home').getPersonalHome().register(require('./routes/input-words').FEATURE, { allow: require('./routes/input-words').allowsHomeRequest });
  // The prototypes (services/prototype-home.js): only the routes of routes/prototype.js.
  require('./services/personal-home').getPersonalHome().register(require('./services/prototype-home').FEATURE, { allow: require('./services/prototype-home').allowsHomeRequest });
  // The mail reader (services/mail-home.js): only the routes of routes/mail.js; an attachment may take a while.
  require('./services/personal-home').getPersonalHome().register(require('./services/mail-home').FEATURE, { allow: require('./services/mail-home').allowsHomeRequest, timeoutMs: require('./services/mail-home').timeoutMs });
  // The news reader (services/news-home.js): only the routes of routes/news.js; a refresh waits for the feeds.
  require('./services/personal-home').getPersonalHome().register(require('./services/news-home').FEATURE, { allow: require('./services/news-home').allowsHomeRequest, timeoutMs: require('./services/news-home').timeoutMs });
  // The English learning data (services/learn-main.js): the same `/learn` router as the page's, only the page's own routes.
  require('./services/personal-home').getPersonalHome().register(require('./services/learn-main').FEATURE, { allow: require('./services/learn-main').allowsHomeRequest, timeoutMs: require('./services/learn-main').timeoutMs });
  // The updates of agent sessions (services/attention-updates.js): a new one, the list and the read marks.
  require('./services/personal-home').getPersonalHome().register(require('./services/attention-updates').FEATURE, { allow: require('./services/attention-updates').allowsHomeRequest });
  // The T-Attention tasks (services/attention-main.js): only the page's own task routes.
  require('./services/personal-home').getPersonalHome().register(require('./services/attention-main').FEATURE, { allow: require('./services/attention-main').allowsHomeRequest });
}
// The page's own routers again, in an app of this process, for `tcli settings` and its operations (services/agent-settings.js): the same services, so a
// change made by an agent session is the change the page makes. It is not reachable from the network.
require('./services/agent-settings').registerApp(require('./routes/tcli-settings').createAgentApp([
  ['/apps', require('./routes/apps').createAppsRouter()],
  ['/page-state', require('./routes/page-state').createPageStateRouter()],
  ['/restart-continue', require('./routes/restart-continue').createRestartContinueRouter()],
  ['/linked-answers', require('./routes/setting-requests').createLinkedAnswersRouter()],
  ['/claude-chat-settings', require('./routes/claude-chat-settings').createClaudeChatSettingsRouter()],
  ['/shared-rules', require('./routes/shared-rules').createSharedRulesRouter()],
  ['/agent-skills', require('./routes/agent-skills').createAgentSkillsRouter()],
  ['/agent-config', require('./routes/agent-config').createClientRouter({ db: require('./db'), sessionSecret: require('./config').sessionSecret })],
  ['/translate', require('./routes/translate').createTranslateRouter()],
  ['/speech', require('./routes/speech').createSpeechRouter()],
  ['/oss', require('./routes/oss').createOssRouter()],
  ['/claude-backends', require('./routes/claude-backends').createClaudeBackendsRouter()],
  ['/agent-backends', require('./routes/agent-backends').createAgentBackendsRouter()],
  ['/attention-notify', attentionNotify.createRouter()],
  ['/attention/widget/settings', attentionWidgetRoutes.settings],
  ['/attention', attentionRoutes.router],
  ['/access', require('./routes/access').createAccessRouter({ service: () => accessLog, mode: () => getClientAuth().accessMode() })],
  ['/learn', require('./routes/learn').createLearnRouter()],
  ['/main-engine', require('./routes/main-engine').createMainEngineRouter()],
  ['/system', require('./routes/system')],
  ['/remote-servers', require('./routes/remote-servers')],
  ['/peer-fs', require('./routes/peer-fs').createPeerFsSettingsRouter()],
  ['/engine-exec', require('./routes/engine-exec').createEngineExecPageRouter()],
  ['/sign-in-handover', require('./routes/sign-in-handover').createSettingsRouter()],
  ['/device-tier', require('./routes/device-tier').createDeviceTierRouter()],
  ['/device-settings', require('./routes/device-settings').createDeviceSettingsRouter()],
  ['/task-list/hidden-devices', require('./routes/task-list-prefs').createTaskListPrefsRouter()],
  ['/claude-code', require('./routes/claude-code').createClaudeCodeRouter()],
  ['/auth', require('./routes/auth')],
  ['/ui-events', require('./routes/ui-events').createUiEventsRouter({ service: uiEvents, sync: usageSync })],
  ['/usage-time', usageTimeRouters.time],
  ['/vpn/engine-core', require('./routes/vpn-engine-core').createVpnPageEngineCoreRouter()],
  ['/mesh', require('./routes/mesh').createMeshRouter()],
  ['/clipboard', require('./routes/clipboard').createClipboardRouter()],
  // Run only for a linked engine, through /v1/personal-home: there is no page route of the browser diagnostics.
  ['/browser-diag', require('./routes/browser-diag').createBrowserDiagHomeRouter()],
  ['/browser-ext', require('./routes/browser-ext').createBrowserPageRouter({ bridge: () => browserBridge, localUrl: () => attentionLocalUrl, ...browserRemote })],
  ['/mail', require('./routes/mail').createMailRouter({ getBackend: () => require('./services/mail-home').getMailBackend() })],
  ['/public-address', require('./routes/public-address').createPublicAddressRouter()],
  ['/plugin-market', require('./routes/plugin-market').createPluginMarketRouter()],
  ['/tasks', require('./routes/tasks')],
  ['/task-groups', require('./routes/task-groups')],
]));
app.use('/api/remote/v1', require('./routes/remote-api'));
// Standard Engine API. The Client package bundles it by default and exposes the same protocol as a standalone Engine.
app.use('/v1', require('./routes/engine-v1'));

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toSafeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function getSharedTask(token) {
  return require('./services/task-documents').resolveTask(db.prepare('SELECT * FROM tasks WHERE share_token = ?').get(token));
}

// Resolve a shared document relative to the task's root Markdown directory.
// This keeps a share link from exposing files outside that directory.
function readSharedMarkdown(task, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) return null;
  const normalized = path.posix.normalize(relativePath);
  if (normalized === '.' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) return null;

  const rootDir = path.resolve(path.dirname(task.md_path));
  const filePath = path.resolve(rootDir, ...normalized.split('/'));
  if (!filePath.startsWith(rootDir + path.sep) || !filePath.endsWith('.md')) return null;

  try {
    return { content: fs.readFileSync(filePath, 'utf8'), relativePath: normalized };
  } catch (e) {
    return null;
  }
}

function sendSharedMarkdown(res, task, token, content, currentPath = '') {
  const escaped = toSafeJson(content);
  const safeTitle = escapeHtml(task.title);
  res.type('html').send(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${safeTitle}</title>
  <script src="/vendor/marked/marked-15.0.12.min.js"></script>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#fff;color:#1f2328;line-height:1.7;height:100vh;display:flex;flex-direction:column;overflow:hidden}
    .header{padding:12px 24px;border-bottom:1px solid #e8ecf0;display:flex;align-items:center;gap:12px;flex-shrink:0}
    .header h1{font-size:16px;font-weight:600}
    .badge{font-size:11px;padding:2px 8px;border-radius:10px;background:#f6f8fa;border:1px solid #e8ecf0;color:#656d76}
    .layout{display:flex;flex:1;overflow:hidden}
    .preview{flex:1;overflow-y:auto;padding:32px 40px 60px}
    .toc{width:220px;flex-shrink:0;border-left:1px solid #e8ecf0;overflow-y:auto;padding:16px 0;background:#fafbfc}
    .toc-title{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:#656d76;padding:0 14px 10px;border-bottom:1px solid #e8ecf0;margin-bottom:8px}
    .toc-item{display:block;padding:4px 14px;font-size:12px;color:#656d76;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-left:2px solid transparent;transition:color .1s,border-color .1s,background .1s;line-height:1.4}
    .toc-item:hover{color:#1f2328;background:#f0f2f4}
    .toc-item.active{color:#0969da;border-left-color:#0969da;background:rgba(9,105,218,.05)}
    .toc-item[data-level="1"]{padding-left:14px;font-weight:600}
    .toc-item[data-level="2"]{padding-left:22px}
    .toc-item[data-level="3"]{padding-left:30px}
    .toc-item[data-level="4"]{padding-left:38px}
    h1,h2,h3,h4{color:#1f2328;margin:1.2em 0 .5em;line-height:1.3;scroll-margin-top:12px}
    h1{font-size:22px;border-bottom:1px solid #e8ecf0;padding-bottom:8px}
    h2{font-size:18px;border-bottom:1px solid #f0f2f4;padding-bottom:5px}
    h3{font-size:16px} h4{font-size:14px}
    p{margin:.5em 0} a{color:#0969da;text-decoration:none} a:hover{text-decoration:underline}
    code{background:#f6f8fa;border:1px solid #e8ecf0;border-radius:4px;padding:1px 5px;font-size:13px;font-family:monospace}
    pre{background:#f6f8fa;border:1px solid #e8ecf0;border-radius:6px;padding:14px;overflow-x:auto;margin:8px 0}
    pre code{background:none;border:none;padding:0}
    ul,ol{padding-left:22px;margin:.5em 0}
    blockquote{border-left:3px solid #e8ecf0;padding-left:14px;color:#656d76;margin:.5em 0}
    table{border-collapse:collapse;width:100%;margin:.5em 0}
    th,td{border:1px solid #e8ecf0;padding:6px 12px}
    th{background:#f6f8fa} img{max-width:100%}
    ::-webkit-scrollbar{width:5px} ::-webkit-scrollbar-thumb{background:#e0e0e0;border-radius:3px}
  </style>
  <link rel="stylesheet" href="/css/markdown.css">
  <script src="/js/markdown-view.js"></script>
  <script src="/js/local-keys.js"></script>
  <script src="/js/i18n.js"></script>
  <script src="/js/i18n-zh-server.js"></script>
</head>
<body>
  <div class="header">
    <h1>${safeTitle}</h1>
    <span class="badge">Read-only share</span>
  </div>
  <div class="layout">
    <div class="preview" id="preview"></div>
    <div class="toc" id="toc" style="display:none">
      <div class="toc-title">Directory</div>
      <div id="toc-list"></div>
    </div>
  </div>
  <script>
    // mermaid is about 5 MB and is only loaded when the page contains diagrams.
    function ensureMermaid(){
      if (window.mermaid) return Promise.resolve();
      return new Promise(function(resolve,reject){
        var script=document.createElement('script');
        script.src='/vendor/mermaid/mermaid-12.1.0.min.js';
        script.onload=resolve; script.onerror=reject;
        document.head.appendChild(script);
      });
    }
    var shareToken = ${toSafeJson(token)};
    var currentPath = ${toSafeJson(currentPath)};
    function resolveRelativePath(href) {
      var base = currentPath ? currentPath.slice(0, currentPath.lastIndexOf('/') + 1) : '';
      var parts = (base + href).split('/');
      var resolved = [];
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i] || parts[i] === '.') continue;
        if (parts[i] === '..') { resolved.pop(); continue; }
        resolved.push(parts[i]);
      }
      return resolved.join('/');
    }
    marked.use({renderer:{
      code({text,lang}){if(lang==='mermaid')return '<div class="mermaid">'+text+'</div>';return false;},
      link({href,title,text}){
        var t=title?' title="'+title+'"':'';
        var hashIndex=href.indexOf('#');
        var pathPart=hashIndex>=0?href.slice(0,hashIndex):href;
        var hash=hashIndex>=0?href.slice(hashIndex):'';
        if (!/^(?:[a-z][a-z0-9+.-]*:|\\/|#)/i.test(href) && /\\.md$/i.test(pathPart)) {
          var target=resolveRelativePath(pathPart);
          return '<a href="/share/'+encodeURIComponent(shareToken)+'/file?path='+encodeURIComponent(target)+hash+'"'+t+'>'+text+'</a>';
        }
        return '<a href="'+href+'"'+t+' target="_blank" rel="noopener noreferrer">'+text+'</a>';
      }
    }});

    var preview = document.getElementById('preview');
    preview.innerHTML = marked.parse(${escaped});
    MarkdownView.enhance(preview);
    var diagrams = preview.querySelectorAll('.mermaid');
    if (diagrams.length) ensureMermaid().then(function(){
      mermaid.initialize({startOnLoad:false,theme:'default'});
      return mermaid.run({nodes:diagrams});
    });

    // assign heading ids
    var counts = {};
    preview.querySelectorAll('h1,h2,h3,h4').forEach(function(h){
      var base = h.textContent.trim().replace(/\\s+/g,'-').replace(/[^\\w\\u4e00-\\u9fa5-]/g,'');
      counts[base] = (counts[base]||0)+1;
      h.id = counts[base]>1 ? base+'-'+counts[base] : base;
    });

    // build toc
    var headings = Array.from(preview.querySelectorAll('h1,h2,h3,h4'));
    if(headings.length){
      document.getElementById('toc').style.display='flex';
      document.getElementById('toc').style.flexDirection='column';
      var tocList = document.getElementById('toc-list');
      headings.forEach(function(h){
        var item = document.createElement('div');
        item.className='toc-item';
        item.dataset.level=h.tagName[1];
        item.dataset.target=h.id;
        item.textContent=h.textContent.trim();
        item.title=h.textContent.trim();
        item.addEventListener('click',function(){h.scrollIntoView({behavior:'smooth',block:'start'});});
        tocList.appendChild(item);
      });

      // scroll spy
      var observer = new IntersectionObserver(function(entries){
        var visible = entries.filter(function(e){return e.isIntersecting;});
        if(!visible.length) return;
        var top = visible.reduce(function(a,b){return a.boundingClientRect.top<b.boundingClientRect.top?a:b;});
        tocList.querySelectorAll('.toc-item').forEach(function(i){i.classList.toggle('active',i.dataset.target===top.target.id);});
      },{root:preview,rootMargin:'0px 0px -70% 0px',threshold:0});
      headings.forEach(function(h){observer.observe(h);});
      if(headings[0]) tocList.querySelector('[data-target="'+headings[0].id+'"]').classList.add('active');
    }
  </script>
</body>
</html>`);
}

app.get('/share/:token', (req, res) => {
  const task = getSharedTask(req.params.token);
  if (!task || !task.md_path) return res.status(404).send('The link is invalid or has expired');
  try {
    sendSharedMarkdown(res, task, req.params.token, fs.readFileSync(task.md_path, 'utf8'));
  } catch (e) {
    res.status(404).send('File does not exist');
  }
});

app.get('/share/:token/file', (req, res) => {
  const task = getSharedTask(req.params.token);
  if (!task || !task.md_path) return res.status(404).send('The link is invalid or has expired');
  const file = readSharedMarkdown(task, req.query.path);
  if (!file) return res.status(404).send('The Markdown file does not exist or is not accessible');
  sendSharedMarkdown(res, task, req.params.token, file.content, file.relativePath);
});

// One page for computers and phones (the MUI page, public/h5.html): `/` and `/h5` serve the same HTML, so iPhone Home Screen apps that start at /h5
// keep working. The old page addresses lead to `/`.
const staticAssets = createStaticAssets({ publicDir: path.join(__dirname, 'public') });
// The manifest follows the address: /h5 keeps manifest-h5.json (start_url /h5, what installed phone apps were added with), every other address gets manifest.json.
function manifestFor(pagePath) { return pagePath === '/h5' ? '/manifest-h5.json' : '/manifest.json'; }

function sendClientPage(req, res, page = 'h5.html') {
  res.set('Cache-Control', 'no-store');
  const auth = getClientAuth().ready(req.session);
  const returnTo = safeReturnTo(req.path);
  if (auth.setupRequired) return res.redirect(`${config.loginPath}/setup?return_to=${encodeURIComponent(returnTo)}`);
  if (auth.loginRequired) return res.redirect(`${config.loginPath}?return_to=${encodeURIComponent(returnTo)}`);
  req.session.user = ensureSingleUser();
  // 'auto' of the desktop window's language follows the language of this page (its ta-lang cookie).
  attentionWidgetSettings.notePageLanguage(wantsChinese(req));
  // Each script and style is named by the hash of its content (lib/static-assets.js), so it is cached for a year and any change gets a new URL.
  let html = staticAssets.rewritePage(fs.readFileSync(path.join(__dirname, 'public', page), 'utf8'), { zh: wantsChinese(req) });
  html = html.replace('</head>', `<meta name="t-agent-login-path" content="${escapeHtml(config.loginPath)}">\n</head>`);
  html = html.replace(/<link rel="manifest" href="[^"]*">/, `<link rel="manifest" href="${manifestFor(req.path)}">`);
  res.type('html').send(html);
}

app.get('/', (req, res) => sendClientPage(req, res));
app.get('/h5', (req, res) => sendClientPage(req, res));
// The query stays, so a link to an old address keeps its parameters.
for (const oldPage of ['/web', '/index.html', '/h5.html']) {
  app.get(oldPage, (req, res) => res.redirect(`/${req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''}`));
}
app.get('/login.html', (req, res) => res.redirect(config.loginPath));
// Static middleware decodes paths: encoded /index%2ehtml must not evade the
// explicit page routes above. Do not allow implicit directory index documents.
// The service worker carries the hash of the offline page's files (lib/service-worker.js). Behind the login gate like before; revalidated each time.
const serviceWorkerSource = require('./lib/service-worker').createServiceWorkerSource({ publicDir: path.join(__dirname, 'public') });
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache').type('application/javascript').send(serviceWorkerSource());
});
app.use((req, res, next) => {
  let pathname;
  try { pathname = decodeURIComponent(req.path); } catch { return res.sendStatus(400); }
  if (path.extname(pathname).toLowerCase() !== '.html') return next();
  const auth = getClientAuth().ready(req.session);
  res.set('Cache-Control', 'no-store');
  if (auth.setupRequired) return res.redirect(`${config.loginPath}/setup`);
  if (auth.loginRequired) return res.redirect(config.loginPath);
  next();
});
// Static files: a script or style asked for with `?v=<hash of its content>` (the URLs the pages name, see sendClientPage) is cached for a year
// (`immutable`): that URL can never name other content, and a changed file gets a new hash, so a release never shows a stale script or style. Every other
// request (a plain URL, an old or a wrong hash, icons, manifests) says `no-cache`: it is revalidated with the ETag / Last-Modified each time (a 304 when
// unchanged). A chunk of the page's bundles asked for by another hash than its current one is a 404. Scripts and styles are sent as brotli / gzip copies made once in the background (staticAssets.precompressed); until a copy is ready, and for
// everything else under /js, /css and /vendor (mermaid is about 5 MB), the compression middleware compresses on the fly. Only these prefixes, so
// streaming endpoints such as SSE are never buffered.
app.use(['/js', '/css', '/vendor'], staticAssets.precompressed);
app.use('/vendor', compression(), express.static(path.join(__dirname, 'public', 'vendor'), {
  index: false,
  setHeaders: staticAssets.setHeaders,
}));
app.use(['/js', '/css'], compression());
app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  setHeaders: staticAssets.setHeaders,
}));
// A logged-in person who opens a wrong page address goes to the home page; everyone else keeps getting 404.
app.use(createUnknownPageRedirect({ loginPath: config.loginPath, isAuthenticated: session => getClientAuth().authenticated(session) }));

// HTTP server + WebSocket server
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });
const adbWss = new WebSocket.Server({ noServer: true, maxPayload: 1024 * 1024 }); // the streams of Remote ADB (frames of at most 16 KiB; a relayed chunk is larger)
const tunnelWss = new WebSocket.Server({ noServer: true, ...TUNNEL_WS_OPTIONS }); // the frame limit of the service link tunnel
app.locals.disconnectClientSession = sid => {
  for (const ws of wss.clients) if (ws.clientSessionId === sid) ws.close(1008, 'Authentication required');
};
app.locals.disconnectAllClientSessions = () => {
  for (const ws of wss.clients) if (ws.clientSessionId) ws.close(1008, 'Authenticator changed');
};

// Open browser terminals must not outlive logout or the authentication session.
require('./services/uploads').getUploads().backup.start();
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.clientSessionId) continue;
    const row = db.prepare('SELECT sess, expired FROM sessions WHERE sid = ?').get(ws.clientSessionId);
    let valid = false;
    try { valid = row && row.expired > Date.now() && getClientAuth().authenticated(JSON.parse(row.sess)); } catch {}
    if (!valid) ws.close(1008, 'Authentication required');
  }
}, 30000).unref();

function browserUpgrade(req, socket, head, callback) {
  const origin = req.headers.origin;
  const allowedOrigins = [`http://${req.headers.host}`, `https://${req.headers.host}`];
  if (!origin || !allowedOrigins.includes(origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return socket.destroy();
  }
  const fakeRes = { getHeader: () => {}, setHeader: () => {}, end: () => {} };
  sessionMiddleware(req, fakeRes, () => {
    if (!getClientAuth().authenticated(req.session)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      return socket.destroy();
    }
    // A terminal of a device signed out from Settings is refused like an expired session; an unbound session is bound to the `device` of the URL.
    let outcome = 'none';
    try { outcome = accessLog.onRequest(req, req.session); } catch (error) { console.warn(`Access log: ${error.message}`); }
    if (outcome === 'blocked') {
      req.session.save(() => {});
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      return socket.destroy();
    }
    if (outcome === 'bound') req.session.save(() => {});
    req.session.user = ensureSingleUser();
    callback(req.session.user);
  });
}
server.on('upgrade', (req, socket, head) => {
  if (!upgradeAllowed(req, getClientAuth().accessMode())) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    return socket.destroy();
  }
  const engineUrl = new URL(req.url, 'http://engine.local');
  // The reverse tunnel of a service link. After the access check above, like every /v1 path. Its tsl_ token works only here.
  if (engineUrl.pathname === '/v1/service-links/tunnel') {
    const linkId = serviceLinks.authenticateTunnel(req.headers.authorization);
    if (!linkId) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    tunnelWss.handleUpgrade(req, socket, head, ws => getLinkHub().accept(linkId, ws));
    return;
  }
  // Remote ADB. A linked engine's relay: Bearer token of the link, scope terminal:execute (like every /v1 path, after the access check above).
  if (engineUrl.pathname === '/v1/remote-adb/stream') {
    require('./routes/remote-adb').handleStreamUpgrade(req, socket, head, adbWss);
    return;
  }
  // The Android app's connection (the cookie of its web view and its user agent; main engine only).
  if (engineUrl.pathname === '/api/android-app/adb/ws') {
    require('./routes/remote-adb').handlePhoneUpgrade(req, socket, head, adbWss, {
      authenticate: (request, response, done) => sessionMiddleware(request, response, () => {
        let signedIn = false;
        try { signedIn = Boolean(getClientAuth().authenticated(request.session)); } catch { signedIn = false; }
        done(signedIn);
      }),
    });
    return;
  }
  // The browser extension's socket: after the access check above; the bridge takes it only from this machine and an extension Origin, and the
  // token in its first message is the credential (no page login).
  if (engineUrl.pathname === '/api/browser-ext/ws') {
    browserBridge.handleUpgrade(req, socket, head);
    return;
  }
  const engineMatch = engineUrl.pathname.match(/^\/v1\/terminal-sessions\/(\d+)\/stream$/);
  if (engineMatch) {
    pruneExpiredTickets();
    const authorization = consumeTerminalTicket(engineUrl.searchParams.get('ticket'));
    if (!authorization || Number(engineMatch[1]) !== authorization.taskId) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      // A ticket issued before the link lost the task gets what a task that went away gets. An open socket is closed at the moment the link loses the task, the same way.
      const { linkId, taskId } = authorization;
      const visibility = getTaskVisibility();
      const hidden = Boolean(linkId) && visibility.isDenied(taskId, linkId);
      if (linkId && !hidden) ws.once('close', visibility.track(linkId, taskId, () => ws.close(1008, 'task not found')));
      terminal.handleWs(ws, req, { login: authorization.principalId }, hidden ? MISSING_TASK_ID : taskId, authorization.terminalId);
    });
    return;
  }
  if (engineUrl.pathname.match(/^\/api\/remote-servers\/\d+\/terminal\/ws$/)) {
    browserUpgrade(req, socket, head, user => {
      handleRemoteTerminalUpgrade(req, socket, head, wss, user).catch(() => {
        if (!socket.destroyed) socket.destroy();
      });
    });
    return;
  }
  if (engineUrl.pathname !== '/terminal/ws') {
    socket.destroy();
    return;
  }
  browserUpgrade(req, socket, head, user => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.clientSessionId = req.sessionID;
      terminal.handleWs(ws, req, user);
    });
  });
});

// app.json for the T-Agent macOS app (see "Server and floating window integration" in docs/design/mac-app.md). Written now and again
// when its content changes; the remote addresses come from the tunnels and the page address of the T-Attention notifier rules.
const appInfo = require('./services/app-info');
function startAppInfo(listeningPort) {
  const { detectSupervisor } = require('./lib/update-supervisor');
  const supervisor = detectSupervisor({ env: process.env, ppid: process.ppid, hasIpc: typeof process.send === 'function', platform: process.platform });
  // The version this process runs (read once at listen time: a later git pull changes VERSION.json before the restart).
  const version = (() => { try { return updates.readLocalManifest().app_version || null; } catch { return null; } })();
  const publicUrl = () => {
    try { return attentionNotify.getRules(attentionNotify.defaultOwner()).publicUrl || ''; } catch { return ''; }
  };
  const publisher = appInfo.createAppInfoPublisher({
    file: path.join(dataHome.paths().root, appInfo.FILE_NAME),
    collect: () => ({
      host: config.host, port: listeningPort, version, pid: process.pid,
      installDir: dataHome.INSTALL_DIR, supervisor, pm2Name: appInfo.pm2Name(process.env, supervisor), launchdLabel: appInfo.launchdLabel(process.env, supervisor),
      addresses: appInfo.buildAddresses({
        host: config.host, port: listeningPort, interfaces: os.networkInterfaces(),
        remote: appInfo.remoteAddresses({ publicUrl: publicUrl() }),
      }),
      // The linked engines' web addresses, remembered while they were online (services/sign-in-handover.js): the app's way out while this one is down.
      linked: (() => { try { return require('./services/sign-in-handover').getSignInHandover().linkedAddresses(); } catch { return []; } })(),
    }),
  });
  appInfo.setSharedPublisher(publisher);
  publisher.start();
}

// An installed T-Agent.app is rebuilt and reinstalled after an update when its shell code changed (services/mac-app-autobuild.js; "Automatic
// rebuild after an update" in docs/design/mac-app.md). Off with NODE_ENV=test, TA_MAC_APP_AUTOBUILD=0, in CI and off macOS.
const macAppAutobuild = require('./services/mac-app-autobuild');
// The same for an installed T-Input.app, the Mac input method (services/mac-input-autobuild.js; "Updating" in docs/design/input.md). Off with
// TA_MAC_INPUT_AUTOBUILD=0. The shared queue keeps two Swift builds from running at once.
const swiftBuilds = macAppAutobuild.createBuildQueue();
const macAppRebuild = macAppAutobuild.createMacAppAutobuild({ dataDir: dataHome.paths().root, queue: swiftBuilds });
macAppAutobuild.setShared(macAppRebuild);
const macInputAutobuild = require('./services/mac-input-autobuild');
const macInputRebuild = macInputAutobuild.createMacInputAutobuild({ dataDir: dataHome.paths().root, queue: swiftBuilds });
macInputAutobuild.setShared(macInputRebuild);

server.listen(config.port, config.host, () => {
  // The token the Mac input method reads from the data folder (services/input-local.js).
  if (process.platform === 'darwin') require('./services/input-local').publishInputAccess({ root: dataHome.paths().root, port: config.port });
  const listeningPort = server.address().port;
  serverLock.update({ port: listeningPort });
  serviceLinks.start({ port: listeningPort });
  // The shared task order follows the links from here on (services/task-order.js).
  require('./services/task-order').getTaskOrder().start();
  // The settings linked devices keep as one set follow the links from here on (services/settings-sync.js).
  if (config.settingsSyncEnabled) require('./services/settings-sync').getSettingsSync().start();
  // The bookmarks of T-Browser between linked engines (services/bookmark-chunk-sync.js).
  if (config.settingsSyncEnabled) require('./services/bookmark-chunk-sync').getBookmarkChunkSync().start();
  // The daily refresh of the rule sets that were imported from an address (services/android-skip-rules.js).
  require('./services/android-skip-rules').getAndroidSkipRules().start();
  // T-Agent's own Claude Code, where installed, follows the pinned version (lib/claude-managed-update.js): a few seconds from now, in the background.
  if (process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT) require('./lib/claude-managed-update').shared().start();
  // The update of the VPN profile every few hours (services/vpn.js).
  require('./services/vpn').getVpn().start();
  // The mihomo core of the engine proxy (services/vpn-core.js): removes a core left by an earlier run; it runs only while the proxy is on.
  require('./services/vpn-core').sharedVpnCore().start();
  // The private network member: runs only while the app Private network is on (services/mesh.js).
  require('./services/mesh').sharedMesh().start();
  // The shared clipboard: the Mac watcher and the sync run only while the app is on (services/shared-clipboard.js).
  require('./services/shared-clipboard').getSharedClipboard().start();
  if (require('./services/clipboard-sync').syncEnabled()) require('./services/clipboard-sync').getClipboardSync().start();
  // The read-aloud audio of T-Attention's texts is removed after 7 days, at start and daily (services/learn-speech.js).
  require('./services/learn-speech').getLearnSpeech().startCleanup();
  // The English learning data follows the links from here on (services/learn-sync.js).
  if (config.learnSyncEnabled) require('./services/learn-sync').getLearnSync().start();
  // The usage data follows the links from here on (services/ui-events-sync.js).
  if (config.usageSyncEnabled) usageSync().start();
  // The usage time and memories follow the links from here on (services/usage-time-sync.js); the session clocks, the memories' events and the
  // weekly digest start now (before the "Updated to" notice below, whose update is an event).
  if (config.usageSyncEnabled) usageTimeSync().start();
  usageClock.start();
  Object.assign(usageMemoryHooks, require('./services/usage-memory-hooks').startMemoryHooks({
    memories, attention: attentionService, serviceLinks, taskTitle: task => usageTime.taskTitle(task),
    instanceId: () => { try { return require('./services/engine-identity').getEngineIdentity().engine_id; } catch { return ''; } },
  }));
  usageDigest.start();
  // The home of the person's own data (the main engine): its events and the outboxes of the features start here, before the features that use it.
  // The answers and new cards that wait for the main engine (its outbox) are made before the helper starts, so a restart sends them at once.
  require('./services/learn-main').getLearnMain().outbox();
  require('./services/personal-home').getPersonalHome().start();
  // The diagnostics of T-Browser are kept on the main engine; the other engines hand theirs over (services/browser-diag.js).
  require('./services/personal-home').getPersonalHome().register('browser-diag', { allow: require('./services/browser-diag').allowsHomeRequest });
  // The T-Attention tasks follow the main engine from here on (services/attention-main.js): a task of this engine from before moves there, and a session of
  // another engine can get the prompt of a schedule.
  {
    const attentionMain = require('./services/attention-main').getAttentionMain();
    attentionService.setRemotePrompts(require('./services/attention-main').remotePrompts({
      serviceLinks, request: (...args) => require('./services/remote-client').request(...args), instance: () => require('./services/engine-identity').getEngineIdentity().engine_id,
    }));
    // The own authorization of scheduled scripts for tcli (services/schedule-grants.js): made when a script action is saved, revoked when it goes.
    {
      const grants = require('./services/schedule-grants').getScheduleGrants();
      try { grants.prune(); } catch (error) { console.warn(`[attention] old schedule grants were not cleaned: ${error.message}`); }
      attentionService.setGrants({ service: grants, instance: () => require('./services/engine-identity').getEngineIdentity().engine_id });
    }
    attentionMain.start();
  }
  // Mind maps follow the links from here on (services/mindmap-sync.js).
  if (config.mindmapSyncEnabled) require('./services/mindmap-sync').getMindmapSync().start();
  // Prototypes left on this engine go to the main engine when one is marked or comes online (services/prototype-home.js `migrate`).
  require('./services/personal-home').getPersonalHome().onChange(() => { require('./services/prototype-home').getPrototypeBackend().migrate({ force: true }).catch(() => {}); });
  // Mail accounts left on this engine go to the main engine when one is marked or comes online (services/mail-home.js `migrate`).
  require('./services/personal-home').getPersonalHome().onChange(() => { require('./services/mail-home').getMailBackend().migrate({ force: true }).catch(() => {}); });
  // The read copies of the linked engines' T-Attention items follow the links from here on (services/attention-copy.js); this engine's own items are
  // journaled for them from now on, and checked against the table once at this start.
  if (config.attentionCopyEnabled) require('./services/attention-copy').getAttentionCopy().start();
  // The weekly mistake report of Learn (services/learn-analysis.js; never on a company computer, and on one normal engine of the links).
  require('./services/learn-analysis').getLearnAnalysis().start();
  // The level estimate and the words picked from translations of Learn (services/learn-pick.js; never on a company computer, the backlog on one normal
  // engine of the links).
  require('./services/learn-pick').getLearnPick().start();
  // The meanings and transcriptions of the Learn word cards, translated ahead of time (services/learn-prefill.js; never on a company computer, on one
  // normal engine of the links).
  require('./services/learn-prefill').getLearnPrefill().start();
  // The questions about a Learn card (services/learn-ask.js): made now, so a company computer's page can ask this engine through the sync at once.
  require('./services/learn-ask').getLearnAsk();
  // The check of a sentence in English learning mode (services/learn-writing.js): made now, for a company computer's page too.
  require('./services/learn-writing').getLearnWriting();
  // The English chats of Learn (services/learn-chat.js): made now too, for the same reason.
  require('./services/learn-chat').getLearnChat();
  // The English coach (services/learn-coach.js): made now too. Before, it was made when this engine's own page first asked, so a company computer's page asking
  // right after a restart got a 404 and showed "needs an update first".
  require('./services/learn-coach').getLearnCoach();
  // The shared page state follows the links from here on (services/page-state.js); without the settings sync it stays on this engine.
  if (config.settingsSyncEnabled) require('./services/page-state').getPageState().start();
  // Moves of tasks to other engines stopped by a crash are finished or undone, and the trash of moved folders is swept (services/task-move.js).
  require('./services/task-move').getTaskMove().startService().catch(error => console.warn('[task-move] start:', error.message));
  // The shared rules (services/shared-rules.js): the former rules and skills sync is carried over once, then the shared text is written to this machine.
  // Nothing is written while no shared text was ever saved.
  require('./services/shared-rules').getSharedRules().start();
  // Installed agent skills follow T-Agent's own copy (services/agent-skills.js autoUpdate): after the start, never blocking it, a failure is one log line.
  // Never in a test run: a test server shares the person's home folder unless the test moves it, and their installed skills are not a test's to write.
  if (process.env.NODE_ENV !== 'test') setImmediate(() => {
    try { require('./services/agent-skills').getAgentSkills().autoUpdate(); } catch (error) { console.warn('[agent-skills] automatic update failed:', error && error.message); }
    // The skills the person turned on or off for every device (services/agent-skills-wanted.js): this engine applies the shared choice to itself, after the
    // automatic update, and again whenever the choice changes or the settings sync brings a new one. Nothing happens while no choice was ever made.
    try { require('./services/agent-skills-wanted').getAgentSkillsWanted().apply('start'); } catch (error) { console.warn('[agent-skills] applying the skills of every device failed:', error && error.message); }
    // The plugins of the market installed on every device (services/plugins-everywhere.js): the first-run start of the list from what this engine has, then
    // this engine installs or removes what the list says. It runs again whenever the list changes here or arrives from the settings sync.
    require('./services/plugins-everywhere').getPluginsEverywhere().apply('start');
  });
  // The Telegram sender choice follows the links from here on (services/attention-relay.js).
  attentionRelay.start();
  // Linked engines on other versions: read as their links come up, and an older one is asked to check for updates (services/version-skew.js).
  require('./services/version-skew').getVersionSkew().start();
  const anyHost = ['0.0.0.0', '::', '', 'localhost'].includes(config.host);
  terminal.setHookEndpoint(`http://${anyHost ? '127.0.0.1' : config.host}:${listeningPort}/hooks/terminal-activity`);
  attentionLocalUrl = `http://${anyHost ? '127.0.0.1' : config.host}:${listeningPort}`;
  terminal.setAttentionTerminals({
    url: attentionLocalUrl,
    issue: (taskId, terminalId) => attentionService.issueTerminalToken({ taskId, terminalId }).token,
    markScript: (taskId, terminalId) => attentionService.markScriptTerminal({ taskId, terminalId }),
    revoke: (taskId, terminalId) => attentionService.revokeTerminalToken({ taskId, terminalId }),
  });
  // T-Attention schedules (services/attention-scheduler.js): the timer fires this engine's own items from now on; a prompt goes to a session of this
  // machine (routes/terminal.js promptState / sendPrompt). Missed times fire once now.
  attentionService.setSessions({ check: terminal.promptState, notReady: terminal.promptNotReady, send: terminal.sendPrompt, deliver: (order, hooks) => require('./services/prompt-delivery').getPromptDelivery().start(order, hooks), agentSession: terminal.terminalAgentSession, scriptTask: terminal.scriptTaskState, runBackground: terminal.runBackgroundScript, liveLog: terminal.liveScriptLog, removeTerminal: terminal.removeScriptTerminal, names: terminal.terminalNames });
  // `tcli session` keeps the conversation of a deleted agent terminal, so a message to it continues that conversation in a new terminal (services/session-directory.js).
  terminal.onTerminalDeleted(info => { try { require('./services/session-directory').getSessionDirectory().noteDeleted(info); } catch (error) { console.warn(`[tcli session] a deleted session was not kept: ${error.message}`); } });
  // A session that is really deleted (after its delete-later time, or by tcli or another engine) is told to the prompt schedules bound to it: their timeline says
  // "The bound session was deleted"; the next firing continues the conversation in a new session ("Deleting a session" in docs/design/attention-prompt-schedules.md).
  terminal.onTerminalDeleted(({ task_id: taskId, terminal_id: terminalId }) => {
    try {
      const instance = require('./services/engine-identity').getEngineIdentity().engine_id;
      const main = require('./services/attention-main').getAttentionMain();
      if (main.mode() === 'through') main.handle({ method: 'POST', path: '/session-deleted', body: { instance, task_id: taskId, terminal_id: terminalId } }).catch(error => console.warn(`[attention] the deleted session was not told to the main engine: ${error.message}`));
      else attentionService.sessionDeleted({ instance, task_id: taskId, terminal_id: terminalId });
    } catch (error) { console.warn(`[attention] a deleted session was not noted: ${error.message}`); }
  });
  require('./services/attention-scheduler').sharedScheduler().start();
  // The steward of T-Attention: it watches for tasks to rewrite, and the files of its folder follow this version.
  require('./services/attention-steward').getAttentionSteward().start();
  console.log(`Server running at http://localhost:${listeningPort}`);
  // The T-Attention desktop window (macOS): found, built when needed and started in the background; never delays or stops the server.
  void attentionWidget.start({ url: attentionLocalUrl });
  // Make the brotli / gzip copies of the pages' scripts and styles now, in the background, so the first visitor already gets them.
  for (const page of ['h5.html']) { try { staticAssets.rewritePage(fs.readFileSync(path.join(__dirname, 'public', page), 'utf8')); } catch { /* the page is not there */ } }
  // <data home>/app.json for the T-Agent macOS app: where this server is, how it runs and its web addresses (services/app-info.js).
  startAppInfo(listeningPort);
  // T-Agent.app: looked at now, rebuilt about a minute later when its shell code changed; never delays or stops the server.
  void macAppRebuild.start().catch(() => {});
  // T-Input, the same way.
  void macInputRebuild.start().catch(() => {});
  console.log(`             LAN: http://${getLocalIP()}:${listeningPort}`);
  const clientAuth = getClientAuth();
  if (clientAuth.accessMode() === 'local') {
    console.log('Access mode: local access only (no verification). Change it to authenticator + external access under Settings → Account and security.');
  } else if (clientAuth.accessMode() === 'unset') {
    console.log(`Access mode not chosen yet: open http://127.0.0.1:${listeningPort}/ in a browser on this machine and choose “Authenticator + external access” or “Local access only”.`);
    console.log('If you cannot open a browser on this machine (for example on a remote server), run node scripts/client-auth-setup.js in a terminal on the server to bind an authenticator and enable external access.');
  } else if (!clientAuth.status().bound) {
    console.log('No authenticator is bound to the Client; one must be bound before Web / H5 can be used.');
    console.log('Run node scripts/client-auth-setup.js in a terminal on the server to complete the first binding (it can be run remotely over SSH); no initial password or setup code is needed.');
    console.log(`You can also open http://127.0.0.1:${listeningPort}/auth/setup (a local or remote address both work) and scan the QR code to bind.`);
  }
  // Lives here because the terminal module is loaded by the routes: the update manager gets the snapshot without requiring it.
  updates.setIdleProbe(() => ({
    terminals: terminal.updateIdleTerminals(),
    inputs: require('./lib/terminal-recent-input').recentInputTimes(),
  }));
  // "Updated to v…": a version that went up since the last start leaves a notice for the person's next visit (services/updated-notice.js).
  try { require('./services/updated-notice').getUpdatedNotice().record(); } catch (error) { console.error('[updated-notice]', error.message); }
  updates.start();
  // A "Restart all" that was under way when the service restarted goes on (services/restart-all.js).
  try { require('./services/restart-all').getRestartAll().start(); } catch (error) { console.error('[restart-all]', error.message); }
  // Plan usage (services/agent-usage.js): each installed agent's plan windows are read at start, kept under 10 minutes old, and read after each Claude
  // turn in a terminal. Off with AGENT_USAGE_SCHEDULE=off, NODE_ENV=test and in CI.
  if (require('./services/agent-usage').scheduleEnabled()) {
    const agentUsage = require('./services/agent-usage').getAgentUsage();
    terminal.onAgentTurnEnd(agent => agentUsage.turnEnded(agent));
    agentUsage.start();
  }
  // Browser recordings older than 14 days, or over 2 GiB in all, are removed now and every 6 hours (services/browser-recordings.js).
  browserRecordings.startCleanup();
  // The tabs an agent opened close when its turn ended and they sat idle for 2 minutes, or when its terminal closed ("Closing T-Agent's tabs" in
  // docs/design/browser-extension.md).
  terminal.onAgentTurnEnd((agent, where) => browserBridge.turnEnded(where));
  terminal.onTerminalEnded(where => browserBridge.terminalEnded(where));
  // The same for the browser of a linked computer that such a session used (services/browser-remote-client.js).
  terminal.onAgentTurnEnd((agent, where) => { void require('./services/browser-remote-client').getBrowserRemoteClient().turnEnded(where); });
  terminal.onTerminalEnded(where => { void require('./services/browser-remote-client').getBrowserRemoteClient().terminalEnded(where); });
  // The terminals that were live before this start get their shells back, one by one, with no page open (docs/design/terminals.md "Sessions after a service restart").
  // The sessions the person deleted with Undo before this start: the due ones are deleted now, the others when their time is over (services/terminal-delete-later.js).
  require('./services/terminal-delete-later').getDeleteLater().resume();
  // The records deleted with Undo whose window ended while the server was off are purged now ("Deleting and undo" in docs/design/deleting-and-undo.md).
  try { require('./services/undo-deletes').getUndoDeletes().resume(); } catch (error) { console.warn(`[undo] could not purge the deleted records: ${error.message}`); }
  terminal.restoreSessions();
});

// Do not let a terminal's foreground job (an agent that ignores SIGHUP holds its session lock) become an orphan after the Client exits.
process.on('exit', () => { try { require('./services/mesh').sharedMesh().shutdownSync(); } catch { /* the helper ends with its parent's pipes */ } try { require('./services/vpn-core').sharedVpnCore().shutdownSync(); } catch { /* the next start kills a twin left behind */ } usageClock.stop(); const publisher = appInfo.sharedPublisher(); if (publisher) publisher.stop(); terminal.shutdownTerminals(); require('./services/agent-usage').stopShared(); browserBridge.closeAll(); attentionWidget.stop(); require('./services/news').stopShared(); require('./services/uploads').getUploads().backup.stop(); macAppRebuild.stop(); macInputRebuild.stop(); attentionMarket.stop(); serviceLinks.stop(); require('./services/task-order').getTaskOrder().stop(); require('./services/settings-sync').getSettingsSync().stop(); if (config.settingsSyncEnabled) require('./services/bookmark-chunk-sync').getBookmarkChunkSync().stop(); if (config.learnSyncEnabled) require('./services/learn-sync').getLearnSync().stop(); if (config.usageSyncEnabled) usageSync().stop(); if (config.usageSyncEnabled) usageTimeSync().stop(); usageDigest.stop(); if (config.attentionCopyEnabled) require('./services/attention-copy').getAttentionCopy().stop(); if (config.mindmapSyncEnabled) require('./services/mindmap-sync').getMindmapSync().stop(); require('./services/attention-main').getAttentionMain().stop(); require('./services/personal-home').getPersonalHome().stop(); require('./services/learn-analysis').stopShared(); require('./services/learn-pick').stopShared(); require('./services/learn-prefill').stopShared(); require('./services/attention-scheduler').sharedScheduler().stop(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { terminal.markStopping(); process.exit(0); });
