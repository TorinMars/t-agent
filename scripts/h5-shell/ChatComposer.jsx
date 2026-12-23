// The parts of a Claude chat's composer that are not the page's own input box ("The composer" in docs/design/claude-chat-page.md): plus (the input
// tools), the slash menu, the working folder, the context ring and the selector "<model> · <effort>", whose menu holds the models, the effort, the
// permission mode and the context use. Also the suggestion chips under an empty chat's composer. A lazy part (lazy-screens.jsx). shell-core.mjs is
// imported only to keep the first screen's modules in one shared chunk.
import './shell-core.mjs';
import { useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import MenuList from '@mui/material/MenuList';
import Popover from '@mui/material/Popover';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { named, t, tfill } from './common.jsx';
import { BottomSheet } from './BottomSheet.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { commandsFor } from './commands.mjs';
import { orderCommands, usesFor } from './command-recency.mjs';
import { contextPercent, effortLabel, effortsOf, folderLabel, folderName, modeLabel, modelEntry, modelLabel, modesOf, shortModel, tokens } from './chat/chat-format.mjs';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const TOOL = { flex: '0 0 auto', width: 36, height: 36, color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } };
const ITEM = { minHeight: 36, fontSize: 14, [TOUCH]: { minHeight: 48 } };
const HEAD = { display: 'flex', justifyContent: 'space-between', gap: 2, px: 2, pt: 1.25, pb: 0.5, fontSize: 12, letterSpacing: '0.4px', color: 'text.secondary' };
const NOTE = { px: 2, pb: 0.75, fontSize: 12, lineHeight: '18px', color: 'text.disabled' };
const MODE_NOTES = {
  default: 'Claude asks before it changes files or runs commands', acceptEdits: 'File edits need no permission', plan: 'Claude plans and changes nothing',
  auto: 'Claude decides what needs your permission', bypassPermissions: 'Nothing asks for permission', dontAsk: 'What is not allowed already is refused',
};
// Under 380px the label is the model's family; under 340px an icon.
const NARROW = '@media (max-width: 379.98px)';
const TINY = '@media (max-width: 339.98px)';
const SLIM = '@media (max-width: 419.98px)'; // a phone: the folder is its icon, so that the model keeps its words

function Tools({ ui, state, onMenu }) {
  const [anchor, setAnchor] = useState(null);
  const close = () => setAnchor(null);
  const run = action => () => { close(); setTimeout(action, 0); };
  const pointer = state.input === 'pointer';
  const item = (id, icon, label, props) => (
    <MenuItem key={id} id={id} sx={ITEM} {...props}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon><ListItemText>{t(label)}</ListItemText>
    </MenuItem>
  );
  return (
    <>
      <IconButton id="h5-chat-plus" {...named(t('Add files and tools'))} aria-haspopup="menu" aria-expanded={anchor ? 'true' : 'false'} onClick={event => setAnchor(event.currentTarget)} sx={{ ...TOOL, order: 1 }}>
        <Icon name="add" size={20} />
      </IconButton>
      <Menu id="h5-chat-plus-menu" keepMounted anchorEl={anchor} open={Boolean(anchor)} onClose={close} anchorOrigin={{ vertical: 'top', horizontal: 'left' }} transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { minWidth: 240 } }, list: { 'aria-label': t('Add files and tools'), dense: pointer } }}>
        {/* A phone's one tap to the other view is a key of the terminal's tool row; a chat has no such row and its header no room, so it is here. */}
        {state.viewSwitch && !state.wide ? item('h5-chat-to-terminal', 'terminalKeyboard', 'Switch to terminal', { disabled: Boolean(state.viewSwitch.off || state.viewBusy), onClick: run(() => ui.actions.viewSwitch('terminal')) }) : null}
        {/* A label of the page's own file input: the finger taps it and the picker opens natively, also in iOS WebKit. */}
        {item('h5-chat-add-image', 'image', 'Upload image or file', { component: 'label', htmlFor: 'h5-image-picker', onClick: close })}
        {item('h5-chat-add-commands', 'commands', 'Saved commands', { onClick: run(() => onMenu(true, document.getElementById('h5-chat-plus'))) })}
        {item('h5-chat-add-docs', 'designDoc', 'Docs', { onClick: run(() => ui.actions.openDesign()) })}
        {item('h5-chat-add-recent', 'cycleSessions', 'Recent sessions', { onClick: run(() => ui.actions.pressSwitcher()) })}
        {pointer ? item('h5-attention', 'attention', 'Attention', { 'data-action': 'attention', onClick: run(() => ui.actions.toggleAttention()) }) : null}
        <Divider />
        {item('h5-translate-send', 'keyEnter', 'Send as typed, without translating', { disabled: state.translating, onClick: run(() => document.getElementById('h5-translate')?.requestSubmit()) })}
      </Menu>
    </>
  );
}

