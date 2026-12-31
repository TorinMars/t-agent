# Apps and navigation: a small core and a registry of apps

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Built (2026-12-11), layout C chosen, all eleven migration steps built (the registry, one open app, enable and pin on the server, the search and command bar, All apps, the bar and rail with pins, the Needs you sheet, the Settings home, Usage time and Memories as apps, the Android-only apps, usage suggestions and the gate): a fixed core (Sessions, T-Attention, Settings) and an app registry; the user's decisions, the inventory of every feature and its entry points, navigation through a search and command bar with pinned apps (one on the phone bar, three on the rail) and an All apps grid, the short Settings home with a page per app, the gestures of the phone (pull down, left edge, swipe up from the bar for a Needs you sheet), the registry and its tests, the server state of enabled and pinned apps, the relation to the plugin market (task 301), the gate for new features, and the eleven releasable migration steps (what each step built is in apps-built-steps-1-5.md and apps-built-steps-6-11.md).

**Since 2026-12-24 a phone has no bottom navigation** (the owner's decision): the same rail is inside its navigation drawer, so what the dated parts of this file say about a phone's bar, its first pin and its swipe is history ("The rail on a phone" in [page-navigation.md](page-navigation.md)).

**Status: Built (2026-12-11), layout C chosen; all 11 steps of the migration are built (1 the registry as data, 2 one open app, 3 enable and pin on the server, 4 the search and command bar, 5 All apps with pin and unpin, 6 the bar and the rail show the core and the pinned apps, 7 the Needs you sheet, 8 the new Settings home, 9 Usage time, Memories and Browser extension as apps, 10 the Android-only apps, 11 usage suggestions and the gate).** What a person sees: a search icon, a pull down, Ctrl/Cmd+K; a rail that lists every enabled app and a phone bar with the first pin and Apps (2026-12-22); a swipe up from the bar, Cmd/Ctrl+Shift+Y; All apps with pin and unpin; the Android-only apps inside the Android app; the marks "Not opened in 30 days" and the notice "New app". The layouts are prototypes: pr-qum5ltrcxl (C, Search first, the chosen one, with the Needs you sheet) and, as the record of the choice, pr-tdj8irj7hf (A, Apps launcher) and pr-cbocnj8tw2 (B, Apps in the drawer). Open them on the Prototypes page (`/h5?proto=<id>`); every screen also lays out at desktop width. Task 347 in T-Attention.

## Decisions (the user, 2026-12-11)

1. **Layout C** (the bar and the rail changed on 2026-12-22, "Navigation (layout C)" below). The bar and the rail held the core and the pinned apps. Apps are reached through the search and command bar (pull down, header icon, Ctrl or Cmd+K) and its empty state: Recent apps, then **All apps**, the grid with pin, unpin and Add apps. No Apps item in the bar.
2. **Pins.** One pinned app on the phone bar (four items), up to three on the wide rail. Pin from All apps (touch and hold, or its menu) and from a search result's menu.
3. **Migration of today's bar.** The one of Mind maps, Learn and Prototypes used most in the last 30 days (`usage_time`) is pinned; the others leave the bar; one notice says where they went.
4. **Usage time is an app** (its Time view). Recording stays in Advanced and keeps running when the app is off.
5. **No plugin apps yet.** The registry holds built-in apps only; plugin apps are a later design with a sandbox.
6. **Swipe up from the phone bar opens T-Attention's Needs you** as a bottom sheet over the current screen ("Gestures of the phone").

## Why

Each new feature has asked for its own place:

- **Navigation.** The rail had eight items (Sessions, Columns, Attention, Mind maps, Prototypes, Learn, Update, Settings; the Columns item and its multi-column view have been removed since, see "Multi-column view removed" in [HANDOFF-archive.md](../HANDOFF-archive.md)); the phone bar is full at five (Sessions, Attention, Mind maps, Learn, Settings), so Prototypes is a drawer row while Learn is on and a bar item while it is off (`drawerProtos`). Every page-sized feature added a store flag (`learnOpen`, `protoOpen`, `mindmapOpen`), branches in `phoneView`, `railView` and `choosePhoneView`, a rail row, a bar id and a lazy screen. MD2 allows three to five bar items.
- **Settings.** 15 groups (10 Shared, 5 device), 61 parts in `PARTS`, a tab row, and since task 301 a Plugin market whose pages hold the settings of Browser extension, T-Attention and Learn. Settings are wherever was nearest: Learn's switch is in the Plugin market, its other settings inside Learn, Time and Memories are tabs of Usage data. The Android app has an 8-item list, the iPhone app 3.
- **Nothing decides.** No rule says whether a feature is core or where its settings go, so each is decided again.

## Core and apps (the rule)

- **Core: three things, fixed.** Sessions (tasks, terminals, the header, the drawer, the bottom area, the switcher, the Docs and Files sheets), T-Attention (list, calendar, schedules, notifiers) and Settings. Only they always have a place in the bar and the rail.
- **Everything else is an app:** a feature with a screen of its own that a person can leave out. Today Mind maps, Prototypes, Learn, Browser extension, Usage time, Memories and, on an Android phone, T-Music, VPN, Skip ads, Floating ball, Remote ADB and Bluetooth battery (the last two off until turned on). An app can be turned on or off, pinned, and has one settings page.
- **Not an app:** a part of a core feature (terminal width, plan usage, notebooks, chat sessions, saved commands, the chat's quick phrases, task move, agent backends), a service with no screen (cloud keys, translation, the main engine, access) and a plugin with no screen (listeners, notifiers, the VS Code extension).
- **An app is a unit of presence, a plugin a unit of installation.** "Installed means installed on every engine" (task 301) stays; "enabled" is a second flag, also the same on every engine. An app that is installed and off is hidden everywhere and keeps its data and its tcli group. Since the owner's decision of 2026-12-23 they are still different things in data, and the person meets them in one catalogue, "Apps and plugins" ([plugin-market.md](plugin-market.md)).

## The inventory

Read from `scripts/h5-shell/` (`nav-model.mjs`, `BottomNav.jsx`, `NavRail.jsx`, `TaskDrawer.jsx`, `lazy-screens.jsx`, `settings-*.mjs`, `plugin-catalog.mjs`), `scripts/tcli.js` (9 groups), `SettingsActivity.kt` and the topic files. Chunk = lazy screen (`screen-` left out). Class: **core**, **app**, **android app**, **part** (of a core feature), **settings** (a service or setting with no screen), **tool** (tcli only).

| # | Feature | Wide entry | Phone entry | Settings today | tcli | Chunk | Class |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Sessions: tasks, header, bottom area | rail Sessions, task list | bar Sessions, drawer | Claude, Touch, sound and vibration | session | first screen | core |
| 2 | T-Attention: list, calendar, schedules, assignees and commands | rail Attention (panel) | bar Attention | Plugin market › T-Attention, notifier pages | attention, notify | attention | core |
| 3 | Settings | rail bottom | bar Settings | itself | none | settings | core |
| 4 | ~~Columns view~~ (removed: the page has one view of Sessions) | none | none | none | none | none | removed |
| 5 | Recent sessions switcher | `#h5-cycle`, Cmd/Ctrl+J | header title | none | none | switcher | part (Sessions) |
| 6 | Task menus: move, archive, visibility, Remember this | task rows | task rows | none | none | task-dialog | part (Sessions) |
| 7 | Docs sheet, Files sheet, viewer | Docs tool | Docs tool | none | none | design, files | part (Sessions) |
| 8 | Shell notebook | New session | New session | none | none | notebook-ui bundle | part (Sessions) |
| 10 | Upload, voice, translate, saved commands, mouse handle | bottom row | tool row | Translation, Touch, sound and vibration | none | mouse-ball, dialogs | part (Sessions) |
| 11 | Plan usage bars | header | header | none | none | none | part (Sessions) |
| 12 | Agent backends (DeepSeek, GLM) | New session, session menu | same | DeepSeek, GLM | none | none | part (Sessions) |
| 13 | Update dialog | rail bottom, header More | header More | Info | none | update | part (Settings) |
| 14 | **Mind maps** | rail (the full-window map) | bar | none | mindmap | mindmap-ui bundle | **app** |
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
| 24a | **Remote ADB** (off by default) | none | Android Settings › Remote ADB | native | adb | native | **android app** ([android-remote-adb.md](android-remote-adb.md)) |
| 24b | **Bluetooth battery** (off by default) | none | Android Settings › Bluetooth battery | native | none | native | **android app** ([android-bluetooth-battery.md](android-bluetooth-battery.md)) |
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

**Counts.** 37 features: 3 core, 7 web apps, 4 Android-only apps, 12 parts, 10 settings, 1 tool. Today: **8** rail items, **5** bar items (plus a conditional drawer row), **15** Settings groups with 61 parts, **8** Android and **3** iPhone settings items. Three of the six web apps are entered from the rail and bar (a store flag each), three only from Settings; their settings are in four places (none, the Plugin market, Learn's own page, Usage data).

## Navigation (layout C)

Prototype pr-qum5ltrcxl, 17 screens at phone width (390 px) and wide (1440 px).

- **The bar and the rail** (the owner's decision, 2026-12-22, replacing "pinned apps only"). Phone: Sessions, Attention, the first pin, **Apps**, Settings (five items, four without a pin). Apps opens a bottom sheet of every app: half height first, dragged to full, four columns, the apps used last first, then all, then Add apps; in the Android app also the native apps. A second tap on Apps closes it. Wide rail: Sessions, Attention, a divider, every enabled app with a page (the pinned ones first in pin order, the rest in the registry's order; it never reorders by use) as far as the window's height allows, then **Apps**, which opens a panel of the same list right of the rail; Settings and Update at the bottom. Nothing scrolls in the rail. An app with no page (Browser extension) is in the panel and the sheet only. Code never pins and never adds a fixed destination ("The gate").
- **The search and command bar** opens from a pull down on the Sessions page (a hint "Release to search"), the search icon of the header (the phone), the field at the top of every wide page and Ctrl or Cmd+K. On a phone it fills the screen, on a computer it is a 640 px dialog. **Empty state:** Recent apps (last opened, with an All apps tile and an "All apps ›" link), Jump back to (sessions that wait or run), Suggestions (New session, New mind map). **Typing:** groups Apps, an app's own items (the maps), Sessions, Tasks and Settings (the words of `settings-search.mjs`); `>` lists commands. Enter opens the first row; a row's menu (the ⋯ button, a long press, Cmd+P) offers Open, Pin or Unpin, the app's settings and Turn off.
- **All apps** is that one list, also behind the search ("All apps ›") and the All apps button of Apps and plugins: a Recent row, the grid of the enabled apps with a Pinned mark, the hint "Pinned apps are first on the rail", an Add or manage tile, and a touch-and-hold (right click) menu: Open, Pin to rail, the app's settings, Turn off. There is no limit on pins; pinning on the rail never replaces one. On a phone the pinned app comes first and replaces the bar's app, with an Undo capsule ("Deleting and undo"). Add or manage opens the Available tab of Apps and plugins (since 2026-12-23; before, a dialog Add apps).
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
| The last row of the session page (no gesture since 2026-12-28) | Where was I: the recent sessions | The Recent row ("Recent row" in [session-switcher.md](session-switcher.md)) |

**Needs you** (prototype screens `needs-tip`, `needs`, `needs-full`) lets the person answer or confirm without leaving the session. The Attention item of the bar still opens the full page.

- **Start.** The finger must land on the bottom navigation bar itself, never in the system's home-gesture strip under it (the system owns that strip; the app cannot take it). An upward drag on the terminal still scrolls the terminal. Off under a dialog or sheet and on the wide layout.
- **The sheet** is the shared `BottomSheet` (it follows the finger) with two stops: half height (the question and the first review show, the rest scrolls) and full height; a swipe down closes it. A one-time tip, "Swipe up on the bar for what needs you", teaches the gesture (shown once, remembered like the notice of step 6).
- **Content.** Header: "Needs you" with the count (`needsCount`, the number on the Attention badge) and a line "N working" that opens the full Attention page. Rows: `waiting_user` first, then `review` (the order of `HOME_SECTIONS`), each with the one-tap actions T-Attention has today: Answer for a question, Confirm and Send back for a review, Open session for both. At the bottom one row of quick actions, New task and Voice note. Empty state: "Nothing needs you".
- **Wide layout.** It fits as a side sheet (400 px, from the right) with the same list component: a keyboard shortcut (chosen in the build, checked against the page's shortcut list) and a click on the Attention badge of the rail open it; the rail item still opens the page.
- **Why.** Needs you is the list a person returns to all day; today that means leaving the session. The sheet reuses existing data and the shared sheet, so it adds no setting.

## The Settings home

The home is four sections (screen `settings` of each prototype). Its frame (the owner's request, 2026-12-25, prototypes pr-dn7f52ia85 and pr-sxcmyw02at; numbers in `theme.settingsFrame`):

- **A computer:** the search, the list, which scrolls, and a foot that never does: one row with the version, the language and Log out (40px; 44px buttons in touch input mode). A row is one line with a pointer. A group's note is a count badge (Environment: how many differences and missing tools; the whole note is the row's title and accessible name). "Apps and plugins" and "All apps" show their count at the right. The group's page is a column of at most 768px, and where the pane is 1040px or wider and the group has three or more parts with a heading (`h3`), **On this page** lists them at its right: the part at the top is marked, a press scrolls to it and focuses it (`SettingsIndex.jsx`, `settings-index-model.mjs`). A search result is one line with a pointer.
- **A phone:** the search, the quick switches (voice input, reminder sound), then the sections as one-line rows of 48px (the icon of an app, the name, On or Off, a count or the badge, a chevron; a group's summary is the first line of its page), and the same foot at the end of the list. While the search has text, the switches and section names are not shown.

- **General:** New sessions (today's Claude group: defaults, whether an interrupted session continues after a restart, shared rules, skills), Translation and voice input, Touch, sound and vibration, T-Attention (notifiers, message rules, AI summary, setup guide).
- **Account and engines:** Engines (the device list, linking, the main engine, file access, this device's name and version), Keys and storage (Tencent COS, Alibaba OSS and Bailian, DeepSeek, GLM), Account and security (authenticator, passkeys, devices and sign-ins, CLI tokens, access alerts), Phone and Mac apps (pairing, APK, the Mac app).
- **Apps:** Apps and plugins (the one catalogue with its counts; since 2026-12-23, replacing the rows Manage apps and Plugins and market), then one row per enabled app (at most 5 rows, pinned first, then the most used; "All apps (n)" when there are more), the line "Android-only apps" on an Android phone's list.
- **Advanced:** Connection details (public address, remote access, tunnels), Environment, Usage recording (button use and time: the switches stay here and recording does not stop when an app is off), Changes by agent sessions (what they changed with `tcli`, with Undo; [agent-settings.md](agent-settings.md)), Version and updates.

A row of T-Attention or of an app shows its page where a group is shown, and a page opened from a page is drawn there too ("A page opened from Settings" in [page-navigation.md](page-navigation.md)).

**An app's page** (screen `settings-app`) is the plugin page of task 301 with the app header on top (icon, name, a status line), **On** (the shared enable switch; its data stays when it is off), **Pin**, then **Settings** (its parts, each keeping its `#h5-sec-<part>` id), **Agent sessions** (its tcli group), **Every device** and **This device** (task 301), **Your use** (this week and 30 days) (the switch is the only turn-off control). The Shared and device tab row stays inside the group pages that have device parts.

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

**Generated from it:** the rail and bar items; All apps and Apps and plugins; the Recent apps and result rows of the search and command bar (with `settings-search.mjs`); the app rows of the Settings home and each app's page; `state.app` and its deep links; the lazy screens; the usage-time surfaces (replacing the list in `usage-beats.mjs`); the i18n key list.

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

A feature is added to `docs/design/apps-and-navigation.md` and the registry in the same change, answering three questions (also a short rule in `AGENTS.md` since step 11, next to "Page structure", which names the core destinations and the pinned apps; `test/apps-registry.test.js` checks that no app adds a flag, a bar item, a Settings group or a screen outside the registry):

1. **Core or app?** Default: **app**. Core only if T-Agent is not usable without it, and the person should never be able to hide it (today: Sessions, T-Attention, Settings). A core change needs the user's decision.
2. **A pinned place?** Default: **no**. Code never pins and never adds a fixed destination; the person pins, the registry only says whether pinning is allowed. An enabled app with a page is on the rail by itself, on a phone too (in the drawer), and in the Apps panel or sheet (the owner's decisions, 2026-12-22 and 2026-12-24). A title that does not fit under an icon gets `nav.short`.
3. **Where are its settings?** Default: **its own page** (`settings` in the registry, part ids in `PARTS`). Never a new Settings group, never General; a service with no screen goes to Account and engines or Advanced.

An app's screen uses the shared frame: on a computer the panel every app has (`TopLayer`, or `AppSheet` on top of it, and a page of Settings is drawn inside Settings; "The panel" in [page-navigation.md](page-navigation.md)), never a size or position of its own (`test/app-frame.test.js`).

And: platforms; default on or off (off for a niche or costly feature); tcli group and test area; a new setting is in the settings registry (`lib/settings-registry.js`, [agent-settings.md](agent-settings.md)) or listed there with its reason; text in both languages; data on the server with a shared scope.

### Layers (the gate, answered)

The layer presentation (2026-12-16; "The layers" in [page-navigation.md](page-navigation.md)): (1) **Core or app?** unchanged: Settings is core, Prototypes, Mind maps and Learn are apps; only their presentation changed. (2) **A pinned place?** no new one: the registry field `presentation: 'layer'` says an entry opens as a top layer; the pins, the rail and the bar are as before (the header's Layers button, its launcher and the pull tab under the header were removed on 2026-12-22). (3) **Settings?** each keeps its own page. Platforms, defaults, tcli group and test area are unchanged; its strings left with them.

### Browser diagnostics (the gate, answered)

T-Browser sends its errors and its extensions' errors to the main engine ([browser-app-diagnostics.md](browser-app-diagnostics.md)). (1) **Core or app?** Part of the app T-Browser; no new registry entry and no screen in the page. (2) **A pinned place?** none. (3) **Settings?** one switch on the browser's own settings page, on by default during the test period, for this computer's browser; the server cannot read it (listed with its reason in `lib/settings-registry.js`). Platforms: macOS (the browser). tcli group `browser` (`diag`), no test area of its own (its tests require its files), text in English and Chinese, data on the main engine in files.

### Engine proxy (the gate, answered)

The Engine proxy (T-Attention task 398; the engine side is in [vpn-engine-proxy.md](vpn-engine-proxy.md), its core in "The mihomo core of an engine" in [vpn-engine-core.md](vpn-engine-core.md)) lets the computer an engine runs on use its mihomo core as a local proxy: while the person switches it on, the engine's own requests and the terminals it starts go through it. It is a feature of that computer, so it lives in the page, not in the Android app.

1. **Core or app?** App: T-Agent is usable without it. Registry entry `engine-proxy` (title "Engine proxy", summary "Send this engine’s traffic and its terminals through a proxy"), `kind: 'app'`, `screen: 'lazy'`, `page: 'engine-proxy'`, `platforms: ['web']` (no Android native screen).
2. **A pinned place?** None by code. `pinnable: true`, so the person can pin it (it has the `nav` ids `h5-nav-engine-proxy` a pinnable app needs); the fixed rail still holds the core only.
3. **Where are its settings?** Its own app page `app:engine-proxy` (`settings: { group: 'app:engine-proxy', page: 'app:engine-proxy', parts: ['engine-proxy'] }`, `PARTS['engine-proxy']` in `settings-tabs.mjs`, scope `all`): the one part is the switch below, so no new Settings group and nothing in General. The same card is the content of the app's own dialog (`EngineProxyApp.jsx` in the frame of `AppSheet.jsx`, chunk `screen-engine-proxy.jsx`, `ui.actions.openEngineProxy` / `closeEngineProxy`, `APP_DOORS`, `APP_CLOSERS`, `APP_CLOSE_ACTIONS`, `OPEN_APPS` of `App.jsx`).

And: **default `off`** (a niche feature that downloads a program; it stays out of the rail and All apps until turned on, the search lists it last marked Off, a one-time "New app" notice says it exists); **no tcli group** (`tcli: null`); **no page-time surface** (`surface: null`, so it is counted as `other`); **test area** `engine-proxy` (`scripts/test-manifest.js`: `scripts/test-h5-engine-proxy-browser.cjs`; unit tests `test/h5-engine-proxy-model.test.js`, `test/apps-registry.test.js`); text in English in the code and in Chinese in `public/js/i18n-zh-ui.js`; **data on the server**: the setting `vpn_engine_proxy_v1` belongs to the engine and is declared with the engine part, not by the page, which only reads and writes it through the route.

**The page.** `EngineProxy.jsx` (`EngineProxyPanel`, `EngineProxySection`) and the pure `engine-proxy-model.mjs`: one switch in a list row, "Use the proxy for this engine and its terminals" (`#h5-engine-proxy`, a 56px row, at least 44px in touch mode), a status line under it (`#h5-engine-proxy-status`, `data-state`), and two lines of explanation. It reads `GET /api/vpn/engine-core`, whose answer carries `proxy: { available, enabled, state, port, error, since, profile }`, and sends `PUT /api/vpn/engine-core { proxy_enabled }`, which answers the same status. The line by `state`: `off` nothing; `starting` "Starting…" with a small spinner; `ready` "Running on 127.0.0.1:<port>"; `failed` by `error` ("This computer is not supported", "Could not download the proxy program", "Could not start the proxy", "The port is in use", drawn in the error colour); `no_profile` "Set up your VPN profile in the Android app first: the proxy uses it." (the switch is disabled unless it is on, so it can still be turned off); `unsupported`, `available: false` and an engine with no `proxy` in its answer or no route (404) "Not available on this engine." (the switch is disabled). While the page shows the app it asks again every 5 s while the state is `starting` and every 30 s otherwise, nothing while the page is hidden, and at once when it is shown again; the answer of the PUT replaces any read in flight. A failed PUT is an error notice ("Could not change the proxy: <reason>") and the switch shows what the engine says.

**The subscription of this engine** (the user's request, 2026-12-16, T-Attention task 413; "Several subscriptions" in [android-vpn.md](android-vpn.md), "The chosen subscription" in [vpn-engine-proxy.md](vpn-engine-proxy.md)). Under the status line the card has a native select "Subscription for this engine" (`#h5-engine-proxy-subscription`; the names of `GET /api/vpn/subscriptions`, the default first; a choice sends `PUT /api/vpn/engine-core { proxy_subscription }`; a deleted choice is a disabled option "A deleted subscription" and the status line says "The subscription this engine uses was deleted. Choose another one.") and a text button "Manage subscriptions" (`#h5-engine-proxy-subscriptions-manage`). The dialog `#h5-subscriptions-dialog` follows the one dialog pattern: h6 title, a list (name, hint of the address, the count of nodes or the last error in the error colour; icon buttons Update now, Edit and, but for the default, Delete, all with an `aria-label` and the same `title`), text buttons "Add subscription" (left) and "Close". Add and Edit open a form dialog (`#h5-subscription-form`: Name, Address; the address is never shown again, so an edit leaves it empty to keep it and shows the hint of the current one; the default's name is fixed; a refusal of the server is an inline `DialogError`; Add is the one contained button). Delete asks first with the page's confirm dialog (destructive), because an address cannot be put back ("Deleting and undo" in [deleting-and-undo.md](deleting-and-undo.md)). The settings stay on the app's own page: no new app, no pin, nothing in Settings groups. The page of a linked engine shows its own card when it is opened there; showing another engine's card from this page is not built (the page addresses only the engine it is open on).

**Another proxy of the computer.** The engine may add `proxy.other` to its status: `null`, `'env'`, `'local_app'` or `'system'`, the kind of another proxy the computer already uses (never an address); a missing field is `null`. When it is not null the page adds one line of secondary text under the explanation: "This computer already uses a proxy (<kind>). While this is on, T-Agent and new terminals use the engine proxy instead; the other proxy is not changed.", with <kind> "environment variables", "a proxy app" or "the system proxy" (`#h5-engine-proxy-other`; `otherLine` of `engine-proxy-model.mjs`). The explanation itself ends with "A terminal’s own startup file (such as .zshrc) that sets proxy variables takes priority in that terminal."

**The three modes.** Under the switch an engine that sends `proxy.system_proxy` and `proxy.tun` (macOS, the main engine) shows a radio group, "How this computer uses the proxy": "This engine and its terminals only" (the default), "System proxy" and "VPN (TUN)", each with one line of help, and for the VPN the warning that macOS asks for the administrator password and that other VPN apps may be disturbed (`#h5-engine-proxy-modes`, `#h5-engine-proxy-tun-warning`, a line `#h5-engine-proxy-mode-status` for the result). A change sends `{ proxy_mode }`; when the engine answers 409 `SYSTEM_PROXY_IN_USE` the page asks "Replace the network proxy?" and sends the same request with `force: true`. An older engine (no such fields) shows no choice. The engine side: "The three modes" in [vpn-engine-proxy.md](vpn-engine-proxy.md).

**One engine only.** The page addresses the engine it is open on. The pages of the apps have no tab row for a linked engine (`PageScope`, so `useDeviceTarget()` is this device), so a linked engine's proxy is switched on that engine's own page; the scope label of the card says "This device only" while the settings sync shows labels.

### Private network (the gate, answered)

The user's request (2026-12-21, T-Attention task 440); the design is in [private-network.md](private-network.md).

1. **Core or app?** App: T-Agent is usable without it. Registry entry `mesh` (title "Private network"), `kind: 'app'`, screen `lazy` (`page: 'mesh'`, `MeshApp.jsx`), platforms `web` and `android` (on the phone it is the part "Private network" of the Android app's VPN screen).
2. **A pinned place?** None by code. `pinnable: true` (it has the `nav` ids `h5-nav-mesh`), so the person can pin it; the fixed rail never gains it.
3. **Where are its settings?** Its own app page `app:mesh` (`settings: { group: 'app:mesh', page: 'app:mesh', parts: ['mesh'] }`, `PARTS.mesh` in `settings-tabs.mjs`); the one part, `MeshSection`, is also the content of the app's dialog.

And: **default `off`** (it downloads a program and opens a connection to a server; it stays out of All apps' grid until turned on), `tcli` group `mesh`, test area `mesh` (`scripts/test-h5-mesh-browser.cjs`), no page-time surface, English and Chinese text in `public/js/i18n-zh-ui.js` and `i18n-zh-server.js`, its data on the server in `mesh_v1` (device scope, with the reason in `docs/design/server-state-keys.md`).

### News (the gate, answered)

The News reader ([news.md](news.md)): app `news` (not core), no pinned place by code (`pinnable: true`), its settings on its own page `app:news` (the feeds). Platforms web. Default **on**: nothing runs until the person opens it (no timer). No tcli group, test area `news`, surface `news`, data on the main engine (`services/news-home.js`), text in English and Chinese.

### Shared clipboard (the gate, answered)

The owner's request (2026-12-22, T-Attention task 460); the design and the three answers are in [shared-clipboard.md](shared-clipboard.md): app `clipboard` (not core), no pinned place by code (`pinnable: true`), its settings on its own page `app:clipboard` (the switch of every device). Default off (it reads the clipboard), tcli group `clip`, test area `clipboard`, data on the server (shared history, a device-scope switch per computer).

### Chat sessions (the gate, answered)

The owner's request (2026-12-23: a new kind of Claude session, on the Claude SDK, in our own shell); the design is in [claude-chat.md](claude-chat.md) and [claude-chat-page.md](claude-chat-page.md).

1. **Core or app?** Neither a new one: it is a session kind inside the core destination Sessions (New session > Claude chat), so it has no registry entry and no switch of its own.
2. **A pinned place?** None.
3. **Where are its settings?** No app page. Its one setting is the limit of live chat processes, `sessions.claude-chat-limit` (default 8, 1 to 32, a choice of each computer): a part `claude-chat-limit` of Settings > Account and engines > Engines, next to "Claude Code" (the sessions settings page "New sessions" holds only shared settings), and in `tcli settings`. A linked device is changed through `/api/device-settings`.

Platforms: the page on every client; engines with the capability `terminal:claude-chat` (the choice is greyed for one without it). Default on. No tcli group of its own (the `session` commands reach a chat). Test area `claude-chat`. Text in English and Chinese; its data is on the server (`claude_chat_max_live_v1` of the device, and the state of each chat, in `docs/design/server-state-keys.md`).

### Editor (the gate, answered)

(1) Core or app: **app**. (2) Pinned place: **no** (pinnable). (3) Settings: its own app page (`app:editor`). Platforms: the page; on by default; no `tcli` group (agents edit files themselves). Detail: [file-editor.md](file-editor.md).

Mind map topics bound to sessions (2026-12-23, [mind-map-session-links.md](mind-map-session-links.md)) are part of the Mind maps app: no new app, pinned place or setting; its tcli commands are in the `mindmap` group.

### Phone browser (the gate, answered)

T-Browser in the Android app ([browser-app-android.md](browser-app-android.md); the owner's decision, 2026-12-29). (1) **Core or app?** Part of the app `browser` (retitled "Browser"), now with `platforms: ['web', 'android']`; no second entry. (2) **A pinned place?** No: no page, `screen: 'none'`. (3) **Where are its settings?** The Browser app page (the part `browser-phone`, a line and a button that opens the native screen) and, on the phone, App settings, Browser; `tcli phone config` has `browser.on`. Off until the person turns it on (Android's component state, per phone, nothing on the server). tcli: none of its own. Test: `test/browser-android.test.js`, the module's JVM and instrumented tests.

### Keyboard (the gate, answered)

T-Input, the input method ([input.md](input.md); the owner's decision, 2026-12-29). (1) **Core or app?** App. Registry entry `input` ("Keyboard"), `platforms: ['web', 'android', 'mac']`, `screen: 'none'`. (2) **A pinned place?** None (`pinnable: false`). (3) **Settings?** Its own app page `app:input` (what the keyboard is and the door to the phone's native screen, `openApp:input`); turning it on, choosing it and the download are the person's, on the phone, so `tcli settings` has no entry. And: default off; no tcli group, no page-time surface, test area `input`; nothing of it is kept on the server; text in English and Chinese.

### Screenshot (the gate, answered)

The owner's request (2026-12-28): screenshots with pinned pictures and text recognition in the Mac app ([mac-screenshot.md](mac-screenshot.md)). (1) **Core or app?** App. Registry entry `screenshot` ("Screenshot"), `platforms: ['mac']`, `screen: 'none'` (it has no screen in the page). (2) **A pinned place?** None (`pinnable: false`). (3) **Settings?** None in the page in this version: its switch ("Screenshot Tools", which is the app's on and off) and the shortcut presets are in the Mac app's menu bar menu, kept in that app's defaults on that Mac, so it is a choice of one device. `tcli settings` lists `app.screenshot` as set there.

And: default on; no tcli group, no page-time surface, no area of the browser tests (its checks are in the app's `--self-test`); the app's text is English only, the registry's title and summary have Chinese; nothing of it is kept on the server.

## Usage decides

- An app's page shows use from `usage_time` (this week and 30 days; built in step 9). An app not opened in 30 days is marked "Not opened in 30 days" with a suggestion to turn it off; nothing is turned off by itself (prototype C, `apps-add`; built in step 11, "Built in step 11" below).
- A new app gets its registry `default`; a `default: 'off'` app stays out of the rail and All apps until turned on (search lists it last, marked Off), and a one-time notice says what is new (built in step 11: "New app: <name>", after the Updated capsule).
- Usage recording (Advanced) is separate from the Usage time app: turning the app off hides its view only. With recording off, no suggestion is made.
- The first pin comes from use (decision 3): the one of Mind maps, Learn and Prototypes with most `usage_time` seconds in 30 days, Mind maps without data.

## Migration

Each step is releasable alone and changes nothing a person relied on until step 6. Files are the main ones; tests are those the step touches (`npm run test:quick -- <files>`).

1. **The registry as data (done).** New `lib/apps-registry.mjs` (re-exported by `scripts/h5-shell/apps-registry.mjs`), `apps-screens.jsx`, `test/apps-registry.test.js`; `nav-model.mjs` builds `RAIL_DESTINATIONS` and `phoneDestinations` from it. Tests: `nav-model.test.js` and the nav browser scripts, unchanged. DOM ids (`#h5-nav-maps`, `#h5-bnav-learn`) are kept.
2. **One open app (done).** `store.mjs`, `public/js/h5.js`, `BottomNav.jsx`, `NavRail.jsx`, `lazy-screens.jsx`: `state.app = { id, target }` replaces `learnOpen`, `protoOpen`, `mindmapOpen`; `openLearn`, `openPrototypes`, `openMindmaps` stay as wrappers. Tests: `nav-model.test.js` and the bottom-nav, nav-rail, Learn scripts, unchanged.
3. **Enable and pin on the server.** New `services/apps-enabled.js` (after `learn-enabled.js`), `routes/apps.js`; `lib/server-state-keys.js` and its doc; the sync group; `page-state-merge.js` and `public/js/page-state.js` (the flat signed map); `local-keys.js`; Manage apps in Settings. Tests: new `test/apps-enabled.test.js`, `server-state-keys.test.js`, `local-storage-keys.test.js`, `settings-sync.test.js`. Bar and rail unchanged.
4. **The search and command bar (done).** New `CommandBar.jsx` (lazy chunk) and `command-index.mjs` (registry, `settings-search.mjs`, sessions, tasks, Recent apps); the header icon in `Header.jsx`; the pull down beside `DrawerGestures.jsx`; Ctrl and Cmd+K. Apps are reachable by search while the bar still shows today's items. Tests: new `test/command-index.test.js`, `scripts/test-h5-command-browser.cjs`, the phone-layout script, `test/motion-rules.test.js`.
5. **All apps (done).** New `AllApps.jsx` (from the registry), the touch-and-hold and result menus, pin and unpin with Undo, Add apps; reached from search and Manage apps. Tests: new `test/h5-apps-pin.test.js`, `scripts/test-h5-apps-browser.cjs`, the phone-targets script (44 px).
6. **The bar and the rail change (done).** `BottomNav.jsx` and the rail in `NavRail.jsx` show the core and the pinned apps; the first pin is seeded from `usage_time`; the other two of Mind maps, Learn and Prototypes leave; `drawerProtos` goes; the one-time notice. Tests: `nav-model.test.js` and the bottom-nav, nav-rail, Learn, Prototypes, phone-layout scripts, updated; new `test/apps-nav.test.js` and `scripts/test-h5-bar-pins-browser.cjs`.
7. **The Needs you sheet (done).** New `NeedsSheet.jsx` (lazy chunk) from `homeGroups`, `needsCount` and the actions of `Attention.jsx` (a shared list component, so the wide side sheet is the same code); new `BarGestures.jsx` beside `DrawerGestures.jsx` (`claimGesture` of `sheet-drag.mjs`, the bar as the only start); `BottomSheet.jsx` gets a second stop; the one-time tip. Needs only the existing T-Attention data. Tests: new `test/needs-sheet-model.test.js` and `scripts/test-h5-needs-sheet-browser.cjs` (start on the bar only, terminal scroll kept, off under a dialog, empty state), the bottom-nav, terminal-gestures and motion-sheets browser scripts, `test/motion-and-sheets.test.js`, `test/motion-rules.test.js`. See "Built in step 7" below.
8. **The new Settings home (done).** Four sections; apps' parts move to app pages (part ids unchanged); old group ids (`plugins`, `usage-data`, `claude`, `info`, `connection`, `apps`, `ALIASES`) resolve to the new place. Files: `Settings.jsx`, `SettingsGroups.jsx`, `PluginMarketGroup.jsx`, `PluginPage.jsx`, `settings-target.mjs`, `settings-tabs.mjs`, `settings-search.mjs`. Tests: `h5-settings-tabs`, `settings-target`, `settings-search`, `plugin-catalog`, `test-h5-market-browser.cjs`.
9. **Usage time, Memories and Browser extension as apps (done).** `UsageData.jsx` splits (Buttons to Advanced, done in step 8); `feature:browser` and `feature:learn` become aliases (done through the registry's `aliases.settings`); `usage-beats.mjs` and `services/usage-time.js` take surfaces from the registry; new `UsageTimeApp.jsx`, `MemoriesApp.jsx` and `AppSheet.jsx`. Tests: `h5-usage-beats`, `usage-time`, `apps-registry`, `test-h5-usage-time-browser.cjs`. See "Built in step 9" below.
10. **The Android-only apps (done).** Grid and search list T-Music, VPN, Skip ads and Floating ball on an Android phone (`openApp` to `tagentApp`); the Kotlin list is cross-checked. Files: `h5.js`, `AppSettings.kt`, `WebPage.kt`. Tests: `test/android-app.test.js`, `apps-registry.test.js`. See "Built in step 10" below.
11. **Usage suggestions and the gate (done).** "Not opened in 30 days" and the "New app" notice; the gate in `AGENTS.md`; no `<name>Open` flag of an app is left (the allowed list was already down to the core's four since step 2). Files: new `apps-usage-model.mjs`, `AllApps.jsx`, `AppPage.jsx`, `apps-nav.mjs`, `Update.jsx`, `UpdatedNotice.jsx`, `store.mjs`; the shared page state key `h5-apps-known`. Tests: new `test/apps-usage-model.test.js`, `apps-nav.test.js`, `apps-registry.test.js`, `scripts/test-h5-apps-browser.cjs`, `test-h5-bar-pins-browser.cjs`, `test-h5-settings-layout-browser.cjs`. See "Built in step 11" below.

**Compatibility.** Links `/h5?learn=<view>`, `/h5?proto=<id>&screen=<id>` and `?settings=<id>` keep working (`aliases` in the registry); `openSettings(id)`, `openLearn`, `openPrototypes` and `openMindmaps` stay; a link to an app that is off opens it in All apps with "Turn on". tcli groups do not change and keep working while an app is off (a person who hides Mind maps may still want agents to use them). Old engines ignore `apps_enabled_v1` and show what they showed; Manage apps says so, as the market does.

## Open points (with a recommendation)

1. **Should search list apps that are off?** Recommended: yes, last, marked "Off", Enter turns them on (prototype `search-apps`); it is also how a new app is found.
2. **What does search read?** Recommended: names and titles only (apps, tasks, sessions, maps, setting words), never terminal output or note text, so the index needs no new privacy rule.

What each migration step built (the "Built in step N" sections) is in [apps-built-steps-1-5.md](apps-built-steps-1-5.md) (steps 1 to 5: the registry, one open app, enable and pin on the server, the search and command bar, All apps) and [apps-built-steps-6-11.md](apps-built-steps-6-11.md) (steps 6 to 11: the bar and the rail, the Needs you sheet, the Settings home, Usage time and Memories, the Android-only apps, usage suggestions and the gate). A reference "Built in step N" in this file means the section of that file.
