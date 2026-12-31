import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ViewControlScreen, ViewOverlayScreen } from './lazy-screens.jsx';
import Badge from '@mui/material/Badge';
import { alpha } from '@mui/material/styles';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import OutlinedInput from '@mui/material/OutlinedInput';
import Paper from '@mui/material/Paper';
import ToggleButton from '@mui/material/ToggleButton';
import { Pill, api, named, t, tfill } from './common.jsx';
import { keep } from './keep.mjs';
import { PartBoundary } from './PartBoundary.jsx';
import CircularProgress from '@mui/material/CircularProgress';
import { cutTitleProps } from './cut-title.mjs';
import { Icon } from './Icons.jsx';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import { overlay } from './overlay.mjs';
import { asksOfSession, needsTotal, requestKey, requestsOfSession, sendAnswer } from './attention-browser-requests.mjs';
import { BrowserAsk } from './BrowserAsk.jsx';
import { BrowserRequestCard } from './AttentionBrowserRequests.jsx';
import { rowLabel, sizeText } from './upload-model.mjs';
import { ChatSuggestionsScreen, ChatToolsScreen } from './lazy-screens.jsx';
import { commandsFor } from './commands.mjs';
import { orderCommands, recordUse, usedLabel, usesFor } from './command-recency.mjs';
import { TerminalKeyboard, keyTick } from './Osk.jsx';
import { KEY, KEYS, KeyButtons, MORE_KEYS, useKeyPress, OskKeys } from './key-pad.jsx';
import { CHAT_SIZE, DENSE_SIZES, LAYER, TOUCH, safeFoot } from './theme.mjs';
import { columnStatus } from './session-state.mjs';
import { DURATION, EASING, play } from './motion.mjs';
import { BLOCK, VOICE_SHORTCUT_LABEL, boxSize, inputRowKind, isOpenShortcut, onPromptRow, promptTap, requestPlace, rightInset, rowMode, rowOwner, QUESTION_SETTLE_MS, reopenAfterQuestion, clampBottom, createAwayGate, followWanted, keysWhenAway, tapBand, AWAY_TAP_MS, rowTakesFocus } from './input-block.mjs';
import { FoldNote, LineEnd, RowPrompt, RowStop, focusBox, inBar, useLineVoice } from './InputLine.jsx';
import { useTheme } from '@mui/material/styles';
import { blockEnabled, blockOpen, boxRange, foldOf, handleBox, setBlockOpen, setBoxRange, setFooterSlot, setPhraseSlot, subscribe as subscribeBlock, subscribeHandle, subscribeRange } from './input-block-state.mjs';
import { shallowEqual } from './store.mjs';
import { countRender, useStore, useStoreKeys } from './use-store.mjs';
import { useChatBoxRows } from './chat-box-rows.mjs';
import { useBackSurface } from './use-back-surface.mjs';

// The terminal area. h5.js puts the xterm element in after these; React draws only the note and the copy bars (the mouse handle, which also
// scrolls, is drawn by the mouse ball's chunk, MouseBall.jsx).
const TERMINAL_KEYS = ['empty', 'emptyCreate', 'clipboard', 'openLink', 'link', 'shownTarget', 'browserRequests', 'viewSwitch', 'viewBusy', 'chat'];
export function TerminalArea({ ui }) {
  const state = useStoreKeys(ui, TERMINAL_KEYS);
  countRender('TerminalArea');
  return (
    <Box component="main" className="h5-terminal" id="h5-terminal">
      {/* Inside the element, which also holds the terminal itself (h5.js puts it there): a bar that cannot be drawn leaves the terminal. */}
      <PartBoundary ui={ui} inline sx={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: LAYER.overHandle }}>
        {state.empty ? (
          <div className="h5-empty" id="h5-empty">
            <span>{t(state.empty)}</span>
            {state.emptyCreate ? <Button id="h5-empty-new" variant="outlined" onClick={() => ui.actions.newSessionFromEmpty()}>{t('New session')}</Button> : null}
          </div>
        ) : null}
        {/* The copy bar, one for every copy from the terminal (public/js/terminal-clipboard.js): kind 'ask' is a program's copy without a recent
            gesture of the user (nothing is written before Copy); kind 'tap' is a copy the browser refused to write (a page selection or a program's
            copy alike), written inside this tap. The preview is one line, cut to the bar's width; later output cannot change it.
            It is a filled blue bar (`notice` in theme.mjs, white text) so it stands out from the dark terminal: the copy icon, a title line,
            the preview, then Copy (a white filled button) and Cancel (a text button). Keyed by the request, so each new request slides in and
            pulses once (h5.css; off with reduced motion). It hides by itself after `bar.ttl`, shown by a countdown line. */}
        {state.clipboard ? <ClipboardBar key={state.clipboard.id} bar={state.clipboard} ui={ui} /> : null}
        {state.openLink ? <OpenLinkBar key={state.openLink.id} bar={state.openLink} ui={ui} /> : null}
        {linkLost(state.link, state.shownTarget) ? <LostBanner link={state.link} ui={ui} /> : null}
        <SessionRequest state={state} ui={ui} />
        <ViewOverlayScreen state={state} ui={ui} />
      </PartBoundary>
    </Box>
  );
}

// The lost connection of the shown session (h5.js `syncLink`: `state.link` = { sourceKey, taskId, terminalId, retryAt } while it is down; `retryAt` is the
// time of the next try, null when none is planned). A banner over the top of the terminal on the header's 1dp surface replaces the status lines that were
// written into the output: "Disconnected. Reconnecting in N s" (counting down; "Disconnected." alone with no retry planned) and the text button
// "Reconnect now", which tries at once. It goes when the connection is back.
const linkLost = (link, target) => Boolean(link && target && link.sourceKey === target.sourceKey && String(link.taskId) === String(target.taskId) && String(link.terminalId) === String(target.terminalId));
function LostBanner({ link, ui }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!link.retryAt) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [link.retryAt]);
  const seconds = link.retryAt ? Math.max(0, Math.ceil((link.retryAt - now) / 1000)) : null;
  // `trying`: a try is in flight (the service answered and the page is connecting again): the countdown makes no sense until it fails.
  const text = link.trying ? t('Reconnecting…') : seconds === null ? t('Disconnected.') : t(`Disconnected. Reconnecting in ${seconds} s`);
  return (
    <Box
      className="h5-lost-banner" id="h5-lost-banner" role="status" data-retry={link.retryAt ? '' : undefined} onMouseDown={event => event.preventDefault()}
      sx={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: LAYER.overHandle + 1, bgcolor: 'background.paper', backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', px: 2, py: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5 }}
    >
      {seconds === null && !link.trying ? null : <CircularProgress size={20} thickness={5} aria-hidden="true" sx={{ flex: '0 0 auto', color: 'warning.main' }} />}
      <Box component="span" className="h5-lost-text" sx={{ flex: '1 1 auto', minWidth: 0, typography: 'body2', color: 'text.primary' }}>{text}</Box>
      <Button id="h5-reconnect-now" size="small" onClick={() => ui.actions.reconnectNow()} sx={{ flex: '0 0 auto', ml: 'auto', [TOUCH]: { minHeight: 44 } }}>{t('Reconnect now')}</Button>
    </Box>
  );
}

// The requests of the session shown ("Browser requests" in docs/design/page-attention.md): a risky action of this session's browser work waits for
// the person, so it is answered where the person is looking. A browser question is the chat's request card (BrowserAsk.jsx): in a chat the chat view
// draws it on its input box; in a terminal it floats here, at the bottom, over the agent's output and under the copy and link bars at the top. A request
// about T-Agent's own settings keeps the blue card of "Needs you" (AttentionBrowserRequests.jsx), in either view.
// With the input row (`#h5-bottom[data-block]`, "The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md) the bar floats over
// the terminal and reserves nothing, so the card keeps clear of it by itself: 32px from the left edge (the handle is 20px wide, the terminal's gutter 24px; h5.css), and
// above (or under) the open box (`useRequestPlace`, `requestPlace` in input-block.mjs), never behind it.
const REQUEST_SPOT = { position: 'absolute', left: 8, right: 8, bottom: 8, mx: 'auto', maxWidth: 560, maxHeight: 'calc(100% - 16px)', zIndex: LAYER.overHandle, display: 'flex', flexDirection: 'column', gap: 0.5 };
// Writes the card's bottom (and its layer, when the window leaves no room beside the box) straight to the element: it follows a dragged or growing box and a card that
// changes height without drawing React again. Only an open input row has any effect; otherwise `bottom` stays 8px as in the style above.
function useRequestPlace(spot, on) {
  useLayoutEffect(() => {
    const node = spot.current;
    const area = node && node.parentElement;
    if (!on || !node || !area) return undefined;
    const place = () => {
      const { bottom, over } = requestPlace({ areaHeight: area.clientHeight, cardHeight: node.offsetHeight, box: boxRange() });
      node.style.bottom = `${bottom}px`;
      node.style.zIndex = over ? String(LAYER.overHandle + 1) : '';
    };
    place();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    if (observer) { observer.observe(node); observer.observe(area); }
    const stop = subscribeRange(place);
    return () => { if (observer) observer.disconnect(); stop(); node.style.bottom = ''; node.style.zIndex = ''; };
  }, [spot, on]);
}
function SessionRequest({ state, ui }) {
  const [busy, setBusy] = useState(null);
  const spot = useRef(null);
  const [asking, setAsking] = useState(false); // the card, or the line that follows it, is drawn
  const target = state.shownTarget;
  const askKey = !target || state.chat ? '' : JSON.stringify([target.sourceKey, String(target.taskId), String(target.terminalId)]);
  const mine = requestsOfSession(state.browserRequests || [], target).filter(request => request.kind === 'setting');
  useRequestPlace(spot, mine.length > 0 || asking);
  return (
    <Box ref={spot} className="h5-session-request" id={mine.length || asking ? 'h5-session-request' : undefined} sx={REQUEST_SPOT} onMouseDown={event => event.preventDefault()}>
      {askKey ? <BrowserAsk key={askKey} ui={ui} floating onShown={setAsking} /> : null}
      {mine.length ? <SettingRequest mine={mine} ui={ui} busy={busy} setBusy={setBusy} /> : null}
    </Box>
  );
}
function SettingRequest({ mine, ui, busy, setBusy }) {
  const request = mine[0];
  const key = requestKey(request);
  const answer = async value => {
    if (busy) return;
    setBusy(key);
    try { await sendAnswer(ui, request, value, { api, t }); } finally { setBusy(null); }
  };
  return (
    <>
      <BrowserRequestCard key={key} request={request} busy={busy === key} onAnswer={value => { void answer(value); }} />
      {mine.length > 1 ? (
        <Typography className="h5-session-request-more" variant="caption" component="div" sx={{ alignSelf: 'center', px: 1, borderRadius: 1, bgcolor: 'background.paper', color: 'text.secondary' }}>
          {t('{1} more after this one').replace('{1}', String(mine.length - 1))}
        </Typography>
      ) : null}
    </>
  );
}

// The copy bar. A thin line along its bottom edge counts down `bar.ttl` (decorative, aria-hidden; static while held, restarted for each new
// `bar.round`, hidden with reduced motion). A mouse over the bar or the keyboard focus inside it holds the timer (`clipboardHold`); a touch on
// Copy / Cancel just acts. Translate (between them) puts the text into Chinese: the timer is held while it runs (`bar.translating`), the result
// (`bar.translation`) replaces the one-line preview, "Copy translation" takes the place of Translate, a failure shows its message under the preview
// ("The copy bar" in docs/design/page-terminal-and-bottom-bar.md). Copy always writes the original text.
// The title by kind: a request from the program (`ask`), a write the browser refused (`tap`), a copy that was written (`copied`, with Translate).
function clipboardTitle(bar, tr, fill) {
  if (bar.kind === 'ask') return tr('Copy request from the terminal');
  if (bar.kind === 'copied') return bar.chars === 1 ? tr('Copied 1 character') : fill('Copied {1} characters', bar.chars);
  return tr('Press Copy to finish copying');
}
function ClipboardBar({ bar, ui }) {
  const on = useRef({ hover: false, focus: false, held: false });
  const hold = (key, value) => {
    on.current[key] = value;
    const held = on.current.hover || on.current.focus;
    if (held === on.current.held) return;
    on.current.held = held;
    ui.actions.clipboardHold(held);
  };
  const hover = value => event => { if (event.pointerType === 'mouse') hold('hover', value); };
  const done = Boolean(bar.translation && bar.translation.state === 'done');
  const failed = Boolean(bar.translation && bar.translation.state === 'error');
  const copied = bar.kind === 'copied';
  return (
    <Paper
      className="h5-clipboard-bar" id="h5-clipboard-bar" role="toolbar" aria-label={t('Copy to the clipboard')} elevation={8}
      data-kind={bar.kind} data-holding={bar.holding ? 'true' : undefined} onMouseDown={event => event.preventDefault()} sx={CLIPBOARD_BAR}
      onPointerEnter={hover(true)} onPointerLeave={hover(false)}
      onFocus={() => hold('focus', true)} onBlur={event => hold('focus', event.currentTarget.contains(event.relatedTarget))}
    >
      <span className="h5-clipboard-icon" aria-hidden="true"><Icon name="copy" size={22} /></span>
      <span className="h5-clipboard-body">
        <span className="h5-clipboard-title" id="h5-clipboard-title">{clipboardTitle(bar, t, tfill)}</span>
        {done ? (
          <span className="h5-clipboard-result" id="h5-clipboard-translation" translate="no" lang="zh" tabIndex={0} role="region" aria-label={t('Translation')}>{bar.translation.text}</span>
        ) : (
          <span className="h5-clipboard-preview" id="h5-clipboard-text" translate="no" title={bar.text}>{bar.preview}</span>
        )}
        {failed ? <span className="h5-clipboard-note" id="h5-clipboard-error" role="status">{t(bar.translation.message)}</span> : null}
      </span>
      <span className="h5-clipboard-actions">
        {copied ? null : <Button id="h5-clipboard-copy" size="small" variant="contained" onClick={() => ui.actions.clipboardConfirm()} sx={CLIPBOARD_COPY}>{t('Copy')}</Button>}
        {done ? (
          <Button id="h5-clipboard-copy-translation" size="small" color="inherit" onClick={() => ui.actions.clipboardConfirmTranslation()} sx={CLIPBOARD_CANCEL}>{t('Copy translation')}</Button>
        ) : (
          <Button
            id="h5-clipboard-translate" size="small" color="inherit" aria-busy={bar.translating ? 'true' : undefined} sx={CLIPBOARD_CANCEL}
            startIcon={bar.translating ? <CircularProgress size={14} color="inherit" aria-hidden="true" /> : null} onClick={() => ui.actions.clipboardTranslate()}
          >{bar.translating ? t('Translating…') : t('Translate')}</Button>
        )}
        <Button id="h5-clipboard-cancel" size="small" color="inherit" onClick={() => ui.actions.clipboardCancel()} sx={CLIPBOARD_CANCEL}>{copied ? t('Dismiss') : t('Cancel')}</Button>
      </span>
      <span className="h5-clipboard-timer" aria-hidden="true">
        <span key={bar.round} className="h5-clipboard-timer-line" style={{ animationDuration: `${bar.ttl}ms` }} />
      </span>
    </Paper>
  );
}

