import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { DialogError, api, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { Feedback, Field, Hint, failure, useFeedback } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { OwnPageNote, useDeviceTarget } from './DeviceTarget.jsx';
import { AddRow, ButtonRow, NoteRow, RowNotes, SettingsPart, ThingRow } from './SettingRows.jsx';
import { pageLocale } from './ago.mjs';
import { cancelled, supported } from './passkey-codec.mjs';
import { addPasskey, listPasskeys, nameProblem, noLogin, passkeyErrorText, passkeyLine, removePasskey, renamePasskey } from './passkeys.mjs';

// The words of a failed request: the passkey error codes in words, else what common.jsx makes of it.
const failText = error => (passkeyErrorText(error) ? t(passkeyErrorText(error)) : failure(error));

// "Passkeys" of Settings → Account and security ("The page" in docs/design/passkey-login.md): the passkeys that sign in to this address beside the
// 6-digit code, each with Rename and Remove, and "Add a passkey". A passkey belongs to the address of this server (its host name), so the part is this
// device's own. Not drawn in local-access mode (there is no login). Read each time the group opens (`opened`, a count from AccountSecurityGroup.jsx).

function RowMenu({ passkey, onRename, onRemove }) {
  const [anchor, setAnchor] = useState(null);
  const menuId = `h5-passkey-menu-${passkey.id}`;
  const run = action => { setAnchor(null); action(passkey); };
  return (
    <>
      <IconButton
        className="h5-passkey-more" aria-haspopup="menu" aria-controls={anchor ? menuId : undefined} aria-expanded={anchor ? 'true' : 'false'} edge="end"
        onClick={event => setAnchor(event.currentTarget)} {...named(t(`More actions for ${keep(passkey.name)}`))} sx={{ flexShrink: 0 }}
      ><Icon name="taskMore" size={20} /></IconButton>
      <Menu id={menuId} className="h5-passkey-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        <MenuItem className="h5-passkey-rename" onClick={() => run(onRename)}>{t('Rename')}</MenuItem>
        <MenuItem className="h5-passkey-remove" onClick={() => run(onRemove)} sx={{ color: 'error.main' }}>{t('Remove')}</MenuItem>
      </Menu>
    </>
  );
}

function PasskeyRow({ passkey, onRename, onRemove }) {
  return (
    <ThingRow
      className="h5-passkey" data-passkey={passkey.id} role="listitem" icon={<Icon name="key" size={18} />}
      name={passkey.name} nameProps={{ className: 'h5-passkey-name' }} descProps={{ className: 'h5-passkey-line' }}
      desc={<>{passkeyLine(passkey, { t, locale: pageLocale() })}{passkey.backed_up ? <span className="h5-passkey-synced">{` · ${t('Synced passkey')}`}</span> : null}</>}
      menu={<RowMenu passkey={passkey} onRename={onRename} onRemove={onRemove} />}
    />
  );
}

// Rename one passkey ("One dialog pattern" in docs/design/page-dialogs.md: a form with Cancel and a contained Save).
function RenameDialog({ passkey, onClose, onDone }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const last = useRef(null);
  if (passkey) last.current = passkey; // the text stays while the dialog closes
  const shown = last.current;
  useEffect(() => { if (passkey) { setValue(passkey.name || ''); setError(''); setBusy(false); } }, [passkey]);
  const save = async event => {
    event.preventDefault();
    if (busy || !shown) return;
    const name = value.trim();
    const problem = nameProblem(name) || (name ? '' : 'Enter a name.');
    if (problem) { setError(t(problem)); return; }
    setBusy(true);
    setError('');
    try { const answer = await renamePasskey(api, shown.id, name); setBusy(false); onDone(answer); } catch (failed) { setError(failText(failed)); setBusy(false); }
  };
  return (
    <Dialog id="h5-passkey-rename" open={Boolean(passkey)} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="h5-passkey-rename-title">
      <Box component="form" autoComplete="off" noValidate onSubmit={event => void save(event)}>
        <DialogTitle id="h5-passkey-rename-title">{t('Rename passkey')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          <Field
            id="h5-passkey-rename-name" label="Name" value={value} autoFocus disabled={busy} error={Boolean(error)}
            onChange={event => { setValue(event.target.value); setError(''); }} htmlInput={{ maxLength: 60, autoCapitalize: 'sentences', enterKeyHint: 'done' }}
            sx={{ mt: 1 }}
          />
          {error ? <DialogError id="h5-passkey-rename-error">{error}</DialogError> : null}
        </DialogContent>
        <DialogActions>
          <Button id="h5-passkey-rename-cancel" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button id="h5-passkey-rename-save" type="submit" variant="contained" disabled={busy}>{t('Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

// Remove: a destructive confirmation (maxWidth xs, Remove in the error colour after Cancel).
function RemoveDialog({ passkey, busy, error, onClose, onConfirm }) {
  const last = useRef(null);
  if (passkey) last.current = passkey;
  const name = last.current ? last.current.name : '';
  return (
    <Dialog id="h5-passkey-remove" open={Boolean(passkey)} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="h5-passkey-remove-title" aria-describedby="h5-passkey-remove-text">
      <DialogTitle id="h5-passkey-remove-title" sx={{ overflowWrap: 'anywhere' }}>{t(`Remove ${keep(name)}?`)}</DialogTitle>
      <DialogContent>
        <DialogContentText id="h5-passkey-remove-text" variant="body2">{t('This passkey will stop working on this address. You can still sign in with a code.')}</DialogContentText>
        {error ? <DialogError id="h5-passkey-remove-error">{error}</DialogError> : null}
      </DialogContent>
      <DialogActions>
        <Button id="h5-passkey-remove-cancel" autoFocus disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
        <Button id="h5-passkey-remove-confirm" color="error" disabled={busy} onClick={onConfirm}>{t('Remove')}</Button>
      </DialogActions>
    </Dialog>
  );
}

// The list a PATCH or DELETE answers is drawn at once; an answer without one reads the list again.
const hasList = answer => Boolean(answer && Array.isArray(answer.passkeys));

export function PasskeysSection({ opened, local, ui }) {
  const { remote: elsewhere } = useDeviceTarget();
  const [data, setData] = useState(null); // { passkeys, usable, reason }
  const [loadError, setLoadError] = useState('');
  const [hidden, setHidden] = useState(false); // the server says there is no login (PASSKEY_NO_LOGIN)
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [renaming, setRenaming] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [removeError, setRemoveError] = useState('');
  const browserCan = supported(typeof window !== 'undefined' ? window : null);
  const load = async () => {
    try { setData(await listPasskeys(api)); setLoadError(''); setHidden(false); } catch (error) { if (noLogin(error)) setHidden(true); else setLoadError(failText(error)); }
  };
  useEffect(() => { if (opened && !local) void load(); }, [opened, local]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const take = answer => { if (hasList(answer)) setData(current => ({ ...(current || {}), ...answer })); else void load(); };
  const add = async () => {
    if (busy) return;
    setBusy(true);
    say('');
    try {
      await addPasskey(api, navigator.credentials);
      await load();
      if (ui && ui.notify) ui.notify(t('Passkey added'), 'success'); else say('Passkey added');
    } catch (error) {
      if (cancelled(error)) return; // the person closed the browser's sheet: nothing to say
      if (error && error.name === 'InvalidStateError') say('This device already has a passkey for this address.', true);
      else if (error && error.status) say(failText(error), true);
      else say('The passkey could not be added.', true);
    } finally { setBusy(false); }
  };
  const removeOne = async () => {
    if (!removing) return;
    setBusy(true);
    setRemoveError('');
    try { take(await removePasskey(api, removing.id)); setRemoving(null); say('Passkey removed.'); } catch (error) { setRemoveError(failText(error)); } finally { setBusy(false); }
  };
  if (local || hidden) return null;
  const passkeys = (data && data.passkeys) || [];
  const usable = Boolean(data && data.usable);
  const canAdd = Boolean(data) && usable && browserCan && !busy;
  return (
    <SettingsPart
      sec="passkeys" title="Passkeys" aside={<ScopeLabel id="passkeys" />}
      hint={elsewhere ? null : (
        <>
          {data && !usable ? <Hint id="h5-passkeys-unusable">{t(data.reason || 'Passkeys need a secure (https) address.')}</Hint> : null}
          {data && usable && !browserCan ? <Hint id="h5-passkeys-unsupported">{t('This browser cannot use passkeys.')}</Hint> : null}
        </>
      )}
    >
      {elsewhere ? <NoteRow><OwnPageNote id="h5-passkeys-remote" /></NoteRow> : (
        <>
          {loadError ? (
            <ButtonRow
              title={<span id="h5-passkeys-error" role="alert">{loadError}</span>} buttonId="h5-passkeys-retry" buttonLabel={t('Retry')} onClick={() => { setLoadError(''); void load(); }}
            />
          ) : !data ? <NoteRow><Hint id="h5-passkeys-loading">{t('Loading…')}</Hint></NoteRow>
            : passkeys.length ? (
              <Box id="h5-passkeys" role="list" aria-labelledby="h5-sec-passkeys-title">
                {passkeys.map(passkey => <PasskeyRow key={passkey.id} passkey={passkey} onRename={setRenaming} onRemove={item => { setRemoveError(''); setRemoving(item); }} />)}
              </Box>
            ) : <NoteRow><Hint id="h5-passkeys-empty">{t('No passkeys yet.')}</Hint></NoteRow>}
          <AddRow
            id="h5-passkey-add" title={t('Add a passkey')} desc={t('Face ID, Touch ID, Windows Hello or a security key. The 6-digit code keeps working.')}
            disabled={!canAdd} onClick={() => void add()}
          />
          <RowNotes><Feedback id="h5-passkeys-feedback" feedback={feedback} /></RowNotes>
          <RenameDialog passkey={renaming} onClose={() => setRenaming(null)} onDone={answer => { setRenaming(null); take(answer); }} />
          <RemoveDialog passkey={removing} busy={busy} error={removeError} onClose={() => setRemoving(null)} onConfirm={() => void removeOne()} />
        </>
      )}
    </SettingsPart>
  );
}
