// Who may run commands on an engine, and from where ("Who may manage" in docs/design/engine-exec.md). Only the main engine manages the others
// ("Main engine" in docs/design/settings-sync.md); while no main engine is marked (or the settings sync is off, which ignores the mark) any
// linked engine may, as every other main-engine feature does.
//
//  - The engine that runs the command (`callerMayRunHere`): the caller is known by its token. A token issued for a service link is that link's
//    engine, and it is the main engine when the link is the one of the marked main (`peerFor(mark.instance_id)`). A token that belongs to no link
//    (a plain remote engine connection) has no engine behind it, so it is accepted only while no main engine is marked.
//  - The engine that relays a session's command (`thisEngineMayManage`): this engine must itself be the main one, or no main must be marked.
// A refusal is { allowed: false, main: { instance_id, name } | null }.

function defaults() {
  return {
    mainEngine: () => require('./main-engine').getMainEngine(),
    serviceLinks: () => require('./service-links').getServiceLinks(),
  };
}

function markOf(service) {
  try { return service.mark() || null; } catch { return null; } // without the service nothing is refused (the old behaviour)
}
function serviceOf(factory) {
  try { return factory(); } catch { return null; }
}

function createEngineExecRule(options = {}) {
  const { mainEngine, serviceLinks } = { ...defaults(), ...options };
  const named = (service, mark) => {
    try { const main = service.named(); return main ? { instance_id: main.instance_id, name: main.name } : { instance_id: mark.instance_id, name: mark.name || mark.instance_id }; }
    catch { return { instance_id: mark.instance_id, name: mark.name || mark.instance_id }; }
  };
  return {
    // `tokenId`: the Engine token of the request on /v1.
    callerMayRunHere(tokenId) {
      const service = serviceOf(mainEngine);
      const mark = service ? markOf(service) : null;
      let link = null;
      try { link = serviceLinks().linkForToken(tokenId); } catch { link = null; }
      if (!mark) return { allowed: true, main: null, from: link && !link.revoked ? link.name || null : null };
      const main = named(service, mark);
      if (!link || link.revoked) return { allowed: false, main, from: null };
      let peer = null;
      try { peer = service.peerFor(mark.instance_id); } catch { peer = null; }
      return { allowed: Boolean(peer && peer.id === link.id), main, from: link.name || null };
    },
    thisEngineMayManage() {
      const service = serviceOf(mainEngine);
      const mark = service ? markOf(service) : null;
      if (!mark) return { allowed: true, main: null };
      let self = false;
      try { self = mark.instance_id === service.selfId(); } catch { self = false; }
      return { allowed: self, main: self ? null : named(service, mark) };
    },
  };
}

module.exports = { createEngineExecRule };
