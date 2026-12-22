// Item 2.5: the view above a tab an agent session has (main/overlay.js): the take-over offer and the questions. It talks to the main process only through
// window.tagentBrowser.gate (main/gate-preload.js), in the project's shared dark theme.
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../../../scripts/h5-shell/PageTheme.jsx';
import { OverlayPage } from './OverlayPage.jsx';

createRoot(document.getElementById('root')).render(<PageTheme><OverlayPage api={window.tagentBrowser} /></PageTheme>);
