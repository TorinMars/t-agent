import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import ListItemButton from '@mui/material/ListItemButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import mailHtml from '../../lib/mail-html.js';
import TextField from './TextField.jsx';
import { Pill, api, errorText, named, t, tfill, keep } from './common.jsx';
import { LayerSub, TopLayer } from './TopLayer.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs';
import { DENSE_FIELD, POINTER } from './dense-rows.mjs';
import { TOUCH, PRESS } from './theme.mjs';
import { READ_AFTER_MS, appendPage, dateGroup, fullTime, listQuery, markAllBody, neighbour, personText, senderOf, sizeText, timeLabel, withKept, withUnread, withoutMessage } from './mail-model.mjs';
import { appTarget, clearAppTarget, isApp } from './store.mjs';
import { useDocumentKey } from './document-key.mjs';

// The inbox page ("The inbox page" in docs/design/mail.md; the approved prototype pr-ggz4sqkpn3): the mail of every account the person added (Settings,
// Plugin market, Mail), merged, newest first under date headings, with a search box, a mailbox and folder choice, All / Unread and "Mark all as read", and
// the reading view. A dialog over the page, opened from the Mail plugin page ("Open inbox") or by the link /h5?mail=1 or /h5?mail=<message id>: full screen
// on a phone (a message opens in a second full-screen dialog over the list, so Back returns to the list), the list and the reading pane side by side on a
// computer. A message the person opens is marked read after about a second (the server still reads it with BODY.PEEK); "Mark as unread" takes it back.
// Archive moves the message to the archive folder, with Undo in its capsule. The body of a message is HTML from other people: it is shown only in a
// sandboxed iframe (no scripts, forms or same origin) with a content security policy, its remote images are blocked until "Show images", and its links open
// in a new tab. The accounts and their codes never reach this page; it holds messages only.
const PAGE = 30;
const FRAME_STYLE = { width: '100%', height: '100%', border: 0, display: 'block', background: '#fff', colorScheme: 'light' };
const GROUPS = { today: 'Today', yesterday: 'Yesterday', earlier: 'Earlier' };
// The bar in the colour of an account and its name, at the end of a row and of the reading header.
function AccountMark({ color, label, sx }) {
  const theme = useTheme();
  const look = theme.mail;
  return (
    <Box component="span" className="h5-mail-account-name" translate="no" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: '0 0 auto', fontSize: look.account, lineHeight: 1.2, color: 'text.disabled', minWidth: 0, ...sx }}>
      <Box component="span" className="h5-mail-chip" data-color={color} sx={{ flex: '0 0 auto', width: look.mark.width, height: look.mark.height, borderRadius: `${look.mark.radius}px`, bgcolor: look.accounts[color] || color || 'text.disabled' }} />
      <Box component="span" sx={{ maxWidth: 96, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</Box>
    </Box>
  );
}

