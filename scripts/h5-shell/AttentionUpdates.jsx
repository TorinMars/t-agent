import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { Reveal, t, keep } from './common.jsx';
import { safeLink } from './attention-model.mjs';
import { firstLine, hasOlder, updateTime } from './attention-updates-model.mjs';
import { PANEL_CONTENT_WIDTH } from './TopLayer.jsx';
import { DENSE_SIZES, TOUCH } from './theme.mjs';

// The Updates view of T-Attention: what agent sessions sent with `tcli notify`, newest first, one dense line a message with a pointer and two lines in
// touch input mode ("The page" in docs/design/attention-updates.md). A click or Enter opens a message in place, which marks it read; the one that was
// open closes. The list is the store's `attention.updates` (attention-feed.mjs).

const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const SENDER_WIDTH = 180;
const language = () => (typeof I18n !== 'undefined' ? I18n.get() : 'en');

function UpdateRow({ entry, open, onToggle, dense }) {
  const link = safeLink(entry.link);
  const from = (entry.from && entry.from.name) || '';
  const line = firstLine(entry.text);
  const time = updateTime(entry.at, new Date(), language());
  // A line T-Agent wrote itself is translated; what an agent sent is shown as it is.
  const title = from === 'T-Attention steward' && entry.title ? t(entry.title) : entry.title;
  const dot = <Box component="span" className="h5-update-dot" aria-hidden="true" sx={{ flex: '0 0 auto', width: 8, height: 8, borderRadius: '50%', bgcolor: entry.read ? 'transparent' : 'primary.main' }} />;
  const urgent = entry.level === 'urgent' ? <Box component="span" className="h5-update-urgent" sx={{ flex: '0 0 auto', typography: 'caption', fontWeight: 600, color: 'warning.light' }}>{t('Urgent')}</Box> : null;
  const sender = <Box component="span" className="h5-update-from" translate="no" title={from} sx={{ ...CUT, flex: '0 1 auto', maxWidth: SENDER_WIDTH, typography: 'caption', color: 'primary.light' }}>{from}</Box>;
  const when = <Box component="span" className="h5-update-time" sx={{ flex: '0 0 auto', typography: 'caption', color: 'text.secondary', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', ...(dense ? { minWidth: 88 } : {}) }}>{time}</Box>;
  const head = (
    <>
      {entry.title ? <Box component="span" className="h5-update-title" translate="no" sx={{ ...CUT, flex: '0 1 auto', maxWidth: '100%', fontWeight: 500, color: 'text.primary' }}>{title}</Box> : null}
      {entry.title && (!dense || open) ? null : <Box component="span" className="h5-update-line" translate="no" sx={{ ...CUT, flex: '1 1 0', color: 'text.secondary' }}>{line}</Box>}
    </>
  );
  return (
    <Box component="li" className="h5-update-row" data-id={entry.id} data-read={entry.read ? 'true' : 'false'} data-open={open ? 'true' : undefined} sx={{ listStyle: 'none', borderBottom: 1, borderColor: 'divider' }}>
      <ButtonBase
        className="h5-update-open" aria-expanded={open} onClick={() => onToggle(entry)}
        sx={{
          width: '100%', boxSizing: 'border-box', textAlign: 'left', px: 2, typography: 'body2', display: 'flex', gap: 1,
          ...(dense ? { height: DENSE_SIZES.row, alignItems: 'center' } : { minHeight: 44, py: 0.75, alignItems: 'flex-start' }),
          '&:hover': { bgcolor: 'action.hover' }, '&.Mui-focusVisible': { bgcolor: 'action.focus' },
        }}
      >
        {dense ? (
          <>
            {dot}
            <Box component="span" sx={{ flex: '1 1 0', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 1 }}>
              {when}<Box component="span" sx={{ flex: `0 0 ${SENDER_WIDTH}px`, minWidth: 0, display: 'flex' }}>{sender}</Box>{urgent}{head}
            </Box>
          </>
        ) : (
          <>
            <Box component="span" sx={{ flex: '0 0 auto', display: 'inline-flex', mt: '6px' }}>{dot}</Box>
            <Box component="span" sx={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <Box component="span" sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }}>{when}{sender}{urgent}</Box>
              <Box component="span" sx={{ display: 'flex', gap: 0.75, minWidth: 0 }}>{head}</Box>
              {entry.title && !open ? <Box component="span" className="h5-update-second" translate="no" sx={{ ...CUT, typography: 'body2', color: 'text.secondary' }}>{line}</Box> : null}
            </Box>
          </>
        )}
      </ButtonBase>
      <Reveal in={open} unmountOnExit className="h5-update-body">
        <Box sx={{ pl: 4, pr: 2, pt: 0.5, pb: 1 }}>
          <Box className="h5-update-text" translate="no" sx={{ typography: 'body2', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{entry.text}</Box>
          <Box className="h5-update-sender" sx={{ mt: 0.5, typography: 'caption', color: 'text.secondary', overflowWrap: 'anywhere' }}>
            {[from ? keep(from) : '', entry.from && entry.from.engine_name ? keep(entry.from.engine_name) : '', new Date(entry.at).toLocaleString()].filter(Boolean).join(' \u00b7 ')}
          </Box>
          {link ? (
            <Button className="h5-update-link" component="a" href={link.url} {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})} size="small" sx={{ mt: 0.5, ml: -0.5, minHeight: DENSE_SIZES.button, [TOUCH]: { minHeight: 44 } }}>{t('Open link')}</Button>
          ) : null}
        </Box>
      </Reveal>
    </Box>
  );
}

// `updates`: `attention.updates`; `actions`: ui.actions.
export function AttentionUpdates({ updates, actions, dense }) {
  const [openId, setOpenId] = useState(null);
  const scroller = useRef(null);
  const before = useRef({ first: null, height: 0 });
  useEffect(() => {
    actions.attentionUpdatesWatch(true);
    return () => actions.attentionUpdatesWatch(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once while the view is shown
  // New messages come on top: what the person is reading stays where it is.
  const items = updates.items;
  const first = items.length ? items[0].id : null;
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (before.current.first !== null && first !== before.current.first && node.scrollTop > 0) node.scrollTop += node.scrollHeight - before.current.height;
    before.current = { first, height: node.scrollHeight };
  });
  const toggle = entry => {
    setOpenId(current => (current === entry.id ? null : entry.id));
    if (openId !== entry.id && !entry.read) void actions.attentionUpdatesRead([entry.id]);
  };
  const failed = updates.status === 'error';
  return (
    <Box id="h5-attention-updates" ref={scroller} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowAnchor: 'none', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', pb: 2, '@media (min-width: 900px)': { '& > *': { maxWidth: PANEL_CONTENT_WIDTH } } }}>
      {updates.unread > 0 ? (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', px: 1, py: dense ? 0.25 : 0 }}>
          <Button id="h5-attention-updates-read-all" size="small" onClick={() => void actions.attentionUpdatesRead('all')} sx={{ minHeight: DENSE_SIZES.button, [TOUCH]: { minHeight: 44 } }}>{t('Mark all read')}</Button>
        </Box>
      ) : null}
      {failed ? (
        <Box id="h5-attention-updates-error" role="status" sx={{ px: 3, py: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">{t(updates.offline || 'Could not read the updates')}</Typography>
          <Button id="h5-attention-updates-retry" variant="outlined" size="small" sx={{ mt: 1.5, [TOUCH]: { minHeight: 44 } }} onClick={() => void actions.attentionUpdatesLoad()}>{t('Try again')}</Button>
        </Box>
      ) : null}
      {updates.status === 'ready' && !items.length ? (
        <Box id="h5-attention-updates-empty" role="status" sx={{ px: 3, py: 6, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 360, mx: 'auto' }}>{t('No updates yet. What agent sessions send with tcli notify is kept here for 7 days.')}</Typography>
        </Box>
      ) : null}
      {updates.status === 'loading' && !items.length ? <Box role="status" sx={{ px: 2, py: 1, typography: 'body2', color: 'text.secondary' }}>{t('Loading\u2026')}</Box> : null}
      {items.length ? (
        <Box component="ul" id="h5-attention-updates-list" aria-label={t('Updates')} sx={{ m: 0, p: 0, borderTop: 1, borderColor: 'divider' }}>
          {items.map(entry => <UpdateRow key={entry.id} entry={entry} dense={dense} open={openId === entry.id} onToggle={toggle} />)}
        </Box>
      ) : null}
      {hasOlder(updates) ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 0.5 }}>
          <Button id="h5-attention-updates-older" size="small" onClick={() => void actions.attentionUpdatesOlder()} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Show older')}</Button>
        </Box>
      ) : null}
    </Box>
  );
}
