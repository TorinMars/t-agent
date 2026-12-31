const express = require('express');
const db = require('../db');
const config = require('../config');
const requireEngineAuth = require('../middleware/engine-auth');
const tasks = require('../services/engine-tasks');
const { addLinkRoutes } = require('./task-links');
const taskGroups = require('../services/task-groups');
const taskArchive = require('../services/task-archive');
const taskRename = require('../services/task-rename');
const { exchangePairingCode, createAccessToken, hasScope } = require('../services/engine-auth');
const { getEngineIdentity } = require('../services/engine-identity');
const engineName = require('../services/engine-name');
const { getServiceLinks, CAPABILITY: SERVICE_LINKS } = require('../services/service-links');
const { getTaskVisibility } = require('../services/task-visibility');
const { createTaskVisibilityGuard } = require('../middleware/task-visibility');
const { CAPABILITY: LINKED_SERVICES } = require('../services/linked-capabilities');
const { createTerminalTicket } = require('../services/terminal-tickets');
const updates = require('../services/update-manager');
const terminal = require('./terminal');
const { CAPABILITIES } = require('../lib/agent-backends');
const { createTaskFilesRouter } = require('./task-files');
const { createFsReadRouter } = require('./fs-read');
const { createPeerFsEngineRouter, CAPABILITY: PEER_FS } = require('./peer-fs');
const { createEngineExecEngineRouters, CAPABILITY: ENGINE_EXEC } = require('./engine-exec');
const { createOssFilesEngineRouter, CAPABILITY: OSS_FILES } = require('./tcli');
const documents = require('../services/task-documents');
const { resolveAsset, validateMdPath } = require('../services/task-assets');
const { serveFileWatch } = require('../lib/file-watch-sse');

const versionSkew = require('../services/version-skew');
const { CAPABILITY: SETTING_ANSWERS } = require('../services/linked-answers');
const MINDMAPS = 'mindmaps';
const ATTENTION_REMOTE = 'attention:remote';

const router = express.Router();
// Before every route, so that a route added later under /tasks/:id is covered too (middleware/task-visibility.js).
const taskVisibility = getTaskVisibility();
router.use(createTaskVisibilityGuard({ visibility: taskVisibility, db, serviceLinks: getServiceLinks() }));
router.use('/linked-services', require('./linked-services').createLinkedServicesRouter());
// The files this computer keeps, for a linked engine's page (routes/files.js, link tokens only).
router.use('/uploaded-files', require('./files').createFilesEngineRouter({ uploads: () => require('../services/uploads').getUploads() }));
// A linked computer's sessions using this computer's T-Browser, and the way back (routes/browser-remote.js; link tokens only).
router.use('/browser-remote', require('./browser-remote').createBrowserRemoteEngineRouter());
// The shared task order between linked services (routes/task-order.js), link tokens only. It holds keys, not tasks, so per-task visibility leaves it alone.
router.use('/task-order', require('./task-order').createEngineTaskOrderRouter());
// The person's answer, given on a linked engine's page, to a request of `tcli settings` held here (routes/setting-requests.js), link tokens only; the
// route checks the link may see the request's task.
router.use('/setting-requests', require('./setting-requests').createEngineSettingRequestsRouter());
// Settings sync between linked services (routes/settings-sync.js), link tokens only; the values travel sealed for the link.
router.use('/settings-sync', require('./settings-sync').createEngineSettingsSyncRouter());
// Writes of the core settings forwarded to this engine as the main one (routes/main-settings.js), link tokens only; request and answer travel sealed.
router.use('/main-settings', require('./main-settings').createEngineMainSettingsRouter());
// The person's own data on the main engine (routes/personal-home.js), link tokens only; request and answer travel sealed.
router.use('/personal-home', require('./personal-home').createEnginePersonalHomeRouter());
// The English learning sync between linked services (routes/learn-sync.js), link tokens only; the rows travel sealed for the link.
router.use('/learn-sync', require('./learn-sync').createEngineLearnSyncRouter());
// The bookmarks of T-Browser between linked services (routes/bookmark-sync.js), link tokens only; the records travel sealed for the link.
router.use('/browser-bookmarks', require('./bookmark-sync').createEngineBookmarkSyncRouter());
// The usage data sync between linked services (routes/ui-events-sync.js), link tokens only; the rows travel sealed for the link.
// The usage time and memories sync (routes/usage-time-sync.js), mounted first: its paths are under /usage-sync too.
router.use('/usage-sync/time', require('./usage-time-sync').createEngineUsageTimeSyncRouter());
router.use('/usage-sync', require('./ui-events-sync').createEngineUsageSyncRouter());
// The shared clipboard sync (routes/clipboard-sync.js).
router.use('/clipboard', require('./clipboard-sync').createEngineClipboardRouter());
// Mind maps on every linked engine (routes/mindmap-sync.js), link tokens only; the maps travel sealed for the link.
router.use('/mindmap-sync', require('./mindmap-sync').createEngineMindmapSyncRouter());
// The T-Attention read copies between linked services (routes/attention-copy.js), link tokens only; the rows travel sealed for the link.
router.use('/attention-copy', require('./attention-copy').createEngineAttentionCopyRouter());
// The shared page state between linked services (routes/page-state.js), link tokens only; the state travels sealed for the link.
router.use('/page-state', require('./page-state').createEnginePageStateRouter());
// "Updated to v…" (routes/updated-notice.js): this engine's notice about its own update, read and acknowledged by a linked service's page.
router.use('/updated-notice', require('./updated-notice').createEngineUpdatedNoticeRouter());
// The per-device settings of this service, for a linked device's page (routes/device-settings.js): link tokens only, and only the allowlisted
// page routes (the working directory, peer file access, agent skills, rules and skills sync, the desktop window switch). No task in them.
router.use('/device-settings', require('./device-settings').createEngineDeviceSettingsRouter());
// One login for linked engines (routes/sign-in-handover.js): whether this service accepts hand-overs and its web addresses, link tokens only. No task in it.
router.use('/sign-in-handover', require('./sign-in-handover').createEngineSignInHandoverRouter());
// Remote ADB: the state of the phone's connection, for a linked engine's tcli (routes/remote-adb.js; its stream is a WebSocket in server.js's upgrade).
router.use('/remote-adb', require('./remote-adb').createEngineAdbRouter());
// Updates through the main engine: the version, the code, the release assets and held browser app source archives this engine gives its linked engines (routes/update-source.js), link
// tokens with `files:read` only, and only while this engine is the main one.
router.use('/update-source', require('./update-source').createEngineUpdateSourceRouter());
// Mind maps of this service, for the other services connected to it (routes/mindmap.js, the same router and service as /api/mindmaps). The token is checked
// before any body is read; server.js keeps the global JSON parser off this path. Maps belong to no task, so per-task visibility does not apply to them.
router.use('/mindmaps', require('./mindmap').createMindmapRouter({ getService: require('../services/mindmap').getMindmapService, authenticate: requireEngineAuth() }));
// T-Attention items of this service, for the other services connected to it (routes/attention.js createEngineAttentionRouter: the same service instance and
// shapes as /api/attention, item routes only). The token is checked before any body is read (server.js keeps the global JSON parser off this path); reads
// need `attention:read`, writes `attention:write`. Items belong to no task, so per-task visibility does not apply to them.
const engineAttention = require('./attention').createEngineAttentionRouter({
  getService: () => require('../services/attention').defaultService(),
  getSummary: () => require('../services/attention-summary').sharedSummary(),
  authenticate: requireEngineAuth(),
  instanceId: () => getEngineIdentity().engine_id,
  tokenActive: tokenId => Boolean(db.prepare('SELECT 1 FROM engine_access_tokens WHERE id = ? AND revoked_at IS NULL').get(tokenId)),
  // While another engine is the main one this engine has no tasks (services/attention-main.js): its list is empty and a change is refused.
  through: () => { const main = require('../services/attention-main').getAttentionMain(); if (main.mode() !== 'through') return null; const status = main.status(); return { instance_id: status.instance_id, name: status.name }; },
  // A script of the main engine's scheduled task that runs in a task here (services/attention-script-host.js).
  scriptHost: () => require('../services/attention-script-host').getScriptHost(),
  // A prompt of the main engine's scheduled task that waits for a session here and continues its conversation in a new one (services/attention-prompt-host.js).
  promptHost: () => require('../services/attention-prompt-host').getPromptHost(),
  // The schedule grants of those scripts (services/schedule-grants.js).
  grants: () => require('../services/schedule-grants').getScheduleGrants(),
  // A prompt of the main engine's scheduled task for a session here.
  prompt: ({ task_id: taskId, terminal_id: terminalId, text }) => { const terminal = require('./terminal'); const state = terminal.promptState(taskId, terminalId); return state !== 'idle' ? state : terminal.sendPrompt(taskId, terminalId, text) ? 'sent' : 'stopped'; },
});
// One Telegram sender for linked devices (services/attention-relay.js): relayed deliveries, the sender switch and the status a peer reads. Link tokens
// only; before /attention so that its item routes never see these paths.
router.use('/attention/notify-relay', require('../services/attention-relay').createEngineRouter());
// attention:vscode-install: GET|POST /v1/attention/market/plugins/:name/vscode, putting a plugin of kind vscode into the VS Code of this engine
// (services/vscode-extension-install.js, "Installing into VS Code" in docs/design/attention-cli-and-listener.md). Host administration, so the scope is
// engine:admin. server.js keeps the body parsers off /v1/attention, so the body is read here.
const vscodeInstallHandlers = require('../services/vscode-extension-install').createHandlers();
router.get('/attention/market/plugins/:name/vscode', requireEngineAuth('engine:admin'), vscodeInstallHandlers.status);
router.post('/attention/market/plugins/:name/vscode', requireEngineAuth('engine:admin'), express.json({ limit: '4kb' }), vscodeInstallHandlers.install);
router.use('/attention', engineAttention);
// Moving a task between linked services (routes/task-move.js): the manifest, the files and the commit, link tokens only; the service checks that the
// move's task is visible to the asking link. The page routes of a move are under /tasks/:id/move (below), where the visibility guard covers them.
router.use('/task-move', require('./task-move').createPeerRouter({ service: () => require('../services/task-move').getTaskMove(), authenticate: requireEngineAuth() }));
require('./task-move').addEngineTaskRoutes(router, {
  service: () => require('../services/task-move').getTaskMove(),
  authenticate: requireEngineAuth('tasks:write'),
  linkForToken: tokenId => getServiceLinks().linkForToken(tokenId),
  owner: () => require('../services/single-user').ensureSingleUser().login,
});
const pairingAttempts = new Map();

