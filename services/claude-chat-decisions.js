'use strict';
// The decisions that wait for the person in a Claude chat ("Storage" in docs/design/claude-chat-decisions.md): table claude_chat_decisions (db/index.js),
// deleted with the row of the session. A decision is open, answered, dropped (by the person, can be reopened) or closed (by Claude).
const crypto = require('crypto');
const { LIMITS, refuse, line, readDecision, optionNamed } = require('../lib/chat-decisions');

const ID = /^d_[0-9a-f]{12}$/;

function createClaudeChatDecisions({ db, now = Date.now } = {}) {
  const where = 'task_id = ? AND terminal_id = ?';
  const key = (taskId, terminalId) => [Number(taskId), String(terminalId)];
  const parse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

  // As the pages get it ("The shape of a decision").
  const shown = row => {
    const answer = row.answer ? parse(row.answer, null) : null;
    return {
      id: row.id, question: row.question, reason: row.reason, options: parse(row.options, []), recommended: row.recommended, going_with: row.going_with,
      state: row.state, created_at: row.created_at, resolved_at: row.resolved_at, tool_use_id: row.tool_use_id,
      ...(answer ? { answer: { option: answer.option, text: answer.text, by: answer.by } } : {}),
      ...(row.note ? { note: row.note } : {}),
    };
  };
  const rowOf = (taskId, terminalId, id) => (ID.test(String(id)) ? db.prepare(`SELECT * FROM claude_chat_decisions WHERE ${where} AND id = ?`).get(...key(taskId, terminalId), id) : undefined);
  const get = (taskId, terminalId, id) => { const row = rowOf(taskId, terminalId, id); return row ? shown(row) : null; };
  const list = (taskId, terminalId) => db.prepare(`SELECT * FROM claude_chat_decisions WHERE ${where} ORDER BY created_at, rowid`).all(...key(taskId, terminalId)).map(shown);
  const openList = (taskId, terminalId) => list(taskId, terminalId).filter(item => item.state === 'open');

  // Only the newest finished ones are kept.
  function prune(taskId, terminalId) {
    db.prepare(`DELETE FROM claude_chat_decisions WHERE ${where} AND state != 'open' AND id NOT IN (
      SELECT id FROM claude_chat_decisions WHERE ${where} AND state != 'open' ORDER BY resolved_at DESC, rowid DESC LIMIT ?)`)
      .run(...key(taskId, terminalId), ...key(taskId, terminalId), LIMITS.finished);
  }
  function finish(taskId, terminalId, id, state, { answer = null, note = null } = {}) {
    db.prepare(`UPDATE claude_chat_decisions SET state = ?, answer = ?, note = ?, resolved_at = ? WHERE ${where} AND id = ?`)
      .run(state, answer ? JSON.stringify(answer) : null, note, now(), ...key(taskId, terminalId), id);
    prune(taskId, terminalId);
    return get(taskId, terminalId, id);
  }

  // The tool record_decision -> { decision, existed }. The same question while it is open is the same decision.
  function record(taskId, terminalId, input, toolUseId = null) {
    const given = readDecision(input);
    const open = openList(taskId, terminalId);
    const same = open.find(item => item.question === given.question);
    if (same) return { decision: same, existed: true };
    if (open.length >= LIMITS.open) throw refuse(`There are ${LIMITS.open} open decisions already. Close the ones that are settled or no longer apply (list_decisions), then record this one.`);
    const id = `d_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare('INSERT INTO claude_chat_decisions (task_id, terminal_id, id, question, reason, options, recommended, going_with, state, tool_use_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(...key(taskId, terminalId), id, given.question, given.reason, JSON.stringify(given.options), given.recommended, given.going_with, 'open', toolUseId, now());
    return { decision: get(taskId, terminalId, id), existed: false };
  }

  // The tool close_decision -> { decision, changed }. One the person answered or dropped stays as it is.
  function close(taskId, terminalId, input) {
    const given = input && typeof input === 'object' ? input : {};
    const decision = get(taskId, terminalId, given.id);
    if (!decision) throw refuse('There is no decision with this id. list_decisions shows the open ones.');
    if (!['answered', 'no_longer_needed'].includes(given.outcome)) throw refuse('outcome must be "answered" or "no_longer_needed".');
    const note = line(given.note, 'note', LIMITS.note, { optional: true });
    const option = given.outcome === 'answered' ? optionNamed(decision.options, given.choice, 'choice', { optional: true }) : null;
    if (decision.state !== 'open') return { decision, changed: false };
    const state = given.outcome === 'answered' ? 'answered' : 'closed';
    return { decision: finish(taskId, terminalId, decision.id, state, { answer: state === 'answered' ? { option, text: null, by: 'claude' } : null, note }), changed: true };
  }

  // The person's answer from a page. `messageId` is the message that carries it: while that waits it can still be taken back.
  const answer = (taskId, terminalId, id, { option = null, text = null, messageId }) => finish(taskId, terminalId, id, 'answered', { answer: { option, text, by: 'page', message_id: messageId } });
  const answeredWith = (taskId, terminalId, id) => { const row = rowOf(taskId, terminalId, id); return (row?.answer && parse(row.answer, null)?.message_id) || null; };
  const drop = (taskId, terminalId, id) => finish(taskId, terminalId, id, 'dropped');
  function reopen(taskId, terminalId, id) {
    db.prepare(`UPDATE claude_chat_decisions SET state = 'open', answer = NULL, note = NULL, resolved_at = NULL WHERE ${where} AND id = ?`).run(...key(taskId, terminalId), id);
    return get(taskId, terminalId, id);
  }
  // Messages that will never reach Claude (taken back, or the queue was dropped): what they answered is open again. -> whether anything changed.
  function unanswer(taskId, terminalId, messageIds) {
    const gone = new Set(messageIds);
    if (!gone.size) return false;
    const rows = db.prepare(`SELECT id, answer FROM claude_chat_decisions WHERE ${where} AND state = 'answered'`).all(...key(taskId, terminalId))
      .filter(row => gone.has(parse(row.answer, null)?.message_id));
    for (const row of rows) reopen(taskId, terminalId, row.id);
    return rows.length > 0;
  }
  function link(taskId, terminalId, id, toolUseId) {
    return db.prepare(`UPDATE claude_chat_decisions SET tool_use_id = ? WHERE ${where} AND id = ? AND tool_use_id IS NULL`).run(toolUseId, ...key(taskId, terminalId), id).changes > 0;
  }

  // { [taskId]: { [terminalId]: open decisions } } of the chats of these tasks, for the activity feeds; a session that is a terminal now is left out.
  function openCounts(taskIds) {
    const ids = [...new Set([...taskIds].map(Number))].filter(Number.isSafeInteger);
    const result = {};
    if (!ids.length) return result;
    const rows = db.prepare(`SELECT d.task_id, d.terminal_id, COUNT(*) AS n FROM claude_chat_decisions d
      JOIN task_terminals t ON t.task_id = d.task_id AND t.terminal_id = d.terminal_id AND t.ui = 'chat'
      WHERE d.state = 'open' AND d.task_id IN (SELECT value FROM json_each(?)) GROUP BY d.task_id, d.terminal_id`).all(JSON.stringify(ids));
    for (const row of rows) (result[row.task_id] ||= {})[row.terminal_id] = row.n;
    return result;
  }

  return { list, openList, get, record, close, answer, answeredWith, drop, reopen, unanswer, link, openCounts };
}

module.exports = { createClaudeChatDecisions };
