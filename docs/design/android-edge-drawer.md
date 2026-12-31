# Android app: the left edge opens the task list

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The Android app's left edge opens the task list instead of going Back: the per-device switch, when it is active, the exclusion strip, the Back gesture with its edge and the touch guard and their order, the page's entry, why the right edge asks the page first, what a real phone must prove.

> Code: `apps/android/.../core/EdgeDrawer.kt` (the pure rules, `EdgeDrawerTest.kt`), `MainActivity.kt` (the Back callback, the touch guard, `syncEdge`), `WebPage.kt` (the exclusion rects, `setEdgeStrip`), `SettingsActivity.kt` (the switch), `scripts/h5-shell/DrawerGestures.jsx` (`window.h5EdgeDrawer`), `drag-model.mjs` (`inEdge`, `appOffset`), `back.mjs` (`pop`), `entry.jsx` (`window.h5PageBack`). Tests: `test/android-app.test.js`, `test/phone-follow.test.js`, `scripts/test-h5-phone-layout-browser.cjs` (`appEdgeChecks`).

The owner's request (2026-12-24): on the Android phone, block the Back gesture of the left screen edge, and let a pull from that edge bring out the task list. The right edge stays the system's Back. Only the app's main page: the native screens (Music, App settings, the lock, the call screen), the Connect, Not reachable and lock views and the sign-in keep Back on both edges.

## The switch

"Left edge opens the task list" on the first level of App settings, above "Service settings"; off by default (the owner's decision, 2026-12-31: "Do not pull the task list out from the far left edge. The far left stays the system's Back"). The task list comes out by the page's own swipe to the right on the session's content, in the app as in every phone browser ("The swipe on the page's content" in [page-navigation.md](page-navigation.md)); the switch is for a person who wants the edge too, and with it on the feature works as below, beside that swipe. A phone that never changed the switch follows the new default. Per device on purpose (`EngineStore.edgeDrawer`): whether a swipe from the edge means Back depends on the phone's navigation mode and its maker. Off is the behaviour before the feature.

The feature is **active** only while the switch is on, the engine's page is what is shown (not locked, not signing in) and the page's shell has said `edge:ready` (posted by `DrawerGestures.jsx` on `tagentApp`; forgotten at each page load). Not active: no exclusion, Back as always.

The page posts `edge:ready` once per load to every version of the Android app, without a word in the user agent to ask for (`settings` and `openApp:<id>` have one because the page needs another way when the app does not know them): every released version ignores a `tagentApp` text it does not know (`UrlPolicy.pageMessage` gives null, `WebPage` returns), and the iPhone app, the Mac app and a browser get nothing, since the page looks only for the Android listener on `window`.

## Three ways, one result

1. **The exclusion** (Android 10 and later). `EdgeDrawer.strip` asks for a 64 dp wide strip at the left edge, at most 200 dp high (the system's limit for one edge) around 62 % of the page's height. A mouse handle at the left edge comes first: the strip gets the rest of the 200 dp and lies beside the handle. Inside it the page gets the touch, and its own edge swipe follows the finger 1:1; in the app the strip of that swipe starts at 0 px instead of 24 (`window.tagentEdge.on`).
2. **The Back gesture with its edge** (Android 14 and later; `android:enableOnBackInvokedCallback="true"` on `MainActivity` only). Outside the excluded part the system takes the touch and says which edge it began at. A left one drives the drawer: `window.h5EdgeDrawer('start' | 'move' | 'commit' | 'cancel', x, y, progress)`. `x` is the finger's distance from the page's left edge, so the drawer follows the finger; the system's progress (0 to 1, not 1:1) is used only when there is no `x`. Commit opens with the drawer's own ease, cancel closes. A right one is Back.
3. **The touch guard** (older systems, makers' own gestures that send a plain Back). A touch that began in the system's left edge zone (`systemGestures().left`, else 24 dp) arms a second `BackGuard`: a Back while it is down, 400 ms after the lift or 3 s after the system took it, opens the drawer (`'open'`).

**Order:** an edge said by the system is believed; only a Back without one asks the guard. So one swipe never opens twice or also goes Back. Android 15 starts a gesture for a Back key and the navigation bar's button too, naming the left edge with no point (`touchX` and `touchY` 0): that is no edge (`EdgeDrawer.edgeOf`).

The page decides whether the drawer may open, with the rules of its own edge swipe ("Edge swipe and drag" in [page-navigation.md](page-navigation.md)): over every destination's page (Settings, T-Attention and the apps too, since 2026-12-24), not under a dialog, menu or sheet, not over a page inside a page, not on the wide layout, not while it is open, and not while the on-screen keyboard is up (the app says so in `tagentEdge.keyboard`). Then the swipe does nothing; it still is not a Back. Outside the excluded part the system hides an open keyboard itself. A drawer the page had begun to pull before the system took the touch is taken over by the gesture.

## The right edge

A drawer opened by the app has no touch of the person on the page behind its history entry, and the web view's Back (`canGoBack`, `goBack`) skips such an entry: it would leave the app with the drawer open. So while the feature is active every Back first asks the page to close its top layer itself (`window.h5PageBack`, `back.pop()`: `history.back()`, which skips nothing); only with no layer open does the app do what it did before.

## What a real phone must prove

Seen on the emulator (API 35, gesture and 3-button navigation) only. On a maker's own gestures (Xiaomi): whether the app sees the touch begin, whether the exclusion is honoured, whether the Back carries an edge. Swipe from the left at the middle and near the top: the drawer following the finger inside the lower middle means the exclusion works; an arrow with the drawer following means the edge is told; the drawer opening only at the lift means only the guard works; going back means the system hides both the edge and the touch.
