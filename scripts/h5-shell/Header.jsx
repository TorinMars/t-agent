import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';
import { alpha } from '@mui/material/styles';
import { Pill, PulseBadge, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { Dot, useShownKind, useShownState } from './StateDot.jsx';
import { overlay } from './overlay.mjs';
import { AGENT_NAMES, STATE_WORDS, WAITING_WORDS, stateWord } from './session-state.mjs';
import { DeviceTag } from './TaskDrawer.jsx';
import { PlanUsageButton } from './PlanUsage.jsx';
import { waitingCount } from './waiting.mjs';
import { shallowEqual } from './store.mjs';
import { countRender, useStore } from './use-store.mjs';
import { localGet, localSet } from './local-keys.mjs';
import { fadeIdle, fanOn, handleShown, setFadeIdle, setFanOn, setHandleShown } from './handle-options.mjs';
import { blockEnabled, setBlockEnabled, subscribe as subscribeBlock } from './input-block-state.mjs';
import { ChatChipsScreen, openVscode, openWorkflowRun } from './lazy-screens.jsx';
import { BackendBadge } from './BackendBadge.jsx';
import { backendSwitchOpen } from './BackendSwitch.jsx';

// The device of the shown task, as the task list tags it: its row's own engine tag (h5.js tags the rows whenever the order can be changed or more than one
// device is listed), drawn by the same DeviceTag in its closed look. Without a tag (one device and no sorting, or a task its list does not show) the
// header names a remote device in plain text, as before, and this machine not at all. Only the tag is taken from the list (h5.js keeps an unchanged
// tag the same object, store.mjs `share`), so a change of another row does not draw the header.
const HEADER = state => {
  const shown = state.taskList && Array.isArray(state.taskList.tasks) ? state.taskList.tasks.find(row => row.selected && row.device) : null;
  return {
    wide: state.wide, sidebarCollapsed: state.sidebarCollapsed, tasksOpen: state.tasksOpen, taskName: state.taskName, sourceLabel: state.sourceLabel,
    sessionName: state.sessionName, terminalWidth: state.terminalWidth, tag: shown ? shown.device : null,
    hasTarget: Boolean(state.shownTarget), agent: state.terminalAgent || '', backend: state.terminalBackend || null, updateDot: Boolean(state.updateDot), notebook: state.notebook, chat: state.chat,
    waiting: waitingCount(state.terminalActivity, state.shownTarget), typing: state.keyboard === 'draft' && Boolean(state.softKeyboard), touch: state.input === 'touch', vscodeOff: vscodeKnownOff(state),
    backendSwitch: backendSwitchOpen(state) && !state.chat, // the blue tag opens the Switch backend dialog (BackendSwitch.jsx)
  };
};
// "Open in VS Code" is left out for a remote engine whose `/info` was read and lists no 'vscode:web'; one not read yet shows it (it answers 501).
const vscodeKnownOff = ({ shownTarget: shown, sources }) => {
  const from = shown && sources.find(item => item.key === shown.sourceKey);
  return Boolean(from && from.capabilities && !from.capabilities.includes('vscode:web'));
};

// "Run browser workflow…" (`#h5-header-workflow`) of the More menu, right after "Open in VS Code": only while the shown session is an agent terminal (Claude: the only kind
// that can take over when a step fails). It opens the Run dialog with this session fixed (lazy-screens.jsx `openWorkflowRun`). It reads
// the kind of the session itself, so the menu's own props stay as they are.
function WorkflowRunRow({ ui, remember, onChosen }) {
  const agent = useStore(ui, state => state.terminalAgent || '');
  if (!remember || agent !== 'claude') return null;
  return (
    <MenuItem id="h5-header-workflow" aria-haspopup="dialog" onClick={() => { onChosen(); openWorkflowRun(ui, { session: ui.get().shownTarget }); }} sx={{ minHeight: 44 }}>
      <ListItemIcon><Icon name="play" size={20} /></ListItemIcon>
      <ListItemText>{t('Run browser workflow…')}</ListItemText>
    </MenuItem>
  );
}

// "Input block on the left edge" (`#h5-input-block`), a switch in its row next to the mouse ball's: this device's choice (browser storage `h5-input-block`, input-block-state.mjs)
// whether a Claude terminal on a computer has the draft input bar as a small block on the left edge instead of the bar at the bottom ("The input block on the left edge"
// in docs/design/page-terminal-and-bottom-bar.md). Shown while a terminal is shown and the input is a mouse (the block exists only there); a tap flips it and the menu stays.
function InputBlockRow({ ui, remember }) {
  const pointer = useStore(ui, state => state.input === 'pointer');
  const on = useSyncExternalStore(subscribeBlock, blockEnabled, () => true);
  if (!remember || !pointer) return null;
  return (
    <MenuItem id="h5-input-block" role="menuitemcheckbox" aria-checked={on} sx={SWITCH_ROW} onClick={() => setBlockEnabled(!on)}>
      <ListItemIcon><Icon name="treeChevron" size={20} /></ListItemIcon>
      <ListItemText primary={t('Input block on the left edge')} secondary={t('Off: the input bar stays at the bottom. On: in a Claude terminal it is a small block on the left edge.')} />
      <Box component="span" aria-hidden="true" data-on={on || undefined} sx={SWITCH} />
    </MenuItem>
  );
}

// The session header ("Session header" in docs/design/page-navigation.md).
// Computer (wide layout): a dense 48px bar that reads like a column header: the sidebar fold toggle, the state dot of the
// session shown, its device tag and "task · session" on one line cut with an ellipsis (a click unfolds a folded sidebar), the agent and its state; at
// the right "Wide terminal", "Plan usage" (PlanUsage.jsx) and "More" (Refresh the page). Update is in the navigation rail there.
// Phone: a 56px MD2 top app bar: the menu button (opens the task drawer), the task name over a status line (dot, device tag, session, state), "Plan
// usage" (one 48px button: Claude's bars, without the numbers) and "More" ("Wide terminal" while a terminal is shown, Refresh the page,
// Update with its red dot), so the names get the rest of the bar (about 230px at 390px).
// Phone, while the draft box types with the system keyboard up (`typing`, the same rule that hides the bottom rows, Terminal.jsx `BottomArea`): ONE
// 48px row of the menu button, the state dot, the task name and More; the device tag, the status line and Plan usage come back when the keyboard goes
// (the terminal is pinned while the keyboard is up, h5.js `holdTerminalSize`, so the 8px it gains only shows more of it and nothing is resized).
// A shell notebook (`state.notebook`, "Session header" in docs/design/shell-notebook-page.md): the flask and the notebook's name over "task · path ·
// Saved" (computer) or over its shell's state (phone), the shell's chip (computer), no "Wide terminal", and "Notebook menu" with the notebook's actions
// before Refresh the page.
export function Header({ ui }) {
  const state = useStore(ui, HEADER, shallowEqual);
  countRender('Header');
  const wide = state.wide;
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
  const taskName = state.taskName || t('Choose a task');
  const nb = state.notebook;
  if (nb) return <NotebookHeader ui={ui} state={state} wide={wide} docked={docked} fold={fold} device={device} />;
  const collapsed = !wide && state.typing;
  return (
    <AppBar position="static" color="default" elevation={0} className="h5-header" data-layout={wide ? 'wide' : 'phone'} data-collapsed={collapsed ? '' : undefined}
      sx={{ flex: '0 0 auto', position: 'relative', zIndex: 3, bgcolor: 'background.paper', backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', ...(collapsed ? COLLAPSED_HEADER : null) }}>
      {/* 47px + the 1px line = 48px on a computer and on a collapsed phone header; 55px + 1px = 56px on a phone (the skeleton in h5.html has the same heights). */}
      <Toolbar variant="dense" disableGutters sx={{ minHeight: wide || collapsed ? 47 : 55, px: wide ? 1 : 0.5, gap: wide ? 1 : 0.5 }}>
        {wide ? (
          // Wide layout: fold the permanent sidebar away and back (the state is remembered; entry.jsx `toggleSidebar`).
          <IconButton id="h5-sidebar-toggle" {...named(t(fold))} aria-expanded={!state.sidebarCollapsed} aria-controls="h5-tasks" onClick={() => ui.actions.toggleSidebar()} sx={{ color: 'text.secondary' }}>
            <Icon name={state.sidebarCollapsed ? 'sidebarUnfold' : 'sidebarFold'} size={22} />
          </IconButton>
        ) : (
          <IconButton id="h5-open-tasks" className="h5-task-button" {...named(t('Tasks'))} aria-expanded={state.tasksOpen} aria-haspopup="dialog" aria-controls="h5-tasks"
            onClick={() => ui.actions.openTasks()}>
            <PulseBadge className="h5-waiting-badge" badgeContent={state.waiting} max={99} color="error" invisible={!state.waiting} overlap="circular" sx={WAITING_BADGE_SX}><Icon name="menu" size={22} /></PulseBadge>
          </IconButton>
        )}
        {wide ? (
          <ButtonBase
            id="h5-open-tasks" className="h5-task-button" aria-expanded={state.tasksOpen && !state.sidebarCollapsed} aria-haspopup="dialog" aria-controls="h5-tasks"
            onClick={() => ui.actions.openTasks()} tabIndex={docked ? -1 : 0}
            sx={theme => ({ flex: '0 1 auto', minWidth: 0, height: 36, justifyContent: 'flex-start', gap: 1, px: 1, borderRadius: 1, textAlign: 'left', pointerEvents: docked ? 'none' : 'auto',
              '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } }, '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}
          >
            {state.hasTarget ? <StateDot ui={ui} /> : null}
            {device}
            <BackendBadge backend={state.backend} onClick={state.backendSwitch ? () => ui.actions.openBackendSwitch() : undefined} />
            <Typography id="h5-task-name" className="h5-task-name" variant="subtitle1" component="span" noWrap translate={state.taskName ? 'no' : undefined}
              sx={{ flex: '0 1 auto', minWidth: 0, fontWeight: 500 }}>{taskName}</Typography>
            {state.sessionName ? (
              <Typography className="h5-task-subline" variant="body2" component="span" color="text.secondary" noWrap sx={{ flex: '0 100 auto', minWidth: 0, display: 'flex', gap: 0.5 }}>
                <span aria-hidden="true">·</span>
                <Box id="h5-session-name" className="h5-session-name" component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{state.sessionName}</Box>
              </Typography>
            ) : <Box id="h5-session-name" className="h5-session-name" component="span" hidden />}
          </ButtonBase>
        ) : collapsed ? (
          <Box className="h5-task-line" sx={{ flex: '1 1 auto', minWidth: 0, pl: 0.5, display: 'flex', alignItems: 'center', gap: 1 }}>
            {state.hasTarget ? <StateDot ui={ui} /> : null}
            <Typography id="h5-task-name" className="h5-task-name" variant="subtitle1" component="div" noWrap translate={state.taskName ? 'no' : undefined}
              sx={{ flex: '0 1 auto', minWidth: 0, fontWeight: 500, lineHeight: '22px' }}>{taskName}</Typography>
          </Box>
        ) : (
          // A tap on the task and session name opens the Recent sessions switcher ("Tap the title on a phone").
          <ButtonBase id="h5-title-switch" className="h5-title-switch" component="div" aria-haspopup="dialog" onClick={() => ui.actions.openSwitcher && ui.actions.openSwitcher()}
            aria-label={t('Recent sessions')} title={t('Recent sessions')}
            sx={theme => ({ flex: '1 1 auto', minWidth: 0, pl: 0.5, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'stretch', textAlign: 'left', alignSelf: 'stretch', borderRadius: 1, '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}>
            <Typography id="h5-task-name" className="h5-task-name" variant="subtitle1" component="div" noWrap translate={state.taskName ? 'no' : undefined}
              sx={{ fontWeight: 500, lineHeight: '22px' }}>{taskName}</Typography>
            <Box className="h5-task-subline" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, height: 20 }}>
              {state.hasTarget ? <StateDot ui={ui} /> : null}
              {/* A chat's header has less room (its chip): the device tag gives way, the session name stays. */}
              {state.chat && device ? <Box sx={{ display: 'flex', flex: '0 1 auto', minWidth: 0, maxWidth: 64, overflow: 'hidden', '& > *': { minWidth: 0, maxWidth: '100%' } }}>{device}</Box> : device}
              <BackendBadge backend={state.backend} onClick={state.backendSwitch ? () => ui.actions.openBackendSwitch() : undefined} />
              <Typography id="h5-session-name" className="h5-session-name" variant="caption" component="span" color="text.secondary" noWrap translate="no" sx={{ flex: '0 1 auto', minWidth: 0 }}>{state.sessionName || ' '}</Typography>
              {!state.hasTarget ? null : state.chat ? <FittingStateWord ui={ui} /> : <StateWord ui={ui} />}
            </Box>
          </ButtonBase>
        )}
        {wide ? (
          <>
            {state.hasTarget ? <StateHint ui={ui} agent={state.agent} /> : null}
            <Box sx={{ flex: '1 1 auto' }} />
          </>
        ) : null}
        {wide && state.terminalWidth ? <WidthButton width={state.terminalWidth} ui={ui} /> : null}
        {/* A chat has its model and mode here; on a phone they take the search icon's room (the pull down on the header is still there). */}
        {state.chat && !collapsed ? <ChatChipsScreen state={state} ui={ui} chat={state.chat} phone={!wide} /> : null}
        {state.chat && !wide ? null : <SearchButton ui={ui} />}
        <PlanUsageButton ui={ui} phone={!wide} />
        <MoreMenu ui={ui} phone={!wide} updateDot={state.updateDot} width={wide ? null : state.terminalWidth} remember={state.hasTarget} vscode={!state.vscodeOff} chat={Boolean(state.chat)} />
      </Toolbar>
    </AppBar>
  );
}

const WAITING_BADGE_SX = { '& .MuiBadge-badge': { typography: 'caption', fontSize: 10, fontWeight: 500, height: 16, minWidth: 16, px: 0.5, pointerEvents: 'none' } };
// The collapsed phone header keeps Plan usage mounted (its details may be anchored to it) and only hides it; the search icon goes with it (it is back when the keyboard is).
const COLLAPSED_HEADER = { '& #h5-usage, & #h5-search': { display: 'none' } };

// "Search" (`#h5-search`): opens the search and command bar (CommandBar.jsx; "The search and command bar" in docs/design/apps-and-navigation.md), which finds apps, sessions, tasks and
// settings. The other ways in are Ctrl or Cmd+K and, on a phone, the pull down on this header (CommandGestures.jsx). No column of the multi-column view has one. On a phone narrower than
// 360px the icon steps aside (the session name would have no room; the pull down is still there).
function SearchButton({ ui }) {
  const label = t('Search');
  return (
    <IconButton id="h5-search" {...named(label)} aria-haspopup="dialog" onClick={() => ui.actions.openCommandBar && ui.actions.openCommandBar({ how: 'icon' })} sx={{ color: 'text.secondary', '@media (max-width: 359.98px)': { display: 'none' } }}>
      <Icon name="search" size={22} />
    </IconButton>
  );
}

// The session header of a shell notebook (see `Header`). The kernel's words come from the view (scripts/notebook/model.mjs `kernelStatus`).
const KERNEL_TEXT = { running: 'success.light', starting: 'primary.light', idle: 'text.secondary', stopped: 'text.secondary' };
function NotebookHeader({ ui, state, wide, docked, fold, device }) {
  const nb = state.notebook;
  const kernel = nb.kernel;
  const name = state.sessionName || t('Shell notebook');
  const sub = [state.taskName, nb.path, nb.saved ? t(nb.live ? nb.saved : 'Reconnecting…') : ''].filter(Boolean).join(' · ');
  const mark = <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary', flex: '0 0 auto' }}><Icon name="notebook" size={20} /></Box>;
  return (
    <AppBar position="static" color="default" elevation={0} className="h5-header h5-header-notebook" data-layout={wide ? 'wide' : 'phone'}
      sx={{ flex: '0 0 auto', position: 'relative', zIndex: 3, bgcolor: 'background.paper', backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider' }}>
      <Toolbar variant="dense" disableGutters sx={{ minHeight: wide ? 47 : 55, px: wide ? 1 : 0.5, gap: wide ? 1 : 0.5 }}>
        {wide ? (
          <IconButton id="h5-sidebar-toggle" {...named(t(fold))} aria-expanded={!state.sidebarCollapsed} aria-controls="h5-tasks" onClick={() => ui.actions.toggleSidebar()} sx={{ color: 'text.secondary' }}>
            <Icon name={state.sidebarCollapsed ? 'sidebarUnfold' : 'sidebarFold'} size={22} />
          </IconButton>
        ) : (
          <IconButton id="h5-open-tasks" className="h5-task-button" {...named(t('Tasks'))} aria-expanded={state.tasksOpen} aria-haspopup="dialog" aria-controls="h5-tasks" onClick={() => ui.actions.openTasks()}>
            <Icon name="menu" size={22} />
          </IconButton>
        )}
        {wide ? (
          <ButtonBase
            id="h5-open-tasks" className="h5-task-button" aria-expanded={state.tasksOpen && !state.sidebarCollapsed} aria-haspopup="dialog" aria-controls="h5-tasks"
            onClick={() => ui.actions.openTasks()} tabIndex={docked ? -1 : 0}
            sx={theme => ({ flex: '0 1 auto', minWidth: 0, height: 40, justifyContent: 'flex-start', gap: 1.25, px: 1, borderRadius: 1, textAlign: 'left', pointerEvents: docked ? 'none' : 'auto',
              '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } }, '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}
          >
            {mark}
            <Box component="span" sx={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <Typography id="h5-session-name" className="h5-session-name h5-notebook-title" variant="subtitle2" component="span" noWrap translate="no" sx={{ fontSize: 15, lineHeight: '20px' }}>{name}</Typography>
              <Typography id="h5-notebook-sub" className="h5-notebook-sub" variant="caption" component="span" color="text.secondary" noWrap translate="no" sx={{ lineHeight: '16px' }}>{sub}</Typography>
            </Box>
          </ButtonBase>
        ) : (
          <Box sx={{ flex: '1 1 auto', minWidth: 0, pl: 0.5 }}>
            <Typography id="h5-session-name" className="h5-session-name h5-notebook-title" variant="subtitle1" component="div" noWrap translate="no" sx={{ fontWeight: 500, lineHeight: '22px' }}>{name}</Typography>
            <Box className="h5-task-subline" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, height: 20 }}>
              {device}
              <Typography id="h5-notebook-kernel" className="h5-notebook-kernel" variant="caption" component="span" noWrap translate="no" color={kernel ? KERNEL_TEXT[kernel.tone] || 'text.secondary' : 'text.secondary'} sx={{ flex: '0 1 auto', minWidth: 0 }}>
                {kernel ? t(kernel.text) : t('Loading…')}
              </Typography>
            </Box>
          </Box>
        )}
        {wide ? <Box sx={{ flex: '1 1 auto' }} /> : null}
        {wide && kernel ? <KernelChip kernel={kernel} /> : null}
        <SearchButton ui={ui} />
        <PlanUsageButton ui={ui} phone={!wide} />
        <MoreMenu ui={ui} phone={!wide} updateDot={state.updateDot} notebook />
      </Toolbar>
    </AppBar>
  );
}
// The shell's state as an MD2 chip with its dot: green while a cell runs, grey idle or stopped.
function KernelChip({ kernel }) {
  const tone = kernel.tone === 'running' ? 'success' : kernel.tone === 'starting' ? 'primary' : null;
  return (
    <Box component="span" id="h5-notebook-chip" className="h5-notebook-chip" role="status" data-tone={kernel.tone} translate="no"
      sx={theme => ({
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 0.75, height: 28, px: 1.25, borderRadius: 14, typography: 'body2', whiteSpace: 'nowrap',
        bgcolor: tone ? alpha(theme.palette[tone].main, 0.14) : 'action.selected', color: tone ? `${tone}.light` : 'text.secondary',
        '&::before': { content: '""', width: 8, height: 8, borderRadius: '50%', bgcolor: tone ? `${tone}.main` : 'text.disabled' },
      })}>
      {t(kernel.text)}
    </Box>
  );
}
const NOTEBOOK_ITEMS = [['rename', 'Rename', 'edit'], ['download', 'Download .ipynb', 'download'], ['clear', 'Clear outputs', 'close'], ['stop-shell', 'Stop shell', 'stopSquare'], ['restart', 'Restart shell', 'reload']];

// The parts that show the live state of the session (running / needs you / idle, StateDot.jsx `useShownState`) subscribe to it themselves, so an
// activity push draws them only when that state changes and never the header.
const becameWaiting = (now, before) => now === 'waiting' && before !== 'waiting';
function StateDot({ ui }) {
  const state = useShownState(ui) || 'idle';
  usePulse(() => document.querySelector('.h5-header-dot'), state, becameWaiting); // the shown session starts to need the person: one pulse
  return <Dot state={state} className="h5-header-dot" />;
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
// A chat on a phone: the dot, and one short word in the room the name leaves ("Phone" in docs/design/claude-chat-page.md). The box takes what is left
// and wraps: a word that does not fit drops to a second line, which is clipped, so it is never cut off.
function FittingStateWord({ ui }) {
  const state = useShownState(ui);
  if (state !== 'running' && state !== 'waiting') return null;
  return (
    <Box sx={{ flex: '1 1 0', minWidth: 0, height: 20, overflow: 'hidden', display: 'flex', flexWrap: 'wrap', alignContent: 'flex-start' }}>
      <Box component="span" aria-hidden="true" sx={{ width: '1px', height: 20 }} />
      <Typography className="h5-header-state" variant="caption" component="span" noWrap color={state === 'waiting' ? 'warning.main' : 'text.secondary'} sx={{ flex: '0 0 auto', lineHeight: '20px' }}>
        {`· ${t(stateWord(STATE_WORDS, state, null))}`}
      </Typography>
    </Box>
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
// After it, while a terminal is shown (`remember`; phone and computer), "Mouse ball sends the mouse to programs" (`#h5-mouse-ball-program`, a switch in its row with a helper line):
// this device's choice whether the mouse ball's press goes to a program with mouse reporting on (on unless localStorage `PROGRAM_KEY` is 'off'; read by MouseBall.jsx
// at each press; "Who gets the button" in docs/design/page-terminal-mouse-ball.md). A tap flips it and the row shows it at once; the menu stays.
// Then, while a terminal session is shown and its engine is not known to lack it (`vscode`), "Open in VS Code" (`#h5-header-vscode`): lazy-screens.jsx
// `openVscode` ("Page" in docs/design/vscode-web-proxy.md).
// The session's own actions (Rename, Copy text, Restart, Switch backend, Fork, Remember this, Delete session) are not here: they are in the session row's
// menu in the task list, on a phone and on a computer ("Session actions" in docs/design/page-terminal-and-bottom-bar.md).
function MoreMenu({ ui, phone, updateDot, notebook = false, width = null, remember = false, vscode = false, chat = false }) {
  const terminalRows = remember && !chat; // the mouse, the input block and browser workflows belong to a terminal screen
  const anchor = useRef(null);
  const [open, setOpen] = useState(false);
  const [program, setProgram] = useState(true); // the mouse ball's choice, read when the menu opens
  const [handle, setHandle] = useState({ shown: true, fan: true, fade: true }); // the mouse handle's options (handle-options.mjs), read when the menu opens
  const readOptions = () => { setProgram(localGet(PROGRAM_KEY) !== 'off'); setHandle({ shown: handleShown(), fan: fanOn(), fade: fadeIdle() }); };
  const [widthOpen, setWidthOpen] = useState(false);
  const label = t(notebook ? 'Notebook menu' : 'More');
  const dot = phone && updateDot;
  const widthItem = phone && !notebook && width ? width : null;
  const wideNow = Boolean(widthItem && widthItem.mode === 'wide');
  useEffect(() => { if (!widthItem && widthOpen) setWidthOpen(false); }, [widthItem, widthOpen]); // the terminal went (a notebook, no session): the list goes too
  // The fan's "Handle settings" opens this menu, where the handle's options are (MouseBall.jsx, fan-actions.mjs).
  useEffect(() => {
    ui.actions.openHandleSettings = () => { readOptions(); setOpen(true); };
    return () => { delete ui.actions.openHandleSettings; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui]);
  // A notebook action runs once the menu has gone, so the focus the menu gives back cannot leave the restart dialog's button.
  const chosen = useRef(null);
  const afterClose = () => { const name = chosen.current; chosen.current = null; if (name) ui.actions.notebookAction(name); };
  return (
    <>
      <IconButton id="h5-header-more" ref={anchor} {...named(label)} aria-haspopup="menu" aria-expanded={open || (widthOpen && Boolean(widthItem))}
        aria-controls={open ? 'h5-header-more-menu' : widthOpen && widthItem ? 'h5-term-width-menu' : undefined}
        data-attention={dot ? 'true' : undefined} onClick={() => { readOptions(); setOpen(true); }} sx={{ color: 'text.secondary' }}>
        <Badge variant="dot" color="error" invisible={!dot} overlap="circular"><Icon name="taskMore" size={22} /></Badge>
      </IconButton>
      <Menu id="h5-header-more-menu" anchorEl={anchor.current} open={open} onClose={() => setOpen(false)} slotProps={{ list: { 'aria-label': label, dense: !phone }, transition: { onExited: afterClose } }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {widthItem ? (
          <MenuItem id="h5-term-width" aria-haspopup="menu" data-mode={widthItem.mode} data-cols={wideNow ? widthItem.cols : undefined}
            onClick={() => { setOpen(false); setWidthOpen(true); }} sx={{ minHeight: 44 }}>
            <ListItemIcon sx={wideNow ? { color: 'primary.light' } : undefined}><Icon name="columnWidth" size={20} /></ListItemIcon>
            <ListItemText>{widthLabel(widthItem)}</ListItemText>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', color: 'text.secondary', ml: 2 }}><Icon name="treeChevron" size={16} /></Box>
          </MenuItem>
        ) : null}
        {terminalRows ? (
          <MenuItem id="h5-mouse-ball-program" role="menuitemcheckbox" aria-checked={program} sx={SWITCH_ROW}
            onClick={() => { localSet(PROGRAM_KEY, program ? 'off' : null); setProgram(!program); }}>
            <ListItemIcon><Icon name="mouseBall" size={20} /></ListItemIcon>
            <ListItemText primary={t('Mouse ball sends the mouse to programs')} secondary={t('Off: the page selects. On: a program with mouse reporting, such as Claude Code in full screen, selects by itself.')} />
            <Box component="span" aria-hidden="true" data-on={program || undefined} sx={SWITCH} />
          </MenuItem>
        ) : null}
        <InputBlockRow ui={ui} remember={terminalRows} />
        {terminalRows ? (
          <MenuItem id="h5-mouse-handle-shown" role="menuitemcheckbox" aria-checked={handle.shown} sx={SWITCH_ROW}
            onClick={() => { setHandleShown(!handle.shown); setHandle({ ...handle, shown: !handle.shown }); }}>
            <ListItemIcon><Icon name="fanScroll" size={20} /></ListItemIcon>
            <ListItemText primary={t('Show the mouse handle')} secondary={t('Off: the handle is hidden. Turn it on to bring it back.')} />
            <Box component="span" aria-hidden="true" data-on={handle.shown || undefined} sx={SWITCH} />
          </MenuItem>
        ) : null}
        {terminalRows ? (
          <MenuItem id="h5-handle-fan-switch" role="menuitemcheckbox" aria-checked={handle.fan} sx={SWITCH_ROW}
            onClick={() => { setFanOn(!handle.fan); setHandle({ ...handle, fan: !handle.fan }); }}>
            <ListItemIcon><Icon name="fanMove" size={20} /></ListItemIcon>
            <ListItemText primary={t('Long press shows all actions')} secondary={t('Off: a long press on the handle picks it up to move it.')} />
            <Box component="span" aria-hidden="true" data-on={handle.fan || undefined} sx={SWITCH} />
          </MenuItem>
        ) : null}
        {terminalRows ? (
          <MenuItem id="h5-handle-fade-switch" role="menuitemcheckbox" aria-checked={handle.fade} sx={SWITCH_ROW}
            onClick={() => { setFadeIdle(!handle.fade); setHandle({ ...handle, fade: !handle.fade }); }}>
            <ListItemIcon><Icon name="fanHide" size={20} /></ListItemIcon>
            <ListItemText primary={t('Fade when idle')} secondary={t('Off: the handle stays fully visible. On: it fades after 3 seconds untouched.')} />
            <Box component="span" aria-hidden="true" data-on={handle.fade || undefined} sx={SWITCH} />
          </MenuItem>
        ) : null}
        {remember ? (
          <MenuItem id="h5-header-editor" onClick={() => { setOpen(false); ui.actions.openEditor(); }} sx={{ minHeight: 44 }}>
            <ListItemIcon><Icon name="edit" size={20} /></ListItemIcon>
            <ListItemText>{t('Open editor')}</ListItemText>
          </MenuItem>
        ) : null}
        {remember && vscode ? (
          <MenuItem id="h5-header-vscode" onClick={() => { setOpen(false); openVscode(ui); }} sx={{ minHeight: 44 }}>
            <ListItemIcon><Icon name="code" size={20} /></ListItemIcon>
            <ListItemText>{t('Open in VS Code')}</ListItemText>
          </MenuItem>
        ) : null}
        <WorkflowRunRow ui={ui} remember={terminalRows} onChosen={() => setOpen(false)} />
        {notebook ? NOTEBOOK_ITEMS.map(([name, text, iconName]) => (
          <MenuItem key={name} className="h5-notebook-action" data-action={name} onClick={() => { chosen.current = name; setOpen(false); }} sx={{ minHeight: 44 }}>
            <ListItemIcon><Icon name={iconName} size={20} /></ListItemIcon>
            <ListItemText>{t(text)}</ListItemText>
          </MenuItem>
        )) : null}
        {notebook ? <Divider /> : null}
        <MenuItem id="h5-refresh" onClick={() => { setOpen(false); ui.actions.refresh(); }} sx={{ minHeight: 44 }}>
          <ListItemIcon><Icon name="reload" size={20} /></ListItemIcon>
          <ListItemText>{t('Refresh the page')}</ListItemText>
        </MenuItem>
        {phone ? (
          <MenuItem id="h5-header-update" data-attention={updateDot ? 'true' : undefined} aria-haspopup="dialog"
            onClick={() => { setOpen(false); if (ui.actions.openUpdate) ui.actions.openUpdate(anchor.current); }} sx={{ minHeight: 44 }}>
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

// Per device (public/js/local-keys.js): 'off' or absent (absent = on); MouseBall.jsx `PROGRAM_KEY` reads it.
const PROGRAM_KEY = 'h5-mouse-ball-program';
// A menu row with a helper line wraps within the menu (MenuItem keeps one line by default).
const SWITCH_ROW = { minHeight: 44, maxWidth: 320, whiteSpace: 'normal', alignItems: 'center' };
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
    <MenuItem key={key} role="menuitemradio" aria-checked={current} selected={current} data-cols={cols} onClick={() => pick(cols || 'fit')} sx={{ minHeight: 44 }}>
      <ListItemIcon>{current ? <Icon name="check" size={20} /> : null}</ListItemIcon>
      <ListItemText>{text}</ListItemText>
    </MenuItem>
  );
  return (
    <Menu id="h5-term-width-menu" anchorEl={anchorEl} open={open} onClose={onClose} slotProps={{ list: { 'aria-label': t('Wide terminal') } }} {...position}>
      {onBack ? (
        <MenuItem id="h5-term-width-back" onClick={onBack} sx={{ minHeight: 44 }}>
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
