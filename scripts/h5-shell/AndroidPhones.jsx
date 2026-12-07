import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Pill, api, t } from './common.jsx';
import { Hint, MinorHeading } from './Form.jsx';
import { phoneRows } from './android-phones-model.mjs';

// The part of the "Android app" notifier page that the page draws itself (manifest `customUi: "android"`): the phones that have been connected to this
// engine, from GET /api/android-notices/devices (routes/android-notices.js), each with its device name, the app version and "connected now" or "last
// seen <time>". Read when the page opens and every 10 seconds while it is open. The phones are those of THIS engine: a phone is paired with one engine,
// and a message decided on another linked engine is sent through the engine that has a phone connected (services/attention-relay.js).
const POLL_MS = 10_000;

export default function AndroidPhones() {
  const [rows, setRows] = useState(null); // null until read
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let timer = null;
    const load = async () => {
      try {
        const answer = await api('GET', '/api/android-notices/devices');
        if (live) { setRows(phoneRows(answer)); setFailed(false); }
      } catch { if (live) setFailed(true); }
      if (live) timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, []);
  return (
    <Box id="h5-android-phones" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <MinorHeading>{t('Phones')}</MinorHeading>
      {failed && !rows ? <Hint>{t('The phones could not be read.')}</Hint> : null}
      {rows && !rows.length ? <Hint id="h5-android-phones-empty">{t('No phone has connected to this engine yet. Sign in to the T-Agent Android app with this engine (Settings › Info › Android app) and turn on its notifications.')}</Hint> : null}
      {(rows || []).map(row => (
        <Box key={row.name} className="h5-android-phone" data-name={row.name} data-connected={row.connected ? 'true' : 'false'} sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
            <Box component="strong" translate="no" sx={{ overflowWrap: 'anywhere' }}>{row.name}</Box>
            <Typography variant="caption" color="text.secondary" className="h5-android-phone-line">{`${row.version ? `${t('App version')} ${row.version} · ` : ''}${t(row.state)}`}</Typography>
          </Box>
          {row.connected ? <Pill className="h5-android-phone-chip" label={t('Connected')} tone="success" /> : null}
        </Box>
      ))}
      <Hint>{t('A message about a task is shown on a phone connected to this engine. When this engine has no phone, it is sent through a linked engine that has one.')}</Hint>
    </Box>
  );
}
