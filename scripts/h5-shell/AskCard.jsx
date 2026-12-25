import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ListItemButton from '@mui/material/ListItemButton';
import { t } from './common.jsx';
import { DeviceTag } from './TaskDrawer.jsx';
import { safeLink, shortTime } from './attention-model.mjs';
import { ASK_DEFAULT_TEXTS, cardButtons } from './attention-ask-model.mjs';
import { TOUCH } from './theme.mjs';
import { itemText, itemWords } from './keep.mjs';

// An item that needs the person, drawn as a clear ask ("The page" in docs/design/attention-updates.md), in the Needs you sheet and in the Needs you
// group of the T-Attention list: the kind as a label, the title, the session and the time; the whole ask; its detail; one contained button for the
// primary action and text buttons for the rest. Its own numbers are `theme.ask`. Under `theme.ask.narrow` the title takes a line of its own.

const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const clamp = lines => ({ display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' });
const narrowQuery = theme => `@container (max-width: ${theme.ask.narrow - 0.05}px)`;

const askText = (item, text) => (item.source === 'restart' ? itemText(item, text, t) : ASK_DEFAULT_TEXTS.includes(text) ? t(text) : text);

function ActionButton({ button, item, busy, onAction, actionClass }) {
  const link = button.id === 'open_link' ? safeLink(item.link_url) : null;
  return (
    <Button
      className={button.id === 'later' ? `h5-attention-later-button ${actionClass}` : actionClass} data-action={button.action} size="small" variant={button.variant} color={button.color}
      disabled={busy && !['open_session', 'open_link'].includes(button.id)} onClick={event => { event.stopPropagation(); if (!link) onAction(button.id, event); }}
      {...(link ? { component: 'a', href: link.url, ...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {}) } : {})}
      sx={theme => ({
        minWidth: 0, minHeight: theme.ask.button, py: 0, px: 1.5, whiteSpace: 'nowrap', [TOUCH]: { minHeight: theme.ask.tap, minWidth: theme.ask.tap },
        ...(button.quiet ? { color: 'text.secondary' } : {}),
      })}
    >{t(button.label)}</Button>
  );
}

// `openProps`: the props of the button the head and the text are in (class, click, names). `tag`: the device tag of the item's engine. `chip`: the session
// chip. `notes`: small facts beside the title (parent, priority, due date). `lines`: what else the row says (queued, waiting, schedule), under the
// detail. `extra`: more buttons after the ask's own. `retry`: the label of a scheduled task's retry, drawn first and contained (`onAction` gets 'retry'). `actionClass` / `actionsClass`: the classes of the host's buttons.
export function AskCard({ item, ask, openProps, tag, chip, notes, lines, extra, retry, busy, onAction, actionClass, actionsClass, classes }) {
  const title = itemText(item, item.title, t);
  const time = shortTime(item.updated_at);
  const detailClass = ['h5-ask-detail', ask.kind === 'review' ? classes.result : ''].filter(Boolean).join(' ');
  return (
    <Box className="h5-ask" data-ask={ask.kind} sx={{ containerType: 'inline-size', minWidth: 0 }}>
      <ListItemButton {...openProps} sx={{ display: 'block', minWidth: 0, textAlign: 'left', px: 0.5, py: 0.5, borderRadius: 1 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25, minWidth: 0 }}>
          <Box
            component="span" className="h5-ask-label"
            sx={theme => ({
              flex: '0 0 auto', boxSizing: 'border-box', height: theme.ask.label, px: 0.75, border: 1, borderRadius: `${theme.ask.label / 2}px`, display: 'inline-flex', alignItems: 'center',
              fontSize: theme.ask.labelSize, fontWeight: 600, lineHeight: 1, color: ask.kind === 'review' ? 'info.light' : 'warning.light', borderColor: ask.kind === 'review' ? 'info.main' : 'warning.main',
            })}
          >{t(ask.label)}</Box>
          {tag ? <Box component="span" className={classes.engine} sx={{ flex: '0 0 auto', display: 'inline-flex' }}><DeviceTag device={tag} /></Box> : null}
          <Box
            component="span" className={classes.title} translate="no" title={itemWords(item, item.title, t)}
            sx={theme => ({ ...CUT, flex: '1 1 0', typography: 'body2', fontWeight: 500, color: 'text.primary', [narrowQuery(theme)]: { order: 3, flexBasis: '100%' } })}
          >{title}</Box>
          <Box component="span" className="h5-attention-meta h5-ask-meta" sx={theme => ({ flex: '0 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 1, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap', [narrowQuery(theme)]: { flex: '1 1 160px' } })}>
            {notes}
            {chip}
            {time ? <Box component="span" className={classes.time} sx={{ flex: '0 0 auto', ml: 'auto', fontVariantNumeric: 'tabular-nums' }}>{time}</Box> : null}
          </Box>
        </Box>
        <Box className={`h5-ask-text ${classes.text}`} data-kind={ask.kind} translate="no" sx={theme => ({ ...clamp(theme.ask.textLines), mt: 0.25, typography: 'body2', color: 'text.primary' })}>{askText(item, ask.text)}</Box>
        {ask.detail ? (
          <Box
            className={detailClass} data-detail={ask.detail_kind} translate="no" title={ask.detail}
            sx={theme => (ask.detail_kind === 'command'
              ? { ...clamp(theme.ask.detailLines), width: 'fit-content', maxWidth: '100%', boxSizing: 'border-box', mt: 0.5, px: 1, py: 0.25, borderRadius: 1, bgcolor: theme.ask.code, typography: 'caption', fontFamily: theme.ask.mono, color: 'text.primary', wordBreak: 'break-all' }
              : { ...clamp(theme.ask.detailLines), mt: 0.25, typography: 'caption', color: 'text.secondary' })}
          >{itemText(item, ask.detail, t)}</Box>
        ) : null}
        {lines}
      </ListItemButton>
      <Box className={`h5-ask-actions ${actionsClass}`} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 0.5 }}>
        {cardButtons(ask, retry).map(button => <ActionButton key={button.id} button={button} item={item} busy={busy} onAction={onAction} actionClass={actionClass} />)}
        {extra}
      </Box>
    </Box>
  );
}
