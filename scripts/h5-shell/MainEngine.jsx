import { useEffect, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Pill, confirmAsk, t } from './common.jsx';
import { Feedback, Hint, Section, failure, useFeedback } from './Form.jsx';
import { ScopeLabel, SyncNote, refreshSettingsSync, useSyncAfterSave } from './ScopeLabel.jsx';
import { useSettingsTab } from './DeviceTarget.jsx';
import { CONFIRM_LABEL, candidateOptions, chooseError, confirmText, confirmTitle } from './main-engine.mjs';
import { chooseMainEngine, mainState, refreshMainEngine, subscribe } from './main-engine-store.mjs';
import { TOUCH } from './theme.mjs';

// "Main engine" (`#h5-sec-main-engine`), the first part of the Main engine group in the Shared tab: which linked engine holds the core settings ("Main engine" in
// docs/design/settings-sync.md, "The Shared tab and the main engine" in docs/design/linked-device-settings.md). GET / PUT /api/main-engine through
// main-engine-store.mjs. It shows the main engine (its name, "This device", online or offline) and a select of this engine and the linked devices: a company
// computer and an engine that is too old are disabled with the reason. Choosing one asks first, then PUT. It is drawn only while there is a Shared tab, and
// is the one part of it that works while no main engine is marked. There is no way to unmark: another engine is chosen.
const RAISED = { inputLabel: { shrink: true } };

export function MainEngineSection({ opened }) {
  const { shared } = useSettingsTab();
  const known = useSyncExternalStore(subscribe, mainState);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('main-engine');
  useEffect(() => { if (opened) { say(''); void refreshMainEngine(); } }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read when the group opens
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
    setBusy(true);
    say('');
    try { await chooseMainEngine(instanceId); say('Saved'); void refreshSettingsSync(); void track(); }
    catch (error) { const words = chooseError(error.message, name); say(words || failure(error), true); await refreshMainEngine(); }
    finally { setBusy(false); }
  };
  const optionName = value => { const entry = options.find(item => item.value === value); return entry ? entry.name : ''; };
  return (
    <Section id="main-engine" title="Main engine" aside={<ScopeLabel id="main-engine" scope="shared" />}>
      <Hint>{t('The engine that holds the shared settings. They are changed on it and sent to every engine.')}</Hint>
      <Box id="h5-main-engine-current" className="h5-main-engine-current" data-main={main ? main.instance_id : ''} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minHeight: 32 }}>
        {main ? (
          <>
            <Box component="strong" className="h5-main-engine-name" translate="no" sx={{ fontWeight: 500, overflowWrap: 'anywhere', minWidth: 0 }}>{main.name}</Box>
            {main.self ? <Pill className="h5-main-engine-self" label={t('This device')} /> : null}
            {!main.linked ? <Pill className="h5-main-engine-state" tone="warning" label={t('Not linked')} />
              : <Pill className="h5-main-engine-state" tone={main.online ? 'success' : 'default'} label={t(main.online ? 'Online' : 'Offline')} />}
          </>
        ) : <Typography id="h5-main-engine-none" variant="body2" color="warning.main">{t('No main engine chosen yet')}</Typography>}
      </Box>
      <TextField
        id="h5-main-engine-select" select size="small" label={t('Main engine')} value={main ? main.instance_id : ''} disabled={busy}
        onChange={event => void choose(event.target.value)} slotProps={{ ...RAISED, select: { displayEmpty: true, renderValue: value => (value ? <span translate="no">{optionName(value)}</span> : t('Choose an engine')) } }} sx={{ width: '100%', '& .MuiSelect-select': { minHeight: 44, boxSizing: 'border-box', display: 'flex', alignItems: 'center' } }}
      >
        {options.map(option => (
          <MenuItem key={option.value} value={option.value} disabled={option.disabled} data-value={option.value} className="h5-main-engine-option" sx={{ [TOUCH]: { minHeight: 48 }, alignItems: 'flex-start', whiteSpace: 'normal' }}>
            <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <Box component="span" sx={{ overflowWrap: 'anywhere' }}><span translate="no">{option.name}</span>{option.self ? ` · ${t('This device')}` : ''}</Box>
              {option.note ? <Typography component="span" variant="caption" color="text.secondary" className="h5-main-engine-note" sx={{ whiteSpace: 'normal' }}>{t(option.note)}</Typography> : null}
            </Box>
          </MenuItem>
        ))}
      </TextField>
      <Feedback id="h5-main-engine-feedback" feedback={feedback} />
      <SyncNote id="h5-main-engine-sync" note={synced} />
    </Section>
  );
}
