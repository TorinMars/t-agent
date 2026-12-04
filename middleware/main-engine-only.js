// Once a main engine is marked, the core settings are written on it ("Main engine" in docs/design/settings-sync.md): a write to a route of
// lib/main-settings-routes.js on any other engine is refused, 409 MAIN_ENGINE_ONLY { main: { instance_id, name } }, before the route runs. Reads
// and every other route pass. Mounted in server.js behind the /api gate. The main engine itself, an engine with the sync off and an engine while no
// main is marked let everything pass. The forwarded request of another engine does not come through here: it runs through its own routers
// (routes/main-settings.js), on the main engine.
const { isCoreWrite } = require('../lib/main-settings-routes');

function createMainEngineOnly({ mainEngine = () => require('../services/main-engine').getMainEngine() } = {}) {
  return function mainEngineOnly(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (!isCoreWrite(req.method, req.path, req.body)) return next();
    let main = null;
    try {
      const service = mainEngine();
      const mark = service.mark();
      if (mark && mark.instance_id !== service.selfId()) main = service.named();
    } catch { return next(); } // without the service the old behaviour: nothing is refused
    if (!main) return next();
    return res.status(409).json({ error: 'MAIN_ENGINE_ONLY', main: { instance_id: main.instance_id, name: main.name } });
  };
}

module.exports = { createMainEngineOnly };
