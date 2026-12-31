// The rows of the transcript of a Claude chat ("The look" in docs/design/claude-chat-page.md): the person's message in a small block on the right,
// answers as plain text, and what Claude did folded into one line that opens in place. Sizes and colours are the theme's `chat` variants and
// `theme.chat`.
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import ClickAwayListener from '@mui/material/ClickAwayListener';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import Popper from '@mui/material/Popper';
import { keep, named, t, tfill } from '../common.jsx';
import { stepOf } from '../attention-browser-requests.mjs';
import { Icon } from '../Icons.jsx';
import { CHAT_SIZE, CHAT_TEXT, SIDE_BY_SIDE, TOUCH, PRESS } from '../theme.mjs';
import { PREVIEW_LINES, agentType, clip, clockTime, duration, money, relativePath, resultNote, stepsSpan, tokens, toolDetail, toolKind, toolLabel, toolSummary } from './chat-format.mjs';
import { copyText, renderChatMarkdown, splitAddresses, useMarkdown } from './chat-markdown.mjs';
import { Since } from './Since.jsx';
import { AnswerFiles, ChatFilesContext } from './ChatFiles.jsx';
import { useBackSurface } from '../use-back-surface.mjs';
import { BottomSheet } from '../BottomSheet.jsx';
import { DecisionBlock } from './ChatDecisions.jsx';
import { ShellRow, TerminalOnly } from './ChatShellRow.jsx';
import { SentPictures, imageWords } from './SentPictures.jsx';
import { TranslateButton, Translation, useTranslation } from './ChatTranslation.jsx';
import { HelpIcon, HelpLine, Marks, WordPopover, useReadingHelp, useWordTap } from './ReadingHelp.jsx';
import { TapHint, TapLight, useTapTranslate } from './TapTranslate.jsx';
import { CheckBlock, useCheck } from './CheckBlock.jsx';
import { checkText, needsTranslation } from './learn-mode-model.mjs';
import { checks, discussion } from './learn-mode-store.mjs';
import { SentenceLight } from './LineTranslation.jsx';
import { pairs } from './line-pairs.mjs';
import { resultWords } from './background-turns.mjs';
import { NO_GAP_PAINT } from './ChatList.jsx';
import { translations } from './chat-translate.mjs';

const WRAP = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const HOVER = { '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } }, '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -2 } };
// A line that is tapped: the head of a card (32px, 44px in touch input mode).
const LINE = { display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 1, width: '100%', minWidth: 0, minHeight: 32, borderRadius: 1, textAlign: 'left', [TOUCH]: { minHeight: 44 } };
// The room a finger needs above and below a step row that looks 32px: a hit area that takes no place.
const REACH = { position: 'relative', '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: -6, bottom: -6 } };
// A step (a thought, a call, the folded line of several): one 32px row (30px with a pointer), in the normal font. In an opened run a row is 44px to
// touch (`depth`).
const stepSx = depth => theme => ({
  ...LINE, minHeight: theme.chat.step - 2, fontSize: 12, lineHeight: '20px', color: 'text.secondary',
  [TOUCH]: depth ? { minHeight: 44 } : { minHeight: theme.chat.step, ...REACH },
});
const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const RIGHT = { ml: 'auto', flex: '0 0 auto', pl: 1, fontSize: 12, color: 'text.disabled' };
const Chevron = ({ open }) => <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color: 'text.disabled', transform: open ? 'none' : 'rotate(-90deg)' }}><Icon name="down" size={12} /></Box>;
const Mark = ({ name, color = 'text.disabled' }) => <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color }}><Icon name={name} size={14} /></Box>;
// The quiet progress mark of what runs now.
export const Spinner = () => <CircularProgress size={14} thickness={5} aria-label={t('Running')} sx={{ flex: '0 0 auto', mx: '1px' }} />;
// The box of output, diffs and prompts.
export const BOXED = theme => ({ bgcolor: theme.chat.code, border: 1, borderColor: 'divider', borderRadius: `${theme.chat.radius.inner}px`, px: 1.5, py: 1, my: 0.5, overflow: 'auto' });

// A heading of an answer: `step` pixels over the chat's text.
const heading = step => ({ fontSize: `${CHAT_SIZE.pointer + step}px`, [TOUCH]: { fontSize: `${CHAT_SIZE.touch + step}px` } });
// The Markdown of an answer. Headings bold and at most 2px over the text, paragraphs 8px apart, tight lists, tables that wrap; a code block scrolls inside itself. Inline
// code is tinted and has no block of its own; a long piece of it takes its own line on a narrow screen and scrolls sideways there.
export const MARKDOWN_SX = theme => ({
  ...theme.typography.chat, color: theme.chat.body, minWidth: 0, overflowWrap: 'anywhere',
  '& > :first-of-type': { mt: 0 }, '& > :last-child': { mb: 0 },
  '& p, & ul, & ol, & blockquote, & table, & .h5-chat-code, & .h5-chat-files': { mt: 0, mb: 1 },
  // Referenced files (ChatFiles.jsx): side by side and wrapping.
  '& .h5-chat-files': { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: `${theme.chat.file.gap}px` },
  '& .h5-chat-ref': { display: 'inline-block', maxWidth: '100%', minWidth: 0, verticalAlign: 'top' },
  '& .h5-chat-ref[data-alone]': { display: 'block', width: '100%' }, '& .h5-chat-ref[data-alone] .h5-chat-pic': { display: 'grid' },
  '& h1, & h2, & h3, & h4, & h5, & h6': { ...heading(1), lineHeight: 1.4, fontWeight: 600, color: theme.palette.text.primary, mt: 1.5, mb: 1 },
  '& h1': heading(2),
  '& ul, & ol': { pl: 2 }, '& ol': { pl: 2.75 }, '& li': { my: 0.25 }, '& li > p': { my: 0 }, '& li::marker': { color: theme.palette.text.disabled },
  '& a': { color: theme.palette.primary.main, ...PRESS }, // the file link among them
  // A file link in a sentence (no `href`). To touch, its padding makes the tap area taller and leaves the line's height alone.
  '& a.h5-chat-filelink': { cursor: 'pointer', textDecoration: 'underline', borderRadius: '2px', '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}` }, [TOUCH]: { py: '6px' },
    backgroundClip: 'content-box', // a press tints the text, not the taller tap area
  },
  '& blockquote': { mx: 0, pl: 1.5, borderLeft: 2, borderColor: 'divider', color: 'text.secondary' },
  '& hr': { border: 0, borderTop: 1, borderColor: 'divider', my: 1.5 },
  // Inline code: a monospace face reads larger than the page's font at one size, so it is 12px in the text, and relative in a heading.
  '& code': { fontFamily: theme.typography.chatMono.fontFamily, fontSize: '12px', color: theme.chat.codeInline },
  '& :is(h1, h2, h3, h4, h5, h6) code': { fontSize: '0.9em' },
  [theme.breakpoints.down('sm')]: {
    '& :is(p, li) code.h5-chat-long': {
      ...theme.typography.chatMono, display: 'block', overflowX: 'auto', whiteSpace: 'nowrap', my: 0.5, px: 1, py: 0.5, color: theme.chat.body, bgcolor: theme.chat.code,
      borderRadius: '4px', scrollbarWidth: 'none', maskImage: 'linear-gradient(to right, #000 calc(100% - 24px), transparent)',
    },
    '& :is(p, li) .h5-chat-after': { display: 'none' },
  },
  '& pre': { m: 0, px: 1.5, py: 1, overflow: 'auto', ...theme.typography.chatMono },
  '& pre code': { p: 0, color: 'inherit', fontSize: 'inherit' },
  // A wide table scrolls inside itself; words are not broken to squeeze it into a phone. Rows are parted by lines only.
  '& table': { display: 'block', width: 'max-content', minWidth: '100%', maxWidth: '100%', overflowX: 'auto', borderCollapse: 'collapse', fontSize: '12px' },
  '& th, & td': { borderBottom: 1, borderColor: 'divider', px: 1, py: 0.5, textAlign: 'left', verticalAlign: 'top', overflowWrap: 'normal', wordBreak: 'normal' },
  '& th': { whiteSpace: 'nowrap', fontWeight: 500, color: 'text.secondary' },
  // A code block: a card with a header (the language and Copy).
  '& .h5-chat-code': { bgcolor: theme.chat.code, border: 1, borderColor: 'divider', borderRadius: `${theme.chat.radius.card}px`, overflow: 'hidden' },
  '& .h5-chat-code-head': { display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 36, pl: 1.75, pr: 0.5, borderBottom: 1, borderColor: 'divider', ...theme.typography.caption, color: 'text.secondary' },
  '& .h5-chat-copy': {
    border: 0, borderRadius: '8px', px: 1.25, minHeight: 28, cursor: 'pointer', color: 'text.secondary', bgcolor: 'transparent', font: 'inherit', ...theme.typography.caption,
    '@media (hover: hover)': { '&:hover': { bgcolor: theme.palette.action.hover } }, [TOUCH]: { minHeight: 44, minWidth: 44 },
    ...PRESS,
  },
  '& :is(.hljs-comment, .hljs-quote)': { color: '#a0afc4', fontStyle: 'italic' },
  '& :is(.hljs-keyword, .hljs-selector-tag, .hljs-literal)': { color: '#c5a5ff' },
  '& :is(.hljs-string, .hljs-regexp, .hljs-addition)': { color: '#a6d9a0' },
  '& :is(.hljs-number, .hljs-symbol, .hljs-attr, .hljs-variable)': { color: '#f1bd86' },
  '& :is(.hljs-title, .hljs-section)': { color: '#91caff' },
  '& :is(.hljs-built_in, .hljs-type, .hljs-meta)': { color: '#80d4d4' },
  '& :is(.hljs-tag, .hljs-name, .hljs-deletion)': { color: '#f29da8' },
});

