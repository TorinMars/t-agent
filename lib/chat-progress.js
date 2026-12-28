'use strict';
// What a chat session has used and is working on ("Usage", "To-do list and background tasks" in docs/design/claude-chat.md), taken from the SDK's
// messages: the totals of the conversation, the last turn, the to-do list and the background tasks. Pure; the host keeps one per session.
const MAX_TASKS = 50;
const MAX_WAITING = 20; // reports of a task the SDK has not named yet
const SAME_REPORT_MS = 30_000; // the same numbers again are news only this long after (they keep "not updated" away)
const num = value => (Number.isFinite(value) ? value : 0);
const costOf = value => (Number.isFinite(value) && value > 0 ? value : null);

// ---- usage ----
const emptyTotals = () => ({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: null, turns: 0, duration_ms: 0 });

// `saved` is what an earlier server process kept. A result carries running totals of its process; a resumed process may or may not carry the earlier
// turns: it does when its first total is not below what is known, else the earlier ones are added.
function createUsage(saved = null) {
  let session = { ...emptyTotals(), ...((saved && saved.session) || {}) };
  let last = (saved && saved.last_turn) || null;
  let base = null; // of this process: what to add to its totals
  let previous = { ...session };
  const sum = models => {
    const total = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
    for (const model of Object.values(models || {})) {
      total.input_tokens += num(model.inputTokens);
      total.output_tokens += num(model.outputTokens);
      total.cache_read_tokens += num(model.cacheReadInputTokens);
      total.cache_write_tokens += num(model.cacheCreationInputTokens);
    }
    return total;
  };
  const size = totals => totals.input_tokens + totals.output_tokens + totals.cache_read_tokens + totals.cache_write_tokens;
  return {
    view: () => ({ session: { ...session }, last_turn: last ? { ...last } : null }),
    processStarted() { base = null; previous = { ...session }; },
    reset() { session = emptyTotals(); previous = { ...session }; last = null; base = null; },
    result(message) {
      const turn = message.usage || {};
      const totals = message.modelUsage && Object.keys(message.modelUsage).length ? sum(message.modelUsage) : null;
      const cost = num(message.total_cost_usd);
      if (base === null) {
        const carried = totals ? size(totals) >= size(previous) : cost >= num(previous.cost_usd);
        base = carried ? emptyTotals() : { ...previous };
      }
      const next = { ...session, turns: session.turns + 1, duration_ms: session.duration_ms + num(message.duration_ms) };
      for (const key of ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens']) {
        next[key] = totals ? base[key] + totals[key] : session[key] + num(turn[{ input_tokens: 'input_tokens', output_tokens: 'output_tokens', cache_read_tokens: 'cache_read_input_tokens', cache_write_tokens: 'cache_creation_input_tokens' }[key]]);
      }
      next.cost_usd = costOf(num(base.cost_usd) + cost);
      const spent = costOf(num(next.cost_usd) - num(session.cost_usd));
      last = {
        input_tokens: num(turn.input_tokens), output_tokens: num(turn.output_tokens), cache_read_tokens: num(turn.cache_read_input_tokens),
        cache_write_tokens: num(turn.cache_creation_input_tokens), cost_usd: spent, duration_ms: num(message.duration_ms),
      };
      session = next;
    },
  };
}

// ---- the to-do list ----
const STATUSES = new Set(['pending', 'in_progress', 'completed']);
const blocksOf = message => (message && message.message && Array.isArray(message.message.content) ? message.message.content : []);

