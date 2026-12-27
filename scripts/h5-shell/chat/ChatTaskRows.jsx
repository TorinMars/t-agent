// The rows of the background tasks under the two rows of a Claude chat ("Background task rows" in docs/design/claude-chat-page.md), as Claude Code
// shows them in a terminal: a mark, the type, what it does and the time it has run; a sub-agent its tokens, a monitor how long ago its last event
// came. Each row is a button that opens the panel on its task.
import { useCallback, useLayoutEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { useTheme } from '@mui/material/styles';
import { keep, t, tfill } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { giveWay } from './chat-format.mjs';
import { Since } from './Since.jsx';

const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const SINCE = { fontSize: 'inherit', color: 'inherit', fontVariantNumeric: 'tabular-nums' };

// `least`: the room below which a cut description makes the row give something up.
function fitTaskRows(node, least) {
  const rows = [...node.querySelectorAll('[data-kind]')];
  const { bare, narrow } = giveWay(rows.map(row => row.dataset.kind), state => {
    node.toggleAttribute('data-narrow', state.narrow);
    rows.forEach((row, index) => row.toggleAttribute('data-bare', state.bare.has(index)));
    return rows.flatMap((row, index) => {
      const words = row.querySelector('.h5-chat-task-words');
      return words.clientWidth < least && words.scrollWidth > words.clientWidth ? [index] : [];
    });
  });
  node.toggleAttribute('data-narrow', narrow);
  rows.forEach((row, index) => row.toggleAttribute('data-bare', bare.has(index)));
}

const rowSx = last => theme => {
  const { hover } = theme.chat.taskRows;
  return {
    display: 'grid', gridColumn: '1 / -1', gridTemplateColumns: 'subgrid', alignItems: 'center', justifyItems: 'stretch', textAlign: 'left', height: 'var(--h5-ib-row, 18px)', minWidth: 0, p: 0, m: 0,
    font: 'inherit', letterSpacing: 0, color: 'inherit', borderRadius: '4px', whiteSpace: 'nowrap',
    '@media (hover: hover)': { '&:hover': { bgcolor: hover, color: 'text.primary' } }, '&[data-selected]': { bgcolor: hover, color: 'text.primary' },
    '&.Mui-focusVisible': { outline: `1px solid ${theme.palette.primary.main}`, outlineOffset: -1 },
    // A finger's band is the row itself (under 44px: the rows stand close over each other); the last one reaches the bottom of the page's area.
    [TOUCH]: { minHeight: 0, ...(last ? { position: 'relative', overflow: 'visible', '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: 0, bottom: 'calc(var(--h5-chat-foot, 8px) * -1)' } } : null) },
  };
};

export function ChatTaskRows({ rows, more, selected, words, onTask }) {
  const node = useRef(null);
  const size = useTheme().chat.taskRows;
  const fit = useCallback(() => { if (node.current) fitTaskRows(node.current, size.least); }, [size.least]);
  useLayoutEffect(() => {
    fit();
    if (!node.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(node.current);
    return () => observer.disconnect();
  }, [fit, rows.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(fit);
  const ago = useCallback(time => ` \u00b7 ${tfill('event {1} ago', time)}`, []);
  if (!rows.length) return null;
  return (
    <Box ref={node} className="h5-chat-taskrows" sx={{ display: 'grid', gridTemplateColumns: `${size.mark}px fit-content(${size.type}ch) minmax(0, 1fr)`, '&[data-narrow]': { gridTemplateColumns: `${size.mark}px fit-content(${size.typeNarrow}ch) minmax(0, 1fr)` } }}>
      {rows.map((row, index) => (
        <ButtonBase key={row.key} className="h5-chat-taskrow" data-kind={row.kind} data-key={row.key} data-selected={selected === row.key ? '' : undefined} aria-haspopup="dialog" translate="no"
          title={[row.type, keep(row.description)].filter(Boolean).join(' \u00b7 ')} onClick={() => onTask(row.key)} sx={rowSx(!more && index === rows.length - 1)}>
          <Box component="span" aria-hidden="true" sx={theme => ({ width: theme.chat.taskRows.dot, height: theme.chat.taskRows.dot, boxSizing: 'border-box', border: '1px solid currentColor', borderRadius: '50%' })} />
          <Box component="span" className="h5-chat-task-type" sx={theme => ({ ...CUT, pr: '1ch', color: theme.chat.taskRows.name })}>{row.type}</Box>
          <Box component="span" sx={{ display: 'flex', gap: '1ch', minWidth: 0 }}>
            <Box component="span" className="h5-chat-task-words" sx={{ ...CUT, flex: '1 1 auto' }}>{row.description}</Box>
            <Box component="span" sx={{ flex: '0 0 auto', display: 'flex', whiteSpace: 'pre' }}>
              <Since at={row.startedAt} sx={SINCE} />
              <Box component="span" className="h5-chat-task-extra" sx={theme => ({ display: 'flex', color: theme.chat.taskRows.extra, '[data-bare] &': { display: 'none' } })}>
                {row.tokens ? ` \u00b7 \u2193 ${row.tokens}${words ? ' tokens' : ''}` : null}
                {row.lastEventAt ? <Since at={row.lastEventAt} format={ago} sx={SINCE} /> : null}
              </Box>
            </Box>
          </Box>
        </ButtonBase>
      ))}
      {more ? (
        <ButtonBase className="h5-chat-taskmore" aria-haspopup="dialog" onClick={() => onTask(null)} sx={rowSx(true)}>
          <Box component="span" />
          <Box component="span" sx={theme => ({ gridColumn: '2 / -1', color: theme.chat.taskRows.extra })}>{tfill('+{1} more', more)}</Box>
        </ButtonBase>
      ) : null}
    </Box>
  );
}
