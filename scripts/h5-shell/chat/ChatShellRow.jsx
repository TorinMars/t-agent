// A `!` command of the person in a Claude chat ("Shell commands" in docs/design/claude-chat-commands.md): the command in a bar with the shell mark, then its
// output behind a rule at the left, the first lines with "Show all N lines". A running one shows its time and Stop.
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { CHAT_TEXT, TOUCH } from '../theme.mjs';
import { duration } from './chat-format.mjs';
import { Since } from './Since.jsx';

const SHOWN = 5; // the lines shown before "Show all"
const outputOf = item => [item.stdout, item.stderr].filter(Boolean).join('\n');

export function ShellRow({ row, ctx }) {
  const item = row.item;
  const running = item.status === 'running';
  const output = outputOf(item);
  const lines = output ? output.split('\n') : [];
  const all = ctx.more.get(row.key)?.has('out');
  const failed = item.stopped || item.timedOut || Boolean(item.exitCode);
  const note = item.stopped ? t('Stopped') : item.timedOut ? t('Timed out') : item.exitCode ? tfill('exit {1}', item.exitCode) : item.durationMs !== undefined && item.durationMs !== null ? duration(item.durationMs, t) : '';
  return (
    <Box className="h5-chat-shell" data-state={running ? 'running' : failed ? 'failed' : 'done'} sx={{ py: 0.5 }}>
      {item.command ? (
        <Box className="h5-chat-shell-command" sx={theme => ({ display: 'flex', alignItems: 'center', gap: 1, minHeight: 32, pl: 1.5, pr: 0.5, borderRadius: `${theme.chat.radius.message}px`, bgcolor: theme.chat.bubble, typography: 'chatMono', [TOUCH]: { minHeight: 44 } })}>
          <Box component="span" aria-hidden="true" sx={theme => ({ color: theme.chat.shell.mark, fontWeight: 700 })}>!</Box>
          <Box component="span" translate="no" sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', py: 0.75 }}>{item.command}</Box>
          {running ? (
            <>
              <Box component="span" role="status" sx={{ flex: '0 0 auto', fontSize: 12, color: 'text.disabled' }}>{t('Running')} <Since at={item.at} sx={{ fontSize: 12 }} /></Box>
              <Button size="small" color="error" className="h5-chat-shell-stop" onClick={() => ctx.stopShell(item.id)} sx={{ flex: '0 0 auto', minWidth: 0, [TOUCH]: { minHeight: 44 } }}>{t('Stop')}</Button>
            </>
          ) : (
            <>
              <Box component="span" translate="no" sx={{ flex: '0 0 auto', fontSize: 12, color: failed ? 'error.main' : 'text.disabled' }}>{note}</Box>
              <IconButton size="small" className="h5-chat-shell-copy" {...named(t('Copy output'))} disabled={!output} onClick={() => ctx.copy(output)} sx={{ flex: '0 0 auto', color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}><Icon name="copy" size={16} /></IconButton>
            </>
          )}
        </Box>
      ) : null}
      {lines.length ? (
        <>
          <Box component="pre" className="h5-chat-shell-output" translate="no" sx={theme => ({ m: 0, mt: 0.5, ml: 1.5, pl: 1.25, borderLeft: `${theme.chat.shell.rule}px solid`, borderColor: 'divider', typography: 'chatMono', lineHeight: '18px', color: 'text.secondary', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' })}>
            {(all ? lines : lines.slice(0, SHOWN)).join('\n')}
          </Box>
          {!all && lines.length > SHOWN ? <Button size="small" className="h5-chat-shell-all" onClick={() => ctx.showMore(row.key, 'out')} sx={{ ml: 0.75, [TOUCH]: { minHeight: 44 } }}>{tfill('Show all {1} lines', lines.length)}</Button> : null}
        </>
      ) : null}
      {item.truncated ? <Box sx={{ ml: 2.75, fontSize: 12, color: 'text.disabled' }}>{t('The output was cut')}</Box> : null}
    </Box>
  );
}

// A command that needs Claude Code's terminal screen ("Command screens" in docs/design/claude-chat-commands.md).
export function TerminalOnly({ row, ctx }) {
  const command = row.item.command;
  return (
    <Box className="h5-chat-terminal-only" sx={{ ...CHAT_TEXT, display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 0.5, py: 0.5, color: 'text.secondary' }}>
      <span><Box component="code" translate="no" sx={{ typography: 'chatMono' }}>{command}</Box> {t('needs the terminal screen.')}</span>
      <Button size="small" className="h5-chat-open-terminal" onClick={() => ctx.openTerminal(command)} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Open in terminal view')}</Button>
    </Box>
  );
}
