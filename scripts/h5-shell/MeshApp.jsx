import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import TextField from './TextField.jsx';
import { api, errorText, t, keep } from './common.jsx';
import { Actions, Hint, Section, SwitchRow } from './Form.jsx';
import { AppSheet } from './AppSheet.jsx';
import { isApp } from './store.mjs';
import { APP_URL, MESH_URL, NOT_DONE, STATE_TEXT, WAKE_URL, agoText, memberUrl, normalizeMesh, parseRoutes, phoneText, pollDelay, wakeText } from './mesh-model.mjs';

// The Private network app ("The page" in docs/design/private-network.md): the switch, the state of this computer's member, the subnet and the hub, its address, the members with
// their last handshake, the gateway routes and the local proxy address, and what is not done yet. It reads GET /api/mesh while `active` (every 3 s while the helper starts, every 15 s
// otherwise, nothing while the page is hidden) and sends PUT /api/mesh for the routes and PUT /api/apps/mesh for the switch.
function useMesh(active) {
  const [mesh, setMesh] = useState(null);
  const alive = useRef(true);
  const timer = useRef(null);
  const latest = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; clearTimeout(timer.current); }; }, []);
  const read = useCallback(async () => {
    const mine = ++latest.current;
    let next = null;
    try { next = normalizeMesh(await api('GET', MESH_URL)); } catch (error) { next = error && error.status === 404 ? normalizeMesh(null) : undefined; }
    if (!alive.current || mine !== latest.current) return;
    if (next) setMesh(next);
    clearTimeout(timer.current);
    if (document.visibilityState !== 'hidden') timer.current = setTimeout(() => { void read(); }, pollDelay(next));
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    void read();
    const shown = () => { if (document.visibilityState === 'visible') void read(); else clearTimeout(timer.current); };
    document.addEventListener('visibilitychange', shown);
    return () => { document.removeEventListener('visibilitychange', shown); clearTimeout(timer.current); };
  }, [active, read]);
  return { mesh, read, set: setMesh };
}

const Row = ({ id, label, children }) => (
  <Box id={id} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, minHeight: 32, alignItems: 'baseline' }}>
    <Typography variant="body2" color="text.secondary">{t(label)}</Typography>
    <Typography variant="body2" sx={{ textAlign: 'right', overflowWrap: 'anywhere' }}>{children}</Typography>
  </Box>
);

