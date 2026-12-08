'use strict';
// The relay of `tcli report` (scripts/tcli-report.js; "Agent reports" in docs/design/agent-reports.md and "tcli (agent command line)" in docs/design/tcli.md):
// an agent session in a T-Agent terminal reports a problem with T-Agent or a missing feature, and lists, reads and updates the reports.
//  - POST /api/tcli/report/create { kind, title, body, expected?, steps?, area?, severity?, command?, exit_code?, error? } -> { report, deduplicated }
//  - GET  /api/tcli/report/list?status=&kind=&area=&since=&mine=&limit= -> { reports: [summary], total }
//  - GET  /api/tcli/report/show?id= -> { report }
//  - POST /api/tcli/report/update { id, status?, fixed_in?, note?, duplicate_of? } -> { report }
//  - POST /api/tcli/report/rm { id, confirm: true } -> { removed, id }
// The credential is the terminal's hook token (lib/terminal-relay-auth.js), taken only from this machine; a request without the X-T-Agent-* headers is
// passed on untouched. server.js mounts it with the other tcli relays, before the body parsers, the session and the gates. The task and the terminal
// of a report come from the verified token, never from the body. A scheduled script (a schedule grant) is refused: it is not a terminal that reports.
// Errors are JSON { error, message }.
const express = require('express');
const { AgentReportError } = require('../services/agent-reports');
const { fromThisMachine, isTerminalRequest, verifyTerminalRequest, refusal } = require('../lib/terminal-relay-auth');

const JSON_LIMIT = '256kb'; // five fields of 16 KB and the rest
const defaultReports = () => require('../services/agent-reports').getAgentReports();

function sendError(res, error) {
  const known = error instanceof AgentReportError;
  res.status(known ? error.statusCode : 500).set('Cache-Control', 'no-store').json({
    error: known ? error.code : 'INTERNAL', message: known ? error.message : 'The request failed',
  });
}

const text = value => (typeof value === 'string' ? value : undefined);

function createReportRelayRouter({
  db = require('../db'),
  verifyToken = (...args) => require('./terminal').verifyHookToken(...args),
  isLocal = fromThisMachine,
  reports = defaultReports,
  grants = undefined,
} = {}) {
  const router = express.Router();
  const service = () => reports();

  router.use('/report', (req, res, next) => {
    if (!isTerminalRequest(req, isLocal)) return next('router');
    const checked = verifyTerminalRequest(req, { db, verifyToken, relay: 'report', scope: null, what: 'tcli report', grants });
    if (checked.error) {
      const { status, code, message } = refusal(checked);
      if (!req.complete) res.set('Connection', 'close');
      return res.status(status).json({ error: code, message });
    }
    req.tcliTerminal = { task_id: checked.task.id, terminal_id: checked.terminalId };
    next();
  });

  const routes = express.Router();
  routes.use(express.json({ limit: JSON_LIMIT }));
  const answer = run => (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(run(service(), req, req.tcliTerminal)); }
    catch (error) { if (!req.complete) res.set('Connection', 'close'); sendError(res, error); }
  };
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  // Only the fields a reporter may set are passed on: whatever else the body holds (engine, status, count, task_id ...) never reaches the service.
  routes.post('/create', answer((s, req, origin) => {
    const b = body(req);
    return s.create({
      kind: b.kind, title: b.title, body: b.body, expected: b.expected, steps: b.steps, area: b.area, severity: b.severity,
      command: b.command, exit_code: b.exit_code, error: b.error,
    }, origin);
  }));
  routes.get('/list', answer((s, req, origin) => s.list({
    status: text(req.query.status), kind: text(req.query.kind), area: text(req.query.area), since: text(req.query.since), mine: text(req.query.mine), limit: text(req.query.limit),
  }, origin)));
  routes.get('/show', answer((s, req) => {
    const id = text(req.query.id) || '';
    const report = s.get(id);
    if (!report) throw new AgentReportError('REPORT_NOT_FOUND', `No report ${id}`, 404);
    return { report };
  }));
  routes.post('/update', answer((s, req, origin) => {
    const b = body(req);
    if (typeof b.id !== 'string') throw new AgentReportError('INVALID_REPORT', 'A report id is required');
    return { report: s.update(b.id, { status: b.status, fixed_in: b.fixed_in, note: b.note, duplicate_of: b.duplicate_of }, origin) };
  }));
  routes.post('/rm', answer((s, req) => {
    const b = body(req);
    if (typeof b.id !== 'string') throw new AgentReportError('INVALID_REPORT', 'A report id is required');
    if (b.confirm !== true) throw new AgentReportError('CONFIRM_REQUIRED', 'rm needs confirm: true (it deletes the report for good)');
    return s.remove(b.id);
  }));
  routes.use((req, res) => res.status(404).json({ error: 'UNKNOWN_ROUTE', message: 'tcli has no such report route; update tcli or T-Agent' }));
  // A body the JSON parser refused.
  routes.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error && error.type === 'entity.too.large') return res.status(413).json({ error: 'REPORT_TOO_LARGE', message: 'The report is too large (at most 64 KB)' });
    if (error && error.type) return res.status(400).json({ error: 'INVALID_REPORT', message: 'Invalid JSON body' });
    return sendError(res, error);
  });
  router.use('/report', routes);
  return router;
}

module.exports = { createReportRelayRouter };
