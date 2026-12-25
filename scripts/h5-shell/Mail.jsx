import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import ListItemButton from '@mui/material/ListItemButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import mailHtml from '../../lib/mail-html.js';
import TextField from './TextField.jsx';
import { Pill, api, errorText, named, t, keep } from './common.jsx';
import { NavMenuButton } from './NavMenuButton.jsx';
import { TopLayer } from './TopLayer.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs';
import { DENSE_FIELD, DENSE_ROW, POINTER } from './dense-rows.mjs';
import { appendPage, fullTime, listQuery, neighbour, personText, senderOf, sizeText, timeLabel, withUnread, withoutMessage } from './mail-model.mjs';
import { appTarget, clearAppTarget, isApp } from './store.mjs';
import { useDocumentKey } from './document-key.mjs';

// The inbox page ("The inbox page" in docs/design/mail.md): the mail of every account the person added (Settings, Plugin market, Mail), merged, newest first,
// with a search box, an account and folder filter, and the reading view. A dialog over the page, opened from the Mail plugin page ("Open inbox") or by the
// link /h5?mail=1 or /h5?mail=<message id>: full screen on a phone (a message opens in a second full-screen dialog over the list, so Back returns to the
// list), the list and the reading pane side by side on a computer. Reading never marks a message read (the server reads with BODY.PEEK): "Mark as read" is
// a button. Archive moves the message to the archive folder, with Undo in its capsule. The body of a message is HTML from other people: it is shown only
// in a sandboxed iframe (no scripts, forms or same origin) with a content security policy, its remote images are blocked until "Show images", and its links open
// in a new tab. The accounts and their codes never reach this page; it holds messages only.
const PAGE = 30;
// With a pointer a message is two lines, 44px (dense-rows.mjs): the sender and the time, then the subject with the snippet and the mailbox at the right.
const DENSE_MAIL = { [POINTER]: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gridTemplateRows: `${DENSE_ROW.text} ${DENSE_ROW.text}`, columnGap: 1, alignContent: 'center' } };
const DENSE_MAIL_BODY = { display: 'contents', [POINTER]: { display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0, gridColumn: 1, gridRow: 2 } };
const ONE_LINE_TEXT = { lineHeight: DENSE_ROW.text };
const FRAME_STYLE = { width: '100%', height: '100%', border: 0, display: 'block', background: '#fff', colorScheme: 'light' };

// A dot in the colour of the account of a message: the chip of a row and of the reading header.
function Chip({ color, label, size = 10 }) {
  return <Box component="span" className="h5-mail-chip" title={keep(label)} data-color={color} sx={{ display: 'inline-block', flex: '0 0 auto', width: size, height: size, borderRadius: '50%', bgcolor: color || 'text.disabled' }} />;
}

function Row({ message, selected, multi, onOpen }) {
  const bold = message.unread ? 700 : 400;
  return (
    <ListItemButton
      className="h5-mail-row" data-id={message.id} data-unread={message.unread ? 'true' : 'false'} selected={selected} onClick={() => onOpen(message.id)}
      sx={{ alignItems: 'flex-start', gap: 1.5, px: 2, py: 1, minHeight: 72, borderBottom: 1, borderColor: 'divider', [POINTER]: { gap: 1, px: 1, py: '1.5px', minHeight: DENSE_ROW.twoLines } }}
    >
      <Box sx={{ pt: 0.75, [POINTER]: { pt: 0, height: 20, display: 'flex', alignItems: 'center' } }}><Chip color={message.accountColor} label={message.accountLabel || ''} /></Box>
      <Box sx={{ flex: '1 1 auto', minWidth: 0, ...DENSE_MAIL }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, [POINTER]: { gridColumn: '1 / -1' } }}>
          <Typography className="h5-mail-sender" variant="subtitle2" noWrap translate="no" sx={{ flex: '1 1 auto', fontWeight: bold, minWidth: 0, [POINTER]: ONE_LINE_TEXT }}>{senderOf(message.from) || t('(unknown sender)')}</Typography>
          {message.hasAttachments ? <Box component="span" className="h5-mail-clip" sx={{ display: 'inline-flex', color: 'text.secondary' }}><Icon name="attachment" size={16} /></Box> : null}
          <Typography className="h5-mail-time" variant="caption" color={message.unread ? 'text.primary' : 'text.secondary'} sx={{ flex: '0 0 auto', fontWeight: bold }}>{timeLabel(message.date)}</Typography>
        </Box>
        <Box sx={DENSE_MAIL_BODY}>
        <Typography className="h5-mail-subject" variant="body2" noWrap translate="no" sx={{ fontWeight: bold, [POINTER]: { ...ONE_LINE_TEXT, flex: '0 1 auto', minWidth: 0 } }}>{message.subject || t('(no subject)')}</Typography>
        <Typography className="h5-mail-snippet" variant="body2" color="text.secondary" translate="no" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', [POINTER]: { ...ONE_LINE_TEXT, display: 'block', flex: '1 1 0', minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' } }}>{message.snippet}</Typography>
        </Box>
        {multi && message.accountLabel ? <Typography className="h5-mail-account-name" variant="caption" color="text.secondary" noWrap translate="no" component="div" sx={{ [POINTER]: { ...ONE_LINE_TEXT, gridColumn: 2, gridRow: 2, maxWidth: 120 } }}>{message.accountLabel}</Typography> : null}
      </Box>
    </ListItemButton>
  );
}