export function MeshSection({ ui, active }) {
  const { mesh, read, set } = useMesh(active);
  const [busy, setBusy] = useState(false);
  const [routes, setRoutes] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (mesh && !editing) setRoutes(mesh.self.gatewayRoutes.join(', ')); }, [mesh, editing]);
  if (!mesh) return <Section id="mesh"><Hint>{t('Loading…')}</Hint></Section>;
  if (!mesh.available) return <Section id="mesh"><Hint id="h5-mesh-unavailable">{t('This engine is too old for the private network.')}</Hint></Section>;
  const toggle = async on => {
    setBusy(true);
    try { await api('PUT', APP_URL, { on }); await read(); } catch (error) { ui.notify(`${t('Could not change the private network')}: ${errorText(error)}`, 'error'); } finally { setBusy(false); }
  };
  const saveRoutes = async () => {
    setBusy(true);
    try { set(normalizeMesh(await api('PUT', MESH_URL, { gateway_routes: parseRoutes(routes) }))); setEditing(false); } catch (error) { ui.notify(`${t('Could not save the routes')}: ${errorText(error)}`, 'error'); } finally { setBusy(false); }
  };
  const wake = async member => {
    setBusy(true);
    try { const answer = await api('POST', WAKE_URL, { member: member.id }); ui.notify(t(wakeText(answer)), answer.ok ? 'success' : 'error'); await read(); } catch (error) { ui.notify(`${t('Could not wake the phone')}: ${errorText(error)}`, 'error'); } finally { setBusy(false); }
  };
  const removeMember = async member => {
    const sure = await ui.confirm({ title: t('Remove this member?'), body: [t('It leaves the network at once. A phone joins again from its app.')], confirmLabel: t('Remove'), destructive: true });
    if (!sure) return;
    setBusy(true);
    try { await api('DELETE', memberUrl(member.id)); await read(); } catch (error) { ui.notify(`${t('Could not remove the member')}: ${errorText(error)}`, 'error'); } finally { setBusy(false); }
  };
  const state = mesh.state === 'error' && mesh.error ? mesh.error : STATE_TEXT[mesh.state];
  return (
    <Section id="mesh" title="Private network">
      <SwitchRow
        id="h5-mesh-switch-row" inputId="h5-mesh-switch" label={t('Private network')} secondary={t('Join the mesh of your devices through the hub on your server')}
        checked={mesh.enabled} disabled={busy} onChange={on => void toggle(on)}
      />
      <Typography id="h5-mesh-state" role="status" aria-live="polite" variant="body2" color={mesh.state === 'error' || mesh.state === 'needs-key' ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>{t(state)}</Typography>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <Row id="h5-mesh-subnet" label="Subnet">{mesh.subnet || '-'}</Row>
        <Row id="h5-mesh-hub" label="Hub">{mesh.hub.host ? `${mesh.hub.host}:${mesh.hub.port}` : '-'}</Row>
        <Row id="h5-mesh-address" label="This computer">{mesh.self.address || '-'}</Row>
        {mesh.state === 'running' ? <Row id="h5-mesh-handshake" label="Last handshake">{t(agoText(mesh.self.lastHandshake))}</Row> : null}
        {mesh.self.proxy ? <Row id="h5-mesh-proxy" label="Local proxy (SOCKS5 and HTTP)">{mesh.self.proxy}</Row> : null}
      </Box>
      <Typography variant="subtitle2" component="div">{t('Members')}</Typography>
      <Box id="h5-mesh-members" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        {mesh.members.length ? mesh.members.map(member => (
          <Box key={member.id} className="h5-mesh-member" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minHeight: 32 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, alignItems: 'baseline' }}>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{keep(member.name || member.id)}{member.self ? ` (${t('this computer')})` : ''}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'right' }}>{member.address} · {t(agoText(member.lastHandshake))}</Typography>
            </Box>
            {member.kind === 'phone' ? (
              <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography className="h5-mesh-phone-state" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{t(phoneText(member))}{member.phone && member.phone.reason ? ` · ${t(member.phone.reason)}` : ''}</Typography>
                <Box sx={{ display: 'flex', gap: 1 }}>
                  <Button className="h5-mesh-wake" size="small" disabled={busy || !mesh.enabled} onClick={() => void wake(member)}>{t('Wake')}</Button>
                  <Button className="h5-mesh-remove" size="small" color="error" disabled={busy} onClick={() => void removeMember(member)}>{t('Remove')}</Button>
                </Box>
              </Box>
            ) : !member.self ? (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button className="h5-mesh-remove" size="small" color="error" disabled={busy} onClick={() => void removeMember(member)}>{t('Remove')}</Button>
              </Box>
            ) : null}
          </Box>
        )) : <Hint>{t('No members yet. This computer joins when the switch is on.')}</Hint>}
      </Box>
      <TextField
        id="h5-mesh-routes" label={t('Home network routes (gateway)')} value={routes} onChange={event => { setEditing(true); setRoutes(event.target.value); }}
        helperText={t('Other members reach these networks through this computer, for example 192.168.1.0/24.')} fullWidth size="small"
      />
      <Actions>
        <Button id="h5-mesh-routes-save" variant="contained" disabled={busy || !editing} onClick={() => void saveRoutes()}>{t('Save')}</Button>
      </Actions>
      <Typography variant="subtitle2" component="div">{t('Not done yet')}</Typography>
      {NOT_DONE.map(line => <Hint key={line}>{t(line)}</Hint>)}
    </Section>
  );
}

export function MeshPage({ state, ui }) {
  const open = isApp(state, 'mesh');
  return (
    <AppSheet id="mesh" open={open} wide={Boolean(state.wide)} ui={ui} onClose={() => ui.actions.closeMesh()}>
      <MeshSection ui={ui} active={open} />
    </AppSheet>
  );
}
