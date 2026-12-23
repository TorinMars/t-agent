// The rows of the transcript of a Claude chat ("The look" in docs/design/claude-chat-page.md): no bubbles, no avatars, no times. A message has a `>` in
// a 16px gutter, an answer a small dot, a tool call one line. The sizes are the theme's `chat` and `chatMono` variants.
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import { t, tfill } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { PREVIEW_LINES, agentType, clip, duration, foldSummary, resultNote, toolDetail, toolLabel, toolSummary } from './chat-format.mjs';
import { copyText, renderChatMarkdown, useMarkdown } from './chat-markdown.mjs';

const GUTTER = 2; // 16px
const WRAP = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const ROW_X = { px: { xs: 1, sm: 1.5 } };
// What stands under a tool line: in touch input mode it moves up into the free lower part of the 44px line, which stays the thing that is tapped.
const UNDER = { [TOUCH]: { mt: -1.25, position: 'relative', pointerEvents: 'none' } };
// A line that is tapped: 24px on a computer, 44px in touch input mode (the text keeps its size).
const LINE = { display: 'flex', alignItems: 'center', justifyContent: 'flex-start', width: '100%', minWidth: 0, minHeight: 24, textAlign: 'left', [TOUCH]: { minHeight: 44 } };
const HOVER = { '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } }, '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -2 } };
const Gutter = ({ children, color = 'text.secondary', line = 20 }) => (
  <Box component="span" aria-hidden="true" sx={{ flex: `0 0 ${GUTTER * 8}px`, height: line, display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-start', color }}>{children}</Box>
);
export const Dot = ({ color }) => <Box component="span" sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: color }} />;

// The Markdown of an answer. Headings at most 15px bold, paragraphs 4px apart, tight lists, tables that wrap; a code block scrolls inside itself.
export const MARKDOWN_SX = {
  typography: 'chat', minWidth: 0, overflowWrap: 'anywhere',
  '& > :first-of-type': { mt: 0 }, '& > :last-child': { mb: 0 },
  '& p, & ul, & ol, & blockquote, & pre, & table, & .h5-chat-code': { my: 0.5 },
  '& h1, & h2, & h3, & h4, & h5, & h6': { fontSize: '14px', lineHeight: '20px', fontWeight: 700, mt: 1, mb: 0.5 },
  '& h1': { fontSize: '15px' },
  '& ul, & ol': { pl: 2.5 }, '& li': { my: 0 }, '& li > p': { my: 0 },
  '& a': { color: 'primary.main' },
  '& blockquote': { mx: 0, pl: 1, borderLeft: 2, borderColor: 'divider', color: 'text.secondary' },
  '& hr': { border: 0, borderTop: 1, borderColor: 'divider', my: 1 },
  '& code': { typography: 'chatMono', bgcolor: 'action.hover', borderRadius: 0.5, px: 0.5 },
  '& pre': { m: 0, p: 1, bgcolor: 'action.hover', borderRadius: 1, overflow: 'auto', typography: 'chatMono' },
  '& pre code': { bgcolor: 'transparent', p: 0 },
  // A wide table scrolls inside itself; words are not broken to squeeze it into a phone.
  '& table': { display: 'block', width: 'max-content', maxWidth: '100%', overflowX: 'auto', borderCollapse: 'collapse', typography: 'chat' },
  '& th, & td': { border: 1, borderColor: 'divider', px: 1, py: 0.25, textAlign: 'left', verticalAlign: 'top', overflowWrap: 'normal', wordBreak: 'normal' },
  '& th': { whiteSpace: 'nowrap' },
  '& .h5-chat-code': { position: 'relative' },
  '& .h5-chat-copy': {
    position: 'absolute', top: 2, right: 2, border: 0, borderRadius: 1, px: 1, minHeight: 20, cursor: 'pointer', color: 'text.secondary', bgcolor: 'background.paper',
    typography: 'caption', opacity: 0, [TOUCH]: { opacity: 0.9, minHeight: 32, minWidth: 44 },
  },
  '& .h5-chat-code:hover .h5-chat-copy, & .h5-chat-copy:focus-visible': { opacity: 1 },
  '& :is(.hljs-comment, .hljs-quote)': { color: '#a0afc4', fontStyle: 'italic' },
  '& :is(.hljs-keyword, .hljs-selector-tag, .hljs-literal)': { color: '#c5a5ff' },
  '& :is(.hljs-string, .hljs-regexp, .hljs-addition)': { color: '#a6d9a0' },
  '& :is(.hljs-number, .hljs-symbol, .hljs-attr, .hljs-variable)': { color: '#f1bd86' },
  '& :is(.hljs-title, .hljs-section)': { color: '#91caff' },
  '& :is(.hljs-built_in, .hljs-type, .hljs-meta)': { color: '#80d4d4' },
  '& :is(.hljs-tag, .hljs-name, .hljs-deletion)': { color: '#f29da8' },
};

