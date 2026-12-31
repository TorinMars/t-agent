# Apps and plugins

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Apps and plugins: the one catalogue (the Installed and Available tabs, its rows), the page of each plugin (About, Settings, Every device, This device), plugins installed on every engine (the shared list, its merge, the first-run union, each engine's reconcile and status), the device tab's line, old ids and search.

Settings › Apps › **Apps and plugins** is the one catalogue (the owner's decision, 2026-12-23): apps (turned on or off) and plugins (installed or removed) are still different things in data, and the person meets them in one list. It replaced Settings' two places "Manage apps" and "Plugins and market". A plugin of the market is installed on **every** linked engine, not on one device (the user's decision, 2026-12-10, task 301). The line about the plugins of one engine, "Plugins on this device", is on the Engines page (the device tab).

Code: the page in `scripts/h5-shell/PluginMarketGroup.jsx` (the group, its reads and actions), `CatalogueList.jsx` (what is drawn), `catalogue-model.mjs` (the pure model: rows, tabs, chips), `catalogue-read.mjs` (the plugin entries, also for the Settings home, All apps and the search bar), `plugin-kinds.mjs` (kind words and icons), `PluginPage.jsx` (the page of one plugin), `AppPage.jsx` (an app's page), `plugin-catalog.mjs` (plugin entries, page sections, engine states; `test/plugin-catalog.test.js`), `DevicePlugins.jsx` (the line of the device tab), the dialogs in `MarketDialogs.jsx` (install confirmation, Git URL, link, sources, `RemoveEverywhereDialog`). The server side in `services/plugins-everywhere.js` and `routes/plugin-market.js` (`test/plugins-everywhere.test.js`). Browser tests: `scripts/test-h5-market-browser.cjs` (the plugin side), `test-h5-apps-manage-browser.cjs` (the app side), `test-h5-settings-layout-browser.cjs`, `test-h5-settings-tabs-browser.cjs`, `test-h5-attention-browser.cjs`, `test-h5-device-settings-browser.cjs`.

## The catalogue

- **Head.** A search field (`#h5-market-search`), the kind chips All, Apps, Listeners, Notifiers, VS Code extensions (`#h5-market-kinds`; they scroll sideways on a narrow screen) and a Refresh icon button at the end of the chip row. Search and chips filter in the page, without a request. An empty tab says why: "No apps or plugins match the search" (with the count in the other tab) only when there is search text; without it, that nothing is installed yet or that everything is installed already.
- **Two tabs** (`#h5-plugins-tab-installed`, `#h5-plugins-tab-available`, each with its count). **Installed** (`#h5-plugins-installed`): the apps that are on and the installed plugins, one list by name. **Available** (`#h5-market-list`): the apps that are off and the plugins that are not installed, then the tools: Install from Git URL…, Link local folder…, Check for updates, Sources, and the errors of the sources. Not listed: the core entries of the registry, T-Attention (its row is in General) and the Android-only apps.
- **One row shape** (`li.h5-catalog-row[data-id][data-type="app"|"plugin"]`; 40px with a pointer, 48px in touch input mode): icon, name, the kind word, one line of description (left out when narrow), then only the chips that say something (Update available, Failed on <engines>, Installing…, This device only, Not on every device, Pinned app) and one control. Installed: an app has a switch (off at once through `PUT /api/apps/<id>` with an Undo capsule; the row stays, greyed, until the tab is left or the page closes; an app that cannot be turned off has no switch), a plugin has a chevron. Available: an app has **Turn on**, a plugin an outlined **Install**. A press on the row opens the item's page (`AppPage.jsx` or `PluginPage.jsx`).
- **Under the list:** the button All apps, what is shared, that an app which is off keeps its data and tcli commands, and the engines that are too old to know the shared list of apps. While a page is open the engine states are read again every few seconds.
- **Ways in.** The row "Apps and plugins" of the Settings home, with "<n> installed · <m> available"; the tile "Add or manage" of All apps (it opens Available); the search bar, which finds every item by name and opens its page. The old ids keep working (`CATALOGUE_VIEWS` of `settings-target.mjs`: `plugins`, `apps-manage`, `manage-apps`, `apps-available`; the `plugin:<name>`, `feature:<app>` pages).
- **Install** (the Available tab or a page): the same confirmation (prepare, preview, Install with `confirm`). After it succeeded here the page writes the plugin into the shared list (`PUT /api/plugin-market/installed` with `listEntryFor(plugin)`: kind, source `{ type: 'index' }` or `{ type: 'git', url, ref, path }`, version, commit), and the feedback says "Every linked device installs it too." An update of a plugin of the list is written the same way. English learning is the app Learn, one row.
- **Remove** (`RemoveEverywhereDialog`): "Remove from every device?" for a plugin of the list: it is removed here (with "Also delete its saved settings" when ticked: purge applies to this engine only), then its entry in the list becomes a removal (`{ installed: false }`), and every other engine removes it without purge. A linked folder is only unlinked here ("Remove from this device?", no purge, no list entry). A built-in plugin has no Update or Remove.
- **Locked**: while the main engine is marked and cannot be reached, Install, Remove, Turn on and the switches are disabled and a line above the tabs says why (the shared lists live on the main engine).

## The plugin page

`PluginPage.jsx`: a page drawn inside Settings, in the pane on a computer and as a sub-page of the layer on a phone ("A page opened from Settings" in [page-navigation.md](page-navigation.md)). A page opened from a page (a notifier from T-Attention, the rules from a notifier) goes on top; the back line or arrow, Escape and Back return to the one below. While a page is open the engine states are read again every 4 s.

Sections (`pageSections`), top to bottom:

1. **About** (`#h5-sec-plugin-about`): kind and version, chips, description; Install / Update / Remove. A built-in plugin says "Built into T-Agent: every device has it, and it cannot be removed." (`#h5-plugin-builtin-note`).
2. **Settings**: the plugin's settings, shared by every device unless a part says otherwise. Each part keeps its old id (`#h5-sec-<part>`), so deep links and search results scroll to it.
3. **Every device** (`#h5-sec-plugin-devices`; built-in plugins and plugins of the shared list, not features): one row per engine, this one first: Built in / Installed · <version> / Installing… / Waiting to install / Failed (its message, red, with **Retry**) / Offline / "<name> needs an update to install plugins from here" / Checking…. Retry is `POST /api/plugin-market/retry/<name>` here or `/api/device-settings/<id>/plugin-market/retry/<name>` on a linked engine.
4. **This device · <name of the engine serving the page>**: what is set up per machine.

| Page | Settings | This device |
| --- | --- | --- |
| Browser extension (`feature:browser`) | skill switch (`browser-skill`), workflows (`browser-workflows`), site library (`browser-sites`), T-Browser (`browser-app`, `browser-app-default`, `browser-app-profile`) | pairing (`browser-ext`) |
| T-Attention (`feature:attention`) | notifiers list (`notifier-plugins`, each opens its page), "When to tell me" (`notify-rules`), "Staying calm" (`attention-calm`), AI summary (`attention-summary`), setup guide (`attention-guide`); see "T-Attention's page" in [settings-rows.md](settings-rows.md) | — |
| Mail (`feature:mail`, built in, has a switch) | the mailboxes, the switch and "Open inbox" (`mail-accounts`; see [mail.md](mail.md)) | — |
| English learning (`feature:learn`, removable) | the switch (`learn-enabled`) and the line that opens the Learn settings (`learn-settings`) | — |
| Desktop window (`widget`) | its notifier settings (`notifier-config`), language (`widget-language`) | the switch and preferences (`widget-enabled`; "not available" on an engine that is not a Mac) |
| Claude listener (`claude`) | — | hooks, login, pairing (`listeners`) |
| Telegram (`telegram`) | its notifier settings and login (`telegram`) | — |
| Email, Android app notifications | `notifier-config` | — |
| VS Code extension (`t-agent-vscode`) and other `vscode` plugins | — | Install into VS Code (`vscode-install`) |
| Other listeners / notifiers of the market | notifier: `notifier-config` | listener: login and hooks (`listeners`) |

## Plugins on every device

Server: `services/plugins-everywhere.js`, routes `routes/plugin-market.js` at `/api/plugin-market`.

- **Stored**: `system_state` `plugins_installed_v1` = `{ plugins: { <name>: entry } }`, the settings sync group `plugins-installed` (shared, a **core** group: once a main engine is marked the page's `GET/PUT /installed` and `POST /installed/seed` go there, `lib/main-settings-routes.js`). Entry: `{ installed: true, kind, source, version, commit, at, by }` or a removal `{ installed: false, kind?, at, by }` (a tombstone). `at` is the time of the change (ms), `by` the instance id of the engine that made it. Built-in plugins and linked folders are never in the list.
- **Merge rule** (loses nothing): per plugin, the entry with the later `at` wins (a tie: the greater `by`). Two devices that change different plugins at the same time keep both; a removal beats an older install and a later install beats an older removal. Without a main engine the merge runs on import and an engine with a newer entry sends the merged value back (`aheadOfSync`); with a main engine, the main engine merges every write.
- **First run**: every engine adds what it already has installed from an index or Git to the list once (`plugins_installed_seed_v1`, a device key), only for names the list does not hold yet and with the time of its own install. So the list starts as the **union** of what the engines have installed; nothing is removed by the start, and any later change wins over it. With a main engine marked, the seed goes to it (`POST /installed/seed`); while it cannot be reached, the seed is tried again at the next apply. No data is migrated.
- **Reconcile**: each engine, company computers included, applies the list when it is saved here, when it arrives by the sync, at start and on Retry, through `services/attention-market.js` (prepare, then install with `confirm`): a missing plugin is installed from its source; a plugin with another commit and a newer entry is updated; a removal removes a plugin installed from an index or Git (its stored settings stay). A built-in plugin and a linked folder are never changed; a name without an entry is never touched. An engine that is offline catches up when it is back (the sync delivers the list, the reconcile runs).
- **Reporting**: `GET /status` = `{ supported, instance_id, name, company_computer, configured, applied_at, busy, plugins: [{ name, kind, builtIn, installed, version, commit, origin, wanted, state, code?, message? }] }` with `state` builtin | installed | installing | failed | pending | absent | kept. The last failure per plugin is kept in memory. Linked engines are read through the device-settings proxy (`plugin-market/` is on its allowlist); an older engine answers 404 and is named on the page.

## The device tab

The group "Plugin management" of the device tab is gone. Info has **Plugins on this device** (`DevicePlugins.jsx`, part `device-plugins`): a row per plugin of the market on that engine that opens its page in the Shared tab, with the counts under them ("2 plugins installed · 1 still installing · 1 failed to install", `deviceSummary`). An engine without `/plugin-market/status` shows "<name> needs an update to install plugins from here". The **Agent skills** status (part `agent-skills`) moved to the Claude group, under "Skills on every device".

## Old ids and search

- `settingsTarget` (`settings-target.mjs`) returns `{ group, section, page? }`: a part that now lives in a plugin page opens Apps and plugins with that page and scrolls to the part (`PARTS` in `settings-tabs.mjs` carries the page as a third element). `plugin:<name>` and `plugin:feature:<x>` open a page directly.
- Old ids keep working: `plugin-management` and `plugin-market` (the group), `browser-ext`, `widget-enabled`, `listeners`, `telegram`, `notify-rules`, `attention-summary`, `learn-enabled` … (the page that holds them), `agent-skills` and `attention-skill` (the Claude group).
- Settings search (`settings-search.mjs`) finds the parts inside the pages and shows the place as "Apps and plugins › <page title>".
- A link from an app's page into a group of Settings (the gear of Usage time, "Usage recording") closes the app's page first, so the group is on top.
- T-Attention's first-run guide (`AttentionGuide.jsx`) and `openAttentionPluginPage` (`attention-slots.mjs`) still land on Telegram's page: inside Settings through the opener the group registers, else through `openSettings('telegram')`.
