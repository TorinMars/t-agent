import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { api, t } from './common.jsx';
import { Hint, MinorHeading, Section } from './Form.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { PairingCode, usePairingCode } from './AppPairing.jsx';
import { SkipRulesSection } from './SkipRules.jsx';
import { VpnSection } from './Vpn.jsx';

// "Android app", a part of Settings → Info (`#h5-sec-android-app`; "Getting the app" and "The page and the app" in docs/design/android-app.md),
// this device's tab only (the file and the code come from the engine of this page).
// - In a browser: "Get the app" offers the app of this engine (GET /api/system/android-app: its own build, or the one of its version fetched from
//   the GitHub Release; the file at /api/system/android-app/apk), says it is being fetched (asked again every few seconds), or why there is none; "Sign in the app" is the one-time pairing code (AppPairing.jsx), with "Open in the app" on an Android phone, so the app on
//   this phone signs in without a scan. "Release page" (the answer's `release_url`, a GitHub page) is a text link next to Download, or under the hint when there is no app.
// - In the Android app itself (its `tagentApp` web message listener): "App settings" opens the app's own settings instead.
// - Under either, the rule card of the skipping of splash ads and pop-ups (SkipRules.jsx; "Rule files" in docs/design/android-app.md) and the card of the VPN
//   subscription (Vpn.jsx; "Page" in docs/design/android-vpn.md).
// - In the iPhone app: nothing (the iPhone part is the one that applies there).
// Material Design 2 with the project theme: Typography variants and the theme's buttons.

// The Android app's handler (the web message listener WebView puts on the window, apps/android), or null in a browser and in the iPhone app.
export function androidAppHandler(win = globalThis) {
  try {
    const handler = win && Object.prototype.hasOwnProperty.call(win, 'tagentApp') ? win.tagentApp : null;
    return handler && handler !== win && typeof handler.postMessage === 'function' ? handler : null;
  } catch { return null; }
}

// Whether the page runs on an Android phone or tablet (its user agent).
export const onAndroid = (nav = globalThis.navigator) => /\bAndroid\b/i.test(String((nav && nav.userAgent) || ''));

// "6.1 MB" for a size in bytes.
export const megabytes = size => `${(Math.max(0, Number(size) || 0) / (1024 * 1024)).toFixed(1)} MB`;

// While the engine fetches the app, the part asks again this often; after a failed fetch (the engine tries again by itself a minute later) less often.
export const FETCH_POLL_MS = 3000;
export const FETCH_ERROR_POLL_MS = 20000;

// "Getting the app of this version from GitHub…", with "12.0 MB of 29.0 MB" once the engine knows the bytes.
const fetchingText = apk => (Number(apk.fetch_total) > 0 && Number.isFinite(Number(apk.fetch_received))
  ? t(`Getting the app of this version from GitHub… ${megabytes(apk.fetch_received)} of ${megabytes(apk.fetch_total)}`)
  : t('Getting the app of this version from GitHub…'));

// The engine's `release_url`: the GitHub Release page of its version (the way to the app by hand), or null when it gave none or not a GitHub page.
export const releasePageUrl = apk => {
  const url = apk && typeof apk.release_url === 'string' ? apk.release_url : '';
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/tag\/v\d+\.\d+\.\d+$/.test(url) ? url : null;
};

const iphoneApp = (win = globalThis) => {
  try { return Boolean(win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.tagentApp); } catch { return false; }
};

export function AndroidAppSection({ opened }) {
  const { remote } = useDeviceTarget();
  const code = usePairingCode({ opened, remote, app: 'android' });
  const [apk, setApk] = useState(null);
  const app = androidAppHandler();
  useEffect(() => {
    if (remote || app) return undefined;
    let live = true;
    let timer = null;
    setApk(null);
    const ask = () => api('GET', '/api/system/android-app')
      .then(answer => {
        if (!live) return;
        const value = answer && typeof answer === 'object' ? answer : { available: false };
        setApk(value);
        if (value.fetching) timer = setTimeout(ask, FETCH_POLL_MS);
        else if (value.fetch_error) timer = setTimeout(ask, FETCH_ERROR_POLL_MS);
      })
      .catch(() => { if (live) setApk({ available: false }); });
    ask();
    return () => { live = false; clearTimeout(timer); };
  }, [opened, remote, app]);
  if (remote || iphoneApp()) return null;
  if (app) {
    return (
      <>
        <Section id="android-app" title="Android app">
          <Hint>{t('This page is open in the T-Agent Android app. The app has a few settings of its own: the lock, the engines it opens, updates, skipping of splash ads and signing out.')}</Hint>
          <Box><Button id="h5-android-app-settings" variant="outlined" onClick={() => app.postMessage('settings')}>{t('App settings')}</Button></Box>
        </Section>
        <SkipRulesSection opened={opened} />
        <VpnSection opened={opened} />
      </>
    );
  }
  const available = Boolean(apk && apk.available && typeof apk.version === 'string');
  const release = releasePageUrl(apk);
  const releaseLink = release ? (
    <Button id="h5-android-app-release" variant="text" component="a" href={release} target="_blank" rel="noopener noreferrer">{t('Release page')}</Button>
  ) : null;
  return (
    <>
    <Section id="android-app" title="Android app">
      <Hint>{t('The T-Agent Android app shows this same page, with a few things a browser cannot do: it closes any keyboard after sending, vibrates with the strength you choose and stays signed in. This engine offers the app of its own version here, without a store, and the app updates itself from it.')}</Hint>
      <MinorHeading id="h5-android-app-get-title">{t('Get the app')}</MinorHeading>
      {available ? (
        <Box id="h5-android-app-apk" sx={{ display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-start' }}>
          <Typography id="h5-android-app-version" variant="body2" color="text.secondary">{t(`Version ${apk.version} · ${megabytes(apk.size)}`)}</Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            <Button id="h5-android-app-download" variant="contained" component="a" href="/api/system/android-app/apk" download={apk.file_name || 't-agent.apk'}>{t('Download the app')}</Button>
            {releaseLink}
          </Box>
          <Hint>{t('Android asks once to allow installs from this browser. The app comes only from your own engine, not from a store.')}</Hint>
        </Box>
      ) : apk && apk.fetching ? (
        <>
          <Hint id="h5-android-app-fetching">{fetchingText(apk)}</Hint>
          {releaseLink}
        </>
      ) : apk && apk.fetch_error ? (
        <>
          <Hint id="h5-android-app-none">{t(`The app of this version could not be downloaded from GitHub (${apk.fetch_error}). It is tried again in a minute, from where it stopped. Or, on the computer that runs this engine, in the install folder: npm run build:android`)}</Hint>
          {releaseLink}
        </>
      ) : apk ? (
        <>
          <Hint id="h5-android-app-none">{t('No app is built on this engine yet. On the computer that runs it, in the install folder: npm run build:android')}</Hint>
          {releaseLink}
        </>
      ) : null}
      <MinorHeading id="h5-android-app-sign-title">{t('Sign in the app')}</MinorHeading>
      <PairingCode prefix="h5-android-app" code={code} openInApp={onAndroid()} />
    </Section>
    <SkipRulesSection opened={opened} />
    <VpnSection opened={opened} />
    </>
  );
}
