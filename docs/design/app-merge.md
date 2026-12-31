# One repository and one app: merging T-Input and T-Browser into T-Agent

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Design only (2026-12-29): merging T-Input and T-Browser into this repository and the one Android app: layout, history, processes, licences, voice input and clipboard auto-send, the desktop apps' updates, phases, retiring the old repositories, the owner's decisions.

**State (2026-12-30): phases 0, 1, 2 and 4 are built, and of phase 5 the bookmark sync** (phase 4, the phone browser: [browser-app-android.md](browser-app-android.md), history hashes in [browser-android-history-map.tsv](browser-android-history-map.tsv); the keyboard is in the repository and the app, with voice input and clipboard auto-send; what it is now: [input.md](input.md); the Mac microphone, spike S5, is not yet tried). Differences from the plan below: the page's Keyboard app has no Mac install button or automatic rebuild yet, and the dictionary is downloaded by the phone only (the engine does not pass it on). Phases 3, 5 and 6 are design.

The owner's decisions (2026-12-29):

- T-Input (the input method) and T-Browser move into this repository, code and apps. In the end `t-agent` is the only repository: all code, history, releases, issues and documents. Nothing is developed or released from `t-browser` or `t-input`.
- On Android the keyboard and the browser are part of the one T-Agent app: one login, one update, direct clipboard sync.
- T-Input's code becomes public with this repository.
- The input method supports Chinese and voice input. Voice (Chinese first, mixed Chinese and English) is in the first feature phase after the move, with clipboard auto-send, on the Android keyboard and the Mac input method.

Sizes and file facts below were read on 2026-12-29. "Not checked" means what it says.

## Why T-Browser was split out

It was split on 2026-12-24 (`t-browser` 3.0.0), and t-agent removed the source on 2026-12-25 (v2.356.0). No written reason for the split itself was found. What is recorded: the owner chose a public repository with its own version line, and then dropped the plan in which t-agent built the app from a pinned t-browser release, preferring the simplest split with the fewest links between the two. The links that remained are copies: `shared/` and `vendor/t-agent/` in t-browser (kept by a sync script and a weekly check) and `lib/browser-app-contract/` here. The merge removes all of them.

The Android browser design (`docs/design/android-app.md` of t-browser) says the browser must **not** be part of the T-Agent app, because that app holds a VPN, accessibility services and other strong permissions. The owner's decision replaces this. The risk it named stays, and "Processes" below is the answer to it.

## Target layout

```
apps/android/            one Gradle project, one APK
  app/                   :app       the T-Agent app as today
  keyboard/              :keyboard  the InputMethodService and its views (was t-input android/app)
  rime/                  :rime      librime and its JNI layer (was t-input android/engine)
  browser/               :browser   the phone browser (was t-browser android/app)
  core/                  unchanged: the Go VPN core (not a Gradle module)
apps/browser/            the desktop T-Browser (Electron), with its own package.json and lockfile
apps/input-macos/        the Mac input method (was t-input mac/)
apps/input-shared/       Rime pins, patches and the fetch and assemble scripts (was t-input shared/)
docs/design/             browser-app-*.md, input-*.md
```

- **Recommendation:** keyboard and browser are Android library modules. Their manifests declare the service and the activities with their own `android:process`; `:app` only depends on them. The rule "`core/` is plain Kotlin without Android imports, with unit tests" applies to each.
- `apps/browser` keeps its own `package.json`. Electron must never become a dependency of the root `package.json`: every engine runs `npm ci` there.
- The copies go away. The browser imports `lib/browser-shared/`, the Chrome extension's recorder and the page's theme, icons and dictionary from their real paths, and its build packs what it needs. The four files of `lib/browser-app-contract/` move to `lib/` and have one copy. `sync-from-t-agent.js`, `sync-browser-app-contract.js` and their tests are removed.
- The section "T-Browser lives in t-browser" of `AGENTS.md` is removed.

## Bringing the history over

