// The MCP servers of a chat's folder ("MCP servers" in docs/design/claude-chat-commands.md): state, reconnect, on or off, sign in.
import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Link from '@mui/material/Link';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import { named, t, tfill } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { errorSentence } from './chat-api.mjs';
import { Actions, Group, Hint, Loaded, ROW, Words, useLoad } from './ChatScreen.jsx';

const DOT_COLOR = { connected: 'success.light', failed: 'error.light', 'needs-auth': 'warning.main', pending: 'info.light' };
const SCOPE = { project: 'Project', user: 'User', local: 'Local', managed: 'Managed', claudeai: 'claude.ai' };
const POLL_MS = 1500;
const POLLS = 20;

const originOf = server => (server.from === 'tagent' ? t('Added by T-Agent')
  : [SCOPE[server.from] ? t(SCOPE[server.from]) : server.from, server.from === 'project' ? '.mcp.json' : '', server.transport].filter(Boolean).join(' \u00b7 '));
const stateOf = server => (server.status === 'connected' ? `${server.tools.length} ${t(server.tools.length === 1 ? 'tool' : 'tools')}`
  : server.status === 'needs-auth' ? t('Needs sign-in') : server.status === 'failed' ? t('Failed') : server.status === 'disabled' ? t('Off') : t('Connecting…'));

function SignIn({ server, api, done, notify }) {
  const [url, setUrl] = useState('');
  const [back, setBack] = useState('');
  const [busy, setBusy] = useState(false);
  const run = work => { setBusy(true); work().catch(error => notify(errorSentence(error))).finally(() => setBusy(false)); };
  const start = () => run(async () => {
    const answer = await api.mcpDo(server.name, 'signin');
    if (answer.done) { done(answer); return; }
    setUrl(answer.url);
    const opened = window.open(answer.url, '_blank');
    if (opened) { opened.opener = null; notify(t('Sign-in page opened on this device')); }
  });
  const finish = () => {
    if (!back.trim()) { notify(t('Paste the address first')); return; }
    run(async () => done(await api.mcpDo(server.name, 'callback', { url: back.trim() })));
  };
  if (!url) return <Actions><Button size="small" className="h5-chat-mcp-signin" disabled={busy} onClick={start}>{t('Sign in')}</Button></Actions>;
  return (
    <>
      <Box>{t('Sign in on the page that opened. It then goes to a localhost address that cannot load on this device: copy that address and paste it here.')}</Box>
      <Link href={url} target="_blank" rel="noopener noreferrer" className="h5-chat-mcp-open" sx={{ display: 'inline-block', py: 0.5 }}>{t('Open the sign-in page')}</Link>
      <TextField size="small" fullWidth className="h5-chat-mcp-address" value={back} onChange={event => setBack(event.target.value)} placeholder="http://localhost:…/callback?code=…"
        slotProps={{ htmlInput: { 'aria-label': t('The address to paste'), autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } }} />
      <Actions>
        <Button size="small" className="h5-chat-mcp-finish" disabled={busy} onClick={finish}>{t('Finish sign-in')}</Button>
        <Button size="small" className="h5-chat-mcp-cancel" onClick={() => { setUrl(''); setBack(''); }}>{t('Cancel')}</Button>
      </Actions>
    </>
  );
}

export function McpScreen({ controller }) {
  const api = controller.api;
  const load = useCallback(() => api.mcp(), [api]);
  const state = useLoad(load);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState('');
  const [polls, setPolls] = useState(0);
  const notify = controller.notify;
  // A server that is still connecting is read again for a while.
  const connecting = Boolean(state.data && state.data.servers.some(server => server.status === 'pending'));
  const { reload } = state;
  useEffect(() => {
    if (!connecting || polls >= POLLS) return undefined;
    const timer = setTimeout(() => { setPolls(count => count + 1); void reload(); }, POLL_MS);
    return () => clearTimeout(timer);
  }, [connecting, polls, reload, state.data]);
  const act = (server, action, body) => {
    setBusy(server.name);
    setPolls(0);
    api.mcpDo(server.name, action, body).then(state.set, error => {
      notify(action === 'reconnect' ? tfill('Still failing: {1}', errorSentence(error)) : errorSentence(error));
      return reload();
    }).finally(() => setBusy(''));
  };
  return (
    <Loaded state={state}>{data => (
      <>
        <Group>{t('In this folder')}</Group>
        {data.servers.map(server => {
          const shown = open === server.name;
          return (
            <Box key={server.name} className="h5-chat-mcp-server" data-status={server.status} sx={{ borderBottom: 1, borderColor: 'divider' }}>
              <Box sx={{ ...ROW, borderBottom: 0, py: 0, pr: 1 }}>
                <ButtonBase className="h5-chat-mcp-row" aria-expanded={shown} onClick={() => setOpen(shown ? null : server.name)} sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 1.25, textAlign: 'left', fontSize: 13, minHeight: 36, py: 0.5, [TOUCH]: { minHeight: 44 } }}>
                  <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', width: 8, height: 8, borderRadius: '50%', boxSizing: 'border-box', ...(server.status === 'disabled' ? { border: 1, borderColor: 'text.disabled' } : { bgcolor: DOT_COLOR[server.status] || 'text.disabled' }) }} />
                  <Words name={server.name} sub={originOf(server)} />
                  <Box component="span" className="h5-chat-mcp-state" sx={{ flex: '0 0 auto', fontSize: 12, color: server.status === 'failed' ? 'error.light' : server.status === 'needs-auth' ? 'warning.main' : 'text.secondary' }}>{stateOf(server)}</Box>
                </ButtonBase>
                <Switch size="small" className="h5-chat-mcp-switch" checked={server.status !== 'disabled'} disabled={busy === server.name} onChange={(_, enabled) => act(server, 'toggle', { enabled })} slotProps={{ input: named(server.name) }} />
              </Box>
              {shown ? (
                <Box className="h5-chat-mcp-detail" sx={{ pl: 3.75, pr: 1.5, pb: 1, fontSize: 12, lineHeight: '18px', color: 'text.secondary' }}>
                  {server.status === 'failed' && server.error ? <Box translate="no" sx={{ typography: 'chatMono', fontSize: 12, color: 'error.light', overflowWrap: 'anywhere' }}>{server.error}</Box> : null}
                  {server.status === 'connected' && server.tools.length ? <Box translate="no" sx={{ overflowWrap: 'anywhere' }}>{server.tools.join(', ')}</Box> : null}
                  {server.status === 'disabled' ? <Box>{t('Turned off for this folder.')}</Box> : null}
                  {server.status === 'needs-auth' ? <SignIn server={server} api={api} done={state.set} notify={notify} /> : null}
                  {server.status === 'connected' || server.status === 'failed' ? <Actions><Button size="small" className="h5-chat-mcp-reconnect" disabled={busy === server.name} onClick={() => act(server, 'reconnect')}>{t('Reconnect')}</Button></Actions> : null}
                </Box>
              ) : null}
            </Box>
          );
        })}
        {!data.servers.length ? <Hint>{t('No MCP server')}</Hint> : null}
        <Hint>{t('Turning a server off applies to this folder, also in the terminal view. To add one, type !claude mcp add …')}</Hint>
      </>
    )}</Loaded>
  );
}
