import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { DialogError, Pill, api, confirmAsk, t } from './common.jsx';
import { Feedback, Field, Hint, failure, useFeedback } from './Form.jsx';
import { BASE } from './attention-feed.mjs';
import { ScopeLabel } from './ScopeLabel.jsx';
import { OwnPageNote, useDeviceTarget } from './DeviceTarget.jsx';
import { AddRow, NoteRow, RowNotes, SettingsPart, SwitchSettingRow, ThingRow } from './SettingRows.jsx';
import { TcliFailures } from './AccessLog.jsx';
import { pageLocale } from './ago.mjs';
import { tokenLine } from './account-words.mjs';
import { dense } from './theme.mjs';

// The parts that came from the old "T-Attention" group of the settings sheet: the reminders of this page (the in-page notice and the sound; remembered in this browser: Touch, sound and vibration) and the CLI tokens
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

// "CLI tokens" of Settings → Account and security: one row per token, "Create a token", then the refused tcli calls (AccessLog.jsx).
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
    <SettingsPart sec="cli-tokens" title="CLI tokens" aside={<ScopeLabel />}>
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