function errorResponse(res, error) {
  const code = /^[A-Z0-9_]+$/.test(error.message || '') ? error.message : 'ENGINE_REQUEST_FAILED';
  res.status(error.statusCode || 400).json({ error: code, ...(error.reason ? { reason: error.reason } : {}), ...(error.detail ? { message: error.detail } : {}) });
}

function principal(req) {
  return req.engineAuth.principalId;
}

// The service link this token was issued for, or null: only such a token is subject to per-task visibility.
function linkIdOf(req) {
  const link = getServiceLinks().linkForToken(req.engineAuth.tokenId);
  return link ? link.id : null;
}
const visibleTo = (req, items, idOf) => taskVisibility.visible(linkIdOf(req), items, idOf);
const hiddenFrom = req => taskVisibility.hiddenFrom(linkIdOf(req));
// A group's task_count leaves out the tasks this link may not see.
function withVisibleCounts(req, groups) {
  const hidden = taskVisibility.hiddenStatusCounts(linkIdOf(req));
  return groups.map(group => ({ ...group, task_count: group.task_count - (hidden.get(group.key) || 0) }));
}

function rateLimitPairing(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const recent = (pairingAttempts.get(key) || []).filter(time => now - time < 60_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'PAIRING_RATE_LIMITED' });
  recent.push(now);
  pairingAttempts.set(key, recent);
  next();
}

// `capabilities` lets a joining service see, before it has any token, that this one can link (/v1/info needs a token).
router.get('/health', (req, res) => {
  res.json({ ok: true, capabilities: [SERVICE_LINKS] });
});

router.post('/pair', rateLimitPairing, (req, res) => {
  try {
    const created = exchangePairingCode(db, req.body.code, {
      clientName: req.body.client_name || 'Client',
    });
    res.status(201).json({
      access_token: created.token,
      token_type: 'Bearer',
      role: created.role,
      scopes: created.scopes.split(','),
      ...getEngineIdentity(),
    });
  } catch (error) { errorResponse(res, error); }
});

// Service links (services/service-links.js). Join has no token: the 6-digit code is its only credential, and only a browser session can make one
// (POST /api/service-links/code), so a linked peer cannot use /v1 to create another link.
router.post('/service-links/join', rateLimitPairing, (req, res) => {
  try { res.status(201).json(getServiceLinks().acceptJoin(req.body)); }
  catch (error) { errorResponse(res, error); }
});

// The peer unlinked. Two paths, one handler: the joiner calls the first directly, the initiator calls the second through the tunnel, whose allowlist refuses
// /v1/service-links so that requests through it can never reach the join route.
for (const route of ['service-links', 'service-link-notice']) {
  router.post(`/${route}/:id/unlink`, requireEngineAuth(), (req, res) => {
    try { getServiceLinks().peerUnlink(req.params.id, req.engineAuth.tokenId); res.status(204).end(); }
    catch (error) { errorResponse(res, error); }
  });
}

