'use strict';
// Contract-shaped data of a Claude chat session (docs/design/claude-chat-page.md) and a stand-in for its `/chat` routes, shared by
// test/claude-chat-state.test.js and scripts/test-h5-claude-chat-browser.cjs. Nothing here starts Claude.

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Times are of today: the page puts the date before a time of another day, so a fixed date would draw it differently on another day.
const BASE = Math.max(new Date().setHours(0, 0, 0, 0), Date.now() - 3600000);
const at = seconds => BASE + seconds * 1000;

const assistant = (id, content, extra = {}) => ({ type: 'assistant', uuid: uuid(Math.floor(Math.random() * 1e9)), parent_tool_use_id: null, message: { id, type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', content, stop_reason: null }, ...extra });
const userResult = (toolUseId, content, extra = {}) => ({ type: 'user', uuid: uuid(Math.floor(Math.random() * 1e9)), parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, ...(extra.error ? { is_error: true } : {}) }] }, ...(extra.parent ? { parent_tool_use_id: extra.parent } : {}) });
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });
const text = value => ({ type: 'text', text: value });

const ANSWER = [
  'The build script runs in two steps. It bundles the page, then copies the vendor files.',
  '',
  '```js',
  'const result = await esbuild.build({ entryPoints: [entry], bundle: true, splitting: true, format: \'esm\', outdir: \'public/js/chunks\' });',
  '```',
  '',
  '| File | What it does | Size |',
  '| --- | --- | --- |',
  '| `scripts/build-page-bundles.js` | Bundles the shell and its lazy screens | 4 KB |',
  '| `scripts/fetch-vendor.js` | Downloads the vendored libraries | 2 KB |',
  '',
  '- The first load stays small.',
  '- Each screen is a chunk of its own.',
].join('\n');

// The transcript of one earlier turn, as GET .../chat/history answers it (oldest first).
function historyMessages(cwd = '/work/demo') {
  const entry = (n, type, message) => ({ uuid: uuid(n), type, message, parent_tool_use_id: null, timestamp: new Date(at(n)).toISOString() });
  const call = (n, id, name, input, output, error) => [
    entry(n, 'assistant', { id: `msg_h${n}`, role: 'assistant', content: [toolUse(id, name, input)] }),
    entry(n + 1, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, ...(error ? { is_error: true } : {}) }] }),
  ];
  return [
    entry(1, 'user', { role: 'user', content: 'How does the page get built?' }),
    entry(2, 'assistant', { id: 'msg_h2', role: 'assistant', content: [{ type: 'thinking', thinking: 'Look at the build script first.' }] }),
    ...call(3, 'toolu_h1', 'Read', { file_path: `${cwd}/package.json` }, '1\t{\n2\t  "name": "demo"\n3\t}'),
    ...call(5, 'toolu_h2', 'Grep', { pattern: 'esbuild', path: `${cwd}/scripts` }, 'scripts/build-page-bundles.js\nscripts/build-shell.js'),
    ...call(7, 'toolu_h3', 'Read', { file_path: `${cwd}/scripts/build-page-bundles.js`, offset: 1, limit: 80 }, Array.from({ length: 80 }, (_, i) => `${i + 1}\tline ${i + 1}`).join('\n')),
    ...call(9, 'toolu_h4', 'Glob', { pattern: 'scripts/*.js' }, 'scripts/a.js\nscripts/b.js'),
    entry(11, 'assistant', { id: 'msg_h11', role: 'assistant', content: [text(ANSWER)] }),
    entry(12, 'user', { role: 'user', content: '<system-reminder>not shown</system-reminder>' }),
    entry(13, 'user', { role: 'user', content: 'Run the build and fix the warning.' }),
    ...call(14, 'toolu_h5', 'Edit', { file_path: `${cwd}/scripts/build-page-bundles.js`, old_string: 'const a = 1;\nconst minify = false;', new_string: 'const a = 1;\nconst minify = true;\nconst legal = \'none\';' }, 'The file was updated.'),
    ...call(16, 'toolu_h6', 'Bash', { command: 'npm run build', description: 'Build the page' }, Array.from({ length: 60 }, (_, i) => `chunk ${i + 1} written`).join('\n')),
    ...call(18, 'toolu_h7', 'Bash', { command: 'npm run lint' }, 'Error: Exit code 1\n1 problem: unused variable a', true),
    entry(20, 'assistant', { id: 'msg_h20', role: 'assistant', content: [text('The build passes now. The lint step still reports one unused variable.')] }),
  ];
}