// The link bar (docs/design/open-links.md): a web link a program in this terminal opened. The copy bar's look and layout (the
// `.h5-clipboard-*` rules), the link icon, "<Program> wants to open a link", the link on one line in monospace, then Copy, Dismiss and Open
// (the white filled button, which opens inside its own click). "+N": more links wait behind this one. Escape inside the bar dismisses it
// (never from the terminal: Esc belongs to the program there). It hides by itself after `bar.ttl`, held while a mouse is over it or the
// focus is in it, like the copy bar.
const LINK_TITLES = { Claude: 'Claude wants to open a link' };
function OpenLinkBar({ bar, ui }) {
  const on = useRef({ hover: false, focus: false });
  const hold = (key, value) => { on.current[key] = value; ui.actions.openLinkHold(on.current.hover || on.current.focus); };
  const hover = value => event => { if (event.pointerType === 'mouse') hold('hover', value); };
  return (
    <Paper
      className="h5-clipboard-bar h5-open-link-bar" id="h5-open-link-bar" role="toolbar" aria-label={t('Open a link from the session')} elevation={8}
      data-holding={bar.holding ? 'true' : undefined} onMouseDown={event => event.preventDefault()} sx={CLIPBOARD_BAR}
      onPointerEnter={hover(true)} onPointerLeave={hover(false)}
      onFocus={() => hold('focus', true)} onBlur={event => hold('focus', event.currentTarget.contains(event.relatedTarget))}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); ui.actions.openLinkDismiss(); } }}
    >
      <span className="h5-clipboard-icon" aria-hidden="true"><Icon name="link" size={22} /></span>
      <span className="h5-clipboard-body">
        <span className="h5-clipboard-title" id="h5-open-link-title">
          {t(LINK_TITLES[bar.program] || 'A program wants to open a link')}
          {bar.more > 0 ? <span className="h5-open-link-more" title={t('More links are waiting')}>{` +${bar.more}`}</span> : null}
        </span>
        <span className="h5-clipboard-preview" id="h5-open-link-url" translate="no" title={bar.url}>{bar.url}</span>
      </span>
      <span className="h5-clipboard-actions">
        <Button id="h5-open-link-copy" size="small" color="inherit" onClick={() => ui.actions.openLinkCopy()} sx={CLIPBOARD_CANCEL}>{t('Copy')}</Button>
        <Button id="h5-open-link-dismiss" size="small" color="inherit" onClick={() => ui.actions.openLinkDismiss()} sx={CLIPBOARD_CANCEL}>{t('Dismiss')}</Button>
        <Button id="h5-open-link-open" size="small" variant="contained" onClick={() => ui.actions.openLinkOpen()} sx={CLIPBOARD_COPY}>{t('Open')}</Button>
      </span>
      <span className="h5-clipboard-timer" aria-hidden="true">
        <span key={bar.round} className="h5-clipboard-timer-line" style={{ animationDuration: `${bar.ttl}ms` }} />
      </span>
    </Paper>
  );
}

// The copy bar's colours come from the theme (`notice`); its layout and its one slide-in and pulse are `.h5-clipboard-*` in h5.css.
// `backgroundImage: none` drops the dark theme's elevation overlay, which would grey the blue. A focused button gets a white ring.
const FOCUS_RING = { '&.Mui-focusVisible': { outline: theme => `2px solid ${theme.palette.notice.contrastText}`, outlineOffset: 2 } };
const CLIPBOARD_BAR = {
  bgcolor: 'notice.main', color: 'notice.contrastText', backgroundImage: 'none',
  border: 1, borderColor: theme => alpha(theme.palette.notice.contrastText, 0.28), '--h5-clipboard-ring': theme => theme.palette.notice.ring,
};
const CLIPBOARD_COPY = {
  bgcolor: 'notice.button', color: 'notice.main', fontWeight: 600, px: 2,
  '&:hover': { bgcolor: 'notice.buttonHover' }, '&:active': { bgcolor: 'notice.buttonHover' }, ...FOCUS_RING,
};
const CLIPBOARD_CANCEL = { color: 'notice.contrastText', px: 1.5, '&:hover': { bgcolor: theme => alpha(theme.palette.notice.contrastText, 0.14) }, ...FOCUS_RING };


// The bottom area ("Bottom bar" in docs/design/page-terminal-and-bottom-bar.md). Two layouts, one component tree:
// - the single view on a computer (input mode 'pointer'): ONE 56px row, the draft box, Upload, Voice, Saved commands, Docs, Recent sessions, "More tools" and Send
//   (`#h5-bottom[data-single]`; CompactTools in its 'single' mode);
// - the single view on a touch screen: the draft box (hidden by default), row 1 the function keys, row 2 the eight tools (CompactTools in its
//   'phone' mode), and under them, while `state.osk` is on, the terminal's own on-screen keyboard (Osk.jsx), which takes room in the layout.
// The input mode can change while the page is open (a mouse plugged in), so the computer row and the touch layout are the SAME elements in the same
// places: the form and its textarea, the voice button and the file input are never remounted (h5.js and voice-input.js hold those DOM nodes from the
// start). The send buttons move with the layout: `#h5-translate-send` is always the plain send (as typed) and `#h5-translate-button` translates, then sends (h5.js
// listens for the draft box's on `#h5-bottom`; a menu row calls `translateDraft` itself).
// When the draft box grows over the terminal h5.js sets `--h5-bar-extra` on this box and moves the terminal; the terminal is never resized for it.
// What the bottom area draws (its rows read it from here): T-Attention and the file sheet only as the counts and flags the buttons show.
// The touch layout while the draft box types with the phone's keyboard: rows 1 and 2 are not shown (see `typing` in BottomArea).
// While the system keyboard is up (`state.softKeyboard`) the area keeps no bottom safe-area inset: the keyboard covers the home indicator, so the
// draft row sits flush on the keyboard and the freed height goes to the terminal ("Draft box" in docs/design/page-terminal-and-bottom-bar.md).
const TYPING_HIDES_ROWS = { '&[data-typing] #h5-keys, &[data-typing] #h5-actions': { display: 'none' } };
const BOTTOM = state => ({
  input: state.input, terminalAgent: state.terminalAgent, terminalCell: state.terminalCell, terminalPromptRow: state.terminalPromptRow, terminalPromptKind: state.terminalPromptKind, terminalPromptLeft: state.terminalPromptLeft, terminalPromptCell: state.terminalPromptCell, terminalPromptLines: state.terminalPromptLines, terminalPromptGone: state.terminalPromptGone, terminalPromptHad: Boolean(state.terminalPromptHad), promptAway: Boolean(state.promptAway), translating: state.translating, typedSend: state.typedSend || 'typed', voiceRelease: state.voiceRelease || 'spoken-send', osk: state.osk, mods: state.mods, keyboard: state.keyboard,
  idle: Boolean(state.empty && state.emptyCreate && !state.taskName), // nothing is chosen: the bar is not shown (a task without a terminal keeps it)
  softKeyboard: Boolean(state.softKeyboard), draftHeld: Boolean(state.draftHeld), draftChinese: Boolean(state.draftChinese), terminalLook: state.terminalLook, promptText: Boolean(state.terminalPromptText),
  shown: state.shownTarget ? [state.shownTarget.sourceKey, state.shownTarget.taskId, state.shownTarget.terminalId].join('/') : '',
  wide: state.wide, viewSwitch: state.viewSwitch, viewBusy: state.viewBusy, chat: Boolean(state.chat), chatRunning: Boolean(state.chat && state.chat.running), chatImages: state.chatImages, chatShell: Boolean(state.chat && state.chatShell),
  chatView: state.chat || null, // the composer of a chat (ChatComposer.jsx) draws the model, the mode and the folder from it
  // T-Attention's count, browser requests included (the same number as the Attention button).
  attentionNeeds: needsTotal(state.attention && state.attention.needs, state.browserRequests), attentionOpen: Boolean(state.attention && state.attention.open),
  designOpen: Boolean(state.design && state.design.open), switcherOpen: Boolean(state.switcher),
  // The question the shown terminal waits at ('select' or 'accept', else ''): the input row is not drawn for it (see `BottomArea` below).
  // A wait for a browser question is not the program's own: the row stays.
  question: asksOfSession(state.browserRequests, state.shownTarget).length ? '' : columnStatus({ target: state.shownTarget }, { activity: state.terminalActivity }).kind || '',
});
// The upload row (the page is not locked while a file goes up: "Upload without locking the page" in docs/design/upload-oss.md): a slim row above the draft
// box with a file icon, the name (cut in the middle), a progress bar, "3.1 of 7.4 MB" and Cancel, which aborts the request (h5.js `ui.actions.cancelUpload`).
// It floats over the top edge of the bottom area (so the terminal is not resized), above a draft that has grown (`--h5-bar-extra`). With several files it is
// one row: "2 of 3 · name"; batches queued behind it say "1 waiting".
const UPLOAD = state => state.upload;
function UploadRow({ ui }) {
  const upload = useStore(ui, UPLOAD);
  if (!upload) return null;
  const size = sizeText(upload.loaded, upload.size);
  return (
    <Box
      id="h5-upload-row" className="h5-upload-row" role="status" aria-label={t('Uploading file')}
      sx={{ position: 'absolute', left: 0, right: 0, bottom: 'calc(100% + var(--h5-bar-extra, 0px))', minHeight: 40, display: 'flex', alignItems: 'center', gap: 1, px: 1.5, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider', [TOUCH]: { minHeight: 48 } }}
    >
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary', flex: '0 0 auto' }}><Icon name="file" size={18} /></Box>
      <Typography className="h5-upload-name" variant="body2" translate="no" title={upload.name} noWrap sx={{ flex: '0 1 auto', minWidth: 0, maxWidth: '40%' }}>{rowLabel(upload)}</Typography>
      <LinearProgress
        className="h5-upload-bar" aria-label={t('Upload progress')} variant={upload.progress === null ? 'indeterminate' : 'determinate'} value={upload.progress === null ? undefined : upload.progress}
        sx={{ flex: '1 1 80px', minWidth: 48 }}
      />
      {size ? <Typography className="h5-upload-size" variant="caption" color="text.secondary" noWrap sx={{ flex: '0 0 auto' }}>{size}</Typography> : null}
      {upload.waiting ? <Typography className="h5-upload-waiting" variant="caption" color="text.secondary" noWrap sx={{ flex: '0 0 auto' }}>{t(`${upload.waiting} waiting`)}</Typography> : null}
      <Button id="h5-upload-cancel" size="small" onClick={() => ui.actions.cancelUpload()} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44, minWidth: 44 } }}>{t('Cancel')}</Button>
    </Box>
  );
}

// The surface of the single view's bottom area: an MD2 bar (Paper at elevation 1, without its shadow) with a divider above it.
// While its saved commands list is open the bar comes over the mouse handle (the list is inside it, and so takes its layer).
const BAR_SURFACE = { flex: '0 0 auto', position: 'relative', zIndex: 3, borderTop: 1, borderColor: 'divider', boxShadow: 'none', '&&&:has(.h5-add-menu)': { zIndex: LAYER.overHandle } };
// The computer row: 56px (plus the divider), the controls on its bottom line, so a draft of several lines grows upward out of it over the terminal.
const SINGLE_ROW = { boxSizing: 'border-box', height: 57, display: 'flex', alignItems: 'flex-end', gap: 0.5, px: 1.5, pb: 1 };
// ── The input row over the prompt ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md) ──
// In a terminal session, on a phone and on a computer, the same `#h5-bottom` tree (nothing is remounted: h5.js and voice-input.js hold its elements) is restyled
// with `data-block` (input-block.mjs `rowMode`):
// - 'open': our row, one terminal row over the program's prompt row (Claude's or a shell's), from the terminal's first text column to the right edge (InputLine.jsx);
// - 'collapsed': folded, only the button on the program's mark: the terminal's input shows;
// - 'none': nothing is drawn (Claude asks a question, another screen is in the prompt's place, a shell runs a command, or no prompt row was seen yet);
// - 'chat': a Claude chat ("The composer" in docs/design/claude-chat-composer.md): the same row at the bottom of the page. What Claude Code draws around the row in
//   a terminal is the page's here: a rule above and below it (one cell high each, the line in the middle) and the footer rows (chat/ChatFooter.jsx).
// Over the prompt it is taken out of the page layout (`position: absolute`), so the terminal keeps the whole height and typing, growing and folding never resize
// it; only the mode itself does. Its left, right and bottom are written straight to the element (`apply`), so following the prompt costs no React drawing.

// The terminal area and the page's box in page coordinates, or null while they are not drawn.
function readBoxes() {
  const area = document.getElementById('h5-terminal');
  const app = document.getElementById('h5-app');
  if (!area || !app) return null;
  const a = area.getBoundingClientRect();
  const p = app.getBoundingClientRect();
  return { area: { left: a.left, top: a.top, right: a.right, bottom: a.bottom }, app: { left: p.left, right: p.right, bottom: p.bottom } };
}
const drawnScreen = () => document.querySelector('#h5-terminal .h5-xterm:not([hidden]) .xterm-screen');
// The box of the drawn row with `under` rows of the screen below it, or null. xterm stacks its rows from the top, each at the layout's own rounding of a
// fractional height, so a row is not where `screen.bottom - under * cell` puts it: at a fractional device pixel ratio the two are a pixel or two apart, and
// the program's cursor shows above our row. Only the row itself says where it is.
function drawnRow(screen, under) {
  const rows = screen && Number.isInteger(under) && under >= 0 ? screen.querySelector('.xterm-rows') : null;
  const row = rows && rows.children[rows.children.length - 1 - under];
  const box = row ? row.getBoundingClientRect() : null;
  return box && box.height > 0 ? box : null;
}

// Places the row over the prompt row. `floating`: the row is over the terminal (a terminal session's); `promptRow`: the rows under that prompt row (h5.js
// `readPromptRow`), null while it is not known; `session`: the one shown, so a place is never kept from another session.
function useRowPlace(root, ui, floating, mode, cell, promptRow, field, session) {
  const now = useRef({});
  const { left: promptLeft, column, lines, option } = field;
  now.current = { cell, promptRow, promptLeft, column, lines, option, session };
  const last = useRef({ session: '', bottom: null }); // where it was followed last in this session: kept while the prompt row is not known
  const apply = useCallback(() => {
    const node = root.current;
    const boxes = readBoxes();
    if (!node || !boxes) return;
    const { area, app } = boxes;
    const height = node.offsetHeight || BLOCK.ROW_FALLBACK;
    // A longer draft grows upward from the input's last row; over a dialog's field, downward from its first row, as the field itself wraps.
    const over = now.current.option ? height - (now.current.lines || 1) * (now.current.cell || height) : 0;
    const screen = drawnScreen();
    const drawn = screen ? screen.getBoundingClientRect() : null;
    const row = drawnRow(screen, now.current.promptRow);
    const wanted = followWanted({ row: now.current.promptRow, cell: now.current.cell, gap: drawn ? area.bottom - drawn.bottom : NaN, drawn: row ? area.bottom - row.bottom : null, last: last.current.session === now.current.session ? last.current.bottom : null });
    if (wanted !== null) last.current = { session: now.current.session, bottom: wanted };
    const bottom = clampBottom(wanted === null ? 0 : wanted - Math.max(0, over), height, area);
    const open = node.getAttribute('data-block') === 'open';
    // The row covers the cells of the input's text only: it starts where the text does (`promptLeft`, a share of the width), so the program's own marker, an
    // option's number and label and everything else stay the terminal's (a terminal scrolled sideways keeps the row in the area).
    const left = Math.max(area.left, drawn ? drawn.left + (now.current.promptLeft || 0) * drawn.width : area.left);
    // The program's marker: the two cells left of the text, where the invisible button that hands the row over lies (InputLine.jsx `RowPrompt`).
    node.style.setProperty('--h5-ib-mark', `${drawn ? Number((2 * (now.current.column || 0) * drawn.width).toFixed(2)) : 0}px`);
    node.style.setProperty('--h5-ib-lines', String(now.current.lines || 1));
    node.style.left = `${Number((left - app.left).toFixed(2))}px`;
    node.style.bottom = `${Number((app.bottom - area.bottom + bottom).toFixed(6))}px`; // a row edge is between two px (the layout's 1/64), and is kept exactly
    const inset = open ? rightInset({ area, handle: handleBox(), bottom, height }) : 0;
    node.style.right = open ? `${Math.round(app.right - area.right + inset)}px` : 'auto';
    // A draft longer than the program's input lies over the terminal's output: those lines are covered over the whole width (`BLOCK_SURFACE`), from the
    // terminal's left edge (`--h5-ib-indent`) to its right one (`--h5-ib-inset`, past the handle's inset).
    const grown = open && now.current.cell > 0 && height > (now.current.lines || 1) * now.current.cell + now.current.cell / 2;
    if (grown) node.setAttribute('data-grown', now.current.option ? 'option' : 'prompt'); else node.removeAttribute('data-grown');
    node.style.setProperty('--h5-ib-indent', `${Math.max(0, Number((left - area.left).toFixed(2)))}px`);
    node.style.setProperty('--h5-ib-inset', `${Math.max(0, Math.round(inset))}px`);
    node.style.setProperty('--h5-ib-span', `${Math.max(0, Math.round(area.right - left))}px`); // the fold caption's width (InputLine.jsx `FoldNote`)
    setBoxRange(open ? { bottom: Math.round(bottom), top: Math.round(bottom + height) } : null); // the browser request card keeps clear of the open row
  }, [root]);
  useLayoutEffect(() => {
    const node = root.current;
    if (!floating || !node) {
      if (node) for (const name of ['left', 'right', 'bottom', '--h5-ib-span', '--h5-ib-mark', '--h5-ib-lines', '--h5-ib-indent', '--h5-ib-inset']) node.style.removeProperty(name);
      if (node) node.removeAttribute('data-grown');
      setBoxRange(null);
      return undefined;
    }
    apply();
    ui.actions.placeInputRow = apply; // h5.js moves the terminal for a keyboard (`holdTerminalSize`): the row goes with its prompt
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(apply) : null;
    if (observer) { observer.observe(node); const area = document.getElementById('h5-terminal'); if (area) observer.observe(area); }
    window.addEventListener('resize', apply);
    const stop = subscribeHandle(apply);
    return () => { delete ui.actions.placeInputRow; if (observer) observer.disconnect(); window.removeEventListener('resize', apply); stop(); setBoxRange(null); };
  }, [floating, mode, cell, apply, root, ui]);
  // The prompt row moved, or another session is shown: placed again in this commit, with no transition.
  useLayoutEffect(() => { if (floating) apply(); }, [floating, promptRow, promptLeft, column, lines, option, session, apply]);
}

