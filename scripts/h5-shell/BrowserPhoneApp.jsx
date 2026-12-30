import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { api, keep, t, tfill } from './common.jsx';
import { Actions, Feedback, Hint, Section, useFeedback } from './Form.jsx';
import { LocalOnly } from './DeviceTarget.jsx';
import { SettingsPart, ThingRow } from './SettingRows.jsx';
import { agoText } from './browser-ext-model.mjs';
import { say } from './BrowserExtSettings.jsx';
import { inAndroidApp } from './android-apps.mjs';

// T-Agent Browser of the Android app, on the Browser app's page (`app:browser`, "The phone browser joins the app" in docs/design/app-merge.md). It is turned on,
// opened and made the default browser on the phone, on its own native screen. The phones that sync their bookmarks with this engine are listed here
// ("Bookmark sync of the phone browser" in docs/design/browser-app-data.md).
const PHONES = '/api/browser-ext/phones';

function Phones({ opened }) {
  const [phones, setPhones] = useState([]);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, sayLine] = useFeedback();
  const load = async () => {
    try { const answer = await api('GET', PHONES); setPhones((answer && answer.phones) || []); }
    catch (failed) { if (failed.status !== 404) sayLine(say(failed), true); } // an older server has no such list
  };
  useEffect(() => { if (opened) { sayLine(''); void load(); } }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the page opens
  const remove = async () => {
    setBusy(true);
    try { await api('DELETE', `${PHONES}/${encodeURIComponent(removing.id)}`); setRemoving(null); sayLine('Removed'); await load(); }
    catch (failed) { setRemoving(null); sayLine(say(failed), true); }
    finally { setBusy(false); }
  };
  return (
    <LocalOnly id="h5-browser-phones-remote">
      <SettingsPart name="browser-phones" title="Phones that sync bookmarks">
        {phones.map(phone => (
          <ThingRow
            key={phone.id} data-phone={phone.id} name={phone.name}
            desc={phone.synced_at ? tfill('Last synced {1}', agoText(phone.synced_at, { t, tf: tfill })) : t('Not synced yet')}
            actions={<Button color="error" size="small" className="h5-phone-remove" onClick={() => setRemoving(phone)}>{t('Remove')}</Button>}
          />
        ))}
      </SettingsPart>
      <Feedback id="h5-browser-phones-feedback" feedback={feedback} />
      <Dialog id="h5-phone-remove" open={Boolean(removing)} onClose={busy ? undefined : () => setRemoving(null)} fullWidth maxWidth="xs" aria-labelledby="h5-phone-remove-title">
        <DialogTitle id="h5-phone-remove-title">{t('Remove this phone?')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Typography variant="body2" translate="no" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{removing ? removing.name : ''}</Typography>
          <Typography variant="body2" color="text.secondary">{t('It stops syncing bookmarks. To sync again, turn “Sync bookmarks with T-Agent” off and on in the browser on the phone.')}</Typography>
        </DialogContent>
        <DialogActions>
          <Button id="h5-phone-remove-cancel" autoFocus disabled={busy} onClick={() => setRemoving(null)}>{t('Cancel')}</Button>
          <Button id="h5-phone-remove-accept" color="error" disabled={busy} onClick={() => void remove()}>{t('Remove')}</Button>
        </DialogActions>
      </Dialog>
    </LocalOnly>
  );
}

export function BrowserPhoneSettings({ ui, opened }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <Section id="browser-phone" title="T-Agent Browser on Android">
        <Hint>{t('The Android app has its own web browser, off until you turn it on in the app. It does not read the sign-in of the T-Agent page, but a serious flaw in the browser engine could reach the app’s data.')}</Hint>
        <Hint>{t('Its bookmarks sync with your T-Agent. Cookies, history and saved logins stay on the phone.')}</Hint>
        {inAndroidApp() ? (
          <Actions>
            <Button id="h5-browser-phone-open" variant="contained" onClick={() => ui.actions.openNativeApp('browser')}>{t('Browser on this phone')}</Button>
          </Actions>
        ) : null}
      </Section>
      <Phones opened={opened} />
    </Box>
  );
}
