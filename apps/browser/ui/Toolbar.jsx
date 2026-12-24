import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { addressText, lockState, LOCK_LABELS, zoomLabel, canBookmark, moveHighlight, suggestionLabel, inlineCompletion } from './model.mjs';

const NAV = { width: 32, height: 32, color: 'text.primary', '&.Mui-disabled': { color: 'text.disabled' } };

// The lock of the address field. A tab the person took past a certificate warning (a field of the tab model, when there is one) is not secure.
// A click opens the settings of the site, when the app has that page.
function Lock({ api, tab }) {
  const url = tab && tab.url;
  if (!url || url === 'about:blank') return null;
  const state = tab.certificateError ? 'insecure' : lockState(url);
  const label = LOCK_LABELS[state];
  const icon = state === 'insecure' ? 'warning' : state === 'secure' ? 'lock' : 'infoCircle';
  return (
    <ButtonBase type="button" className={`lock ${state}`} data-lock={state} aria-label={label} title={label} onClick={() => { if (api.chrome.siteSettings) api.chrome.siteSettings().catch(() => {}); }}
      sx={{ display: 'flex', alignItems: 'center', flex: 'none', ml: 0.5, height: 24, px: 0.5, gap: 0.5, borderRadius: '12px', color: state === 'insecure' ? 'warning.main' : 'text.secondary', '&:hover': { bgcolor: 'action.hover' } }}>
      <Icon name={icon} size={16} />
      {tab.certificateError && <Box component="span" sx={{ fontSize: 12 }}>{LOCK_LABELS.insecure}</Box>}
    </ButtonBase>
  );
}

// Back or Forward: a click goes one step; a long press or a right click shows the tab's history as a native menu.
function HistoryButton({ api, id, direction, label, icon, disabled }) {
  const timer = useRef(null);
  const held = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  const menu = () => { api.chrome.historyMenu(id, direction).catch(() => {}); };
  return (
    <IconButton id={direction} aria-label={label} title={label} disabled={disabled} sx={NAV}
      onPointerDown={event => { held.current = false; if (event.button === 0) timer.current = setTimeout(() => { held.current = true; menu(); }, 500); }}
      onPointerUp={stop} onPointerLeave={stop}
      onContextMenu={event => { event.preventDefault(); stop(); menu(); }}
      onClick={() => { stop(); if (!held.current) (direction === 'back' ? api.tabs.back : api.tabs.forward)(id); held.current = false; }}>
      <Icon name={icon} size={20} />
    </IconButton>
  );
}

// Appears once something was downloaded in this run: a ring while one runs, a dot when one finished that was not looked at.
function DownloadButton({ api }) {
  const [status, setStatus] = useState(null);
  const load = useCallback(() => api.chrome.downloads().then(setStatus).catch(() => setStatus(null)), [api]);
  useEffect(() => { load(); return api.data.on('downloads', load); }, [api, load]);
  if (!status || !status.visible) return null;
  return (
    <IconButton id="downloadButton" data-active={status.active} data-unseen={status.unseen ? '1' : '0'} aria-label="Downloads" title="Downloads" sx={{ ...NAV, position: 'relative' }} onClick={() => api.chrome.downloadsMenu().catch(() => {})}>
      <Icon name="download" size={20} />
      {status.active > 0 && <CircularProgress size={28} thickness={3} variant={status.percent === null ? 'indeterminate' : 'determinate'} value={status.percent || 0} sx={{ position: 'absolute', top: 2, left: 2 }} />}
      {status.unseen && status.active === 0 && <Box component="span" className="downloadDot" sx={{ position: 'absolute', top: 5, right: 5, width: 8, height: 8, borderRadius: '50%', bgcolor: 'primary.main' }} />}
    </IconButton>
  );
}

