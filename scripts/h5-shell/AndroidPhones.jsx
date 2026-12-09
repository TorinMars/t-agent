import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Pill, api, t } from './common.jsx';
import { Actions, Feedback, Hint, MinorHeading, failure, useFeedback } from './Form.jsx';
import { phoneRows } from './android-phones-model.mjs';

// The part of the "Android app" notifier page that the page draws itself (manifest `customUi: "android"`): the phones that have been connected to this
// engine, from GET /api/android-notices/devices (routes/android-notices.js), each with its device name, the app version and "connected now" or "last
// seen <time>". Read when the page opens and every 10 seconds while it is open. The phones are those of THIS engine: a phone is paired with one engine,
// and a message decided on another linked engine is sent through the engine that has a phone connected (services/attention-relay.js).
const POLL_MS = 10_000;

export default function AndroidPhones() {
  const [rows, setRows] = useState(null); // null until read
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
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
  // "Test call": a call notice (the phone rings like an incoming call) through this engine, or through the linked engine that has the app.
  const testCall = async () => {
    setBusy(true);
    try {
      const result = await api('POST', '/api/attention-notify/android/test', { kind: 'call' });
      // A linked engine of a version before calls sends its test message instead (its answer is not `call_sent`): say so, not "call sent".
      const relayedMessage = result.via && result.outcome !== 'call_sent';
      say(result.ok === false ? `${t('Test failed')}: ${t(result.message || '')}`
        : relayedMessage ? `Sent as a test message through ${result.via}: that engine needs an update before the phone can ring`
          : result.via ? `Test call sent through ${result.via}` : result.message || 'Test call sent', result.ok === false);
    } catch (error) { say(failure(error), true); } finally { setBusy(false); }
  };
  return (
    <Box id="h5-android-phones" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <MinorHeading>{t('Phones')}</MinorHeading>
      {failed && !rows ? <Hint>{t('The phones could not be read.')}</Hint> : null}
      {rows && !rows.length ? <Hint id="h5-android-phones-empty">{t('No phone has connected to this engine yet. Sign in to the T-Agent Android app with this engine (Settings › Apps › Android app) and turn on its notifications.')}</Hint> : null}
      {(rows || []).map(row => (
        <Box key={row.name} className="h5-android-phone" data-name={row.name} data-connected={row.connected ? 'true' : 'false'} sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
            <Box component="strong" translate="no" sx={{ overflowWrap: 'anywhere' }}>{row.name}</Box>
            <Typography variant="caption" color="text.secondary" className="h5-android-phone-line">{`${row.version ? `${t('App version')} ${row.version} · ` : ''}${t(row.state)}`}</Typography>
          </Box>
          {row.connected ? <Pill className="h5-android-phone-chip" label={t('Connected')} tone="success" /> : null}
        </Box>
      ))}
      <Actions>
        <Button id="h5-android-test-call" disabled={busy} onClick={() => void testCall()}>{t('Test call')}</Button>
      </Actions>
      <Feedback id="h5-android-test-call-feedback" feedback={feedback} />
      <Hint>{t('Test call rings the phone like an incoming call, the way the Call mode of the rules does. It needs a connected phone with an updated app.')}</Hint>
      <Hint>{t('A message about a task is shown on a phone connected to this engine. When this engine has no phone, it is sent through a linked engine that has one.')}</Hint>
    </Box>
  );
}
