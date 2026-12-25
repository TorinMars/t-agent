// The parts of a Claude chat's composer that are not the page's own input box ("The composer" in docs/design/claude-chat-page.md): the tools' menu (with
// the commands; the classic composer opens it with its plus, the input row with its own plus and a right click), what typing "/" offers and taking the suggested next message.
// Also the suggestion chips under an empty chat's composer. A lazy part (lazy-screens.jsx). shell-core.mjs is
// imported only to keep the first screen's modules in one shared chunk.
import './shell-core.mjs';
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Popper from '@mui/material/Popper';
import { named, t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { VOICE_SHORTCUT_LABEL } from './input-block.mjs';
import { commandsFor } from './commands.mjs';
import { orderCommands, usesFor } from './command-recency.mjs';
import { contextPercent, tokens } from './chat/chat-format.mjs';
import { ModeMenu } from './chat/ChatModelMenu.jsx';
import { useBackSurface } from './use-back-surface.mjs';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const TOOL = { flex: '0 0 auto', width: 36, height: 36, mb: '3px', color: 'text.secondary', [TOUCH]: { width: 44, height: 44, my: '-1px' } };
const ITEM = { fontSize: 14, [TOUCH]: { minHeight: 48 } }; // with a pointer the theme's dense rows
const NOTE = { px: 2, pb: 0.75, fontSize: 12, lineHeight: '18px', color: 'text.disabled' };
// `line`: the chat has the input row (Terminal.jsx `BottomArea`): the menu is the row's (where it opens, how it closes, its voice action), and on a touch screen
// it never opens: the tools are in the floating window "Keys and tools", which opens the commands list through `ui.actions.openChatCommands`.
function Tools({ ui, state, info, onMenu, line = null }) {
  const [anchor, setAnchor] = useState(null);
  const [commands, setCommands] = useState(null); // the element the commands list opens at
  const [modes, setModes] = useState(null); // the element the permission modes open at
  const close = () => { setAnchor(null); if (line) line.close(); };
  const inRow = Boolean(line);
  const plus = () => document.getElementById(inRow ? 'h5-line-tools' : 'h5-chat-plus');
  useEffect(() => {
    if (!inRow) return undefined;
    ui.actions.openChatCommands = () => setCommands(document.getElementById('h5-line-tools'));
    return () => { delete ui.actions.openChatCommands; };
  }, [ui, inRow]);
  const run = action => () => { close(); setTimeout(action, 0); };
  // A phone's status line says the mode only when it is not the default one.
  const hiddenMode = !inRow && !state.wide && (info.permission_mode || 'default') === 'default';
  const pointer = state.input === 'pointer';
  const percent = contextPercent(info);
  const item = (id, icon, label, props, hint = '') => (
    <MenuItem key={id} id={id} sx={ITEM} {...props}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon><ListItemText>{t(label)}</ListItemText>
      {hint ? <Box component="span" aria-hidden="true" sx={{ ml: 'auto', pl: 3, color: 'text.disabled', typography: 'caption' }}>{hint}</Box> : null}
    </MenuItem>
  );
  return (
    <>
      {inRow ? null : <IconButton id="h5-chat-plus" {...named(t('Add files and tools'))} aria-haspopup="menu" aria-expanded={anchor ? 'true' : 'false'} onClick={event => setAnchor(event.currentTarget)} sx={{ ...TOOL, order: -1 }}>
        <Icon name="add" size={20} />
      </IconButton>}
      <Menu id="h5-chat-plus-menu" keepMounted anchorEl={anchor} open={inRow ? Boolean(line.at) : Boolean(anchor)} onClose={close} anchorOrigin={{ vertical: 'top', horizontal: 'left' }} transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        anchorReference={inRow ? 'anchorPosition' : 'anchorEl'} anchorPosition={inRow && line.at ? line.at : undefined}
        onContextMenu={inRow ? event => { event.preventDefault(); event.stopPropagation(); close(); } : undefined}
        slotProps={{ paper: { sx: { minWidth: inRow ? 336 : 240, maxWidth: 'calc(100vw - 16px)' } }, list: { 'aria-label': t('Add files and tools'), dense: pointer } }}>
        {/* A phone's one tap to the other view is a key of the terminal's tool row; a chat has no such row and its header no room, so it is here. */}
        {state.viewSwitch && !state.wide && !inRow ? item('h5-chat-to-terminal', 'terminalKeyboard', 'Switch to terminal', { disabled: Boolean(state.viewSwitch.off || state.viewBusy), onClick: run(() => ui.actions.viewSwitch('terminal')) }) : null}
        {/* A label of the page's own file input: the finger taps it and the picker opens natively, also in iOS WebKit. */}
        {item('h5-chat-add-image', 'image', 'Upload image or file', { component: 'label', htmlFor: 'h5-image-picker', onClick: close })}
        {inRow && !document.documentElement.hasAttribute('data-voice-off') ? item('h5-line-voice', 'voice', line.recording ? 'Stop voice input' : 'Voice input', { onClick: run(line.voice) }, VOICE_SHORTCUT_LABEL) : null}
        {item('h5-chat-commands', 'slash', 'Commands', { onClick: run(() => setCommands(plus())) })}
        {item('h5-chat-add-commands', 'commands', 'Saved commands', { onClick: run(() => onMenu(true, inRow ? null : plus())) })}
        {item('h5-chat-add-docs', 'designDoc', 'Docs', { onClick: run(() => ui.actions.openDesign()) })}
        {/* With a pointer only: in touch input mode Recent sessions is the swipe up from the composer (and the header's title), as in a terminal. */}
        {pointer ? item('h5-chat-add-recent', 'cycleSessions', 'Recent sessions', { onClick: run(() => ui.actions.pressSwitcher()) }) : null}
        {/* A status line with no room for the model leaves it out (ChatStatusRow.jsx): its sheet opens from here then. */}
        {anchor && document.querySelector('.h5-chat-statusrow[data-drop~="model"]') ? item('h5-chat-add-model', 'chatSession', 'Model and effort', { onClick: run(() => document.getElementById('h5-chat-selector')?.click()) }) : null}
        {hiddenMode ? item('h5-chat-add-mode', 'shield', 'Permission mode', { onClick: run(() => setModes(plus())) }) : null}
        {pointer ? item('h5-attention', 'attention', 'Attention', { 'data-action': 'attention', onClick: run(() => ui.actions.toggleAttention()) }) : null}
        <Divider />
        {item('h5-translate-button', 'send', 'Translate and send', { disabled: state.translating, onClick: run(() => ui.actions.translateDraft()) })}
        <Divider />
        <Box component="li" role="none" className="h5-chat-context-line" sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, px: 2, py: 0.5, typography: 'caption', color: 'text.secondary' }}>
          <span>{t('Context')}</span>
          <span>{percent === null ? t('Not known yet') : `${tfill('{1} used', `${percent}%`)} · ${tokens(info.context.used)} / ${tokens(info.context.total)}`}</span>
        </Box>
      </Menu>
      <Commands ui={ui} anchor={commands} onClose={() => setCommands(null)} />
      <ModeMenu ui={ui} info={info} phone={!state.wide} anchor={modes} onClose={() => setModes(null)} />
    </>
  );
}

