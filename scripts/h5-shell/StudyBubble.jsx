// The study bubble of the mouse handle ("The bubble" in docs/design/study-spelling.md): at a fixed place of the terminal (not following the handle; a long press moves it), on the notice material, the Chinese meaning and the
// phonetic of a word, one slot for each letter and the word's own letters as tiles in a random order. It only draws what study-session.mjs holds (the round,
// the answers, the haptics are there), so it can be closed and opened again at the same word. Part of the mouse ball's chunk (MouseBall.jsx).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
import { DURATION, EASING, play, prefersReducedMotion } from './motion.mjs';
import { keyTick } from './Osk.jsx';
import { capStrength, readStrength } from './key-haptics.mjs';
import { localGet, localSet } from './local-keys.mjs';
import { BUBBLE, TILE, bubbleHeight, slotLayout, textLines, tileRows } from './study-layout.mjs';
import { CONTROLS, PLACE, PLACE_KEY, clampMove, dragStarts, holdBroken, isDoubleTap, isMousePointer, parsePlace, placeOf, placeText } from './study-place.mjs';
import { isOpenShortcut, keyAction, tabTarget, targetKind } from './study-keys.mjs';
import { MAX_WRONG, ROUND_SIZE, advance, firstTry, gradeOf, isFinished, lettersLeft, meaningOf, canUndo, needsTap } from './study-round-model.mjs';
import { sentenceText, sentenceView } from './study-sentence.mjs';
import { viewOf } from './study-session.mjs';
import { PRESS } from './theme.mjs';

