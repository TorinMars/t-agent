// The chunk of the Claude chat view (entry.jsx `ui.loadChat`; "The view" in docs/design/claude-chat-page.md). It draws the view in a root of its own
// into the element h5.js put in the terminal area, keeps the stream while the page is visible and tells the server whether the session is shown.
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import '../shell-core.mjs';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { PageTheme } from '../PageTheme.jsx';
import { PartBoundary } from '../PartBoundary.jsx';
import { ChatView } from './ChatView.jsx';
import places from '../../../lib/chat-command-places.js';
import { PRESENCE_MS, createAhead, createChatController, createId } from './chat-api.mjs';
import { createChatCache } from './chat-cache.mjs';
import { preloadMarkdown } from './chat-markdown.mjs';
import { localGet, localSet } from '../local-keys.mjs';
import { learnModeOn } from '../learn-mode.mjs';
import { checkText } from './learn-mode-model.mjs';
import { checks } from './learn-mode-store.mjs';

const CLIENT = createId(); // one per page load: how the server tells this view from another
const PANEL_KEY = 'h5-activity-panel';
const cache = createChatCache(); // by `base`, so never one session's conversation for another
const ahead = createAhead();

// The person is about to open this session (h5.js: the press or the hover on its row).
export const prefetch = base => { void preloadMarkdown(); ahead.ask(base); };

