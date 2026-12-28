import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import AppBar from '@mui/material/AppBar';
import Badge from '@mui/material/Badge';
import { usePulse } from './motion.mjs';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';
import { alpha } from '@mui/material/styles';
import { Pill, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { HeaderTile, useShownKind, useShownOpen, useShownState } from './StateDot.jsx';
import { keep } from './keep.mjs';
import { overlay } from './overlay.mjs';
import { COMPACT, SIDE_BY_SIDE_HEADER, TOUCH, isCompact } from './theme.mjs';
import { AGENT_NAMES, STATE_WORDS, WAITING_WORDS, stateWord } from './session-state.mjs';
import { DeviceTag, NEW_SESSION_KEYS } from './TaskDrawer.jsx';
import { PlanUsageButton } from './PlanUsage.jsx';
import { NavMenuButton } from './NavMenuButton.jsx';
import { shallowEqual } from './store.mjs';
import { countRender, useStore } from './use-store.mjs';
import { blockEnabled, setBlockEnabled, subscribe as subscribeBlock } from './input-block-state.mjs';
import { ChatMoreScreen, ViewControlScreen } from './lazy-screens.jsx';
import { BackendBadge } from './BackendBadge.jsx';
import { backendSwitchOpen } from './BackendSwitch.jsx';
import { HeaderLinksButton } from './TaskLinks.jsx';

// The device of the shown task, as the task list tags it: its row's own engine tag (h5.js tags the rows whenever the order can be changed or more than one
// device is listed), drawn by the same DeviceTag in its closed look. Without a tag (one device and no sorting, or a task its list does not show) the
// header names a remote device in plain text, as before, and this machine not at all. Only the tag is taken from the list (h5.js keeps an unchanged
// tag the same object, store.mjs `share`), so a change of another row does not draw the header.
// The menus' rows: 44px on a touch screen; with a pointer the theme's dense rows ("The dense theme" in docs/design/page-dialogs.md).
const TOUCH_ROW = { [TOUCH]: { minHeight: 44 } };
const HEADER = state => {
  const shown = state.taskList && Array.isArray(state.taskList.tasks) ? state.taskList.tasks.find(row => row.selected && row.device) : null;
  return {
    wide: state.wide, sidebarCollapsed: state.sidebarCollapsed, tasksOpen: state.tasksOpen, taskName: state.taskName, sourceLabel: state.sourceLabel,
    sessionName: state.sessionName, terminalWidth: state.terminalWidth, tag: shown ? shown.device : null,
    hasTarget: Boolean(state.shownTarget), agent: state.terminalAgent || '', backend: state.terminalBackend || null, updateDot: Boolean(state.updateDot), notebook: state.notebook, chat: state.chat, viewSwitch: state.viewSwitch,
    links: state.taskLinks || null,
    typing: state.keyboard === 'draft' && Boolean(state.softKeyboard), touch: state.input === 'touch', compact: isCompact(state),
    backendSwitch: backendSwitchOpen(state) && !state.chat, // the blue tag opens the Switch backend dialog (BackendSwitch.jsx)
  };
};
// "Input line over the prompt" (`#h5-input-block`), a switch in its row: whether a terminal session has the page's input as one row over the prompt
// ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md) or the classic bottom bar. This device's choice (browser storage
// `h5-input-block`, input-block-state.mjs): a phone and a computer may differ, and the person sets it here for the device in hand. A chat follows it too. Shown while a session is
// shown, on a phone and on a computer; a tap flips it and the menu stays.
function InputBlockRow({ remember }) {
  const on = useSyncExternalStore(subscribeBlock, blockEnabled, () => true);
  if (!remember) return null;
  return (
    <MenuItem id="h5-input-block" role="menuitemcheckbox" aria-checked={on} sx={TOUCH_ROW} onClick={() => setBlockEnabled(!on)}
      // One line in the menu; what it does is the tooltip (there is no row for it in Settings).
      title={t('On: your input is one row over the terminal\'s prompt. Off: the input bar stays at the bottom. This device only.')}>
      <ListItemIcon><Icon name="treeChevron" size={20} /></ListItemIcon>
      <ListItemText primary={t('Input line over the prompt')} />
      <Box component="span" aria-hidden="true" data-on={on || undefined} sx={SWITCH} />
    </MenuItem>
  );
}

// The computer header of a Claude session shows the switch as words while there is room, else as two icons with titles. It goes by what is really left
// ("Two views of one session" in docs/design/claude-chat-page.md): a cut task or session name turns the words into icons; the words come back when the free
// space after the names holds what they add.
const WORDS_EXTRA = 56;
// The two names of a Claude session share the room, each cut with an ellipsis. Neither is cut below a floor: the task's name keeps about 8 characters,
// the session's about 4 (a session name of up to 8 characters stays whole, as a task's does).
const WHOLE_CHARS = 8;
const headOf = (name, keep) => { const chars = Array.from(name); return chars.length > WHOLE_CHARS ? `${chars.slice(0, keep).join('')}…` : name; };
// The width of such a head, read from a hidden copy of it in the same type.
function useHeadWidth(on) {
  const sizer = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const next = on && sizer.current ? Math.ceil(sizer.current.getBoundingClientRect().width) : 0;
    if (next !== width) setWidth(next);
  });
  return [width, sizer];
}
const NARROW_BAR = 700; // below it: no device tag (the sidebar has it) and no search icon (Ctrl or Cmd+K), Plan usage without its numbers
const isCut = node => Boolean(node) && node.scrollWidth > node.clientWidth + 1;
function useIconSwitch(on) {
  const [icons, setIcons] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const bar = useRef(null);
  const spare = useRef(null);
  const refused = useRef(''); // where the words cut the name: they are not tried again until the bar or the name changes, so the two never alternate
  const measure = useCallback(() => {
    if (!bar.current || !spare.current) return;
    const name = bar.current.querySelector('#h5-session-name'); // the task's name may be cut: it gives way first
    const task = bar.current.querySelector('#h5-task-name');
    const at = `${bar.current.clientWidth}:${name ? name.scrollWidth : 0}:${task ? task.scrollWidth : 0}`;
    const cut = isCut(name) || isCut(task);
    const free = spare.current.getBoundingClientRect().width;
    setNarrow(bar.current.clientWidth < NARROW_BAR);
    setIcons(now => {
      if (cut) {
        if (!now) refused.current = at;
        return true;
      }
      return now && (refused.current === at || free < WORDS_EXTRA);
    });
  }, []);
  useLayoutEffect(() => { if (on) measure(); });
  useEffect(() => {
    if (!on || typeof ResizeObserver !== 'function' || !bar.current) return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(bar.current);
    if (spare.current) observer.observe(spare.current);
    return () => observer.disconnect();
  }, [on, measure]);
  return [on && icons, on && narrow, bar, spare];
}

