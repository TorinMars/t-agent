# T-Browser for Android

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** T-Browser for Android, the browser in the Android app: features, engine, agent control and pairing (not built), phase 0 results, phase 1 as built, bars that hide.

**Status (2026-12-30): approved as recommended. Phase 0 is done and confirms WebView; phase 1 (the browser) is built and is part of the T-Agent Android app (`apps/android/browser/`, "The phone browser joins the app" in [app-merge.md](app-merge.md)).** It does not talk to T-Agent yet. The design was written in `TorinMars/t-browser` for a separate app; where it says "this repository", `android/`, `shared/` or `browser-app-*.md` other than this file, `browser-app-diagnostics.md` and `browser-app-remote.md`, it means that repository until the desktop app moves in (phase 3). Sections that the merge replaced are marked. Facts about the engines were checked in the sources under "Sources" on that date; anything marked *estimate* was not checked. Where "Phase 0 results" differs from a section above it, the results are right.

## Summary

- A native Android app (Kotlin, Android Views, Material Components with a Material Design 2 theme, dark) that is the person's browser on the phone, and that the agent sessions of T-Agent can drive with the same `tcli browser` commands as the desktop app.
- Engine: **Android System WebView**, behind a small engine interface, with a short test phase that can still change the choice.
- It lives in **this repository**, in `android/`.
- The one large difference from the desktop: the app is not on the engine's computer. It reaches T-Agent **over the network**, so the engine needs a new, narrow, authenticated route. That route is the main security work.

## The difference from the desktop app

| | Desktop app | Phone app |
| --- | --- | --- |
| Where T-Agent is | On the same computer (loopback) | Somewhere else (private network or HTTPS) |
| Pairing | A file on disk, or a typed code, this machine only | A QR code or typed code from a signed-in T-Agent page |
| Which engine | The computer's own | The main engine only (as the T-Agent Android app). Other linked engines reach the phone through the existing "another computer's browser" path ([browser-app-remote.md](browser-app-remote.md)) |
| When a session can use it | While the app runs | While the app is open and the screen is on (first version) |

## What carries over

| Feature | On the phone | How |
| --- | --- | --- |
| Tabs, address bar, search, find in page, zoom, desktop site | Yes | One WebView per tab. One window: no tab drag, no multiple windows. Old tabs are unloaded when memory is low and reload when shown |
| Bookmarks and folders | Yes | The same records and merge rule, see "Bookmarks and sync" |
| History | Yes, on the phone only | Not synced, as on the desktop |
| Downloads | Yes | The app downloads into the public Downloads folder through MediaStore. Agent downloads ask first |
| Private tabs | Yes, only where WebView supports profiles | A separate WebView profile, emptied when the last private tab closes and deleted at the next start (WebView cannot delete a profile the process has used). Without profile support the menu item is hidden |
| Agent control, approvals, Stop, Take over | Yes | See "Agent control" |
| Site permissions | Yes | Android's runtime permission first, then the site's own answer. Never granted while a session holds the tab |
| Passwords | Android Autofill | The person's password manager (Bitwarden or another) fills through Android. The app stores no passwords |
| Passkeys | Conditional | See "Passkeys and sign-in" |
| Default browser | Yes | `http` / `https` intent filters and the browser role (Android 10 and later) |
| Chrome extensions | **No** | WebView has no extension support. This is the largest loss |
| Menu bar, keyboard shortcuts, DevTools | No | Phone menu instead |
| Import from Chrome | No | Bookmarks arrive through sync from a computer that imported them |
| Web push notifications | No | Not offered by WebView |
| Built-in PDF viewer | No in the first version | A PDF downloads and opens in another app |
| Diagnostics and debug log | Later | Same "never recorded" list and scrubbing as the desktop |

## Engine choice