export const Markdown = memo(function Markdown({ text }) {
  const highlight = useMarkdown();
  const files = useContext(ChatFilesContext);
  const cwd = (files && files.cwd) || '';
  const html = useMemo(() => (highlight ? renderChatMarkdown(text, highlight, t('Copy'), cwd) : null), [text, highlight, cwd]);
  const inner = useMemo(() => ({ __html: html }), [html]); // one object per text: React must not write the text again
  const root = useRef(null);
  const openFileLink = event => {
    const link = event.target.closest && event.target.closest('.h5-chat-filelink');
    if (!link || !files) return false;
    event.preventDefault();
    event.stopPropagation(); // an older answer opens its menu on a tap
    files.open(link.dataset.file, Number(link.dataset.line) || null);
    return true;
  };
  const keyDown = event => { if (event.key === 'Enter') openFileLink(event); };
  const click = event => {
    if (openFileLink(event)) return;
    const button = event.target.closest && event.target.closest('.h5-chat-copy');
    if (!button) return;
    void copyText(button.closest('.h5-chat-code').querySelector('pre code').textContent).then(ok => {
      button.textContent = t(ok ? 'Copied' : 'Copy failed');
      setTimeout(() => { button.textContent = t('Copy'); }, 1500);
    });
  };
  if (html === null) return <Box className="h5-chat-md" translate="no" sx={{ typography: 'chat', color: theme => theme.chat.body, ...WRAP }}>{text}</Box>;
  // eslint-disable-next-line react/no-danger
  return (
    <>
      <Box ref={root} className="h5-chat-md" translate="no" onClick={click} onKeyDown={keyDown} sx={MARKDOWN_SX} dangerouslySetInnerHTML={inner} />
      <AnswerFiles root={root} html={inner} />
    </>
  );
});

function Mono({ children, sx, ...props }) {
  return <Box component="pre" translate="no" {...props} sx={{ m: 0, typography: 'chatMono', ...WRAP, ...sx }}>{children}</Box>;
}
// Text cut to PREVIEW_LINES with "Show more".
export function Output({ text, expanded, onMore, color }) {
  const cut = expanded ? { text: String(text).replace(/\n$/, ''), hidden: 0 } : clip(text, PREVIEW_LINES);
  return (
    <>
      <Mono sx={{ color: color || 'text.secondary' }}>{cut.text}</Mono>
      {cut.hidden ? <Button size="small" className="h5-chat-more" onClick={onMore} sx={{ minHeight: 24, py: 0, px: 0.5 }}>{tfill('Show {1} more lines', cut.hidden)}</Button> : null}
    </>
  );
}
export function Diff({ lines, expanded, onMore }) {
  const shown = expanded ? lines : lines.slice(0, PREVIEW_LINES);
  return (
    <Box className="h5-chat-diff" translate="no">
      {shown.map((line, index) => (
        <Mono key={index} data-sign={line.sign} sx={{ color: line.sign === '+' ? 'success.light' : line.sign === '-' ? 'error.light' : 'text.secondary' }}>{`${line.sign} ${line.text}`}</Mono>
      ))}
      {lines.length > shown.length ? <Button size="small" className="h5-chat-more" onClick={onMore} sx={{ minHeight: 24, py: 0, px: 0.5 }}>{tfill('Show {1} more lines', lines.length - shown.length)}</Button> : null}
    </Box>
  );
}

export const PROMPT_LINES = 6;
// A prompt as wrapped text, clamped to PROMPT_LINES (also one long line) with "Show all".
function Prompt({ text, expanded, onMore }) {
  const box = useRef(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node || expanded) return undefined;
    const measure = () => setCut(node.scrollHeight > node.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [text, expanded]);
  return (
    <>
      <Box ref={box} className="h5-chat-prompt" translate="no" sx={{ typography: 'chat', ...WRAP, ...(expanded ? null : { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: PROMPT_LINES, overflow: 'hidden' }) }}>{text}</Box>
      {cut && !expanded ? <Button size="small" className="h5-chat-more" onClick={onMore} sx={{ minHeight: 24, py: 0, px: 0.5, [TOUCH]: { minHeight: 44 } }}>{t('Show all')}</Button> : null}
    </>
  );
}

function Part({ part, more, onMore }) {
  switch (part.kind) {
    case 'diff': return <Diff lines={part.lines} expanded={more.has('diff')} onMore={() => onMore('diff')} />;
    case 'code': return <Output text={part.text} expanded={more.has('in')} onMore={() => onMore('in')} color="text.primary" />;
    case 'prompt': return <Prompt text={part.text} expanded={more.has('prompt')} onMore={() => onMore('prompt')} />;
    case 'plan': return <Markdown text={part.text} />;
    case 'output': return <Box sx={{ mt: 0.5 }}><Output text={part.text} expanded={more.has('out')} onMore={() => onMore('out')} color={part.error ? 'error.light' : undefined} /></Box>;
    case 'options': return (
      <Box className="h5-chat-options" sx={{ typography: 'chat', color: 'text.secondary', overflowWrap: 'anywhere' }}>
        {part.items.map(item => (item.raw ? keep(item.raw) : item.arg === undefined ? t(item.words) : tfill(item.words, keep(item.arg)))).join(' \u00B7 ')}
      </Box>
    );
    case 'todos': return part.todos.map((todo, index) => (
      // eslint-disable-next-line react/no-array-index-key
      <Box key={index} className="h5-chat-todo" data-status={todo.status} sx={{ display: 'flex', typography: 'chat', color: todo.status === 'in_progress' ? 'text.primary' : 'text.secondary' }}>
        <Box component="span" role="img" aria-label={t(todo.label)} title={t(todo.label)} sx={{ flex: '0 0 16px', color: todo.status === 'completed' ? 'success.light' : 'inherit' }}>{todo.mark}</Box>
        <Box component="span" translate="no" sx={{ minWidth: 0, ...WRAP }}>{todo.text}</Box>
      </Box>
    ));
    case 'answers': return part.items.map((item, index) => (
      // eslint-disable-next-line react/no-array-index-key
      <Box key={index} className="h5-chat-answered" translate="no" sx={{ typography: 'chat', overflowWrap: 'anywhere', mb: 0.5 }}>
        <Box sx={{ color: 'text.secondary' }}>{item.question}</Box>
        {item.answer ? <Box sx={{ fontWeight: 700 }}>{`\u2192 ${item.answer}`}</Box> : null}
      </Box>
    ));
    default: return null;
  }
}

