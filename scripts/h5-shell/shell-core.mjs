// Every module the first screen is made of: the static imports of entry.jsx (test/page-bundles.test.js checks that none is missing). The chunks of
// the screens that open on demand (screen-*.jsx, loaded by lazy-screens.jsx) import this file for nothing but that: a module reached from the shell
// entry and from every screen chunk alike is put by esbuild in ONE shared chunk, instead of one small chunk per combination of screens that use it
// (scripts/build-page-bundles.js), so the page loads a few files at start, not a dozen. Importing them here runs nothing: they have no side effects.
import 'react-dom';
import 'react-dom/client';
import './App.jsx';
import './PartBoundary.jsx';
import './store.mjs';
import './back.mjs';
import './view-switch.mjs';
import './panels.mjs';
import './notices-model.mjs';
import './attention-feed.mjs';
import './map-task-links.mjs';
import './map-session-links.mjs';
import './attention-browser-requests.mjs';
import './mac-app-reopen.mjs';
import './mac-app-watch.mjs';
import './needs-sheet-state.mjs';
import './plan-usage-feed.mjs';
import './common.jsx';
import './shared-store.mjs';
import './local-keys.mjs';
import './file-kinds.mjs';
import './task-order.mjs';
import './device-order.mjs';
import './recent-sessions.mjs';
import './upload-model.mjs';
import './waiting.mjs';
import './NavRail.jsx';
import './apps-recent.mjs';
import './app-open.mjs';
import './apps-nav.mjs';
import './lazy-screens.jsx';
import './usage-track.mjs';
import './usage-time.mjs';
import './unsaved-cards.mjs';
import './undoable-delete.mjs';
import './agent-backend.mjs';
import './new-session-backend.mjs';
import './session-default-name.mjs';
import './backend-switch.mjs';
import './bound-schedules.mjs';
import './osk-hide.mjs';
import './layers-model.mjs';
import './layer-subs.mjs';
import '../../lib/own-link.js';
