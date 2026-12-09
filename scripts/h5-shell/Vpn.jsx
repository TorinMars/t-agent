import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import TextField from './TextField.jsx';
import { api, confirmAsk, errorText, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, MinorHeading, Section, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { copyText } from './copy-text.mjs';

// "VPN (Android app)", the card of the VPN profile in the Android app part of Settings → Info (`#h5-sec-vpn`; "Page" in docs/design/android-vpn.md). The
// subscription address of a Clash profile is typed here once; it is stored encrypted and shared by every linked engine (settings sync group `vpn`), each
// engine fetches the profile itself, and the Android app gets it from its engine. The address and the profile never come back to this page: it shows a hint
// of the address (its host and last 4 characters), the time of the last update, the counts and the last error.
//   GET  /api/vpn/config      { has_subscription, subscription_hint, update_hours, profile: { updated_at, proxies, groups, error }, token: { has_token, created_at } }
//   PUT  /api/vpn/config      { subscription_url?, update_hours? }  (an empty address removes the subscription)
//   POST /api/vpn/refresh     fetch the profile now
//   (apps: { mode, count } is read-only here; the phone sets the list through /api/android-app/vpn-apps)
//   POST /api/vpn/token       { token, created_at }: the profile address for another Clash app (shown once);  DELETE /api/vpn/token removes it
const BASE = '/api/vpn';
const INTERVALS = [[6, 'Every 6 hours'], [12, 'Every 12 hours'], [24, 'Every 24 hours'], [48, 'Every 48 hours'], [0, 'Manual only']];
export const PROFILE_PATH = '/api/android-app/vpn-profile';

const whenText = ms => {
  const at = Number(ms);
  if (!at) return '';
  try { return new Date(at).toLocaleString(); } catch { return ''; }
};

// The status line under the card's buttons: the time of the last update with the counts, or why there is no profile, with the last error after it.
export function statusLines(view) {
  if (!view || !view.has_subscription) return [];
  const profile = view.profile || {};
  const lines = [];
  if (profile.updated_at) lines.push({ text: t(`Updated ${whenText(profile.updated_at)} · ${profile.proxies} proxies · ${(profile.groups || []).length} groups`), error: false });
  else if (!profile.error) lines.push({ text: t('No profile has been fetched yet.'), error: false });
  if (profile.error) lines.push({ text: `${t('Last update failed')}: ${t(profile.error)}`, error: true });
  return lines;
}

// The apps line: which apps the VPN carries (chosen in the Android app; read-only here).
export function appsLine(view) {
  const apps = view && view.apps ? view.apps : { mode: 'all', count: 0 };
  if (apps.mode === 'allow') return t(`Apps: only ${apps.count} selected apps (chosen in the Android app)`);
  if (apps.mode === 'deny') return t(`Apps: all apps except ${apps.count} (chosen in the Android app)`);
  return t('Apps: all apps (the choice is made in the Android app)');
}

// The profile address of another Clash app: this page's address (the one the person reached this engine at) and the token.
export const profileAddress = (origin, token) => `${origin}${PROFILE_PATH}?token=${token}`;

export function VpnSection({ opened }) {
  const [view, setView] = useState(null);
  const [address, setAddress] = useState('');
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(''); // the profile address just made (the token is shown once)
  const [feedback, say, clearSaved] = useFeedback();
  const [synced, track] = useSyncAfterSave('vpn');
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const guard = useUnsavedGuard({ address, hours }, { title: 'VPN (Android app)', group: 'info' });

  const take = answer => {
    if (!live.current) return;
    setView(answer);
    setHours(answer.update_hours);
    setAddress('');
    guard.loaded({ address: '', hours: answer.update_hours });
  };
  const load = async () => {
    try { take(await api('GET', `${BASE}/config`)); say(''); } catch (error) { if (live.current) say(`${t('Failed')}: ${errorText(error)}`, true); }
  };
  useOnOpen(opened, () => (guard.unsaved() ? undefined : load()));

  const run = async work => {
    setBusy(true);
    say('');
    try { return await work(); } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); return null; } finally { if (live.current) setBusy(false); }
  };
  const save = () => run(async () => {
    const body = { update_hours: hours };
    if (address.trim()) body.subscription_url = address.trim();
    const answer = await api('PUT', `${BASE}/config`, body);
    take(answer);
    say(answer.profile && answer.profile.error ? 'Saved, but the profile could not be fetched' : 'Subscription saved');
    void track();
  });
  const update = () => run(async () => {
    const answer = await api('POST', `${BASE}/refresh`);
    take(answer);
    say(answer.profile && answer.profile.error ? 'The profile could not be updated' : 'Profile updated');
  });
  const remove = async () => {
    if (!await confirmAsk({ title: t('Remove the subscription?'), body: [t('The address and the profile are removed from every linked device. The VPN in the app keeps its last copy until it is started again.')], confirmLabel: t('Remove'), destructive: true })) return;
    await run(async () => {
      take(await api('PUT', `${BASE}/config`, { subscription_url: '' }));
      setFresh('');
      say('Subscription removed');
      void track();
    });
  };
  const makeAddress = () => run(async () => {
    const answer = await api('POST', `${BASE}/token`);
    setFresh(profileAddress(window.location.origin, answer.token));
    await load();
    say('The profile address is ready. Copy it now: it is not shown again.');
  });
  const removeAddress = () => run(async () => {
    take(await api('DELETE', `${BASE}/token`));
    setFresh('');
    say('The profile address was removed');
  });
  const copy = async () => { say(await copyText(fresh) ? 'Copied' : 'Select the address and copy it', false); };

  const saved = Boolean(view && view.has_subscription);
  const token = view && view.token ? view.token : { has_token: false, created_at: null };
  const lines = statusLines(view);
  return (
    <Section id="vpn" title="VPN (Android app)" aside={<ScopeLabel id="vpn" scope="shared" />}>
      <Hint>{t('The T-Agent Android app uses this profile for its VPN. The address is stored encrypted and shared with your linked devices.')}</Hint>
      <Box id="h5-vpn" aria-busy={view ? 'false' : 'true'} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Field
          id="h5-vpn-url" label="Subscription address" value={address} disabled={busy || !view} placeholder={saved ? view.subscription_hint : 'https://'}
          onChange={event => { setAddress(event.target.value); clearSaved(); }} htmlInput={{ inputMode: 'url' }}
          helperText={saved ? t(`Saved: ${view.subscription_hint}. Type a new address to replace it.`) : t('The web address your provider gives for a Clash profile.')}
        />
        <TextField
          id="h5-vpn-hours" select label={t('Update every')} size="small" fullWidth value={hours} disabled={busy || !view}
          onChange={event => { setHours(Number(event.target.value)); clearSaved(); }} slotProps={{ select: { native: true } }}
        >
          {INTERVALS.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </TextField>
        {lines.length ? (
          <Box id="h5-vpn-status" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            {lines.map((line, index) => <Typography key={index} variant="body2" color={line.error ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>{line.text}</Typography>)}
          </Box>
        ) : null}
        {view ? <Typography id="h5-vpn-apps" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{appsLine(view)}</Typography> : null}
      </Box>
      <Actions>
        <Button id="h5-vpn-remove" color="error" disabled={busy || !saved} onClick={() => void remove()}>{t('Remove subscription')}</Button>
        <Button id="h5-vpn-update" disabled={busy || !saved} onClick={() => void update()}>{t('Update now')}</Button>
        <Button id="h5-vpn-save" variant="contained" disabled={busy || !view || !guard.unsaved()} onClick={() => void save()}>{t('Save')}</Button>
      </Actions>
      <Feedback id="h5-vpn-feedback" feedback={feedback} />
      <SyncNote id="h5-vpn-sync" note={synced} />
      <Hint>{t('T-Agent itself is an app like any other in the app choice of the VPN: when the VPN carries it, its connection to your engine follows the rules of the profile. The notices about the VPN core are in the app settings.')}</Hint>
      <MinorHeading id="h5-vpn-address-title">{t('Profile address for other Clash apps')}</MinorHeading>
      <Hint>{t('Another Clash app can subscribe to this address instead of the one from your provider. It works while that phone can reach this engine. Keep it private: anyone who has it can read the profile.')}</Hint>
      {fresh ? (
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
          <Field id="h5-vpn-address" label="Profile address (shown once)" value={fresh} onFocus={event => event.target.select()} htmlInput={{ readOnly: true }} />
          <Button id="h5-vpn-copy" variant="outlined" onClick={() => void copy()} sx={{ flexShrink: 0, mt: 0.25 }}>{t('Copy')}</Button>
        </Box>
      ) : token.has_token ? (
        <Hint id="h5-vpn-address-made">{t(`A profile address was made on ${whenText(token.created_at)}. It cannot be shown again: make a new one to see it. The old one stops working.`)}</Hint>
      ) : null}
      <Actions>
        {token.has_token ? <Button id="h5-vpn-address-remove" color="error" disabled={busy} onClick={() => void removeAddress()}>{t('Remove the address')}</Button> : null}
        <Button id="h5-vpn-address-make" variant="outlined" disabled={busy || !view} onClick={() => void makeAddress()}>{t(token.has_token ? 'Make a new address' : 'Make an address')}</Button>
      </Actions>
    </Section>
  );
}
