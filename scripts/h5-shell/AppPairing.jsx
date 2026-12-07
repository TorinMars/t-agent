import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import Typography from '@mui/material/Typography';
import { api, t } from './common.jsx';
import { MinorHeading } from './Form.jsx';
import { copyText } from './copy-text.mjs';

// The one-time pairing code of the phone apps, shared by "iPhone app" (IphoneApp.jsx) and "Android app" (AndroidApp.jsx) in Settings → Info
// ("Pairing" in docs/design/ios-app.md and docs/design/android-app.md). "Show a pairing code" asks POST /api/system/app-pairing for a code and
// shows it as a QR code (the server's SVG, as a picture on white so phones read it) with the addresses it names, a countdown to its end, "New
// code" and "Copy setup link" (the `t-agent://pair?d=…` link, for a phone that cannot scan this screen). On an Android phone "Open in the app"
// follows the same link, so the app installed on this phone signs in without a scan. A reopened group starts without a code.

// "m:ss" until `expiresAt`, or '' once it has passed.
export function timeLeft(expiresAt, now) {
  const seconds = Math.ceil((Number(expiresAt) - Number(now)) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// The text of a refused code request, for the iPhone app ('iphone') or the Android app ('android').
export function pairErrorText(code, app = 'iphone') {
  const notAvailable = app === 'android'
    ? 'The Android app signs in like a browser, so this T-Agent needs access with an authenticator first (the login of remote access).'
    : 'The iPhone app signs in like a browser, so this T-Agent needs access with an authenticator first (the login of remote access).';
  const known = {
    APP_PAIR_NOT_AVAILABLE: notAvailable,
    APP_PAIR_NO_ADDRESS: 'This T-Agent has no address a phone can reach: open this page on its local network or remote address, not on 127.0.0.1.',
  };
  return t(known[code] || 'Could not make a pairing code. Try again.');
}

// The server's SVG as a picture (an <img>, so nothing in it runs).
const svgSource = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(String(svg || ''))}`;

// The code and its state; cleared when the group opens again or the tab changes. `app` picks the error texts.
export function usePairingCode({ opened, remote, app }) {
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
      setError(pairErrorText(failure && failure.message, app));
    } finally { setBusy(false); }
  };
  const copy = async () => setCopied(await copyText(pair.link));
  return { pair, error, busy, copied, now, make, copy };
}

// The button, then the code. `prefix` names the element ids (`h5-iphone-app`, `h5-android-app`); `openInApp` adds "Open in the app".
export function PairingCode({ prefix, code, openInApp = false }) {
  const { pair, error, busy, copied, now, make, copy } = code;
  const left = pair ? timeLeft(pair.expires_at, now) : '';
  const urls = pair && Array.isArray(pair.urls) ? pair.urls.filter(url => typeof url === 'string') : [];
  const linked = pair && Array.isArray(pair.linked) ? pair.linked.filter(name => typeof name === 'string') : [];
  return (
    <>
      {!pair ? (
        <Box><Button id={`${prefix}-pair`} variant="outlined" disabled={busy} onClick={make}>{t('Show a pairing code')}</Button></Box>
      ) : (
        <Box id={`${prefix}-code`} sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, alignItems: 'flex-start' }}>
          {left ? (
            <Box
              component="img" id={`${prefix}-qr`} src={svgSource(pair.qr_svg)} alt={t('Pairing code')}
              sx={{ width: 200, height: 200, flexShrink: 0, bgcolor: 'common.white', borderRadius: 1, p: 1, boxSizing: 'border-box' }}
            />
          ) : null}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 240px' }}>
            <Typography variant="body2" color="text.secondary">
              {t('In the app: Scan the code. The code signs the app in once, within 5 minutes; nothing else is needed.')}
            </Typography>
            <MinorHeading id={`${prefix}-urls-title`}>{t('In the code')}</MinorHeading>
            <List dense disablePadding aria-labelledby={`${prefix}-urls-title`}>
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
            <Typography id={`${prefix}-left`} variant="body2" color={left ? 'text.secondary' : 'warning.main'}>
              {left ? t(`Code expires in ${left}`) : t('This code has expired. Make a new one.')}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {openInApp && left ? <Button id={`${prefix}-open`} variant="outlined" component="a" href={pair.link}>{t('Open in the app')}</Button> : null}
              <Button id={`${prefix}-new`} disabled={busy} onClick={make}>{t('New code')}</Button>
              {left ? <Button id={`${prefix}-copy`} onClick={copy}>{copied ? t('Copied') : t('Copy setup link')}</Button> : null}
            </Box>
          </Box>
        </Box>
      )}
      {error ? <Typography id={`${prefix}-error`} role="alert" variant="body2" color="error.main">{error}</Typography> : null}
    </>
  );
}
