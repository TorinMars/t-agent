// The sign-in window of HTTP authentication (main/signin-window.js). It talks to the main process only through window.tagentSignIn.
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../../../scripts/h5-shell/PageTheme.jsx';
import { SignIn } from './SignIn.jsx';

createRoot(document.getElementById('root')).render(<PageTheme><SignIn api={window.tagentSignIn} /></PageTheme>);