// Our row comes (unfolded, the first prompt row of a session, another session, the end of a question): who gets the focus, and a short fade when it was folded
// (motion.mjs: opacity only; the terminal itself never animates). `opening`: how this opening takes the focus, set by whoever opens it ({ focus, end }: `end`
// puts the caret after the draft). `rowTakesFocus` decides: without an asked opening a computer's row takes the focus when it is in the terminal or nowhere,
// and a touch screen's never does (no keyboard comes by itself).
function useRowShown(root, mode, session, pointer, opening) {
  const was = useRef({ mode: null, session: '' });
  useLayoutEffect(() => {
    const before = was.current;
    was.current = { mode, session };
    const node = root.current;
    if (!node || mode !== 'open' || (before.mode === 'open' && before.session === session)) return;
    const how = opening.current;
    opening.current = null;
    const line = node.querySelector('#h5-translate');
    if (line && before.mode === 'collapsed') play(line, 'input-block-open', [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.arrive, easing: EASING.standard });
    if (rowTakesFocus({ pointer, how, inBar: inBar(document.activeElement) })) focusBox();
    const field = how && how.end ? document.getElementById('h5-translate-input') : null;
    if (field) field.setSelectionRange(field.value.length, field.value.length);
  }, [mode, session, pointer, root, opening]);
}

// Is the program's prompt gone from the live screen (input-block.mjs `createAwayGate`)? The settled answer is shared as `state.promptAway` (FloatKeysGate.jsx).
function usePromptAway(ui, floating, session, gone) {
  const gate = useRef(null);
  if (!gate.current) gate.current = createAwayGate({ onChange: promptAway => ui.set({ promptAway }) });
  useLayoutEffect(() => { gate.current.reset(); }, [floating, session]); // before the look below
  useLayoutEffect(() => { if (floating) gate.current.see(gone); }, [floating, session, gone]);
  useEffect(() => () => gate.current.reset(), []);
}