// What an opened call shows (chat-format.mjs `toolDetail`); also the "Details" of a permission request.
export function ToolDetail({ name, input, result, more, onMore }) {
  return toolDetail(name, input, result).map(part => <Part key={part.kind} part={part} more={more} onMore={onMore} />);
}

// The result of a sub-agent's call, after its steps.
function ResultRow({ row, ctx }) {
  const result = row.item.result;
  const more = ctx.more.get(row.key) || EMPTY;
  return (
    <Box className="h5-chat-agent-result" sx={BOXED}>
      <Output text={result.text} expanded={more.has('out')} onMore={() => ctx.showMore(row.key, 'out')} color={result.error ? 'error.light' : undefined} />
    </Box>
  );
}

const NOTE = { lines: '{1} lines', files: '{1} files' };
// A tool without a verb of its own is named by its own name (an MCP server's): kept as it is in every language.
const kindWords = name => (toolKind(name).verb ? t(toolKind(name).verb) : keep(toolLabel(name)));
// How a browser question of the session ended ("Browser requests" in docs/design/claude-chat-page.md).
function BrowserStepRow({ entry }) {
  const step = stepOf(entry, { t, tf: tfill });
  return (
    <Box className="h5-chat-browser-step" data-outcome={entry.outcome} title={step.text} sx={[stepSx(0), { color: step.ok ? 'text.secondary' : 'error.light' }]}>
      <Mark name={step.ok ? 'check' : 'close'} color={step.ok ? 'text.disabled' : 'error.light'} />
      <Box component="span" sx={ELLIPSIS}>{step.text}</Box>
    </Box>
  );
}

function ToolRow({ row, ctx }) {
  const tool = row.item;
  const summary = toolSummary(tool.name, tool.input, ctx.cwd);
  const note = resultNote(tool);
  const took = tool.startedAt && tool.endedAt && tool.endedAt - tool.startedAt >= 1000 ? duration(tool.endedAt - tool.startedAt, t) : '';
  const top = !row.depth; // a call of the conversation itself has a chevron
  const toggle = () => ctx.toggle(row.key);
  const agent = tool.name === 'Agent' || tool.name === 'Task';
  const failed = tool.status === 'error';
  const running = tool.status === 'running';
  // A failed call shows its first lines without being opened.
  const lines = !row.open && failed && tool.result ? tool.result.text.replace(/^(?:Error: )?Exit code \d+\n/, '').split('\n').slice(0, 3) : [];
  const right = [note && !failed ? tfill(NOTE[note.kind] || '{1}', note.count) : '', took].filter(Boolean).join(' · ');
  const meta = agent ? [agentType(tool.name, tool.input), summary.text].filter(Boolean) : [];
  return (
    <Box className="h5-chat-tool" data-status={tool.status} data-open={row.open || undefined} data-agent={agent || undefined}>
      <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
        <ButtonBase className="h5-chat-tool-line" aria-expanded={row.open} onClick={toggle} sx={[stepSx(row.depth), HOVER, { flex: summary.path ? '0 0 auto' : '1 1 auto', width: 'auto' }]}>
          {running ? <Spinner /> : <Mark name={toolKind(tool.name).icon} color={failed ? 'error.light' : 'text.disabled'} />}
          <Box component="span" sx={{ flex: '0 0 auto', color: failed ? 'error.light' : 'inherit' }}>{kindWords(tool.name)}</Box>
          {agent ? (
            <Box component="span" translate="no" sx={{ display: 'flex', minWidth: 0, whiteSpace: 'pre' }}>
              <Box component="span" sx={ELLIPSIS}>
              {meta[0] && agentType(tool.name, tool.input) ? <Box component="span" className="h5-chat-agent-type">{`· ${agentType(tool.name, tool.input)}`}</Box> : null}
              <Box component="span" className="h5-chat-summary">{summary.text ? `${agentType(tool.name, tool.input) ? ': ' : '· '}${summary.text}` : ''}</Box>
              </Box>
              {row.children || took ? <Box component="span" className="h5-chat-steps" sx={{ flex: '0 0 auto', color: 'text.disabled' }}>{` · ${[row.children ? tfill('{1} steps', row.children) : '', took].filter(Boolean).join(' · ')}`}</Box> : null}
            </Box>
          ) : summary.path ? null : <Box component="span" className="h5-chat-summary" translate="no" sx={{ typography: 'chatMono', flex: '0 1 auto', color: 'text.disabled', ...ELLIPSIS }}>{summary.text}</Box>}
          {running && ctx.waitingCall === tool.id ? <Box component="span" className="h5-chat-waiting-you" sx={{ flex: '0 0 auto', color: 'text.disabled' }}>{`\u00b7 ${t('waiting for you')}`}</Box> : null}
          {running && !summary.path ? <Since at={tool.startedAt} /> : null}
          {agent || (top && !summary.path) ? <Chevron open={row.open} /> : null}
          {!agent && !summary.path && right ? <Box component="span" className="h5-chat-took" sx={RIGHT}>{right}</Box> : null}
        </ButtonBase>
        {!agent && summary.path ? (
          <>
            <ButtonBase className="h5-chat-path" title={summary.path} translate="no" onClick={() => ctx.openFile(summary.path)}
              sx={{ ...HOVER, flex: '0 1 auto', ...ELLIPSIS, display: 'block', ml: 0.75, typography: 'chatMono', color: 'primary.light', lineHeight: '30px', borderRadius: 0.5, textAlign: 'left', [TOUCH]: row.depth ? { minHeight: 44, lineHeight: '44px' } : { lineHeight: '32px', ...REACH } }}>
              {summary.text}
            </ButtonBase>
            {running ? <Since at={tool.startedAt} sx={{ ml: 1 }} /> : null}
            {summary.plus || summary.minus ? (
              <Box component="span" sx={{ typography: 'chatMono', flex: '0 0 auto', ml: 1 }}>
                <Box component="span" sx={{ color: 'success.light' }}>+{summary.plus}</Box> <Box component="span" sx={{ color: 'error.light' }}>-{summary.minus}</Box>
              </Box>
            ) : null}
            <ButtonBase aria-hidden="true" tabIndex={-1} onClick={toggle} sx={{ flex: '1 1 0', minWidth: 8, alignSelf: 'stretch', justifyContent: 'flex-start', gap: 1, pl: 1 }}>
              {top ? <Chevron open={row.open} /> : null}
              {right ? <Box component="span" className="h5-chat-took" sx={RIGHT}>{right}</Box> : null}
            </ButtonBase>
          </>
        ) : null}
        {agent ? (
          <IconButton size="small" className="h5-chat-to-panel" {...named(t('Open in panel'))} onClick={() => ctx.openInPanel(row.key)}
            sx={{ flex: '0 0 auto', width: 28, height: 28, color: 'text.disabled', opacity: 0, '&.Mui-focusVisible': { opacity: 1 }, '.h5-chat-tool:hover > div > &': { opacity: 1 }, [TOUCH]: { opacity: 1, width: 44, height: 44, my: -0.75 } }}>
            <Icon name="sidePanel" size={16} />
          </IconButton>
        ) : null}
      </Box>
      {!row.open && note && failed ? (
        <Box className="h5-chat-note-line" translate="no" sx={{ pl: 3, typography: 'chatMono', color: 'error.light', ...ELLIPSIS }}>
          {note.kind === 'exit' ? `${tfill('exit {1}', note.count)}: ${note.text}` : note.text}
        </Box>
      ) : null}
      {lines.length > 1 ? <Mono sx={{ pl: 3, color: 'text.secondary' }}>{lines.slice(1).join('\n')}</Mono> : null}
      {row.open ? (
        <Box className="h5-chat-detail" sx={BOXED}>
          <ToolDetail name={tool.name} input={tool.input} result={tool.result} more={ctx.more.get(row.key) || EMPTY} onMore={part => ctx.showMore(row.key, part)} />
        </Box>
      ) : null}
    </Box>
  );
}
const EMPTY = new Set();

