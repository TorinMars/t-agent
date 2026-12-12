import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Typography from '@mui/material/Typography';
import { api, errorText, t } from './common.jsx';
import { Hint, Section, SwitchRow } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { ENGINE_CORE_URL, EXPLANATION, PROFILE_NOTE, SWITCH_LABEL, UNREADABLE_TEXT, normalizeProxy, otherLine, pollDelay, statusLine, switchDisabled } from './engine-proxy-model.mjs';

// The switch of the Engine proxy app ("Engine proxy" in docs/design/apps-and-navigation.md): the engine the page is open on runs its mihomo core as a local proxy, and while this
// switch is on the engine's own requests and the programs it starts (the terminals) go through it. The page addresses only this engine: the settings pages of the apps have no tab row,
// so a linked engine is switched on its own page. It reads GET /api/vpn/engine-core while `active` (every 5 s while the proxy is starting, every 30 s otherwise, nothing while the page
// is hidden, and again at once when it is shown) and sends PUT /api/vpn/engine-core { proxy_enabled } for the switch, which answers the status. A failed PUT is a notice; the switch
// then shows what the engine says. Drawn in the app's own dialog (EngineProxyApp.jsx) and as the one part of the app's page in Settings (PluginParts.jsx `engine-proxy`).
function useEngineProxy(active, ui) {
  const [proxy, setProxy] = useState(null); // null until the status is read
  const [unreadable, setUnreadable] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const latest = useRef(0); // the number of the newest request: an older answer never replaces a newer one
  const timer = useRef(null);
  const current = useRef(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; clearTimeout(timer.current); }; }, []);

  const arm = useCallback(read => {
    clearTimeout(timer.current);
    if (!alive.current || document.visibilityState === 'hidden') return;
    timer.current = setTimeout(() => { if (document.visibilityState !== 'hidden') void read(); }, pollDelay(current.current)); // a page hidden meanwhile asks nothing
  }, []);
  const take = useCallback(answer => { current.current = answer; setProxy(answer); setUnreadable(false); }, []);
  const read = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const answer = normalizeProxy(await api('GET', ENGINE_CORE_URL));
      if (alive.current && mine === latest.current) take(answer);
    } catch (error) {
      // An engine that has no such route (an older version) has no proxy; any other failure keeps what was known and asks again.
      if (alive.current && mine === latest.current) {
        if (error && error.status === 404) take(normalizeProxy(null)); else setUnreadable(true);
      }
    }
    if (alive.current && mine === latest.current) arm(read);
  }, [arm, take]);

  useEffect(() => {
    if (!active) return undefined;
    void read();
    const shown = () => { if (document.visibilityState === 'visible') void read(); else clearTimeout(timer.current); };
    document.addEventListener('visibilitychange', shown);
    return () => { document.removeEventListener('visibilitychange', shown); clearTimeout(timer.current); };
  }, [active, read]);

  const change = async on => {
    latest.current += 1; // a read in flight no longer counts: the answer of the switch is newer
    clearTimeout(timer.current);
    setBusy(true);
    try {
      take(normalizeProxy(await api('PUT', ENGINE_CORE_URL, { proxy_enabled: on })));
      arm(read);
    } catch (error) {
      ui.notify(`${t('Could not change the proxy')}: ${errorText(error)}`, 'error');
      void read();
    } finally { if (alive.current) setBusy(false); }
  };
  return { proxy, unreadable, busy, change };
}

export function EngineProxyPanel({ ui, active }) {
  const { proxy, unreadable, busy, change } = useEngineProxy(active, ui);
  const line = statusLine(proxy);
  return (
    <>
      <SwitchRow
        id="h5-engine-proxy-row" inputId="h5-engine-proxy" label={t(SWITCH_LABEL)} checked={Boolean(proxy && proxy.enabled)} disabled={switchDisabled(proxy, busy)}
        onChange={on => void change(on)} sx={{ minHeight: 56 }}
        aside={<ScopeLabel id="engine-proxy" scope="device" />}
      />
      <Box id="h5-engine-proxy-status" role="status" aria-live="polite" data-state={proxy ? proxy.state : 'loading'} sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, minHeight: line.kind === 'none' && proxy && !unreadable ? 0 : 24 }}>
        {line.kind === 'starting' ? <CircularProgress size={16} thickness={5} aria-hidden="true" className="h5-engine-proxy-spinner" sx={{ flex: '0 0 auto', color: 'primary.light' }} /> : null}
        {line.kind !== 'none' ? (
          <Typography component="span" variant="body2" className="h5-engine-proxy-status-text" color={line.error ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>{t(line.text)}</Typography>
        ) : (!proxy ? <Typography component="span" variant="body2" color="text.secondary">{t(unreadable ? UNREADABLE_TEXT : 'Loading…')}</Typography> : null)}
      </Box>
      {proxy && unreadable ? <Hint id="h5-engine-proxy-unreadable">{t(UNREADABLE_TEXT)}</Hint> : null}
      <Hint id="h5-engine-proxy-about">{t(EXPLANATION)}</Hint>
      <Hint id="h5-engine-proxy-profile">{t(PROFILE_NOTE)}</Hint>
      {otherLine(proxy) ? <Hint id="h5-engine-proxy-other">{t(otherLine(proxy))}</Hint> : null}
    </>
  );
}

// The card of the switch: the content of the app's dialog and its part in Settings.
export const EngineProxySection = ({ ui, active }) => <Section id="engine-proxy"><EngineProxyPanel ui={ui} active={active} /></Section>;
