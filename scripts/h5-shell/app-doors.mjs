// The `ui.actions` that open an app with a page and the ones that close it ("Built in step 4" and "Built in step 6" in docs/design/apps-built-steps-6-11.md). Data only, so the
// bar, the rail and the search and command bar share them without pulling in each other's imports. The registry (apps-registry.mjs) says which apps have a page.

// The doors that open an app with a page.
export const APP_DOORS = { maps: 'openMindmaps', learn: 'openLearn', protos: 'openPrototypes', mail: 'openMail', 'usage-time': 'openUsageTime', memories: 'openMemories', news: 'openNews', 'engine-proxy': 'openEngineProxy', mesh: 'openMesh', clipboard: 'openClipboard', editor: 'openEditor' };
// The actions that close the open app, for a result that must come out from under it (a session, a task) and for a pinned app's item that makes room for another.
export const APP_CLOSERS = { maps: 'closeMindmaps', learn: 'closeLearn', protos: 'closePrototypes', mail: 'closeMail', 'usage-time': 'closeUsageTime', memories: 'closeMemories', news: 'closeNews', 'engine-proxy': 'closeEngineProxy', mesh: 'closeMesh', clipboard: 'closeClipboard', editor: 'closeEditor' };
