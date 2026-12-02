// The model catalog file Codex needs for a provider (`model_catalog_json`; "Codex specifics" in docs/design/agent-backends.md). STUB of the base branch:
// package H (bk-h-codex) builds it.
//   catalogPath(backend, config, { run, dir, codexPath }) -> the path of the catalog file of `backend` (and region), or null
// null is the neutral answer: the flag is then left out and Codex uses its fallback metadata.
function catalogPath() { return null; }

module.exports = { catalogPath };
