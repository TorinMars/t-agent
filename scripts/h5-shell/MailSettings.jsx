import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import { DialogError, api, confirmAsk, errorText, t, keep } from './common.jsx';
import { Held } from './held-dialog.jsx';
import { Actions, Feedback, Field, Hint, Section, SwitchRow, useFeedback } from './Form.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs';
import { ScopeLabel } from './ScopeLabel.jsx';

// The "Mailboxes" part of the Mail plugin page (PluginPage.jsx; "The Mail plugin page" in docs/design/mail.md): the switch, the mailboxes the person added,
// the form that adds one (a provider, the address, the authorization code; the login is tried before anything is saved) and "Open inbox". The accounts live
// on the main engine and are shared by every device; this page only ever receives `password: { set: true }`, never a code. GET /api/mail/status and /presets;
// POST / PATCH / DELETE /api/mail/accounts; PUT /api/mail/enabled.
const EXAMPLE_HOST = 'imap.example.com'; // the same in every language
const EMPTY = { preset: 'qq', address: '', password: '', label: '', host: '', port: '993', security: 'ssl' };

function whereText(where) {
  if (!where || where.mode === 'none') return t('No main engine is chosen: this engine keeps its own mailboxes. Choose a main engine to share them with every device.');
  if (where.main && where.main.self) return t('This is the main engine: it keeps the mailboxes for every device.');
  const name = (where.main && where.main.name) || '';
  return name ? t(`Mailboxes are kept on ${keep(name)}, the main engine, and shared by every device.`) : t('The mailboxes are kept on the main engine and shared by every device.');
}

// One mailbox: its colour, name, address and server, with Edit and Remove.
function AccountRow({ account, onEdit, onRemove, busy }) {
  return (
    <Box className="h5-mail-account" data-account={account.id} sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minHeight: 56, py: 0.5, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}>
      <Box component="span" className="h5-mail-chip" data-color={account.color} sx={{ flex: '0 0 auto', width: 12, height: 12, borderRadius: '50%', bgcolor: account.color }} />
      <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
        <Box className="h5-mail-account-label" translate="no" sx={{ fontSize: 16, overflowWrap: 'anywhere' }}>{account.label}</Box>
        <Box className="h5-mail-account-detail" translate="no" sx={{ fontSize: 13, color: 'text.secondary', overflowWrap: 'anywhere' }}>{account.label !== account.address ? `${account.address} · ` : ''}{account.host}</Box>
      </Box>
      <Button size="small" className="h5-mail-account-edit" disabled={busy} onClick={() => onEdit(account)}>{t('Edit')}</Button>
      <Button size="small" color="error" className="h5-mail-account-remove" disabled={busy} onClick={() => onRemove(account)}>{t('Remove')}</Button>
    </Box>
  );
}

// Edit: the name, and a new code (empty keeps the saved one). The login is tried again when the code changes.
function EditDialog({ account, onClose, onSaved, held }) {
  const [label, setLabel] = useState(account.label === account.address ? '' : account.label);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api('PATCH', `/api/mail/accounts/${encodeURIComponent(account.id)}`, { label: label.trim(), ...(password ? { password } : {}) });
      onSaved();
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); }
  };
  return (
    <Dialog {...held} onClose={busy ? undefined : onClose} id="h5-mail-edit" fullWidth maxWidth="xs" aria-labelledby="h5-mail-edit-title">
      <DialogTitle translate="no" id="h5-mail-edit-title" component="h2" sx={{ overflowWrap: 'anywhere' }}>{account.address}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        <Field id="h5-mail-edit-label" label="Name (optional)" value={label} onChange={event => setLabel(event.target.value)} />
        <Field id="h5-mail-edit-code" label="New authorization code" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} helperText={t('Leave it empty to keep the saved code.')} />
        {error ? <DialogError id="h5-mail-edit-error" sx={{ mt: 0 }}>{error}</DialogError> : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
        <Button id="h5-mail-edit-save" variant="contained" onClick={() => void save()} disabled={busy}>{busy ? t('Checking the login…') : t('Save')}</Button>
      </DialogActions>
    </Dialog>
  );
}

