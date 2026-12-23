// The chunk of the two views of a Claude session (lazy-screens.jsx `ViewControlScreen` and the others): loaded when the first Claude session is shown.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { ViewControl, ViewDialog, ViewOverlay } from './ViewSwitch.jsx';