// The find bar: the real one of item 1.3's find. It sits in the toolbar because the tab views cover everything below the UI strip.
function FindBar({ api, open, onClose, seed }) {
  const [text, setText] = useState('');
  const [count, setCount] = useState('');
  const input = useRef(null);
  useEffect(() => api.page.on('found', ({ matches, active }) => setCount(`${matches ? active : 0}/${matches}`)), [api]);
  useEffect(() => {
    if (!open) return;
    if (seed.text && !text) setText(seed.text);
    if (input.current) { input.current.focus(); input.current.select(); }
  }, [open, seed]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { setCount(''); api.page.stopFind(); onClose(); };
  const step = forward => { if (text) api.page.find(text, { forward, findNext: true }); };
  return (
    <Box id="find" className={open ? 'open' : ''} role="search" hidden={!open} sx={{ display: open ? 'flex' : 'none', alignItems: 'center', gap: 0.5, flex: 'none' }}>
      <Paper variant="outlined" sx={{ display: 'flex', alignItems: 'center', height: 32, px: 1.5, borderRadius: '16px', bgcolor: 'background.default' }}>
        <InputBase
          id="findText"
          inputRef={input}
          value={text}
          placeholder="Find in page"
          inputProps={{ 'aria-label': 'Find in page', spellCheck: false, autoComplete: 'off' }}
          onChange={event => { setText(event.target.value); if (event.target.value) api.page.find(event.target.value); else { setCount(''); api.page.find(''); } }}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); close(); }
            else if (event.key === 'Enter') { event.preventDefault(); if (text) api.page.find(text, { forward: !event.shiftKey, findNext: true }); }
          }}
          sx={{ width: 144, fontSize: 13 }}
        />
        <Box id="findCount" aria-live="polite" sx={{ minWidth: 40, textAlign: 'right', color: 'text.secondary', fontSize: 12 }}>{text ? count : ''}</Box>
      </Paper>
      <IconButton id="findPrev" size="small" aria-label="Previous match" title="Previous match" onClick={() => step(false)} sx={NAV}><Icon name="keyArrowUp" size={18} /></IconButton>
      <IconButton id="findNext" size="small" aria-label="Next match" title="Next match" onClick={() => step(true)} sx={NAV}><Icon name="down" size={18} /></IconButton>
      <IconButton id="findClose" size="small" aria-label="Close find" title="Close find" onClick={close} sx={NAV}><Icon name="close" size={18} /></IconButton>
    </Box>
  );
}

// The browser actions of the enabled extensions (item E.1): one button each, asked again whenever the main process says one changed.
function ExtensionButtons({ api }) {
  const [actions, setActions] = useState([]);
  const load = useCallback(() => api.extensions.actions().then(setActions).catch(() => setActions([])), [api]);
  useEffect(() => { load(); return api.extensions.on('actions', load); }, [api, load]);
  return (
    <Box id="actions" sx={{ display: 'flex', gap: 0.25, flex: 'none' }}>
      {actions.map(action => (
        <IconButton
          key={action.id}
          className="action"
          data-extension-id={action.id}
          aria-label={action.title}
          title={action.title}
          onClick={event => { const box = event.currentTarget.getBoundingClientRect(); api.extensions.actionClick(action.id, { x: box.x, y: box.y, width: box.width, height: box.height }); }}
          sx={{ ...NAV, position: 'relative' }}
        >
          {action.icon
            ? <Box component="img" src={action.icon} alt="" sx={{ width: 20, height: 20 }} />
            : <Box component="span" sx={{ fontSize: 13, fontWeight: 500 }}>{(action.title || '?').slice(0, 1).toUpperCase()}</Box>}
          {action.badge ? <Box component="span" className="badge" sx={{ position: 'absolute', right: 0, bottom: 0, minWidth: 12, px: '2px', borderRadius: '6px', bgcolor: action.badgeColor || 'action.selected', color: '#fff', fontSize: 9, lineHeight: '12px', textAlign: 'center' }}>{action.badge}</Box> : null}
        </IconButton>
      ))}
    </Box>
  );
}

