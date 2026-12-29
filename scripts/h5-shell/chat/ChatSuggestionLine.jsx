// The suggested next message: one line over the input box, in the room the conversation keeps at its end ("The composer" in
// docs/design/claude-chat-composer.md; the owner's approved prototype pr-wmax5f5lnm). Close at the left, the text in the middle (a tap sends it),
// edit at the right (puts it into the box; the owner's decision, 2026-12-29). None of the buttons takes the focus from the box on a tap, so a phone's
// keyboard stays as it is.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { named, t } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { arrive } from '../motion.mjs';
import { TOUCH } from '../theme.mjs';

const recordingNow = () => typeof document !== 'undefined' && Boolean(document.querySelector('#h5-voice.starting, #h5-voice.listening'));
// Whether voice input is at work (voice-input.js says it by an event on its button).
function useRecording() {
  const [on, setOn] = useState(recordingNow);
  useEffect(() => {
    const said = event => setOn(Boolean(event.detail) && event.detail.state !== 'idle');
    document.addEventListener('voice-state', said);
    return () => document.removeEventListener('voice-state', said);
  }, []);
  return on;
}
// `text`: what to show now, '' while it is hidden; `offered`: the suggestion as the session holds it.
export function ChatSuggestionLine({ ui, controller, text, offered, touch, canDismiss }) {
  const recording = useRecording();
  // Sent or closed here: gone before the server says so.
  const [spent, setSpent] = useState('');
  useEffect(() => { if (spent && offered !== spent) setSpent(''); }, [offered, spent]);
  const shown = !recording && text !== spent ? text : '';
  const node = useRef(null);
  useLayoutEffect(() => { if (shown && node.current) arrive(node.current); }, [Boolean(shown)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown) return null;
  const take = () => {
    ui.actions.insertIntoDraft(shown);
    const input = document.getElementById('h5-translate-input');
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  };
  // `spent` hides the line at once, so a second tap finds nothing to send.
  const run = async action => {
    setSpent(shown);
    if (!await action()) setSpent('');
  };
  const button = theme => ({ flex: `0 0 ${theme.chat.suggestion.button}px`, height: '100%', [TOUCH]: { flexBasis: theme.chat.suggestion.buttonTouch, height: theme.chat.suggestion.tap }, '&:hover': { bgcolor: 'action.hover' } });
  return (
    <Box sx={theme => ({ position: 'absolute', left: theme.chat.box.side, right: theme.chat.box.side, bottom: theme.chat.suggestion.bottom, zIndex: 1, pointerEvents: 'none', [TOUCH]: { left: theme.chat.box.sideTouch, right: theme.chat.box.sideTouch, bottom: theme.chat.suggestion.bottomTouch } })}>
      <Box ref={node} className="h5-chat-next" role="group" aria-label={t('Suggested next message')} onMouseDown={event => event.preventDefault()}
        sx={theme => ({
          display: 'flex', alignItems: 'center', boxSizing: 'border-box', maxWidth: theme.chat.column, mx: 'auto', height: theme.chat.suggestion.height,
          bgcolor: theme.chat.code, border: 1, borderColor: theme.chat.line, borderRadius: `${theme.chat.suggestion.radius}px`, fontSize: theme.chat.suggestion.text, pointerEvents: 'auto',
          [TOUCH]: { height: theme.chat.suggestion.heightTouch, borderRadius: `${theme.chat.suggestion.radiusTouch}px`, fontSize: theme.chat.suggestion.textTouch },
        })}>
        {canDismiss ? (
          <ButtonBase className="h5-chat-next-dismiss" {...named(t('Dismiss suggestion'))} onClick={() => { void run(() => controller.dismissSuggestion(shown)); }} sx={[button, { color: 'text.disabled' }]}>
            <Icon name="close" size={14} />
          </ButtonBase>
        ) : null}
        <ButtonBase className="h5-chat-next-text" {...named(t('Send suggestion'))} aria-describedby="h5-chat-next-words" onClick={() => { void run(() => ui.actions.chatSendSuggestion(shown)); }}
          sx={theme => ({ flex: '1 1 auto', minWidth: 0, height: '100%', justifyContent: 'flex-start', px: canDismiss ? 0.75 : 1.5, font: 'inherit', color: 'text.secondary', [TOUCH]: { height: theme.chat.suggestion.tap }, '&:hover': { bgcolor: 'action.hover' } })}>
          <Box component="span" id="h5-chat-next-words" translate="no" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{shown}</Box>
        </ButtonBase>
        {touch ? null : <Box component="span" className="h5-chat-next-key" sx={theme => ({ flex: '0 0 auto', px: 1, whiteSpace: 'nowrap', color: 'text.disabled', fontSize: theme.chat.suggestion.key })}>{t('Tab to edit')}</Box>}
        <ButtonBase className="h5-chat-next-edit" {...named(t('Edit suggestion'))} onClick={take}
          sx={theme => ({ flex: `0 0 ${theme.chat.suggestion.edit}px`, height: '100%', color: 'primary.main', [TOUCH]: { flexBasis: theme.chat.suggestion.editTouch, height: theme.chat.suggestion.tap }, '&:hover': { bgcolor: 'action.hover' } })}>
          <Box component="span" sx={theme => ({ display: 'grid', placeItems: 'center', width: theme.chat.suggestion.disc, height: theme.chat.suggestion.disc, border: 1, borderColor: 'primary.main', borderRadius: '50%', [TOUCH]: { width: theme.chat.suggestion.discTouch, height: theme.chat.suggestion.discTouch } })}>
            <Icon name="edit" size={14} />
          </Box>
        </ButtonBase>
      </Box>
    </Box>
  );
}
