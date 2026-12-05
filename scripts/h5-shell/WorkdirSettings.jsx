import { useRef, useState } from 'react';
import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Actions, Feedback, Field, Section, failure, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// "Working directory" (`#h5-sec-workdir`), a part of the Info group of a device tab (Settings.jsx; "Settings, Devices and Update" in docs/design/page-files-and-settings.md).
// The working directory of the device whose tab is chosen (DeviceTarget.jsx): this one, or a linked one through the link.
export function WorkdirSection(props) {
  const device = useDeviceTarget();
  return <WorkdirPart key={device.key} {...props} call={device.api} />;
}
function WorkdirPart({ opened, call }) {
  const [value, setValue] = useState('');
  const known = useRef({ saved: '', custom: null });
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const guard = useUnsavedGuard(value, { title: 'Working directory', group: 'info' });
  const load = async () => {
    try {
      const user = await call('GET', '/auth/me');
      known.current = { saved: user.work_dir || user.effective_work_dir || '', custom: user.work_dir || null };
      guard.loaded(known.current.saved);
      setValue(known.current.saved);
      say('');
    } catch (error) { say(failure(error), true); }
  };
  const save = async () => {
    const entered = value.trim();
    // An unchanged default path keeps inheriting the default; clearing the field restores it.
    const work_dir = entered === known.current.saved ? known.current.custom : entered || null;
    setBusy(true);
    try { await call('PUT', '/auth/settings', { work_dir }); await load(); say('Saved'); }
    catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  useOnOpen(opened, () => (guard.unsaved() ? undefined : load()));
  return (
    <Section id="workdir" title="Working directory" aside={<ScopeLabel id="workdir" />}>
      <Field
        id="h5-workdir" label="Working directory" value={value} onChange={event => { setValue(event.target.value); clearSaved(); }} placeholder="e.g. /Users/yourname/tasks"
        helperText={t('Root directory for md files of new tasks; created if missing. Clear it to restore the default.')}
      />
      <Actions><Button id="h5-workdir-save" variant="contained" disabled={busy || !guard.unsaved()} onClick={() => void save()}>{t('Save')}</Button></Actions>
      <Feedback id="h5-workdir-feedback" feedback={feedback} />
    </Section>
  );
}
