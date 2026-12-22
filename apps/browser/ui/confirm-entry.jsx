// The confirmation window of extension support (main/confirm-window.js). It talks to the main process only through window.tagentConfirm.
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../../../scripts/h5-shell/PageTheme.jsx';
import { Confirm } from './Confirm.jsx';

createRoot(document.getElementById('root')).render(<PageTheme><Confirm api={window.tagentConfirm} /></PageTheme>);
