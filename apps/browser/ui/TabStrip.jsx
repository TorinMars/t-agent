import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import './browser-icons.jsx';
import { dropIndex, shouldDetach, tabTitle, initialOf, soundState } from './model.mjs';

// A site without a picture (a missing favicon.ico loads nothing) shows the first letter instead, or a pinned tab would be empty.
function Favicon({ tab }) {
  const [broken, setBroken] = useState(null);
  if (tab.loading) return <CircularProgress size={14} thickness={5} sx={{ flex: 'none' }} />;
  if (tab.favicon && broken !== tab.favicon) return <Box component="img" src={tab.favicon} alt="" onError={() => setBroken(tab.favicon)} sx={{ width: 16, height: 16, flex: 'none' }} />;
  return <Box aria-hidden="true" sx={{ width: 16, height: 16, flex: 'none', borderRadius: '4px', bgcolor: 'action.selected', fontSize: 10, lineHeight: '16px', textAlign: 'center', color: 'text.secondary' }}>{initialOf(tab)}</Box>;
}

// The speaker of a tab that plays sound, or the crossed one of a muted tab; a click mutes or unmutes it.
function Sound({ tab, api }) {
  const state = soundState(tab);
  if (!state) return null;
  const label = state === 'muted' ? 'Unmute tab' : 'Mute tab';
  return (
    <IconButton
      className="sound"
      data-state={state}
      size="small"
      aria-label={label}
      title={label}
      onClick={event => { event.stopPropagation(); api.menus.setMuted(tab.id, state !== 'muted'); }}
      onAuxClick={event => event.stopPropagation()}
      sx={{ width: 20, height: 20, p: 0, flex: 'none', color: 'inherit' }}
    >
      <Icon name={state === 'muted' ? 'tabMuted' : 'tabSound'} size={14} />
    </IconButton>
  );
}

// The tabs of one window as a strip: select, close (the button, or a middle click), reorder and drag out by dragging, and a native menu on a right
// click. Pinned tabs sit at the left, icon only. The others shrink to a minimum and then scroll sideways, with a button that lists every tab.
// A drop in the strip calls move(); a drop that no element accepts, away from the strip, calls detach() at the screen point.
// The strip is also the window's title bar (main/title-bar.js): its empty space moves the window (the system handles a double click there),
// the tabs and the buttons do not. `windowButtons`: the macOS traffic lights lie over its left end.
const BUTTONS_ROOM = 80; // the width the traffic lights need
const DRAG_ROOM = 40; // empty strip that stays at the right end however many tabs there are
const NO_DRAG = { WebkitAppRegion: 'no-drag' };
const DENSE = 12; // from this many tabs on they give up most of their padding, the floor of how narrow they can get
const PINNED_WIDTH = 40;
const MIN_WIDTH = 40; // of an inactive tab; below it the strip scrolls
const MIN_ACTIVE_WIDTH = 96;

