// The parts of a Claude chat's composer that are not the page's own input box ("The composer" in docs/design/claude-chat-page.md): the plus of the classic
// composer (the upload of pictures and files), the tools' menu of a right click on the input row, what typing "/" offers, taking the suggested next message and
// the chat's rows of the header's More menu. Also the suggestion chips under an empty chat's composer. A lazy part (lazy-screens.jsx). shell-core.mjs is
// imported only to keep the first screen's modules in one shared chunk.
import './shell-core.mjs';
import { Fragment, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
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
import { shallowEqual } from './store.mjs';
import { useStore } from './use-store.mjs';
import { setLearnMode, useLearnMode } from './learn-mode.mjs';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const TOOL = { flex: '0 0 auto', width: 36, height: 36, mb: '3px', color: 'text.secondary', [TOUCH]: { width: 44, height: 44, my: '-1px' } };
const ITEM = { fontSize: 14, [TOUCH]: { minHeight: 48 } }; // with a pointer the theme's dense rows
const MORE_ITEM = { [TOUCH]: { minHeight: 44 } }; // as the other rows of the header's More menu
const NOTE = { px: 2, pb: 0.75, fontSize: 12, lineHeight: '18px', color: 'text.disabled' };
// The plus of a chat opens the file picker at once (the owner's decision, 2026-12-28): a label of the page's own file input, so the finger taps it and the
// picker opens natively, also in iOS WebKit. A keyboard's Enter or Space reaches `onClick` as a key event and clicks the input.
const pickFiles = event => { if (event.type !== 'click') document.getElementById('h5-image-picker')?.click(); };

// `line`: the chat has the input row (Terminal.jsx `BottomArea`): its plus is the row's (InputLine.jsx), and a right click on the row opens the tools' menu
// here (with a pointer only). Without the row the plus is drawn here and there is no menu.
function Tools({ ui, state, info, onMenu, line = null }) {
  const [commands, setCommands] = useState(null); // the element the commands list opens at
  const [modes, setModes] = useState(null); // the element the permission modes open at
  const close = () => { if (line) line.close(); };
  const inRow = Boolean(line);
  useEffect(() => {
    ui.actions.openChatMode = anchor => setModes(anchor); // the header's More menu (`ChatMoreItems`)
    return () => { delete ui.actions.openChatMode; };
  }, [ui]);
  useEffect(() => {
    if (!inRow) return undefined;
    ui.actions.openChatCommands = () => setCommands(document.getElementById('h5-line-tools'));
    return () => { delete ui.actions.openChatCommands; };
  }, [ui, inRow]);
  const run = action => () => { close(); setTimeout(action, 0); };
  const item = (id, icon, label, props, hint = '') => (
    <MenuItem key={id} id={id} sx={ITEM} {...props}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon><ListItemText>{t(label)}</ListItemText>
      {hint ? <Box component="span" aria-hidden="true" sx={{ ml: 'auto', pl: 3, color: 'text.disabled', typography: 'caption' }}>{hint}</Box> : null}
    </MenuItem>
  );
  return (
    <>
      {inRow ? null : (
        <IconButton id="h5-chat-plus" component="label" htmlFor="h5-image-picker" {...named(t('Upload image or file'))} onClick={pickFiles} onMouseDown={event => event.preventDefault()} sx={{ ...TOOL, order: -1 }}>
          <Icon name="add" size={20} />
        </IconButton>
      )}
      {inRow ? (
        <Menu id="h5-chat-plus-menu" keepMounted open={Boolean(line.at)} onClose={close} anchorReference="anchorPosition" anchorPosition={line.at || undefined}
          anchorOrigin={{ vertical: 'top', horizontal: 'left' }} transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); close(); }}
          slotProps={{ paper: { sx: { minWidth: 336, maxWidth: 'calc(100vw - 16px)' } }, list: { 'aria-label': t('Input tools'), dense: true } }}>
          {/* A label of the page's own file input, as the plus is. */}
          {item('h5-chat-add-image', 'image', 'Upload image or file', { component: 'label', htmlFor: 'h5-image-picker', onClick: close })}
          {!document.documentElement.hasAttribute('data-voice-off') ? item('h5-line-voice', 'voice', line.recording ? 'Stop voice input' : 'Voice input', { onClick: run(line.voice) }, VOICE_SHORTCUT_LABEL) : null}
          {item('h5-chat-commands', 'slash', 'Commands', { onClick: run(() => setCommands(document.getElementById('h5-line-tools'))) })}
          {item('h5-chat-add-commands', 'commands', 'Saved commands', { onClick: run(() => onMenu(true, null)) })}
          {item('h5-chat-add-docs', 'designDoc', 'Docs', { onClick: run(() => ui.actions.openDesign()) })}
          {item('h5-chat-add-recent', 'cycleSessions', 'Recent sessions', { onClick: run(() => ui.actions.pressSwitcher()) })}
          {item('h5-attention', 'attention', 'Attention', { 'data-action': 'attention', onClick: run(() => ui.actions.toggleAttention()) })}
          <Divider />
          {item('h5-translate-button', 'send', 'Translate and send', { disabled: state.translating, onClick: run(() => ui.actions.translateDraft()) })}
          <Divider />
          <ContextLine info={info} />
        </Menu>
      ) : null}
      <Commands ui={ui} anchor={commands} onClose={() => setCommands(null)} />
      <ModeMenu ui={ui} info={info} phone={!state.wide} anchor={modes} onClose={() => setModes(null)} />
    </>
  );
}