// `#h5-bottom` as the input row (data-block): without a surface of its own, in the terminal's own colours and font (`--h5-ib-*`, written by BottomArea), one
// terminal row high; a draft of several lines adds a row per line upward. No border, no card, no focus ring: it is part of the terminal. The tools are not
// shown (they stay mounted for h5.js and voice-input.js, and `visibility: hidden` keeps them out of the tab order). Folded or hidden, the draft box has no
// height (never `display: none`, so it can take the focus when it comes back).
const ROW = 'var(--h5-ib-row, 16px)';
const ROW_FORM = theme => ({
  flex: '1 1 0', minWidth: 0, minHeight: ROW, flexDirection: 'row', alignItems: 'flex-start', borderRadius: 0, boxShadow: 'none',
  bgcolor: 'var(--h5-ib-bg, var(--h5-bg))', backgroundImage: 'none', cursor: 'text',
  '&:focus-within': { boxShadow: 'none' },
  '& .h5-translate-input': { flex: '1 1 0', minWidth: 0, minHeight: 0, p: 0, borderRadius: 0, font: 'inherit', letterSpacing: 0, color: 'inherit', bgcolor: 'transparent' },
  '& .h5-translate-input fieldset': { display: 'none' },
  '& .h5-translate-input textarea': {
    p: 0, minHeight: 0, height: ROW, lineHeight: ROW, font: 'inherit', letterSpacing: 0, color: 'inherit', caretColor: theme.inputRow.ours,
    '&::placeholder': { color: theme.inputRow.hint, opacity: 1 },
  },
});
const BLOCK_SURFACE = theme => ({
  zIndex: 3, borderTop: 0, display: 'flex', alignItems: 'flex-end', boxSizing: 'border-box', overflow: 'visible', p: 0, borderRadius: 0,
  bgcolor: 'transparent', backgroundImage: 'none', boxShadow: 'none',
  color: 'var(--h5-ib-fg, var(--h5-text))', fontFamily: 'var(--h5-ib-font, monospace)', fontSize: 'var(--h5-ib-size, 13px)', fontWeight: 400, lineHeight: ROW, letterSpacing: 0, fontVariantLigatures: 'none',
  '& #h5-actions': { position: 'absolute', left: 0, bottom: 0, width: '1px', height: '1px', overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none', p: 0 },
  // Over xterm's helper layer (z-index 5): its hidden textarea is one cell wide at the program's cursor, which is where the row begins.
  '&:not([data-block="chat"])': { position: 'absolute', zIndex: LAYER.row },
  '&[data-block="collapsed"], &[data-block="none"]': {
    width: 'auto', height: ROW,
    '& #h5-translate': { width: 0, minWidth: 0, flex: '0 0 0', ...COLLAPSED },
    '& #h5-upload-row': { right: 'auto', width: 360, maxWidth: 'calc(100vw - 32px)' },
  },
  '&[data-block="none"] .h5-ib-prompt': { visibility: 'hidden' },
  // Over the program's input only the cells of its text are covered (`--h5-ib-lines` of them, more for a longer draft), in the terminal's colour.
  '&[data-block="open"]': { width: 'auto', minHeight: `calc(var(--h5-ib-lines, 1) * ${ROW})`, bgcolor: 'var(--h5-ib-bg, var(--h5-bg))', '& #h5-translate': ROW_FORM(theme) },
  // The lines a longer draft adds, over the whole width of the terminal: above the input's rows on the prompt, under the first rows of a dialog's field. The
  // input's own rows keep the program's mark. Over the prompt the draft has covered the terminal's rule above it, so the row draws one over its top line.
  '&[data-grown]::after': { content: '""', position: 'absolute', zIndex: -1, left: 'calc(var(--h5-ib-indent, 0px) * -1)', right: 'calc(var(--h5-ib-inset, 0px) * -1)', bgcolor: 'var(--h5-ib-bg, var(--h5-bg))' },
  '&[data-grown="prompt"]::after': { top: 0, bottom: `calc(var(--h5-ib-lines, 1) * ${ROW})` },
  '&[data-grown="option"]::after': { top: `calc(var(--h5-ib-lines, 1) * ${ROW})`, bottom: 0 },
  '&[data-grown="prompt"]::before': {
    content: '""', position: 'absolute', bottom: '100%', height: ROW, left: 'calc(var(--h5-ib-indent, 0px) * -1)', right: 'calc(var(--h5-ib-inset, 0px) * -1)',
    background: `linear-gradient(${theme.inputRow.rule}, ${theme.inputRow.rule}) center / 100% 1px no-repeat var(--h5-ib-bg, var(--h5-bg))`,
  },
  // Our row is empty while the program's own input holds text: nothing is drawn, so what was typed there is seen. The field is there: typing or a tap on it
  // makes the row ours to see again.
  '&[data-block="open"][data-hollow]': {
    bgcolor: 'transparent',
    '& #h5-translate': { bgcolor: 'transparent' },
    // (Under `#h5-translate`: the row's own colours for the hint, `ROW_FORM`, would otherwise win and print it over the program's text.)
    '& #h5-translate #h5-translate-input, & #h5-translate .h5-translate-input textarea': { caretColor: 'transparent', '&::placeholder': { color: 'transparent' } },
    '& .h5-ib-end': { visibility: 'hidden' },
  },
  // A chat, in the page layout ("The input box and the rows under it" in docs/design/claude-chat-composer.md): the input box, a card as wide as the
  // conversation's reading column (`CHAT_CARD`: the images that wait, the draft and its controls), under it the two rows of facts and, in an empty chat,
  // the suggestions. A draft of several lines makes the box grow upward, and the conversation above gets that much shorter.
  // Shell mode: the draft starts with "!" ("Shell commands" in docs/design/claude-chat-commands.md).
  '&[data-chat][data-shell]': {
    '& .h5-composer, & .h5-composer:focus-within': { borderColor: theme.chat.shell.mark },
    '& #h5-translate-input, & .h5-translate-input textarea': { fontFamily: theme.typography.chatMono.fontFamily },
    '& #h5-translate-send::before': { backgroundColor: theme.chat.shell.mark },
  },
  '&[data-block="chat"]': {
    position: 'relative', flex: '0 0 auto', width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'stretch', bgcolor: 'background.default',
    fontFeatureSettings: 'normal', pt: `${theme.chat.box.above}px`, [TOUCH]: { pt: `${theme.chat.box.aboveTouch}px` },
    // A request card stands on the box itself.
    '&[data-request]': { pt: 0, [TOUCH]: { pt: 0 } },
    // The field paints nothing of its own: the card is its surface. The row's background with its square corners would cover the card's rounded ones.
    '& #h5-translate': { ...ROW_FORM(theme), bgcolor: 'transparent', flex: '0 0 auto', alignSelf: 'stretch', minHeight: theme.chat.box.line, [TOUCH]: { minHeight: theme.chat.box.lineTouch } },
    // The room above and below the text is the field's, not the textarea's: a box that scrolls then clips at the edge of a line.
    '& #h5-translate .h5-translate-input': { py: `${(theme.chat.box.line - theme.chat.box.textLine) / 2}px`, [TOUCH]: { py: `${(theme.chat.box.lineTouch - theme.chat.box.textLineTouch) / 2}px` } },
    '& #h5-translate .h5-translate-input textarea': { caretColor: 'currentColor' },
    // With the quick phrases over the box, the line about the draft stands over them.
    '&:has(.h5-phrases) #h5-draft-note': { bottom: `calc(100% + ${theme.chat.box.padY + 1 + theme.chat.phrases.row}px)`, [TOUCH]: { bottom: `calc(100% + ${theme.chat.box.padY + 1 + theme.chat.phrases.rowTouch}px)` } },
    // Where the draft came from is said just above the box; the upload row, when both are there, stands above that line.
    '& #h5-draft-note': { bottom: `calc(100% + ${theme.chat.box.padY + 1}px)`, mb: 0.5, [TOUCH]: { left: -theme.chat.box.textTouch } }, // on the box's line
    '&:has(#h5-draft-note) #h5-upload-row': { mb: 4 },
    '& #h5-upload-row': { left: theme.chat.box.side, right: theme.chat.box.side, maxWidth: theme.chat.column, mx: 'auto', border: 1, borderColor: theme.chat.line, borderRadius: `${theme.chat.radius.inner}px`, mb: 0.5, [TOUCH]: { left: theme.chat.box.sideTouch, right: theme.chat.box.sideTouch, maxWidth: theme.chat.column - 2 * theme.chat.box.sideTouch } },
  },
});
// The chat's input box: `.h5-composer`, which for a terminal is not there for the layout. As wide as the reading column, and a little narrower than a
// session area that is narrower than that; with a pointer its left padding puts the first letter of the draft on the conversation's text at every width (a
// percentage in a padding is of the containing block's width, which is the session area's). In touch input mode its border is on the conversation's line at
// every width and the draft starts `textTouch` inside it.
const inset = (column, gutter, side) => `clamp(${gutter - side - 1}px, ${gutter - side - 1}px + (100% - ${column}px) / 2, ${gutter - 1}px)`;
const CHAT_CARD = theme => {
  const { box, column, gutter, radius } = theme.chat;
  return {
    position: 'relative', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', width: `calc(100% - ${2 * box.side}px)`, maxWidth: column, mx: 'auto', cursor: 'text',
    paddingTop: `${box.padY}px`, paddingBottom: `${box.padY}px`, paddingRight: `${box.padRight}px`, paddingLeft: inset(column, gutter, box.side),
    bgcolor: theme.chat.code, border: '1px solid', borderColor: theme.chat.line, borderRadius: `${radius.composer}px`, boxShadow: theme.chat.shadow,
    '&:focus-within, &[data-lit]': { borderColor: theme.chat.lineFocus },
    // Two rows (chat-box-rows.mjs): the field over the whole width, the controls in a row under it.
    '&[data-two][data-two] #h5-translate': {
      flexWrap: 'wrap', rowGap: `${box.rowsGap}px`, [TOUCH]: { rowGap: `${box.rowsGapTouch}px` },
      '& .h5-translate-input': { flex: '0 0 100%' },
      '& > .h5-ib-end': { flex: '0 0 100%', justifyContent: 'flex-end', pl: 0 },
    },
    [TOUCH]: {
      width: `calc(100% - ${2 * box.sideTouch}px)`, maxWidth: column - 2 * box.sideTouch, paddingTop: `${box.padYTouch}px`, paddingBottom: `${box.padYTouch}px`, paddingRight: `${box.padRightTouch}px`,
      paddingLeft: `${box.textTouch - 1}px`, borderRadius: `${radius.card}px`,
    },
  };
};
// A press on an empty part of the box (not on a control, a picture or the field) puts the focus into the field.
const emptyPart = event => !event.target.closest('button, label, a, input, textarea, img, [role="menu"], .MuiPopover-root') && event.currentTarget.contains(event.target);
const CARD_EVENTS = {
  onMouseDown: event => { if (emptyPart(event)) event.preventDefault(); },
  onClick: event => { if (emptyPart(event)) focusBox(); },
};
// The two rows under the box: a block as wide as the reading column with the column's room at its sides, so their text begins where the conversation's
// does and the folder ends where a person's message ends. In the page's font, not the terminal's.
const CHAT_FOOTER = theme => {
  const { box, column, gutter, gutterTouch } = theme.chat;
  return {
    boxSizing: 'border-box', width: '100%', maxWidth: column, minWidth: 0, mx: 'auto', px: `${gutter}px`, mt: `${box.rowGap}px`,
    fontSize: box.rowFont, lineHeight: `${box.row}px`, '--h5-ib-row': `${box.row}px`, '--h5-chat-gap': `${box.rowGap}px`,
    [TOUCH]: { px: `${gutterTouch}px`, mt: `${box.rowGapTouch}px`, lineHeight: `${box.rowTouch}px`, '--h5-ib-row': `${box.rowTouch}px`, '--h5-chat-gap': `${box.rowGapTouch}px` },
  };
};
// The room under the rows: with a pointer a fixed one; to touch the same above the screen's safe area, and little while the soft keyboard is up.
const chatFoot = (pointer, keyboard) => theme => {
  const { box } = theme.chat;
  const foot = pointer ? `${box.below}px` : keyboard ? `${box.belowKeyboard}px` : safeFoot(box.below);
  return { '--h5-chat-foot': foot, pb: foot, [UNDER_RECENT]: { '--h5-chat-foot': `${box.below}px`, pb: `${box.below}px` } };
};
const CHAT_UNDER = { flex: '0 0 auto', fontFamily: theme => theme.typography.fontFamily, letterSpacing: 'normal' };
// The terminal's own keyboard over the terminal (a touch screen, the row over the prompt): fixed to the bottom of the page, over the whole width.
// It takes no room in the layout: h5.js moves the terminal up by its height instead (`holdTerminalSize`), so the terminal is not resized and the row does not
// jump. It is as high as its rows (not as the system keyboard): the terminal and the row stand on whichever keyboard is up.
const OSK_FLOAT = {
  position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 'appBar', boxSizing: 'border-box', bgcolor: theme => theme.osk.surface, pb: 'env(safe-area-inset-bottom)',
  fontFamily: theme => theme.typography.fontFamily, fontSize: theme => theme.typography.body1.fontSize, color: 'text.primary',
};
// With the Recent row under the bar, the bar leaves the bottom safe area to the row.
const UNDER_RECENT = '.h5-app:has(> #h5-recent-row) &';
const OSK_INLINE = { [UNDER_RECENT]: { position: 'relative', transform: 'translateY(var(--h5-recent-h, 0px))', pb: 'env(safe-area-inset-bottom)', bgcolor: theme => theme.osk.surface } };
export function BottomArea({ ui }) {
  const state = useStore(ui, BOTTOM, shallowEqual);
  countRender('BottomArea');
  const [menu, setMenu] = useState(false); // the saved commands list (and Paste text) is open
  useBackSurface(menu, () => setMenu(false));
  const [menuAt, setMenuAt] = useState(null); // where the list opens: the left edge of the button that opened it (computer row), else the left side
  // The input row over the prompt (above): which row the session gets, whose it is, and where it lies.
  const root = useRef(null);
  const pointer = state.input === 'pointer'; // a computer: a real keyboard and a mouse
  const enabled = useSyncExternalStore(subscribeBlock, blockEnabled, () => true);
  // The fold state of the kind of terminal shown: read in the render, so another session is never drawn with the last one's.
  const open = useSyncExternalStore(subscribeBlock, () => blockOpen(foldOf(state)), () => true);
  const kind = inputRowKind({ shown: Boolean(state.shown) && !state.idle, chat: state.chat, enabled });
  const block = Boolean(kind);
  const floating = kind === 'prompt';
  // A prompt row was seen in this session: the row has a place (kept while the terminal is scrolled back into its history).
  const seen = useRef('');
  if (floating && state.terminalPromptRow !== null) seen.current = state.shown;
  // Claude's question (a permission or a choice list) has no prompt row: the row is not drawn, so the options are fully visible. It comes back when the
  // question is over, a moment later, so a second question that follows at once keeps it away (input-block.mjs `QUESTION_SETTLE_MS`).
  // The same for another screen in the prompt's place (background tasks, a picker): `away`. `held`: hidden by either, until the return below.
  const [held, setHeld] = useState(false);
  usePromptAway(ui, floating, state.shown, state.terminalPromptGone);
  const away = floating && Boolean(state.promptAway);
  // The text field of an option in one of Claude's dialogs ("Dialog fields" in the design document) takes the row, question or not, until the highlight leaves
  // it (`away` after its settle time).
  const option = floating && state.terminalPromptKind === 'option' && !away;
  const question = !option && (Boolean(state.question) || held);
  const mode = rowMode({ kind, open, placed: floating && (state.terminalPromptRow !== null || seen.current === state.shown), question, away });
  const boxOpen = mode === 'open';
  const opening = useRef(null);
  useRowPlace(root, ui, floating, mode, state.terminalCell, state.terminalPromptRow, { left: state.terminalPromptLeft, column: state.terminalPromptCell, lines: state.terminalPromptLines, option }, state.shown);
  useRowShown(root, mode, state.shown, pointer, opening);
  // While the row lies over the prompt h5.js looks for the program's prompt row after each redraw of the terminal; it is told so here.
  useLayoutEffect(() => {
    if (!floating) return undefined;
    ui.actions.followPrompt = true;
    if (ui.actions.readPromptRow) ui.actions.readPromptRow();
    return () => { delete ui.actions.followPrompt; if (ui.actions.readPromptRow) ui.actions.readPromptRow(); };
  }, [ui, floating]);
  // Which programs are asked about follows the session's kind, which may be known only after its screen was drawn: read again then.
  useLayoutEffect(() => { if (floating && ui.actions.readPromptRow) ui.actions.readPromptRow(); }, [ui, floating, state.terminalAgent, state.shown]);
  // The row is one terminal row in the terminal's own look (h5.js measures the cell and publishes the colours and font): the variables of `BLOCK_SURFACE`.
  const size = boxSize(state.terminalCell);
  const look = state.terminalLook;
  const theme = useTheme();
  // A chat's box is the page's own, not the terminal's: its font, its colours and a line of its text.
  const lineVars = block && state.chat ? {
    '--h5-ib-row': `${pointer ? theme.chat.box.textLine : theme.chat.box.textLineTouch}px`, '--h5-ib-bg': theme.chat.code, '--h5-ib-fg': theme.chat.body,
    '--h5-ib-font': theme.typography.fontFamily, '--h5-ib-size': `${pointer ? CHAT_SIZE.pointer : CHAT_SIZE.touch}px`,
  } : block ? {
    '--h5-ib-row': `${size.height}px`,
    ...(look ? { '--h5-ib-bg': look.background, '--h5-ib-fg': look.foreground, '--h5-ib-font': look.font, '--h5-ib-size': `${look.size}px` } : {}),
  } : undefined;
  useLayoutEffect(() => { if (block && ui.actions.refitDraft) ui.actions.refitDraft(); }, [ui, block, mode, size.height, look]); // the draft's rows are measured again
  const chatRow = mode === 'chat';
  const lineOn = boxOpen || chatRow; // our row is drawn
  // A chat's input box is two rows while it has the focus or holds a draft (chat-box-rows.mjs).
  const composer = useRef(null);
  const twoRows = useChatBoxRows(composer, ui, { on: chatRow, images: (state.chatImages && state.chatImages.length) || 0 });
  // (A chat asks with its own card, and what is sent meanwhile waits: its row takes everything.)
  const voice = useLineVoice(ui, { block, open: lineOn, question: chatRow || option ? '' : state.question || (away ? 'away' : ''), target: state.shown, fixed: chatRow });
  // The tools of the row with a mouse: its right click menu (CompactTools), opened where the pointer is. A touch screen keeps the long press for the
  // system's own menu (Paste); its tools are in the handle's floating window.
  const [lineMenu, setLineMenu] = useState(null);
  const lineAt = useRef(null);
  const blockNow = useRef(block); // `onMenu` is also held from the first drawing (`ui.actions.openCommands`)
  blockNow.current = block;
  useEffect(() => { if (!lineOn) setLineMenu(null); }, [lineOn]);
  const openLineMenu = block && pointer ? event => {
    const form = event.target.closest && event.target.closest(state.chat ? '.h5-composer' : '#h5-translate');
    if (!lineOn || !form) return;
    event.preventDefault(); // not the browser's own menu
    focusBox();
    const box = root.current.getBoundingClientRect();
    lineAt.current = Math.round(event.clientX - box.left);
    setLineMenu({ left: event.clientX, top: event.clientY });
  } : undefined;
  // Which keyboard a touch screen has up for the terminal session: the system's (the field has the focus), the terminal's own, or none.
  const keyboardUp = state.osk ? 'terminal' : state.keyboard === 'draft' ? 'system' : null;
  const modeNow = useRef({});
  modeNow.current = { mode, pointer, keyboardUp, session: state.shown, question: Boolean(state.question) && !option, away, floating, option };
  // The row is handed to the other side (input-block.mjs `promptTap`): the open state, the focus and, on a touch screen, the keyboard (h5.js `rowKeyboard`
  // swaps the two in place).
  const hand = useCallback(next => {
    if (next.open) opening.current = { focus: next.focus === 'field' };
    setBlockOpen(foldOf(ui.get()), next.open);
    const active = document.activeElement;
    if (next.focus !== 'field' && active && active.blur && root.current && root.current.contains(active)) active.blur();
    if (next.focus === 'field' && blockOpen(foldOf(ui.get()))) focusBox();
    if (next.focus === 'terminal' && ui.actions.focusTerminal) ui.actions.focusTerminal(true);
    if (!modeNow.current.pointer && ui.actions.rowKeyboard) ui.actions.rowKeyboard(next.keyboard);
  }, [ui]);
  // A fold on a touch screen says what the row is now, for a moment (`FoldNote`).
  const [foldedAt, setFoldedAt] = useState(0);
  useEffect(() => { if (mode !== 'collapsed') setFoldedAt(0); }, [mode]);
  useEffect(() => { setFoldedAt(0); }, [state.shown]);
  const tapPrompt = useCallback(() => {
    const now = modeNow.current;
    if (now.mode === 'open' && !now.pointer) setFoldedAt(Date.now());
    hand(promptTap({ mode: now.mode, touch: !now.pointer, keyboard: now.keyboardUp, focused: document.activeElement === document.getElementById('h5-translate-input') }));
  }, [hand]);
  // Our row folds (Esc in the field, the menu row): the terminal's own input shows and takes the focus; on a touch screen a keyboard that is up is swapped.
  const closeBox = useCallback(() => {
    const now = modeNow.current;
    if (now.mode !== 'open') return;
    hand(promptTap({ mode: 'open', touch: !now.pointer, keyboard: now.keyboardUp, focused: document.activeElement === document.getElementById('h5-translate-input') }));
  }, [hand]);
  // A touch screen, folded: a tap on the terminal's own input (the prompt row) shows the terminal's keyboard, and a second one hides it. The terminal
  // itself is not covered: the tap is heard on the terminal area, and everything else of it stays the terminal's.
  useEffect(() => {
    if (mode !== 'collapsed' || pointer) return undefined;
    const area = document.getElementById('h5-terminal');
    if (!area) return undefined;
    const tap = event => {
      const screen = drawnScreen();
      if (!screen || (event.target.closest && event.target.closest('#h5-bottom, button, a'))) return;
      const selection = window.getSelection && window.getSelection();
      if (selection && !selection.isCollapsed) return;
      if (!onPromptRow(event.clientY, { bottom: screen.getBoundingClientRect().bottom, row: state.terminalPromptRow, cell: state.terminalCell, lines: state.terminalPromptLines })) return;
      if (ui.actions.rowKeyboard) ui.actions.rowKeyboard(modeNow.current.keyboardUp === 'terminal' ? null : 'terminal');
    };
    area.addEventListener('click', tap);
    return () => area.removeEventListener('click', tap);
  }, [ui, mode, pointer, state.terminalPromptRow, state.terminalCell, state.terminalPromptLines]);
  const [tapped, setTapped] = useState(false); // our empty row over typed text was tapped (`hollow`)
  // A touch screen, our row drawn (over the program's input; a chat's input box is its own target, `CARD_EVENTS`): a tap near its line is a tap on it (input-block.mjs `tapBand`). Nothing is
  // added to the page, so a drag, a long press and every control keep what they do; only a tap on the terminal or on the empty room around the row is taken.
  const banded = !pointer && mode === 'open';
  useEffect(() => {
    if (!banded) return undefined;
    const taken = event => {
      const target = event.target.closest ? event.target : null;
      if (!target || target.closest('button, a, input, textarea, label, summary, [role="button"], [role="menu"], [role="dialog"], .MuiCard-root')) return false;
      const bar = root.current;
      if (!bar || !(target === bar || target.closest('.h5-xterm'))) return false;
      const line = bar.getBoundingClientRect();
      const band = tapBand({ top: line.top, bottom: line.bottom });
      return Boolean(band) && event.clientY >= band.top && event.clientY < band.bottom;
    };
    // The press is kept from the terminal (it would take the focus, and tell a program that reads the mouse).
    const press = event => { if (taken(event)) { event.preventDefault(); event.stopPropagation(); } };
    const tap = event => {
      const selection = window.getSelection && window.getSelection();
      if ((selection && !selection.isCollapsed) || !taken(event)) return;
      setTapped(true);
      focusBox();
    };
    document.addEventListener('mousedown', press, true);
    // After the terminal's own click handler (h5.js: a double tap selects a word): the focus taken before it would blur xterm, which draws its rows anew, and
    // the click's target would be gone. In a shell the line above the input is output a person taps to copy.
    document.addEventListener('click', tap);
    return () => { document.removeEventListener('mousedown', press, true); document.removeEventListener('click', tap); };
  }, [banded, mode, state.terminalCell]);
  // Another screen in the prompt's place (in a shell: a command, a full-screen program, no prompt seen), on a touch screen: a tap on the terminal shows the
  // terminal's keyboard, and a second one hides it (the small group of keys is FloatKeysGate.jsx's).
  const tapForKeys = !pointer && !state.question && keysWhenAway({ away, had: state.terminalPromptHad, agent: state.terminalAgent });
  useEffect(() => {
    if (!tapForKeys) return undefined;
    const area = document.getElementById('h5-terminal');
    if (!area) return undefined;
    const toggle = () => { if (ui.actions.rowKeyboard) ui.actions.rowKeyboard(modeNow.current.keyboardUp === 'terminal' ? null : 'terminal'); };
    let waiting = 0;
    const tap = event => {
      if (event.target.closest && event.target.closest('#h5-bottom, #h5-osk-float, #h5-float-ask, #h5-session-request, #h5-lost-banner, button, a, [role="button"]')) return;
      const selection = window.getSelection && window.getSelection();
      if (selection && !selection.isCollapsed) return;
      if (state.terminalAgent === 'claude') { toggle(); return; }
      // A shell: a tap on a link (xterm marks its element while one is under the pointer) only opens it, and a second tap within the wait is a double
      // tap, which copies; the keyboard would move the text under both.
      const second = waiting;
      clearTimeout(waiting);
      waiting = 0;
      if (!second && !area.querySelector('.h5-xterm:not([hidden]) .xterm-cursor-pointer')) waiting = setTimeout(() => { waiting = 0; toggle(); }, AWAY_TAP_MS);
    };
    area.addEventListener('click', tap);
    return () => { clearTimeout(waiting); area.removeEventListener('click', tap); };
  }, [ui, tapForKeys, state.terminalAgent]);
  // Claude's question, or another screen in its prompt's place, hides an open row and remembers it; when both are over the row comes back, with the focus
  // (input-block.mjs `reopenAfterQuestion`): not after a change of session, not with the focus when that moved outside the terminal area and the row (a dialog,
  // the search field), and after another screen only if the row had it.
  const folded = useRef(null); // { session, touched, had }: an open row was hidden
  useEffect(() => { if (folded.current && folded.current.session !== state.shown) folded.current = null; }, [state.shown]); // before the two below
  // Hides an open row (`remember`: it was drawn, or may be, so it comes back as it was). The answer is given in the terminal: the field lets the focus go (on
  // a touch screen its keyboard goes with it).
  const hide = useCallback((remember, question) => {
    setHeld(true);
    if (modeNow.current.option) return; // the row is on the dialog's field
    if (!modeNow.current.floating || !blockOpen(foldOf(ui.get()))) return;
    const active = document.activeElement;
    const inside = Boolean(active && root.current && root.current.contains(active));
    if (remember && !folded.current) folded.current = { session: modeNow.current.session, touched: false, had: question || inside };
    if (inside && active.blur) { active.blur(); if (ui.actions.focusTerminal) ui.actions.focusTerminal(true); }
  }, [ui]);
  useEffect(() => { if (state.question) hide(true, true); }, [hide, floating, state.question]);
  useEffect(() => { if (away) hide(state.terminalPromptHad, false); }, [hide, away]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => subscribeBlock(() => { if (folded.current && !blockOpen(foldOf(ui.get()))) folded.current.touched = true; }), [ui]);
  const asked = useRef({ now: false, over: 0 }); // is a question up, and when the last one ended
  useEffect(() => {
    if (asked.current.now && !state.question) asked.current.over = Date.now();
    asked.current.now = Boolean(state.question);
  }, [state.question]);
  useEffect(() => {
    if (state.question || away || !held) return undefined;
    // After a question a moment's wait (a second one may follow at once); a prompt that is back is taken at once.
    const timer = setTimeout(() => {
      const memory = folded.current;
      folded.current = null;
      const now = modeNow.current;
      const next = reopenAfterQuestion({ folded: memory, touched: Boolean(memory && memory.touched), session: now.session, on: now.floating, question: now.question || now.away, focusInside: inBar(document.activeElement) });
      // With a mouse the field takes the focus again; a touch screen shows no keyboard by itself.
      if (next.open) opening.current = { focus: next.focus && now.pointer && memory.had, end: true };
      setHeld(false);
    }, Math.max(0, asked.current.over + QUESTION_SETTLE_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [state.question, away, held]);
  // h5.js folds the row with Esc in the draft field (it also moves the focus to the terminal there). `openInputRow`:
  // a folded row comes back with the focus (the "Draft keyboard" key of the handle's floating window, h5.js `toggleDraftKeyboard`).
  useEffect(() => {
    ui.actions.collapseInputBlock = () => { if (modeNow.current.mode === 'open') setBlockOpen(foldOf(ui.get()), false); };
    ui.actions.openInputRow = () => { if (modeNow.current.mode === 'collapsed') { opening.current = { focus: true }; setBlockOpen(foldOf(ui.get()), true); } };
    return () => { delete ui.actions.collapseInputBlock; delete ui.actions.openInputRow; };
  }, [ui]);
  // The shortcut that brings our row back from the terminal and focuses its field (Ctrl+;, input-block.mjs): capture phase, only while a row is there and
  // the focus is in the terminal, the row or nowhere.
  useEffect(() => {
    if (!block) return undefined;
    const key = event => {
      if (!isOpenShortcut(event)) return;
      const target = event.target;
      const here = target === document.body || target === document.documentElement || Boolean(target && target.closest && target.closest('#h5-terminal, #h5-bottom'));
      if (!here || modeNow.current.mode === 'none') return; // no row to bring back: the key stays the terminal's
      event.preventDefault();
      event.stopPropagation();
      if (modeNow.current.mode === 'collapsed') { opening.current = { focus: true }; setBlockOpen(foldOf(ui.get()), true); } else focusBox();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [block, ui]);
  // Esc on a control of our row (the field's Esc is h5.js's, which also keeps the review rule) folds it. An Esc heard through a menu's portal is not the row's.
  const boxKey = block ? event => {
    if (event.key !== 'Escape' || event.isComposing || !boxOpen || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target) || event.target.id === 'h5-translate-input') return;
    event.preventDefault();
    closeBox();
  } : undefined;
  useEffect(() => {
    if (!menu) return undefined;
    // A tap outside the menu (and outside the saved commands button) or Escape closes it. Escape is caught in the capture phase: on a computer the
    // focus stays in the terminal while the menu is open (the button keeps it there), and xterm stops the keydown of a key it handles, so a listener
    // in the bubble phase never heard it. The Escape that closes the menu is not also sent to the terminal.
    const away = event => { if (!event.target.closest('.h5-add-menu, #h5-commands')) setMenu(false); };
    const escape = event => { if (event.key !== 'Escape') return; event.preventDefault(); event.stopPropagation(); setMenu(false); };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', escape, true); };
  }, [menu]);
  useEffect(() => { if (block && !lineOn) setMenu(false); }, [block, lineOn]); // the saved commands list belongs to our row
  // Sending a saved command from our row keeps the focus in its field (with a mouse; a touch screen shows no keyboard for it).
  const run = action => { setMenu(false); action(); if (block && pointer && lineOn) focusBox(); };
  // Opens or closes the list. On the computer row it opens above the button that opened it (`anchor`), like an MD2 menu.
  const onMenu = (open, anchor) => {
    const bottom = anchor && anchor.closest && anchor.closest('#h5-bottom');
    if (blockNow.current) setMenuAt(lineAt.current === null ? 0 : lineAt.current); // the row has no buttons: the list opens where the menu was
    else setMenuAt(bottom && bottom.hasAttribute('data-single') ? Math.round(anchor.getBoundingClientRect().left - bottom.getBoundingClientRect().left) : null);
    setMenu(open);
  };
  // The saved commands list can be opened from outside the bar: the long-press fan of the mouse handle (MouseBall.jsx; fan-actions.mjs) does what the saved
  // commands button does. On the computer row it opens above that button, elsewhere at the left.
  useEffect(() => {
    ui.actions.openCommands = () => onMenu(true, document.getElementById('h5-commands'));
    return () => { delete ui.actions.openCommands; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui]);
  // A computer (input mode 'pointer'): no function key row (a real keyboard has the keys), the draft box always shown, one row. The input row has the same
  // tree on a touch screen (`rowTree`): no key row and no tools row there either; they are in the handle's floating window.
  const rowTree = pointer || block;
  const agent = state.terminalAgent;
  const presets = commandsFor(agent);
  // Recently used first (scripts/h5-shell/command-recency.mjs, one order per kind on this device): read only while the list is open.
  const { used, rest } = menu ? orderCommands(presets.commands, usesFor(agent)) : { used: [], rest: presets.commands };
  const now = Date.now();
  const command = ({ command: text, note, usedAt }) => ({
    label: text, note, used: usedAt ? usedLabel(usedAt, now) : null, mono: true, track: 'h5-add-menu-command', detail: text, // a preset of commands.mjs: a fixed product string (usage data)
    // A tap SENDS the command with Enter and closes the list; the pencil types it without Enter ("Edit before sending"). Both count as a use.
    run: () => run(() => { if (ui.actions.sendCommand(text)) recordUse(agent, text); }),
    edit: () => run(() => { if (ui.actions.insertCommand(text)) recordUse(agent, text); }),
  });
  const rows = [
    ...(state.chat ? [] : [{ icon: <Icon name="paste" size={20} />, label: 'Paste text', track: 'h5-paste-text', run: () => run(() => ui.actions.key({ action: 'paste' })) }]), // a chat's box takes a paste by itself
    // The presets of the open terminal's kind (Claude Code or a plain shell; `state.terminalAgent`, set by h5.js), under a header naming the list (scripts/h5-shell/commands.mjs):
    // the used ones first, then a divider and the never used ones in their usual order.
    { head: true, label: presets.title, recent: used.length > 0 },
    ...used.map(command),
    ...(used.length && rest.length ? [{ divider: true }] : []),
    ...rest.map(command),
    // Claude Code also lists common key combinations under "Keys". A tap SENDS the key at once (h5.js `ui.actions.key({ send })`, which drops a latched Ctrl / Alt / Shift)
    // and closes the list, like a command.
    ...(presets.keys && !state.chat ? [{ head: true, label: 'Keys' }, ...presets.keys.map(({ label, send, note }) => ({ label, note, mono: true, keyRow: true, track: 'h5-add-menu-key', detail: label, run: () => run(() => ui.actions.key({ send })) }))] : []),
  ];
  const list = menu ? <CommandsList rows={rows} at={menuAt} fill={!rowTree} dense={pointer} /> : null;
  // Typing in the draft box with the phone's own keyboard up (the user's rule, 2026-11-20): the function key row and the tools row step aside, so only
  // the draft box and its send actions sit above the keyboard. They are hidden with CSS, never unmounted (h5.js and voice-input.js hold their elements).
  const typing = !rowTree && state.keyboard === 'draft' && state.softKeyboard;
  const owner = rowOwner({ mode });
  // The "+" of our row: on a computer the tools' menu, opened at the button (the right click opens the same); on a touch screen, in a terminal as in a chat,
  // it shows and hides the handle's floating window of keys and tools (FloatKeysGate.jsx, part of the first screen, registers the action).
  const rowTools = !block ? null : pointer ? anchor => {
    const box = anchor.getBoundingClientRect();
    focusBox();
    lineAt.current = Math.max(0, Math.round(box.right - root.current.getBoundingClientRect().left - 336));
    setLineMenu(at => (at ? null : { left: Math.round(box.right), top: Math.round(box.top) }));
  } : () => { if (typeof ui.actions.toggleKeysTools === 'function') ui.actions.toggleKeysTools(); };
  // Our row is empty and the program's own input holds text: the row draws nothing (`BLOCK_SURFACE`), until a tap on it, a draft or a recording.
  useEffect(() => { if (!state.promptText) setTapped(false); }, [state.promptText]);
  const hollow = floating && mode === 'open' && state.promptText && !state.draftHeld && !tapped && !state.translating && voice.state === 'idle' && !voice.message;
  // The keyboard's own row of terminal keys only where the key row (`KeyBar`, below) is not drawn: no key is on screen twice.
  const osk = state.osk && !pointer && !state.chat ? <TerminalKeyboard ui={ui} top={block ? <OskKeys state={state} ui={ui} /> : null} /> : null;
  return (
    <Paper
      ref={root} square elevation={state.chat || block ? 0 : 1} className="h5-bottom" id="h5-bottom" data-single={rowTree ? '' : undefined} data-typing={typing ? '' : undefined}
      data-block={mode || undefined} data-hollow={hollow ? '' : undefined} onPointerDown={event => { if (event.target.closest('#h5-translate')) setTapped(true); }} onBlur={event => { if (event.target.id === 'h5-translate-input') setTapped(false); }} onKeyDown={boxKey} onContextMenu={openLineMenu} style={lineVars}
      // Nothing is open to receive what is typed (no session, or a task without a terminal): the bar is not shown. It stays in the tree (h5.js and
      // voice-input.js hold its elements).
      data-idle={state.idle ? '' : undefined}
      data-chat={state.chat ? '' : undefined} data-shell={state.chatShell ? '' : undefined} data-request={chatRow && state.chatView && state.chatView.request ? '' : undefined}
      // A chat's bar with the row switched off is its classic composer: a rounded field in the middle of the column (`CHAT_BAR`).
      sx={block ? [BAR_SURFACE, BLOCK_SURFACE, chatRow ? chatFoot(pointer, state.softKeyboard) : null] : state.chat ? [CHAT_BAR, { pt: state.chatView && state.chatView.request ? 0 : 0.5, pb: pointer || state.softKeyboard ? 0 : theme => safeFoot(theme.recentRow.below), [UNDER_RECENT]: { pb: 0 } }] : pointer ? { ...BAR_SURFACE, ...SINGLE_ROW } : { ...BAR_SURFACE, pb: state.softKeyboard ? 0 : theme => safeFoot(theme.recentRow.below), marginTop: 'calc(var(--h5-bar-extra, 0px) * -1)', ...DRAFT_ON, ...TYPING_HIDES_ROWS, [UNDER_RECENT]: { pb: 0 } }}
    >
      {list}
      <UploadRow ui={ui} />
      {/* A chat's quick phrases are drawn into this by the chat view (chat/QuickPhrases.jsx): directly over the input box. */}
      {state.chat ? <Box id="h5-chat-phrases" ref={setPhraseSlot} sx={{ flex: '0 0 auto', width: '100%', fontFamily: theme => theme.typography.fontFamily, letterSpacing: 'normal' }} /> : null}
      {/* A chat has no mark: its input box is its own. Over the program's input the mark is the program's own, with an invisible button on it; a dialog's field has none. */}
      {floating && !option ? <RowPrompt owner={owner} onTap={tapPrompt} /> : null}
      {block && mode === 'collapsed' ? <FoldNote onRule={state.promptText} since={foldedAt} ms={theme.inputRow.noteMs} /> : null}
      {/* The composer of a chat; for a terminal the wrapper is not there for the layout (`display: contents`). It stays in the tree, so that the
          elements h5.js and voice-input.js hold are never remounted. */}
      <Box ref={composer} className="h5-composer" sx={state.chat && !block ? CHAT_BOX : chatRow ? CHAT_CARD : { display: 'contents' }} {...(chatRow ? CARD_EVENTS : null)}>
        {state.chat ? <PartBoundary ui={ui} inline resetKey={state.chatImages} sx={block ? { flex: '0 0 auto', bgcolor: 'transparent' } : { order: -2, flex: '1 0 100%', bgcolor: 'transparent' }}><ChatImages row={block} images={state.chatImages} ui={ui} /></PartBoundary> : null}
        <TranslateBar state={state} pointer={pointer} single={rowTree} line={block} ui={ui} end={lineOn ? <LineEnd ui={ui} chat={chatRow} two={twoRows} voice={voice} pointer={pointer} translating={state.translating} draft={state.draftHeld || Boolean(chatRow && state.chatImages && state.chatImages.length)} chinese={state.draftChinese} typedSend={state.typedSend} voiceRelease={state.voiceRelease} tools={rowTools} upload={chatRow}
          before={chatRow && state.chatRunning ? <RowStop chat two={twoRows} onStop={() => ui.actions.chatStop()} /> : null} /> : null} />
        {rowTree || state.chat ? null : <KeyBar state={state} ui={ui} />}
        <CompactTools state={state} ui={ui} onMenu={onMenu} menu={menu} pointer={pointer} mode={rowTree ? 'single' : 'phone'} narrowBy={block ? false : null}
          line={block ? { at: lineMenu, close: () => setLineMenu(null), recording: voice.state === 'listening' || voice.state === 'connecting', voice: () => { focusBox(); voice.toggle(); }, collapse: mode === 'open' ? closeBox : null } : null} />
      </Box>
      {/* A chat's footer rows are drawn into this by the chat view (chat/ChatView.jsx). */}
      {chatRow ? <Box id="h5-chat-footer" ref={setFooterSlot} sx={CHAT_FOOTER} /> : null}
      {/* An empty chat: the composer stands in the middle of the column, the rows and the suggestions under it. */}
      {state.chat && state.chatView.empty && !state.softKeyboard ? <Box className="h5-chat-under" sx={[{ flex: '0 0 auto', width: '100%', height: { xs: '26vh', md: '36vh' } }, block ? CHAT_UNDER : null]}><ChatSuggestionsScreen state={state} ui={ui} /></Box> : null}
      {/* The terminal's own keyboard: in the layout under the bar; over the terminal while the row lies over the prompt. */}
      {osk && floating ? <OskFloat ui={ui}>{osk}</OskFloat> : osk ? <OskInline>{osk}</OskInline> : null}
    </Paper>
  );
}
// While the terminal's own keyboard is up the Recent row (RecentStrip.jsx) stands directly above it: the page says so with `data-osk` on <html> and the
// keyboard's height in `--h5-osk-h`.
function useOskBelowRow(node, changed) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const measure = () => { if (node.current) root.style.setProperty('--h5-osk-h', `${node.current.offsetHeight}px`); changed(); };
    root.setAttribute('data-osk', '');
    measure();
    const observer = typeof ResizeObserver === 'function' && node.current ? new ResizeObserver(measure) : null;
    if (observer) observer.observe(node.current);
    return () => {
      if (observer) observer.disconnect();
      root.removeAttribute('data-osk');
      root.style.removeProperty('--h5-osk-h');
      setTimeout(changed, 0);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}
// The floating keyboard tells h5.js its height when it comes, changes and goes, so the terminal is moved by it (`ui.actions.holdTerminal`).
function OskFloat({ ui, children }) {
  const node = useRef(null);
  useOskBelowRow(node, () => { if (ui.actions.holdTerminal) ui.actions.holdTerminal(); });
  return <Box ref={node} id="h5-osk-float" className="h5-osk-float" sx={OSK_FLOAT}>{children}</Box>;
}
// The keyboard in the bar's own layout (the classic bottom bar): with a Recent row below the bar, the two change places.
function OskInline({ children }) {
  const node = useRef(null);
  useOskBelowRow(node, () => {});
  return <Box ref={node} className="h5-osk-inline" sx={OSK_INLINE}>{children}</Box>;
}

// The images that go with the next chat message: small pictures over the box (in a chat's input box, over the text: `row`), each with a remove button
// (h5.js `addChatImages`).
function ChatImages({ images, ui, row = false }) {
  if (!images || !images.length) return null;
  return (
    <Box id="h5-chat-images" sx={{ order: -2, display: 'flex', flexWrap: 'wrap', gap: 1, px: 1, pt: 1, flex: '1 0 100%', ...(row ? { flex: '0 0 auto', px: 0, pt: '3px', pb: theme => `${theme.chat.box.thumbGap - (theme.chat.box.line - theme.chat.box.textLine) / 2}px`, [TOUCH]: { gap: 2, pt: 1.5, pb: theme => `${theme.chat.box.thumbGap - (theme.chat.box.lineTouch - theme.chat.box.textLineTouch) / 2}px` } } : null) }}>
      {images.map(image => (
        <Box key={image.id} className="h5-chat-image" sx={row ? theme => ({ position: 'relative', width: theme.chat.box.thumb, height: theme.chat.box.thumb }) : { position: 'relative', width: 48, height: 48 }}>
          <Box component="img" src={image.url} alt={keep(image.name)} sx={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 1, display: 'block' }} />
          <IconButton {...named(t('Remove image'))} onClick={() => ui.actions.chatImageRemove(image.id)}
            sx={[{ position: 'absolute', top: -8, right: -8, width: 24, height: 24, bgcolor: 'background.paper', '&:hover': { bgcolor: 'background.paper' }, [TOUCH]: { width: 32, height: 32, top: -12, right: -12 } },
              // In the input box the button is a small disc in the box's colour, whatever the size of its tap area, so the picture stays seen.
              row ? { bgcolor: 'transparent', '&:hover': { bgcolor: 'transparent' }, '&::before': { content: '""', position: 'absolute', width: 20, height: 20, borderRadius: '50%', bgcolor: 'var(--h5-ib-bg, var(--h5-bg))' }, '& svg': { position: 'relative' } } : null]}>
            <Icon name="close" size={14} />
          </IconButton>
        </Box>
      ))}
    </Box>
  );
}

// The saved commands list (and Paste text), above the bottom area: opened by the saved commands button, or from "More tools". An MD2 menu: a Paper at
// elevation 8, rows of body text (commands in monospace with a caption under them) and list subheaders with a divider above them.
// `at`: the left edge of the button that opened it on the computer row (kept inside the area); otherwise 8px from the left. `fill` (the phone layout): the
// width of the area less 8px on each side, at most 560px.
// `dense` (input mode 'pointer'): one line per row, 32px (the command, its description after it cut with an ellipsis, when it was used at the right end; a
// tooltip with the whole text while it is cut), 27px headers and a 560px list. The row and button sizes are the theme's (`DENSE_SIZES`); the width and headers are this popup's own.
// Touch input mode keeps the two-line rows, 340px wide.
// A command row (`edit`) ends with the pencil "Edit before sending": always shown in touch input mode (a 44px target), with a pointer only while the row is
// hovered or holds the keyboard focus (opacity, so nothing moves; it stays reachable with Tab). Used commands say when on their second line, and a
// middle divider (16px inset) separates them from the never used ones ("Saved commands" in docs/design/page-terminal-and-bottom-bar.md).
const COMMAND_ROW = {
  display: 'flex', alignItems: 'center', pr: 0.5,
  '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } },
  '& > .MuiButton-root:hover': { bgcolor: 'transparent' },
};
const DENSE_WIDTH = 560;
const ONE_LINE = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const EDIT_BUTTON = theme => ({
  flex: '0 0 auto', width: 36, height: 36, color: 'text.secondary', opacity: 0, transition: theme.transitions.create('opacity', { duration: theme.transitions.duration.shortest }),
  '.h5-add-menu-row:hover &, .h5-add-menu-row:focus-within &': { opacity: 1 },
  [TOUCH]: { width: 44, height: 44, opacity: 1 },
});
function CommandsList({ rows, at = null, fill = false, dense = false }) {
  const width = dense ? DENSE_WIDTH : 340;
  const left = at == null ? 8 : `max(8px, min(${at}px, calc(100% - ${width + 8}px)))`;
  return (
    <Paper
      className="h5-add-menu" role="menu" aria-label={t('Saved commands')} elevation={8} onMouseDown={event => event.preventDefault()}
      data-dense={dense ? '' : undefined}
      sx={{ position: 'absolute', left, bottom: 'calc(100% + 8px)', width: fill ? 'calc(100% - 16px)' : dense ? `min(${width}px, calc(100% - 16px))` : width, maxWidth: fill ? 560 : 'calc(100vw - 16px)', boxSizing: 'border-box', maxHeight: '60vh', overflowY: 'auto', py: dense ? 0.5 : 1, zIndex: 4 }}
    >
      {rows.map((row, index) => {
        if (row.head) {
          return (
            <Box
              key={`head-${row.label}`} className="h5-add-menu-head" role="presentation"
              sx={{ px: 2, pt: index ? 1.5 : 1, pb: 0.5, mt: index ? 1 : 0, typography: 'body2', fontWeight: 500, color: 'text.secondary', borderTop: index ? 1 : 0, borderColor: 'divider', ...(dense ? { ...ONE_LINE, pt: 0.5, mt: index ? 0.5 : 0, lineHeight: '18px' } : null) }}
            >{row.recent ? `${t(row.label)} \u00b7 ${t('recently used first')}` : t(row.label)}</Box>
          );
        }
        if (row.divider) return <Divider key="divider" className="h5-add-menu-divider" role="presentation" variant="middle" sx={{ my: 0.5 }} />;
        const full = row.note ? `${row.label} \u2014 ${t(row.note)}${row.used ? ` \u00b7 ${t(row.used)}` : ''}` : t(row.label);
        const item = (
          <Button
            key={`${row.keyRow ? 'key' : 'item'}-${row.label}`} id={row.id} data-track={row.track} data-track-detail={row.detail} role="menuitem" fullWidth color="inherit" onClick={row.run} startIcon={row.icon} title={!dense && row.note ? t(row.note) : undefined}
            {...(dense ? cutTitleProps(full) : null)}
            sx={{
              justifyContent: 'flex-start', minHeight: 40, borderRadius: 0, px: 2, py: row.note ? 0.75 : 0, typography: 'body1', fontWeight: 400, [TOUCH]: { minHeight: 48 },
              '& .MuiButton-startIcon': { mr: 2, color: 'text.secondary' }, ...(row.edit ? { flex: '1 1 auto', minWidth: 0, pr: 1 } : null),
              ...(dense ? { minHeight: DENSE_SIZES.row, py: 0 } : null),
            }}
          >
            {row.note && dense ? (
              <Box component="span" sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, flex: '1 1 auto', minWidth: 0, textAlign: 'left' }}>
                <Box component="span" className={row.keyRow ? 'h5-add-menu-key' : 'h5-add-menu-command'} translate="no" sx={{ ...ONE_LINE, flex: '0 1 auto', minWidth: 0, maxWidth: '60%', typography: 'body2', fontFamily: 'ui-monospace, Menlo, monospace', fontWeight: 500 }}>{row.label}</Box>
                <Box component="span" className="h5-add-menu-note" sx={{ display: 'flex', flex: '1 1 0', minWidth: 0, typography: 'caption', color: 'text.secondary' }}>
                  <Box component="span" sx={{ ...ONE_LINE, flex: '1 1 auto', minWidth: 0 }}>{t(row.note)}</Box>
                  {row.used ? <Box component="span" sx={{ flex: '0 0 auto', pl: 0.5, whiteSpace: 'pre' }}>{' \u00b7 '}<span className="h5-add-menu-used">{t(row.used)}</span></Box> : null}
                </Box>
              </Box>
            ) : row.note ? (
              <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', flex: '1 1 auto', minWidth: 0, textAlign: 'left' }}>
                <Box component="span" className={row.keyRow ? 'h5-add-menu-key' : 'h5-add-menu-command'} translate="no" sx={{ typography: 'body2', fontFamily: 'ui-monospace, Menlo, monospace', fontWeight: 500, overflowWrap: 'anywhere' }}>{row.label}</Box>
                <Box component="span" className="h5-add-menu-note" sx={{ typography: 'caption', color: 'text.secondary', overflowWrap: 'anywhere', textWrap: 'pretty' }}>
                  {t(row.note)}{row.used ? <> {'\u00b7'} <span className="h5-add-menu-used">{t(row.used)}</span></> : null}
                </Box>
              </Box>
            ) : t(row.label)}
          </Button>
        );
        if (!row.edit) return item;
        return (
          <Box key={`row-${row.label}`} className="h5-add-menu-row" role="none" sx={COMMAND_ROW}>
            {item}
            <IconButton className="h5-add-menu-edit" data-track-detail={row.detail} role="menuitem" aria-label={t('Edit before sending')} title={t('Edit before sending')} onClick={row.edit} sx={dense ? [EDIT_BUTTON, { width: DENSE_SIZES.button, height: DENSE_SIZES.button }] : EDIT_BUTTON}>
              <Icon name="edit" size={20} />
            </IconButton>
          </Box>
        );
      })}
    </Paper>
  );
}

// The tools of the bottom area, one component for its two layouts (`mode`, required):
// - 'single' (the single view on a computer): Upload, Voice, Saved commands, Docs, Recent
//   sessions (`#h5-cycle`, the session switcher), "More tools" and Send (`#h5-translate-send`, as typed). More holds T-Attention (`#h5-attention`, with its
//   "Needs you" count) and Translate and send (`#h5-translate-button`): the ids of the buttons they replace. The menu stays mounted (hidden while closed), so those ids are always in the
//   page. When the area is narrower than SINGLE_NARROW px, Saved commands and Docs go into More too (`#h5-more-commands`, `#h5-more-docs`); Recent sessions stays a button. "More tools" carries no badge here: the rail shows the T-Attention count.
// - 'phone' (touch input): seven tools as flat 44px icon buttons that share the width of a 48px row: terminal keyboard, draft keyboard, upload, saved
//   commands, voice, Docs and Recent sessions (seven fit from 320px). The set never changes with the state (the send buttons are in the draft box). The
//   active tool is drawn in the primary colour. T-Attention is not among them: on a phone it is a destination of the drawer's rail
//   (NavRail.jsx); a touch screen on the wide layout has it in the navigation rail.
// Recent sessions (`ui.actions.pressSwitcher`, h5.js) opens the session switcher (Switcher.jsx; "Session switcher" in docs/design/session-switcher.md),
// and a press while it is open switches to its selected row. It shows no count, and the selected look (`aria-expanded`) while the switcher is open.
// The elements h5.js and voice-input.js hold (the file input, the voice button) keep their place among the children in every mode (the `null`
// slots), so a change of the input mode never remounts them.
// A chosen menu item runs after the menu closed, so the focus the menu gives back to its button does not take it from where the action put it
// (a sent message focuses the terminal on a computer).
const SINGLE_NARROW = 560;
const TOOL_ICON = { flex: '0 0 auto', width: 36, height: 36, p: 0, color: 'text.secondary', '&:hover': { color: 'text.primary' }, [TOUCH]: { width: 44, height: 44 } };
const SELECTED_TOOL = theme => ({ color: theme.palette.primary.main, backgroundColor: alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) });
const ACTIVE = '&[aria-pressed="true"], &[aria-expanded="true"]';
const SINGLE_ICON = { ...TOOL_ICON, width: 40, height: 40, [ACTIVE]: SELECTED_TOOL };
const PHONE_TOOL = { flex: '1 1 0', minWidth: 0, height: 44, p: 0, borderRadius: 2, color: 'text.primary', [ACTIVE]: SELECTED_TOOL, '& .MuiTouchRipple-root': { borderRadius: 2 } };
const COUNT_PILL = { ml: 2, height: 20, px: 0.75, typography: 'caption' };
// The width of the computer row, read while it is shown (the menu needs to know, so CSS alone cannot do it).
function useNarrowRow(on) {
  const ref = useRef(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const row = on && ref.current ? ref.current.closest('#h5-bottom') : null;
    if (!row || typeof ResizeObserver === 'undefined') { setNarrow(false); return undefined; }
    const update = () => setNarrow(row.clientWidth > 0 && row.clientWidth < SINGLE_NARROW);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(row);
    return () => observer.disconnect();
  }, [on]);
  return [ref, narrow];
}
function CompactTools({ state, ui, onMenu, menu = false, pointer, mode, narrowBy = null, line = null }) {
  const single = mode === 'single';
  const phone = mode === 'phone';
  const [anchor, setAnchor] = useState(null);
  // The input line shows none of these buttons (its right click menu has them: `line`), so it does not measure the row (`narrowBy`).
  const [ref, measured] = useNarrowRow(single && narrowBy === null);
  const narrow = narrowBy === null ? measured : narrowBy;
  useEffect(() => { if (phone) setAnchor(null); }, [phone]);
  const close = () => setAnchor(null);
  const choose = action => () => { close(); if (line) line.close(); setTimeout(action, 0); };
  const needs = single ? state.attentionNeeds : 0;
  const more = t('More tools');
  const attention = t('Attention') + (needs ? ` (${needs})` : '');
  const recent = t('Recent sessions');
  const switcherOpen = Boolean(state.switcherOpen);
  const image = t('Upload image or file');
  const commands = t('Saved commands');
  const docs = t('Docs');
  const look = phone ? PHONE_TOOL : SINGLE_ICON;
  const size = phone ? 24 : 20;
  const item = { sx: { minHeight: 40, [TOUCH]: { minHeight: 48 } } };
  // The keyboard keys exist only on touch screens. Terminal keyboard shows and hides the terminal's own on-screen keyboard (Osk.jsx, never the system
  // one); draft keyboard focuses the draft box, so the system keyboard (with its IME and dictation) types into it.
  const keyboard = (action, kind, label) => (
    <IconButton data-action={action} sx={look} {...named(t(label))} aria-pressed={kind === 'terminal' ? Boolean(state.osk) : state.keyboard === kind} onClick={() => ui.actions.key({ action })}>
      {kind === 'draft' ? (
        // A small dot in the primary colour while the touch draft box is hidden (no focus in it) and holds text: an unsent draft waits there.
        phone && state.draftHeld && state.keyboard !== 'draft'
          ? <Badge className="h5-draft-dot" variant="dot" color="primary" overlap="circular"><Icon name="draftKeyboard" size={size} /></Badge>
          : <Icon name="draftKeyboard" size={size} />
      ) : <Icon name="terminalKeyboard" size={size} />}
    </IconButton>
  );
  const commandsButton = (
    <IconButton id="h5-commands" data-action="commands" sx={look} {...named(commands)} aria-haspopup="menu" aria-expanded={menu} onClick={event => onMenu(!menu, event.currentTarget)}>
      <Icon name="commands" size={size} />
    </IconButton>
  );
  // Docs: the design document sheet (Design.jsx); its header has Files (the read-only file tree).
  const docsButton = (
    <IconButton
      id="h5-design" data-action="design" sx={look} {...named(docs)}
      aria-haspopup="dialog" aria-expanded={state.designOpen} onClick={() => ui.actions.openDesign()}
    ><Icon name="designDoc" size={size} /></IconButton>
  );
  const hint = text => <Box component="span" aria-hidden="true" sx={{ ml: 'auto', pl: 3, color: 'text.disabled', typography: 'caption' }}>{text}</Box>;
  const lineItem = { sx: { minHeight: 32, [TOUCH]: { minHeight: 48 } } };
  const lineRow = (id, icon, label, action, extra = null) => (
    <MenuItem key={id} {...lineItem} id={id} onClick={choose(action)}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon><ListItemText>{label}</ListItemText>{extra}
    </MenuItem>
  );
  const menuItems = [];
  if (line) {
    const voiceOff = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-voice-off');
    menuItems.push(
      lineRow('h5-line-image', 'image', image, () => document.getElementById('h5-image-picker')?.click()),
      voiceOff ? null : lineRow('h5-line-voice', 'voice', t(line.recording ? 'Stop voice input' : 'Voice input'), line.voice, hint(VOICE_SHORTCUT_LABEL)),
      lineRow('h5-line-commands', 'commands', commands, () => onMenu(true, null)),
      lineRow('h5-line-docs', 'designDoc', docs, () => ui.actions.openDesign()),
      lineRow('h5-line-recent', 'cycleSessions', recent, () => ui.actions.pressSwitcher()),
    );
  } else if (narrow) {
    menuItems.push(
      <MenuItem key="commands" {...item} id="h5-more-commands" aria-haspopup="menu" onClick={choose(() => onMenu(true, single ? anchor : null))}>
        <ListItemIcon><Icon name="commands" size={20} /></ListItemIcon><ListItemText>{commands}</ListItemText>
      </MenuItem>,
      <MenuItem key="docs" {...item} id="h5-more-docs" aria-haspopup="dialog" onClick={choose(() => ui.actions.openDesign())}>
        <ListItemIcon><Icon name="designDoc" size={20} /></ListItemIcon><ListItemText>{docs}</ListItemText>
      </MenuItem>,
    );
  }
  if (single && (pointer || !line)) { // a touch screen's row has no such menu; T-Attention is in the rail
    // T-Attention (Attention.jsx): opens or closes the side panel, as the rail's Attention button does. Its name carries the "Needs you" count.
    menuItems.push(
      // Not a row of the input line's menu; it stays in the page for what looks for its id.
      <MenuItem key="attention" {...item} id="h5-attention" data-action="attention" disabled={Boolean(line)} style={line ? { display: 'none' } : undefined} aria-label={attention} title={attention} aria-expanded={state.attentionOpen} selected={state.attentionOpen} onClick={choose(() => ui.actions.toggleAttention())}>
        <ListItemIcon><Icon name="attention" size={20} /></ListItemIcon><ListItemText>{t('Attention')}</ListItemText>
        {needs ? <Pill className="h5-attention-count" label={needs > 99 ? '99+' : String(needs)} tone="warning" filled aria-hidden="true" sx={COUNT_PILL} /> : null}
      </MenuItem>,
    );
  }
  menuItems.push(
    <Divider key="divider" />,
    <MenuItem
      key="send" {...(line ? lineItem : item)} id="h5-translate-button" disabled={state.translating} title={otherName(state) + TRANSLATE_KEYS}
      onClick={choose(() => { if (ui.actions.translateDraft) ui.actions.translateDraft(); })}
    >
      <ListItemIcon><Icon name="send" size={20} /></ListItemIcon><ListItemText>{otherName(state)}</ListItemText>
      {line ? null : <Box component="span" aria-hidden="true" sx={{ ml: 3, color: 'text.secondary', typography: 'body2' }}>{TRANSLATE_KEYS.trim().replace(/^\(|\)$/g, '')}</Box>}
    </MenuItem>,
  );
  if (line && line.collapse) menuItems.push(lineRow('h5-line-collapse', 'terminalKeyboard', t('Use the terminal\'s own input'), line.collapse, hint('Esc')));
  return (
    <Box
      ref={ref} className={`h5-actions h5-tools-${state.chat ? 'chat' : mode}`} id="h5-actions" role="toolbar" aria-label={t('Input')}
      onMouseDown={event => { if (event.target.closest('button, label')) event.preventDefault(); }}
      sx={state.chat && !line ? CHAT_TOOLS : single ? { display: 'flex', alignItems: 'center', gap: 0.5, flex: '0 0 auto' }
        : { display: 'flex', alignItems: 'center', px: 0.5, py: 0.25, borderTop: 1, borderColor: 'divider' }}
    >
      {/* A Claude session: the one-tap switch to its other view, first on the row, in the terminal and in the chat ("One kind, two views" in
          docs/design/claude-chat-page.md). The phone's header has no room for it beside the session name. */}
      {phone && state.viewSwitch && !state.chat ? <ViewControlScreen state={state} ui={ui} phone sx={PHONE_TOOL} /> : null}
      {phone && !state.chat ? keyboard('keyboard', 'terminal', 'Terminal keyboard') : null}
      {phone && !state.chat ? keyboard('draft', 'draft', 'Draft keyboard') : null}
      {/* Upload image or file is a label around the real file input, and the (invisible, not display:none) input covers the whole button, so the finger
          taps the input itself and the picker opens natively. iOS WebKit, a Home Screen web app above all, ignores a script `input.click()` on a hidden
          input here. h5.js checks on the input's click (it can cancel it) and reads the chosen files (`multiple`: up to nine go up in one batch). */}
      <IconButton component="label" id="h5-image" data-action="image" sx={state.chat ? CHAT_HIDDEN : { ...look, position: 'relative', overflow: 'hidden' }} {...named(image)}>
        <Icon name="image" size={size} />
        <input
          type="file" id="h5-image-picker" multiple tabIndex={-1} aria-hidden="true"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, padding: 0, opacity: 0, cursor: 'pointer', fontSize: 0 }}
        />
      </IconButton>
      {phone && !state.chat ? commandsButton : null}
      {/* voice-input.js owns this button's title (hold-to-talk on touch, click to start and stop on a computer) and its `starting` and `listening` classes. */}
      <IconButton id="h5-voice" className="h5-voice" sx={state.chat ? CHAT_VOICE : look} title={t(pointer ? 'Voice input: click to start speaking' : 'Voice input: hold to speak, release to stop')} aria-label={t('Voice input')} aria-pressed="false"><Icon name="voice" size={size} /></IconButton>
      {single && !narrow && !state.chat ? commandsButton : null}
      {(phone || (single && !narrow)) && !state.chat ? docsButton : null}
      {/* Recent sessions: the session switcher (Switcher.jsx); a press while it is open switches to its selected row. Not in touch input mode (the
          owner's decision, 2026-12-24): there the Recent row under them has the recent sessions (RecentStrip.jsx). */}
      {state.chat || phone ? null : <IconButton
        id="h5-cycle" data-action="cycle" sx={look} {...named(recent)} aria-haspopup="dialog" aria-expanded={switcherOpen ? 'true' : 'false'}
        aria-controls={switcherOpen ? 'h5-switcher' : undefined} onClick={() => ui.actions.pressSwitcher()}
      ><Icon name="cycleSessions" size={size} /></IconButton>}
      {phone || state.chat ? null : (
        <IconButton
          id="h5-more" data-action="more" sx={look} {...named(more)} aria-haspopup="menu" aria-expanded={anchor ? 'true' : 'false'} aria-controls={anchor ? 'h5-more-menu' : undefined}
          onClick={event => setAnchor(anchor ? null : event.currentTarget)}
        >
          <Icon name="taskMore" size={20} />
        </IconButton>
      )}
      {phone || state.chat || line ? null : (
        <Button
          id="h5-translate-send" type="button" variant="contained" disabled={state.translating} title={sendName(state) + SEND_KEYS} aria-label={sendName(state)} onClick={submitDraft}
          startIcon={<Icon name="send" size={16} />}
          sx={{ flex: '0 0 auto', height: 40, minWidth: 0, px: 2.5, ml: 0.5, [TOUCH]: { height: 44 } }}
        >{t('Send')}</Button>
      )}
      {phone || state.chat ? null : (
        <Menu
          id="h5-more-menu" anchorEl={line ? null : anchor} open={line ? Boolean(line.at) : Boolean(anchor)} onClose={line ? line.close : close} keepMounted={single}
          anchorReference={line ? 'anchorPosition' : 'anchorEl'} anchorPosition={line && line.at ? line.at : undefined}
          anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'bottom', horizontal: line ? 'left' : 'right' }}
          onContextMenu={line ? event => { event.preventDefault(); event.stopPropagation(); line.close(); } : undefined}
          slotProps={{ paper: { sx: { minWidth: line ? 336 : 260, maxWidth: 'calc(100vw - 16px)' } }, list: { 'aria-label': t(line ? 'Input tools' : 'More tools'), dense: pointer } }}
        >{menuItems}</Menu>
      )}
      {state.chat && line ? <ChatToolsScreen state={state} ui={ui} onMenu={onMenu} line={line} /> : state.chat ? <ChatSend state={state} ui={ui} onMenu={onMenu} /> : null}
    </Box>
  );
}

