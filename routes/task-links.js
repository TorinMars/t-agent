// The five link calls of a task, on the page's task routes (routes/tasks.js) and on the Engine API (routes/engine-v1.js). See "API" in
// docs/design/task-links.md. Errors answer { error: <English sentence>, code, index? }.
const db = require('../db');
const links = require('../services/task-links');

function sendError(res, error) {
  if (!error.statusCode || !error.code) {
    console.warn(`[task links] a request failed: ${error.message}`);
    return res.status(500).json({ error: 'The links could not be saved', code: 'LINKS_FAILED' });
  }
  return res.status(error.statusCode).json({ error: error.message, code: error.code, ...(error.index === undefined ? {} : { index: error.index }) });
}

// `base`: the path of one task with its `:id`; `ownedTask(req)`: the task row of the signed-in owner, or nothing; `read` / `write`: middleware.
function addLinkRoutes(router, { base, ownedTask, read = [], write = [] }) {
  const handle = run => (req, res) => {
    try {
      const task = ownedTask(req);
      if (!task) return res.status(404).json({ error: 'Task not found', code: 'NOT_FOUND' });
      return res.json(run(task.id, req));
    } catch (error) { return sendError(res, error); }
  };
  router.get(`${base}/links`, ...read, handle(id => ({ links: links.listLinks(db, id) })));
  router.post(`${base}/links`, ...write, handle((id, req) => ({ links: links.addLinks(db, id, req.body?.links, req.body?.at) })));
  router.put(`${base}/links`, ...write, handle((id, req) => ({ links: links.saveLinks(db, id, req.body || {}) })));
  router.patch(`${base}/links/:linkId`, ...write, handle((id, req) => links.editLink(db, id, req.params.linkId, req.body || {})));
  router.delete(`${base}/links/:linkId`, ...write, handle((id, req) => links.removeLink(db, id, req.params.linkId)));
}

module.exports = { addLinkRoutes };
