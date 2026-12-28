'use strict';
// A scripted stand-in for the Claude Agent SDK in the tests of Claude chat sessions: no program is started and no Claude home is read. A test drives
// each query by hand: what the process would send (`emit` and the helpers below) and what it would ask (`ask`, which calls canUseTool).
const crypto = require('node:crypto');

const uuid = () => crypto.randomUUID();

function createQuery({ prompt, options }, sdk) {
  const out = [];
  let wake = null;
  let closed = false;
  let failure = null;
  const poke = () => { const run = wake; wake = null; if (run) run(); };
  let messageCount = 0;
  const running = new Set(); // ids of the tasks that started and have not ended
  const query = {
    options,
    received: [],   // the user messages read from the input, in order
    calls: [],      // [name, ...arguments] of the control calls
    inputEnded: false,
    get closed() { return closed; },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (out.length && !closed) yield out.shift();
        if (failure) throw failure;
        if (closed) return;
        await new Promise(resolve => { wake = resolve; });
      }
    },
    // As the real one: without the per-task stop declared, an interrupt ends the running tasks too.
    async interrupt() {
      query.calls.push(['interrupt']);
      if (!options.perTaskStopAffordance) for (const id of [...running]) query.emit({ type: 'system', subtype: 'task_notification', task_id: id, status: 'stopped', output_file: '', summary: '' });
    },
    // As the real one: the task then reports that it stopped.
    async stopTask(id) {
      query.calls.push(['stopTask', id]);
      query.emit({ type: 'system', subtype: 'task_notification', task_id: id, status: 'stopped', output_file: '', summary: '' });
    },
    // As the real one for a call with a foreground task; `refuses` makes it answer as for a call that cannot go to the background.
    async backgroundTasks(toolUseId) { query.calls.push(['backgroundTasks', toolUseId]); return !query.refuses; },
    // File checkpointing: `sdk.rewind(id, dryRun)` gives the answer; else one file would change. As the real one, only a dry run names the files.
    async rewindFiles(id, { dryRun = false } = {}) {
      query.calls.push(['rewindFiles', id, dryRun]);
      return sdk.rewind ? sdk.rewind(id, dryRun) : dryRun ? { canRewind: true, filesChanged: ['/work/demo/a.js'], insertions: 1, deletions: 2 } : { canRewind: true };
    },
    async setModel(model) { query.calls.push(['setModel', model]); },
    async setPermissionMode(mode) { query.calls.push(['setPermissionMode', mode]); },
    async applyFlagSettings(settings) { query.calls.push(['applyFlagSettings', settings]); },
    async supportedCommands() { return [{ name: 'clear', description: 'Start a new conversation', argumentHint: '' }]; },
    async supportedModels() {
      return [{ value: 'opus', displayName: 'Opus 9', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] }, { value: 'haiku', displayName: 'Haiku 9', description: '  Fastest for quick answers ', resolvedModel: 'claude-haiku-9' }];
    },
    // MCP servers: the SDK object's `mcp` list, changed by the calls as the real one changes its own; `mcpError` makes a reconnect fail.
    async mcpServerStatus() { return (sdk.mcp || [{ name: 't-agent-peers', status: 'connected', tools: [{ name: 'list_engines' }] }]).map(server => ({ ...server })); },
    async reconnectMcpServer(name) {
      query.calls.push(['reconnectMcpServer', name]);
      if (sdk.mcpError) throw new Error(sdk.mcpError);
      for (const server of sdk.mcp || []) if (server.name === name) server.status = 'connected';
    },
    async toggleMcpServer(name, enabled) { query.calls.push(['toggleMcpServer', name, enabled]); for (const server of sdk.mcp || []) if (server.name === name) server.status = enabled ? 'connected' : 'disabled'; },
    async mcpAuthenticate(name) { query.calls.push(['mcpAuthenticate', name]); return { authUrl: 'https://auth.example/authorize', requiresUserAction: true }; },
    async mcpSubmitOAuthCallbackUrl(name, url) {
      query.calls.push(['mcpSubmitOAuthCallbackUrl', name, url]);
      if (!url.includes('code=')) throw new Error('Invalid callback URL: missing authorization code.');
      for (const server of sdk.mcp || []) if (server.name === name) server.status = 'connected';
    },
    // The requests of Claude Code's own screens: what the SDK object's `screens` holds, else a small example; `screens[name]` null refuses.
    async request({ subtype }) {
      query.calls.push(['request', subtype]);
      const usual = {
        list_permission_rules: { state: { rules: [{ behavior: 'allow', source: 'flagSettings', rule: 'Bash(ls:*)' }] } },
        get_hooks_listing: { hooks: [{ event: 'Stop', matcher: '*', source: 'userSettings', displayText: 'echo token=abc123def' }] },
        get_memory_dialog: { files: [{ kind: 'user', path: '/home/claude/CLAUDE.md', exists: true }], folders: [], auto_memory: { enabled: true, toggleable: true } },
        get_status: { sections: [{ rows: [{ label: 'Version', value: '2.1.358' }, { label: 'Session ID', value: 'x' }, { label: 'Model', value: 'opus' }] }] },
      };
      const given = sdk.screens && Object.hasOwn(sdk.screens, subtype) ? sdk.screens[subtype] : usual[subtype];
      if (!given) throw new Error(`Unsupported control request subtype: ${subtype}`);
      return { response: given };
    },
    async accountInfo() { return { apiProvider: 'firstParty', subscriptionType: 'Claude Max' }; },
    async initializationResult() { return { available_output_styles: ['default', 'Explanatory'] }; },
    async claudeAuthenticate() { query.calls.push(['claudeAuthenticate']); return { manualUrl: 'https://claude.com/cai/oauth/authorize?x=1' }; },
    async claudeOAuthCallback(code, state) { query.calls.push(['claudeOAuthCallback', code, state]); if (code === 'bad') throw new Error('Invalid code'); },
    async getContextUsage() { return { totalTokens: 1200, maxTokens: 200000 }; },
    close() { closed = true; poke(); },

    emit(message) {
      if (message.subtype === 'task_started') running.add(message.task_id);
      if (message.subtype === 'task_notification') running.delete(message.task_id);
      out.push({ uuid: uuid(), session_id: query.sessionId, ...message });
      poke();
      return message;
    },
    end() { closed = true; poke(); },
    crash(error = new Error('Claude Code process exited with code 1')) { failure = error; poke(); },
    get sessionId() { return options.sessionId || options.resume; },
    ask(toolName, input, extra = {}) {
      const controller = new AbortController();
      const toolUseID = extra.toolUseID || `toolu_${uuid().slice(0, 8)}`;
      const answer = options.canUseTool(toolName, input, { signal: controller.signal, toolUseID, ...extra });
      return Object.assign(answer, { abort: () => controller.abort() });
    },
    init(extra = {}) {
      return query.emit({ type: 'system', subtype: 'init', cwd: options.cwd, model: options.model || 'claude-opus-4-8', permissionMode: options.permissionMode || 'default', tools: ['Bash', 'Read'], mcp_servers: [{ name: 't-agent-peers', status: 'connected' }], slash_commands: ['clear'], claude_code_version: '2.1.355', ...extra });
    },
    state(state) { return query.emit({ type: 'system', subtype: 'session_state_changed', state }); },
    // One text block, streamed as its pieces and then sent whole.
    stream(pieces, { id = `msg_${++messageCount}` } = {}) {
      query.emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id } } });
      for (const text of pieces) query.emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
      return id;
    },
    text(text, { id = `msg_${++messageCount}` } = {}) {
      return query.emit({ type: 'assistant', parent_tool_use_id: null, message: { id, role: 'assistant', content: [{ type: 'text', text }] } });
    },
    toolUse(name, input, toolUseID, { id = `msg_${++messageCount}` } = {}) {
      return query.emit({ type: 'assistant', parent_tool_use_id: null, message: { id, role: 'assistant', content: [{ type: 'tool_use', id: toolUseID, name, input }] } });
    },
    toolResult(toolUseID, content = 'ok') {
      return query.emit({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseID, content }] } });
    },
    result(extra = {}) { return query.emit({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.25, ...extra }); },
  };
  (async () => {
    for await (const message of prompt) { query.received.push(message); sdk.onMessage?.(query, message); }
    query.inputEnded = true;
  })();
  return query;
}

// { loadSdk, queries, last() }. `onMessage(query, message)` (assignable) is told every user message a query reads.
function createFakeSdk() {
  const sdk = {
    queries: [],
    failWith: null,
    onMessage: null,
    last: () => sdk.queries[sdk.queries.length - 1],
    loadSdk: async () => ({
      // In-process tools: kept as given, so a test calls their handlers.
      tool: (name, description, inputSchema, handler, extras = {}) => ({ name, description, inputSchema, handler, ...extras }),
      createSdkMcpServer: ({ name, version, tools = [], alwaysLoad }) => ({ type: 'sdk', name, version, alwaysLoad, instance: { tools } }),
      async renameSession(sessionId, title, { sessionStore } = {}) {
        await sessionStore.append({ projectKey: 'fake', sessionId }, [{ type: 'custom-title', customTitle: title, sessionId, uuid: uuid(), timestamp: new Date().toISOString() }]);
      },
      query(params) {
        if (sdk.failWith) throw sdk.failWith;
        const query = createQuery(params, sdk);
        if (sdk.commands) query.supportedCommands = async () => sdk.commands;
        sdk.queries.push(query);
        return query;
      },
    }),
  };
  return sdk;
}

module.exports = { createFakeSdk };
