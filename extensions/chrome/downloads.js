// Downloads of a session ("Downloads" in docs/design/browser-downloads.md). Stub of the base branch: the downloads package fills it in.
// With no methods listed, the worker neither advertises the `downloads` feature nor runs these functions.
export const DOWNLOAD_METHODS = [];
// Called for every command that used a tab (after the tab is chosen), with the session of the command or null.
export function noteCommand(tabId, method, session) {}
// Runs downloads.list / downloads.wait; `ctx.session` is the command's session or null.
export async function runDownload(method, p, ctx) {
  throw new Error('UNKNOWN_METHOD: ' + method);
}
// Called once by the worker at start with { ready, event }: `ready` is the promise of the worker's restored state, `event(name, data)` sends an
// event to the bridge. The module registers its own chrome.downloads and chrome.tabs listeners here and keeps its state in chrome.storage.session.
export function initDownloads(hooks) {}
