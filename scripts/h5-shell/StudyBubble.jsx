// The study bubble of the mouse handle ("The bubble" in docs/design/study-spelling.md): next to the handle, on the notice material, the Chinese meaning and the
// phonetic of a word, one slot for each letter and the word's own letters as tiles in a random order. It only draws what study-session.mjs holds (the round,
// the answers, the haptics are there), so it can be closed and opened again at the same word. Part of the mouse ball's chunk (MouseBall.jsx).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import './learn-icons.mjs';
import { intervalParts } from './learn-progress.mjs';
import { DURATION, EASING, play } from './motion.mjs';
import { BUBBLE, TILE, bubbleHeight, placeBubble, slotLayout, tileRows } from './study-layout.mjs';
import { MAX_WRONG, ROUND_SIZE, advance, firstTry, gradeOf, isFinished, lettersLeft, meaningOf, canUndo, needsTap } from './study-round-model.mjs';
import { viewOf } from './study-session.mjs';

const spanText = ms => { const parts = intervalParts(ms); return parts ? tfill(parts[0], parts[1]) : ''; };
const GRADE_TEXT = { good: 'Good', hard: 'Hard', again: 'Again' };
const GRADE_COLOR = { good: 'success', hard: 'warning', again: 'error' };

// The dots of the round: one for each word, coloured by its result (green good, amber hard, red again), the word being played in the primary colour.
function Dots({ dots }) {
  return (
    <Box className="h5-study-dots" aria-hidden="true" sx={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
      {dots.map((dot, index) => (
        <Box key={index} component="i" data-dot={dot.state === 'done' ? dot.grade : dot.state}
          sx={theme => ({
            width: 8, height: 8, borderRadius: '4px', boxSizing: 'border-box', border: '1px solid transparent', bgcolor: alpha(theme.palette.common.white, 0.3),
            '&[data-dot="current"]': { bgcolor: 'primary.main' }, '&[data-dot="good"]': { bgcolor: 'success.main' }, '&[data-dot="hard"]': { bgcolor: 'warning.main' },
            '&[data-dot="again"]': { bgcolor: 'error.main' }, '&[data-dot="left"]': { bgcolor: 'transparent', borderColor: alpha(theme.palette.common.white, 0.5) },
          })} />
      ))}
    </Box>
  );
}

// The slots of the word, on one line (two balanced lines for a long one): a letter once it is placed, the hyphen, apostrophe or space already in place; green
// when the word is done, red where the answer is shown.
function Slots({ word }) {
  const layout = slotLayout(word.slots.length);
  let letter = -1;
  const cells = word.slots.map((slot, index) => {
    if (slot.fixed) return { key: index, ch: slot.ch, fixed: true, label: slot.ch === ' ' ? t('space') : slot.ch };
    letter += 1;
    const placed = word.placed[letter];
    const shown = placed ? word.tiles.find(tile => tile.id === placed.tile).ch : word.status === 'revealed' ? slot.ch.toLowerCase() : '';
    return { key: index, ch: shown, index: letter, miss: !placed && word.status === 'revealed', hinted: Boolean(placed && placed.hinted), active: !isFinished(word) && letter === word.placed.length, last: placed && letter === word.placed.length - 1 };
  });
  let at = 0;
  const lines = layout.rows.map(count => { const row = cells.slice(at, at + count); at += count; return row; });
  return (
    <Box id="h5-study-slots" role="list" aria-label={tfill(t('Word with {1} letters'), word.slots.filter(slot => !slot.fixed).length)} data-state={word.status}
      sx={theme => ({
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px', '--h5-slot': `${layout.slot}px`, '--h5-slot-font': `${layout.font}px`, '--h5-slot-gap': `${layout.gap}px`,
        '& .h5-study-row': { display: 'flex', justifyContent: 'center', gap: 'var(--h5-slot-gap)' },
        '& .h5-study-slot': {
          width: 'var(--h5-slot)', height: layout.height, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '4px', p: 0,
          border: `1px solid ${theme.palette.divider}`, bgcolor: alpha(theme.palette.common.white, 0.06), color: 'text.primary', fontSize: 'var(--h5-slot-font)', fontWeight: 500,
          lineHeight: 1, minWidth: 0, font: 'inherit', fontFamily: theme.typography.fontFamily,
        },
        '& .h5-study-slot[data-active]': { borderColor: 'primary.main', borderWidth: 2 },
        '& .h5-study-slot[data-fixed]': { border: 'none', bgcolor: 'transparent', color: 'text.secondary', width: `calc(var(--h5-slot) * 0.6)` },
        '& .h5-study-slot[data-hinted]': { color: 'warning.main' },
        '& .h5-study-slot[data-miss]': { color: 'error.main', borderColor: 'error.main' },
        '&[data-state="done"] .h5-study-slot:not([data-fixed])': { borderColor: 'success.main', color: 'success.light', bgcolor: alpha(theme.palette.success.main, 0.14) },
        '&[data-state="revealed"] .h5-study-slot:not([data-fixed]):not([data-miss])': { borderColor: 'error.main' },
        '& button.h5-study-slot': { cursor: 'pointer', color: 'text.primary', fontFamily: theme.typography.fontFamily },
      })}>
      {lines.map((row, rowIndex) => (
        <Box key={rowIndex} className="h5-study-row" role="presentation">
          {row.map(cell => {
            const props = { className: 'h5-study-slot', key: cell.key, 'data-fixed': cell.fixed ? '' : undefined, 'data-active': cell.active ? '' : undefined, 'data-miss': cell.miss ? '' : undefined, 'data-hinted': cell.hinted ? '' : undefined };
            if (cell.last && canUndo(word)) {
              return <button type="button" {...props} role="listitem" aria-label={tfill(t('Letter {1}: {2}. Take it back'), cell.index + 1, cell.ch)} onClick={word.onUndo}>{cell.ch}</button>;
            }
            const label = cell.fixed ? cell.label : cell.ch ? tfill(t('Letter {1}: {2}'), cell.index + 1, cell.ch) : tfill(t('Letter {1}: empty'), cell.index + 1);
            return <span {...props} role="listitem" aria-label={label}>{cell.ch}</span>;
          })}
        </Box>
      ))}
    </Box>
  );
}

// The tiles: the word's own letters in a random order, at least 44 x 44 px, in rows of at most six; a used tile is dimmed; the dashed tile takes the last letter back.
function Tiles({ word, session, wrongRef }) {
  const used = new Set(word.placed.map(item => item.tile));
  const { rows, tile } = tileRows(word.tiles.length + 1);
  const finished = isFinished(word);
  let at = 0;
  const all = [...word.tiles.map(item => ({ item })), { back: true }];
  const lines = rows.map(count => { const row = all.slice(at, at + count); at += count; return row; });
  return (
    <Box id="h5-study-tiles" role="group" aria-label={t('Letters')} sx={theme => ({
      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: `${TILE.GAP}px`,
      '& .h5-study-tile-row': { display: 'flex', justifyContent: 'center', gap: `${TILE.GAP}px` },
      '& .h5-study-tile': {
        width: tile, height: TILE.HEIGHT, minWidth: 44, boxSizing: 'border-box', borderRadius: '8px', p: 0, cursor: 'pointer', touchAction: 'manipulation',
        border: `1px solid ${alpha(theme.palette.common.white, 0.2)}`, bgcolor: theme.notices.tile, color: 'text.primary', ...theme.typography.h6, fontWeight: 500, lineHeight: 1,
        display: 'flex', alignItems: 'center', justifyContent: 'center', WebkitTapHighlightColor: 'transparent',
      },
      '& .h5-study-tile:disabled': { opacity: 0.32, cursor: 'default' },
      '& .h5-study-tile[data-wrong]': { borderColor: 'error.main', color: 'error.light', bgcolor: alpha(theme.palette.error.main, 0.18) },
      '& .h5-study-tile[data-back]': { borderStyle: 'dashed', bgcolor: 'transparent', color: 'text.secondary' },
    })}>
      {lines.map((row, rowIndex) => (
        <Box key={rowIndex} className="h5-study-tile-row" role="presentation">
          {row.map(entry => (entry.back
            ? (
              <button key="back" type="button" id="h5-study-backspace" className="h5-study-tile" data-back="" disabled={!canUndo(word)} aria-label={t('Backspace')} title={t('Backspace')} onClick={() => session.undo()}>
                <Icon name="keyBackspace" size={22} />
              </button>
            ) : (
              <button key={entry.item.id} type="button" className="h5-study-tile" data-tile={entry.item.id} data-wrong={word.rejected === entry.item.id ? '' : undefined}
                ref={word.rejected === entry.item.id ? wrongRef : undefined} disabled={finished || used.has(entry.item.id)} aria-label={entry.item.ch} onClick={() => session.press(entry.item.id)}>
                {entry.item.ch}
              </button>
            )))}
        </Box>
      ))}
    </Box>
  );
}

// The place of the tiles once the answer is shown (the third wrong tile, "I don't know"): the "Next word" button ("See result" on the last word), a full-width 44 px
// contained button directly under the status row. The tiles are gone (the answer is in the slots), so the bubble gets as short as the button leaves it (its bottom stays
// by the handle). It stays until it is tapped ("The round" in docs/design/study-spelling.md).
function NextButton({ last, session }) {
  const label = last ? t('See result') : t('Next word');
  return (
    <Button id="h5-study-next-word" variant="contained" fullWidth aria-label={label} onClick={() => session.nextWord()} sx={{ display: 'flex', minHeight: 44, height: 44, touchAction: 'manipulation' }}>{label}</Button>
  );
}

// The speaker: from the moment the word is shown (not only when it is finished). A tap reads the word 3 times, a tap while it reads stops it ("Playing 1 of 3");
// "Tap to play" when the browser refused the automatic reading; disabled with its reason as its name when nothing can read aloud (`voice`, study-session.mjs).
function Speaker({ state, word, session }) {
  const { voice, reading } = state;
  const mine = reading.text === word;
  const playing = mine && reading.playing;
  if (voice.can !== false && mine && reading.blocked) {
    return <Button id="h5-study-speak" size="small" variant="outlined" startIcon={<Icon name="learnSound" size={20} />} onClick={() => session.speak()} sx={{ minWidth: 0, whiteSpace: 'nowrap' }}>{t('Tap to play')}</Button>;
  }
  const name = voice.can === false ? t(voice.text) : playing ? tfill(t('Playing {1} of {2}'), reading.index, reading.total) : t('Hear it');
  return (
    <IconButton id="h5-study-speak" size="small" disabled={voice.can !== true} data-playing={playing ? 'true' : undefined} aria-label={name} title={name} onClick={() => session.speak()}
      sx={theme => ({ color: 'primary.main', ...(playing ? { bgcolor: alpha(theme.palette.primary.main, 0.16) } : {}) })}><Icon name="learnSound" size={22} /></IconButton>
  );
}

// The word being played: the header's dots belong to the bubble; this is the meaning, the phonetic, the slots, the message and the tiles.
function WordView({ state, view, session }) {
  const entry = view.entry;
  const word = { ...entry.word, onUndo: () => session.undo() };
  const meaning = meaningOf(entry.card.zh);
  const finished = isFinished(entry.word);
  const grade = gradeOf(entry.word);
  const wrongRef = useRef(null);
  useEffect(() => { if (entry.word.shake && wrongRef.current) play(wrongRef.current, 'study-shake', [{ translate: '0 0' }, { translate: '-6px 0' }, { translate: '6px 0' }, { translate: '-4px 0' }, { translate: '0 0' }], { duration: 240 }); }, [entry.word.shake]);
  const due = entry.due ? entry.due - Date.now() : null;
  return (
    <>
      <Box sx={{ mt: 1 }}>
        <Typography id="h5-study-meaning" variant="h6" component="div" sx={{ lineHeight: '28px' }}>
          {meaning.text}{meaning.pos ? <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>{meaning.pos}</Typography> : null}
          <Chip id="h5-study-tag" size="small" variant="outlined" color={entry.word.isNew ? 'primary' : 'default'} data-kind={entry.word.isNew ? 'new' : 'review'} label={entry.word.isNew ? t('New word') : t('Review word')}
            sx={theme => ({ ml: 1, height: 20, verticalAlign: 'middle', whiteSpace: 'nowrap', '& .MuiChip-label': { px: 0.75, ...theme.typography.caption, lineHeight: '18px' }, ...(entry.word.isNew ? {} : { color: 'text.secondary', borderColor: 'divider' }) })} />
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 32 }}>
          <Typography id="h5-study-phonetic" variant="body2" color="text.secondary" sx={{ fontFamily: 'inherit' }}>{entry.card.phonetic}</Typography>
          <Button id="h5-study-idk" size="small" disabled={finished} onClick={() => session.giveUp()} sx={{ minWidth: 0 }}>{t("I don't know")}</Button>
        </Box>
      </Box>
      <Box sx={{ my: 1 }}><Slots word={word} /></Box>
      <Box sx={{ minHeight: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1, mb: 0.5 }} role="status" aria-live="polite">
        <Speaker state={state} word={entry.word.word} session={session} />
        {finished ? (
          <>
            {firstTry(entry.word) ? <Chip id="h5-study-first" size="small" color="success" label={t('First try')} /> : null}
            {grade ? <Chip id="h5-study-grade" size="small" variant="outlined" color={GRADE_COLOR[grade]} label={`${t(GRADE_TEXT[grade])}${due && due > 0 ? ` · ${tfill(t('Back in {1}'), spanText(due))}` : ''}`} /> : null}
          </>
        ) : entry.word.wrong > 0 ? (
          <Typography id="h5-study-wrong" variant="caption" color="error.light">{tfill(t('Not that letter · {1} of {2} tries'), entry.word.wrong, MAX_WRONG)}</Typography>
        ) : null}
      </Box>
      {state.voice.note && state.voice.text ? <Typography id="h5-study-voice-note" variant="caption" color="text.secondary" component="div" sx={{ textAlign: 'center', mb: 0.5 }}>{t(state.voice.text)}</Typography> : null}
      {needsTap(entry.word) ? <NextButton last={advance(state.round).over} session={session} /> : <Tiles word={word} session={session} wrongRef={wrongRef} />}
    </>
  );
}

