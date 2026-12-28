// Terminal clipboard (both input modes, touch and pointer). One rule for every copy from a terminal: COPY ON SELECT, and one code path, so a
// selection made in the page and a program's OSC 52 copy (`ESC ] 52 ; c ; <base64> BEL`, sent for example by Claude Code, tmux or vim) look
// and feel the same: the same write, the same notice ("Copied N characters"), the same bar and the same failure notice.
// - The page's own selection: the page calls `handle.copy(text)` when the user finished a selection (touch: h5.js after a double / triple tap;
//   mouse: this module on mouseup after a drag, double / triple click or Option / Shift selection). Cmd+C and Ctrl+Shift+C copy the selection too.
// - A program's request that arrives within GESTURE_WINDOW_MS after the user's own pointer, touch or key gesture on THAT terminal (the user just
//   selected or copied something in the program) is written at once, one write per gesture.
// - Either way, when the browser refuses the write (no user activation any more, iOS Safari), the page shows the bar (kind tap), and a tap
//   on its Copy writes inside its own gesture. If that also fails, one error notice says how to copy by hand.
// - A program's request without a recent gesture is never written silently in a browser: the same bar shows a one-line preview with Copy / Cancel.
//   Nothing is written before Copy and later output cannot replace the text. The one exception is the Mac app: there the person is using the app,
//   so a program's copy of the shown, foreground terminal (`foreground()` of `attach`) is written at once, without the gesture window.
// - The Mac app's web view refuses a clipboard write that is not inside a gesture of its own (a program's copy arrives over the WebSocket), so there
//   the write goes to the app (`window.webkit.messageHandlers.tagentClipboard`, "Copy to the clipboard" in docs/design/mac-app.md); no other client has it.
// - After a successful write of a user copy (a page selection or a program's copy) the page shows the bar kind `copied` instead of only the notice:
//   "Copied N characters", the one-line preview and Translate / Dismiss, so the person can translate without a second copy. Only for text with a Latin
//   letter (the translator does no call for other text; that text gets the notice as before).
// Either kind of bar hides by itself after BAR_TTL_MS, like Cancel (nothing is written, no notice); the page draws a countdown line for it
// (`view.ttl`). While the user is on the bar (a mouse over it, the keyboard focus inside it) the page calls `hold(true)` and the timer stops;
// `hold(false)` starts the full BAR_TTL_MS again (`view.round` changes, so the page restarts its line).
// The same text again from the same terminal within DUPLICATE_WINDOW_MS is one copy, whatever the source (Claude Code runs pbcopy, which the
// PTY's shim turns into OSC 52, and also sends its own OSC 52; a page selection and the program's copy of it): one write, one notice, one bar.
// Never answered: clipboard reads (`?`); ignored: replayed history, hidden terminals, invalid base64 or UTF-8, more than MAX_BYTES.
// Translate (the bar's third button, "The copy bar" in docs/design/page-terminal-and-bottom-bar.md): `translate()` hands the FULL text of the request to the
// page's `host.translate(text)` (a promise of { text }, the translation into Chinese) and the bar shows the result in place of the one-line preview. The timer
// is held while the call runs (`busy`), the result arrives with the longer RESULT_TTL_MS, a failure with the message and BAR_TTL_MS. Copy still writes the
// ORIGINAL text; `confirmTranslation()` (the bar's "Copy translation") writes the translation. A result that arrives after the bar was replaced or closed is
// dropped (the request object is the identity). Nothing is sent anywhere but the page's own translation call.
// The page draws the bar (the MUI shell, `state.clipboard`); it registers with `setHost({ show, translate })` and calls `confirm()` / `cancel()` / `hold()` /
// `translate()` / `confirmTranslation()`.
const TerminalClipboard = (() => {
  const GESTURE_WINDOW_MS = 1500;
  const BAR_TTL_MS = 10000; // the bar hides by itself after this long without the user on it
  const RESULT_TTL_MS = 30000; // ... after a translation arrived: the person reads it, so it stays longer
  const MAX_BYTES = 65536;
  const DUPLICATE_WINDOW_MS = 2000;
  const PREVIEW_CHARS = 120;
  const LATIN = /[A-Za-z]/; // the translator makes no call for text without one (services/translator.js `hasLatin`)
  const tell = (message, type) => (typeof notify === 'function' ? notify(message, type) : undefined); // the floating notice of the page
  const now = () => Date.now();
  let host = null; // { show(request | null), translate(text) -> Promise<{ text }> }: the page's bar
  let current = null; // the one request the page shows: { id, kind: 'ask' | 'tap' | 'copied', text, item, expiry, holding, round }
  let ids = 0;

  function decodeOsc52(data) {
    const separator = data.indexOf(';');
    if (separator < 0 || !/^[cps0-7]*$/.test(data.slice(0, separator))) return null;
    const encoded = data.slice(separator + 1);
    // Never answer clipboard read queries, clear the clipboard, or accept unbounded data.
    if (!encoded || encoded === '?' || encoded.length > Math.ceil(MAX_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return null;
    try {
      const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
      if (bytes.length > MAX_BYTES) return null;
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes) || null;
    } catch { return null; }
  }
  const countChars = text => Array.from(text).length;
  const copiedMessage = text => (countChars(text) === 1 ? 'Copied 1 character' : `Copied ${countChars(text)} characters`);
  // The way to copy by hand that is left when the browser refuses every write: the copy view ("More", then "Copy text", in the terminal menu).
  const failedMessage = () => 'Could not copy. Use More, then Copy text, in the terminal menu';
  // One line for the bar: white space folded, cut after PREVIEW_CHARS (the bar cuts it again to its width).
  function previewOf(text) {
    const line = text.replace(/\s+/g, ' ').trim();
    const chars = Array.from(line);
    return chars.length > PREVIEW_CHARS ? `${chars.slice(0, PREVIEW_CHARS).join('')}…` : line;
  }

  // The legacy copy command from a temporary read-only field (plain HTTP has no clipboard API). Needs a user activation in most browsers.
  function legacyCopy(text) {
    if (typeof document.execCommand !== 'function') return false;
    const previous = document.activeElement;
    const field = document.createElement('textarea');
    let ok = false;
    try {
      field.value = text;
      field.readOnly = true;
      field.setAttribute('aria-hidden', 'true');
      field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.append(field);
      field.select();
      ok = Boolean(document.execCommand('copy'));
    } catch { ok = false; } finally {
      field.remove();
      if (previous && previous.focus) previous.focus({ preventScroll: true });
    }
    return ok;
  }
  // The Mac app's script message handler that writes the system pasteboard (apps/macos `tagentClipboard`), or null in a browser and in the other apps.
  function appCopyHandler() {
    try {
      const handlers = window.webkit && window.webkit.messageHandlers;
      const found = handlers && handlers.tagentClipboard;
      return found && typeof found.postMessage === 'function' ? found : null;
    } catch { return null; }
  }
  // Writes the text; resolves true when the browser took it. The clipboard API is called synchronously, so a call from a tap handler is
  // still inside that tap's user activation (iOS Safari needs that). In the Mac app the app writes the pasteboard, whatever the gesture.
  function writeText(text) {
    const app = appCopyHandler();
    if (app) {
      try { app.postMessage(text); return Promise.resolve(true); } catch { /* fall through to the web view's own clipboard */ }
    }
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      let call;
      try { call = navigator.clipboard.writeText(text); } catch (error) { call = Promise.reject(error); }
      return Promise.resolve(call).then(() => true, () => legacyCopy(text));
    }
    return Promise.resolve(legacyCopy(text));
  }

  // ttl: how long the bar stays from now on (its countdown line); holding: the timer is stopped (the user is on the bar, or a translation is running);
  // round: changes each time the full ttl starts again, so the page restarts the line. translating: a translation call is running; translation: null,
  // { state: 'done', text } or { state: 'error', message } (the message is English, the page translates it).
  const isHeld = request => request.holding || request.busy;
  const view = request => (request ? {
    id: request.id, kind: request.kind, text: request.text, preview: previewOf(request.text), chars: countChars(request.text),
    ttl: request.ttl, holding: isHeld(request), round: request.round, translating: request.busy, translation: request.translation,
  } : null);
  function show(request) { if (host && host.show) host.show(view(request)); }
  function clear(request = current) {
    if (!request || current !== request) return;
    clearTimeout(request.expiry);
    current = null;
    show(null);
  }
  function offer(item, text, kind) {
    if (current) clear();
    if (!host) return; // no page to show the bar on: copy nothing
    const request = { id: ++ids, kind, text, item, holding: false, round: 0, ttl: BAR_TTL_MS, busy: false, translation: null };
    arm(request);
    current = request;
    show(request);
  }
  // The bar hides by itself after its ttl (BAR_TTL_MS, RESULT_TTL_MS after a translation), the same as Cancel.
  function arm(request) {
    clearTimeout(request.expiry);
    request.expiry = setTimeout(() => clear(request), request.ttl);
  }
  // The user is on the bar (true: a mouse over it or the keyboard focus inside it) or left it (false). Holding stops the timer; leaving starts
  // the full BAR_TTL_MS again. Without a bar, or without a change, nothing happens.
  function hold(on) {
    const request = current;
    if (!request || request.holding === Boolean(on)) return;
    request.holding = Boolean(on);
    if (isHeld(request)) clearTimeout(request.expiry);
    else { request.round += 1; arm(request); }
    show(request);
  }
  // Copy on the bar (kind 'ask' or 'tap'): called from the tap itself, so the write is inside its user activation. The bar `copied` has no Copy.
  function confirm() {
    const request = current;
    if (!request || request.kind === 'copied') return Promise.resolve(false);
    if (!request.item.attached || !request.item.isActive()) { clear(request); return Promise.resolve(false); }
    return writeText(request.text).then(ok => {
      clear(request);
      tell(ok ? copiedMessage(request.text) : failedMessage(), ok ? 'success' : 'error');
      return ok;
    });
  }
  function cancel() { clear(); }
  // Translate on the bar: one call at a time and one result per request. Resolves true when a translation arrived.
  function translate() {
    const request = current;
    if (!request || request.busy || (request.translation && request.translation.state === 'done') || !host || !host.translate) return Promise.resolve(false);
    if (!request.item.attached || !request.item.isActive()) { clear(request); return Promise.resolve(false); }
    request.busy = true;
    request.translation = null;
    clearTimeout(request.expiry);
    show(request);
    let pending;
    try { pending = Promise.resolve(host.translate(request.text)); } catch (error) { pending = Promise.reject(error); }
    return pending.then(result => {
      const text = result && typeof result.text === 'string' ? result.text : '';
      if (!text.trim()) throw new Error('Translation result is empty');
      return { state: 'done', text };
    }).catch(error => ({ state: 'error', message: (error && error.message) || 'Could not translate' })).then(translation => {
      if (current !== request) return false; // the bar was replaced or closed meanwhile: the late result is dropped
      request.busy = false;
      request.translation = translation;
      request.ttl = translation.state === 'done' ? RESULT_TTL_MS : BAR_TTL_MS;
      request.round += 1;
      if (!isHeld(request)) arm(request);
      show(request);
      return translation.state === 'done';
    });
  }
  // "Copy translation": called from the tap itself, like confirm(); writes the translation (the original is not written).
  function confirmTranslation() {
    const request = current;
    if (!request || !request.translation || request.translation.state !== 'done') return Promise.resolve(false);
    if (!request.item.attached || !request.item.isActive()) { clear(request); return Promise.resolve(false); }
    const text = request.translation.text;
    return writeText(text).then(ok => {
      clear(request);
      tell(ok ? copiedMessage(text) : failedMessage(), ok ? 'success' : 'error');
      return ok;
    });
  }

  // A copy that was written: the bar `copied` (Translate / Dismiss) for text with a Latin letter, else the notice. A request waiting for approval stays.
  function announce(item, text) {
    if (LATIN.test(text) && host && host.translate && (!current || current.kind !== 'ask')) offer(item, text, 'copied');
    else tell(copiedMessage(text), 'success');
  }
  // The one write of a user-initiated copy (a page selection, Cmd+C, or a program's copy right after a gesture): the bar or notice when the browser
  // takes it, else the bar `tap`, so the next tap writes it.
  function write(item, text) {
    if (current) clear();
    return writeText(text).then(ok => {
      if (!item.attached) return false;
      if (ok) announce(item, text);
      else if (!current || current.kind !== 'ask') offer(item, text, 'tap');
      return ok;
    });
  }
  // The same text from the same terminal within DUPLICATE_WINDOW_MS is the copy just made; it is remembered here for both sources.
  function duplicate(item, text) {
    if (text === item.lastText && now() - item.lastAt <= DUPLICATE_WINDOW_MS) return true;
    item.lastText = text;
    item.lastAt = now();
    return false;
  }

  // isActive: whether this terminal is the one the user sees (only that one may copy or ask). The page passes its own test.
  // foreground: whether the person is using this terminal now (shown, page visible and used recently); the Mac app writes a program's copy of such
  // a terminal at once. Without it no program copy is written without a gesture.
  function attach(term, el, { isActive, foreground } = {}) {
    const item = {
      term, el, attached: true, foreground: foreground || (() => false), replaying: false, gestureAt: -Infinity, lastText: null, lastAt: -Infinity, mouseDown: false, selectionCopied: '',
      isActive: isActive || (() => el.isConnected && !el.hidden && el.style.display !== 'none' && !(el.closest && el.closest('[hidden]'))),
    };
    term.options.macOptionClickForcesSelection = true;
    // A page selection the user finished (or copies again with Cmd+C). Uses up the gesture: a program cannot copy on the same one.
    const copy = (text, { again = false } = {}) => {
      if (!text || !item.attached || !item.isActive()) return Promise.resolve(false);
      item.gestureAt = -Infinity;
      item.selectionCopied = text;
      if (duplicate(item, text)) {
        // Cmd+C on the text whose write the browser refused: this key press is the gesture the bar waits for.
        if (again && current && current.item === item && current.kind === 'tap' && current.text === text) return confirm();
        return Promise.resolve(true);
      }
      return write(item, text);
    };
    term.attachCustomKeyEventHandler(event => {
      const shortcut = (event.metaKey && !event.ctrlKey && !event.altKey) || (event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey);
      if (!shortcut || (event.key || '').toLowerCase() !== 'c' || !item.isActive() || !term.hasSelection()) return true;
      if (event.type === 'keydown') { if (event.preventDefault) event.preventDefault(); void copy(term.getSelection(), { again: true }); }
      return false;
    });
    const onCopy = event => {
      // Don't intercept selection in dialogs, editors or other DOM text.
      if (!item.isActive() || !el.contains(event.target) || !term.hasSelection() || !event.clipboardData) return;
      const text = term.getSelection();
      event.clipboardData.setData('text/plain', text);
      event.preventDefault(); event.stopImmediatePropagation();
      item.selectionCopied = text;
      if (current && current.item === item && current.text === text) clear();
      if (!duplicate(item, text)) announce(item, text);
    };
    el.addEventListener('copy', onCopy, true);
    // The user's own gestures on this terminal: a lifted finger, mouse button or pen, and a key press in its xterm textarea. Only real (trusted)
    // events count; page scripts and programs cannot make them. The page also calls `gesture()` for its key bar and on-screen keyboard.
    const onGesture = event => { if (event.isTrusted) item.gestureAt = now(); };
    const GESTURES = ['pointerup', 'mouseup', 'touchend', 'keydown'];
    for (const type of GESTURES) el.addEventListener(type, onGesture, true);
    // Copy on select with a mouse: a press on this terminal, then the button goes up (anywhere: a drag may end outside). The window listener
    // runs after xterm's own document listener, so the selection is final; it is still inside the mouseup's user activation. A plain click
    // (no selection) and a selection that did not change copy nothing. Touch and pen are handled by the page (double / triple tap).
    const onMouseDown = event => { item.mouseDown = event.isTrusted && event.pointerType === 'mouse' && event.button === 0; };
    const onMouseUp = event => {
      if (!item.mouseDown || event.button !== 0) return;
      item.mouseDown = false;
      const text = term.hasSelection() ? term.getSelection() : '';
      if (!text) { item.selectionCopied = ''; return; }
      if (text === item.selectionCopied) return;
      void copy(text);
    };
    el.addEventListener('pointerdown', onMouseDown, true);
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('mouseup', onMouseUp);
    const osc = term.parser.registerOscHandler(52, data => {
      const text = decodeOsc52(data);
      if (!text || item.replaying || !item.isActive()) return true;
      if (current && current.kind === 'ask' && text !== current.text) return true; // the text shown for approval cannot be replaced by later output
      if (duplicate(item, text)) return true; // the same copy twice (pbcopy shim + the program's own OSC 52, or the page's selection of it)
      // Right after the person's own gesture, or in the Mac app while the person uses this terminal: write at once. Elsewhere it asks first.
      if (now() - item.gestureAt <= GESTURE_WINDOW_MS || (appCopyHandler() && item.foreground())) {
        item.gestureAt = -Infinity; // one write per gesture
        void write(item, text);
      } else offer(item, text, 'ask');
      return true;
    });
    return {
      copy: text => copy(text),
      // Replayed history (the saved screen after a reconnect) never copies or asks.
      writeHistory(data, callback) {
        item.replaying = true;
        term.write(data, () => { item.replaying = false; if (callback) callback(); });
      },
      gesture() { item.gestureAt = now(); },
      // The terminal is hidden (another one is shown): its waiting request goes away.
      dismiss() { if (current && current.item === item) clear(); },
      dispose() {
        item.attached = false;
        osc.dispose();
        el.removeEventListener('copy', onCopy, true);
        el.removeEventListener('pointerdown', onMouseDown, true);
        if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('mouseup', onMouseUp);
        for (const type of GESTURES) el.removeEventListener(type, onGesture, true);
        if (current && current.item === item) clear();
      },
    };
  }
  // Copies of a program that is not in a terminal of the page (a chat session's commands): no gesture of the person belongs to them, so the bar asks
  // first, except in the Mac app while the person uses the session. `isActive`: whether the session is still the one shown.
  function source({ isActive, foreground = () => false }) {
    const item = { attached: true, isActive, foreground, lastText: null, lastAt: -Infinity };
    return {
      copy(text) {
        if (typeof text !== 'string' || !text || countChars(text) > MAX_BYTES || !item.attached || !item.isActive()) return;
        if (current && current.kind === 'ask' && text !== current.text) return;
        if (duplicate(item, text)) return;
        if (appCopyHandler() && item.foreground()) void write(item, text);
        else offer(item, text, 'ask');
      },
      dispose() { item.attached = false; if (current && current.item === item) clear(); },
    };
  }
  function setHost(next) { host = next || null; }

  // ── Paste: reading the clipboard for the page's Paste action ──
  // WebKit (Safari and every iOS browser) lets a page read the clipboard only inside a user gesture, and each read shows the system "Paste" callout
  // (https://webkit.org/blog/10855/async-clipboard-api/); a tap elsewhere dismisses it and the read is rejected. The page used to read twice per tap
  // (`read()` for an image, then `readText()`), so the second read had no gesture left and was always refused. `readClipboard` makes exactly ONE read
  // and starts it synchronously, before its first await, so the caller must call it directly in the tap's handler. `read()` is preferred (the first
  // image, else text/plain of the same items); `readText()` is used only when `read()` does not exist, never after `read()` was refused.
  // Resolves to { kind: 'image', blob, type } | { kind: 'text', text } | { kind: 'empty' } | { kind: 'denied', error } | { kind: 'unsupported' }.
  const PASTE_IMAGE = /^image\/(png|jpeg|gif|webp)$/;
  const blobText = blob => (typeof blob.text === 'function' ? blob.text() : new Response(blob).text());
  async function pickClipboard(items) {
    const list = [...(items || [])];
    for (const item of list) {
      const type = (item.types || []).find(name => PASTE_IMAGE.test(name));
      if (type) return { kind: 'image', blob: await item.getType(type), type };
    }
    for (const item of list) {
      if (!(item.types || []).includes('text/plain')) continue;
      const text = await blobText(await item.getType('text/plain'));
      if (text) return { kind: 'text', text };
    }
    return { kind: 'empty' };
  }
  function readClipboard(clipboard) {
    let pending;
    try {
      if (clipboard && typeof clipboard.read === 'function') pending = Promise.resolve(clipboard.read()).then(pickClipboard);
      else if (clipboard && typeof clipboard.readText === 'function') pending = Promise.resolve(clipboard.readText()).then(text => (text ? { kind: 'text', text } : { kind: 'empty' }));
      else return Promise.resolve({ kind: 'unsupported' });
    } catch (error) { return Promise.resolve({ kind: 'denied', error }); } // a read that throws at once (no gesture, policy)
    return pending.catch(error => ({ kind: 'denied', error }));
  }
  return { attach, source, setHost, confirm, cancel, hold, translate, confirmTranslation, readClipboard, pickClipboard, decodeOsc52, writeText, previewOf, GESTURE_WINDOW_MS, BAR_TTL_MS, RESULT_TTL_MS, DUPLICATE_WINDOW_MS, MAX_BYTES };
})();