| | Android System WebView | GeckoView | Our own Chromium build |
| --- | --- | --- | --- |
| Extensions | None | Yes: Firefox WebExtensions. Installed add-ons must be signed by Mozilla; add-ons built into the app need no signature | Not in normal Chrome for Android. Chromium has extension support only in its experimental desktop-Android builds |
| Agent automation | Good. The app can turn on the DevTools protocol of its own WebViews and connect to it from the same app, so the desktop app's page scripts and method shapes largely carry over (*to be tested*). Native touch events give real input | No DevTools protocol in the embedding API. Automation is a built-in extension plus native touch events: a second implementation of snapshot, query, capture and recording | Full DevTools protocol, full control |
| Same behaviour as the desktop app | Same engine family (Chromium) | A different engine: site entries and workflows recorded on the desktop may behave differently | Same |
| Size added to the app | Small, a few MB (*estimate*) | Large: the arm64 library alone is a 94 MB download on Mozilla's Maven repository (version 162) | Largest, over 100 MB (*estimate*) |
| Security updates of the engine | By Android, without a release of ours. The version differs from phone to phone, and phones without Google services may have an old one | Ours: we must ship a release for each engine update; recent major versions came about every two weeks | Ours, and each one is a long build |
| Build cost | None | A Gradle dependency | Needs x86-64 Linux and at least 100 GB of disk; the Mac that builds the other apps cannot do it |
| Google sign-in | Google refuses OAuth sign-in from embedded WebViews | Not an embedded WebView (*to be tested*) | Not affected (*to be tested*) |
| Licence | Part of Android | MPL 2.0 | BSD and others |

**Recommendation: Android System WebView.** The purpose of the app is one browser that T-Agent can drive with the same commands and the same rules as on the computer. WebView gives that with the least new code, the smallest app and no engine to keep patched. Our own Chromium build is not maintainable for one person: ruled out. GeckoView is the fallback when extensions on the phone matter more than parity, or when phase 0 fails. To keep the fallback real, the browser core talks to tabs through one `Engine` interface (load, navigate, run a page script, input, screenshot, permissions, downloads).

Costs of this recommendation, stated plainly:

- **No extensions.** No content blocker or password manager as an extension. Autofill covers passwords; simple blocking of requests could be added later in the app.
- **Google sign-in may not work** on sites that use "Sign in with Google", and on Google itself. Google blocks OAuth in embedded WebViews. Changing the user agent to look like Chrome is working around their policy and can stop at any time; the design does not rely on it. Phase 0 measures what really happens. If Google sign-in is essential, that is a reason to choose GeckoView.
- **Features depend on the phone's WebView version.** Each one is checked with `WebViewFeature.isFeatureSupported`; a missing one is shown on the page as not available. A WebView that is too old turns agent control off with that reason.
- WebView is a weaker browser sandbox than Chrome: do not expect Chrome's per-site process isolation.

## Where the code lives

