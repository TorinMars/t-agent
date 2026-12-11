import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { api, t } from './common.jsx';
import { Actions, Group, Section } from './Form.jsx';
import { InTab } from './DeviceTarget.jsx';

// "Version and updates" (`#h5-set-version-updates`, Settings › Advanced; "The Settings home" in docs/design/apps-and-navigation.md): the version of the service that serves
// this page (GET /api/system/version, read each time the page opens) and the button that checks for a newer one, which opens the same Update dialog as the card of the device
// in Engines and the header's Update button (`ui.actions.openUpdate`). The part `version-info` (`#h5-sec-version-info`).
export function VersionUpdatesGroup({ ui, request }) {
  const [opened, setOpened] = useState(0);
  const [version, setVersion] = useState('');
  useEffect(() => {
    if (!opened) return undefined;
    let alive = true;
    api('GET', '/api/system/version').then(answer => { if (alive && answer && answer.app_version) setVersion(String(answer.app_version)); }).catch(() => { /* no line */ });
    return () => { alive = false; };
  }, [opened]);
  return (
    <Group id="version-updates" title="Version and updates" onOpen={() => setOpened(count => count + 1)} request={request}>
      <InTab part="version-info">
        <Section id="version-info">
          <Typography id="h5-version-info" variant="body1" translate="no">{version ? `T-Agent v${version.replace(/^v/, '')}` : ''}</Typography>
          <Actions>{ui.actions.openUpdate ? <Button id="h5-version-update" onClick={() => ui.actions.openUpdate()}>{t('Check for updates')}</Button> : null}</Actions>
        </Section>
      </InTab>
    </Group>
  );
}
