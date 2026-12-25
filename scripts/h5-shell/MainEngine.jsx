import { useEffect, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Typography from '@mui/material/Typography';
import { Pill, confirmAsk, t } from './common.jsx';
import { failure } from './Form.jsx';
import { RowAnchor, SavedMark, SettingRow, selectSx, useRowSave } from './SettingRows.jsx';
import { ScopeLabel, SyncNote, refreshSettingsSync, useSyncAfterSave } from './ScopeLabel.jsx';
import { useSettingsTab } from './DeviceTarget.jsx';
import { CONFIRM_LABEL, candidateOptions, chooseError, confirmText, confirmTitle } from './main-engine.mjs';
import { chooseMainEngine, mainState, refreshMainEngine, subscribe } from './main-engine-store.mjs';
import { SETTINGS_LISTS, TOUCH } from './theme.mjs';

// "Main engine" (`#h5-sec-main-engine`), the first row of "Shared settings" in the Shared tab of Settings, Engines: which linked engine holds the core settings
// ("Main engine" in docs/design/settings-sync.md, "The Shared tab and the main engine" in docs/design/linked-device-settings.md). GET / PUT /api/main-engine
// through main-engine-store.mjs. The row names the main engine (its name, "This device", online or offline) and its select holds this engine and the linked
// devices: a company computer and an engine that is too old are disabled with the reason. Choosing one asks first, then PUT. It is drawn only while there is
// a Shared tab, and is the one part of it that works while no main engine is marked. There is no way to unmark: another engine is chosen.
const CHIP = { flexShrink: 0, height: SETTINGS_LISTS.chip.height, fontSize: SETTINGS_LISTS.chip.fontSize };

export function MainEngineSection({ opened }) {
  const { shared } = useSettingsTab();
  const known = useSyncExternalStore(subscribe, mainState);
  const [problem, setProblem] = useState('');
  const row = useRowSave();
  const [synced, track] = useSyncAfterSave('main-engine');
  useEffect(() => { if (opened) { setProblem(''); void refreshMainEngine(); } }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read when the group opens
  const view = known.view;
  if (!shared || !view) return <span id="h5-main-engine" hidden />;
  const main = view.main;
  const options = candidateOptions(view);
  const choose = async instanceId => {
    if (!instanceId || (main && instanceId === main.instance_id)) return;
    const option = options.find(entry => entry.value === instanceId);
    const name = option ? option.name : instanceId;
    const ok = await confirmAsk({ title: t(confirmTitle(name)), body: [t(confirmText(name))], confirmLabel: t(CONFIRM_LABEL) });
    if (!ok) return;
    setProblem('');
    await row.run(async () => {
      try { await chooseMainEngine(instanceId); void refreshSettingsSync(); void track(); return true; }
      catch (error) {
        const words = chooseError(error.message, name);
        setProblem(words ? t(words) : failure(error));
        await refreshMainEngine();
        return false;
      }
    });
  };
  const optionName = value => { const entry = options.find(item => item.value === value); return entry ? entry.name : ''; };
  return (
    <RowAnchor sec="main-engine">
      <SettingRow
        ref={row.ref} className="h5-main-engine-row" title={t('Main engine')} titleId="h5-sec-main-engine-title" side={<ScopeLabel id="main-engine" scope="shared" />}
        desc={(
          <Box component="span" id="h5-main-engine-current" className="h5-main-engine-current" data-main={main ? main.instance_id : ''} sx={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
            {main ? (
              <>
                <Box component="strong" className="h5-main-engine-name" translate="no" sx={{ fontWeight: 500, color: 'text.primary', overflowWrap: 'anywhere', minWidth: 0 }}>{main.name}</Box>
                {main.self ? <Pill className="h5-main-engine-self" label={t('This device')} sx={CHIP} /> : null}
                {!main.linked ? <Pill className="h5-main-engine-state" tone="warning" label={t('Not linked')} sx={CHIP} />
                  : <Pill className="h5-main-engine-state" tone={main.online ? 'success' : 'default'} label={t(main.online ? 'Online' : 'Offline')} sx={CHIP} />}
              </>
            ) : <Box component="span" id="h5-main-engine-none" sx={{ color: 'warning.main' }}>{t('No main engine chosen yet')}</Box>}
          </Box>
        )}
        error={problem} errorId="h5-main-engine-feedback"
        extra={synced ? <SyncNote id="h5-main-engine-sync" note={synced} /> : null}
        control={(
          <>
            <SavedMark id="h5-main-engine-saved" shown={row.saved} />
            <Select
              size="small" displayEmpty value={main ? main.instance_id : ''} disabled={row.busy} onChange={event => void choose(event.target.value)}
              labelId="h5-sec-main-engine-title" SelectDisplayProps={{ id: 'h5-main-engine-select' }} sx={selectSx}
              renderValue={value => (value ? <span translate="no">{optionName(value)}</span> : t('Choose an engine'))}
            >
              {options.map(option => (
                <MenuItem key={option.value} value={option.value} disabled={option.disabled} data-value={option.value} className="h5-main-engine-option" sx={{ [TOUCH]: { minHeight: 48 }, alignItems: 'flex-start', whiteSpace: 'normal' }}>
                  <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <Box component="span" sx={{ overflowWrap: 'anywhere' }}><span translate="no">{option.name}</span>{option.self ? ` · ${t('This device')}` : ''}</Box>
                    {option.note ? <Typography component="span" variant="caption" color="text.secondary" className="h5-main-engine-note" sx={{ whiteSpace: 'normal' }}>{t(option.note)}</Typography> : null}
                  </Box>
                </MenuItem>
              ))}
            </Select>
          </>
        )}
      />
    </RowAnchor>
  );
}