function infoHandler(req, res) {
  let version = {};
  try { version = updates.readLocalManifest(); } catch {}
  // What the last restart of this process interrupted and did about it ("Telling the person" in docs/design/terminals.md); left out when nothing was.
  let restartReport = null;
  try { restartReport = terminal.restartReportView(); } catch { /* none */ }
  res.json({
    ...getEngineIdentity(),
    ...(restartReport ? { restart_report: restartReport } : {}),
    engine_version: version.app_version || require('../package.json').version,
    // One random id per server process: a page that reads another one than before knows this engine restarted ("Sessions after a service restart" in docs/design/terminals.md).
    boot_id: require('../lib/boot-id').bootId,
    api_version: 1,
    role: req.engineAuth.role,
    // The "Company computer" flag of this machine (services/device-tier.js): its peers keep their English learning data on a normal machine.
    company_computer: require('../services/device-tier').getDeviceTier().isCompany(),
    // The capabilities below that keep something the same between linked engines: an older engine names what it lacks ("When engines run different versions").
    shared_capabilities: versionSkew.SHARED_CAPABILITIES,
    capabilities: [
      'tasks:read', 'tasks:write',
      'task-groups:read', 'task-groups:write',
      'documents:read', 'documents:write',
      'files:read', 'files:write',
      // The editor's routes under /v1/tasks/:id/files (docs/design/file-editor-api.md). A Client proxies each one only to an Engine that lists it.
      ...require('./task-files').CAPABILITIES,
      // Parity with the Client's own task routes; older Engines simply lack these.
      // tasks:archive: GET /v1/tasks?archived=1, POST /v1/tasks/:id/archive and /restore. An older Engine ignores `archived`, so the Client checks for this first.
      'tasks:archive',
      // tasks:rename-folder: POST /v1/tasks/:id/rename-folder renames the task's folder and moves its Claude Code sessions with it.
      'tasks:rename-folder',
      // tasks:links: GET|POST|PUT /v1/tasks/:id/links, PATCH|DELETE /v1/tasks/:id/links/:linkId, and `links` on the tasks of GET /v1/tasks (docs/design/task-links.md).
      require('../services/task-links').CAPABILITY,
      // tasks:move: GET|POST /v1/tasks/:id/move, /move/progress, /move/cancel and /v1/task-move/* (routes/task-move.js): "Move to another machine…".
      require('../services/task-move').CAPABILITY,
      'tasks:reorder', 'documents:create', 'documents:watch', 'files:assets', 'files:image', 'paths:validate', 'terminal:activity', 'terminal:activity-stream',
      'todos:read', 'todos:write',
      'terminal:interactive', 'terminal:control', 'terminal:multiple', 'token:pairing',
      // terminal:delete-undo: POST /v1/terminal-sessions/:id/control takes `delete-later` (hide the session now, delete it after a few seconds) and `undo-delete`
      // (services/terminal-delete-later.js): "Delete session" with Undo. An older Engine answers 400 INVALID_TERMINAL_ACTION, so a Client checks for this first.
      require('../services/terminal-delete-later').CAPABILITY,
      // terminals:order: PUT /v1/tasks/:id/terminals/order stores the order of a task's terminals, and GET /v1/tasks/:id/terminals answers in it.
      'terminals:order',
      // terminal:notebook: POST /v1/tasks/:id/terminals takes agent 'notebook' (a Shell notebook), GET /v1/tasks/:id/agent-sessions?agent=notebook lists
      // the task folder's .ipynb files, and /v1/tasks/:id/notebooks/:tid/... runs it (routes/notebooks.js, docs/design/shell-notebook.md).
      'terminal:notebook',
      // terminal:claude-chat: POST /v1/tasks/:id/terminals takes `ui: 'chat'` with agent 'claude' (a Claude chat: the Agent SDK instead of a terminal) and
      // /v1/tasks/:id/terminals/:terminalId/chat/... runs it (routes/claude-chat.js, docs/design/claude-chat.md). An older Engine would make a Claude terminal.
      'terminal:claude-chat',
      // Phase 2 of Claude chats (docs/design/claude-chat.md): .../chat/switch, /commands, /search, /export; attachments by `files`; usage, todos and
      // background tasks in the snapshot and as events.
      'terminal:claude-chat-switch', 'terminal:claude-chat-commands', 'terminal:claude-chat-search', 'terminal:claude-chat-export', 'terminal:claude-chat-shell', 'terminal:claude-chat-mcp', 'terminal:claude-chat-screens',
      'terminal:claude-chat-files', 'terminal:claude-chat-progress',
      // .../chat/rewind/preview, POST and DELETE .../chat/rewind, .../chat/fork; history `around`, search `kind`.
      'terminal:claude-chat-rewind', 'terminal:claude-chat-edit', 'terminal:claude-chat-fork', 'terminal:claude-chat-rename',
      // .../chat/switch without `force` is refused for every busy session, background work and an unreadable state included; a page asks on its own
      // before it switches a session of an Engine without this.
      'terminal:claude-chat-switch-gate',
      // .../chat/tasks/:id/stop stops one running sub-agent or background command.
      'terminal:claude-chat-stop-task',
      // Decisions that wait for the person (docs/design/claude-chat-decisions.md): Claude's decision tools, `decisions` in the snapshot and as events,
      // and .../chat/decisions/:id/answer, /drop, /reopen.
      'terminal:claude-chat-decisions',
      // .../chat/pictures/:messageId/:index answers the bytes of a picture of the person's message; history and `user` events carry their sizes.
      'terminal:claude-chat-pictures',
      // .../chat/suggestion/dismiss closes the suggested next message on every page.
      'terminal:claude-chat-suggestion',
      // terminal:claude-backend: POST /v1/tasks/:id/terminals takes `backend: 'deepseek'` for agent 'claude' (a Claude terminal that runs the Claude Code CLI on DeepSeek's
      // Anthropic-compatible API), GET /v1/tasks/:id/terminals lists it as `backend`, and agent-sessions of claude name the backend of a session. An older Engine ignores
      // the field and would start Anthropic's Claude, so a Client refuses the create for it (docs/design/claude-backends.md).
      'terminal:claude-backend',
      // The rest of the agent backends (docs/design/agent-backends.md): a Claude terminal on GLM, and the two routes that
      // list and change the backend of a running session (`terminal:backend-switch`, which also resumes an earlier session on any backend).
      ...CAPABILITIES.filter(name => name !== 'terminal:claude-backend'),
      'terminal:initial-command', // older clients use this to detect the POST command field
      // terminal:restore: after a service restart this engine starts the shells of the terminals that were live again by itself, with no page open
      // ("Sessions after a service restart" in docs/design/terminals.md); the terminal WebSocket's `history` message carries `boot_id` and `restored`.
      'terminal:restore',
      // terminal:restore-continue: after such a restart an agent whose turn was cut off continues by itself (a prompt typed once it is ready), and `restart_report`
      // of this answer and `restart_marks` of the activity feed say what was interrupted ("Continuing an interrupted turn" in docs/design/terminals.md). An older
      // engine only brings the sessions back, so the page names it as out of step (a shared capability).
      require('../services/restart-continue').CAPABILITY,
      // terminal:restart-report: GET /v1/restart-report lists the sessions the last restart interrupted, with names, and POST /v1/restart-report/continue
      // continues one of them ("The list and the reminder" in docs/design/terminals.md).
      require('./restart-continue').REPORT_CAPABILITY,
      'terminal:start-command', // persisted and editable ("Initial command" in docs/design/terminal-initial-command.md)
      // fs:read-any: GET /v1/fs/content and /v1/fs/image read a file at any path (read only, as the terminal user).
      'fs:read-any',
      // files:raw: GET /v1/tasks/:id/files/raw and /v1/fs/raw stream a PDF, audio or video file with Range support.
      'files:raw',
      // peer-fs:read: GET /v1/peer-fs/info, /list, /read and /search, the read-only home folder for the sessions of linked Engines (routes/peer-fs.js).
      PEER_FS,
      // engine:exec: POST /v1/exec (a command, answered as NDJSON lines), GET /v1/exec/info, /runs and POST /runs/:id/stop, and PUT / GET /v1/files: the main engine runs
      // commands and copies files here (routes/engine-exec.js, "Running commands on linked engines" in docs/design/engine-exec.md).
      ENGINE_EXEC,
      // setting-requests:answer: POST /v1/setting-requests/:id/answer (routes/setting-requests.js). Listed for the token of a live service link only,
      // since no other token may answer, so the page of a plain remote connection shows no buttons.
      ...(linkIdOf(req) ? [SETTING_ANSWERS] : []),
      // service-links: POST /v1/service-links/join and the reverse tunnel at /v1/service-links/tunnel.
      SERVICE_LINKS,
      // linked-services: /v1/linked-services, a linked service's use of this service's translation, voice input and OSS upload. A peer without it is never used.
      LINKED_SERVICES,
      // oss:files: GET /v1/oss/files/list, /stat, GET|PUT /object and POST /copy, /move, /remove, /sign, the objects of this service's own OSS bucket
      // for `tcli oss` in a linked service's terminals (routes/tcli.js). A linked service without it answers 501 OSS_FILES_UNSUPPORTED to tcli.
      OSS_FILES,
      // oss:test-upload: POST /api/oss/test and /test/finish, the "Test upload" check of the upload card (this machine's own settings; the page hides the button without it).
      require('../services/oss-test').CAPABILITY,
      // mindmaps: GET|POST /v1/mindmaps and GET|PUT|DELETE /v1/mindmaps/:id, the same API as /api/mindmaps. A Client proxies another service's maps only when it has this.
      MINDMAPS,
      // attention:remote: GET|POST /v1/attention, GET|PATCH|DELETE /v1/attention/:id, POST /v1/attention/:id/move and /summarize, GET /v1/attention/stream,
      // the item routes of /api/attention. A Client proxies another service's T-Attention items only when it has this.
      ATTENTION_REMOTE,
      // attention:schedule: the schedule fields of items (schedule, then_action, next_at, schedule_state, runs, ...), POST /v1/attention/schedule/preview
      // and POST /v1/attention/:id/run-now. An older engine ignores a schedule it is sent, so a page offers schedules only on an engine that lists this.
      require('../services/attention-schedule').CAPABILITY,
      // attention:yearly: the yearly rule (freq 'yearly': birthdays and anniversaries, solar or lunar dates). An older engine refuses that freq, so a
      // page offers yearly items only on an engine that lists this.
      require('../services/attention-schedule').YEARLY_CAPABILITY,
      // attention:duration: schedule.duration (minutes from its time, on the same day) and schedule.all_day. An older engine refuses them as unknown
      // fields, so a page offers a length only on an engine that lists this.
      require('../services/attention-schedule').DURATION_CAPABILITY,
      // attention:runs: GET /v1/attention/:id/runs and /v1/attention/:id/runs/:runId/log (the run records of scheduled tasks, a script's output log),
      // and `run` in the answer of run now. The proxy answers 501 ATTENTION_RUNS_UNSUPPORTED for an engine without it.
      require('../services/attention-runs').CAPABILITY,
      // attention:remote-script: POST /v1/attention/script-runs and GET /v1/attention/script-runs/:id (a script of the main engine's scheduled
      // task that runs in a task of this engine). Without it the main ends such a run as "did not start: <name> needs an update".
      require('../services/attention-script-host').CAPABILITY,
      // attention:background-script: `background: true` in POST /v1/attention/script-runs runs the script as a background process (no terminal) and answers
      // { run_id }; GET /v1/attention/script-runs/:id takes the run id. Without it the main gets a terminal run ({ terminal_id }) and the page says the engine
      // needs an update to run scripts without a terminal.
      require('../services/attention-script-host').BACKGROUND_CAPABILITY,
      // attention:sub-daily: the schedule rules every N minutes and every N hours (never closer than 5 minutes). An older engine refuses those freqs, so a page
      // offers them only on an engine that lists this.
      require('../services/attention-schedule').SUBDAILY_CAPABILITY,
      // attention:schedule-grants: PUT|GET /v1/attention/schedule-grants and POST /v1/attention/schedule-grants/revoke, and `grant` in POST /v1/attention/script-runs:
      // the own authorization of a scheduled script for tcli, kept on the engine that runs it. Without it the page says the engine needs an update.
      require('../services/schedule-grants').CAPABILITY,
      // browser:workflows: the browser workflows (services/browser-workflows.js); GET /v1/browser/workflows/targets and POST /v1/browser/workflows/:id/run.
      require('../services/browser-workflows').CAPABILITY,
      // attention:delete-children: DELETE /v1/attention/:id?children=lift|delete (move the sub-tasks up a level, or delete them too; without it a task with
      // sub-tasks is refused, 409 HAS_CHILDREN). A page offers the choice only on an engine that lists this.
      require('../services/attention').DELETE_CHILDREN_CAPABILITY,
      // attention:snooze: POST /v1/attention/:id/snooze (Later: a due reminder is reminded again at a later time) and the item field `snoozed_until`;
      // attention:restore: POST /v1/attention/:id/restore (Undo of a done or a skipped time). The proxy answers 501 for an engine without them.
      require('../services/attention-schedule').SNOOZE_CAPABILITY,
      require('../services/attention-schedule').RESTORE_CAPABILITY,
      // delete:undo and delete:undo:<kind>: POST …/undoable-delete and …/undo-delete of each kind (services/undo-deletes.js, "Deleting and undo" in
      // docs/design/deleting-and-undo.md; over the link only attention-task, POST /v1/attention/:id/undoable-delete). A page keeps the confirmation for
      // an engine that does not list the kind.
      ...require('../services/undo-deletes').capabilities(),
      // attention:prompt-delivery: POST /v1/attention/prompt-runs, GET and DELETE /v1/attention/prompt-runs/:id (a prompt of the main engine's scheduled task for a
      // session here: it waits for the session to be idle and continues the conversation in a new session when the old one is gone). Without it the main sends at once.
      require('../services/attention-schedule').PROMPT_DELIVERY_CAPABILITY,
      // tcli:sessions: GET /v1/tcli/sessions?all=1&task=<id> (the sessions of this engine for `tcli session` on a linked engine, which then sends a message
      // through prompt-runs above; "tcli session" in docs/design/tcli.md). Without it that engine says this one needs an update.
      require('../services/session-directory').CAPABILITY,
      // attention:pause: POST /v1/attention/:id/pause and /resume and POST /:id/stop-waiting; attention:bound: GET /v1/attention/bound and POST /session-deleted
      // (the prompt schedules bound to sessions, "Deleting a session" in docs/design/attention-prompt-schedules.md). The proxy answers 501 for an engine without them.
      require('../services/attention-schedule').PAUSE_CAPABILITY,
      require('../services/attention-schedule').BOUND_CAPABILITY,
      // notify:relay: GET /v1/attention/notify-relay/status, PUT /sender, POST / and /test, the one Telegram sender of linked devices (link tokens only).
      // A linked service without it keeps sending by itself and is never chosen as the sender.
      require('../services/attention-relay').CAPABILITY,
      // engine-name: PUT /v1/engine-name renames this Engine; `name` above is the current one.
      engineName.CAPABILITY,
      // task-order: GET|PUT /v1/task-order, the shared task order of linked services (link tokens only).
      'task-order',
      // settings:sync: GET|PUT /v1/settings-sync and POST /v1/settings-sync/pull, the settings linked services keep as one set (link tokens only).
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/settings-sync').CAPABILITY] : []),
      // settings:main: POST /v1/main-settings, the writes of core settings that another linked engine forwards to this one when it is the main engine
      // (services/main-engine.js); with the sync off this engine cannot be one.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/main-engine').CAPABILITY] : []),
      // personal:home: POST /v1/personal-home, the requests for the person's own data (mind maps now) that another linked engine sends to this one when it is
      // the main engine (services/personal-home.js); with the sync off this engine cannot be one.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/personal-home').CAPABILITY] : []),
      // bookmarks:chunks: GET /v1/browser-bookmarks and POST /v1/browser-bookmarks/exchange (routes/bookmark-sync.js), the bookmarks of T-Agent
      // Browser compared and exchanged in buckets; settings sync then leaves the group browser-bookmarks out between two such engines.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/bookmark-chunk-sync').CAPABILITY] : []),
      // learn:sync: GET|PUT /v1/learn-sync, POST /v1/learn-sync/pull and the home routes of a company computer (routes/learn-sync.js), the English
      // learning data linked services keep as one set (link tokens only). Off with SETTINGS_SYNC_ENABLED=false or LEARN_SYNC_ENABLED=false.
      ...(require('../services/learn-sync').syncEnabled() ? [require('../services/learn-sync').CAPABILITY] : []),
      // usage:sync: GET|PUT /v1/usage-sync, POST /v1/usage-sync/pull and GET /v1/usage-sync/summary (routes/ui-events-sync.js), the usage data linked
      // services keep as one set (link tokens only). Off with SETTINGS_SYNC_ENABLED=false or USAGE_SYNC_ENABLED=false.
      ...(require('../services/ui-events-sync').syncEnabled() ? [require('../services/ui-events-sync').CAPABILITY] : []),
      // usage:time: this engine records usage time and memories (services/usage-time.js; the page's Time and Memories tabs), and, with usage:sync,
      // GET|PUT /v1/usage-sync/time, POST /v1/usage-sync/time/pull and the company computer's reads (routes/usage-time-sync.js).
      require('../services/usage-time-sync').CAPABILITY,
      // clipboard:sync: GET /v1/clipboard/status, POST /pull, /blob and /poke, PUT /device (routes/clipboard-sync.js), the shared clipboard of linked services (link tokens only).
      ...(require('../services/clipboard-sync').syncEnabled() ? [require('../services/clipboard-sync').CAPABILITY] : []),
      // mindmaps:sync: GET|PUT /v1/mindmap-sync and POST /v1/mindmap-sync/pull (routes/mindmap-sync.js), the mind maps linked services keep a copy of
      // each (link tokens only). Off with SETTINGS_SYNC_ENABLED=false or MINDMAP_SYNC_ENABLED=false.
      ...(require('../services/mindmap-sync').syncEnabled() ? [require('../services/mindmap-sync').CAPABILITY] : []),
      // attention:main: the T-Attention tasks live on the main engine (services/attention-main.js): the engine takes part, so it goes through the main one when
      // another engine is marked, and serves the others when it is. Listed with the home of personal data.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/attention-main').CAPABILITY] : []),
      // attention:updates: the updates of agent sessions live on the main engine (services/attention-updates.js); without it each engine keeps its own.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/attention-updates').CAPABILITY] : []),
      // prototypes:home: the UI prototypes live on the main engine (services/prototype-home.js): the engine serves them to the others when it is the main one.
      // Listed with the home of personal data; without it an engine that is marked as main is treated as no main for prototypes.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/prototype-home').CAPABILITY] : []),
      // mail:home: the mail reader's accounts live on the main engine (services/mail-home.js): the engine serves them to the others when it is the main one.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/mail-home').CAPABILITY] : []),
      // news:home: the news feeds live on the main engine (services/news-home.js): the engine serves them to the others when it is the main one.
      ...(require('../services/settings-sync').syncEnabled() ? [require('../services/news-home').CAPABILITY] : []),
      // attention:copy: GET|PUT /v1/attention-copy and POST /v1/attention-copy/pull (routes/attention-copy.js), the read copies of every linked engine's
      // T-Attention items (link tokens only). A linked service without it is read live, as before. Off with SETTINGS_SYNC_ENABLED=false or ATTENTION_COPY_ENABLED=false.
      ...(require('../services/attention-copy').syncEnabled() ? [require('../services/attention-copy').CAPABILITY] : []),
      // learn:reports: the detail of wrong answers and the mistake reports travel with the learning data, and the home routes of the reports
      // (/v1/learn-sync/mistakes, /reports, /report, /analyze) answer; the weekly report is made by one of the engines that list it.
      ...(require('../services/learn-sync').syncEnabled() ? [require('../services/learn-sync').REPORTS_CAPABILITY] : []),
      // learn:pick: the estimated level and the picks of the translated sentences travel with the learning data, the home routes of the level
      // (/v1/learn-sync/level, /level-check) answer, and the backlog of sentences is picked by one of the engines that list it.
      ...(require('../services/learn-sync').syncEnabled() ? [require('../services/learn-sync').PICK_CAPABILITY] : []),
      // learn:coach: the English coach (/api/learn/coach, and /v1/learn-sync/coach* for a company computer's page; docs/design/learn-english-coach.md).
      // A page whose engine lacks it shows the old English chat.
      // learn:reading-help: POST /api/learn/reading-help, the words of a reply above the person's level (services/learn-pick.js). A page whose engine
      // lacks it offers no reading help.
      require('../services/learn-pick').READING_CAPABILITY,
      // learn:writing-check and learn:sentence-ask: English learning mode, POST /api/learn/writing-check(/find) and GET|POST /api/learn/sentence-ask
      // (services/learn-writing.js, services/learn-ask.js), and the sync of their tables. A page whose engine lacks them offers neither.
      require('../services/learn-writing').WRITING_CAPABILITY,
      require('../services/learn-writing').SENTENCE_ASK_CAPABILITY,
      // learn:writing-translation: a Chinese message is said in English, and its row is taken on sync.
      require('../services/learn-writing').TRANSLATION_CAPABILITY,
      require('../services/learn-coach').CAPABILITY,
      require('../services/learn-coach').SERIES_CAPABILITY,
      // learn:speech: a server voice of Learn (GET /api/learn/speech and /speech/status, and /v1/learn-sync/speech-status for a company computer's
      // page; docs/design/learn-english-voice.md). A page whose engine lacks it reads with the device's voices.
      require('../services/learn-speech').CAPABILITY,
      // learn:speech:bailian: that voice is Bailian's (/api/learn/speech/bailian-key, /v1/learn-sync/bailian-*; "Bailian voice" there). v2.169.0
      // listed learn:speech for a DeepSeek voice that was removed.
      require('../services/learn-speech').BAILIAN_CAPABILITY,
      // learn:listen: the listening radio of Learn (/api/learn/listen/*, and /v1/learn-sync/listen-* for a company computer's page;
      // docs/design/learn-english-listen.md).
      require('../services/learn-listen').CAPABILITY,
      // page-state:sync: GET|PUT /v1/page-state and POST /v1/page-state/pull (routes/page-state.js), the page state (recent sessions, remembered
      // choices) linked services keep as one set (link tokens only). Off with SETTINGS_SYNC_ENABLED=false.
      ...(require('../services/page-state').syncEnabled() ? [require('../services/page-state').CAPABILITY] : []),
      // updated-notice: GET /v1/updated-notice and POST /v1/updated-notice/ack (routes/updated-notice.js), this engine's "Updated to v…" notice, which a
      // linked service's page shows as one line and acknowledges (link tokens only).
      require('../services/updated-notice').CAPABILITY,
      // update:source: GET /v1/update-source/... (routes/update-source.js), updates for linked engines while this one is the main engine. Listed by a Git
      // install with the settings sync on only: an archive install has no commits to hand on.
      ...(require('../services/settings-sync').syncEnabled() && require('../services/update-serve').sharedUpdateServe().gitInstall() ? [require('../services/update-source').CAPABILITY] : []),
      // device:tier: `company_computer` above, and /v1/device-settings/device-tier.
      require('../services/device-tier').CAPABILITY,
      // settings:device: /v1/device-settings/<path>, the allowlisted per-device settings routes of the page, for a linked device's page (link tokens only).
      require('./device-settings').CAPABILITY,
      // sign-in:handover: GET /v1/sign-in-handover (link tokens only) and the hand-over a linked service's page brings to this one's login page
      // (services/sign-in-handover.js). A linked service without it never gets a hand-over.
      require('../services/sign-in-handover').CAPABILITY,
      // public-address:links: /v1/device-settings/public-address/settings, the web address of this engine behind a reverse proxy (services/public-address.js).
      require('../services/public-address').CAPABILITY,
      // environment:tools: /v1/device-settings/environment/tools, the tools agent sessions rely on, for Settings → Connection → Environment.
      require('../services/environment-check').TOOLS_CAPABILITY,
      // update:nudge: POST /v1/update/nudge, a linked engine on a newer version asks this one to check for updates now (link tokens only).
      // update:when-idle: POST /v1/update/when-idle, "Update all" of the Update dialog: update under this engine's own idle rule (services/version-skew.js).
      versionSkew.NUDGE_CAPABILITY, versionSkew.WHEN_IDLE_CAPABILITY,
      // agent-usage:read: GET /v1/agent-usage and POST /v1/agent-usage/refresh, this engine's Claude plan windows (services/agent-usage.js).
      // A page asks only engines that list it for the plan usage bars.
      require('../services/agent-usage').CAPABILITY,
      // access:log: this engine keeps an access log of its own (services/access-log.js; its page reads it on /api/access, nothing on /v1), and takes
      // the switch "Alert me about new devices" through the settings sync (group access-alerts).
      'access:log',
      // access:not-me: "Not me" on a sign-in alert (an item update) signs that device out here (services/access-log.js).
      require('../lib/attention-ask.mjs').NOT_ME_CAPABILITY,
      // auth:passkey: this engine's login page offers "Sign in with a passkey" beside the code, and its page lists, adds, renames and removes passkeys
      // at /auth/passkeys (services/passkeys.js, docs/design/passkey-login.md). Passkeys stay with each engine's own address: nothing on /v1.
      require('../services/passkeys').CAPABILITY,
      // attention:vscode-install: GET|POST /v1/attention/market/plugins/:name/vscode (engine:admin), a vscode plugin into this engine's VS Code.
      require('../services/vscode-extension-install').CAPABILITY,
      // browser:approvals: the activity snapshot carries `browser_requests`, and GET /v1/browser/approvals and POST /v1/browser/approvals/:id/answer exist
      // (services/browser-approvals.js). A page shows and answers the browser requests of an engine only when it lists this.
      require('../services/browser-approvals').CAPABILITY,
      // browser:remote: /v1/browser-remote, a linked computer's sessions using this computer's T-Browser when its switch is on, and the
      // questions and "Interrupt the session" on the way back (docs/design/browser-app-remote.md). Without it that computer says this one is older.
      require('../lib/browser-remote-rules').CAPABILITY,
      'engine:update', 'agent-config:manage',
    ],
  });
}

