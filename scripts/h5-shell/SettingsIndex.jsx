import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { t } from './common.jsx';
import { prefersReducedMotion } from './motion.mjs';
import { currentEntry, indexEntries } from './settings-index-model.mjs';

// "On this page", at the right of a group's page, or of a page opened from Settings, on a computer ("The Settings home" in docs/design/apps-and-navigation.md): the
// headings of its parts (its visible `h3` elements with an id; the `h4` of inner parts stay out). It is drawn only when the pane is wide enough for it beside
// the column and the group has three or more such headings (theme.settingsFrame.index). A press scrolls the heading to the top of the pane and moves
// the focus to it. The headings are read again when what the pane shows, or anything in it (a device tab, data that arrives), changes (a MutationObserver on the
// pane, no timer); the mark follows the scroll with one passive listener, once per frame.
const RELEASE = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const same = (a, b) => a.length === b.length && a.every((item, i) => item.id === b[i].id && item.text === b[i].text);

export function SettingsIndex({ paneRef, group, page = 0 }) {
  const sizes = useTheme().settingsFrame.index;
  const [room, setRoom] = useState({ fits: false, height: 0 });
  const [entries, setEntries] = useState([]);
  const [current, setCurrent] = useState('');
  // The pressed entry stays marked (a part near the end cannot reach the top) until the person scrolls or does something else in the pane.
  const pinned = useRef('');
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return undefined;
    const measure = () => {
      const next = { fits: pane.clientWidth >= sizes.paneMin, height: pane.clientHeight };
      setRoom(before => (before.fits === next.fits && before.height === next.height ? before : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    measure();
    return () => observer.disconnect();
  }, [paneRef, sizes]);
  useEffect(() => {
    const pane = paneRef.current;
    pinned.current = '';
    if (!pane || (!group && !page) || !room.fits) { setEntries([]); return undefined; }
    // What the pane shows: the page that is open (it may come a moment later than the pane), else the chosen group.
    const shown = () => (page ? [...pane.querySelectorAll('.h5-plugin-page')].find(node => node.getClientRects().length) : pane.querySelector(`section.h5-setting-group[data-group="${group}"]`));
    let list = [];
    let frame = 0;
    let changed = false;
    const read = () => {
      const node = shown();
      list = indexEntries([...(node ? node.querySelectorAll('h3[id]') : [])].map(heading => ({
        id: heading.id, text: heading.textContent.trim(),
        visible: !node.hidden && heading.getClientRects().length > 0 && getComputedStyle(heading).visibility !== 'hidden',
      })), sizes.minParts);
      setEntries(before => (same(before, list) ? before : list));
    };
    const mark = () => {
      if (pinned.current && list.some(item => item.id === pinned.current)) { setCurrent(pinned.current); return; }
      const top = pane.getBoundingClientRect().top;
      const tops = list.map(item => ({ id: item.id, top: document.getElementById(item.id).getBoundingClientRect().top - top }));
      setCurrent(currentEntry(tops, { line: sizes.line, atEnd: pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1 }));
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (changed) { changed = false; read(); } mark(); });
    };
    const release = () => { pinned.current = ''; };
    const observer = new MutationObserver(() => { changed = true; later(); });
    observer.observe(pane, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    pane.addEventListener('scroll', later, { passive: true });
    for (const type of RELEASE) pane.addEventListener(type, release, { passive: true });
    read();
    mark();
    return () => {
      observer.disconnect();
      pane.removeEventListener('scroll', later);
      for (const type of RELEASE) pane.removeEventListener(type, release);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [paneRef, group, page, room.fits, sizes]);
  const press = id => {
    const pane = paneRef.current;
    const heading = document.getElementById(id);
    if (!pane || !heading) return;
    pinned.current = id;
    setCurrent(id);
    pane.scrollTo({ top: pane.scrollTop + heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - sizes.inset, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  };
  if (!room.fits || !entries.length) return null;
  return (
    <Box
      component="nav" id="h5-settings-index" aria-label={t('On this page')}
      sx={{ position: 'sticky', top: 0, flex: `0 0 ${sizes.width}px`, width: sizes.width, ml: `${sizes.gap}px`, pt: `${sizes.top}px`, maxHeight: room.height, overflowY: 'auto', boxSizing: 'border-box' }}
    >
      <Typography variant="overline" component="p" color="text.secondary" sx={{ m: 0, pl: 1.5 }}>{t('On this page')}</Typography>
      <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none', borderLeft: 1, borderColor: 'divider' }}>
        {entries.map(entry => {
          const on = entry.id === current;
          return (
            <li key={entry.id}>
              <Button
                className="h5-settings-index-entry" data-heading={entry.id} title={entry.text} aria-current={on ? 'location' : undefined} onClick={() => press(entry.id)} size="small" fullWidth
                sx={{ justifyContent: 'flex-start', minWidth: 0, ml: '-1px', pl: 1.25, pr: 0.5, borderRadius: 0, borderLeft: 2, borderColor: on ? 'primary.main' : 'transparent', color: on ? 'primary.main' : 'text.secondary', fontSize: sizes.fontSize, fontWeight: 400, textAlign: 'left' }}
              >
                <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.text}</Box>
              </Button>
            </li>
          );
        })}
      </Box>
    </Box>
  );
}
