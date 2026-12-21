import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { addressText, lockState, LOCK_LABELS, zoomLabel } from './model.mjs';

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

export function Toolbar({ api, state, tab, zoom, zoomShown, height }) {
  const id = state.activeId;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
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
    if (id !== null && draft.trim()) api.tabs.navigate(id, draft);
    setEditing(false);
    if (field.current) field.current.blur();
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
      <Paper variant="outlined" sx={{ display: 'flex', alignItems: 'center', flex: 1, minWidth: 0, height: 32, borderRadius: '16px', bgcolor: 'background.default', '&:focus-within': { borderColor: 'primary.main' } }}>
        <Lock url={tab && tab.url} />
        <InputBase
          id="address"
          inputRef={field}
          value={shown}
          placeholder="Search or enter address"
          inputProps={{ 'aria-label': 'Address', spellCheck: false, autoComplete: 'off' }}
          onFocus={event => { setDraft(addressText(tab && tab.url)); setEditing(true); event.target.select(); }}
          onBlur={() => setEditing(false)}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') { setEditing(false); event.target.blur(); }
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
        <IconButton id="bookmark" size="small" disabled aria-label="Bookmark this page" title="Bookmark this page" sx={{ width: 28, height: 28, mr: 0.5, flex: 'none' }}><Icon name="star" size={16} /></IconButton>
      </Paper>
      <FindBar api={api} open={find.open} seed={find.seed} onClose={() => setFind(current => ({ ...current, open: false }))} />
      <ExtensionButtons api={api} />
      {tab && tab.loading && <LinearProgress sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }} />}
    </Paper>
  );
}