router.get('/info', requireEngineAuth(), infoHandler);
router.get('/capabilities', requireEngineAuth(), infoHandler);

// Rename this Engine from another machine, a host administration operation like the ones below (a service link's token has it too).
// `{ name }`: 1 to 60 characters, or empty / null for the default. Answer `{ name, default_name, custom }`.
router.put('/engine-name', requireEngineAuth('engine:admin'), (req, res) => {
  try { res.json(engineName.setEngineName(db, engineName.nameFromBody(req.body))); }
  catch (error) { errorResponse(res, error); }
});

// Engine self-update is a host administration operation and only allowed for owner (* / engine:admin) tokens.
router.get('/update/status', requireEngineAuth('engine:admin'), (req, res) => {
  res.json(updates.publicState());
});

router.post('/update/check', requireEngineAuth('engine:admin'), async (req, res) => {
  try { res.json(await updates.check({ force: true })); }
  catch (error) {
    res.status(502).json({ error: error.message || 'UPDATE_CHECK_FAILED', status: updates.publicState() });
  }
});

// A linked engine on a newer version asks this one to check for updates now (services/version-skew.js). Link tokens only. It only starts the check
// (at most one a minute); the person decides the rest (red dot, Update, Update all).
const receiveNudge = versionSkew.createNudgeReceiver({ check: () => updates.check({ force: true }) });
router.post('/update/nudge', requireEngineAuth(), (req, res) => {
  const link = getServiceLinks().linkForToken(req.engineAuth.tokenId);
  if (!link || link.revoked) return res.status(403).json({ error: 'LINKED_ONLY' });
  res.status(202).json(receiveNudge());
});

