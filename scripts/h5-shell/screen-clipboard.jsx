// The Shared clipboard chunk (lazy-screens.jsx): the app page (ClipboardApp.jsx). Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { ClipboardPage } from './ClipboardApp.jsx';