// On an extension's page of the Chrome Web Store: the browser's own button to add it. The main process reads the tab's address itself and says
// what the button shows; nothing of the store's page can press it.
const STORE_LABELS = { add: 'Add to browser', adding: 'Adding', added: 'Added', off: 'Turn on extensions to add' };
function StoreButton({ api, tab }) {
  const [page, setPage] = useState(null);
  // Asked again when the tab, its address or its loading state changes: the main process sees the address only once the page has it.
  const id = tab ? tab.id : null;
  const url = tab ? tab.url : '';
  const loading = Boolean(tab && tab.loading);
  const load = useCallback(() => api.extensions.storePage().then(setPage).catch(() => setPage(null)), [api, id, url, loading]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); return api.extensions.on('changed', load); }, [api, load]);
  if (!page) return null;
  return (
    <Button id="storeInstall" size="small" data-state={page.state} disabled={page.state === 'adding' || page.state === 'added'}
      onClick={() => api.extensions.storeInstall().catch(() => {})} sx={{ flex: 'none', height: 32, whiteSpace: 'nowrap' }}>
      {STORE_LABELS[page.state]}
    </Button>
  );
}

// The star of the address field: filled when the page is bookmarked; pressing it adds the page to the bookmarks bar, or removes its bookmark.
function BookmarkStar({ api, tab }) {
  const url = tab ? tab.url : '';
  const allowed = canBookmark(url);
  const [marked, setMarked] = useState(false);
  const load = useCallback(() => { if (allowed) api.bookmarks.state(url).then(result => setMarked(Boolean(result && result.bookmarked))).catch(() => setMarked(false)); else setMarked(false); }, [api, url, allowed]);
  useEffect(() => { load(); return api.data.on('bookmarks', load); }, [api, load]);
  const label = marked ? 'Remove bookmark' : 'Bookmark this page';
  return (
    <IconButton id="bookmark" className={marked ? 'marked' : ''} size="small" disabled={!allowed} aria-label={label} aria-pressed={marked} title={label}
      onClick={() => api.bookmarks.toggle(url, tab.title).then(result => setMarked(Boolean(result && result.bookmarked)))}
      sx={{ width: 28, height: 28, mr: 0.5, flex: 'none', color: marked ? 'primary.main' : 'inherit' }}>
      <Icon name={marked ? 'starFilled' : 'star'} size={16} />
    </IconButton>
  );
}

// A new version of the browser waits (main/update-host.js): the button that opens its dialog, and after the restart one short notice.
function UpdateButton({ api }) {
  const [update, setUpdate] = useState({ waiting: null, notice: null });
  useEffect(() => {
    if (!api.chrome.update) return undefined;
    api.chrome.update().then(setUpdate).catch(() => {});
    return api.page.on('update', setUpdate);
  }, [api]);
  const { waiting, notice } = update;
  return (
    <>
      {notice && notice.ok && <Box id="updateNotice" role="status" data-ok="true" sx={{ flex: 'none', fontSize: 12, color: 'success.main', whiteSpace: 'nowrap', px: 1 }}>{`Updated to ${notice.version}`}</Box>}
      {notice && !notice.ok && (
        <Button id="updateNotice" data-ok="false" size="small" color="error" title={notice.reason || undefined} onClick={() => api.chrome.updateOpen('notice')} sx={{ flex: 'none', height: 32, whiteSpace: 'nowrap' }}>The update could not be installed</Button>
      )}
      {waiting !== null && <IconButton id="updateButton" aria-label="Restart to update" title="Restart to update" onClick={() => api.chrome.updateOpen('dialog')} sx={{ ...NAV, color: 'primary.main' }}><Icon name="sync" size={20} /></IconButton>}
    </>
  );
}