// "Update all" (the Update dialog): check, then update under this engine's own idle rule.
router.post('/update/when-idle', requireEngineAuth('engine:admin'), async (req, res) => {
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'UPDATE_CONFIRMATION_REQUIRED' });
  try { res.json(await updates.updateWhenIdle()); }
  catch (error) { res.status(error.statusCode || 409).json({ error: error.message, ...(error.reason ? { reason: error.reason } : {}) }); }
});

// "Restart now" of the Update dialog on a linked engine: only the restart for code already on disk, at once (the same permission as apply).
router.post('/update/restart', requireEngineAuth('engine:admin'), (req, res) => {
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'UPDATE_CONFIRMATION_REQUIRED' });
  try { updates.restartNow(); }
  catch (error) { return res.status(error.statusCode || 409).json({ error: error.message }); }
  res.status(202).json({ accepted: true, status: updates.publicState() });
});

router.post('/update/apply', requireEngineAuth('engine:admin'), (req, res) => {
  if (!req.body || req.body.confirm !== true) {
    return res.status(400).json({ error: 'UPDATE_CONFIRMATION_REQUIRED' });
  }
  updates.apply().catch(error => console.error('[engine-apply-update]', error.message));
  res.status(202).json({ accepted: true, status: updates.publicState() });
});

