import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t, keep } from './common.jsx';
import { Feedback, Field, Hint, failure, useFeedback } from './Form.jsx';
import { FormActions, FormColumn, RowAnchor, SettingRow } from './SettingRows.jsx';
import { Icon } from './Icons.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { addressState, linkExample } from './public-address.mjs';

// "Public address" in Settings → Connection details (`#h5-sec-public-address`; docs/design/public-address.md): a row that shows the address in effect and opens
// its form in place. It is the web address people reach this engine
// at behind a reverse proxy. The links T-Agent hands out (prototype links, app-first links) use it instead of the address of the request.
// Empty means the page's own origin, as before. Per engine (device scope): a linked device's address is read and saved through
// /api/device-settings/<id>/public-address/settings, like the other parts of its tab, and is used when that engine serves the page.
// Four states: nothing set (helper shows the page's own address), a valid address (the helper switches as the person types, Save turns on after a change),
// an invalid one (red field, the reason, Save off, the helper keeps saying what links use now) and an engine too old to keep it (the field and Save are
// disabled with the reason; nothing is hidden). Read each time the group opens (`opened`), saved with Save.
// A closed row whose field was changed says "Not saved".
const EXAMPLE = 'https://t01.example.com'; // an example, never translated
export const INVALID_TEXT = 'Use http:// or https:// and the address only: no path, no user name or password.';

export function PublicAddress(props) {
  const device = useDeviceTarget();
  return <PublicAddressPart key={device.key} {...props} call={device.api} remote={device.remote} deviceName={device.name} />;
}

function PublicAddressPart({ opened, call, remote, deviceName }) {
  const [saved, setSaved] = useState('');
  const [text, setText] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [feedback, say] = useFeedback();
  const load = async () => {
    try {
      const data = await call('GET', '/api/public-address/settings');
      const address = data && typeof data.address === 'string' ? data.address : '';
      setSaved(address);
      setText(address);
      setSupported(true);
      setLoaded(true);
      say('');
    } catch (error) {
      if (error.status === 404 || error.status === 501) { setSupported(false); setLoaded(true); say(''); return; }
      say(failure(error), true);
    }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const state = addressState({ text, saved, own: remote ? '' : location.origin });
  const invalid = !state.valid || refused;
  const save = async () => {
    setBusy(true);
    try {
      const done = await call('PUT', '/api/public-address/settings', { address: state.normalized });
      const address = done && typeof done.address === 'string' ? done.address : '';
      setSaved(address);
      setText(address);
      say('Saved');
    } catch (error) {
      if (error.status === 400) setRefused(true);
      else say(failure(error), true);
    } finally { setBusy(false); }
  };
  const bold = origin => <Box component="strong" className="h5-public-address-links" sx={{ color: 'text.primary', fontWeight: 500, overflowWrap: 'anywhere' }}>{linkExample(origin)}</Box>;
  let helper;
  if (!supported) helper = null;
  else if (invalid) helper = state.links ? <>{t('Links still open as')} {bold(state.links)} {t('until a valid address is saved.')}</> : t('Links keep using the address of the page they are opened from until a valid address is saved.');
  else if (state.normalized) helper = <>{t('Links open as')} {bold(state.links)} {t('in the browser, also from the Mac app.')}</>;
  else if (!remote) helper = <>{t('Links open as')} {bold(state.links)} {t('(this page’s own address). Set an address when you reach T-Agent through a proxy.')}</>;
  else helper = t('Not set: links use the address of the page they are opened from.');
  const desc = !loaded ? t('Loading…') : !supported ? t('Needs an update') : saved ? <span id="h5-public-address-current" translate="no">{saved}</span> : <span id="h5-public-address-current">{t('Not set')}</span>;
  const form = (
      <FormColumn id="h5-public-address">
        <Field
          id="h5-public-address-input" label="Public address (optional)" value={text} placeholder={EXAMPLE} inputMode="url" type="url"
          disabled={!loaded || !supported || busy} error={invalid && supported}
          onChange={event => { setText(event.target.value); setRefused(false); say(''); }}
          helperText={invalid && supported ? (
            <Box component="span" className="h5-public-address-error" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
              <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '1px' }}><Icon name="warning" size={16} /></Box>{t(INVALID_TEXT)}
            </Box>
          ) : undefined}
        />
        {!supported ? (
          <Hint id="h5-public-address-older" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', mt: '2px' }}><Icon name="infoCircle" size={16} /></Box>
            <span>{t(`${keep(deviceName)} runs an older version that cannot keep this setting. Update ${keep(deviceName)}, then set its address here.`)}</span>
          </Hint>
        ) : <Hint id="h5-public-address-helper">{helper}</Hint>}
        <FormActions>
          <Button id="h5-public-address-save" disabled={busy || !supported || invalid || !state.changed} onClick={() => void save()}>{t('Save')}</Button>
        </FormActions>
        <Feedback id="h5-public-address-feedback" feedback={feedback} />
      </FormColumn>
  );
  return (
    <RowAnchor sec="public-address">
      <SettingRow
        rowKey="public-address" title={t('Public address')} titleId="h5-sec-public-address-title" side={<ScopeLabel id="public-address" />}
        desc={feedback.error && !loaded ? <Box component="span" sx={{ color: 'error.main' }}>{feedback.message}</Box> : desc}
        unsaved={loaded && supported && text !== saved} moreId="h5-public-address-form" more={form}
      />
    </RowAnchor>
  );
}