// The ends of a chat's classic composer (the input row switched off) around the box: plus (ChatComposer.jsx) at the left, then Stop and the round Send (as typed, as
// in a terminal) at the right, after Voice. With nothing typed a running turn shows Stop in Send's place.
function ChatSend({ state, ui, onMenu }) {
  const ready = Boolean(state.draftHeld || (state.chatImages && state.chatImages.length));
  const stop = state.chatRunning;
  return (
    <>
      <ChatToolsScreen state={state} ui={ui} onMenu={onMenu} />
      {stop ? (
        <IconButton type="button" id="h5-chat-stop" {...named(t('Stop'))} onClick={() => ui.actions.chatStop()}
          sx={[{ order: 8 }, ROUND, ready ? markSx('transparent', 'text.primary', { border: 1, borderColor: 'divider' }) : markSx('text.primary', 'background.default')]}>
          <Icon name="stopSquare" size={12} />
        </IconButton>
      ) : null}
      <IconButton id="h5-translate-send" type="button" disabled={state.translating || !ready} title={sendName(state) + SEND_KEYS} aria-label={sendName(state)} onClick={submitDraft}
        sx={[{ order: 9 }, ROUND, markSx('primary.main', 'primary.contrastText'), { '&.Mui-disabled': { bgcolor: theme => theme.chat.raised, color: 'text.disabled', [TOUCH]: { bgcolor: 'transparent', '&::before': { bgcolor: theme => theme.chat.raised } } } }, stop && !ready ? { display: 'none' } : {}]}>
        <Icon name="arrowUp" size={18} />
      </IconButton>
    </>
  );
}
// The chat's bar and its classic composer (`theme.chat`): the column, the field's surface, hairline, radius and shadow.
const CHAT_BAR = theme => ({
  position: 'relative', zIndex: 3, flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%', boxSizing: 'border-box',
  overflow: 'visible', bgcolor: 'background.default', backgroundImage: 'none', boxShadow: 'none', px: 1, [theme.breakpoints.up('sm')]: { px: 2 },
  [TOUCH]: { px: `${theme.chat.gutterTouch}px` },
  '& .h5-add-menu': { maxWidth: 'calc(100% - 16px)' },
});
const CHAT_BOX = theme => ({
  position: 'relative', mb: 0.5, display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', width: '100%', maxWidth: theme.chat.column, boxSizing: 'border-box', px: 0.5,
  bgcolor: theme.chat.code, border: 1, borderColor: theme.chat.line, borderRadius: `${theme.chat.radius.composer}px`, boxShadow: theme.chat.shadow,
  [TOUCH]: { borderRadius: `${theme.chat.radius.composerTouch}px`, maxWidth: theme.chat.column - 2 * theme.chat.gutterTouch }, '&:focus-within': { borderColor: theme.chat.lineFocus },
  // A touch screen with two lines of text or more (`data-multi`, set by h5.js `autosize`): the text takes the box's whole width, and the plus stands at the
  // left and the microphone, Stop and Send at the right of a row under it.
  '&[data-multi]': { '& > #h5-translate': { order: -1, flexBasis: '100%' }, '& #h5-translate textarea': { px: '8px' }, '& #h5-chat-plus': { order: 1, marginRight: 'auto' } },
});
// One line when empty: 44px with the border.
const CHAT_INPUT = {
  width: '100%', alignItems: 'flex-end', p: 0, bgcolor: 'transparent', fontSize: 15, [TOUCH]: { fontSize: 16, my: '-1px', py: '10px' },
  // The space above and below the text belongs to the field, not to the textarea: a box that scrolls then clips at the edge of a line, never through one.
  py: '9px', '& textarea': { px: '6px', py: 0, lineHeight: '24px', minHeight: 24, [TOUCH]: { px: '4px' } },
  '&&& fieldset': { border: 'none' }, // the composer's own border is the only one
};
// The toolbar's buttons stand in the composer's own row, around the box.
const CHAT_TOOLS = { display: 'contents' };
// The image button of a terminal's bar is not shown in a chat (the chat's plus is a label of its input); its file input stays in the page.
const CHAT_HIDDEN = { position: 'absolute', width: '1px', height: '1px', minWidth: 0, minHeight: 0, p: 0, opacity: 0, overflow: 'hidden', pointerEvents: 'none', [TOUCH]: { width: '1px', height: '1px', minWidth: 0, minHeight: 0 } };
// A 36px round mark with a pointer; to touch a 44px target that draws a 32px mark with small corners (`markSx`). The targets are as high as the
// composer, over its hairline by 1px above and below.
const ROUND = { position: 'relative', flex: '0 0 auto', width: 36, height: 36, ml: 0.25, mb: '3px', [TOUCH]: { width: 44, height: 44, my: '-1px', borderRadius: 2 } };
const markSx = (bgcolor, color, more = {}) => ({
  bgcolor, color, ...more, '&:hover': { bgcolor },
  [TOUCH]: {
    ...ROUND[TOUCH], bgcolor: 'transparent', border: 'none', '&:hover': { bgcolor: 'transparent' }, '& > *': { position: 'relative', zIndex: 1 },
    '&::before': { content: '""', position: 'absolute', inset: 6, borderRadius: 2, bgcolor, ...(more.border ? { border: 1, borderColor: 'divider' } : null) },
  },
});
const CHAT_VOICE = { order: 7, flex: '0 0 auto', width: 36, height: 36, mb: '3px', color: 'text.secondary', [TOUCH]: { width: 44, height: 44, my: '-1px' } };

