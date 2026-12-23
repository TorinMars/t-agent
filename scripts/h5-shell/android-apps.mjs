// The Android-only apps on the page ("Built in step 10" in docs/design/apps-built-steps-6-11.md): T-Music, VPN, Skip ads and Floating ball have native screens in the Android app and
// no screen on the page, so the page lists them (All apps, search, Apps and plugins) only while it runs inside the app, and a tap asks the app to open the screen
// (`ui.actions.openNativeApp` of h5.js, the `openApp:<id>` message of the `tagentApp` listener). Pure functions, no React and no requests.
import { androidAppHandler } from './phone-apps.mjs';

// Whether the page runs inside the Android app (its `tagentApp` listener is on the window).
export const inAndroidApp = (win = globalThis) => Boolean(androidAppHandler(win));

// The query that makes GET and PUT /api/apps answer for the page's own screens and the app's native ones (`platform=web,android`: services/apps-enabled.js); empty in a browser.
export const appsQuery = (win = globalThis) => (inAndroidApp(win) ? '?platform=web,android' : '');
export const appsUrl = (path = '/api/apps', win = globalThis) => `${path}${appsQuery(win)}`;
