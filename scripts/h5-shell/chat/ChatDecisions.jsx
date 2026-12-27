// "Decisions that wait for the person" on the page (docs/design/claude-chat-decisions.md, "The page"): the block at the place of the question in the
// conversation, the strip on the input box and the list of the open ones it opens (a phone's bottom sheet, a panel over a computer's column). The pure
// rules are in decision-model.mjs; what the buttons do is the caller's (`actions`: answer(decision, option), other(decision), drop(decision),
// jump(decision)).
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import GlobalStyles from '@mui/material/GlobalStyles';
import IconButton from '@mui/material/IconButton';
import { BottomSheet } from '../BottomSheet.jsx';
import { Reveal, keep, named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { sinceWords } from '../ago.mjs';
import { CHAT_TEXT, SIDE_BY_SIDE, TOUCH } from '../theme.mjs';
import { column } from './ChatList.jsx';
import { fitsLine, optionOrder } from './decision-model.mjs';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
// In touch input mode a button is drawn smaller than its tap area, which reaches `up` above and `down` below it.
const reach = (up, down) => ({ '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: -up, bottom: -down } });
const sized = height => theme => ({ position: 'relative', flex: '0 0 auto', height, minHeight: height, minWidth: 44, px: 1.25, py: 0, lineHeight: 1, whiteSpace: 'nowrap', [TOUCH]: { minHeight: height, ...reach((44 - height) / 2, (44 - height) / 2) } });
const block = theme => sized(theme.chat.decision.button)(theme);
const PLAIN = { color: 'text.secondary', fontWeight: 400 };

const dot = theme => ({ flex: '0 0 auto', width: 8, height: 8, borderRadius: '50%', bgcolor: theme.chat.decision.dot, boxShadow: `0 0 0 2px ${theme.palette.notice.main}` });
const label = theme => ({ flex: '0 0 auto', color: theme.chat.decision.text, fontWeight: 600 });

// What became of a settled decision, as words.
function outcome(decision) {
  if (decision.state === 'dropped') return t('Dropped');
  if (decision.state === 'closed') return t('No longer needed');
  const answer = decision.answer || {};
  if (answer.option !== null && answer.option !== undefined && decision.options[answer.option]) return tfill('Chose {1}', keep(decision.options[answer.option].label));
  return answer.text ? tfill('Answered: {1}', keep(answer.text)) : t('Answered in the chat');
}

// Claude's own words: never translated, and wrapped wherever they must be.
const Words = ({ children, sx }) => <Box translate="no" sx={[{ overflowWrap: 'anywhere' }, ...[sx].flat()]}>{children}</Box>;

// The block at the place of the call: a rule at the left, no card. `decision.unknown`: the engine does not keep it any more.
export function DecisionBlock({ decision, actions }) {
  const open = !decision.unknown && decision.state === 'open';
  return (
    <Box className="h5-chat-decision" data-state={decision.unknown ? 'unknown' : decision.state} data-decision={decision.id} sx={theme => ({
      my: 0.5, pl: 1.25, py: 0.25, borderLeft: '2px solid', borderColor: open ? theme.chat.decision.dot : theme.palette.divider, typography: 'chat', color: open ? 'text.primary' : 'text.secondary',
      '&[data-jumped]': { bgcolor: 'action.selected' },
    })}>
      <Box sx={theme => ({ display: 'flex', gap: 1, fontSize: theme.chat.decision.label, lineHeight: '18px', fontWeight: 500, color: open ? theme.chat.decision.text : 'text.disabled', minWidth: 0 })}>
        <Box component="span" sx={{ flex: '0 0 auto' }}>{t(open ? 'To decide' : decision.unknown ? 'Decision' : decision.state === 'dropped' || decision.state === 'closed' ? 'Nothing to decide' : 'Decided')}</Box>
        {open && decision.going_with !== null && decision.options[decision.going_with] ? <Box component="span" sx={{ color: 'text.disabled', fontWeight: 400, ...ELLIPSIS }}>{tfill('Went on with “{1}”', keep(decision.options[decision.going_with].label))}</Box> : null}
      </Box>
      <Words sx={{ mt: 0.25, mb: open ? 0.75 : 0 }}>{decision.question}</Words>
      {open ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.5, rowGap: 0.5, mb: 0.75, [TOUCH]: { rowGap: 2, mb: 1 } }}>
          {optionOrder(decision).map(index => (
            <Button key={index} size="small" className="h5-chat-decision-option" data-option={index} variant={index === decision.recommended ? 'contained' : 'text'} title={decision.options[index].consequence} onClick={() => actions.answer(decision, index)} sx={block}>
              <span translate="no">{decision.options[index].label}</span>
              {index === decision.recommended ? <Box component="span" sx={{ ml: 0.75, fontSize: 11, fontWeight: 400, opacity: 0.75 }}>{t('Suggested')}</Box> : null}
            </Button>
          ))}
          <Button size="small" color="inherit" className="h5-chat-decision-other" onClick={() => actions.other(decision)} sx={[block, PLAIN]}>{t('Other…')}</Button>
          <Button size="small" color="inherit" className="h5-chat-decision-drop" onClick={() => actions.drop(decision)} sx={[block, PLAIN]}>{t('Not needed')}</Button>
        </Box>
      ) : decision.unknown ? null : (
        <Box sx={{ fontSize: 12, overflowWrap: 'anywhere' }}>{outcome(decision)}{decision.note ? <Box component="span" translate="no">{` · ${decision.note}`}</Box> : null}</Box>
      )}
    </Box>
  );
}

