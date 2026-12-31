// The model and the permission mode in the footer rows under a Claude chat's input row, or in the status line of the classic composer (`line` false) ("The selector" in docs/design/claude-chat-page.md). The selector says
// the model and the effort; its menu has one row per model family and the rows Effort and More models, each with a list of its own (a second surface
// beside the row on a computer, in place in the phone's sheet). The mode is a control of its own beside it, with a short menu.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import MenuList from '@mui/material/MenuList';
import Paper from '@mui/material/Paper';
import Popover from '@mui/material/Popover';
import Popper from '@mui/material/Popper';
import { keep, named, t, tfill } from '../common.jsx';
import { BottomSheet } from '../BottomSheet.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { FavouriteRow, FavouritesDialog } from './ChatFavourites.jsx';
import { effortLabel, effortsOf, modeLabel, modeLine, modelLabel, modelMenu, modelName, modesOf, shortModel } from './chat-format.mjs';

const MODE_NOTES = {
  default: 'Claude asks before it changes files or runs commands', acceptEdits: 'File edits need no permission', plan: 'Claude plans and changes nothing',
  auto: 'Claude decides what needs your permission', bypassPermissions: 'Nothing asks for permission', dontAsk: 'What is not allowed already is refused',
};
const TITLES = { effort: 'Effort', more: 'More models' };
const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
// The current choice is told by its check, not by a tint; the keyboard's focus keeps one.
const ROW = {
  px: 2, gap: 2, fontSize: 14, lineHeight: '20px', whiteSpace: 'normal', [TOUCH]: { minHeight: 48, py: 0.75 }, // with a pointer the theme's dense rows
  '&.Mui-selected': { bgcolor: 'transparent' }, '&.Mui-selected.Mui-focusVisible': { bgcolor: 'action.focus' },
  '@media (hover: hover)': { '&.Mui-selected:hover': { bgcolor: 'action.hover' } },
};
const SECOND = { display: 'block', fontSize: 12, lineHeight: '18px', color: 'text.secondary' };
const QUIET = { px: 2, py: 0.75, fontSize: 12, lineHeight: '18px', color: 'text.disabled' };
// A control of the status row: quiet words, no surface of its own; 44px to touch without making the row taller.
const PLAIN = {
  minWidth: 0, height: 28, px: 0.5, gap: 0.5, borderRadius: 1, fontSize: 12, whiteSpace: 'nowrap', [TOUCH]: { minWidth: 44, height: 44 },
  '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } }, '&[aria-expanded="true"]': { bgcolor: 'action.hover' },
};
// The model menu's two buttons, under the lists and in reach while they scroll. The paper's surface is behind it.
const FOOT = { position: 'sticky', bottom: 0, zIndex: 1, display: 'flex', justifyContent: 'space-between', gap: 1, px: 1, py: 0.5, background: 'inherit', borderTop: 1, borderColor: 'divider' };
// A press leaves the focus where it is (the draft), so the input box keeps its shape and the menu gives the focus back to it.
const keepFocus = event => event.preventDefault();
const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 250;

const twoLines = (first, second, props) => (
  <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>
    <Box component="span" sx={{ display: 'block' }} {...props}>{first}</Box>
    {second ? <Box component="span" sx={SECOND}>{second}</Box> : null}
  </Box>
);

// One choice of a list: a model, an effort level or a permission mode, with a check on the current one.
function choice({ key, on, first, second, firstProps, color, onClick, ...data }) {
  return (
    <MenuItem key={key} role="menuitemradio" aria-checked={on} selected={on} onClick={onClick} sx={color ? [ROW, { color }] : ROW} {...data}>
      {twoLines(first, second, firstProps)}
      <Box component="span" sx={{ flex: '0 0 18px', display: 'inline-flex', color: 'primary.main' }}>{on ? <Icon name="check" size={18} /> : null}</Box>
    </MenuItem>
  );
}