// Pull down at the top of the list to read it again (a phone). The list is its own scroller; nothing happens below the top or with a mouse.
function usePullToRefresh(ref, enabled, onRefresh) {
  const [pull, setPull] = useState(0);
  const latest = useRef(onRefresh);
  latest.current = onRefresh;
  useEffect(() => {
    const node = ref.current;
    if (!enabled || !node) return undefined;
    let startY = null;
    let distance = 0;
    const onStart = event => { startY = node.scrollTop <= 0 && event.touches.length === 1 ? event.touches[0].clientY : null; distance = 0; };
    const onMove = event => {
      if (startY === null) return;
      distance = Math.max(0, Math.min(96, (event.touches[0].clientY - startY) * 0.5));
      setPull(distance);
    };
    const onEnd = () => {
      const fire = startY !== null && distance >= 56;
      startY = null;
      setPull(0);
      if (fire) latest.current();
    };
    node.addEventListener('touchstart', onStart, { passive: true });
    node.addEventListener('touchmove', onMove, { passive: true });
    node.addEventListener('touchend', onEnd);
    node.addEventListener('touchcancel', onEnd);
    return () => {
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onEnd);
    };
  }, [ref, enabled]);
  return pull;
}

// The body of one message in the sandboxed frame: an HTML message on its white sheet, a text one in the page's own colours and reading font.
function Body({ message, images }) {
  const theme = useTheme();
  const plain = !message.html;
  const look = useMemo(() => (plain ? { scheme: theme.palette.mode, background: theme.palette.background.default, color: theme.palette.text.primary, link: theme.palette.primary.main, font: theme.typography.fontFamily } : null), [plain, theme]);
  const doc = useMemo(() => mailHtml.frameDocument(message.html || mailHtml.textToHtml(message.text || ''), { images, look }), [message.html, message.text, images, look]);
  const frameKey = useDocumentKey(doc);
  return (
    <iframe
      key={frameKey} className="h5-mail-frame" title={t('Message')} sandbox={mailHtml.FRAME_SANDBOX} referrerPolicy="no-referrer" srcDoc={doc}
      data-images={images ? 'allowed' : 'blocked'} data-text={plain ? 'true' : undefined}
      style={plain ? { ...FRAME_STYLE, background: theme.palette.background.default, colorScheme: theme.palette.mode } : FRAME_STYLE}
    />
  );
}

