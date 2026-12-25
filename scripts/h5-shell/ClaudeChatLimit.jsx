import { useEffect, useState } from 'react';
import TextField from './TextField.jsx';
import { t } from './common.jsx';
import { failure } from './Form.jsx';
import { RowAnchor, SavedMark, SettingRow, useRowSave } from './SettingRows.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { dense } from './theme.mjs';

// "Claude chat processes at once", a row of "Sessions" in a device's tab of Settings, Engines (`#h5-sec-claude-chat-limit`): how many Claude chat sessions of the
// machine of the tab may keep a Claude process running at once ("Limits" in docs/design/claude-chat.md). GET and PUT /api/claude-chat-settings. The small number
// field is saved when it is left or on Enter; a value that is refused goes back with the reason on the row.
const BASE = '/api/claude-chat-settings';
const OUTDATED = ['DEVICE_SETTING_NOT_ALLOWED', 'DEVICE_SETTINGS_UNSUPPORTED'];

export function ClaudeChatLimitSection(props) {
  const device = useDeviceTarget();
  return <ClaudeChatLimit key={device.key} {...props} call={device.api} />;
}

function ClaudeChatLimit({ opened, call }) {
  const [saved, setSaved] = useState(null);
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  const [outdated, setOutdated] = useState(false);
  const row = useRowSave();
  useEffect(() => {
    if (!opened) return;
    call('GET', BASE).then(answer => { setSaved(answer.max_live); setValue(String(answer.max_live)); setProblem(''); })
      .catch(error => { if (OUTDATED.includes(error && error.message)) setOutdated(true); else setProblem(failure(error)); });
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the page is opened
  const commit = () => {
    if (saved === null || value === String(saved)) return;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 32) { setValue(String(saved)); setProblem(t('Enter a whole number from 1 to 32.')); return; }
    setProblem('');
    void row.run(async () => {
      try { const answer = await call('PUT', BASE, { max_live: number }); setSaved(answer.max_live); setValue(String(answer.max_live)); }
      catch (error) { setValue(String(saved)); throw error; }
    });
  };
  return (
    <RowAnchor sec="claude-chat-limit">
      <SettingRow
        ref={row.ref} title={t('Claude chat processes at once')} titleId="h5-sec-claude-chat-limit-title" side={<ScopeLabel />}
        desc={outdated ? <span id="h5-claude-chat-limit-outdated">{t('Update that device to change this here.')}</span> : t('Each takes several hundred MB; idle ones end first.')}
        error={row.error || problem} errorId="h5-claude-chat-limit-feedback"
        // On a phone the field keeps its 44px on the line: a bordered box would lie over the dim line under it.
        sx={{ '& .h5-row-control': { '@media (max-width: 599.95px)': { margin: 0 } } }}
        control={outdated ? null : (
          <>
            <SavedMark id="h5-claude-chat-limit-saved" shown={row.saved} />
            <TextField
              id="h5-claude-chat-limit" type="number" size="small" value={value} disabled={saved === null || row.busy}
              onChange={event => { setValue(event.target.value); setProblem(''); }} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }}
              slotProps={{ htmlInput: { min: 1, max: 32, inputMode: 'numeric', 'aria-labelledby': 'h5-sec-claude-chat-limit-title' } }}
              sx={theme => ({
                width: 80, '& .MuiInputBase-root': { height: theme.settings.touch.control, minHeight: theme.settings.touch.control, ...dense({ height: theme.settings.pointer.control, minHeight: theme.settings.pointer.control }) },
                '& input': { textAlign: 'right', padding: '0 8px', height: '100%', boxSizing: 'border-box', fontSize: theme.typography.body2.fontSize },
              })}
            />
          </>
        )}
      />
    </RowAnchor>
  );
}
