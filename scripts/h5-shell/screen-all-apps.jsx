// The All apps chunk (lazy-screens.jsx): the page of every app with pin, unpin and Add apps (AllApps.jsx, all-apps-model.mjs, apps-actions.mjs). Loaded the first time it is
// reached ("All apps ›" of the search and command bar, the row of Manage apps) or opened. Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { AllApps } from './AllApps.jsx';
