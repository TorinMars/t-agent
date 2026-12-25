import { useEffect, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { mainState, refreshMainEngine, subscribe as subscribeMain } from './main-engine-store.mjs';
import { GATE_SETTINGS, GATE_TITLE, OPEN_MAIN, gateSteps, gateText, phoneAppHandler, phoneAppsMain } from './phone-apps.mjs';
import { screenDialog } from './screen-dialog.mjs';

// How old the page's view of the main engine may be when the app comes back to the front before it is read again.
const RECHECK_MS = 60_000;

// The screen that blocks a phone app signed in to an engine that is not the main one ("Phone apps" in "Main engine" of docs/design/settings-sync.md;
// "Signed in to another engine" in docs/design/android-app.md and docs/design/ios-app.md). Only inside the Android or iPhone app (its `tagentApp`
// handler; phone-apps.mjs): the page reads GET /api/main-engine at start and again when the app comes back to the front, and while `apps_main` names
// another engine, nothing of the page can be used. It says the app works only with "<name>, the main engine", how to connect to it (a pairing code
// made in Settings › Apps there, then Connect to another T-Agent in App settings) and that App settings has Sign out; "App settings" opens the app's
// own settings (the `settings` message every app version knows), "Open <name>" the main engine's page in the browser when its address is known.
// It covers installed apps of every version, because the engine serves this page. Material Design 2: a full-screen dialog without a close button,
// text buttons at the bottom right (the one dialog pattern).
export function PhoneAppGate() {
  const app = phoneAppHandler();
  const known = useSyncExternalStore(subscribeMain, mainState);
  useEffect(() => {
    if (!app) return undefined;
    void refreshMainEngine();
    const again = () => {
      if (document.visibilityState === 'visible' && Date.now() - (mainState().at || 0) > RECHECK_MS) void refreshMainEngine();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [app]);
  const main = app ? phoneAppsMain(known.view) : null;
  if (!main) return null;
  return (
    <Dialog id="h5-app-gate" open {...screenDialog(true)} aria-labelledby="h5-app-gate-title" aria-describedby="h5-app-gate-text" onClose={() => {}} disableEscapeKeyDown>
      <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 2, minHeight: '100%', maxWidth: 480, mx: 'auto', px: 3, py: 6, boxSizing: 'border-box' }}>
        <Typography id="h5-app-gate-title" component="h2" variant="h6">{t(GATE_TITLE)}</Typography>
        <Typography id="h5-app-gate-text" variant="body1">{t(gateText(main.name))}</Typography>
        <Typography id="h5-app-gate-steps" variant="body2" color="text.secondary">{t(gateSteps(main.name))}</Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, justifyContent: 'flex-end', pt: 1 }}>
          {main.url ? <Button id="h5-app-gate-open-main" variant="text" component="a" href={main.url} target="_blank" rel="noopener noreferrer">{t(OPEN_MAIN(main.name))}</Button> : null}
          <Button id="h5-app-gate-settings" variant="text" onClick={() => { try { app.postMessage('settings'); } catch { /* the app is gone */ } }}>{t(GATE_SETTINGS)}</Button>
        </Box>
      </Box>
    </Dialog>
  );
}
