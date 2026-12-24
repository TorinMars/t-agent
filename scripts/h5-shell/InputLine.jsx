// The parts of the input line (the input block on the left edge, "The input block on the left edge" in docs/design/page-terminal-and-bottom-bar.md): the handle in
// the terminal's gutter that opens, folds and drags it, the mic at its right end with its caption, and the voice input behind them (`useLineVoice`). The line itself
// is the page's own draft box, restyled (Terminal.jsx `BLOCK_SURFACE`). The pure rules are in input-block.mjs; recording is public/js/voice-input.js, followed
// here through the events on its button (`#h5-voice`, kept in the page and not shown).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import Paper from '@mui/material/Paper';
import Portal from '@mui/material/Portal';
import { api, t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import { BLOCK, SHORTCUT_LABEL, bubblePlace, clockText, isVoiceShortcut, micShort, plainRelease, voiceBubbles, voicePoint, voiceTranslation } from './input-block.mjs';
import { blockOpen, setBlockOpen } from './input-block-state.mjs';
import { DURATION, EASING, play, usePresence } from './motion.mjs';
import { TOUCH } from './theme.mjs';

const BLOCKED = 'Microphone blocked. Allow it in the browser\'s site settings.';
const NOT_SET_UP = 'Voice input is not set up. Open Settings.';
const MESSAGE_MS = 6000;

export const focusBox = () => { const input = document.getElementById('h5-translate-input'); if (input) input.focus({ preventScroll: true }); };
const micButton = () => document.getElementById('h5-voice');
const recording = () => { const button = micButton(); return (button && button.voiceInput) || null; };
const busy = state => state === 'listening' || state === 'connecting';
export const inBar = node => node === document.body || node === document.documentElement || Boolean(node && node.closest && node.closest('#h5-terminal, #h5-bottom'));

// `block`: the mode is on; `open`: the line is open; `question`: Claude waits for a choice; `target`: the session shown, as a string. Returns the voice state the
// line draws and what the mic, the menu and the keys do.
export function useLineVoice(ui, { block, open, question, target }) {
  const [state, setState] = useState('idle'); // the state of voice-input.js: idle, connecting, listening, stopping
  const [mode, setMode] = useState('free'); // 'hold' (the mic is held) or 'free' (hands-free: keyboard or menu)
  const [sending, setSending] = useState(false); // released or Enter: waiting for the last words, then the send
  const [message, setMessage] = useState(''); // why it could not start
  const [holding, setHolding] = useState(false); // the mic is held down
  const [translation, setTranslation] = useState(null); // what the bubbles need of the Translation settings (input-block.mjs `voiceTranslation`)
  const [chosen, setChosen] = useState(''); // the bubble the held pointer is on
  const held = useRef(null); // { at, target } while the mic is held down
  const pending = useRef(0); // the send that still counts
  const now = useRef({});
  now.current = { block, question, target, sending };

  const giveUp = useCallback(() => { pending.current += 1; now.current.sending = false; setSending(false); }, []);
  // The hold is over (released, lost or given up): the bubbles go.
  const endHold = useCallback(() => { held.current = null; setHolding(false); setChosen(''); }, []);
  // Waits for the last words, then does `outcome` (input-block.mjs; 'default' is the Translate action as it is set up).
  const finishAndSend = useCallback(outcome => {
    const control = recording();
    const mine = (pending.current += 1);
    const from = now.current.target;
    now.current.sending = true;
    setSending(true);
    void (control ? control.finish() : Promise.resolve(true)).then(kept => {
      if (mine !== pending.current) return;
      now.current.sending = false;
      setSending(false);
      // Nothing is sent after a failure, into another session, into Claude's question or from a folded line.
      if (!kept || now.current.target !== from || now.current.question || !blockOpen()) return;
      if (outcome === 'spoken-box') return; // the recognised text is in the box
      if (outcome === 'spoken-send') document.getElementById('h5-translate')?.requestSubmit();
      else if (outcome === 'default') document.getElementById('h5-translate-button')?.click();
      else ui.actions.translateDraft(outcome === 'translate-box');
    });
  }, [ui]);
  // The same action as the hidden microphone button: start hands-free, or stop.
  const toggle = useCallback(() => {
    const control = recording();
    const button = micButton();
    if (!control || !control.enabled || !button) return;
    if (control.state === 'idle') { setMode('free'); setMessage(''); }
    button.click();
  }, []);

  useEffect(() => {
    const button = micButton();
    if (!button) return undefined;
    const changed = event => {
      setState(event.detail.state);
      // Started while folded (the menu of the mouse handle): the line opens, so the recording is seen.
      if (now.current.block && event.detail.state === 'connecting' && !blockOpen()) setBlockOpen(true);
    };
    const failed = event => {
      endHold();
      const { denied, notConfigured } = event.detail;
      if (!now.current.block || !blockOpen() || !(denied || notConfigured)) return; // the page's own notice
      event.preventDefault();
      setMessage(denied ? BLOCKED : NOT_SET_UP);
    };
    button.addEventListener('voice-state', changed);
    button.addEventListener('voice-fail', failed);
    return () => { button.removeEventListener('voice-state', changed); button.removeEventListener('voice-fail', failed); };
  }, [endHold]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(''), MESSAGE_MS);
    const typed = event => { if (event.target.closest && event.target.closest('#h5-bottom')) setMessage(''); };
    window.addEventListener('keydown', typed, true);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', typed, true); };
  }, [message]);

  // Folding the line ends a recording (its text stays): nothing of it would be seen.
  const was = useRef(open);
  useEffect(() => {
    const before = was.current;
    was.current = open;
    if (!before || open) return;
    endHold();
    giveUp();
    setMessage('');
    const control = recording();
    if (control && control.state !== 'idle') control.stop();
  }, [open, giveUp, endHold]);

  // Another session while the mic is held: the recording stops and nothing is sent.
  useEffect(() => {
    if (!held.current || held.current.target === target) return;
    endHold();
    recording()?.stop();
  }, [target, endHold]);

  // The keys of voice input, heard before the draft box's own (h5.js): Ctrl+' starts and stops; while it records, Enter waits for the last words and sends, and
  // Escape only stops (a held mic or a waiting send: nothing is sent).
  useEffect(() => {
    if (!block) return undefined;
    const take = event => { event.preventDefault(); event.stopPropagation(); };
    const key = event => {
      const control = recording();
      if (isVoiceShortcut(event)) {
        if (!inBar(event.target) || !control || !control.enabled) return;
        take(event);
        if (!blockOpen()) setBlockOpen(true);
        focusBox();
        toggle();
        return;
      }
      if (!blockOpen() || !control) return;
      if (event.key === 'Escape' && !event.isComposing) {
        if (event.target.closest && event.target.closest('[role="menu"], .MuiPopover-root')) return;
        if (held.current) { endHold(); control.stop(); }
        else if (now.current.sending) giveUp();
        else if (busy(control.state) && inBar(event.target)) control.stop();
        else return;
        take(event);
        return;
      }
      if (event.key !== 'Enter' || event.target.id !== 'h5-translate-input' || event.shiftKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
      if (control.state === 'idle' && !now.current.sending) return;
      take(event);
      if (event.repeat || now.current.sending) return;
      endHold();
      finishAndSend(event.altKey ? 'spoken-send' : 'default');
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [block, toggle, finishAndSend, giveUp, endHold]);

  const press = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    const control = recording();
    if (!control || !control.enabled || held.current || now.current.sending || ui.get().translating) return;
    setMessage('');
    focusBox();
    if (control.state !== 'idle') { control.stop(); return; }
    const hold = { at: Date.now(), target: now.current.target };
    held.current = hold;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
    setMode('hold');
    setHolding(true);
    setChosen('');
    // Read at each hold, so the bubbles and their default follow the settings; a read that fails leaves the mic without bubbles.
    setTranslation(null);
    void api('GET', '/api/translate/config').then(voiceTranslation, () => null).then(value => { if (held.current === hold) setTranslation(value); });
    void control.start();
  };
  const bubbles = holding && state === 'listening' ? voiceBubbles(translation) : NO_BUBBLES;
  // Where the pointer is against the mic and the bubbles as they are drawn now.
  const pointed = event => voicePoint({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect(),
    [...document.querySelectorAll('[data-voice-bubble]')].map(node => { const r = node.getBoundingClientRect(); return { id: node.dataset.voiceBubble, left: r.left, top: r.top, right: r.right, bottom: r.bottom }; }));
  const move = event => {
    if (!held.current) return;
    const at = pointed(event);
    setChosen(at === 'mic' || at === 'far' ? '' : at);
  };
  const release = event => {
    const hold = held.current;
    if (!hold) return;
    const at = pointed(event); // before the bubbles go
    endHold();
    const control = recording();
    if (!control || control.state === 'idle') return; // it never started, or it failed
    if (micShort(Date.now() - hold.at, control.heard)) control.cancel();
    else if (at === 'far') control.stop();
    else finishAndSend(at === 'mic' ? plainRelease(translation) : at);
  };
  const lost = () => {
    if (!held.current) return;
    endHold();
    recording()?.stop();
  };

  return { state, mode, sending, message, translation, bubbles, chosen, toggle, press, move, release, lost };
}
const NO_BUBBLES = [];
// The caption of a chosen bubble, a whole sentence each; without a translator there are two outcomes to name.
const RELEASE_TEXT = {
  'translate-box': 'Release: translate, into the box', 'translate-send': 'Release: translate and send',
  'spoken-box': 'Release: as spoken, into the box', 'spoken-send': 'Release: as spoken, send',
};
const PLAIN_TEXT = { 'spoken-box': 'Release: into the box', 'spoken-send': 'Release: send' };

// The choice bubbles of the held mic: with a translator two rows, "Translate" and "As spoken", each "To input box" and "Send"; else that pair alone. They only
// show: the mic keeps the pointer and reads their places (`pointed`), so they take no event and no focus. Anchored above the line at the mic, inside the
// terminal area (input-block.mjs `bubblePlace`), measured once when they come, so they do not move under the pointer as words arrive.
function VoiceBubbles({ voice }) {
  const shown = voice.bubbles.length > 0;
  const [present, done] = usePresence(shown);
  const last = useRef(NO_BUBBLES);
  if (shown) last.current = voice.bubbles;
  const node = useRef(null);
  const placed = useCallback(element => {
    node.current = element;
    const mic = document.getElementById('h5-line-mic');
    const area = document.getElementById('h5-terminal');
    const line = document.getElementById('h5-bottom');
    if (!element || !mic || !area || !line) return;
    const at = bubblePlace({ mic: mic.getBoundingClientRect(), top: line.getBoundingClientRect().top, area: area.getBoundingClientRect(), width: element.offsetWidth, height: element.offsetHeight });
    element.style.left = `${at.left}px`;
    element.style.top = `${at.top}px`;
    play(element, 'voice-bubbles-in', [{ opacity: 0, transform: 'scale(0.92)' }, { opacity: 1, transform: 'none' }], { duration: DURATION.arrive, easing: EASING.decelerate });
  }, []);
  useLayoutEffect(() => {
    if (shown || !present) return undefined;
    const animation = node.current && play(node.current, 'voice-bubbles-out', [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.92)' }], { duration: DURATION.pageOut, easing: EASING.accelerate, exit: true });
    if (!animation) { done(); return undefined; }
    animation.onfinish = done;
    return () => { animation.onfinish = null; animation.cancel(); };
  }, [shown, present, done]);
  if (!present) return null;
  const list = shown ? voice.bubbles : last.current;
  const grid = list.length > 2;
  const chip = bubble => (
    <Chip
      key={bubble.id} component="div" size="small" label={t(bubble.label)} variant={voice.chosen === bubble.id ? 'filled' : 'outlined'}
      color={voice.chosen === bubble.id || bubble.default ? 'primary' : 'default'} className="h5-voice-bubble" sx={BUBBLE_SX}
      data-voice-bubble={shown ? bubble.id : undefined} data-default={bubble.default ? '' : undefined} data-chosen={voice.chosen === bubble.id ? '' : undefined}
    />
  );
  const rowName = text => <Box component="span" sx={ROW_NAME}>{t(text)}</Box>;
  return (
    <Portal>
      <Paper ref={placed} elevation={8} className="h5-voice-bubbles" aria-hidden="true" data-closing={shown ? undefined : ''} sx={[BUBBLES, grid && { gridTemplateColumns: 'auto auto auto' }]}>
        {grid ? <>{rowName('Translate')}{list.slice(0, 2).map(chip)}{rowName('As spoken')}{list.slice(2).map(chip)}</> : list.map(chip)}
      </Paper>
    </Portal>
  );
}
const BUBBLES = { position: 'fixed', left: 0, top: 0, zIndex: 'tooltip', display: 'grid', gridTemplateColumns: 'auto auto', alignItems: 'center', gap: 0.5, p: 0.5, borderRadius: 2, pointerEvents: 'none', userSelect: 'none', transformOrigin: 'bottom right' };
// No colour transition: the chosen bubble follows the pointer at once.
const BUBBLE_SX = { height: 28, minWidth: 44, typography: 'caption', transition: 'none', [TOUCH]: { height: 44 } };
const ROW_NAME = { px: 0.5, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' };

// The right end of the line: the caption (the recording, the translation, why the mic could not start) and the mic.
export function LineEnd({ ui, voice, translating }) {
  const listening = voice.state === 'listening';
  const [since, setSince] = useState(0);
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!listening) return undefined;
    const start = Date.now();
    setSince(start);
    setAt(start);
    const timer = setInterval(() => setAt(Date.now()), 500);
    return () => clearInterval(timer);
  }, [listening]);
  const kind = voice.message ? 'error'
    : voice.sending || voice.state === 'stopping' ? 'finishing'
      : voice.state === 'connecting' ? 'connecting'
        : listening ? 'listening'
          : translating ? 'translating' : '';
  // What a release does now: the chosen bubble, else the default when that only fills the box.
  const chosen = kind === 'listening' && voice.mode === 'hold' ? voice.chosen : '';
  const boxByDefault = voice.mode === 'hold' && voice.bubbles.some(bubble => bubble.default && bubble.id === 'translate-box');
  const release = chosen ? t((voice.bubbles.length > 2 ? RELEASE_TEXT : PLAIN_TEXT)[chosen]) : '';
  const words = kind === 'error' ? t(voice.message)
    : kind === 'finishing' ? t('Finishing…')
      : kind === 'connecting' ? t('Starting…')
        : kind === 'listening' ? release || tfill(voice.mode !== 'hold' ? 'Listening {1} · Esc to stop' : boxByDefault ? 'Listening {1} · release to translate into the box' : 'Listening {1} · release to send', clockText(at - since))
          : kind === 'translating' ? t('Translating…') : '';
  // The caption takes room from the draft: its wrapped lines are measured again.
  useLayoutEffect(() => { if (ui.actions.refitDraft) ui.actions.refitDraft(); }, [ui, kind, words.length]);
  const title = listening && voice.mode === 'free' ? t('Stop voice input') : t('Hold to speak, release to send');
  return (
    <Box className="h5-ib-end" sx={END}>
      {words ? <Box component="span" className="h5-ib-caption" role="status" aria-live={kind === 'listening' && !release ? 'off' : 'polite'} data-kind={kind} sx={[CAPTION, kind === 'error' && { color: 'error.main' }]}>{words}</Box> : null}
      <ButtonBase
        id="h5-line-mic" className="h5-ib-mic" aria-label={t('Voice input')} title={title} aria-pressed={listening}
        data-state={voice.message ? 'off' : kind === 'connecting' ? 'starting' : kind === 'finishing' ? 'working' : listening ? 'on' : 'idle'}
        onPointerEnter={event => { if (event.pointerType !== 'touch') recording()?.intent(true); }} onPointerLeave={event => { if (event.pointerType !== 'touch') recording()?.intent(false); }}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) recording()?.intent(true); }} onBlur={() => recording()?.intent(false)}
        onPointerDown={voice.press} onPointerMove={voice.move} onPointerUp={voice.release} onPointerCancel={voice.lost} onLostPointerCapture={voice.lost}
        onClick={event => { if (event.detail === 0) voice.toggle(); }} onMouseDown={event => event.preventDefault()} sx={MIC_SX}
      ><Icon name="voice" size={14} /></ButtonBase>
      <VoiceBubbles voice={voice} />
    </Box>
  );
}
const END = { flex: '0 1 auto', minWidth: 0, alignSelf: 'flex-end', display: 'flex', alignItems: 'center', height: 'var(--h5-ib-row)', pl: 1, pr: 0.5 };
const CAPTION = { minWidth: 0, mr: 0.5, typography: 'caption', lineHeight: 'var(--h5-ib-row)', color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const MIC_SX = {
  position: 'relative', flex: '0 0 auto', width: 24, height: 'var(--h5-ib-row)', p: 0, color: 'text.secondary', touchAction: 'none', userSelect: 'none',
  '&:hover': { color: 'text.primary' },
  '&[data-state="off"]': { color: 'text.disabled' },
  // The same three looks as the bar's button (h5.css): a hollow grey ring while the microphone starts, a solid red disc while it records, a faint icon after.
  '&[data-state="working"]': { color: 'text.disabled' },
  '&[data-state="starting"]': {
    color: 'text.disabled',
    '&::before': { content: '""', position: 'absolute', left: '50%', top: '50%', width: 'var(--h5-ib-row)', height: 'var(--h5-ib-row)', transform: 'translate(-50%, -50%)', borderRadius: '50%', boxSizing: 'border-box', border: '1.5px solid currentColor' },
  },
  '& svg': { position: 'relative' },
  '&[data-state="on"]': {
    color: 'error.contrastText',
    '&:hover': { color: 'error.contrastText' },
    '&::before': { content: '""', position: 'absolute', left: '50%', top: '50%', width: 'var(--h5-ib-row)', height: 'var(--h5-ib-row)', transform: 'translate(-50%, -50%)', borderRadius: '50%', bgcolor: 'error.main' },
  },
};

// The handle in the gutter: the same size at the same place folded and open. A click opens or folds the line, a drag (`handlers`) moves it.
export function LineHandle({ open, draft, handlers, onShow, onCollapse }) {
  const name = open ? t('Collapse the input box') : t(draft ? 'Show the input box (draft kept)' : 'Show the input box');
  const title = `${open ? name : `${name} (${SHORTCUT_LABEL})`}\n${t('Right-click the line for tools')}`;
  return (
    <ButtonBase
      className="h5-ib-handle" id="h5-input-block-show" aria-label={t(open ? 'Collapse the input box' : 'Show the input box')} title={title} aria-expanded={open} aria-controls="h5-translate"
      onClick={open ? onCollapse : onShow} onMouseDown={event => event.preventDefault()} {...handlers} sx={HANDLE}
    >
      <Icon name={open ? 'chevronLeft' : 'treeChevron'} size={12} />
      {draft && !open ? <Box component="span" className="h5-ib-dot" aria-hidden="true" sx={DOT} /> : null}
    </ButtonBase>
  );
}
const HANDLE = {
  position: 'relative', flex: '0 0 auto', alignSelf: 'flex-end', width: BLOCK.WIDTH, height: 'var(--h5-ib-handle)', my: 'calc((var(--h5-ib-row) - var(--h5-ib-handle)) / 2)',
  borderRadius: '0 8px 8px 0', color: 'text.disabled', touchAction: 'none', overflow: 'visible', '@media (pointer: fine)': { cursor: 'grab' },
  '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
  // The click area is a little larger than what is drawn: up to the gutter's width, and a few px above and below.
  '&::before': { content: '""', position: 'absolute', top: -4, bottom: -4, left: 0, right: BLOCK.WIDTH - BLOCK.GUTTER },
};
const DOT = { position: 'absolute', top: 0, right: 1, width: 6, height: 6, borderRadius: '50%', bgcolor: 'primary.main', pointerEvents: 'none' };