// Where the box's draft came from (`state.draftNote`, h5.js "Drafts that follow their session"; docs/design/continue-and-drafts.md): "Draft from your
// computer · 5 min ago" over a draft taken from another device, or the text button "Use the draft from your computer" when this box kept its own text.
// Touch: the first line of the shown box (hidden with it). A row (a computer): just above the box, over the terminal's last line, like the
// box growing upward.
function DraftNote({ ui, row }) {
  const note = useStore(ui, state => state.draftNote || null);
  if (!note) return null;
  const place = row
    ? { position: 'absolute', left: 0, bottom: '100%', mb: 0.5, px: 1, borderRadius: 1, bgcolor: 'background.paper', maxWidth: '100%' }
    : { pb: 0.5, px: 0.5 };
  return (
    <Box className="h5-draft-note" id="h5-draft-note" sx={{ ...place, display: 'flex', alignItems: 'center', minHeight: 20, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {note.kind === 'offer'
        ? <Button id="h5-draft-use" size="small" color="primary" onMouseDown={event => event.preventDefault()} onClick={() => ui.actions.useDraft && ui.actions.useDraft()} sx={{ minHeight: 0, py: 0, px: 0.5, typography: 'caption', fontWeight: 500, [TOUCH]: { minHeight: 44 } }}>{t(note.text)}</Button>
        : t(note.text)}
    </Box>
  );
}

// `text` on one line, cut with an ellipsis to what the empty box shows (a textarea's placeholder wraps by itself).
function useFitted(text) {
  const [fitted, setFitted] = useState('');
  useLayoutEffect(() => {
    const input = text ? document.getElementById('h5-translate-input') : null;
    if (!input) { setFitted(''); return undefined; }
    const line = text.replace(/\s+/g, ' ').trim();
    const fit = () => {
      const style = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d');
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = input.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) - 2;
      let end = Math.min(line.length, 300);
      while (end > 1 && context.measureText(end < line.length ? `${line.slice(0, end)}…` : line).width > room) end -= 1;
      setFitted(end < line.length ? `${line.slice(0, end)}…` : line);
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(input);
    return () => observer.disconnect();
  }, [text]);
  return fitted;
}
// The first of two placeholders when the empty box has room for it on one line, else the second. Measured when the text or the box's width changes, not
// while the person types.
function useShortIfCut(long, short) {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const input = long ? document.getElementById('h5-translate-input') : null;
    if (!input) return undefined;
    let width = -1;
    const fit = () => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      const style = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d');
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      setCut(width > 0 && context.measureText(long).width > room);
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(input);
    return () => observer.disconnect();
  }, [long]);
  return cut ? short : long;
}
// The draft box. The textarea is the plain DOM one that voice-input.js and h5.js read and write directly (value, height; `autosize()` in h5.js grows it to
// show all its text); Material UI draws around it.
// Touch: the box is hidden by default: it has no height at all (`COLLAPSED`) and sits ABOVE the two rows. The "Draft keyboard" key focuses the textarea;
// while the textarea has focus (`:focus-within`), a button is being pressed (`data-hold`, set by h5.js), voice is recording (`:has(.listening)`) or a
// translation is running (class `translating`), the box is shown (`DRAFT_ON`, a `:has()` rule on `#h5-bottom`) as ONE row: the text field takes the
// free width and its two send actions sit at its right, on the row's bottom line: Send as is (`#h5-translate-send`, a 44px icon button: the text as
// typed) and Send (`#h5-translate-button`, contained primary: translate, then send; icon only on a screen narrower than 360px). These two labelled buttons keep
// their own actions; only the keys changed (Enter as typed, Option/Alt+Enter translates). The field is one line
// when empty and grows with its text up to PHONE_MAX_LINES in h5.js `autosize`, then scrolls inside. Losing the focus hides it again at once (CSS
// only, no timer); the text stays in the textarea. Only the CSS changes, so the textarea is never remounted.
// The box reserves nothing in the page layout there: all of its height is `--h5-bar-extra`, set by h5.js on `#h5-bottom`, pulled back by a negative top
// margin, so it grows upward OVER the terminal and the terminal box never changes size (no fit, no PTY resize); h5.js moves the terminal instead.
// Computer (`single`): the box is always shown in the row and grows upward out of it (`SINGLE_BOX`).
const COLLAPSED = { maxHeight: 0, overflow: 'hidden', m: 0, p: 0, border: 0 };
const SHOWN = { maxHeight: 'none', overflow: 'visible', px: 1, py: 1 };
const DRAFT_ON = {
  '&:has(#h5-translate:focus-within), &:has(#h5-translate[data-hold]), &:has(#h5-translate.translating), &:has(.h5-voice.starting), &:has(.h5-voice.listening)': {
    '& #h5-translate': SHOWN, '& .h5-draft-actions': { display: 'flex' },
  },
};
// The draft box takes anything: no length cap, no character filter, and it stays editable while a translation runs (only the send buttons wait).
// The keyboard settings are the platform defaults (only the Return key says Send: h5.js), so the user's own keyboard, IME, autocorrect and dictation work as usual.
export function TranslateBar({ state, pointer = false, single = false, line = false, ui = null, end = null }) {
  const row = single;
  const boxed = state.chat && !line; // the classic composer of a chat; with the input row the chat's box is the row's
  const chat = state.chat ? state.chatView : null;
  // With a request open: a reply; while a turn runs: what sending does now. The suggested next message has its own line over the box.
  // What the empty box says: the keys on a computer, the arrow's hold on the input row of a touch screen; the classic touch draft box keeps its own words (its
  // primary Send translates). An idle chat names what can be typed besides a message.
  const keys = state.typedSend === 'translated' ? (APPLE ? 'Enter translates, Option+Enter as typed' : 'Enter translates, Alt+Enter as typed')
    : state.typedSend === 'box' ? (APPLE ? 'Enter: into the box, Option+Enter as typed' : 'Enter: into the box, Alt+Enter as typed')
      : (APPLE ? 'Enter sends, Option+Enter translates' : 'Enter sends, Alt+Enter translates');
  const plain = t(pointer ? keys : line ? 'Hold Send: new line' : 'Chinese → English, then send');
  const words = !state.chat ? plain
    : chat.request ? t(line && !pointer ? 'Reply to Claude' : 'You can also reply to Claude directly…')
      : chat.running ? t(pointer ? 'Enter to queue' : 'Add to the queue')
        : t('Message Claude \u00b7 ! shell \u00b7 / commands');
  // In a chat's one-line box every placeholder is cut to what it shows.
  const own = state.chat && words !== plain;
  const fitted = useFitted(own ? words : '');
  const draftWords = useShortIfCut(own ? '' : words, t(pointer ? (state.typedSend === 'typed' ? 'Enter sends' : 'Enter translates') : 'Chinese → English'));
  const placeholder = own ? fitted || words : draftWords;
  const input = (
    <OutlinedInput
      id="h5-translate-input" className={`h5-translate-input${state.translating ? ' translating' : ''}`} fullWidth size="small" inputComponent="textarea"
      placeholder={placeholder}
      inputProps={{ rows: 1, enterKeyHint: 'send', 'aria-label': t(state.chat ? 'Message to Claude' : 'Text for the terminal, sent as typed or translated to English first'), style: { resize: 'none' } }}
      sx={boxed ? CHAT_INPUT : single ? SINGLE_INPUT : PHONE_INPUT}
    />
  );
  return (
    <Box
      component="form" className={`h5-translate${state.translating ? ' translating' : ''}`} id="h5-translate" autoComplete="off"
      onMouseDown={event => { if (event.target.closest('button')) event.preventDefault(); }}
      sx={boxed ? { position: 'relative', flex: '1 1 0', minWidth: 0 } : single ? SINGLE_BOX : { position: 'relative', ...COLLAPSED }}
    >
      {ui ? <DraftNote ui={ui} row={row} /> : null}
      <DraftRow state={state} input={input} row={row || state.chat} />
      {end}
    </Box>
  );
}
// The touch draft box's one row: the text field on the left, taking the free width, and the two send actions at its right, on its bottom line, so a
// field of several lines grows upward and the buttons do not move: a secondary "Send as is" (a 44px icon button; the form's submit, as Enter from a hardware
// keyboard) and the primary "Send" (translate, then send; Option/Alt+Enter). The actions are hidden with the box (`display: none` until `DRAFT_ON`,
// so they are never tabbed to while hidden).
// A row of its own (`row`: a computer) has its send actions elsewhere; the wrapper is still there (`display: contents`), so a change of the
// input mode never remounts the textarea that h5.js and voice-input.js hold.
function DraftRow({ state, input, row }) {
  return (
    <Box className="h5-draft-row" sx={row ? { display: 'contents' } : { display: 'flex', alignItems: 'flex-end', gap: 1 }}>
      {input}
      {row ? null : <Box className="h5-draft-actions" sx={{ display: 'none', flex: '0 0 auto', alignItems: 'center', gap: 1 }}>
        <IconButton type="submit" id="h5-translate-send" className="h5-translate-send" disabled={state.translating} {...named(state.typedSend === 'typed' ? t('Send as is') : sendName(state))} sx={{ width: 44, height: 44 }}>
          <Icon name="keyEnter" size={22} />
        </IconButton>
        <Button
          id="h5-translate-button" type="button" variant="contained" disabled={state.translating} title={t(state.typedSend === 'typed' ? 'Translate to English and send' : 'Send as typed') + TRANSLATE_KEYS} aria-label={otherName(state)}
          startIcon={<Icon name="send" size={18} />} sx={PHONE_SEND}
        ><span className="h5-send-label">{t(state.typedSend === 'typed' ? 'Send' : 'As typed')}</span></Button>
      </Box>}
    </Box>
  );
}
// The primary Send of the touch row: 44px high, icon and label; on a screen narrower than 360px the icon alone in a 44px square.
const PHONE_SEND = {
  height: 44, minWidth: 0, px: 2,
  '@media (max-width: 359.98px)': { width: 44, px: 0, '& .MuiButton-startIcon': { m: 0 }, '& .h5-send-label': { display: 'none' } },
};
// The touch draft box's text field: a filled surface with 8px corners and the primary outline while it has the focus; 16px text (iOS zooms smaller)
// on 24px lines, so one line is a 44px target, as tall as the buttons beside it.
const PHONE_INPUT = {
  flex: '1 1 auto', minWidth: 0, width: 'auto', alignItems: 'flex-end', p: 0, typography: 'body1', bgcolor: 'action.hover', borderRadius: 2,
  '& textarea': { px: 1.5, py: '10px', lineHeight: '24px' },
  '&:not(.Mui-focused) fieldset': { borderColor: 'transparent' },
};
// The draft box of the computer row: 40px high with 8px corners (the theme's), body2 text, a 2px primary ring while it has the focus. It grows upward from the
// row's bottom line with its text (h5.js `autosize`), over the terminal. Its surface is opaque (the hover overlay over the paper colour), so a draft of several
// lines that grows over the terminal and the row's divider hides what is under it.
const SINGLE_BOX = {
  position: 'relative', flex: '1 1 auto', minWidth: 0, alignSelf: 'flex-end', display: 'flex', flexDirection: 'column', borderRadius: 2, [TOUCH]: { borderRadius: 2 },
  '&:focus-within': { boxShadow: theme => `0 0 0 2px ${theme.palette.primary.main}` },
  bgcolor: 'background.paper', backgroundImage: theme => { const tint = alpha(theme.palette.text.primary, 0.05 + theme.palette.action.hoverOpacity); return `linear-gradient(${tint}, ${tint})`; },
};
const SINGLE_INPUT = {
  alignItems: 'flex-end', p: 0, typography: 'body2', bgcolor: 'transparent', borderRadius: 'inherit', minHeight: 40, [TOUCH]: { minHeight: 44 },
  '& textarea': { px: 2, py: '10px', height: '20px', lineHeight: '20px', [TOUCH]: { py: '12px' } },
  '& fieldset': { borderColor: 'transparent' }, '&:hover fieldset, &.Mui-focused fieldset': { borderColor: 'transparent' },
};