const stepWord = step => (step.kind === 'thinking' ? t('Thought') : kindWords(step.name));
const LIVE_ROWS = 4; // the newest steps that a live block lists; the earlier ones are counted on a line above them
// One step of the block that goes on now: a mark or the progress circle, the word and what it works on.
function LiveStep({ step, ctx }) {
  const running = step.kind === 'thinking' ? step.streaming : step.status === 'running';
  const failed = step.status === 'error';
  const subject = step.kind === 'tool' ? toolSummary(step.name, step.input, ctx.cwd).text : '';
  return (
    <Box component="span" className="h5-chat-live-step" data-running={running || undefined} sx={theme => ({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, height: theme.chat.step })}>
      {running ? <Spinner /> : <Mark name={step.kind === 'thinking' ? 'chatThought' : toolKind(step.name).icon} color={failed ? 'error.light' : 'text.disabled'} />}
      <Box component="span" sx={{ flex: '0 0 auto', color: failed ? 'error.light' : 'inherit' }}>{stepWord(step)}</Box>
      {subject ? <Box component="span" translate="no" sx={{ typography: 'chatMono', color: 'text.disabled', ...ELLIPSIS }}>{subject}</Box> : null}
      {running ? <Since at={step.kind === 'thinking' ? step.at : step.startedAt} /> : null}
    </Box>
  );
}

// The line of a turn that a background result started: what ended, whether there is a reply, and, when it holds something, a tap that opens it. It
// keeps the class and the title of the note it was. A computer also says the time. `row.fresh`: it arrived and was not seen yet.
function BackgroundRow({ row, ctx }) {
  const note = row.item;
  const failed = note.tone === 'error';
  const { label, name } = resultWords(note);
  const said = row.waits ? t('Needs your decision') : row.running ? t('Replying\u2026') : row.reply && !row.open ? t('Has a reply') : '';
  const at = clockTime(note.at, ctx.lang ? ctx.lang() : 'en');
  const title = note.raw ? keep(note.text) : t(note.text);
  const Root = row.inside ? ButtonBase : Box;
  return (
    <Root className="h5-chat-note h5-chat-bg" title={title} data-waits={row.waits || undefined} {...(row.inside ? { 'aria-expanded': row.open, onClick: () => ctx.toggleResult(row.key, row.open) } : null)}
      sx={[{ ...LINE, fontSize: 12, lineHeight: '20px', color: failed ? 'error.main' : 'text.secondary', [TOUCH]: row.inside ? { minHeight: 44 } : { minHeight: 32 } }, row.inside ? HOVER : null]}>
      {row.waits
        ? <Box component="span" aria-hidden="true" sx={theme => ({ flex: '0 0 auto', width: 8, height: 8, mx: '3px', borderRadius: '50%', bgcolor: theme.chat.accent, boxShadow: `0 0 0 2px ${theme.palette.notice.main}` })} />
        : <Mark name={failed ? 'close' : 'check'} color={failed ? 'error.main' : 'text.disabled'} />}
      <Box component="span" sx={ELLIPSIS}>{label ? t(label) : null}{label && name ? ' \u00b7 ' : null}{name ? <Box component="span" translate="no">{name}</Box> : null}</Box>
      {said ? <Box component="span" className="h5-chat-bg-said" sx={theme => ({ flex: '0 0 auto', color: row.waits ? theme.chat.accent : failed ? 'error.main' : 'text.disabled', fontWeight: row.waits ? 600 : 400 })}>{`\u00b7 ${said}`}</Box> : null}
      {row.fresh && !row.waits ? <Box component="span" className="h5-chat-bg-new" sx={theme => ({ flex: '0 0 auto', color: theme.chat.accent })}>{`\u00b7 ${t('new')}`}</Box> : null}
      <Box component="span" sx={{ ml: 'auto', flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 1, color: 'text.disabled' }}>
        {at ? <Box component="time" sx={{ display: 'none', '@media (min-width: 900px)': { display: 'inline' }, fontVariantNumeric: 'tabular-nums' }}>{at}</Box> : null}
        {row.inside ? <Chevron open={row.open} /> : null}
      </Box>
    </Root>
  );
}

// Several background results in a row as one line: "11 earlier results · 3 new"; a tap lists their lines, each opening as usual.
function GroupRow({ row, ctx }) {
  const members = row.members.split('\n');
  const words = row.later === null ? '{1} results' : row.later ? '{1} later results' : '{1} earlier results';
  return (
    <ButtonBase className="h5-chat-bg-group" aria-expanded={row.open} data-count={members.length} onClick={() => ctx.toggleGroup(members, row.open)}
      sx={[{ ...LINE, fontSize: 12, lineHeight: '20px', color: 'text.secondary' }, HOVER]}>
      <Mark name="commands" />
      <Box component="span" sx={ELLIPSIS}>{tfill(words, members.length)}</Box>
      {row.fresh ? <Box component="span" className="h5-chat-bg-new" sx={theme => ({ flex: '0 0 auto', color: theme.chat.accent })}>{`\u00b7 ${tfill('{1} new', row.fresh)}`}</Box> : null}
      <Box component="span" sx={{ ml: 'auto', display: 'inline-flex' }}><Chevron open={row.open} /></Box>
    </ButtonBase>
  );
}

// Several steps as one line: "3 steps · 18s  Thought · Run · Read". While they go on they are listed, as one touch target that opens them.
function FoldRow({ row, ctx }) {
  const failed = row.tools.some(tool => tool.status === 'error');
  const toggle = () => ctx.toggle(row.key);
  if (row.live) {
    const earlier = Math.max(0, row.tools.length - LIVE_ROWS);
    return (
      <ButtonBase className="h5-chat-fold h5-chat-live" aria-expanded={false} data-failed={failed || undefined} onClick={toggle}
        sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', width: '100%', borderRadius: 1, textAlign: 'left', fontSize: 12, lineHeight: '20px', color: 'text.secondary', ...HOVER }}>
        {earlier ? <Box component="span" sx={{ height: 24, lineHeight: '24px', pl: 3, color: 'text.disabled' }}>{tfill('{1} earlier steps', earlier)}</Box> : null}
        {row.tools.slice(earlier).map(step => <LiveStep key={step.key} step={step} ctx={ctx} />)}
      </ButtonBase>
    );
  }
  const span = stepsSpan(row.tools);
  const head = [tfill('{1} steps', row.tools.length), span >= 1000 ? duration(span, t) : ''].filter(Boolean).join(' · ');
  return (
    <ButtonBase className="h5-chat-fold" aria-expanded={row.open} data-failed={failed || undefined} onClick={toggle} sx={[stepSx(0), HOVER]}>
      <Mark name="chatRun" color={failed ? 'error.light' : 'text.disabled'} />
      <Box component="span" className="h5-chat-fold-count" sx={{ flex: '0 0 auto' }}>{head}</Box>
      <Box component="span" className="h5-chat-fold-kinds" sx={{ flex: '0 1 auto', color: 'text.disabled', ...ELLIPSIS }}>{[...new Set(row.tools.map(stepWord))].join(' · ')}</Box>
      <Chevron open={row.open} />
    </ButtonBase>
  );
}

