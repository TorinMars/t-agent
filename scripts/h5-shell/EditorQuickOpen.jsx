import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import InputBase from '@mui/material/InputBase';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { api, t } from './common.jsx';
import { TOUCH } from './theme.mjs';
import { baseName, fuzzyFilter, parentOf, parseQuery } from './editor-util.mjs';

// Quick open (Mod+P): files by name, `name:line` goes to the line ("Quick open" in docs/design/file-editor.md). An engine without `files:names` gets
// the open files and the folders already listed in the tree.
export function EditorQuickOpen({ ws, onPick, onClose }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState(null); // { query, paths, local, truncated }
  const [at, setAt] = useState(0);
  const input = useRef(null);
  const enterWaits = useRef(false); // Enter came before the answer for what is typed
  const { query, line, column } = parseQuery(text);
  const local = useMemo(() => [...new Set([...ws.recentOpened, ...ws.model.tabs.map(tab => tab.path), ...ws.files.known])], [ws, ws.version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    let off = false;
    const fallback = () => { if (!off) setFound({ query, paths: fuzzyFilter(local, query), local: true }); };
    if (!ws.caps.names) { fallback(); return undefined; }
    const timer = setTimeout(async () => {
      try {
        const answer = await api('GET', `${ws.base}/names?q=${encodeURIComponent(query)}&limit=50`);
        if (off) return;
        const paths = (answer.files || []).map(item => item.path);
        // With no query the files opened here come first.
        setFound({ query, paths: query ? paths : [...new Set([...ws.recentOpened, ...paths])].slice(0, 50), truncated: answer.truncated });
      } catch { fallback(); }
    }, query ? 120 : 0);
    return () => { off = true; clearTimeout(timer); };
  }, [query, ws, local]);
  // Until the answer for the typed query is here, the list shows the earlier one: Enter is kept, and opens the first result of the typed query.
  const current = Boolean(found) && found.query === query;
  const paths = found ? found.paths : [];
  const pick = path => onPick(path, line, column);
  useEffect(() => {
    setAt(0);
    if (!enterWaits.current || !current) return;
    enterWaits.current = false;
    if (found.paths[0]) pick(found.paths[0]);
  }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKeyDown = event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setAt(value => Math.min(paths.length - 1, value + 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setAt(value => Math.max(0, value - 1)); }
    else if (event.key === 'Enter') { event.preventDefault(); if (!current) enterWaits.current = true; else if (paths[at]) pick(paths[at]); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
  };
  useEffect(() => { document.getElementById(`h5-editor-quick-${at}`)?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <Box sx={{ position: 'absolute', inset: 0, zIndex: 4 }} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <Paper id="h5-editor-quick" elevation={8} sx={{ mx: 'auto', mt: 1, width: 'min(600px, calc(100% - 16px))', maxHeight: '70%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <InputBase
          inputRef={input} value={text} onChange={event => { enterWaits.current = false; setText(event.target.value); }} onKeyDown={onKeyDown} placeholder={t('Search files by name, add :line to go to a line')}
          inputProps={{ id: 'h5-editor-quick-input', 'aria-label': t('Go to file'), 'aria-controls': 'h5-editor-quick-list', 'aria-activedescendant': paths[at] ? `h5-editor-quick-${at}` : undefined, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false }}
          sx={{ px: 2, py: 1, borderBottom: 1, borderColor: 'divider', fontSize: 14, [TOUCH]: { fontSize: 16, minHeight: 48 } }}
        />
        {found && found.local ? <Typography id="h5-editor-quick-note" variant="caption" color="text.secondary" sx={{ px: 2, py: 0.5 }}>{t('This engine cannot search by name: only the open files and the listed folders are shown.')}</Typography> : null}
        <List id="h5-editor-quick-list" role="listbox" dense sx={{ overflowY: 'auto', py: 0 }}>
          {paths.map((path, index) => (
            <ListItemButton key={path} id={`h5-editor-quick-${index}`} role="option" aria-selected={index === at} selected={index === at} data-path={path} onClick={() => pick(path)} sx={{ gap: 1, minHeight: 32, [TOUCH]: { minHeight: 44 } }}>
              <Typography variant="body2" translate="no" noWrap sx={{ flex: '0 0 auto', maxWidth: '60%' }}>{baseName(path)}</Typography>
              <Typography variant="caption" color="text.secondary" translate="no" noWrap sx={{ minWidth: 0 }}>{parentOf(path)}</Typography>
            </ListItemButton>
          ))}
          {found && !paths.length ? <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>{t('No matching files')}</Typography> : null}
        </List>
      </Paper>
    </Box>
  );
}
