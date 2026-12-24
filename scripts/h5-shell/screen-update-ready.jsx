// The notice of a downloaded update (lazy-screens.jsx `showUpdateReady`): loaded only when the update status names a prepared version, or to take the
// notice back (update-ready.mjs).
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { syncUpdateReady } from './update-ready.mjs';
