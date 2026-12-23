// The selector of a Claude chat's composer and its menu ("The selector" in docs/design/claude-chat-page.md): a chip with the model and the effort; the
// menu has one row per model family and the rows Effort, Permission mode and More models, each with a list of its own (a second surface beside the
// row on a computer, in place in the phone's sheet).
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import MenuList from '@mui/material/MenuList';
import Paper from '@mui/material/Paper';
import Popover from '@mui/material/Popover';
import Popper from '@mui/material/Popper';
import { named, t } from '../common.jsx';
import { BottomSheet } from '../BottomSheet.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { effortLabel, effortsOf, modeLabel, modelLabel, modelMenu, modesOf, shortModel } from './chat-format.mjs';

const MODE_NOTES = {
  default: 'Claude asks before it changes files or runs commands', acceptEdits: 'File edits need no permission', plan: 'Claude plans and changes nothing',
  auto: 'Claude decides what needs your permission', bypassPermissions: 'Nothing asks for permission', dontAsk: 'What is not allowed already is refused',
};
const TITLES = { effort: 'Effort', mode: 'Permission mode', more: 'More models' };
const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
// The current choice is told by its check, not by a tint; the keyboard's focus keeps one.
const ROW = {
  minHeight: 40, px: 2, py: 0.75, gap: 2, fontSize: 14, lineHeight: '20px', whiteSpace: 'normal', [TOUCH]: { minHeight: 48 },
  '&.Mui-selected': { bgcolor: 'transparent' }, '&.Mui-selected.Mui-focusVisible': { bgcolor: 'action.focus' },
  '@media (hover: hover)': { '&.Mui-selected:hover': { bgcolor: 'action.hover' } },
};
const SECOND = { display: 'block', fontSize: 12, lineHeight: '18px', color: 'text.secondary' };
const QUIET = { px: 2, py: 0.75, fontSize: 12, lineHeight: '18px', color: 'text.disabled' };
// Under 380px the chip says the model's family; under 340px it is an icon.
const NARROW = '@media (max-width: 379.98px)';
const TINY = '@media (max-width: 339.98px)';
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

