import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Alert from '@mui/material/Alert';
import Badge from '@mui/material/Badge';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import CardActionArea from '@mui/material/CardActionArea';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Popover from '@mui/material/Popover';
import Radio from '@mui/material/Radio';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { PulseBadge, api, errorText, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import './prototype-icons.mjs';
import { LayerSub, TopLayer } from './TopLayer.jsx';
import { overlay } from './overlay.mjs';
import TextField from './TextField.jsx';
import { TOUCH, DIALOG_SIDE } from './theme.mjs';
import { DENSE_ROW, POINTER } from './dense-rows.mjs';
import { BottomSheet } from './BottomSheet.jsx';
import { DeviceFrame, useSize, ScreenDocument } from './PrototypeFrame.jsx';
import { useScreenSwipe } from './PrototypeSwipe.jsx';
import { useHeldStage, usePinLift, useRevealOnResize } from './PrototypeHold.jsx';
import { ZoomChip, useProtoZoom } from './PrototypeZoom.jsx';
import { PinLayer, useProtoPins, useUncertain } from './PrototypePins.jsx';
import { anchorOf } from './prototype-pins.mjs';
import { keyStep, neighbourOf, readKey, swipeAllowed, usesArrows } from './prototype-swipe.mjs';
import { agoText, screensText, tf } from './prototype-words.mjs';
import { CompareView } from './PrototypeCompare.jsx';
import PrototypeCanvas from './PrototypeCanvas.jsx';
import { EditBar, EditPanel, ElementActions, useProtoEdit } from './PrototypeEdit.jsx';
import { DesignBar, DesignPanel, LibrarySheet, ScreenTools } from './PrototypeDesign.jsx';
import { LAYERS_WIDTH, LayersPanel, useLayerKeys } from './PrototypeLayers.jsx';
import { CodePane, SplitHandle } from './PrototypeCode.jsx';
import { markSource } from './prototype-edit-model.mjs';
import { ComparePicker, VersionsPanel } from './PrototypeVersions.jsx';
import { useReducedMotion, usePresence } from './motion.mjs';
import { useListMotion } from './list-motion.mjs';
import { copyText } from './copy-text.mjs';
import {
  DEVICES, DEVICE_NAMES, POLL_MS, countOpen, fitScale, flowOf, frameOf, groupComments, keepFlow, linkOf, reviseNotice, roundFraction, sessionFor, sessionName,
  sourceKeyOf, srcdocOf, stepBack, stepTo,
} from './prototypes-model.mjs';
import { appTarget, clearAppTarget, isApp } from './store.mjs';

// The Prototypes page ("The page" in docs/design/prototypes.md): the UI prototypes models design through `tcli proto`, shown in a device frame, clickable,
// with the person's comments pinned on them. A destination of the navigation rail (a page right of it; a phone's rail is in the
// drawer, and the page is full screen). The list, and the viewer over it: top bar (back, title, device, comments, more), the screen at its real CSS size in a
// simple frame scaled to fit, the screens as chips, all screens at once (a computer's canvas, PrototypeCanvas.jsx; else the overview), and the comments panel (a side panel, a bottom sheet on a phone).
// A screen is untrusted HTML: it is drawn only in <iframe sandbox="allow-scripts" srcdoc> (no allow-same-origin), under a CSP that allows no network, and what it
// tells the page (a link to another screen, a click in comment mode) is read from `message` events that come from that iframe's window and from nothing else.
// Nothing of a screen is ever put into this page's own DOM.

// The page is a layer (TopLayer.jsx, "The layers" in docs/design/page-navigation.md): the list is its body and a prototype's viewer its sub-page. On a computer
// the layer is `full` (the whole height, the whole width right of the rail) and the list is a grid of cards.
const LIST_POLL_MS = 15000;
const SHEET_Z = 1400; // a bottom sheet over the full-screen dialog of the viewer (a Drawer is 1200, a Dialog 1300)
const PANEL_WIDTH = 360;
const DEVICE_ICON = { phone: 'devicePhone', tablet: 'deviceTablet', desktop: 'desktop' };
const DEVICE_WORD = { phone: 'Phone', tablet: 'Tablet', desktop: 'Desktop' };
const SCREEN_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const editedText = iso => tf('Edited {1}', agoText(iso));

// With a pointer a prototype is one line (dense-rows.mjs): the device, the name, its details at the right end, the open comments and "Made in". The
// grid of cards of a wide page is a plain list then; in touch input mode it stays as it is.
const ROW_ITEM = { [POINTER]: { display: 'flex', alignItems: 'center', minHeight: DENSE_ROW.line, border: 0, borderRadius: 0, borderBottom: 1, borderColor: 'divider', overflow: 'visible' } };
const ROW_TEXT = {
  [POINTER]: {
    display: 'flex', alignItems: 'baseline', gap: 1, my: 0, minWidth: 0,
    '& .MuiListItemText-primary': { typography: 'body2', flex: '0 1 auto', minWidth: 0 },
    '& .MuiListItemText-secondary': { typography: 'caption', flex: '1 1 0', minWidth: 0, textAlign: 'right' },
  },
};

// A destination: it fades through in, and once closed it stays drawn (inert) for its short fade out ("The page's own motion" in docs/design/page-motion.md).
export function PrototypesPage({ state, ui }) {
  const shown = isApp(state, 'protos');
  const [present, done] = usePresence(shown);
  if (!present) return null;
  return <Prototypes state={state} ui={ui} shown={shown} done={done} />;
}

// ---- The list of prototypes (polled while the page is shown) ----
function useList() {
  const [data, setData] = useState({ items: null, where: null, error: '' });
  const load = useCallback(async () => {
    try {
      const answer = await api('GET', '/api/prototypes');
      setData({ items: Array.isArray(answer && answer.prototypes) ? answer.prototypes : [], where: (answer && answer.where) || null, error: '' });
    } catch (error) { setData(previous => ({ ...previous, error: errorText(error) || t('The prototypes could not be read') })); }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, LIST_POLL_MS);
    const visible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [load]);
  return { ...data, reload: load };
}
// The person's agent sessions (for "Made in" and the session picker); read when the page opens and again when a picker opens.
function useSessions() {
  const [sessions, setSessions] = useState(null);
  const load = useCallback(async () => {
    try { const answer = await api('GET', '/api/prototypes/sessions'); setSessions(Array.isArray(answer && answer.sessions) ? answer.sessions : []); return answer; } catch { setSessions(previous => previous || []); return null; }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return { sessions, reload: load };
}

function Prototypes({ state, ui, shown, done }) {
  const phone = !state.wide;
  const list = useList();
  const { sessions, reload: reloadSessions } = useSessions();
  const [view, setView] = useState({ id: '', screen: '' }); // the prototype open in the viewer
  const target = appTarget(state, 'protos');
  useEffect(() => {
    if (!target) return;
    const show = () => setView({ id: target.id, screen: target.screen || '', fromLink: target.link === true });
    const may = ui.appLeave && ui.appLeave.protos ? ui.appLeave.protos() : true; // unsaved edits of the open one are asked about first
    if (may === true) show(); else void may.then(ok => { if (ok) show(); });
    clearAppTarget(ui, 'protos');
  }, [target && target.seq]); // eslint-disable-line react-hooks/exhaustive-deps -- once per link
  const closeViewer = useCallback(() => { setView({ id: '', screen: '' }); void list.reload(); }, [list.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = Boolean(view.id);
  // What the viewer takes back first (the compare view, an older version) before Back or Escape closes it: it sets this to a function that returns true when it did.
  const stepBackRef = useRef(null);
  // A prototype opened by a link tapped over a terminal: Back from it closes the whole page, back to the terminal (not to the list).
  const leaveViewerRef = useRef(null);
  leaveViewerRef.current = () => { if (view.fromLink) closePage(); else closeViewer(); };
  const leaveViewer = useCallback(() => leaveViewerRef.current(), []);
  const backOrClose = useCallback(() => { if (stepBackRef.current && stepBackRef.current()) return; leaveViewer(); }, [leaveViewer]);
  useEffect(() => {
    ui.set({ protoViewer: open });
    ui.actions.closePrototypeViewer = () => backOrClose();
    return () => { ui.set({ protoViewer: false }); ui.actions.closePrototypeViewer = () => ui.set({ protoViewer: false }); };
  }, [open, backOrClose]); // eslint-disable-line react-hooks/exhaustive-deps -- ui is one object
  const closePage = () => {
    // A swipe up has moved the sheet already; when unsaved edits keep it open it goes back to its place.
    const paper = ui.appLeave && ui.appLeave.protos ? document.querySelector('#h5-protos .h5-layer') : null;
    if (paper) paper.style.transform = 'none';
    ui.actions.closePrototypes();
  };
  const openMadeIn = session => {
    const key = sourceKeyOf(session.instance_id, state.sources);
    if (!key || !ui.actions.openTerminalLink) { ui.notify(t('That session is not available here'), 'warning'); return; }
    closePage();
    void ui.actions.openTerminalLink({ sourceKey: key, taskId: session.task_id, terminalId: session.terminal_id });
  };
  const listPage = <ProtoList ui={ui} state={state} list={list} sessions={sessions} phone={phone} onOpen={id => setView({ id, screen: '' })} onClose={closePage} onMadeIn={openMadeIn} />;
  const viewer = open ? (
    <Viewer key={view.id} id={view.id} startScreen={view.screen} ui={ui} state={state} phone={phone} sessions={sessions} reloadSessions={reloadSessions} onClose={closeViewer} onBack={leaveViewer} onMadeIn={openMadeIn} stepBackRef={stepBackRef} />
  ) : null;
  // The viewer is the layer's sub-page (LayerSub): it slides in over the list inside the sheet, and keeps what it showed while it slides out again.
  const lastViewer = useRef(null);
  if (viewer) lastViewer.current = viewer;
  const sub = (
    <LayerSub id="h5-proto-viewer" surface="prototypes:viewer" open={open} label={t('Prototype')} onExited={() => { lastViewer.current = null; }}>{lastViewer.current}</LayerSub>
  );
  return (
    <TopLayer id="h5-protos" surface="prototypes" open={shown} wide={!phone} onClose={closePage} onStep={open ? backOrClose : undefined} onExited={done} title={t('Prototypes')} titleId="h5-protos-title" closeId="h5-protos-close" sub={sub}>
      {listPage}
    </TopLayer>
  );
}

// ---- The list ----
const PROTO_MOTION = { rows: '.h5-proto-row[data-id]', key: el => el.dataset.id, quiet: '', scroller: '#h5-protos-scroll' };
function ProtoList({ ui, state, list, sessions, phone, onOpen, onClose, onMadeIn }) {
  const { items, where, error } = list;
  const rows = useRef(null);
  useListMotion(rows, PROTO_MOTION); // a prototype that appears, goes or moves in the list (the poll, an agent's new one): "List motion" in docs/design/page-motion.md
  const engines = Array.isArray(state.sources) ? state.sources.filter(source => source && source.label !== undefined).length : 0;
  return (
    <>
      <Box id="h5-protos-scroll" sx={{ flex: '1 1 auto', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
        <Box sx={{ maxWidth: phone ? 720 : 'none', mx: 'auto', py: phone ? 1 : 2, [POINTER]: { py: 0.5 } }}>
          {error ? (
            <Alert id="h5-protos-error" severity="error" sx={{ mx: 2, my: 1 }} action={<Button color="inherit" size="small" onClick={() => void list.reload()}>{t('Retry')}</Button>}>{error}</Alert>
          ) : null}
          {where && where.local && engines > 1 ? <Alert id="h5-protos-local" severity="info" sx={{ mx: 2, my: 1 }}>{t('Kept on this engine only. Mark a main engine in Settings to keep prototypes in one place.')}</Alert> : null}
          {items === null && !error ? <Typography variant="body2" color="text.secondary" sx={{ p: 3 }}>{t('Loading…')}</Typography> : null}
          {items && !items.length && !error ? (
            <Box id="h5-protos-empty" sx={{ textAlign: 'center', color: 'text.secondary', px: 3, py: 8 }}>
              <Box sx={{ mb: 2, opacity: 0.6 }}><Icon name="prototypes" size={48} /></Box>
              <Typography variant="body1">{t('No prototypes yet. Ask an agent in a session to design one with tcli proto.')}</Typography>
            </Box>
          ) : null}
          {items && items.length ? (
            <List id="h5-protos-list" ref={rows} disablePadding sx={phone ? null : { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 2, px: 2, [POINTER]: { display: 'block', px: 0 } }}>
              {items.map(item => {
                const session = sessionFor(item.createdBy, sessions);
                return (
                  <Box key={item.id} component="li" className="h5-proto-row" data-id={item.id} sx={{ listStyle: 'none', ...(phone ? {} : { minWidth: 0, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }), ...ROW_ITEM }}>
                    <ListItemButton id={`h5-proto-row-${item.id}`} onClick={() => onOpen(item.id)} sx={{ gap: 2, px: 2, minHeight: 64, [TOUCH]: { minHeight: 64 }, [POINTER]: { gap: 1, py: 0, minHeight: DENSE_ROW.line - 1, minWidth: 0 } }}>
                      <ListItemIcon sx={{ minWidth: 0, color: 'text.secondary', [POINTER]: { width: DENSE_ROW.tile, justifyContent: 'center', '& svg': { width: 18, height: 18 } } }}><Icon name={DEVICE_ICON[item.device] || 'devicePhone'} size={24} /></ListItemIcon>
                      <ListItemText primary={item.title} secondary={`${screensText(item.screens)} · ${editedText(item.updatedAt)}`} sx={ROW_TEXT} slotProps={{ primary: { variant: 'subtitle1', noWrap: true, translate: 'no' }, secondary: { variant: 'body2', noWrap: true } }} />
                      {item.comments.open ? (
                        <PulseBadge className="h5-proto-count" badgeContent={item.comments.open} max={99} color="error" overlap="circular" sx={{ mr: 1, '& .MuiBadge-badge': { typography: 'caption', fontWeight: 500 }, [POINTER]: { mr: 0.5, '& svg': { width: 18, height: 18 }, '& .MuiBadge-badge': { minWidth: 14, height: 14, px: 0.25, fontSize: 10, lineHeight: 1 } } }}>
                          <Box component="span" role="img" aria-label={item.comments.open === 1 ? t('1 open comment') : tf('{1} open comments', item.comments.open)} sx={{ display: 'inline-flex', color: 'text.secondary' }}><Icon name="comment" size={24} /></Box>
                        </PulseBadge>
                      ) : null}
                    </ListItemButton>
                    {session ? (
                      <Box sx={{ pl: 7, pr: 2, pb: 1.25, mt: -0.5, [POINTER]: { display: 'flex', flex: '0 1 auto', minWidth: 0, maxWidth: '30%', pl: 0, pr: 1, pb: 0, mt: 0 } }}>
                        <Chip className="h5-proto-madein" size="small" variant="outlined" clickable onClick={() => onMadeIn(session)} label={tf('Made in {1}', keep(sessionName(session)))} sx={{ maxWidth: '100%', [POINTER]: { height: 22 } }} />
                      </Box>
                    ) : null}
                    {phone ? <Divider component="div" sx={{ [POINTER]: { display: 'none' } }} /> : null}
                  </Box>
                );
              })}
            </List>
          ) : null}
        </Box>
      </Box>
    </>
  );
}

// ---- The viewer ----
function Viewer({ id, startScreen, ui, state, phone, sessions, reloadSessions, onClose, onBack, onMadeIn, stepBackRef }) {
  const [proto, setProto] = useState(null);
  const protoRef = useRef(null);
  protoRef.current = proto;
  const [failed, setFailed] = useState('');
  const [flow, setFlow] = useState({ history: [], current: '' });
  const [direction, setDirection] = useState('none');
  const [deviceChoice, setDeviceChoice] = useState('');
  const [rotated, setRotated] = useState(false);
  const [overview, setOverview] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const [sheet, setSheet] = useState(false); // the comments sheet of a phone
  const [pending, setPending] = useState(null); // { screen, x, y, anchor }: a pin that is being written
  const [focus, setFocus] = useState('');
  const [deviceMenu, setDeviceMenu] = useState(null);
  const [moreMenu, setMoreMenu] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [old, setOld] = useState(null); // { n, snapshot }: an older version that is shown, read-only
  const [versionsOpen, setVersionsOpen] = useState(false); // the history: a side panel on a computer, a bottom sheet on a phone
  const [pickOpen, setPickOpen] = useState(false); // the dialog of "Compare…"
  const [compare, setCompare] = useState(null); // { a, b, mode }: two versions side by side or under a slider
  const [oldComments, setOldComments] = useState(false); // the comments made on the shown older version, as pins
  const [pinNote, setPinNote] = useState(null); // { comment, anchor }: a read-only pin of an older version that was tapped
  const [styleSheet, setStyleSheet] = useState(false); // the style sheet of a phone in edit mode
  const [librarySheet, setLibrarySheet] = useState(false); // the component library of a phone in design mode
  const [covered, setCovered] = useState(0); // the part of the stage that sheet lies over
  const [split, setSplit] = useState(55); // the code editor's share of the width on a computer, percent
  const [codePreview, setCodePreview] = useState(false); // a phone in code mode: the screen in place of the editor
  // The canvas is a computer's ("The canvas" in docs/design/prototype-editing.md): a view opens on the single screen, editing opens on the canvas. Not remembered.
  const [viewCanvas, setViewCanvas] = useState(false);
  const [editCanvas, setEditCanvas] = useState(true);
  const [layersOpen, setLayersOpen] = useState(true); // the left panel of a computer's editor (PrototypeLayers.jsx); not remembered
  const layersMemory = useRef({ tab: 'layers', closed: new Map() });
  const canvasRef = useRef(null); // what the live screen of the canvas says goes there
  const oldRef = useRef(null);
  oldRef.current = old;
  const frameRef = useRef(null);
  const stageRef = useRef(null);
  const [stageEl, setStageEl] = useState(null); // the same element, for the swipe's own touch listeners
  const stageRefs = useCallback(el => { stageRef.current = el; setStageEl(el); }, []);
  const swipeNode = useRef(null); // the wrapper of the device frame: what a swipe moves
  const zoomNode = useRef(null); // around it: what zoom and move scale
  const pinsRef = useRef(null); // the pins' side of the screen's messages (useProtoPins)
  const liftNode = useRef(null); // inside both: what keeps the pin being written in sight
  const stage = useSize(stageRef);
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const showScreen = useCallback(next => { setDirection('none'); setFlow(current => (current.current === next ? current : { history: [...current.history, current.current], current: next })); }, []);
  const onSaved = useCallback(saved => { protoRef.current = saved; setProto(saved); setFlow(current => keepFlow(current, saved.screens, saved.start)); }, []);
  const edit = useProtoEdit({ id, ui, frameRef, screenId: flow.current, onScreen: showScreen, onSaved });
  const editRef = useRef(edit);
  editRef.current = edit;

  // Reads the prototype; a new version keeps the screen that is shown while it still exists.
  const load = useCallback(async ({ first = false, quiet = false } = {}) => {
    try {
      const next = await api('GET', `/api/prototypes/${encodeURIComponent(id)}`);
      const before = protoRef.current;
      setProto(next);
      setFailed('');
      if (!oldRef.current && !editRef.current.editing) { // an older version that is shown stays: the flow is the one of its screens
        setFlow(current => {
          if (first || !current.current) {
            const wanted = SCREEN_ID.test(startScreen) && next.screens.some(screen => screen.id === startScreen) ? startScreen : next.start || (next.screens[0] && next.screens[0].id) || '';
            return { history: [], current: wanted };
          }
          return keepFlow(current, next.screens, next.start);
        });
      }
      if (!first && !quiet && before && next.version !== before.version) {
        if (editRef.current.editing) ui.notify(tf('Version {1} is available', next.version), 'info'); // the draft stays; saving meets it
        else if (oldRef.current) ui.notify(tf('Version {1} is available', next.version), 'info', { action: { label: t('Show'), run: () => showLatest() } });
        else ui.notify(tf('Updated to version {1}', next.version), 'info');
      }
    } catch (error) {
      if (error && error.status === 404) { ui.notify(t('That prototype is not there any more'), 'warning'); onClose(); return; }
      setFailed(errorText(error) || t('The prototype could not be read'));
    }
  }, [id, startScreen]); // eslint-disable-line react-hooks/exhaustive-deps -- ui and onClose are stable for the viewer's life
  useEffect(() => { void load({ first: true }); }, [load]);
  // A new version (or a comment from another device) shows within a few seconds: a cheap head every POLL_MS while the page is visible.
  useEffect(() => {
    const check = async () => {
      const current = protoRef.current;
      if (!current || document.visibilityState !== 'visible') return;
      try {
        const head = await api('GET', `/api/prototypes/${encodeURIComponent(id)}/head`);
        if (head.version !== current.version || head.commentsAt !== current.commentsAt) await load();
      } catch { /* the next check asks again */ }
    };
    const timer = setInterval(() => { void check(); }, POLL_MS);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [id, load]);

  // The screens, the shared css and the device of what is shown: the older version when one is, else the latest.
  const content = old ? old.snapshot : edit.editing ? { ...proto, screens: edit.draft.screens, css: edit.draft.css } : proto;
  const screens = content ? content.screens : [];
  const screen = screens.find(item => item.id === flow.current) || null;
  const device = deviceChoice || (content ? content.device : 'phone');
  const frame = frameOf(device, rotated);
  const gap = phone ? 8 : 24;
  const scale = fitScale({ width: stage.width - gap * 2, height: stage.height - covered - gap * 2 }, frame, 1);
  const canvasAllowed = !phone && state.input === 'pointer';
  const onCanvas = canvasAllowed && (edit.editing ? editCanvas : viewCanvas) && !old && !compare && !commenting && screens.length > 0;
  const overviewShown = overview && !canvasAllowed;
  const handles = onCanvas && edit.editing && edit.mode !== 'code'; // the page draws the selection over the active frame; the code editor keeps its own
  // Several can be selected only there: elsewhere the primary one stays.
  useEffect(() => { if (!handles && edit.eids.length > 1) edit.select(edit.eid); }, [handles, edit.eids, edit.eid, edit.select]);

  const go = useCallback(next => {
    const current = flowRef.current;
    const known = protoRef.current && protoRef.current.screens.some(item => item.id === next);
    if (!known || next === current.current) return;
    setDirection('forward');
    setFlow(stepTo(current, next));
    setPending(null);
  }, []);
  const back = useCallback(() => {
    const current = flowRef.current;
    if (!current.history.length) return;
    setDirection('back');
    setFlow(stepBack(current));
    setPending(null);
  }, []);
  // Swipe between screens ("Swipe between screens" in docs/design/prototypes.md): the screens in the order of the chips; a step counts as navigation like a chip.
  // `swipeTo`: a swipe that has moved the frame itself (the arrival is the frame's own motion); `stepBy`: a key (the screen's own slide plays).
  const swiping = swipeAllowed({ commenting: commenting || edit.editing, overview: overviewShown || onCanvas, comparing: Boolean(compare), screens: screens.length, shown: Boolean(screen) });
  const screensRef = useRef(screens);
  screensRef.current = screens;
  const swipeTo = useCallback(next => {
    if (!screensRef.current.some(item => item.id === next)) return;
    setDirection('none');
    setFlow(current => stepTo(current, next));
    setPending(null);
  }, []);
  const stepBy = useCallback(delta => {
    const next = neighbourOf(screensRef.current, flowRef.current.current, delta);
    if (!next) return;
    setDirection(delta > 0 ? 'forward' : 'back');
    setFlow(current => stepTo(current, next));
    setPending(null);
  }, []);
  // Zoom and move ("Zoom and move" in docs/design/prototypes.md): a touch device's, on the single screen.
  const zoomable = state.input !== 'pointer' && !edit.editing && !onCanvas && !overviewShown && Boolean(screen);
  const swipeCancel = useRef(null);
  const { zoom, zoomed, touchAction } = useProtoZoom({
    stage: stageEl, nodeRef: zoomNode, enabled: zoomable, fit: scale, gap, frames: () => [frameRef.current],
    doubleTap: () => !commenting, onMulti: () => { if (swipeCancel.current) swipeCancel.current(); },
  });
  useEffect(() => { zoom.reset(); }, [device, rotated, old && old.n]); // eslint-disable-line react-hooks/exhaustive-deps -- `zoom` is one object
  const swipe = useScreenSwipe({
    stage: stageEl, nodeRef: swipeNode, enabled: swiping && !zoomed, current: flow.current, width: frame.width * scale,
    links: { previous: neighbourOf(screens, flow.current, -1), next: neighbourOf(screens, flow.current, 1) }, onStep: swipeTo,
  });
  const swipeRef = useRef(swipe);
  swipeRef.current = swipe;
  swipeCancel.current = swipe.cancel;
  const stepRef = useRef({ stepBy, swiping, zoomed });
  stepRef.current = { stepBy, swiping, zoomed };
  const pick = next => { // a chip or an overview card: a jump, not a step of the flow
    if (!screens.some(item => item.id === next)) return;
    setDirection('forward');
    setFlow(current => ({ history: current.current && current.current !== next ? [...current.history, current.current] : current.history, current: next }));
    setOverview(false);
    setPending(null);
  };

  const activate = next => { // a frame of the canvas: the shown screen, without the viewer's slide
    if (!screens.some(item => item.id === next)) return;
    setDirection('none');
    setFlow(current => stepTo(current, next));
    setPending(null);
  };
  const toggleCanvas = () => {
    setDirection('none');
    if (onCanvas) { (edit.editing ? setEditCanvas : setViewCanvas)(false); return; }
    if (edit.editing) { setEditCanvas(true); return; }
    setCommenting(false);
    setPending(null);
    setSheet(false);
    setVersionsOpen(false);
    setOverview(false);
    if (old) showLatest();
    setViewCanvas(true);
  };

  // What the screens tell the page: only from the window of the iframe that is shown, only these messages.
  useEffect(() => {
    const onMessage = event => {
      const shown = frameRef.current;
      if (!shown || event.source !== shown.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
      if (data.type === 'tagent-proto-go' && typeof data.screen === 'string') go(data.screen);
      else if (data.type === 'tagent-proto-back') back();
      else if (data.type.startsWith('tagent-proto-edit-')) editRef.current.handle(data);
      else if (data.type.startsWith('tagent-proto-canvas-')) { if (canvasRef.current) canvasRef.current.message(data); } // the live screen of the canvas
      else if (data.type === 'tagent-proto-swipe') { if (stepRef.current.swiping && !stepRef.current.zoomed) swipeRef.current.handle(data); } // a drag inside the screen ("Swipe between screens")
      else if (data.type === 'tagent-proto-touch') zoom.message(shown, data); // the fingers inside the screen ("Zoom and move")
      else if (data.type === 'tagent-proto-key') { const delta = readKey(data); if (delta && stepRef.current.swiping) stepRef.current.stepBy(delta); }
      else if (data.type === 'tagent-proto-click' && Number.isFinite(data.x) && Number.isFinite(data.y)) {
        setPending({ screen: flowRef.current.current, x: roundFraction(data.x), y: roundFraction(data.y), anchor: anchorOf(data.anchor) });
      } else pinsRef.current.message(data); // where the screen is scrolled to and where the comments' elements are
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [go, back, zoom]);
  const tellMode = useCallback(() => {
    const shown = frameRef.current;
    if (shown && shown.contentWindow) shown.contentWindow.postMessage({ type: 'tagent-proto-mode', comment: commenting, swipe: swiping, edit: edit.editing, design: edit.editing && edit.mode === 'design', canvas: onCanvas, handles }, '*');
  }, [commenting, swiping, edit.editing, edit.mode, onCanvas, handles]);
  useEffect(() => { tellMode(); }, [tellMode]);

  // Left and Right on a computer: the previous and the next screen, when no field, slider, menu or dialog uses the key (a key pressed inside the screen is
  // relayed by its bridge: `tagent-proto-key`).
  useEffect(() => {
    if (!swiping) return undefined;
    const onKey = event => {
      const delta = keyStep(event);
      if (!delta || event.defaultPrevented || usesArrows(event.target)) return;
      const viewer = document.getElementById('h5-proto-viewer');
      if ([...document.querySelectorAll('.MuiModal-root:not(.MuiModal-hidden)')].some(el => !(viewer && el.contains(viewer)))) return; // a menu, dialog or sheet is open over the viewer
      event.preventDefault();
      stepBy(delta);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [swiping, stepBy]);

  // In edit mode the frame is drawn from the draft when its screen is shown (marked for the selection) and then changed by messages, so it keeps its scroll.
  const srcdoc = useMemo(() => {
    if (!screen || !content) return '';
    if (!edit.editing) return srcdocOf({ html: screen.html, css: content.css });
    edit.built(screen.id, screen.html, content.css);
    return srcdocOf({ html: markSource(screen.html), css: content.css, edit: true });
  }, [edit.editing ? `${screen && screen.id}:${edit.epoch}` : screen && screen.html, edit.editing ? '' : content && content.css]); // eslint-disable-line react-hooks/exhaustive-deps

  // The pins ("Where a pin is drawn" in docs/design/prototypes.md): the comments whose pins are on the shown screen now, on the version they are shown on.
  const pinned = useMemo(() => {
    if (!proto || !screen) return [];
    if (old) return oldComments ? proto.comments.filter(comment => comment.screen === screen.id && comment.version === old.n) : [];
    return commenting ? proto.comments.filter(comment => comment.screen === screen.id) : [];
  }, [proto && proto.comments, screen && screen.id, old && old.n, oldComments, commenting]); // eslint-disable-line react-hooks/exhaustive-deps
  const pins = useProtoPins({
    frameRef, screenId: screen ? screen.id : '', drawn: [srcdoc, edit.editing ? edit.epoch : 0, onCanvas, overviewShown, Boolean(compare)],
    comments: pinned, pending: commenting ? pending : null, version: old ? old.n : proto ? proto.version : 0, onReveal: point => zoom.reveal(point),
  });
  pinsRef.current = pins;
  const uncertain = useUncertain(pins.store);

  // The screen that is shown can leave the list while editing (deleted, an undo of a new one, the edits discarded).
  const listed = screens.map(item => item.id).join(' ');
  useEffect(() => {
    if (flow.current && screens.length && !screens.some(item => item.id === flow.current)) setFlow(current => keepFlow(current, screens, content.start));
  }, [listed, flow.current]); // eslint-disable-line react-hooks/exhaustive-deps

  const startEdit = () => {
    if (!proto || old || !proto.screens.length) return;
    setCommenting(false);
    setPending(null);
    setSheet(false);
    setOverview(false);
    setVersionsOpen(false);
    setStyleSheet(false);
    setLibrarySheet(false);
    setCodePreview(false);
    setEditCanvas(true);
    layersMemory.current.closed.clear();
    edit.start(proto, canvasAllowed ? 'design' : 'visual');
  };
  // The style sheet of a phone lies over the lower half of the screen; the stage makes room, so the edited element stays in sight.
  const visual = edit.editing && edit.mode === 'visual';
  const coding = edit.editing && edit.mode === 'code';
  const designing = edit.editing && edit.mode === 'design';
  // On a computer Design is Visual too ("The layers panel"): it has no Visual, so a window that became one leaves it.
  const computer = canvasAllowed;
  useEffect(() => { if (computer && visual) edit.setMode('design'); }, [computer, visual]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayerKeys(edit, designing && computer);
  const sheetUp = phone && visual && styleSheet;
  useEffect(() => {
    if (!sheetUp || !stageEl) { setCovered(0); return; }
    setCovered(Math.max(0, window.innerHeight * 0.5 - (window.innerHeight - stageEl.getBoundingClientRect().bottom)));
  }, [sheetUp, stageEl, stage.height]);

  // ---- Versions and comparison ("Versions and comparison" in docs/design/prototypes.md) ----
  const showLatest = useCallback(() => {
    const latest = protoRef.current;
    setOld(null);
    setOldComments(false);
    setPinNote(null);
    setDirection('none');
    if (latest) setFlow(current => keepFlow(current, latest.screens, latest.start));
  }, []);
  const openVersion = async n => {
    const latest = protoRef.current;
    if (latest && n === latest.version) { showLatest(); if (phone) setVersionsOpen(false); return; }
    try {
      const snapshot = await api('GET', `/api/prototypes/${encodeURIComponent(id)}/versions/${n}`);
      setOld({ n, snapshot });
      setViewCanvas(false);
      setOldComments(false);
      setPinNote(null);
      setCommenting(false);
      setPending(null);
      setOverview(false);
      setSheet(false);
      setDirection('none');
      setFlow(current => keepFlow(current, snapshot.screens, snapshot.start));
      if (phone) setVersionsOpen(false);
    } catch (error) { ui.notify(errorText(error), 'error'); }
  };
  const startCompare = (a, b) => {
    setViewCanvas(false);
    setCompare({ a, b, mode: phone ? 'slider' : 'side' });
    setPickOpen(false);
    if (phone) setVersionsOpen(false); // a computer's panel comes back with the viewer
    setCommenting(false);
    setPending(null);
  };
  const restoreVersion = async n => {
    try {
      const saved = await api('POST', `/api/prototypes/${encodeURIComponent(id)}/versions/${n}/restore`, { baseVersion: protoRef.current ? protoRef.current.version : undefined });
      protoRef.current = saved;
      setProto(saved);
      setOld(null);
      setOldComments(false);
      setFlow(current => keepFlow(current, saved.screens, saved.start));
      ui.notify(tf('Restored version {1} as version {2}', n, saved.version), 'success');
    } catch (error) {
      if (error && error.data && error.data.error === 'PROTOTYPE_CONFLICT') {
        ui.notify(t('A newer version was pushed. Check the history and try again.'), 'warning');
        void load({ quiet: true }); // the warning stays: a newer feedback would replace it
      } else ui.notify(errorText(error), 'error');
    }
  };
  // Back and Escape take back the compare view, then an older version, before they close the viewer.
  useEffect(() => {
    stepBackRef.current = () => {
      if (edit.editing) { // Back and Escape: the selection first, then the edit mode (which asks when something is unsaved)
        if (edit.placing) edit.setPlacing(null); else if (edit.eid) edit.select(0); else void edit.leave();
        return true;
      }
      if (compare) { setCompare(null); return true; }
      if (old) { showLatest(); return true; }
      return false;
    };
    return () => { stepBackRef.current = null; };
  }, [compare, old, showLatest, stepBackRef, edit.editing, edit.eid, edit.leave, edit.select, edit.placing, edit.setPlacing]);

  // ---- Comments ----
  const comments = proto ? proto.comments : [];
  const open = countOpen(comments);
  const patchComment = next => setProto(current => (current ? { ...current, comments: current.comments.map(comment => (comment.id === next.id ? next : comment)) } : current));
  const saveComment = async text => {
    const pin = pending;
    if (!pin) return;
    try {
      const added = await api('POST', `/api/prototypes/${encodeURIComponent(id)}/comments`, { screen: pin.screen, x: pin.x, y: pin.y, text, device, ...(pin.anchor ? { anchor: pin.anchor } : {}) });
      setProto(current => (current ? { ...current, comments: [...current.comments, added] } : current));
      setPending(null);
      setFocus(added.id);
    } catch (error) { ui.notify(errorText(error), 'error'); }
  };
  const replyTo = async (comment, text) => {
    try { patchComment(await api('POST', `/api/prototypes/${encodeURIComponent(id)}/comments/${comment.id}/replies`, { text })); return true; } catch (error) { ui.notify(errorText(error), 'error'); return false; }
  };
  const setStatus = async (comment, status) => {
    try { patchComment(await api('PATCH', `/api/prototypes/${encodeURIComponent(id)}/comments/${comment.id}`, { status })); } catch (error) { ui.notify(errorText(error), 'error'); }
  };
  const showComment = comment => {
    setFocus(comment.id);
    setSheet(false);
    setPending(null);
    if (screens.some(item => item.id === comment.screen)) {
      pins.show(comment, { restore: true, covered: sheet });
      if (comment.screen !== flow.current) { setDirection('forward'); setFlow(current => stepTo(current, comment.screen)); }
    }
    setOverview(false);
  };
  const session = proto ? sessionFor(proto.createdBy, sessions) : null;
  const askAgent = async chosen => {
    setAsking(true);
    try {
      const answer = await api('POST', `/api/prototypes/${encodeURIComponent(id)}/revise`, chosen ? { target: chosen.target } : {});
      const note = reviseNotice(answer, sessionName(chosen || session) || (answer.target && answer.target.task_title) || '');
      ui.notify(tf(note.template, note.who), note.type);
    } catch (error) { ui.notify(errorText(error), 'error'); } finally { setAsking(false); }
  };
  const revise = () => { if (session) void askAgent(null); else { void reloadSessions(); setPickerOpen(true); } };

  const copyLink = async () => {
    const ok = await copyText(linkOf(location.origin, id, flow.current));
    ui.notify(ok ? t('Link copied') : t('Could not copy the link'), ok ? 'success' : 'error');
  };
  const remove = async () => {
    const ok = await ui.confirm({ title: t('Delete this prototype?'), body: [{ raw: proto.title }, t('Its screens, versions and comments are removed. This cannot be undone.')], confirmLabel: t('Delete'), destructive: true });
    if (!ok) return;
    try { await api('DELETE', `/api/prototypes/${encodeURIComponent(id)}`); ui.notify(t('Prototype deleted'), 'success'); onClose(); } catch (error) { ui.notify(errorText(error), 'error'); }
  };

  const toggleVersions = () => {
    if (!versionsOpen) setViewCanvas(false);
    setVersionsOpen(value => !value);
  };
  const toggleComments = () => {
    if (!commenting) setViewCanvas(false);
    setCommenting(value => !value);
    setPending(null);
    setSheet(false);
  };
  const versionsShown = versionsOpen && !phone && !compare;
  const panelShown = commenting && !phone && !versionsShown;
  const sheetShown = commenting && phone && sheet;
  // While a comment or a reply is written the screen stays as it was at the tap ("A comment being written on a phone").
  const writing = commenting && Boolean(pending) && !overviewShown;
  const heldHeight = useHeldStage(stageEl, (phone || state.input !== 'pointer') && (writing || sheetShown));
  usePinLift({ node: liftNode, stage: stageEl, active: phone && writing });
  const title = proto ? proto.title : '';
  const versionWord = proto ? (old ? tf('Version {1} of {2}', old.n, proto.version) : tf('Version {1}', proto.version)) : '';
  const oldPinCount = old ? comments.filter(comment => comment.version === old.n).length : 0;

  const deviceButtons = (
    <ToggleButtonGroup id="h5-proto-devices" exclusive size="small" value={device} aria-label={t('Device')} onChange={(event, value) => { if (value) setDeviceChoice(value); }} sx={{ mr: 0.5 }}>
      {DEVICE_NAMES.map(name => (
        <ToggleButton key={name} id={`h5-proto-device-${name}`} value={name} aria-label={`${t(DEVICE_WORD[name])} ${DEVICES[name].width}×${DEVICES[name].height}`} title={`${t(DEVICE_WORD[name])} ${DEVICES[name].width}×${DEVICES[name].height}`} sx={{ px: 1.5, textTransform: 'none', gap: 0.75 }}>
          <Icon name={DEVICE_ICON[name]} size={18} />{t(DEVICE_WORD[name])}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );

  const deviceControls = phone ? (
    <>
      <IconButton id="h5-proto-device" aria-haspopup="menu" onClick={event => setDeviceMenu(event.currentTarget)} {...named(`${t('Device')}: ${t(DEVICE_WORD[device])}`)}><Icon name={DEVICE_ICON[device]} size={22} /></IconButton>
      <Menu id="h5-proto-device-menu" anchorEl={deviceMenu} open={Boolean(deviceMenu)} onClose={() => setDeviceMenu(null)}>
        {DEVICE_NAMES.map(name => (
          <MenuItem key={name} id={`h5-proto-device-${name}`} selected={name === device} onClick={() => { setDeviceChoice(name); setDeviceMenu(null); }}>
            <ListItemIcon><Icon name={DEVICE_ICON[name]} size={20} /></ListItemIcon>
            <ListItemText primary={`${t(DEVICE_WORD[name])} ${DEVICES[name].width}×${DEVICES[name].height}`} />
          </MenuItem>
        ))}
        <Divider component="li" />
        <MenuItem id="h5-proto-rotate" disabled={device === 'desktop'} onClick={() => { setRotated(value => !value); setDeviceMenu(null); }}>
          <ListItemIcon><Icon name="rotate" size={20} /></ListItemIcon><ListItemText primary={t('Rotate')} />
        </MenuItem>
      </Menu>
    </>
  ) : (
    <>
      {deviceButtons}
      <IconButton id="h5-proto-rotate" disabled={device === 'desktop'} onClick={() => setRotated(value => !value)} {...named(t('Rotate'))}><Icon name="rotate" size={20} /></IconButton>
    </>
  );

  const canvasButton = canvasAllowed ? (
    <IconButton id="h5-proto-canvas" aria-pressed={onCanvas} disabled={!screens.length} onClick={toggleCanvas} {...named(t('Canvas'))}
      sx={theme => ({ color: onCanvas ? theme.palette.primary.main : 'inherit', bgcolor: onCanvas ? alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) : 'transparent' })}>
      <Icon name="overview" size={22} />
    </IconButton>
  ) : null;

  if (compare) {
    return <CompareView id={id} a={compare.a} b={compare.b} mode={compare.mode} phone={phone} touch={state.input !== 'pointer'} frame={frame} deviceControls={deviceControls} onMode={mode => setCompare(current => ({ ...current, mode }))} onBack={() => setCompare(null)} />;
  }

  return (
    <>
      {edit.editing ? <EditBar edit={edit} title={title} phone={phone} deviceControls={deviceControls} canvasButton={canvasButton} computer={computer} layersButton={computer && edit.mode !== 'code' ? (
        <IconButton id="h5-proto-layers" aria-pressed={layersOpen} onClick={() => setLayersOpen(value => !value)} {...named(t('Layers panel'))}
          sx={theme => ({ color: layersOpen ? theme.palette.primary.main : 'inherit', bgcolor: layersOpen ? alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) : 'transparent' })}>
          <Icon name="layers" size={22} />
        </IconButton>
      ) : null} /> : null}
      <AppBar position="static" color="inherit" elevation={0} sx={{ backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', flex: '0 0 auto', display: edit.editing ? 'none' : undefined }}>
        <Toolbar sx={{ gap: 0.5, minHeight: phone ? 56 : 48, [TOUCH]: { minHeight: 56 }, px: { xs: 1, sm: 2 } }}>
          <IconButton id="h5-proto-back" onClick={onBack} sx={{ ml: -0.5 }} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Box sx={{ flex: 1, minWidth: 0, mx: 0.5 }}>
            <Typography id="h5-proto-title" translate="no" variant="subtitle1" component="h1" noWrap sx={{ fontWeight: 500, lineHeight: 1.3 }}>{title}</Typography>
            {proto ? (
              <Typography id="h5-proto-subtitle" variant="caption" color="text.secondary" noWrap component="div">
                <ButtonBase id="h5-proto-version-button" aria-haspopup="dialog" aria-expanded={versionsOpen} onClick={toggleVersions} title={t('Version history')}
                  sx={{ font: 'inherit', color: 'primary.main', borderRadius: 0.5, position: 'relative', verticalAlign: 'baseline', '&::after': { content: '""', position: 'absolute', inset: '-10px -8px' } }}>{versionWord}</ButtonBase>
                {` · ${screensText(content.screens.length)}`}
              </Typography>
            ) : null}
          </Box>
          {deviceControls}
          {edit.editing ? null : canvasButton}
          <IconButton id="h5-proto-edit" disabled={Boolean(old) || !screens.length} onClick={startEdit} {...named(t('Edit'))}><Icon name="edit" size={22} /></IconButton>
          <IconButton id="h5-proto-comment" aria-pressed={commenting} disabled={Boolean(old)} onClick={toggleComments} {...named(commenting ? t('Leave comment mode') : t('Comment mode'))}
            sx={theme => ({ color: commenting ? theme.palette.primary.main : 'inherit', bgcolor: commenting ? alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) : 'transparent' })}>
            <Badge badgeContent={open} max={99} color="error" invisible={!open}><Icon name="comment" size={22} /></Badge>
          </IconButton>
          <IconButton id="h5-proto-more" aria-haspopup="menu" onClick={event => setMoreMenu(event.currentTarget)} {...named(t('More'))}><Icon name="taskMore" size={22} /></IconButton>
          <Menu id="h5-proto-more-menu" anchorEl={moreMenu} open={Boolean(moreMenu)} onClose={() => setMoreMenu(null)}>
            {canvasAllowed ? null : (
              <MenuItem id="h5-proto-overview" disabled={!screens.length} selected={overview} onClick={() => { setOverview(value => !value); setMoreMenu(null); }}>
                <ListItemIcon><Icon name="overview" size={20} /></ListItemIcon><ListItemText primary={overview ? t('Back to the screen') : t('Overview')} />
              </MenuItem>
            )}
            {zoomable ? [
              <MenuItem key="in" id="h5-proto-zoom-in" onClick={() => { setMoreMenu(null); zoom.zoomIn(); }}>
                <ListItemIcon><Icon name="zoomIn" size={20} /></ListItemIcon><ListItemText primary={t('Zoom in')} />
              </MenuItem>,
              <MenuItem key="out" id="h5-proto-zoom-out" disabled={!zoomed} onClick={() => { setMoreMenu(null); zoom.zoomOut(); }}>
                <ListItemIcon><Icon name="zoomOut" size={20} /></ListItemIcon><ListItemText primary={t('Zoom out')} />
              </MenuItem>,
              <MenuItem key="fit" id="h5-proto-zoom-fit" disabled={!zoomed} onClick={() => { setMoreMenu(null); zoom.reset(true); }}>
                <ListItemIcon><Icon name="fitWindow" size={20} /></ListItemIcon><ListItemText primary={t('Fit to screen')} />
              </MenuItem>,
            ] : null}
            <MenuItem id="h5-proto-versions" disabled={!proto} selected={versionsOpen} onClick={() => { setMoreMenu(null); toggleVersions(); }}>
              <ListItemIcon><Icon name="clockCircle" size={20} /></ListItemIcon><ListItemText primary={t('Versions')} />
            </MenuItem>
            <MenuItem id="h5-proto-copy" onClick={() => { setMoreMenu(null); void copyLink(); }}>
              <ListItemIcon><Icon name="link" size={20} /></ListItemIcon><ListItemText primary={t('Copy link')} />
            </MenuItem>
            <Divider component="li" />
            <MenuItem id="h5-proto-delete" disabled={!proto} onClick={() => { setMoreMenu(null); void remove(); }} sx={{ color: 'error.main' }}>
              <ListItemIcon sx={{ color: 'inherit' }}><Icon name="delete" size={20} /></ListItemIcon><ListItemText primary={t('Delete')} />
            </MenuItem>
          </Menu>
        </Toolbar>
        {old ? (
          <Toolbar id="h5-proto-old-bar" variant="dense" sx={{ gap: 1, minHeight: 44, px: { xs: 1, sm: 2 }, borderTop: 1, borderColor: 'divider', bgcolor: theme => alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) }}>
            <Box sx={{ display: 'flex', color: 'primary.main' }}><Icon name="clockCircle" size={18} /></Box>
            <Typography id="h5-proto-old-title" variant="body2" noWrap sx={{ flex: 1, fontWeight: 500 }}>{tf('Version {1} of {2}', old.n, proto.version)}</Typography>
            <Button id="h5-proto-old-comments" size="small" aria-pressed={oldComments} disabled={!oldPinCount} onClick={() => { setOldComments(value => !value); setPinNote(null); }}
              startIcon={<Icon name="comment" size={16} />} color={oldComments ? 'primary' : 'inherit'} variant={oldComments ? 'outlined' : 'text'}>{tf('Comments ({1})', oldPinCount)}</Button>
            <Button id="h5-proto-old-back" size="small" onClick={showLatest} startIcon={<Icon name="undo" size={16} />}>{t('Back to latest')}</Button>
          </Toolbar>
        ) : null}
      </AppBar>
      <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
        {designing && computer && layersOpen && screen ? (
          <Box id="h5-proto-layers-panel" component="aside" aria-label={t('Layers')} sx={{ flex: `0 0 ${LAYERS_WIDTH}px`, width: LAYERS_WIDTH, borderRight: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1), display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <LayersPanel edit={edit} frameRef={frameRef} screenId={screen.id} screenName={screen.name} memory={layersMemory.current} />
          </Box>
        ) : null}
        {coding && screen && !(phone && codePreview) ? (
          <Box sx={{ flex: phone ? '1 1 auto' : `0 0 ${split}%`, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <CodePane edit={edit} screen={screen} onPreview={phone ? () => setCodePreview(true) : null} />
          </Box>
        ) : null}
        {coding && !phone ? <SplitHandle ratio={split} onRatio={setSplit} /> : null}
        <Box sx={{ flex: '1 1 0', minWidth: 0, display: coding && phone && !codePreview ? 'none' : 'flex', flexDirection: 'column' }}>
          {coding && phone ? (
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', px: 1, py: 0.5, flex: '0 0 auto' }}>
              <Button id="h5-proto-code-back" size="small" variant="outlined" onClick={() => setCodePreview(false)} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Show the code')}</Button>
            </Box>
          ) : null}
          {failed ? <Alert id="h5-proto-error" severity="error" sx={{ m: 2 }} action={<Button color="inherit" size="small" onClick={() => void load({ first: !proto })}>{t('Retry')}</Button>}>{failed}</Alert> : null}
          {proto && !screens.length ? (
            <Box id="h5-proto-empty" sx={{ m: 'auto', textAlign: 'center', color: 'text.secondary', px: 3 }}>
              <Typography variant="body1">{t('No screens yet. The agent adds them with tcli proto push.')}</Typography>
              {proto.createdBy ? <Chip size="small" variant="outlined" sx={{ mt: 2 }} clickable disabled={!session} onClick={() => session && onMadeIn(session)} label={session ? tf('Made in {1}', keep(sessionName(session))) : t('Made in a session')} /> : null}
            </Box>
          ) : null}
          {proto && screens.length && overviewShown ? (
            <Overview proto={content} frame={frame} current={flow.current} onPick={pick} />
          ) : null}
          {proto && screen && !overviewShown ? (
            <>
              {onCanvas ? (
                <PrototypeCanvas frame={frame} screens={screens} css={content.css} active={screen.id} editing={edit.editing} handles={handles ? edit : null} liveDoc={edit.editing ? srcdoc : ''} draw={edit.editing ? edit.epoch : 0}
                  frameRef={frameRef} onLoad={() => { tellMode(); edit.loaded(); }} onActivate={activate} onOpen={next => { activate(next); setViewCanvas(false); }}
                  onBackground={() => { if (edit.editing && edit.eid) edit.select(0); }} apiRef={canvasRef} />
              ) : (
              <Box ref={stageRefs} id="h5-proto-stage" data-commenting={commenting ? '' : undefined}
                data-editing={edit.editing ? '' : undefined} sx={{ flex: heldHeight ? `0 0 ${heldHeight}px` : '1 1 auto', minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: zoomable ? 'clip' : 'hidden', touchAction, p: `${gap}px`, pb: `${gap + covered}px`, position: 'relative', bgcolor: theme => alpha(theme.palette.common.black, 0.2) }}>
                <ScreenFrame frame={frame} scale={scale} screen={screen} srcdoc={srcdoc} draw={edit.editing ? edit.epoch : 0} frameRef={frameRef} swipeRef={swipeNode} onLoad={() => { tellMode(); zoom.tell(frameRef.current); edit.loaded(); pins.loaded(); }} direction={direction} zoomRef={zoomNode} liftRef={liftNode}
                  pins={pinned} pinStore={pins.store} pending={commenting ? pending : null} focus={focus}
                  onPin={(comment, anchor, state) => {
                    if (state === 'out') { setFocus(comment.id); pins.show(comment); return; } // an arrow at a box's edge: scroll there first
                    if (old) { setPinNote({ comment, anchor }); return; }
                    setFocus(comment.id);
                    if (phone) setSheet(true);
                  }} />
                {zoomed ? <ZoomChip zoom={zoom} /> : null}
                {commenting && phone ? (
                  <Button id="h5-proto-comments-open" variant="contained" size="small" onClick={() => setSheet(true)} startIcon={<Icon name="comment" size={18} />}
                    sx={{ position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', boxShadow: 3, [TOUCH]: { minHeight: 44 } }}>{open ? tf('Comments ({1} open)', open) : t('Comments')}</Button>
                ) : null}
              </Box>
              )}
              {visual && phone ? (
                <Box id="h5-proto-edit-actions" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: 1, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1) }}>
                  <ElementActions edit={edit} />
                  <Button id="h5-proto-style-open" variant="outlined" size="small" disabled={!edit.about} onClick={() => setStyleSheet(true)} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44 } }}>{t('Style')}</Button>
                </Box>
              ) : null}
              {designing && phone ? (
                <Box id="h5-proto-design-actions" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: 1, minHeight: 52, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1) }}>
                  <DesignBar edit={edit} onLibrary={() => setLibrarySheet(true)} />
                </Box>
              ) : null}
              <Screens screens={screens} current={flow.current} canBack={flow.history.length > 0} onPick={pick} onBack={back} flow={edit.editing ? [] : flowOf(screen, screens)}
                tools={edit.editing ? <ScreenTools edit={edit} current={flow.current} ui={ui} /> : null} />
            </>
          ) : null}
        </Box>
        {versionsShown ? (
          <Box id="h5-proto-versions-panel" component="aside" aria-label={t('Versions')} sx={{ flex: `0 0 ${PANEL_WIDTH}px`, width: PANEL_WIDTH, borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1), display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <VersionsPanel id={id} proto={proto} sessions={sessions} shown={old ? old.n : null} onShow={openVersion} onCompareLatest={n => startCompare(n, proto.version)} onCompare={() => setPickOpen(true)} onRestore={restoreVersion} />
          </Box>
        ) : null}
        {(visual && !phone) || (designing && computer) ? (
          <Box id="h5-proto-edit-panel" component="aside" aria-label={t('Style')} sx={{ flex: `0 0 ${PANEL_WIDTH}px`, width: PANEL_WIDTH, borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1), display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <EditPanel edit={edit} screenName={screen ? screen.name : ''} />
          </Box>
        ) : null}
        {designing && !phone && !computer ? (
          <Box id="h5-proto-design-panel" component="aside" aria-label={t('Components')} sx={{ flex: `0 0 ${PANEL_WIDTH}px`, width: PANEL_WIDTH, borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1), display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <DesignPanel edit={edit} frameRef={frameRef} screenName={screen ? screen.name : ''} />
          </Box>
        ) : null}
        {panelShown ? (
          <Box id="h5-proto-panel" component="aside" aria-label={t('Comments')} sx={{ flex: `0 0 ${PANEL_WIDTH}px`, width: PANEL_WIDTH, borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1), display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <CommentsPanel proto={proto} screens={screens} focus={focus} uncertain={uncertain} onShow={showComment} onReply={replyTo} onStatus={setStatus} onRevise={revise} asking={asking} session={session} />
          </Box>
        ) : null}
      </Box>
      <BottomSheet id="h5-proto-sheet" open={sheetShown} onClose={() => setSheet(false)} sx={{ zIndex: SHEET_Z }} slotProps={{ paper: { sx: { maxHeight: '75%', height: '75%', backgroundImage: overlay(2) } } }}>
        <CommentsPanel proto={proto} screens={screens} focus={focus} uncertain={uncertain} onShow={showComment} onReply={replyTo} onStatus={setStatus} onRevise={revise} asking={asking} session={session} onClose={() => setSheet(false)} sheet />
      </BottomSheet>
      <BottomSheet id="h5-proto-edit-sheet" open={sheetUp} onClose={() => setStyleSheet(false)} sx={{ zIndex: SHEET_Z }} slotProps={{ backdrop: { invisible: true }, paper: { sx: { maxHeight: '50%', height: '50%', backgroundImage: overlay(2) } } }}>
        <EditPanel edit={edit} screenName={screen ? screen.name : ''} sheet onClose={() => setStyleSheet(false)} />
      </BottomSheet>
      <BottomSheet id="h5-proto-library-sheet" open={designing && phone && librarySheet} onClose={() => setLibrarySheet(false)} sx={{ zIndex: SHEET_Z }} slotProps={{ paper: { sx: { maxHeight: '75%', height: '75%', backgroundImage: overlay(2) } } }}>
        <LibrarySheet edit={edit} onClose={() => setLibrarySheet(false)} />
      </BottomSheet>
      {edit.conflictDialog}
      <BottomSheet id="h5-proto-versions-sheet" open={versionsOpen && phone} onClose={() => setVersionsOpen(false)} sx={{ zIndex: SHEET_Z }} slotProps={{ paper: { sx: { maxHeight: '75%', height: '75%', backgroundImage: overlay(2) } } }}>
        <VersionsPanel id={id} proto={proto} sessions={sessions} shown={old ? old.n : null} onShow={openVersion} onCompareLatest={n => { setVersionsOpen(false); startCompare(n, proto.version); }} onCompare={() => setPickOpen(true)} onRestore={n => { setVersionsOpen(false); void restoreVersion(n); }} onClose={() => setVersionsOpen(false)} sheet />
      </BottomSheet>
      <ComparePicker open={pickOpen} proto={proto} onClose={() => setPickOpen(false)} onCompare={startCompare} />
      <Popover id="h5-proto-pin-note" open={Boolean(pinNote)} anchorEl={pinNote && pinNote.anchor} onClose={() => setPinNote(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }} transformOrigin={{ vertical: 'top', horizontal: 'center' }}
        slotProps={{ paper: { sx: { backgroundImage: overlay(8), maxWidth: 320 } } }}>
        {pinNote ? (
          <Box sx={{ p: 2 }}>
            <Typography variant="body2" translate="no" sx={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{pinNote.comment.text}</Typography>
            <Typography variant="caption" color="text.secondary">{`${pinNote.comment.author === 'agent' ? t('Agent') : t('You')} · ${agoText(pinNote.comment.at)} · ${pinNote.comment.status === 'open' ? t('Open') : t('Resolved')}`}</Typography>
          </Box>
        ) : null}
      </Popover>
      <ComposeComment ui={ui} pending={pending && !overviewShown ? pending : null} phone={phone} onCancel={() => setPending(null)} onSave={saveComment} />
      <SessionPicker open={pickerOpen} sessions={sessions} onClose={() => setPickerOpen(false)} onChoose={chosen => { setPickerOpen(false); void askAgent(chosen); }} />
    </>
  );
}

// ---- The screen in its device frame, scaled to fit, with the pins of the comments over it ----
const SHIFT = 24;
function ScreenFrame({ frame, scale, screen, srcdoc, draw, frameRef, swipeRef, zoomRef, liftRef, onLoad, direction, pins, pinStore, pending, focus, onPin }) {
  const reduced = useReducedMotion();
  const animation = direction === 'none' || reduced ? 'none' : `${direction === 'back' ? 'h5ProtoBack' : 'h5ProtoForward'} 220ms cubic-bezier(0.4, 0, 0.2, 1)`;
  return (
    <Box ref={zoomRef} className="h5-proto-zoom" sx={{ display: 'flex', flex: '0 0 auto' }}>
    <Box ref={swipeRef} className="h5-proto-swipe" sx={{ display: 'flex', flex: '0 0 auto' }}>
    <Box ref={liftRef} className="h5-proto-lift" sx={{ display: 'flex', flex: '0 0 auto' }}>
      <DeviceFrame frame={frame} scale={scale} name={screen.name}
        boxSx={{ '@keyframes h5ProtoForward': { from: { opacity: 0, transform: `translateX(${SHIFT}px)` }, to: { opacity: 1, transform: 'none' } },
          '@keyframes h5ProtoBack': { from: { opacity: 0, transform: `translateX(-${SHIFT}px)` }, to: { opacity: 1, transform: 'none' } } }}>
        <ScreenDocument key={`${screen.id}:${draw}`} ref={frameRef} className="h5-proto-screen" translate="no" title={screen.name} srcDoc={srcdoc} onLoad={onLoad}
          style={{ width: frame.width, height: frame.height, border: 0, display: 'block', background: '#fff', animation }} />
        <PinLayer store={pinStore} comments={pins} pending={pending} frame={frame} scale={scale} focus={focus} onPin={onPin} />
      </DeviceFrame>
    </Box>
    </Box>
    </Box>
  );
}

// The screens as chips (where you are), with a step back.
function Screens({ screens, current, canBack, onPick, onBack, flow, tools = null }) {
  return (
    <Box id="h5-proto-screens" role="toolbar" aria-label={t('Screens')} sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 1, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1), overflowX: 'auto' }}>
      <IconButton id="h5-proto-flow-back" disabled={!canBack} onClick={onBack} {...named(t('Previous screen'))}><Icon name="back" size={22} /></IconButton>
      <Box sx={{ display: 'flex', gap: 1, flex: '1 1 auto', minWidth: 0 }}>
        {screens.map(item => (
          <Chip key={item.id} className="h5-proto-chip" data-screen={item.id} clickable color={item.id === current ? 'primary' : 'default'} variant={item.id === current ? 'filled' : 'outlined'} aria-current={item.id === current ? 'true' : undefined}
            label={item.name} translate="no" onClick={() => onPick(item.id)} sx={{ flex: '0 0 auto', maxWidth: 200, [TOUCH]: { minHeight: 44, borderRadius: 22 } }} />
        ))}
      </Box>
      {tools}
      {flow.length ? <Typography className="h5-proto-flow" variant="caption" color="text.secondary" noWrap sx={{ flex: '0 1 auto', maxWidth: '35%', display: { xs: 'none', md: 'block' } }}>{`→ ${flow.map(link => link.name).join(', ')}`}</Typography> : null}
    </Box>
  );
}

// The overview: every screen as a live, scaled frame (not clickable inside) with its name, and the screens it links to.
function Overview({ proto, frame, current, onPick }) {
  const cardWidth = frame.device === 'desktop' ? 320 : frame.width > frame.height ? 280 : 200;
  const scale = cardWidth / frame.width;
  const height = Math.min(frame.height * scale, 440);
  return (
    <Box id="h5-proto-overview-grid" sx={{ flex: '1 1 auto', overflowY: 'auto', p: 2, display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))`, gap: 2, alignContent: 'start', justifyItems: 'center' }}>
      {proto.screens.map(screen => {
        const links = flowOf(screen, proto.screens);
        return (
          <Card key={screen.id} className="h5-proto-card" data-screen={screen.id} variant="outlined" sx={{ width: cardWidth, borderColor: screen.id === current ? 'primary.main' : 'divider', backgroundImage: overlay(1) }}>
            <CardActionArea onClick={() => onPick(screen.id)} translate="no" aria-label={screen.name} sx={{ display: 'block' }}>
              <Box sx={{ width: cardWidth, height, overflow: 'hidden', position: 'relative', bgcolor: '#fff' }}>
                <ScreenDocument title="" tabIndex={-1} aria-hidden="true" srcDoc={srcdocOf({ html: screen.html, css: proto.css })}
                  style={{ width: frame.width, height: frame.height, border: 0, transform: `scale(${scale})`, transformOrigin: '0 0', pointerEvents: 'none', display: 'block', background: '#fff' }} />
              </Box>
              <Box sx={{ px: 1.5, py: 1 }}>
                <Typography variant="subtitle2" translate="no" noWrap>{screen.name}</Typography>
                <Typography className="h5-proto-card-links" variant="caption" color="text.secondary" noWrap component="div">{links.length ? `→ ${links.map(link => link.name).join(', ')}` : ' '}</Typography>
              </Box>
            </CardActionArea>
          </Card>
        );
      })}
    </Box>
  );
}

// ---- Comments ----
function CommentsPanel({ proto, screens, focus, uncertain, onShow, onReply, onStatus, onRevise, asking, session, onClose = null, sheet = false }) {
  const [filter, setFilter] = useState('open');
  const comments = proto ? proto.comments : [];
  const open = countOpen(comments);
  const resolved = comments.length - open;
  const groups = groupComments(comments, screens, filter);
  const rows = useRef(null);
  useListMotion(rows, { rows: '.h5-proto-comment[data-comment]', key: el => el.dataset.comment, quiet: `${proto ? proto.id : ''}\n${filter}` }); // a comment that comes, is resolved or reopened: the rows around it make room
  return (
    <Box className="h5-proto-comments" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box data-sheet-grip={sheet ? '' : undefined} sx={{ display: 'flex', alignItems: 'center', px: 2, pt: 1.5, flex: '0 0 auto' }}>
        <Typography variant="h6" component="h2" sx={{ flex: 1 }}>{t('Comments')}</Typography>
        {onClose ? <IconButton id="h5-proto-sheet-close" edge="end" onClick={onClose} {...named(t('Close'))}><Icon name="close" size={20} /></IconButton> : null}
      </Box>
      <Tabs value={filter} onChange={(event, value) => setFilter(value)} variant="fullWidth" sx={{ flex: '0 0 auto', borderBottom: 1, borderColor: 'divider', minHeight: 48 }}>
        <Tab id="h5-proto-tab-open" value="open" label={tf('Open ({1})', open)} sx={{ textTransform: 'none', minHeight: 48 }} />
        <Tab id="h5-proto-tab-resolved" value="resolved" label={tf('Resolved ({1})', resolved)} sx={{ textTransform: 'none', minHeight: 48 }} />
      </Tabs>
      <Box ref={rows} sx={{ flex: '1 1 auto', overflowY: 'auto', minHeight: 0 }}>
        {!groups.length ? (
          <Typography id="h5-proto-comments-empty" variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>
            {filter === 'open' ? t('No open comments. Tap a screen to add one.') : t('No resolved comments yet.')}
          </Typography>
        ) : groups.map(group => (
          <Box key={group.screen || 'removed'} className="h5-proto-group" data-screen={group.screen}>
            <Typography variant="overline" color="text.secondary" translate={group.removed ? undefined : 'no'} sx={{ display: 'block', px: 2, pt: 1.5 }}>{group.removed ? t('Removed screens') : group.name}</Typography>
            {group.comments.map(comment => <CommentRow key={comment.id} comment={comment} focused={focus === comment.id} uncertain={uncertain.has(comment.id)} onShow={onShow} onReply={onReply} onStatus={onStatus} />)}
          </Box>
        ))}
      </Box>
      <Box sx={{ flex: '0 0 auto', p: 2, borderTop: 1, borderColor: 'divider', pb: sheet ? 'max(16px, env(safe-area-inset-bottom))' : 2 }}>
        <Button id="h5-proto-revise" variant="contained" fullWidth disabled={!open || asking} onClick={onRevise} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Ask the agent to revise')}</Button>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75, textAlign: 'center' }}>
          {session ? tf('Sends one message to {1}', keep(sessionName(session))) : t('Choose the session to ask')}
        </Typography>
      </Box>
    </Box>
  );
}

function CommentRow({ comment, focused, uncertain, onShow, onReply, onStatus }) {
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState('');
  const ref = useRef(null);
  const replyBox = useRef(null);
  useRevealOnResize(replyBox, replying); // a phone's keyboard shortens the sheet: the field stays in the list's sight
  useEffect(() => { if (focused && ref.current && ref.current.scrollIntoView) ref.current.scrollIntoView({ block: 'nearest' }); }, [focused]);
  const author = value => (value === 'agent' ? t('Agent') : t('You'));
  const send = async () => { const clean = text.trim(); if (!clean) return; if (await onReply(comment, clean)) { setText(''); setReplying(false); } };
  return (
    <Box ref={ref} className="h5-proto-comment" data-comment={comment.id} data-status={comment.status} sx={theme => ({ px: 2, py: 1.25, borderLeft: 3, borderColor: focused ? theme.palette.primary.main : 'transparent', bgcolor: focused ? alpha(theme.palette.primary.main, 0.08) : 'transparent' })}>
      <ButtonBase onClick={() => onShow(comment)} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.25, width: '100%', textAlign: 'left', borderRadius: 1, [TOUCH]: { minHeight: 44 } }}>
        <Box component="span" sx={theme => ({ flex: '0 0 auto', width: 24, height: 24, borderRadius: '50%', display: 'grid', placeItems: 'center', font: '600 12px/1 system-ui, sans-serif', bgcolor: comment.status === 'open' ? theme.palette.primary.main : theme.palette.grey[600], color: theme.palette.common.white })}>{comment.n}</Box>
        <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
          <Typography className="h5-proto-comment-text" translate="no" variant="body2" component="span" sx={{ display: 'block', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{comment.text}</Typography>
          <Typography variant="caption" color="text.secondary" component="span" sx={{ display: 'block' }}>{`${author(comment.author)} · ${agoText(comment.at)} · ${t(DEVICE_WORD[comment.device] || 'Phone')} · v${comment.version}`}{uncertain ? <Box component="span" className="h5-proto-comment-uncertain" sx={{ color: 'warning.main' }}>{` · ${t('Place uncertain')}`}</Box> : null}</Typography>
        </Box>
      </ButtonBase>
      {comment.replies.map(reply => (
        <Box key={reply.id} className="h5-proto-reply" data-author={reply.author} sx={{ ml: 4.5, mt: 1 }}>
          <Typography variant="body2" translate="no" sx={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{reply.text}</Typography>
          <Typography variant="caption" color="text.secondary">{`${author(reply.author)} · ${agoText(reply.at)}`}</Typography>
        </Box>
      ))}
      {replying ? (
        <Box ref={replyBox} sx={{ ml: 4.5, mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
          <TextField id={`h5-proto-reply-${comment.id}`} size="small" multiline minRows={2} autoFocus label={t('Reply')} value={text} onChange={event => setText(event.target.value)} slotProps={{ htmlInput: { maxLength: 2000 } }} />
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
            <Button size="small" onClick={() => { setReplying(false); setText(''); }}>{t('Cancel')}</Button>
            <Button size="small" variant="contained" disabled={!text.trim()} onClick={send} id={`h5-proto-reply-send-${comment.id}`}>{t('Reply')}</Button>
          </Box>
        </Box>
      ) : (
        <Box sx={{ ml: 4.5, mt: 0.5, display: 'flex', gap: 0.5 }}>
          <Button className="h5-proto-reply-open" size="small" onClick={() => setReplying(true)} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Reply')}</Button>
          {comment.status === 'open'
            ? <Button className="h5-proto-resolve" size="small" onClick={() => void onStatus(comment, 'resolved')} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Resolve')}</Button>
            : <Button className="h5-proto-reopen" size="small" onClick={() => void onStatus(comment, 'open')} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Reopen')}</Button>}
        </Box>
      )}
    </Box>
  );
}

// The small text field that opens where a pin was dropped: a card by the pin on a computer, a bottom sheet on a phone.
function ComposeComment({ ui, pending, phone, onCancel, onSave }) {
  const [text, setText] = useState('');
  const [anchor, setAnchor] = useState(null);
  useEffect(() => { setText(''); }, [pending && `${pending.screen}:${pending.x}:${pending.y}`]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pending || phone) { setAnchor(null); return undefined; }
    const timer = setTimeout(() => setAnchor(document.querySelector('.h5-proto-pin-pending')), 30); // after the pin is drawn
    return () => clearTimeout(timer);
  }, [pending, phone]);
  // Leaving the layer (a rail item, a link, Back) goes through this while the box is open (store.mjs `appLeave`): an empty box just closes, typed text is asked
  // about first. "Keep editing" gives the focus back to the field, after the question has handed it to where it came from.
  const field = useRef(null);
  const typed = useRef('');
  typed.current = pending ? text.trim() : '';
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const leave = useCallback(() => {
    if (!typed.current) { cancelRef.current(); return true; }
    return ui.confirm({ title: t('Discard your comment?'), body: [t('What you typed is not sent yet.')], confirmLabel: t('Discard'), cancelLabel: t('Keep editing'), destructive: true })
      .then(ok => {
        if (ok) { typed.current = ''; setText(''); cancelRef.current(); } else setTimeout(() => { if (field.current) field.current.focus(); }, 0);
        return Boolean(ok);
      });
  }, [ui]);
  const writing = Boolean(pending);
  useEffect(() => {
    if (!writing) return undefined;
    ui.appLeave = { ...ui.appLeave, protos: leave };
    return () => { if (ui.appLeave && ui.appLeave.protos === leave) delete ui.appLeave.protos; };
  }, [writing, leave, ui]);
  if (!pending) return null;
  // Typed text is not lost by a press beside the card or a swipe down of the sheet, and the system's Back (back.mjs `h5Back`) asks; Cancel and Escape close it.
  const dismiss = (event, reason) => {
    if (typed.current) {
      if (reason === 'backdropClick' || reason === 'swipe') return;
      const press = event && event.nativeEvent ? event.nativeEvent : event;
      if (press && press.h5Back) { press.h5Step = true; void leave(); return; }
    }
    onCancel();
  };
  const form = (
    <Box id="h5-proto-compose" sx={{ p: 2, width: phone ? 'auto' : 320, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <TextField id="h5-proto-compose-text" inputRef={field} multiline minRows={2} maxRows={6} autoFocus fullWidth label={t('Add a comment')} value={text} onChange={event => setText(event.target.value)}
        onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && text.trim()) { event.preventDefault(); void onSave(text.trim()); } }} slotProps={{ htmlInput: { maxLength: 2000 } }} />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
        <Button id="h5-proto-compose-cancel" onClick={onCancel}>{t('Cancel')}</Button>
        <Button id="h5-proto-compose-save" variant="contained" disabled={!text.trim()} onClick={() => void onSave(text.trim())}>{t('Save')}</Button>
      </Box>
    </Box>
  );
  if (phone) {
    return <BottomSheet id="h5-proto-compose-sheet" open onClose={dismiss} sx={{ zIndex: SHEET_Z }} slotProps={{ paper: { sx: { backgroundImage: overlay(2), pb: 'env(safe-area-inset-bottom)' } } }}>{form}</BottomSheet>;
  }
  return (
    // The rail stays usable beside the box: the root lets presses through, and only the card and the part of the backdrop right of the rail take them. The focus
    // is not pulled back from a press on the rail (Tab still stays in the box).
    <Popover id="h5-proto-compose-popover" open={Boolean(anchor)} anchorEl={anchor} onClose={dismiss} disableEnforceFocus anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      sx={{ pointerEvents: 'none', '& .MuiBackdrop-root': { pointerEvents: 'auto', left: 'var(--h5-nav-width, 0px)' } }}
      slotProps={{ paper: { role: 'dialog', 'aria-label': t('Add a comment'), sx: { pointerEvents: 'auto', backgroundImage: overlay(8) } } }}>{form}</Popover>
  );
}

// "Ask the agent to revise" when the prototype was not made in a session that is open now: choose the session that should read the comments.
function SessionPicker({ open, sessions, onClose, onChoose }) {
  const [chosen, setChosen] = useState('');
  useEffect(() => { if (open) setChosen(''); }, [open]);
  const list = sessions || [];
  return (
    <Dialog id="h5-proto-picker" open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="h5-proto-picker-title">
      <DialogTitle id="h5-proto-picker-title">{t('Choose a session')}</DialogTitle>
      <DialogContent dividers sx={{ px: 0 }}>
        <DialogContentText variant="body2" sx={{ ...DIALOG_SIDE, pb: 1 }}>{t('This prototype was not made in a session that is open now. Choose the session that should read the comments and revise it.')}</DialogContentText>
        {list.length ? (
          <List disablePadding>
            {list.map(session => (
              <ListItemButton key={session.target} className="h5-proto-pick" data-target={session.target} selected={chosen === session.target} onClick={() => setChosen(session.target)} sx={{ minHeight: 56, [TOUCH]: { minHeight: 56 } }}>
                <Radio edge="start" checked={chosen === session.target} tabIndex={-1} disableRipple inputProps={{ 'aria-hidden': true }} />
                <ListItemText translate="no" primary={sessionName(session) || session.target} secondary={session.engine} slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }} />
              </ListItemButton>
            ))}
          </List>
        ) : <Typography variant="body2" color="text.secondary" sx={{ ...DIALOG_SIDE, py: 2 }}>{t('No agent session is open.')}</Typography>}
      </DialogContent>
      <DialogActions>
        <Button id="h5-proto-picker-cancel" onClick={onClose}>{t('Cancel')}</Button>
        <Button id="h5-proto-picker-send" variant="contained" disabled={!chosen} onClick={() => onChoose(list.find(session => session.target === chosen))}>{t('Send')}</Button>
      </DialogActions>
    </Dialog>
  );
}