**Recommendation:** rewrite each old repository's paths on a throwaway clone with `git filter-repo --to-subdirectory-filter` style rules, then merge into t-agent with `--allow-unrelated-histories` in an ordinary merge commit. `git log -- apps/browser/...` and `git blame` then work. Commit hashes change, so commit a two-column map (old hash, new hash) next to the design notes. `git filter-repo` is not installed here; fetch it into a scratch folder, no global install.

- **T-Browser:** its 433 commits begin with a filtered copy of t-agent's own history (from v2.121.0). Those are already here under their original hashes. Import only the commits from `2535604` ("Move the app to the repository root", 2026-12-24) on, 88 on `main`, grafted onto the t-agent commit they started from. This avoids two copies of the same history.
- **T-Input:** all of `main` (9 commits).
- **Tags:** import t-browser's 18 tags as `browser/vX.Y.Z`. Without the prefix, `v3.0.0` and later would collide with t-agent's own tags one day. t-input has no tags.
- Size is no concern: t-browser packs to 6.7 MB, t-input is about 1 MB, t-agent's pack is 622 MB.

Unfinished work that a plain clone would miss:

- **T-Input has an unpushed stash** ("unfinished clipboard handover to the T-Agent app, stopped for the merge into t-agent"). It exists only in `~/.torin/work/t-input` on one Mac. Save it to a branch before anything else.
- t-agent has the other half of that handover on the local branch `feat/tinput-clipboard` (`987cc2e74`, `KeyboardClipProvider`), not merged. See "Clipboard auto-send".
- t-browser's `feat/android-app` (2 commits) and `docs/android-design` (1 commit) are not merged into its `main`. Both are on GitHub. Another session may be working in these worktrees: ask it to finish or hand over first.
- The other local t-browser branches are merged.

### Making T-Input public: the history check

Checked: every commit on all refs of t-input (diffs searched for key and token patterns, private keys, private paths and addresses, company names, file names and large blobs).

- **No keys, tokens, passwords, pairing files, signing files or typed words found.** `.gitignore` keeps them out.
- Binary content: only the Gradle wrapper jar. Verify its checksum against Gradle's published value before the import.
- The 9 commits carry the author address `torin@192.168.1.57` (a private network address). This repository's commits already carry the same one, so nothing new is shown.
- Bundle id `com.torinmars.inputmethod.TInput` names the public GitHub account. The documents mention general paths under `~/.local`, the emulator, and an open question about a company computer. Nothing identifies a company.
- Chinese text in code and tests is test input and labels only.
- Not done: no dedicated secret scanner was run (none is installed). **Recommendation:** run one on a fresh clone in phase 0. The stash is not imported as it is; its diff showed no secrets in the same search.

t-agent's `test/i18n.test.js` will fail on the imported code: Chinese in `zh-Hans.lproj`, in Swift and Kotlin test fixtures and in the key and mode labels. Move user-facing Chinese into the dictionaries (`.lproj`, `res/values-zh`), extend the test's list of allowed places to `.lproj`, and write the few glyph labels as `\u` escapes.

## The one Android app

### Package, launcher entries, signing

- One package: `local.tagent.android`. `local.tinput.android` and `local.tagent.browser` are dropped.
- The keyboard appears in Android's keyboard list as "T-Input" from the T-Agent app.
- The browser has its own launcher entry, label and icon ("T-Browser"), its own `taskAffinity`, and the `VIEW http/https` filters for the default-browser role.
- The browser needs Android 10 (the browser role); the app supports Android 8. **Recommendation:** disable the browser's components by a resource flag below API 29.
- Signing: unchanged. There is no `signing.properties`, so releases are signed with the building machine's debug key. Keep that key: an update must have the same one. Back it up; with a keyboard and a browser inside, losing it means reinstalling and losing app data. The APK is public, the key is not.
- Who has the old apps: the emulator has `local.tagent.browser` (a test build) and not `local.tinput.android`. The owner says T-Input is installed by nobody, and t-browser's Android app was never released. The owner's phone was not checked.

### What a user loses