export function TabStrip({ api, state, height, windowButtons }) {
  const [hover, setHover] = useState(null); // { id, after }: the tab under a dragged tab, and the side of the gap
  const [overflow, setOverflow] = useState(false); // the unpinned tabs do not fit
  const dragging = useRef(null);
  // A window drag region gets no DOM drag events, so the whole strip takes part in the page while one of its tabs is dragged. Kept by id:
  // a tab that goes away during the drag sends no dragend.
  const [draggedId, setDraggedId] = useState(null);
  const tabDragged = draggedId !== null && state.order.includes(draggedId);
  const strip = useRef(null);
  const scroller = useRef(null);
  const tabAt = event => {
    const node = event.target && event.target.closest ? event.target.closest('[data-tab-id]') : null;
    return node ? { id: Number(node.dataset.tabId), node } : null;
  };
  const pinned = state.order.filter(id => state.tabs[id].pinned);
  const others = state.order.filter(id => !state.tabs[id].pinned);

  // Whether the tabs scroll, watched on every change of the strip's size or its tabs.
  const measure = () => { const box = scroller.current; if (box) setOverflow(box.scrollWidth > box.clientWidth + 1); };
  useEffect(() => {
    const watch = new ResizeObserver(measure);
    watch.observe(strip.current);
    return () => watch.disconnect();
  }, []);
  useEffect(measure);
  // The tab in front is always in view.
  useEffect(() => {
    const node = scroller.current && scroller.current.querySelector(`[data-tab-id="${state.activeId}"]`);
    if (node) node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [state.activeId, state.order, overflow]);

  const onDragOver = event => {
    if (dragging.current === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const over = tabAt(event);
    if (!over) { // empty strip: left of the first tab (the room of the window buttons) means first, else last
      const first = strip.current.querySelector('[data-tab-id]');
      const before = Boolean(first) && event.clientX < first.getBoundingClientRect().left;
      const end = state.order[before ? 0 : state.order.length - 1];
      setHover(end === undefined ? null : { id: end, after: !before });
      return;
    }
    const box = over.node.getBoundingClientRect();
    setHover({ id: over.id, after: event.clientX > box.left + box.width / 2 });
  };
  const onDrop = event => {
    event.preventDefault();
    const from = state.order.indexOf(dragging.current);
    if (hover && from >= 0) {
      const to = dropIndex({ from, hoverIndex: state.order.indexOf(hover.id), after: hover.after, count: state.order.length });
      if (to !== null) api.tabs.move(dragging.current, to); // the main process keeps pinned tabs among themselves
    }
    setHover(null);
  };
  const onDragEnd = (event, id) => {
    setHover(null);
    dragging.current = null;
    setDraggedId(null);
    const box = strip.current ? strip.current.getBoundingClientRect() : { height };
    if (shouldDetach({ dropEffect: event.dataTransfer.dropEffect, clientX: event.clientX, clientY: event.clientY, stripHeight: box.height, windowHeight: window.innerHeight, windowWidth: window.innerWidth, tabCount: state.order.length })) {
      api.tabs.detach(id, { x: Math.round(event.screenX - 120), y: Math.round(event.screenY - 16) });
    }
  };

  const tabNode = id => {
    const tab = state.tabs[id];
    const active = id === state.activeId;
    const pin = Boolean(tab.pinned);
    const sound = soundState(tab);
    const mark = hover && hover.id === id ? (hover.after ? 'right' : 'left') : null;
    const tight = !active && state.order.length >= DENSE;
    return (
      <Box
        key={id}
        role="tab"
        aria-selected={active}
        aria-label={pin ? tabTitle(tab) : undefined}
        className={`tab${active ? ' active' : ''}${pin ? ' pinned' : ''}`}
        data-tab-id={id}
        draggable
        title={tabTitle(tab)}
        onClick={() => api.tabs.activate(id)}
        onContextMenu={event => { event.preventDefault(); api.menus.tab(id); }}
        onAuxClick={event => { if (event.button === 1) { event.preventDefault(); api.tabs.close(id); } }}
        onDragStart={event => { dragging.current = id; setDraggedId(id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', tabTitle(tab)); }}
        onDragEnd={event => onDragEnd(event, id)}
        sx={theme => ({
          position: 'relative', display: 'flex', alignItems: 'center', gap: pin ? 0.25 : 1, overflow: 'hidden', ...NO_DRAG, height: 32, boxSizing: 'border-box',
          ...(pin
            ? { flex: 'none', width: sound ? PINNED_WIDTH + 20 : PINNED_WIDTH, justifyContent: 'center' }
            : { flex: '0 1 240px', minWidth: active ? MIN_ACTIVE_WIDTH : MIN_WIDTH + (sound ? 20 : 0), pl: tight ? 0.5 : 1.5, pr: tight ? 0 : 0.5 }),
          borderRadius: '8px 8px 0 0', color: active ? 'text.primary' : 'text.secondary',
          bgcolor: active ? 'background.paper' : 'transparent',
          backgroundImage: active ? 'linear-gradient(rgba(255,255,255,0.09), rgba(255,255,255,0.09))' : 'none', // the dark theme's 4dp surface overlay, as the toolbar below
          '&:hover': { bgcolor: active ? 'background.paper' : 'action.hover' },
          ...(mark && { boxShadow: `inset ${mark === 'left' ? '' : '-'}2px 0 0 ${theme.palette.primary.main}` }),
        })}
      >
        {tab.agent && <Box component="span" className="agent-dot" role="img" aria-label="An agent session is working in this tab" title="An agent session is working in this tab" sx={{ width: 8, height: 8, flex: 'none', borderRadius: '50%', bgcolor: 'secondary.main', ...(pin && { position: 'absolute', top: 4, left: 4 }) }} />}
        <Favicon tab={tab} />
        {!pin && <Box component="span" className="title" sx={{ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{tabTitle(tab)}</Box>}
        <Sound tab={tab} api={api} />
        {!pin && (
          <IconButton
            className="close"
            size="small"
            aria-label="Close tab"
            title="Close tab"
            onClick={event => { event.stopPropagation(); api.tabs.close(id); }}
            sx={{ width: 20, height: 20, p: 0, flex: 'none', color: 'inherit', display: active || state.order.length < 8 ? 'inline-flex' : 'none', '.tab:hover &': { display: 'inline-flex' } }}
          >
            <Icon name="close" size={14} />
          </IconButton>
        )}
      </Box>
    );
  };

  return (
    <Box
      ref={strip}
      id="strip"
      role="tablist"
      onDragOver={onDragOver}
      onDrop={onDrop}
      sx={{ display: 'flex', alignItems: 'flex-end', height, boxSizing: 'border-box', pl: windowButtons ? `${BUTTONS_ROOM}px` : 1, pt: 1, bgcolor: 'background.default', gap: 0.25, WebkitAppRegion: tabDragged ? 'no-drag' : 'drag' }}
    >
      {pinned.map(tabNode)}
      <Box
        ref={scroller}
        id="tabScroller"
        onWheel={event => { const box = scroller.current; if (box) box.scrollLeft += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY; }}
        sx={{ display: 'flex', alignItems: 'flex-end', gap: 0.25, flex: `0 1 ${others.length * 242}px`, minWidth: 0, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' }, ...(overflow && NO_DRAG) }}
      >
        {others.map(tabNode)}
      </Box>
      <IconButton id="new" size="small" aria-label="New tab" title="New tab" onClick={() => api.tabs.create('')} sx={{ width: 28, height: 28, mb: 0.5, flex: 'none', color: 'text.secondary', ...NO_DRAG }}>
        <Icon name="add" size={18} />
      </IconButton>
      {overflow && (
        <IconButton id="tabList" size="small" aria-label="List all tabs" title="List all tabs" onClick={() => api.menus.tabList()} sx={{ width: 28, height: 28, mb: 0.5, flex: 'none', color: 'text.secondary', ...NO_DRAG }}>
          <Icon name="down" size={14} />
        </IconButton>
      )}
      <Box aria-hidden="true" className="dragRoom" sx={{ flex: `1 0 ${DRAG_ROOM}px`, alignSelf: 'stretch' }} />
    </Box>
  );
}
