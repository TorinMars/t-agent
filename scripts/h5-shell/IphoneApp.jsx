import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Hint, Section } from './Form.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { PairingCode, pairErrorText, timeLeft, usePairingCode } from './AppPairing.jsx';
import { androidAppHandler } from './AndroidApp.jsx';

export { pairErrorText, timeLeft };

// "iPhone app", a part of Settings → Info (`#h5-sec-iphone-app`; "Pairing" and "The page and the app" in docs/design/ios-app.md), this device's tab
// only (a code signs in to the engine that made it).
// - In a browser: the one-time pairing code (AppPairing.jsx).
// - In the iPhone app itself (its `tagentApp` script message): "App settings" opens the app's own settings sheet instead.
// - In the Android app: nothing (the Android part is the one that applies there).
// Material Design 2 with the project theme: Typography variants and the theme's flat buttons.

// The iPhone app's handler (WebKit's script message handler), or null in a browser and in the Android app.
export function iphoneAppHandler(win = globalThis) {
  try {
    const handler = win && win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.tagentApp;
    return handler && typeof handler.postMessage === 'function' ? handler : null;
  } catch { return null; }
}

export function IphoneAppSection({ opened }) {
  const { remote } = useDeviceTarget();
  const code = usePairingCode({ opened, remote, app: 'iphone' });
  if (remote || androidAppHandler()) return null;
  const app = iphoneAppHandler();
  if (app) {
    return (
      <Section id="iphone-app" title="iPhone app">
        <Hint>{t('This page is open in the T-Agent iPhone app. The app has a few settings of its own: Face ID lock, the engines it opens and signing out.')}</Hint>
        <Box><Button id="h5-iphone-app-settings" variant="outlined" onClick={() => app.postMessage('settings')}>{t('App settings')}</Button></Box>
      </Section>
    );
  }
  return (
    <Section id="iphone-app" title="iPhone app">
      <Hint>{t('The T-Agent iPhone app shows this same page, with a few things a browser cannot do: it closes any keyboard after sending, vibrates with the strength you choose and opens links in Safari. Build it on a Mac with Xcode: apps/ios/README.md in the install folder says how.')}</Hint>
      <PairingCode prefix="h5-iphone-app" code={code} />
    </Section>
  );
}
