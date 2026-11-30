// The shell's side of Listen ("Keeps playing while you work" in docs/design/learn-english-listen.md): a tiny store the whole page can read
// without loading the Listen screen. The player itself (learn-listen-engine.mjs: the one audio element, the playlist, the Media Session, the
// remembered position) lives in the Listen chunk and is loaded when Listen first opens; once it is there it keeps playing when Learn closes, and it
// reports here what the mini player bar (ListenDock.jsx) needs and takes the bar's buttons from here. Nothing here imports React or the player.
import { useSyncExternalStore } from 'react';

const listeners = new Set();
const playListeners = new Set();
let state = { loaded: false, title: '', index: 0, playing: false, progress: 0, onScreen: 0 };
let actions = null;
const emit = () => { for (const listener of [...listeners]) listener(); };

export const dock = {
  get: () => state,
  subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  // Merges a change; nothing is drawn again when no value changed.
  patch(change) {
    if (Object.keys(change).every(key => state[key] === change[key])) return;
    state = { ...state, ...change };
    emit();
  },
  // The player's controls (play / pause, close, ...), set by the engine when it exists.
  setActions(next) { actions = next; },
  // The Listen screen is on screen (the bar steps aside) or gone.
  screen(on) { dock.patch({ onScreen: Math.max(0, state.onScreen + (on ? 1 : -1)) }); },
  toggle() { if (actions) actions.toggle(); },
  pause() { if (actions) actions.pause(); },
  close() { if (actions) actions.close(); },
  // Called by the engine when sound starts: Learn stops its own voice then.
  played() { for (const listener of [...playListeners]) listener(); },
  onPlay(listener) { playListeners.add(listener); return () => { playListeners.delete(listener); }; },
};
export const useDock = () => useSyncExternalStore(dock.subscribe, dock.get, dock.get);
// Whether the bar is shown: a mix is loaded and the Listen screen is not on screen.
export const barShown = value => Boolean(value.loaded) && value.onScreen === 0;
