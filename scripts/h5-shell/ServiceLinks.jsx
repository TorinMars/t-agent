import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Collapse from '@mui/material/Collapse';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { Pill, api, t } from './common.jsx';
import { copyText } from './copy-text.mjs';
import { Actions, Feedback, Field, Hint, Section, SwitchRow, digitsOnly, failure, useFeedback } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { SignInOnButton } from './SignInHandover.jsx';
import { linkLine, parseLinkPaste } from './link-paste.mjs';
import { ScopeLabel } from './ScopeLabel.jsx';
import { LocalOnly } from './DeviceTarget.jsx';
import { codeGroups, countdownText, secondsLeft } from './plugins-model.mjs';
import { LIST, readLinks } from './service-links-read.mjs';

// "Link a device" in Settings → Connection (until the sheet was tidied up the group "Linked services"): two T-Agent services that see and operate each
// other's tasks, terminals and sessions. Service A generates a 6-digit code (POST /api/service-links/code), service B enters A's address and the code
// (POST /api/service-links/join with confirm: true). A linked service is then an ordinary remote Engine in /api/remote-servers (its row is matched by
// `remote_server_id`), so the rest of the page does not change. See "Settings, Devices and Update" in docs/design/page-files-and-settings.md. After a join or an unlink the task list is
// read again with ui.actions.enginesChanged, as the device list does.

const POLL_EVERY = 3; // seconds between two reads of the list while the code dialog is open

export { readLinks }; // service-links-read.mjs: the Update dialog reads the links without this file
// The Engine key of a link in the engine selector: its terminals close when the link ends.
export const linkEngineKey = link => (link.remote_server_id === null || link.remote_server_id === undefined ? null : `remote:${link.remote_server_id}`);

const LINK_ERRORS = {
  CONFIRM_REQUIRED: 'Accept the warning before linking',
  INVALID_CODE: 'The code is wrong or has expired. Generate a new code on the other service.',
  SELF_LINK: 'This is the address of this service. Enter the address of the other service.',
  ALREADY_LINKED: 'This service is already linked to that service.',
  LINK_UNSUPPORTED: 'The other service does not support linking. Update it first.',
  LINK_UNREACHABLE: 'Could not reach that address. This service itself must be able to reach the address you entered; it is not enough that this browser can.',
  INVALID_REMOTE_URL: 'Enter the address as host, host:port or a full URL, e.g. 192.168.1.20:14002',
  INVALID_REMOTE_PORT: 'Invalid port',
  REMOTE_URL_MUST_NOT_HAVE_PATH: 'Enter only the scheme and host in the URL, without a path',
};
const linkError = error => (LINK_ERRORS[error.message] ? t(LINK_ERRORS[error.message]) : failure(error));

const STATE = { online: 'Online', offline: 'Offline', revoked: 'Revoked' };
const STATE_TONE = { online: 'success', offline: 'error', revoked: 'warning' };
const isLoopback = hostname => hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname);