export function Selector({ ui, chat, phone, short = false, bare = false, line = false, limit = null, sx }) {
  const [anchor, setAnchor] = useState(null);
  const [sub, setSub] = useState(null); // a computer's second surface: { id, row, focus }
  const [view, setView] = useState(null); // the list a phone's sheet shows in place of the first one
  const [editing, setEditing] = useState(false); // the dialog of the favourite combinations
  const timer = useRef(0);
  const panel = useRef(null);
  const popover = useRef(null);
  const popper = useRef(null);
  const info = chat.info || {};
  const { main, more, current } = modelMenu(info);
  const { levels, reason } = effortsOf(info);
  const mode = info.permission_mode || 'default';
  const effort = levels.includes(info.effort) ? t(effortLabel(info.effort)) : '';
  const model = modelLabel(info) || t('Model');
  const label = [keep(model), effort].filter(Boolean).join(' · ');
  const side = line ? 'left' : 'right'; // a footer row's words stand at the left

  const wait = (ms, action) => { clearTimeout(timer.current); timer.current = setTimeout(action, ms); };
  const hold = () => clearTimeout(timer.current);
  useEffect(() => hold, []);
  const close = () => { hold(); setAnchor(null); setSub(null); };
  // A choice leaves the menu open: the model first, then its effort. Done, a press elsewhere or Escape closes it.
  const choose = change => { ui.actions.chatSettings(change); };
  // A favourite is a model and its effort at once, and nothing is left to choose: the menu closes.
  const apply = change => { choose(change); close(); };
  const edit = () => { close(); setEditing(true); };
  // Rows come and go with a choice while the menu is open: both surfaces keep their place above the words that opened it.
  useLayoutEffect(() => {
    popover.current?.updatePosition();
    popper.current?.update();
  }, [info.model, chat.running, more.length, levels.length]);
  // Closing the second surface never leaves the focus nowhere: it goes back to the row.
  const closeSub = back => {
    hold();
    if (sub && (back || panel.current?.contains(document.activeElement))) sub.row.focus();
    setSub(null);
  };
  const openSub = (id, row, focus) => { hold(); setSub(was => ({ id, row, focus: focus || Boolean(was && was.id === id && was.focus) })); };
  const enter = () => { if (!phone && sub) wait(HOVER_CLOSE_MS, () => closeSub(false)); };
  const favourites = <FavouriteRow info={info} onApply={apply} onEdit={edit} onMouseEnter={enter} />;

  const modelRow = entry => {
    const on = Boolean(current) && entry.id === current.id;
    return choice({
      key: entry.id, on, first: modelName(entry, on ? info.model : ''), firstProps: { translate: 'no' },
      second: entry.description ? t(entry.description) : '', onClick: () => choose({ model: entry.id }), onMouseEnter: enter, 'data-model': entry.id,
    });
  };

  // A row that opens a list: its name, the current value and a chevron; why it is off, when it is.
  const openRow = (id, value, { off = '' } = {}) => (
    <MenuItem key={id} id={`h5-chat-${id}`} disabled={Boolean(off)} aria-haspopup="menu" aria-expanded={Boolean(sub && sub.id === id)} sx={ROW}
      onClick={event => { if (phone) setView(id); else openSub(id, event.currentTarget, true); }}
      onKeyDown={event => { if (!phone && event.key === 'ArrowRight') { event.preventDefault(); openSub(id, event.currentTarget, true); } }}
      onMouseEnter={event => { const row = event.currentTarget; if (!phone) wait(HOVER_OPEN_MS, () => openSub(id, row, false)); }}
    >
      {twoLines(t(TITLES[id]), off ? t(off) : '')}
      {value ? <Box component="span" sx={{ flex: '0 1 auto', ...ELLIPSIS, color: 'text.secondary' }}>{value}</Box> : null}
      <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', display: 'inline-flex', color: 'text.secondary', ml: -1 }}><Icon name="treeChevron" size={12} /></Box>
    </MenuItem>
  );

  const first = [
    ...main.map(modelRow),
    main.length ? null : <Box component="li" role="none" key="none" disabled sx={QUIET}>{t('This provider chooses its model itself')}</Box>,
    <Divider key="after-models" />,
    openRow('effort', reason ? '' : effort || t('Default'), { off: reason || '' }),
    more.length ? <Divider key="after-rows" /> : null,
    more.length ? openRow('more', '') : null,
  ].filter(Boolean);

  const listOf = id => {
    if (id === 'effort') return levels.map(level => choice({ key: level, on: level === info.effort, first: t(effortLabel(level)), onClick: () => choose({ effort: level }), 'data-effort': level }));
    return more.map(modelRow);
  };

  const quiet = chat.running ? <Box className="h5-chat-next" sx={{ ...QUIET, pb: 0 }}>{t('Applies from the next answer')}</Box> : null;
  const firstList = autoFocus => (
    <MenuList
      id="h5-chat-model" autoFocusItem={autoFocus} aria-label={t('Model and effort')}
      onKeyDown={event => {
        // Escape with the second surface open closes only that one.
        if (event.key === 'Escape' && sub) { event.preventDefault(); event.stopPropagation(); closeSub(true); }
      }}
    >
      {first}
    </MenuList>
  );

  // The button's own key: "Done" alone is also the state of a finished task, with other Chinese words.
  const doneWords = tfill('Done{1}', '');
  const done = (
    <Box className="h5-chat-model-foot" sx={FOOT}>
      <Button id="h5-chat-favourites-edit" onClick={edit}>{t('Edit favourites')}</Button>
      <Button id="h5-chat-model-done" {...named(doneWords)} onClick={close}>{doneWords}</Button>
    </Box>
  );

  return (
    <>
      <ButtonBase id="h5-chat-selector" className="h5-chat-selector" aria-haspopup="dialog" aria-expanded={Boolean(anchor)} aria-label={`${t('Model and effort')}: ${label}`} title={limit ? `${label} \u00b7 ${t('Plan usage')}: ${limit.words}` : label} aria-description={limit ? `${t('Plan usage')}: ${limit.words}` : undefined}
        onMouseDown={phone ? undefined : keepFocus}
        onClick={event => { setView(null); setSub(null); setAnchor(event.currentTarget); }} sx={line ? sx : [PLAIN, { flex: '0 1 auto', color: 'text.primary' }, sx || {}]}>
        <Box component="span" className="h5-chat-model-name" translate="no" sx={ELLIPSIS}>{short ? shortModel(info) || t('Model') : model}</Box>
        {line && effort ? <Box component="span" className="h5-chat-model-effort" sx={theme => ({ flex: '0 0 auto', whiteSpace: 'pre', color: theme.inputRow.effort })}>{` ${effort}`}</Box> : null}
        {line && limit && limit.near ? <Box component="span" aria-hidden="true" sx={theme => ({ flex: '0 0 auto', whiteSpace: 'pre', fontWeight: 400, color: theme.inputRow.footer })}>{' \u2022 '}</Box> : null}
        {line && limit && limit.near ? <Box component="span" className="h5-chat-limit" sx={{ flex: '0 0 auto', ...(limit.color ? { color: limit.color } : null) }}>{limit.words}</Box> : null}
        {effort && !bare && !line ? <Box component="span" sx={{ flex: '0 0 auto', color: 'text.secondary' }}>{effort}</Box> : null}
      </ButtonBase>
      {phone ? (
        <BottomSheet
          open={Boolean(anchor)}
          // Escape, and the system's Back which arrives as one (back.mjs), goes back to the first list before it closes the sheet.
          onClose={(event, why) => {
            if (!view || why !== 'escapeKeyDown') { close(); return; }
            if (event.nativeEvent) event.nativeEvent.h5Step = true;
            setView(null);
          }}
          slotProps={{ paper: { id: 'h5-chat-settings', 'aria-label': t('Model and effort'), sx: { maxHeight: '85dvh', overflowY: 'auto', backgroundImage: 'none' } } }}
        >
          <Box className="h5-chat-settings-menu" sx={{ pb: 'env(safe-area-inset-bottom)', background: 'inherit' }}>
            {view ? (
              <>
                <Box data-sheet-grip="" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5 }}>
                  <IconButton id="h5-chat-back" {...named(t('Back'))} onClick={() => setView(null)} sx={{ width: 44, height: 44 }}><Icon name="chevronLeft" size={20} /></IconButton>
                  <Box component="h2" sx={{ m: 0, typography: 'subtitle1' }}>{t(TITLES[view])}</Box>
                </Box>
                <MenuList id="h5-chat-submenu" aria-label={t(TITLES[view])}>{listOf(view)}</MenuList>
              </>
            ) : <>{quiet}{favourites}{firstList(false)}</>}
            {done}
          </Box>
        </BottomSheet>
      ) : (
        <>
          <Popover
            open={Boolean(anchor)} anchorEl={anchor} action={popover} onClose={close} disableEnforceFocus anchorOrigin={{ vertical: 'top', horizontal: side }} transformOrigin={{ vertical: 'bottom', horizontal: side }}
            slotProps={{ paper: { id: 'h5-chat-settings', role: 'dialog', 'aria-label': t('Model and effort'), sx: theme => ({ width: 300, maxHeight: '80vh', overflowY: 'auto', borderRadius: `${theme.chat.radius.card}px` }) } }}
          >
            <Box className="h5-chat-settings-menu" sx={{ background: 'inherit' }}>{quiet}{favourites}{firstList(Boolean(anchor) && !sub)}{done}</Box>
          </Popover>
          <Popper open={Boolean(anchor && sub)} popperRef={popper} anchorEl={sub && sub.row} placement="right-start" sx={{ zIndex: theme => theme.zIndex.modal + 1 }}>
            {sub ? (
              <Paper ref={panel} elevation={8} onMouseEnter={hold} sx={theme => ({ width: 280, maxHeight: '80vh', overflowY: 'auto', borderRadius: `${theme.chat.radius.card}px` })}>
                <MenuList
                  key={sub.id} id="h5-chat-submenu" autoFocusItem={sub.focus} aria-label={t(TITLES[sub.id])}
                  onKeyDown={event => {
                    if (event.key === 'ArrowLeft' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSub(true); }
                    else if (event.key === 'Tab') { event.preventDefault(); close(); }
                  }}
                >
                  {listOf(sub.id)}
                </MenuList>
              </Paper>
            ) : null}
          </Popper>
        </>
      )}
      {editing ? <FavouritesDialog info={info} onClose={() => setEditing(false)} /> : null}
    </>
  );
}

