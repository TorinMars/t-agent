import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';

// The bookmarks bar (Cmd+Shift+B). The store is item 1.5: until it exists the preload has no `bookmarks` group, and the bar shows a hint in
// place of the list. When the group appears (list() resolving to [{ id, title, url }]), its entries are drawn here and open in the tab in front.
export function BookmarksBar({ api, activeId, height }) {
  const source = api.bookmarks && typeof api.bookmarks.list === 'function' ? api.bookmarks : null;
  const [items, setItems] = useState([]);
  useEffect(() => { if (source) source.list().then(setItems).catch(() => setItems([])); }, [source]);
  return (
    <Paper id="bookmarks" square elevation={4} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, height, boxSizing: 'border-box', px: 1, overflow: 'hidden', borderTop: 1, borderColor: 'divider' }}>
      {items.length
        ? items.map(item => (
          <Button key={item.id} className="bookmark" size="small" color="inherit" title={item.url} onClick={() => { if (activeId !== null) api.tabs.navigate(activeId, item.url); }} sx={{ height: 24, minWidth: 0, maxWidth: 160, px: 1, fontSize: 12, flex: 'none', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', display: 'block' }}>{item.title || item.url}</Button>
        ))
        : <Box className="bookmarksHint" sx={{ color: 'text.secondary', fontSize: 12, px: 1 }}>Bookmarks you add are shown here</Box>}
    </Paper>
  );
}
