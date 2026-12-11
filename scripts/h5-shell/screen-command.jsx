// The search and command bar chunk (lazy-screens.jsx): the bar with its index of apps, sessions, tasks and settings (CommandBar.jsx, command-index.mjs). Loaded the first time
// the bar is reached (the search icon, a pull down, Ctrl or Cmd+K) or opened. Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { CommandBar } from './CommandBar.jsx';