// A turn with what folds: a to-do list, a sub-agent with its steps, and an answer.
function workMessages(cwd = '/work/demo') {
  const entry = (n, type, message, parent = null) => ({ uuid: uuid(100 + n), type, message, parent_tool_use_id: parent, timestamp: new Date(at(100 + n)).toISOString() });
  const call = (n, id, name, input, output, parent = null) => [
    entry(n, 'assistant', { id: `msg_w${n}`, role: 'assistant', content: [toolUse(id, name, input)] }, parent),
    entry(n + 1, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output }] }, parent),
  ];
  const agent = call(10, 'toolu_wa', 'Agent', { description: 'Find the sorting code', subagent_type: 'Explore', prompt: 'Find where the sessions are sorted.' }, 'Sorting is in lib/session-list.js.');
  const todos = [{ content: 'Reproduce the failure', status: 'completed' }, { content: 'Find the cause', status: 'completed' }, { content: 'Fix the sort', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }];
  return [
    entry(1, 'user', { role: 'user', content: 'One test fails. Find out why.' }),
    entry(2, 'assistant', { id: 'msg_w2', role: 'assistant', content: [{ type: 'thinking', thinking: 'Run that test first.' }] }),
    ...call(3, 'toolu_wt', 'TodoWrite', { todos }, 'Todos updated.'),
    agent[0],
    ...call(12, 'toolu_wg', 'Grep', { pattern: 'sortSessions', path: `${cwd}/lib` }, 'lib/session-list.js', 'toolu_wa'),
    ...call(14, 'toolu_wr', 'Read', { file_path: `${cwd}/lib/session-list.js` }, '1\tsort', 'toolu_wa'),
    agent[1],
    entry(20, 'assistant', { id: 'msg_w20', role: 'assistant', content: [text('## Cause\n\nTwo sessions have the same time.')] }),
  ];
}

const INFO = {
  session_id: 'sess-1', model: 'claude-sonnet-5-6', permission_mode: 'default', effort: 'medium', cwd: '/work/demo', backend: null,
  claude_code_version: '3.0.0', commands: [], tools: [], mcp_servers: [], cost_usd: 0.12, stop_task: true,
  models: [{ id: 'claude-sonnet-5-6', name: 'Sonnet 5.6' }, { id: 'claude-opus-5-6', name: 'Opus 5.6' }], context: { used: 76000, total: 200000 },
};

const PERMISSION = { id: 'req-1', kind: 'permission', tool_name: 'Bash', tool_use_id: 'toolu_p1', input: { command: 'rm -rf build && npm run build' }, suggestions: [{ type: 'addRules' }], reason: null, blocked_path: null, created_at: at(40) };
const QUESTION = { id: 'req-2', kind: 'question', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q1', input: { questions: [
  { question: 'Which package manager should the script use?', header: 'Tool', multiSelect: false, options: [{ label: 'npm', description: 'Already in the project' }, { label: 'pnpm', description: 'Faster installs' }] },
  { question: 'Which checks should run?', header: 'Checks', multiSelect: true, options: [{ label: 'Unit tests', description: 'Fast' }, { label: 'Lint', description: 'Style' }] },
] }, suggestions: [], created_at: at(41) };
const PLAN = { id: 'req-3', kind: 'plan', tool_name: 'ExitPlanMode', tool_use_id: 'toolu_pl1', input: { plan: ['## Plan', '', ...Array.from({ length: 14 }, (_, i) => `${i + 1}. Step ${i + 1}: change one file and run its test.`)].join('\n') }, suggestions: [], created_at: at(42) };

