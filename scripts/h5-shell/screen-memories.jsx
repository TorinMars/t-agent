// The memories chunk (lazy-screens.jsx): the app page of Memories (MemoriesApp.jsx) with the view it holds. Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { MemoriesPage } from './MemoriesApp.jsx';
