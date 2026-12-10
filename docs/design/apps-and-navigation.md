# Apps and navigation: a small core and a registry of apps

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**Status: Proposal (2026-12-11), not built; the layouts are prototypes pr-tdj8irj7hf (A, Apps launcher), pr-cbocnj8tw2 (B, Apps in the drawer) and pr-qum5ltrcxl (C, Search first).** Nothing here is in the code yet. Open them on the Prototypes page (or `/h5?proto=<id>`); every screen also lays out at desktop width. Task 347 in T-Attention.

## Why

Each new feature has asked for its own place:

- **Navigation.** The rail has eight items (Sessions, Columns, Attention, Mind maps, Prototypes, Learn, Update, Settings); the phone bar is full at five (Sessions, Attention, Mind maps, Learn, Settings), so Prototypes is a drawer row while Learn is on and a bar item while it is off (`drawerProtos`), and a narrow pane has a third variant. Every page-sized feature added a store flag (`learnOpen`, `protoOpen`, `mindmapOpen`), branches in `phoneView`, `railView` and `choosePhoneView`, a rail row, a bar id (`PHONE_IDS`) and a lazy screen. A sixth bar item is not allowed by Material Design 2 (three to five).
- **Settings.** 15 groups (10 Shared, 5 device), 61 parts in `PARTS`, a tab row, and since task 301 a Plugin market whose pages hold the settings of Browser extension, T-Attention and Learn. Settings are wherever was nearest: Learn's switch is in the Plugin market, its other settings inside Learn, Time and Memories are tabs of Usage data. The Android app has its own 8-item list, the iPhone app a 3-item list.
- **Nothing decides.** No rule says whether a feature is core, who sees it or where its settings go, so each is decided again, and none is ever retired.

## Core and apps (the rule)

- **Core: three things, fixed.** Sessions (tasks, terminals, the header, the drawer, the bottom area, Columns, the switcher, the Docs and Files sheets), T-Attention (list, calendar, schedules, notifiers) and Settings. Only they always have a place in the bar and the rail.
- **Everything else is an app:** a feature with a screen of its own that a person can leave out. Today Mind maps, Prototypes, Learn, Browser extension, Usage time, Memories and, on an Android phone, T-Music, VPN, Skip ads and Floating ball. An app can be turned on or off, pinned, and has one settings page.
- **Not an app:** a part of a core feature (terminal width, VS Code, plan usage, notebooks, saved commands, task move, agent backends), a service with no screen (cloud keys, translation, the main engine, access) and a plugin with no screen (listeners, notifiers, the VS Code extension).
- **An app is a unit of presence, a plugin a unit of installation.** "Installed means installed on every engine" (task 301) stays; "enabled" is a second flag, also the same on every engine. An app that is installed and off is hidden everywhere and keeps its data and its tcli group.

## The inventory

Read from `scripts/h5-shell/` (`columns.mjs`, `BottomNav.jsx`, `Columns.jsx`, `TaskDrawer.jsx`, `lazy-screens.jsx`, `settings-tabs.mjs`, `settings-target.mjs`, `plugin-catalog.mjs`), `scripts/tcli.js` (9 groups), `SettingsActivity.kt`, `ios-app.md` and the topic files. Wide = rail layout, Phone = bottom bar layout. Chunk = lazy screen (`screen-` prefix left out). Class: **core**, **app**, **android app**, **part** (of a core feature), **settings** (a service or setting with no screen), **tool** (tcli only).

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
| 17 | **Browser extension** (skill, workflows, sites, pairing) | Settings only | Settings only | Plugin market › Browser extension | browser, site | workflow-run | **app** |
| 18 | **Usage time** (Time view) | Settings only | Settings only | Usage data › Time | none | usage-time-sender | **app** |
| 19 | **Memories** (notes, weekly digest) | menus, Settings | same | Usage data › Memories | none | task-dialog | **app** |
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

