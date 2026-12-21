# Plugin market

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Settings › Shared › **Plugin market** is the one place for plugins: what is installed, what can be installed, and the settings of each plugin in its own page. A plugin of the market is installed on **every** linked engine, not on one device (the user's decision, 2026-12-10, task 301). The device tab keeps only one line about the plugins of that engine.

Code: the page in `scripts/h5-shell/PluginMarketGroup.jsx` (the group and its two tabs), `PluginPage.jsx` (the page of one plugin), `plugin-catalog.mjs` (the pure model: rows, page sections, engine states; `test/plugin-catalog.test.js`), `DevicePlugins.jsx` (the line of the device tab), the dialogs in `MarketDialogs.jsx` (install confirmation, Git URL, link, sources, `RemoveEverywhereDialog`). The server side in `services/plugins-everywhere.js` and `routes/plugin-market.js` (`test/plugins-everywhere.test.js`). Browser tests: `scripts/test-h5-market-browser.cjs` (the whole flow, 390 / 320 / 1440 px), `test-h5-settings-layout-browser.cjs`, `test-h5-settings-tabs-browser.cjs`, `test-h5-attention-browser.cjs`, `test-h5-device-settings-browser.cjs`.

## The Plugin market

- **Two tabs** (MUI `Tabs`, `#h5-plugins-tab-installed` / `#h5-plugins-tab-market`) with a Refresh icon button at the end of the tab row.
  - **Installed** (`#h5-plugins-installed`): every installed plugin, one list row each (`.h5-catalog-row[data-id]`: title, a two-line description, chips; a chevron). Order: the built-in features, the built-in plugins by title, then the plugins of the market by name.
  - **Market** (`#h5-market-list`): every plugin, installed or not, with the same rows; a plugin that is not installed has an outlined **Install** button instead of the chevron. Search (`#h5-market-search`) and the kind chips (All, Features, Listeners, Notifiers, VS Code extensions) filter in the page, without a request. Under the list: Install from Git URL…, Link local folder…, Check for updates, Sources (the tools of the earlier Marketplace, unchanged).
- **Manage apps** (`AppsManage.jsx`): a row above the tabs (`#h5-apps-manage-open`) opens the page `apps` (part `apps-manage`): the apps of the registry with a switch each, shared by every engine (`GET` / `PUT /api/apps`, "Built in step 3" in [apps-built-steps-1-5.md](apps-built-steps-1-5.md)). Browser check: `scripts/test-h5-apps-manage-browser.cjs`.
- **Chips of a row** (`plugin-catalog.mjs` `catalogEntries`): Built in · Installed · Not installed · This device only (a linked folder) · Failed on <engines> · Installing… · Not on every device (an engine too old to install from here) · Update available.
- **A row opens the plugin's page.** Reads when the group opens: `GET /api/plugin-market/status` (this engine), `GET /api/plugin-market/installed` (the shared list), `GET /api/attention/plugins` (setup of listeners and notifiers), `GET /api/attention/market` (the indexes), and `GET /api/device-settings/<id>/plugin-market/status` for each online linked engine. Each read that answers 404 counts as "not there" (an older server), not as a failure.
- **Install** (Market tab or a page): the same confirmation as before (prepare, preview, Install with `confirm`). After it succeeded here the page writes the plugin into the shared list (`PUT /api/plugin-market/installed` with `listEntryFor(plugin)`: kind, source `{ type: 'index' }` or `{ type: 'git', url, ref, path }`, version, commit), and the feedback says "Every linked device installs it too." An update of a plugin of the list is written the same way. English learning is installed and removed with its `learn-enabled` switch (`PUT /api/learn/enabled`).
- **Remove** (`RemoveEverywhereDialog`): "Remove from every device?" for a plugin of the list: it is removed here (with "Also delete its saved settings" when ticked: purge applies to this engine only), then its entry in the list becomes a removal (`{ installed: false }`), and every other engine removes it without purge. A linked folder is only unlinked here ("Remove from this device?", no purge, no list entry).
- **Locked**: while the main engine is marked and cannot be reached, Install and Remove are disabled and the line of `useMainShared` says why (the list lives on the main engine).

## The plugin page

`PluginPage.jsx`: a `Dialog` over the Settings page, full screen on a phone and a 600px dialog on a computer, with an app bar (Back, title). A page opened from a page (a notifier from T-Attention, the rules from a notifier) goes on top; Back returns to the one below; Escape and the phone's back button close the top one (`back.mjs` sees the modal). The pages close with the Settings page. While a page is open the engine states are read again every 4 s.

Sections (`pageSections`), top to bottom:

1. **About** (`#h5-sec-plugin-about`): kind and version, chips, description; Install / Update / Remove. A built-in plugin says "Built into T-Agent: every device has it, and it cannot be removed." (`#h5-plugin-builtin-note`).
2. **Settings**: the plugin's settings, shared by every device unless a part says otherwise. Each part keeps its old id (`#h5-sec-<part>`), so deep links and search results scroll to it.
3. **Every device** (`#h5-sec-plugin-devices`; built-in plugins and plugins of the shared list, not features): one row per engine, this one first: Built in / Installed · <version> / Installing… / Waiting to install / Failed (its message, red, with **Retry**) / Offline / "<name> needs an update to install plugins from here" / Checking…. Retry is `POST /api/plugin-market/retry/<name>` here or `/api/device-settings/<id>/plugin-market/retry/<name>` on a linked engine.
4. **This device · <name of the engine serving the page>**: what is set up per machine.

| Page | Settings | This device |
| --- | --- | --- |
| Browser extension (`feature:browser`) | skill switch (`browser-skill`), workflows (`browser-workflows`), site library (`browser-sites`), T-Agent Browser (`browser-app`, `browser-app-default`, `browser-app-profile`) | pairing (`browser-ext`) |
| T-Attention (`feature:attention`) | setup guide (`attention-guide`), notifiers list (`notifier-plugins`, each opens its page), rules row (`notify-rules`, opens the page `rules`), AI summary (`attention-summary`) | — |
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

The group "Plugin management" of the device tab is gone. Info has **Plugins on this device** (`DevicePlugins.jsx`, part `device-plugins`): one line ("2 plugins installed · 1 still installing · 1 failed to install", `deviceSummary`) and a row per plugin of the market on that engine that opens its page in the Shared tab. An engine without `/plugin-market/status` shows "<name> needs an update to install plugins from here". The **Agent skills** status (part `agent-skills`) moved to the Claude group, under "Skills on every device".

## Old ids and search

- `settingsTarget` (`settings-target.mjs`) returns `{ group, section, page? }`: a part that now lives in a plugin page opens the Plugin market with that page and scrolls to the part (`PARTS` in `settings-tabs.mjs` carries the page as a third element). `plugin:<name>` and `plugin:feature:<x>` open a page directly.
- Old ids keep working: `plugin-management` and `plugin-market` (the group), `browser-ext`, `widget-enabled`, `listeners`, `telegram`, `notify-rules`, `attention-summary`, `learn-enabled` … (the page that holds them), `agent-skills` and `attention-skill` (the Claude group).
- Settings search (`settings-search.mjs`) finds the parts inside the pages and shows the place as "Plugin market › <page title>".
- T-Attention's first-run guide (`AttentionGuide.jsx`) and `openAttentionPluginPage` (`attention-slots.mjs`) still land on Telegram's page: inside Settings through the opener the group registers, else through `openSettings('telegram')`.