// The modes of the session, each with what it means: a sheet on a phone, a menu on a computer.
export function ModeMenu({ ui, info, phone, anchor, onClose, side = 'right' }) {
  const mode = info.permission_mode || 'default';
  // A view that embeds the chat may offer modes of its own (the steward's pane): { list, blocked: { mode, reason } | null }.
  const own = ui.chatModes ? ui.chatModes() : null;
  const list = (own ? own.list : modesOf(info)).map(([key, words]) => {
    const blocked = own && own.blocked && own.blocked.mode === key ? own.blocked.reason : '';
    return choice({
      key, on: key === mode, first: t(words), second: t(blocked || MODE_NOTES[key]), color: key === 'bypassPermissions' ? 'error.main' : '', disabled: Boolean(blocked),
      onClick: () => { ui.actions.chatSettings({ permission_mode: key }); onClose(); }, 'data-mode': key,
    });
  });
  return phone ? (
    <BottomSheet open={Boolean(anchor)} onClose={onClose} slotProps={{ paper: { id: 'h5-chat-mode-menu', 'aria-label': t('Permission mode'), sx: { maxHeight: '85dvh', overflowY: 'auto', backgroundImage: 'none' } } }}>
      <Box data-sheet-grip="" component="h2" sx={{ m: 0, px: 2, py: 1, typography: 'subtitle1' }}>{t('Permission mode')}</Box>
      <MenuList aria-label={t('Permission mode')} sx={{ pb: 'env(safe-area-inset-bottom)' }}>{list}</MenuList>
    </BottomSheet>
  ) : (
    <Menu open={Boolean(anchor)} anchorEl={anchor} onClose={onClose} anchorOrigin={{ vertical: 'top', horizontal: side }} transformOrigin={{ vertical: 'bottom', horizontal: side }}
      slotProps={{ paper: { id: 'h5-chat-mode-menu', sx: theme => ({ width: 300, borderRadius: `${theme.chat.radius.card}px` }) }, list: { 'aria-label': t('Permission mode') } }}>
      {list}
    </Menu>
  );
}