// One open decision of the list, with all it says.
function Item({ decision, actions, canJump }) {
  const ref = theme => ({ px: 2, [theme.breakpoints.up('md')]: { px: 1.5 } });
  return (
    <Box className="h5-chat-decision-item" data-decision={decision.id} sx={{ pt: 1, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}>
      <Box sx={[ref, { display: 'flex', gap: 1, alignItems: 'baseline' }]}>
        <Words sx={{ flex: '1 1 auto', fontWeight: 500, fontSize: 14 }}>{decision.question}</Words>
        <Box component="span" sx={{ flex: '0 0 auto', fontSize: 11, color: 'text.disabled' }}>{sinceWords(decision.created_at, t)}</Box>
      </Box>
      {decision.reason ? <Words sx={[ref, { fontSize: 12, color: 'text.secondary' }]}>{decision.reason}</Words> : null}
      {optionOrder(decision).map(index => (
        <ButtonBase key={index} className="h5-chat-decision-option" data-option={index} onClick={() => actions.answer(decision, index)}
          sx={[ref, { display: 'flex', width: '100%', justifyContent: 'flex-start', gap: 1.25, textAlign: 'left', minHeight: 32, py: 0.5, [TOUCH]: { minHeight: 44 }, '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }]}>
          <Box component="span" translate="no" sx={{ flex: '0 0 auto', minWidth: '2.4em', maxWidth: '45%', fontSize: 13, fontWeight: 600, color: 'primary.main', overflowWrap: 'anywhere' }}>{decision.options[index].label}</Box>
          {index === decision.recommended ? <Box component="span" sx={{ flex: '0 0 auto', fontSize: 11, lineHeight: '16px', px: 0.75, borderRadius: 1, bgcolor: 'primary.main', color: 'primary.contrastText' }}>{t('Suggested')}</Box> : null}
          <Box component="span" translate="no" sx={{ flex: '1 1 0', minWidth: 0, fontSize: 12, color: 'text.secondary', overflowWrap: 'anywhere' }}>{decision.options[index].consequence}</Box>
        </ButtonBase>
      ))}
      {decision.going_with !== null && decision.options[decision.going_with] ? <Box sx={[ref, { fontSize: 12, color: 'text.disabled' }]}>{tfill('Went on with “{1}”', keep(decision.options[decision.going_with].label))}</Box> : null}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 1, minHeight: 36, [TOUCH]: { minHeight: 44 } }}>
        {canJump(decision) ? <Button size="small" className="h5-chat-decision-jump" onClick={() => actions.jump(decision)} sx={block}>{t('Jump to the question')}</Button> : null}
        <Button size="small" color="inherit" className="h5-chat-decision-other" onClick={() => actions.other(decision)} sx={[block, PLAIN, { ml: 'auto' }]}>{t('Other…')}</Button>
        <Button size="small" color="inherit" className="h5-chat-decision-drop" onClick={() => actions.drop(decision)} sx={[block, PLAIN]}>{t('Not needed')}</Button>
      </Box>
    </Box>
  );
}

const title = count => (
  <>
    <Box component="span" aria-hidden="true" sx={dot} />
    <span>{`${t('To decide')} ${count}`}</span>
  </>
);

// The list on a computer: over the strip, as wide as the column; it takes nothing of the conversation's room. Escape and a press outside close it.
function Panel({ open, height, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const key = event => { if (event.key !== 'Escape') return; event.preventDefault(); event.stopPropagation(); onClose(); };
    const press = event => { if (!ref.current.contains(event.target) && !event.target.closest('.h5-chat-strip, .MuiSnackbar-root, #h5-notices-host')) onClose(); };
    window.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', press, true);
    if (!ref.current.contains(document.activeElement)) ref.current.focus({ preventScroll: true });
    return () => { window.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', press, true); };
  }, [onClose]);
  return (
    <Box ref={ref} className="h5-chat-decisions" role="dialog" aria-label={t('To decide')} tabIndex={-1} sx={theme => ({
      display: 'flex', flexDirection: 'column', maxHeight: Math.max(120, Math.min(theme.chat.decision.list, height - 56)), bgcolor: theme.chat.bubble, border: 1, borderColor: theme.chat.line,
      borderRadius: `${theme.chat.radius.inner}px`, boxShadow: theme.shadows[8], outline: 'none', textAlign: 'left',
    })}>
      <Box sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, height: 40, pl: 1.5, pr: 1, borderBottom: 1, borderColor: 'divider', fontSize: 13, fontWeight: 600 }}>
        {title(open.length)}
        <Box component="span" sx={{ ml: 'auto', fontSize: 12, fontWeight: 400, color: 'text.disabled' }}>{t('Esc closes')}</Box>
        <IconButton size="small" className="h5-chat-decisions-close" {...named(t('Close'))} onClick={onClose}><Icon name="close" size={16} /></IconButton>
      </Box>
      <Box sx={{ minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain' }}>{children}</Box>
    </Box>
  );
}

// The pinned part: the strip on the input box and the list it opens. `open`: the open decisions, newest first. `request`: a request card stands under
// the strip, which then is a row of its own. `sheet`: the list is a bottom sheet (a phone). `viewHeight`: the room of the chat, for the panel.
export function DecisionStrip({ open, request, sheet, viewHeight, actions, canJump }) {
  const [shown, setShown] = useState(false);
  const count = open.length;
  // The list closes with the last open one.
  useEffect(() => { if (!count) setShown(false); }, [count]);
  const newest = open[0];
  const inline = fitsLine(open);
  const close = useRef(() => setShown(false)).current;
  // The list goes first: what the button does may move the conversation or take the focus to the input box.
  const listed = {
    answer: actions.answer,
    drop: actions.drop,
    other: decision => { setShown(false); actions.other(decision); },
    jump: decision => { setShown(false); actions.jump(decision); },
  };
  const items = open.map(decision => <Item key={decision.id} decision={decision} actions={listed} canJump={canJump} />);
  return (
    <>
      {/* On the input box nothing stands between the two: the bar gives up its room above the box. */}
      {count && !request ? <GlobalStyles styles={{ 'html:has(.h5-chat-strip[data-attached]) #h5-bottom[data-chat]': { paddingTop: '0 !important' } }} /> : null}
      <Reveal in={count > 0} unmountOnExit sx={{ flex: '0 0 auto', position: 'relative', zIndex: 2 }}>
        {newest ? (
          <Box className="h5-chat-strip" data-attached={!request || undefined} data-count={count} sx={theme => ({ ...column(theme), px: `${theme.chat.box.requestSide}px`, [TOUCH]: { px: `${theme.chat.box.requestSide}px` }, [theme.breakpoints.up('sm')]: { px: '28px' }, position: 'relative' })}>
            {shown && !sheet ? (
              <Box sx={theme => ({ position: 'absolute', left: theme.spacing(3.5), right: theme.spacing(3.5), bottom: 'calc(100% + 4px)' })}>
                <Reveal in unmountOnExit><Panel open={open} height={viewHeight} onClose={close}>{items}</Panel></Reveal>
              </Box>
            ) : null}
            <Box sx={[theme => ({
              display: 'flex', alignItems: 'center', gap: 1, height: theme.chat.decision.strip, pl: 1.25, pr: 0.5, bgcolor: theme.chat.card, border: 1, borderColor: theme.chat.line,
              ...(request ? { borderRadius: `${theme.chat.radius.inner}px`, mb: 1 } : { borderBottom: 0, borderRadius: `${theme.chat.decision.radius}px ${theme.chat.decision.radius}px 0 0` }),
              ...CHAT_TEXT, [TOUCH]: { height: theme.chat.decision.stripTouch, ...CHAT_TEXT[TOUCH] },
            }), SIDE_BY_SIDE]}>
              <ButtonBase className="h5-chat-strip-open" aria-expanded={shown} aria-haspopup="dialog" title={newest.question} onClick={() => setShown(value => !value)}
                sx={{ flex: '1 1 0', minWidth: 0, alignSelf: 'stretch', justifyContent: 'flex-start', gap: 1, position: 'relative', font: 'inherit', textAlign: 'left', [TOUCH]: reach(9, 0) }}>
                <Box component="span" aria-hidden="true" sx={dot} />
                {inline ? null : <Box component="span" sx={label}>{count > 1 ? `${t('To decide')} ${count}` : t('To decide')}</Box>}
                <Box component="span" translate="no" sx={{ flex: '1 1 0', ...ELLIPSIS }}>{newest.question}</Box>
              </ButtonBase>
              {inline ? optionOrder(newest).map(index => (
                <Button key={index} size="small" className="h5-chat-decision-option" data-option={index} variant={index === newest.recommended ? 'contained' : 'text'} title={newest.options[index].consequence} onClick={() => actions.answer(newest, index)}
                  sx={theme => {
                    const { stripButton, stripButtonTouch, stripTouch } = theme.chat.decision;
                    const above = 44 - (stripTouch + stripButtonTouch) / 2;
                    return { position: 'relative', flex: '0 0 auto', minWidth: 32, height: stripButton, minHeight: stripButton, px: 1, py: 0, fontSize: 12, lineHeight: 1, whiteSpace: 'nowrap', [TOUCH]: { minHeight: stripButtonTouch, height: stripButtonTouch, ...reach(above, (stripTouch - stripButtonTouch) / 2) } };
                  }}>
                  <span translate="no">{newest.options[index].label}</span>
                </Button>
              )) : null}
              <IconButton size="small" className="h5-chat-strip-list" aria-expanded={shown} {...named(t('Show the open questions'))} onClick={() => setShown(value => !value)}
                sx={{ flex: '0 0 auto', width: 32, alignSelf: 'stretch', borderRadius: 1, color: 'text.secondary', [TOUCH]: { width: 32, minWidth: 32, height: 'auto', minHeight: 0, ...reach(9, 0) } }}>
                <Icon name="chevronUp" size={16} />
              </IconButton>
            </Box>
          </Box>
        ) : null}
      </Reveal>
      {sheet ? (
        <BottomSheet open={shown && count > 0} onClose={close} disableRestoreFocus slotProps={{ paper: { className: 'h5-chat-decisions', 'aria-label': t('To decide'), sx: theme => ({ maxHeight: theme.chat.decision.listPhone, bgcolor: theme.chat.code, backgroundImage: 'none', display: 'flex', flexDirection: 'column' }) } }}>
          <Box sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, px: 2, pb: 1, borderBottom: 1, borderColor: 'divider', typography: 'subtitle1', fontWeight: 500 }}>{title(count)}</Box>
          <Box sx={{ minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', pb: 'calc(8px + env(safe-area-inset-bottom))' }}>{items}</Box>
        </BottomSheet>
      ) : null}
    </>
  );
}
