// The screen of a command in a chat ("Command screens" in docs/design/claude-chat-commands.md): on a computer a panel at the right, as wide as the side
// panel and in its place; on a phone a bottom sheet. This file also has the rows the screens are made of.
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import Portal from '@mui/material/Portal';
import { useTheme } from '@mui/material/styles';
import { BottomSheet } from '../BottomSheet.jsx';
import { named, t } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { errorSentence } from './chat-api.mjs';
import { ConfigScreen, HooksScreen, LoginScreen, MemoryScreen, PermissionsScreen, StatusScreen } from './ChatCommandScreens.jsx';
import { McpScreen } from './ChatMcp.jsx';
import { useOver, useSidePanelEscape } from './ChatPanel.jsx';

// Read when a screen is drawn: the screens' files import the rows of this one.
const screens = () => ({
  mcp: ['MCP servers', McpScreen], permissions: ['Permissions', PermissionsScreen], hooks: ['Hooks', HooksScreen], memory: ['Memory', MemoryScreen],
  status: ['Status', StatusScreen], config: ['Claude Code settings', ConfigScreen], login: ['Sign in to Claude', LoginScreen],
});

export const ROW = { display: 'flex', alignItems: 'center', gap: 1.25, width: '100%', minHeight: 32, px: 1.5, py: 0.5, boxSizing: 'border-box', textAlign: 'left', fontSize: 13, borderBottom: 1, borderColor: 'divider', [TOUCH]: { minHeight: 44 } };
export const SUB = { display: 'block', fontSize: 11, lineHeight: '15px', color: 'text.disabled', overflowWrap: 'anywhere' };

export const Group = ({ children }) => <Box className="h5-chat-screen-group" sx={{ px: 1.5, pt: 1.25, pb: 0.5, fontSize: 11, color: 'text.disabled' }}>{children}</Box>;
export const Hint = ({ children }) => <Box sx={{ px: 1.5, py: 1, fontSize: 12, lineHeight: '18px', color: 'text.secondary' }}>{children}</Box>;
// The text buttons under an input or a detail.
export const Actions = ({ children, sx }) => <Box sx={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 0.5, pt: 0.5, '& button': { [TOUCH]: { minHeight: 44 } }, ...sx }}>{children}</Box>;
// A row's words: the name and, dim, one line under it.
export const Words = ({ name, sub, mono = false }) => (
  <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>
    <Box component="span" translate="no" sx={mono ? { display: 'block', typography: 'chatMono', fontSize: 12, overflowWrap: 'anywhere' } : { display: 'block', overflowWrap: 'anywhere' }}>{name}</Box>
    {sub ? <Box component="span" sx={SUB}>{sub}</Box> : null}
  </Box>
);
export const Row = ({ onClick, children, ...props }) => (onClick
  ? <ButtonBase className="h5-chat-screen-row" onClick={onClick} {...props} sx={[ROW, ...(props.sx ? [props.sx] : [])]}>{children}</ButtonBase>
  : <Box className="h5-chat-screen-row" {...props} sx={[ROW, ...(props.sx ? [props.sx] : [])]}>{children}</Box>);

// What a screen reads from the server: { data, error, reload, set }.
export function useLoad(load) {
  const [state, setState] = useState({ data: null, error: '' });
  const reload = useCallback(() => load().then(data => setState({ data, error: '' }), error => setState(was => ({ ...was, error: errorSentence(error) }))), [load]);
  useEffect(() => { void reload(); }, [reload]);
  const set = useCallback(data => setState({ data, error: '' }), []);
  return { ...state, reload, set };
}
export function Loaded({ state, children }) {
  if (state.data) return children(state.data);
  if (!state.error) return <Hint>{t('Loading…')}</Hint>;
  return (
    <Box sx={{ px: 1.5, py: 1 }}>
      <Box role="alert" sx={{ fontSize: 12, color: 'error.light', overflowWrap: 'anywhere' }}>{state.error}</Box>
      <Actions><Button size="small" className="h5-chat-screen-retry" onClick={() => void state.reload()}>{t('Retry')}</Button></Actions>
    </Box>
  );
}

function Head({ title, onClose, height }) {
  return (
    <Box data-window-drag sx={{ flex: '0 0 auto', height, display: 'flex', alignItems: 'center', pl: 1.5, pr: 0.5, borderBottom: 1, borderColor: 'divider' }}>
      <Box component="b" sx={{ flex: '1 1 auto', minWidth: 0, fontSize: 14, fontWeight: 500 }}>{t(title)}</Box>
      <IconButton id="h5-chat-screen-close" {...named(t('Close'))} onClick={onClose} sx={{ color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}><Icon name="close" size={18} /></IconButton>
    </Box>
  );
}
const BODY = { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 1.5 };

export function ChatScreen({ screen, phone, onClose, ...props }) {
  const { side, sideRoom } = useTheme().chat;
  const found = screen ? screens()[screen] : null;
  const open = Boolean(found);
  const over = useOver(open && !phone, side, sideRoom);
  useSidePanelEscape(open && !phone, onClose, 'aside#h5-chat-screen');
  const beside = open && !phone && !over;
  useLayoutEffect(() => {
    if (!beside) return undefined;
    document.documentElement.setAttribute('data-chat-panel', '');
    return () => document.documentElement.removeAttribute('data-chat-panel');
  }, [beside]);
  if (!open) return null;
  const [title, Screen] = found;
  const body = <Box className="h5-chat-screen-body" sx={BODY}><Screen key={screen} onClose={onClose} {...props} /></Box>;
  if (phone) {
    return (
      <BottomSheet open onClose={onClose} slotProps={{ paper: { id: 'h5-chat-screen', className: 'h5-chat-screen', role: 'dialog', 'aria-label': t(title), 'data-screen': screen, sx: theme => ({ maxHeight: '82dvh', display: 'flex', flexDirection: 'column', bgcolor: theme.chat.code, backgroundImage: 'none', pb: 'env(safe-area-inset-bottom)' }) } }}>
        <Head title={title} onClose={onClose} height={48} />
        {body}
      </BottomSheet>
    );
  }
  return (
    <Portal>
      <Box component="aside" id="h5-chat-screen" className="h5-chat-screen" aria-label={t(title)} data-screen={screen}
        sx={theme => ({ position: 'fixed', top: over ? over.top : 0, right: 0, bottom: 0, width: theme.chat.side, zIndex: theme.zIndex.appBar - 1, display: 'flex', flexDirection: 'column', bgcolor: theme.chat.code, borderLeft: 1, borderColor: 'divider', color: 'text.primary', ...(over ? { boxShadow: theme.shadows[8] } : null) })}>
        <Head title={title} onClose={onClose} height={40} />
        {body}
      </Box>
    </Portal>
  );
}
