import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormGroup from '@mui/material/FormGroup';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import { api, errorText, t } from './common.jsx';
import { GRANT_SCOPES } from './attention-schedule.mjs';
import { SCOPE_LABELS, failureOf, fetchGrant, refusalLine, reissueGrant, revokeGrant, scopesOf, stateLine, toggleScope } from './attention-grants.mjs';
import { refreshKey } from './attention-runs.mjs';
import { TOUCH } from './theme.mjs';

// The Permissions part of the edit view of a task with a schedule ("Schedule grants" in docs/design/attention-schedule-runs.md). A script has its own
// authorization for tcli, limited to the scopes checked here (saved with the task as `then_action.grant_scopes`); the part shows when it was last used,
// and the person can revoke it and issue a new one. A prompt has none: it uses the permissions of its session. The token is never shown.
// `form`/`setForm`: the edit form (the checkboxes are fields of it). `saved`: the kind of the saved action ('script' reads the grant of the item).
// `base`: the routes of the item's own engine (`baseOf` of attention-feed.mjs), `offline`: that engine is not reachable.
const fill = (text, values) => values.reduce((out, value, index) => out.replace(`{${index + 1}}`, value), text);

export function AttentionGrant({ form, setForm, item, saved, base, offline, ui }) {
  const [info, setInfo] = useState({ status: saved === 'script' ? (offline ? 'offline' : 'loading') : 'none' });
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const id = item.id;
  const reading = saved === 'script' && form.then === 'script';
  const load = useCallback(async () => {
    if (!reading) return;
    if (offline) { setInfo({ status: 'offline' }); return; }
    const mine = ++seq.current;
    try {
      const data = await fetchGrant(api, base, id);
      if (mine === seq.current) setInfo({ status: 'ready', data });
    } catch (error) {
      if (mine === seq.current) setInfo({ status: failureOf(error), message: errorText(error) });
    }
  }, [base, id, offline, reading]);
  const key = refreshKey(item);
  useEffect(() => { void load(); }, [load, key]);

  if (form.when === 'none' || form.when === undefined) return null;
  if (form.then === 'prompt') {
    return (
      <Box id="h5-attention-grant" component="section" aria-label={t('Permissions')} data-kind="prompt" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <Typography id="h5-attention-grant-title" variant="subtitle2" component="h3">{t('Permissions')}</Typography>
        <Typography id="h5-attention-grant-session" variant="body2" color="text.secondary">{t('Uses the permissions of its session')}</Typography>
      </Box>
    );
  }
  if (form.then !== 'script') return null;

  const chosen = scopesOf(form.grantScopes);
  const data = info.status === 'ready' ? info.data : null;
  const grant = data && data.grant;
  const act = async (run, message) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await run(api, base, id);
      setInfo({ status: 'ready', data: next });
      if (message) ui.notify(t(message), 'success');
    } catch (error) {
      ui.notify(`${t('Could not change the permissions')}: ${errorText(error)}`, 'error');
    } finally { setBusy(false); }
  };
  const revoke = async () => {
    const ok = await ui.confirm({
      title: t('Revoke the permissions of this script?'),
      body: [t('The script can no longer use tcli. Its next run fails at the first tcli call, and the task goes to Needs you. You can issue a new authorization afterwards.')],
      confirmLabel: t('Revoke'), destructive: true,
    });
    if (ok) await act(revokeGrant, 'Permissions revoked');
  };

  let line = null;
  if (info.status === 'loading') line = <LinearProgress id="h5-attention-grant-loading" aria-label={t('Loading…')} sx={{ my: 0.5 }} />;
  else if (info.status === 'offline' || (data && data.state === 'offline')) {
    line = <Typography id="h5-attention-grant-offline" variant="body2" color="text.secondary" role="status">{t('The device that runs this script cannot be reached. Its permissions show when it is back.')}</Typography>;
  } else if (info.status === 'unsupported' || (data && data.state === 'unsupported')) {
    const name = (data && data.engine && data.engine.name) || t('The other device');
    line = <Typography id="h5-attention-grant-old" variant="body2" color="text.secondary" role="status">{fill(t('{1} needs an update to give this script its own permissions'), [name])}</Typography>;
  } else if (info.status === 'error') {
    line = <Typography id="h5-attention-grant-error" variant="body2" color="error.light" role="alert">{`${t('Could not read the permissions')}: ${info.message}`}</Typography>;
  } else if (data && data.state === 'none') {
    line = <Typography id="h5-attention-grant-state" variant="body2" color="text.secondary">{t('Issued when the script first runs')}</Typography>;
  } else if (grant) {
    const state = stateLine(grant);
    const refused = grant.revoked_at ? null : refusalLine(grant);
    const text = state ? `${fill(t(state.key), state.key === 'Revoked on {1}: {2}' ? [state.values[0], t(state.values[1])] : state.values)}${state.scope ? ` · ${t(state.scope)}` : ''}` : '';
    line = (
      <>
        <Typography id="h5-attention-grant-state" variant="body2" color={grant.revoked_at ? 'error.light' : 'text.secondary'} data-state={data.state} sx={{ overflowWrap: 'anywhere' }}>{text}</Typography>
        {refused ? <Typography id="h5-attention-grant-refused" variant="body2" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>{fill(t(refused.key), refused.values)}</Typography> : null}
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {grant.revoked_at ? (
            <Button id="h5-attention-grant-reissue" size="small" disabled={busy} onClick={() => void act(reissueGrant, 'A new authorization was issued')} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Issue a new one')}</Button>
          ) : (
            <Button id="h5-attention-grant-revoke" size="small" color="error" disabled={busy} onClick={() => void revoke()} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Revoke')}</Button>
          )}
        </Box>
      </>
    );
  }
  return (
    <Box id="h5-attention-grant" component="section" aria-label={t('Permissions')} data-kind="script" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <Typography id="h5-attention-grant-title" variant="subtitle2" component="h3">{t('Permissions')}</Typography>
      <Typography id="h5-attention-grant-legend" variant="body2" color="text.secondary">{t('Allow the script to use')}</Typography>
      <FormGroup id="h5-attention-grant-scopes" aria-label={t('Allow the script to use')}>
        {GRANT_SCOPES.map(scope => (
          <FormControlLabel
            key={scope} sx={{ mx: 0, '& .MuiCheckbox-root': { ml: -1 } }}
            control={<Checkbox size="small" sx={{ [TOUCH]: { p: '12px' } }} checked={chosen.includes(scope)} slotProps={{ input: { id: `h5-attention-grant-scope-${scope}` } }} onChange={event => setForm(current => ({ ...current, grantScopes: toggleScope(scopesOf(current.grantScopes), scope, event.target.checked) }))} />}
            label={t(SCOPE_LABELS[scope])}
          />
        ))}
      </FormGroup>
      {line}
    </Box>
  );
}
