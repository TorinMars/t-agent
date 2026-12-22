// The mark of a request that was made inside this process to run a page route (services/agent-settings.js, "tcli settings" in
// docs/design/agent-settings.md). middleware/auth.js takes it as signed in. A Symbol cannot arrive over the network: no header or body can set it.
const INTERNAL = Symbol('tagent.internal-request');
module.exports = { INTERNAL };
