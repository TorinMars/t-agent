// The browser's chrome UI (item 1.4): the tab strip, the toolbar and the bookmarks bar of one window, drawn with React and MUI 9 in the project's
// shared dark theme (scripts/h5-shell/theme.mjs). It talks to the main process only through window.tagentBrowser (main/preload.js).
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../../../scripts/h5-shell/PageTheme.jsx';
import { App } from './App.jsx';

createRoot(document.getElementById('root')).render(<PageTheme><App api={window.tagentBrowser} /></PageTheme>);