// The key row (`KeyBar`): the keys the person presses (Esc, the four arrows, Enter, Backspace: `KEYS`) in one row that scrolls sideways when the phone is too
// narrow, and at its end the button "More keys" (`#h5-keys-more`, pinned: it never scrolls away) that opens a second row (`MORE_KEYS`: Tab, the latched
// Ctrl / Alt / Shift, Ctrl+C, Home, End, Page up / down, Insert, Delete) right under it ("Key row" in docs/design/page-terminal-and-bottom-bar.md). The use data of 16 days
// showed that those keys are never pressed, so they are one tap away instead of a long scroll. The keys, their look and their press rules (the tick, the repeat of a
// held arrow or Backspace) are key-pad.jsx, shared with the floating window "Keys and tools" (FloatKeys.jsx).

// A row that scrolls sideways fades out at its right edge only while there is more to the right: `data-more` is set on the row while it is
// not scrolled to its end (and not when everything fits), so the last key of a row is never dimmed once the row is at its end.
const FADE = 'linear-gradient(to right, #000 calc(100% - 28px), transparent)';
export const EDGE_FADE = { '&[data-more]': { WebkitMaskImage: FADE, maskImage: FADE } };
function useEdgeFade() {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const update = () => { node.toggleAttribute('data-more', node.scrollLeft + node.clientWidth < node.scrollWidth - 1); };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (observer) { observer.observe(node); for (const child of node.children) observer.observe(child); }
    return () => { node.removeEventListener('scroll', update); if (observer) observer.disconnect(); };
  }, []);
  return ref;
}

