// The discussion about one sentence ("English learning mode" in docs/design/claude-chat-page.md): a phone's bottom sheet, on a computer a panel
// at the right in the frame of the chat's side panel. An English coach answers (the model set up for translation and Learn); nothing is sent to
// Claude. The numbers are `theme.chat.learn`.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Portal from '@mui/material/Portal';
import { useTheme } from '@mui/material/styles';
import { named, t } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { BottomSheet } from '../BottomSheet.jsx';
import { TOUCH } from '../theme.mjs';
import { boldParts, textLang } from '../learn-model.mjs';
import { useBackSurface } from '../use-back-surface.mjs';
import { useOver, useSidePanelEscape } from './ChatPanel.jsx';
import { Better } from './CheckBlock.jsx';
import { QUESTION_MAX, markedWord } from './learn-mode-model.mjs';
import { discussion, threadKey, threads } from './learn-mode-store.mjs';

const MINE_CHIPS = ['Why this change', 'Explain its grammar', 'Other ways to say it', 'Two more examples'];
const TRANSLATION_CHIPS = ['Explain its grammar', 'Other ways to say it', 'Two more examples']; // nothing was changed
const REPLY_CHIPS = ['Explain this word', 'Break down the sentence', 'Explain its grammar', 'Two more examples'];
const WRAP = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };

// The sentence the discussion is about.
function About({ target }) {
  const theme = useTheme();
  const label = { display: 'block', fontSize: theme.chat.learn.coach, lineHeight: '16px', color: 'text.disabled' };
  let parts = null;
  if (target.about === 'mine') {
    parts = (
      <>
        <Box>
          <Box component="small" sx={label}>{t('You wrote')}</Box>
          <Box translate="no" sx={{ color: 'text.secondary', ...WRAP }}>{target.text}</Box>
        </Box>
        {target.translation ? (
          <Box sx={{ mt: 0.75 }}>
            <Box component="small" sx={label}>{t('In English')}</Box>
            <Box translate="no" sx={WRAP}>{target.better}</Box>
          </Box>
        ) : null}
        {!target.translation && !target.ok && target.better ? (
          <Box sx={{ mt: 0.75 }}>
            <Box component="small" sx={label}>{t('More natural')}</Box>
            <Better written={target.text} better={target.better} />
          </Box>
        ) : null}
        {target.ok && target.also ? (
          <Box sx={{ mt: 0.75 }}>
            <Box component="small" sx={label}>{t('You could also say:')}</Box>
            <Box translate="no" sx={WRAP}>{target.also}</Box>
          </Box>
        ) : null}
      </>
    );
  } else {
    const [before, word, after] = markedWord(target.sentence, target.word, target.nth);
    parts = (
      <Box>
        <Box component="small" sx={label}>{t('In the reply')}</Box>
        <Box translate="no" sx={WRAP}>{before}{word ? <Box component="mark" sx={{ bgcolor: theme.chat.help.current, color: 'inherit', borderRadius: `${theme.chat.help.tintRadius}px` }}>{word}</Box> : null}{after}</Box>
      </Box>
    );
  }
  return <Box className="h5-chat-ask-about" sx={{ borderLeft: `${theme.chat.learn.rule}px solid`, borderColor: 'primary.main', pl: `${theme.chat.learn.inset}px`, mb: 0.5 }}>{parts}</Box>;
}

function Question({ text }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 1.5, mb: 0.75 }}>
      <Box className="h5-chat-ask-question" translate="no" lang={textLang(text)} sx={theme => ({ maxWidth: '85%', px: 1.25, py: 0.5, borderRadius: `${theme.chat.learn.question.radius}px`, bgcolor: theme.chat.bubble, ...WRAP })}>{text}</Box>
    </Box>
  );
}
function Answer({ text }) {
  return (
    <Box className="h5-chat-ask-answer" translate="no" lang={textLang(text)} sx={WRAP}>
      {boldParts(text).map((part, index) => {
        // eslint-disable-next-line react/no-array-index-key
        if (part.bold) return <Box key={index} component="strong" sx={{ fontWeight: 700 }}>{part.text}</Box>;
        // eslint-disable-next-line react/no-array-index-key
        return part.italic ? <em key={index}>{part.text}</em> : <span key={index}>{part.text}</span>;
      })}
      {text ? null : <Box component="span" sx={{ color: 'text.disabled' }}>{'\u2026'}</Box>}
    </Box>
  );
}

const NOTE = { display: 'flex', alignItems: 'center', gap: 1, mt: 1.5, minHeight: 32 };

