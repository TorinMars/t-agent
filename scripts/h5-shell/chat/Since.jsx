// The time something has run, ticking: one timer for the whole view, which runs only while such a time is on the screen (rows that are scrolled
// away are not drawn). The tick changes the text and nothing else.
import { useCallback, useRef } from 'react';
import Box from '@mui/material/Box';
import { t } from '../common.jsx';
import { duration } from './chat-format.mjs';

const shown = new Map(); // node -> the time it counts from
let timer = 0;
const write = (node, at) => {
  const words = duration(Math.max(0, Date.now() - at), t);
  if (node.textContent !== words) node.textContent = words;
};
const tick = () => { for (const [node, at] of shown) write(node, at); };

export function Since({ at, className = '', sx }) {
  const node = useRef(null);
  const ref = useCallback(element => {
    if (element) { node.current = element; shown.set(element, at); write(element, at); } else shown.delete(node.current);
    if (shown.size && !timer) timer = setInterval(tick, 1000);
    else if (!shown.size && timer) { clearInterval(timer); timer = 0; }
  }, [at]);
  if (!at) return null;
  return <Box component="span" ref={ref} className={`h5-chat-since ${className}`} translate="no" sx={{ flex: '0 0 auto', fontSize: 12, color: 'text.disabled', ...sx }} />;
}