- A keyboard with no permissions at all and no network. This was T-Input's strongest privacy promise. **Recommendation:** replace it by an enforced rule: the `:keyboard` and `:rime` modules contain no network code except the voice and clipboard clients, and a test checks it.
- A browser with its own app sandbox (see below).
- Installing one without the others. The browser and keyboard stay off until the person turns them on.
- Android's warning when the keyboard is enabled now names T-Agent, an app that also has an accessibility service and can install updates. Phone makers' security checks may treat this combination harshly. Not tested on the owner's phone.

### Processes

- **Main process:** the app as today.
- **`:ime`:** the keyboard. A crash in librime then does not take down the VPN, notifications or the floating ball, and its memory (130 to 145 MB measured on the emulator) is separate.
- **`:browser`:** the browser's activities and WebViews.

Rules that follow:

- Two processes cannot share one WebView data folder, and `CookieManager` counts as WebView use. So `:ime` and `:browser` never read the app's login cookie. They ask the main process through a `ContentProvider` with `exported="false"`: "send this text to the shared clipboard", "give me a speech token", later "give me a browser token".
- `:browser` calls `WebView.setDataDirectorySuffix("browser")` before any WebView exists.
- `setWebContentsDebuggingEnabled(true)` is called only in `:browser`, only while "Let agent sessions use this browser" is on. It is a per-process switch, so the T-Agent page's WebView stays closed. An instrumented test checks that no DevTools socket exists for the main process.
- `TAgentApp.onCreate` runs in every process and must start only what its process needs.
- Ship release builds only: WebView turns debugging on by itself in debuggable builds and on `userdebug` phones, in every process.

What this does **not** give: all processes have the same user id. Web content runs in Android's sandboxed renderer processes, but a flaw that escapes into the `:browser` process could read the app's files, including the T-Agent login cookie and VPN profile. Only a second application id would separate them, and the owner chose one app. **Recommendation:** accept it, keep `:browser` free of any bridge into app code, and state it on the browser's page.

Also: anyone with adb access to the phone can use the DevTools socket while agent control is on, and T-Agent's Remote ADB gives engine sessions adb access. **Recommendation:** agent control and Remote ADB forwarding are never on at the same time; the app says why.

### Permissions

- The keyboard adds no permission: `INTERNET` and `RECORD_AUDIO` are already declared. The service needs `BIND_INPUT_METHOD`.
- The browser adds `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION` (only for sites the person allows) and `CREDENTIAL_MANAGER_SET_ORIGIN` (passkeys).

### Size and updates

- T-Agent release APK today: 30.1 MB. T-Input debug APK: 29 MB, of which the Rime data is 18.5 MB compressed (50 MB unpacked), `librime.so` 5.1 MB unpacked, the rest mostly unshrunk libraries the T-Agent APK already has. T-Browser release APK: 2.5 MB, also mostly shared libraries.
- Estimate (not built): about 33 MB with keyboard and browser and no dictionaries, about 51 MB with them bundled.
- On the phone after setup: 48 MB of data plus 73 MB compiled; first compile 4.4 s on the emulator.
- Delta updates reuse unchanged zip entries, so bundled dictionaries would cost bandwidth once. They still add 18 MB to each GitHub Release asset, several times a day.
- **Recommendation:** do not bundle the dictionaries (see "Licences"). The keyboard types plain letters until they are installed.
- Building librime for Android needs the NDK, CMake 3.31.6, Python and about 940 MB of Boost headers in `vendor/`. Cache the built library by source hash, as `build-core.js` does, and add the tools to the machine that releases. An engine that builds the APK itself and lacks them must fall back to the GitHub Release.

## Licences

An engineering reading, not legal advice. Both this repository and its Releases are public. This repository declares no licence of its own.