function ThinkingRow({ row, ctx }) {
  const item = row.item;
  const label = item.streaming ? t('Thinking…') : item.at && item.doneAt && item.doneAt - item.at >= 1000 ? tfill('Thought for {1}', duration(item.doneAt - item.at, t)) : t('Thought');
  return (
    <Box>
      <ButtonBase className="h5-chat-thinking" aria-expanded={row.open} onClick={() => ctx.toggle(row.key)} sx={[stepSx(row.depth), HOVER]}>
        {item.streaming ? <Spinner /> : <Mark name="chatThought" />}
        <Box component="span" sx={ELLIPSIS}>{label}</Box>
        {item.streaming ? <Since at={item.at} /> : null}
        <Chevron open={row.open} />
      </ButtonBase>
      {row.open && item.text ? <Box translate="no" sx={{ ml: 1, pl: 1.5, mb: 1, borderLeft: 1, borderColor: 'divider', fontSize: 12, lineHeight: 1.5, color: 'text.secondary', ...WRAP }}>{item.text}</Box> : null}
    </Box>
  );
}

// The to-do list of a turn: a card with how far it is, collapsed to the item being worked on.
const TODO_ICONS = { completed: ['check', 'success.light', 'Done'], in_progress: [null, 'primary.main', 'In progress'], pending: [null, 'text.disabled', 'To do'] };
export function TodoItem({ status, text }) {
  const [icon, color, label] = TODO_ICONS[status] || TODO_ICONS.pending;
  return (
    <Box className="h5-chat-todo" data-status={status} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, py: 0.25, ...CHAT_TEXT, lineHeight: '22px', color: status === 'completed' ? 'text.disabled' : status === 'in_progress' ? 'text.primary' : 'text.secondary' }}>
      <Box component="span" role="img" aria-label={t(label)} title={t(label)} sx={{ flex: '0 0 16px', height: 22, display: 'inline-flex', alignItems: 'center', color }}>
        {icon ? <Icon name={icon} size={16} /> : <Box sx={{ width: '10px', height: '10px', mx: '3px', boxSizing: 'border-box', borderRadius: '50%', border: '2px solid currentColor', bgcolor: status === 'in_progress' ? 'currentColor' : 'transparent' }} />}
      </Box>
      <Box component="span" translate="no" sx={{ minWidth: 0, textDecoration: status === 'completed' ? 'line-through' : 'none', ...WRAP }}>{text}</Box>
    </Box>
  );
}
function TodosRow({ row, ctx }) {
  const todos = useMemo(() => JSON.parse(row.todos), [row.todos]);
  const done = todos.filter(([status]) => status === 'completed').length;
  const current = todos.find(([status]) => status === 'in_progress') || todos.find(([status]) => status === 'pending');
  return (
    <Box className="h5-chat-todos" sx={theme => ({ border: 1, borderColor: 'divider', borderRadius: `${theme.chat.radius.card}px`, mt: 0.5, mb: 1, px: 1.5, pb: row.open || current ? 0.75 : 0 })}>
      <ButtonBase className="h5-chat-todos-head" aria-expanded={row.open} onClick={() => ctx.toggle(row.key)} sx={{ ...LINE, minHeight: 44, ...CHAT_TEXT, [TOUCH]: { ...LINE[TOUCH], ...CHAT_TEXT[TOUCH] } }}>
        <Mark name="chatList" />
        <Box component="span" sx={{ flex: '0 0 auto' }}>{`${t('To-dos')} ${done}/${todos.length}`}</Box>
        <Box component="span" sx={{ flex: '1 1 auto', display: 'flex', justifyContent: 'flex-end' }}>
          <LinearProgress variant="determinate" value={(done / todos.length) * 100} aria-label={tfill('{1} of {2}', done, todos.length)} sx={{ width: '100%', maxWidth: 160, height: 4, borderRadius: 2 }} />
        </Box>
        <Chevron open={row.open} />
      </ButtonBase>
      {row.open ? todos.map(([status, text], index) => <TodoItem key={index} status={status} text={text} />) // eslint-disable-line react/no-array-index-key
        : current ? <Box className="h5-chat-todo-current" sx={ELLIPSIS}><TodoItem status={current[0]} text={current[1]} /></Box> : null}
    </Box>
  );
}

// A button that copies and shows a tick for a moment.
function CopyButton({ text, className, size = 17, sx }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton size="small" className={className} {...named(t(done ? 'Copied' : 'Copy'))} sx={sx || { color: 'text.secondary' }}
      onClick={() => { void copyText(text).then(ok => { if (ok) { setDone(true); setTimeout(() => setDone(false), 1500); } }); }}>
      <Icon name={done ? 'check' : 'copy'} size={size} />
    </IconButton>
  );
}
// The actions of a message with a pointer: they show while the pointer is on the message or the focus is in it, and take no room of their own.
const ACTS = { display: 'flex', alignItems: 'center', opacity: 0, '&:focus-within': { opacity: 1 }, [TOUCH]: { display: 'none' } };
const SHOW_ACTS = { '&:focus-within .h5-chat-acts': { opacity: 1 }, '@media (hover: hover)': { '&:hover .h5-chat-acts': { opacity: 1 } } };
const SMALL = { width: 28, height: 28, p: 0, color: 'text.secondary' };