function Commands({ ui, anchor, onClose }) {
  const [list, setList] = useState(null); // null while it is read
  useEffect(() => {
    if (!anchor) return;
    setList(null);
    void ui.actions.chatCommands().then(setList);
  }, [anchor, ui]);
  const insert = text => () => { onClose(); setTimeout(() => ui.actions.insertIntoDraft(text), 0); };
  return (
    <>
      <Menu id="h5-chat-slash-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={onClose} anchorOrigin={{ vertical: 'top', horizontal: 'left' }} transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { width: 320, maxHeight: '50dvh' } }, list: { dense: true, 'aria-label': t('Commands and mentions') } }}>
        <MenuItem className="h5-chat-mention" onClick={insert('@')} sx={ITEM}>{t('Mention a file (@)')}</MenuItem>
        <Divider />
        {list === null ? <Box sx={NOTE}>{t('Loading…')}</Box> : null}
        {list && !list.length ? <Box sx={NOTE}>{t('No commands')}</Box> : null}
        {(list || []).map(command => (
          <MenuItem key={command.name} className="h5-chat-command" onClick={insert(`/${command.name} `)} sx={{ ...ITEM, display: 'block' }} translate="no">
            <Box sx={{ typography: 'chatMono', ...ELLIPSIS }}>{`/${command.name}`}</Box>
            {command.description ? <Box sx={{ fontSize: 12, color: 'text.secondary', ...ELLIPSIS }}>{command.description}</Box> : null}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

const box = () => document.getElementById('h5-translate-input');
const SLASH = /^\/\S*$/;

// Typing "/" at the start of the box offers the commands that begin like that, above the composer. The focus and the keyboard stay in the box: Up and
// Down move, Tab takes the marked one (Enter too once it was moved to), Escape puts the list away until the box starts anew.
function SlashSuggest({ ui }) {
  const [typed, setTyped] = useState(null); // the box's text while it is a command being typed
  const [list, setList] = useState([]);
  const [mark, setMark] = useState(0);
  const moved = useRef(false);
  const off = useRef(false);
  const read = useRef(false);
  useEffect(() => {
    const input = box();
    if (!input) return undefined;
    const change = () => {
      const value = input.value;
      if (!SLASH.test(value)) { off.current = false; read.current = false; setTyped(null); return; }
      if (!read.current) { read.current = true; void ui.actions.chatCommands().then(setList); }
      moved.current = false;
      setMark(0);
      setTyped(off.current ? null : value);
    };
    const leave = () => setTyped(null);
    input.addEventListener('input', change);
    input.addEventListener('blur', leave);
    input.addEventListener('focus', change);
    return () => { input.removeEventListener('input', change); input.removeEventListener('blur', leave); input.removeEventListener('focus', change); };
  }, [ui]);
  const found = typed === null ? [] : list.filter(command => `/${command.name}`.startsWith(typed)).slice(0, 8);
  const open = found.length > 0;
  const take = command => {
    const input = box();
    input.setSelectionRange(0, input.value.length);
    ui.actions.insertIntoDraft(`/${command.name} `);
    setTyped(null);
  };
  useEffect(() => {
    if (!open) return undefined;
    const key = event => {
      if (event.target !== box() || event.isComposing) return;
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step) { moved.current = true; setMark(was => (was + step + found.length) % found.length); }
      else if ((event.key === 'Tab' && !event.shiftKey) || (event.key === 'Enter' && moved.current)) take(found[Math.min(mark, found.length - 1)]);
      else if (event.key === 'Escape') { off.current = true; setTyped(null); }
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  });
  useBackSurface(open, () => { off.current = true; setTyped(null); }); // as Escape does: the list stays away until the box starts anew
  if (!open) return null;
  return (
    <Popper open anchorEl={box().closest('#h5-bottom[data-block="chat"] .h5-composer') || box().closest('#h5-bottom[data-block] #h5-translate') || box().closest('.h5-composer')} placement="top-start" sx={{ zIndex: theme => theme.zIndex.modal }}>
      <Paper id="h5-chat-slash-suggest" role="listbox" aria-label={t('Commands')} elevation={8} onMouseDown={event => event.preventDefault()} sx={theme => ({ width: 320, maxWidth: 'calc(100vw - 16px)', maxHeight: '40dvh', overflowY: 'auto', mb: 0.5, py: 0.5, borderRadius: `${theme.chat.radius.card}px` })}>
        {found.map((command, index) => (
          <ButtonBase key={command.name} role="option" aria-selected={index === mark} className="h5-chat-suggest" translate="no" onClick={() => take(command)}
            sx={{ display: 'block', width: '100%', textAlign: 'left', px: 2, py: 0.5, minHeight: 36, bgcolor: index === mark ? 'action.selected' : 'transparent', [TOUCH]: { minHeight: 44 } }}>
            <Box sx={{ typography: 'chatMono', ...ELLIPSIS }}>{`/${command.name}`}</Box>
            {command.description ? <Box sx={{ fontSize: 12, color: 'text.secondary', ...ELLIPSIS }}>{command.description}</Box> : null}
          </ButtonBase>
        ))}
      </Paper>
    </Popper>
  );
}

// The suggested next message is the empty box's placeholder (Terminal.jsx). Taking it puts it into the box and never sends it: Tab or the Right arrow
// on a computer, a tap on its words on a touch screen.
function useSuggestion(ui, suggestion, touch) {
  useEffect(() => {
    const input = box();
    if (!input || !suggestion) return undefined;
    const take = () => ui.actions.insertIntoDraft(suggestion);
    const key = event => {
      if (input.value || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'Tab' && event.key !== 'ArrowRight')) return;
      event.preventDefault();
      take();
    };
    // On its words only: a tap beside them puts the caret into the box as usual.
    const tap = event => {
      if (input.value || !touch) return;
      const style = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d');
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      if (event.clientX - input.getBoundingClientRect().left <= (parseFloat(style.paddingLeft) || 0) + context.measureText(input.placeholder).width + 8) take();
    };
    input.addEventListener('keydown', key);
    input.addEventListener('click', tap);
    return () => { input.removeEventListener('keydown', key); input.removeEventListener('click', tap); };
  }, [ui, suggestion, touch]);
}

export function ChatTools({ ui, state, onMenu, line = null }) {
  const chat = state.chatView;
  useSuggestion(ui, chat && !chat.request && !chat.running ? (chat.info && chat.info.suggestion) || '' : '', state.input !== 'pointer');
  if (!chat) return null;
  return (
    <>
      <Tools ui={ui} state={state} info={chat.info || {}} onMenu={onMenu} line={line} />
      <SlashSuggest ui={ui} />
    </>
  );
}

// Under an empty chat's composer: the saved commands used last, if any. A tap puts the command into the box.
export function ChatSuggestions({ ui }) {
  const presets = commandsFor('claude');
  const { used } = orderCommands(presets.commands, usesFor('claude'));
  if (!used.length) return null;
  return (
    <Box className="h5-chat-suggestions" sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 1, px: 2, pt: 0.5 }}>
      {used.slice(0, 4).map(({ command }) => (
        <Chip key={command} variant="outlined" label={command} translate="no" onClick={() => ui.actions.insertIntoDraft(command)} sx={theme => ({ height: 36, borderRadius: `${theme.chat.radius.chip}px`, [TOUCH]: { height: 44, borderRadius: '22px' } })} />
      ))}
    </Box>
  );
}