function Body({ ui, target, scroll, focus, side }) {
  const theme = useTheme();
  const set = theme.chat.learn;
  const key = threadKey(target);
  const thread = useSyncExternalStore(threads.subscribe, () => threads.get(key));
  const [draft, setDraft] = useState('');
  const input = useRef(null);
  useEffect(() => { void threads.load(target); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- once per opening
  useEffect(() => { if (focus && input.current) input.current.focus({ preventScroll: true }); }, [key, focus]);
  const count = thread.messages.length;
  useLayoutEffect(() => {
    const node = scroll.current;
    if (node && (count || thread.pending || thread.failed)) node.scrollTop = node.scrollHeight;
  }, [count, thread.pending, thread.failed, scroll]);
  const busy = Boolean(thread.pending);
  const send = question => { if (!busy) void threads.ask(target, question); };
  const submit = () => {
    const text = draft.trim().slice(0, QUESTION_MAX);
    if (!text || busy) return;
    setDraft('');
    send(text);
  };
  return (
    <>
      <Box sx={{ flex: '0 0 auto', px: 2, pb: 0.75, fontSize: set.coach, lineHeight: '16px', color: 'text.disabled', borderBottom: 1, borderColor: 'divider' }}>{t('Answered by the English coach, not sent to Claude')}</Box>
      <Box ref={scroll} className="h5-chat-ask-thread" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', px: 2, py: 1.25 }}>
        <About target={target} />
        {thread.messages.map(message => (message.role === 'user' ? <Question key={message.uid} text={message.text} /> : <Answer key={message.uid} text={message.text} />))}
        {thread.pending ? <><Question text={thread.pending.question} /><Answer text={thread.pending.text} /></> : null}
        {thread.failed ? (
          <>
            <Question text={thread.failed.question} />
            <Box className="h5-chat-ask-failed" role="alert" sx={{ ...NOTE, mt: 0, color: 'error.light' }}>
              <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>{t(thread.failed.message)}</Box>
              <Button size="small" className="h5-chat-ask-retry" onClick={() => send(thread.failed.question)} sx={{ minWidth: 0, [TOUCH]: { minHeight: 44, minWidth: 44 } }}>{t('Retry')}</Button>
            </Box>
          </>
        ) : null}
        {thread.status === 'error' ? (
          <Box className="h5-chat-ask-failed" role="alert" sx={{ ...NOTE, color: 'error.light' }}>
            <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>{thread.error ? t(thread.error) : t('Operation failed')}</Box>
            <Button size="small" className="h5-chat-ask-retry" onClick={() => void threads.load(target)} sx={{ minWidth: 0, [TOUCH]: { minHeight: 44, minWidth: 44 } }}>{t('Retry')}</Button>
          </Box>
        ) : null}
        {!thread.translator ? (
          <Box className="h5-chat-ask-setup" role="status" sx={{ ...NOTE, color: 'text.secondary' }}>
            <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Translation service not configured yet')}</Box>
            <Button size="small" className="h5-chat-ask-settings" onClick={() => { discussion.close(); ui.actions.openSettings('translation'); }} sx={{ minWidth: 0, [TOUCH]: { minHeight: 44, minWidth: 44 } }}>{t('Open settings')}</Button>
          </Box>
        ) : null}
      </Box>
      <Box className="h5-chat-ask-chips" data-sheet-grip="off" sx={{ flex: '0 0 auto', display: 'flex', gap: side ? 0.75 : 1, px: 1.5, pb: side ? 0.75 : 0, overflowX: side ? 'visible' : 'auto', flexWrap: side ? 'wrap' : 'nowrap', scrollbarWidth: 'none' }}>
        {(target.about !== 'mine' ? REPLY_CHIPS : target.translation ? TRANSLATION_CHIPS : MINE_CHIPS).map(words => (
          <ButtonBase key={words} className="h5-chat-ask-chip" disabled={busy || !thread.translator} onClick={() => send(t(words))}
            sx={{ flex: '0 0 auto', height: set.chip, [TOUCH]: { height: 44 }, '&.Mui-disabled': { opacity: 0.5 }, '&.Mui-focusVisible > span': { outline: 2, outlineColor: 'primary.main' } }}>
            <Box component="span" sx={{ height: set.chip, lineHeight: `${set.chip - 2}px`, boxSizing: 'border-box', px: 1.25, border: 1, borderColor: 'divider', borderRadius: `${set.chipRadius}px`, fontSize: set.text, color: 'primary.main', whiteSpace: 'nowrap' }}>{t(words)}</Box>
          </ButtonBase>
        ))}
      </Box>
      <Box component="form" className="h5-chat-ask-box" onSubmit={event => { event.preventDefault(); submit(); }} sx={{ flex: '0 0 auto', px: 1.5, pt: 0.25, pb: 1.25 }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-end', minHeight: set.box, border: 1, borderColor: 'divider', borderRadius: `${set.boxRadius}px`, bgcolor: theme.chat.page, '&:focus-within': { borderColor: theme.chat.lineFocus } }}>
          <InputBase inputRef={input} value={draft} multiline maxRows={4} fullWidth onChange={event => setDraft(event.target.value)} placeholder={t('What do you want to ask about this sentence?')}
            inputProps={{ 'aria-label': t('What do you want to ask about this sentence?'), maxLength: QUESTION_MAX, enterKeyHint: 'send', className: 'h5-chat-ask-input' }}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); submit(); } }}
            sx={{ flex: '1 1 auto', minWidth: 0, pl: 1.5, py: '11px', typography: 'chat', lineHeight: '20px' }} />
          <IconButton type="submit" className="h5-chat-ask-send" color="primary" disabled={busy || !draft.trim()} onMouseDown={event => event.preventDefault()} {...named(t('Send'))} sx={{ flex: '0 0 auto', width: 44, height: set.box - 2 }}><Icon name="arrowUp" size={18} /></IconButton>
        </Box>
      </Box>
    </>
  );
}