// The permission mode: its short name; a tap opens the modes. Skip permissions is in the error colour.
export function ModeControl({ ui, chat, phone, line = false, sx }) {
  const [anchor, setAnchor] = useState(null);
  const info = chat.info || {};
  const mode = info.permission_mode || 'default';
  const name = t(modeLabel(mode));
  const label = `${t('Permission mode')}: ${name}`;
  return (
    <>
      <ButtonBase id="h5-chat-mode" aria-haspopup="menu" aria-expanded={Boolean(anchor)} aria-label={label} title={label} data-mode={mode} onMouseDown={phone ? undefined : keepFocus} onClick={event => setAnchor(event.currentTarget)}
        sx={line ? sx : [PLAIN, { flex: '0 0 auto', color: mode === 'bypassPermissions' ? 'error.main' : 'text.secondary' }, sx || {}]}>
        {/* A line with no room shows the icon alone (`fitStatus`, ChatStatusRow.jsx); the label and the title keep the words. */}
        <Box component="span" className="h5-chat-mode-words">{line ? <><span aria-hidden="true">{`${modeLine(mode)[0]} `}</span>{t(modeLine(mode)[1])}</> : name}</Box>
        <Box component="span" className="h5-chat-mode-icon" aria-hidden="true" sx={{ display: 'none' }}><Icon name="shield" size={16} /></Box>
      </ButtonBase>
      <ModeMenu ui={ui} info={info} phone={phone} anchor={anchor} onClose={() => setAnchor(null)} side={line ? 'left' : 'right'} />
    </>
  );
}
