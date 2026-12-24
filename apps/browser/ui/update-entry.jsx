// The update dialog's window (main/update-host.js). It talks to the main process only through window.tagentUpdate.
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../../../scripts/h5-shell/PageTheme.jsx';
import { Update } from './Update.jsx';

createRoot(document.getElementById('root')).render(<PageTheme><Update api={window.tagentUpdate} /></PageTheme>);
