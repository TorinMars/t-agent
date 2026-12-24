import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import TextField from './TextField.jsx';
import { SwitchRow } from './Form.jsx';
import { api, t, tfill, keep } from './common.jsx';
import { mainErrorText } from './update-source-text.mjs';

// "Get updates from" of one engine (Settings → Engines, the device of the tab; "Updates from the main engine" in docs/design/update-check-and-versions.md).
// `path`: this engine's route, or the linked device's through /api/device-settings. Not drawn on an engine without the route (an older one), and not while
// there is no other main engine to choose.
const OPTIONS = [['auto', 'Automatic'], ['main', 'The main engine'], ['github', 'GitHub']];

export function UpdateSourceSetting({ path, opened }) {
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    api('GET', path).then(next => { if (live) setView(next); }, () => { if (live) setView(null); });
    return () => { live = false; };
  }, [path, opened]);
  if (!view || (view.setting === 'auto' && (view.note === 'NO_MAIN' || view.note === 'SELF'))) return null;
  const save = async source => {
    setBusy(true);
    setFailed(false);
    try { setView(await api('PUT', path, { source })); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const name = view.engine_name || t('The main engine');
  const now = failed ? t('Could not save')
    : view.error ? mainErrorText(view.error, name, tfill)
      : view.source === 'main' ? tfill('Updates come from {1}.', keep(name))
        : view.note === 'MAIN_CANNOT_SERVE' ? tfill('{1} cannot give updates yet (an older version, or not a Git install), so this engine uses GitHub.', keep(name))
          : view.setting === 'auto' ? t('Automatic: from GitHub; from the main engine when GitHub cannot be read.')
            : t('Updates come from GitHub.');
  return (
    <Box className="h5-update-source" sx={{ mt: 1 }}>
      <TextField
        id="h5-update-source-choice" select size="small" fullWidth label={t('Get updates from')} value={view.setting} disabled={busy} error={failed || Boolean(view.error)}
        helperText={now} onChange={event => void save(event.target.value)}
      >
        {OPTIONS.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </TextField>
    </Box>
  );
}

// "Download updates in the background" of one engine, beside "Get updates from" ("Updates are prepared in the background" there). `path` as above. Not
// drawn on an engine without the route (an older one) or one that cannot download ahead (not a Git install).
export function UpdateBackgroundSetting({ path, opened }) {
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api('GET', path).then(next => { if (live) setView(next); }, () => { if (live) setView(null); });
    return () => { live = false; };
  }, [path, opened]);
  if (!view || !view.supported) return null;
  const save = async enabled => {
    setBusy(true);
    try { setView(await api('PUT', path, { enabled })); } catch { /* the switch stays as it was */ } finally { setBusy(false); }
  };
  return (
    <SwitchRow
      className="h5-update-background" inputId="h5-update-background-setting" label={t('Download updates in the background')}
      secondary={t('A restart to use one stays your decision.')} checked={view.enabled} disabled={busy} onChange={checked => void save(checked)}
    />
  );
}
