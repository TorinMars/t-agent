// The layers launcher chunk (lazy-screens.jsx): the small top sheet with the four layers (LayerLauncher.jsx). Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { LayerLauncher } from './LayerLauncher.jsx';