// The end of a round: how many were right on the first try, the dots, the words to practise again with their spelling and grade, when the next one is due.
function EndView({ state, view, session }) {
  const result = view.result;
  const [again, setAgain] = useState(false);
  const only = result.size < ROUND_SIZE;
  return (
    <Box id="h5-study-end" sx={{ mt: 1 }}>
      <Typography variant="h6" component="div">{t('Round done')}</Typography>
      <Typography id="h5-study-score" variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {tfill(t('{1} of {2} right on the first try'), result.first, result.size)}{only ? ` · ${result.size === 1 ? t('Only 1 word was due') : tfill(t('Only {1} words were due'), result.size)}` : ''}
      </Typography>
      <Box sx={{ my: 1.5 }}><Dots dots={view.progress.dots} /></Box>
      {result.practise.length ? (
        <Box id="h5-study-missed" role="list" aria-label={t('Practise again')} sx={{ mb: 1 }}>
          <Typography variant="overline" color="text.secondary" component="div">{t('Practise again')}</Typography>
          {result.practise.map(item => (
            <Box key={item.id} role="listitem" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 32, gap: 1 }}>
              <Typography variant="body2" component="span" sx={{ fontWeight: 500 }}>{item.en}</Typography>
              <Chip size="small" variant="outlined" color={item.grade ? GRADE_COLOR[item.grade] : 'default'} label={item.grade ? `${t(GRADE_TEXT[item.grade])}${item.hinted ? ` · ${t('hint')}` : ''}` : t('Skipped')} />
            </Box>
          ))}
        </Box>
      ) : null}
      {result.nextDue !== null && result.nextDue > Date.now() ? <Typography id="h5-study-next" variant="caption" color="text.secondary" component="div">{tfill(t('Next card due in {1}'), spanText(result.nextDue - Date.now()))}</Typography> : null}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 1 }}>
        <Button id="h5-study-done" onClick={() => session.close()}>{t('Done')}</Button>
        {state.end && state.end.more ? <Button id="h5-study-another" variant="contained" disabled={again} onClick={() => { setAgain(true); void session.load(); }}>{t('Another round')}</Button> : null}
      </Box>
    </Box>
  );
}