// The suggestions under the address field: bookmarks and history, then the search engine's (when its setting is on). The page in front is hidden
// while the list is open (the main process does it through setOverlay), because a web view cannot be drawn over; the list is drawn by this page on
// the dark window beneath.
const ROW_ICONS = { bookmark: 'star', history: 'clockCircle', search: 'search' };
function Suggestions({ items, highlight, onPick }) {
  if (!items.length) return null;
  return (
    <Paper id="suggestions" role="listbox" elevation={8} onMouseDown={event => event.preventDefault()} sx={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20, py: 1, borderRadius: '0 0 8px 8px' }}>
      {items.map((item, index) => (
        <Box key={`${item.kind}-${item.url}`} role="option" aria-selected={index === highlight} className={`suggestion ${item.kind}${index === highlight ? ' highlight' : ''}`} onClick={() => onPick(item)}
          sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, height: 40, cursor: 'pointer', bgcolor: index === highlight ? 'action.selected' : 'transparent', '&:hover': { bgcolor: 'action.hover' } }}>
          <Box sx={{ display: 'flex', color: 'text.secondary', flex: 'none' }}><Icon name={ROW_ICONS[item.kind] || 'search'} size={16} /></Box>
          <Box className="suggestionTitle" translate="no" sx={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 'none', maxWidth: item.kind === 'search' ? '100%' : '45%' }}>{suggestionLabel(item)}</Box>
          {item.kind !== 'search' && <Box className="suggestionUrl" translate="no" sx={{ fontSize: 12, color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{item.url}</Box>}
        </Box>
      ))}
    </Paper>
  );
}

