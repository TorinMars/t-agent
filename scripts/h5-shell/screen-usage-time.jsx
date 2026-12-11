// The usage-time chunk (lazy-screens.jsx): the app page of Usage time (UsageTimeApp.jsx) with the view it holds. Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { UsageTimePage } from './UsageTimeApp.jsx';