// Nothing is due (the empty state): when the next word comes, and the way to learn new words when the day's cap lets it.
function EmptyView({ state, session }) {
  const info = state.empty || {};
  const wait = info.nextDue ? info.nextDue - Date.now() : null;
  return (
    <Box id="h5-study-empty" sx={{ mt: 1, textAlign: 'center' }}>
      <Box sx={{ color: 'success.main', display: 'flex', justifyContent: 'center' }}><Icon name="check" size={32} /></Box>
      <Typography variant="h6" component="div" sx={{ mt: 1 }}>{t('Nothing due right now')}</Typography>
      {wait && wait > 0 ? <Typography variant="body2" color="text.secondary">{tfill(t('Next word in {1}'), spanText(wait))}</Typography> : null}
      <Box sx={{ display: 'flex', justifyContent: 'center', gap: 1, mt: 2 }}>
        {info.canAddNew ? <Button id="h5-study-more" disabled={state.busyMore} onClick={() => void session.moreNewWords()}>{t('5 more new words')}</Button> : null}
        <Button id="h5-study-close-empty" variant={info.canAddNew ? 'text' : 'contained'} onClick={() => session.close()}>{t('Close')}</Button>
      </Box>
    </Box>
  );
}

const BUBBLE_SX = theme => ({
  position: 'fixed', zIndex: 2, boxSizing: 'border-box', p: `${BUBBLE.PAD}px`, borderRadius: `${theme.notices.radius.card}px`, color: 'text.primary',
  bgcolor: theme.notices.surface, backdropFilter: theme.notices.blur, WebkitBackdropFilter: theme.notices.blur, border: `1px solid ${theme.notices.border}`, boxShadow: theme.notices.shadow,
  // The tail points at the handle: a small square turned 45 degrees on the side of the handle.
  '& .h5-study-tail': { position: 'absolute', width: BUBBLE.TAIL, height: BUBBLE.TAIL, bgcolor: theme.notices.solid, border: `1px solid ${theme.notices.border}`, transform: 'rotate(45deg)', pointerEvents: 'none' },
  '& .h5-study-tail[data-side="right"]': { right: -BUBBLE.TAIL / 2 - 1, borderLeft: 'none', borderBottom: 'none' },
  '& .h5-study-tail[data-side="left"]': { left: -BUBBLE.TAIL / 2 - 1, borderRight: 'none', borderTop: 'none' },
  '& .h5-study-tail[data-side="bottom"]': { bottom: -BUBBLE.TAIL / 2 - 1, borderLeft: 'none', borderTop: 'none' },
  '& .h5-study-tail[data-side="top"]': { top: -BUBBLE.TAIL / 2 - 1, borderRight: 'none', borderBottom: 'none' },
});