// The actions of a message to touch: a small bar over what was tapped. `actions`: [{ name, label, icon, run }]; a tap elsewhere or Escape puts it away.
function MessageMenu({ anchor, actions, onClose }) {
  return (
    <Popper open={Boolean(anchor)} anchorEl={anchor} placement="top-end" sx={{ zIndex: theme => theme.zIndex.modal }}>
      <ClickAwayListener onClickAway={event => { if (!anchor || !anchor.contains(event.target)) onClose(); }}>
        <Paper className="h5-chat-pop" elevation={8} role="menu" aria-label={t('Message actions')} sx={theme => ({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: 'calc(100vw - 16px)', mb: 0.5, bgcolor: theme.chat.raised, backgroundImage: 'none', borderRadius: `${theme.chat.radius.inner}px` })}>
          {actions.map(action => (
            <Button key={action.name} role="menuitem" color="inherit" className={`h5-chat-pop-${action.name}`} startIcon={<Icon name={action.icon} size={16} />}
              onClick={() => { onClose(); action.run(); }} sx={{ minHeight: 44, minWidth: 44, px: 2 }}>{t(action.label)}</Button>
          ))}
        </Paper>
      </ClickAwayListener>
    </Popper>
  );
}
// A tap or a long press (Android sends `contextmenu`) opens the menu of a message on a touch screen; a tap on a link or a button stays that.
function useMessageMenu(touch) {
  const [anchor, setAnchor] = useState(null);
  const close = () => setAnchor(null);
  useBackSurface(Boolean(anchor), close);
  const open = event => {
    // A long press on a sent picture opens the message's menu too; a tap opens the picture.
    const skip = event.type === 'contextmenu' ? 'a, button:not(.h5-chat-sent-picture), .h5-chat-code' : 'a, button, .h5-chat-code';
    if (!touch || (event.target !== event.currentTarget && event.target.closest(skip))) return;
    if (event.type === 'contextmenu') event.preventDefault();
    else if (String(window.getSelection() || '')) return;
    const node = event.currentTarget;
    setAnchor(was => (was && event.type !== 'contextmenu' ? null : node));
  };
  useEffect(() => {
    if (!anchor) return undefined;
    const key = event => { if (event.key === 'Escape') { event.stopPropagation(); setAnchor(null); anchor.focus(); } };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [anchor]);
  return [anchor, open, close];
}

// The actions of the person's message on a touch screen: a bottom sheet (docs/design/claude-chat-history.md).
function MessageSheet({ open, actions, onClose }) {
  if (!open) return null;
  return (
    <BottomSheet open onClose={onClose} slotProps={{ paper: { className: 'h5-chat-pop', role: 'menu', 'aria-label': t('Message actions') } }}>
      <Box sx={{ display: 'flex', flexDirection: 'column', pt: 1, pb: 'calc(8px + env(safe-area-inset-bottom))' }}>
        {actions.map(action => (
          <Button key={action.name} role="menuitem" color="inherit" className={`h5-chat-pop-${action.name}`} startIcon={<Icon name={action.icon} size={20} />}
            onClick={() => { onClose(); action.run(); }} sx={{ minHeight: 48, justifyContent: 'flex-start', px: 2, borderRadius: 0, gap: 1 }}>{t(action.label)}</Button>
        ))}
      </Box>
    </BottomSheet>
  );
}

function UserRow({ row, ctx }) {
  const item = row.item;
  const time = clockTime(item.at, typeof I18n !== 'undefined' && I18n.get() === 'zh' ? 'zh' : 'en');
  const [anchor, open, close] = useMessageMenu(ctx.touch);
  // A view that embeds the chat may show a message as the person's own words ({ text, voice }, the steward's pane).
  const own = ctx.words ? ctx.words(item.text) : null;
  const text = own ? own.text : item.text;
  const [done, setDone] = useState(false);
  const copy = () => { void copyText(text).then(ok => { if (ok) { setDone(true); setTimeout(() => setDone(false), 1500); } }); };
  // English learning mode: the check under the message, or "Check my English" (a Chinese message: "Say it in English") among its actions.
  const checked = ctx.learn ? checkText(text) : '';
  const entry = useCheck(checked);
  const offer = checked && !entry && !item.pending ? () => { void checks.check(checked, ctx.lang()).then(error => { if (error) ctx.notify(error); }); } : null;
  const say = Boolean(offer) && needsTranslation(checked);
  const offerWords = say ? 'Say it in English' : 'Check my English';
  const explainKey = `check:${row.key}`;
  // Rewind and fork start from a message the conversation holds.
  const rewind = ctx.rewind && !item.pending ? () => ctx.rewind(item.id) : null;
  const fork = ctx.fork && !item.pending ? () => ctx.fork(item.id, text) : null;
  // "Edit" puts the message back into the box; it is offered for what the conversation holds.
  const edit = ctx.editMessage && !item.pending && (item.text || item.images) ? () => ctx.editMessage(item, text) : null;
  const actions = [
    ...(edit ? [{ name: 'edit', label: 'Edit', icon: 'edit', run: edit }] : []),
    ...(rewind ? [{ name: 'rewind', label: 'Rewind to here', icon: 'undo', run: rewind }] : []),
    ...(fork ? [{ name: 'fork', label: 'Fork from here', icon: 'fork', run: fork }] : []),
    ...(item.text ? [{ name: 'copy', label: 'Copy', icon: 'copy', run: copy }] : []),
    ...(offer ? [{ name: say ? 'say' : 'check', label: offerWords, icon: say ? 'translate' : 'learn', run: offer }] : []),
  ];
  const menu = ctx.touch && actions.length > 0;
  return (
    <>
    <Box className="h5-chat-user" data-pending={item.pending || undefined} data-last={row.lastUser || undefined} sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-end', minWidth: 0, ...SHOW_ACTS }}>
      {item.text || edit ? (
        <Box className="h5-chat-acts" sx={{ ...ACTS, mr: 0.5 }}>
          {edit ? <IconButton size="small" className="h5-chat-edit-message" {...named(t('Edit'))} onClick={edit} sx={SMALL}><Icon name="edit" size={14} /></IconButton> : null}
          {rewind ? <IconButton size="small" className="h5-chat-rewind-to" {...named(t('Rewind to here'))} onClick={rewind} sx={SMALL}><Icon name="undo" size={14} /></IconButton> : null}
          {fork ? <IconButton size="small" className="h5-chat-fork-from" {...named(t('Fork from here'))} onClick={fork} sx={SMALL}><Icon name="fork" size={14} /></IconButton> : null}
          {item.text ? <CopyButton className="h5-chat-copy-message" text={text} size={14} sx={SMALL} /> : null}
          {offer ? <IconButton size="small" className={say ? 'h5-chat-say-english' : 'h5-chat-check-mine'} {...named(t(offerWords))} onClick={offer} sx={SMALL}><Icon name={say ? 'translate' : 'learn'} size={14} /></IconButton> : null}
        </Box>
      ) : null}
      {done ? <Box component="span" role="status" sx={{ fontSize: 12, lineHeight: '28px', color: 'success.light', mr: 1, flex: '0 0 auto' }}>{t('Copied')}</Box> : null}
      {own && own.voice ? <Box component="span" role="img" className="h5-chat-spoken" {...named(t('Spoken'))} sx={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', height: 28, color: 'text.disabled', mr: 0.5 }}><Icon name="voice" size={12} /></Box> : null}
      {time ? <Box component="span" className="h5-chat-time" translate="no" sx={{ flex: '0 0 auto', fontSize: 12, lineHeight: '28px', color: 'text.disabled', mr: 1, whiteSpace: 'nowrap' }}>{time}</Box> : null}
      <Box className="h5-chat-bubble" {...(menu ? { role: 'button', tabIndex: 0, 'aria-haspopup': 'menu', onClick: open, onContextMenu: open, onKeyDown: event => { if (event.key === 'Enter' && event.target === event.currentTarget) open(event); } } : null)}
        sx={theme => ({
          position: 'relative', maxWidth: '85%', minWidth: 0, px: 1.25, py: 0.75, borderRadius: `${theme.chat.radius.message}px`, bgcolor: theme.chat.bubble, typography: 'chat',
          [TOUCH]: { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: -6, bottom: -6 } },
        })}>
        {item.images && item.pictures ? <Box sx={{ mb: item.text ? 0.75 : 0 }}><SentPictures id={item.id} pictures={item.pictures} source={index => ctx.pictureUrl(item.id, index)} /></Box> : null}
        {item.text ? <Box component="span" translate="no" sx={{ display: 'block', ...WRAP, '& a': { color: 'primary.main', position: 'relative', zIndex: 1, ...PRESS } }}>
          {/* The person's own words are plain text; only a link to a T-Agent page is one here. */}
          {splitAddresses(String(text || ''), { pagesOnly: true }).map((part, index) => (part.url
            // eslint-disable-next-line react/no-array-index-key
            ? <a key={index} href={part.url} target="_blank" rel="noopener noreferrer">{part.url}</a>
            : part.text))}
        </Box> : null}
        {item.images && !item.pictures ? <Box component="span" sx={{ display: 'block', color: 'text.secondary' }}>{imageWords(item.images)}</Box> : null}
      </Box>
      <MessageSheet open={Boolean(anchor)} onClose={close} actions={actions} />
    </Box>
    {checked ? <CheckBlock text={checked} explained={ctx.open.has(explainKey)} onExplain={() => ctx.toggle(explainKey)} onAsk={(check, written) => discussion.open({ about: 'mine', uid: check.uid, text: check.text || written, ok: check.ok, better: check.better, also: check.also, translation: check.kind === 'translation' })} /> : null}
    </>
  );
}

// "View changes" under the last answer of a turn that changed files: a row that opens the list; a file opens in the Editor. The counts are of the
// turn's edits. A turn that also ran commands may have changed files that no edit names.
function Changes({ row, ctx }) {
  const data = useMemo(() => JSON.parse(row.changes), [row.changes]);
  const key = `changes:${row.key}`;
  const open = ctx.open.has(key);
  const sum = part => data.files.reduce((total, file) => total + file[part], 0);
  const note = data.commands ? t('Some changes may not be listed') : undefined;
  const counts = (plus, minus) => (
    <Box component="span" translate="no" sx={{ typography: 'chatMono', flex: '0 0 auto' }}>
      <Box component="span" sx={{ color: 'success.light' }}>{`+${plus}`}</Box> <Box component="span" sx={{ color: 'error.light' }}>{`\u2212${minus}`}</Box>
    </Box>
  );
  return (
    <Box className="h5-chat-changes" sx={theme => ({ mt: 0.5, mb: 0.5, border: 1, borderColor: 'divider', borderRadius: `${theme.chat.radius.inner}px`, overflow: 'hidden' })}>
      <ButtonBase className="h5-chat-changes-head" aria-expanded={open} title={note} onClick={() => ctx.toggle(key)} sx={{ ...LINE, ...HOVER, borderRadius: 0, px: 1.5, ...CHAT_TEXT, [TOUCH]: { ...LINE[TOUCH], ...CHAT_TEXT[TOUCH] } }}>
        <Box component="span" sx={{ flex: '0 0 auto' }}>{t('View changes')}</Box>
        <Box component="span" sx={{ flex: '0 1 auto', fontSize: 12, color: 'text.secondary', ...ELLIPSIS }}>{data.files.length === 1 ? t('1 file') : tfill('{1} files', data.files.length)}</Box>
        {counts(sum('plus'), sum('minus'))}
        <Box component="span" sx={{ ml: 'auto', display: 'inline-flex' }}><Chevron open={open} /></Box>
      </ButtonBase>
      {open ? (
        <Box sx={{ borderTop: 1, borderColor: 'divider' }}>
          {data.files.map(file => (
            <ButtonBase key={file.path} className="h5-chat-changed" translate="no" title={file.path} onClick={() => ctx.openChange(file.path)} sx={{ ...LINE, ...HOVER, borderRadius: 0, px: 1.5, justifyContent: 'space-between' }}>
              {/* The end of a long path says more than its start. */}
              <Box component="span" translate="no" sx={{ typography: 'chatMono', color: 'primary.light', ...ELLIPSIS, direction: 'rtl' }}><bdi>{relativePath(file.path, ctx.cwd)}</bdi></Box>
              {counts(file.plus, file.minus)}
            </ButtonBase>
          ))}
          {note ? <Box sx={{ px: 1.5, py: 0.5, fontSize: 12, color: 'text.disabled' }}>{note}</Box> : null}
        </Box>
      ) : null}
    </Box>
  );
}

// "34s · 12.4k tokens · $0.09" of the last turn, when the server gave it.
const spentWords = spent => {
  const [time, used, cost] = String(spent).split(' ').map(Number);
  return [time ? tfill('Took {1}', duration(time, t)) : '', used ? tfill('{1} tokens', tokens(used)) : '', money(cost)].filter(Boolean).join(' · ');
};

// The last answer of a finished turn has Copy (the turn's text); the very last one of all shows it in a row with Retry and what the turn took. An
// older one takes no room for it: with a pointer the button shows on the answer while it is pointed at or has the focus, to touch a tap on the answer
// opens it. Reading help stands wherever Copy is offered and marks every answer row of the turn; the whole translation is offered in the same places, with the help on or off, and stands under the text.
function AnswerRow({ row, ctx }) {
  const item = row.item;
  const older = row.foot !== undefined && !row.lastFoot;
  const [anchor, open, close] = useMessageMenu(ctx.touch);
  const [text, setText] = useState(null); // the box of the answer's own text
  const help = useReadingHelp(row.help || null, row.foot);
  const translation = useTranslation(row.foot === undefined ? null : row.help, row.foot);
  const tap = useWordTap(help, text);
  // Tap or Option+click translation: it goes first; to touch it takes the taps on words, the word popover of reading help stays the pointer's.
  const turn = row.help || row.key;
  const translate = useTapTranslate(item.streaming ? null : text, turn, help, ctx.touch);
  const menu = older && ctx.touch;
  const click = event => {
    if (translate.onClick(event)) return;
    if (!translate.touchPress() && !event.altKey && tap.onTap(event)) return;
    if (menu && !pairs.onSentence(row.help, event)) open(event);
  };
  const whole = translation.can;
  // The whole translation stands with or without reading help: every answer row of the turn lights its English for it.
  const paired = useSyncExternalStore(translations.subscribe, () => translations.showing(row.help || ''));
  return (
    <Box className="h5-chat-answer" data-turn={turn} data-streaming={item.streaming || undefined} data-help={help.on || undefined} onClick={click} onMouseDown={translate.onMouseDown}
      onPointerDown={event => { tap.onPointerDown(event); translate.onPointerDown(event); }}
      {...(menu ? { tabIndex: 0, 'aria-haspopup': 'menu', onKeyDown: event => { if (event.key === 'Enter' && event.target === event.currentTarget) open(event); } } : null)}
      sx={{ position: 'relative', ...NO_GAP_PAINT, minWidth: 0, borderRadius: 1, outline: 'none', '&:focus-visible': { outline: 2, outlineColor: 'primary.main' }, ...SHOW_ACTS }}>
      <Box sx={{ position: 'relative', ...NO_GAP_PAINT, minWidth: 0 }}>
        {(help.on || paired) && text ? <SentenceLight turn={row.help} root={text} /> : null}
        {help.on && text ? <Marks root={text} help={help} /> : null}
        {text ? <TapLight root={text} /> : null}
        <Box ref={setText} className="h5-chat-answer-text" sx={{ position: 'relative', ...NO_GAP_PAINT, minWidth: 0, ...(help.on ? { cursor: 'pointer' } : null) }}>
          <Markdown text={item.text} />
        </Box>
      </Box>
      {help.on && text ? <WordPopover root={text} ask={ctx.learn} /> : null}
      {older && help.on ? <HelpLine help={help} onSetup={ctx.openTranslationSettings} onLearn={ctx.openLearn} /> : null}
      {whole ? <Translation translation={translation} onSetup={ctx.openTranslationSettings} touch={ctx.touch} Markdown={Markdown} /> : null}
      {row.changes ? <Changes row={row} ctx={ctx} /> : null}
      {older ? (
        <Box className="h5-chat-acts h5-chat-float" sx={{ ...ACTS, position: 'absolute', right: 0, bottom: -12, zIndex: 1, borderRadius: 1, bgcolor: theme => theme.chat.raised }}>
          <CopyButton className="h5-chat-copy-answer" text={row.foot} size={14} sx={SMALL} />
          {help.can ? <HelpIcon help={help} size={14} sx={SMALL} /> : null}
          {whole ? <TranslateButton translation={translation} size={14} sx={SMALL} /> : null}
        </Box>
      ) : null}
      {menu ? <MessageMenu anchor={anchor} onClose={close} actions={[
        { name: 'copy', label: 'Copy', icon: 'copy', run: () => { void copyText(row.foot); } },
        ...(help.can ? [{ name: 'help', label: help.on ? 'Hide reading help' : 'Reading help', icon: 'learn', run: help.toggle }] : []),
        ...(whole ? [{ name: 'translate', label: translation.label, icon: 'translate', run: translation.toggle }] : []),
      ]} /> : null}
      {row.lastFoot ? (
        <Box className="h5-chat-foot" sx={[{ display: 'flex', alignItems: 'center', gap: 0.5, ml: -0.75, minHeight: 32, [TOUCH]: { ml: -1, minHeight: 32, gap: 0, '& .MuiIconButton-root': { my: -0.5 } } }, SIDE_BY_SIDE]}>
          <CopyButton className="h5-chat-copy-answer" text={row.foot} size={16} />
          {help.can ? <HelpIcon help={help} /> : null}
          {row.retry ? <IconButton size="small" className="h5-chat-retry" {...named(t('Retry'))} onClick={() => ctx.retry(row.retry)} sx={{ color: 'text.secondary' }}><Icon name="reload" size={16} /></IconButton> : null}
          {whole ? <TranslateButton translation={translation} label="Whole translation" /> : null}
          {row.spent ? <Box component="span" className="h5-chat-spent" sx={{ typography: 'caption', color: 'text.disabled', ml: 'auto', pl: 1, ...ELLIPSIS }}>{spentWords(row.spent)}</Box> : null}
        </Box>
      ) : null}
      {row.lastFoot && help.can ? <HelpLine help={help} onSetup={ctx.openTranslationSettings} onLearn={ctx.openLearn} /> : null}
      {row.lastFoot && help.can && !ctx.touch ? <TapHint /> : null}
    </Box>
  );
}

// Where a fork began, and where the conversation was cut: a divider with one thing to tap.
const HISTORY_LINE = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1, py: 1, typography: 'caption', color: 'text.disabled', minWidth: 0 };
const HISTORY_RULE = { content: '""', flex: '1 1 16px', borderTop: 1, borderColor: 'divider' };
const HISTORY_BUTTON = { minWidth: 0, typography: 'caption', color: 'primary.main', borderRadius: 1, px: 0.5, minHeight: 24, '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main' }, [TOUCH]: { minHeight: 44, my: -1 } };