// Agent (Claude) default configuration: pushed from the Client's "Agent config" page, owner tokens only.
router.use('/agent-config', require('./agent-config').createEngineRouter({ guard: requireEngineAuth('engine:admin') }));
// The same for Shell notebooks (routes/notebooks.js); the task visibility guard above covers these paths and ends their event streams.
router.use('/tasks/:id/notebooks', require('./notebooks').createNotebookRouter({
  authenticate: requireEngineAuth('terminal:execute'),
  ownerOf: principal,
}));

// Claude chat sessions (routes/claude-chat.js), under the task paths too.
router.use('/tasks/:id/terminals/:tid/chat', require('./claude-chat').createClaudeChatRouter({
  authenticate: requireEngineAuth('terminal:execute'),
  ownerOf: principal,
}));

// The plan usage bars (docs/design/plan-usage.md): this engine's Claude plan windows, for any token that can read tasks.
router.use('/agent-usage', require('./agent-usage').createAgentUsageRouter({ authenticate: requireEngineAuth('tasks:read') }));

// Browser workflows (docs/design/browser-workflows.md): the run targets of this engine and "run this workflow in a session".
router.use('/browser/workflows', require('./browser-workflows').createWorkflowEngineRouter({ requireEngineAuth }));

router.get('/tasks', requireEngineAuth('tasks:read'), (req, res) => {
  try { res.json(visibleTo(req, tasks.listTasks(principal(req), req.query.status, { archived: req.query.archived === '1' }), task => task.id)); }
  catch (error) { errorResponse(res, error); }
});

router.use('/tasks/:id/files', requireEngineAuth(), createTaskFilesRouter({
  getTask: req => tasks.ownedTask(principal(req), req.params.id),
  canRead: req => hasScope(req.engineAuth.scopes, 'files:read'),
  canWrite: req => hasScope(req.engineAuth.scopes, 'files:write'),
}));

// A file at any path on this machine, read only and with the terminal user's identity (services/fs-read.js).
router.use('/fs', requireEngineAuth('files:read'), createFsReadRouter());

// Peer file access (routes/peer-fs.js): the terminal user's home folder without sensitive paths, read only, for the sessions of linked Engines.
// `tasks` in /v1/peer-fs/info are the non-archived tasks this token may see.
router.use('/peer-fs', requireEngineAuth('files:read'), createPeerFsEngineRouter({
  tasksFor: req => visibleTo(req, tasks.listTasks(principal(req)), task => task.id),
}));

// Running commands and copying files for the main engine (routes/engine-exec.js): the terminal user's login shell and files, behind the switch of this
// engine and the main-engine rule. server.js keeps the global body parsers off these paths: a command is JSON of its own limit, a file is streamed.
const engineExecRouters = createEngineExecEngineRouters();
router.use('/exec', requireEngineAuth('exec'), engineExecRouters.exec);
router.use('/files', requireEngineAuth('exec'), engineExecRouters.files);