function Bubble({ state, session }) {
  const view = viewOf(state);
  const root = useRef(null);
  const [height, setHeight] = useState(0);
  const word = view.entry ? view.entry.word : null;
  const estimate = bubbleHeight({ letters: word ? word.tiles.length : 8, lines: word ? slotLayout(word.slots.length).rows.length : 1 });
  const place = placeBubble({ handle: { x: state.anchor.x, y: state.anchor.y }, area: state.anchor.area, size: { width: BUBBLE.WIDTH, height: height || estimate } });
  // The real height (the words differ in tile rows and lines, and the end screen is another height): measured after each drawing.
  useLayoutEffect(() => {
    const now = root.current ? Math.ceil(root.current.getBoundingClientRect().height) : 0;
    if (now && now !== height) setHeight(now);
  });
  // The bubble comes in with a short fade and a small growth; it goes at once (with reduced motion only the fade).
  useEffect(() => { play(root.current, 'study-in', [{ opacity: 0, scale: '0.96' }, { opacity: 1, scale: '1' }], { duration: DURATION.arrive, easing: EASING.decelerate }); }, []);
  const hint = useCallback(() => session.hint(), [session]);
  const close = useCallback(() => session.close(), [session]);
  const playing = state.phase === 'round' && view.entry && !isFinished(view.entry.word) && lettersLeft(view.entry.word) > 0;
  return (
    <Box ref={root} id="h5-study-bubble" role="dialog" aria-label={t('Study')} data-phase={state.phase} sx={BUBBLE_SX}
      style={{ left: place.left, top: place.top, width: place.width, transformOrigin: place.tail ? `${place.tail.side === 'right' ? '100%' : place.tail.side === 'left' ? '0' : '50%'} 100%` : undefined }}>
      {place.tail ? <i className="h5-study-tail" data-side={place.tail.side} style={place.tail.side === 'left' || place.tail.side === 'right' ? { top: place.tail.at - BUBBLE.TAIL / 2 } : { left: place.tail.at - BUBBLE.TAIL / 2 }} /> : null}
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: BUBBLE.HEAD }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          {view.progress && view.progress.total > 0 && state.phase === 'round' ? (
            <>
              <Dots dots={view.progress.dots} />
              <Typography id="h5-study-counter" variant="caption" color="text.secondary">{`${view.progress.position} / ${view.progress.total}`}</Typography>
            </>
          ) : <Typography variant="subtitle2" component="div">{t('Study')}</Typography>}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          {state.phase === 'round' ? (
            <IconButton id="h5-study-hint" size="small" disabled={!playing} aria-label={t('Hint')} title={t('Hint')} onClick={hint} sx={{ color: view.entry && view.entry.word.hinted ? 'warning.main' : 'text.secondary' }}><Icon name="learnHint" size={20} /></IconButton>
          ) : null}
          <IconButton id="h5-study-close" size="small" aria-label={t('Close')} title={t('Close')} onClick={close} sx={{ color: 'text.secondary' }}><Icon name="close" size={20} /></IconButton>
        </Box>
      </Box>
      {state.phase === 'loading' ? <Typography id="h5-study-loading" variant="body2" color="text.secondary" role="status" sx={{ py: 3, textAlign: 'center' }}>{t('Loading…')}</Typography> : null}
      {state.phase === 'error' ? (
        <Box id="h5-study-error" role="alert" sx={{ py: 1 }}>
          <Typography variant="body2" color="error.light">{t(state.error)}</Typography>
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 1 }}><Button onClick={close}>{t('Close')}</Button><Button variant="contained" onClick={() => void session.load()}>{t('Try again')}</Button></Box>
        </Box>
      ) : null}
      {state.phase === 'empty' ? <EmptyView state={state} session={session} /> : null}
      {state.phase === 'end' && view.result ? <EndView state={state} view={view} session={session} /> : null}
      {state.phase === 'round' && view.entry ? <WordView state={state} view={view} session={session} /> : null}
    </Box>
  );
}

// `session`: the page's study session (study-store.mjs). Nothing is drawn while the bubble is closed or the handle is not on the screen.
export function StudyBubble({ session }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  if (!state.open || !state.anchor) return null;
  return <Bubble state={state} session={session} />;
}
