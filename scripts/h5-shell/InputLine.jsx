// The parts of the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md): the button on the prompt mark that hands the row over
// (`RowPrompt`), the right end with the caption, the mic and the send arrow (`LineEnd`), and the voice input behind the mic
// (`useLineVoice`). The row itself is the page's own draft box, restyled (Terminal.jsx `BLOCK_SURFACE`); in a chat it stands in the input box and its
// controls are round (`chat`; "The input box and the rows under it" in docs/design/claude-chat-composer.md). The pure rules are in input-block.mjs; recording is
// public/js/voice-input.js, followed here through the events on its button (`#h5-voice`, kept in the page and not shown); the held mic and
// its choice bubbles are voice-hold.mjs and VoiceBubbles.jsx.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import { SHORTCUT_LABEL, clockText, isVoiceShortcut } from './input-block.mjs';
import { blockOpen, foldOf, setBlockOpen } from './input-block-state.mjs';
import { DURATION, EASING, play } from './motion.mjs';
import { TOUCH } from './theme.mjs';
import { keyTick } from './Osk.jsx';
import { useVoiceStatus } from './VoiceBubbles.jsx';
import { micTitle } from './voice-bubbles.mjs';
import { addVoiceGuard, finishVoice, giveUpVoice, pressMic, useVoiceHold, voiceHold } from './voice-hold.mjs';

const BLOCKED = 'Microphone blocked. Allow it in the browser\'s site settings.';
const NOT_SET_UP = 'Voice input is not set up. Open Settings.';
const MESSAGE_MS = 6000;

export const focusBox = () => { const input = document.getElementById('h5-translate-input'); if (input) input.focus({ preventScroll: true }); };
const micButton = () => document.getElementById('h5-voice');
const recording = () => { const button = micButton(); return (button && button.voiceInput) || null; };
const voiceHoldPhase = () => voiceHold.get().phase;
const busy = state => state === 'listening' || state === 'connecting';
export const inBar = node => node === document.body || node === document.documentElement || Boolean(node && node.closest && node.closest('#h5-terminal, #h5-bottom'));