**Counts.** 36 features: 3 core, 6 web apps, 4 Android-only apps, 12 parts, 10 settings, 1 tool. Today: **8** rail items, **5** bar items (plus a conditional drawer row and 3 pane-only rows), **15** Settings groups with 61 parts, **8** Android and **3** iPhone settings items. Of the six web apps, three are entered from the rail and the bar (with a store flag each: `learnOpen`, `protoOpen`, `mindmapOpen`) and three only from Settings; their settings are in four places (none for Mind maps and Prototypes, the Plugin market for Browser extension and Learn, Learn's own page, Usage data for Usage time and Memories).

## Navigation: three layouts

Each prototype shows a Sessions screen, the apps entry, the new Settings home and the Mind maps settings page, at phone width (390 px) and wide (1440 px).

| | **A. Apps launcher** (pr-tdj8irj7hf) | **B. Apps in the drawer** (pr-cbocnj8tw2) | **C. Search first** (pr-qum5ltrcxl) |
| --- | --- | --- | --- |
| Phone bar | Sessions, Attention, 1 pinned app, Apps, Settings (5) | Sessions, Attention, Settings (3) | Sessions, Attention, Settings (3) |
| Where apps are | The Apps page: a grid of the enabled apps and an Add apps tile; touch and hold opens Open, Pin, settings, Turn off | An Apps section under the task list of the drawer (and the wide sidebar): 4-column grid, pinned first, fold; All apps opens a sheet (a panel on the wide layout) with stars | A search and command bar (pull down, header icon, Ctrl or Cmd+K): Recent apps, sessions, tasks, settings; no page of apps except Settings › All apps |
| Wide | Rail: core, pinned apps (up to 3), Apps | Rail: core, divider, pinned apps, More apps | Rail: core; a search field centred in the top strip of every page |
| Taps to reach an app (phone, from Sessions) | pinned 1; other 2 (Apps, app) | 2 (menu, app); an app not in the first 7: 3 | 2 (search, Recent app); typed: 3 or more |
| Wide | pinned 1 click; other 2 | 1 click (the sidebar grid is always shown) | 3 key presses (Cmd+K, letters, Enter), no mouse |
| Discoverability | High: a visible Apps item; a new person finds apps at once | Medium on a phone (hidden behind the menu), high on a computer | Low for a new person (needs the habit; the header icon helps); highest for a keyboard user |
| 30 apps | Grid scrolls; add a search field and folders only if needed | The section gets long: needs the All apps sheet as the main way | Scales best: the list never grows on screen |
| Phone and wide | One model, a rail instead of a bar | Two models (drawer, sidebar) | One model; the field moves |
| MD2 fit | Bottom navigation with 5 destinations (the limit); a grid of cards; long-press menu = bottom sheet / menu | 3 destinations; a drawer with a section is allowed; a side panel | 3 destinations; MD2 search; the pull-down gesture is not MD2 (an icon is kept) |

**Recommendation: A as the one visible model, with C's search as a shortcut** (a search field on the Apps page, Cmd/Ctrl+K over the same registry). B hides apps on a phone and gives phone and computer two models, against "One experience on every device and engine" (AGENTS.md). C alone gives a new person nothing to see.

**Pinned places.** A phone's bar holds one pinned app (core three, Apps and one make five, MD2's limit); the rail holds three. "One or two" on a phone would make six items (open question 1).

**Rules of the model.** One app is open at a time, over the Sessions page, as today; Back returns to Sessions (`back.mjs` layers). An app with no screen on this platform (T-Music on a Mac) is hidden there, not off: the prototypes mark Android-only apps with a phone and leave them out of the wide layout. An Android-only app opens the app's native screen through the `tagentApp` listener (a new `openApp` message).

## The Settings home

The home becomes four sections and fits one phone screen and a half (prototype screens `settings`):

