// The one thing the Learn page tells the mouse handle ("Study with the handle" in docs/design/study-spelling.md): the learning settings changed. The Learn page
// (its own chunk) dispatches this event on the window with the new settings as `detail` after it saved them; the handle's study session (study-store.mjs, the
// mouse ball's chunk) listens, so the fan shows or leaves out its Study button at once. The setting itself is the server's (`study_with_handle`, shared).
export const LEARN_SETTINGS_EVENT = 'h5-learn-settings';
export const announceLearnSettings = settings => {
  if (typeof window !== 'undefined' && settings && typeof settings === 'object') window.dispatchEvent(new CustomEvent(LEARN_SETTINGS_EVENT, { detail: settings }));
};
