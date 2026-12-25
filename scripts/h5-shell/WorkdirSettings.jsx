import { useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Feedback, Field, failure, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { FormActions, FormColumn, RowAnchor, SettingRow } from './SettingRows.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';

// "Working directory" (`#h5-sec-workdir`), a row of "Sessions" in a device's tab of Settings, Engines ("Engines" in docs/design/settings-rows.md): the row
// shows the folder in effect and opens its form in place. The working directory of the device whose tab is chosen (DeviceTarget.jsx): this one, or a linked
// one through the link.
export function WorkdirSection(props) {
  const device = useDeviceTarget();
  return <WorkdirPart key={device.key} {...props} call={device.api} />;
}
function WorkdirPart({ opened, call }) {
  const [value, setValue] = useState('');
  const [shown, setShown] = useState('');
  const [problem, setProblem] = useState('');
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
      setShown(known.current.saved);
      setProblem('');
      say('');
    } catch (error) { const message = failure(error); setProblem(message); say(message, true); }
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
    <RowAnchor sec="workdir">
      <SettingRow
        rowKey="workdir" title={t('Working directory')} titleId="h5-sec-workdir-title" side={<ScopeLabel id="workdir" />}
        desc={problem ? <Box component="span" id="h5-workdir-current" sx={{ color: 'error.main' }}>{problem}</Box> : shown ? <span id="h5-workdir-current" translate="no">{shown}</span> : t('Loading…')}
        unsaved={guard.unsaved()} moreId="h5-workdir-form"
        more={(
          <FormColumn>
            <Field
              id="h5-workdir" label="Working directory" value={value} onChange={event => { setValue(event.target.value); clearSaved(); }} placeholder="e.g. /Users/yourname/tasks"
              helperText={t('Root directory for md files of new tasks; created if missing. Clear it to restore the default.')}
            />
            <FormActions><Button id="h5-workdir-save" disabled={busy || !guard.unsaved()} onClick={() => void save()}>{t('Save')}</Button></FormActions>
            <Feedback id="h5-workdir-feedback" feedback={feedback} />
          </FormColumn>
        )}
      />
    </RowAnchor>
  );
}