export const Markdown = memo(function Markdown({ text }) {
  const highlight = useMarkdown();
  const html = useMemo(() => (highlight ? renderChatMarkdown(text, highlight, t('Copy')) : null), [text, highlight]);
  const click = event => {
    const button = event.target.closest && event.target.closest('.h5-chat-copy');
    if (!button) return;
    void copyText(button.nextElementSibling.textContent).then(ok => {
      button.textContent = t(ok ? 'Copied' : 'Copy failed');
      setTimeout(() => { button.textContent = t('Copy'); }, 1500);
    });
  };
  if (html === null) return <Box className="h5-chat-md" translate="no" sx={{ typography: 'chat', ...WRAP }}>{text}</Box>;
  // eslint-disable-next-line react/no-danger
  return <Box className="h5-chat-md" translate="no" onClick={click} sx={MARKDOWN_SX} dangerouslySetInnerHTML={{ __html: html }} />;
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
        {part.items.map(item => (item.raw ? item.raw : item.arg === undefined ? t(item.words) : tfill(item.words, item.arg))).join(' \u00B7 ')}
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
    <Box className="h5-chat-agent-result" sx={{ ...ROW_X }}>
      <Box sx={{ pl: GUTTER }}><Output text={result.text} expanded={more.has('out')} onMore={() => ctx.showMore(row.key, 'out')} color={result.error ? 'error.light' : undefined} /></Box>
    </Box>
  );
}

