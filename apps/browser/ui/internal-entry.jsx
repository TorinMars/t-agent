// The browser's own pages (item 1.5): tagent-browser://downloads, history and bookmarks. One bundle; the host name of the address picks the page.
// It talks to the main process only through window.tagentBrowser (main/internal-preload.js), in the project's shared dark theme like the chrome UI.
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../../../scripts/h5-shell/PageTheme.jsx';
import { InternalApp } from './InternalApp.jsx';
import { pageOfLocation } from './internal-model.mjs';

createRoot(document.getElementById('root')).render(<PageTheme><InternalApp api={window.tagentBrowser} page={pageOfLocation(window.location.hostname)} search={window.location.search} /></PageTheme>);
