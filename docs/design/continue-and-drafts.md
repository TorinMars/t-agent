# Continue and drafts

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The page: the "Continue <session>" hint on entry and the draft box text that follows its session across devices (both in the shared page state): where a session was looked at, the hint's rules, the draft keys, writing, arrival, captions.

Picking up on one device where the person left off on another (the rule "One experience on every device and engine" in `AGENTS.md`): a "Continue <session>" hint on entry, and the text of the draft box that follows its session. Both ride on the shared page state ([shared-page-state.md](shared-page-state.md)), which the server pushes to every open page in about a second, so nothing in the server's stream, the sync or the routes changes for them. Mockup: `ContinueHint` (the program of 2026-11-20).

Code: `public/js/continue-drafts.js` (`window.TAContinue`: the pure rules and the page's draft controller; a classic script of `h5.html`, combined with the others, not in the first-screen bundle), h5.js "The Continue hint" and "Drafts that follow their session", `Notice.jsx` (`ActionNotice` with `lead`, `detail`, `close`, `ms`), `Terminal.jsx` (`DraftNote`), `services/page-state-merge.js` and `public/js/page-state.js` (the `client` and `device` of a recent entry), `recent-sessions.mjs` (`cleanEntry`, `noteRecent`).

## Where a session was looked at

- A recent entry ("Recent sessions" in [session-switcher.md](session-switcher.md)) carries `client`, the kind of client that noted it, and `device`, a random id of that browser. Both are optional and left out when unknown, so an entry from an older page keeps the same JSON (and digest) as before; the merge rules check them (`client` one of `phone`, `computer`, `mac`, `home`; `device` 8 to 32 lower-case letters and digits).
- The client kind (`clientKind`): the Mac app (its `tagentOpen` message handler) is `mac`, the iPhone app (the same handler on iOS; [ios-app.md](ios-app.md)) `iphone`, the Android app (its `tagentOpen` web message listener on Android; [android-app.md](android-app.md)) `android`, a Home Screen app (standalone display mode) `home`, an iPhone, iPad or Android browser `phone`, anything else `computer` (from `OpenLink.environment`, open-links.md). Shown as "phone", "computer", "Mac app", "iPhone app", "Android app", "Home Screen app".
- The device id is `ta-device-id` in localStorage (a `browser` key of `public/js/local-keys.js`, made by `TALocalKeys.deviceId()`): without storage it is new on every page load. The same id names this browser in the access log ("Devices and sign-ins" in [page-files-and-settings.md](page-files-and-settings.md)): `client-auth.js` sends it as `X-TA-Device` on every same-origin request.
- `noteShown` stamps this device on the entry when the page has just come to the session (`recentShownKey` changed), also when the session was already first because another device noted it (`noteRecent` notes it again when the `device` differs). Drawing the same session again never restamps it, so two devices that show one session never take turns noting it.

## The continue hint

- When: once after the page opened, and again when it comes back after 5 minutes or more hidden; only after the task list is known and the shared state was read or pushed since then (`TAPageState.answered()`, then the next answer), and after the page opened its own session (or 4 s without one).
- Which session: the session last looked at anywhere before this page came, that is the first of the shared Recent list, where an entry this page noted since it opened counts as it was before that (`notedHere`, the entry from before the note).
- Since the start rule of 2026-12-01 ("Which session opens at start" in [shared-page-state.md](shared-page-state.md)) a page without a link opens that session itself, so on entry the hint is offered only where the start does not choose: a page that opened on a link (`?openTerminal=`) or after the 6 s of the start window; and when the page comes back after 5 minutes hidden. `scripts/test-h5-continue-drafts-browser.cjs` starts its phones on a link for that reason.
- Not offered when that session is the one this device shows (it opened it anyway), is gone (not in the page's pruned Recent list), was last looked at more than 12 hours ago, on this same device (its `device`), or by a page that did not say where (no `client`).
- Look: an event notice of `ui.notifyEvent` ("In-app notices" in [toast.md](toast.md)): a banner on a phone, a card on a computer, with the session icon tile, the title "Continue · <session name>" (the task's title when the session has no name), the text "Last viewed on your <client> · <relative time>" and the action "Open" (on a phone it is in the opened banner's action list). It goes after 10 s (`HINT_MS`); a tap or click, or Open, switches to the session the way the switcher does (`ui.actions.openRow`); nothing switches by itself. A swipe up (phone) or the close button (computer) closes it without switching. Clicking away does not close it.

## Drafts

- **Store**: one key per session in the shared page state, `ta-draft:<16 hex>` (two FNV-1a hashes of `<instance>|<task>|<terminal>`: a key name allows no `|` or capitals), the value `{ instance, task, terminal, text, at, client, device }` and, when the text has pasted-text markers, `pastes: { "<n>": "<block>" }` ("Pasted text in the text box" in [page-terminal-and-bottom-bar.md](page-terminal-and-bottom-bar.md); a draft without it reads as before, and a page that does not know it shows and sends the marker as text, and drops the field if it writes the draft); `null` when it was sent or emptied (a cleared key travels like any other and goes after 30 days). The shared state's merge keeps the later version of a key, so the newer edit wins. A draft is read only for its own session, when it has text, at most 4,000 characters (text and blocks together) and at most 7 days old.
- **The box follows the shown session**: when the shown terminal changes (`renderSessionName`, only once the task's terminal list has it), the text typed for the session left is written and the box shows the new session's draft (or nothing). A session of an engine without an instance id keeps its draft in this page only.
- **Writing**: the first change is written at once, then at most every 2 s while typing (each write is one `PUT` 800 ms later and one push to every page), and at once with a send on blur and when the page hides or closes (keepalive). A draft longer than 4,000 characters (text and blocks together) stays in this box only (no note; the shared draft keeps its last shorter version). After a send (`submitBox`) the rest of the box, usually nothing, is written, so a sent draft is cleared everywhere; a send that ends after a switch clears the session it started in. The top page clears drafts older than 7 days and the oldest beyond 20 when it writes one (the shared state holds at most 128 keys).
- **A draft from another device** (pushed, `arrival`):
  - into an empty box that does not have the focus, or a box that still holds a draft taken from another device unchanged: it is put in the box, with the caption "Draft from your <client> · <relative time>" above it. The caption goes when the person edits or sends.
  - this box has its own different text: the box is left alone and the caption is the text button "Use the draft from your <client>", which puts that draft in the box.
  - the box has the focus: nothing changes; it is decided again when the box loses the focus.
  - this browser's own write coming back changes nothing.
- **Sent or emptied elsewhere**: a box that holds exactly the draft that was cleared, and does not have the focus, is emptied; text the box kept while another draft won stays.
- **Caption** (`DraftNote`, `#h5-draft-note`, `state.draftNote` `{ kind: 'took' | 'offer', text }`): caption type in `text.secondary`, the offer as a small primary text button `#h5-draft-use` (44px in touch input mode). On a touch screen it is the first line of the draft box and is shown and hidden with it (the box is hidden until it has the focus, as before); on a computer it sits just above the box, over the terminal's last line, on the paper colour, like the box growing upward. The translate-and-send rules, the focus rules and the phone layout are unchanged.

## Drafts of the coach

The unsent reply of the English coach (`#h5-learn-coach-input`) follows the same rules and uses the
same shared page state keys (`ta-draft:<hash>`; nothing new is declared in `public/js/local-keys.js` or `lib/server-state-keys.js`). The hook
`useSharedDraft` in `scripts/h5-shell/shared-draft.mjs` wraps the page's own `TAContinue.createDrafts` for a React box; it does
nothing without `TAContinue` and `TAPageState` (a harness).
- The place is an engine-neutral `{ instance, task, terminal }`: the coach is `{ instance: 'learn-coach', task: 'coach', terminal: 'coach' }` (one coach for the person, the same on every
  engine).
- Restored when the box mounts (a screen that replaced the coach, Learn closed, a reload, another device), written at once and then at most
  every 2 s while typing, written on blur and when the page hides, and cleared on a send (the box emptied); cleaned up with the other drafts (7 days, 20 live drafts).
- A draft from another device is put in an empty box that is not being typed in. A box that has its own text keeps it; unlike the terminal's draft box, no caption
  ("Draft from your phone") and no "Use the draft" offer is drawn in this box (no new element without a mockup).
- Tests: `scripts/test-h5-learn-coach-browser.cjs` (closed and reopened, reload, sent).

## Known limits

- The hint and the captions say "phone" for an iPad in a browser (its user agent is that of a Mac with touch points, as open-link.js reads it).
- Two columns of one browser showing one session do not fill each other's boxes (one device id).
- During a version skew an older engine drops `client` and `device` when it stamps an entry, and its pages neither write drafts nor show the hint; the digest of its state differs for entries that carry them, so the periodic round exchanges the state more often until it is updated.
- A draft longer than 4,000 characters does not follow its session.

Tests: `test/continue-drafts.test.js` (the key, the client kind, reading a draft, `arrival` for every case, the hint rules, stale drafts, the controller over a fake shared state with a fake clock: writing at once then every 2 s, blur, the cap, the swap with the session, follow, offer, focus, clear, send, an engine without an instance id; `client` / `device` through the merge rules, the page mapping and `noteRecent`), `scripts/test-h5-continue-drafts-browser.cjs` (a computer of T01 and an iPhone of K01 over one pushed state: the hint, Open, close, the 10 s timeout, no hint for the session the phone opens itself; a draft from the computer in the phone's box within 3 s with its caption, a send clears both, the reverse direction, own text offered the other draft, a focused box unchanged, an emptied draft cleared everywhere; screenshots with `SHOTS_DIR`).
