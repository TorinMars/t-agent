// `tcli browser download wait | list | get` ("Downloads" in docs/design/browser-downloads.md). Stub of the base branch: the downloads package fills it in.
// `h` is the helper set of scripts/tcli.js (send, readJson, failureOf, networkFailure, CliError, usage, EXIT, humanSize); `tools` are the
// helpers of scripts/tcli-browser.js ({ cmd, request, print, common, timeoutOf, prune }). Returns { wait, list, get } as command specs
// ({ values, bools, multi, run(ctx, flags, positional) }); an empty object means the group is not listed. Node built-ins only.
function createDownloadCommands(h, tools) {
  return {};
}

module.exports = { createDownloadCommands };
