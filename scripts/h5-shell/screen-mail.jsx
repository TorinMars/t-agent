// The Mail chunk (lazy-screens.jsx): the inbox page (Mail.jsx) with its helpers (mail-model.mjs) and icons (mail-icons.mjs), and the HTML sanitiser's frame
// builder of lib/mail-html.js. Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { MailPage } from './Mail.jsx';