const statusColor = tool => (tool.status === 'done' ? 'success.main' : tool.status === 'error' ? 'error.main' : 'text.disabled');
const NOTE = { lines: '{1} lines', files: '{1} files' };
function ToolRow({ row, ctx }) {
  const tool = row.item;
  const summary = toolSummary(tool.name, tool.input, ctx.cwd);
  const note = resultNote(tool);
  const took = tool.startedAt && tool.endedAt ? duration(tool.endedAt - tool.startedAt) : '';
  const toggle = () => ctx.toggle(row.key);
  // A failed call shows its first lines without being opened: what follows the line the note already says.
  const failed = !row.open && tool.status === 'error' && tool.result ? tool.result.text.replace(/^(?:Error: )?Exit code \d+\n/, '').split('\n').slice(0, 3) : [];
  return (
    <Box className="h5-chat-tool" data-status={tool.status} data-open={row.open || undefined} sx={{ ...ROW_X }}>
      <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
        <ButtonBase className="h5-chat-tool-line" aria-expanded={row.open} onClick={toggle} sx={{ ...LINE, ...HOVER, flex: summary.path ? '0 0 auto' : '1 1 auto', width: 'auto', gap: 0 }}>
          <Gutter><Dot color={statusColor(tool)} /></Gutter>
          <Box component="span" translate="no" sx={{ typography: 'chatMono', fontWeight: 700, flex: '0 0 auto', mr: 1 }}>{toolLabel(tool.name)}</Box>
          {agentType(tool.name, tool.input) ? <Box component="span" className="h5-chat-agent-type" translate="no" sx={{ typography: 'caption', color: 'text.secondary', flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', mr: 1, ml: -0.5 }}>{`\u00B7 ${agentType(tool.name, tool.input)}`}</Box> : null}
          {summary.path ? null : <Box component="span" className="h5-chat-summary" translate="no" sx={{ typography: 'chatMono', color: 'text.secondary', flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary.text}</Box>}
        </ButtonBase>
        {summary.path ? (
          <>
            <ButtonBase className="h5-chat-path" title={summary.path} translate="no" onClick={() => ctx.openFile(summary.path)}
              sx={{ ...LINE, ...HOVER, width: 'auto', flex: '0 1 auto', typography: 'chatMono', color: 'primary.light', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', display: 'block', lineHeight: '24px', [TOUCH]: { minHeight: 44, lineHeight: '44px' }, direction: 'ltr' }}>
              {summary.text}
            </ButtonBase>
            <ButtonBase aria-hidden="true" tabIndex={-1} onClick={toggle} sx={{ flex: '1 1 0', minWidth: 8, alignSelf: 'stretch' }} />
          </>
        ) : null}
        {summary.plus || summary.minus ? (
          <Box component="span" sx={{ typography: 'chatMono', flex: '0 0 auto', ml: 1 }}>
            <Box component="span" sx={{ color: 'success.light' }}>+{summary.plus}</Box> <Box component="span" sx={{ color: 'error.light' }}>-{summary.minus}</Box>
          </Box>
        ) : null}
        {took ? <Box component="span" className="h5-chat-took" sx={{ typography: 'chatMono', color: 'text.disabled', flex: '0 0 auto', ml: 1 }}>{took}</Box> : null}
      </Box>
      {!row.open && note ? (
        <Box className="h5-chat-note-line" sx={{ ...UNDER, pl: GUTTER, typography: 'chatMono', color: note.kind === 'error' || note.kind === 'exit' ? 'error.light' : 'text.secondary', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {'⎿ '}{note.kind === 'exit' ? `${tfill('exit {1}', note.count)}: ${note.text}` : note.kind === 'error' ? note.text : tfill(NOTE[note.kind], note.count)}
        </Box>
      ) : null}
      {failed.length > 1 ? <Mono sx={{ pl: GUTTER, color: 'text.secondary', pointerEvents: 'none' }}>{failed.slice(1).join('\n')}</Mono> : null}
      {row.children && !row.open && tool.status !== 'running' ? <Box sx={{ pl: GUTTER, typography: 'chatMono', color: 'text.secondary' }}>{'⎿ '}{tfill('{1} steps of the sub-agent', row.children)}</Box> : null}
      {row.open ? (
        <Box className="h5-chat-detail" sx={{ pl: GUTTER, pb: 0.5 }}>
          <ToolDetail name={tool.name} input={tool.input} result={tool.result} more={ctx.more.get(row.key) || EMPTY} onMore={part => ctx.showMore(row.key, part)} />
        </Box>
      ) : null}
    </Box>
  );
}
const EMPTY = new Set();

function FoldRow({ row, ctx }) {
  return (
    <Box sx={ROW_X}>
      <ButtonBase className="h5-chat-fold" aria-expanded={row.open} onClick={() => ctx.toggle(row.key)} sx={{ ...LINE, ...HOVER }}>
        <Gutter><Dot color="success.main" /></Gutter>
        <Box component="span" sx={{ typography: 'chatMono', color: 'text.secondary', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {`${tfill('{1} tool calls', row.tools.length)} · ${foldSummary(row.tools)}`}
        </Box>
      </ButtonBase>
    </Box>
  );
}

function ThinkingRow({ row, ctx }) {
  const item = row.item;
  const label = item.streaming ? t('Thinking…') : item.at && item.doneAt && item.doneAt - item.at >= 1000 ? tfill('Thought for {1}', duration(item.doneAt - item.at)) : t('Thought');
  return (
    <Box sx={ROW_X}>
      <ButtonBase className="h5-chat-thinking" aria-expanded={row.open} onClick={() => ctx.toggle(row.key)} sx={{ ...LINE, ...HOVER }}>
        <Gutter color="text.disabled">✻</Gutter>
        <Box component="span" sx={{ typography: 'chat', color: 'text.disabled', fontStyle: 'italic' }}>{label}</Box>
      </ButtonBase>
      {row.open && item.text ? <Box translate="no" sx={{ pl: GUTTER, typography: 'chat', color: 'text.secondary', ...WRAP }}>{item.text}</Box> : null}
    </Box>
  );
}

function UserRow({ row, ctx }) {
  const item = row.item;
  const queued = row.type === 'queued';
  return (
    <Box className={queued ? 'h5-chat-queued' : 'h5-chat-user'} data-pending={item.pending || undefined} sx={{ ...ROW_X }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', bgcolor: 'action.hover', borderRadius: 1, mx: -0.5, px: 0.5, py: 0.25, opacity: queued ? 0.6 : 1 }}>
        <Gutter>{'>'}</Gutter>
        <Box sx={{ flex: '1 1 auto', minWidth: 0, typography: 'chat' }}>
          <Box component="span" translate="no" sx={{ display: 'block', ...WRAP }}>{item.text}</Box>
          {item.images ? <Box component="span" sx={{ display: 'block', color: 'text.secondary' }}>{tfill('{1} images', item.images)}</Box> : null}
          {queued ? <Box component="span" sx={{ typography: 'caption', color: 'text.secondary' }}>{t('Queued')}</Box> : null}
        </Box>
        {queued && row.removable ? (
          <Button size="small" className="h5-chat-take-back" onClick={() => ctx.takeBack(item.id)} sx={{ flex: '0 0 auto', minHeight: 20, py: 0, px: 0.5, typography: 'caption', [TOUCH]: { minHeight: 44 } }}>{t('Take back')}</Button>
        ) : null}
      </Box>
    </Box>
  );
}

function RowBody({ row, ctx }) {
  const item = row.item;
  switch (row.type) {
    case 'user': case 'queued': return <UserRow row={row} ctx={ctx} />;
    case 'text': return (
      <Box className="h5-chat-answer" data-streaming={item.streaming || undefined} sx={{ ...ROW_X, display: 'flex', alignItems: 'flex-start' }}>
        <Gutter color="text.primary"><Dot color="text.primary" /></Gutter>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Markdown text={item.text} />
        </Box>
      </Box>
    );
    case 'tool': return <ToolRow row={row} ctx={ctx} />;
    case 'fold': return <FoldRow row={row} ctx={ctx} />;
    case 'result': return <ResultRow row={row} ctx={ctx} />;
    case 'thinking': return <ThinkingRow row={row} ctx={ctx} />;
    case 'note': return (
      <Box className="h5-chat-note" sx={{ ...ROW_X, display: 'flex', typography: 'chat', color: item.tone === 'error' ? 'error.main' : 'text.secondary' }}>
        <Gutter color="inherit">·</Gutter>
        <Box sx={{ minWidth: 0, ...WRAP }}>{t(item.text)}{item.detail ? <Box component="span" translate="no">{` · ${item.detail}`}</Box> : null}</Box>
      </Box>
    );
    case 'divider': return (
      <Box className="h5-chat-divider" sx={{ ...ROW_X, display: 'flex', alignItems: 'center', gap: 1, typography: 'caption', color: 'text.disabled', '&::before, &::after': { content: '""', flex: 1, borderTop: 1, borderColor: 'divider' } }}>
        {t(item.text)}
      </Box>
    );
    default: return null;
  }
}

// One row with its spacing inside (the list measures the box): 8px before a new turn, 2px between the rows of one; sub-agent rows 16px further in.
// Drawn again only when something of it changed (toRows makes new row objects each time): an answer that streams redraws its own row, not the list.
const sameRow = (a, b) => a.ctx === b.ctx && Object.keys(b.row).length === Object.keys(a.row).length && Object.entries(b.row).every(([key, value]) => (key === 'tools' ? value.length === a.row.tools.length && value.every((tool, i) => tool === a.row.tools[i]) : value === a.row[key]));
export const ChatRow = memo(function ChatRow({ row, ctx }) {
  return (
    <Box sx={{ pt: row.turn ? 1 : 0.25, pl: row.depth * GUTTER }} data-row={row.key} data-depth={row.depth || undefined}>
      <RowBody row={row} ctx={ctx} />
    </Box>
  );
}, sameRow);
