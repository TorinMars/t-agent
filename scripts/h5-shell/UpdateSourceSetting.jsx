import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { ChoiceRow, SwitchSettingRow } from './SettingRows.jsx';
import { api, t, tfill, keep } from './common.jsx';
import { mainErrorText } from './update-source-text.mjs';

// "Get updates from" of one engine (Settings → Engines, the device of the tab; "Updates from the main engine" in docs/design/update-check-and-versions.md).
// `path`: this engine's route, or the linked device's through /api/device-settings. Not drawn on an engine without the route (an older one), and not while
// there is no other main engine to choose.
const OPTIONS = [['auto', 'Automatic'], ['main', 'The main engine'], ['github', 'GitHub']];

export function UpdateSourceSetting({ path, opened }) {
  const [view, setView] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    api('GET', path).then(next => { if (live) setView(next); }, () => { if (live) setView(null); });
    return () => { live = false; };
  }, [path, opened]);
  if (!view || (view.setting === 'auto' && (view.note === 'NO_MAIN' || view.note === 'SELF'))) return null;
  const save = async source => {
    setFailed(false);
    try { setView(await api('PUT', path, { source })); return true; } catch { setFailed(true); return false; }
  };
  const name = view.engine_name || t('The main engine');
  const now = failed ? t('Could not save')
    : view.error ? mainErrorText(view.error, name, tfill)
      : view.source === 'main' ? tfill('Updates come from {1}.', keep(name))
        : view.note === 'MAIN_CANNOT_SERVE' ? tfill('{1} cannot give updates yet (an older version, or not a Git install), so this engine uses GitHub.', keep(name))
          : view.setting === 'auto' ? t('Automatic: from GitHub; from the main engine when GitHub cannot be read.')
            : t('Updates come from GitHub.');
  return (
    <Box className="h5-update-source">
      <ChoiceRow
        id="h5-update-source-choice" title={t('Get updates from')} value={view.setting} options={OPTIONS} save={save} descId="h5-update-source-choice-helper-text"
        desc={failed || view.error ? <Box component="span" sx={{ color: 'error.main' }}>{now}</Box> : now}
      />
    </Box>
  );
}

// "Update in the background" of one engine, beside "Get updates from" ("Updates are prepared in the background" there). `path` as above. Not
// drawn on an engine without the route (an older one) or one that cannot download ahead (not a Git install).
export function UpdateBackgroundSetting({ path, opened }) {
  const [view, setView] = useState(null);
  useEffect(() => {
    let live = true;
    api('GET', path).then(next => { if (live) setView(next); }, () => { if (live) setView(null); });
    return () => { live = false; };
  }, [path, opened]);
  if (!view || !view.supported) return null;
  return (
    <SwitchSettingRow
      className="h5-update-background" inputId="h5-update-background-setting" title={t('Update in the background')}
      desc={t('A version that needs no restart installs by itself. Others download and wait for your restart.')} checked={view.enabled} save={async enabled => setView(await api('PUT', path, { enabled }))}
    />
  );
}
