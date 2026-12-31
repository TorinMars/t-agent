// The one door of the page to browser storage (localStorage and sessionStorage), and the registry of every key it may keep there. Rule: "One
// experience on every device and engine" in AGENTS.md: what describes the person and their work is kept on the server (the shared page state,
// public/js/page-state.js), and a browser keeps only what is tied to it. So every key is declared here with its reason, in one of four categories:
//   hardware               tied to this device's hardware (the microphone, the screen's size, its gesture)
//   browser                tied to this browser or tab (which session this window opens, a tab's client id, unsaved edits, a reload guard)
//   device-setting         what the person explicitly sets for this device only (scope "device" in Settings)
//   cache-of-shared-state  this browser's copy of a value of the shared page state, read at start before the server answers
// A key not declared here can be neither read nor written through it (`refused()` lists what was tried), and test/local-storage-keys.test.js fails
// when any page source touches localStorage, sessionStorage or indexedDB outside this file, or uses a key this list does not declare. The table
// "Key audit" in docs/design/shared-page-state.md lists the same keys.
//
// A classic script, the first of the page (h5.html, login.html); `window.TALocalKeys`. Every access is guarded: private mode or blocked storage only
// loses what would have been kept.
(function (global) {
  // [key, area, category, reason, pane]. `*` in a key stands for any text; `pane`: the multi-column view (removed) kept a copy of the key per column under
  // `pane:<id>:<key>`; the flag stays so that `forget('pane:')` can still remove the old copies.
  const KEYS = [
    ['h5-source', 'local', 'browser', 'the service of the session this window showed last: the fallback of the start (the first of the shared Recent list opens first), and the first requests when the cached Recent list is empty', true],
    ['h5-task:*', 'local', 'browser', 'the task this window showed last on that service: the fallback of the start when no session of the shared Recent list exists', true],
    ['h5-terminal:*:*', 'local', 'browser', 'the terminal this window showed last for that task: the fallback of the start, and the one a pane (column) opens', true],
    ['h5-terminal-width', 'local', 'hardware', 'fit or a fixed width: depends on the size of this screen', true],
    ['h5-terminal-wide-cols', 'local', 'hardware', 'the fixed terminal width of this screen', true],
    ['h5-terminal-width-noted', 'local', 'hardware', 'a one-time hint about the gesture of this device (long press or right click)', false],
    ['h5-mouse-ball-hinted', 'local', 'hardware', 'the one-time hint that the mouse handle slides out as a mouse was shown: a hint about the gesture of this touch screen', false],
    ['h5-mouse-handle', 'local', 'hardware', 'where the mouse handle sits on this screen (its place as fractions of the visible terminal, set by moving it with a long press, kept where the finger lets go): a place for the thumb on this touch screen', false],
    ['h5-mouse-ball-program', 'local', 'hardware', 'the mouse ball sends its hover, press and drag to a program with mouse reporting on (its switch in Settings, "Mouse handle"; on by default, `off` makes the page select); a choice for this device', false],
    ['h5-mouse-handle-shown', 'local', 'hardware', 'whether the mouse handle is drawn on this screen (`off` hides it: the fan\'s Hide the handle and its switch in Settings write it; absent is shown): a choice about the touch behaviour of this device', false],
    ['h5-handle-fan', 'local', 'hardware', 'whether a long press on the mouse handle opens the fan of all its actions (`off`: it picks the handle up to move it, as before; absent is on): a choice about the touch behaviour of this device', false],
    ['h5-handle-fan-opens', 'local', 'hardware', 'how many times the handle\'s fan opened on this device: the first three show every label for a moment, a hint about the gesture of this touch screen', false],
    ['h5-float-keys-shown', 'local', 'hardware', 'whether the floating window "Keys and tools" is shown over the session on this screen (`on`: the fan\'s button Keys and tools and the window\'s Hide write it; absent is hidden): it stands in for keys this device lacks, so a phone that shows it must not put it over the terminal of a computer with a keyboard', false],
    ['h5-float-keys', 'local', 'hardware', 'where the floating window "Keys and tools" stands on this screen (its centre as fractions of the free session area, set by dragging it; absent is the default place above the prompt): a place for the finger on this screen', false],
    ['h5-handle-fade', 'local', 'hardware', 'whether the resting mouse handle fades to 35% opacity after 3 seconds untouched (`off` keeps it fully visible; absent is on; the Settings switch "Fade when idle"): a choice about how the handle looks on this touch screen', false],
    ['h5-study-mode', 'local', 'hardware', 'whether the fan\'s Study button is switched on for the mouse handle of this device (`on`: the study bubble opens by itself after the agent has worked for the start time, and the handle\'s ring shows the day\'s progress; absent is off): an explicit choice for the touch screen of this device, only used while the shared Learn setting "Study with the handle" is on', false],
    ['h5-study-place', 'local', 'hardware', 'where the study bubble sits on this screen, as { x, y }: two fractions (0..1) of the range its top-left can move in inside the visible terminal, set by a long press and a drag on the bubble and cleared by a double tap on its header (absent is the default place: centred at the top): the best place depends on the size of this screen and on which hand holds it', false],
    ['h5-input-block', 'local', 'device-setting', 'whether the input line over the prompt is used on this device (`off`, set by the More menu switch "Input line over the prompt", keeps the bottom input bar; absent is on): the person sets it for the device in hand, so a phone and a computer may differ', false],
    ['h5-activity-panel', 'local', 'hardware', 'whether the side panel of a chat stands open on this computer (`open` or `closed`; absent is closed): it takes room from this screen, so each device keeps its own', false],
    ['h5-sidebar-collapsed', 'local', 'cache-of-shared-state', 'the folded task sidebar (a column keeps its own, which stays in this browser)', true],
    ['h5-recent-sessions', 'local', 'cache-of-shared-state', 'the Recent list kept before the shared page state: read once to import it, then removed', false],
    ['h5-task-list-tab', 'local', 'cache-of-shared-state', 'the chosen tab of the task list', false],
    ['steward-voice-source', 'local', 'cache-of-shared-state', 'whether the steward\'s answers are read by the cloud voice (absent) or this device\'s voice', false],
    ['steward-voice-zh', 'local', 'cache-of-shared-state', 'the Chinese cloud voice chosen for the steward\'s answers (<provider>:<voice id>)', false],
    ['h5-tasks-expanded', 'local', 'cache-of-shared-state', 'the tasks whose sessions are listed in the task list', false],
    ['h5-columns', 'local', 'cache-of-shared-state', 'the multi-column layout', false],
    ['h5-design-outline', 'local', 'cache-of-shared-state', 'the outline column of the file sheet shown or folded', false],
    ['h5-attention-collapsed', 'local', 'cache-of-shared-state', 'the collapsed T-Attention parents', false],
    ['h5-attention-add-on', 'local', 'cache-of-shared-state', 'the engine a new T-Attention task goes to', false],
    ['h5-attention-guide-open', 'local', 'cache-of-shared-state', 'the T-Attention setup guide in the panel is opened in place', false],
    ['h5-attention-who', 'local', 'cache-of-shared-state', 'the folds of "Who is working" in the steward\'s pane of T-Attention', false],
    ['h5-attention-view', 'local', 'cache-of-shared-state', 'the T-Attention view: the desk, the list, the calendar or the updates', false],
    ['h5-attention-desk-to', 'local', 'cache-of-shared-state', 'who the capture box of the T-Attention desk hands to', false],
    ['h5-needs-tip', 'local', 'cache-of-shared-state', 'written by older pages only (the tip about the old phone bar); declared so that a value in the shared page state is still accepted', false],
    ['h5-chat-swipe-tip', 'local', 'cache-of-shared-state', 'written by older pages only (the tip about the swipe up for Recent sessions); declared so that a value in the shared page state is still accepted', false],
    ['h5-listen-position', 'local', 'cache-of-shared-state', 'where Listen was left: the mix, track, time, speed and repeat mode (a JSON text; the newest write wins), so Continue is the same on every device', false],
    ['h5-attention-cal-view', 'local', 'cache-of-shared-state', 'the view of the T-Attention calendar: year, month, week or day', false],
    ['h5-fan-layout', 'local', 'cache-of-shared-state', 'which function each of the 13 slots of the mouse handle\'s fan runs (a JSON list of function ids, the inner arc then the outer arc; absent is the default fan): what the person chose for their buttons, the same on every device and engine; the newest edit wins as a whole ("Customizable buttons" in docs/design/page-terminal-mouse-ball.md)', false],
    ['h5-create-on', 'local', 'cache-of-shared-state', 'the machine "Create on" starts with (new task, new mind map): the one chosen last', false],
    ['h5-create-start', 'local', 'cache-of-shared-state', 'the kind of session "Start with" of the New task dialog starts with (claude, terminal, none): the one chosen last', false],
    ['new-session-backend', 'local', 'cache-of-shared-state', 'the backend chip of the New session dialog (official, deepseek, glm): the one a session was created on last, here and on every device', false],
    ['ta-saved-commands-used', 'local', 'cache-of-shared-state', 'the recency of saved commands', false],
    ['ta-start-commands', 'local', 'cache-of-shared-state', 'the recent initial commands of a new terminal (the Recent menu of the New session dialog)', false],
    ['h5-bar-notice', 'local', 'cache-of-shared-state', 'written by older pages only (the notice about the old phone bar); declared so that a value in the shared page state is still accepted', false],
    ['h5-apps-pinned', 'local', 'cache-of-shared-state', 'the apps pinned to the navigation rail (a JSON map { <app id>: ms }, a negative time is an unpin; the order of the pins is the pin time): the page reads it at start, before the server answers', false],
    ['h5-chat-translate-used', 'local', 'cache-of-shared-state', 'how often a word of a reply was translated by Option+click (a JSON map { u<time>: ms }, one entry a use; the dim hint under the reply goes after three)', false],
    ['h5-chat-combo-1', 'local', 'cache-of-shared-state', 'favourite model and effort combination 1 of the chat\'s model menu (a JSON text { model, effort }; model empty: emptied; absent: the default)', false],
    ['h5-chat-combo-2', 'local', 'cache-of-shared-state', 'favourite model and effort combination 2 of the chat\'s model menu (a JSON text { model, effort }; model empty: emptied; absent: the default)', false],
    ['h5-chat-combo-3', 'local', 'cache-of-shared-state', 'favourite model and effort combination 3 of the chat\'s model menu (a JSON text { model, effort }; model empty: emptied; absent: the default)', false],
    ['h5-apps-on', 'local', 'cache-of-shared-state', 'the apps that are on and have a screen of the page (a JSON list of ids, from GET /api/apps): the wide rail reads it at start, so it does not change after the first paint', false],
    ['h5-apps-recent', 'local', 'cache-of-shared-state', 'when each app was opened last (a JSON map { <app id>: ms }): the Recent apps of the search and command bar; the later time per app is kept on every device', false],
    ['h5-apps-known', 'local', 'cache-of-shared-state', 'the apps this person has seen (a JSON map { <app id>: ms first seen }): an app of the registry that is not in it is announced once by the notice "New app: <name>"; a first visit records every app without a notice; merged per app on the server, so a device never repeats the notice', false],
    ['h5-mindmap-last', 'local', 'cache-of-shared-state', 'the map that was open last (`<engine instance id>|<map id>`): Mind maps reopens it', false],
    ['h5-mindmap-views', 'local', 'hardware', "each map's zoom and position (`{ <map id>: { s, x, y, at } }`, the 60 newest): they depend on the size of this screen", false],
    ['h5-mindmap-list-folded', 'local', 'cache-of-shared-state', 'the folded list of the removed Mind maps tab: no longer written, declared so that an older browser can forget it', false],
    ['word-translate', 'local', 'cache-of-shared-state', 'tap to translate on or off', false],
    ['h5-learn-mode', 'local', 'cache-of-shared-state', 'English learning mode of the chat on ("1") or off', false],
    ['ta-lang', 'local', 'cache-of-shared-state', 'the language, read before the first paint (its cookie tells the server)', false],
    ['ta-page-state', 'local', 'cache-of-shared-state', 'the copy of the shared page state and the changes not sent yet', false],
    ['ta-page-state-imported', 'local', 'cache-of-shared-state', 'which values this browser kept before the shared page state were already sent', false],
    ['h5-attention-sound', 'local', 'device-setting', 'the T-Attention sound: Settings offers it as "Reminders on this device"', false],
    ['voice-enabled', 'local', 'hardware', 'voice input on this device: its microphone and permission', false],
    ['voice-keep-mic', 'local', 'hardware', 'keeping the microphone of this device ready', false],
    ['voice-stay-ready', 'local', 'hardware', 'whether this device\'s microphone stays ready for a while after a recording', false],
    ['voice-start-times', 'local', 'hardware', 'how long the last recordings on this device took to start (times only), shown in Settings', false],
    ['h5-key-haptics', 'local', 'hardware', 'how strongly the page\'s own keys vibrate on this device (Settings → Touch, sound and vibration): what its vibration motor can play', false],
    ['t-agent.settings-tab', 'local', 'browser', 'the device whose settings the open form edits, chosen where it is edited', false],
    ['t-agent.settings-device', 'local', 'browser', 'the same choice as kept before the Settings tabs: read once, then removed', false],
    ['h5-mindmap-draft:*', 'local', 'browser', 'the unsaved edits of a map in this browser (the saved map is on its service)', false],
    ['h5-mindmap', 'local', 'browser', 'kept by mind map columns of v2.133 and v2.134: read only to drop them', true],
    ['h5-pane-keys-purged', 'local', 'browser', 'the keys the removed multi-column view kept for each column (`pane:<id>:...`) were forgotten in this browser once: the marker keeps the cleanup from running again', false],
    ['h5-mac-app-reopen-later', 'local', 'browser', 'the installed build of T-Agent.app the person chose "Later" for in the notice that the running app is not the installed one: it is about this app on this Mac only', false],
    ['h5-restart-noticed', 'local', 'browser', 'the boot id of the last service restart this browser told the person about, per service (a JSON object), so the reload after an update does not tell it again: a notice is per device by nature', false],
    ['ta-linked-engines', 'local', 'cache-of-shared-state', 'this engine\'s name and the web addresses of its linked engines, for the offline page\'s "Continue on" while this engine is down (the server keeps them too)', false],
    ['ta-device-id', 'local', 'browser', 'a random id of this browser: it names this device in the access log of Settings → Account and security, and keeps the "Continue" hint and the drafts from offering this device its own session or text', false],
    ['terminal-client-id', 'session', 'browser', 'names this tab as one terminal client', true],
    ['h5-auto-reloaded-versions', 'session', 'browser', 'the server processes (after "Update all") and installed versions this tab reloaded for by itself, so it never reloads twice', false],
    ['h5-reload-view', 'session', 'browser', 'what this tab showed (the T-Attention panel or the session) when the page reloaded by itself: the next load puts it back instead of treating it as a new start; read and removed at once', false],
    ['ta-code-login', 'session', 'browser', 'the one-time marker the login page leaves in this tab after a sign-in with an authenticator code; the page reads and removes it at start, to offer a passkey once (a passkey works per browser and address)', false],
    ['ta-passkey-hint-shown', 'local', 'browser', 'the "Sign in faster next time" passkey hint was shown on this browser: it is about what this browser can do (its passkeys are its own), so it is offered once per device', false],
    ['ta-lang-applied', 'session', 'browser', 'a language from another device is applied once per tab', false],
  ].map(([key, area, category, reason, pane]) => ({ key, area, category, reason, pane }));
  const CATEGORIES = ['hardware', 'browser', 'device-setting', 'cache-of-shared-state'];
  const PANE = /^pane:[a-z0-9]{1,16}:/;
  const toRegex = key => new RegExp(`^${key.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`);
  const matchers = KEYS.map(entry => ({ entry, regex: toRegex(entry.key) }));

  // The declaration of a stored key (a pane's copy included), or null.
  function declared(key, area = 'local') {
    if (typeof key !== 'string' || !key) return null;
    const pane = PANE.exec(key);
    const name = pane ? key.slice(pane[0].length) : key;
    const hit = matchers.find(({ entry, regex }) => entry.area === area && regex.test(name) && (!pane || entry.pane));
    return hit ? hit.entry : null;
  }

  // The door over one window's storages (`root`: the window; a test passes its own { localStorage, sessionStorage }).
  function build(root) {
    const refusedKeys = [];
    const area = name => { try { return name === 'session' ? root.sessionStorage : root.localStorage; } catch { return null; } };
    function allowed(key, where) {
      if (declared(key, where)) return true;
      if (!refusedKeys.includes(`${where}:${key}`)) refusedKeys.push(`${where}:${key}`);
      return false;
    }
    function get(key, where = 'local') {
      if (!allowed(key, where)) return null;
      try { const store = area(where); return store ? store.getItem(key) : null; } catch { return null; }
    }
    // Writes the text (null or undefined removes it); false when it was not kept.
    function set(key, value, where = 'local') {
      if (!allowed(key, where)) return false;
      try {
        const store = area(where);
        if (!store) return false;
        if (value === null || value === undefined) store.removeItem(key); else store.setItem(key, String(value));
        return true;
      } catch { return false; }
    }
    const remove = (key, where = 'local') => set(key, null, where);
    // Removes every declared key that starts with `prefix` (a pane's keys) from both areas; answers how many.
    function forget(prefix) {
      let removed = 0;
      for (const where of ['local', 'session']) {
        try {
          const store = area(where);
          if (!store || typeof prefix !== 'string' || !prefix) continue;
          const keys = [];
          for (let i = 0; i < store.length; i += 1) { const key = store.key(i); if (key && key.startsWith(prefix) && declared(key, where)) keys.push(key); }
          for (const key of keys) { store.removeItem(key); removed += 1; }
        } catch { /* storage blocked: nothing was kept */ }
      }
      return removed;
    }
    // A Storage-like object over the declared keys of one area, for code that takes a storage (settings-tabs.mjs, page-state.js).
    const storage = (where = 'local') => ({ getItem: key => get(key, where), setItem: (key, value) => { set(key, value, where); }, removeItem: key => { remove(key, where); } });

    // The random id of this browser (`ta-device-id`, /^[a-z0-9]{8,32}$/): sent as `X-TA-Device` on every same-origin request (client-auth.js)
    // for the access log ("Devices and sign-ins" in docs/design/page-files-and-settings.md), and used by the "Continue" hint and the drafts
    // (continue-drafts.js). Without storage, one per page load.
    let pageDeviceId = '';
    function deviceId() {
      const kept = get('ta-device-id');
      if (typeof kept === 'string' && /^[a-z0-9]{8,32}$/.test(kept)) return kept;
      if (pageDeviceId) return pageDeviceId;
      let id = '';
      try { id = Array.from(root.crypto.getRandomValues(new Uint8Array(10)), byte => (byte % 36).toString(36)).join(''); } catch { id = ''; }
      while (id.length < 12) id += Math.floor(Math.random() * 36).toString(36);
      pageDeviceId = id;
      set('ta-device-id', id);
      return id;
    }

    return { KEYS, CATEGORIES, declared, get, set, remove, forget, storage, deviceId, build, refused: () => refusedKeys.slice() };
  }

  const api = build(global);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TALocalKeys = api;
}(typeof window !== 'undefined' ? window : globalThis));