// The reading view: the headers, the actions, the attachments and the body. `message` is the answer of GET /api/mail/messages/:id.
function Reading({ summary, detail, images, onImages, onToggleRead, onArchive, busy, onBack }) {
  const message = detail.message;
  const view = message || summary;
  if (!view) return null;
  const unread = message ? message.unread : summary.unread;
  const attachments = message ? message.attachments || [] : [];
  return (
    <Box className="h5-mail-reading" data-id={view.id} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box sx={{ px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column', gap: 0.5, flex: '0 0 auto', maxHeight: '45%', overflowY: 'auto' }}>
        <Typography className="h5-mail-title" variant="h6" component="h3" translate="no" sx={{ overflowWrap: 'anywhere' }}>{view.subject || t('(no subject)')}</Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          <Chip color={view.accountColor} label={view.accountLabel || ''} />
          <Typography className="h5-mail-from" variant="body2" translate="no" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{personText(view.from)}</Typography>
        </Box>
        {message && message.to && message.to.length ? <Typography className="h5-mail-to" variant="body2" color="text.secondary" translate="no" sx={{ overflowWrap: 'anywhere' }}>{`${t('To')}: ${message.to.map(personText).join(', ')}`}</Typography> : null}
        {message && message.cc && message.cc.length ? <Typography className="h5-mail-cc" variant="body2" color="text.secondary" translate="no" sx={{ overflowWrap: 'anywhere' }}>{`${t('Cc')}: ${message.cc.map(personText).join(', ')}`}</Typography> : null}
        <Typography className="h5-mail-date" variant="caption" color="text.secondary">{[fullTime(view.date), view.accountLabel].filter(Boolean).join(' · ')}</Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, pt: 0.5 }}>
          <Button className="h5-mail-toggle-read" size="small" disabled={busy || !message} startIcon={<Icon name={unread ? 'mailRead' : 'mailUnread'} size={18} />} onClick={onToggleRead}>{unread ? t('Mark as read') : t('Mark as unread')}</Button>
          <Button className="h5-mail-archive" size="small" disabled={busy || !message} startIcon={<Icon name="archived" size={18} />} onClick={onArchive}>{t('Archive')}</Button>
        </Box>
        {attachments.length ? (
          <Box className="h5-mail-attachments" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, pt: 0.5 }}>
            {attachments.filter(item => !item.inline).map(item => (
              <Pill
                key={item.index} component="a" className="h5-mail-attachment" href={`/api/mail/messages/${encodeURIComponent(view.id)}/attachments/${item.index}`} download={item.filename}
                label={<><Icon name="attachment" size={14} /><span translate="no" style={{ marginLeft: 4, overflowWrap: 'anywhere' }}>{`${item.filename} (${sizeText(item.size)})`}</span></>}
                sx={{ textDecoration: 'none', height: 'auto', minHeight: 28, py: 0.25, whiteSpace: 'normal' }}
              />
            ))}
          </Box>
        ) : null}
        {message && message.remoteImages > 0 && !images ? (
          <Box className="h5-mail-images-note" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
            <Typography variant="body2" color="text.secondary" sx={{ flex: '1 1 12rem' }}>{t('Pictures from other websites are not loaded: they tell the sender that you read this.')}</Typography>
            <Button className="h5-mail-images" size="small" startIcon={<Icon name="image" size={18} />} onClick={onImages}>{t('Show images')}</Button>
          </Box>
        ) : null}
        {message && message.truncated ? <Typography variant="body2" color="text.secondary">{t('The message is large: only its first part is shown.')}</Typography> : null}
      </Box>
      <Box sx={{ flex: '1 1 auto', minHeight: 240, position: 'relative', bgcolor: '#fff' }}>
        {detail.status === 'loading' ? <Box sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'background.paper' }}><CircularProgress size={28} aria-label={t('Loading…')} /></Box> : null}
        {detail.status === 'error' ? (
          <Box className="h5-mail-error" sx={{ p: 2, bgcolor: 'background.paper', height: '100%' }}>
            <Typography color="error" sx={{ overflowWrap: 'anywhere' }}>{detail.error}</Typography>
            {onBack ? <Button onClick={onBack} sx={{ mt: 1 }}>{t('Back')}</Button> : null}
          </Box>
        ) : null}
        {message ? <Body message={message} images={images} /> : null}
      </Box>
    </Box>
  );
}