function ContextLine({ info }) {
  const percent = contextPercent(info);
  return (
    <Box component="li" role="none" className="h5-chat-context-line" sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, px: 2, py: 0.5, typography: 'caption', color: 'text.secondary' }}>
      <span>{t('Context')}</span>
      <span>{percent === null ? t('Not known yet') : `${tfill('{1} used', `${percent}%`)} · ${tokens(info.context.used)} / ${tokens(info.context.total)}`}</span>
    </Box>
  );
}

// The chat's rows of the header's More menu (Header.jsx): what the plus no longer offers and the page shows nowhere else on that device or layout.
// The classic composer (the input row switched off) is told by its status line, which also leaves out what its width has no room for.
const MORE_PICK = state => ({ chat: state.chat, wide: state.wide, viewSwitch: state.viewSwitch, viewBusy: state.viewBusy, translating: state.translating });
export function ChatMoreItems({ ui, onClose }) {
  const state = useStore(ui, MORE_PICK, shallowEqual);
  const learn = useLearnMode(ui);
  if (!state.chat) return null;
  const info = state.chat.info || {};
  const statusRow = document.querySelector('.h5-chat-statusrow');
  const item = (id, icon, label, action, props = null) => (
    <MenuItem key={id} id={id} sx={MORE_ITEM} onClick={() => { onClose(); setTimeout(action, 0); }} {...props}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon><ListItemText>{t(label)}</ListItemText>
    </MenuItem>
  );
  // Find, rewind, fork and export (docs/design/claude-chat-history.md). A computer's rows name their keys.
  const can = name => Boolean(ui.actions.chatCan?.(name));
  const history = (id, icon, label, name, keys = '') => (
    <MenuItem key={id} id={id} sx={MORE_ITEM} onClick={() => { onClose(); setTimeout(() => ui.actions.chatTool(name), 0); }}>
      <ListItemIcon><Icon name={icon} size={20} /></ListItemIcon><ListItemText>{t(label)}</ListItemText>
      {keys && state.wide ? <Box component="span" translate="no" sx={{ ml: 2, fontSize: 12, color: 'text.disabled' }}>{keys}</Box> : null}
    </MenuItem>
  );
  return [
    history('h5-more-chat-find', 'search', 'Find in chat', 'find', /Mac|iPhone|iPad/.test(navigator.platform) ? '\u2318F' : 'Ctrl+F'),
    can('rewind') ? history('h5-more-chat-rewind', 'undo', 'Rewind\u2026', 'pick', 'Esc Esc') : null,
    can('fork') ? history('h5-more-chat-fork', 'fork', 'Fork chat', 'fork') : null,
    history('h5-more-chat-export', 'download', 'Export chat\u2026', 'export'),
    <Divider key="history-end" />,
    // A computer's header has "Terminal | Chat"; a phone's has no room for it.
    state.viewSwitch && !state.wide ? item('h5-more-chat-terminal', 'terminalKeyboard', 'Switch to terminal', () => ui.actions.viewSwitch('terminal'), { disabled: Boolean(state.viewSwitch.off || state.viewBusy) }) : null,
    item('h5-more-chat-docs', 'designDoc', 'Docs', () => ui.actions.openDesign()),
    statusRow && statusRow.matches('[data-drop~="model"]') ? item('h5-more-chat-model', 'chatSession', 'Model and effort', () => document.getElementById('h5-chat-selector')?.click()) : null,
    // A phone's status line says the mode only when it is not the default one.
    statusRow && !state.wide && (info.permission_mode || 'default') === 'default' ? item('h5-more-chat-mode', 'shield', 'Permission mode', () => ui.actions.openChatMode?.(document.getElementById('h5-header-more')), { 'aria-haspopup': 'menu' }) : null,
    // The classic composer has no button for it (the input box has one on a touch screen); a keyboard also has Option/Alt+Enter.
    statusRow ? item('h5-more-chat-translate', 'send', 'Translate and send', () => ui.actions.translateDraft(), { disabled: state.translating }) : null,
    // "English learning mode" (docs/design/claude-chat-page.md): a switch that takes effect at once; the menu stays open.
    learn.available ? (
      <MenuItem key="h5-more-learn-mode" id="h5-more-learn-mode" role="menuitemcheckbox" aria-checked={learn.on} sx={MORE_ITEM} onClick={() => setLearnMode(!learn.on)}>
        <ListItemIcon><Icon name="learn" size={20} /></ListItemIcon><ListItemText>{t('English learning mode')}</ListItemText>
        <Switch checked={learn.on} edge="end" sx={{ ml: 1, pointerEvents: 'none' }} slotProps={{ input: { tabIndex: -1, 'aria-hidden': true } }} />
      </MenuItem>
    ) : null,
    <ContextLine key="context" info={info} />,
    <Divider key="end" />,
  ];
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
          <MenuItem key={command.name} className="h5-chat-command" sx={{ ...ITEM, display: 'block' }} translate="no"
            onClick={command.place ? () => { onClose(); setTimeout(() => { if (!ui.actions.chatCommand(`/${command.name}`)) ui.actions.insertIntoDraft(`/${command.name} `); }, 0); } : insert(`/${command.name} `)}>
            <Box sx={{ typography: 'chatMono', ...ELLIPSIS }}>{`/${command.name}`}</Box>
            {command.description ? <Box sx={{ fontSize: 12, color: 'text.secondary', ...ELLIPSIS }}>{command.place ? t(command.description) : command.description}</Box> : null}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

const box = () => document.getElementById('h5-translate-input');
const SLASH = /^\/\S*$/;
const PLACE_TAGS = { screen: 'Screen', box: 'Under the box', app: 'T-Agent', terminal: 'Terminal' };
// What "/" offers for the typed text: the session's commands, then the saved ones that are not already among them.
function suggestions(list, typed) {
  const session = list.filter(command => `/${command.name}`.startsWith(typed))
    .map(command => ({ key: `/${command.name}`, name: `/${command.name}`, note: command.place && command.description ? t(command.description) : command.description, text: `/${command.name} `, place: command.place }));
  const rest = typed.slice(1).toLowerCase();
  const presets = commandsFor('claude');
  const { used, rest: unused } = orderCommands(presets.commands, usesFor('claude'));
  const saved = [...used, ...unused].filter(({ command }) => command.replace(/^\//, '').toLowerCase().startsWith(rest) && !session.some(entry => entry.name === command.trim()))
    .map(({ command, note }) => ({ key: `saved:${command}`, name: command, note: note ? t(note) : '', text: command, saved: true }));
  return [...session, ...saved];
}

// Typing "/" at the start of the box offers the commands that begin like that, above the composer: all of the session's, then the saved commands
// (commands.mjs) whose text begins like the letters after "/". The focus and the keyboard stay in the box: Up and
// Down move, Tab takes the marked one (Enter too once it was moved to), Escape puts the list away until the box starts anew.
function SlashSuggest({ ui }) {
  const [typed, setTyped] = useState(null); // the box's text while it is a command being typed
  const [list, setList] = useState(null); // the session's commands; null until they are read, so the saved ones do not jump down when they come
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
    const form = input.closest('form');
    form?.addEventListener('submit', leave);
    input.addEventListener('input', change);
    input.addEventListener('blur', leave);
    input.addEventListener('focus', change);
    return () => { form?.removeEventListener('submit', leave); input.removeEventListener('input', change); input.removeEventListener('blur', leave); input.removeEventListener('focus', change); };
  }, [ui]);
  const found = typed === null || !list ? [] : suggestions(list, typed);
  const open = found.length > 0;
  useEffect(() => { if (moved.current) document.querySelector('#h5-chat-slash-suggest [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [mark]); // the list scrolls with the mark
  const take = entry => {
    const input = box();
    input.setSelectionRange(0, input.value.length);
    // A command the page answers itself runs at once, and the box is empty again.
    if (entry.place && ui.actions.chatCommand(entry.name)) { ui.actions.insertIntoDraft(''); setTyped(null); return; }
    ui.actions.insertIntoDraft(entry.text);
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
      else if (event.key === 'Enter' && !event.shiftKey) { setTyped(null); return; } // the text goes as typed: the box is emptied without an input event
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
      <Paper id="h5-chat-slash-suggest" role="listbox" aria-label={t('Commands')} elevation={8} onMouseDown={event => event.preventDefault()} sx={theme => ({ width: 320, maxWidth: 'calc(100vw - 16px)', maxHeight: 'min(340px, 40dvh)', overflowY: 'auto', mb: 0.5, py: 0.5, borderRadius: `${theme.chat.radius.card}px` })}>
        {found.map((entry, index) => (
          <Fragment key={entry.key}>
            {entry.saved && !(found[index - 1] || {}).saved ? <Box role="presentation" sx={{ ...NOTE, pt: 0.75 }}>{t('Saved commands')}</Box> : null}
            <ButtonBase role="option" aria-selected={index === mark} className="h5-chat-suggest" data-saved={entry.saved ? '' : undefined} translate="no" onClick={() => take(entry)}
              sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%', textAlign: 'left', px: 1.5, minHeight: 30, bgcolor: index === mark ? 'action.selected' : 'transparent', [TOUCH]: { minHeight: 44 } }}>
              <Box component="span" sx={{ flex: '0 0 110px', typography: 'chatMono', ...ELLIPSIS }}>{entry.name}</Box>
              <Box component="span" sx={{ flex: '1 1 auto', fontSize: 12, color: 'text.secondary', ...ELLIPSIS }}>{entry.note}</Box>
              {entry.place ? <Box component="span" className="h5-chat-suggest-tag" sx={{ flex: '0 0 auto', fontSize: 11, color: entry.place === 'terminal' ? 'warning.main' : 'text.disabled' }}>{t(PLACE_TAGS[entry.place])}</Box> : null}
            </ButtonBase>
          </Fragment>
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
