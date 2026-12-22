// What a later panel or feature of the Editor adds to it ("The extension surface" in docs/design/file-editor.md): CodeMirror extensions per language (a
// gutter, a keymap, marks) and side bar panels. Plain lists, so the parts that add to them need not know the app.
const extensions = [];
const panels = [];

// `make({ path, language, workspace, editor })` -> CodeMirror extensions for a file, or null; `language`: a language id of file-kinds.mjs, or null.
export function addEditorExtension(make) {
  extensions.push(make);
  return () => { const at = extensions.indexOf(make); if (at >= 0) extensions.splice(at, 1); };
}
export function extensionsFor(info) {
  return extensions.map(make => make(info)).filter(Boolean);
}

// A side bar panel: { id, label (English), icon, Component({ editor, workspace }) }. One component file each; the order of adding is the order of the tabs.
export function addPanel(panel) {
  if (!panels.some(item => item.id === panel.id)) panels.push(panel);
}
export const listPanels = () => panels.slice();
