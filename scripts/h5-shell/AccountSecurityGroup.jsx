import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import { DialogError, api, confirmAsk, t } from './common.jsx';
import { Feedback, Field, Group, Hint, digitsOnly, failure, useFeedback } from './Form.jsx';
import { RowAnchor, RowNotes, SettingRow, SettingsPart, NoteRow } from './SettingRows.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { InTab, OwnPageNote, useDeviceTarget, useSettingsTab } from './DeviceTarget.jsx';
import { partShown } from './settings-tabs.mjs';
import { dense } from './theme.mjs';
import { AccessAlertsSection, AccessDevicesSection } from './AccessLog.jsx';
import { PasskeysSection } from './Passkeys.jsx';
import { LinkedAnswersSection } from './LinkedAnswersSettings.jsx';
import { TokenList } from './AttentionSettings.jsx';

// The address this page was opened at, to come back to after a login or a switch: `/` or `/h5` (an iPhone Home Screen app starts at /h5).
const pagePath = () => (/^\/h5(\/|$)/.test(location.pathname) ? '/h5' : '/');

const smallButton = { whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) };

// From local access only to external access: the dialog with the authenticator's code (when one is bound). `submit(code)` sends the request and
// resolves to the sentence of a refusal, which keeps the dialog open, or to '' when the page goes away.
function AllowExternalDialog({ open, bound, onClose, submit }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async event => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const refused = await submit(code.trim());
    setBusy(false);
    setError(refused);
  };
  return (
    <Dialog
      id="h5-access-mode" open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="h5-access-mode-title" aria-describedby="h5-access-mode-text"
      slotProps={{ transition: { onExited: () => { setCode(''); setError(''); } } }}
    >
      <Box component="form" autoComplete="off" noValidate onSubmit={event => void send(event)}>
        <DialogTitle id="h5-access-mode-title">{t('Allow external access?')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <DialogContentText id="h5-access-mode-text" variant="body2">{t('A login with the authenticator is needed after the switch. Phones, other computers and remote clients can connect again.')}</DialogContentText>
          {bound ? (
            <Field
              id="h5-access-code" label="6-digit authenticator code" value={code} autoFocus disabled={busy} error={Boolean(error)}
              onChange={event => { setCode(digitsOnly(event.target.value, 6)); setError(''); }} autoComplete="one-time-code" htmlInput={{ inputMode: 'numeric' }} sx={{ mt: 0.5 }}
            />
          ) : null}
          {error ? <DialogError id="h5-access-mode-error">{error}</DialogError> : null}
        </DialogContent>
        <DialogActions>
          <Button id="h5-access-mode-cancel" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button id="h5-access-mode-switch" type="submit" variant={bound ? 'contained' : 'text'} disabled={busy}>{t('Switch')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

// "Sign-in" of a device's tab: the access mode and the authenticator.
function SignInPart({ info, loaded, feedback, say, reload }) {
  const { remote } = useDeviceTarget();
  const { scope } = useSettingsTab();
  const [busy, setBusy] = useState(false);
  const [allow, setAllow] = useState(false);
  if (!partShown('access', scope)) return null;
  // Sends the switch: '' when the page goes on (a reload, the setup page, the notice of a locked-out device), else the sentence of the refusal.
  const send = async body => {
    setBusy(true);
    say('');
    try {
      const result = await api('POST', '/auth/mode', body);
      // A phone is not the local machine: switching to local access only locks this page out too.
      if (result.locked_out) { say('Switched to local access only. This device is not the local machine and can no longer connect; use the browser on the server itself.'); return ''; }
      location.replace(pagePath());
      return '';
    } catch (error) {
      const data = error.data || {};
      if (data.error === 'AUTHENTICATOR_BINDING_REQUIRED') { location.href = (data.redirect || '/auth/setup?return_to=/').replace(/return_to=[^&]*/, `return_to=${pagePath()}`); return ''; }
      return failure(Object.assign(new Error(data.error || error.message), { data }));
    } finally { setBusy(false); }
  };
  const change = async () => {
    say('');
    if (info.local) { setAllow(true); return; }
    if (!await confirmAsk({
      title: t('Switch to local access only?'),
      body: [t('No code is needed after the switch.'), t('Phones, other computers and remote clients (including connections that use this Client as an engine) can no longer reach it.'), t('Sessions on other devices end immediately.')],
      confirmLabel: t('Switch'), destructive: true,
    })) return;
    const refused = await send({ mode: 'local' });
    if (refused) say(refused, true);
  };
  const mode = !loaded ? '' : t(info.local
    ? 'Local access only: only this machine is accepted, with no code; other devices and remote clients cannot reach it.'
    : 'Authenticator and external access: a login is required; phones, other computers and remote clients can connect.');
  return (
    <SettingsPart name="sign-in" title="Sign-in">
      <RowAnchor sec="access">
        {remote ? <NoteRow><Box component="span" id="h5-sec-access-title" sx={{ typography: 'body1' }}>{t('Access mode')}</Box><OwnPageNote id="h5-access-remote" /></NoteRow> : (
          <SettingRow
            title={t('Access mode')} titleId="h5-sec-access-title" side={<ScopeLabel id="access" />} desc={mode} descId="h5-access-hint"
            control={<Button id="h5-access-switch" color="warning" disabled={busy || !loaded} onClick={() => void change()} sx={smallButton}>{t('Change…')}</Button>}
            extra={loaded && !info.local && info.loopbackOnly
              ? <Hint id="h5-access-listen">{`${t('Note: the service currently listens only on')} ${info.host}. ${t('To let other devices connect, set HOST=0.0.0.0 in .env and restart the service.')}`}</Hint>
              : null}
          />
        )}
        <RowNotes><Feedback id="h5-access-feedback" feedback={feedback} /></RowNotes>
      </RowAnchor>
      <RowAnchor sec="authenticator">
        {remote ? <NoteRow><Box component="span" id="h5-sec-authenticator-title" sx={{ typography: 'body1' }}>{t('Authenticator')}</Box><OwnPageNote id="h5-authenticator-remote" /></NoteRow> : (
          <SettingRow
            title={t('Authenticator')} titleId="h5-sec-authenticator-title" side={<ScopeLabel id="authenticator" />}
            desc={t('Computer and phone share one binding. A login lasts 30 days and renews while in use. Replacing it ends the old authenticator, its recovery codes and other devices’ logins at once.')}
            control={<Button id="h5-authenticator-replace" component="a" href={`/auth/setup?return_to=${pagePath()}`} sx={smallButton}>{t('Replace…')}</Button>}
          />
        )}
      </RowAnchor>
      <AllowExternalDialog
        open={allow} bound={info.bound} onClose={() => setAllow(false)}
        submit={async code => { const refused = await send({ mode: 'remote', code }); if (!refused) { setAllow(false); void reload(); } return refused; }}
      />
    </SettingsPart>
  );
}

// "Account and security" ("Lists of things" in docs/design/settings-rows.md). The Shared tab: the alerts about new devices and the answers from linked
// devices. A device's tab: how it is signed in to, its passkeys (Passkeys.jsx, not in local-access mode), the devices that used it with their sign-ins
// (AccessLog.jsx) and the CLI tokens (AttentionSettings.jsx). Log out is a button in the foot of the home's list (LogoutButton).
export function AccountSecurityGroup({ ui, request }) {
  const [opened, setOpened] = useState(0);
  const [info, setInfo] = useState({ local: false, loopbackOnly: false, host: '', bound: false });
  const [loaded, setLoaded] = useState(false);
  const [feedback, say] = useFeedback();
  const { scope } = useSettingsTab();
  const load = async () => {
    try {
      const user = await api('GET', '/auth/me');
      setInfo({ local: user.access_mode === 'local', loopbackOnly: ['127.0.0.1', '::1', 'localhost'].includes(user.listen_host), host: user.listen_host, bound: Boolean(user.authenticator_bound) });
      setLoaded(true);
      say('');
    } catch (error) { say(failure(error), true); }
  };
  return (
    <Group id="account-security" title="Account and security" onOpen={() => { setOpened(count => count + 1); void load(); }} request={request}>
      {partShown('access-alerts', scope) || partShown('linked-answers', scope) ? (
        <SettingsPart name="alerts" title="Alerts and requests">
          <InTab part="access-alerts"><AccessAlertsSection opened={opened} /></InTab>
          <InTab part="linked-answers"><LinkedAnswersSection opened={opened} /></InTab>
        </SettingsPart>
      ) : null}
      <InTab part="access"><SignInPart info={info} loaded={loaded} feedback={feedback} say={say} reload={load} /></InTab>
      <InTab part="passkeys"><PasskeysSection opened={opened} local={!loaded || info.local} ui={ui} /></InTab>
      <InTab part="access-devices"><AccessDevicesSection opened={opened} /></InTab>
      <InTab part="cli-tokens"><TokenList opened={opened} /></InTab>
    </Group>
  );
}