// Claude Code keeps the list with TodoWrite (the whole list each time) or with TaskCreate / TaskUpdate / TaskList (one entry each). `message` is an
// `assistant` or `user` message of the main thread, live or from the transcript. -> the list after it, or null when it did not change.
function createTodos() {
  let list = [];
  const calls = new Map(); // tool_use id -> { name, input }
  const text = () => JSON.stringify(list);
  let held = null; // the messages read while the list of the file was still on its way
  return {
    list: () => list.map(item => ({ ...item })),
    reset() { list = []; calls.clear(); held = null; },
    // hold() before the file is read; seed(list of the file) then puts what was read meanwhile on top. No seed after a reset. -> whether it changed.
    hold() { held = []; },
    seed(saved) {
      if (!held) return false;
      const meanwhile = held;
      held = null;
      const before = text();
      list = saved.map(item => ({ ...item }));
      calls.clear();
      for (const message of meanwhile) this.read(message);
      return text() !== before;
    },
    read(message) {
      if (!message || message.parent_tool_use_id) return null;
      if (held && held.length < 500) held.push(message);
      const before = text();
      if (message.type === 'assistant') {
        for (const block of blocksOf(message)) {
          if (!block || block.type !== 'tool_use' || !block.input) continue;
          if (block.name === 'TodoWrite' && Array.isArray(block.input.todos)) {
            list = block.input.todos.filter(item => item && STATUSES.has(item.status))
              .map((item, index) => ({ id: String(index + 1), content: String(item.content || ''), status: item.status, ...(item.activeForm ? { active_form: String(item.activeForm) } : {}) }));
          } else if (block.name === 'TaskCreate' || block.name === 'TaskUpdate') {
            calls.set(block.id, { name: block.name, input: block.input });
            if (calls.size > 200) calls.delete(calls.keys().next().value);
          }
        }
      } else if (message.type === 'user') {
        const output = message.tool_use_result;
        for (const block of blocksOf(message)) {
          if (!block || block.type !== 'tool_result') continue;
          if (output && Array.isArray(output.tasks) && output.tasks.every(item => item && item.subject !== undefined)) {
            list = output.tasks.filter(item => STATUSES.has(item.status)).map(item => ({ id: String(item.id), content: String(item.subject), status: item.status }));
          }
          const call = calls.get(block.tool_use_id);
          if (!call) continue;
          calls.delete(block.tool_use_id);
          if (block.is_error || (output && output.success === false)) continue;
          if (call.name === 'TaskCreate') {
            const made = (output && output.task) || {};
            const id = String(made.id || list.length + 1);
            list = [...list.filter(item => item.id !== id), { id, content: String(made.subject || call.input.subject || ''), status: 'pending', ...(call.input.activeForm ? { active_form: String(call.input.activeForm) } : {}) }];
          } else {
            const id = String(call.input.taskId);
            if (call.input.status === 'deleted') list = list.filter(item => item.id !== id);
            else list = list.map(item => (item.id !== id ? item : {
              ...item, ...(STATUSES.has(call.input.status) ? { status: call.input.status } : {}), ...(call.input.subject ? { content: String(call.input.subject) } : {}),
              ...(call.input.activeForm ? { active_form: String(call.input.activeForm) } : {}),
            }));
          }
        }
      }
      return text() === before ? null : this.list();
    },
  };
}