// A stand-in for `<tasksBase>/<task>/terminals/:terminal/chat...` on an express app. `chat` lets a test push events, drop the streams and
// read what the page sent. `refuse`: the event stream is refused, as while the connection is away.
function createChatStub({ history = historyMessages(), info = INFO, state = 'idle', pageSize = 100 } = {}) {
  const chat = {
    seq: 0, events: [], streams: new Set(), calls: [], history, info: { ...info }, state, pending: [], queue: [], sendNow: false, refuseSendNow: false, opened: 0, unsupported: false, refuse: false, turnStartedAt: null,
    // What a slow line and a newer engine add: `delay` (ms before the snapshot and a history page), `chunk` ({ size, delay }: the replay of the
    // missed events in pieces), `caughtUp` (the stream says when the replay is done), `seenAt` (the snapshot's `seen_at`), `fillSize` (what
    // `history?fill=1` returns; 0: the parameter is ignored, as an older engine does), `replay` (the snapshot says the server's log holds every event).
    delay: 0, chunk: null, caughtUp: false, seenAt: null, fillSize: 0, replay: false,
    todos: [], tasks: [], usage: null, decisions: null,
    screens: {
      permissions: { rules: [{ behavior: 'allow', rule: 'Bash(npm run test:quick:*)', source: 'localSettings' }, { behavior: 'allow', rule: 'mcp__t-agent-decisions', source: 'session' }, { behavior: 'ask', rule: 'Bash(git push:*)', source: 'localSettings' }, { behavior: 'deny', rule: 'Read(./.env)', source: 'projectSettings' }] },
      hooks: { hooks: [{ event: 'PreToolUse', matcher: 'AskUserQuestion', source: 'userSettings', text: '"$TA_ATTENTION_HOOK" ask' }, { event: 'Stop', matcher: '*', source: 'projectSettings', text: 'node .claude/hooks/check.js' }] },
      memory: { files: [{ kind: 'user', name: 'CLAUDE.md', path: '/home/t/.claude/CLAUDE.md', exists: true }, { kind: 'project', name: 'CLAUDE.md', path: '/home/t/tasks/self/CLAUDE.md', exists: true }, { kind: 'other', name: 'AGENTS.md', path: '/home/t/tasks/self/AGENTS.md', exists: true }], auto: { enabled: true, toggleable: true }, index: '/home/t/.claude/projects/x/memory/MEMORY.md', notes: 27 },
      status: { rows: [{ key: 'version', value: '2.1.358' }, { key: 'account', value: 'Claude Max' }, { key: 'model', value: 'claude-sonnet-5-6 \u00b7 medium' }, { key: 'folder', value: '/home/t/tasks/self' }, { key: 'mcp', value: { connected: 1, auth: 1, failed: 1 } }, { key: 'settings', value: 'User settings, Project local settings' }] },
      config: { settings: { autoCompactEnabled: true, alwaysThinkingEnabled: true, respondToBashCommands: true, fileCheckpointingEnabled: true, awaySummaryEnabled: false }, output_style: 'default', output_styles: ['default', 'Proactive', 'Concise', 'Explanatory', 'Learning'] },
    },
    mcp: [
      { name: 't-agent-peers', status: 'connected', from: 'tagent', transport: 'http', tools: ['list_engines', 'read_file'] },
      { name: 'github', status: 'needs-auth', from: 'project', transport: 'http', tools: [] },
      { name: 'postgres', status: 'failed', from: 'user', transport: 'stdio', tools: [], error: 'spawn pg-mcp ENOENT' },
      { name: 'playwright', status: 'disabled', from: 'user', transport: 'stdio', tools: [] },
    ], commands: [{ name: 'review', description: 'Review the change', argument_hint: '' }, { name: 'test', description: 'Run the tests', argument_hint: '' }],
    push(event) {
      const full = { seq: (chat.seq += 1), at: event.at || Date.now(), ...event };
      chat.events.push(full);
      for (const res of chat.streams) res.write(`data: ${JSON.stringify(full)}\n\n`);
      return full;
    },
    setState(next, extra = {}) {
      chat.state = next;
      chat.turnStartedAt = next === 'running' ? Date.now() - 72000 : null;
      chat.push({ type: 'state', state: next, ...(chat.turnStartedAt ? { turn_started_at: chat.turnStartedAt } : {}), ...extra });
    },
    ask(request) { chat.pending.push(request); chat.push({ type: 'request', request }); },
    resolve(id, outcome = 'allowed') { chat.pending = chat.pending.filter(entry => entry.id !== id); chat.push({ type: 'request_resolved', id, outcome }); },
    setQueue(items) { chat.queue = items; chat.push({ type: 'queue', items, send_now: chat.sendNow && items.length > 0 }); },
    offerSendNow(value = true) { chat.sendNow = value; chat.setQueue(chat.queue); },
    handOver(id) {
      const item = chat.queue.find(entry => entry.id === id);
      chat.setQueue(chat.queue.filter(entry => entry !== item));
      chat.push({ type: 'user', id, text: item.text, images: item.images, source: 'page' });
    },
    drop() { for (const res of chat.streams) res.end(); chat.streams.clear(); },
    // A program opened a link: the host sends it to the streams without a `seq` and keeps no copy. `taken: false`: another page answered first.
    taken: true,
    offer(id, url) { for (const res of chat.streams) res.write(`data: ${JSON.stringify({ at: Date.now(), type: 'open-link', id, url, agent: 'claude' })}\n\n`); },
    // Decisions that wait for the person (docs/design/claude-chat-decisions.md); null: an engine without them.
    setDecisions(list) { chat.decisions = list; chat.push({ type: 'decisions', decisions: list }); },
    decide(id, change) { chat.setDecisions(chat.decisions.map(item => (item.id === id ? { ...item, ...change } : item))); return chat.decisions.find(item => item.id === id); },
    reset(reason = 'conversation_reset') { chat.push({ type: 'reset', reason, session_id: chat.info.session_id }); },
    mount(app, path, express) {
      const json = express.json({ limit: '60mb' });
      const note = (req, extra) => chat.calls.push({ method: req.method, path: req.path, body: req.body, ...extra });
      const later = work => (chat.delay ? setTimeout(work, chat.delay) : work());
      app.get(path, (req, res) => later(() => (chat.unsupported ? res.status(501).json({ error: 'CHAT_UNSUPPORTED' }) : res.json({ ui: 'chat', session_id: chat.info.session_id, live: true, state: chat.state, turn_started_at: chat.turnStartedAt, info: chat.info, pending: chat.pending, queue: chat.queue, send_now: chat.sendNow, todos: chat.todos, tasks: chat.tasks, usage: chat.usage, ...(chat.decisions ? { decisions: chat.decisions } : {}), first_seq: chat.replay ? 1 : chat.seq + 1, last_seq: chat.seq, ...(chat.seenAt === null ? {} : { seen_at: chat.seenAt }) }))));
      app.get(`${path}/commands`, (req, res) => { note(req); res.json({ commands: chat.commands, known: 'session' }); });
      app.get(`${path}/history`, (req, res) => {
        note(req, { before: req.query.before || null, ...(req.query.fill ? { fill: req.query.fill } : {}) });
        const size = req.query.fill && chat.fillSize ? chat.fillSize : pageSize;
        const found = req.query.before ? chat.history.findIndex(entry => entry.uuid === req.query.before) : chat.history.length;
        const end = found < 0 ? 0 : found;
        const start = Math.max(0, end - size);
        later(() => res.json({ messages: chat.history.slice(start, end), next: start > 0 ? chat.history[start].uuid : null }));
      });
      app.get(`${path}/events`, (req, res) => {
        chat.opened += 1;
        note(req, { after: Number(req.query.after) });
        if (chat.refuse) { res.status(503).json({ error: 'DOWN' }); return; }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': open\n\n');
        const frame = event => `data: ${JSON.stringify(event)}\n\n`;
        let closed = false;
        let sent = Number(req.query.after || 0);
        req.on('close', () => { closed = true; chat.streams.delete(res); });
        const pieces = () => {
          if (closed) return;
          const missed = chat.events.filter(event => event.seq > sent);
          const part = chat.chunk ? missed.slice(0, chat.chunk.size) : missed;
          if (part.length) { sent = part[part.length - 1].seq; res.write(part.map(frame).join('')); }
          if (part.length < missed.length) { setTimeout(pieces, chat.chunk.delay); return; }
          if (chat.caughtUp) res.write(frame({ type: 'caught-up', last_seq: chat.seq }));
          chat.streams.add(res);
        };
        pieces();
      });
      app.post(`${path}/messages`, json, (req, res) => {
        note(req);
        const queued = chat.state === 'running';
        const { id, text: value, images } = req.body;
        res.status(202).json({ id, queued });
        // A busy session keeps it in the queue; the `user` event comes when it is handed to Claude (`handOver`).
        if (queued) chat.setQueue([...chat.queue, { id, text: value, images: (images || []).length, priority: 'next' }]);
        else chat.push({ type: 'user', id, text: value, images: (images || []).length, source: 'page' });
      });
      app.post(`${path}/decisions/:decision/:action`, json, (req, res) => {
        note(req);
        const found = (chat.decisions || []).find(item => item.id === req.params.decision);
        if (!found) return res.status(404).json({ error: 'DECISION_NOT_FOUND' });
        const { action } = req.params;
        if (action === 'drop') return res.json({ decision: found.state === 'dropped' ? found : chat.decide(found.id, { state: 'dropped' }) });
        if (action === 'reopen') return res.json({ decision: found.state === 'open' ? found : chat.decide(found.id, { state: 'open' }) });
        if (found.state !== 'open') return res.status(409).json({ error: 'DECISION_NOT_OPEN', message: 'This decision was settled already', decision: found });
        const { id, option = null, text = null, message } = req.body;
        const queued = chat.state === 'running';
        const said = message || `About "${found.question.replace(/[\s?.!:]+$/, '')}": ${option === null ? text : `I choose ${found.options[option].label}.`}`;
        const decision = { ...found, state: 'answered', answer: { option, text, by: 'page' } };
        res.status(202).json({ id, queued, decision });
        if (queued) chat.setQueue([...chat.queue, { id, text: said, images: 0, priority: 'next' }]);
        else chat.push({ type: 'user', id, text: said, images: 0, source: 'page' });
        chat.decide(found.id, decision);
      });
      app.delete(`${path}/queue/:id`, (req, res) => {
        note(req);
        if (!chat.queue.some(item => item.id === req.params.id)) return res.status(409).json({ error: 'MESSAGE_NOT_QUEUED' });
        res.json({ ok: true });
        chat.setQueue(chat.queue.filter(item => item.id !== req.params.id));
      });
      app.post(`${path}/queue/:id/now`, json, (req, res) => {
        note(req);
        if (chat.refuseSendNow) return res.status(409).json({ error: 'CHAT_NOTHING_TO_MOVE', message: 'No running step can go to the background. The message stays queued.' });
        res.json({ ok: true });
      });
      app.post(`${path}/tasks/:id/stop`, json, (req, res) => {
        note(req);
        chat.tasks = chat.tasks.map(task => (task.id === req.params.id ? { ...task, status: 'stopped', ended_at: Date.now() } : task));
        res.json({ ok: true });
        chat.push({ type: 'tasks', tasks: chat.tasks });
      });
      app.get(`${path}/tasks/:id/output`, (req, res) => { note(req); res.json({ id: req.params.id, output: 'line one\nline two\n', truncated: false }); });
      app.post(`${path}/open-link-result`, json, (req, res) => { note(req); res.json({ taken: req.body.shown && chat.taken }); });
      // `!` commands: the running event at once; the check pushes the end itself.
      app.post(`${path}/shell`, json, (req, res) => {
        note(req);
        res.status(202).json({ id: req.body.id });
        chat.push({ type: 'shell', shell: { id: req.body.id, command: req.body.command, status: 'running', at: Date.now(), cwd: chat.info.cwd } });
      });
      app.post(`${path}/shell/:run/stop`, json, (req, res) => { note(req); res.json({ ok: true }); });
      // The screens of commands: `chat.screens`, changed by the calls.
      app.get(`${path}/screen/:name`, (req, res) => { note(req); res.json(chat.screens[req.params.name]); });
      app.post(`${path}/permissions`, json, (req, res) => {
        note(req);
        const { action, behavior, rule } = req.body;
        const view = chat.screens.permissions;
        view.rules = action === 'add' ? [...view.rules, { behavior, rule, source: 'localSettings' }] : view.rules.filter(entry => !(entry.rule === rule && entry.behavior === behavior && entry.source === 'localSettings'));
        res.json(view);
      });
      app.post(`${path}/config`, json, (req, res) => {
        note(req);
        const view = chat.screens.config;
        if (req.body.key === 'outputStyle') view.output_style = req.body.value;
        else if (req.body.key === 'autoMemoryEnabled') chat.screens.memory.auto.enabled = req.body.value;
        else view.settings[req.body.key] = req.body.value;
        res.json(view);
      });
      app.post(`${path}/login`, json, (req, res) => { note(req); res.json({ url: 'https://claude.com/cai/oauth/authorize?x=1' }); });
      app.post(`${path}/login/code`, json, (req, res) => { note(req); res.json({ done: true }); });
      // MCP servers: `chat.mcp`, changed by the calls as the server's list would be.
      app.get(`${path}/mcp`, (req, res) => { note(req); res.json({ servers: chat.mcp }); });
      app.post(`${path}/mcp/:name/:action`, json, (req, res) => {
        note(req);
        const server = chat.mcp.find(entry => entry.name === req.params.name);
        const { action } = req.params;
        if (action === 'signin') return res.json({ url: 'https://auth.example/authorize' });
        if (action === 'reconnect' && server.status === 'failed') return res.status(502).json({ error: 'CHAT_MCP_FAILED', message: server.error });
        if (action === 'toggle') server.status = req.body.enabled ? 'connected' : 'disabled';
        if (action === 'callback') server.status = 'connected';
        res.json({ servers: chat.mcp });
      });
      app.post(`${path}/interrupt`, json, (req, res) => { note(req); res.json({ ok: true }); });
      app.post(`${path}/suggestion/dismiss`, json, (req, res) => { note(req); chat.info.suggestion = null; res.json({ ok: true }); chat.push({ type: 'info', info: chat.info }); });
      app.post(`${path}/requests/:id`, json, (req, res) => {
        note(req);
        if (!chat.pending.some(entry => entry.id === req.params.id)) return res.status(409).json({ error: 'REQUEST_GONE' });
        res.json({ ok: true });
        chat.resolve(req.params.id, req.body.decision === 'deny' ? 'denied' : 'allowed');
      });
      app.post(`${path}/settings`, json, (req, res) => { note(req); Object.assign(chat.info, req.body); res.json({ info: chat.info }); chat.push({ type: 'info', info: chat.info }); });
      app.post(`${path}/presence`, json, (req, res) => { note(req); res.json({ ok: true }); });
      // Rewind, fork, find and export. A rewind cuts `chat.history` before the message and remembers what it took away.
      const textOf = entry => (typeof entry.message.content === 'string' ? entry.message.content : entry.message.content.map(part => part.text || '').join(' '));
      let taken = [];
      app.post(`${path}/rewind/preview`, json, (req, res) => {
        note(req);
        const from = chat.history.findIndex(entry => entry.uuid === req.body.message_id);
        const files = [...new Set(chat.history.slice(from).flatMap(entry => (Array.isArray(entry.message.content) ? entry.message.content : []))
          .filter(part => part.type === 'tool_use' && /^(Edit|Write)$/.test(part.name)).map(part => part.input.file_path))];
        res.json({ message_id: req.body.message_id, count: chat.history.length - from, conversation: { ok: true }, files: { ok: chat.fileHistory !== false, list: files, total: files.length, insertions: 0, deletions: 0 } });
      });
      app.post(`${path}/rewind`, json, (req, res) => {
        note(req);
        const { message_id: id, mode } = req.body;
        const from = chat.history.findIndex(entry => entry.uuid === id);
        if (mode !== 'files') {
          taken = chat.history.splice(from);
          chat.info.rewound = { count: taken.length, files: mode === 'both', message_id: id };
          chat.reset('rewind');
          chat.push({ type: 'info', info: chat.info });
        }
        res.json({ ok: true, mode, files: mode === 'conversation' ? 0 : 1, count: taken.length });
      });
      // "Edit": `chat.refuseEdit` is a refusal; a running turn is stopped by the server itself.
      app.post(`${path}/rewind/edit`, json, (req, res) => {
        note(req);
        if (chat.refuseEdit) return res.status(409).json(chat.refuseEdit);
        const id = req.body.message_id;
        const from = chat.history.findIndex(entry => entry.uuid === id);
        const stopped = chat.state === 'running';
        if (stopped) chat.setState('idle');
        taken = from < 0 ? [] : chat.history.splice(from);
        chat.info.rewound = { count: taken.length || 1, files: false, message_id: id };
        chat.reset('rewind');
        chat.push({ type: 'info', info: chat.info });
        res.json({ ok: true, count: chat.info.rewound.count, stopped });
      });
      // The pictures of a message; `chat.noPictures` is an engine that cannot give them.
      app.get(`${path}/pictures/:id/:index`, (req, res) => {
        note(req);
        if (chat.noPictures) return res.status(404).json({ error: 'CHAT_PICTURE_NOT_FOUND' });
        res.type('image/png').send(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
      });
      app.delete(`${path}/rewind`, (req, res) => {
        note(req);
        chat.history.push(...taken);
        taken = [];
        chat.info.rewound = null;
        chat.reset('rewind-undo');
        chat.push({ type: 'info', info: chat.info });
        res.json({ ok: true });
      });
      app.post(`${path}/fork`, json, (req, res) => { note(req); res.status(201).json(chat.fork(req.body.message_id || null)); });
      app.get(`${path}/search`, (req, res) => {
        note(req, { q: req.query.q, kind: req.query.kind || '' });
        const q = String(req.query.q || '').toLowerCase();
        const matches = [];
        let anchor = null;
        for (const entry of chat.history) {
          const parts = typeof entry.message.content === 'string' ? [{ type: 'text', text: entry.message.content }] : entry.message.content;
          for (const [index, part] of parts.entries()) {
            const call = part.type === 'tool_use' || part.type === 'tool_result';
            const value = part.type === 'text' ? part.text : part.type === 'tool_use' ? String(part.input.command || part.input.file_path || '') : part.type === 'tool_result' ? String(part.content) : '';
            const kind = call ? 'tools' : entry.type === 'user' ? 'you' : 'claude';
            if (part.type === 'text') anchor = entry.uuid;
            const at = value.toLowerCase().indexOf(q);
            if (!q || at < 0 || value.startsWith('<') || (req.query.kind && req.query.kind !== kind)) continue;
            const start = Math.max(0, at - 30);
            matches.unshift({ uuid: entry.uuid, anchor, id: `${entry.uuid}#${index}`, timestamp: entry.timestamp, kind: call ? part.type : entry.type, tool_use_id: part.id || part.tool_use_id, tool_name: part.name, snippet: value.slice(start, start + 120), ranges: [[at - start, at - start + q.length]] });
          }
        }
        res.json({ matches, next: null });
      });
      app.get(`${path}/export`, (req, res) => {
        note(req, { format: req.query.format, ...(req.query.thinking ? { thinking: req.query.thinking } : {}) });
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8\'\'Chat%20one.${req.query.format}`);
        res.type(req.query.format === 'json' ? 'application/json' : 'text/markdown').send(chat.history.map(textOf).join('\n'));
      });
    },
  };
  return chat;
}

module.exports = { ANSWER, INFO, PERMISSION, PLAN, QUESTION, assistant, at, createChatStub, historyMessages, text, toolUse, userResult, uuid, workMessages };
