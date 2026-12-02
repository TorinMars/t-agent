// The saved settings of the agent backends: the key, the region and the models of GLM, and the Codex model of DeepSeek ("Agent backends" in
// docs/design/agent-backends.md). STUB of the base branch: package A (bk-a-settings) builds it. The contract is "Settings" in that document:
//   createAgentBackends({ db, sessionSecret, translatorKey? }) -> { resolve(owner, backend) -> config | null, view(owner), save(owner, body) -> view }
//   exportForSync(db, owner) / importFromSync(db, owner, value) and SYNC_GROUP, for the settings sync (only the new store `agent-backends:<owner>`).
const SYNC_GROUP = 'agent-backends';
const notImplemented = name => Object.assign(new Error(`NOT_IMPLEMENTED: services/agent-backends.js ${name}`), { code: 'NOT_IMPLEMENTED' });

function createAgentBackends() { throw notImplemented('createAgentBackends'); }
function exportForSync() { throw notImplemented('exportForSync'); }
function importFromSync() { throw notImplemented('importFromSync'); }

module.exports = { createAgentBackends, exportForSync, importFromSync, SYNC_GROUP };