export function MailSection({ ui, opened }) {
  const [status, setStatus] = useState(null);
  const [presets, setPresets] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [feedback, say] = useFeedback();
  const [addFeedback, sayAdd] = useFeedback();
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = async () => {
    try {
      const [state, list] = await Promise.all([api('GET', '/api/mail/status'), presets ? Promise.resolve(presets) : api('GET', '/api/mail/presets')]);
      if (!alive.current) return;
      setStatus(state);
      setPresets(list);
    } catch (error) { if (alive.current) say(errorText(error), true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- reads only

  const preset = presets ? presets.presets.find(item => item.id === form.preset) || null : null;
  const accounts = status ? status.accounts || [] : [];
  const enabled = status ? status.enabled !== false : true;
  const set = patch => { setForm(current => ({ ...current, ...patch })); sayAdd(''); };

  const toggle = async on => {
    setBusy(true);
    say('');
    try {
      await api('PUT', '/api/mail/enabled', { enabled: on });
      await load();
    } catch (error) { say(errorText(error), true); } finally { setBusy(false); }
  };

  const add = async event => {
    if (event) event.preventDefault();
    setBusy(true);
    sayAdd(t('Checking the login…'));
    try {
      const body = { preset: form.preset, address: form.address.trim(), password: form.password, label: form.label.trim() };
      if (preset && preset.custom) Object.assign(body, { host: form.host.trim(), port: Number(form.port) || 993, security: form.security });
      await api('POST', '/api/mail/accounts', body);
      setForm(EMPTY);
      sayAdd('');
      say(t('The mailbox was added.'));
      await load();
    } catch (error) { sayAdd(errorText(error), true); } finally { setBusy(false); }
  };

  const remove = async account => {
    const ok = await confirmAsk({ title: t('Remove this mailbox?'), body: [account.address, t('Its authorization code is deleted from T-Agent and cannot be restored. Your mail stays on the mail server.')], confirmLabel: t('Remove'), destructive: true });
    if (!ok) return;
    setBusy(true);
    try {
      await api('DELETE', `/api/mail/accounts/${encodeURIComponent(account.id)}`);
      say(t('The mailbox was removed.'));
      await load();
    } catch (error) { say(errorText(error), true); } finally { setBusy(false); }
  };

  const canAdd = form.address.trim() && form.password && (!preset || !preset.custom || form.host.trim()) && !busy;
  return (
    <Section id="mail-accounts" title="Mailboxes" aside={<ScopeLabel scope="shared" />}>
      <SwitchRow
        inputId="h5-mail-enabled" label={t('Mail')} checked={enabled} disabled={!status || busy} onChange={on => void toggle(on)}
        secondary={t('Read your mailboxes in T-Agent and, through tcli mail, in agent sessions. Opening a message in the inbox marks it read; agent sessions reading do not. Nothing is deleted or sent.')}
      />
      <Hint id="h5-mail-where">{status ? whereText(status.where) : t('Loading…')}</Hint>
      <Feedback id="h5-mail-feedback" feedback={feedback} />
      {accounts.length ? <Box id="h5-mail-accounts" role="list" sx={{ display: 'flex', flexDirection: 'column' }}>{accounts.map(account => <AccountRow key={account.id} account={account} busy={busy} onEdit={setEditing} onRemove={item => void remove(item)} />)}</Box> : null}
      {status && !accounts.length ? <Hint id="h5-mail-none">{t('No mailbox is added yet.')}</Hint> : null}
      <Actions>
        <Button id="h5-mail-open" variant="contained" disabled={!enabled || !accounts.length} startIcon={<Icon name="mail" size={20} />} onClick={() => { ui.actions.closeSettings(); ui.actions.openMail(); }}>{t('Open inbox')}</Button>
      </Actions>
      {enabled && presets ? (
        <Box component="form" id="h5-mail-add-form" onSubmit={event => void add(event)} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1, borderTop: 1, borderColor: 'divider' }}>
          <Box component="h4" className="h5-mail-add-title" sx={{ m: 0, fontSize: 16, fontWeight: 500 }}>{t('Add a mailbox')}</Box>
          <Field id="h5-mail-preset" select label="Provider" value={form.preset} onChange={event => set({ preset: event.target.value })}>
            {presets.presets.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
            {presets.unsupported.map(item => <option key={item.id} value={item.id} disabled>{`${t(item.label)} (${t('not supported yet')})`}</option>)}
          </Field>
          {preset ? <Hint id="h5-mail-hint">{t(preset.hint)}</Hint> : null}
          <Field id="h5-mail-address" label="Email address" type="email" value={form.address} onChange={event => set({ address: event.target.value })} htmlInput={{ inputMode: 'email', autoComplete: 'off' }} />
          <Field id="h5-mail-code" label="Authorization code" type="password" autoComplete="new-password" value={form.password} onChange={event => set({ password: event.target.value })} />
          {preset && preset.custom ? (
            <>
              <Field id="h5-mail-host" label="IMAP server" placeholder={EXAMPLE_HOST} value={form.host} onChange={event => set({ host: event.target.value })} />
              <Box sx={{ display: 'flex', gap: 1.5 }}>
                <Field id="h5-mail-port" label="Port" value={form.port} onChange={event => set({ port: event.target.value.replace(/\D/g, '').slice(0, 5) })} htmlInput={{ inputMode: 'numeric' }} sx={{ flex: '1 1 6rem' }} />
                <Field id="h5-mail-security" select label="Encryption" value={form.security} onChange={event => set({ security: event.target.value })} sx={{ flex: '1 1 10rem' }}>
                  <option value="ssl">{t('SSL/TLS (usually port 993)')}</option>
                  <option value="starttls">{t('STARTTLS (usually port 143)')}</option>
                </Field>
              </Box>
            </>
          ) : null}
          <Field id="h5-mail-name" label="Name (optional)" value={form.label} onChange={event => set({ label: event.target.value })} />
          <Feedback id="h5-mail-add-feedback" feedback={addFeedback} />
          <Actions><Button id="h5-mail-add-save" type="submit" variant="contained" disabled={!canAdd}>{busy ? t('Checking the login…') : t('Add mailbox')}</Button></Actions>
          {presets.unsupported.map(item => <Hint key={item.id} id={`h5-mail-unsupported-${item.id}`}>{`${t(item.label)}: ${t(item.reason)}`}</Hint>)}
        </Box>
      ) : null}
      <Held value={editing}>{(account, held) => <EditDialog account={account} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); say(t('Saved')); void load(); }} held={held} />}</Held>
    </Section>
  );
}
