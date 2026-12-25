import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { t } from './common.jsx';
import { Feedback, failure } from './Form.jsx';
import { RowAnchor, SwitchSettingRow } from './SettingRows.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// The peer file access switch of this Engine ("Peer file access" in docs/design/peer-file-access.md), a row of "Access between your devices" in Settings, Engines
// (`#h5-sec-peer-fs`): whether the Claude sessions started here get the read-only `t-agent-peers` tools, and whether linked devices may read this Engine's files.
// It is read each time the group opens (`opened` goes up) and saved when it is switched; a refused save shows the reason and the value in effect. An older
// server answers 404: no row.

// The switch of the device chosen in "Settings for" (DeviceTarget.jsx): this one, or a linked one through the link.
export function PeerFsSwitch(props) {
  const device = useDeviceTarget();
  return <PeerFsPart key={device.key} {...props} call={device.api} />;
}
function PeerFsPart({ opened, call }) {
  const [setting, setSetting] = useState({ loaded: false, supported: true, enabled: false });
  const [problem, setProblem] = useState('');
  const load = async () => {
    try {
      const data = await call('GET', '/api/peer-fs/settings');
      setSetting({ loaded: true, supported: true, enabled: Boolean(data && data.enabled) });
      setProblem('');
    } catch (error) {
      if (error.status === 404) { setSetting({ loaded: true, supported: false, enabled: false }); setProblem(''); return; }
      setProblem(failure(error));
    }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const change = async enabled => {
    setProblem('');
    try {
      const saved = await call('PUT', '/api/peer-fs/settings', { enabled });
      setSetting(current => ({ ...current, enabled: Boolean(saved && saved.enabled) }));
    } catch (error) {
      try { // show what is really in effect
        const data = await call('GET', '/api/peer-fs/settings');
        setSetting(current => ({ ...current, enabled: Boolean(data && data.enabled) }));
      } catch { /* the value before the change stays */ }
      throw error;
    }
  };
  if (!setting.supported) return <span id="h5-peer-fs" hidden />;
  return (
    <RowAnchor sec="peer-fs">
      <Box id="h5-peer-fs">
        {/* Keyed by the opening, so the reason of an earlier refusal goes when the group is read again. */}
        <SwitchSettingRow
          key={opened} inputId="h5-peer-fs-enabled" titleId="h5-sec-peer-fs-title" title={t('Sessions can read files on linked devices')} side={<ScopeLabel id="peer-fs" />}
          desc={t('Both ways, read only, home folder only (~/.ssh and .env are left out), for sessions started after the change.')}
          checked={setting.enabled} disabled={!setting.loaded} save={change} errorId="h5-peer-fs-feedback"
          extra={problem ? <Feedback id="h5-peer-fs-load" feedback={{ message: problem, error: true }} /> : null}
        />
      </Box>
    </RowAnchor>
  );
}
