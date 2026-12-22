// Go to Definition for Java ("Go to Definition" in docs/design/file-editor.md): the editor's extension for `.java` files (F12, Mod+click) and the
// request. The server searches the sources of the task's folder only.
import { EditorView, keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';

const apple = () => /Mac|iPhone|iPad|iPod/.test(globalThis.navigator?.platform || '');

export function definitionExtension({ language, editor }) {
  if (language !== 'java') return null;
  return [
    Prec.high(keymap.of([{ key: 'F12', run: () => { void editor.goToDefinition(); return true; }, preventDefault: true }])),
    Prec.high(EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || !(apple() ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey) return false;
        const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (at === null) return false;
        event.preventDefault();
        view.dispatch({ selection: { anchor: at } });
        view.focus();
        void editor.goToDefinition();
        return true;
      },
    })),
  ];
}

// The cursor of `state` as the server counts it (lines and columns from 1, UTF-16 units).
export function cursorPlace(state) {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return { line: line.number, column: head - line.from + 1 };
}

export function findDefinition(ws, api, { path, state }) {
  return api('POST', `${ws.base}/definition`, { path, ...cursorPlace(state), ...(ws.isDirty(path) ? { content: state.doc.toString() } : {}) });
}
