// The "Interrupted by the restart" chunk (lazy-screens.jsx).
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { RestartList } from './RestartList.jsx';
