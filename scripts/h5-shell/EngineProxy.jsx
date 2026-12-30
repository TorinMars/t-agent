import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import TextField from './TextField.jsx';
import Typography from '@mui/material/Typography';
import { DialogError, api, confirmAsk, errorText, named, t, tfill, keep } from './common.jsx';
import { Held } from './held-dialog.jsx';
import { Icon } from './Icons.jsx';
import { Hint, Section, SwitchRow } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { ENGINE_CORE_URL, EXPLANATION, SUBSCRIPTIONS_MANAGE, SUBSCRIPTIONS_URL, SUBSCRIPTION_HELP, SUBSCRIPTION_LABEL, SUBSCRIPTION_NAME_MAX, normalizeSubscriptions, subscriptionChoices, subscriptionRowText, IN_USE_BODY, IN_USE_CONFIRM, IN_USE_TITLE, MODES, MODE_HELP, MODE_LABEL, MODE_TITLE, PROFILE_NOTE, SWITCH_LABEL, TUN_ERROR_NUMBER_TEXT, TUN_WARNING, UNREADABLE_TEXT, isUnavailable, modeAvailable, modeLine, normalizeProxy, otherLine, pollDelay, showModes, statusLine, switchDisabled } from './engine-proxy-model.mjs';
import { DIALOG_SIDE } from './theme.mjs';

// The switch of the Engine proxy app ("Engine proxy" in docs/design/apps-and-navigation.md): the engine the page is open on runs its mihomo core as a local proxy, and while this
// switch is on the engine's own requests and the programs it starts (the terminals) go through it. The page addresses only this engine: the settings pages of the apps have no tab row,
// so a linked engine is switched on its own page. It reads GET /api/vpn/engine-core while `active` (every 5 s while the proxy is starting, every 30 s otherwise, nothing while the page
// is hidden, and again at once when it is shown) and sends PUT /api/vpn/engine-core { proxy_enabled } for the switch and { proxy_mode } for the choice of how the computer uses the
// proxy (this engine only, the system proxy, the VPN through a TUN device), which answer the status. When the engine says another network proxy is set (409 SYSTEM_PROXY_IN_USE) the
// person is asked and the same request is sent again with { force: true }. A failed PUT is a notice; the switch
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

  const change = async (body, forced = false) => {
    latest.current += 1; // a read in flight no longer counts: the answer of the switch is newer
    clearTimeout(timer.current);
    setBusy(true);
    try {
      take(normalizeProxy(await api('PUT', ENGINE_CORE_URL, forced ? { ...body, force: true } : body)));
      arm(read);
    } catch (error) {
      if (!forced && error && error.data && error.data.error === 'SYSTEM_PROXY_IN_USE') {
        setBusy(false);
        const ok = await confirmAsk({ title: t(IN_USE_TITLE), body: [t(IN_USE_BODY)], confirmLabel: t(IN_USE_CONFIRM) });
        if (ok && alive.current) { await change(body, true); return; }
        void read();
        return;
      }
      ui.notify(`${t('Could not change the proxy')}: ${errorText(error)}`, 'error');
      void read();
    } finally { if (alive.current) setBusy(false); }
  };
  return { proxy, unreadable, busy, change };
}