// `block`: the mode is on; `open`: the line is open; `question`: Claude waits for a choice; `target`: the session shown, as a string. Returns the voice state the
// line draws and what the mic, the menu and the keys do. `fixed`: a row that is never folded (a chat's), whatever the terminal's row is. The press on the mic, its bubbles and the outcome of a release are voice-hold.mjs.
export function useLineVoice(ui, { block, open, question, target, fixed = false }) {
  const isOpen = useCallback(() => fixed || blockOpen(foldOf(ui.get())), [fixed, ui]);
  const openRow = useCallback(() => setBlockOpen(foldOf(ui.get()), true), [ui]);
  const [state, setState] = useState('idle'); // the state of voice-input.js: idle, connecting, listening, stopping
  const [message, setMessage] = useState(''); // why it could not start, or why nothing was heard
  const hold = useVoiceHold(); // the held mic, the hands-free recording and the send that waits for the last words
  const sending = hold.sending;
  const mode = hold.phase === 'hold' ? 'hold' : 'free';
  const now = useRef({});
  now.current = { block, question, target, sending, drawn: open };

  // Nothing is sent into Claude's question or from a folded line.
  useEffect(() => (block ? addVoiceGuard(() => !now.current.question && isOpen()) : undefined), [block, isOpen]);
  const giveUp = giveUpVoice;
  const finishAndSend = finishVoice;
  // The same action as the hidden microphone button: start hands-free, or stop.
  const toggle = useCallback(() => {
    const control = recording();
    const button = micButton();
    if (!control || !control.enabled || !button) return;
    if (control.state === 'idle') setMessage('');
    button.click();
  }, []);

  useEffect(() => {
    const button = micButton();
    if (!button) return undefined;
    const changed = event => {
      setState(event.detail.state);
      // Started while folded (the menu of the mouse handle): the line opens, so the recording is seen.
      if (now.current.block && event.detail.state === 'connecting' && !isOpen()) openRow();
    };
    const failed = event => {
      const { denied, notConfigured, silent, message: said } = event.detail;
      // A row that is not drawn (a command runs, the screen has no input line) has no place for words: they are the page's notice.
      if (!now.current.block || !now.current.drawn || !isOpen() || !(denied || notConfigured || silent)) return; // the page's own notice
      event.preventDefault();
      setMessage(denied ? BLOCKED : silent ? said : NOT_SET_UP); // a recording without any sound brings its own words
    };
    button.addEventListener('voice-state', changed);
    button.addEventListener('voice-fail', failed);
    return () => { button.removeEventListener('voice-state', changed); button.removeEventListener('voice-fail', failed); };
  }, [isOpen]);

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
    giveUp();
    setMessage('');
    const control = recording();
    if (control && control.state !== 'idle') control.stop();
  }, [open, giveUp]);

  // The keys of voice input, heard before the draft box's own (h5.js): Ctrl+' starts and stops; while it records, Enter waits for the last words and sends them as
  // spoken, Option/Alt+Enter waits, translates and sends, and
  // Escape only stops (a waiting send: nothing is sent). Escape while the mic is held is voice-hold.mjs: the recording is thrown away.
  useEffect(() => {
    if (!block) return undefined;
    const take = event => { event.preventDefault(); event.stopPropagation(); };
    const key = event => {
      const control = recording();
      if (isVoiceShortcut(event)) {
        if (!inBar(event.target) || !control || !control.enabled) return;
        take(event);
        if (!isOpen()) openRow();
        focusBox();
        toggle();
        return;
      }
      if (!isOpen() || !control) return;
      if (event.key === 'Escape' && !event.isComposing) {
        if (event.target.closest && event.target.closest('[role="menu"], .MuiPopover-root')) return;
        if (voiceHoldPhase() === 'hold') return;
        if (now.current.sending) giveUp();
        else if (busy(control.state) && inBar(event.target)) control.stop();
        else return;
        take(event);
        return;
      }
      if (event.key !== 'Enter' || event.target.id !== 'h5-translate-input' || event.shiftKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
      if (control.state === 'idle' && !now.current.sending) return;
      take(event);
      if (event.repeat || now.current.sending) return;
      finishAndSend(event.altKey ? 'other' : 'enter'); // Enter: send, translated as "When you release the mic" says; Option/Alt+Enter: the opposite
    };
    // The on-screen keyboard that gives no usable keydown for Return (keyCode 229, or Shift with its capitals on): the same as that Enter above.
    const lineBreak = event => {
      if (event.inputType !== 'insertLineBreak' || event.isComposing || event.target.id !== 'h5-translate-input' || !isOpen()) return;
      if (ui.get().input === 'pointer' || ui.get().hasKeyboard) return; // a keyboard's Shift+Enter is a new line
      const control = recording();
      if (!control || (control.state === 'idle' && !now.current.sending)) return;
      take(event);
      if (!now.current.sending) finishAndSend('enter');
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('beforeinput', lineBreak, true);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('beforeinput', lineBreak, true); };
  }, [ui, block, toggle, finishAndSend, giveUp, isOpen]);

  // A press on the mic: hold to talk, or a click for hands-free (voice-hold.mjs).
  const press = event => { if (event.button === 0) setMessage(''); pressMic(event); };

  return { state, mode, sending, message, hold, toggle, press };
}

// Touch: the send arrow held for `HOLD_LINE_MS` makes a new line at the caret (the Return of the on-screen keyboard sends), with a tick; the click of
// that press is then nothing (`quietRelease`). A finger that moves away, or a shorter press, is not a hold.
const HOLD_LINE_MS = 500;
const HOLD_SLOP = 10;
// The row may have changed under the finger by the time it lifts, so the click of that release is dropped; the next press, however soon, is the person's
// and works.
const RELEASE_MS = 300;
function quietRelease() {
  let timer = 0;
  const end = () => {
    clearTimeout(timer);
    window.removeEventListener('click', drop, true);
    for (const type of ['pointerup', 'pointercancel']) window.removeEventListener(type, up, true);
    window.removeEventListener('pointerdown', end, true);
  };
  const drop = event => { event.preventDefault(); event.stopPropagation(); end(); };
  const up = () => {
    window.addEventListener('pointerdown', end, true);
    clearTimeout(timer);
    timer = setTimeout(end, RELEASE_MS);
  };
  window.addEventListener('click', drop, true);
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, up, true);
}
function useHoldLine(ui, on) {
  const hold = useRef({ timer: 0, x: 0, y: 0 });
  const stop = useCallback(() => clearTimeout(hold.current.timer), []);
  useEffect(() => stop, [stop]);
  if (!on) return {};
  return {
    onPointerDown: event => {
      stop();
      Object.assign(hold.current, { x: event.clientX, y: event.clientY });
      if (event.button !== 0) return;
      hold.current.timer = setTimeout(() => {
        quietRelease();
        keyTick();
        if (ui.actions.insertNewline) ui.actions.insertNewline();
      }, HOLD_LINE_MS);
    },
    onPointerMove: event => { if (Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > HOLD_SLOP) stop(); },
    onPointerUp: stop, onPointerCancel: stop, onPointerLeave: stop,
    onContextMenu: event => event.preventDefault(), // the system's own long press menu
  };
}