const spanText = ms => { const parts = intervalParts(ms); return parts ? tfill(parts[0], parts[1]) : ''; };
const INLINE_WIDTH = 290;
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
// when the word is done, red where the answer is shown. In a sentence (`inline`, "Spelling inside a sentence" in docs/design/study-spelling.md) they are the gap of the
// sentence: one block that the line never breaks in the middle (it moves to the next line as a whole), named a gap of N letters, and once the word is finished its letters
// are shown as the sentence writes them (a capital at the start of the sentence).
function Slots({ word, inline = false }) {
  const layout = slotLayout(word.slots.length, inline ? INLINE_WIDTH : undefined); // in a sentence a little room is left for the punctuation that sticks to the gap
  const cased = inline && word.sentence && isFinished(word) ? [...word.sentence.word] : null;
  let letter = -1;
  const cells = word.slots.map((slot, index) => {
    if (slot.fixed) return { key: index, ch: slot.ch, fixed: true, label: slot.ch === ' ' ? t('space') : slot.ch };
    letter += 1;
    const placed = word.placed[letter];
    const own = cased && cased[index] ? cased[index] : null;
    const shown = placed ? (own || word.tiles.find(tile => tile.id === placed.tile).ch) : word.status === 'revealed' ? (own || slot.ch.toLowerCase()) : '';
    return { key: index, ch: shown, index: letter, miss: !placed && word.status === 'revealed', hinted: Boolean(placed && placed.hinted), active: !isFinished(word) && letter === word.placed.length, last: placed && letter === word.placed.length - 1 };
  });
  let at = 0;
  const lines = layout.rows.map(count => { const row = cells.slice(at, at + count); at += count; return row; });
  return (
    <Box id="h5-study-slots" role="list" aria-label={tfill(inline ? t('Gap with {1} letters') : t('Word with {1} letters'), word.slots.filter(slot => !slot.fixed).length)} data-state={word.status}
      sx={theme => ({
        display: inline ? 'inline-flex' : 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px', verticalAlign: inline ? 'middle' : undefined, '--h5-slot': `${layout.slot}px`, '--h5-slot-font': `${layout.font}px`, '--h5-slot-gap': `${layout.gap}px`,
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
        '& button.h5-study-slot': { cursor: 'pointer', color: 'text.primary', fontFamily: theme.typography.fontFamily, ...PRESS },
      })}>
      {lines.map((row, rowIndex) => (
        <Box key={rowIndex} className="h5-study-row" role="presentation">
          {row.map(cell => {
            const props = { className: 'h5-study-slot', key: cell.key, 'data-fixed': cell.fixed ? '' : undefined, 'data-active': cell.active ? '' : undefined, 'data-miss': cell.miss ? '' : undefined, 'data-hinted': cell.hinted ? '' : undefined };
            if (cell.last && canUndo(word)) {
              return <button type="button" {...props} role="listitem" tabIndex={word.kbd ? -1 : undefined} aria-label={tfill(t('Letter {1}: {2}. Take it back'), cell.index + 1, cell.ch)} onClick={word.onUndo}>{cell.ch}</button>;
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
// On a computer (`kbd`) the tiles are not tab stops: the letters are typed, and the tiles stay clickable ("The physical keyboard" in docs/design/study-spelling.md).
function Tiles({ word, session, wrongRef, kbd }) {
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
        ...PRESS,
      },
      '& .h5-study-tile:disabled': { opacity: 0.32, cursor: 'default' },
      '& .h5-study-tile[data-wrong]': { borderColor: 'error.main', color: 'error.light', bgcolor: alpha(theme.palette.error.main, 0.18) },
      '& .h5-study-tile[data-back]': { borderStyle: 'dashed', bgcolor: 'transparent', color: 'text.secondary' },
    })}>
      {lines.map((row, rowIndex) => (
        <Box key={rowIndex} className="h5-study-tile-row" role="presentation">
          {row.map(entry => (entry.back
            ? (
              <button key="back" type="button" id="h5-study-backspace" className="h5-study-tile" data-back="" tabIndex={kbd ? -1 : undefined} disabled={!canUndo(word)} aria-label={t('Backspace')} title={t('Backspace')} onClick={() => session.undo()}>
                <Icon name="keyBackspace" size={22} />
              </button>
            ) : (
              <button key={entry.item.id} type="button" className="h5-study-tile" tabIndex={kbd ? -1 : undefined} data-tile={entry.item.id} data-wrong={word.rejected === entry.item.id ? '' : undefined}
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

// The sentence of a word spelled inside it: the text before the gap, the slots as the gap, the text after it. The punctuation stuck to the gap (an opening quote, the full stop)
// is in one nowrap block with the slots, so a line never breaks between them. The word is not written anywhere before the answer: the screen reader reads the gap as "Gap with
// N letters" ("Spelling inside a sentence" in docs/design/study-spelling.md).
function SentenceLine({ shape, word }) {
  return (
    <Typography id="h5-study-sentence" component="p" variant="body1" lang="en" translate="no" data-cut={shape.cut.start || shape.cut.end ? '' : undefined}
      sx={{ my: 1, lineHeight: 1.6, overflowWrap: 'break-word', textAlign: 'left' }}>
      {shape.head}
      <Box component="span" className="h5-study-gap" sx={{ display: 'inline-block', whiteSpace: 'nowrap', verticalAlign: 'middle', maxWidth: '100%' }}>
        {shape.tail}<Slots word={word} inline />{shape.lead}
      </Box>
      {shape.rest}
    </Typography>
  );
}

// The word being played: the header's dots belong to the bubble; this is the meaning, the phonetic, the slots (or the sentence with the slots as its gap), the message and the tiles.
function WordView({ state, view, session, kbd }) {
  const entry = view.entry;
  const word = { ...entry.word, onUndo: () => session.undo(), kbd };
  const shape = useMemo(() => sentenceView(entry.word.sentence), [entry.word.sentence]);
  const meaning = meaningOf(entry.card.zh);
  const finished = isFinished(entry.word);
  const grade = gradeOf(entry.word);
  const wrongRef = useRef(null);
  // A wrong letter typed with no tile to take (the physical keyboard) shakes the slots instead of a tile.
  useEffect(() => { const target = wrongRef.current || (entry.word.rejected === null ? document.getElementById('h5-study-slots') : null); if (entry.word.shake && target) play(target, 'study-shake', [{ translate: '0 0' }, { translate: '-6px 0' }, { translate: '6px 0' }, { translate: '-4px 0' }, { translate: '0 0' }], { duration: 240 }); }, [entry.word.shake]);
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
      {shape ? <SentenceLine shape={shape} word={word} /> : <Box sx={{ my: 1 }}><Slots word={word} /></Box>}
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
      {needsTap(entry.word) ? <NextButton last={advance(state.round).over} session={session} /> : <Tiles word={word} session={session} wrongRef={wrongRef} kbd={kbd} />}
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

// Fixed at the top left of the screen and put in place with `translate` (the bubble is moved by a finger: transform only). Its z-index is one below the handle's (2): a
// bubble moved over the handle never covers it, so the handle (the wheel, the hint tap, the long press) is always reachable. A finger on a quiet part of it never
// scrolls the page below (`touch-action: none`), and its text is not selected by the long press.
const BUBBLE_SX = theme => ({
  position: 'fixed', left: 0, top: 0, zIndex: 2, boxSizing: 'border-box', p: `${BUBBLE.PAD}px`, borderRadius: `${theme.notices.radius.card}px`, color: 'text.primary',
  bgcolor: theme.notices.surface, backdropFilter: theme.notices.blur, WebkitBackdropFilter: theme.notices.blur, border: `1px solid ${theme.notices.border}`, boxShadow: theme.notices.shadow,
  touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', outline: 'none', '&:focus, &:focus-visible': { outline: 'none' },
  // A mouse sees the hand that can move the bubble (the quiet parts; the buttons keep their own cursor) and the closed hand while it carries it.
  '@media (pointer: fine)': { cursor: 'grab', '&[data-lifted], &[data-lifted] *': { cursor: 'grabbing' } },
  '&[data-lifted]': { boxShadow: theme.notices.lifted },
  // The keyboard focus (MD2: 2px, primary) on the buttons of the bubble: only for a key press, never for a click or a touch ("The physical keyboard" in docs/design/study-spelling.md).
  '& button:focus-visible, & [role="button"]:focus-visible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
});

// The place of the bubble and how it is moved ("The place of the bubble" in docs/design/study-spelling.md). The place is the fractions of study-place.mjs: stored on this device
// (`h5-study-place`), turned into pixels at each drawing from the free box, the bubble's real size and the keyboard, so a keyboard that shrinks the box moves the bubble up without
// touching what was stored; only a move writes it. A FINGER presses a quiet part (not a button or a tile) and holds it PLACE.HOLD_MS within PLACE.SLOP: the bubble lifts (one tick,
// a raised look) and the finger carries it. A MOUSE or a pen lifts it as soon as it has travelled PLACE.DRAG_PX with the button held (no hold, no tick); the pointer keeps the capture
// while it leaves the bubble, Escape puts the bubble back where the drag began (nothing stored), the page's text is not selected meanwhile, and the click that ends a drag presses
// nothing. Two quick taps (or a double click) on the header put it back. Moving has no keyboard way: the default place keeps everything reachable.
const LIFT_MS = 100;
function usePlace({ root, area, size }) {
  const [stored, setStored] = useState(() => parsePlace(localGet(PLACE_KEY)));
  const [drag, setDrag] = useState(null); // { left, top } while a pointer carries the bubble
  const press = useRef(null); // the pointer on the bubble: { id, type, x0, y0, dx, dy, header, timer, lifted, moved, last }
  const taps = useRef(null); // the last tap on the header: { at, x, y }
  const quiet = useRef({ on: false, timer: 0 }); // the click that follows a mouse drag is dropped once (a timer clears the flag when no click comes)
  const now = useRef({});
  const place = drag ? { left: drag.left, top: drag.top, width: placeOf({ area, size, place: stored }).width } : placeOf({ area, size, place: stored });
  now.current = { area, size, stored, place };
  const escapeRef = useRef(null);
  const onEscape = useRef(event => escapeRef.current(event)).current; // one stable function to add to the document and to remove again
  const settle = () => { if (root.current) { root.current.removeAttribute('data-lifted'); root.current.style.scale = ''; } document.documentElement.style.userSelect = ''; };
  const end = useCallback(save => {
    const p = press.current;
    if (!p) return;
    press.current = null;
    clearTimeout(p.timer);
    try { if (root.current && root.current.hasPointerCapture(p.id)) root.current.releasePointerCapture(p.id); } catch { /* the pointer is gone */ }
    if (!p.lifted) return;
    document.removeEventListener('keydown', onEscape, true);
    if (save && p.last) { localSet(PLACE_KEY, placeText(p.last)); setStored({ x: p.last.x, y: p.last.y }); }
    setDrag(null);
    if (isMousePointer(p.type)) { quiet.current.on = true; clearTimeout(quiet.current.timer); quiet.current.timer = setTimeout(() => { quiet.current.on = false; }, 100); }
  }, [root, onEscape]);
  // Escape while a mouse carries the bubble: it goes back to where the drag began and nothing is stored. The key is the drag's: it never collapses the bubble.
  escapeRef.current = event => {
    const p = press.current;
    if (event.key !== 'Escape' || !p || !p.lifted) return;
    event.preventDefault();
    event.stopPropagation();
    end(false);
    settle();
  };
  useEffect(() => () => { const p = press.current; if (p) clearTimeout(p.timer); clearTimeout(quiet.current.timer); document.removeEventListener('keydown', onEscape, true); document.documentElement.style.userSelect = ''; }, [onEscape]);
  const lift = () => {
    const p = press.current;
    if (!p || !root.current) return;
    p.lifted = true;
    const at = now.current.place;
    p.dx = p.x0 - at.left;
    p.dy = p.y0 - at.top;
    p.last = clampMove({ area: now.current.area, size: now.current.size, left: at.left, top: at.top, keep: now.current.stored });
    try { root.current.setPointerCapture(p.id); } catch { /* the pointer is gone */ }
    if (!isMousePointer(p.type)) keyTick(capStrength(readStrength()));
    root.current.setAttribute('data-lifted', '');
    document.documentElement.style.userSelect = 'none'; // the drag selects no text of the page
    document.addEventListener('keydown', onEscape, true);
    // The raised look: a 1.02 scale (transform only, through motion.mjs; with reduced motion none, the stronger shadow still shows).
    if (!prefersReducedMotion()) { root.current.style.scale = String(PLACE.LIFT_SCALE); play(root.current, 'study-lift', [{ scale: '1' }, { scale: String(PLACE.LIFT_SCALE) }], { duration: LIFT_MS, easing: EASING.decelerate }); }
    setDrag({ left: at.left, top: at.top });
  };
  const handlers = {
    onPointerDown(event) {
      if (press.current || (isMousePointer(event.pointerType) && event.button !== 0)) return;
      if (event.target.closest && event.target.closest(CONTROLS)) return; // a button or a tile: a normal tap, never a move
      const box = root.current.getBoundingClientRect();
      const mouse = isMousePointer(event.pointerType);
      press.current = { id: event.pointerId, type: event.pointerType, x0: event.clientX, y0: event.clientY, dx: 0, dy: 0, header: event.clientY - box.top <= BUBBLE.PAD + BUBBLE.HEAD, timer: mouse ? 0 : setTimeout(lift, PLACE.HOLD_MS), lifted: false, moved: false, last: null };
      // A mouse keeps following when it leaves the bubble: the capture starts with the press (a press on a control returned above, so a click on a tile is untouched).
      if (mouse) { try { root.current.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ } }
    },
    onPointerMove(event) {
      const p = press.current;
      if (!p || event.pointerId !== p.id) return;
      if (!p.lifted) {
        const dx = event.clientX - p.x0;
        const dy = event.clientY - p.y0;
        if (dragStarts(p.type, dx, dy)) lift();
        else {
          if (!p.moved && holdBroken(p.type, dx, dy)) { p.moved = true; clearTimeout(p.timer); }
          return;
        }
      }
      if (isMousePointer(p.type) && event.buttons === 0) { end(true); settle(); return; } // the button was let go where no pointerup reached us
      const to = clampMove({ area: now.current.area, size: now.current.size, left: event.clientX - p.dx, top: event.clientY - p.dy, keep: now.current.stored });
      p.last = to;
      setDrag({ left: to.left, top: to.top });
      event.preventDefault();
    },
    onPointerUp(event) {
      const p = press.current;
      if (!p || event.pointerId !== p.id) return;
      if (p.lifted) { end(true); settle(); return; }
      end(false);
      if (p.moved || !p.header) { taps.current = null; return; }
      const tap = { at: Date.now(), x: event.clientX, y: event.clientY };
      if (isDoubleTap(taps.current, tap)) { taps.current = null; localSet(PLACE_KEY, null); setStored(null); } else taps.current = tap;
    },
    onPointerCancel(event) {
      const p = press.current;
      if (!p || event.pointerId !== p.id) return;
      const wasLifted = p.lifted;
      end(true);
      if (wasLifted) settle();
    },
    onContextMenu(event) { if (press.current) event.preventDefault(); },
    // The tap that a finished move would leave behind is not a tap on anything (a mouse drag ends with a click).
    onClickCapture(event) {
      if ((press.current && press.current.lifted) || quiet.current.on) { event.preventDefault(); event.stopPropagation(); quiet.current.on = false; }
    },
  };
  return { place, lifted: Boolean(drag), handlers };
}

function Bubble({ state, session, touch, focusBack }) {
  const view = viewOf(state);
  const root = useRef(null);
  const [height, setHeight] = useState(0);
  const word = view.entry ? view.entry.word : null;
  const shape = word ? sentenceView(word.sentence) : null;
  const estimate = bubbleHeight({ letters: word ? word.tiles.length : 8, lines: word ? slotLayout(word.slots.length).rows.length : 1, text: shape ? textLines(sentenceText(shape).length) : 0 });
  const { place, handlers } = usePlace({ root, area: state.anchor.area, size: { width: BUBBLE.WIDTH, height: height || estimate } });
  // The real height (the words differ in tile rows and lines, and the end screen is another height): measured after each drawing. (`offsetHeight` is the layout
  // height: the raised look's scale does not change it.)
  useLayoutEffect(() => {
    const now = root.current ? root.current.offsetHeight : 0;
    if (now && now !== height) setHeight(now);
  });
  // The bubble comes in with a short fade and a small growth; it goes at once (with reduced motion only the fade).
  useEffect(() => { play(root.current, 'study-in', [{ opacity: 0, scale: '0.96' }, { opacity: 1, scale: '1' }], { duration: DURATION.arrive, easing: EASING.decelerate }); }, []);
  // The physical keyboard ("The physical keyboard" in docs/design/study-spelling.md), on a computer only (a touch screen takes no focus: that would open the on-screen keyboard).
  // The bubble takes the focus when it opens and when the word it shows changes (only when the focus is lost or already inside: a person who clicked the terminal keeps it),
  // and gives it back to where it was when it goes. The keys are the keydown of this container: nothing listens on the window or the document.
  const before = useRef(null);
  const giveBack = useRef(focusBack);
  giveBack.current = focusBack;
  useLayoutEffect(() => {
    if (touch) return undefined;
    const node = root.current;
    before.current = document.activeElement;
    if (node) node.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (active && active !== document.body && node && !node.contains(active)) return; // the focus is somewhere else already (the terminal): leave it there
      const back = before.current;
      before.current = null;
      if (back && back !== document.body && back.isConnected && !(node && node.contains(back)) && typeof back.focus === 'function') back.focus({ preventScroll: true });
      else if (giveBack.current) giveBack.current();
    };
  }, [touch]);
  // After each drawing: a focus that was lost (a tile that was pressed is dimmed and disabled, the tiles are replaced by "Next word", a new word) comes back to the bubble. A focus that
  // is somewhere else (the person clicked the terminal) is left alone, so a new word never takes the keyboard from the terminal.
  useEffect(() => {
    const node = root.current;
    if (touch || !node) return;
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement || (node.contains(active) && active.disabled)) node.focus({ preventScroll: true });
  });
  // Where the focus should be inside the bubble when what it shows changes: the primary action of the end screen ("Another round", else "Done"), "Next word" of a revealed
  // word, else the bubble itself. It moves only a focus that is inside the bubble or lost (a button that went, a new word): the terminal that the person clicked keeps it.
  const wantKey = `${state.phase}|${view.entry ? view.entry.card.id : ''}|${view.entry && needsTap(view.entry.word) ? 'tap' : ''}|${state.end ? String(state.end.more) : ''}`;
  useLayoutEffect(() => {
    const node = root.current;
    if (touch || !node) return;
    const active = document.activeElement;
    const lost = !active || active === document.body || active === document.documentElement;
    if (!lost && !node.contains(active)) return;
    // The end screen: "Another round" once it is offered; "Done" when it is not; while the queue is still being read (`more` is null) the bubble itself, so an Enter
    // that comes at once presses nothing.
    const again = state.phase === 'end' && state.end && state.end.more !== null ? node.querySelector('#h5-study-another:not(:disabled)') || node.querySelector('#h5-study-done:not(:disabled)') : null;
    const tap = state.phase === 'round' && view.entry && needsTap(view.entry.word) ? node.querySelector('#h5-study-next-word') : null;
    const target = again || tap || node;
    if (active !== target) target.focus({ preventScroll: true });
  }, [wantKey, touch]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKeyDown = event => {
    if (touch) return;
    const now = session.getState();
    const shown = viewOf(now).entry;
    const act = keyAction(
      { key: event.key, keyCode: event.keyCode, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, isComposing: event.nativeEvent ? event.nativeEvent.isComposing : false, repeat: event.repeat },
      { phase: now.phase, word: shown ? shown.word : null, target: targetKind(event.target, root.current) },
    );
    if (!act) return;
    event.preventDefault();
    event.stopPropagation();
    if (act.type === 'tab') {
      // A small focus loop, like a dialog: among the buttons that are tab stops (not disabled, the tiles are not), wrapping at the ends.
      const stops = Array.from(root.current.querySelectorAll('button, [href], input, select, textarea')).filter(node => !node.disabled && node.tabIndex >= 0 && node.id);
      const id = tabTarget(stops.map(node => node.id), document.activeElement && root.current.contains(document.activeElement) ? document.activeElement.id : null, act.back);
      const to = id ? stops.find(node => node.id === id) : null;
      if (to) to.focus({ preventScroll: true });
      return;
    }
    if (act.type === 'skip') session.skip();
    else if (act.type === 'back') session.back();
    else if (act.type === 'char') session.type(act.ch);
    else if (act.type === 'undo') session.undo();
    else if (act.type === 'next') session.nextWord();
    else if (act.type === 'close') session.close();
  };
  const hint = useCallback(() => session.hint(), [session]);
  const close = useCallback(() => session.close(), [session]);
  const playing = state.phase === 'round' && view.entry && !isFinished(view.entry.word) && lettersLeft(view.entry.word) > 0;
  return (
    <Box ref={root} id="h5-study-bubble" role="dialog" aria-label={t('Study')} data-phase={state.phase} sx={BUBBLE_SX}
      tabIndex={-1} onKeyDown={onKeyDown} style={{ translate: `${place.left}px ${place.top}px`, width: place.width }} {...handlers}>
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
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 1 }}><Button id="h5-study-error-close" onClick={close}>{t('Close')}</Button><Button id="h5-study-retry" variant="contained" onClick={() => void session.load()}>{t('Try again')}</Button></Box>
        </Box>
      ) : null}
      {state.phase === 'empty' ? <EmptyView state={state} session={session} /> : null}
      {state.phase === 'end' && view.result ? <EndView state={state} view={view} session={session} /> : null}
      {state.phase === 'round' && view.entry ? <WordView state={state} view={view} session={session} kbd={!touch} /> : null}
    </Box>
  );
}

// `session`: the page's study session (study-store.mjs). Nothing is drawn while the bubble is closed or the handle is not on the screen.
// `touch`: the page's input mode is touch (state.input of the store; nothing takes the focus then). `focusBack`: gives the focus to the terminal when there is nowhere else to return it.
export function StudyBubble({ session, touch = true, focusBack }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  // The open shortcut ("The open shortcut" in docs/design/study-spelling.md), on a computer with Study mode on: it opens the closed bubble or takes it out of its chip (the same two
  // hand actions as a tap on the handle and on the chip), and with the bubble open it brings the focus back into it. Capture phase on the window, so it also works with the focus in the
  // terminal; the terminal never sees the key. With Study mode off nothing is taken.
  useEffect(() => {
    if (touch) return undefined;
    // The key's release must not reach the terminal either: xterm takes the focus back on a key up, and the bubble that this key opens may not be drawn yet.
    let up = false;
    const onUp = event => { if (up && event.key.toLowerCase() === 's') { up = false; event.stopPropagation(); } };
    const onKey = event => {
      if (!isOpenShortcut(event)) return;
      const now = session.getState();
      if (!now.mode || !session.enabled()) return;
      event.preventDefault();
      event.stopPropagation();
      up = true;
      if (event.repeat) return;
      if (now.open) { const node = document.getElementById('h5-study-bubble'); if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true }); }
      else if (now.paused) session.open();
      else session.openByTap();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onUp, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onUp, true); };
  }, [session, touch]);
  if (!state.open || !state.anchor) return null;
  return <Bubble state={state} session={session} touch={touch} focusBack={focusBack} />;
}
