// The Editor chunk (lazy-screens.jsx): the app page with CodeMirror (EditorApp.jsx). Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { EditorPage } from './EditorApp.jsx';