// The right end of the row: the caption (the recording, the translation, why the mic could not start), the mic and, while the row holds text, the send arrow
// (`#h5-translate-send`: the plain send, as typed, by the form's submit; held on a touch screen: a new line). On a touch screen, while the text holds Chinese
// (`chinese`), a "Translate and send" button stands left of the arrow (`#h5-line-translate`). The arrow stays in the tree without a size while there is no text,
// so the voice outcomes can press it. `tools`: what the "+" before the mic does (a computer: the tools' menu, opened at the button; a touch screen: the
// floating window of keys and tools), null for no "+". `upload`: a chat's "+", which opens the file picker at once, in the place of `tools` (the owner's
// decision, 2026-12-28); with a pointer the press also puts the caret into the box, so what is chosen can be sent with Enter. `before`: a control a host puts
// left of the send arrow (a chat's Stop).
export function LineEnd({ ui, voice, translating, pointer = true, draft = false, chinese = false, typedSend = 'typed', voiceRelease = 'spoken-send', tools = null, upload = false, before = null, chat = false, two = false }) {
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
  // While the mic is held the caption is the listening line of the bubbles: what a release does now.
  const held = useVoiceStatus(voice.hold);
  const release = voice.hold.phase === 'hold' && (voice.hold.pick !== 'mic' || kind === 'listening') ? held.text : '';
  const picked = voice.hold.phase === 'hold' && voice.hold.pick !== 'mic';
  const words = kind === 'error' ? t(voice.message)
    : release ? release
      : kind === 'finishing' ? t('Finishing…')
        : kind === 'connecting' ? t('Starting…')
          : kind === 'listening' ? tfill('Listening {1} · Esc to stop', clockText(at - since))
            : kind === 'translating' ? t('Translating…') : '';
  // The caption takes room from the draft: its wrapped lines are measured again.
  const sendShown = draft && !kind;
  const translateShown = !pointer && sendShown && chinese;
  useLayoutEffect(() => { if (ui.actions.refitDraft) ui.actions.refitDraft(); }, [ui, kind, words.length, sendShown, translateShown]);
  const title = t(micTitle(voiceRelease, pointer, listening && voice.mode === 'free'));
  const holdLine = useHoldLine(ui, !pointer);
  const sends = typedSend === 'translated' ? ['Translate and send', 'Translate and send. Hold: new line']
    : typedSend === 'box' && chinese ? ['Translate into the box', 'Translate into the box. Hold: new line'] : ['Send', 'Send. Hold: new line'];
  const sendName = t(sends[pointer ? 0 : 1]);
  const otherName = t(typedSend === 'typed' ? 'Translate and send' : 'Send as typed');
  // In a chat's two-row box the send mark always has its place, a dim ring while there is nothing to send.
  const empty = two && !sendShown;
  // A finger on a control of the row leaves the focus in the field, so the on-screen keyboard stays. Cancelling `mousedown` (each control does, for a
  // mouse) is not enough on Android: its long press moves the focus by itself unless `pointerdown` is cancelled. The click still comes.
  const keepFocus = pointer ? undefined : event => { if (event.target.closest('button, label')) event.preventDefault(); };
  return (
    <Box className="h5-ib-end" sx={chat ? [END, CHAT_END, two && CHAT_END_TWO] : END} onPointerDown={keepFocus}>
      {words ? <Box component="span" className="h5-ib-caption" role="status" aria-live={kind === 'listening' && !picked ? 'off' : 'polite'} data-kind={kind} sx={[CAPTION, chat && { mr: 0.75 }, two && { order: -3 }, (kind === 'error' || voice.hold.pick === 'cancel') && { color: 'error.main' }]}>{words}</Box> : null}
      {/* A label of the page's own file input: the finger taps it and the picker opens natively, also in iOS WebKit. A keyboard's Enter or Space reaches
          `onClick` as a key event and clicks the input. */}
      {upload ? (
        <ButtonBase component="label" htmlFor="h5-image-picker" id="h5-line-tools" data-track="h5-line-upload" className="h5-ib-tools" aria-label={t('Upload image or file')} title={t('Upload image or file')}
          onClick={event => { if (pointer) focusBox(); if (event.type !== 'click') document.getElementById('h5-image-picker')?.click(); }} onMouseDown={event => event.preventDefault()} sx={chat ? [TAP, CHAT_CONTROL, two && CHAT_PLUS_TWO] : TAP}>
          <Icon name="add" size={14} />
        </ButtonBase>
      ) : tools ? (
        <ButtonBase id="h5-line-tools" className="h5-ib-tools" aria-label={t('Tools')} title={t('Tools')} aria-haspopup="menu" onClick={event => tools(event.currentTarget)} onMouseDown={event => event.preventDefault()} sx={chat ? [TAP, CHAT_CONTROL, two && CHAT_PLUS_TWO] : TAP}>
          <Icon name="add" size={14} />
        </ButtonBase>
      ) : null}
      <ButtonBase
        id="h5-line-mic" className="h5-ib-mic" data-voice-mic="" data-voice-caption="" data-voice-clear="h5-bottom" aria-label={t('Voice input')} title={title} aria-pressed={listening}
        data-state={voice.message ? 'off' : kind === 'connecting' ? 'starting' : kind === 'finishing' ? 'working' : listening ? 'on' : 'idle'}
        onPointerEnter={event => { if (event.pointerType !== 'touch') recording()?.intent(true); }} onPointerLeave={event => { if (event.pointerType !== 'touch') recording()?.intent(false); }}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) recording()?.intent(true); }} onBlur={() => recording()?.intent(false)}
        onPointerDown={voice.press}
        onClick={event => { if (event.detail === 0) voice.toggle(); }} onMouseDown={event => event.preventDefault()} sx={chat ? [...MIC_SX, CHAT_CONTROL, CHAT_MIC] : MIC_SX}
      ><Icon name="voice" size={14} /></ButtonBase>
      {before}
      {translateShown ? (
        <ButtonBase id="h5-line-translate" className="h5-ib-translate" type="button" disabled={translating} aria-label={otherName} title={otherName}
          onClick={() => { if (ui.actions.translateDraft) ui.actions.translateDraft(); }} onMouseDown={event => event.preventDefault()} sx={chat ? [...TRANSLATE_SX, CHAT_CONTROL, CHAT_TRANSLATE, two && { order: -2 }] : TRANSLATE_SX}
        >{t(typedSend === 'typed' ? 'EN' : 'Raw')}</ButtonBase>
      ) : null}
      <ButtonBase
        id="h5-translate-send" className="h5-ib-send" type="button" disabled={translating} aria-label={sendName} title={sendName} {...(empty ? null : holdLine)}
        onClick={() => { if (!empty) document.getElementById('h5-translate')?.requestSubmit(); }} aria-disabled={empty ? true : undefined}
        aria-hidden={sendShown || two ? undefined : true} tabIndex={sendShown || two ? 0 : -1} data-shown={sendShown ? '' : undefined} onMouseDown={event => event.preventDefault()} sx={chat ? [...SEND_SX, CHAT_CONTROL, CHAT_SEND, empty && CHAT_SEND_EMPTY] : SEND_SX}
      ><Icon name={chat ? 'arrowUp' : 'send'} size={14} /></ButtonBase>
    </Box>
  );
}
// The controls in a chat's input box (`theme.chat.box`): round, "+" and the microphone 28px with a pointer, 40px wide and as high as the line to touch,
// each with a tap area of at least 44 x 44px that draws nothing. Send, Stop and "Translate and send" draw their own round mark (`::before`) inside it.
const CHAT_END = theme => ({
  height: theme.chat.box.line, columnGap: `${theme.chat.box.controlGap}px`, pl: '2px', pr: 0,
  [TOUCH]: { height: theme.chat.box.lineTouch, columnGap: `${theme.chat.box.controlGapTouch}px` },
});
const CHAT_CONTROL = theme => {
  const box = theme.chat.box;
  return {
    width: box.control, height: box.control, borderRadius: '50%', '& svg': { width: box.icon, height: box.icon },
    '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover', color: 'text.primary' } },
    [TOUCH]: {
      width: box.controlWidthTouch, height: box.lineTouch, borderRadius: `${box.lineTouch / 2}px`, '& svg': { width: box.iconTouch, height: box.iconTouch },
      '&::after': { content: '""', position: 'absolute', left: (box.controlWidthTouch - box.tap) / 2, right: (box.controlWidthTouch - box.tap) / 2, top: (box.lineTouch - box.tap) / 2, height: box.tap },
    },
  };
};
// The two-row box (chat-box-rows.mjs): "+" at the left end of the second row, its icon on the draft's left edge. The others stand at the right end in
// the order "Translate and send", Stop, microphone, send, so what appears there while typing moves nothing that was to its right.
const CHAT_END_TWO = { pl: 0 };
const CHAT_PLUS_TWO = theme => {
  const box = theme.chat.box;
  return { order: -4, mr: 'auto', ml: `${(box.icon - box.control) / 2}px`, [TOUCH]: { ml: `${(box.iconTouch - box.controlWidthTouch) / 2}px` } };
};
// Nothing to send in the two-row box: the send mark as a dim ring in its place.
const CHAT_SEND_EMPTY = theme => ({
  '&:not([data-shown])': {
    width: theme.chat.box.control, ml: `${theme.chat.box.markGap}px`, overflow: 'visible', visibility: 'visible', pointerEvents: 'auto', cursor: 'default',
    color: 'text.disabled', [TOUCH]: { width: theme.chat.box.controlWidthTouch, ml: 0 },
    '&::before': { backgroundColor: 'transparent', border: `1px solid ${theme.chat.lineFocus}` },
  },
  '@media (hover: hover)': { '&:hover': { color: 'text.disabled' } },
});
// The microphone's ring while it starts and its red disc while it records fill the 28px button.
const CHAT_MIC = theme => ({
  '&[data-state="starting"]::before, &[data-state="on"]::before': { width: theme.chat.box.mark, height: theme.chat.box.mark },
  '&[data-state="on"]:hover': { color: 'error.contrastText' },
});
const roundMark = (theme, look) => ({
  content: '""', position: 'absolute', left: '50%', top: '50%', width: theme.chat.box.mark, height: theme.chat.box.mark, transform: 'translate(-50%, -50%)', borderRadius: '50%', boxSizing: 'border-box', ...look,
});
const marked = theme => ({
  ml: `${theme.chat.box.markGap}px`, '& > *': { position: 'relative' }, '& svg': { position: 'relative', width: theme.chat.box.markIcon, height: theme.chat.box.markIcon },
  '@media (hover: hover)': { '&:hover': { bgcolor: 'transparent' } },
  [TOUCH]: { ml: 0, '& svg': { width: theme.chat.box.markIcon, height: theme.chat.box.markIcon } },
});
const CHAT_STOP = theme => ({
  ...marked(theme), '& svg': { position: 'relative', width: 12, height: 12 }, [TOUCH]: { ml: 0, '& svg': { width: 12, height: 12 } },
  '&::before': roundMark(theme, { border: `1px solid ${theme.chat.lineFocus}` }),
});
const CHAT_SEND = theme => ({
  ...marked(theme), color: 'primary.contrastText', '&::before': roundMark(theme, { backgroundColor: theme.palette.primary.main }),
  '@media (hover: hover)': { '&:hover': { bgcolor: 'transparent', color: 'primary.contrastText' } },
  '&.Mui-disabled': { color: 'text.disabled', '&::before': { backgroundColor: theme.chat.raised } },
  '&:not([data-shown])': { width: 0, ml: 0, overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none', [TOUCH]: { width: 0 } },
});
const CHAT_TRANSLATE = theme => ({
  width: 'auto', minWidth: theme.chat.box.mark, px: 1, ml: `${theme.chat.box.markGap}px`, color: 'primary.main', fontSize: 12, fontWeight: 600,
  '&::before': { content: '""', position: 'absolute', left: 2, right: 2, top: `calc(50% - ${theme.chat.box.mark / 2}px)`, height: theme.chat.box.mark, borderRadius: `${theme.chat.box.mark / 2}px`, border: `1px solid ${theme.chat.line}`, boxSizing: 'border-box' },
  [TOUCH]: { width: 'auto', minWidth: theme.chat.box.controlWidthTouch, px: '10px', ml: 0, fontSize: 13 },
});
// Stop, a chat's control left of the send arrow while Claude works (`LineEnd` `before`): a small filled square, in a ring in a chat's input box (`chat`).
export function RowStop({ onStop, chat = false, two = false }) {
  return <ButtonBase id="h5-chat-stop" className="h5-ib-stop" type="button" aria-label={t('Stop')} title={t('Stop')} onClick={onStop} onMouseDown={event => event.preventDefault()} sx={chat ? [...STOP_SX, CHAT_CONTROL, CHAT_STOP, two && { order: -1 }] : STOP_SX}><Icon name="stopSquare" size={12} /></ButtonBase>;
}
// A control of the row is drawn 14px in a box one row high; in touch input mode the box is 32px wide (`theme.inputRow.widthTouch`: the controls stand side by
// side with no gap) and its tap area reaches 44px high around the row (`::after`, which takes the tap and draws nothing). Where that meets the area of a chat's footer words under the row, the row's control wins (`zIndex`).
const TAP = theme => ({
  position: 'relative', flex: '0 0 auto', width: theme.inputRow.tap, height: 'var(--h5-ib-row)', p: 0, color: 'text.secondary', userSelect: 'none',
  '&:hover': { color: 'text.primary' },
  [TOUCH]: { width: theme.inputRow.widthTouch, minHeight: 0, zIndex: 1, '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: `calc((var(--h5-ib-row) - ${theme.inputRow.tapTouch}px) / 2)`, height: theme.inputRow.tapTouch } },
});
const END = { flex: '0 1 auto', minWidth: 0, alignSelf: 'flex-end', display: 'flex', alignItems: 'center', height: 'var(--h5-ib-row)', pl: 1, pr: 0.5, fontFamily: theme => theme.typography.fontFamily };
const CAPTION = { minWidth: 0, mr: 0.5, typography: 'caption', lineHeight: 'var(--h5-ib-row)', color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const MIC_SX = [TAP, {
  touchAction: 'none',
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
}];
const STOP_SX = [TAP, { color: 'text.primary' }];
// "Translate and send": a text label in the size of the row's icons, on the row's own line.
const TRANSLATE_SX = [TAP, { typography: 'button', fontSize: 14, lineHeight: 'var(--h5-ib-row)', letterSpacing: 0, textTransform: 'none', '&.Mui-disabled': { color: 'text.disabled' } }];
// The send arrow, in the primary colour; without a size while the row holds no text.
const SEND_SX = [TAP, theme => ({
  color: theme.inputRow.send, '&:hover': { color: theme.inputRow.send }, '&.Mui-disabled': { color: 'text.disabled' },
  '&:not([data-shown])': { width: 0, overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none', [TOUCH]: { width: 0 } },
})];

// The button that hands the row over (`#h5-row-prompt`). Whose input it is, is told by the cursor alone: ours has the green caret on an opaque row, the
// terminal's own shows with its own cursor and no row. The button draws nothing: it lies on the program's own marker, the two cells left of the text
// (`--h5-ib-mark`, Terminal.jsx `useRowPlace`), 44px high in touch input mode. A click or tap folds our row away or brings it back; with a pointer a drag
// that starts on it is given to the terminal, which selects text.
const OWNER_NAME = { ours: 'Use the terminal\'s own input', terminal: 'Use the input line' };
const DRAG_SLOP = 4;
// A press that moves is a selection, not a click: the button steps out of the way and the terminal under it gets the press where it began.
function passDrag(event) {
  if (event.pointerType !== 'mouse' || event.button !== 0) return;
  const button = event.currentTarget;
  const start = { x: event.clientX, y: event.clientY };
  const stop = () => { window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', stop, true); button.style.pointerEvents = ''; };
  const move = next => {
    if (button.style.pointerEvents === 'none' || Math.hypot(next.clientX - start.x, next.clientY - start.y) <= DRAG_SLOP) return;
    button.style.pointerEvents = 'none';
    const under = document.elementFromPoint(start.x, start.y);
    if (under) under.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, clientX: start.x, clientY: start.y, button: 0, buttons: 1, detail: 1 }));
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', stop, true);
}
export function RowPrompt({ owner, onTap }) {
  const name = t(OWNER_NAME[owner] || OWNER_NAME.ours);
  return (
    <ButtonBase
      className="h5-ib-prompt" id="h5-row-prompt" data-owner={owner || undefined} aria-label={name} title={owner === 'terminal' ? `${name} (${SHORTCUT_LABEL})` : owner === 'ours' ? `${name} (Esc)` : name}
      aria-pressed={owner === 'ours'} aria-controls="h5-translate" onClick={onTap} onMouseDown={event => event.preventDefault()} onPointerDown={passDrag} sx={ZONE}
    />
  );
}
const TAP_AREA = theme => ({ content: '""', position: 'absolute', left: 0, right: 0, top: `calc((var(--h5-ib-row) - ${theme.inputRow.tapTouch}px) / 2)`, height: theme.inputRow.tapTouch });
// On the first row of the program's input (a draft of ours grows above it).
const ZONE = theme => ({
  position: 'absolute', right: '100%', bottom: 'calc((var(--h5-ib-lines, 1) - 1) * var(--h5-ib-row))', width: 'var(--h5-ib-mark, 2ch)', height: 'var(--h5-ib-row)', minWidth: 0, p: 0, m: 0, borderRadius: 0, overflow: 'visible',
  '@media (pointer: fine)': { cursor: 'pointer' },
  [TOUCH]: { '&::after': TAP_AREA(theme) },
});

// The caption "Terminal's input" after a fold on a touch screen: at the right end of the folded row, or on the rule above it when the terminal's own input
// holds text at the fold (`onRule`: a long text reaches the right end). Its opaque box begins on a cell of the terminal, so it never cuts a letter in half. Shown for a moment (`ms`: the theme's
// `inputRow.noteMs`), then it fades (motion.mjs; with reduced motion it is gone at once). `since`: a number that changes with each fold; 0 shows nothing.
export function FoldNote({ since, ms, onRule = false }) {
  const [shown, setShown] = useState(0);
  const node = useRef(null);
  const rule = useRef(false); // where it stands is decided at the fold and stays: it does not jump when the first key is typed
  useLayoutEffect(() => {
    const box = node.current && node.current.firstElementChild;
    const mark = document.getElementById('h5-row-prompt');
    const cell = mark ? mark.getBoundingClientRect().width / 2 : 0; // the marker's button is two cells wide
    if (!box || !(cell > 0)) return;
    box.style.width = '';
    const words = box.getBoundingClientRect();
    const from = words.left - mark.getBoundingClientRect().left;
    box.style.width = `${(words.width + from - Math.floor(from / cell) * cell).toFixed(2)}px`;
  }, [shown]);
  useEffect(() => {
    if (!since) { setShown(0); return undefined; }
    rule.current = onRule;
    setShown(since);
    let animation = null;
    const timer = setTimeout(() => {
      animation = node.current && play(node.current, 'input-row-note-out', [{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.pageOut, easing: EASING.accelerate, exit: true });
      if (!animation) { setShown(0); return; }
      animation.onfinish = () => setShown(0);
    }, ms);
    return () => { clearTimeout(timer); if (animation) { animation.onfinish = null; animation.cancel(); } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [since, ms]);
  if (!shown || shown !== since) return null;
  return <Box ref={node} className="h5-ib-note" id="h5-row-note" role="status" data-rule={rule.current ? '' : undefined} sx={NOTE}><span>{t('Terminal\'s input')}</span></Box>;
}
// As wide as the terminal area from the mark on (`--h5-ib-span`, Terminal.jsx `useRowPlace`), the words at its right end on the terminal's background.
const NOTE = theme => ({
  position: 'absolute', left: 0, bottom: 0, '&[data-rule]': { bottom: 'calc(var(--h5-ib-lines, 1) * var(--h5-ib-row))' }, width: 'var(--h5-ib-span, 100%)', height: 'var(--h5-ib-row)', boxSizing: 'border-box', textAlign: 'right', pointerEvents: 'none',
  fontFamily: theme.typography.fontFamily, ...theme.typography.caption, lineHeight: 'var(--h5-ib-row)', color: 'text.secondary', whiteSpace: 'nowrap',
  '& > span': { display: 'inline-block', boxSizing: 'border-box', height: '100%', verticalAlign: 'top', pl: 1, pr: 1.5, bgcolor: 'var(--h5-ib-bg, var(--h5-bg))' },
});
