// The in-page overlay (frame and pill) of a session working in a tab. Stub of the base branch: the side panel package fills it in.
// `paintOverlay(state)` is serialised by chrome.scripting.executeScript, so it must stay self-contained (no imports, no outer names).
// state: { mode: 'work' | 'wait' | 'stopped' | 'none', session_name, shortcut, avoid, ring }
export function paintOverlay(state) {}