**Replaced by the merge** (the owner's decision, 2026-12-29): the code is in `apps/android/browser/` of t-agent and is a module of the T-Agent app, one application id, its own process and WebView data folder ("Processes" in [app-merge.md](app-merge.md)). The text of this section is the earlier design: **in this repository, in `android/`.** The app shares the bookmark rules, the gate, risk, redaction and site modules (`shared/`), the page scripts and the release tooling; a change to them should reach both apps in one commit. A second repository would add a third copy of the t-agent files. Costs: the repository gains a Gradle build and an Android CI job, and the version number is shared (`version` of `package.json` is also the Android `versionName`; a release may change only one of the two apps).

It is **not** part of the T-Agent Android app. That app is a shell around the T-Agent page with a VPN, accessibility services and other powerful permissions; a browser that loads any site should not share a process or data folder with them. Same style and pairing habits, separate application id.

### Shared logic in JavaScript, not rewritten

`shared/gate.js`, `risk*.js`, `redact.js`, `site.js`, `steps.js` and the bookmark merge and digest rules are reviewed JavaScript. A Kotlin rewrite would be a second thing to audit and would drift. The plan: bundle them at build time and run them in an invisible WebView that loads only app assets, with network loads blocked (phase 0 ruled out `androidx.javascriptengine`); Kotlin does the sockets, storage, views and engine calls. That WebView appears as a DevTools target like a tab and must never be offered to a session.

## Bookmarks and sync

**Built** (2026-12-30), differently from the first plan (the bucket protocol with the shared JavaScript, and pairing by QR code): the records, ids, positions, tombstones (180 days) and the bound of 200,000 are those of `browser-app-data.md`, in SQLite on the phone, and the sync sends whole records, so the phone computes no digest and needs no byte-equal JSON. The protocol, the token and the rules are in "Bookmark sync of the phone browser" in [browser-app-data.md](browser-app-data.md).

- The switch **Sync bookmarks with T-Agent** in the browser's settings is on by default, with one line saying when it last synced or why it did not (not signed in, engine unreachable, engine too old, removed in T-Agent). Lists and the star refresh when a sync brings changes.
- History, open tabs, cookies and downloads are **not** synced. "Send this page to my computer" is a possible later feature, not part of this design.

## Agent control

The phone is a third kind of paired browser (`kind: 'mobile'`) on the same bridge. `tcli browser`, the site library, recordings and workflows stay as they are; a session picks the phone with `--browser <id>`.

**The phone is never the automatic choice.** "The newest one that connected" leaves mobile browsers out; a session reaches the phone only by name, or when the person chose the phone as the default.

| Group | First agent version | Later |
| --- | --- | --- |
| Tabs: list, open, close, navigate, activate, reveal | Yes | |
| Read: snapshot, query, eval, wait, screenshot, console | Yes | |
| Input: click, type, press, hover, scroll, select, fill, check | Yes | |
| Dialogs, downloads | Yes | |
| `net.*`, `record.*`, `page.fetch`, drag, upload, paste | `NOT_SUPPORTED_BY_APP` | Phase 4, each after its own test |

Rules, the same as the desktop unless said:

- A session uses only tabs it opened, or tabs the person handed to it. Other tabs are listed as `unmanaged` without their address or title; private tabs are not listed at all.
- Risky actions wait for the person: a bottom sheet with **Deny** and **Allow once**, and **Always allow on this site** where the gate allows it. Buttons are inactive for the first half second, and the sheet ignores touches while another app draws over it (`filterTouchesWhenObscured`).
- While a session holds a tab, a bar says which session works and offers **Stop** and **Take over**, and a transparent layer keeps the person's touches from the page until Take over. Stop is also in the ongoing notification.
- The app never brings itself to the front and never changes the person's current tab. A question for a background tab shows a notification; the tab opens on the person's tap.
- A question can also be answered on a T-Agent page, as today. The first answer wins.
- Screen off, app closed or app in the background: commands answer `BROWSER_UNAVAILABLE` with the reason "the phone app is not in front". A later version may keep working for one session with a foreground service (type `specialUse`) and a visible notification with Stop.

A tab a session holds stays attached to the window and visible **under** the tab the person sees: only then can it be captured (see "Phase 0 results").

### The DevTools socket

Turning WebView debugging on opens a local socket. Chromium accepts connections to it only from the app's own user, `shell` and `root`; other apps are refused. WebView also turns debugging on by itself, and ignores the app's "off", when the app is debuggable or the phone runs a `userdebug` or `eng` system: only a release build is ever given to a phone, and on such a system the settings screen must say that the socket is always open. But anyone with **adb access to the phone** (a computer the person authorised, or a remote adb forward to T-Agent) can then read pages and cookies of the browser without passing the permission gate.

- Debugging is on only while "Let agent sessions use this browser" is on, and is off by default.
- While adb (USB or wireless debugging) is enabled on the phone, the settings screen says so in a warning.
- If this risk is not acceptable, the alternative is page scripts plus native input only, with fewer commands (no console history, no DevTools screenshot, no network capture).

## Pairing and the connection

This is for agent control, which is not built. Bookmark sync needs no pairing: the app's login gets it a token of its own (above).


1. On the phone: **Pair with T-Agent**, then scan the QR code or type the address and code shown in T-Agent Settings (main engine, signed in).
2. The code works once and for 5 minutes; only its hash is kept. The phone receives a token of its own (random, only the SHA-256 kept on the engine), stored encrypted with a key in the Android Keystore.
3. The phone opens a WebSocket to the engine with the token in a header. Requests with a web `Origin` are refused.

- **HTTPS with a valid certificate**, or plain HTTP only to an address inside the person's private network. The app refuses plain HTTP to any other address and shows why. There is no "ignore certificate error" for the engine.
- The token allows exactly the browser bridge and bookmark sync. It is not a login: it cannot read tasks, files or terminals.
- Removing the phone in T-Agent Settings closes the socket; the app forgets the token. "Unpair" on the phone does the same from that side.

## Downloads, site permissions, passkeys, updates

**Downloads.** WebView reports a download; the app fetches it with the tab's cookies, gives it a safe name, never replaces a file, and never opens a file that can install or run code without the person's tap. APK files are only shown, never installed from the browser. A download started by a session asks first and belongs to that session.

**Site permissions.** Camera, microphone and location: Block (default), Allow this time, Always allow, per origin, kept on the phone. Links for other apps (`tel:`, `mailto:`, app links) ask. A certificate error stops the page; "Proceed" is offered only to the person, never on a tab a session holds. Safe Browsing stays on.

### Passkeys and sign-in

WebView can do passkeys for any website (`WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER`), but the credential provider must accept the app as a privileged browser. Google Password Manager requires an approval request, and setting the website's origin works on Android 14 and later. Until a provider accepts the app, passkeys do not work and the app says so. Phase 0 checks what Bitwarden requires.

**Updates.** The app is built with the person's own signing key, like the T-Agent Android app. It asks the engine for a newer version, checks the size and SHA-256, and Android asks the person before installing. The engine fetches the APK from this repository's GitHub Release. Fallback: download the APK from the Release page in any browser. No app store in the first version. The engine of the pages is updated by Android, not by us.

## Privacy and safety rules

This repository is public: documents, tests and screenshots carry no private address, host name, account or real data.

1. Cookies, history, downloads, site permissions and private tabs never leave the phone. Android backup and device transfer of them are turned off.
2. Only bookmarks sync, and only with the person's own T-Agent, with a token that can do nothing else; the browser's process never reads the app's login cookie.
3. The engine reads from the phone only what a session's command returns, under the gate, redacted with the shared rules. No bulk export of cookies or history exists.
4. Agent control is **off** after install. It has one switch, and Stop is always one tap away.
5. A session never gets: private tabs, other tabs, saved permissions changes, certificate warnings, autofill or passkey prompts. While a password manager fills or a passkey sheet is open, commands on that tab wait.
6. Native screens of the app (settings, pairing, approvals) cannot be reached by any command.
7. No analytics, no third-party SDK, no address sent anywhere for suggestions until the person presses Go (suggestions come from local history and bookmarks).
8. Permissions of the app: internet, network state, notifications, camera (QR and sites), microphone and location (only for sites the person allows). Passkeys add `CREDENTIAL_MANAGER_SET_ORIGIN`. No accessibility service, no overlay, no `REQUEST_INSTALL_PACKAGES` unless in-app update is chosen.
9. Logs never hold a token, a body, a typed value or a full address.
10. Exported components are only the link intents; a link must be an absolute `http` or `https` address, as on the desktop.

## Changes needed in T-Agent

All are new and narrow; the loopback routes of today do not open to the network.

1. `browser_ext_v1` rows gain `kind: 'mobile'`.
2. A pairing route for the phone: a signed-in page creates the code (QR); the app redeems it. Rate limited.
3. A WebSocket route for mobile browsers only, authenticated by the token before anything else, outside the login-cookie gate, with its own limits (connections, message size, attempts). Served only by the main engine.
4. The bookmark bucket routes accept a mobile token on the same route family.
5. The default-browser choice leaves mobile browsers out of "newest"; a person can choose the phone explicitly.
6. A switch "Allow my phone's browser" (device scope, off by default), the paired-phone row with Rename and Remove, the pairing QR, in the existing Browser extension app page. Both languages, `tcli settings` entry marked for the person only.
7. `tcli browser status` names the kind; error texts for "app not in front" and `NOT_SUPPORTED_BY_APP`.
8. Serving the APK and its version to the paired app (if in-app update is chosen).
9. The permission gate, rules, site library and approvals do not change.

t-agent's "gate for new features" applies: an app, not core; no pinned place; settings on the existing Browser page; default off.

## Phases

| Phase | Delivers | Checked by |
| --- | --- | --- |
| 0. Tests of the unknowns (throwaway code, not merged) | Answers: DevTools socket from inside the app; input and screenshot of hidden tabs; shared JavaScript in a sandbox; Google sign-in; passkeys with one provider; a real phone without Google services | A short result table in this file. The engine choice is confirmed or changed |
| 1. A browser | Tabs, address bar, find, history, local bookmarks, downloads, permissions, private tabs, default browser | JVM unit tests of the pure logic; instrumented tests on an emulator against local test pages; CI builds the APK; the owner uses it for some days |
| 2. Pairing and sync | T-Agent routes and Settings, pairing, bookmark sync | t-agent route tests (bad token, expired code, web Origin, rate limit); the shared bookmark vectors; a two-way sync between emulator and a test server |
| 3. Agent control | Bridge client, tabs, read and input methods, gate, approvals, Stop, Take over, dialogs, agent downloads | The desktop's bridge and gate scenarios run against the app on an emulator with a test server; a check that a person's tab, a private tab and a stopped tab refuse commands; a security review before release |
| 4. The rest of the methods | Net capture, recording, workflows, upload; use from linked engines | The same, method by method |
| 5. Release | Signed APK on the GitHub Release, update from the app, passkey approval if wanted | Update from the previous version on a real phone |

Minimum Android version: 10 (the browser role). This is a proposal; the T-Agent Android app supports Android 8.

## Phase 0 results

Measured on 2026-12-29 on an emulator (Android 15, `userdebug`, Android System WebView 124.0.6367.219) with throwaway code.

| Question | Result |
| --- | --- |
| DevTools socket from inside the app | Works: `webview_devtools_remote_<pid>`, HTTP and WebSocket over `LocalSocket`, one target per WebView |
| Another app on the socket | Refused (`Permission denied`) |
| `adb` (shell) on the socket | Allowed, as the design says |
| Switching debugging off | **Not testable on this system**, where it stays on. Chromium's source (`SharedStatics.setWebContentsDebuggingEnabled`) ignores the call when `isDebugAndroidOrApp()` and applies it otherwise. To be checked on the owner's phone before phase 3 ships |
| Protocol calls that work | `Runtime` (evaluate, bindings, console, exceptions), `Page` (navigate, frame tree, isolated world, scripts on new document, screenshot, also beyond the viewport), `Input` (mouse, touch, keys, text, IME), `DOM.setFileInputFiles` with a file of the app, `Accessibility.getFullAXTree`, `Network` events and cookies, `Emulation`, `Page.handleJavaScriptDialog` (the app needs its own `onJsConfirm`) |
| Protocol calls that do not | `Page.printToPDF`, `Target.createTarget`, `Browser.getWindowForTarget` (the app makes tabs itself) |
| Input is real to pages | Yes: `isTrusted` is true for protocol input and for native `MotionEvent`s |
| A tab covered by another view or WebView | Draws, runs at full frame rate, is captured, takes input |
| A tab `INVISIBLE`, `GONE`, detached or moved off screen | Input arrives, but `Page.captureScreenshot` never answers |
| App in the background or screen off | Page hidden, no frames, no screenshot. Matches "the phone app is not in front" |
| Shared rules in `androidx.javascriptengine` | Redaction vectors pass (65 of 65), but there is no `URL`, so `shared/site.js` answers `null` without an error: **not used** |
| Shared rules in an invisible WebView | All 65 vectors pass, sites are right, 3 ms to load the bundle, 100 calls in 30 ms, network loads blocked |
| Google sign-in | The OAuth and the account sign-in pages load in the WebView with its own user agent; no `disallowed_useragent` at that step. Whether Google refuses after the address is entered needs a real account: **not tested** |
| Passkeys | The feature is supported; with no provider signed in, `credentials.create` fails with `NotReadableError`. Bitwarden trusts Google's and its community's lists of browsers and lets the person add another app ("Trusted by You", its Privileged apps setting), so no approval request is needed for it: not tried with an account |
| A phone without Google services | **Not tested** (none at hand). The app uses no Google library |
| Profiles, proxy override, multiprocess | Supported |

The engine choice stands.

## Phase 1: what is built

`apps/android/browser/` (Kotlin, package `local.tagent.android.browser` in the app `local.tagent.android`, Android 10 or later and off until turned on; how to build and test it: [apps/android/browser/README.md](../../apps/android/browser/README.md)). Tabs (restored at the next start, unloaded past six or when memory is short, recently closed), the address bar with suggestions from bookmarks and history only, four search engines and a custom one, find in page, desktop site, pinch zoom, history, bookmarks and folders with the records of `browser-app-data.md` (t-browser) in SQLite, downloads through MediaStore, site permissions, private tabs, file upload, full-screen video, HTTP sign-in, certificate warnings, links to other apps (asked), the default-browser request, clear browsing data, English and Chinese. Passkeys are switched on for the WebView. Third-party cookies are accepted, as on the desktop.

`core/` holds the pure logic with its JVM tests. Pages are reached only through the `Engine` and `EngineTab` interfaces. CI runs the unit tests (`.github/workflows/android.yml`); the instrumented tests run on an emulator by hand.

In the app: the launcher entry "T-Browser" with its own icon and task (`taskAffinity`), the `VIEW` filters for `http` and `https`, the switch in App settings, Browser (`BrowserSettingsActivity.kt`) and in the phone settings catalog (`browser.on`), the process `:browser` with `WebView.setDataDirectorySuffix("browser")` (`TAgentApp.kt`). The browser never turns WebView debugging on; the app does only in debug builds. On a `userdebug` phone WebView turns it on by itself for every process, the app's page included. Kept apart from the app's data by name: preferences `tagent_browser`, `browser.db`, `browser_session.json`.

Not covered by a test: camera and microphone, the file chooser, full-screen video, the certificate and HTTP sign-in dialogs, links to other apps, the default-browser request, a page process that ends. `blob:` downloads are not supported, and a download ends with the app. Site icons are not shown (a tile with two letters).

## Bars that hide

The top bar (with the find bar and the load progress) and the bottom bar slide away while a page is scrolled down, as in mobile Chrome. The rules are pure code in `core/BarRules.kt`; `ui/BarLayout.kt` applies them.

- **Moving:** both bars follow the finger. Bars let go half way glide to the nearer end (200 ms, fast out slow in).
- **They come back** on any upward scroll, when the page arrives at its top, on a tap within 12 dp of the top or bottom of the page area (the page gets no click), on a new page or another tab, on the address bar and find, and whenever a dialog or sheet takes the focus (menu, permission question, certificate warning, sign-in).
- **They stay** on the start page and suggestions, on a page that cannot scroll at least the two bars' height once they are gone, while finding, while the keyboard is up, and while a screen reader explores by touch.
- **No relayout per step:** while the bars move, the page view is only translated; its height changes once when they leave their place and once when they are back. Because the view moves with the finger, the page itself does not scroll while the bars take the movement, so the content moves as far as the finger, not twice as far. When the bars are shown the page ends above the bottom bar, so elements fixed to the bottom stay reachable; while the bars move, such an element is under the bottom bar.
- **Scrolling boxes inside a page:** WebView reports no scrolling of inner elements. At each touch the app asks the page whether the element under the finger is in a scrolling box or has `touch-action: none` (`elementFromPoint`, no bridge into the page). If so the bars stay for that gesture.

Known limits:

- A frame from another site, or a shadow tree, is not looked into: a touch there moves the bars as on the page itself.
- A page that handles touches with `preventDefault` alone, and can also scroll, still moves the bars.
- A page that rewrites its address while it is scrolled brings the bars back.
- The page's `vh` units follow the height of the view, so they change when the bars leave or return.
- Within the last bars' height of a page, leaving bars can move the content once by up to that height.
- A short flick that ends while the bars still move carries less momentum.
- A page too busy to answer the question above keeps the bars where they are.

`BarRulesTest` covers the rules; the instrumented `BarsTest` scrolls with real touches.

## Screens

A clickable prototype (invented data) accompanies this design: page with address bar, tabs, bookmarks, history, menu, a session working in a tab with approval and Stop, pairing and settings. Its link is given to the owner and is not written here.

## Decisions for the owner

The owner approved all of them as recommended on 2026-12-29: WebView; private network and public HTTPS; no agent control while the app is not in front in the first version; the DevTools socket with the rules above; `android/` here; APK on the public GitHub Release with update from the app; passkeys as in "Passkeys and sign-in".

1. **Engine:** WebView (recommended), or GeckoView to get extensions and probably Google sign-in, at about 90 MB and a second automation implementation.
2. **Google sign-in:** is it essential on the phone? If yes, this may decide question 1.
3. **Connection:** only inside the private network, or also over the public HTTPS address (recommended: both, HTTPS required outside the private network).
4. **Agent control while the app is not in front:** not in the first version (recommended), or a foreground service from the start.
5. **DevTools socket:** accept it with the rules above (recommended), or scripts and native input only.
6. **Where it lives:** `android/` here (recommended), or a repository of its own.
7. **Distribution:** APK on the public GitHub Release with update from the app (recommended), or built on the person's own machine only.
8. **Passkeys:** send the privileged-browser request to Google Password Manager, or rely on passwords and another provider.

## Sources

- Android WebView: [WebViewCompat](https://developer.android.com/reference/androidx/webkit/WebViewCompat), [WebSettingsCompat](https://developer.android.com/reference/androidx/webkit/WebSettingsCompat), [Jetpack Webkit releases](https://developer.android.com/jetpack/androidx/releases/webkit), [Manage WebView objects](https://developer.android.com/develop/ui/views/layout/webapps/managing-webview)
- DevTools socket access: Chromium [`devtools_auth.cc`](https://chromium.googlesource.com/chromium/src/+/main/content/browser/android/devtools_auth.cc), [`aw_devtools_server.cc`](https://chromium.googlesource.com/chromium/src/+/main/android_webview/browser/aw_devtools_server.cc)
- GeckoView: [Interacting with web content](https://source.firefox.dev/docs/mobile/android/geckoview/consumer/web-extensions.html), [WebExtensionController](https://mozilla.github.io/geckoview/javadoc/mozilla-central/org/mozilla/geckoview/WebExtensionController.html), [Maven repository](https://maven.mozilla.org/maven2/org/mozilla/geckoview/geckoview-arm64-v8a/)
- Chromium: [Android build instructions](https://chromium.googlesource.com/chromium/src/+/main/docs/android_build_instructions.md), [extensions on desktop Android (issue 356905053)](https://issues.chromium.org/issues/356905053)
- [Google: OAuth in embedded webviews](https://developers.googleblog.com/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/)
- [Credential Manager for privileged apps](https://developer.android.com/identity/sign-in/privileged-apps), [foreground service types](https://developer.android.com/about/versions/14/changes/fgs-types-required)
