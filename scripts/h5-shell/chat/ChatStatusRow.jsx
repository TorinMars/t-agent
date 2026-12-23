// The quiet row under a Claude chat's composer ("The status row" in docs/design/claude-chat-page.md): the working folder and its git branch at the
// left; the context ring, the model and the permission mode at the right. No surface of its own; `statusShape` says what a narrow row shortens.
import { useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { contextPercent, folderLabel, folderName, folderSplit, statusShape } from './chat-format.mjs';
import { ModeControl, Selector } from './ChatModelMenu.jsx';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

// The working folder; a tap opens the documents of the folder (and from there its files).
function Folder({ ui, cwd, short }) {
  if (!cwd) return null;
  // The folder's own name is the useful part: it stays whole while there is room for it, and what comes before it is cut.
  const [head, tail] = short ? ['', folderName(cwd)] : folderSplit(cwd);
  return (
    <ButtonBase id="h5-chat-folder" className="h5-chat-folder" aria-label={`${t('Working directory')} ${folderLabel(cwd)}`} title={folderLabel(cwd)} onClick={() => ui.actions.openDesign()}
      sx={{ flex: '0 1 auto', minWidth: 44, height: 28, gap: 0.5, px: 0.5, justifyContent: 'flex-start', borderRadius: 1, [TOUCH]: { height: 44 }, '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } } }}>
      <Box component="span" sx={{ display: 'inline-flex', flex: '0 0 auto' }}><Icon name="folder" size={14} /></Box>
      <Box component="span" translate="no" sx={{ display: 'flex', minWidth: 0, maxWidth: short ? 120 : 220, overflow: 'hidden', whiteSpace: 'nowrap' }}>
        {head ? <Box component="span" className="h5-chat-folder-head" sx={{ ...ELLIPSIS, flex: '0 1 auto', minWidth: head.length > 2 ? '1.5em' : 'auto' }}>{head}</Box> : null}
        <Box component="span" className="h5-chat-folder-name" sx={{ ...ELLIPSIS, flex: '0 0 auto', maxWidth: head ? 'calc(100% - 1.5em)' : '100%' }}>{tail}</Box>
      </Box>
    </ButtonBase>
  );
}

function Branch({ name, icon }) {
  if (!name) return null;
  const words = `${t('Git branch')} ${name}`;
  return (
    <Box component="span" className="h5-chat-branch" role="img" aria-label={words} title={words} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flex: icon ? '0 0 auto' : '0 1 auto', minWidth: icon ? 14 : 24, px: 0.5 }}>
      <Box component="span" sx={{ display: 'inline-flex', flex: '0 0 auto' }}><Icon name="branch" size={14} /></Box>
      {icon ? null : <Box component="span" translate="no" sx={{ ...ELLIPSIS, maxWidth: 200 }}>{name}</Box>}
    </Box>
  );
}

function ContextRing({ info }) {
  const percent = contextPercent(info);
  if (percent === null) return null;
  const words = tfill('{1} of the context used', `${percent}%`);
  return (
    <Box component="span" className="h5-chat-context-ring" role="img" aria-label={words} title={words} data-percent={percent} sx={{ flex: '0 0 auto', display: 'inline-flex' }}>
      <Box component="span" sx={theme => ({ width: '14px', height: '14px', borderRadius: '50%', background: `conic-gradient(${percent >= 80 ? theme.palette.warning.light : theme.palette.primary.main} ${percent}%, ${theme.chat.raised} 0)`, mask: 'radial-gradient(circle, transparent 3.5px, #000 4.5px)', WebkitMask: 'radial-gradient(circle, transparent 3.5px, #000 4.5px)' })} />
    </Box>
  );
}

export function ChatStatusRow({ ui, state }) {
  const chat = state.chatView;
  const row = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return undefined;
    const measure = () => setWidth(node.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [Boolean(chat)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!chat) return null;
  const info = chat.info || {};
  const shape = statusShape(width || (state.wide ? 760 : 360));
  const phone = !state.wide;
  return (
    <Box ref={row} className="h5-chat-statusrow" data-shape={`${shape.folder} ${shape.branch} ${shape.model} ${shape.mode}`}
      sx={theme => ({
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, width: '100%', maxWidth: theme.chat.column, height: 28, boxSizing: 'border-box', px: 0.5, mt: 0.25, mb: 0.5,
        fontSize: 12, color: 'text.secondary', [TOUCH]: { height: 36, mt: 0 },
      })}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: '0 1 auto', minWidth: 0 }}>
        <Folder ui={ui} cwd={info.cwd} short={shape.folder === 'short'} />
        <Branch name={info.branch} icon={shape.branch === 'icon'} />
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.5, flex: '0 1 auto', minWidth: 0 }}>
        <ContextRing info={info} />
        <Selector ui={ui} chat={chat} phone={phone} family={shape.model === 'family'} />
        <ModeControl ui={ui} chat={chat} phone={phone} icon={shape.mode === 'icon'} />
      </Box>
    </Box>
  );
}
