// The Private network chunk (lazy-screens.jsx): the app page of the mesh member of this engine (MeshApp.jsx). Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { MeshPage } from './MeshApp.jsx';