export function MailPage({ state, ui }) {
  const open = isApp(state, 'mail');
  const mailTarget = appTarget(state, 'mail');
  const wide = Boolean(state.wide);
  const touch = state.input === 'touch';
  const [status, setStatus] = useState(null); // GET /api/mail/status: { enabled, accounts, where }
  const [account, setAccount] = useState('');
  const [folders, setFolders] = useState([]);
  const [folder, setFolder] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [list, setList] = useState({ status: 'loading', messages: [], nextCursor: null, errors: [], error: '', more: false });
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState({ id: '', status: 'idle', message: null, error: '' });
  const [shown, setShown] = useState({}); // message id -> its images are allowed
  const [busy, setBusy] = useState(false);
  const scroller = useRef(null);
  const requests = useRef(0);
  const detailRequests = useRef(0);
  const listRef = useRef(list);
  listRef.current = list;

  const accounts = status && status.accounts ? status.accounts : [];
  const multi = accounts.length > 1;

  const readList = useCallback(async ({ cursor = '', append = false } = {}) => {
    const mine = ++requests.current;
    if (!append) setList(current => ({ ...current, status: 'loading', error: '' }));
    else setList(current => ({ ...current, more: true }));
    try {
      const answer = await api('GET', `/api/mail/messages?${listQuery({ account, folder, unread: unreadOnly, search, cursor, limit: PAGE })}`);
      if (mine !== requests.current) return;
      setList(current => ({ status: 'ready', messages: append ? appendPage(current.messages, answer.messages || []) : answer.messages || [], nextCursor: answer.nextCursor || null, errors: answer.errors || [], error: '', more: false }));
    } catch (error) {
      if (mine !== requests.current) return;
      setList(current => ({ ...current, status: append ? 'ready' : 'error', error: errorText(error), more: false, ...(append ? {} : { messages: [], nextCursor: null }) }));
    }
  }, [account, folder, unreadOnly, search]);

  const readStatus = useCallback(async () => {
    try { setStatus(await api('GET', '/api/mail/status')); } catch (error) { setStatus({ enabled: true, accounts: [], failed: errorText(error) }); }
  }, []);

  // Opened: the accounts and the list are read again.
  useEffect(() => {
    if (!open) return;
    void readStatus();
  }, [open, readStatus]);
  useEffect(() => {
    if (!open || !status) return;
    if (!status.enabled || !accounts.length) { setList({ status: 'ready', messages: [], nextCursor: null, errors: [], error: '', more: false }); return; }
    void readList();
  }, [open, status, readList]); // eslint-disable-line react-hooks/exhaustive-deps -- `accounts` follows `status`
  // The folders of the chosen account (the choice is only for one account: every account has its own).
  useEffect(() => {
    setFolder('');
    setFolders([]);
    if (!open || !account) return;
    let current = true;
    api('GET', `/api/mail/folders?account=${encodeURIComponent(account)}`).then(answer => { if (current) setFolders(answer.folders || []); }, () => {});
    return () => { current = false; };
  }, [open, account]);
  // An account that was removed while the filter named it.
  useEffect(() => { if (account && status && !accounts.some(item => item.id === account)) setAccount(''); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  const openMessage = useCallback(async id => {
    setSelected(id);
    const mine = ++detailRequests.current;
    setDetail({ id, status: 'loading', message: null, error: '' });
    try {
      const message = await api('GET', `/api/mail/messages/${encodeURIComponent(id)}`);
      if (mine === detailRequests.current) setDetail({ id, status: 'ready', message, error: '' });
    } catch (error) {
      if (mine === detailRequests.current) setDetail({ id, status: 'error', message: null, error: errorText(error) });
    }
  }, []);
  // A link to a message (?mail=<id>).
  useEffect(() => {
    const target = mailTarget;
    if (!open || !target) return;
    clearAppTarget(ui, 'mail');
    if (target.id) void openMessage(target.id);
  }, [open, mailTarget]); // eslint-disable-line react-hooks/exhaustive-deps
  // The first message of the list on a computer, so the reading pane is not empty.
  useEffect(() => {
    if (open && wide && !selected && list.status === 'ready' && list.messages.length) void openMessage(list.messages[0].id);
  }, [open, wide, selected, list.status, list.messages, openMessage]);

  const refresh = useCallback(() => { void readStatus(); void readList(); }, [readStatus, readList]);
  const pull = usePullToRefresh(scroller, open && touch, refresh);

  const submitSearch = event => { if (event) event.preventDefault(); setSearch(draft.trim()); };
  const closeReading = () => { detailRequests.current += 1; setSelected(''); setDetail({ id: '', status: 'idle', message: null, error: '' }); };

  const toggleRead = async () => {
    const message = detail.message;
    if (!message || busy) return;
    setBusy(true);
    try {
      const answer = await api('POST', `/api/mail/messages/${encodeURIComponent(message.id)}/mark`, { read: message.unread });
      setDetail(current => (current.message && current.message.id === message.id ? { ...current, message: { ...current.message, unread: answer.unread } } : current));
      setList(current => ({ ...current, messages: withUnread(current.messages, message.id, answer.unread) }));
    } catch (error) { ui.notify(errorText(error), 'error'); } finally { setBusy(false); }
  };

  const archive = async () => {
    const message = detail.message;
    if (!message || busy) return;
    setBusy(true);
    try {
      const done = await api('POST', `/api/mail/messages/${encodeURIComponent(message.id)}/archive`, {});
      const next = wide ? neighbour(listRef.current.messages, message.id) : null;
      setList(current => ({ ...current, messages: withoutMessage(current.messages, message.id) }));
      if (next) void openMessage(next); else closeReading();
      const undo = done.id ? async () => {
        try {
          await api('POST', `/api/mail/messages/${encodeURIComponent(done.id)}/unarchive`, { folder: done.from || 'INBOX' });
          void readList();
        } catch (error) { ui.notify(`${t('Could not undo')}: ${errorText(error)}`, 'error'); }
      } : null;
      ui.notify(t('Archived'), 'info', undo ? { action: { label: 'Undo', run: () => { void undo(); } } } : {});
    } catch (error) { ui.notify(errorText(error), 'error'); } finally { setBusy(false); }
  };

  const summary = list.messages.find(item => item.id === selected) || null;
  const reading = selected && (summary || detail.message || detail.status !== 'idle')
    ? <Reading summary={summary || (detail.message ? detail.message : null)} detail={detail.id === selected ? detail : { status: 'loading', message: null, error: '' }} images={Boolean(shown[selected])} onImages={() => setShown(current => ({ ...current, [selected]: true }))} onToggleRead={() => void toggleRead()} onArchive={() => void archive()} busy={busy} onBack={closeReading} />
    : null;

  const off = status && !status.enabled;
  const none = status && status.enabled && !accounts.length;
  const listBody = (
    <Box ref={scroller} id="h5-mail-list" className="h5-mail-list" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehaviorY: 'contain' }}>
      {pull > 0 ? <Box className="h5-mail-pull" sx={{ height: pull, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'text.secondary', fontSize: 13 }}>{pull >= 56 ? t('Release to refresh') : t('Pull to refresh')}</Box> : null}
      {off ? (
        <Box className="h5-mail-empty" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 1.5, alignItems: 'flex-start' }}>
          <Typography>{t('Mail is turned off.')}</Typography>
          <Button variant="contained" onClick={() => { ui.actions.closeMail(); ui.actions.openSettings('mail-accounts'); }}>{t('Open Mail settings')}</Button>
        </Box>
      ) : null}
      {none ? (
        <Box className="h5-mail-empty" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 1.5, alignItems: 'flex-start' }}>
          <Typography>{t('No mailbox is added yet. Add QQ Mail, 163, Gmail or another mailbox with its authorization code.')}</Typography>
          <Button id="h5-mail-add" variant="contained" onClick={() => { ui.actions.closeMail(); ui.actions.openSettings('mail-accounts'); }}>{t('Add a mailbox')}</Button>
        </Box>
      ) : null}
      {!off && !none && list.status === 'loading' ? <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}><CircularProgress size={28} aria-label={t('Loading…')} /></Box> : null}
      {!off && !none && list.status === 'error' ? <Box className="h5-mail-error" sx={{ p: 2 }}><Typography color="error" sx={{ overflowWrap: 'anywhere' }}>{list.error}</Typography><Button onClick={refresh} sx={{ mt: 1 }}>{t('Try again')}</Button></Box> : null}
      {!off && !none && list.status === 'ready' && list.errors.length ? (
        <Box className="h5-mail-account-errors" sx={{ px: 2, py: 1, borderBottom: 1, borderColor: 'divider' }}>
          {list.errors.map(item => <Typography key={item.account || item.label} variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{`${keep(item.label)}: ${t(item.message)}`}</Typography>)}
        </Box>
      ) : null}
      {!off && !none && list.status === 'ready' && !list.messages.length && !list.errors.length ? <Typography className="h5-mail-empty" color="text.secondary" sx={{ p: 3 }}>{search || unreadOnly ? t('No messages match.') : t('No messages.')}</Typography> : null}
      {list.messages.map(message => <Row key={message.id} message={message} selected={message.id === selected} multi={multi} onOpen={id => void openMessage(id)} />)}
      {list.nextCursor ? <Box sx={{ p: 1.5, display: 'flex', justifyContent: 'center' }}><Button id="h5-mail-more" disabled={list.more} onClick={() => void readList({ cursor: list.nextCursor, append: true })}>{list.more ? t('Loading…') : t('Load more')}</Button></Box> : null}
    </Box>
  );

  const filters = !off && !none ? (
    <Box className="h5-mail-filters" sx={{ px: 2, py: 1, display: 'flex', flexDirection: 'column', gap: 1, borderBottom: 1, borderColor: 'divider', flex: '0 0 auto', [POINTER]: { px: 1, py: 0.5, gap: 0.5 } }}>
      <Box component="form" onSubmit={submitSearch} role="search">
        <TextField
          id="h5-mail-search" size="small" sx={DENSE_FIELD} fullWidth autoComplete="off" type="search" placeholder={t('Search mail')} value={draft} onChange={event => setDraft(event.target.value)}
          inputProps={{ 'aria-label': t('Search mail'), enterKeyHint: 'search', autoCapitalize: 'off', spellCheck: false }}
          InputProps={{
            startAdornment: <InputAdornment position="start"><Icon name="search" size={20} /></InputAdornment>,
            endAdornment: draft ? <InputAdornment position="end"><IconButton className="h5-mail-search-clear" edge="end" size="small" onClick={() => { setDraft(''); setSearch(''); }} {...named(t('Clear search'))}><Icon name="close" size={18} /></IconButton></InputAdornment> : null,
          }}
        />
      </Box>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        {multi ? (
          <TextField id="h5-mail-account" select size="small" value={account} onChange={event => setAccount(event.target.value)} inputProps={{ 'aria-label': t('Mailbox') }} sx={{ flex: '1 1 8rem', minWidth: 0, ...DENSE_FIELD }}>
            <option value="">{t('All mailboxes')}</option>
            {accounts.map(item => <option key={item.id} value={item.id} translate="no">{item.label}</option>)}
          </TextField>
        ) : null}
        {account && folders.length ? (
          <TextField id="h5-mail-folder" select size="small" value={folder} onChange={event => setFolder(event.target.value)} inputProps={{ 'aria-label': t('Folder') }} sx={{ flex: '1 1 8rem', minWidth: 0, ...DENSE_FIELD }}>
            <option value="">{t('Inbox')}</option>
            {folders.filter(item => item.kind !== 'inbox').map(item => <option key={item.path} value={item.path} translate="no">{item.name}</option>)}
          </TextField>
        ) : null}
        <Pill id="h5-mail-unread-only" className="h5-mail-unread-only" aria-pressed={unreadOnly} label={t('Unread')} tone={unreadOnly ? 'primary' : 'default'} filled={unreadOnly} onClick={() => setUnreadOnly(value => !value)} />
      </Box>
    </Box>
  ) : null;

  const refreshButton = <IconButton id="h5-mail-refresh" className="h5-mail-refresh" disabled={list.status === 'loading'} onClick={refresh} {...named(t('Refresh'))}><Icon name="reload" size={22} /></IconButton>;
  const bar = (
    <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
        <NavMenuButton ui={ui} id="h5-mail-menu" />
        <Typography id="h5-mail-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Mail')}</Typography>
        {refreshButton}
        <IconButton className="h5-mail-close" onClick={() => ui.actions.closeMail()} {...named(t('Close'))}><Icon name="close" size={22} /></IconButton>
      </Toolbar>
    </AppBar>
  );

  const columns = (
        <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
          <Box className="h5-mail-left" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: wide ? '0 0 400px' : '1 1 auto', borderRight: wide ? 1 : 0, borderColor: 'divider' }}>
            {filters}
            {listBody}
          </Box>
          {wide ? (
            <Box className="h5-mail-right" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: '1 1 auto' }}>
              {reading || <Typography className="h5-mail-none" color="text.secondary" sx={{ p: 3 }}>{none || off ? '' : t('Select a message to read it.')}</Typography>}
            </Box>
          ) : null}
        </Box>
  );
  // A computer: the panel every app has (TopLayer.jsx, "The panel" in docs/design/page-navigation.md), the list and the message side by side. A phone: a full-screen dialog.
  if (wide) {
    return (
      <TopLayer
        id="h5-mail-page" surface="mail" open={open} wide onClose={() => ui.actions.closeMail()} title={t('Mail')} titleId="h5-mail-title" closeClass="h5-mail-close" extra={refreshButton}
        rootProps={{ className: 'h5-mail-page' }} paperClassName="h5-sheet-panel"
      >
        {columns}
      </TopLayer>
    );
  }
  return (
    <>
      <Dialog
        open={open} onClose={() => ui.actions.closeMail()} id="h5-mail-page" className="h5-mail-page" aria-labelledby="h5-mail-title" transitionDuration={0}
        fullScreen fullWidth maxWidth={false}
        slotProps={{ paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none' } } }} data-nav-page=""
      >
        {bar}
        {columns}
      </Dialog>
      {!wide ? (
        <Dialog open={open && Boolean(reading)} onClose={closeReading} fullScreen transitionDuration={0} className="h5-mail-reader" aria-label={t('Message')} slotProps={{ paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none' } } }}>
          <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
            <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
              <IconButton className="h5-mail-reader-back" onClick={closeReading} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
              <Typography variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Message')}</Typography>
            </Toolbar>
          </AppBar>
          {reading}
        </Dialog>
      ) : null}
    </>
  );
}