// The session header ("Session header" in docs/design/page-navigation.md).
// Wide layout: a 40px bar on a computer (48px in touch input mode) that reads like a column header: the sidebar fold toggle, the kind tile of the
// session shown with its state border, its device tag and "task · session" on one line cut with an ellipsis (a click unfolds a folded sidebar), the agent and its state; at
// the right "Wide terminal", "Plan usage" (PlanUsage.jsx) and "More" (Refresh the page). Update is in the navigation rail there.
// Phone: a 56px MD2 top app bar: the menu button (opens the task drawer), the task name over a status line (tile, device tag, session, state), "Plan
// usage" (one 48px button: Claude's bars, without the numbers) and "More" ("Wide terminal" while a terminal is shown, Refresh the page,
// Update with its red dot), so the names get the rest of the bar (about 230px at 390px).
// Phone, while the draft box types with the system keyboard up (`typing`, the same rule that hides the bottom rows, Terminal.jsx `BottomArea`): ONE
// 48px row of the menu button, the state tile, the task name and More; the device tag, the status line and Plan usage come back when the keyboard goes
// (the terminal is pinned while the keyboard is up, h5.js `holdTerminalSize`, so the 8px it gains only shows more of it and nothing is resized).
// A shell notebook (`state.notebook`, "Session header" in docs/design/shell-notebook-page.md): the flask and the notebook's name over "task · path ·
// Saved" (computer) or over its shell's state (phone), the shell's chip (computer), no "Wide terminal", and "Notebook menu" with the notebook's actions
// before Refresh the page.
export function Header({ ui }) {
  const state = useStore(ui, HEADER, shallowEqual);
  countRender('Header');
  const wide = state.wide;
  const tiny = useMediaQuery(TINY_QUERY, { noSsr: true }); // below 360px the bar has no New session and Search: More offers them
  const claude = wide && Boolean(state.viewSwitch || state.chat);
  const [iconSwitch, narrowBar, barRef, spareRef] = useIconSwitch(wide && Boolean(state.viewSwitch));
  const taskName = state.taskName || t('Choose a session');
  const tight = claude && narrowBar; // the two names need the gaps too
  const [taskMin, taskSizer] = useHeadWidth(claude);
  const [sessionMin, sessionSizer] = useHeadWidth(claude && Boolean(state.sessionName));
  // A Claude session's header: the two names give way together, neither below its first characters.
  const shared = claude ? { task: { minWidth: taskMin }, session: { flex: '0 1 auto', minWidth: sessionMin } } : null;
  const docked = wide && !state.sidebarCollapsed; // the permanent sidebar is shown, so the task name opens nothing
  const fold = state.sidebarCollapsed ? 'Expand the sidebar' : 'Collapse the sidebar';
  const tag = state.tag;
  // The tag's box never shrinks: DeviceTag does not shrink inside it (`flex: 0 0 auto`, its own 104px cap and ellipsis), so a box that could shrink
  // (it once had `flex: 0 1 auto; min-width: 0`) got narrower than the tag, and the tag was drawn over the session name after it. The session name is
  // the part that gives way (`min-width: 0`, ellipsis); the state text after it stays whole.
  const device = tag ? (
    <Box id="h5-task-service" className="h5-task-service h5-task-device" component="span" sx={{ flex: '0 0 auto', display: 'inline-flex' }}>
      <DeviceTag device={tag} />
    </Box>
  ) : state.sourceLabel ? (
    <Typography id="h5-task-service" className="h5-task-service" variant="caption" component="span" color="primary.light" noWrap translate="no" title={state.sourceLabel}
      sx={{ flex: '0 1 auto', maxWidth: '40%', fontWeight: 500 }}>{state.sourceLabel}</Typography>
  ) : null;
  const nb = state.notebook;
  if (nb) return <NotebookHeader ui={ui} state={state} wide={wide} docked={docked} fold={fold} device={device} tiny={tiny} />;
  // A chat session has the header of a terminal session, part by part ("The header" in docs/design/claude-chat-page.md), so switching between the two
  // moves nothing. What only one of them can have: "Wide terminal" (a chat has no terminal to widen; `terminalWidth` keeps the last terminal's value),
  // the Switch backend dialog on the blue tag (a chat cannot switch), and a chat's side panel on a computer, in the place of "Wide terminal".
  const width = state.chat ? null : state.terminalWidth;
  const collapsed = !wide && state.typing;
  return (
    <AppBar position="static" color="default" elevation={0} className="h5-header" data-layout={wide ? 'wide' : 'phone'} data-collapsed={collapsed ? '' : undefined}
      sx={{ flex: '0 0 auto', position: 'relative', zIndex: 3, bgcolor: 'background.paper', backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', ...(collapsed ? COLLAPSED_HEADER : null), ...(state.compact ? COMPACT_HEADER : null) }}>
      {/* 47px + the 1px line = 48px on a computer and on a collapsed phone header; 55px + 1px = 56px on a phone (the skeleton in h5.html has the same heights). */}
      <Toolbar ref={barRef} data-window-drag variant="dense" disableGutters sx={{ minHeight: state.compact ? COMPACT.header - 1 : wide || collapsed ? 47 : 55, px: wide ? 1 : 0.5, gap: wide ? (tight ? 0.5 : 1) : 0.5 }}>
        {wide ? (
          // Wide layout: fold the permanent sidebar away and back (the state is remembered; entry.jsx `toggleSidebar`).
          <IconButton id="h5-sidebar-toggle" {...named(t(fold))} aria-expanded={!state.sidebarCollapsed} aria-controls="h5-tasks" onClick={() => ui.actions.toggleSidebar()} sx={{ color: 'text.secondary' }}>
            <Icon name={state.sidebarCollapsed ? 'sidebarUnfold' : 'sidebarFold'} size={22} />
          </IconButton>
        ) : (
          <NavMenuButton ui={ui} id="h5-open-tasks" className="h5-task-button" />
        )}
        {wide ? (
          <ButtonBase
            id="h5-open-tasks" className="h5-task-button" aria-expanded={state.tasksOpen && !state.sidebarCollapsed} aria-haspopup="dialog" aria-controls="h5-tasks"
            onClick={() => { if (!docked) ui.actions.openTasks(); }} tabIndex={docked ? -1 : 0} disableRipple={docked}
            // Docked, it opens nothing and looks like plain text; it still takes the pointer, so that a cut name shows its whole text (title).
            sx={theme => ({ flex: '0 1 auto', minWidth: 0, height: state.compact ? COMPACT.button : 36, justifyContent: 'flex-start', gap: tight ? 0.5 : 1, px: tight ? 0.5 : 1, borderRadius: 1, textAlign: 'left', overflow: 'hidden', cursor: docked ? 'default' : 'pointer',
              '@media (hover: hover)': { '&:hover': { bgcolor: docked ? 'transparent' : 'action.hover' } }, '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}
          >
            {state.hasTarget ? <StateTile ui={ui} agent={state.agent} chat={Boolean(state.chat)} /> : null}
            {narrowBar && docked ? null : device}
            <BackendBadge backend={state.backend} onClick={state.backendSwitch ? () => ui.actions.openBackendSwitch() : undefined} />
            <Typography id="h5-task-name" className="h5-task-name" variant="subtitle1" component="span" noWrap translate={state.taskName ? 'no' : undefined}
              title={taskName} sx={{ flex: '0 1 auto', minWidth: 0, fontWeight: 500, ...shared?.task }}>{taskName}</Typography>
            {state.sessionName ? (
              <Typography className="h5-task-subline" variant="body2" component="span" color="text.secondary" noWrap sx={{ flex: '0 100 auto', minWidth: 0, display: 'flex', gap: 0.5, ...shared?.session }}>
                <span aria-hidden="true">·</span>
                <Box id="h5-session-name" className="h5-session-name" component="span" translate="no" title={state.sessionName} sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{state.sessionName}</Box>
              </Typography>
            ) : <Box id="h5-session-name" className="h5-session-name" component="span" hidden />}
          </ButtonBase>
        ) : collapsed ? (
          <Box className="h5-task-line" sx={{ flex: '1 1 auto', minWidth: 0, pl: 0.5, display: 'flex', alignItems: 'center', gap: 1 }}>
            {state.hasTarget ? <StateTile ui={ui} agent={state.agent} chat={Boolean(state.chat)} /> : null}
            <Typography id="h5-task-name" className="h5-task-name" variant="subtitle1" component="div" noWrap translate={state.taskName ? 'no' : undefined}
              sx={{ flex: '0 1 auto', minWidth: 0, fontWeight: 500, lineHeight: '22px' }}>{taskName}</Typography>
          </Box>
        ) : (
          // A tap on the task and session name: in touch input mode it opens the navigation drawer (the recent sessions are the Recent row at the bottom),
          // else the Recent sessions switcher ("Tap the title on a phone").
          <ButtonBase id="h5-title-switch" className="h5-title-switch" component="div" aria-haspopup="dialog" onClick={() => (state.touch ? ui.actions.openTasks() : ui.actions.openSwitcher && ui.actions.openSwitcher())}
            {...named(t(state.touch ? 'Open the task list' : 'Recent sessions'))}
            sx={theme => ({ flex: '1 1 auto', minWidth: 0, pl: 0.5, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'stretch', textAlign: 'left', alignSelf: 'stretch', borderRadius: 1, '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}>
            <Typography id="h5-task-name" className="h5-task-name" variant="subtitle1" component="div" noWrap translate={state.taskName ? 'no' : undefined}
              sx={{ fontWeight: 500, lineHeight: '22px' }}>{taskName}</Typography>
            <Box className="h5-task-subline" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, height: 20, ...NARROW_SUBLINE }}>
              {state.hasTarget ? <StateTile ui={ui} agent={state.agent} chat={Boolean(state.chat)} /> : null}
              {device}
              <BackendBadge backend={state.backend} onClick={state.backendSwitch ? () => ui.actions.openBackendSwitch() : undefined} />
              <Typography id="h5-session-name" className="h5-session-name" variant="caption" component="span" color="text.secondary" noWrap translate="no" sx={{ flex: '0 1 auto', minWidth: 0 }}>{state.sessionName || ' '}</Typography>
              {state.hasTarget ? <StateWord ui={ui} /> : null}
            </Box>
          </ButtonBase>
        )}
        {wide ? (
          <>
            {state.hasTarget ? <StateHint ui={ui} agent={state.agent} /> : null}
            <Box ref={spareRef} sx={{ flex: '1 1 auto' }} />
            {claude ? (
              <>
                <Typography ref={taskSizer} className="h5-task-min" variant="subtitle1" component="span" aria-hidden="true" translate="no"
                  sx={{ ...SIZER, fontWeight: 500 }}>{headOf(taskName, WHOLE_CHARS)}</Typography>
                <Typography ref={sessionSizer} className="h5-session-min" variant="body2" component="span" aria-hidden="true" translate="no"
                  sx={{ ...SIZER, display: 'flex', gap: 0.5 }}><span>·</span><span>{headOf(state.sessionName || '', 4)}</span></Typography>
              </>
            ) : null}
          </>
        ) : null}
        {wide && width ? <WidthButton width={width} ui={ui} /> : null}
        {/* A computer's chat has its side panel (to-dos, sub-agents, background tasks) here; its model and mode are in the composer. Before the
            Terminal | Chat control, where a terminal has "Wide terminal", so that the control stays where it is. */}
        {state.chat && wide ? (
          <IconButton id="h5-chat-panel-button" {...named(t('Activity panel'))} aria-pressed={state.chat.panel} onClick={() => ui.actions.chatPanel()} sx={{ color: state.chat.panel ? 'primary.main' : 'text.secondary', bgcolor: state.chat.panel ? 'action.selected' : 'transparent' }}>
            <Icon name="sidePanel" size={22} />
          </IconButton>
        ) : null}
        {/* "Terminal" and "Chat" of a Claude session. A phone has its button in the terminal's tool row (Terminal.jsx) and, in a chat, in More. */}
        {state.viewSwitch && !collapsed && wide ? <ViewControlScreen state={state} ui={ui} icons={iconSwitch} /> : null}
        {/* A collapsed phone header shows More alone, which keeps its full width. */}
        <HeaderActions wide={wide} alone={collapsed}>
          {/* The phone's Links button (TaskLinks.jsx): a computer has the link bar under the header. */}
          {!wide && !collapsed ? <HeaderLinksButton ui={ui} info={state.links} /> : null}
          <NewSessionButton ui={ui} touch={state.touch} />
          {narrowBar ? null : <SearchButton ui={ui} />}
          <PlanUsageButton ui={ui} phone={!wide} compact={narrowBar} />
          <MoreMenu ui={ui} phone={!wide} updateDot={state.updateDot} width={wide ? null : width} remember={state.hasTarget}
            offerNew={!wide && tiny} offerSearch={narrowBar || (!wide && tiny)} links={state.links} chat={Boolean(state.chat)} />
        </HeaderActions>
      </Toolbar>
    </AppBar>
  );
}

// The buttons at the right end. On a phone they are one group, side by side (theme.mjs `SIDE_BY_SIDE_HEADER`); a computer's header has them in the bar.
function HeaderActions({ wide, alone = false, children }) {
  if (wide) return children;
  return <Box className="h5-header-actions" sx={[{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5 }, alone ? null : SIDE_BY_SIDE_HEADER, LONE_MORE]}>{children}</Box>;
}

// A computer's header is 40px: its icon buttons are 32px (the icons as they are), the plan usage button and the Terminal / Chat switch shrink with it.
const COMPACT_HEADER = {
  '& .MuiIconButton-root': { width: COMPACT.button, height: COMPACT.button, padding: 0 },
  '& #h5-usage': { height: 30, minHeight: 0 },
  '& .MuiToggleButton-root': { height: 26, minHeight: 0, paddingTop: 0, paddingBottom: 0 },
};
// A copy that is only measured: out of the flow, not seen, not read.
const SIZER = { position: 'absolute', top: 0, left: 0, visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'nowrap' };
// The collapsed phone header keeps Plan usage mounted (its details may be anchored to it) and only hides it; New session and the search icon go with it (they are back when the keyboard is).
const COLLAPSED_HEADER = { '& #h5-usage, & #h5-search, & #h5-header-new-session': { display: 'none' } };

// Below this width the header has no room for New session and Search; More has them.
const TINY_QUERY = '(max-width: 359.98px)';
const HIDDEN_WHEN_TINY = { [`@media ${TINY_QUERY}`]: { display: 'none' } };
// Below `TINY_QUERY` More can be left alone (no plan usage, no links): it keeps a button's full width then.
const LONE_MORE = { [`@media ${TINY_QUERY}`]: { [TOUCH]: { '& > #h5-header-more:not(#h5-usage ~ *):not(#h5-header-links ~ *)': { width: 44, minWidth: 44 } } } };
// On a phone 360 to 429px wide the four buttons leave the status line little room for both the session name and "· running" / "· needs you": the words step
// aside (the coloured dot before the tag says the state). Below 360px New session and Search are hidden and the words are back.
const NARROW_SUBLINE = { '@media (min-width: 360px) and (max-width: 429.98px)': { '& .h5-header-state': { display: 'none' } } };

// "New session" (`#h5-header-new-session`; `#h5-new-session` is the dialog): the dialog of the task shown, the same one its row's "+" and Cmd/Ctrl+Shift+O open
// (h5.js `newSessionFromEmpty`, which also serves a task without a session yet); "New task" while no task is shown. The row's "+" is missing only for a task of
// an offline engine known from an earlier read, which cannot be shown, so the button is never disabled. Below 360px it steps aside, as Search does.
const newSession = ui => (ui.get().taskName ? ui.actions.newSessionFromEmpty() : ui.actions.openNewTask());
function NewSessionButton({ ui, touch }) {
  const label = t('New session');
  return (
    <IconButton id="h5-header-new-session" aria-label={label} title={touch ? label : label + NEW_SESSION_KEYS} aria-haspopup="dialog"
      onClick={() => newSession(ui)}
      sx={{ color: 'text.secondary', ...HIDDEN_WHEN_TINY }}>
      <Icon name="add" size={22} />
    </IconButton>
  );
}

// "Search" (`#h5-search`): opens the search and command bar (CommandBar.jsx; "The search and command bar" in docs/design/apps-and-navigation.md), which finds apps, sessions, tasks and
// settings. The other ways in are Ctrl or Cmd+K and, on a phone, the pull down on this header (CommandGestures.jsx). No column of the multi-column view has one. On a phone narrower than
// 360px the icon steps aside (the session name would have no room; the pull down is still there).
function SearchButton({ ui }) {
  const label = t('Search');
  return (
    <IconButton id="h5-search" {...named(label)} aria-haspopup="dialog" onClick={() => ui.actions.openCommandBar && ui.actions.openCommandBar({ how: 'icon' })} sx={{ color: 'text.secondary', ...HIDDEN_WHEN_TINY }}>
      <Icon name="search" size={22} />
    </IconButton>
  );
}

// The session header of a shell notebook (see `Header`). The shell's words come from the view (scripts/notebook/model.mjs `kernelStatus`); the flask
// tile carries the session state border (running arc, the breathing border while a command waits for input, the thin line while only the shell is alive).
const NOTEBOOK_ACTION = { run: 'run-all', stop: 'interrupt' };
function NotebookTile({ nb }) {
  const tone = nb.kernel ? nb.kernel.tone : 'stopped';
  const state = tone === 'waiting' ? 'waiting' : nb.running ? 'running' : 'idle';
  return <HeaderTile state={state} open={tone !== 'stopped'} agent="notebook" className="h5-header-tile" />;
}
function NotebookHeader({ ui, state, wide, docked, fold, device, tiny }) {
  const nb = state.notebook;
  const kernel = nb.kernel;
  const name = state.sessionName || t('Shell notebook');
  const down = !nb.live && nb.everLive;
  const saved = nb.saved ? t(down ? 'Reconnecting…' : nb.saved) : '';
  const words = !kernel ? t('Loading…') : down ? t('reconnecting…') : t(kernel.text);
  const busy = nb.running || nb.queued > 0;
  const waiting = down || Boolean(kernel && kernel.tone === 'waiting');
  const stateText = (id, sx) => (
    <Typography id={id} className={id} variant="caption" component="span" role="status" noWrap translate="no" color={waiting ? 'warning.main' : 'text.secondary'}
      data-tone={kernel ? kernel.tone : undefined} sx={sx}>{words}</Typography>
  );
  return (
    <AppBar position="static" color="default" elevation={0} className="h5-header h5-header-notebook" data-layout={wide ? 'wide' : 'phone'}
      sx={{ flex: '0 0 auto', position: 'relative', zIndex: 3, bgcolor: 'background.paper', backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', ...(state.compact ? COMPACT_HEADER : null) }}>
      <Toolbar data-window-drag variant="dense" disableGutters sx={{ minHeight: state.compact ? COMPACT.header - 1 : wide ? 47 : 55, px: wide ? 1 : 0.5, gap: wide ? 1 : 0.5 }}>
        {wide ? (
          <IconButton id="h5-sidebar-toggle" {...named(t(fold))} aria-expanded={!state.sidebarCollapsed} aria-controls="h5-tasks" onClick={() => ui.actions.toggleSidebar()} sx={{ color: 'text.secondary' }}>
            <Icon name={state.sidebarCollapsed ? 'sidebarUnfold' : 'sidebarFold'} size={22} />
          </IconButton>
        ) : (
          <NavMenuButton ui={ui} id="h5-open-tasks" className="h5-task-button" />
        )}
        {wide ? (
          // One line, as every session's header: the task, then the notebook's name. The file's path (and "Saved") is the tooltip; "Saving…",
          // "Not saved, retrying…" and "Reconnecting…" are also said on the line.
          <ButtonBase
            id="h5-open-tasks" className="h5-task-button" aria-expanded={state.tasksOpen && !state.sidebarCollapsed} aria-haspopup="dialog" aria-controls="h5-tasks"
            onClick={() => { if (!docked) ui.actions.openTasks(); }} tabIndex={docked ? -1 : 0} disableRipple={docked}
            title={[nb.path && keep(nb.path), saved].filter(Boolean).join(' · ')}
            sx={theme => ({ flex: '0 1 auto', minWidth: 0, height: state.compact ? COMPACT.button : 36, justifyContent: 'flex-start', gap: 1, px: 1, borderRadius: 1, textAlign: 'left', overflow: 'hidden', cursor: docked ? 'default' : 'pointer',
              '@media (hover: hover)': { '&:hover': { bgcolor: docked ? 'transparent' : 'action.hover' } }, '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}
          >
            <NotebookTile nb={nb} />
            <Typography id="h5-task-name" className="h5-task-name" variant="subtitle1" component="span" noWrap translate="no" sx={{ flex: '0 1 auto', minWidth: 0, fontWeight: 500 }}>{state.taskName}</Typography>
            <Typography className="h5-task-subline" variant="body2" component="span" color="text.secondary" noWrap sx={{ flex: '0 100 auto', minWidth: 0, display: 'flex', gap: 0.5 }}>
              <span aria-hidden="true">·</span>
              <Box id="h5-session-name" className="h5-session-name h5-notebook-title" component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</Box>
            </Typography>
            <Typography id="h5-notebook-sub" className="h5-notebook-sub" variant="caption" component="span" color="text.secondary" noWrap sx={{ flex: '0 0 auto', ...(!down && nb.saved === 'Saved' ? { display: 'none' } : null) }}>{saved}</Typography>
          </ButtonBase>
        ) : (
          <Box sx={{ flex: '1 1 auto', minWidth: 0, pl: 0.5 }}>
            <Typography id="h5-session-name" className="h5-session-name h5-notebook-title" variant="subtitle1" component="div" noWrap translate="no" sx={{ fontWeight: 500, lineHeight: '22px' }}>{name}</Typography>
            <Box className="h5-task-subline" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, height: 20 }}>
              <NotebookTile nb={nb} />
              {device}
              {stateText('h5-notebook-kernel', { flex: '0 1 auto', minWidth: 0 })}
            </Box>
          </Box>
        )}
        {wide ? <Box sx={{ flex: '1 1 auto' }} /> : null}
        {wide ? (
          <>
            <IconButton id="h5-notebook-run-all" {...named(t('Run all'))} disabled={!nb.code} onClick={() => ui.actions.notebookAction(NOTEBOOK_ACTION.run)} sx={{ color: 'text.secondary' }}>
              <Icon name="runAll" size={20} />
            </IconButton>
            {busy ? (
              <IconButton id="h5-notebook-stop" {...named(t('Stop'))} onClick={() => ui.actions.notebookAction(NOTEBOOK_ACTION.stop)} sx={{ color: 'text.secondary' }}>
                <Icon name="stopSquare" size={16} />
              </IconButton>
            ) : null}
            {stateText('h5-notebook-chip', { flex: '0 1 auto', minWidth: 0, px: 0.5 })}
          </>
        ) : null}
        <HeaderActions wide={wide}>
          <NewSessionButton ui={ui} touch={state.touch} />
          <SearchButton ui={ui} />
          <PlanUsageButton ui={ui} phone={!wide} />
          {!wide ? <HeaderLinksButton ui={ui} info={state.links} /> : null}
          <MoreMenu ui={ui} phone={!wide} updateDot={state.updateDot} notebook={wide ? true : { busy, code: nb.code }} offerNew={!wide && tiny} offerSearch={!wide && tiny} links={state.links} />
        </HeaderActions>
      </Toolbar>
    </AppBar>
  );
}
const NOTEBOOK_ITEMS = [['rename', 'Rename', 'edit'], ['download', 'Download .ipynb', 'download'], ['clear', 'Clear outputs', 'close'], ['stop-shell', 'Stop shell', 'stopSquare'], ['restart', 'Restart shell', 'reload']];
// On a phone the header has no room for Run all and Stop: they lead the menu (`notebook` is then { busy, code }).
const notebookItems = notebook => (notebook === true ? NOTEBOOK_ITEMS
  : [['run-all', 'Run all', 'runAll', !notebook.code], ['interrupt', 'Stop', 'stopSquare', !notebook.busy], ...NOTEBOOK_ITEMS]);

// The parts that show the live state of the session (running / needs you / idle, StateDot.jsx `useShownState`) subscribe to it themselves, so an
// activity push draws them only when that state changes and never the header.
const becameWaiting = (now, before) => now === 'waiting' && before !== 'waiting';
function StateTile({ ui, agent, chat }) {
  const state = useShownState(ui) || 'idle';
  usePulse(() => document.querySelector('.h5-header-tile'), state, becameWaiting); // the shown session starts to need the person: one pulse
  const open = useShownOpen(ui);
  return <HeaderTile state={state} open={open} agent={agent} chat={chat} className="h5-header-tile" />;
}
// Computer: the agent and "running" in a caption after the names (as a column header shows the agent), or a "Needs you" chip ("Needs selection" /
// "Needs acceptance" while it waits at that kind of question).
function StateHint({ ui, agent }) {
  const state = useShownState(ui);
  const kind = useShownKind(ui);
  if (state === 'waiting') return <Pill className="h5-header-needs" data-waiting={kind || undefined} label={t(WAITING_WORDS[kind] || 'Needs you')} tone="warning" sx={{ flex: '0 0 auto', height: 22, px: 1, typography: 'caption', fontWeight: 500 }} />;
  if (state !== 'running') return null;
  return (
    <Typography className="h5-header-hint" variant="caption" component="span" color="text.secondary" noWrap sx={{ flex: '0 0 auto' }}>
      {[AGENT_NAMES[agent], t(STATE_WORDS.running)].filter(Boolean).join(' · ')}
    </Typography>
  );
}
// Phone: "· running" / "· needs you" after the session name on the status line.
function StateWord({ ui }) {
  const state = useShownState(ui);
  const kind = useShownKind(ui);
  if (state !== 'running' && state !== 'waiting') return null;
  return (
    <Typography className="h5-header-state" variant="caption" component="span" noWrap color={state === 'waiting' ? 'warning.main' : 'text.secondary'} sx={{ flex: '0 0 auto' }}>
      {`· ${t(stateWord(STATE_WORDS, state, kind))}`}
    </Typography>
  );
}

// "More" at the right end of the header: Refresh the page (`#h5-refresh`: the cache cleared and the page loaded again), and on a phone Update (the
// rail's updater opens its dialog: `ui.actions.openUpdate`, registered by Update.jsx `UpdateButton`; the focus comes back to this button). The red dot of
// a waiting update shows on the button too, so it is seen without opening the menu.
// On a phone, while a terminal is shown (`width`, h5.js `state.terminalWidth`), the terminal width comes first (`#h5-term-width`, "Terminal width:
// 160 columns" with a ›, its icon in the primary colour while Wide): it replaces this menu with the width choices (`WidthMenu` with its Back row, at the
// same place), since the bar has no room for the computer's switch.
// After it, while a session is shown (`remember`; a terminal or a chat), the "Input line over the prompt" switch (`InputBlockRow`). The mouse handle's options are in
// Settings, "Mouse handle" (MouseHandleSettings.jsx), not here.
// The session's own actions (Rename, Copy text, Restart, Switch backend, Fork, Remember this, Delete session) are not here: they are in the session row's
// menu in the task list, on a phone and on a computer ("Session actions" in docs/design/page-terminal-and-bottom-bar.md).
function MoreMenu({ ui, phone, updateDot, notebook = false, width = null, remember = false, offerNew = false, offerSearch = false, links = null, chat = false }) {
  const anchor = useRef(null);
  const [open, setOpen] = useState(false);
  const [widthOpen, setWidthOpen] = useState(false);
  const label = t(notebook ? 'Notebook menu' : 'More');
  const dot = phone && updateDot;
  const widthItem = phone && !notebook && width ? width : null;
  const wideNow = Boolean(widthItem && widthItem.mode === 'wide');
  useEffect(() => { if (!widthItem && widthOpen) setWidthOpen(false); }, [widthItem, widthOpen]); // the terminal went (a notebook, no session): the list goes too
  // A notebook action runs once the menu has gone, so the focus the menu gives back cannot leave the restart dialog's button.
  const chosen = useRef(null);
  const afterClose = () => { const name = chosen.current; chosen.current = null; if (name) ui.actions.notebookAction(name); };
  return (
    <>
      <IconButton id="h5-header-more" ref={anchor} {...named(label)} aria-haspopup="menu" aria-expanded={open || (widthOpen && Boolean(widthItem))}
        aria-controls={open ? 'h5-header-more-menu' : widthOpen && widthItem ? 'h5-term-width-menu' : undefined}
        data-attention={dot ? 'true' : undefined} onClick={() => setOpen(true)} sx={{ color: 'text.secondary' }}>
        <Badge variant="dot" color="error" invisible={!dot} overlap="circular"><Icon name="taskMore" size={22} /></Badge>
      </IconButton>
      <Menu id="h5-header-more-menu" anchorEl={anchor.current} open={open} onClose={() => setOpen(false)} slotProps={{ list: { 'aria-label': label, dense: !phone }, transition: { onExited: afterClose } }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {/* What the bar does not show: a phone narrower than 360px (New session, Search) and a narrow computer window (Search). */}
        {offerNew ? (
          <MenuItem id="h5-header-more-new" aria-haspopup="dialog" onClick={() => { setOpen(false); newSession(ui); }} sx={TOUCH_ROW}>
            <ListItemIcon><Icon name="add" size={20} /></ListItemIcon>
            <ListItemText>{t('New session')}</ListItemText>
          </MenuItem>
        ) : null}
        {offerSearch ? (
          <MenuItem id="h5-header-more-search" aria-haspopup="dialog" onClick={() => { setOpen(false); if (ui.actions.openCommandBar) ui.actions.openCommandBar({ how: 'icon' }); }} sx={TOUCH_ROW}>
            <ListItemIcon><Icon name="search" size={20} /></ListItemIcon>
            <ListItemText>{t('Search')}</ListItemText>
          </MenuItem>
        ) : null}
        {widthItem ? (
          <MenuItem id="h5-term-width" aria-haspopup="menu" data-mode={widthItem.mode} data-cols={wideNow ? widthItem.cols : undefined}
            onClick={() => { setOpen(false); setWidthOpen(true); }} sx={TOUCH_ROW}>
            <ListItemIcon sx={wideNow ? { color: 'primary.light' } : undefined}><Icon name="columnWidth" size={20} /></ListItemIcon>
            <ListItemText>{widthLabel(widthItem)}</ListItemText>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary', ml: 2 }}><Icon name="treeChevron" size={16} /></Box>
          </MenuItem>
        ) : null}
        {/* A chat's own rows: what its plus no longer offers (ChatComposer.jsx `ChatMoreItems`). */}
        {chat ? <ChatMoreScreen ui={ui} state={ui.get()} onClose={() => setOpen(false)} /> : null}
        {/* "Add links…" of a task without links, else "Links" (the menu, or the sheet of a phone); a task whose engine has no links says so (docs/design/task-links.md). */}
        {links && (links.ok || links.hint) ? (
          <MenuItem id="h5-header-links-item" disabled={!links.ok} aria-haspopup="dialog"
            onClick={() => {
              setOpen(false);
              if (links.links.length) ui.actions.openLinksList(anchor.current); else ui.actions.openTaskLinks(links.ref, { focus: 'paste' });
            }} sx={TOUCH_ROW}>
            <ListItemIcon><Icon name="link" size={20} /></ListItemIcon>
            <ListItemText primary={t(links.links.length ? 'Links' : 'Add links…')} secondary={links.ok ? null : t(links.hint)} slotProps={{ secondary: { sx: { whiteSpace: 'normal' } } }} />
          </MenuItem>
        ) : null}
        <InputBlockRow remember={remember} />
        {remember ? (
          <MenuItem id="h5-header-editor" onClick={() => { setOpen(false); ui.actions.openEditor(); }} sx={TOUCH_ROW}>
            <ListItemIcon><Icon name="edit" size={20} /></ListItemIcon>
            <ListItemText>{t('Open editor')}</ListItemText>
          </MenuItem>
        ) : null}
        {notebook ? notebookItems(notebook).map(([name, text, iconName, off]) => (
          <MenuItem key={name} className="h5-notebook-action" data-action={name} disabled={off} onClick={() => { chosen.current = name; setOpen(false); }} sx={TOUCH_ROW}>
            <ListItemIcon><Icon name={iconName} size={20} /></ListItemIcon>
            <ListItemText>{t(text)}</ListItemText>
          </MenuItem>
        )) : null}
        {notebook ? <Divider /> : null}
        <MenuItem id="h5-refresh" onClick={() => { setOpen(false); ui.actions.refresh(); }} sx={TOUCH_ROW}>
          <ListItemIcon><Icon name="reload" size={20} /></ListItemIcon>
          <ListItemText>{t('Refresh the page')}</ListItemText>
        </MenuItem>
        {phone ? (
          <MenuItem id="h5-header-update" data-attention={updateDot ? 'true' : undefined} aria-haspopup="dialog"
            onClick={() => { setOpen(false); if (ui.actions.openUpdate) ui.actions.openUpdate(anchor.current); }} sx={TOUCH_ROW}>
            <ListItemIcon><Badge variant="dot" color="error" invisible={!updateDot} overlap="circular"><SystemUpdateAltIcon sx={{ fontSize: 20 }} /></Badge></ListItemIcon>
            <ListItemText>{t('Update')}</ListItemText>
          </MenuItem>
        ) : null}
      </Menu>
      {widthItem ? (
        <WidthMenu anchorEl={anchor.current} open={widthOpen} width={widthItem} ui={ui} onClose={() => setWidthOpen(false)} onBack={() => { setWidthOpen(false); setOpen(true); }}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }} />
      ) : null}
    </>
  );
}

// The look of an MD2 switch (a 34 x 14 track, a 20px thumb; on: the primary colour) drawn by one span: MUI's Switch is not in the first screen.
const SWITCH = theme => ({
  position: 'relative', flex: '0 0 auto', ml: 2, width: 34, height: 14, borderRadius: 7, bgcolor: alpha(theme.palette.common.white, 0.3),
  '&::after': { content: '""', position: 'absolute', top: -3, left: 0, width: 20, height: 20, borderRadius: '50%', bgcolor: 'grey.300', boxShadow: 1, transition: 'transform 150ms' },
  '&[data-on]': { bgcolor: alpha(theme.palette.primary.main, 0.5), '&::after': { transform: 'translateX(14px)', bgcolor: 'primary.main' } },
});
const WIDE_CHOICES = [200, 500, 1000, 2000]; // public/js/terminal-gestures.js `WIDE_CHOICES`
// The current width in words: the phone's menu item and the computer's switch say it ("Terminal width: 160 columns").
const widthLabel = width => (width.mode === 'wide' ? t(`Terminal width: ${width.cols} columns`) : t('Terminal width: Fit to screen'));
// The width choices (`#h5-term-width-menu`): Fit to screen, 200, 500, 1000 or 2000 columns, radio items with the current one ticked (and selected). From the
// phone's More menu it starts with a Back row (`#h5-term-width-back`, `onBack`) that shows the More menu again.
function WidthMenu({ anchorEl, open, width, ui, onClose, onBack = null, ...position }) {
  const wide = width.mode === 'wide';
  const pick = choice => { onClose(); ui.actions.setTerminalWidth(choice === 'fit' ? { mode: 'fit' } : { mode: 'wide', cols: choice }); };
  const choice = (key, current, text, cols) => (
    <MenuItem key={key} role="menuitemradio" aria-checked={current} selected={current} data-cols={cols} onClick={() => pick(cols || 'fit')} sx={TOUCH_ROW}>
      <ListItemIcon>{current ? <Icon name="check" size={20} /> : null}</ListItemIcon>
      <ListItemText>{text}</ListItemText>
    </MenuItem>
  );
  return (
    <Menu id="h5-term-width-menu" anchorEl={anchorEl} open={open} onClose={onClose} slotProps={{ list: { 'aria-label': t('Wide terminal') } }} {...position}>
      {onBack ? (
        <MenuItem id="h5-term-width-back" onClick={onBack} sx={TOUCH_ROW}>
          <ListItemIcon><Icon name="back" size={20} /></ListItemIcon>
          <ListItemText>{t('Back')}</ListItemText>
        </MenuItem>
      ) : null}
      {onBack ? <Divider /> : null}
      {choice('fit', !wide, t('Fit to screen'))}
      {WIDE_CHOICES.map(cols => choice(cols, wide && width.cols === cols, t(`${cols} columns, scroll sideways`), cols))}
    </Menu>
  );
}

// The terminal width switch of the computer's header (h5.js `setTerminalWidth`, "Terminal width" in docs/design/page-terminal-and-bottom-bar.md; the
// phone has it in More). Its name (`aria-label` = `title`) is the current width ("Terminal width: 160 columns"). A tap switches Fit <-> Wide (the PTY
// gets the chosen column count and the screen moves sideways). A long press (500 ms) or a right click opens `WidthMenu`: Fit to screen, 200, 500, 1000 or
// 2000 columns, the current one ticked.
const LONG_PRESS_MS = 500;
const LIFT_OPEN_MS = 400; // a long press without a following click (some browsers send none) opens the menu this long after the lift
export function WidthButton({ width, ui }) {
  const anchor = useRef(null);
  // A long press is only marked while the finger is down. The menu opens from the click that follows the lift (it lands on this button,
  // before the menu's backdrop exists); opening it on pointerup let that click land on the new backdrop and close the menu at once. A browser
  // that sends no click after a long press opens it after LIFT_OPEN_MS instead.
  const press = useRef({ timer: 0, long: false, touch: false, lift: 0 });
  const [open, setOpen] = useState(false);
  const wide = width.mode === 'wide';
  const label = widthLabel(width); // its name says the current width, so it is seen without opening the menu
  const stop = () => { clearTimeout(press.current.timer); press.current.timer = 0; };
  return (
    <>
      <IconButton
        id="h5-term-width" ref={anchor} {...named(label)} aria-pressed={wide} aria-haspopup="menu" aria-expanded={open} data-cols={wide ? width.cols : undefined}
        sx={wide ? { color: 'primary.light' } : undefined}
        onPointerDown={event => {
          press.current.touch = event.pointerType !== 'mouse';
          if (event.button) return;
          stop();
          press.current.long = false;
          press.current.timer = setTimeout(() => { press.current.timer = 0; press.current.long = true; }, LONG_PRESS_MS);
        }}
        onPointerUp={() => { stop(); if (press.current.long) { clearTimeout(press.current.lift); press.current.lift = setTimeout(() => { press.current.lift = 0; if (press.current.long) { press.current.long = false; setOpen(true); } }, LIFT_OPEN_MS); } }}
        onPointerLeave={stop} onPointerCancel={() => { stop(); press.current.long = false; }}
        // A right click opens the menu at once; a touch long press (which also fires contextmenu on Android) waits for the lift.
        onContextMenu={event => { event.preventDefault(); if (press.current.touch) { stop(); press.current.long = true; } else setOpen(true); }}
        onClick={() => { if (press.current.long) { press.current.long = false; clearTimeout(press.current.lift); press.current.lift = 0; setOpen(true); return; } ui.actions.toggleTerminalWidth(); }}
      >
        <Icon name="columnWidth" size={22} />
      </IconButton>
      <WidthMenu anchorEl={anchor.current} open={open} width={width} ui={ui} onClose={() => setOpen(false)} />
    </>
  );
}
