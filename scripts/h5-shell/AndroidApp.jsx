import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import { Pill, api, t } from './common.jsx';
import { Hint } from './Form.jsx';
import { ButtonRow, NoteRow, SettingsPart, ThingRow } from './SettingRows.jsx';
import { SETTINGS_LISTS, dense } from './theme.mjs';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { PairingCode, usePairingCode } from './AppPairing.jsx';
import { androidAppHandler, iphoneAppHandler } from './phone-apps.mjs';

const PRODUCT = 'T-Agent'; // the product's name, the same in every language

export { androidAppHandler };

// "Android app", a part of Settings → Apps (`#h5-sec-android-app`; "Getting the app" and "The page and the app" in docs/design/android-app.md),
// this device's tab only (the file and the code come from the engine of this page), and only while this engine serves the phone apps (AppsGroup.jsx:
// it is the main engine, or none is marked).
// - In a browser: the app's row offers the app of this engine (GET /api/system/android-app: its own build, or the one of its version fetched from
//   the GitHub Release; the file at /api/system/android-app/apk), says it is being fetched (asked again every few seconds), or why there is none; the row "Sign in the app" is the one-time pairing code (AppPairing.jsx), with "Open in the app" on an Android phone, so the app on
//   this phone signs in without a scan. "Release page" (the answer's `release_url`, a GitHub page) is a text link next to Download, on the app's row.
// - In the Android app itself (its `tagentApp` web message listener): "App settings" opens the app's own settings instead.
// - Under either, one line says where the VPN subscription and the rules of skipping ads are edited now: in the Android app (Settings › VPN, Settings › Skip
//   ads; "The settings tree" in docs/design/android-app-settings.md). Their cards left the page; an old link to them (?settings=vpn, ?settings=skip-rules) lands
//   here (settings-target.mjs).
// - In the iPhone app: nothing (the iPhone part is the one that applies there).
// Rows (SettingRows.jsx; "Settings rows" in docs/design/settings-rows.md): the app is a thing with its version or state as the dim line, a chip and
// text buttons; the description is the part's hint.

// Whether the page runs on an Android phone or tablet (its user agent).
export const onAndroid = (nav = globalThis.navigator) => /\bAndroid\b/i.test(String((nav && nav.userAgent) || ''));

// "6.1 MB" for a size in bytes.
// Where the VPN subscription and the rules of skipping ads are edited now (their cards left the page).
export const MOVED_TO_APP = 'VPN subscription and skip-ad rules: edit this in the Android app: Settings › VPN / Skip ads.';

export const megabytes = size => `${(Math.max(0, Number(size) || 0) / (1024 * 1024)).toFixed(1)} MB`;

// While the engine fetches the app, the part asks again this often; after a failed fetch (the engine tries again by itself a minute later) less often.
export const FETCH_POLL_MS = 3000;
export const FETCH_ERROR_POLL_MS = 20000;

// "Getting the app of this version…", with "12.0 MB of 29.0 MB" once the engine knows the bytes. A delta (`fetch_size`: the whole app, larger
// than the bytes to fetch) says it fetches only the changed parts ("Delta updates" in docs/design/android-app-delta.md).
export const fetchingText = apk => {
  if (!(Number(apk.fetch_total) > 0 && Number.isFinite(Number(apk.fetch_received)))) return t('Getting the app of this version…');
  if (Number(apk.fetch_size) > Number(apk.fetch_total)) {
    return t(`Getting the changed parts of the app… ${megabytes(apk.fetch_received)} of ${megabytes(apk.fetch_total)} (the app is ${megabytes(apk.fetch_size)})`);
  }
  return t(`Getting the app of this version… ${megabytes(apk.fetch_received)} of ${megabytes(apk.fetch_total)}`);
};

// The engine's `release_url`: the GitHub Release page of its version (the way to the app by hand), or null when it gave none or not a GitHub page.
export const releasePageUrl = apk => {
  const url = apk && typeof apk.release_url === 'string' ? apk.release_url : '';
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/tag\/v\d+\.\d+\.\d+$/.test(url) ? url : null;
};

const CHIP = { flexShrink: 0, height: SETTINGS_LISTS.chip.height, fontSize: SETTINGS_LISTS.chip.fontSize };
const smallButton = { whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) };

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
  if (remote || iphoneAppHandler()) return null;
  if (app) {
    return (
      <SettingsPart
        sec="android-app" title="Android app"
        hint={<Hint>{t('This page is open in the T-Agent Android app. The app has settings of its own: VPN, skip ads, the floating ball, notifications, account and security, and updates.')}</Hint>}
      >
        <ButtonRow title={t('This app')} buttonId="h5-android-app-settings" buttonLabel={t('App settings')} onClick={() => app.postMessage('settings')} />
        <NoteRow><Hint id="h5-android-app-moved">{t(MOVED_TO_APP)}</Hint></NoteRow>
      </SettingsPart>
    );
  }
  const available = Boolean(apk && apk.available && typeof apk.version === 'string');
  const release = releasePageUrl(apk);
  const releaseLink = release ? (
    <Button id="h5-android-app-release" component="a" href={release} target="_blank" rel="noopener noreferrer" sx={smallButton}>{t('Release page')}</Button>
  ) : null;
  // What the app's row says: [tone of the chip, its word, id of the dim line, the dim line].
  const [tone, state, lineId, line] = !apk ? [] : available
    ? ['success', 'Ready to download', 'h5-android-app-version', t(`Version ${apk.version} · ${megabytes(apk.size)}`)]
    : apk.fetching ? ['default', 'Downloading', 'h5-android-app-fetching', fetchingText(apk)]
      : apk.fetch_error ? ['error', 'Failed', 'h5-android-app-none', t(`The app of this version could not be downloaded (${apk.fetch_error}). It is tried again in a minute, from where it stopped. Or, on the computer that runs this engine, in the install folder: npm run build:android`)]
        : ['warning', 'Not built', 'h5-android-app-none', t('No app is built on this engine yet. On the computer that runs it, in the install folder: npm run build:android')];
  return (
    <SettingsPart
      sec="android-app" title="Android app"
      hint={(
        <>
          <Hint>{t('The T-Agent Android app shows this same page, with a few things a browser cannot do: it closes any keyboard after sending, vibrates with the strength you choose and stays signed in. This engine offers the app of its own version here, without a store, and the app updates itself from it.')}</Hint>
          {available ? <Hint>{t('Android asks once to allow installs from this browser. The app comes only from your own engine, not from a store.')}</Hint> : null}
        </>
      )}
    >
      {apk ? (
        <ThingRow
          stack className="h5-android-app-row" name={PRODUCT} chips={<Pill className="h5-app-state" tone={tone} label={t(state)} sx={CHIP} />}
          desc={line} descProps={{ id: lineId }}
          actions={available ? (
            <>
              <Button id="h5-android-app-download" component="a" href="/api/system/android-app/apk" download={apk.file_name || 't-agent.apk'} sx={smallButton}>{t('Download the app')}</Button>
              {releaseLink}
            </>
          ) : releaseLink}
        />
      ) : null}
      <PairingCode prefix="h5-android-app" code={code} openInApp={onAndroid()} />
      <NoteRow><Hint id="h5-android-app-moved">{t(MOVED_TO_APP)}</Hint></NoteRow>
    </SettingsPart>
  );
}
