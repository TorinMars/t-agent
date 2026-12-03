const express = require('express');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const { randomUUID } = require('crypto');
const db = require('../db');
const requireAuth = require('../middleware/auth');
const { serveFileWatch } = require('../lib/file-watch-sse');
const { resolveAsset, validateMdPath } = require('../services/task-assets');
const terminal = require('./terminal');
const documents = require('../services/task-documents');
const { createTaskFilesRouter } = require('./task-files');
const { startWithoutDefaultTerminal } = require('../lib/task-default-terminal');
const taskArchive = require('../services/task-archive');
const { getTaskVisibility } = require('../services/task-visibility');
const taskRename = require('../services/task-rename');
const taskMove = require('../services/task-move');

const router = express.Router();

router.use(requireAuth);

const ownerFilter = (req) => req.session.user.login;

router.use('/:id/files', createTaskFilesRouter({
  getTask: req => db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req)),
}));

router.get('/', (req, res) => {
  const tasks = taskArchive.listTasks(db, ownerFilter(req), { status: req.query.status, archived: req.query.archived === '1' });
  res.json(tasks.map(documents.resolveTask));
});

// Workspace tools: import unmanaged directories, clean up unused code directories.
const workspaceTools = require('../services/workspace-tools');
const toolWorkDir = req => req.session.user.work_dir || DEFAULT_BASE;
const toolError = (res, error) => res.status(error.statusCode || 500).json({ error: error.message, ...(error.reason ? { reason: error.reason } : {}), ...(error.path ? { path: error.path } : {}) });

router.get('/workspace/unmanaged', (req, res) => {
  try { res.json(workspaceTools.listUnmanaged(db, ownerFilter(req), toolWorkDir(req))); }
  catch (error) { toolError(res, error); }
});

router.post('/workspace/import', (req, res) => {
  try { res.status(201).json(workspaceTools.importDirs(db, ownerFilter(req), toolWorkDir(req), req.body && req.body.paths)); }
  catch (error) { toolError(res, error); }
});

router.get('/workspace/cleanup', async (req, res) => {
  try { res.json(await workspaceTools.cleanupOverview(db, ownerFilter(req), toolWorkDir(req))); }
  catch (error) { toolError(res, error); }
});

router.post('/workspace/cleanup', async (req, res) => {
  if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'CONFIRM_REQUIRED' });
  try { res.json(await workspaceTools.cleanupRepos(db, ownerFilter(req), toolWorkDir(req), req.body.repos, id => terminal.closeTaskTerminals(id))); }
  catch (error) { toolError(res, error); }
});

router.post('/workspace/restore', async (req, res) => {
  try { res.json(await workspaceTools.restoreRepo(db, ownerFilter(req), req.body && req.body.id)); }
  catch (error) { toolError(res, error); }
});

// Turn a task title into a valid directory/file name
function titleToSlug(title) {
  return title
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff\-_\.]/g, '')
    .replace(/^-+|-+$/g, '') || 'task';
}

// Automatically create a directory and md file for a task (only called when md_path is not specified)
// Prefer the user's own work_dir, then the TASKS_BASE_DIR environment variable, and finally fall back to ~/tasks
const os = require('os');
const DEFAULT_BASE = process.env.TASKS_BASE_DIR || path.join(os.homedir(), 'tasks');