function Slash({ ui }) {
  const [menu, setMenu] = useState(null); // { anchor, list: null while it is read }
  const close = () => setMenu(null);
  const open = event => {
    const anchor = event.currentTarget;
    setMenu({ anchor, list: null });
    void ui.actions.chatCommands().then(list => setMenu(was => (was ? { ...was, list } : was)));
  };
  const insert = text => () => { close(); setTimeout(() => ui.actions.insertIntoDraft(text), 0); };
  return (
    <>
      <IconButton id="h5-chat-slash" {...named(t('Commands and mentions'))} aria-haspopup="menu" onClick={open} sx={{ ...TOOL, order: 2 }}>
        <Icon name="slash" size={20} />
      </IconButton>
      <Menu id="h5-chat-slash-menu" anchorEl={menu && menu.anchor} open={Boolean(menu)} onClose={close} anchorOrigin={{ vertical: 'top', horizontal: 'left' }} transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { width: 320, maxHeight: '50dvh' } }, list: { dense: true, 'aria-label': t('Commands and mentions') } }}>
        <MenuItem className="h5-chat-mention" onClick={insert('@')} sx={ITEM}>{t('Mention a file (@)')}</MenuItem>
        <Divider />
        {menu && menu.list === null ? <Box sx={NOTE}>{t('Loading…')}</Box> : null}
        {menu && menu.list && !menu.list.length ? <Box sx={NOTE}>{t('No commands')}</Box> : null}
        {((menu && menu.list) || []).map(command => (
          <MenuItem key={command.name} className="h5-chat-command" onClick={insert(`/${command.name} `)} sx={{ ...ITEM, display: 'block' }} translate="no">
            <Box sx={{ typography: 'chatMono', ...ELLIPSIS }}>{`/${command.name}`}</Box>
            {command.description ? <Box sx={{ fontSize: 12, color: 'text.secondary', ...ELLIPSIS }}>{command.description}</Box> : null}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

// The working folder; a tap opens the documents of the folder (and from there its files).
function Folder({ ui, cwd, crowded }) {
  if (!cwd) return null;
  const phone = ui.get().input !== 'pointer';
  return (
    <ButtonBase id="h5-chat-folder" className="h5-chat-folder" aria-label={`${t('Working directory')} ${folderLabel(cwd)}`} title={folderLabel(cwd)} onClick={() => ui.actions.openDesign()}
      sx={{ order: 3, flex: '0 1 auto', minWidth: 56, height: 36, borderRadius: '14px', [TOUCH]: { minWidth: 44, height: 44 }, [SLIM]: { flex: '0 0 auto', minWidth: 36, ...(crowded ? { display: 'none' } : null), [TOUCH]: { minWidth: 44 } } }}>
      <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, height: 28, px: 1.25, border: 1, borderColor: 'divider', borderRadius: '14px', fontSize: 12, color: 'text.secondary', [SLIM]: { border: 0, px: 0.5, '& svg': { width: 20, height: 20 } } }}>
        <Icon name="folder" size={14} />
        <Box component="span" translate="no" sx={{ ...ELLIPSIS, maxWidth: 180, [SLIM]: { display: 'none' } }}>{phone ? folderName(cwd) : folderLabel(cwd)}</Box>
      </Box>
    </ButtonBase>
  );
}

function ContextRing({ info, crowded }) {
  const percent = contextPercent(info);
  if (percent === null) return null;
  const words = tfill('{1} of the context used', `${percent}%`);
  return (
    <Box component="span" className="h5-chat-context-ring" role="img" aria-label={words} title={words} data-percent={percent} sx={{ order: 5, flex: '0 0 auto', width: 24, display: 'inline-flex', justifyContent: 'center', ...(crowded ? { [SLIM]: { display: 'none' } } : null) }}>
      <Box component="span" sx={theme => ({ width: 18, height: 18, borderRadius: '50%', background: `conic-gradient(${percent >= 80 ? theme.palette.warning.light : theme.palette.primary.main} ${percent}%, ${theme.chat.raised} 0)`, mask: 'radial-gradient(circle, transparent 5px, #000 6px)', WebkitMask: 'radial-gradient(circle, transparent 5px, #000 6px)' })} />
    </Box>
  );
}

// What the selector's menu holds, in this order: models, effort, permission mode, context.
function Settings({ ui, chat }) {
  const info = chat.info || {};
  const models = Array.isArray(info.models) ? info.models : [];
  const current = modelEntry(info);
  const { levels, reason } = effortsOf(info);
  const mode = info.permission_mode || 'default';
  const percent = contextPercent(info);
  const choose = change => ui.actions.chatSettings(change);
  const group = { px: 2, pb: 0.5, width: '100%', boxSizing: 'border-box', flexWrap: 'wrap' };
  const button = { flex: '1 1 0', py: 0.5, px: 0.5, fontSize: 13, lineHeight: '20px', whiteSpace: 'nowrap', color: 'text.secondary', [TOUCH]: { minHeight: 44 } };
  return (
    <Box className="h5-chat-settings-menu" sx={{ pb: 0.5 }}>
      {chat.running ? <Box className="h5-chat-next" sx={{ ...NOTE, pt: 1, pb: 0 }}>{t('Applies from the next answer')}</Box> : null}
      <Box id="h5-chat-model" role="group" aria-label={t('Model')}>
        <Box sx={HEAD}>{t('Model')}</Box>
        {!models.length ? <Box sx={NOTE}>{t('This provider chooses its model itself')}</Box> : null}
        <MenuList dense={false} aria-label={t('Model')} sx={{ py: 0 }}>
        {models.map(model => {
          const on = Boolean(current) && model.id === current.id;
          return (
            <MenuItem key={model.id} data-model={model.id} selected={on} aria-checked={on} role="menuitemradio" onClick={() => choose({ model: model.id })} sx={{ ...ITEM, justifyContent: 'space-between', gap: 2 }}>
              <Box component="span" translate="no" sx={ELLIPSIS}>{model.name || model.id}</Box>
              {on ? <Box component="span" sx={{ display: 'inline-flex', color: 'primary.main' }}><Icon name="check" size={18} /></Box> : null}
            </MenuItem>
          );
        })}
        </MenuList>
      </Box>
      <Divider sx={{ my: 0.5 }} />
      <Box id="h5-chat-effort">
        <Box sx={HEAD}>{t('Effort')}</Box>
        {reason ? <Box sx={NOTE}>{t(reason)}</Box> : (
          <ToggleButtonGroup exclusive size="small" aria-label={t('Effort')} value={levels.includes(info.effort) ? info.effort : null} onChange={(_, level) => choose({ effort: level })} sx={group}>
            {levels.map(level => <ToggleButton key={level} value={level} data-effort={level} sx={button}>{t(effortLabel(level))}</ToggleButton>)}
          </ToggleButtonGroup>
        )}
      </Box>
      <Divider sx={{ my: 0.5 }} />
      <Box id="h5-chat-mode">
        <Box sx={HEAD}>{t('Permission mode')}</Box>
        <ToggleButtonGroup exclusive size="small" aria-label={t('Permission mode')} value={mode} onChange={(_, next) => { if (next) choose({ permission_mode: next }); }} sx={group}>
          {modesOf(info).map(([id, label]) => <ToggleButton key={id} value={id} data-mode={id} sx={[button, id === 'bypassPermissions' && { color: 'error.main', '&.Mui-selected': { color: 'error.main' } }]}>{t(label)}</ToggleButton>)}
        </ToggleButtonGroup>
        <Box sx={NOTE}>{`${t(modeLabel(mode))}: ${t(MODE_NOTES[mode] || MODE_NOTES.default)}`}</Box>
      </Box>
      <Divider sx={{ my: 0.5 }} />
      <Box id="h5-chat-context" sx={{ ...HEAD, pb: 1.25 }}>
        <span>{t('Context')}</span>
        <span>{percent === null ? t('Not known yet') : `${tfill('{1} used', `${percent}%`)} · ${tokens(info.context.used)} / ${tokens(info.context.total)}`}</span>
      </Box>
    </Box>
  );
}

function Selector({ ui, chat, phone }) {
  const [anchor, setAnchor] = useState(null);
  const info = chat.info || {};
  const { levels } = effortsOf(info);
  const effort = levels.includes(info.effort) ? t(effortLabel(info.effort)) : '';
  const model = modelLabel(info) || t('Model');
  const label = [model, effort].filter(Boolean).join(' · ');
  const bypass = info.permission_mode === 'bypassPermissions';
  return (
    <>
      <ButtonBase id="h5-chat-selector" className="h5-chat-selector" aria-haspopup="dialog" aria-expanded={Boolean(anchor)} aria-label={`${t('Model and mode')}: ${label}`} title={label} data-mode={info.permission_mode || 'default'}
        onClick={event => setAnchor(event.currentTarget)}
        sx={theme => ({ order: 6, flex: '0 1 auto', minWidth: 36, whiteSpace: 'nowrap', height: 36, px: 1, gap: 0.5, borderRadius: `${theme.chat.radius.inner}px`, fontSize: 13, color: bypass ? 'error.main' : 'text.secondary', bgcolor: anchor ? 'action.selected' : 'transparent', [TOUCH]: { minWidth: 44, height: 44, px: 0.5 }, '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } } })}>
        <Box component="span" translate="no" sx={{ ...ELLIPSIS, [NARROW]: { display: 'none' } }}>{model}</Box>
        <Box component="span" translate="no" sx={{ display: 'none', ...ELLIPSIS, [NARROW]: { display: 'inline' }, [TINY]: { display: 'none' } }}>{shortModel(info) || t('Model')}</Box>
        {effort ? <Box component="span" sx={{ flex: '0 0 auto', [NARROW]: { display: 'none' } }}>{`· ${effort}`}</Box> : null}
        <Box component="span" sx={{ display: 'none', [TINY]: { display: 'inline-flex' } }}><Icon name="setting" size={20} /></Box>
        <Box component="span" sx={{ display: 'inline-flex', [TINY]: { display: 'none' } }}><Icon name="down" size={12} /></Box>
      </ButtonBase>
      {phone ? (
        <BottomSheet open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ paper: { id: 'h5-chat-settings', 'aria-label': t('Model and mode'), sx: { maxHeight: '85dvh', overflowY: 'auto', backgroundImage: 'none' } } }}>
          <Settings ui={ui} chat={chat} />
        </BottomSheet>
      ) : (
        <Popover open={Boolean(anchor)} anchorEl={anchor} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          slotProps={{ paper: { id: 'h5-chat-settings', role: 'dialog', 'aria-label': t('Model and mode'), sx: { width: 360, maxHeight: '80vh', overflowY: 'auto' } } }}>
          <Settings ui={ui} chat={chat} />
        </Popover>
      )}
    </>
  );
}

export function ChatTools({ ui, state, onMenu }) {
  const chat = state.chatView;
  if (!chat) return null;
  const phone = !state.wide;
  return (
    <>
      <Tools ui={ui} state={state} onMenu={onMenu} />
      <Slash ui={ui} />
      {/* With Stop and Send side by side a narrow phone has no room for the folder and the ring (both are in the plus menu and the selector's menu). */}
      <Folder ui={ui} cwd={chat.info && chat.info.cwd} crowded={phone && state.chatRunning && state.draftHeld} />
      {chat.info ? <ContextRing info={chat.info} crowded={phone && state.chatRunning && state.draftHeld} /> : null}
      <Selector ui={ui} chat={chat} phone={phone} />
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
