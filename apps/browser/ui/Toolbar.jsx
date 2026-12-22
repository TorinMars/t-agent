import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { addressText, lockState, LOCK_LABELS, zoomLabel, canBookmark, moveHighlight, suggestionLabel } from './model.mjs';

const NAV = { width: 32, height: 32, color: 'text.primary', '&.Mui-disabled': { color: 'text.disabled' } };

function Lock({ url }) {
  const state = lockState(url);
  if (!url || url === 'about:blank') return null;
  const label = LOCK_LABELS[state];
  const icon = state === 'insecure' ? 'warning' : state === 'secure' ? 'lock' : 'infoCircle';
  return (
    <Box className={`lock ${state}`} data-lock={state} role="img" aria-label={label} title={label} sx={{ display: 'flex', flex: 'none', ml: 1, color: state === 'insecure' ? 'warning.main' : 'text.secondary' }}>
      <Icon name={icon} size={16} />
    </Box>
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

// The suggestions under the address field (bookmarks and history, local only). The page in front is hidden while the list is open (the main
// process does it through setOverlay), because a web view cannot be drawn over; the list is drawn by this page on the dark window beneath.
function Suggestions({ items, highlight, onPick }) {
  if (!items.length) return null;
  return (
    <Paper id="suggestions" role="listbox" elevation={8} onMouseDown={event => event.preventDefault()} sx={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20, py: 1, borderRadius: '0 0 8px 8px' }}>
      {items.map((item, index) => (
        <Box key={`${item.kind}-${item.url}`} role="option" aria-selected={index === highlight} className={`suggestion ${item.kind}${index === highlight ? ' highlight' : ''}`} onClick={() => onPick(item)}
          sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, height: 40, cursor: 'pointer', bgcolor: index === highlight ? 'action.selected' : 'transparent', '&:hover': { bgcolor: 'action.hover' } }}>
          <Box sx={{ display: 'flex', color: 'text.secondary', flex: 'none' }}><Icon name={item.kind === 'bookmark' ? 'star' : 'clockCircle'} size={16} /></Box>
          <Box className="suggestionTitle" sx={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 'none', maxWidth: '45%' }}>{suggestionLabel(item)}</Box>
          <Box className="suggestionUrl" sx={{ fontSize: 12, color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{item.url}</Box>
        </Box>
      ))}
    </Paper>
  );
}

export function Toolbar({ api, state, tab, zoom, zoomShown, height, panelOpen = false, onPanel = null }) {
  const id = state.activeId;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [highlight, setHighlight] = useState(-1);
  const asked = useRef(0);
  const covering = useRef(false);

  // Suggestions follow what is typed (a moment after the last key); they are asked only while the field is being edited. The page in front is
  // hidden while the list is open and shown again when it closes.
  useEffect(() => {
    const text = draft.trim();
    if (!editing || !text || text === addressText(tab && tab.url)) { asked.current++; setSuggestions([]); return undefined; }
    const ticket = ++asked.current;
    const timer = setTimeout(() => { api.chrome.suggest(text).then(list => { if (ticket === asked.current) { setSuggestions(list); setHighlight(-1); } }).catch(() => {}); }, 60);
    return () => clearTimeout(timer);
  }, [api, draft, editing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const open = suggestions.length > 0;
    if (open !== covering.current) { covering.current = open; api.chrome.setOverlay(open).catch(() => {}); }
  }, [api, suggestions]);
  const go = text => { if (id !== null && text.trim()) api.tabs.navigate(id, text); setEditing(false); setSuggestions([]); if (field.current) field.current.blur(); };
  const [find, setFind] = useState({ open: false, seed: { text: '' } });
  const field = useRef(null);
  const shown = editing ? draft : addressText(tab && tab.url);

  useEffect(() => api.page.on('focusAddress', () => { if (field.current) { field.current.focus(); field.current.select(); } }), [api]);
  useEffect(() => api.page.on('openFind', ({ text }) => setFind({ open: true, seed: { text: text || '' } })), [api]);
  // A new blank tab puts the keyboard in the address field.
  const blankActive = Boolean(tab) && (!tab.url || tab.url === 'about:blank');
  useEffect(() => { if (blankActive && field.current) field.current.focus(); }, [blankActive, id]);

  const submit = event => {
    event.preventDefault();
    go(highlight >= 0 && suggestions[highlight] ? suggestions[highlight].url : draft);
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
      <IconButton id="back" aria-label="Back" title="Back" disabled={!tab || !tab.canGoBack} onClick={() => api.tabs.back(id)} sx={NAV}><Icon name="keyArrowLeft" size={20} /></IconButton>
      <IconButton id="forward" aria-label="Forward" title="Forward" disabled={!tab || !tab.canGoForward} onClick={() => api.tabs.forward(id)} sx={NAV}><Icon name="keyArrowRight" size={20} /></IconButton>
      {tab && tab.loading
        ? <IconButton id="stop" aria-label="Stop loading" title="Stop loading" onClick={() => api.tabs.stop(id)} sx={NAV}><Icon name="close" size={20} /></IconButton>
        : <IconButton id="reload" aria-label="Reload" title="Reload" disabled={!tab} onClick={() => api.tabs.reload(id)} sx={NAV}><Icon name="reload" size={20} /></IconButton>}
      <Paper variant="outlined" sx={{ display: 'flex', alignItems: 'center', position: 'relative', flex: 1, minWidth: 0, height: 32, borderRadius: '16px', bgcolor: 'background.default', '&:focus-within': { borderColor: 'primary.main' } }}>
        <Lock url={tab && tab.url} />
        <InputBase
          id="address"
          inputRef={field}
          value={shown}
          placeholder="Search or enter address"
          inputProps={{ 'aria-label': 'Address', spellCheck: false, autoComplete: 'off' }}
          onFocus={event => { setDraft(addressText(tab && tab.url)); setEditing(true); event.target.select(); }}
          onBlur={() => { setEditing(false); setSuggestions([]); }}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') { if (suggestions.length) setSuggestions([]); else { setEditing(false); event.target.blur(); } }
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
      <ExtensionButtons api={api} />
      {onPanel && <IconButton id="sessionPanelToggle" aria-label="Session panel" title="Session panel" aria-pressed={panelOpen} onClick={onPanel} sx={{ ...NAV, color: panelOpen ? 'primary.main' : 'text.primary' }}><Icon name="shield" size={20} /></IconButton>}
      {tab && tab.loading && <LinearProgress sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }} />}
    </Paper>
  );
}
