'use strict';
// Commands to assignees ("Delivery" in docs/design/attention-assignees.md): the command is recorded in T-Attention (a new task, or an instruction on
// a task), sent into the assignee's session with the message service of `tcli session` (services/session-messages.js), and marked sent when the
// session has it. This engine keeps the message runs; the task lives here or on the main engine (createItemsPort).
const { AttentionError } = require('./attention');
const { commandFields, newTaskMessage, instructionMessage, answerMessage, sendBackMessage, personMessage, handoutText, TEXT_MAX } = require('../lib/assignee-command');
const { PERSON_LIMITS, WAIT_MAX_MIN } = require('./session-messages');

const SEND_WAIT_MS = 2000; // an idle session has the text by then; anything else is followed with GET /assignees/runs/:runId
const MESSAGE_MAX = 6000; // the command and its frame
const MAX_RECORDS = 500;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const invalid = message => new AttentionError('VALIDATION_FAILED', message);
const fault = (code, message, statusCode) => new AttentionError(code, message, statusCode);

// The task operations of a command, on this engine's store or, while another engine is the main one, through it (main.handle runs the same routes there).
// session(assigneeId): the assignee's session now, for join and split.
function createItemsPort({ service, main = () => null, instance = () => null, session = () => null }) {
  const through = () => { const current = main(); return current && current.mode() === 'through' ? current : null; };
  const call = async (method, path, body) => {
    const answer = await through().handle({ method, path, body });
    if (answer.status >= 400) {
      const given = answer.body || {};
      throw new AttentionError(given.error || 'INTERNAL_ERROR', given.message || 'The main engine refused the request', answer.status);
    }
    return answer.body;
  };
  const sessionOf = id => (id ? session(id) : null);
  return {
    // The open tasks, and a note on one (the steward's commands).
    list: async () => (through() ? (await call('GET', '/')).items : service.list({ limit: 1000 })),
    // The engine that holds the tasks: a `tagent` without an engine means a session there.
    home: () => (through() ? through().status().instance_id : instance()),
    say: async (id, data) => (through() ? call('POST', `/${id}/say/record`, data) : service.addSaid(id, data, { actor: 'user' })),
    handout: async (id, data) => (through() ? call('POST', `/${id}/handout/record`, data) : service.handout(id, data, { actor: 'user' })),
    undoHandout: async (id, undo) => (through() ? call('POST', `/${id}/handout/record/remove`, { undo }) : service.undoHandout(id, undo)),
    async get(id) {
      try {
        if (through()) return (await call('GET', `/${id}`)).item;
        const item = service.get(id);
        if (item) return item;
      } catch (error) { if (error.statusCode !== 404) throw error; }
      throw fault('ITEM_NOT_FOUND', 'Task not found', 404);
    },
    create: async body => (through() ? call('POST', '/', body) : service.create(body, { actor: 'user', defaultSource: 'user' })),
    patch: async (id, body) => (through() ? call('PATCH', `/${id}`, body) : service.update(id, body, { actor: 'user' })),
    remove: async id => (through() ? call('DELETE', `/${id}`) : service.remove(id, { actor: 'user', children: 'lift' })),
    addInstruction: async (id, data) => (through() ? call('POST', `/${id}/instructions`, data) : service.addInstruction(id, data, { actor: 'user' })),
    setInstructionSent: async (id, event, sent) => (through() ? call('POST', `/${id}/instructions/${event}`, { sent_at: sent }) : service.setInstructionSent(id, event, sent)),
    removeInstruction: async (id, event, undo) => (through() ? call('POST', `/${id}/instructions/${event}/remove`, { undo }) : service.removeInstruction(id, event, undo)),
    async join(id, into, actor) {
      if (through()) return call('POST', `/${id}/join`, { into });
      const source = service.get(id);
      return service.joinCommand(id, into, { actor, instance: instance(), session: sessionOf(source && source.context && source.context.assignee) });
    },
    async split(id, event, actor) {
      if (through()) return call('POST', `/${id}/split`, { event });
      const found = (service.events(id) || []).find(entry => entry.id === event);
      return service.splitInstruction(id, event, { actor, session: sessionOf(found && found.data && found.data.assignee) });
    },
  };
}