- **General:** New sessions (today's Claude group: defaults, shared rules, skills), Translation and voice input, Sound and vibration, T-Attention (notifiers, message rules, AI summary, setup guide).
- **Account and engines:** Engines (the device list, linking, the main engine, file access, this device's name and version), Keys and storage (Tencent COS, Alibaba OSS and Bailian, DeepSeek, GLM), Account and security (authenticator, passkeys, devices and sign-ins, CLI tokens, access alerts), Phone and Mac apps (pairing, APK, the Mac app).
- **Apps:** Manage apps (every app with a switch, and what is installed), then one row per enabled app (at most 5 rows, pinned first, then the most used; "All apps (n)" when there are more), the line "Android-only apps" on an Android phone's list, and Plugins and market (listeners, notifiers, the VS Code extension: the plugins without a screen).
- **Advanced:** Connection details (public address, remote access, tunnels), Environment, Usage recording (button use and time: the switches stay here and recording does not stop when an app is off), Version and updates.

**An app's page** (screen `settings-app`) is the plugin page of task 301 with the app header on top: icon, name, one status line; **On** (the shared enable switch; "Your data stays when it is off"); **Pin** (wording by layout); then **Settings** (its parts, each keeping its `#h5-sec-<part>` id), **Agent sessions** (its tcli group), **Every device** (the engine states of task 301) and **This device**; at the end **Your use** (this week and the last 30 days from usage time) and a text button **Turn off <app>**. The Shared / device tab row stays inside the group pages that have device parts; it is not on the home.

**Where today's groups go:** Main engine, Info and Connection to Engines, Connection details, Environment and Version and updates; the four cloud and provider groups to Keys and storage; Security joins Account and security; Claude becomes New sessions; Apps to Phone and Mac apps; the Plugin market splits (apps' parts to app pages, the rest to Plugins and market); Usage data splits (Buttons to Usage recording, Time and Memories to their apps).

## The registry

One module declares every app; one pure data file keeps the declaration free of React so a Node test can read it. The lazy page of an app is looked up by the registry id in `apps-screens.jsx` (`lazy-screens.jsx` keeps the lazy helper), because a bundler needs static import paths.

```js
// scripts/h5-shell/apps-registry.mjs  (pure data, no imports of screens)
export const APPS = defineApps([{
  id: 'maps',                  // lower-case-kebab: URL, DOM ids (h5-nav-maps), usage surface, settings page
  title: 'Mind maps', summary: 'Outline notes and plans',   // English; Chinese in public/js/i18n-zh-ui.js
  icon: 'mindmap', hue: 'blue',                              // key of Icons.jsx; palette.apps.<hue> (a theme entry)
  kind: 'page',                // page (a lazy screen) | native (an Android screen) | window
  platforms: ['web'],          // web | android | ios | mac: where it has a screen
  default: 'on',               // on | off for a person who never chose
  pin: { phone: true, rail: true },
  page: 'maps',                // key in apps-screens.jsx (lazy chunk, one open page at a time)
  settings: { parts: ['maps-where', 'maps-reopen', 'maps-io'], device: [] },  // ids in settings-tabs.mjs PARTS
  search: [{ id: 'maps-new', title: 'New mind map', keywords: ['create'], action: 'maps:new' }],
  tcli: 'mindmap',             // a group of scripts/tcli.js, or null
  surface: 'mindmaps',         // the usage-time surface
  state: [],                   // server-state keys it owns
  test: 'mind-maps',           // an area of scripts/test-manifest.js
  aliases: { settings: ['plugin:feature:learn'], links: ['learn'] },   // old ids that keep working
}]);
```

**Generated from it:** the rail and bar items (core, pinned apps, Apps); the Apps page, Manage apps and Add apps; the app rows of the Settings home and each app's page; the Settings search and command bar index (`settings-search.mjs` reads titles, parts and `search` entries); `state.app` open and close and their deep links; the lazy screens; the usage-time surface (replacing the fixed list in `usage-beats.mjs`); the i18n key list.

**Tests that enforce it** (`test/apps-registry.test.js`, scanning sources the way `test/local-storage-keys.test.js` and `test/server-state-keys.test.js` do):

1. Every field is valid and ids are unique; the icon is in `Icons.jsx`; the page key is in `apps-screens.jsx`; each settings part is in `PARTS` and the search words; the tcli group is in `scripts/tcli.js` and the tcli skill; the test area is in `scripts/test-manifest.js`; the title and summary have Chinese entries.
2. No feature adds itself outside the registry: `RAIL_DESTINATIONS` and `PHONE_IDS` hold only core ids; `store.mjs` gains no new `<name>Open` flag or `open<Name>` action for a page (the three old ones are listed and shrink to none); `GROUPS` in `settings-target.mjs` gains no app id; a `screen-*.jsx` that neither the registry nor the core list names fails; `lazy-screens.jsx` imports an app chunk only through `apps-screens.jsx`.
3. This file lists the same app ids as the registry (as `server-state-keys.md` is kept equal to its registry).
4. The apps with `kind: 'native'` match the items of `SettingsActivity` (read from the Kotlin source in `test/android-app.test.js`).

**Server state** (rule: "One experience on every device and engine"; keys declared in `lib/server-state-keys.js`):

- `apps_enabled_v1`, store `system_state`, **scope shared**: `{ apps: { <id>: { on: true | false, at, by } } }`, the settings sync group `apps-enabled` (a core group once a main engine is marked, like `plugins_installed_v1`). Merge per app: the entry with the later `at` wins (a tie: the greater `by`), so two devices that change different apps keep both; no entry means the registry's `default`. An id an older engine does not know is kept as it is. `learn_enabled_v1` stays as the older engine's twin: written together with the `learn` entry during the compatibility period, read once to seed the new key, then declared with `concern` until it is removed.
- **Pinned apps and Recent apps: no new `system_state` key.** They are two keys of the shared page state (`page_state_v1:<owner>`, "Store and merge" in `shared-page-state.md`): `h5-apps-pinned` as a signed time map `{ <id>: +ms (pinned) | -ms (unpinned) }`, the pattern of `h5-tasks-expanded` (`SIGNED_TIME_MAPS` in `services/page-state-merge.js`, with a flat variant for one level), so two devices pinning different apps keep both and the order is the pin time; `h5-apps-recent` as a time map `{ <id>: last opened ms }` merged by the later time per app (the `TIME_MAPS` pattern, flat). Both are declared in `public/js/local-keys.js` as moved to the shared page state, with their reasons.
- **Nothing per device**, except what the hardware decides: whether an app has a screen on this client (`platforms`) is computed, never stored.
- **Usage** (existing): the `usage_time` table, scope personal, by `surface`. The registry's `surface` is the app id, so the Time data names the apps (today `learn` and `mindmaps` are surfaces and the rest is `other`).

## Relation to task 301

Task 301 (built 2026-12-10, `plugin-market.md`) made the Plugin market the one place for plugins: Installed and Market tabs, a page per plugin (About, Settings, Every device, This device), installed on every engine. This plan keeps that and moves the boundary:

- **Kept:** the page structure, `plugins_installed_v1` and its merge, the reconcile and status per engine, the dialogs, `PluginPage.jsx` and the old ids. An app's page is that page with the app header on top.
- **Replaced:** the three `FEATURES` pages (`feature:browser`, `feature:learn`, `feature:attention`) become app pages (Browser extension, Learn) and the T-Attention row of General, and their ids become aliases. The Market tab splits: apps are found in **Add apps**; plugins without a screen stay in **Plugins and market** with the same tabs and chips. The group `plugins` no longer holds features.
- **Same rule, one more flag:** "Installed means installed on every engine" gains "Enabled means enabled on every engine"; the page says "Every linked device shows it too".
- **Later:** a market plugin that declares an app would be a `kind: 'plugin'` entry; this plan does not open the page to third-party code (open question 5).

## The gate for new features

A feature is added to `docs/design/apps-and-navigation.md` and the registry in the same change, answering three questions (also a short rule in `AGENTS.md`, replacing the page-structure sentence about destinations):

1. **Core or app?** Default: **app**. Core only if T-Agent is not usable without it, and the person should never be able to hide it (today: Sessions, T-Attention, Settings). A core change needs the user's decision.
2. **A pinned place?** Default: **no**. A new feature is reached from Apps and search; the bar and the rail never gain a destination by code. The person pins; the registry only says whether pinning is allowed.
3. **Where are its settings?** Default: **its own page** (`settings` in the registry, part ids in `PARTS`). Never a new Settings group, never General; a service with no screen goes to Account and engines or Advanced.

And: which platforms; default on or off (off for a niche or costly feature); its tcli group and test area; its text in both languages; its data on the server with a shared scope.

## Usage decides

- An app's page and Add apps show use from the `usage_time` table (this week, 30 days, last opened). An app not opened in 30 days is marked "Not opened in 30 days" with a suggestion to turn it off; nothing is turned off by itself (prototype A, `apps-add`).
- A new app a release adds gets its registry `default`; a `default: 'off'` app stays out of the bar and search until turned on, and a one-time notice says what is new and where (Add apps), as the Updated notice does.
- The usage recording (Advanced) is separate from the Usage time app: turning the app off hides its view only, so the data that decides stays complete. With recording off, no suggestion is made.
- The first pin of a person who had apps in the bar is the one used most in the last 30 days (Mind maps without data).

## Migration

Each step is releasable alone and changes nothing a person relied on unless said.

1. **The registry as data.** `apps-registry.mjs`, `apps-screens.jsx`, `test/apps-registry.test.js` with the six web apps; `RAIL_DESTINATIONS` and `phoneDestinations` are built from it. No visible change; DOM ids (`#h5-nav-maps`, `#h5-bnav-learn`, `#h5-tasks-protos`) are kept. The outside-registration test starts with today's three flags allowed.
2. **One open app.** `state.app = { id, target }` replaces `learnOpen`, `protoOpen`, `mindmapOpen`; `openLearn`, `openPrototypes`, `openMindmaps` stay as wrappers; `phoneView`, `railView`, `choosePhoneView` take the id. Existing nav tests run unchanged.
3. **Enable and pin on the server.** `apps_enabled_v1`, its sync group, `GET/PUT /api/apps/enabled`, the two page-state keys, the declarations, `server-state-keys.md`, the `learn` seed. Settings gets Manage apps. Bar and rail unchanged.
4. **The Apps page and the new bar (layout A).** Bar and rail from core, pinned and Apps; Prototypes, Learn and Mind maps leave the bar unless pinned; the Prototypes drawer row goes. A one-time notice says where they went.
5. **The new Settings home.** Four sections; apps' parts move to app pages (part ids unchanged); old group ids (`plugins`, `usage-data`, `claude`, `info`, `connection`, `apps`, `ALIASES`) resolve to the new place; `settings-search` reads the registry.
6. **Usage time and Memories become apps; Browser extension gets its page.** They leave Usage data (Buttons goes to Advanced); `feature:browser` and `feature:learn` become aliases; usage surfaces come from the registry.
7. **The Android-only apps.** The grid shows T-Music, VPN, Skip ads and Floating ball on an Android phone (`openApp` to `tagentApp`); the native list is cross-checked; the iPhone app is unchanged.
8. **Search.** The command bar over apps, sessions, tasks and settings (Cmd/Ctrl+K, a header icon, pull down), Recent apps, and a search field on the Apps page.
9. **Usage suggestions and the gate.** "Not opened in 30 days" and the update notice; the gate in `AGENTS.md`; the three flags leave the allowed list.

**Compatibility.** Links `/h5?learn=<view>`, `/h5?proto=<id>&screen=<id>` and `?settings=<id>` keep working (`aliases` in the registry); `openSettings(id)`, `openLearn`, `openPrototypes` and `openMindmaps` stay; a link to an app that is off opens it in Manage apps with "Turn on". tcli groups do not change and keep working while an app is off (a person who hides Mind maps may still want agents to use them). Old engines ignore `apps_enabled_v1` and show what they showed; Manage apps says so when an engine is too old, as the market does.

## Open questions (with a recommended answer)

1. **One or two pinned apps on a phone?** Two make a bar of six, which MD2 does not allow. Recommended: one pinned app on a phone and up to three on the rail; if two are wanted, Settings moves into a header button on Sessions and the bar keeps five.
2. **Layout: A, B or C?** Recommended: A with C's search as a shortcut (steps 4 and 8). B is not recommended.
3. **What leaves the bar for people who use Learn or Prototypes today?** Recommended: the one used most in the last 30 days is pinned for them, the rest go to Apps, once, with a notice; a person can pin another in two taps.
4. **Is Usage time an app or part of Settings?** Recommended: the Time view becomes an app that is on by default for a person who records (recording is on by default today) and a card on its own page; the recording switches stay in Advanced. If the user wants to see it less, it can be `default: 'off'`.
5. **May a market plugin declare an app?** Recommended: not yet. Keep the registry to built-in apps in steps 1 to 9 and decide plugin apps with a sandbox design later; until then plugins have no screen outside Plugins and market.
