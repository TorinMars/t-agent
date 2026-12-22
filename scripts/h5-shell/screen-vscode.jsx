// The VS Code launcher's chunk (lazy-screens.jsx `openVscode`): loaded the first time `ui.actions.openVscode` runs (no button on the page calls it)
// (VscodeLaunch.jsx).
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { runVscode } from './VscodeLaunch.jsx';
