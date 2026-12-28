// The thread of a task on the desk of T-Attention and its speak box ("The task pane" in docs/design/attention-desk.md): the person's lines in blocks, the
// assignee's in plain text, runs of turns folded into one line, the latest reply, and the input that says one more line in the task. The lines are
// `deskThread` (attention-desk-model.mjs); the requests are attention-desk-feed.mjs. The speak box has the look of the chat's input box
// (`theme.chat.box`) and the page's own voice input (public/js/voice-input.js).
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import { alpha, useTheme } from '@mui/material/styles';
import { named, t, tfill, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { clockWords } from './ago.mjs';
import { eventSentence } from './attention-model.mjs';
import { REPLY_LINES } from './attention-desk-model.mjs';
import { approvalWords } from './attention-steward-model.mjs';

const timeText = value => clockWords(Date.parse(value || ''));
const hourText = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`; };
const PLAIN = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const DIM_BUTTON = { display: 'flex', alignItems: 'center', gap: 0.5, justifyContent: 'flex-start', typography: 'caption', color: 'text.secondary', borderRadius: 1, minHeight: 24, px: 0.5, mx: -0.5, [TOUCH]: { minHeight: 44 } };

function Mine({ line, pending = false }) {
  return (
    <Box className="h5-desk-line" data-line="me" data-pending={pending ? 'true' : undefined} sx={{ px: 1.5, py: 1, borderRadius: 1, bgcolor: theme => alpha(theme.palette.common.white, 0.08) }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, typography: 'caption', color: 'text.disabled', minHeight: 16 }}>
        {line.toSteward ? <Box component="span" className="h5-desk-to-steward" sx={{ px: 0.75, borderRadius: 1, border: 1, borderColor: 'divider', color: 'text.secondary' }}>{t('To the steward')}</Box> : null}
        {line.sentBack ? <Box component="span" className="h5-desk-sent-back" sx={{ color: 'warning.light' }}>{t('Sent back')}</Box> : null}
        <span>{pending ? t('Sending\u2026') : timeText(line.at)}</span>
        {line.tag ? <Box component="span" translate="no" sx={{ px: 0.75, borderRadius: 1, bgcolor: 'action.selected', color: 'text.secondary' }}>{line.tag}</Box> : null}
        {line.via === 'voice' ? <Box component="span" role="img" {...named(t('Spoken'))} sx={{ display: 'inline-flex' }}><Icon name="voice" size={12} /></Box> : null}
      </Box>
      <Box translate="no" sx={PLAIN}>{line.text}</Box>
    </Box>
  );
}

// "▸ N turns · until HH:MM"; unfolded, the sentences of the events.
function Turns({ line }) {
  const [open, setOpen] = useState(false);
  const count = Math.max(1, line.count);
  return (
    <Box className="h5-desk-line" data-line="turns">
      <ButtonBase className="h5-desk-turns" aria-expanded={open} onClick={() => setOpen(value => !value)} sx={DIM_BUTTON}>
        <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={12} /></Box>
        {tfill(count === 1 ? '{1} turn · until {2}' : '{1} turns · until {2}', count, hourText(line.until))}
      </ButtonBase>
      {open ? (
        <Box component="ul" sx={{ m: 0, pl: 2.5, listStyle: 'none', typography: 'caption', color: 'text.secondary' }}>
          {line.sentences.map((sentence, index) => (
            <li key={index}>{`${hourText(sentence.at)} ${t(sentence.key)}`}{sentence.text ? <span translate="no">{`: ${sentence.text}`}</span> : null}</li>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

function Latest({ text }) {
  const [all, setAll] = useState(false);
  const long = text.split('\n').length > REPLY_LINES || text.length > REPLY_LINES * 90;
  return (
    <Box className="h5-desk-line" data-line="latest">
      <Box sx={{ typography: 'caption', fontWeight: 500, color: 'text.secondary' }}>{t('Latest reply')}</Box>
      <Box translate="no" sx={{ ...PLAIN, ...(all ? null : { display: '-webkit-box', WebkitLineClamp: REPLY_LINES, WebkitBoxOrient: 'vertical', overflow: 'hidden' }) }}>{text}</Box>
      {long && !all ? <Button className="h5-desk-show-all" size="small" onClick={() => setAll(true)} sx={{ ml: -0.5 }}>{t('Show all')}</Button> : null}
    </Box>
  );
}

// One decision of the steward on a permission request: its glyph and one line.
function Approval({ line }) {
  const { words, detail, raw } = approvalWords(line);
  return (
    <Box className="h5-desk-line" data-line="approval" data-decision={line.decision} sx={{ display: 'flex', gap: 0.75, typography: 'caption', color: 'text.secondary', minWidth: 0 }}>
      <Box component="span" sx={{ flex: '0 0 auto', display: 'inline-flex', mt: '2px' }}><Icon name="robot" size={14} /></Box>
      <Box component="span" title={detail ? `${detail}` : undefined} sx={{ minWidth: 0, overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
        {t(words)}
        {detail ? <>{' '}{raw ? <span translate="no">{detail}</span> : <span>{t(detail)}</span>}</> : null}
      </Box>
    </Box>
  );
}

export function DeskThread({ lines, pending }) {
  if (!lines.length && !pending.length) return null;
  return (
    <Box className="h5-desk-thread" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 2 }}>
      {lines.map((line, index) => {
        const key = `${line.type}-${line.id ?? index}`;
        if (line.type === 'me') return <Mine key={key} line={line} />;
        if (line.type === 'approval') return <Approval key={key} line={line} />;
        if (line.type === 'steward') {
          return (
            <Box key={key} className="h5-desk-line" data-line="steward">
              <Box sx={{ typography: 'caption', fontWeight: 500, color: 'text.secondary' }}>{t('Steward')}</Box>
              <Box translate="no" sx={PLAIN}>{line.text}</Box>
            </Box>
          );
        }
        if (line.type === 'turns') return <Turns key={key} line={line} />;
        if (line.type === 'latest') return <Latest key={key} text={line.text} />;
        if (line.type === 'earlier') return <Box key={key} className="h5-desk-line" data-line="earlier" sx={{ typography: 'caption', color: 'text.disabled' }}>{t('Earlier history is in Edit details')}</Box>;
        return <Box key={key} className="h5-desk-line" data-line="theirs" data-kind={line.kind} translate="no" sx={PLAIN}>{line.text}</Box>;
      })}
      {pending.map(line => <Mine key={line.id} line={line} pending={!line.sent} />)}
    </Box>
  );
}

// The microphone of the speak box: the page's own voice input, attached to this box. It writes into the field itself; `onSpoken` says the line was spoken.
// `hold`: the pointer handlers of "hold to speak" (hold-to-speak.jsx), which then has the pointer's presses; a press during a dictation stays the
// voice input's own.
function Mic({ field, onSpoken, size, hold = null }) {
  const button = useRef(null);
  useEffect(() => {
    const voice = window.VoiceInput;
    const node = button.current;
    if (!voice || !node || !field.current) return undefined;
    const control = voice.attach({ textarea: field.current, button: node, refocus: false, onNotConfigured: () => {} });
    const live = () => onSpoken();
    node.addEventListener('voice-live', live);
    const press = event => {
      const taken = Boolean(node.dataset.hold) && control.state === 'idle';
      node.dataset.handed = taken ? '1' : '';
      if (taken) event.preventDefault();
    };
    node.addEventListener('voice-press', press);
    return () => { node.removeEventListener('voice-live', live); node.removeEventListener('voice-press', press); if (control) control.cancel(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <IconButton
      ref={button} className="h5-desk-mic" {...named(t('Voice input'))} data-hold={hold ? '1' : undefined}
      {...(hold ? { ...hold, onPointerDown: event => { if (event.currentTarget.dataset.handed === '1') hold.onPointerDown(event); } } : null)}
      sx={{ flex: '0 0 auto', width: size, height: size, color: 'text.secondary', '&.listening': { color: 'error.light' }, ...(hold ? { touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } : null) }}
    >
      <Icon name="voice" size={20} />
    </IconButton>
  );
}

// The speak box. `draftKey` keeps what was typed per task, `mode` is null or { kind: 'send_back' | 'problem', step, stepText }, `onSend(text, spoken)`
// answers true when the server took the line.
// The steward's pane uses the same box (AttentionSteward.jsx): `inputId`, `maxLength`, `before` (a control left of Send) and `chip` (over the box) are its.
export function SpeakBox({ feed, draftKey, placeholder, hint, mode, onClearMode, onSend, touch, inputRef, inputId = 'h5-desk-say-input', maxLength = 4000, before = null, chip = null, micHold = null }) {
  const theme = useTheme();
  const desk = theme.desk;
  const [text, setText] = useState(() => feed.drafts.get(draftKey) || '');
  const own = useRef(null);
  const field = inputRef || own;
  const spoken = useRef(false);
  const sending = useRef(false);
  const write = value => { setText(value); if (value) feed.drafts.set(draftKey, value); else feed.drafts.delete(draftKey); };
  // The voice input writes into the field itself and says `input`; the state follows.
  useEffect(() => {
    const node = field.current;
    if (!node) return undefined;
    const sync = () => write(node.value);
    node.addEventListener('input', sync);
    return () => node.removeEventListener('input', sync);
  }, [field]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    const value = text.trim();
    if (!value || sending.current) return;
    sending.current = true;
    const via = spoken.current ? 'voice' : 'text';
    write('');
    const ok = await onSend(value, via);
    sending.current = false;
    if (ok) spoken.current = false;
    else if (!(field.current && field.current.value)) write(value); // a refused line stays
  };
  const size = touch ? desk.speakTouch - 4 : 32;
  return (
    <Box className="h5-desk-speak" sx={{ flex: '0 0 auto', pt: 1, pb: touch ? 1 : 0.5 }}>
      {mode ? (
        <Box sx={{ mb: 0.5 }}>
          <Chip
            className="h5-desk-mode" size="small" color="warning" variant="outlined" onDelete={onClearMode}
            label={mode.kind === 'problem' ? tfill('Problem with step {1}', mode.step + 1) : t('Send back')}
          />
        </Box>
      ) : null}
      {chip}
      <Box
        sx={theme2 => ({
          display: 'flex', alignItems: 'flex-end', gap: 0.5, minHeight: desk.speak, px: 0.75, py: 0.25, boxSizing: 'border-box', borderRadius: `${desk.speakRadius}px`, bgcolor: theme2.chat.card, border: '1px solid transparent',
          '&:focus-within': { borderColor: theme2.chat.lineFocus }, [TOUCH]: { minHeight: desk.speakTouch, borderRadius: `${desk.speakRadiusTouch}px` },
        })}
      >
        <InputBase
          id={inputId} multiline maxRows={8} fullWidth value={text} inputRef={field} placeholder={placeholder}
          onChange={event => write(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.stopPropagation(); event.target.blur(); return; }
            if (!touch && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); }
          }}
          inputProps={{ 'aria-label': placeholder, maxLength, enterKeyHint: touch ? 'enter' : 'send' }}
          sx={{ flex: '1 1 auto', minWidth: 0, alignSelf: 'center', px: 0.75, py: 0.75, fontSize: touch ? 14 : 13, lineHeight: 1.5 }}
        />
        {window.VoiceInput && window.VoiceInput.enabled !== false ? <Mic field={field} size={size} hold={micHold} onSpoken={() => { spoken.current = true; }} /> : null}
        {before}
        <IconButton
          className="h5-desk-send" {...named(t('Send'))} disabled={!text.trim()} onClick={() => void submit()}
          sx={{ flex: '0 0 auto', width: size, height: size, ...(text.trim() ? { bgcolor: 'primary.main', color: 'primary.contrastText', '&:hover': { bgcolor: 'primary.light' } } : null) }}
        >
          <Icon name="arrowUp" size={18} />
        </IconButton>
      </Box>
      {hint ? <Box className="h5-desk-under" sx={{ mt: 0.5, typography: 'caption', color: 'text.disabled', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{keep(hint)}</Box> : null}
    </Box>
  );
}