export function Selector({ ui, chat, phone }) {
  const [anchor, setAnchor] = useState(null);
  const [sub, setSub] = useState(null); // a computer's second surface: { id, row, focus }
  const [view, setView] = useState(null); // the list a phone's sheet shows in place of the first one
  const timer = useRef(0);
  const panel = useRef(null);
  const info = chat.info || {};
  const { main, more, current } = modelMenu(info);
  const { levels, reason } = effortsOf(info);
  const mode = info.permission_mode || 'default';
  const bypass = mode === 'bypassPermissions';
  const effort = levels.includes(info.effort) ? t(effortLabel(info.effort)) : '';
  const model = modelLabel(info) || t('Model');
  const label = [model, effort].filter(Boolean).join(' · ');

  const wait = (ms, action) => { clearTimeout(timer.current); timer.current = setTimeout(action, ms); };
  const hold = () => clearTimeout(timer.current);
  useEffect(() => hold, []);
  const close = () => { hold(); setAnchor(null); setSub(null); };
  const choose = change => { ui.actions.chatSettings(change); close(); };
  // Closing the second surface never leaves the focus nowhere: it goes back to the row.
  const closeSub = back => {
    hold();
    if (sub && (back || panel.current?.contains(document.activeElement))) sub.row.focus();
    setSub(null);
  };
  const openSub = (id, row, focus) => { hold(); setSub(was => ({ id, row, focus: focus || Boolean(was && was.id === id && was.focus) })); };
  const enter = () => { if (!phone && sub) wait(HOVER_CLOSE_MS, () => closeSub(false)); };

  const modelRow = entry => choice({
    key: entry.id, on: Boolean(current) && entry.id === current.id, first: entry.name || entry.id, firstProps: { translate: 'no' },
    second: entry.description ? t(entry.description) : '', onClick: () => choose({ model: entry.id }), onMouseEnter: enter, 'data-model': entry.id,
  });

  // A row that opens a list: its name, the current value and a chevron; why it is off, when it is.
  const openRow = (id, value, { off = '', color = '' } = {}) => (
    <MenuItem key={id} id={`h5-chat-${id}`} disabled={Boolean(off)} aria-haspopup="menu" aria-expanded={Boolean(sub && sub.id === id)} sx={ROW}
      onClick={event => { if (phone) setView(id); else openSub(id, event.currentTarget, true); }}
      onKeyDown={event => { if (!phone && event.key === 'ArrowRight') { event.preventDefault(); openSub(id, event.currentTarget, true); } }}
      onMouseEnter={event => { const row = event.currentTarget; if (!phone) wait(HOVER_OPEN_MS, () => openSub(id, row, false)); }}
    >
      {twoLines(t(TITLES[id]), off ? t(off) : '')}
      {value ? <Box component="span" sx={{ flex: '0 1 auto', ...ELLIPSIS, color: color || 'text.secondary' }}>{value}</Box> : null}
      <Box component="span" aria-hidden="true" sx={{ flex: '0 0 auto', display: 'inline-flex', color: 'text.secondary', ml: -1 }}><Icon name="treeChevron" size={12} /></Box>
    </MenuItem>
  );

  const first = [
    ...main.map(modelRow),
    main.length ? null : <Box component="li" role="none" key="none" disabled sx={QUIET}>{t('This provider chooses its model itself')}</Box>,
    <Divider key="after-models" />,
    openRow('effort', reason ? '' : effort || t('Default'), { off: reason || '' }),
    openRow('mode', t(modeLabel(mode)), { color: bypass ? 'error.main' : '' }),
    more.length ? <Divider key="after-rows" /> : null,
    more.length ? openRow('more', '') : null,
  ].filter(Boolean);

  const listOf = id => {
    if (id === 'effort') return levels.map(level => choice({ key: level, on: level === info.effort, first: t(effortLabel(level)), onClick: () => choose({ effort: level }), 'data-effort': level }));
    if (id === 'mode') {
      return modesOf(info).map(([key, name]) => choice({
        key, on: key === mode, first: t(name), second: t(MODE_NOTES[key]), color: key === 'bypassPermissions' ? 'error.main' : '',
        onClick: () => choose({ permission_mode: key }), 'data-mode': key,
      }));
    }
    return more.map(modelRow);
  };

  const quiet = chat.running ? <Box className="h5-chat-next" sx={{ ...QUIET, pb: 0 }}>{t('Applies from the next answer')}</Box> : null;
  const firstList = autoFocus => (
    <MenuList
      id="h5-chat-model" autoFocusItem={autoFocus} aria-label={t('Model and mode')}
      onKeyDown={event => {
        if (event.key === 'Tab') { event.preventDefault(); close(); }
        // Escape with the second surface open closes only that one.
        else if (event.key === 'Escape' && sub) { event.preventDefault(); event.stopPropagation(); closeSub(true); }
      }}
    >
      {first}
    </MenuList>
  );

  return (
    <>
      <ButtonBase id="h5-chat-selector" className="h5-chat-selector" aria-haspopup="dialog" aria-expanded={Boolean(anchor)} aria-label={`${t('Model and mode')}: ${label}`} title={label} data-mode={mode}
        onClick={event => { setView(null); setSub(null); setAnchor(event.currentTarget); }}
        sx={theme => ({
          order: 6, flex: '0 1 auto', minWidth: 36, height: 36, borderRadius: `${theme.chat.radius.inner}px`, [TOUCH]: { minWidth: 44, height: 44 },
          '@media (hover: hover)': { '&:hover > span': { backgroundImage: `linear-gradient(${theme.palette.action.hover}, ${theme.palette.action.hover})` } },
          '& > span': anchor ? { backgroundImage: `linear-gradient(${theme.palette.action.hover}, ${theme.palette.action.hover})` } : null,
        })}
      >
        <Box component="span" sx={theme => ({ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, height: 32, px: 1.25, boxSizing: 'border-box', borderRadius: `${theme.chat.radius.inner}px`, bgcolor: theme.chat.raised, fontSize: 13, whiteSpace: 'nowrap', color: bypass ? 'error.main' : 'text.primary', [NARROW]: { px: 1 } })}>
          <Box component="span" translate="no" sx={{ ...ELLIPSIS, [NARROW]: { display: 'none' } }}>{model}</Box>
          <Box component="span" translate="no" sx={{ display: 'none', ...ELLIPSIS, [NARROW]: { display: 'inline' }, [TINY]: { display: 'none' } }}>{shortModel(info) || t('Model')}</Box>
          {effort ? <Box component="span" sx={{ flex: '0 0 auto', color: bypass ? 'error.main' : 'text.secondary', [NARROW]: { display: 'none' } }}>{effort}</Box> : null}
          <Box component="span" sx={{ display: 'none', [TINY]: { display: 'inline-flex' } }}><Icon name="setting" size={20} /></Box>
        </Box>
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
          slotProps={{ paper: { id: 'h5-chat-settings', 'aria-label': t('Model and mode'), sx: { maxHeight: '85dvh', overflowY: 'auto', backgroundImage: 'none' } } }}
        >
          <Box className="h5-chat-settings-menu" sx={{ pb: 'env(safe-area-inset-bottom)' }}>
            {view ? (
              <>
                <Box data-sheet-grip="" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5 }}>
                  <IconButton id="h5-chat-back" {...named(t('Back'))} onClick={() => setView(null)} sx={{ width: 44, height: 44 }}><Icon name="chevronLeft" size={20} /></IconButton>
                  <Box component="h2" sx={{ m: 0, typography: 'subtitle1' }}>{t(TITLES[view])}</Box>
                </Box>
                <MenuList id="h5-chat-submenu" aria-label={t(TITLES[view])}>{listOf(view)}</MenuList>
              </>
            ) : <>{quiet}{firstList(false)}</>}
          </Box>
        </BottomSheet>
      ) : (
        <>
          <Popover
            open={Boolean(anchor)} anchorEl={anchor} onClose={close} disableEnforceFocus anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            slotProps={{ paper: { id: 'h5-chat-settings', role: 'dialog', 'aria-label': t('Model and mode'), sx: theme => ({ width: 300, maxHeight: '80vh', overflowY: 'auto', borderRadius: `${theme.chat.radius.card}px` }) } }}
          >
            <Box className="h5-chat-settings-menu">{quiet}{firstList(Boolean(anchor) && !sub)}</Box>
          </Popover>
          <Popper open={Boolean(anchor && sub)} anchorEl={sub && sub.row} placement="right-start" sx={{ zIndex: theme => theme.zIndex.modal + 1 }}>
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
    </>
  );
}