// The choice of how the computer uses the proxy, under the switch. Only an engine that offers the system proxy or the VPN mode shows it.
function ModeChoice({ proxy, busy, change }) {
  const chosen = modeLine(proxy);
  return (
    <Box id="h5-engine-proxy-modes" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <Typography id="h5-engine-proxy-modes-label" variant="subtitle2" component="div">{t(MODE_TITLE)}</Typography>
      <RadioGroup aria-labelledby="h5-engine-proxy-modes-label" value={proxy.mode} onChange={event => void change({ proxy_mode: event.target.value })} sx={{ gap: 0.5 }}>
        {MODES.map(mode => (
          <FormControlLabel
            key={mode} value={mode} data-mode={mode} disabled={busy || !modeAvailable(proxy, mode)} control={<Radio size="small" />} sx={{ alignItems: 'flex-start', m: 0, minHeight: 44 }}
            label={<Box component="span" sx={{ display: 'flex', flexDirection: 'column', pt: 0.75 }}>
              <Typography variant="body2" component="span">{t(MODE_LABEL[mode])}</Typography>
              <Typography variant="caption" component="span" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{t(MODE_HELP[mode])}</Typography>
            </Box>}
          />
        ))}
      </RadioGroup>
      {proxy.mode === 'tun' ? <Hint id="h5-engine-proxy-tun-warning">{t(TUN_WARNING)}</Hint> : null}
      {chosen.kind === 'text' ? <Typography id="h5-engine-proxy-mode-status" role="status" aria-live="polite" variant="body2" color={chosen.error ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>{t(chosen.text)}</Typography> : null}
      {chosen.step ? <Typography id="h5-engine-proxy-mode-step" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{[t(chosen.step), chosen.number === null ? '' : tfill(TUN_ERROR_NUMBER_TEXT, String(chosen.number))].filter(Boolean).join(' \u00B7 ')}</Typography> : null}
      {chosen.detail ? <Typography id="h5-engine-proxy-mode-detail" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{chosen.detail}</Typography> : null}
    </Box>
  );
}

// The shared list of subscriptions ("Several subscriptions" in docs/design/android-vpn.md), read while the app is shown and again when the chosen one changes; `reload`
// is called after a change of the list.
function useSubscriptions(active, proxy) {
  const [state, setState] = useState(null); // { list, max } once read
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const reload = useCallback(async () => {
    try {
      const answer = normalizeSubscriptions(await api('GET', SUBSCRIPTIONS_URL));
      if (alive.current) setState(answer);
    } catch { /* an engine without the route keeps the select with the chosen one only */ }
  }, []);
  const key = proxy ? `${proxy.subscription.id}:${proxy.subscription.name}` : '';
  useEffect(() => { if (active && key) void reload(); }, [active, key, reload]);
  return { list: state ? state.list : null, max: state ? state.max : 20, reload };
}

// The form of one subscription: the name and the address. The address is never shown again (the page only has a hint of it), so an edit leaves it empty to keep it.
function SubscriptionForm({ entry, onClose, onSaved, held }) {
  const adding = !entry;
  const [name, setName] = useState(entry ? entry.name : '');
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isDefault = Boolean(entry && entry.isDefault);
  const submit = async event => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (adding) await api('POST', SUBSCRIPTIONS_URL, { name, url });
      else {
        const body = {};
        if (!isDefault && name !== entry.name) body.name = name;
        if (url.trim()) body.url = url.trim();
        if (Object.keys(body).length) await api('PUT', `${SUBSCRIPTIONS_URL}/${entry.id}`, body);
      }
      onSaved();
    } catch (failure) { setError(errorText(failure)); setBusy(false); }
  };
  const missing = adding ? !name.trim() || !url.trim() : isDefault && !url.trim();
  return (
    <Dialog id="h5-subscription-form-dialog" {...held} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="h5-subscription-form-title">
      <Box component="form" id="h5-subscription-form" autoComplete="off" onSubmit={submit}>
        <DialogTitle id="h5-subscription-form-title">{adding ? t('Add subscription') : t('Edit subscription')}</DialogTitle>
        <DialogContent>
          <TextField
            id="h5-subscription-name" autoFocus={!isDefault} fullWidth size="small" label={t('Name')} value={name} disabled={isDefault} onChange={event => setName(event.target.value.replace(/[\r\n]/g, ' '))}
            sx={{ mt: 1 }} slotProps={{ inputLabel: { shrink: true }, htmlInput: { maxLength: SUBSCRIPTION_NAME_MAX, enterKeyHint: 'next' } }}
          />
          <TextField
            id="h5-subscription-url" autoFocus={isDefault} fullWidth size="small" label={adding || isDefault ? t('Address') : t('New address')} value={url} onChange={event => setUrl(event.target.value)}
            helperText={entry && entry.hint ? `${t('Now')}: ${entry.hint}${isDefault ? '' : ` (${t('leave empty to keep it')})`}` : null} sx={{ mt: 2 }}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { inputMode: 'url', autoCapitalize: 'off', spellCheck: false, enterKeyHint: 'done', maxLength: 2048 } }}
          />
          {error ? <DialogError id="h5-subscription-error">{error}</DialogError> : null}
        </DialogContent>
        <DialogActions>
          <Button id="h5-subscription-cancel" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
          <Button id="h5-subscription-save" type="submit" variant="contained" disabled={busy || missing}>{adding ? t('Add') : t('Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

// The dialog "Manage subscriptions": the list (name, a hint of the address, the count of nodes or the last error), add, edit, update now and delete. A deletion asks first:
// the address of a subscription cannot be put back ("Deleting and undo" in docs/design/deleting-and-undo.md). The default cannot be deleted here.
function SubscriptionsDialog({ list, max, reload, onClose, ui, held }) {
  const [form, setForm] = useState(null); // null, 'add' or the entry being edited
  const [working, setWorking] = useState('');
  const entries = list || [];
  const run = async (id, work, failure) => {
    setWorking(id);
    try { await work(); await reload(); } catch (error) { ui.notify(`${t(failure)}: ${errorText(error)}`, 'error'); } finally { setWorking(''); }
  };
  const remove = async entry => {
    const ok = await confirmAsk({ title: t('Delete subscription?'), body: [tfill('{1} is removed on every device. Its address cannot be put back. Engines that use it stop their proxy until you choose another subscription.', keep(entry.name))], confirmLabel: t('Delete'), destructive: true });
    if (ok) await run(entry.id, () => api('DELETE', `${SUBSCRIPTIONS_URL}/${entry.id}`), 'Could not delete the subscription');
  };
  return (
    <>
      <Dialog id="h5-subscriptions-dialog" {...held} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="h5-subscriptions-title">
        <DialogTitle id="h5-subscriptions-title">{t(SUBSCRIPTIONS_MANAGE)}</DialogTitle>
        <DialogContent dividers sx={{ px: 0, py: 0 }}>
          <DialogContentText variant="body2" sx={{ ...DIALOG_SIDE, py: 1.5 }}>{t('The list is shared by all your engines. Each engine chooses its own subscription for its proxy; your phones use the one chosen in the Android app.')}</DialogContentText>
          <Box component="ul" id="h5-subscriptions-list" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {entries.map(entry => {
              const row = subscriptionRowText(entry);
              return (
                <Box component="li" key={entry.id} className="h5-subscription-row" data-id={entry.id} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 3, minHeight: 56, borderTop: 1, borderColor: 'divider' }}>
                  <Box sx={{ flex: '1 1 auto', minWidth: 0, py: 1 }}>
                    <Typography variant="body1" className="h5-subscription-name" translate="no" sx={{ overflowWrap: 'anywhere' }}>{entry.name}</Typography>
                    <Typography variant="body2" className="h5-subscription-detail" color={row.error ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
                      {[row.hint, row.n === null ? t(row.template) : tfill(row.template, row.n)].filter(Boolean).join(' \u00B7 ')}
                    </Typography>
                    {entry.usedByPhone ? <Typography variant="caption" component="p" className="h5-subscription-phone" color="primary">{t('Used by the phone')}</Typography> : null}
                  </Box>
                  <IconButton className="h5-subscription-refresh" disabled={working === entry.id || !entry.hasUrl} onClick={() => void run(entry.id, () => api('POST', `${SUBSCRIPTIONS_URL}/${entry.id}/refresh`), 'Could not update the subscription')} {...named(t('Update now'))}><Icon name="reload" size={20} /></IconButton>
                  <IconButton className="h5-subscription-edit" disabled={working === entry.id} onClick={() => setForm(entry)} {...named(t('Edit'))}><Icon name="edit" size={20} /></IconButton>
                  {entry.isDefault ? <Box aria-hidden="true" sx={{ flex: '0 0 40px' }} /> : <IconButton className="h5-subscription-delete" disabled={working === entry.id} onClick={() => void remove(entry)} {...named(t('Delete'))}><Icon name="delete" size={20} /></IconButton>}
                </Box>
              );
            })}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button id="h5-subscription-add" onClick={() => setForm('add')} disabled={entries.length >= max} sx={{ mr: 'auto' }}>{t('Add subscription')}</Button>
          <Button id="h5-subscriptions-close" onClick={onClose}>{t('Close')}</Button>
        </DialogActions>
      </Dialog>
      <Held value={form}>{(shown, formHeld) => <SubscriptionForm entry={shown === 'add' ? null : shown} onClose={() => setForm(null)} onSaved={() => { setForm(null); void reload(); }} held={formHeld} />}</Held>
    </>
  );
}

// The person's own routing rules ("Own rules" in docs/design/android-vpn.md), made on the phone from a recent connection and shared by all engines: change the route or
// delete (with Undo). Nothing is drawn while there is none, or on an engine without the route.
const RULES_URL = '/api/vpn/rules';
const RULE_KIND = { host: 'Host', suffix: 'Whole domain', ip: 'Address' };
function OwnRules({ ui, active }) {
  const [view, setView] = useState(null); // { rules, groups } once read
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const send = useCallback(async (method, url, body) => {
    const answer = await api(method, url, body);
    if (alive.current) setView(answer);
    return answer;
  }, []);
  useEffect(() => { if (active) void send('GET', RULES_URL).catch(() => {}); }, [active, send]);
  if (!view || !view.rules.length) return null;
  const run = (work, failure) => work().catch(error => ui.notify(`${t(failure)}: ${errorText(error)}`, 'error'));
  const targets = ['DIRECT', 'REJECT', ...view.groups];
  const remove = rule => run(async () => {
    await send('DELETE', `${RULES_URL}/${rule.id}`);
    ui.notify(t('The rule was deleted'), 'info', { action: { label: 'Undo', run: () => { void run(() => send('POST', RULES_URL, { type: rule.type, value: rule.value, target: rule.target }), 'Could not undo'); } } });
  }, 'Could not delete the rule');
  return (
    <Box id="h5-vpn-rules" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <Typography variant="subtitle2" component="div">{t('Your routing rules')}</Typography>
      <Typography variant="caption" color="text.secondary">{t('They come before all rules of the subscription, on your phones and engines.')}</Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {view.rules.map(rule => (
          <Box component="li" key={rule.id} className="h5-vpn-rule" data-id={rule.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 44, borderTop: 1, borderColor: 'divider', flexWrap: 'wrap' }}>
            <Box sx={{ flex: '1 1 140px', minWidth: 0 }}>
              <Typography variant="body2" translate="no" sx={{ overflowWrap: 'anywhere' }}>{rule.value}</Typography>
              <Typography variant="caption" component="p" color={rule.applied ? 'text.secondary' : 'error'}>{rule.applied ? t(RULE_KIND[rule.type]) : t('Not applied: the profile has no such group')}</Typography>
            </Box>
            <TextField select size="small" value={rule.target} onChange={event => void run(() => send('POST', `${RULES_URL}/${rule.id}`, { target: event.target.value }), 'Could not save the rule')} slotProps={{ select: { native: true }, htmlInput: { 'aria-label': t('Route') } }} sx={{ minWidth: 120 }}>
              {(targets.includes(rule.target) ? targets : [...targets, rule.target]).map(target => <option key={target} value={target}>{target}</option>)}
            </TextField>
            <IconButton className="h5-vpn-rule-delete" onClick={() => void remove(rule)} {...named(t('Delete'))}><Icon name="delete" size={20} /></IconButton>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

// The choice of the subscription this engine's proxy starts with, and the door to the list. Not drawn on an engine that has no proxy.
function SubscriptionChoice({ proxy, busy, change, ui, active }) {
  const { list, max, reload } = useSubscriptions(active, proxy);
  const [open, setOpen] = useState(false);
  const choices = subscriptionChoices(list, proxy);
  return (
    <Box id="h5-engine-proxy-subscription-box" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <TextField
        id="h5-engine-proxy-subscription" select size="small" fullWidth label={t(SUBSCRIPTION_LABEL)} value={choices.value} disabled={busy} error={choices.missing}
        onChange={event => void change({ proxy_subscription: event.target.value })} helperText={t(SUBSCRIPTION_HELP)}
        slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      >
        {choices.options.map(option => <option key={option.id} value={option.id} disabled={option.disabled}>{option.disabled ? t(option.label) : option.label}</option>)}
      </TextField>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button id="h5-engine-proxy-subscriptions-manage" size="small" onClick={() => setOpen(true)}>{t(SUBSCRIPTIONS_MANAGE)}</Button>
      </Box>
      <Held value={open}>{(shown, held) => <SubscriptionsDialog list={list} max={max} reload={reload} ui={ui} onClose={() => { setOpen(false); void reload(); }} held={held} />}</Held>
    </Box>
  );
}

export function EngineProxyPanel({ ui, active }) {
  const { proxy, unreadable, busy, change } = useEngineProxy(active, ui);
  const line = statusLine(proxy);
  return (
    <>
      <SwitchRow
        id="h5-engine-proxy-row" inputId="h5-engine-proxy" label={t(SWITCH_LABEL)} checked={Boolean(proxy && proxy.enabled)} disabled={switchDisabled(proxy, busy)}
        onChange={on => void change({ proxy_enabled: on })} sx={{ minHeight: 56 }}
        aside={<ScopeLabel id="engine-proxy" scope="device" />}
      />
      <Box id="h5-engine-proxy-status" role="status" aria-live="polite" data-state={proxy ? proxy.state : 'loading'} sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, minHeight: line.kind === 'none' && proxy && !unreadable ? 0 : 24 }}>
        {line.kind === 'starting' ? <CircularProgress size={16} thickness={5} aria-hidden="true" className="h5-engine-proxy-spinner" sx={{ flex: '0 0 auto', color: 'primary.light' }} /> : null}
        {line.kind !== 'none' ? (
          <Typography component="span" variant="body2" className="h5-engine-proxy-status-text" color={line.error ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>{t(line.text)}</Typography>
        ) : (!proxy ? <Typography component="span" variant="body2" color="text.secondary">{t(unreadable ? UNREADABLE_TEXT : 'Loading…')}</Typography> : null)}
      </Box>
      {proxy && !isUnavailable(proxy) ? <SubscriptionChoice proxy={proxy} busy={busy} change={change} ui={ui} active={active} /> : null}
      <OwnRules ui={ui} active={active} />
      {proxy && showModes(proxy) ? <ModeChoice proxy={proxy} busy={busy} change={change} /> : null}
      {proxy && unreadable ? <Hint id="h5-engine-proxy-unreadable">{t(UNREADABLE_TEXT)}</Hint> : null}
      <Hint id="h5-engine-proxy-about">{t(EXPLANATION)}</Hint>
      <Hint id="h5-engine-proxy-profile">{t(PROFILE_NOTE)}</Hint>
      {otherLine(proxy) ? <Hint id="h5-engine-proxy-other">{t(otherLine(proxy))}</Hint> : null}
    </>
  );
}

// The card of the switch: the content of the app's dialog and its part in Settings.
export const EngineProxySection = ({ ui, active }) => <Section id="engine-proxy"><EngineProxyPanel ui={ui} active={active} /></Section>;