function Side({ ui, target }) {
  const theme = useTheme();
  const { side, sideRoom } = theme.chat;
  const over = useOver(true, side, sideRoom);
  const scroll = useRef(null);
  const close = () => {
    const opener = discussion.get() && discussion.get().opener;
    discussion.close();
    if (opener && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
  };
  useSidePanelEscape(true, close, 'aside#h5-chat-discuss');
  useLayoutEffect(() => {
    if (over) return undefined;
    document.documentElement.setAttribute('data-chat-panel', '');
    return () => document.documentElement.removeAttribute('data-chat-panel');
  }, [over]);
  return (
    <Portal>
      <Box component="aside" id="h5-chat-discuss" className="h5-chat-panel" aria-label={t('Ask about it')} data-over={over ? '' : undefined}
        sx={{ position: 'fixed', top: over ? over.top : 0, right: 0, bottom: 0, width: side, zIndex: theme.zIndex.appBar - 1, display: 'flex', flexDirection: 'column', bgcolor: theme.chat.code, borderLeft: 1, borderColor: 'divider', color: 'text.primary', ...theme.typography.chat, ...(over ? { boxShadow: theme.shadows[8] } : null) }}>
        <Box data-window-drag sx={{ flex: '0 0 auto', height: 48, display: 'flex', alignItems: 'center', pl: 2, pr: 1 }}>
          <Box component="b" sx={{ flex: '1 1 auto', fontSize: 16, fontWeight: 500 }}>{t('Ask about it')}</Box>
          <IconButton id="h5-chat-discuss-close" {...named(t('Close'))} onClick={close} sx={{ color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}><Icon name="close" size={20} /></IconButton>
        </Box>
        <Body ui={ui} target={target} scroll={scroll} focus side />
      </Box>
    </Portal>
  );
}

function Sheet({ ui, target, open }) {
  const theme = useTheme();
  const scroll = useRef(null);
  return (
    <BottomSheet open={open} onClose={() => discussion.close()} slotProps={{ paper: { id: 'h5-chat-discuss', className: 'h5-chat-discuss-sheet', role: 'dialog', 'aria-label': t('Ask about it'), sx: { height: theme.chat.learn.sheet, display: 'flex', flexDirection: 'column', ...theme.typography.chat, color: 'text.primary' } } }}>
      {target ? <Body ui={ui} target={target} scroll={scroll} /> : null}
    </BottomSheet>
  );
}

// `sheet`: a phone, a narrow page or a touch screen.
export function ChatDiscuss({ ui, sheet }) {
  const open = useSyncExternalStore(discussion.subscribe, discussion.get);
  const last = useRef(null);
  if (open) last.current = open.target;
  useEffect(() => () => discussion.close(), []);
  useBackSurface(Boolean(open) && !sheet, () => discussion.close());
  if (sheet) return <Sheet ui={ui} open={Boolean(open)} target={last.current} />;
  return open ? <Side ui={ui} target={open.target} /> : null;
}
