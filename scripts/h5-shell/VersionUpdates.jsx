import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import { api, t } from './common.jsx';
import { Group } from './Form.jsx';
import { InTab } from './DeviceTarget.jsx';
import { SettingRow, SettingsPart } from './SettingRows.jsx';
import { dense } from './theme.mjs';

const PRODUCT = 'T-Agent'; // the product's name, the same in every language

// "Version and updates" (`#h5-set-version-updates`, Settings › Advanced; "The Settings home" in docs/design/apps-and-navigation.md): one row with the version of the
// service that serves this page (GET /api/system/version), what it knows about an update (GET /api/system/update-status, its last check: nothing is asked of GitHub
// here; an older server without it says nothing) and the button that checks for a newer one, which opens the same Update dialog as the header's Update button
// (`ui.actions.openUpdate`). Both are read each time the page opens. The update settings are in Engines, "This device". The part `version-info` (`#h5-sec-version-info`).
// The words are those of the Version row of Engines.
const UPDATE_STATUS = {
  current: 'Up to date', available: 'Update available', local_newer: 'Current version is newer', updating: 'Updating', blocked: 'Update blocked',
  failed: 'Update failed', restart_pending: 'Service restart needed',
};
const versionText = version => `v${String(version).replace(/^v/, '')}`;

export function VersionUpdatesGroup({ ui, request }) {
  const [opened, setOpened] = useState(0);
  const [version, setVersion] = useState('');
  const [status, setStatus] = useState(null);
  useEffect(() => {
    if (!opened) return undefined;
    let alive = true;
    setStatus(null);
    api('GET', '/api/system/version').then(answer => { if (alive && answer && answer.app_version) setVersion(String(answer.app_version)); }).catch(() => { /* no line */ });
    api('GET', '/api/system/update-status').then(answer => { if (alive) setStatus(answer); }).catch(() => { /* nothing is said */ });
    return () => { alive = false; };
  }, [opened]);
  const known = status && UPDATE_STATUS[status.status];
  const newer = status && status.status === 'available' && status.remote_version ? ` ${versionText(status.remote_version)}` : '';
  return (
    <Group id="version-updates" title="Version and updates" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="version-info">
        <SettingsPart sec="version-info" title="Version">
          <SettingRow
            title={PRODUCT}
            desc={(
              <>
                <span id="h5-version-info" translate="no">{version ? versionText(version) : ''}</span>
                {known ? <span id="h5-version-status">{`${version ? ' · ' : ''}${t(known)}${newer}`}</span> : null}
              </>
            )}
            control={ui.actions.openUpdate ? <Button id="h5-version-update" onClick={() => ui.actions.openUpdate()} sx={{ whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{t('Check for updates')}</Button> : null}
          />
        </SettingsPart>
      </InTab>
    </Group>
  );
}