function RowBody({ row, ctx }) {
  const item = row.item;
  switch (row.type) {
    case 'user': return <UserRow row={row} ctx={ctx} />;
    case 'text': return <AnswerRow row={row} ctx={ctx} />;
    case 'terminal-only': return <TerminalOnly row={row} ctx={ctx} />;
    case 'shell': return <ShellRow row={row} ctx={ctx} />;
    case 'tool': return <ToolRow row={row} ctx={ctx} />;
    case 'fold': return <FoldRow row={row} ctx={ctx} />;
    case 'todos': return <TodosRow row={row} ctx={ctx} />;
    case 'result': return <ResultRow row={row} ctx={ctx} />;
    case 'browser': return <BrowserStepRow entry={JSON.parse(row.entry)} />;
    case 'decision': return <DecisionBlock decision={JSON.parse(row.decision)} actions={ctx.decide} />;
    case 'thinking': return <ThinkingRow row={row} ctx={ctx} />;
    case 'bg': return <BackgroundRow row={row} ctx={ctx} />;
    case 'bg-group': return <GroupRow row={row} ctx={ctx} />;
    case 'note': return (
      <Box className="h5-chat-note" sx={{ fontSize: 12, lineHeight: '20px', py: 0.5, color: item.tone === 'error' ? 'error.main' : 'text.secondary', ...WRAP }}>
        {item.raw ? <Box component="span" translate="no">{item.text}</Box> : t(item.text)}{item.detail ? <Box component="span" translate="no">{` · ${item.detail}`}</Box> : null}
      </Box>
    );
    case 'forked': return (
      <Box className="h5-chat-forked" sx={{ ...HISTORY_LINE, '&::before, &::after': HISTORY_RULE }}>
        <span>{t('Forked from')}</span>
        {row.from ? <ButtonBase className="h5-chat-forked-from" translate="no" onClick={() => ctx.openSession(row.from)} sx={{ ...HISTORY_BUTTON, ...ELLIPSIS }}>{row.title || t('Chat session')}</ButtonBase> : <Box component="span" translate="no" sx={ELLIPSIS}>{row.title || t('Chat session')}</Box>}
      </Box>
    );
    case 'rewound': return (
      <Box className="h5-chat-rewound" role="status" sx={{ ...HISTORY_LINE, '&::before, &::after': HISTORY_RULE }}>
        <span>{row.count === 1 ? t('Rewound \u00b7 1 message removed') : tfill('Rewound \u00b7 {1} messages removed', row.count)}</span>
        {row.kept ? <Box component="span" className="h5-chat-rewound-kept">{t('Files Claude changed stay as they are')}</Box> : null}
        <ButtonBase className="h5-chat-undo-rewind" onClick={ctx.undoRewind} sx={HISTORY_BUTTON}>{t(row.files ? 'Bring messages back' : 'Undo')}</ButtonBase>
      </Box>
    );
    case 'new-since': return (
      <Box className="h5-chat-new-since" sx={theme => ({ display: 'flex', alignItems: 'center', gap: 1, py: 1, fontSize: 12, color: theme.chat.pill.text, '&::before, &::after': { content: '""', flex: 1, borderTop: 1, borderColor: theme.chat.pill.text } })}>
        {tfill('New messages \u00b7 {1}', row.count)}
      </Box>
    );
    case 'divider': return (
      <Box className="h5-chat-divider" sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1, typography: 'caption', color: 'text.disabled', '&::before, &::after': { content: '""', flex: 1, borderTop: 1, borderColor: 'divider' } }}>
        {t(item.text)}
      </Box>
    );
    default: return null;
  }
}