- **rime-ice** (schemas, dictionaries, Lua scripts): GPL-3.0. Its word lists come from several sources whose terms were not checked.
- **librime, librime-lua:** BSD-3-Clause. **OpenCC:** Apache-2.0. **Boost:** BSL-1.0. **LevelDB, marisa-trie (BSD choice):** BSD. **yaml-cpp, Lua:** MIT. All need their notices with the binary.
- **Already here:** the VPN core is GPL-3.0 and shipped as a separate program with its notice; gramjs pulls in a GPL library (README).
- **T-Browser:** `electron-chrome-extensions` 4.10.0 is MIT; the app is built on the person's Mac, so no desktop binary is distributed.
- Squirrel and Trime (GPL): nothing was copied, and the rule stays.

Options for rime-ice:

1. **Bundle it, with notices.** Ship the GPL text, attribute it, and offer the matching source (attach rime-ice's source archive to a Release or give clear directions to the pinned tag). Open question: is the whole app then one GPL work, its Lua scripts running inside our engine? If so, the app would need a GPL-compatible licence.
2. **Download on first use (recommended).** The APK carries no rime-ice file. The engine or the phone fetches the pinned release from rime-ice's own GitHub page, checks the SHA-256, and shows its licence. We then distribute none of it. Cost: about 18.5 MB once, which from China can take a quarter of an hour directly; letting the engine fetch and pass it on is faster for the owner's devices. The Mac build fetches the same pins on the person's machine.
3. **Another dictionary.** `pinyin_simp` (Apache-2.0, small and old) or `rime_wanxiang` (CC-BY-4.0, large, more setup). This changes an approved choice and typing quality.

In every case add an "Open source notices" page for the keyboard's libraries (the app has one for the VPN core), and keep third-party data out of git.

## Voice input

### What exists and is reused

- **Server:** `services/speech.js` (settings, `createToken`: a 60 s Bailian token, or a signed Tencent address from `services/speech-tencent.js`) and `routes/speech.js` (`POST /api/speech/token`, which borrows the settings of a linked engine). Audio never passes through T-Agent and the provider key never leaves the engine.
- **Protocol:** `public/js/voice-input.js`: `createRecognizer` (Bailian Fun-ASR: `run-task`, audio, `finish-task`), `createTencentRecognizer` (signed address, audio at most twice real time, `{"type":"end"}`), 100 ms frames of 16 kHz mono PCM, audio buffered while the token is fetched, a 5 minute limit.
- **Android app:** `core/WsClient.kt` (the app's own WebSocket client), the HTTP call with the login cookie in `ClipboardSync.kt`, `EngineStore`. The page's voice input in the app already works through the WebView and is not changed. `SpeechBridge.kt` is text-to-speech, not recognition.
- **Mac app:** it grants the microphone to its web view only (`MainWindow.swift`). There is no native recording.

### Android keyboard

- New server mount `/api/android-app/speech/token` (the same router, behind the login and the main-engine gate). An older engine answers 404 and the keyboard says voice needs an update. No new pairing or token: this is what one app buys.
- New pure Kotlin `core/SpeechRecognizer.kt` for both providers. **Recommendation:** one JSON file of recorded protocol exchanges that both the JavaScript and the Kotlin tests replay, so they cannot drift.
- `:ime` records with `AudioRecord` at 16 kHz (no resampling), opens its own `wss` connection to the provider, shows partial text as composing text and commits it on release. Check that `WsClient` verifies the server's host name for a public provider.
- **Permission:** a service cannot ask. The first press opens a small activity that asks for `RECORD_AUDIO`; if the person already allowed it for the page's voice input, nothing is asked. A keyboard that is on screen may record; recording stops when it hides. No foreground service. Not yet tried on the owner's phone.
- **Network:** the token from the main engine (the app's usual addresses; prefer HTTPS or the private network), the audio straight to Alibaba or Tencent.
- Off in password fields and fields that ask for no personal learning.
- **Language:** the T-Agent voice setting. Tencent's `16k_zh_en` covers English inside Chinese. For Fun-ASR with the hint `zh` this must be tried with real sentences.

### Mac input method

- It talks only to the engine on the same Mac, over loopback. **Recommendation:** a narrow route `POST /api/input/speech-token`, accepted only from this computer with a token the engine writes to the data home (mode 0600), as the desktop browser's local pairing does. No login cookie and no pairing screen.
- Swift recognizer with the same shared protocol file; `AVAudioEngine` for recording; text inserted with `insertText`. A hold-to-talk key, following the approved Mac prototype. Off under Secure Event Input.
- **Microphone permission is the open question** (t-input spike S5, never run): whether macOS lets an input method process ask for and keep it. It needs `NSMicrophoneUsageDescription` and a stable signature; an ad hoc one changes with every build. **Recommendation:** sign with the local certificate `scripts/build-mac-app.js` already makes, and run S5 first. Fallback if it fails: T-Agent.app records and hands the text to the input method over a local socket.

### Effort and order

Agent working time, rough, without the owner's checks on real devices:

- Server routes and tests: about 1 hour.
- Android recognizer, recording, keyboard states, permission: 3 to 4 hours.
- Mac: the S5 spike 1 hour, then 2 to 3 hours; 2 hours more if the fallback is needed.
- Clipboard auto-send: 1 to 2 hours.

**Voice on Android does not wait for the whole merge.** Phase 1 moves only the keyboard into the app and phase 2 adds voice; the browser comes after. Everything is written once, in its final place. The server route and the Kotlin recognizer can even be written before the import. Adding voice to the standalone T-Input first would mean a pairing screen and token that are thrown away: do not.

## Clipboard auto-send

The first feature after the move, with voice. Android lets the selected keyboard read the clipboard.

- `:ime` listens for clipboard changes and, when shown, offers a copy at most 5 minutes old. It hands the text to the main process, which posts it as a tap on Send does ("Phase 2: the Android app" in [shared-clipboard.md](shared-clipboard.md)).
- **Skipped:** clips marked sensitive (`EXTRA_IS_SENSITIVE`, both spellings), anything copied while a password field has the cursor, the app's own received clips (no echo), empty or over 200,000 characters, the same text twice. Text only. No queue; nothing is logged.
- Limit: an app that does not mark its secret clips, outside a password field, is not recognised.
- The switches of a tap on Send apply, plus one device setting "Send what I copy". The shared clipboard app is off by default.
- Reuse the rules and tests of branch `feat/tinput-clipboard`. Its exported provider with a signature check is no longer needed: the provider becomes `exported="false"`.
- The Mac already sends its clipboard by itself; nothing to add there.

## Desktop

### The Mac input method

- **Built (2026-12-31):** the automatic update of an installed copy ("Updating" in [input.md](input.md)); the "Install" button is not.
- **Recommendation:** T-Agent builds, installs and updates it, not the T-Agent Mac app itself. `npm run build:mac-input`, an "Install" button on the app's page for the first time, and afterwards an automatic rebuild when its sources changed, the same pattern as `services/mac-app-autobuild.js`. It keeps its own bundle (macOS requires it in `~/Library/Input Methods`).
- It needs the command line tools and the pinned librime download (the official universal binary; no Boost).
- **Installed now:** version 0.1.0 in `~/Library/Input Methods/T-Input.app` on TM1 and K01. The identifier is `com.torinmars.inputmethod.TInput` on both (the Mac one is not `local.*`; only the Android package was).
- **Recommendation:** keep the identifier and the folder, so it is replaced in place and stays enabled. Stop the running process after replacing; a logout may be needed. The change of signature may need the input method to be added again.
- **Learned words:** they live in `~/Library/Application Support/T-Input/`. That folder does not exist on either Mac, so there is nothing to migrate. The installer never deletes it.
- Word sync (t-input's phase 6) stays a later feature.

### T-Browser: keeping installed copies updating

How the updater works (`main/updater.js`): the installed app clones `https://github.com/TorinMars/t-browser.git`, reads `version` from the root `package.json` of `main`, and when it is higher runs `npm ci` and `scripts/build-browser-app.js` at the root. It cannot follow a move into `apps/browser` by itself.

Installed copies found: K01 (3.9.0, has the updater). Not on TM1.

**Recommendation, a bridge release:**

1. In t-agent, `apps/browser` is complete and builds from a fresh clone. Its `package.json` keeps the browser's own version line.
2. Release **3.10.0 from t-browser**, the last one: the updater now clones t-agent into a new folder (`source-t-agent`), reads `apps/browser/package.json`, and builds there. Nothing else changes, so the old updater can build it.
3. Release 3.11.0 from t-agent. Check on K01: update 3.9.0 to 3.10.0 from the menu, then 3.10.0 to 3.11.0.
4. Only then archive t-browser. Archived repositories stay readable, so a copy that was offline still finds 3.10.0 later.

Copies older than the updater (it arrived on 2026-12-28) update by hand; say so in the final README of t-browser.

Versions and releases:

- The browser keeps `3.x`. Switching to t-agent's `2.x` would look older to every installed copy.
- A release that changes `apps/browser` also raises its version; `scripts/release.js` does it and `release-publish.js` adds the tag `browser/vX.Y.Z`. No separate GitHub Release: the t-agent Release note covers it.
- The signing certificate "T-Agent Browser Local Signing", the bundle id and the profile folder stay, so passwords and cookies survive.
- Each update check fetches a shallow copy of all of t-agent, more than today.

The phone browser's version is the app's (`VERSION.json`), no longer t-browser's `package.json`.

## Apps registry and settings

By "The gate for new features" in [apps-and-navigation.md](apps-and-navigation.md):

- **New app `input`** ("Keyboard"). App, not core. Not pinned by code. Its own page `app:input`: the Mac install and update state, and the door to the phone's native screen (`openApp:input`). Platforms web, android, macos. Default off.
- **T-Browser:** **recommendation:** extend the existing `browser` entry ("Browser extension", retitled "Browser") with the android platform, not a second entry. The phone's browser settings are a part of that page and a native screen. Agent control on the phone is off by default and switched only by the person.
- **Shared clipboard:** "Send what I copy" is a device setting of the existing `clipboard` app.
- **Voice:** the existing voice settings. No new Settings group.
- Every new setting goes into `lib/settings-registry.js` or is listed there with its reason; keyboard and microphone switches are for the person only. New server keys into `lib/server-state-keys.js`. Text in English and Chinese, Android strings in `values` and `values-zh`.

## Tests and CI

Today: t-agent's Test workflow takes about 3 minutes (Ubuntu). t-browser's CI runs two macOS jobs, about 6 to 20 minutes.

- **Recommendation:** separate jobs with path filters, so an ordinary t-agent release does not wait for Electron or Gradle:
  - `browser` (macOS; unit and Electron tests) when `apps/browser/`, `lib/browser-shared/` or the shared page files change;
  - `input-macos` (macOS; `swift test`) when `apps/input-macos/` changes;
  - `android` (Ubuntu; JVM tests) when `apps/android/` changes. New, and worth it once a keyboard lives here.
- The repository is public, so these minutes are free.
- Browser tests run through `scripts/run-tests.js` (time limits); t-browser uses a bare `node --test`. Add test areas `browser-app` and `input` to `scripts/test-manifest.js`.
- The NDK build of librime and the Electron app tests stay out of the release gate except when their sources change.
- A push that changes `lib/browser-shared` now also breaks or passes the browser at once, which replaces the weekly copy check.

## Retiring the old repositories

**Recommendation: archive both on GitHub. Never delete.**

State on 2026-12-29: neither has open issues or pull requests. t-browser is public with 18 releases (3.0.0 and 3.0.1 carry source archives); t-input is private with none.

Steps, the last phase:

1. Every branch is merged, imported or written off by name; the stash is saved; the other session has handed over.
2. History and tags are imported; a fresh clone of t-agent builds every app.
3. The bridge release is out and K01 is on a version from t-agent.
4. The last commit of each old repository replaces the README: moved to `TorinMars/t-agent`, where, and how to install. Keep t-browser's **code** on `main`: the old updater builds it.
5. Disable t-browser's workflows (CI and the weekly copy check). Archive both. t-input stays private; its public life is in t-agent.
6. Move the documents, the agent memory notes and T-Attention items of those projects to this one. Remove their local worktrees only after the owner agrees.

What deletion would lose: the update address of every installed desktop browser (its updater would fail for good unless the copy is already past the bridge); the releases, their notes and files; the tags and pull request history; the original commit hashes that documents and notes quote. Archiving costs nothing and can be undone.

## Phases

Each can be released on its own.

- **0. Prepare.** Owner's decisions below. Save the stash. Secret scan. Ask the t-browser session to finish. **Checks:** scan report, clean branch list.
- **1. The keyboard moves in.** History import of t-input; `apps/android/keyboard` and `rime`, `apps/input-macos`, `apps/input-shared`; dictionaries by download; notices; registry entry `input`; `AGENTS.md`, i18n rules, CI jobs. **Checks:** all earlier t-input tests; typing Chinese on the emulator and on one Mac; no DevTools socket or new permission for the main app; APK size; an update installs over the old app and keeps its data.
- **2. Voice and clipboard auto-send** (the first feature phase). **Checks:** protocol tests shared with the page; tests of what is skipped; one mixed Chinese and English sentence by the owner on the phone and on each Mac; spike S5 first on the Mac.
- **3. The desktop browser moves in.** History import, `apps/browser`, copies removed, bridge release 3.10.0, then 3.11.0. **Checks:** browser unit and Electron tests here; K01 updates twice from the menu and keeps its profile and default-browser role.
- **4. The phone browser joins the app (built, 2026-12-30).** `apps/android/browser` in `:browser`, a browser only, as t-browser's Android phase 1. **Checks:** its instrumented tests; a test that the main process has no DevTools socket (`test/browser-android.test.js`: only the app calls `setWebContentsDebuggingEnabled`, and only in a debug build); the login cookie is not visible to pages; default-browser role. Differences: the switch is Android's component state (the activity is disabled in the manifest, so no resource flag is needed below Android 10); only the three commits of t-browser's `feat/android-app` were imported (the gradle wrapper and build files of its old project were left out).
- **5. Phone browser with T-Agent** (pairing without a code through the app's login, bookmark sync, agent control), as t-browser's Android design, phases 2 to 4. **Built:** bookmark sync ("Bookmark sync of the phone browser" in [browser-app-data.md](browser-app-data.md)): the main process gets the token and leaves it in a private file, and `BrowserSyncProvider` (not exported) is how `:browser` asks for it. Agent control is not built. **Checks:** its route and gate tests and a security review.
- **6. Retire the old repositories** (above). It needs phases 1, 3 and 4; not phase 5.

Phases 1 to 2 and phase 3 do not depend on each other. But both edit release scripts, `AGENTS.md` and CI, so run them one after another.

## Risks

- **The Mac microphone for an input method may not work** (not tried). Fallback above; it does not stop the merge.
- **A browser and a keyboard in one app with the VPN and accessibility service:** a browser flaw reaches more. Android may warn or block the sideloaded app more strongly.
- **rime-ice's licence** if it is ever bundled.
- **Build weight:** NDK and Boost on the releasing machine; a failure would block every T-Agent release, because each carries an APK. Cache the native build and let the release say when it is stale.
- **Release cadence:** the browser and keyboard now ship with several releases a day. The keyboard restarting during an update while the person types should be checked in phase 1.
- **The updater move** can strand a copy if 3.10.0 is wrong. Test it on a copy of 3.9.0 before publishing.

Nothing found stops the plan.

## Decisions for the owner

1. **Dictionaries:** download on first use (recommended), or bundle rime-ice with GPL duties, or change the dictionary?
2. **One user id for browser and T-Agent:** accept that a browser flaw could reach the T-Agent login (recommended, with the separate process), or keep the phone browser a second app?
3. **History:** rewritten paths with a hash map (recommended), or a plain merge that keeps hashes but loses per-path history?
4. **Speech provider:** which is set in T-Agent now? It is built and tried first; the other follows.