// `embedded`: the view stands inside another page's pane (T-Attention's steward, AttentionSteward.jsx), which has its own input box (ChatView.jsx).
export function createChatView(host, { ui, base, can = () => true, onStatus, openFile, fileSource, openChange, openLink, offerLink, offerCopy, onGone, onSwitched, notify, edit, quote, attach, onRename, onRenamed, embedded = false }) {
  const kept = cache.get(base);
  // What the view keeps for itself: the lines that are open and the place in the conversation (ChatView.jsx, ChatList.jsx).
  const memory = { ...(kept && kept.view) };
  const controller = createChatController({ base, client: CLIENT, onGone, onSwitched, notify, onOpenLink: offerLink, onCopy: offerCopy, cached: kept && kept.state, ahead: ahead.take(base), atEnd: () => !memory.place || memory.place.follow, prepare: preloadMarkdown });
  // When the visit began, for the divider of an engine without `seen_at`.
  const since = memory.left || null;
  controller.notify = notify;
  // Whether the side panel is open: the header's button and the running line change it. A computer keeps it as the person left it, on this device
  // ("The side panel" in docs/design/claude-chat-page.md); a phone's (and an embedded view's) starts closed.
  const listeners = new Set();
  const wideQuery = window.matchMedia('(min-width: 900px)');
  const keeps = () => !embedded && wideQuery.matches;
  const keptOpen = () => keeps() && localGet(PANEL_KEY) === 'open';
  let shownPanel = keptOpen();
  let focused = null; // the task a row asked the panel to show: { key, seq }
  let seq = 0;
  // A computer's side panel takes the focus when the person opens it and gives it back when it closes ("Panel" in docs/design/claude-chat-page.md).
  let opener = null;
  let wantsFocus = false;
  const giveBack = () => {
    const at = document.activeElement;
    const side = document.querySelector('aside#h5-chat-panel');
    if (!side || (at && at !== document.body && !side.contains(at))) return; // a phone's panel, or the focus is elsewhere by now
    const to = opener && opener.isConnected && opener !== document.body ? opener : document.getElementById('h5-chat-panel-button');
    if (to) to.focus({ preventScroll: true });
  };
  const setPanel = open => {
    if (open && !shownPanel) { opener = document.activeElement; wantsFocus = true; }
    if (!open && shownPanel) giveBack();
    if (open !== shownPanel && keeps()) localSet(PANEL_KEY, open ? 'open' : 'closed');
    shownPanel = open;
    if (!open) focused = null;
    tell();
  };
  const tell = () => { for (const listener of [...listeners]) listener(); };
  // The window crossed between a computer's layout and a phone's: a phone's panel does not open by itself.
  const relayout = () => { shownPanel = keptOpen(); wantsFocus = false; focused = null; tell(); };
  wideQuery.addEventListener('change', relayout);
  const panel = {
    takeFocus: () => { const wanted = wantsFocus; wantsFocus = false; return wanted; },
    get: () => shownPanel, focus: () => focused, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    toggle: () => setPanel(!shownPanel), open: () => setPanel(true), close: () => setPanel(false), show: key => { seq += 1; focused = { key, seq }; setPanel(true); },
  };
  // The screen of a command that is shown ("Command screens" in docs/design/claude-chat-commands.md): its name, or null.
  let screen = null;
  const screenListeners = new Set();
  const setScreen = next => { screen = next; for (const listener of [...screenListeners]) listener(); };
  const screens = { get: () => screen, subscribe: listener => { screenListeners.add(listener); return () => screenListeners.delete(listener); }, open: name => setScreen(name), close: () => setScreen(null) };
  // What is open of rewind, fork, find and export (docs/design/claude-chat-history.md): { name, ...arg } or null.
  let tool = null;
  const toolListeners = new Set();
  const setTool = next => { tool = next; for (const listener of [...toolListeners]) listener(); };
  const tools = { get: () => tool, subscribe: listener => { toolListeners.add(listener); return () => toolListeners.delete(listener); }, open: (name, arg) => setTool({ ...arg, name }), close: () => setTool(null) };
  const root = createRoot(host);
  // Drawn now, not in a later turn of the event loop: a kept conversation is there in the frame of the click.
  flushSync(() => root.render(<PageTheme><PartBoundary ui={ui} inline><ChatView ui={ui} controller={controller} openFile={openFile} fileSource={fileSource} openChange={openChange} openLink={openLink} onStatus={onStatus} edit={edit} quote={quote} attach={attach} panel={panel} screens={screens} tools={tools} can={can} memory={memory} since={since} embedded={embedded} /></PartBoundary></PageTheme>));
  // Presence: the notifiers send nothing for a session a page shows. Told when the value changes and again while visible (the server forgets it
  // after 50 s); `keepalive` when the page is left.
  let shown = null;
  let beat = 0;
  const presence = (visible, keepalive = false) => {
    if (shown === visible) return;
    shown = visible;
    clearInterval(beat);
    if (visible) beat = setInterval(() => { void controller.presence(true); }, PRESENCE_MS);
    void controller.presence(visible, keepalive);
  };
  const sync = () => {
    const visible = document.visibilityState === 'visible';
    if (visible) controller.resume(); else controller.pause();
    presence(visible, !visible);
  };
  const leave = () => presence(false, true);
  const back = () => { shown = null; sync(); };
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', back);
  controller.start();
  presence(document.visibilityState === 'visible');
  return {
    controller,
    // English learning mode: what the person typed is checked after it went out, never before; English that came from "Translate and send" is not.
    send: async message => {
      // Claude's own suggestion, sent from its line or taken into the box unchanged, is not the person's writing.
      const suggested = message.text.trim() === String(controller.state.info?.suggestion || '').trim();
      let named = false;
      const sent = await controller.send({ ...message, ...(can('rename') ? { renamed: title => { named = true; onRenamed?.(title); } } : {}) });
      const typed = !embedded && !named && !suggested && !message.translated && learnModeOn(ui) ? checkText((ui.chatUserWords && ui.chatUserWords(message.text)?.text) || message.text) : '';
      if (typed) void checks.check(typed, window.I18n && window.I18n.get() === 'zh' ? 'zh' : 'en');
      return sent;
    },
    interrupt: () => controller.interrupt(),
    runShell: command => controller.runShell(command),
    // A slash command typed alone that the page answers itself (lib/chat-command-places.js). false: it goes to Claude as typed.
    command(text) {
      // Bare `/rename` or `/name` asks for the name; with a name it goes to the engine. An older linked engine keeps the words for Claude.
      const rename = places.renameCommand(text);
      if (rename && !rename.name) { if (embedded || !can('rename') || !onRename) return false; onRename(); return true; }
      const name = places.commandName(text);
      const place = name && places.placeOf(name);
      if (!place) return false;
      if (place === 'screen') screens.open(name);
      else if (place === 'terminal') controller.terminalOnly(`/${name}`);
      else if (name === 'model') document.getElementById('h5-chat-selector')?.click();
      else if (name === 'plan') document.getElementById('h5-chat-mode')?.click();
      else if (name === 'tasks') panel.open();
      else if (name === 'resume') ui.actions.newSessionFromEmpty();
      else if (name === 'skills') ui.actions.openSettings('claude');
      else if (name === 'export') tools.open('export');
      // An engine without them keeps the words for Claude.
      else if (name === 'rewind') { if (embedded || !can('rewind')) return false; tools.open('pick'); }
      else if (name === 'fork') { if (embedded || !can('fork')) return false; tools.open('fork'); }
      return true;
    },
    settings: change => controller.settings(change),
    takeBack: id => controller.takeBack(id),
    togglePanel: panel.toggle,
    // The More menu's entries: 'find', 'pick' (rewind), 'fork', 'export'.
    tool: name => tools.open(name),
    can: name => !embedded && can(name),
    commands: () => controller.api.commands(),
    // The end of the last answer: the context of a translation.
    context() {
      const items = controller.state.items;
      for (let index = items.length - 1; index >= 0; index -= 1) if (items[index].kind === 'text') return items[index].text.slice(-2000);
      return '';
    },
    destroy() {
      wideQuery.removeEventListener('change', relayout);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', back);
      presence(false, true);
      const state = controller.kept();
      memory.left = Date.now();
      if (state) cache.set(base, { state, view: memory }); else cache.delete(base);
      controller.destroy();
      if (!embedded) document.documentElement.removeAttribute('data-chat-panel'); // the session page's own view may still want it
      root.unmount();
    },
  };
}