// The objects of this service's own OSS bucket (routes/tcli.js), for `tcli oss` in a linked service's terminals: the same shapes as the local relay
// /api/tcli/oss. A host administration operation (a service link's token has it). server.js keeps the global body parsers off this path, so an
// upload is streamed; this service's own agent-access switch applies.
router.use('/oss/files', requireEngineAuth('engine:admin'), createOssFilesEngineRouter());

router.get('/task-groups', requireEngineAuth('tasks:read'), (req, res) => {
  try { res.json(withVisibleCounts(req, taskGroups.listGroups(db, principal(req)))); }
  catch (error) { errorResponse(res, error); }
});

router.post('/task-groups', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.status(201).json(taskGroups.createGroup(db, principal(req), req.body)); }
  catch (error) { errorResponse(res, error); }
});

router.put('/task-groups/:id', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.json(withVisibleCounts(req, [taskGroups.updateGroup(db, principal(req), req.params.id, req.body)])[0]); }
  catch (error) { errorResponse(res, error); }
});

router.delete('/task-groups/:id', requireEngineAuth('tasks:write'), (req, res) => {
  try { taskGroups.deleteGroup(db, principal(req), req.params.id); res.json({ success: true }); }
  catch (error) { errorResponse(res, error); }
});

// Declared before /tasks/:id so "reorder" and "validate-path" are not read as task ids.
router.put('/tasks/reorder', requireEngineAuth('tasks:write'), (req, res) => {
  try { tasks.reorderTasks(principal(req), req.body); res.json({ success: true }); }
  catch (error) { errorResponse(res, error); }
});

router.post('/tasks/validate-path', requireEngineAuth('tasks:read'), (req, res) => {
  const result = validateMdPath(req.body && req.body.md_path);
  if (result.status) return res.status(result.status).json({ error: result.error });
  res.json(result);
});

router.post('/tasks', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.status(201).json(tasks.createTask(principal(req), req.body)); }
  catch (error) { errorResponse(res, error); }
});

router.patch('/tasks/:id', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.json(tasks.updateTask(principal(req), req.params.id, req.body)); }
  catch (error) { errorResponse(res, error); }
});

router.put('/tasks/:id', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.json(tasks.updateTask(principal(req), req.params.id, req.body)); }
  catch (error) { errorResponse(res, error); }
});

// Rename the task's working folder, with its sessions (services/task-rename.js): `{ name, title? }`, capability tasks:rename-folder.
router.post('/tasks/:id/rename-folder', requireEngineAuth('tasks:write'), (req, res) => {
  try {
    const result = taskRename.renameTaskFolder({ db, owner: principal(req), taskId: req.params.id, body: req.body || {}, workRoot: tasks.DEFAULT_BASE });
    res.json({ ...result, task: tasks.publicTask(result.task) });
  } catch (error) { res.status(error.statusCode || 500).json(taskRename.errorBody(error)); }
});

router.post('/tasks/:id/archive', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.json(tasks.archiveTask(principal(req), req.params.id)); }
  catch (error) { errorResponse(res, error); }
});

router.post('/tasks/:id/restore', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.json(tasks.restoreTask(principal(req), req.params.id)); }
  catch (error) { errorResponse(res, error); }
});

router.delete('/tasks/:id', requireEngineAuth('tasks:write'), (req, res) => {
  try { res.json(tasks.deleteTask(principal(req), req.params.id, { deleteDirectory: req.query.delete_directory === '1' })); }
  catch (error) { errorResponse(res, error); }
});

router.get('/tasks/:id/documents/:kind', requireEngineAuth('documents:read'), (req, res) => {
  try { res.type('text/plain').send(tasks.readDocument(principal(req), req.params.id, req.params.kind)); }
  catch (error) { errorResponse(res, error); }
});

// Singular "document" path kept for compatibility with existing clients.
router.get('/tasks/:id/document/:kind', requireEngineAuth('documents:read'), (req, res) => {
  try { res.type('text/plain').send(tasks.readDocument(principal(req), req.params.id, req.params.kind)); }
  catch (error) { errorResponse(res, error); }
});

router.put('/tasks/:id/documents/:kind', requireEngineAuth('documents:write'), (req, res) => {
  try { tasks.writeDocument(principal(req), req.params.id, req.params.kind, req.body.content); res.json({ success: true }); }
  catch (error) { errorResponse(res, error); }
});

router.put('/tasks/:id/document/:kind', requireEngineAuth('documents:write'), (req, res) => {
  try { tasks.writeDocument(principal(req), req.params.id, req.params.kind, req.body.content); res.json({ success: true }); }
  catch (error) { errorResponse(res, error); }
});

router.post('/tasks/:id/document/:kind', requireEngineAuth('documents:write'), (req, res) => {
  try { tasks.createDocument(principal(req), req.params.id, req.params.kind); res.status(201).json({ success: true }); }
  catch (error) { errorResponse(res, error); }
});

router.get('/tasks/:id/document/:kind/watch', requireEngineAuth('documents:read'), (req, res) => {
  const row = tasks.ownedTask(principal(req), req.params.id);
  const file = row && documents.documentPath(documents.resolveTask(row), req.params.kind);
  if (!file) return res.status(404).end();
  serveFileWatch(req, res, file);
});

router.get('/tasks/:id/file', requireEngineAuth('documents:read'), (req, res) => {
  const row = tasks.ownedTask(principal(req), req.params.id);
  if (!row) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  const result = resolveAsset(documents.resolveTask(row), req.query.path);
  if (result.error) return res.status(result.status).json({ error: result.error });
  // Never let a task file run script in the Engine's or Client's origin.
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(result.file);
});

// The web links of a task (routes/task-links.js, capability tasks:links); the visibility guard above covers these paths.
addLinkRoutes(router, {
  base: '/tasks/:id', ownedTask: req => tasks.ownedTask(principal(req), req.params.id),
  read: [requireEngineAuth('tasks:read')], write: [requireEngineAuth('tasks:write')],
});

router.get('/tasks/:id/todos', requireEngineAuth('todos:read'), (req, res) => {
  try { res.json(tasks.listTodos(principal(req), req.params.id)); }
  catch (error) { errorResponse(res, error); }
});

router.post('/tasks/:id/todos', requireEngineAuth('todos:write'), (req, res) => {
  try { res.status(201).json(tasks.createTodo(principal(req), req.params.id, req.body)); }
  catch (error) { errorResponse(res, error); }
});

router.patch('/tasks/:id/todos/:todoId', requireEngineAuth('todos:write'), (req, res) => {
  try { res.json(tasks.updateTodo(principal(req), req.params.id, req.params.todoId, req.body)); }
  catch (error) { errorResponse(res, error); }
});

router.put('/tasks/:id/todos/:todoId', requireEngineAuth('todos:write'), (req, res) => {
  try { res.json(tasks.updateTodo(principal(req), req.params.id, req.params.todoId, req.body)); }
  catch (error) { errorResponse(res, error); }
});

router.delete('/tasks/:id/todos/:todoId', requireEngineAuth('todos:write'), (req, res) => {
  try { tasks.deleteTodo(principal(req), req.params.id, req.params.todoId); res.json({ success: true }); }
  catch (error) { errorResponse(res, error); }
});

router.get('/tasks/:id/terminals', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  res.status(200).json(terminal.listTerminals(task.id));
});

router.post('/tasks/:id/terminals', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.status(201).json(terminal.createTerminal(task.id, req.body)); }
  catch (error) { errorResponse(res, error); }
});