// ---- background tasks and sub-agents ----
// Beside what `task_*` says: a sub-agent's type (`agent_type`) and tokens (`tokens`, the SDK's `usage.total_tokens`); `monitor` for a task of the Monitor
// tool, which the SDK reports as a plain command (`task_type: 'local_bash'`), told by the call that started it (`note`); a monitor's last event
// (`last_event_at`, `event`). A field that is not known is not there.
function createTasks(now = Date.now) {
  const tasks = new Map();
  const monitorCalls = new Set(); // tool_use ids of Monitor calls
  const tokensOf = usage => (usage && usage.total_tokens > 0 ? usage.total_tokens : undefined);
  const view = () => [...tasks.values()].map(item => ({ ...item }));
  const set = (id, patch) => {
    const had = tasks.get(id);
    const next = { id, tool_use_id: null, type: null, description: '', status: 'running', background: false, output_file: null, summary: null, started_at: now(), ended_at: null, ...had, ...patch };
    if (next.status !== 'running' && next.status !== 'pending' && next.status !== 'paused' && !next.ended_at) next.ended_at = now();
    if (had && JSON.stringify(had) === JSON.stringify(next)) return null;
    tasks.set(id, next);
    while (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value);
    return view();
  };
  const given = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== ''));
  const waiting = new Map(); // id -> a progress report that came before the task
  return {
    list: view,
    reset() { tasks.clear(); monitorCalls.clear(); waiting.clear(); },
    // What a command said of itself (`tcli progress`, "Progress of a long command" in docs/design/claude-chat.md): `progress` as `cleanProgress` made it,
    // for the background command whose task id is `id`. -> the list when it changed, else null.
    progress(id, progress) {
      const next = { ...progress, at: now() };
      const task = tasks.get(id);
      if (!task) {
        waiting.delete(id);
        waiting.set(id, next);
        while (waiting.size > MAX_WAITING) waiting.delete(waiting.keys().next().value);
        return null;
      }
      const { at, ...had } = task.progress || {};
      const { at: atNext, ...rest } = next;
      if (task.progress && JSON.stringify(had) === JSON.stringify(rest) && atNext - at < SAME_REPORT_MS) return null;
      return set(id, { progress: next });
    },
    output: id => (tasks.get(id) || {}).output_file || null,
    // An `assistant` message, of the main thread or of a sub-agent: its Monitor calls, which come before their `task_started`.
    note(message) {
      for (const block of blocksOf(message)) {
        if (!block || block.type !== 'tool_use' || block.name !== 'Monitor') continue;
        monitorCalls.add(block.id);
        if (monitorCalls.size > 200) monitorCalls.delete(monitorCalls.values().next().value);
      }
    },
    // The ids of the monitors that run.
    monitors: () => [...tasks.values()].filter(item => item.monitor && item.status === 'running').map(item => item.id),
    // A monitor's output line reached the conversation at `at` (ms). -> the list when it changed, else null.
    event(id, at) {
      const task = tasks.get(id);
      if (!task || !task.monitor || !Number.isFinite(at) || at <= (task.last_event_at || 0)) return null;
      return set(id, { last_event_at: at });
    },
    // A `system` message -> the list when it changed, else null.
    read(message) {
      const id = message.task_id;
      switch (message.subtype) {
        case 'task_started':
          if (message.ambient || message.skip_transcript) return null;
          const early = waiting.get(id);
          waiting.delete(id);
          return set(id, given({ tool_use_id: message.tool_use_id, type: message.task_type || message.subagent_type, agent_type: message.subagent_type, monitor: monitorCalls.has(message.tool_use_id) || undefined, description: message.description, background: message.is_backgrounded, status: 'running', progress: early }));
        case 'task_progress':
          return tasks.has(id) ? set(id, given({ description: message.description, summary: message.summary, agent_type: message.subagent_type, tokens: tokensOf(message.usage) })) : null;
        case 'task_updated': {
          const patch = message.patch || {};
          return tasks.has(id) ? set(id, given({ status: patch.status, description: patch.description, background: patch.is_backgrounded, summary: patch.error })) : null;
        }
        case 'task_notification':
          return tasks.has(id) || !message.skip_transcript ? set(id, given({ tool_use_id: message.tool_use_id, status: message.status, summary: message.summary, output_file: message.output_file, tokens: tokensOf(message.usage) })) : null;
        default:
          return null;
      }
    },
    // The process ended: what still ran is over.
    ended() {
      let changed = false;
      for (const [id, item] of tasks) {
        if (item.status === 'running' || item.status === 'pending' || item.status === 'paused') { tasks.set(id, { ...item, status: 'stopped', ended_at: now() }); changed = true; }
      }
      return changed ? view() : null;
    },
  };
}

// ---- progress of a long command ----
const LINE_BREAKS = /[\u0000-\u001f\u007f-\u009f]+/g;
const whole = (value, max = 1e9) => (Number.isInteger(value) && value >= 0 && value <= max ? value : undefined);
// A report's body -> what is kept, or null when it has no usable "done of total". `clean` masks secrets in the words (they are shown on the page).
function cleanProgress(body, clean = text => text) {
  const input = body && typeof body === 'object' ? body : {};
  const total = whole(input.total);
  const done = whole(input.done);
  if (!total || done === undefined) return null;
  const line = (value, max) => (typeof value === 'string' ? clean(value.replace(LINE_BREAKS, ' ')).trim().slice(0, max) : '');
  const lines = (value, count) => (Array.isArray(value) ? value.slice(0, count).map(item => line(item, 200)).filter(Boolean) : []);
  const out = { done: Math.min(done, total), total };
  const failed = whole(input.failed);
  const eta = whole(input.eta_seconds, 1e7);
  const label = line(input.label, 40);
  const fails = lines(input.fails, 10);
  const running = lines(input.running, 5);
  if (failed !== undefined) out.failed = failed;
  if (eta !== undefined) out.eta_seconds = eta;
  if (label) out.label = label;
  if (fails.length) out.fails = fails;
  if (running.length) out.running = running;
  return out;
}

module.exports = { createUsage, createTodos, createTasks, cleanProgress };
