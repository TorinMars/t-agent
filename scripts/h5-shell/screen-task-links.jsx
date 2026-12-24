// The phone's sheet of a task's links and the Links dialog (lazy-screens.jsx): loaded the first time either opens.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { LinksDialog, LinksSheet } from './TaskLinksDialog.jsx';