// One message: the dot of an unread one in its gutter, the sender and time over the subject, the snippet and the mailbox. With a pointer two buttons
// (mark, archive) take the place of the time under the pointer; a phone has neither.
function Row({ message, selected, multi, onOpen, onToggle, onArchive }) {
  const theme = useTheme();
  const look = theme.mail;
  const unread = message.unread;
  const bold = unread ? 700 : 400;
  const line = { display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, height: look.line, [TOUCH]: { height: look.lineTouch } };
  const oneLine = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, lineHeight: `${look.line}px` };
  const toggleName = unread ? t('Mark as read') : t('Mark as unread');
  return (
    <Box
      className="h5-mail-item"
      sx={{
        position: 'relative', '&:hover .h5-mail-acts, &:has(:focus-visible) .h5-mail-acts': { opacity: 1, pointerEvents: 'auto' },
        'html:not([data-input="touch"]) &:hover .h5-mail-time, html:not([data-input="touch"]) &:hover .h5-mail-clip, html:not([data-input="touch"]) &:has(:focus-visible) .h5-mail-time, html:not([data-input="touch"]) &:has(:focus-visible) .h5-mail-clip': { visibility: 'hidden' },
      }}
    >
      <ListItemButton
        className="h5-mail-row" data-id={message.id} data-unread={unread ? 'true' : 'false'} selected={selected} onClick={() => onOpen(message.id)}
        sx={{ alignItems: 'center', p: 0, pr: 1, height: look.row, [TOUCH]: { height: look.rowTouch }, boxSizing: 'border-box', borderBottom: 1, borderColor: 'divider' }}
      >
        <Box sx={{ flex: `0 0 ${look.gutter}px`, display: 'flex', justifyContent: 'center', alignSelf: 'center', height: 2 * look.line, [TOUCH]: { height: 2 * look.lineTouch } }}>
          {unread ? <Box component="span" className="h5-mail-dot" sx={{ width: look.dot, height: look.dot, borderRadius: '50%', bgcolor: 'primary.main', mt: `${(look.line - look.dot) / 2}px`, [TOUCH]: { mt: `${(look.lineTouch - look.dot) / 2}px` } }} /> : null}
        </Box>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Box sx={line}>
            <Typography className="h5-mail-sender" variant="body2" translate="no" sx={{ ...oneLine, flex: '1 1 auto', fontWeight: bold, color: unread ? 'text.primary' : 'text.secondary' }}>{senderOf(message.from) || t('(unknown sender)')}</Typography>
            {message.hasAttachments ? <Box component="span" className="h5-mail-clip" sx={{ display: 'inline-flex', color: 'text.disabled' }}><Icon name="attachment" size={look.clip} /></Box> : null}
            <Typography className="h5-mail-time" variant="caption" sx={{ flex: '0 0 auto', color: unread ? 'primary.main' : 'text.disabled', fontWeight: unread ? 500 : 400 }}>{timeLabel(message.date)}</Typography>
          </Box>
          <Box sx={line}>
            <Typography className="h5-mail-subject" variant="body2" translate="no" sx={{ ...oneLine, flex: '0 1 auto', maxWidth: '68%', fontWeight: bold, color: unread ? 'text.primary' : 'text.secondary' }}>{message.subject || t('(no subject)')}</Typography>
            <Typography className="h5-mail-snippet" variant="body2" translate="no" sx={{ ...oneLine, flex: '1 1 0', fontSize: look.snippet, color: unread ? 'text.secondary' : 'text.disabled' }}>{message.snippet}</Typography>
            {multi && message.accountLabel ? <AccountMark color={message.accountColor} label={message.accountLabel} /> : null}
          </Box>
        </Box>
      </ListItemButton>
      <Box className="h5-mail-acts" sx={{ position: 'absolute', top: 0, right: 4, display: 'flex', opacity: 0, pointerEvents: 'none', bgcolor: look.hover.background, borderRadius: `${look.hover.button / 2}px`, [TOUCH]: { display: 'none' } }}>
        {[['h5-mail-row-toggle', toggleName, unread ? 'mailRead' : 'mailUnread', onToggle], ['h5-mail-row-archive', t('Archive'), 'archived', onArchive]].map(([name, label, icon, run]) => (
          <IconButton key={name} className={name} size="small" onClick={() => run(message)} {...named(label)} sx={{ width: look.hover.button, height: look.hover.button, p: 0 }}><Icon name={icon} size={look.hover.icon} /></IconButton>
        ))}
      </Box>
    </Box>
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

// The reading view: a compact header (subject, sender and time, recipients, the actions and attachments), a slim line about remote images, and the body.
// `message` is the answer of GET /api/mail/messages/:id.
function Reading({ summary, detail, images, onImages, onToggleRead, onArchive, busy, onBack, multi, wide }) {
  const theme = useTheme();
  const look = theme.mail;
  const message = detail.message;
  const view = message || summary;
  if (!view) return null;
  const unread = message ? message.unread : summary.unread;
  const attachments = message ? (message.attachments || []).filter(item => !item.inline) : [];
  const from = view.from || {};
  const date = view.date ? (dateGroup(view.date) === 'today' ? `${t('Today')} ${timeLabel(view.date)}` : fullTime(view.date)) : '';
  const dim = { fontSize: 12, lineHeight: '18px', color: 'text.disabled', overflowWrap: 'anywhere' };
  const action = { minWidth: 0, height: 28, [TOUCH]: { height: 44 } };
  return (
    <Box className="h5-mail-reading" data-id={view.id} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box sx={{ px: 2, py: 1, borderBottom: 1, borderColor: 'divider', flex: '0 0 auto', maxHeight: '45%', overflowY: 'auto' }}>
        <Typography className="h5-mail-title" variant="subtitle1" component="h3" translate="no" sx={{ fontWeight: 500, lineHeight: '24px', overflowWrap: 'anywhere' }}>{view.subject || t('(no subject)')}</Typography>
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }}>
          <Typography className="h5-mail-from" variant="body2" translate="no" sx={{ minWidth: 0, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={keep(personText(from))}>
            <Box component="span" sx={{ fontWeight: 500 }}>{senderOf(from) || t('(unknown sender)')}</Box>
            {from.name && from.address && from.name !== from.address ? <Box component="span" sx={{ color: 'text.disabled' }}>{` <${from.address}>`}</Box> : null}
          </Typography>
          <Typography className="h5-mail-date" variant="caption" color="text.disabled" sx={{ flex: '0 0 auto' }}>{date}</Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          {message && message.to && message.to.length ? <Typography className="h5-mail-to" component="div" translate="no" sx={{ ...dim, minWidth: 0 }}>{`${t('To')}: ${message.to.map(personText).join(', ')}`}</Typography> : null}
          {multi && view.accountLabel ? <AccountMark color={view.accountColor} label={view.accountLabel} /> : null}
        </Box>
        {message && message.cc && message.cc.length ? <Typography className="h5-mail-cc" component="div" translate="no" sx={dim}>{`${t('Cc')}: ${message.cc.map(personText).join(', ')}`}</Typography> : null}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, mt: 0.5, ml: -1 }}>
          <Button className="h5-mail-toggle-read" size="small" sx={action} disabled={busy || !message} startIcon={<Icon name={unread ? 'mailRead' : 'mailUnread'} size={18} />} onClick={onToggleRead}>{unread ? t('Mark as read') : t('Mark as unread')}</Button>
          <Button className="h5-mail-archive" size="small" sx={action} disabled={busy || !message} startIcon={<Icon name="archived" size={18} />} onClick={onArchive}>{t('Archive')}</Button>
          {attachments.length ? (
            <Box className="h5-mail-attachments" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, ml: 1 }}>
              {attachments.map(item => (
                <Pill
                  key={item.index} component="a" className="h5-mail-attachment" href={`/api/mail/messages/${encodeURIComponent(view.id)}/attachments/${item.index}`} download={item.filename}
                  label={<><Icon name="attachment" size={14} /><span translate="no" style={{ marginLeft: 4, overflowWrap: 'anywhere' }}>{`${item.filename} (${sizeText(item.size)})`}</span></>}
                  sx={{ textDecoration: 'none', height: 'auto', minHeight: 24, py: 0.25, whiteSpace: 'normal', [TOUCH]: { minHeight: 44 }, ...PRESS }}
                />
              ))}
            </Box>
          ) : null}
        </Box>
        {message && message.truncated ? <Typography variant="body2" color="text.secondary">{t('The message is large: only its first part is shown.')}</Typography> : null}
      </Box>
      {message && message.remoteImages > 0 && !images ? (
        <Box className="h5-mail-images-note" sx={{ display: 'flex', alignItems: 'center', gap: 1, height: look.note, pl: 2, pr: 1, flex: '0 0 auto', borderBottom: 1, borderColor: 'divider', color: 'text.disabled', [TOUCH]: { height: look.noteTouch } }}>
          <Icon name="image" size={14} />
          <Typography variant="caption" sx={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{wide ? t('Remote images are not loaded: loading them tells the sender you read this.') : t('Remote images are not loaded.')}</Typography>
          <Button className="h5-mail-images" size="small" sx={{ flex: '0 0 auto', ...action }} onClick={onImages}>{t('Show images')}</Button>
        </Box>
      ) : null}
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
  const [list, setList] = useState({ status: 'loading', messages: [], nextCursor: null, errors: [], error: '', more: false, unread: undefined });
  const [marking, setMarking] = useState(false);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState({ id: '', status: 'idle', message: null, error: '' });
  const [shown, setShown] = useState({}); // message id -> its images are allowed
  const [busy, setBusy] = useState(false);
  const scroller = useRef(null);
  const requests = useRef(0);
  const detailRequests = useRef(0);
  const listRef = useRef(list);
  listRef.current = list;
  const kept = useRef(new Map()); // rows read while the Unread filter is on
  const handled = useRef(''); // the opened message is not marked by itself (again)

  const theme = useTheme();
  const look = theme.mail;
  const accounts = status && status.accounts ? status.accounts : [];
  const multi = accounts.length > 1;

  const readList = useCallback(async ({ cursor = '', append = false } = {}) => {
    const mine = ++requests.current;
    if (!append) setList(current => ({ ...current, status: 'loading', error: '' }));
    else setList(current => ({ ...current, more: true }));
    try {
      const answer = await api('GET', `/api/mail/messages?${listQuery({ account, folder, unread: unreadOnly, search, cursor, limit: PAGE })}`);
      if (mine !== requests.current) return;
      setList(current => ({
        status: 'ready', messages: append ? appendPage(current.messages, answer.messages || []) : withKept(answer.messages || [], unreadOnly ? kept.current.values() : []),
        nextCursor: answer.nextCursor || null, errors: answer.errors || [], error: '', more: false, unread: append ? current.unread : answer.unread,
      }));
    } catch (error) {
      if (mine !== requests.current) return;
      setList(current => ({ ...current, status: append ? 'ready' : 'error', error: errorText(error), more: false, ...(append ? {} : { messages: [], nextCursor: null, unread: undefined }) }));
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
    if (!status.enabled || !accounts.length) { setList({ status: 'ready', messages: [], nextCursor: null, errors: [], error: '', more: false, unread: undefined }); return; }
    void readList();
  }, [open, status, readList]); // eslint-disable-line react-hooks/exhaustive-deps -- `accounts` follows `status`
  // The folders of the chosen account (the choice is only for one account: every account has its own).
  useEffect(() => { kept.current.clear(); }, [account, folder, search]);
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
    handled.current = '';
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
  const refresh = useCallback(() => { void readStatus(); void readList(); }, [readStatus, readList]);
  const pull = usePullToRefresh(scroller, open && touch, refresh);

  const submitSearch = event => { if (event) event.preventDefault(); setSearch(draft.trim()); };
  const closeReading = () => { detailRequests.current += 1; setSelected(''); setDetail({ id: '', status: 'idle', message: null, error: '' }); };
  // "All" and "Unread" read the list again, the chosen one too: the rows read meanwhile leave the Unread view.
  const chooseFilter = unread => { kept.current.clear(); if (unread === unreadOnly) void readList(); else setUnreadOnly(unread); };

  // The rows, the open message and the count follow a change of the read state. `delta`: what it does to the unread count of the list.
  const applyRead = (rows, read, delta) => {
    const ids = rows.map(row => row.id);
    for (const row of rows) {
      if (read && unreadOnly) kept.current.set(row.id, { ...row, unread: false });
      else kept.current.delete(row.id);
    }
    setList(current => ({ ...current, messages: withUnread(current.messages, ids, !read), unread: current.unread === undefined ? undefined : Math.max(0, current.unread + delta) }));
    setDetail(current => (current.message && ids.includes(current.message.id) ? { ...current, message: { ...current.message, unread: !read } } : current));
  };
  // Whether a message is one of those the count is about (the chosen mailbox and folder).
  const counted = message => (!account || message.account === account) && message.folder === (folder || 'INBOX');
  const setRead = async (message, read) => {
    if (message.id === selected) handled.current = message.id;
    try {
      const answer = await api('POST', `/api/mail/messages/${encodeURIComponent(message.id)}/mark`, { read });
      applyRead([message], !answer.unread, counted(message) ? (answer.unread ? 1 : -1) : 0);
    } catch (error) { ui.notify(errorText(error), 'error'); }
  };
  const toggleRow = message => void setRead(message, message.unread);
  const toggleRead = async () => {
    const message = detail.message;
    if (!message || busy) return;
    setBusy(true);
    try { await setRead(message, message.unread); } finally { setBusy(false); }
  };

  // An opened message is marked read once it has been on the screen for a moment; another one or closing cancels it.
  const setReadRef = useRef(setRead);
  setReadRef.current = setRead;
  const shownId = detail.message && detail.message.id === selected ? selected : '';
  useEffect(() => {
    if (!open || !shownId || handled.current === shownId || !detail.message.unread) return undefined;
    const message = detail.message;
    const timer = setTimeout(() => void setReadRef.current(message, true), READ_AFTER_MS);
    return () => clearTimeout(timer);
  }, [open, shownId]); // eslint-disable-line react-hooks/exhaustive-deps -- the message is the one shown

  const markAll = async () => {
    if (marking) return;
    setMarking(true);
    handled.current = selected;
    try {
      const answer = await api('POST', '/api/mail/messages/mark-all', markAllBody({ account, folder, search }));
      const ids = answer.ids || [];
      const wanted = new Set(ids);
      applyRead([...listRef.current.messages.filter(row => wanted.has(row.id)), ...ids.filter(id => !listRef.current.messages.some(row => row.id === id)).map(id => ({ id }))], true, -ids.length);
      if (answer.errors && answer.errors.length) ui.notify(answer.errors.map(item => `${keep(item.label)}: ${t(item.message)}`).join(' '), 'error');
      const undo = async () => {
        try {
          await api('POST', '/api/mail/messages/mark-many', { ids, read: false });
          kept.current.clear();
          setDetail(current => (current.message && wanted.has(current.message.id) ? { ...current, message: { ...current.message, unread: true } } : current));
          void readList();
        } catch (error) { ui.notify(`${t('Could not undo')}: ${errorText(error)}`, 'error'); }
      };
      if (ids.length) ui.notify(answer.capped ? tfill('The newest {1} were marked as read; more are unread', ids.length) : tfill('{1} marked as read', ids.length), 'info', { action: { label: 'Undo', run: () => { void undo(); } } });
    } catch (error) { ui.notify(errorText(error), 'error'); } finally { setMarking(false); }
  };

  const archive = async message => {
    if (!message || busy) return;
    setBusy(true);
    try {
      const done = await api('POST', `/api/mail/messages/${encodeURIComponent(message.id)}/archive`, {});
      const current = message.id === selected;
      const next = current && wide ? neighbour(listRef.current.messages, message.id) : null;
      kept.current.delete(message.id);
      setList(before => ({ ...before, messages: withoutMessage(before.messages, message.id), unread: before.unread !== undefined && message.unread && counted(message) ? Math.max(0, before.unread - 1) : before.unread }));
      if (current) { if (next) void openMessage(next); else closeReading(); }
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
    ? <Reading summary={summary || (detail.message ? detail.message : null)} detail={detail.id === selected ? detail : { status: 'loading', message: null, error: '' }} images={Boolean(shown[selected])} onImages={() => setShown(current => ({ ...current, [selected]: true }))} onToggleRead={() => void toggleRead()} onArchive={() => void archive(detail.message)} busy={busy} onBack={closeReading} multi={multi} wide={wide} />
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
      {list.messages.map((message, index) => {
        const group = dateGroup(message.date);
        const heading = index === 0 || dateGroup(list.messages[index - 1].date) !== group;
        return (
          <Fragment key={message.id}>
            {heading ? <Typography component="h3" className="h5-mail-group" sx={{ height: look.group, boxSizing: 'border-box', display: 'flex', alignItems: 'flex-end', pb: 0.5, pl: `${look.gutter}px`, pr: 1, m: 0, fontSize: look.groupText, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'text.disabled', borderBottom: 1, borderColor: 'divider' }}>{t(GROUPS[group])}</Typography> : null}
            <Row message={message} selected={message.id === selected} multi={multi} onOpen={id => void openMessage(id)} onToggle={toggleRow} onArchive={item => void archive(item)} />
          </Fragment>
        );
      })}
      {list.nextCursor ? <Box sx={{ p: 1.5, display: 'flex', justifyContent: 'center' }}><Button id="h5-mail-more" disabled={list.more} onClick={() => void readList({ cursor: list.nextCursor, append: true })}>{list.more ? t('Loading…') : t('Load more')}</Button></Box> : null}
    </Box>
  );

  const count = list.unread;
  const choice = { height: look.choice, [TOUCH]: { height: look.choiceTouch } };
  const searchHeight = { [TOUCH]: { '& .MuiOutlinedInput-root': { height: look.search } } };
  const choiceWidth = { '& select.MuiInputBase-input': { pl: 1, pr: 3 }, '& .MuiNativeSelect-icon': { right: 2 }, flex: `0 0 ${look.choiceWidth}px`, width: look.choiceWidth, [TOUCH]: { flexBasis: `${look.choiceWidthTouch}px`, width: look.choiceWidthTouch } };
  const filters = !off && !none ? (
    <Box className="h5-mail-filters" sx={{ px: 1, pt: 1, pb: 0.5, display: 'flex', flexDirection: 'column', gap: 0.5, borderBottom: 1, borderColor: 'divider', flex: '0 0 auto' }}>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Box component="form" onSubmit={submitSearch} role="search" sx={{ flex: '1 1 0', minWidth: 0 }}>
          <TextField
            id="h5-mail-search" size="small" sx={[DENSE_FIELD, searchHeight]} fullWidth autoComplete="off" type="search" placeholder={t('Search mail')} value={draft} onChange={event => setDraft(event.target.value)}
            inputProps={{ 'aria-label': t('Search mail'), enterKeyHint: 'search', autoCapitalize: 'off', spellCheck: false }}
            InputProps={{
              startAdornment: <InputAdornment position="start"><Icon name="search" size={20} /></InputAdornment>,
              endAdornment: draft ? <InputAdornment position="end"><IconButton className="h5-mail-search-clear" edge="end" size="small" onClick={() => { setDraft(''); setSearch(''); }} {...named(t('Clear search'))}><Icon name="close" size={18} /></IconButton></InputAdornment> : null,
            }}
          />
        </Box>
        {multi ? (
          <TextField id="h5-mail-account" select size="small" value={account} onChange={event => setAccount(event.target.value)} inputProps={{ 'aria-label': t('Mailbox') }} sx={[choiceWidth, DENSE_FIELD, searchHeight]}>
            <option value="">{t('All mailboxes')}</option>
            {accounts.map(item => <option key={item.id} value={item.id} translate="no">{item.label}</option>)}
          </TextField>
        ) : null}
      </Box>
      {account && folders.length ? (
        <TextField id="h5-mail-folder" select size="small" value={folder} onChange={event => setFolder(event.target.value)} inputProps={{ 'aria-label': t('Folder') }} sx={[DENSE_FIELD, searchHeight]}>
          <option value="">{t('Inbox')}</option>
          {folders.filter(item => item.kind !== 'inbox').map(item => <option key={item.path} value={item.path} translate="no">{item.name}</option>)}
        </TextField>
      ) : null}
      <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center', justifyContent: 'space-between' }}>
        <ToggleButtonGroup size="small" value={unreadOnly ? 'unread' : 'all'} aria-label={t('Show')}>
          {[['all', 'h5-mail-all', t('All')], ['unread', 'h5-mail-unread-only', count === undefined ? t('Unread') : tfill('Unread ({1})', count)]].map(([value, id, label]) => (
            <ToggleButton key={value} id={id} value={value} color="primary" onClick={() => chooseFilter(value === 'unread')} sx={{ ...choice, px: 1.5, py: 0, textTransform: 'none', fontSize: 13 }}>{label}</ToggleButton>
          ))}
        </ToggleButtonGroup>
        <Button id="h5-mail-mark-all" size="small" disabled={marking || !count} title={list.status === 'ready' && count === undefined && !list.errors.length ? t('The main engine needs an update') : undefined} onClick={() => void markAll()} sx={{ ...choice, px: 1, whiteSpace: 'nowrap', fontSize: 13 }}>{t('Mark all as read')}</Button>
      </Box>
    </Box>
  ) : null;

  const refreshButton = <IconButton id="h5-mail-refresh" className="h5-mail-refresh" disabled={list.status === 'loading'} onClick={refresh} {...named(t('Refresh'))}><Icon name="reload" size={22} /></IconButton>;
  const columns = (
        <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
          <Box className="h5-mail-left" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: wide ? '0 0 400px' : '1 1 auto', borderRight: wide ? 1 : 0, borderColor: 'divider' }}>
            {filters}
            {listBody}
          </Box>
          {wide ? (
            <Box className="h5-mail-right" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: '1 1 auto' }}>
              {reading || <Typography className="h5-mail-none" color="text.secondary" sx={{ px: 2, py: 3 }}>{none || off ? '' : count === undefined ? t('Select a message to read it.') : tfill('{1} unread. Select a message to read it.', count)}</Typography>}
            </Box>
          ) : null}
        </Box>
  );
  // The panel of a computer, a top layer on a phone ("The panel" and "The layers" in docs/design/page-navigation.md). A computer shows the list and the
  // message side by side; on a phone the message is a sub-page of the layer, so Escape and the back button go to the inbox first. What it showed stays
  // drawn while it slides out.
  const readerOpen = !wide && Boolean(reading);
  const lastReading = useRef(null);
  if (reading) lastReading.current = reading;
  const reader = wide ? null : (
    <LayerSub
      id="h5-mail-reader" className="h5-mail-reader" open={readerOpen} label={t('Message')}
      onEntered={() => { const back = document.querySelector('.h5-mail-reader-back'); if (back) back.focus({ preventScroll: true }); }}
      onExited={() => { lastReading.current = null; }}
    >
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <IconButton className="h5-mail-reader-back" onClick={closeReading} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Typography variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Message')}</Typography>
        </Toolbar>
      </AppBar>
      {reading || lastReading.current}
    </LayerSub>
  );
  return (
    <TopLayer
      id="h5-mail-page" surface="mail" open={open} wide={wide} onClose={() => ui.actions.closeMail()} title={t('Mail')} titleId="h5-mail-title" closeClass="h5-mail-close" extra={refreshButton}
      menuId="h5-mail-menu" rootProps={{ className: 'h5-mail-page' }} paperClassName="h5-sheet-panel" onStep={readerOpen ? closeReading : undefined} sub={reader}
    >
      {columns}
    </TopLayer>
  );
}
