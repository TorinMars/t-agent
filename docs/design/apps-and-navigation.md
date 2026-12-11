# Apps and navigation: a small core and a registry of apps

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**Status: Proposal (2026-12-11), layout C chosen; steps 1 (the registry as data), 2 (one open app), 3 (enable and pin on the server), 4 (the search and command bar), 5 (All apps with pin and unpin), 6 (the bar and the rail show the core and the pinned apps), 7 (the Needs you sheet), 8 (the new Settings home) and 9 (Usage time, Memories and Browser extension as apps) of the migration are built; steps 4, 6 and 7 are what a person sees (a search icon, a pull down, Ctrl/Cmd+K; a bar with the pinned app, the rail with up to three; a swipe up from the bar, Cmd/Ctrl+Shift+Y), step 5 adds the pins they can set.** The rest is not in the code yet. The layouts are prototypes: pr-qum5ltrcxl (C, Search first, the chosen one, with the Needs you sheet) and, as the record of the choice, pr-tdj8irj7hf (A, Apps launcher) and pr-cbocnj8tw2 (B, Apps in the drawer). Open them on the Prototypes page (`/h5?proto=<id>`); every screen also lays out at desktop width. Task 347 in T-Attention.

## Decisions (the user, 2026-12-11)

1. **Layout C.** The bar and the rail hold the core and the pinned apps. Apps are reached through the search and command bar (pull down, header icon, Ctrl or Cmd+K) and its empty state: Recent apps, then **All apps**, the grid with pin, unpin and Add apps. No Apps item in the bar.
2. **Pins.** One pinned app on the phone bar (four items), up to three on the wide rail. Pin from All apps (touch and hold, or its menu) and from a search result's menu.
3. **Migration of today's bar.** The one of Mind maps, Learn and Prototypes used most in the last 30 days (`usage_time`) is pinned; the others leave the bar; one notice says where they went.
4. **Usage time is an app** (its Time view). Recording stays in Advanced and keeps running when the app is off.
5. **No plugin apps yet.** The registry holds built-in apps only; plugin apps are a later design with a sandbox.
6. **Swipe up from the phone bar opens T-Attention's Needs you** as a bottom sheet over the current screen ("Gestures of the phone").

## Why

Each new feature has asked for its own place:

- **Navigation.** The rail has eight items (Sessions, Columns, Attention, Mind maps, Prototypes, Learn, Update, Settings); the phone bar is full at five (Sessions, Attention, Mind maps, Learn, Settings), so Prototypes is a drawer row while Learn is on and a bar item while it is off (`drawerProtos`), and a narrow pane has a third variant. Every page-sized feature added a store flag (`learnOpen`, `protoOpen`, `mindmapOpen`), branches in `phoneView`, `railView` and `choosePhoneView`, a rail row, a bar id and a lazy screen. MD2 allows three to five bar items.
- **Settings.** 15 groups (10 Shared, 5 device), 61 parts in `PARTS`, a tab row, and since task 301 a Plugin market whose pages hold the settings of Browser extension, T-Attention and Learn. Settings are wherever was nearest: Learn's switch is in the Plugin market, its other settings inside Learn, Time and Memories are tabs of Usage data. The Android app has an 8-item list, the iPhone app 3.
- **Nothing decides.** No rule says whether a feature is core or where its settings go, so each is decided again.

## Core and apps (the rule)

- **Core: three things, fixed.** Sessions (tasks, terminals, the header, the drawer, the bottom area, Columns, the switcher, the Docs and Files sheets), T-Attention (list, calendar, schedules, notifiers) and Settings. Only they always have a place in the bar and the rail.
- **Everything else is an app:** a feature with a screen of its own that a person can leave out. Today Mind maps, Prototypes, Learn, Browser extension, Usage time, Memories and, on an Android phone, T-Music, VPN, Skip ads and Floating ball. An app can be turned on or off, pinned, and has one settings page.
- **Not an app:** a part of a core feature (terminal width, VS Code, plan usage, notebooks, saved commands, task move, agent backends), a service with no screen (cloud keys, translation, the main engine, access) and a plugin with no screen (listeners, notifiers, the VS Code extension).
- **An app is a unit of presence, a plugin a unit of installation.** "Installed means installed on every engine" (task 301) stays; "enabled" is a second flag, also the same on every engine. An app that is installed and off is hidden everywhere and keeps its data and its tcli group.

## The inventory

Read from `scripts/h5-shell/` (`columns.mjs`, `BottomNav.jsx`, `Columns.jsx`, `TaskDrawer.jsx`, `lazy-screens.jsx`, `settings-*.mjs`, `plugin-catalog.mjs`), `scripts/tcli.js` (9 groups), `SettingsActivity.kt` and the topic files. Chunk = lazy screen (`screen-` left out). Class: **core**, **app**, **android app**, **part** (of a core feature), **settings** (a service or setting with no screen), **tool** (tcli only).

| # | Feature | Wide entry | Phone entry | Settings today | tcli | Chunk | Class |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Sessions: tasks, header, bottom area | rail Sessions, task list | bar Sessions, drawer | Claude, Sound and vibration | session | first screen | core |
| 2 | T-Attention: list, calendar, schedules | rail Attention (panel) | bar Attention | Plugin market › T-Attention, notifier pages | attention, notify | attention | core |
| 3 | Settings | rail bottom | bar Settings, pane drawer row | itself | none | settings | core |
| 4 | Columns view | rail Columns | none | none | none | none | part (Sessions) |
| 5 | Recent sessions switcher | `#h5-cycle`, Cmd/Ctrl+J | header title | none | none | switcher | part (Sessions) |
| 6 | Task menus: move, archive, visibility, Remember this | task rows | task rows | none | none | task-dialog | part (Sessions) |
| 7 | Docs sheet, Files sheet, viewer | Docs tool | Docs tool | none | none | design, files | part (Sessions) |
| 8 | Shell notebook | New session | New session | none | none | notebook-ui bundle | part (Sessions) |
| 9 | Open in VS Code | header More | header More | Plugin market › VS Code extension | none | vscode | part (Sessions) |
| 10 | Upload, voice, translate, saved commands, mouse handle | bottom row | tool row | Translation, Sound and vibration | none | mouse-ball, dialogs | part (Sessions) |
| 11 | Plan usage bars | header | header | none | none | none | part (Sessions) |
| 12 | Agent backends (DeepSeek, GLM) | New session, session menu | same | DeepSeek, GLM | none | none | part (Sessions) |
| 13 | Update dialog | rail bottom, header More | header More | Info | none | update | part (Settings) |
| 14 | **Mind maps** | rail (a Columns tab) | bar, pane drawer row | none | mindmap | mindmap-ui bundle | **app** |
| 15 | **Prototypes** | rail | drawer row (bar while Learn is off) | none | proto | prototypes | **app** |
| 16 | **Learn** (Listen, Coach, Mistakes, Progress) | rail, Listen dock | bar | Plugin market › English learning, its own settings | none | learn, learn-listen | **app** |
| 17 | **Browser extension** (skill, workflows, sites, pairing) | All apps and search open its settings page (no screen of its own) | same | Plugin market › Browser extension | browser, site | workflow-run | **app** |
| 18 | **Usage time** (Time view) | All apps, search, a pin (a dialog over the page) | same, full screen | its page `app:usage-time`; recording in Advanced › Usage recording | none | usage-time-sender | **app** |
| 19 | **Memories** (notes, weekly digest) | menus, All apps, search, a pin (a dialog over the page) | same, full screen | its page `app:memories` | none | task-dialog | **app** |
| 20 | Button-use recording | Settings only | Settings only | Usage data › Buttons | none | usage-recorder | settings |
| 21 | **T-Music** | none | Android Settings › Music | native | none | native | **android app** |
| 22 | **VPN** | none | Android Settings › VPN | native | none | native | **android app** |
| 23 | **Skip ads** | none | Android Settings › Skip ads | native | none | native | **android app** |
| 24 | **Floating ball** | none | Android Settings › Floating ball | native | none | native | **android app** |
| 25 | Notifications and calls (Android) | none | Android Settings › Notifications | native, notifier `android` | notify | native | part (T-Attention) |
| 26 | Desktop window (macOS) | Mac menu bar | none | Plugin market › Desktop window | notify | none | part (T-Attention) |
| 27 | Telegram, email, Claude listener, VS Code extension | Settings only | Settings only | Plugin market pages | notify | none | settings |
| 28 | Engines: devices, linking, main engine, file access, environment, access log | Settings | Settings | Info, Connection, Main engine | session | settings | settings |
| 29 | Account: authenticator, passkeys, CLI tokens | Settings | Settings, native Account | Account and security | none | none | settings |
| 30 | Cloud keys (COS, OSS, Bailian) | Settings | Settings | Tencent, Alibaba Cloud | oss | none | settings |
| 31 | Claude defaults, rules, skills | Settings | Settings | Claude | none | none | settings |
| 32 | Translation and voice input | Settings | Settings | Translation | none | none | settings |
| 33 | Plugin market (install, remove) | Settings | Settings | Plugin market | none | none | settings |
| 34 | Phone and Mac apps: pairing, APK | Settings | Settings, native About | Apps | none | none | settings |
| 35 | Native Settings lists | none | 8 items Android, 3 iPhone | native | none | native | settings |
| 36 | Agent reports | none | none | none | report | none | tool |
| 37 | **Mail** (inbox, reading, `tcli mail`) | Plugin market › Mail › Open inbox, `?mail=1`, `?mail=<message id>` (a dialog: list and reading pane side by side) | same (a full-screen dialog, a message in a second one) | Plugin market › Mail (switch, mailboxes) | mail | mail | **app** (built: no rail or bar item today; in layout C reached from search and All apps, not pinned by default) |