// Where not every key fits (320px), the row ends before "More keys" with a short fade and a 1px line (`.h5-keys-edge`): the rest is a sideways scroll away.
// The fade is narrow so the last whole key is not dimmed.
const KEYS_FADE = { '&[data-more]': { WebkitMaskImage: 'linear-gradient(to right, #000 calc(100% - 12px), transparent)', maskImage: 'linear-gradient(to right, #000 calc(100% - 12px), transparent)' } };
const KEYS_EDGE = <Box className="h5-keys-edge" aria-hidden="true" sx={{ flex: '0 0 1px', alignSelf: 'center', height: 28, bgcolor: 'divider', visibility: 'hidden', '.h5-keys-row[data-more] + &': { visibility: 'visible' } }} />;

// Row 1: the function keys. A tap keeps the focus where it is (mouse down is stopped), so it neither opens nor closes the on-screen keyboard. They stay visible while the on-screen keyboard is open.
// The row is 44px: 44px targets side by side with the 36px keys drawn in them, 4px apart, so the seven keys and "More keys" fit a 360px phone.
// The microphone of a voice input button is live (voice-input.js, a bubbling event): a tick on a phone, as strong as this device's key vibration (nothing on a
// computer or when it is off).
if (typeof document !== 'undefined') document.addEventListener('voice-live', () => keyTick());
// One scrolling row of keys (`items`), with its own fade at the right edge. `id` names the row for the tests and the screen reader.
function KeyRow({ items, state, ui, id, label }) {
  const fade = useEdgeFade();
  return (
    <Box ref={fade} className="h5-keys-row" id={id} role="group" aria-label={label}
      sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', pl: 0.25, py: 0, overflowX: 'auto', overscrollBehaviorX: 'contain', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' }, ...KEYS_FADE }}>
      <KeyButtons items={items} state={state} ui={ui} />
    </Box>
  );
}

// `#h5-keys`: the main row (`#h5-keys-main`, the keys that are pressed, then "More keys") and, while "More keys" is open, the second row under it
// (`#h5-keys-extra`). The open state is this bar's own (it closes with the page; nothing to store). A latched Ctrl / Alt / Shift stays latched while the second
// row is closed, and the button shows it (`data-latched`, the primary colour) so a forgotten modifier is seen.
export function KeyBar({ state, ui }) {
  const [more, setMore] = useState(false);
  const press = useKeyPress(ui);
  const latched = !more && Object.values(state.mods || {}).some(Boolean);
  const moreLabel = t('More keys');
  return (
    <Box
      className="h5-keys" id="h5-keys" role="toolbar" aria-label={t('Terminal keys')}
      {...press}
      sx={{ display: 'flex', flexDirection: 'column' }}
    >
      <Box id="h5-keys-main" sx={{ display: 'flex', alignItems: 'center', pr: 0.25 }}>
        <KeyRow items={KEYS} state={state} ui={ui} id="h5-keys-scroll" label={t('Terminal keys')} />
        {KEYS_EDGE}
        <ToggleButton id="h5-keys-more" size="small" value="more" selected={more} aria-pressed={more} aria-expanded={more} aria-controls="h5-keys-extra" aria-label={moreLabel} title={moreLabel}
          data-latched={latched ? 'true' : undefined} onClick={() => setMore(value => !value)} sx={{ ...KEY, ...(latched ? { color: 'primary.main' } : null) }}>
          <Icon name="taskMore" size={22} />
        </ToggleButton>
      </Box>
      {more ? <Box id="h5-keys-extra" sx={{ display: 'flex', pr: 0.25 }}><KeyRow items={MORE_KEYS} state={state} ui={ui} id="h5-keys-extra-scroll" label={moreLabel} /></Box> : null}
    </Box>
  );
}

// The hardware keyboard shortcuts of the draft box (keydown on #h5-translate-input in h5.js), shown after the tooltips: Apple systems (iPadOS reports MacIntel) use Cmd / Option.
const APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
// The names of the two sends, which follow "When you press Send" ("Send rules").
const sendName = state => t(state.typedSend === 'translated' ? 'Translate and send' : state.typedSend === 'box' && state.draftChinese ? 'Translate into the box' : 'Send');
const otherName = state => t(state.typedSend === 'typed' ? 'Translate and send' : 'Send as typed');
const SEND_KEYS = APPLE ? ' (↩)' : ' (Enter)';
const TRANSLATE_KEYS = APPLE ? ' (⌥↩)' : ' (Alt+Enter)';
// The plain send buttons outside the draft box: the form's submit, so the text goes as typed.
const submitDraft = () => document.getElementById('h5-translate')?.requestSubmit();
