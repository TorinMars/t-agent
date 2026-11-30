// One random id per server process, made when this file is first loaded. A page that reads a different id than before knows the service restarted
// (not just that its network dropped). Served as `boot_id` by GET /api/system/version and /api/system/update-status (services/update-manager.js
// uses this same value) and in the first control message (`history`) of every terminal WebSocket connection ("Sessions after a service restart"
// in docs/design/terminals.md).
const crypto = require('crypto');

const bootId = crypto.randomUUID();

module.exports = { bootId };
