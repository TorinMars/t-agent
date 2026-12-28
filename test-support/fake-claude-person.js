'use strict';
// A scripted "Claude" for `scripts/claude-chat-real-check.js --fake`: on the stand-in SDK (fake-claude-sdk.js) it answers the messages of the check as
// Claude Code would: it writes a transcript into the session's Claude home, runs the activity hooks and the T-Attention listener, asks for permission.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { createFakeSdk } = require('./fake-claude-sdk');

const LISTENER = path.join(__dirname, '..', 'plugins', 'listeners', 'claude', 'hook.js');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createFakePerson() {
  const sdk = createFakeSdk();
  sdk.commands = [{ name: 'compact', description: 'Compact the conversation', argumentHint: '', builtin: true }];
  const state = new WeakMap(); // query -> { chain, id, last, mode, interrupted }

  const fileOf = (query, id) => path.join(query.options.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(query.options.cwd).replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
  function record(query, type, content, extra = {}) {
    const me = state.get(query);
    const file = fileOf(query, me.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const uuid = crypto.randomUUID();
    fs.appendFileSync(file, `${JSON.stringify({ uuid, parentUuid: me.last, type, message: { role: type, content }, cwd: query.options.cwd, sessionId: me.id, timestamp: new Date().toISOString(), ...extra })}\n`);
    me.last = uuid;
  }
  async function hook(query, event, kind = '') {
    const { TA_HOOK_URL: url, TA_HOOK_TOKEN: token } = query.options.env;
    if (url) await fetch(`${url}&event=${event}${kind}`, { method: 'POST', headers: { 'X-TA-Token': token } }).catch(() => {});
  }
  // Claude Code runs the listener only when its settings name it: the user settings of the session's home, or the settings given at the start.
  function hasListener(query) {
    let text = JSON.stringify(query.options.settings || {});
    try { text += fs.readFileSync(path.join(query.options.env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'); } catch { /* no user settings */ }
    return text.includes('listeners/claude-hook.path');
  }
  function listener(query, payload) {
    if (!hasListener(query)) return Promise.resolve();
    return new Promise(resolve => {
      const child = spawn(process.execPath, [LISTENER], { env: { ...query.options.env, TA_ATTENTION_ENTRY: '2' }, stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('error', resolve);
      child.on('close', resolve);
      child.stdin.end(JSON.stringify({ session_id: state.get(query).id, cwd: query.options.cwd, ...payload }));
    });
  }
  const emit = (query, message) => query.emit({ session_id: state.get(query).id, ...message });
  function say(query, text) {
    const id = query.stream([text.slice(0, 3), text.slice(3)]);
    query.text(text, { id });
    record(query, 'assistant', [{ type: 'text', text }]);
  }
  function tool(query, name, input, output) {
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    query.toolUse(name, input, id);
    record(query, 'assistant', [{ type: 'tool_use', id, name, input }]);
    query.toolResult(id, output);
    record(query, 'user', [{ type: 'tool_result', tool_use_id: id, content: output }]);
  }
  // A call whose result also has a structured form (`toolUseResult` in the transcript), asked of the person between the call and its result.
  async function asked(query, name, input, answer) {
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    query.toolUse(name, input, id);
    record(query, 'assistant', [{ type: 'tool_use', id, name, input }]);
    const result = await ask(query, name, input, { toolUseID: id });
    const { output, data } = answer(result);
    const content = [{ type: 'tool_result', tool_use_id: id, content: output }];
    query.emit({ type: 'user', session_id: state.get(query).id, parent_tool_use_id: null, message: { role: 'user', content }, ...(data ? { tool_use_result: data } : {}) });
    record(query, 'user', content, data ? { toolUseResult: data } : {});
    return result;
  }
  const answered = input => result => {
    const answers = result.updatedInput?.answers || {};
    return { output: `User has answered your questions: ${Object.entries(answers).map(([q, a]) => `"${q}"="${a}"`).join(', ')}. You can now continue.`, data: { questions: input.questions, answers } };
  };

  // Calls of the Agent tool that run at the same time: every sub-agent says something, searches and reads, its items under its call
  // (`parent_tool_use_id`, and its own transcript file). The read stays unanswered until the file `release-agents` is in the folder.
  async function delegate(query, jobs) {
    const me = state.get(query);
    const agents = jobs.map(description => ({ description, id: `toolu_${crypto.randomUUID().slice(0, 8)}`, agentId: `agent${crypto.randomUUID().slice(0, 8)}`, last: null }));
    const own = (agent, type, content) => {
      const message = type === 'assistant' ? { id: `msg_${crypto.randomUUID().slice(0, 8)}`, role: type, content } : { role: type, content };
      query.emit({ type, session_id: me.id, parent_tool_use_id: agent.id, message });
      const file = path.join(fileOf(query, me.id).replace(/\.jsonl$/, ''), 'subagents', `agent-${agent.agentId}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const uuid = crypto.randomUUID();
      fs.appendFileSync(file, `${JSON.stringify({ uuid, parentUuid: agent.last, isSidechain: true, type, message, timestamp: new Date().toISOString() })}\n`);
      agent.last = uuid;
    };
    for (const agent of agents) {
      const input = { description: agent.description, prompt: `${agent.description}.`, subagent_type: 'Explore' };
      query.toolUse('Agent', input, agent.id);
      record(query, 'assistant', [{ type: 'tool_use', id: agent.id, name: 'Agent', input }]);
    }
    for (const agent of agents) {
      own(agent, 'assistant', [{ type: 'text', text: `Working on: ${agent.description}.` }]);
      own(agent, 'assistant', [{ type: 'tool_use', id: `${agent.id}_g`, name: 'Grep', input: { pattern: 'build', path: query.options.cwd } }]);
      own(agent, 'user', [{ type: 'tool_result', tool_use_id: `${agent.id}_g`, content: 'note.txt:1:build' }]);
      own(agent, 'assistant', [{ type: 'tool_use', id: `${agent.id}_r`, name: 'Read', input: { file_path: path.join(query.options.cwd, 'note.txt') } }]);
    }
    const release = path.join(query.options.cwd, 'release-agents');
    for (let i = 0; i < 600 && !fs.existsSync(release) && !query.closed; i += 1) await sleep(100);
    for (const agent of agents) {
      own(agent, 'user', [{ type: 'tool_result', tool_use_id: `${agent.id}_r`, content: 'pineapple' }]);
      own(agent, 'assistant', [{ type: 'text', text: `Done: ${agent.description}.` }]);
      const result = [{ type: 'tool_result', tool_use_id: agent.id, content: `Done: ${agent.description}.` }];
      query.toolResult(agent.id, result[0].content);
      record(query, 'user', result, { toolUseResult: { agentId: agent.agentId } });
    }
  }

  // A request of canUseTool with the hooks Claude Code runs around it.
  async function ask(query, name, input, extra = {}) {
    const waiting = name === 'AskUserQuestion' || name === 'ExitPlanMode';
    if (waiting) {
      await hook(query, 'attention', `&kind=${name === 'ExitPlanMode' ? 'accept' : 'select'}&via=tool`);
      await listener(query, { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input });
    }
    const answer = query.ask(name, input, extra);
    if (!waiting) {
      await hook(query, 'attention', '&kind=accept');
      await listener(query, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: `Claude needs your permission to use ${name}` });
    }
    const result = await answer;
    (query.answers ||= []).push({ tool: name, input, result });
    await hook(query, 'start');
    await listener(query, { hook_event_name: 'PostToolUse', tool_name: name, tool_input: input });
    return result;
  }

  async function reply(query, text, sent = {}) {
    const me = state.get(query);
    // What a `!` command of the chat answered: Claude reads it and says something.
    if (text.startsWith('<bash-stdout>')) { record(query, 'user', text); return say(query, 'I see the output.'); }
    if (text === '/compact') return emit(query, { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 100 } });
    if (text === '/clear') {
      const next = crypto.randomUUID();
      emit(query, { type: 'conversation_reset', new_conversation_id: next, trigger: 'clear' });
      me.id = next;
      me.last = null;
      return query.init({ session_id: next });
    }
    // A message with pictures is kept as Claude Code keeps it: its blocks, under the uuid the message was given.
    const blocks = Array.isArray(sent.message?.content) ? sent.message.content : [];
    if (blocks.some(block => block.type === 'image')) {
      record(query, 'user', blocks, sent.uuid ? { uuid: sent.uuid } : {});
      if (sent.uuid) me.last = sent.uuid;
    } else record(query, 'user', text);
    let out;
    // A background command: a real process, so that its end can be seen; it is reported as Claude Code reports a background task.
    if ((out = /^Start a background command:.*`sh ([^`]+)`/.exec(text))) {
      const input = { command: `sh ${out[1]}`, run_in_background: true };
      const result = await ask(query, 'Bash', input);
      if (result.behavior !== 'allow') return say(query, 'You declined the command.');
      const id = `b${crypto.randomUUID().slice(0, 8)}`;
      const use = `toolu_${crypto.randomUUID().slice(0, 8)}`;
      const child = spawn('sh', [out[1]], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      me.tasks.set(id, child);
      query.toolUse('Bash', input, use);
      record(query, 'assistant', [{ type: 'tool_use', id: use, name: 'Bash', input }]);
      emit(query, { type: 'system', subtype: 'task_started', task_id: id, task_type: 'local_bash', description: input.command, tool_use_id: use, is_backgrounded: true });
      liveTasks(query);
      const output = `Command running in background with ID: ${id}`;
      query.toolResult(use, output);
      record(query, 'user', [{ type: 'tool_result', tool_use_id: use, content: output }]);
      return say(query, 'started');
    }
    if ((out = /^Run the command `(git checkout -b (\S+))`/.exec(text))) {
      const result = await ask(query, 'Bash', { command: out[1] });
      if (result.behavior !== 'allow') return say(query, 'You declined the command.');
      execFileSync('git', ['checkout', '-q', '-b', out[2]], { cwd: query.options.cwd, stdio: 'ignore' });
      tool(query, 'Bash', { command: out[1] }, `Switched to a new branch '${out[2]}'`);
      return say(query, 'done');
    }
    // A foreground command that takes a while: the call stays open meanwhile.
    if ((out = /^Run the command `(sleep \d+)`/.exec(text))) {
      const result = await ask(query, 'Bash', { command: out[1] });
      if (result.behavior !== 'allow') return say(query, 'You declined the command.');
      const use = `toolu_${crypto.randomUUID().slice(0, 8)}`;
      query.toolUse('Bash', { command: out[1] }, use);
      record(query, 'assistant', [{ type: 'tool_use', id: use, name: 'Bash', input: { command: out[1] } }]);
      for (let i = 0; i < 50 && !query.closed; i += 1) await sleep(100);
      query.toolResult(use, 'ok');
      record(query, 'user', [{ type: 'tool_result', tool_use_id: use, content: 'ok' }]);
      await sleep(300); // what was written meanwhile is handed over here, before the next words
      return say(query, 'done');
    }
    if ((out = /create a file named (\S+)/i.exec(text))) {
      const file = path.join(query.options.cwd, out[1]);
      const result = await ask(query, 'Write', { file_path: file, content: 'ok' }, { suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
      if (result.behavior !== 'allow') return say(query, 'You declined the request, so I did not create the file.');
      fs.writeFileSync(file, 'ok');
      tool(query, 'Write', { file_path: file, content: 'ok' }, 'File created');
      return say(query, 'Created.');
    }
    if (/^Ask two questions/.test(text)) {
      const input = { questions: [
        { question: 'Which package manager should the script use?', header: 'Manager', options: [{ label: 'npm', description: 'the lock file is here' }, { label: 'pnpm' }, { label: 'yarn' }], multiSelect: false },
        { question: 'Which checks should run?', header: 'Checks', options: [{ label: 'Unit tests' }, { label: 'Lint' }, { label: 'Browser tests', description: 'slower' }], multiSelect: true },
      ] };
      const result = await asked(query, 'AskUserQuestion', input, answered(input));
      return say(query, Object.values(result.updatedInput?.answers || {}).join('; ') || 'nothing');
    }
    if (/AskUserQuestion/.test(text)) {
      const input = { questions: [{ question: 'Red or blue?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] };
      const result = await asked(query, 'AskUserQuestion', input, answered(input));
      return say(query, String(result.updatedInput?.answers?.['Red or blue?'] || 'nothing').toLowerCase());
    }
    if (/^Plan how/.test(text)) {
      for (let round = 0; round < 2; round += 1) {
        const result = await asked(query, 'ExitPlanMode', { plan: '1. Append one line to note.txt.' }, given => ({ output: given.behavior === 'allow' ? 'User has approved your plan. You can now start coding.\nThe plan: append one line.' : `The user did not approve the plan. ${given.message || ''}` }));
        if (result.behavior !== 'allow') continue;
        const mode = result.updatedPermissions?.find(update => update.type === 'setMode')?.mode;
        if (mode) emit(query, { type: 'system', subtype: 'status', status: null, permissionMode: mode });
        break;
      }
      return say(query, 'The plan is settled.');
    }
    if (/^(Count from|Write the numbers)/.test(text)) {
      me.interrupted = false;
      query.stream(['1\n', '2\n']);
      const limit = /^Write/.test(text) ? 100 : 8;
      for (let i = 0; i < limit && !me.interrupted && !query.closed; i += 1) await sleep(100);
      return say(query, me.interrupted ? 'Stopped.' : 'done');
    }
    // One call of each kind that an opened line draws in words, a line of text between them so that they are not folded.
    if (/^Look around/.test(text)) {
      const prompt = Array.from({ length: 9 }, (_, i) => `Point ${i + 1}: read the release notes and say what changed for the person.`).join('\n');
      const calls = [
        ['Grep', { pattern: 'build', path: query.options.cwd, output_mode: 'content', '-i': true, '-C': 2 }, 'note.txt:1:build'],
        ['Glob', { pattern: '**/*.js' }, 'a.js\nb.js'],
        ['WebFetch', { url: 'https://example.com/notes', prompt }, 'The notes list two changes.'],
        ['WebSearch', { query: 'release notes', allowed_domains: ['example.com'] }, 'One result.'],
        ['TodoWrite', { todos: [{ content: 'Read the notes', status: 'completed', activeForm: 'Reading' }, { content: 'Write the summary', status: 'in_progress', activeForm: 'Writing' }, { content: 'Send it', status: 'pending', activeForm: 'Sending' }] }, 'Todos have been modified successfully.'],
        ['mcp__docs__search', { query: 'notes', limit: 3 }, 'Nothing found.'],
      ];
      for (const [name, input, output] of calls) { tool(query, name, input, output); say(query, `Looked with ${name.replace('mcp__docs__', '')}.`); }
      return say(query, 'Looked around.');
    }
    if (/^Delegate (one|two) /.test(text)) {
      const two = /^Delegate two /.test(text);
      await delegate(query, two ? ['Find the build script', 'List the test files'] : ['Find the build script']);
      return say(query, two ? 'Both sub-agents are done.' : 'The sub-agent is done.');
    }
    if (/^Check three/.test(text)) {
      for (const name of ['one.txt', 'two.txt', 'three.txt']) tool(query, 'Read', { file_path: path.join(query.options.cwd, name) }, 'ok');
      return say(query, 'Checked.');
    }
    if (/secret word of the attached/.test(text)) return say(query, 'kumquat');
    if (/note\.txt/.test(text)) {
      const file = path.join(query.options.cwd, 'note.txt');
      let known = false;
      try { known = fs.readFileSync(fileOf(query, me.id), 'utf8').includes('tool_result'); } catch { /* a new conversation */ }
      const word = fs.readFileSync(file, 'utf8').split(/\s+/)[0];
      if (/^Read/.test(text)) tool(query, 'Read', { file_path: file }, fs.readFileSync(file, 'utf8'));
      return say(query, /^Read/.test(text) || known ? word : 'I do not know.');
    }
    return say(query, /queued/.test(text) ? 'queued' : 'hello');
  }

  // A message handed over while a turn runs, as Claude Code writes it down: an `attachment` of type queued_command, never a `user` entry.
  function recordQueued(query, message) {
    const me = state.get(query);
    const uuid = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    fs.appendFileSync(fileOf(query, me.id), `${JSON.stringify({ uuid, parentUuid: me.last, isSidechain: false, type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: message.message.content, source_uuid: message.uuid, rowSource: 'local', timestamp }, cwd: query.options.cwd, sessionId: me.id, timestamp })}\n`);
    me.last = uuid;
  }

  async function turn(query, message) {
    const me = state.get(query);
    const content = message.message.content;
    const text = typeof content === 'string' ? content : content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (!me.started) { me.started = true; query.init({ session_id: me.id }); }
    query.state('running');
    await hook(query, 'start');
    await listener(query, { hook_event_name: 'UserPromptSubmit', prompt: text });
    await reply(query, text, message);
    query.result({ session_id: me.id, total_cost_usd: 0.01, duration_ms: 100, usage: { input_tokens: 5, output_tokens: 5 }, modelUsage: { fake: { inputTokens: 5 * (me.turns = (me.turns || 0) + 1), outputTokens: 5 * me.turns } } });
    // The SDK's suggested next message follows the result, only when it was asked for.
    if (query.options.promptSuggestions && /suggest|what is in the first one/i.test(text)) query.emit({ type: 'prompt_suggestion', session_id: me.id, suggestion: 'Now run the tests too' });
    await hook(query, 'stop');
    await listener(query, { hook_event_name: 'Stop' });
    query.state('idle');
  }

  const liveTasks = query => emit(query, { type: 'system', subtype: 'background_tasks_changed', tasks: [...state.get(query).tasks.keys()].map(id => ({ task_id: id, task_type: 'local_bash', description: 'command' })) });
  // The process group of one background command ends.
  function endTask(me, id) {
    const child = me.tasks.get(id);
    if (child?.pid && child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* ended */ } }
    me.tasks.delete(id);
  }

  sdk.onMessage = (query, message) => {
    let me = state.get(query);
    if (!me) {
      me = { chain: Promise.resolve(), id: query.options.sessionId || query.options.resume, last: null, interrupted: false, started: false, tasks: new Map() };
      try { me.last = JSON.parse(fs.readFileSync(fileOf(query, me.id), 'utf8').trim().split('\n').pop()).uuid || null; } catch { /* no transcript yet */ }
      state.set(query, me);
      const { interrupt, stopTask, close, setPermissionMode } = query;
      // As the real one: without the per-task stop declared, an interrupt ends the background tasks too.
      query.interrupt = async () => {
        me.interrupted = true;
        if (!query.options.perTaskStopAffordance) for (const id of [...me.tasks.keys()]) endTask(me, id);
        await interrupt();
      };
      query.stopTask = async id => { endTask(me, id); await stopTask(id); liveTasks(query); };
      query.close = () => { for (const id of [...me.tasks.keys()]) endTask(me, id); close(); };
      query.setPermissionMode = async mode => { await setPermissionMode(mode); emit(query, { type: 'system', subtype: 'status', status: null, permissionMode: mode }); };
    }
    // "By the way ..." during a turn is taken into that turn; anything else waits for its own.
    // An appended message (`shouldQuery: false`) is written down and gets a result without a turn.
    if (message.shouldQuery === false) {
      me.chain = me.chain.then(() => {
        record(query, 'user', message.message.content, message.uuid ? { uuid: message.uuid } : {});
        if (message.uuid) me.last = message.uuid;
        query.result({ session_id: me.id, num_turns: 0, total_cost_usd: 0 });
      });
      return;
    }
    if (me.busy && JSON.stringify(message.message.content).includes('By the way')) { recordQueued(query, message); return; }
    me.chain = me.chain.then(async () => { me.busy = true; try { await turn(query, message); } finally { me.busy = false; } }).catch(error => console.warn(`[fake claude] ${error.message}`));
  };
  return sdk;
}

module.exports = { createFakePerson };