// The code of this service, big, with a countdown. A new link in the list while it is open means the other service used the code. There is no way to cancel a
// code, so closing the dialog only stops watching; the code ends when it expires or is used.
function CodeDialog({ open, onClose, onLinked }) {
  const [made, setMade] = useState(null); // { code, expiresAt }
  const [left, setLeft] = useState(0);
  const [linked, setLinked] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const known = useRef(new Set()); // the ids of the links that existed before this code
  const run = useRef(0); // a newer code or a closed dialog makes the answers of older requests stale

  const create = async () => {
    run.current += 1;
    const mine = run.current;
    setError(''); setLinked(null); setCopied(false); setMade(null);
    try {
      // The list is read first: a link made with this code can then never be taken for an old one.
      const before = await readLinks();
      const created = await api('POST', `${LIST}/code`, {});
      if (mine !== run.current) return;
      known.current = new Set((before || []).map(link => link.id));
      const expiresAt = new Date(Date.now() + created.expires_in_seconds * 1000).toISOString();
      setMade({ code: created.code, expiresAt });
      setLeft(secondsLeft(expiresAt));
    } catch (failed) {
      if (mine === run.current) setError(failure(failed));
    }
  };

  useEffect(() => {
    if (open) void create();
    else run.current += 1;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- a new code each time the dialog opens

  useEffect(() => {
    if (!open || !made || linked) return undefined;
    let ticks = 0;
    const timer = setInterval(async () => {
      setLeft(secondsLeft(made.expiresAt));
      ticks += 1;
      if (ticks % POLL_EVERY) return;
      const mine = run.current;
      try {
        const links = await readLinks();
        const fresh = (links || []).find(link => !known.current.has(link.id));
        if (!fresh || mine !== run.current) return;
        known.current.add(fresh.id); // a slower read that is still on its way must not report it again
        setLinked(fresh);
        onLinked();
      } catch { /* the next read tries again */ }
    }, 1000);
    return () => clearInterval(timer);
  }, [open, made, linked]); // eslint-disable-line react-hooks/exhaustive-deps -- onLinked is only called

  // Address and code in one line, which the Join dialog of the other device takes whole (link-paste.mjs).
  const copy = async () => { setCopied(await copyText(linkLine(location.origin, made.code))); };
  const expired = Boolean(made) && !linked && left <= 0;
  const address = location.origin;

  return (
    <Dialog id="h5-link-code-dialog" open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="h5-link-code-title">
      <DialogTitle id="h5-link-code-title" >{t('Linking code')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        {error ? <Typography id="h5-link-code-error" role="alert" variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{error}</Typography> : null}
        {!made && !error ? <Typography variant="body2" color="text.secondary">{t('Loading…')}</Typography> : null}
        {linked ? (
          <Typography id="h5-link-code-done" role="status" variant="body1" sx={{ overflowWrap: 'anywhere' }}>{t('Linked:')} <span translate="no">{linked.name}</span></Typography>
        ) : null}
        {made && !linked ? (
          <>
            <Typography variant="body2" color="text.secondary">{t('On the other service, open Settings → Connection → Link a device (Settings → Linked services on older versions) and enter this address and code.')}</Typography>
            <Typography variant="body2" component="div" sx={{ overflowWrap: 'anywhere' }}>
              {t('Address of this service:')} <Box component="code" id="h5-link-address" translate="no" sx={{ userSelect: 'all' }}>{address}</Box>
            </Typography>
            {isLoopback(location.hostname) ? (
              <Typography id="h5-link-address-warning" role="alert" variant="body2" sx={{ color: 'warning.main' }}>{t('The other service will not be able to reach this address. Tell it an address it can reach, such as the network address of this computer.')}</Typography>
            ) : null}
            <Box id="h5-link-code" translate="no" aria-label={t('Linking code')} sx={{ typography: 'h3', fontWeight: 700, letterSpacing: 4, textAlign: 'center', fontVariantNumeric: 'tabular-nums', opacity: expired ? 0.4 : 1 }}>{codeGroups(made.code)}</Box>
            <Typography id="h5-link-countdown" role="timer" variant="body2" color={expired ? 'error' : 'text.secondary'} sx={{ textAlign: 'center' }}>
              {expired ? t('The code expired') : `${t('Valid for')} ${countdownText(left)}`}
            </Typography>
            <Button id="h5-link-copy" disabled={expired} onClick={() => void copy()}>{copied ? t('Copied') : t('Copy')}</Button>
          </>
        ) : null}
      </DialogContent>
      <DialogActions>
        {expired || error ? <Button id="h5-link-code-new" onClick={() => void create()}>{t('New code')}</Button> : null}
        <Button id="h5-link-code-close" onClick={onClose}>{linked ? t('Done') : t('Close')}</Button>
      </DialogActions>
    </Dialog>
  );
}

// "Link a device": one dialog. The address and the code shown on the other device (the port is under "More"); the warning is plain text above the buttons.
// Pasting what the Copy button of the other side's code dialog made ("<address> <code>", link-paste.mjs) into either field fills both. On success the same
// dialog says "Linked: <name>" and lists what to do next: sign in on it too (SignInHandover.jsx), show it in the task list, and the rules sync.
function JoinDialog({ state, ui, open, onClose, onJoined }) {
  const [form, setForm] = useState({ url: '', port: '', code: '' });
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null); // { link, peer } once linked
  const [feedback, say] = useFeedback();
  useEffect(() => { if (open) { setForm({ url: '', port: '', code: '' }); setMore(false); setError(''); setDone(null); say(''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- say is stable
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  const setCode = code => setForm(current => ({ ...current, code: digitsOnly(code, 6) }));
  const setPort = event => setForm(current => ({ ...current, port: digitsOnly(event.target.value, 5) }));
  // Text with both an address and a code fills both fields, wherever it is pasted.
  const paste = event => {
    const both = parseLinkPaste(event.clipboardData ? event.clipboardData.getData('text/plain') : '');
    if (!both.address || !both.code) return;
    event.preventDefault();
    setForm(current => ({ ...current, url: both.address, port: '', code: both.code }));
  };
  const ready = Boolean(form.url.trim()) && /^\d{6}$/.test(form.code);
  // The sign-in hand-over peer of the new link (matched by the instance id of its engine row), when this device can sign in on it.
  const findPeer = async link => {
    try {
      const [list, peers] = await Promise.all([api('GET', '/api/remote-servers'), api('GET', '/api/sign-in-handover/peers')]);
      const server = (Array.isArray(list) ? list : []).find(item => item.id === link.remote_server_id);
      const peer = server && server.instance_id && peers && Array.isArray(peers.peers) ? peers.peers.find(item => item.instance_id === server.instance_id) : null;
      return peer && peer.supported === true && peer.accepting !== false ? peer : null;
    } catch { return null; }
  };
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const link = await api('POST', `${LIST}/join`, { url: form.url.trim(), ...(form.port ? { port: form.port } : {}), code: form.code, confirm: true });
      setDone({ link, peer: null });
      onJoined(link);
      const peer = await findPeer(link);
      if (peer) setDone(current => (current && current.link === link ? { link, peer } : current));
    } catch (failed) {
      setError(linkError(failed));
      if (failed.message === 'INVALID_CODE') setForm(current => ({ ...current, code: '' })); // the same code cannot work: the server ends it after a few wrong tries
    } finally { setBusy(false); }
  };
  const link = done && done.link;
  const key = link ? linkEngineKey(link) : null;
  const hidden = state.hiddenDevices || { supported: false, keys: [] };
  const show = async visible => {
    try { await ui.actions.setDeviceVisible(key, visible); say(''); } catch (failed) { say(failure(failed), true); }
  };
  const openRules = () => { onClose(); ui.actions.openSettings('rule-sync'); };
  return (
    <Dialog id="h5-link-join-dialog" open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="h5-link-join-dialog-title">
      {link ? (
        <>
          <DialogTitle id="h5-link-join-dialog-title" sx={{ overflowWrap: 'anywhere' }}>{t('Linked:')} <span translate="no">{link.name}</span></DialogTitle>
          <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            <Typography variant="overline" component="h3" color="text.secondary">{t('Next')}</Typography>
            <Box id="h5-link-next" sx={{ display: 'flex', flexDirection: 'column' }}>
              {done.peer ? (
                <Box id="h5-link-next-sign-in" sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 48 }}>
                  <Typography variant="body1" sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>{t(`Sign in on ${link.name} too`)}</Typography>
                  <SignInOnButton peer={done.peer} name={link.name} short pagePath={location.pathname === '/h5' ? '/h5' : '/'} onDone={(message, failed) => say(message, failed)} />
                </Box>
              ) : null}
              {hidden.supported && key ? (
                <SwitchRow
                  id="h5-link-next-show" inputId="h5-link-next-show-input" label={t(`Show ${link.name} in the task list`)} checked={!hidden.keys.includes(key)}
                  onChange={on => void show(on)} sx={{ minHeight: 48 }}
                />
              ) : null}
              <ButtonBase id="h5-link-next-rules" onClick={openRules} sx={{ minHeight: 48, justifyContent: 'space-between', gap: 1, font: 'inherit', textAlign: 'left', width: '100%' }}>
                <Typography variant="body1" component="span">{t('Rules and skills sync')}</Typography>
                <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary' }}><Icon name="treeChevron" size={16} /></Box>
              </ButtonBase>
            </Box>
            <Feedback id="h5-link-next-feedback" feedback={feedback} />
          </DialogContent>
          <DialogActions><Button id="h5-link-join-done" onClick={onClose}>{t('Done')}</Button></DialogActions>
        </>
      ) : (
        <>
          <DialogTitle id="h5-link-join-dialog-title">{t('Link a device')}</DialogTitle>
          <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <Field
              id="h5-link-url" label="Address" value={form.url} onChange={set('url')} placeholder={t('e.g. 192.168.1.20:14002')} sx={{ mt: 1 }} disabled={busy}
              helperText={t('The address shown on the other device')} htmlInput={{ onPaste: paste, inputMode: 'url' }}
            />
            <Field id="h5-link-code-input" label="Code" value={form.code} autoComplete="one-time-code" onChange={event => setCode(event.target.value)} disabled={busy} htmlInput={{ inputMode: 'numeric', onPaste: paste }} />
            <Box>
              <ButtonBase
                id="h5-link-more" aria-expanded={more ? 'true' : 'false'} aria-controls="h5-link-more-body" onClick={() => setMore(value => !value)}
                sx={{ width: '100%', minHeight: 48, justifyContent: 'space-between', gap: 1, font: 'inherit', textAlign: 'left', borderBottom: 1, borderColor: 'divider' }}
              >
                <Typography variant="body1" component="span">{t('More')}</Typography>
                <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'text.secondary' }}>
                  <Typography variant="caption" component="span">{t('Port')}</Typography>
                  <ExpandMoreIcon aria-hidden="true" sx={{ transition: 'transform 150ms', transform: more ? 'rotate(180deg)' : 'none' }} />
                </Box>
              </ButtonBase>
              <Collapse in={more} id="h5-link-more-body">
                <Box sx={{ pt: 1.5 }}><Field id="h5-link-port" label="Port" value={form.port} onChange={setPort} placeholder={t('e.g. 14002')} disabled={busy} htmlInput={{ inputMode: 'numeric' }} /></Box>
              </Collapse>
            </Box>
            <Typography id="h5-link-warning" variant="body2" sx={{ color: 'warning.main' }}>{t('The two devices will be able to open each other’s tasks and terminals.')}</Typography>
            <Feedback id="h5-link-join-result" feedback={{ message: error, error: true }} />
          </DialogContent>
          <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
            <Button id="h5-link-join-cancel" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
            <Button id="h5-link-join-send" variant="contained" disabled={!ready || busy} onClick={() => void send()}>{t('Link services')}</Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}

// Ends a link, from the list below and from the device list. A link the other side already ended only has its row removed, so it says that instead.
export function UnlinkDialog({ link, onClose, onDone }) {
  const last = useRef(null);
  if (link) last.current = link; // the text stays while the dialog closes
  const shown = last.current;
  const revoked = Boolean(shown) && shown.state === 'revoked';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (link) setError(''); }, [link]);
  const unlink = async () => {
    setBusy(true);
    setError('');
    try { await api('DELETE', `${LIST}/${encodeURIComponent(link.id)}`); onDone(link); }
    catch (failed) { setError(linkError(failed)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog id="h5-link-unlink" open={Boolean(link)} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="h5-link-unlink-title">
      <DialogTitle id="h5-link-unlink-title" >{t(revoked ? 'Remove this link?' : 'Unlink this service?')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Typography id="h5-link-unlink-name" component="strong" variant="body2" translate="no" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{shown ? shown.name : ''}</Typography>
        <Typography variant="body2">{t(revoked ? 'The other service already ended this link.' : 'The two services will stop seeing each other.')}</Typography>
        <Typography variant="body2">{t('Tasks and files on both stay where they are.')}</Typography>
        <Feedback id="h5-link-unlink-result" feedback={{ message: error, error: true }} />
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button id="h5-link-unlink-cancel" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
        <Button id="h5-link-unlink-accept" color="error" disabled={busy} onClick={() => void unlink()}>{t(revoked ? 'Remove' : 'Unlink')}</Button>
      </DialogActions>
    </Dialog>
  );
}

function LinkRow({ link, onUnlink }) {
  const revoked = link.state === 'revoked';
  const direction = t(link.role === 'initiator' ? 'This service generated the code' : 'Joined using a code');
  return (
    <Box component="li" className="h5-link-row" data-link={link.id} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, py: 1.5, listStyle: 'none' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        {/* The engine name of the other service (the server keeps it current); a long one is cut, the full name is its title. */}
        <Typography component="strong" variant="subtitle1" className="h5-link-name" translate="no" title={link.name} sx={{ fontWeight: 500, minWidth: 0, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{link.name}</Typography>
        <Pill className="h5-link-status" tone={STATE_TONE[link.state] || 'default'} label={t(STATE[link.state] || 'Unknown')} sx={{ flexShrink: 0 }} />
      </Box>
      <Typography className="h5-link-direction" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{[direction, link.peer_url].filter(Boolean).join(' · ')}</Typography>
      {revoked ? <Typography className="h5-link-revoked" variant="body2" sx={{ color: 'warning.main' }}>{t('The other service ended this link.')}</Typography> : null}
      <Actions>
        <Button size="small" color="error" className="h5-link-unlink" onClick={onUnlink}>{t(revoked ? 'Remove' : 'Unlink')}</Button>
      </Actions>
    </Box>
  );
}

// `version` goes up after a change made here or in the device list above, which shows the same links; `opened` goes up each time the Connection group opens.
export function ServiceLinksSection({ state, ui, version, opened, onChanged }) {
  const [links, setLinks] = useState(null); // null: not read yet, or a server without linking; the part is then not drawn at all
  const [generating, setGenerating] = useState(false);
  const [joining, setJoining] = useState(false);
  const [unlinking, setUnlinking] = useState(null);
  const [feedback, say] = useFeedback();
  const load = async ({ keep = false } = {}) => {
    try { setLinks(await readLinks()); if (!keep) say(''); }
    catch (error) { say(failure(error), true); }
  };
  useEffect(() => { void load({ keep: true }); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps -- read when the sheet opens, to know whether to draw the part
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const changed = async key => { onChanged(); if (ui.actions.enginesChanged) await ui.actions.enginesChanged(key); };
  if (!links) return null;
  return (
    <Section id="link" title="Link a device" aside={<ScopeLabel />}>
      <LocalOnly id="h5-link-remote">
        <Hint>{t('Linked services see and operate each other’s tasks, terminals and sessions. Generate a code on one and join with it on the other.')}</Hint>
        <Box component="ul" id="h5-link-list" sx={{ display: 'flex', flexDirection: 'column', m: 0, p: 0, '& > li + li': { borderTop: 1, borderColor: 'divider' } }}>
          {links.map(link => <LinkRow key={link.id} link={link} onUnlink={() => setUnlinking(link)} />)}
        </Box>
        {links.length ? null : <Hint id="h5-link-empty">{t('No linked devices yet')}</Hint>}
        <Actions>
          <Button id="h5-link-join" onClick={() => setJoining(true)}>{t('Join another service')}</Button>
          <Button id="h5-link-generate" variant="contained" onClick={() => setGenerating(true)}>{t('Generate a linking code')}</Button>
        </Actions>
        <Feedback id="h5-link-feedback" feedback={feedback} />
        <CodeDialog open={generating} onClose={() => setGenerating(false)} onLinked={() => void changed(null)} />
        <JoinDialog state={state} ui={ui} open={joining} onClose={() => setJoining(false)} onJoined={link => void changed(linkEngineKey(link))} />
        <UnlinkDialog link={unlinking} onClose={() => setUnlinking(null)} onDone={link => { setUnlinking(null); void changed(linkEngineKey(link)); say('Unlinked'); }} />
      </LocalOnly>
    </Section>
  );
}
