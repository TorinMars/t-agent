import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Typography from '@mui/material/Typography';
import { DialogError, Pill, api, confirmAsk, errorText, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, Section, SubHeading, failure, useFeedback } from './Form.jsx';
import TextField from './TextField.jsx';
import { BASE } from './attention-feed.mjs';
import { AttentionGuide } from './AttentionGuide.jsx';
import { ScopeLabel, ScopedHeading, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { LocalOnly, OwnPageNote, useDeviceTarget } from './DeviceTarget.jsx';
import { AddRow, NoteRow, RowNotes, SettingsPart, SwitchSettingRow, ThingRow } from './SettingRows.jsx';
import { TcliFailures } from './AccessLog.jsx';
import { pageLocale } from './ago.mjs';
import { tokenLine } from './account-words.mjs';
import { dense } from './theme.mjs';

// The parts that came from the old "T-Attention" group of the settings sheet: the setup guide and the AI summary (the T-Attention page of the Plugin market,
// PluginPage.jsx), the reminders of this page (the in-page notice and the sound; remembered in this browser: Touch, sound and vibration) and the CLI tokens
// (`Authorization: Bearer tatt_...` for the `t-attention` CLI and the listener plugins; only /api/attention* accepts them: Account and security).
// The token endpoints take the browser session only. A new token is shown once, here, and never again.

// "Create a token": the name, then Create (One dialog pattern, docs/design/page-dialogs.md). `create(label)` resolves to '' or the sentence of a failure.
function CreateTokenDialog({ open, onClose, create }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async event => {
    event.preventDefault();
    if (busy) return;
    const label = name.trim();
    if (!label) { setError(t('Enter a name for the token')); return; }
    setBusy(true);
    setError('');
    const refused = await create(label);
    setBusy(false);
    if (refused) setError(refused); else onClose();
  };
  return (
    <Dialog
      id="h5-attention-token-dialog" open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="h5-attention-token-dialog-title"
      slotProps={{ transition: { onExited: () => { setName(''); setError(''); } } }}
    >
      <Box component="form" autoComplete="off" noValidate onSubmit={event => void send(event)}>
        <DialogTitle id="h5-attention-token-dialog-title">{t('Create a token')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Field
            id="h5-attention-token-name" label="Token name" value={name} autoFocus disabled={busy} error={Boolean(error)} placeholder={t('e.g. laptop claude')}
            onChange={event => { setName(event.target.value); setError(''); }} htmlInput={{ maxLength: 60, enterKeyHint: 'done' }} sx={{ mt: 1 }}
          />
          {error ? <DialogError id="h5-attention-token-error">{error}</DialogError> : null}
        </DialogContent>
        <DialogActions>
          <Button id="h5-attention-token-cancel" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button id="h5-attention-token-save" type="submit" variant="contained" disabled={busy}>{t('Create token')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

const smallButton = { whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) };

// "Command line tokens" of Settings → Account and security: one row per token, "Create a token", then the refused tcli calls (AccessLog.jsx).
export function TokenList({ opened }) {
  const { remote } = useDeviceTarget();
  const [tokens, setTokens] = useState(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null); // { name, token } shown once
  const [copyLabel, setCopyLabel] = useState('Copy');
  const [feedback, say] = useFeedback();
  const codeNode = useRef(null);
  const load = async () => {
    try { const data = await api('GET', `${BASE}/tokens`); setTokens(Array.isArray(data && data.tokens) ? data.tokens : []); }
    catch (error) { setTokens([]); say(failure(error), true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group is opened
  const create = async label => {
    say('');
    try {
      const result = await api('POST', `${BASE}/tokens`, { name: label });
      setCreated({ name: result.name || label, token: result.token });
      setCopyLabel('Copy');
      say('Token created. Copy it now: it is shown only once.');
      await load();
      return '';
    } catch (error) { return failure(error); }
  };
  const revoke = async token => {
    if (!await confirmAsk({ title: t('Revoke this token?'), body: [{ raw: token.name }, t('Programs that use it stop working at once.')], confirmLabel: t('Revoke'), destructive: true })) return;
    try { await api('DELETE', `${BASE}/tokens/${encodeURIComponent(token.id)}`); say('Token revoked'); await load(); }
    catch (error) { say(failure(error), true); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(created.token); setCopyLabel('Copied'); }
    catch {
      const range = document.createRange();
      range.selectNodeContents(codeNode.current);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      setCopyLabel('Press and hold to copy');
    }
  };
  return (
    <SettingsPart sec="cli-tokens" title="Command line tokens" aside={<ScopeLabel />}>
      {/* A new token is shown once: it never crosses a link, so another device's tokens are made on its own page. */}
      {remote ? <NoteRow><OwnPageNote id="h5-attention-tokens-remote" /></NoteRow> : (
        <>
          <Box id="h5-attention-tokens" role="list" aria-labelledby="h5-sec-cli-tokens-title">
            {tokens && tokens.length ? tokens.map(token => (
              <ThingRow
                key={token.id} className="h5-attention-token" data-id={token.id} role="listitem" name={token.name} nameProps={{ color: token.revoked_at ? 'text.secondary' : 'text.primary' }}
                desc={tokenLine(token, { t, locale: pageLocale() })} descProps={{ className: 'h5-attention-token-line' }}
                chips={token.revoked_at ? <Pill className="h5-attention-token-revoked" label={t('Revoked')} sx={{ height: 20, fontSize: 12 }} /> : null}
                actions={token.revoked_at ? null : <Button className="h5-attention-token-revoke" color="error" onClick={() => void revoke(token)} sx={smallButton}>{t('Revoke')}</Button>}
              />
            )) : tokens ? <NoteRow><Hint>{t('No tokens created yet')}</Hint></NoteRow> : null}
          </Box>
          <AddRow
            id="h5-attention-token-create" title={t('Create a token')} onClick={() => setCreating(true)}
            desc={t('The t-attention command and the listener plugins (for example Claude Code hooks) sign in with a token. A token can only read and change T-Attention tasks.')}
          />
          {created ? (
            <NoteRow>
              <Box id="h5-attention-token-created" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                <Typography component="code" variant="body2" id="h5-attention-token-value" ref={codeNode} translate="no" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere', wordBreak: 'break-all', userSelect: 'all', minWidth: 0 }}>{created.token}</Typography>
                <Button id="h5-attention-token-copy" onClick={() => void copy()} sx={{ flex: '0 0 auto', ...smallButton }}>{t(copyLabel)}</Button>
              </Box>
            </NoteRow>
          ) : null}
          <RowNotes><Feedback id="h5-attention-token-feedback" feedback={feedback} /></RowNotes>
          <TcliFailures opened={opened} />
          <CreateTokenDialog open={creating} onClose={() => setCreating(false)} create={create} />
        </>
      )}
    </SettingsPart>
  );
}

// The AI summary (off by default): GET / PUT /api/attention/settings/summary { enabled, provider, model, providers }. The providers are the translation
// providers and their saved keys (Settings → Translation → Translation): the server sends `providers` as a list [{ id, label, hasApiKey, model }] (never a key);
// a map { id: { label, hasApiKey } } and GET /api/translate/config (when `providers` is missing) are read too. A refused save shows the server's
// message (409 SUMMARY_PROVIDER_NOT_CONFIGURED: no key saved for that provider).
const providerMap = list => {
  if (Array.isArray(list)) return Object.fromEntries(list.filter(entry => entry && typeof entry.id === 'string').map(entry => [entry.id, entry]));
  return list && typeof list === 'object' ? list : null;
};
export function SummarySettings({ opened }) {
  const [form, setForm] = useState({ enabled: false, provider: '', model: '' });
  const [providers, setProviders] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('attention-summary');
  const load = async () => {
    try {
      const data = (await api('GET', `${BASE}/settings/summary`)) || {};
      let list = providerMap(data.providers);
      if (!list) { try { list = providerMap(((await api('GET', '/api/translate/config')) || {}).providers) || {}; } catch { list = {}; } }
      setProviders(list);
      setForm({ enabled: Boolean(data.enabled), provider: data.provider || Object.keys(list)[0] || '', model: data.model || '' });
      setLoaded(true);
      say('');
    } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group is opened
  const save = async () => {
    setBusy(true);
    try { await api('PUT', `${BASE}/settings/summary`, { enabled: form.enabled, provider: form.provider, model: form.model.trim() }); await load(); say('Saved'); void track(); }
    catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(false); }
  };
  const ids = Object.keys(providers);
  return (
    <Section id="attention-summary">
      <ScopedHeading label={<ScopeLabel id="attention-summary" scope="shared" />}><SubHeading>{t('AI summary')}</SubHeading></ScopedHeading>
      <FormControlLabel
        control={<Checkbox checked={form.enabled} disabled={!loaded} onChange={event => setForm(current => ({ ...current, enabled: event.target.checked }))} slotProps={{ input: { id: 'h5-attention-summary-enabled' } }} />}
        label={t('Write a 3-line summary when a task needs you or is ready for review')}
      />
      <TextField id="h5-attention-summary-provider" select label={t('Provider')} size="small" fullWidth value={form.provider} disabled={!loaded} onChange={event => setForm(current => ({ ...current, provider: event.target.value }))} slotProps={{ select: { native: true } }}>
        {ids.map(id => <option key={id} value={id}>{`${(providers[id] && providers[id].label) || id}${providers[id] && providers[id].hasApiKey === false ? ` (${t('no key saved')})` : ''}`}</option>)}
      </TextField>
      <Field id="h5-attention-summary-model" label="Model (optional)" value={form.model} disabled={!loaded} onChange={event => setForm(current => ({ ...current, model: event.target.value }))} placeholder={t('The provider’s default model')} />
      <Hint id="h5-attention-summary-privacy">{t('When on, the task’s goal, latest prompt and reply, pending question, changed file names and recent session messages are sent to the chosen provider, with the translation key from Translation. Nothing is sent while off.')}</Hint>
      <Actions><Button id="h5-attention-summary-save" variant="contained" disabled={busy || !loaded} onClick={() => void save()}>{t('Save')}</Button></Actions>
      <Feedback id="h5-attention-summary-feedback" feedback={feedback} />
      <SyncNote id="h5-attention-summary-sync" note={synced} />
    </Section>
  );
}

// The reminders of this page: the in-page notice and the sound. There are no system notifications; reminders away from the page come from the
// notifiers set up under Plugins (Telegram).
export function Reminders({ ui, prefs, setPrefs }) {
  return (
    <SettingsPart
      sec="reminders" title="Reminders on this device" aside={<ScopeLabel follow={false} />}
      hint={<Hint>{t('A change you make on this page gives no reminder.')}</Hint>}
    >
      {/* Takes effect at once (this browser): a switch row. */}
      <SwitchSettingRow
        inputId="h5-attention-sound" title={t('Play a short sound')} desc={t('When a task starts to need you, fails or is ready for review, this page shows a notice.')}
        checked={Boolean(prefs.sound)} save={on => { ui.actions.attentionSetSound(on); setPrefs(ui.actions.attentionPrefs()); }}
      />
    </SettingsPart>
  );
}

// The setup guide, or its "Show setup guide" button once it is closed or done (AttentionGuide.jsx), at the top of the T-Attention part of the Plugin market group. Its
// steps act on this machine, but whether it is shown or closed is one choice for every linked device (settings sync group attention-guide): the label says so.
export function GuideSection({ ui, opened }) {
  return (
    // The guide draws its own outlined box (AttentionGuide.jsx), so it is not put in a card.
    <Box id="h5-sec-attention-guide" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 1, '& > #h5-guide-show': { alignSelf: 'flex-start' }, '&:not(:has(> :not([hidden])))': { display: 'none' } }}>
      <ScopeLabel id="attention-guide" subject="Setup guide shown or hidden" sx={{ alignSelf: 'flex-start' }} />
      <LocalOnly id="h5-guide-settings-remote"><AttentionGuide ui={ui} place="settings" active={opened} /></LocalOnly>
    </Box>
  );
}
