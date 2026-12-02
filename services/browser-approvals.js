// Browser requests of the extension's risky actions, the saved "Always allow" rules and the default mode of a handover ("Approvals on the server:
// requests, rules, the page API" in docs/design/browser-permissions.md). A base stub of Release 2: package X2 builds it. It is created without
// the bridge (services/browser-bridge.js makes the shared bridge, then calls attach) so the two modules do not need each other at load.
const CAPABILITY = 'browser:approvals';

function createBrowserApprovals({ db = null, now = Date.now } = {}) {
  void db; void now;
  return {
    // The bridge whose events, connection changes and requests this service follows.
    attach(bridge) { void bridge; },
    // The open requests of the given task ids, as a page gets them: [request].
    list(taskIds) { void taskIds; return []; },
    // One open or lately resolved request by id, or null: { request, state: 'open' | 'resolved', outcome, scope, by }.
    get(id) { void id; return null; },
    // Sends the page's answer to the browser: resolves { id, outcome, scope, by, won }; rejects with an Error that has `code` and `status`.
    async answer(id, answer) { void id; void answer; throw Object.assign(new Error('There is no such request'), { code: 'APPROVAL_NOT_FOUND', status: 404 }); },
    // The saved rules of one session as a command carries them: [{ site, kinds }].
    rulesFor(sessionKey) { void sessionKey; return []; },
    // Calls the listener after every change of the open requests; returns the function that removes it.
    onChange(listener) { void listener; return () => {}; },
  };
}

let shared = null;
function getBrowserApprovals() {
  if (!shared) shared = createBrowserApprovals({ db: require('../db') });
  return shared;
}

module.exports = { CAPABILITY, createBrowserApprovals, getBrowserApprovals };
