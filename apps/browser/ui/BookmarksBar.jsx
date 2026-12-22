import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { fittingCount } from './model.mjs';

// The bookmarks bar (Cmd+Shift+B): the bookmarks and folders of the "Bookmarks bar" folder (api.bookmarks.bar()), asked again whenever the data changes.
// A bookmark opens in the tab in front (a middle click opens a new tab). Folders, the items that do not fit ("»") and the right click menus are
// native menus of the main process (main/bookmark-menus.js): an HTML menu cannot be drawn over a web page. "Other bookmarks" at the right end is a
// folder too. A deletion from a menu runs at once and the bar offers Undo.
const ITEM = { height: 24, minWidth: 0, maxWidth: 160, px: 1, fontSize: 12, flex: 'none', gap: 0.5, whiteSpace: 'nowrap', textTransform: 'none' };
const GAP = 4;
const UNDO_MS = 8000;

// The point under a button, where its menu opens.
const below = event => { const box = event.currentTarget.getBoundingClientRect(); return { x: Math.round(box.left), y: Math.round(box.bottom + 2) }; };

export function BookmarksBar({ api, activeId, height }) {
  const [items, setItems] = useState([]);
  const [fit, setFit] = useState(Infinity); // how many items fit
  const [deleted, setDeleted] = useState(null); // { ids, title }
  const row = useRef(null);
  const load = useCallback(() => api.bookmarks.bar().then(setItems).catch(() => setItems([])), [api]);
  useEffect(() => { load(); return api.data.on('bookmarks', load); }, [api, load]);
  useEffect(() => api.page.on('bookmarkDeleted', setDeleted), [api]);
  useEffect(() => {
    if (!deleted) return undefined;
    const timer = setTimeout(() => setDeleted(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [deleted]);

  useLayoutEffect(() => {
    const box = row.current;
    const measure = () => setFit(fittingCount([...box.querySelectorAll('.bookmark')].map(node => node.offsetWidth), box.clientWidth, GAP));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [items]);

  const open = (event, item) => {
    if (item.kind === 'folder') api.menus.bookmarkFolder(item.id, below(event));
    else if (event.metaKey || event.ctrlKey) api.tabs.create(item.url);
    else if (activeId !== null) api.tabs.navigate(activeId, item.url);
  };
  const menu = (event, id) => { event.preventDefault(); event.stopPropagation(); api.menus.bookmarkItem(id, { x: Math.round(event.clientX), y: Math.round(event.clientY) }); };
  const hidden = items.slice(fit);
  return (
    <Paper id="bookmarks" square elevation={4} onContextMenu={event => menu(event, null)} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, height, boxSizing: 'border-box', px: 1, overflow: 'hidden', borderTop: 1, borderColor: 'divider' }}>
      <Box ref={row} sx={{ display: 'flex', alignItems: 'center', gap: `${GAP}px`, flex: 1, minWidth: 0, overflow: 'hidden' }}>
        {items.length
          ? items.map((item, at) => (
            <Button key={item.id} className={item.kind === 'folder' ? 'bookmark folder' : 'bookmark'} data-id={item.id} size="small" color="inherit" title={item.kind === 'folder' ? item.title : item.url}
              onClick={event => open(event, item)} onContextMenu={event => menu(event, item.id)}
              onAuxClick={event => { if (event.button === 1 && item.kind !== 'folder') { event.preventDefault(); api.tabs.create(item.url); } }}
              sx={{ ...ITEM, ...(at >= fit && { visibility: 'hidden' }) }} tabIndex={at >= fit ? -1 : 0}>
              <Icon name={item.kind === 'folder' ? 'folder' : 'star'} size={14} />
              <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.title || item.url}</Box>
            </Button>
          ))
          : <Box className="bookmarksHint" sx={{ color: 'text.secondary', fontSize: 12, px: 1 }}>Bookmarks you add are shown here</Box>}
      </Box>
      {hidden.length > 0 && (
        <IconButton id="moreBookmarks" size="small" aria-label="More bookmarks" title="More bookmarks" onClick={event => api.menus.bookmarkOverflow(hidden.map(item => item.id), below(event))} sx={{ width: 24, height: 24, flex: 'none' }}>
          <Icon name="moreItems" size={12} />
        </IconButton>
      )}
      {deleted && (
        <Button id="undoDelete" size="small" color="primary" title={deleted.title} onClick={() => { api.bookmarks.restore(deleted.ids); setDeleted(null); }} sx={ITEM}>
          <Box component="span">Undo delete</Box>
        </Button>
      )}
      <Button id="otherBookmarks" size="small" color="inherit" onClick={event => api.menus.bookmarkFolder('other', below(event))} sx={{ ...ITEM, borderLeft: 1, borderColor: 'divider', borderRadius: 0 }}>
        <Icon name="folder" size={14} />
        <Box component="span">Other bookmarks</Box>
      </Button>
    </Paper>
  );
}