// The shared order of the task's terminals (capability terminals:order): `{ order: [terminal id, ...] }` -> `{ order }`.
router.put('/tasks/:id/terminals/order', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.setTerminalOrder(task.id, req.body && req.body.order)); }
  catch (error) { errorResponse(res, error); }
});

router.get('/tasks/:id/agent-sessions', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.listAgentSessions(task, req.query.agent)); }
  catch (error) { errorResponse(res, error); }
});

router.patch('/tasks/:id/terminals/:terminalId', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.patchTerminal(task.id, req.params.terminalId, req.body)); }
  catch (error) { errorResponse(res, error); }
});

// The backend of a running Claude session (capability terminal:backend-switch): the options, and the switch. The answer is { error, message?,
// reason?, state? }; the message of a refusal comes from `detail`, as for a missing key at create.
const backendError = (res, error) => {
  res.status(error.statusCode || 400).json(require('../lib/backend-switch').errorBody(error));
};

router.get('/tasks/:id/terminals/:terminalId/backends', requireEngineAuth('terminal:execute'), async (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  res.set('Cache-Control', 'no-store');
  try { res.json(await terminal.terminalBackends(task.id, req.params.terminalId)); }
  catch (error) { backendError(res, error); }
});

router.post('/tasks/:id/terminals/:terminalId/backend', requireEngineAuth('terminal:execute'), async (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(await terminal.switchBackend(task.id, req.params.terminalId, req.body)); }
  catch (error) { backendError(res, error); }
});

router.get('/tasks/:id/terminals/:terminalId/start-command', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  res.set('Cache-Control', 'no-store');
  try { res.json(terminal.terminalStartCommand(task.id, req.params.terminalId)); }
  catch (error) { errorResponse(res, error); }
});

router.get('/tasks/:id/terminals/:terminalId/cwd', requireEngineAuth('terminal:execute'), async (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(await terminal.terminalCwd(task, req.params.terminalId)); }
  catch (error) { errorResponse(res, error); }
});

// The sessions of this engine for `tcli session` on a linked engine ("tcli session" in docs/design/tcli.md; services/session-directory.js): the tasks of the token's
// principal that the link may see, their terminals with agent, state and last activity; `all=1` adds archived tasks and deleted agent terminals, `task=<id>` one task.
router.get('/tcli/sessions', requireEngineAuth('terminal:execute'), require('../services/session-directory').engineSessionsHandler({
  directory: () => require('../services/session-directory').getSessionDirectory(), owner: principal, visible: (req, rows) => visibleTo(req, rows, row => row.id),
}));

router.get('/terminal-activity', requireEngineAuth('terminal:execute'), (req, res) => {
  // `?kinds=1`: { activity, waiting_kind } ("Two waiting kinds" in docs/design/terminals.md); without it the bare activity, as older Clients read it.
  const ids = visibleTo(req, taskArchive.activeTaskIds(db, principal(req)));
  res.json(req.query.kinds === '1' ? { activity: terminal.activitySnapshot(ids), waiting_kind: terminal.waitingKindSnapshot(ids), ...terminal.activityExtra(ids) } : terminal.activitySnapshot(ids));
});

router.get('/terminal-activity/stream', requireEngineAuth('terminal:execute'), (req, res) => {
  const owner = principal(req);
  const linkId = linkIdOf(req);
  // The task list is read again for every message, so each connection follows its own link. The stream covers all tasks, so it ends when the link loses any of them;
  // the reader reconnects and gets a picture without that task.
  if (linkId) res.on('close', taskVisibility.track(linkId, null, () => res.end()));
  terminal.serveActivityStream(req, res, () => taskVisibility.visible(linkId, taskArchive.activeTaskIds(db, owner)));
});

router.get('/terminal-subagents', requireEngineAuth('terminal:execute'), (req, res) => {
  res.json(terminal.subagentSnapshot(visibleTo(req, taskArchive.activeTaskIds(db, principal(req)))));
});
// A base line of Release 2 (browser requests).
require('./browser-approvals').mountEngineRoutes(router, { requireEngineAuth, visibleTo, activeTaskIds: req => taskArchive.activeTaskIds(db, principal(req)) });

// The sessions the last restart interrupted, for a linked engine's page: only those of the tasks it may see.
const restartReport = require('./restart-continue').reportHandlers(() => terminal);
router.get('/restart-report', requireEngineAuth('terminal:execute'), (req, res) => {
  req.restartTaskIds = visibleTo(req, taskArchive.activeTaskIds(db, principal(req)));
  restartReport.detail(req, res);
});
router.post('/restart-report/continue', requireEngineAuth('terminal:execute'), express.json({ limit: '4kb' }), (req, res) => {
  const ids = visibleTo(req, taskArchive.activeTaskIds(db, principal(req))).map(String);
  if (!ids.includes(String(req.body && req.body.task_id))) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  restartReport.resume(req, res);
});

router.post('/tasks/:id/terminal/ack', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.acknowledgeActivity(task.id, req.body && req.body.terminal_id)); }
  catch (error) { errorResponse(res, error); }
});

router.post('/terminal-sessions', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.body.task_id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  if (task.archived_at) return res.status(409).json({ error: 'TASK_ARCHIVED' });
  if (require('../services/task-move').isMoving(task.id)) return res.status(409).json({ error: 'TASK_MOVING' });
  let terminalId;
  try { terminalId = terminal.assertTerminal(task.id, req.body.terminal_id); }
  catch (error) { return errorResponse(res, error); }
  const created = createTerminalTicket({ principalId: principal(req), taskId: task.id, terminalId, linkId: linkIdOf(req) });
  res.status(201).json({
    session_id: String(task.id),
    ...created,
    websocket_path: `/v1/terminal-sessions/${task.id}/stream?ticket=${encodeURIComponent(created.ticket)}`,
  });
});

router.post('/terminal-sessions/:id/control', requireEngineAuth('terminal:execute'), (req, res) => {
  const task = tasks.ownedTask(principal(req), req.params.id);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.controlSession(task.id, req.body && req.body.action, req.body && req.body.terminal_id)); }
  catch (error) { errorResponse(res, error); }
});

router.get('/tokens', requireEngineAuth('engine:admin'), (req, res) => {
  const rows = db.prepare(`SELECT id, name, token_prefix, role, scopes, last_used_at, created_at
    FROM engine_access_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC`).all();
  res.json(getServiceLinks().markTokens(rows));
});

router.post('/tokens', requireEngineAuth('engine:admin'), (req, res) => {
  const created = createAccessToken(db, {
    name: req.body.name,
    principalId: config.engineOwnerId,
  });
  res.status(201).json(created);
});

router.delete('/tokens/:id', requireEngineAuth('engine:admin'), async (req, res) => {
  if (Number(req.params.id) === Number(req.engineAuth.tokenId)) {
    return res.status(400).json({ error: 'CANNOT_REVOKE_CURRENT_TOKEN' });
  }
  // A token issued for a service link ends the whole link, not only the token.
  const link = getServiceLinks().linkForToken(req.params.id);
  if (link) {
    try { await getServiceLinks().unlink(link.id); }
    catch (error) { return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'LINK_UNLINK_FAILED' }); }
    return res.json({ success: true });
  }
  const result = db.prepare(`UPDATE engine_access_tokens SET revoked_at = CURRENT_TIMESTAMP
    WHERE id = ? AND revoked_at IS NULL`).run(req.params.id);
  if (!result.changes) return res.status(404).json({ error: 'TOKEN_NOT_FOUND' });
  res.json({ success: true });
});

// What this engine's /v1/info says about itself (identity, version, capabilities), for services/version-skew.js.
router.localInfo = () => {
  let body = null;
  infoHandler({ engineAuth: { role: 'owner' } }, { json: value => { body = value; } });
  return body;
};

module.exports = router;