function createAttentionCommands({ assignees, messages, items, now = () => new Date(), log = console }) {
  const store = () => (typeof assignees === 'function' ? assignees() : assignees);
  const service = () => (typeof messages === 'function' ? messages() : messages);
  // run id -> what the run recorded: { filed, itemId, eventId, undo, command, resend, ended }. Lost at a restart, as the runs are.
  const records = new Map();
  const remember = (runId, record) => {
    records.set(runId, record);
    for (const [id, old] of records) { if (records.size <= MAX_RECORDS) break; if (old.ended) records.delete(id); }
  };

  const targetOf = assignee => `${assignee.session.instance}/${assignee.session.task}:${assignee.session.terminal}`;
  const tagentOf = assignee => ({ task_id: String(assignee.session.task), terminal_id: assignee.session.terminal, instance: assignee.session.instance });
  const optionsOf = (header, record) => ({
    origin: header, note: 'Command from the user (T-Attention)', textMax: MESSAGE_MAX, live: true, limits: PERSON_LIMITS,
    ...(record ? {
      onEnd: view => {
        record.ended = true;
        return view.state === 'sent' ? markSent(record) : undefined;
      },
    } : {}),
  });
  // The session has the text: written where the command is now (join and split move it). A failure leaves the command as not sent.
  async function markSent(record) {
    const sent = now().toISOString();
    record.command = { ...record.command, sent_at: sent };
    try {
      if (record.filed !== 'joined') await items.patch(record.itemId, { context: { command: record.command } });
      else if (record.eventId !== null) await items.setInstructionSent(record.itemId, record.eventId, sent);
    } catch (error) { log.warn(`T-Attention: a delivered command was not marked sent: ${error.message}`); }
  }
  const sendBody = (assignee, body) => ({ target: targetOf(assignee), text: body, wait_min: WAIT_MAX_MIN });
  // The session of a task: its assignee's, while that assignee exists, else its own.
  function sessionTarget(item) {
    const context = item.context || {};
    const assignee = context.assignee ? store().get(context.assignee) : null;
    if (assignee) return { assignee, target: targetOf(assignee) };
    const tagent = context.tagent;
    if (!tagent || !tagent.task_id || !tagent.terminal_id) throw fault('NO_SESSION', 'This task has no session to tell.', 409);
    const engine = tagent.instance || items.home();
    return { assignee: null, target: `${engine ? `${engine}/` : ''}${tagent.task_id}:${tagent.terminal_id}` };
  }
  // Sends and answers { run_id, state, reason? } after at most SEND_WAIT_MS; `failed` takes back what was recorded when the delivery cannot start.
  async function deliver(who, assignee, message, record, failed, target = null) {
    let run;
    try { run = await service().send(who, target ? { target, text: message.body, wait_min: WAIT_MAX_MIN } : sendBody(assignee, message.body), optionsOf(message.header, record)); } catch (error) {
      try { await failed(); } catch (undoError) { log.warn(`T-Attention: a command that was not sent was not removed: ${undoError.message}`); }
      throw error;
    }
    remember(run.run_id, record);
    let status = null;
    try { status = await service().status(who, run.run_id, SEND_WAIT_MS); } catch { status = null; }
    return { run_id: run.run_id, state: status ? status.state : run.state, ...(status && status.reason ? { reason: status.reason } : {}) };
  }

  function readCommand(assignee, body) {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const text = typeof given.text === 'string' ? given.text.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim() : '';
    if (!text || text.length > TEXT_MAX) throw invalid(`text is 1 to ${TEXT_MAX} characters`);
    const tag = given.tag === undefined || given.tag === null || given.tag === '' ? null : given.tag;
    if (tag !== null && !assignee.tags.includes(tag)) throw invalid('tag is not one of the assignee\'s tags');
    const via = given.via === undefined ? 'text' : given.via;
    if (via !== 'text' && via !== 'voice') throw invalid("via must be 'text' or 'voice'");
    const to = given.to === undefined ? 'auto' : given.to;
    let into = null;
    if (to !== 'auto' && to !== 'new') {
      into = to && typeof to === 'object' ? Number(to.item) : NaN;
      if (!Number.isSafeInteger(into) || into < 1) throw invalid("to must be 'auto', 'new' or { item: <task id> }");
    }
    return { text, tag, via, auto: to === 'auto', into };
  }

  // The best view of a task after the send: the stored one, or the one the write answered (the main engine may be away).
  const reread = async (id, fallback) => { try { return await items.get(id); } catch { return fallback; } };

  // by: 'steward' when the steward passes the person's text on: recorded, and said in the line the session gets.
  async function command(who, assigneeId, body, { by = null } = {}) {
    const assignee = store().need(assigneeId);
    const { text, tag, via, auto, into } = readCommand(assignee, body);
    const check = message => service().check(who, sendBody(assignee, message.body), optionsOf(message.header, null));
    if (into === null) {
      const frame = id => newTaskMessage({ name: assignee.name, tag, id, text, auto, by });
      await check(frame(0));
      const fields = commandFields(text);
      const context = { tag, via, auto, sent_at: null, text, ...(by ? { by } : {}) };
      const made = await items.create({
        title: fields.title, ...(fields.notes ? { notes: fields.notes } : {}), status: 'working', source: 'user',
        context: { assignee: assignee.id, tagent: tagentOf(assignee), command: context },
      });
      const record = { filed: 'new', itemId: made.id, eventId: null, undo: null, command: context, ended: false };
      const run = await deliver(who, assignee, frame(made.id), record, () => items.remove(made.id));
      return { filed: 'new', item: await reread(made.id, made), event: null, auto, run };
    }
    const target = await items.get(into);
    const message = instructionMessage({ name: assignee.name, tag, id: target.id, title: target.title, text, by });
    await check(message);
    const added = await items.addInstruction(target.id, { text, tag, via, assignee: assignee.id, sent_at: null, ...(by ? { by } : {}) });
    const record = { filed: 'joined', itemId: target.id, eventId: added.event, undo: added.undo, command: { tag, via, auto: false, sent_at: null, text, ...(by ? { by } : {}) }, ended: false };
    const run = await deliver(who, assignee, message, record, () => items.removeInstruction(target.id, added.event, added.undo));
    return { filed: 'joined', item: await reread(target.id, added.item), event: added.event, auto: false, run };
  }

  function readSay(body) {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    let text = '';
    if (given.text !== undefined && given.text !== null) {
      if (typeof given.text !== 'string') throw invalid('text must be text');
      text = given.text.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();
      if (text.length > TEXT_MAX) throw invalid(`text is 1 to ${TEXT_MAX} characters`);
    }
    const option = given.option === undefined || given.option === null ? null : given.option;
    if (option !== null && (!Number.isSafeInteger(option) || option < 0)) throw invalid('option is the number of one of the options');
    if (!text && option === null) throw invalid('Give a text or an option');
    const via = given.via === undefined ? 'text' : given.via;
    if (via !== 'text' && via !== 'voice') throw invalid("via must be 'text' or 'voice'");
    return { text, option, via, sendBack: given.send_back === true };
  }

  // POST /:id/say: an answer to the stored ask, a report sent back, or an instruction; recorded, then sent into the task's session.
  async function say(who, id, body) {
    const { text, option, via, sendBack } = readSay(body);
    const item = await items.get(id);
    const ask = item.status === 'waiting_user' ? (item.context || {}).ask || null : null;
    const chosen = option === null ? null : ask && ask.options[option];
    if (option !== null && !chosen) throw invalid('option is not one of the options of the question');
    const kind = ask ? 'answer' : sendBack && item.status === 'review' ? 'send_back' : 'instruction';
    const words = chosen ? (text ? `${chosen.label}\n${text}` : chosen.label) : text;
    const { assignee, target } = sessionTarget(item);
    const frame = { id: item.id, title: item.title, text: words };
    const message = kind === 'answer' ? answerMessage({ ...frame, question: ask.question })
      : kind === 'send_back' ? sendBackMessage(frame)
        : assignee ? instructionMessage({ ...frame, name: assignee.name }) : personMessage(frame);
    await service().check(who, { target, text: message.body, wait_min: WAIT_MAX_MIN }, optionsOf(message.header, null));
    const added = await items.say(item.id, { kind, text: words, option, via, assignee: assignee ? assignee.id : null, ask: ask ? ask.id : null });
    const record = { filed: 'joined', itemId: item.id, eventId: added.event, undo: added.undo, command: { tag: null, via, auto: false, sent_at: null, text: words }, ended: false };
    const run = await deliver(who, assignee, message, record, () => items.removeInstruction(item.id, added.event, added.undo), target);
    return { kind, item: await reread(item.id, added.item), event: added.event, run };
  }

  // POST /:id/handout: a task that has no session becomes a command task of the assignee.
  async function handout(who, id, body, { by = null } = {}) {
    const assigneeId = body && typeof body.assignee === 'string' ? body.assignee : '';
    const assignee = store().need(assigneeId);
    const item = await items.get(id);
    const context = item.context || {};
    if (context.tagent || context.assignee) throw fault('HAS_SESSION', 'This task already has a session', 409);
    const text = handoutText(item.title, item.notes);
    const message = newTaskMessage({ name: assignee.name, id: item.id, text, by });
    await service().check(who, sendBody(assignee, message.body), optionsOf(message.header, null));
    const command = { tag: null, via: 'text', auto: false, sent_at: null, text, ...(by ? { by } : {}) };
    const made = await items.handout(item.id, { assignee: assignee.id, tagent: tagentOf(assignee), command });
    const record = { filed: 'handout', itemId: item.id, eventId: null, undo: made.undo, command, ended: false };
    const run = await deliver(who, assignee, message, record, () => items.undoHandout(item.id, made.undo));
    return { item: await reread(item.id, made.item), run };
  }

  // A message into a session with no task written for it (the wake-ups of the steward, services/attention-steward.js): `header` is the line in front,
  // or none (the text goes as it is). Its run is followed, and cancelled while it waits, like the others'.
  // `about`: { item, via } when the text is a question about a task. It is noted on that task once the message is accepted, and the note is taken away
  // when the message is undone or ends without reaching the session.
  async function post(who, { target, header = null, text, about = null }) {
    const record = { filed: 'message', resend: true, ended: false };
    let noted = null;
    let lost = false;
    record.takeBack = async () => {
      lost = true;
      if (noted === null) return;
      const event = noted;
      noted = null;
      try { await items.removeInstruction(about.item, event, null); } catch (error) { log.warn(`T-Attention: a question that was not sent was not removed: ${error.message}`); }
    };
    const body = { target, text, wait_min: WAIT_MAX_MIN, ...(header ? {} : { plain: true }) };
    const options = { ...(header ? { origin: header } : {}), note: 'Message of T-Attention', textMax: MESSAGE_MAX, live: true, limits: PERSON_LIMITS, onEnd: view => { record.ended = true; return view && view.state !== 'sent' ? record.takeBack() : undefined; } };
    const run = await service().send(who, body, options);
    remember(run.run_id, record);
    if (about && !lost) {
      try {
        const added = await items.addInstruction(about.item, { to: 'steward', text, via: about.via });
        noted = added.event;
        if (lost) await record.takeBack(); // it ended while the note was written
      } catch (error) { log.warn(`T-Attention: a question to the steward was not noted on its task: ${error.message}`); }
    }
    let status = null;
    try { status = await service().status(who, run.run_id, SEND_WAIT_MS); } catch { status = null; }
    return { run_id: run.run_id, state: status ? status.state : run.state, ...(status && status.reason ? { reason: status.reason } : {}) };
  }

  const runMissing = () => fault('RUN_NOT_FOUND', 'No such message run (it ended more than an hour ago, or T-Agent restarted)', 404);
  async function run(who, runId, wait) {
    const found = await service().status(who, runId, wait * 1000);
    if (!found) throw runMissing();
    return found;
  }
  const alreadySent = () => fault('ALREADY_SENT', 'The session already has the text', 409);
  async function undo(who, body) {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    if (typeof given.run_id !== 'string' || !given.run_id) throw invalid('run_id names the delivery to undo');
    const record = records.get(given.run_id);
    let status = record ? await service().status(who, given.run_id, 0) : null;
    if (!status) throw runMissing();
    if (status.state === 'waiting') status = await service().cancel(who, given.run_id);
    if (status && status.state === 'sent') throw alreadySent();
    if (!status || status.state === 'waiting') throw fault('CANCEL_UNCONFIRMED', 'The other engine did not confirm the cancel in time; try again', 503);
    records.delete(given.run_id);
    if (record.takeBack) await record.takeBack();
    // A second sending of a task that was not delivered: only the sending stops, the task stays.
    if (record.resend) return { ok: true };
    if (record.filed === 'new') await items.remove(record.itemId);
    else if (record.filed === 'handout') await items.undoHandout(record.itemId, record.undo);
    else await items.removeInstruction(record.itemId, record.eventId, record.undo);
    return { ok: true };
  }

  async function join(id, body, actor) {
    const into = Number(body && body.into);
    if (!Number.isSafeInteger(into) || into < 1) throw invalid('into names the task to add to');
    const result = await items.join(id, into, actor);
    for (const record of records.values()) {
      if (record.filed !== 'joined' && record.itemId === id) Object.assign(record, { filed: 'joined', itemId: into, eventId: result.event, undo: result.undo, resend: false });
    }
    return result;
  }
  async function split(id, body, actor) {
    const event = Number(body && body.event);
    if (!Number.isSafeInteger(event) || event < 1) throw invalid('event names the instruction');
    const result = await items.split(id, event, actor);
    for (const record of records.values()) {
      if (record.filed === 'joined' && record.eventId === event) {
        Object.assign(record, { filed: 'new', itemId: result.item.id, eventId: null, undo: null, command: { ...record.command, auto: false } });
      }
    }
    return result;
  }

  async function resend(who, id) {
    const item = await items.get(id);
    const context = item.context || {};
    if (!context.command) throw fault('NOT_A_COMMAND', 'This task was not made by a command', 409);
    if (context.command.sent_at) throw alreadySent();
    for (const [runId, record] of records) {
      if (!record.ended && record.filed !== 'joined' && record.itemId === id) {
        const status = await service().status(who, runId, 0);
        if (status && status.state === 'waiting') return { run: { run_id: runId, state: 'waiting' } };
      }
    }
    const assignee = store().need(context.assignee);
    const command = context.command;
    const text = command.text || item.notes || item.title;
    const message = newTaskMessage({ name: assignee.name, tag: command.tag, id: item.id, text, auto: command.auto, by: command.by });
    await service().check(who, sendBody(assignee, message.body), optionsOf(message.header, null));
    // The assignee may have another session now: the task is that session's from here on.
    await items.patch(item.id, { context: { tagent: tagentOf(assignee) } });
    const record = { filed: 'new', itemId: item.id, eventId: null, undo: null, command: { ...command, text }, resend: true, ended: false };
    return { run: await deliver(who, assignee, message, record, async () => {}) };
  }

  return { command, say, handout, post, run, undo, join, split, resend, items };
}

let shared = null;
function getAttentionCommands() {
  if (shared) return shared;
  const assignees = () => require('./attention-assignees').getAttentionAssignees();
  shared = createAttentionCommands({
    assignees,
    messages: () => require('./session-messages').getSessionMessages(),
    items: createItemsPort({
      service: require('./attention').defaultService(),
      main: () => require('./attention-main').getAttentionMain(),
      instance: () => require('./engine-identity').getEngineIdentity().engine_id,
      session: id => { const found = assignees().get(id); return found ? found.session : null; },
    }),
  });
  return shared;
}

module.exports = { createAttentionCommands, createItemsPort, getAttentionCommands };
