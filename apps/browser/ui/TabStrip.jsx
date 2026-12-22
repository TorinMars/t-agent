import { useRef, useState } from 'react';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { dropIndex, shouldDetach, tabTitle, initialOf } from './model.mjs';

function Favicon({ tab }) {
  if (tab.loading) return <CircularProgress size={14} thickness={5} sx={{ flex: 'none' }} />;
  if (tab.favicon) return <Box component="img" src={tab.favicon} alt="" sx={{ width: 16, height: 16, flex: 'none' }} />;
  return <Box aria-hidden="true" sx={{ width: 16, height: 16, flex: 'none', borderRadius: '4px', bgcolor: 'action.selected', fontSize: 10, lineHeight: '16px', textAlign: 'center', color: 'text.secondary' }}>{initialOf(tab)}</Box>;
}

// The tabs of one window as a strip: select, close (the button, or a middle click), reorder and drag out by dragging.
// A drop in the strip calls move(); a drop that no element accepts, away from the strip, calls detach() at the screen point.
// The strip is also the window's title bar (main/title-bar.js): its empty space moves the window (the system handles a double click there),
// the tabs and the button do not. `windowButtons`: the macOS traffic lights lie over its left end.
const BUTTONS_ROOM = 80; // the width the traffic lights need
const DRAG_ROOM = 40; // empty strip that stays at the right end however many tabs there are
const NO_DRAG = { WebkitAppRegion: 'no-drag' };
const DENSE = 12; // from this many tabs on they give up most of their padding, the floor of how narrow they can get

export function TabStrip({ api, state, height, windowButtons }) {
  const [hover, setHover] = useState(null); // { id, after }: the tab under a dragged tab, and the side of the gap
  const dragging = useRef(null);
  // A window drag region gets no DOM drag events, so the whole strip takes part in the page while one of its tabs is dragged. Kept by id:
  // a tab that goes away during the drag sends no dragend.
  const [draggedId, setDraggedId] = useState(null);
  const tabDragged = draggedId !== null && state.order.includes(draggedId);
  const strip = useRef(null);
  const tabAt = event => {
    const node = event.target && event.target.closest ? event.target.closest('[data-tab-id]') : null;
    return node ? { id: Number(node.dataset.tabId), node } : null;
  };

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
      if (to !== null) api.tabs.move(dragging.current, to);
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

  return (
    <Box
      ref={strip}
      id="strip"
      role="tablist"
      onDragOver={onDragOver}
      onDrop={onDrop}
      sx={{ display: 'flex', alignItems: 'flex-end', height, boxSizing: 'border-box', pl: windowButtons ? `${BUTTONS_ROOM}px` : 1, pt: 1, bgcolor: 'background.default', gap: 0.25, WebkitAppRegion: tabDragged ? 'no-drag' : 'drag' }}
    >
      {state.order.map(id => {
        const tab = state.tabs[id];
        const active = id === state.activeId;
        const mark = hover && hover.id === id ? (hover.after ? 'right' : 'left') : null;
        return (
          <Box
            key={id}
            role="tab"
            aria-selected={active}
            className={`tab${active ? ' active' : ''}`}
            data-tab-id={id}
            draggable
            title={tabTitle(tab)}
            onClick={() => api.tabs.activate(id)}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); api.tabs.close(id); } }}
            onDragStart={event => { dragging.current = id; setDraggedId(id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', tabTitle(tab)); }}
            onDragEnd={event => onDragEnd(event, id)}
            sx={theme => ({
              position: 'relative', display: 'flex', alignItems: 'center', gap: 1, flex: '0 1 240px', minWidth: active ? 64 : 0, overflow: 'hidden', ...NO_DRAG, height: 32, boxSizing: 'border-box', pl: !active && state.order.length >= DENSE ? 0.5 : 1.5, pr: !active && state.order.length >= DENSE ? 0 : 0.5,
              borderRadius: '8px 8px 0 0', color: active ? 'text.primary' : 'text.secondary',
              bgcolor: active ? 'background.paper' : 'transparent',
              backgroundImage: active ? 'linear-gradient(rgba(255,255,255,0.09), rgba(255,255,255,0.09))' : 'none', // the dark theme's 4dp surface overlay, as the toolbar below
              '&:hover': { bgcolor: active ? 'background.paper' : 'action.hover' },
              ...(mark && { boxShadow: `inset ${mark === 'left' ? '' : '-'}2px 0 0 ${theme.palette.primary.main}` }),
            })}
          >
            {tab.agent && <Box component="span" className="agent-dot" role="img" aria-label="An agent session is working in this tab" title="An agent session is working in this tab" sx={{ width: 8, height: 8, flex: 'none', borderRadius: '50%', bgcolor: 'secondary.main' }} />}
            <Favicon tab={tab} />
            <Box component="span" className="title" sx={{ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{tabTitle(tab)}</Box>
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
          </Box>
        );
      })}
      <IconButton id="new" size="small" aria-label="New tab" title="New tab" onClick={() => api.tabs.create('')} sx={{ width: 28, height: 28, mb: 0.5, flex: 'none', color: 'text.secondary', ...NO_DRAG }}>
        <Icon name="add" size={18} />
      </IconButton>
      <Box aria-hidden="true" className="dragRoom" sx={{ flex: `1 0 ${DRAG_ROOM}px`, alignSelf: 'stretch' }} />
    </Box>
  );
}
