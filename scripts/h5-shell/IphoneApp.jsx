import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import Typography from '@mui/material/Typography';
import { api, t } from './common.jsx';
import { Hint, MinorHeading, Section } from './Form.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { copyText } from './copy-text.mjs';

// "iPhone app", a part of Settings → Info (`#h5-sec-iphone-app`; "Pairing" and "The page and the app" in docs/design/ios-app.md), this device's tab
// only (a code signs in to the engine that made it).
// - In a browser: "Show a pairing code" asks POST /api/system/app-pairing for a one-time code and shows it as a QR code (the server's SVG) with
//   the addresses it names, a countdown to its end, "New code" and "Copy setup link" (the `t-agent://pair?d=…` link, for a phone that cannot
//   scan this screen). A reopened group starts without a code.
// - In the iPhone app itself (its `tagentApp` script message): "App settings" opens the app's own settings sheet instead.
// Material Design 2 with the project theme: Typography variants, MUI lists and the theme's flat buttons; the QR code on white so phones read it.

// The app's handler, or null in a browser.
export function iphoneAppHandler(win = globalThis) {
  try {
    const handler = win && win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.tagentApp;
    return handler && typeof handler.postMessage === 'function' ? handler : null;
  } catch { return null; }
}

// "m:ss" until `expiresAt`, or '' once it has passed.
export function timeLeft(expiresAt, now) {
  const seconds = Math.ceil((Number(expiresAt) - Number(now)) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// The text of a refused code request.
export function pairErrorText(code) {
  const known = {
    APP_PAIR_NOT_AVAILABLE: 'The iPhone app signs in like a browser, so this T-Agent needs access with an authenticator first (the login of remote access).',
    APP_PAIR_NO_ADDRESS: 'This T-Agent has no address a phone can reach: open this page on its local network or remote address, not on 127.0.0.1.',
  };
  return t(known[code] || 'Could not make a pairing code. Try again.');
}

// The server's SVG as a picture (an <img>, so nothing in it runs).
const svgSource = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(String(svg || ''))}`;

export function IphoneAppSection({ opened }) {
  const { remote } = useDeviceTarget();
  const [pair, setPair] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setPair(null); setError(''); setCopied(false); }, [opened, remote]);
  useEffect(() => {
    if (!pair) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pair]);
  if (remote) return null;
  const app = iphoneAppHandler();
  if (app) {
    return (
      <Section id="iphone-app" title="iPhone app">
        <Hint>{t('This page is open in the T-Agent iPhone app. The app has a few settings of its own: Face ID lock, the engines it opens and signing out.')}</Hint>
        <Box><Button id="h5-iphone-app-settings" variant="outlined" onClick={() => app.postMessage('settings')}>{t('App settings')}</Button></Box>
      </Section>
    );
  }
  const make = async () => {
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      const answer = await api('POST', '/api/system/app-pairing', {});
      setPair(answer && typeof answer.link === 'string' ? answer : null);
      setNow(Date.now());
    } catch (failure) {
      setPair(null);
      setError(pairErrorText(failure && failure.message));
    } finally { setBusy(false); }
  };
  const left = pair ? timeLeft(pair.expires_at, now) : '';
  const urls = pair && Array.isArray(pair.urls) ? pair.urls.filter(url => typeof url === 'string') : [];
  const linked = pair && Array.isArray(pair.linked) ? pair.linked.filter(name => typeof name === 'string') : [];
  return (
    <Section id="iphone-app" title="iPhone app">
      <Hint>{t('The T-Agent iPhone app shows this same page, with a few things a browser cannot do: it closes any keyboard after sending, vibrates with the strength you choose and opens links in Safari. Build it on a Mac with Xcode: apps/ios/README.md in the install folder says how.')}</Hint>
      {!pair ? (
        <Box><Button id="h5-iphone-app-pair" variant="outlined" disabled={busy} onClick={make}>{t('Show a pairing code')}</Button></Box>
      ) : (
        <Box id="h5-iphone-app-code" sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, alignItems: 'flex-start' }}>
          {left ? (
            <Box
              component="img" id="h5-iphone-app-qr" src={svgSource(pair.qr_svg)} alt={t('Pairing code')}
              sx={{ width: 200, height: 200, flexShrink: 0, bgcolor: 'common.white', borderRadius: 1, p: 1, boxSizing: 'border-box' }}
            />
          ) : null}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 240px' }}>
            <Typography variant="body2" color="text.secondary">
              {t('In the app: Scan the code. The code signs the app in once, within 5 minutes; nothing else is needed.')}
            </Typography>
            <MinorHeading id="h5-iphone-app-urls-title">{t('In the code')}</MinorHeading>
            <List dense disablePadding aria-labelledby="h5-iphone-app-urls-title">
              {urls.map(url => (
                <ListItem key={url} disableGutters>
                  <ListItemText primary={url} slotProps={{ primary: { variant: 'body2', translate: 'no', sx: { fontFamily: 'monospace', overflowWrap: 'anywhere' } } }} />
                </ListItem>
              ))}
              {linked.length ? (
                <ListItem disableGutters>
                  <ListItemText primary={t(`Used when this one is down: ${linked.join(', ')}`)} slotProps={{ primary: { variant: 'body2', color: 'text.secondary' } }} />
                </ListItem>
              ) : null}
            </List>
            <Typography id="h5-iphone-app-left" variant="body2" color={left ? 'text.secondary' : 'warning.main'}>
              {left ? t(`Code expires in ${left}`) : t('This code has expired. Make a new one.')}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              <Button id="h5-iphone-app-new" disabled={busy} onClick={make}>{t('New code')}</Button>
              {left ? <Button id="h5-iphone-app-copy" onClick={async () => setCopied(await copyText(pair.link))}>{copied ? t('Copied') : t('Copy setup link')}</Button> : null}
            </Box>
          </Box>
        </Box>
      )}
      {error ? <Typography id="h5-iphone-app-error" role="alert" variant="body2" color="error.main">{error}</Typography> : null}
    </Section>
  );
}
