import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';

// The bookmarks bar (Cmd+Shift+B): the bookmarks and folders of the "Bookmarks bar" folder (api.bookmarks.bar()), asked again whenever the data changes.
// A bookmark opens in the tab in front (a middle click opens a new tab); a folder opens in the bookmark manager, because a menu cannot be drawn
// over a web page. "Other bookmarks" at the right end opens that folder there.
const MANAGER = 'tagent-browser://bookmarks/';
const ITEM = { height: 24, minWidth: 0, maxWidth: 160, px: 1, fontSize: 12, flex: 'none', gap: 0.5, whiteSpace: 'nowrap', textTransform: 'none' };

export function BookmarksBar({ api, activeId, height }) {
  const [items, setItems] = useState([]);
  const load = useCallback(() => api.bookmarks.bar().then(setItems).catch(() => setItems([])), [api]);
  useEffect(() => { load(); return api.data.on('bookmarks', load); }, [api, load]);
  const open = item => {
    if (item.kind === 'folder') api.tabs.create(`${MANAGER}?folder=${encodeURIComponent(item.id)}`);
    else if (activeId !== null) api.tabs.navigate(activeId, item.url);
  };
  return (
    <Paper id="bookmarks" square elevation={4} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, height, boxSizing: 'border-box', px: 1, overflow: 'hidden', borderTop: 1, borderColor: 'divider' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: 1, minWidth: 0, overflow: 'hidden' }}>
        {items.length
          ? items.map(item => (
            <Button key={item.id} className={item.kind === 'folder' ? 'bookmark folder' : 'bookmark'} size="small" color="inherit" title={item.kind === 'folder' ? item.title : item.url} onClick={() => open(item)}
              onAuxClick={event => { if (event.button === 1 && item.kind !== 'folder') { event.preventDefault(); api.tabs.create(item.url); } }} sx={ITEM}>
              <Icon name={item.kind === 'folder' ? 'folder' : 'star'} size={14} />
              <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.title || item.url}</Box>
            </Button>
          ))
          : <Box className="bookmarksHint" sx={{ color: 'text.secondary', fontSize: 12, px: 1 }}>Bookmarks you add are shown here</Box>}
      </Box>
      <Button id="otherBookmarks" size="small" color="inherit" onClick={() => api.tabs.create(`${MANAGER}?folder=other`)} sx={{ ...ITEM, borderLeft: 1, borderColor: 'divider', borderRadius: 0 }}>
        <Icon name="folder" size={14} />
        <Box component="span">Other bookmarks</Box>
      </Button>
    </Paper>
  );
}