**Counts.** 37 features: 3 core, 7 web apps, 4 Android-only apps, 12 parts, 10 settings, 1 tool. Today: **8** rail items, **5** bar items (plus a conditional drawer row and 3 pane-only rows), **15** Settings groups with 61 parts, **8** Android and **3** iPhone settings items. Three of the six web apps are entered from the rail and bar (a store flag each), three only from Settings; their settings are in four places (none, the Plugin market, Learn's own page, Usage data).

## Navigation (layout C)

Prototype pr-qum5ltrcxl, 17 screens at phone width (390 px) and wide (1440 px).

- **The bar and the rail.** Phone: Sessions, Attention, the pinned app, Settings (four items; MD2 allows three to five). Wide rail: Sessions, Attention, a divider, up to three pinned apps, Settings at the bottom. The phone shows the first pin (earliest pin time); the rail up to three. Code never adds an item ("The gate").
- **The search and command bar** opens from a pull down on the Sessions page (a hint "Release to search"), the search icon of the header (the phone), the field at the top of every wide page and Ctrl or Cmd+K. On a phone it fills the screen, on a computer it is a 640 px dialog. **Empty state:** Recent apps (last opened, with an All apps tile and an "All apps ›" link), Jump back to (sessions that wait or run), Suggestions (New session, New mind map). **Typing:** groups Apps, an app's own items (the maps), Sessions, Tasks and Settings (the words of `settings-search.mjs`); `>` lists commands. Enter opens the first row; a row's menu (the ⋯ button, a long press, Cmd+P) offers Open, Pin or Unpin, the app's settings and Turn off.
- **All apps** is a page behind the search ("All apps ›") and the Settings row Manage apps: the grid of the enabled apps with a Pinned mark, the hint "Pinned: 1 on the phone bar, 3 on the rail", an Add apps tile, and a touch-and-hold (right click) menu: Open, Pin to bar or rail, the app's settings, Turn off.. Pinning onto a full place replaces the old pin with an Undo capsule ("Deleting and undo"). Add apps lists turned-off apps and the market.
- **One-time notice** after the bar changes (step 6): "The bar has changed", names the pinned app, says where the others are, "Open All apps".
- **Rules.** One app is open at a time over Sessions, Back returns (`back.mjs`). An app with no screen on this platform (T-Music on a Mac) is hidden there, not off (the prototype marks Android-only apps with a phone). An Android-only app opens its native screen through the `tagentApp` listener (a new `openApp` message).
- **Risk.** Search hides what a new person has not seen; the header icon, pull down, "All apps ›", Recent apps and the notice answer it.

**The record of the choice** (A and B stay as prototypes; pr-tdj8irj7hf, pr-cbocnj8tw2):

| | A. Apps launcher | B. Apps in the drawer | **C. Search first (chosen)** |
| --- | --- | --- | --- |
| Phone bar | 5 items with an Apps item | 3 items | 4 items: core and one pinned |
| Where apps are | An Apps page (grid) | A section in the drawer and a sheet | Search, then All apps |
| Taps to an app (phone) | pinned 1, other 2 | 2, or 3 | pinned 1, Recent 2, typed 3 or more; wide: Cmd+K, letters, Enter |
| Discoverability | High | Medium | Lowest for a new person; answered above |
| MD2 fit | 5 items, the limit | 3, drawer section | 4, search pattern; an icon backs the pull down |

## Gestures of the phone

Each direction has one meaning, and each is a shortcut to something a button already opens.

| Gesture | Meaning | Opens |
| --- | --- | --- |
| Pull down (Sessions page) | Global: find anything | The search and command bar |
| Swipe from the left edge | Where: sessions and tasks | The drawer (`DrawerGestures.jsx`, as today) |
| **Swipe up from the bottom bar** | What needs me | **Needs you**, a bottom sheet |

**Needs you** (prototype screens `needs-tip`, `needs`, `needs-full`) lets the person answer or confirm without leaving the session. The Attention item of the bar still opens the full page.

- **Start.** The finger must land on the bottom navigation bar itself, never in the system's home-gesture strip under it (the system owns that strip; the app cannot take it). An upward drag on the terminal still scrolls the terminal. Off under a dialog or sheet, in a pane, and on the wide layout.
- **The sheet** is the shared `BottomSheet` (it follows the finger) with two stops: half height (the question and the first review show, the rest scrolls) and full height; a swipe down closes it. A one-time tip, "Swipe up on the bar for what needs you", teaches the gesture (shown once, remembered like the notice of step 6).
- **Content.** Header: "Needs you" with the count (`needsCount`, the number on the Attention badge) and a line "N working" that opens the full Attention page. Rows: `waiting_user` first, then `review` (the order of `HOME_SECTIONS`), each with the one-tap actions T-Attention has today: Answer for a question, Confirm and Send back for a review, Open session for both. At the bottom one row of quick actions, New task and Voice note. Empty state: "Nothing needs you".
- **Wide layout.** It fits as a side sheet (400 px, from the right) with the same list component: a keyboard shortcut (chosen in the build, checked against the page's shortcut list) and a click on the Attention badge of the rail open it; the rail item still opens the page.
- **Why.** Needs you is the list a person returns to all day; today that means leaving the session. The sheet reuses existing data and the shared sheet, so it adds no setting.

## The Settings home

The home becomes four sections, one and a half phone screens (screen `settings` of each prototype):

- **General:** New sessions (today's Claude group: defaults, shared rules, skills), Translation and voice input, Sound and vibration, T-Attention (notifiers, message rules, AI summary, setup guide).
- **Account and engines:** Engines (the device list, linking, the main engine, file access, this device's name and version), Keys and storage (Tencent COS, Alibaba OSS and Bailian, DeepSeek, GLM), Account and security (authenticator, passkeys, devices and sign-ins, CLI tokens, access alerts), Phone and Mac apps (pairing, APK, the Mac app).
- **Apps:** Manage apps (every app with a switch, and what is installed), then one row per enabled app (at most 5 rows, pinned first, then the most used; "All apps (n)" when there are more), the line "Android-only apps" on an Android phone's list, and Plugins and market (listeners, notifiers, the VS Code extension: the plugins without a screen).
- **Advanced:** Connection details (public address, remote access, tunnels), Environment, Usage recording (button use and time: the switches stay here and recording does not stop when an app is off), Version and updates.

**An app's page** (screen `settings-app`) is the plugin page of task 301 with the app header on top (icon, name, a status line), **On** (the shared enable switch; its data stays when it is off), **Pin**, then **Settings** (its parts, each keeping its `#h5-sec-<part>` id), **Agent sessions** (its tcli group), **Every device** and **This device** (task 301), **Your use** (this week and 30 days) and a text button **Turn off <app>**. The Shared and device tab row stays inside the group pages that have device parts.

**Today's groups:** Main engine, Info and Connection go to Engines, Connection details, Environment and Version and updates; the cloud and provider groups to Keys and storage; Security to Account and security; Claude to New sessions; Apps to Phone and Mac apps; the Plugin market splits (apps' parts to app pages, the rest to Plugins and market); Usage data splits (Buttons to Advanced, Time and Memories to their apps).

## The registry

One pure data file (no React, so a Node test can read it) declares every app; the lazy page is looked up by id in `apps-screens.jsx`, because a bundler needs static import paths.

```js
// lib/apps-registry.mjs  (pure data, no imports of screens)
export const APPS = defineApps([{
  id: 'maps',                  // kebab-case: URL, DOM ids (h5-nav-maps), usage surface
  title: 'Mind maps', summary: 'Outline notes and plans',   // English; Chinese in i18n-zh-ui.js
  icon: 'mindmap', hue: 'blue',                              // key of Icons.jsx; a theme hue
  kind: 'page',                // page (a lazy screen) | native (an Android screen) | window
  platforms: ['web'],          // web | android | ios | mac: where it has a screen
  default: 'on',               // for a person who never chose
  page: 'maps',                // key in apps-screens.jsx (lazy chunk)
  settings: { parts: ['maps-where', 'maps-reopen', 'maps-io'], device: [] },  // ids in PARTS
  search: [{ id: 'maps-new', title: 'New mind map', keywords: ['create'], action: 'maps:new' }],
  tcli: 'mindmap', surface: 'mindmaps', state: [], test: 'mind-maps',
  aliases: { settings: ['plugin:feature:learn'], links: ['learn'] },   // old ids that keep working
}]);
```

**As built in step 1** (`lib/apps-registry.mjs`, so the server can read it too; `scripts/h5-shell/apps-registry.mjs` re-exports it for the page): the sketch above is the plan; the file differs where the plan was silent or where today's code needs it (see "Built in step 1" under Migration for the fields and entries). The new field names are `kind` (`core` or `app`; the plan's `page | native | window` is now `screen`: `view`, `lazy`, `script`, `native` or `none`), `pinnable`, `canDisable`, `nav`, and `settings` with a `group` and a `page`. `hue`, `search`, `state` and the usage-surface rename wait for the steps that read them.

**Generated from it:** the rail and bar items; All apps, Manage apps and Add apps; the Recent apps and result rows of the search and command bar (with `settings-search.mjs`); the app rows of the Settings home and each app's page; `state.app` and its deep links; the lazy screens; the usage-time surfaces (replacing the list in `usage-beats.mjs`); the i18n key list.

**Tests that enforce it** (`test/apps-registry.test.js`, scanning sources the way `test/local-storage-keys.test.js` and `test/server-state-keys.test.js` do):

1. Every field is valid and ids are unique; the icon is in `Icons.jsx`; the page key is in `apps-screens.jsx`; each settings part is in `PARTS`; the tcli group is in `scripts/tcli.js` and its skill; the test area is in `scripts/test-manifest.js`; title and summary have Chinese entries.
2. No feature adds itself outside the registry: `RAIL_DESTINATIONS` and `PHONE_IDS` hold only core ids; `store.mjs` gains no new `<name>Open` flag or `open<Name>` action for a page (the three old ones shrink to none); `GROUPS` in `settings-target.mjs` gains no app id; a `screen-*.jsx` that neither the registry nor the core list names fails.
3. This file lists the same app ids as the registry (as `server-state-keys.md` is kept equal to its registry).
4. The apps with `kind: 'native'` match the items of `SettingsActivity` (read from the Kotlin source in `test/android-app.test.js`).

**Server state** (rule: "One experience on every device and engine"; keys declared in `lib/server-state-keys.js`):

- `apps_enabled_v1`, store `system_state`, **scope shared**: `{ apps: { <id>: { on: true | false, at, by } } }`, the settings sync group `apps-enabled` (like `plugins_installed_v1`). Merge per app: the later `at` wins (a tie: the greater `by`), so two devices changing different apps keep both; no entry means the registry's `default`; an id an older engine does not know is kept. `learn_enabled_v1` stays as the older engines' twin: written with the `learn` entry for a while, read once to seed the new key, then removed.
- **Pinned apps and Recent apps: no new `system_state` key.** They are two keys of the shared page state (`page_state_v1:<owner>`, `shared-page-state.md`): `h5-apps-pinned`, a signed time map `{ <id>: +ms (pinned) | -ms (unpinned) }` after `h5-tasks-expanded` (`SIGNED_TIME_MAPS` in `services/page-state-merge.js`, a flat variant), so two devices pinning different apps keep both and the order is the pin time; `h5-apps-recent`, `{ <id>: last opened ms }`, the later time per app (the `TIME_MAPS` pattern, flat). Both are declared in `public/js/local-keys.js` as shared.
- **Usage** (existing): the `usage_time` table (personal), by `surface`; the registry's `surface` is the app id, so the Time data names every app (before step 9 only `learn` and `mindmaps`; the names of before did not change: the registry's `surface` of Mind maps is `mindmaps`, not `maps`).

## Relation to task 301

Task 301 (`plugin-market.md`, built 2026-12-10) made the Plugin market the one place for plugins: Installed and Market tabs, a page per plugin, installed on every engine. This plan keeps that and moves the boundary:

- **Kept:** the page structure, `plugins_installed_v1` and its merge, the reconcile, the dialogs, `PluginPage.jsx` and the old ids; an app's page is that page with the app header.
- **Replaced:** the three `FEATURES` pages (`feature:browser`, `feature:learn`, `feature:attention`) become app pages (Browser extension, Learn) and the T-Attention row of General, and their ids become aliases. The Market tab splits: apps are found in **Add apps**; plugins without a screen stay in **Plugins and market** with the same tabs and chips. The group `plugins` no longer holds features.
- **Same rule, one more flag:** "Installed on every engine" gains "Enabled on every engine" ("Every linked device shows it too").
- **Later:** plugin apps (a `kind: 'plugin'` entry) need a sandbox design (decision 5).

## The gate for new features

A feature is added to `docs/design/apps-and-navigation.md` and the registry in the same change, answering three questions (also a short rule in `AGENTS.md`, replacing the page-structure sentence about destinations):

1. **Core or app?** Default: **app**. Core only if T-Agent is not usable without it, and the person should never be able to hide it (today: Sessions, T-Attention, Settings). A core change needs the user's decision.
2. **A pinned place?** Default: **no**. A new feature is reached from Apps and search; the bar and the rail never gain a destination by code. The person pins; the registry only says whether pinning is allowed.
3. **Where are its settings?** Default: **its own page** (`settings` in the registry, part ids in `PARTS`). Never a new Settings group, never General; a service with no screen goes to Account and engines or Advanced.

And: platforms; default on or off (off for a niche or costly feature); tcli group and test area; text in both languages; data on the server with a shared scope.

## Usage decides

- An app's page and Add apps show use from `usage_time` (this week, 30 days, last opened). An app not opened in 30 days is marked "Not opened in 30 days" with a suggestion to turn it off; nothing is turned off by itself (prototype C, `apps-add`).
- A new app gets its registry `default`; a `default: 'off'` app stays out of the bar and All apps until turned on (search lists it last, marked Off), and a one-time notice says what is new, as the Updated notice does.
- Usage recording (Advanced) is separate from the Usage time app: turning the app off hides its view only. With recording off, no suggestion is made.
- The first pin comes from use (decision 3): the one of Mind maps, Learn and Prototypes with most `usage_time` seconds in 30 days, Mind maps without data.

## Migration

Each step is releasable alone and changes nothing a person relied on until step 6. Files are the main ones; tests are those the step touches (`npm run test:quick -- <files>`).

1. **The registry as data (done).** New `lib/apps-registry.mjs` (re-exported by `scripts/h5-shell/apps-registry.mjs`), `apps-screens.jsx`, `test/apps-registry.test.js`; `columns.mjs` builds `RAIL_DESTINATIONS` and `phoneDestinations` from it. Tests: `h5-columns.test.js` and the nav browser scripts, unchanged. DOM ids (`#h5-nav-maps`, `#h5-bnav-learn`) are kept.
2. **One open app (done).** `store.mjs`, `public/js/h5.js`, `BottomNav.jsx`, `Columns.jsx`, `lazy-screens.jsx`: `state.app = { id, target }` replaces `learnOpen`, `protoOpen`, `mindmapOpen`; `openLearn`, `openPrototypes`, `openMindmaps` stay as wrappers. Tests: `h5-columns.test.js` and the bottom-nav, nav-rail, Learn scripts, unchanged.
3. **Enable and pin on the server.** New `services/apps-enabled.js` (after `learn-enabled.js`), `routes/apps.js`; `lib/server-state-keys.js` and its doc; the sync group; `page-state-merge.js` and `public/js/page-state.js` (the flat signed map); `local-keys.js`; Manage apps in Settings. Tests: new `test/apps-enabled.test.js`, `server-state-keys.test.js`, `local-storage-keys.test.js`, `settings-sync.test.js`. Bar and rail unchanged.
4. **The search and command bar (done).** New `CommandBar.jsx` (lazy chunk) and `command-index.mjs` (registry, `settings-search.mjs`, sessions, tasks, Recent apps); the header icon in `Header.jsx`; the pull down beside `DrawerGestures.jsx`; Ctrl and Cmd+K. Apps are reachable by search while the bar still shows today's items. Tests: new `test/command-index.test.js`, `scripts/test-h5-command-browser.cjs`, the phone-layout script, `test/motion-rules.test.js`.
5. **All apps (done).** New `AllApps.jsx` (from the registry), the touch-and-hold and result menus, pin and unpin with Undo, Add apps; reached from search and Manage apps. Tests: new `test/h5-apps-pin.test.js`, `scripts/test-h5-apps-browser.cjs`, the phone-targets script (44 px).
6. **The bar and the rail change (done).** `BottomNav.jsx` and the rail in `Columns.jsx` show the core and the pinned apps; the first pin is seeded from `usage_time`; the other two of Mind maps, Learn and Prototypes leave; `drawerProtos` goes; the one-time notice. Tests: `h5-columns.test.js` and the bottom-nav, nav-rail, Learn, Prototypes, phone-layout scripts, updated; new `test/apps-nav.test.js` and `scripts/test-h5-bar-pins-browser.cjs`.
7. **The Needs you sheet (done).** New `NeedsSheet.jsx` (lazy chunk) from `homeGroups`, `needsCount` and the actions of `Attention.jsx` (a shared list component, so the wide side sheet is the same code); new `BarGestures.jsx` beside `DrawerGestures.jsx` (`claimGesture` of `sheet-drag.mjs`, the bar as the only start); `BottomSheet.jsx` gets a second stop; the one-time tip. Needs only the existing T-Attention data. Tests: new `test/needs-sheet-model.test.js` and `scripts/test-h5-needs-sheet-browser.cjs` (start on the bar only, terminal scroll kept, off under a dialog, empty state), the bottom-nav, terminal-gestures and motion-sheets browser scripts, `test/motion-and-sheets.test.js`, `test/motion-rules.test.js`. See "Built in step 7" below.
8. **The new Settings home (done).** Four sections; apps' parts move to app pages (part ids unchanged); old group ids (`plugins`, `usage-data`, `claude`, `info`, `connection`, `apps`, `ALIASES`) resolve to the new place. Files: `Settings.jsx`, `SettingsGroups.jsx`, `PluginMarketGroup.jsx`, `PluginPage.jsx`, `settings-target.mjs`, `settings-tabs.mjs`, `settings-search.mjs`. Tests: `h5-settings-tabs`, `settings-target`, `settings-search`, `plugin-catalog`, `test-h5-market-browser.cjs`.
9. **Usage time, Memories and Browser extension as apps (done).** `UsageData.jsx` splits (Buttons to Advanced, done in step 8); `feature:browser` and `feature:learn` become aliases (done through the registry's `aliases.settings`); `usage-beats.mjs` and `services/usage-time.js` take surfaces from the registry; new `UsageTimeApp.jsx`, `MemoriesApp.jsx` and `AppSheet.jsx`. Tests: `h5-usage-beats`, `usage-time`, `apps-registry`, `test-h5-usage-time-browser.cjs`. See "Built in step 9" below.
10. **The Android-only apps.** Grid and search list T-Music, VPN, Skip ads and Floating ball on an Android phone (`openApp` to `tagentApp`); the Kotlin list is cross-checked. Files: `h5.js`, `AppSettings.kt`, `WebPage.kt`. Tests: `test/android-app.test.js`, `apps-registry.test.js`.
11. **Usage suggestions and the gate.** "Not opened in 30 days" and the update notice; the gate in `AGENTS.md`; the three flags leave the allowed list. Tests: `apps-registry.test.js`, `agent-skills.test.js`.

**Compatibility.** Links `/h5?learn=<view>`, `/h5?proto=<id>&screen=<id>` and `?settings=<id>` keep working (`aliases` in the registry); `openSettings(id)`, `openLearn`, `openPrototypes` and `openMindmaps` stay; a link to an app that is off opens it in All apps with "Turn on". tcli groups do not change and keep working while an app is off (a person who hides Mind maps may still want agents to use them). Old engines ignore `apps_enabled_v1` and show what they showed; Manage apps says so, as the market does.

## Open points (with a recommendation)

1. **Should search list apps that are off?** Recommended: yes, last, marked "Off", Enter turns them on (prototype `search-apps`); it is also how a new app is found.
2. **What does search read?** Recommended: names and titles only (apps, tasks, sessions, maps, setting words), never terminal output or note text, so the index needs no new privacy rule.

### Built in step 1

The registry, `apps-screens.jsx` and `test/apps-registry.test.js` are in; `columns.mjs` builds `RAIL_DESTINATIONS`, `SETTINGS_DESTINATION` and `phoneDestinations` from `navigation(place)` and `navItem(entry, place)` and keeps its exports, shapes and DOM ids; the rail, the bar, their order, labels, icons, badges and the `?learn=`, `?proto=`, `?mail=`, `?settings=` links behave as before (the test writes today's lists out and compares them). Nothing else reads the registry yet.

**Fields** of an entry (all required; the header of `lib/apps-registry.mjs` explains each): `id` (kebab-case, today's view name, so `h5-nav-<id>` and `h5-bnav-<id>` stay), `title`, `summary` (English, Chinese in `i18n-zh-ui.js`), `kind` (`core` | `app`), `icon` (a name of `Icons.jsx`), `screen` (`view` | `lazy` | `script` | `native` | `none`), `page` (the key in `apps-screens.jsx`, only for `lazy`), `platforms` (`web`, `android`, `ios`, `mac`), `default` (`on` | `off`), `pinnable`, `canDisable`, `nav` (`null`, or `{ rail: 'top' | 'bottom' | null, bar, railId, barId, needsColumns?, toggle? }`), `settings` (`{ group, page, parts, device }`: today's Settings group, plugin page and `PARTS` ids), `tcli`, `surface` (the page-time surface of today, `null` where there is none), `test` (area of `scripts/test-manifest.js`) and `aliases` (`{ ids, settings, links }`). The helpers: `defineApps`, `validateEntry`, `appById`, `findApp` (id or older id), `appForSettings`, `appForLink`, `appsFor(platform)`, `navigation('rail' | 'rail-bottom' | 'bar')` (only entries with a screen on the page), `navItem`; `apps-screens.jsx` has `APP_SCREENS` and `appScreen(idOrEntry)`.

| Id | Kind | Screen (`page`) | Platforms | Nav | Pin / off | Aliases |
| --- | --- | --- | --- | --- | --- | --- |
| `sessions` | core | view | web | rail top, bar | no / no | link `openTerminal` |
| `columns` | core | view | web | rail top (needs columns) | no / no | |
| `attention` | core | lazy (`attention`) | web | rail top (toggle), bar | no / no | `feature:attention`, link `openAttention` |
| `settings` | core | lazy (`settings`) | web | rail bottom, bar | no / no | link `settings` |
| `maps` | app | script | web | rail top, bar | yes / yes | id `mindmaps` |
| `protos` | app | lazy (`protos`) | web | rail top, bar (while Learn is off) | yes / yes | id `prototypes`, link `proto` |
| `learn` | app | lazy (`learn`) | web | rail top, bar | yes / yes | `feature:learn`, link `learn` |
| `mail` | app | lazy (`mail`) | web | none | yes / yes | `feature:mail`, link `mail` |
| `browser` | app | none | web | none | no / yes | `feature:browser` |
| `usage-time` | app | none | web | none | no / yes | |
| `memories` | app | none | web | none | no / yes | |
| `music`, `vpn`, `skip-ads`, `floating-ball` | app | native | android | none | no / yes | |

**Decided where the plan was silent:**

- `kind` is core or app (the plan's `page | native | window` became `screen`, with `view` for the page's own layout, `script` for the mind maps (a classic script, not a lazy chunk, opened by `ui.actions.openMindmaps`) and `none` for an app with no screen yet).
- Columns is a core entry (it is a destination of the rail, a view of Sessions); Settings is core with a bar item and the rail's bottom place; the rail's Update button is not an entry.
- An id is today's view name (`protos`, `maps`), with the plan's longer names as `aliases.ids`; `aliases.links` are the query parameters of `/h5?...` (`openAttention` and `openTerminal` included); `aliases.settings` are the ids `openSettings` knows (`feature:learn`, `plugin:feature:learn`).
- `phoneDestinations(learnEnabled)` kept its rule in step 1 (Prototypes a bar item only while Learn is off; `drawerProtos` the other half); step 6 removed both (`phoneDestinations(pins)`).
- An app can be pinned only when it opens a screen of the page; Browser extension, Usage time, Memories and the Android apps get `pinnable` when step 9 and 10 give them a screen.
- Defaults are `on` for every entry (nothing reads it before step 3); icons of the entries without one of their own reuse a close library icon (`globe`, `clockCircle`, `designDoc`, `play`, `shield`, `closeCircle`, `mouseBall`) until step 5 and 10 choose their own.
- The step 1 test also checks the entry against `PARTS`, the plugin `FEATURES`, `usage-beats.mjs` `SURFACES`, the tcli groups of `scripts/tcli.js` and the areas of the test manifest.

**Left for the later steps:** `hue`, `search` and `state`; the `surface` of every app (step 9); Time and Memories as full apps with their own screens and the Browser extension's own page content (step 9: step 8 only gives them their app pages); the real entries of the Android-only apps (step 10: step 8 draws one placeholder row); the bar and the rail read the pins and the on/off choices since step 6, and `state.app` still has no pinned or enabled check; the Kotlin cross-check of the native entries (step 10).

### Built in step 2

**One open app.** `store.mjs` holds `app: { id, target } | null` and no longer `learnOpen`, `protoOpen`, `mindmapOpen`, `mailOpen` (the Mail page's flag, added in v2.252.0) or `learnTarget`, `protoTarget`, `mailTarget`. `id` is a registry id (`learn`, `protos`, `mail`, `maps`); `target` is what the app opens on, taken once and cleared by the app (`clearAppTarget`): Learn `{ view, seq }`, Prototypes `{ id, screen, seq }`, Mail `{ id, seq }`, the mind maps none. `protoViewer` stays a flag of its own (the open viewer inside the Prototypes page; the back layer reads it). Settings and T-Attention are core screens with their own flags (`settingsOpen`, `attention.open`) and are not in `state.app`; they still take precedence over the app in `railView` and `phoneView`.

- **Doors.** `store.mjs` has `openApp(id, target)` and `closeApp(id)` (methods of the store, unit tested in `test/h5-store.test.js`) and the helpers `isApp(state, id)`, `appTarget(state, id)`, `clearAppTarget(ui, id)`. `openApp` closes the app that is open through its own close action (`APP_CLOSE_ACTIONS`: `closeLearn`, `closePrototypes`, `closeMail`, `closeMindmaps`; the last flushes a waiting save and fades the view out) and then sets the new `app`; asked for the open app it only takes a new `target` (none: nothing changes, as `openLearn()` did). `ui.actions.openLearn`, `openPrototypes`, `openMail`, `openMindmaps` and their close twins stay in `h5.js` as wrappers of these; so do the deep links and the Listen dock (`openLearn('listen')` sets the target of the open Learn).
- **Read in.** `columns.mjs` (`railView({ settingsOpen, app, columns })`, `phoneView({ settingsOpen, attentionOpen, app })`; Mail is a dialog, so it leaves the highlighted item as it is), `BottomNav.jsx` (`choosePhoneView`), `Columns.jsx` (the rail's choose), `DrawerGestures.jsx`, `lazy-screens.jsx` (`isOpen` of the three screens), `App.jsx` (`OPEN_APPS` draws Learn, Prototypes and Mail through `appScreen(id)` of `apps-screens.jsx`; each stays mounted after its first opening, for its fade out), `entry.jsx` (the back layers of a computer), `Learn.jsx`, `Prototypes.jsx`, `Mail.jsx`, `Notice.jsx`, `MouseBall.jsx`, `usage-beats.mjs`, `usage-recorder.mjs`. The mind maps keep their script path (`ui.actions.openMindmaps` mounts the view, then `openApp('maps')`; the Columns view's Mind maps tab is a tab of that view and sets no `app`).
- **What changed for a person: one case.** Two apps used to be open together only through a path that did not close the other: Learn opened by the Listen dock (or a `?learn=` link) while Prototypes or the mind maps were open, on a computer; the Learn page lay over the other and closing it showed the other again. Now opening Learn closes it, as every other way to open an app already did (the phone bar, the rail, `openPrototypes` closing Learn). The Listen sound is the dock's and the Listen chunk's, not the page's, so it keeps playing as before.
- **Tests.** `test/h5-store.test.js` (open, switch, close, target, again, clear), `test/h5-columns.test.js` (`railView`, `phoneView` with `app`), `test/h5-usage-beats.test.js`, `test/h5-usage-track.test.js`, `test/apps-registry.test.js` (the store has no `<name>Open` flag of an app and `h5.js` names none; each wrapper opens its app). The Learn and bottom-nav browser scripts read `learnOpen` and `mindmapOpen` through `state.app` (two helpers); nothing else of them changed.

### Built in step 3

Which apps are on, and which are pinned, are kept on the server; the bar and the rail do not read them yet (step 6).

- **Service and routes** (`services/apps-enabled.js`, `routes/apps.js`): `GET /api/apps?platform=` lists the registry entries that have a screen on the platform (core ones too, always on) with `on`, `can_disable`, `pinnable`, `pinned` and `pins` (`order`, `bar` the first pin, `rail` the first three); `PUT /api/apps/:id` takes exactly one of `{ on }` or `{ pinned, replace? }`. Errors carry a code: `APP_CORE` (400, a core app cannot be turned off), `APP_UNKNOWN` (404), `APP_NOT_PINNABLE` (400), `APP_OFF` (409, pin an app that is off), `APP_PINS_FULL` (409 with `pins`, unless `replace` names the pin to drop), `VALIDATION_FAILED`.
- **Stored** as `apps_enabled_v1` `{ apps: { <id>: { on, at, by } } }`, the settings sync group `apps-enabled` (a core group: the write goes to the main engine once one is marked; a write that names `pinned` is not core). Merge per app by the later `at` (tie: the greater `by`); without a main engine an engine that holds a newer entry sends the merge back (`aheadOfSync`); a null from a peer never clears the list. A choice equal to the registry's default writes nothing. An id this engine does not know is kept and sent on, and counts as on.
- **Pins** are the shared page state key `h5-apps-pinned` (`{ <id>: +ms | -ms }`, `FLAT_SIGNED_MAPS` in `services/page-state-merge.js`; "Pins" in [shared-page-state.md](shared-page-state.md)). The pins in order of their time are one list: the phone bar shows the first, the rail the first three; only an app that is on, is `pinnable` and has a screen counts.
- **Learn** is one choice in two rows: the app `learn` of `apps_enabled_v1` and `learn_enabled_v1` (the older engines' twin). A change of either, here or from the sync, writes the other (`setLearn`); an engine whose list has no `learn` entry reads the twin's "off" as an entry made at time 0, which any real choice beats. Tests: `test/apps-enabled.test.js` (also through a pair of engines, one of them older).
- **Manage apps** is a page of the Plugin market group (`AppsManage.jsx`, `apps-manage.mjs`; part `apps-manage` of `PARTS`, page id `apps`), opened by the row "Manage apps" above the tabs, by search and by `openSettings('apps-manage')`. One row per app (not the core entries): icon, name, one line, a switch; an app pinned shows "Pinned to the bar" or "Pinned to the rail", read only (pinning is done in All apps, step 5). It locks like the other shared parts while the main engine cannot be reached, and names the linked engines that answer 404 (they ignore the list). Turning Learn off also takes Learn from the bar and the rail at once (`ui.actions.setLearnEnabled`); an app that is off keeps its data and its tcli commands.

**Decided where the plan was silent (step 3):**

- Manage apps sits in the Plugin market group today, because the Settings home with an Apps group does not exist yet; it moves with that step.
- The pins live in the page state, not in `apps_enabled_v1`, so the row has one merge rule and the pin order is a time order; pin and unpin by the page waits for step 5.
- Nothing is hidden from the bar or rail for an app that is off, except Learn (which already followed its own switch).
- Android-only entries are stored and listed only for `platform=android`.
- The server messages keep English texts without the app's title (the page names the app in its row).

### Built in step 4

The search and command bar (`scripts/h5-shell/CommandBar.jsx`, a lazy chunk `screen-command`; `command-index.mjs` is pure data; `CommandGestures.jsx` and `command-pull.mjs` are the pull down; `apps-recent.mjs` keeps Recent apps). Test: `test/command-index.test.js`, `scripts/test-h5-command-browser.cjs` (390 and 1440, reduced motion too).

- **Three ways in.** The search icon of the session header (`#h5-search`, a 44px target named "Search"; it steps aside on a phone narrower than 360px and in the collapsed header of the typing keyboard); Ctrl+K or Cmd+K (computer; it also closes the bar; in a column of the multi-column view the key keeps its old job, the task list's search, because a column has no bar); and on a phone a pull down that starts on the session header.
- **The pull down.** The hint is a pill that reads like the field, with "Pull down to search" and then, past 80px, "Release to search"; it comes down from above the top edge following the finger at 3/4 speed (`transform` and `opacity` only). A let-go past 80px or a quick flick opens the bar; anything less sends the hint back (at once with reduced motion). It uses `claimGesture` of `sheet-drag.mjs` (the first 6px decide; sideways and upward stay the page's). It starts only on `#h5-app .h5-header`, never inside the terminal (the terminal's scroll is its own), and is off on the wide layout and in a pane, while the drawer, any dialog or sheet or the switcher is open, while another page (Settings, T-Attention, an app) is shown, while the on-screen keyboard is up, with a pointer, while a task row is lifted, and on the mouse handle and ball. **A claimed gesture lets the end event through** (`CommandGestures.jsx`, `DrawerGestures.jsx`, `BarGestures.jsx`): it keeps stopping `touchmove` (the terminal and the page do not see the drag) and keeps `preventDefault` on `touchend` (no click after the drag), but does not stop `touchend` or `touchcancel`, so the control under the finger is released and its ripple ends. Covered in `scripts/test-h5-command-browser.cjs`, `scripts/test-h5-phone-layout-browser.cjs` and `scripts/test-h5-needs-sheet-browser.cjs`.
- **The bar.** A phone: a full-screen page that slides in from the top (`MotionSlide`), with back, the field and clear. Computer: a 640px dialog under the top edge (`MotionFade`). Arrows, Home, End and Enter work, Escape closes (the back button closes it on a phone, as for any dialog), and the field has the focus when it is up. Typing never animates.
- **What is searched: names and titles only.** Apps (their title, older ids and the registry's one line, in the language of the page and in English), the titles of sessions and tasks the page knows (the recent sessions of every device and the lists of the task list that are loaded; the bar does not load more, so it does not disturb the drawer's search), and the words of the settings (`settings-search.mjs`, up to six, shown as "Settings" with the part to open). Never terminal output, note text, mind map text, drafts or mail. Results are grouped: Apps (on), Sessions, Tasks, Settings, then "Turned off". The apps that are off come last, marked "Off"; Enter turns the app on (`PUT /api/apps/<id>`, the same as Manage apps) and opens it. A result opens through the existing doors: `openMindmaps`, `openLearn`, `openPrototypes`, `openMail`, `openSettings(id)` for an app without a page of its own (Browser extension, Usage time, Memories) and `openRow` for a session or task; it first leaves the page that is open (Settings, T-Attention, an app, the columns view).
- **Apps with no page of their own** (`screen: 'none'`: Browser extension, Usage time, Memories): a tap or Enter opens their settings page through `openSettings` (the plugin page `plugin:feature:browser`, the part `usage-time`, the part `usage-memories`; `settingsIdOf` in `command-index.mjs`), after leaving the page that is open. Covered in `scripts/test-h5-command-browser.cjs`.
- **Icons.** The Mail icons are drawn by `mail-icons.mjs`, which adds them to `DRAWN`; every file that draws registry icons (`CommandBar.jsx`, `AppsManage.jsx`, `BottomNav.jsx`, `Columns.jsx`) imports it, and `test/apps-registry.test.js` checks that each registry icon resolves in each of those files (the Mail tile was an empty square before).
- **Mind maps are not searched by title.** The list of maps is `GET <engine>/api/mindmaps`, and no door opens one map without loading the mind map script; the bar would have to load that script for a list, or open the Mind maps page and not the map. The app Mind maps itself is found. (The recommendation of open point 2 said "maps"; this is the one part of it that waits.)
- **Empty state.** "Recent apps" (the four newest apps that are on) and "All apps", a grid of the apps that are on. Recent apps are the shared page state key `h5-apps-recent` (a map `{ <app id>: ms }`, merged per app by the later time; "Recent apps" in [shared-page-state.md](shared-page-state.md)): an app is noted when it comes to the front, on every device, so the list is the same everywhere.
- **Cmd/Ctrl+K changed.** It used to put the cursor in the task list's search (the "Quick switcher" of the interaction pass). The bar does that job and more; the list's own field is one click away, and its arrow-key navigation stays.
- **Left for step 5: built** (see "Built in step 5"): the All apps page with pin and unpin and Add apps, the result menu, "Jump back to" and the suggestion in the empty state. **Still left:** a suggestion "New mind map" (no door creates a map outside the Mind maps view) and the matching Android-only apps (step 10).


### Built in step 5

All apps, the app menus and pin and unpin. The bar and the rail do **not** read the pins yet (step 6); `BottomNav.jsx` and `Columns.jsx` are untouched.

- **The page** (`AllApps.jsx`, a lazy chunk `screen-all-apps`; `state.allApps = { seq }`, doors `ui.actions.openAllApps()` and `closeAllApps()` in `entry.jsx`, drawn by `App.jsx` through `AllAppsScreen` of `lazy-screens.jsx`). A MUI Dialog, as the search bar and Mail are: **full screen on a phone** (a back arrow; the phone's back button and Escape close it through `back.mjs` like any dialog) and a **centred 720 px dialog on a computer**, so it needs no room beside the rail. Opened by "All apps ›" and the All apps tile of the bar's empty state and by the row "All apps" of Manage apps (`#h5-apps-manage-all`, over Settings).
- **The grid** is the apps that are on (`appRows` of `command-index.mjs` over `GET /api/apps`; the registry's apps with a screen on the page, never the core entries), in the registry's order, each tile an icon over its name. A pinned app has the mark "Pinned app". Under the grid: the hint "Pinned: 1 on the phone bar, 3 on the rail" and one line on how to open the menu ("Touch and hold an app for its menu", or "Right click ..." with a mouse). An older engine without the list shows every app as on and says "The apps could not be read.". **Add apps** is the last tile (a dashed icon, the number of apps that are off): it opens a second dialog with the apps that are off, each with **Turn on** (`PUT /api/apps/<id> { on: true }`, the same call as Manage apps; the tile joins the grid at once), a text button "Open the plugin market" (Settings, the Plugin market page) and the sentence of Manage apps about data and tcli.
- **A tap** opens the app through its door (`app-open.mjs`: `openMindmaps`, `openLearn`, `openPrototypes`, `openMail`, and `openSettings(settingsIdOf(entry))` for an app with `screen: 'none'`), after the page and the page that is open under it have closed; the open is noted for Recent apps.
- **The menu** (`AppMenu.jsx`, one MUI Menu for the tile and for a result row; `menuItems` of `all-apps-model.mjs`): Open, **Pin to bar** (phone) or **Pin to rail** (wide) or Unpin, App settings (only for an app that has a page and settings of its own: Learn, Mail; an app that opens its settings has them in Open), Turn off (not for an app that cannot be turned off, `can_disable`). An app that is off has Turn on and its settings. Opened by touch and hold (500 ms, `usePressMenu`, built as the terminal width button's), a right click, the **⋯ button** (a mouse and the keyboard: hidden in touch mode, shown on hover and focus) and, in the bar, **Cmd or Ctrl+P** on the selected row. A long press never opens the app (the lift's click is taken); every menu item is a 44 px target.
- **Pin, unpin, turn off run at once with an Undo capsule** (`apps-actions.mjs` with the plans of `all-apps-model.mjs`; "Deleting and undo"). The pins are one list in the order of their pin time (step 3): the phone bar shows the first, the rail the first three. So a pin asks for a place:
  - **Wide, room (fewer than three pins):** one request. **Wide, full:** one request `{ pinned: true, replace: <oldest pin> }`; the capsule says "Pinned Mail to the rail, replacing Mind maps".
  - **Phone:** the bar has one place and shows the *first* pin, so the app must come first. No pins: one request. Otherwise the app on the bar is dropped ("Pinned Mind maps to the bar, replacing Learn"), and the other pins stay behind the new one (the page unpins the old pins and pins the new one, then the rest, so their times are in the right order). An app pinned already but not first moves to the front, and nothing is dropped.
  - A refusal `APP_PINS_FULL` with `pins` (another device pinned meanwhile) is planned again once with the pins it names; other errors (`APP_OFF`, `APP_NOT_PINNABLE`) are said as "Failed: ..." with no Undo.
  - **Undo** reads `GET /api/apps` again and puts the list back as it was, in its order (also from a capsule whose page is gone). Unpin: "Unpinned Learn", Undo pins it in its old place. Turn off: "Learn turned off", Undo turns it on; the app keeps its data and its pin record (a pinned app that is off does not count until it is on again). Turning Learn on or off also moves the page's Learn switch (`setLearnEnabled`).
- **The search bar** (`CommandBar.jsx`). Empty state, in the order of the arrow keys: Recent apps; **All apps** (the grid with an All apps tile at its end and the link "All apps ›" in the heading, both open the page); **Jump back to** (up to three sessions that wait for the person, then ones that run, from `state.terminalActivity` and the session titles the bar already holds; never the shown session, and a session with no title is not offered; `jumpBack` of `command-index.mjs`); **Suggestions** (New session when a task is shown, else New task: `addSession` and `openNewTask`). Result rows of an app, and the tiles of the empty state, have the menu and the mark; session, task and setting rows keep Open only. Pin and Turn off from a result keep the bar open (the row's mark and its group follow the new answer) and show the capsule.
- **Tests.** `test/h5-apps-pin.test.js` (tiles, menu items, the plans for every place, the actions against a made-up engine with the server's rules, jump back and the suggestion), `scripts/test-h5-apps-browser.cjs` (390 and 1440, reduced motion: grid, mark, long press, pin onto a full place with `replace` and Undo, the phone's replace of the bar, unpin, turn off, Add apps, an app with no page opening its settings, the bar's link, tile, menu, Cmd+P), the Manage apps script (the row), the phone-targets script (All apps, Add apps and the bar's empty state are 44 px targets), `test/command-index.test.js` (the new empty state).

**Decided where the plan was silent (step 5):**

- **Where it lives:** a dialog (full screen on a phone, 720 px on a computer), not a page area beside the rail: the rail and the bar stay as they are until step 6, and every other page that opens over the layout is a dialog.
- **Which pin drops out.** The plan says "the pin that would drop out of the visible place". On the wide rail that is the oldest of the three; on the phone it is the app that is on the bar. Both are `order[0]`, so "replace the oldest pin" is one rule.
- **No new key.** Pins and Recent apps are the keys of step 3 and 4; nothing is added to `shared-page-state.md`.
- **The mark reads "Pinned app", not "Pinned".** The dictionary is keyed by the English text and "Pinned" already means a pinned plugin version in Chinese; the hint keeps the plan's words.
- **Turn off has an Undo capsule** (the plan lists Turn off in the menu; "Deleting and undo" prefers Undo to a question for what can be put back, and it can).
- **App settings** is shown only for apps with a page and settings; for the others Open already leads to their settings.
- **Preload:** the chunk is asked for when the pointer or a finger comes to the bar's All apps link or tile or the Manage apps row.
- **Suggestions:** only New session (or New task). "New mind map" is left out: a map is made inside the Mind maps view, which has no door for it (`ui.actions.openMindmaps` only opens the list); adding one is new plumbing in the mind map script.
- **Phone targets.** The ⋯ button is hidden in touch mode (touch and hold is the way); in the bar a row is a listbox option with no tab stop, so the keyboard's way to the menu is Cmd or Ctrl+P.

**Left for step 6 and later (step 6 did the bar, the rail and the notice):** "Add apps" lists no market (the market is plugins, one tap away through "Open the plugin market"); the Android-only apps (step 10); "Not opened in 30 days" (step 11).

### Built in step 6

The bar and the rail show the core and the pinned apps (T-Attention task 364). What was built, and where it differs from the plan above:

- **Pins reach the bar through `state.appPins`** (`apps-nav.mjs`, started by `entry.jsx` for the top page, not a pane; a first-screen module, so `shell-core.mjs` names it). The live source is the shared page state key `h5-apps-pinned` (read at once from its mirror in this browser, and on every sync change, so a pin made on another device or engine shows within a moment), then `GET /api/apps` (`pins.order`: only apps that are on, pinnable and have a screen here; read at start, when the page is shown again and every 60 s). Every answer that All apps, the app menu, the search bar and Manage apps already fetch goes through `ui.actions.setAppsData`, so a pin or an unpin shows on the bar **at once**, with no extra read. An older engine with no pins in its answer keeps what the page state has.
- **The rail** (`railDestinations(canColumns, pins)`, `NavRail` in `Columns.jsx`): Sessions, Columns (wide only), Attention, a divider, the first three pins in the order of the pin time, Update and Settings at the bottom; no divider without a pin. **The phone bar** (`phoneDestinations(pins)`, `BottomNav.jsx`): Sessions, Attention, the first pin, Settings: four items, three without a pin. Mind maps, Learn, Prototypes and Mail are no longer in a fixed list; each keeps its DOM ids (`#h5-nav-maps`, `#h5-bnav-learn`, `#h5-bnav-protos`, `#h5-nav-mail`, ...), and the core ids are unchanged. The registry stays the one source (`pinnedItem(id, place)` gives an app's item, `navigation(place)` the core only); `lib/apps-registry.mjs` now checks that an app has an item exactly when it is pinnable, and Mail got an item (it was the one pinnable app without one). An app that is off, or has no screen on the platform, is not in `pins.order`, so it does not show; Learn also goes at once with its "English learning" switch (`visiblePins`), before the answer.
- **`drawerProtos` and the drawer row `#h5-tasks-protos` are gone.** The drawer of a narrow pane keeps its Mind maps and Settings rows. `choosePhoneView` and the rail open and close an app through the shared `APP_DOORS` / `APP_CLOSERS` (`app-doors.mjs`, also used by the search bar), instead of one branch per app.
- **The first pin is seeded on the server, once per person** (decision 3; `services/apps-enabled.js`: `ensureSeeded`, `seedChoice`). While the pins map of the shared page state has no entry at all and the marker `h5-apps-seeded` is missing, the one of Mind maps, Learn (only if it is on) and Prototypes with the most `usage_time` page seconds in the last 30 days is pinned; Mind maps on a tie and with no data. The pin and the marker are written in **one** page state change, at a fixed time (`SEED_AT = 1`), so two engines that seed the same app write the same version and any real pin or unpin of the person is later and wins. The marker is a key of the shared page state, so every engine and device sees it, it is carried by the page state sync with no new `system_state` key, and a person who later unpins everything is not seeded again (the marker stays). Where a main engine is marked (`services/main-engine.js`), only it seeds; the others wait for its change to arrive. It happens at the first `GET /api/apps` or the first pin or unpin (the pin change seeds first, so unpinning the seeded app is not undone). Because the seed is a page state write, it appears on the page through the same sync as any pin.
- **The one-time notice "The bar has changed"** (`apps-nav.mjs`; text in `i18n-zh-ui.js`): a notice with the title "The bar has changed", a message that names the pinned app (on the wide layout the apps of the rail) and where the old ones went ("Mind maps is on the bar. Learn and Prototypes are in search and All apps."), and the action "Open All apps". It is shown once per person: the key `h5-bar-notice` is in the shared page state, so the other devices stay quiet once one has shown it. **Only people who had the old bar get it**: the server marks the seed `migrated` when the person already had recent sessions in the shared page state or any `usage_time` row, and `fresh` otherwise (a new install sees the new bar from its start); `GET /api/apps` returns it as `seeded`, and the notice is shown only for `migrated`. It waits for a quiet moment (about 2.5 s after the answer, and while a dialog, the drawer, a sheet, the search bar, All apps, Settings, T-Attention or any other notice is open), so it never stands on the Needs you tip: `maybeTip` in `needs-sheet-state.mjs` waits while a notice is shown, and the notice waits while any notice is shown, so they take turns. It stays 20 s.
- **Unchanged.** Touch targets are 44px (the bar items are at least 44px wide and 56px high), the Attention count badge and the hidden `#h5-bnav-needs` work as before, Back is unchanged (each app is still a back layer).
- **Decided where the plan was silent.** (1) The live source is the page state plus the answers that All apps and the search bar already fetch, not a new poll of its own. (2) Mail got a rail and bar item because it is pinnable, so the rule "pinnable means it has an item" holds; it is a dialog, so it is never the current item. (3) The seed is server side, in the same change as its marker, with a fixed pin time; "per person, not per device" is carried by the shared page state. (4) "Had the old bar" is decided on the server from recent sessions or usage rows (a person who never used the page has neither). (5) Where there is no pin, the notice says where everything is (the apps are in search and All apps). (6) With Learn off, a pinned Learn does not show and the next pin takes its place on the bar.
- **Tests.** `test/apps-registry.test.js`, `test/h5-columns.test.js` (the new lists), `test/apps-enabled.test.js` (the seed: one seed, use-based choice, Learn off, no re-seed after unpin-all, two engines through sync), `test/apps-nav.test.js` (the pure parts and `startAppsNav`), `scripts/test-h5-bar-pins-browser.cjs` (the bar with and without a pin, a pin from All apps at once, an unpin, another device, an app turned off, the notice once and not again, the rail with three pins and a fourth waiting), and the bottom-nav, nav-rail, columns-rail, Prototypes, phone-targets, Learn and mind map scripts, which now set the pins they expect.

**Left for the later steps:** the Kotlin cross-check of the native entries (step 10); a pinned app is not checked against `state.app` when a link opens an app that is not pinned (it opens, and the bar shows no item for it).

### Built in step 7

**The Needs you sheet** (T-Attention task 359; the full description is "The Needs you sheet" in [page-attention.md](page-attention.md)). What was built, and where it differs from the plan above:

- **Files.** `NeedsSheet.jsx` and `screen-needs.jsx` (the lazy chunk, opened by the store flag `needsOpen`), `NeedsList.jsx` (the list, shared by the phone sheet and the wide side sheet), `attention-actions.jsx` (`useRowActions` and `RejectDialog`, moved out of `Attention.jsx`, so the sheet and the T-Attention page send the same requests and show the same notices and Undo), `BarGestures.jsx` (the swipe), `needs-model.mjs` (pure decisions), `needs-sheet-state.mjs` (`openNeeds`, `closeNeeds`, `toggleNeeds`, the shortcut, the tip) and, in `sheet-drag.mjs` and `BottomSheet.jsx`, the second stop (`stops`).
- **Start.** The finger must land on the bar's own area (not the home-gesture strip under it) while no modal, sheet, menu, drawer or modal page is open; the bar is `touch-action: none`. Down and sideways moves stay the bar's own. A let-go near the bar closes it again (the same close distance as a sheet); a quick flick up, or a swipe that has come most of the way to the half stop, opens it at half.
- **Two stops** (half 56% of the screen, full up to 40px below the top). The sheet follows the finger from the bar; the let-go picks half, full or closed by position and speed (`releaseStops`).
- **Wide.** A 400px side sheet from the right, opened by Cmd or Ctrl+Shift+Y and by a click on the red count of the rail's Attention item; the item itself still opens the page. The side sheet and T-Attention's panel (or the file viewer) take turns.
- **No voice note row.** The plan listed "New task and Voice note" at the bottom; the footer has New task only (a voice note has no entry point in the page yet).
- **Answer is Handled.** A question has no one-tap answer in T-Attention, so its row has Handled (T-Attention's own action) and Open session; browser requests keep their answer buttons through their card.
- **A non-gesture way.** A hidden button in the bar (`#h5-bnav-needs`), shown as a chip while it has the keyboard focus, and the shortcut on a computer.
- **The tip** ("Swipe up on the bar for what needs you") is a feedback capsule on a phone, shown once the first count is there and no dialog or drawer is open; it is remembered in the shared page state key `h5-needs-tip` ("Key audit" in [shared-page-state.md](shared-page-state.md)), also set when the sheet is opened.
- **Tests.** `test/needs-sheet-model.test.js` and `scripts/test-h5-needs-sheet-browser.cjs` (area `needs-sheet` of `scripts/test-manifest.js`).

### Built in step 8

**The new Settings home** (T-Attention task 365; the old group ids, the parts and their tabs are in [page-files-and-settings.md](page-files-and-settings.md) and [linked-device-settings.md](linked-device-settings.md)). What was built, and where it differs from the plan above:

- **Files.** `settings-groups.mjs` (new: the four sections and the 14 group pages as data), `settings-home-model.mjs` (new: the rows of the Apps section), `AppPage.jsx` (new: the page of an app), `PluginParts.jsx` (new: the renderer of a part, moved out of `PluginPage.jsx`), `VersionUpdates.jsx` (new), `page-scope.mjs` (new), `plugin-pages.mjs` (new: lets a home row push a page onto the stack of the Plugins and market group), and changes to `Settings.jsx` (the home and its list), `settings-target.mjs` (ids and aliases), `settings-tabs.mjs` (the parts table), `settings-search.mjs`, `Form.jsx` (`Group`), `DeviceTarget.jsx`, `Engines.jsx` (split in Engines, Connection details and Environment), `SettingsGroups.jsx` (New sessions, Translation and voice input, Keys and storage), `AppsGroup.jsx` (Phone and Mac apps), `UsageData.jsx` and `UsageTime.jsx` (Usage recording), `PluginMarketGroup.jsx` (Plugins and market) and `command-index.mjs` (`settingsIdOf`). `lib/apps-registry.mjs` points each app's `settings.group` and `page` to its page `app:<id>`; `services/usage-time.js` adds `surfaces` (seconds per surface) to `GET /api/usage-time/summary` for "Your use" and the order of the home's app rows.
- **The home.** A list under four subheaders. The group rows open a group page (a `Group`, always mounted while Settings is open); the page rows (T-Attention, Manage apps, the apps) open a page over the home through the same stack as a plugin's page. The Shared / device tab row is drawn only inside the pages that hold parts of both kinds (Engines, Account and security, Plugins and market, Connection details); the other pages have a fixed kind (`kind` in `settings-groups.mjs`) given to their parts through `PageScope`, so no tab row is needed there. A page that holds nothing of the chosen tab says so ("These settings belong to each device. Choose a device above.").
- **The Apps section.** Manage apps, then the apps that are on (at most 5: pinned first, then most used in the last 30 days by `usage_time`, then the registry order), "All apps (n)" when more are on (it opens All apps), one quiet "Android-only apps" line on an Android phone's list, and Plugins and market. Each app row says "On", "On · Pinned to the bar" or "On · Pinned to the rail". The rows read again when a page over the home closes.
- **An app's page** (`AppPage.jsx`, id `app:<registry id>`, the registry gives title, icon and line): header, On (hidden for an app that cannot be turned off), Pin (the switch of `apps-actions.mjs`, with the Undo capsule), Settings (its parts through `Part`), Agent sessions (a line `tcli <group> help`, only for an app with a `tcli` group), This device (its device parts), Your use (this week and 30 days of the app's `surface`; left out when recording is off or the app has no surface) and a text button "Turn off <app>" with the Undo capsule. Browser extension, Memories and Usage time have such pages too; their `settingsIdOf` and the All apps menu open them.
- **Usage data.** Buttons, the recording switches and the store move to Advanced › Usage recording (the recording does not stop when an app is off). The Time view is the content of Usage time's page and the Memories view and digest the content of Memories' page; step 9 makes them full apps.
- **Old ids.** Every id of before keeps working: the group ids and aliases (`ALIASES` in `settings-target.mjs`, listed in `OLD_IDS`), every part id, `plugin:feature:<app>`, `feature:<app>` and `plugin:<name>`; `test/settings-target.test.js` resolves each of them to an existing group and part.

**Decided where the plan was silent.**

- Environment is a group page of its own (Advanced), and the old `connection` id opens Engines (its first part, the device list); the one-way and remote parts opened by `remote`, `connect` and `advanced` go to Connection details.
- Account and security keeps the Shared / device tab row because the alerts about new devices are shared and the rest is per device.
- Skip rules and VPN (cards that had moved into the Android app) open the Android app part of Phone and Mac apps.
- Version and updates is one new part (`version-info`: the version and a check for updates), because the old Info group held the version only as a line of the device card.
- An app that is off still has its page and its row in Manage apps, but not a row of the home's Apps section.
- The path the agents and the Chrome side panel tell the person for pairing is now "Settings → Apps → Browser extension" (the `browser` skill, `BROWSER_NOT_CONNECTED`, the side panel, README), and "Agent skills" is under "Settings → New sessions" in README.

**Left for later:** the real entries of Android-only apps (step 10), the full apps of Time and Memories (done in step 9), the usage suggestions (step 11).

### Built in step 9

**Usage time, Memories and Browser extension as apps** (T-Attention task 367). What was built, and where it differs from the plan above:

- **Two screens.** Usage time and Memories are apps with a screen: registry `screen: 'lazy'`, `page: 'usage-time'` and `'memories'`, `pinnable: true`, `surface: 'usage-time'` and `'memories'`, and, by the rule of step 6 (a pinnable app has an item), a `nav` with the ids `h5-nav-usage-time` / `h5-bnav-usage-time` and `h5-nav-memories` / `h5-bnav-memories`, so a pin puts them on the bar or the rail like Mail (a dialog over the page, never the current item). New files: `AppSheet.jsx` (the frame), `UsageTimeApp.jsx` (`UsageTimePage`: the existing `UsageTime` view with `only="view"`), `MemoriesApp.jsx` (`MemoriesPage`: the existing `UsageMemories` view with the digest, its switch, Export and Clear) and the two lazy chunks `screen-usage-time.jsx` and `screen-memories.jsx` (`UsageTimeScreen` and `MemoriesScreen` of `lazy-screens.jsx`, `appScreen` of `apps-screens.jsx`). The views are the components of step 8, not redrawn. Doors: `ui.actions.openUsageTime` / `closeUsageTime` and `openMemories` / `closeMemories` (`h5.js`, over `state.app`), named in `APP_DOORS` and `APP_CLOSERS` of `app-doors.mjs` (shared by the bar, the rail and the search bar; `command-index.mjs` re-exports them) and in `APP_CLOSE_ACTIONS` of `store.mjs`, so All apps, the search and command bar, its Recent apps, the ⋯ menu, Enter and a pinned item of the bar or the rail open them (`openApp` of `app-open.mjs`, `choosePhoneView`, and `NavRail` of `Columns.jsx`, which now takes every door of `APP_DOORS` but the mind maps'). `App.jsx` draws them from `OPEN_APPS`.
- **The frame.** A MUI Dialog like Mail's: full screen on a phone (a back arrow; the phone's back button and Escape close it through `back.mjs`), a 960 px by 820 px dialog on a computer (a close icon). The header has the name and one action, **App settings** (a gear, `#h5-<id>-settings`, a 44 px target), which leaves the app (`openAppSettings` of `app-open.mjs`) and opens the app's page `app:<id>` of the Settings home. The body is the existing view in a column of cards.
- **Their pages in Settings.** The page of Usage time holds its On switch, Pin, a card "Time" with a short line, the sentence "The recording switches are in Settings › Advanced › Usage recording. Recording goes on when the app is off." with a button to that page and **Open Usage time**, and "Your use". The page of Memories holds a card with **Open Memories** and a note that the digest switch, Export and Clear are in the app. The parts `usage-time`, `usage-memories` and `usage-digest` keep their ids, so the Settings search and every old link still land on the page. Neither page draws the view a second time.
- **Browser extension** stays a settings-only app (`screen: 'none'`, `pinnable: false`): a tap in All apps or the search opens its page `app:browser` (`settingsIdOf`), the ⋯ menu's Open does the same, and the registry, `settingsIdOf` and All apps agree (a test names it as the one entry with no screen).
- **Aliases.** `feature:browser`, `feature:learn` and the `plugin:feature:*` forms are the registry's `aliases.settings`; `settingsTarget` (`settings-target.mjs`) answers each with the page `app:<id>` (`test/settings-target.test.js` lists them), as `plugin-pages.mjs` does for the plugin pages. The ids of the market catalogue (`plugin-catalog.mjs`) are rows of the market, not links, and stay.
- **Surfaces from the registry.** `SURFACES` is exported by `lib/apps-registry.mjs` (the `surface` of each entry once, in the registry's order, then `other`); `usage-beats.mjs` (the page) and `services/usage-time.js` (the server, through `require()` of the ESM file as `services/apps-enabled.js` does) use it, and `surfaceOf` names the open app by its entry's `surface` (Learn, Prototypes, Mail, Usage time, Memories; Mind maps by their own rule: they are a view of the columns too). The names of before are unchanged, so stored data stays valid; Prototypes and Mail, which were `other`, now have `protos` and `mail`, and the new apps `usage-time` and `memories`. `GET /api/usage-time/summary` and `/day` list every surface. An older linked engine does not know the new names and skips those rows when they sync (`usage-time-sync.js`): only their share of the time is missing there. `test/apps-registry.test.js` checks that no file keeps a list of its own.
- **Recording and the off switch.** The recording stays in Advanced › Usage recording and does not depend on an app: `surfaceOf` and the sender never read `apps_enabled_v1`. Turning an app off hides it from All apps, the search and the rows of the home; its data and its time stay (`scripts/test-h5-apps-browser.cjs` checks that no request touches the recording settings).
- **Opening a session from the views.** `openTarget` of `usage-time-model.mjs` (a session or task of a time row or a memory) and the digest's "Open the N tasks" first close the open app as well as Settings (`leaveToSessions`).
- **Tests.** `test/h5-usage-beats.test.js` (the surface of each open app), `test/usage-time.test.js` (every surface of the registry in the summary), `test/apps-registry.test.js` (surfaces, doors, one settings-only app), `test/settings-target.test.js` (the aliases), `test/command-index.test.js`, `test/page-bundles.test.js` (two chunks); browser: `test-h5-usage-time-browser.cjs` (the apps, the header, the beats of an open app), `test-h5-usage-time-e2e-browser.cjs` (the real server takes the new surfaces and refuses an unknown one), `test-h5-apps-browser.cjs` (open from All apps, back, App settings, turn off with recording unchanged), `test-h5-command-browser.cjs` (open from the bar on a phone and a computer), `test-h5-settings-layout-browser.cjs`, `test-h5-phone-targets-browser.cjs` (two more screens).

**Decided where the plan was silent (step 9):**

- **A dialog, not a page beside the rail,** as Mail and All apps are: a person on a computer keeps the rail and the Sessions behind; Back and Escape return to Sessions (the screens that opened them closed first).
- **The settings are not drawn twice.** The step 8 page held the Time view and the Memories view as its content; the apps now hold them, and their pages hold the way in and where the rest went. The digest switch is a setting that lives in the Memories app (it sits with the digest it controls), which the page says.
- **Prototypes and Mail get surfaces too** (the plan says the Time data names every app); both were counted as `other` before.
- **No check of "on" in the doors.** As for the other apps, an app that is off is hidden from the lists; a link or a stale tab that opens it still shows it (the plan's "a link to an app that is off opens it in All apps with Turn on" is not built for any app yet).
- **No new key.** Nothing is added to the shared page state or the server keys; the apps use `state.app` and the keys of steps 3 and 4.

**Left for later:** the Android-only apps (step 10); "Not opened in 30 days" and the update notice (step 11); a link `/h5?usage-time=1`.