export function Toolbar({ api, state, tab, zoom, zoomShown, height, panelOpen = false, onPanel = null }) {
  const id = state.activeId;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [local, setLocal] = useState([]);
  const [engine, setEngine] = useState([]);
  const [highlight, setHighlight] = useState(-1);
  const [composing, setComposing] = useState(false); // an input method is composing (Chinese): nothing is completed or sent
  const [extending, setExtending] = useState(false); // the last change typed more at the end: only then the text is completed
  const asked = useRef(0);
  const covering = useRef(false);
  const field = useRef(null);

  // Suggestions follow what is typed: the local ones a moment after the last key, the search engine's a little later. They are asked only while the
  // field is being edited. The page in front is hidden while the list is open and shown again when it closes.
  useEffect(() => {
    const text = draft.trim();
    const ticket = ++asked.current;
    if (!editing || !text || text === addressText(tab && tab.url)) { setLocal([]); setEngine([]); return undefined; }
    if (composing) return undefined;
    const later = (ms, ask, set) => setTimeout(() => { ask(text).then(list => { if (ticket === asked.current) { set(list); setHighlight(-1); } }).catch(() => {}); }, ms);
    const timers = [later(60, api.chrome.suggest, setLocal), later(200, api.chrome.suggestEngine, setEngine)];
    return () => timers.forEach(clearTimeout);
  }, [api, draft, editing, composing]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggestions = [...local, ...engine.filter(row => !local.some(other => other.url === row.url))];
  const count = suggestions.length;
  useEffect(() => {
    const open = count > 0;
    if (open !== covering.current) { covering.current = open; api.chrome.setOverlay(open).catch(() => {}); }
  }, [api, count]);

  const completion = editing && !composing && extending && highlight < 0 ? inlineCompletion(draft, local) : null;
  const shown = editing ? (completion ? completion.text : draft) : addressText(tab && tab.url);
  // The completed rest stays selected, so typing goes on over it.
  useLayoutEffect(() => {
    if (completion && field.current && document.activeElement === field.current) field.current.setSelectionRange(draft.length, completion.text.length);
  });

  const close = () => { setEditing(false); setLocal([]); setEngine([]); };
  const go = text => { if (id !== null && text.trim()) api.tabs.navigate(id, text); close(); if (field.current) field.current.blur(); };
  const [find, setFind] = useState({ open: false, seed: { text: '' } });

  useEffect(() => api.page.on('focusAddress', () => { if (field.current) { field.current.focus(); field.current.select(); } }), [api]);
  useEffect(() => api.page.on('addressDone', () => { if (field.current) field.current.blur(); }), [api]);
  useEffect(() => api.page.on('openFind', ({ text }) => setFind({ open: true, seed: { text: text || '' } })), [api]);
  // A new blank tab puts the keyboard in the address field.
  const blankActive = Boolean(tab) && (!tab.url || tab.url === 'about:blank');
  useEffect(() => { if (blankActive && field.current) field.current.focus(); }, [blankActive, id]);

  const submit = event => {
    event.preventDefault();
    go(highlight >= 0 && suggestions[highlight] ? suggestions[highlight].url : completion ? completion.target : draft);
  };

  return (
    <Paper
      id="toolbar"
      component="form"
      square
      elevation={4}
      onSubmit={submit}
      sx={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 0.5, height, boxSizing: 'border-box', px: 1 }}
    >
      <HistoryButton api={api} id={id} direction="back" label="Back" icon="keyArrowLeft" disabled={!tab || !tab.canGoBack} />
      <HistoryButton api={api} id={id} direction="forward" label="Forward" icon="keyArrowRight" disabled={!tab || !tab.canGoForward} />
      {tab && tab.loading
        ? <IconButton id="stop" aria-label="Stop loading" title="Stop loading" onClick={() => api.tabs.stop(id)} sx={NAV}><Icon name="close" size={20} /></IconButton>
        : <IconButton id="reload" aria-label="Reload" title="Reload" disabled={!tab} onClick={() => api.tabs.reload(id)} sx={NAV}><Icon name="reload" size={20} /></IconButton>}
      <Paper variant="outlined" sx={{ display: 'flex', alignItems: 'center', position: 'relative', flex: 1, minWidth: 0, height: 32, borderRadius: '16px', bgcolor: 'background.default', '&:focus-within': { borderColor: 'primary.main' } }}>
        <Lock api={api} tab={tab} />
        <InputBase
          id="address"
          inputRef={field}
          value={shown}
          placeholder="Search or enter address"
          inputProps={{ 'aria-label': 'Address', spellCheck: false, autoComplete: 'off' }}
          onFocus={event => { setDraft(addressText(tab && tab.url)); setExtending(false); setEditing(true); event.target.select(); }}
          onBlur={close}
          onChange={event => {
            const { value, selectionStart } = event.target;
            const type = event.nativeEvent.inputType || '';
            setDraft(value);
            setHighlight(-1);
            setExtending((type === 'insertText' || type === 'insertCompositionText') && selectionStart === value.length);
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onContextMenu={event => { event.preventDefault(); api.chrome.addressMenu({ canCopy: event.target.selectionEnd > event.target.selectionStart }).catch(() => {}); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return; // the key belongs to the input method
            if (event.key === 'Escape') { if (suggestions.length) { setLocal([]); setEngine([]); setExtending(false); } else { setEditing(false); event.target.blur(); } }
            else if (completion && (event.key === 'ArrowRight' || event.key === 'End')) { setDraft(completion.text); setExtending(false); }
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { if (suggestions.length) { event.preventDefault(); setHighlight(current => moveHighlight(current, suggestions.length, event.key === 'ArrowDown' ? 1 : -1)); } }
            else if (event.key === 'Enter') submit(event); // a form with two text fields and no submit button does not submit by itself
          }}
          sx={{ flex: 1, minWidth: 0, px: 1, fontSize: 13 }}
        />
        {zoomShown && (
          <ButtonBase id="zoom" aria-label={`Zoom ${zoomLabel(zoom)}, press for actual size`} title="Zoom level: press for actual size" onClick={() => api.page.resetZoom().catch(() => {})}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.5, height: 24, px: 1, mr: 0.5, borderRadius: '12px', bgcolor: 'action.selected', fontSize: 12, flex: 'none' }}>
            <Icon name={zoom > 100 ? 'zoomIn' : 'zoomOut'} size={14} />
            <span className="zoomText">{zoomLabel(zoom)}</span>
          </ButtonBase>
        )}
        <BookmarkStar api={api} tab={tab} />
        {editing && <Suggestions items={suggestions} highlight={highlight} onPick={item => go(item.url)} />}
      </Paper>
      <FindBar api={api} open={find.open} seed={find.seed} onClose={() => setFind(current => ({ ...current, open: false }))} />
      <StoreButton api={api} tab={tab} />
      <DownloadButton api={api} />
      <ExtensionButtons api={api} />
      <UpdateButton api={api} />
      {onPanel && <IconButton id="sessionPanelToggle" aria-label="Session panel" title="Session panel" aria-pressed={panelOpen} onClick={onPanel} sx={{ ...NAV, color: panelOpen ? 'primary.main' : 'text.primary' }}><Icon name="shield" size={20} /></IconButton>}
      {tab && tab.loading && <LinearProgress sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }} />}
    </Paper>
  );
}
