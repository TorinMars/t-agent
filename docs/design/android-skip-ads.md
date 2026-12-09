# Android app: skipping splash ads and pop-ups

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The rest of the Android app is in [android-app.md](android-app.md); the screen that edits all of this, App settings › Skip ads, is in [android-app-settings.md](android-app-settings.md).

## Skipping splash ads and pop-ups

An optional accessibility service, `SkipAdService.kt`, taps "Skip" on the opening ad of an app and, for the rules the person imported, closes pop-ups. It is off until the person turns it on in Android's own settings (Settings > Accessibility): no app can do that for them. App settings › Skip ads (`SkipAdsActivity`) has the state (On, or Off in Android settings), an "Open settings" button (`Settings.ACTION_ACCESSIBILITY_SETTINGS`), the Android 13 hint, the rules (see "Rule files"), the counts on this phone, the list of apps it acted in (label, counts, last time, a switch for each) and "Reset counts" (with a confirmation).

- **Why our own code.** The known open source skippers (GKD, GPL-3.0) cannot be copied: this app is published from a public repository as an APK under no copyleft licence. The code is written from the idea only: the built-in words are a short list, no rule list of another project is copied (see "Licensing of rule data" below).
- **The pure part** is `core/SkipAd.kt` (no Android import), tested by `SkipAdTest.kt`: the node is described by a small data class (`SkipNode`: text, description, view id, clickable, editable, bounds, visible), so every decision runs in a unit test. `core/SkipRules.kt` holds the rule files, `core/SkipAdStats.kt` the counts.
- **Built-in rule: what counts as a skip button.** The text (or content description) is trimmed, then NFKC-normalised, lower-cased, a countdown ("3s", "5 sec", "5 seconds" and the Chinese "after" mark that follows it) is removed, and only letters are kept. The result must equal one of "skip", "skip ad", "skip ads" or the Chinese words for "skip", "skip the ad" and "close the ad". So "Skip 3", "3s Skip", "Skip (5)", "Skip ad | 3" and the Chinese forms with a countdown match, while "Skip to content", "Skip intro" and any text longer than 32 characters do not. Or the view id contains "skip" and the node is clickable or has a text (a text of at most 32 characters). Then the node must be visible, inside the screen (4 px of slack), not editable, small (its area at most 1/12 of the screen and neither side more than half the screen width), so a full-screen "skip this onboarding" never counts. A rule's `max_area` can only make the limit stricter.
- **When.** Only in a window of 8 seconds after a package comes to the foreground (`TYPE_WINDOW_STATE_CHANGED` of a new package; coming back within 20 seconds from another package, such as a permission dialog, does not open a new window), and only one tap per package per window (a rule file can ask for a longer window and up to 3 taps). A scan runs on `WINDOW_STATE_CHANGED` and `WINDOW_CONTENT_CHANGED` of the package in front (content changes reach the service only while it asks for them: "Events on demand" below), at most every 200 ms, and looks at 400 nodes at most, 24 levels deep (a node that is not visible is not opened). Nodes are recycled on Android 12 and older.
- **The tap.** `ACTION_CLICK` on the node, or on the nearest clickable ancestor within 3 levels (an ancestor only when it is also small enough); else a `dispatchGesture` tap at the node's centre.
- **Apps it never touches** (`SkipAd.Policy`): T-Agent itself, System UI, the home apps (found with the home intent), the enabled input methods, Settings, the package installer and the permission controller (names, and any package whose name ends with `packageinstaller` or `permissioncontroller`).
- **Security walls** (the service holds a very sensitive Android permission, so it is kept small and apart; enforced by `test/android-app.test.js`, which fails if the code of the service mentions any of them): no network (no `HttpCall`, `HttpURLConnection`, sockets), no web view and no JavaScript bridge, no `CookieManager`, no use of the engine's store, the notification service, the lock or any other screen of the app, no clipboard, no `startActivity`/broadcasts. The service reads two things only: the accessibility events, and the copy of the rules in the app's folder (`SkipRulesFile`). It writes one thing: the counts, in a preferences file of its own (`tagent_skipads`, apart from the engine's settings in `tagent`). It never stores or logs screen text: it looks at one node at a time and keeps only a package name, a count and a time. Android does not separate it from the rest of the app (same process and user id); the walls are the structure of the code and the test. The fetching of the rules (`SkipRulesSync`) is called by `MainActivity` and `SettingsActivity` only.
- **Events on demand** (`SkipAd.eventNeed`, tests in `SkipAdTest`; the user's request, 2026-12-10, to save power). Content changes come many times a second from any app that animates, and Android sends every one to a service that asks for them, all day, even when no rule can act. So at rest the service asks only for window state changes (an app or a screen came to the front), and adds `TYPE_WINDOW_CONTENT_CHANGED` with `setServiceInfo` (only when it changes) while it can matter: while a splash rule of the app in front may still act (its window is open and its taps are not used up; the longest open window counts, and a timer asks again when it ends), and the whole time an app with pop-up rules for the screen in front is in front (pop-up rules act after the 30 s window too). After a tap that uses the taps up, content changes are dropped at once. The rules behave exactly as before: a scan still runs on the state change itself, and every content change the scan needs is asked for. The Battery section (App settings › About) counts the events, the scans and the content windows, and says what the service asks for now ("window changes" or "window and content changes"). The floating ball's service (`FloatBallService`, [android-floating-ball.md](android-floating-ball.md)) asks only for window state changes and is not changed here.
- **Manifest and configuration.** The service is `exported="true"` with `android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"`: this is the form Android documents (lint wants the permission with it); only the system can hold that permission, so only the system can bind the service. `res/xml/skip_ad_service.xml`: event types `typeWindowStateChanged` (content changes are added at run time, below), `feedbackGeneric`, `canRetrieveWindowContent`, `canPerformGestures`, flags `flagReportViewIds|flagIncludeNotImportantViews`, `notificationTimeout` 100 ms, and the description (shown on Android's own screen for the service): it says plainly that it only taps "Skip" on an app's opening ad, reads nothing else and sends nothing out. No permission was added; a `<queries>` block (launcher, home and input method intents) lets App settings show the label of an app and lets the service find the home and keyboard apps, without `QUERY_ALL_PACKAGES`.
- **Per-device state.** The counts are kept per phone, in the app's own preferences (`SkipAdStats`; the key is `tagent.skipads.apps.v2`): they describe what happened on this hardware, so they are one of the allowed per-device states ("One experience on every device and engine" in `AGENTS.md`); the comment in `SkipAdStats.kt` says so. The rules, the switch of the built-in rule and the list of apps where skipping is off are shared (see "Rule files").
- **Android 13 and later (restricted settings).** An app that was not installed from a store has its accessibility switch greyed out. The person opens App info, taps the three dots and chooses "Allow restricted settings" (the menu appears after they tried to turn the service on once). App settings says so (a row that shows while the service is off).
- **After a self-update.** The app updates itself with the `PackageInstaller` (same package, same signing key). Android is expected to keep an enabled accessibility service enabled through such an update; this has not been verified on a device. If it does not, the section shows "Off in Android settings" and the person turns it on again.
- **Not verified.** Nothing of this has run on a phone or an emulator. The rules and decisions are unit-tested and the app compiles and lints; how real apps lay out their splash screens, how fast the events come, the real taps and `dispatchGesture`, the state after an update and the maker-specific behaviour of the accessibility settings are unknown.

## Rule files

The rules are data, so they can change without a new app. The engine keeps them, shared by every linked engine (`android_skip_rules_v1`, `services/android-skip-rules.js`, routes `routes/android-skip-rules.js`); the phone fetches the merged rules and keeps a copy; the service never touches the network.

**Our format** (`format` "t-agent-skip-rules", `version` 1; unknown fields are ignored, an unknown format or version is an error):

```json
{
  "format": "t-agent-skip-rules",
  "version": 1,
  "name": "My rules",
  "updated_at": "2026-12-07T08:00:00Z",
  "rules": [
    { "id": "splash-1", "app": "com.example.app", "activity": "com.example.app.Splash", "text": ["Skip"], "text_regex": "^skip( ad)?$",
      "desc": ["Skip"], "view_id": ["splash_skip"], "window_s": 12, "max_taps": 2, "max_area": 0.05, "enabled": true },
    { "id": "anywhere", "app": "*", "text": ["Close ad"] },
    { "id": "popup-1", "kind": "popup", "app": "com.example.app", "when": [{ "text": "Update available" }, { "view_id": "update_logo" }],
      "click": { "text": "Later" }, "times": 3, "tap": "gesture", "max_area": 0.2 },
    { "id": "popup-2", "kind": "popup", "app_hash": 123456789, "when": [{ "text": "Rate us", "view_id": "rate_title" }], "click": "back" }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `id` | required, unique in the file, 1 to 64 of letters, digits, `.`, `_`, `-` |
| `kind` | `"splash"` (default) or `"popup"` |
| `app` / `app_hash` | one package name, or `"*"` (splash rules only), or the 32-bit `String.hashCode()` of a package name (for rules that come from the LiTiaotiao format, which names apps that way; the service compares `packageName.hashCode()`); not both |
| `activity` | optional: the activity class name must equal it, or start with it followed by `.` or `$` |
| splash: `text`, `text_regex`, `desc`, `view_id` | at least one. `text` and `desc`: the same normalisation as the built-in words (a list of words that must equal the normalised text). `text_regex`: at most 200 characters, a common subset of regular expressions (no back references, look-around, named groups or Unicode classes; the same on the engine and the phone), matched case-insensitively against a text of at most 64 characters with a step budget so it cannot run away. `view_id`: a case-insensitive part of the view id |
| splash: `window_s`, `max_taps` | 1 to 30 seconds (default 8) and 1 to 3 taps (default 1) |
| popup: `when` | 1 to 10 conditions, all required, each `{ "text": ... }` (a case-insensitive part of the text or description), `{ "view_id": ... }` (the end of the view id after `:id/`) or both (either one) |
| popup: `click` | `{ "text" }` or `{ "view_id" }` to tap, or `"back"` (the Back key) |
| popup: `times`, `tap` | 1 to 10 (default 1) and `"click"` (default) or `"gesture"` |
| `max_area` | a fraction of the screen; it can only make the built-in limit stricter |
| `enabled` | `false` leaves the rule out |

The checks on size, visibility and "not editable" always apply, whatever a rule says. Popup rules work any time the app is in front; they are looked for with `findAccessibilityNodeInfosByText` and `findAccessibilityNodeInfosByViewId`, only in apps that have a popup rule. Their limits (`SkipAd.PopupLimiter`): one rule acts at most `times` times per appearance of a screen (reset by a window change), at most one action per 500 ms per app, Back at most 3 times a minute per app and never twice within 2 seconds; the node to tap must be visible, inside the screen, not editable and at most a third of the screen (the splash rule keeps its 1/12 rule). Limits of a file: 1 MB, 2,000 rules, a regular expression of 200 characters; an invalid file is refused whole, with the number of each bad rule and its field (at most 20 listed). The validation is written twice, in `lib/skip-rules.js` and in `core/SkipRules.kt`, and both are tested against the same fixture files in `test-support/skip-rules/` (`expectations.json` lists what each file must give).

**Sets.** The built-in rule is a set that can be switched off but not deleted. Each imported file or address is a set: id, name (can be renamed), source (file name, or address), rule count, enabled, `imported_at`, `last_update`, `last_error`, and for a LiTiaotiao file the summary. At most 10 sets and 2 MB of rules in all. "Apps where skipping is off" is a list of package names (at most 500; the switch of an app in App settings changes it: a `POST` to `/off-apps`, since Android's `HttpURLConnection` has no `PATCH`).

**Storage and sync.** One `system_state` key, `android_skip_rules_v1` (scope shared, carried by the settings-sync group `android-skip-rules`; "Settings sync" in `settings-sync.md`). Merge: per set id the newer `updated_at` wins; the built-in switch and each app of the off list likewise; a deleted set leaves a tombstone (kept 180 days) so the deletion travels. The same merge limitation as the site library: a device whose own change lost the tie of the whole value gets the union at the next change of the device that holds it. Only the counts are per device.

**On the phone.** `SkipRulesSync.fetch` runs when the app opens (next to the update check) and at most every 30 minutes: `GET /api/android-app/skip-rules` with the login cookie answers one rule file of our format with the enabled rules of the enabled sets (ids `<set id>.<n>`), `builtin`, `off_apps` and `stamp`; a valid answer is kept in `files/skip-rules.json` (`SkipRulesFile`), so the service works offline and after a restart; any other answer leaves the copy as it was.

**Routes** (behind the login, JSON, English error codes with the Chinese text in `public/js/i18n-zh-server.js`): `GET /` (`?summary=1` leaves the rules out), `POST /import` (`{ url }`, `{ content, file_name }` or `{ content, converted: { url, summary } }`), `POST /convert`, `PATCH /sets/:id`, `DELETE /sets/:id`, `POST /sets/:id/refresh`, `GET /sets/:id/export`, `PATCH /builtin`, `PATCH|POST /off-apps`.

**Addresses** (`lib/safe-fetch.js`): https only, port 443, the host is resolved and every address must be public (no private, loopback, link-local, multicast or reserved address, including IPv4 written inside IPv6, NAT64 and 6to4); the connection goes to the address that was checked; every redirect (at most 3) is checked again; at most 1 MB; the whole request has 15 seconds; only an answer 200 counts. An address that answers a web page (a GitHub Pages or `github.com` page) is an error: "This address is a web page, not a rule file. Use the raw JSON address" (nothing is scraped). The set that came from an address keeps it; the engine that imported it (the owner) fetches it again every day (a failed refresh keeps the old rules and shows `last_error`), "Update now" does it at once.

**Editing them: only in the app.** App settings › Skip ads › Rules (`SkipAdsActivity`, pure parts in `core/SkipRulesTransfer.kt`): the built-in switch, the sets (name, source, rule count, switch; a tap offers Update for an address, Export, the LiTiaotiao summary, Delete with a confirmation in the error colour), Import (a file through Android's document picker, text copied to the clipboard, or an https address), Export (every rule the phone uses as one file of our format: save, share or copy), Convert a LiTiaotiao file, Update now, the errors of a refused file with the rule number, and the list of apps where skipping is off (Remove; add one by package name). The page's card "Skip ads: rules" was removed; an old link to it lands on Settings › Apps, which says to edit them in the app. Details: [android-app-settings.md](android-app-settings.md).

### The LiTiaotiao format

The rule files of the LiTiaotiao app can be imported: the engine detects the format (a JSON array of objects with one key each, the key an integer in a string) and converts it when it imports. The key is the Java `String.hashCode()` of the package name (decimal, maybe negative); the value is a JSON text such as `{"popup_rules":[{"id":"close_btn","action":"Later","times":5}],"click_way_popup":1}`.

| LiTiaotiao | Our format |
| --- | --- |
| key of the object | `app_hash` (a key outside the 32-bit range skips that app, `BAD_HASH`) |
| a rule of `popup_rules` | a rule `kind: "popup"` with `id` `<hash>-<n>` |
| `id`: a word | `when`: `{ "text" }`; a word that looks like an id (`^[A-Za-z_][A-Za-z0-9_]*$`) becomes `{ "view_id", "text" }` (either one matches) |
| `&` in `id` | several `when` entries (all required; at most 10) |
| `action`: a word | `click`: `{ "text" }` or `{ "view_id", "text" }` likewise |
| `action`: `GLOBAL_ACTION_BACK` | `click: "back"` |
| `times` | `times`, cut to 1 to 10 |
| `click_way_popup: 1` | `tap: "gesture"` for every rule of that app |
| `unite_popup_rules`, `ltt_service`, any other key | ignored, and counted in the summary |

Matching is in our terms: a text is a case-insensitive part of the node's text or description, an id is the end of the view id after `:id/`. A broken entry never stops the import: a trailing comma in the inner JSON text is repaired (counted), an entry that cannot be read is skipped with its app number, the rule number and the reason (`BAD_RULE`, `EMPTY_TRIGGER`, `TOO_MANY_TRIGGERS`, `EMPTY_ACTION`, `TEXT_TOO_LONG`, `BROKEN_VALUE`, `BAD_HASH`). The summary (apps, rules converted, skipped with reasons, repaired, ignored flags) is in the import answer, shown on the page and kept with the set (`source.format` "litiaotiao"); the daily refresh fetches and converts again. The page does not know the apps by name: it shows "app #<hash>", the service compares hashes.

**Licensing of rule data.** The rule data of other projects belongs to its authors and is not in this repository, the APK or the test fixtures: the tests use invented samples (made-up hashes and texts). The person imports a file or an address themselves.

### Converter

The conversion is a feature of its own, beside the convert-on-import: `POST /api/android-app/skip-rules/convert` (login; a file body `{ content, file_name }` or `{ url }`, the same address guard, size and time limits) answers `{ rules: <our v1 file>, summary }` and stores nothing. In the app, "Convert a LiTiaotiao file" (next to Import) reads a file, the clipboard or an address and shows the summary and three choices: Save (save, share or copy `t-agent-skip-rules.json`), "Import these rules" (imports the converted set without fetching again; an address is kept for the daily refresh) and Cancel. Export of a set already gives our format. The same code runs on the command line: `node scripts/skip-rules-convert.js <in.json|URL> [-o out.json] [--summary]` converts a file offline (an address through the same guarded fetch), writes our format to standard output or `-o`, and the summary to standard error. Exit 0 when done (even when some rules were skipped), 1 for a usage error or input that is not a LiTiaotiao file, 4 when the fetch fails. The command is not added to `tcli` or a skill.
