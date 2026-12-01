// The file of a session's download ("Downloads" in docs/design/browser-downloads.md): GET /api/tcli/browser/downloads/:id/file on the tcli relay.
// Stub of the base branch: the downloads package fills it in. `router` is the relay router (terminal context already verified, so
// `req.terminalContext` is set), `bridge` is the function that returns the browser bridge, `sendError(res, error)` answers a BridgeError.
function mountDownloadRoutes(router, deps) {}

module.exports = { mountDownloadRoutes };
