import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Paper from '@mui/material/Paper';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { Letter } from './PageShell.jsx';
import { moveHighlight, suggestionLabel } from './model.mjs';
import { letterOf } from './internal-model.mjs';

// tagent-browser://newtab: a search field with the address field's suggestions and navigation, and the most visited sites. Nothing else, and
// nothing from the network. The keyboard stays in the address field, as before.
const ICONS = { bookmark: 'star', history: 'clockCircle', search: 'search' };

function SearchField({ api, engine }) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState([]);
  const [highlight, setHighlight] = useState(-1);
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    let current = true;
    if (composing) return undefined;
    if (!text.trim()) { setRows([]); return undefined; }
    const timer = setTimeout(() => { api.newtab.suggest(text.trim()).then(list => { if (current) { setRows(list); setHighlight(-1); } }).catch(() => {}); }, 150);
    return () => { current = false; clearTimeout(timer); };
  }, [api, text, composing]);
  const go = value => { if (value.trim()) api.newtab.go(value).catch(() => {}); setRows([]); };
  const label = engine ? `Search ${engine} or enter address` : 'Search or enter address';
  return (
    <Box sx={{ position: 'relative', width: '100%', maxWidth: 560 }}>
      <Paper component="form" id="newTabSearch" onSubmit={event => { event.preventDefault(); go(highlight >= 0 && rows[highlight] ? rows[highlight].url : text); }}
        variant="outlined" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, height: 48, px: 2, borderRadius: '24px', '&:focus-within': { borderColor: 'primary.main' } }}>
        <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name="search" size={20} /></Box>
        <InputBase id="newTabText" value={text} placeholder={label} inputProps={{ 'aria-label': label, spellCheck: false, autoComplete: 'off' }} sx={{ flex: 1, fontSize: 16 }}
          onChange={event => setText(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return; }
            if (event.key === 'Escape') setRows([]);
            else if (rows.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setHighlight(current => moveHighlight(current, rows.length, event.key === 'ArrowDown' ? 1 : -1)); }
          }} />
      </Paper>
      {rows.length > 0 && (
        <Paper id="newTabSuggestions" role="listbox" elevation={8} sx={{ position: 'absolute', top: 56, left: 0, right: 0, zIndex: 3, py: 1 }}>
          {rows.map((item, index) => (
            <Box key={`${item.kind}-${item.url}`} role="option" aria-selected={index === highlight} className={`suggestion ${item.kind}`} onClick={() => go(item.url)}
              sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, height: 40, cursor: 'pointer', bgcolor: index === highlight ? 'action.selected' : 'transparent', '&:hover': { bgcolor: 'action.hover' } }}>
              <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name={ICONS[item.kind] || 'search'} size={16} /></Box>
              <Box translate="no" sx={{ flex: 1, minWidth: 0, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{suggestionLabel(item)}</Box>
            </Box>
          ))}
        </Paper>
      )}
    </Box>
  );
}

export function NewTab({ api }) {
  const [state, setState] = useState(null);
  const load = useCallback(() => api.newtab.state().then(setState).catch(() => setState({ tiles: [], engine: '' })), [api]);
  useEffect(() => {
    load();
    // A tab that was left open shows the current sites when it is looked at again.
    document.addEventListener('visibilitychange', load);
    return () => document.removeEventListener('visibilitychange', load);
  }, [load]);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5, px: 3, pt: '18vh' }}>
      <SearchField api={api} engine={state ? state.engine : ''} />
      {state && state.tiles.length > 0 && (
        <Box id="tiles" sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', width: 472, gap: 1 }}>
          {state.tiles.map(tile => (
            <Box key={tile.host} className="tile" data-host={tile.host} sx={{ position: 'relative', '&:hover .tileRemove, &:focus-within .tileRemove': { opacity: 1 } }}>
              <ButtonBase component="a" href={tile.url} title={tile.url} sx={{ display: 'flex', flexDirection: 'column', gap: 1, width: 112, height: 104, borderRadius: 2, color: 'inherit', '&:hover': { bgcolor: 'action.hover' } }}>
                <Letter text={letterOf(tile.title, tile.url)} size={48} />
                <Box className="tileTitle" translate="no" sx={{ width: 96, fontSize: 12, textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tile.title}</Box>
              </ButtonBase>
              <IconButton className="tileRemove" size="small" aria-label="Remove this site" title="Remove this site" onClick={() => api.newtab.remove(tile.host).then(setState).catch(() => {})} sx={{ position: 'absolute', top: 0, right: 0, opacity: 0, width: 28, height: 28 }}>
                <Icon name="close" size={14} />
              </IconButton>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