router.post('/', (req, res) => {
  const uid = ownerFilter(req);
  let { title, md_path, work_dir, status, priority, due_date, sort_order } = req.body;
  let overrides;
  try { overrides = documents.pathOverrides(req.body); }
  catch (error) { return res.status(400).json({ error: error.message }); }

  if (md_path) {
    if (!md_path.startsWith('/') && !(/^[A-Za-z]:\\/.test(md_path))) {
      return res.status(400).json({ error: 'md_path must be an absolute path' });
    }
    if (!md_path.endsWith('.md')) {
      return res.status(400).json({ error: 'md_path must end with .md' });
    }
    if (!title) title = path.basename(md_path, '.md');
    if (!work_dir) work_dir = path.dirname(md_path);
  }

  if (!title) return res.status(400).json({ error: 'title is required' });

  if (work_dir && !path.isAbsolute(work_dir)) return res.status(400).json({ error: 'work_dir must be an absolute path' });
  if (!work_dir) work_dir = path.join(req.session.user.work_dir || DEFAULT_BASE, titleToSlug(title));
  if (!md_path) md_path = path.join(work_dir, 'DESIGN.md');
  md_path = documents.documentPath({ work_dir, md_path }, 'technical');
  try {
    documents.ensureDocuments({ title, work_dir, md_path, ...overrides });
  } catch (err) {
    return res.status(500).json({ error: `Failed to create task documents: ${err.message}` });
  }

  const taskId = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO tasks (title, status, priority, due_date, md_path, work_dir, sort_order, user_id, technical_path, readme_path, agent_path)
      VALUES (@title, @status, @priority, @due_date, @md_path, @work_dir, @sort_order, @user_id, @technical_path, @readme_path, @agent_path)
    `).run({ ...overrides, title, status: status || 'todo', priority: priority || 'normal', due_date: due_date || null, md_path: md_path || null, work_dir: work_dir || null, sort_order: sort_order || 0, user_id: uid });
    startWithoutDefaultTerminal(db, info.lastInsertRowid);
    return info.lastInsertRowid;
  })();

  require('../lib/usage-events').emitUsageEvent('task-created', { task_id: Number(taskId), title }); // a memory (services/usage-memory-hooks.js)
  res.status(201).json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId));
});

router.put('/reorder', (req, res) => {
  const uid = ownerFilter(req);
  const items = req.body; // [{ id, sort_order }]
  if (!Array.isArray(items)) return res.status(400).json({ error: 'body must be array' });
  const stmt = db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ? AND user_id = ? AND archived_at IS NULL');
  const update = db.transaction(() => items.forEach(({ id, sort_order }) => stmt.run(sort_order, id, uid)));
  update();
  res.json({ success: true });
});

router.put('/:id', (req, res) => {
  const uid = ownerFilter(req);
  const { id } = req.params;
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(id, uid);
  if (!task) return res.status(404).json({ error: 'Task not found' });

  let { title, status, priority, due_date, md_path, work_dir, sort_order } = req.body;
  // The same rule as creating a task: a title that is given must have text; it is saved without the spaces around it.
  if (title !== undefined) {
    title = typeof title === 'string' ? title.trim() : '';
    if (!title) return res.status(400).json({ error: 'title is required' });
  }
  let overrides;
  try { overrides = documents.pathOverrides(req.body, task); }
  catch (error) { return res.status(400).json({ error: error.message }); }

  if (md_path !== undefined && md_path !== null) {
    if (!md_path.startsWith('/') && !(/^[A-Za-z]:\\/.test(md_path))) {
      return res.status(400).json({ error: 'md_path must be an absolute path' });
    }
    if (!md_path.endsWith('.md')) return res.status(400).json({ error: 'md_path must end with .md' });
    // md_path was updated without work_dir: derive it automatically
    if (work_dir === undefined) work_dir = path.dirname(md_path);
  }

  if (work_dir && !path.isAbsolute(work_dir)) return res.status(400).json({ error: 'work_dir must be an absolute path' });
  if (work_dir !== undefined || md_path !== undefined || ['technical_path', 'readme_path', 'agent_path'].some(key => req.body[key] !== undefined)) {
    const root = work_dir || task.work_dir || (md_path && path.dirname(md_path));
    md_path = documents.updatedTechnicalPath(task, root, md_path === undefined ? task.md_path : md_path);
    work_dir = root;
    try { documents.ensureDocuments({ title: title || task.title, work_dir, md_path, ...overrides }); }
    catch (err) { return res.status(500).json({ error: `Failed to create task documents: ${err.message}` }); }
  }

  db.prepare(`
    UPDATE tasks SET
      technical_path = @technical_path, readme_path = @readme_path, agent_path = @agent_path,
      title      = COALESCE(@title, title),
      status     = COALESCE(@status, status),
      priority   = COALESCE(@priority, priority),
      due_date   = CASE WHEN @due_date_set = 1 THEN @due_date ELSE due_date END,
      md_path    = CASE WHEN @md_path_set = 1 THEN @md_path ELSE md_path END,
      work_dir   = CASE WHEN @work_dir_set = 1 THEN @work_dir ELSE work_dir END,
      sort_order = COALESCE(@sort_order, sort_order),
      updated_at = CURRENT_TIMESTAMP
    WHERE id = @id AND user_id = @user_id
  `).run({
    ...overrides, id, user_id: uid,
    title: title !== undefined ? title : null,
    status: status !== undefined ? status : null,
    priority: priority !== undefined ? priority : null,
    due_date: due_date !== undefined ? due_date : null,
    due_date_set: due_date !== undefined ? 1 : 0,
    md_path: md_path !== undefined ? md_path : null,
    md_path_set: md_path !== undefined ? 1 : 0,
    work_dir: work_dir !== undefined ? work_dir : null,
    work_dir_set: work_dir !== undefined ? 1 : 0,
    sort_order: sort_order !== undefined ? sort_order : null,
  });

  res.json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
});

// Rename the task's working folder (and its title, when `title` is given): `{ name, title? }`. See services/task-rename.js and "Task rename" in docs/design/architecture-data.md.
router.post('/:id/rename-folder', (req, res) => {
  try {
    const result = taskRename.renameTaskFolder({ db, owner: ownerFilter(req), taskId: req.params.id, body: req.body || {}, workRoot: toolWorkDir(req) });
    res.json({ ...result, task: documents.resolveTask(result.task) });
  } catch (error) { res.status(error.statusCode || 500).json(taskRename.errorBody(error)); }
});

// `?kinds=1`: { activity, waiting_kind } ("Two waiting kinds" in docs/design/terminals.md); without it the bare activity, as older pages read it.
router.get('/terminal-activity', (req, res) => {
  const ids = taskArchive.activeTaskIds(db, ownerFilter(req));
  res.json(req.query.kinds === '1' ? { activity: terminal.activitySnapshot(ids), waiting_kind: terminal.waitingKindSnapshot(ids), ...terminal.activityExtra(ids) } : terminal.activitySnapshot(ids));
});

// The same activity and sub-agent snapshot pushed as server-sent events (`event: activity`), on connect and on every change.
// `?state=1` (the top page's stream of this machine, public/js/h5.js): the shared page state rides on it too, `event: page-state` with the answer of
// GET /api/page-state after every change of it, from any device or linked engine ("The page push" in docs/design/shared-page-state.md).
router.get('/terminal-activity/stream', (req, res) => {
  const owner = ownerFilter(req);
  const attach = req.query.state === '1'
    ? send => require('../services/page-state').getPageState().follow(owner, text => send('page-state', text))
    : null;
  terminal.serveActivityStream(req, res, () => taskArchive.activeTaskIds(db, owner), { attach });
});

// Running sub-agents of the live Claude terminals (the phone's "next running or pending session" button counts them as running).
router.get('/terminal-subagents', (req, res) => {
  res.json(terminal.subagentSnapshot(taskArchive.activeTaskIds(db, ownerFilter(req))));
});

router.post('/:id/terminal/ack', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try {
    res.json(terminal.acknowledgeActivity(task.id, req.body && req.body.terminal_id));
  } catch (error) {
    res.status(error.statusCode || 400).json({ error: error.message || 'TERMINAL_ACK_FAILED' });
  }
});

router.get('/:id/terminals', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  res.status(200).json(terminal.listTerminals(task.id));
});

router.post('/:id/terminals', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.status(201).json(terminal.createTerminal(task.id, req.body)); }
  catch (error) { res.status(error.statusCode || 400).json({ error: error.message || 'TERMINAL_CREATE_FAILED', ...(error.reason ? { reason: error.reason } : {}), ...(error.detail ? { message: error.detail } : {}) }); }
});

// The order of the task's terminals, shared by every device: `{ order: [terminal id, ...] }` -> `{ order }` (routes/terminal.js setTerminalOrder).
router.put('/:id/terminals/order', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.setTerminalOrder(task.id, req.body && req.body.order)); }
  catch (error) { res.status(error.statusCode || 400).json({ error: error.message || 'TERMINAL_ORDER_FAILED' }); }
});

router.get('/:id/agent-sessions', (req, res) => {
  const task = db.prepare('SELECT id, work_dir, md_path FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.listAgentSessions(task, req.query.agent)); }
  catch (error) { res.status(error.statusCode || 400).json({ error: error.message || 'AGENT_SESSIONS_FAILED' }); }
});

router.patch('/:id/terminals/:terminalId', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(terminal.patchTerminal(task.id, req.params.terminalId, req.body)); }
  catch (error) { res.status(error.statusCode || 400).json({ error: error.message || 'TERMINAL_RENAME_FAILED' }); }
});

// The backend of an agent session ("Switch" in docs/design/agent-backends.md): what it can switch to, and the switch itself (the same conversation
// continues on Official, DeepSeek or GLM). Errors answer { error, message?, reason?, state? }.
const { errorBody: backendErrorBody } = require('../lib/backend-switch');
router.get('/:id/terminals/:terminalId/backends', async (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  res.set('Cache-Control', 'no-store');
  try { res.json(await terminal.terminalBackends(task.id, req.params.terminalId)); }
  catch (error) { res.status(error.statusCode || 400).json(backendErrorBody(error)); }
});

router.post('/:id/terminals/:terminalId/backend', async (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(await terminal.switchBackend(task.id, req.params.terminalId, req.body)); }
  catch (error) { res.status(error.statusCode || 500).json(backendErrorBody(error)); }
});

router.get('/:id/terminals/:terminalId/start-command', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  res.set('Cache-Control', 'no-store');
  try { res.json(terminal.terminalStartCommand(task.id, req.params.terminalId)); }
  catch (error) { res.status(error.statusCode || 400).json({ error: error.statusCode ? error.message : 'TERMINAL_START_COMMAND_READ_FAILED' }); }
});

// The live current directory of a terminal's shell, for terminal file links (read-only, see terminal.terminalCwd).
router.get('/:id/terminals/:terminalId/cwd', async (req, res) => {
  const task = db.prepare('SELECT id, work_dir, md_path FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try { res.json(await terminal.terminalCwd(task, req.params.terminalId)); }
  catch (error) { res.status(error.statusCode || 400).json({ error: error.message || 'TERMINAL_CWD_FAILED' }); }
});

// VS Code in the browser on this engine ("Launch" in docs/design/vscode-web-proxy.md): start, status and the one-time licence confirmation go to the
// engine's VS Code manager in-process (services/vscode-local-transport.js); a ready answer gets `open_url` with a single-use launch ticket.
for (const [method, suffix, call] of [['post', '', 'start'], ['get', '', 'status'], ['post', '/accept-license', 'acceptLicense']]) {
  router[method](`/:id/terminals/:terminalId/vscode${suffix}`, async (req, res) => {
    const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
    if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
    const proxy = require('../services/vscode-proxy').getVscodeProxy();
    const origin = proxy.publicOrigin(req);
    if (!origin) return res.status(400).json({ error: 'VSCODE_HOST_INVALID' });
    res.set('Cache-Control', 'no-store');
    try {
      const answer = await require('../services/vscode-local-transport')[call]({ taskId: task.id, terminalId: req.params.terminalId, host: origin.host, proto: origin.proto, owner: ownerFilter(req) });
      res.json(call === 'acceptLicense' ? answer : proxy.launchAnswer(answer, { sessionId: req.sessionID, owner: ownerFilter(req), target: { kind: 'local' } }));
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: /^[A-Z0-9_]{1,64}$/.test(error.message || '') ? error.message : 'VSCODE_START_FAILED' });
    }
  });
}

router.post('/:id/terminal/control', (req, res) => {
  const uid = ownerFilter(req);
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
  try {
    res.json(terminal.controlSession(task.id, req.body && req.body.action, req.body && req.body.terminal_id));
  } catch (error) {
    res.status(error.statusCode || 400).json({ error: error.message || 'TERMINAL_CONTROL_FAILED' });
  }
});

// Archive and restore (services/task-archive.js). Registered after /workspace/restore, whose first segment would otherwise read as a task id.
for (const [action, run] of [['archive', taskArchive.archiveTask], ['restore', taskArchive.restoreTask]]) {
  router.post(`/:id/${action}`, (req, res) => {
    try { res.json(documents.resolveTask(run(db, ownerFilter(req), req.params.id))); }
    catch (error) { res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'TASK_ARCHIVE_FAILED' }); }
  });
}

// Move to another machine (services/task-move.js, routes/task-move.js): preview, start, progress, cancel.
require('./task-move').addPageRoutes(router, { service: taskMove.getTaskMove, owner: ownerFilter });

router.delete('/:id', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task) return res.status(404).json({ error: 'Task not found' });
  if (taskMove.isMoving(task.id)) return res.status(409).json({ error: 'TASK_MOVING' });
  const deleteDirectory = req.query.delete_directory === '1';
  if (deleteDirectory) {
    const reason = workspaceTools.taskDirectoryGuard(db, uid, task, toolWorkDir(req));
    if (reason) return res.status(409).json({ error: 'DIRECTORY_NOT_SAFE_TO_DELETE', reason });
  }
  terminal.closeTaskTerminals(task.id);
  require('../services/agent-chat').getAgentChat().stopTask(task.id);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(req.params.id);
  getTaskVisibility().forgetTask(task.id);
  terminal.forgetTerminalOrder(task.id);
  if (!deleteDirectory) return res.json({ success: true });
  try { res.json({ success: true, directory_deleted: workspaceTools.removeTaskDirectory(task) }); }
  catch (error) { res.json({ success: true, directory_deleted: false, directory_error: error.message }); }
});

// Which linked services may see this task. Behind the browser session and same-origin gates of /api, so a linked service cannot reach it: it is not under /v1, and
// the tunnel carries only /v1. See "Per-task visibility" in docs/design/service-links.md. Two segments, so "/:id" handlers cannot take it.
function taskVisibilityRoute(change) {
  return (req, res) => {
    const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, ownerFilter(req));
    if (!task) return res.status(404).json({ error: 'TASK_NOT_FOUND' });
    const visibility = getTaskVisibility();
    try {
      if (change) change(visibility, task, req);
      res.json({ devices: visibility.devices(ownerFilter(req), task.id) });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'TASK_VISIBILITY_FAILED' });
    }
  };
}
router.get('/:id/visibility', taskVisibilityRoute());
router.put('/:id/visibility', taskVisibilityRoute((visibility, task, req) => visibility.setDenied(ownerFilter(req), task.id, (req.body || {}).denied)));

router.get('/:id/md', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task) return res.status(404).json({ error: 'Task not found' });
  task.md_path = getTaskDocumentPath(task, 'technical');
  if (!task.md_path || !task.md_path.endsWith('.md')) return res.status(404).json({ error: 'No md_path' });
  try {
    documents.ensureDocument(task, 'technical');
    res.type('text/plain').send(fs.readFileSync(task.md_path, 'utf8'));
  } catch (err) {
    res.status(err.code === 'ENOENT' ? 404 : 500).json({ error: 'Failed to read file' });
  }
});

const getTaskDocumentPath = documents.documentPath;

router.get('/:id/document/:kind', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const filePath = getTaskDocumentPath(task, req.params.kind);
  if (!filePath) return res.status(404).json({ error: 'Document path is not configured' });
  try {
    documents.ensureDocument(task, req.params.kind);
    res.type('text/plain').send(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    res.status(err.code === 'ENOENT' ? 404 : 500).json({ error: err.code === 'ENOENT' ? 'Document not found' : 'Failed to read document' });
  }
});

router.put('/:id/document/:kind', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task) return res.status(404).json({ error: 'Task not found' });
  if (!['technical', 'readme', 'agent'].includes(req.params.kind)) {
    return res.status(400).json({ error: 'Invalid document kind' });
  }
  const filePath = getTaskDocumentPath(task, req.params.kind);
  if (!filePath) return res.status(400).json({ error: 'Document path is not configured' });
  const content = req.body.content;
  if (typeof content !== 'string') return res.status(400).json({ error: 'content must be a string' });
  if (Buffer.byteLength(content, 'utf8') > 5 * 1024 * 1024) {
    return res.status(413).json({ error: 'Document is too large (maximum 5MB)' });
  }
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save document' });
  }
});

router.post('/:id/document/:kind', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task) return res.status(404).json({ error: 'Task not found' });
  if (!['readme', 'agent'].includes(req.params.kind)) {
    return res.status(400).json({ error: 'Only README.md and AGENTS.md can be created here' });
  }
  const filePath = getTaskDocumentPath(task, req.params.kind);
  if (!filePath) return res.status(400).json({ error: 'Task work directory is not configured' });
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    documents.ensureDocument(task, req.params.kind);
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create document' });
  }
});

router.get('/:id/todos', (req, res) => {
  const uid = ownerFilter(req);
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const todos = db.prepare(`
    SELECT * FROM task_todos WHERE task_id = ?
    ORDER BY completed ASC, sort_order ASC, created_at ASC
  `).all(task.id);
  res.json(todos.map(todo => ({ ...todo, completed: Boolean(todo.completed) })));
});

router.post('/:id/todos', (req, res) => {
  const uid = ownerFilter(req);
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const content = typeof req.body.content === 'string' ? req.body.content.trim() : '';
  if (!content) return res.status(400).json({ error: 'content is required' });
  const nextOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS value FROM task_todos WHERE task_id = ?').get(task.id).value;
  const info = db.prepare('INSERT INTO task_todos (task_id, content, sort_order) VALUES (?, ?, ?)').run(task.id, content, nextOrder);
  const todo = db.prepare('SELECT * FROM task_todos WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ ...todo, completed: Boolean(todo.completed) });
});

router.put('/:id/todos/:todoId', (req, res) => {
  const uid = ownerFilter(req);
  const todo = db.prepare(`
    SELECT td.* FROM task_todos td
    JOIN tasks t ON t.id = td.task_id
    WHERE td.id = ? AND td.task_id = ? AND t.user_id = ?
  `).get(req.params.todoId, req.params.id, uid);
  if (!todo) return res.status(404).json({ error: 'Todo not found' });
  const contentSet = req.body.content !== undefined;
  const content = contentSet && typeof req.body.content === 'string' ? req.body.content.trim() : null;
  if (contentSet && !content) return res.status(400).json({ error: 'content is required' });
  const completedSet = req.body.completed !== undefined;
  db.prepare(`
    UPDATE task_todos SET
      content = CASE WHEN @content_set = 1 THEN @content ELSE content END,
      completed = CASE WHEN @completed_set = 1 THEN @completed ELSE completed END,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = @id
  `).run({
    id: todo.id,
    content_set: contentSet ? 1 : 0,
    content,
    completed_set: completedSet ? 1 : 0,
    completed: req.body.completed ? 1 : 0,
  });
  const updated = db.prepare('SELECT * FROM task_todos WHERE id = ?').get(todo.id);
  res.json({ ...updated, completed: Boolean(updated.completed) });
});

router.delete('/:id/todos/:todoId', (req, res) => {
  const uid = ownerFilter(req);
  const todo = db.prepare(`
    SELECT td.id FROM task_todos td
    JOIN tasks t ON t.id = td.task_id
    WHERE td.id = ? AND td.task_id = ? AND t.user_id = ?
  `).get(req.params.todoId, req.params.id, uid);
  if (!todo) return res.status(404).json({ error: 'Todo not found' });
  db.prepare('DELETE FROM task_todos WHERE id = ?').run(todo.id);
  res.json({ success: true });
});

router.get('/:id/file', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task || !task.md_path) return res.status(404).json({ error: 'No md_path' });
  const asset = resolveAsset(task, req.query.path);
  if (asset.error) return res.status(asset.status).json({ error: asset.error });
  res.sendFile(asset.file);
});

router.post('/:id/share', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task) return res.status(404).json({ error: 'Task not found' });
  if (!task.md_path) return res.status(400).json({ error: 'Task has no md file' });

  let token = task.share_token;
  if (!token) {
    token = randomUUID();
    db.prepare('UPDATE tasks SET share_token = ? WHERE id = ?').run(token, task.id);
  }
  res.json({ token, url: `/share/${token}` });
});

router.post('/:id/reveal', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task || !task.md_path) return res.status(404).json({ error: 'No md_path' });
  exec(`open -R "${task.md_path}"`, (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

router.post('/:id/vscode', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task || !task.md_path) return res.status(404).json({ error: 'No md_path' });
  // Hard-code common install paths for compatibility with the slim PATH of a LaunchAgent
  const codeBin = [
    '/opt/homebrew/bin/code',
    '/usr/local/bin/code',
    '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
  ].find(p => fs.existsSync(p)) || 'code';
  const openTarget = task.work_dir || path.dirname(task.md_path);
  exec(`"${codeBin}" "${openTarget}"`, (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

router.get('/:id/md/watch', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task || !task.md_path || !task.md_path.endsWith('.md')) return res.status(404).end();

  serveFileWatch(req, res, task.md_path);
});

router.get('/:id/document/:kind/watch', (req, res) => {
  const uid = ownerFilter(req);
  const task = documents.resolveTask(db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid));
  if (!task) return res.status(404).end();
  const filePath = getTaskDocumentPath(task, req.params.kind);
  if (!filePath) return res.status(404).end();

  serveFileWatch(req, res, filePath);
});

router.post('/validate-path', (req, res) => {
  const result = validateMdPath(req.body.md_path);
  if (result.status) return res.status(result.status).json({ error: result.error });
  res.json(result);
});

module.exports = router;