// One row with its spacing inside (the list measures the box): more room where a new turn starts; what belongs to a sub-agent or an opened run stands
// behind a line. Drawn again only when something of it changed (toRows makes new row objects each time): an answer that streams redraws its own row.
const sameRow = (a, b) => a.ctx === b.ctx && Object.keys(b.row).length === Object.keys(a.row).length && Object.entries(b.row).every(([key, value]) => (key === 'tools' ? value.length === a.row.tools.length && value.every((tool, i) => tool === a.row.tools[i]) : value === a.row[key]));
// 12px before the person's message and 4px around an answer's text; the steps stand 6px from their neighbours, rows of an opened run touch.
const STEP_ROWS = new Set(['tool', 'thinking', 'fold', 'browser']);
const rowSpace = (row, side) => {
  if (row.type === 'user') return side === 'top' ? (row.turn ? 1.5 : 0.5) : 0.75;
  if (row.depth) return 0;
  if (row.type === 'bg' || row.type === 'bg-group') return 0.25;
  if (STEP_ROWS.has(row.type)) return 0.75;
  return 0.5;
};
export const ChatRow = memo(function ChatRow({ row, ctx }) {
  // A reply shown in full reads as any answer. What an opened line holds stands behind a rule, as do the lines of an opened group.
  const behind = row.depth || (row.bg && !row.full);
  const inner = (
    <Box sx={{ pt: rowSpace(row, 'top'), pb: rowSpace(row, 'bottom'), ml: row.depth ? `${6 + (row.depth - 1) * 16 + (row.bg ? 10 : 0)}px` : 0, ...(behind ? { pl: 1.5, borderLeft: 1, borderColor: 'divider' } : null) }} data-row={row.key} data-depth={row.depth || undefined} data-bg={row.bg || undefined} data-full={row.full || undefined}>
      <RowBody row={row} ctx={ctx} />
    </Box>
  );
  if (!row.grouped) return inner;
  return <Box className="h5-chat-grouped" sx={theme => ({ borderLeft: theme.chat.group.rule, borderColor: 'divider', pl: `${theme.chat.group.indent}px` })}>{inner}</Box>;
}, sameRow);
