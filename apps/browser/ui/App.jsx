import { useCallback, useEffect, useReducer, useState } from 'react';
import Box from '@mui/material/Box';
import GlobalStyles from '@mui/material/GlobalStyles';
import { EMPTY, reduce, activeTab, zoomIsShown } from './model.mjs';
import { TabStrip } from './TabStrip.jsx';
import { Toolbar } from './Toolbar.jsx';
import { BookmarksBar } from './BookmarksBar.jsx';
import { SessionBanner } from './SessionBanner.jsx';
import { SessionPanel } from './SessionPanel.jsx';

// The height of each band in px; main/window.js (TOP_INSET, BOOKMARKS_BAR_HEIGHT) reserves exactly this much for the UI.
export const STRIP_HEIGHT = 40;
export const TOOLBAR_HEIGHT = 40;
export const BOOKMARKS_HEIGHT = 32;
export const BANNER_HEIGHT = 48; // main/overlay.js

const EVENTS = ['created', 'closed', 'activated', 'title', 'url', 'loading', 'favicon', 'moved', 'flags', 'agent', 'security'];

export function App({ api }) {
  const [state, dispatch] = useReducer((current, action) => reduce(current, action.name, action.payload), EMPTY);
  const [bookmarksBar, setBookmarksBar] = useState(false);
  const [windowButtons, setWindowButtons] = useState(false); // the macOS traffic lights lie over the strip
  const [zoom, setZoom] = useState(100);
  const tab = activeTab(state);
  const activeUrl = tab ? tab.url : '';
  const [gate, setGate] = useState(null); // item 2.5: { view, panelOpen } of the tab in front

  useEffect(() => {
    if (!api.gate) return undefined;
    const stop = api.gate.on(setGate);
    api.gate.state().then(setGate).catch(() => {});
    return stop;
  }, [api, state.activeId]);
  const view = gate?.view && gate.view.tabId === state.activeId ? gate.view : null;
  const ask = useCallback((name, args = {}) => api.gate.action(name, { tabId: state.activeId, ...args }), [api, state.activeId]);
  const panel = open => ask('panel', { open });
  const banner = view?.controlled ? BANNER_HEIGHT : 0;
  const top = STRIP_HEIGHT + TOOLBAR_HEIGHT + (bookmarksBar ? BOOKMARKS_HEIGHT : 0);

  useEffect(() => {
    const stops = EVENTS.map(name => api.tabs.on(name, payload => dispatch({ name, payload })));
    api.tabs.list().then(list => dispatch({ name: 'list', payload: list }));
    api.chrome.state().then(chrome => { setBookmarksBar(Boolean(chrome.bookmarksBar)); setWindowButtons(Boolean(chrome.windowButtons)); }).catch(() => {});
    stops.push(api.page.on('zoom', ({ percent }) => setZoom(percent)));
    stops.push(api.page.on('bookmarksBar', ({ visible }) => setBookmarksBar(Boolean(visible))));
    stops.push(api.page.on('windowButtons', ({ visible }) => setWindowButtons(Boolean(visible))));
    return () => stops.forEach(stop => stop());
  }, [api]);

  // The zoom of the tab in front: asked again whenever the tab or its address changes (a level is kept per site).
  useEffect(() => {
    let current = true;
    if (state.activeId !== null) api.page.zoom().then(percent => { if (current) setZoom(percent); }).catch(() => {});
    return () => { current = false; };
  }, [api, state.activeId, activeUrl]);

  // Cmd+Left / Cmd+Right: Back / Forward, except in a text field of this page, where they move the caret (inside a web page main/tabs.js does the same).
  useEffect(() => {
    const onKey = event => {
      if (!event.metaKey || event.altKey || event.shiftKey || event.ctrlKey || event.repeat) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.target && event.target.tagName === 'INPUT') return;
      event.preventDefault();
      if (state.activeId !== null) { if (event.key === 'ArrowLeft') api.tabs.back(state.activeId); else api.tabs.forward(state.activeId); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [api, state.activeId]);

  return (
    <Box sx={{ userSelect: 'none', cursor: 'default', color: 'text.primary', typography: 'body2', fontSize: 13 }}>
      {/* Only the root hides its overflow: a body that did too would cut off the suggestion list, which hangs below the toolbar over the hidden page. */}
      <GlobalStyles styles={{ html: { overflow: 'hidden' }, 'html, body': { margin: 0, background: '#121212' }, 'input': { userSelect: 'text' } }} />
      <TabStrip api={api} state={state} height={STRIP_HEIGHT} windowButtons={windowButtons} />
      <Toolbar api={api} state={state} tab={tab} zoom={zoom} zoomShown={zoomIsShown(zoom)} height={TOOLBAR_HEIGHT} panelOpen={Boolean(gate?.panelOpen)} onPanel={api.gate ? () => panel(!gate?.panelOpen) : null} />
      {bookmarksBar && <BookmarksBar api={api} activeId={state.activeId} height={BOOKMARKS_HEIGHT} />}
      {api.gate && banner > 0 && <SessionBanner view={view} height={banner} act={ask} onPanel={() => panel(!gate?.panelOpen)} />}
      {api.gate && <SessionPanel open={Boolean(gate?.panelOpen)} view={view} top={top + banner} act={ask} ask={ask} onClose={() => panel(false)} />}
    </Box>
  );
}
