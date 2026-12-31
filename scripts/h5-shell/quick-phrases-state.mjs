// The small shared state of the quick phrases: the list (the shared page state, TAPageState) and whether the editor is open. One module, so the chat
// view, the header's More menu and the row see the same values.
import { useSyncExternalStore } from 'react';

const listeners = new Set();
let editor = null; // null: closed; else { edit: <phrase id>, 'new' or '' }
const tell = () => { for (const listener of [...listeners]) listener(); };
export const phraseEditor = {
  get: () => editor,
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  open(edit = '') { editor = { edit }; tell(); },
  close() { if (editor) { editor = null; tell(); } },
};
export const usePhraseEditor = () => useSyncExternalStore(phraseEditor.subscribe, phraseEditor.get);

const EMPTY = [];
let cache = { text: '[]', list: EMPTY };
// The same array while nothing changed, so that React does not draw for every other change of the page state.
function snapshot() {
  const list = globalThis.TAPageState?.phrases?.() || EMPTY;
  const text = JSON.stringify(list);
  if (text !== cache.text) cache = { text, list };
  return cache.list;
}
const follow = listener => globalThis.TAPageState?.subscribe?.(listener) || (() => {});
export const usePhrases = () => useSyncExternalStore(follow, snapshot);
export const changePhrases = changes => globalThis.TAPageState?.changePhrases?.(changes);
export const knownSources = () => globalThis.TAPageState?.knownSources?.() || EMPTY;
