'use strict';
// The data of the test runner (scripts/run-tests.js) and of the selection of `npm run test:changed` (scripts/test-select.js).
// "Test runner" in docs/design/page-bundles-and-tests.md explains every field and how to add a browser script or an expensive test.
// Paths are repository paths with "/"; globs know `*` (not across "/"), `**`, `?` and `{a,b}`.

const H = 'scripts/h5-shell/';
const T = 'extensions/chrome/test/';

module.exports = {
  // Time limits in seconds, by kind of file. `--timeout <s>` overrides them all; `fileTimeouts` and `expensive[].timeout` name one file.
  timeouts: { unit: 240, browser: 420, expensive: 600 },
  fileTimeouts: {},

  // Files that have a job of their own in the Test workflow (`.github/workflows/test.yml`, job "unit go"): `--shard i/n` leaves them out of the cut,
  // so the shards share the other files, and the workflow runs each of them by name (a test checks that the workflow names every one).
  ownJob: ['test/android-core-go.test.js'],

  // Test files that run programs they just wrote (a fake `open`, a shim, a compiled binary). On macOS the system scans every new executable
  // before it first runs, and the scans queue up under parallel runs, so the runner starts at most `maxParallel` of them at the same time.
  execsFreshFiles: {
    maxParallel: 2,
    files: [
      'test/agent-skills.test.js', 'test/attention-claude-context.test.js', 'test/clipboard-shims.test.js',
      'test/data-home.test.js', 'test/fs-read.test.js', 'test/install-project.test.js',
      'test/install-script.test.js', 'test/mac-app-build.test.js', 'test/mac-app-swift.test.js', 'test/ios-app-swift.test.js', 'test/attention-widget-swift.test.js',
      'test/open-link.test.js', 'test/task-move.test.js', 'test/uninstall.test.js', 'test/vscode-extension-install.test.js',
      'scripts/test-h5-tui-wheel-browser.cjs', 'test/terminal-claude-backend.test.js', 'test/terminal-agent-backends.test.js', 'test/terminal-backend-switch.test.js', 'test/terminal-fork.test.js',
    ],
  },

  // Expensive test files: they run only when the hash of their inputs (and of the toolchain) differs from the one recorded at their last
  // passing run. `inputs` are globs; the test file itself is always an input. `toolchain` is a command whose output names the toolchain.
  // `env` lists environment variables that change what the test does. `--all` and a file named on the command line run regardless.
  expensive: [
    {
      file: 'test/mac-app-build.test.js',
      inputs: ['apps/macos/**', 'scripts/build-mac-app.js', 'scripts/mac-app/**', 'lib/swift-toolchain.js', 'lib/mac-app-source.js'],
      toolchain: ['swiftc', '--version'], env: ['TA_SKIP_SWIFT_APP'],
    },
    { file: 'test/mac-app-swift.test.js', inputs: ['apps/macos/**'], toolchain: ['swiftc', '--version'] },
    { file: 'test/ios-app-swift.test.js', inputs: ['apps/ios/**', 'scripts/ios-app/**'], toolchain: ['swiftc', '--version'] },
    // The Gradle build of the Android app (unit tests and a debug APK) when a JDK 17 and the Android SDK are found; VERSION.json is not an input,
    // since every release changes it and only the version name would differ.
    { file: 'test/android-app.test.js', inputs: ['apps/android/**', 'scripts/android-app/**', 'services/app-pairing.js', 'test-support/skip-rules/**'], env: ['TA_SKIP_ANDROID_APP', 'JAVA_HOME', 'ANDROID_HOME'], timeout: 600 },
    // The Go tests of the VPN core (go test -race) and its build for the phone, when a Go 1.21 or newer is found.
    {
      file: 'test/android-core-go.test.js', inputs: ['apps/android/core/**', 'scripts/android-app/build-core.js'],
      toolchain: ['node', 'scripts/android-app/build-core.js', '--go-version'], env: ['TA_SKIP_ANDROID_CORE', 'TAGENT_GO'], timeout: 1500,
    },
    // The Go tests of the private network's member helper (apps/mesh, "The helper" in docs/design/private-network.md), with the race detector and two userspace stacks back to back
    // over loopback; they need no network. Skipped where no Go 1.21 or newer is found or TA_SKIP_MESH_GO is set.
    {
      file: 'test/mesh-go.test.js', inputs: ['apps/mesh/**'],
      toolchain: ['node', 'scripts/mesh/build.js', '--go-version'], env: ['TA_SKIP_MESH_GO', 'TAGENT_GO'], timeout: 900,
    },
    {
      file: 'test/attention-widget-swift.test.js',
      inputs: ['widgets/macos/**', 'services/attention-widget.js', 'services/settings-sync-store.js', 'lib/swift-toolchain.js', 'public/js/i18n*.js'],
      toolchain: ['swiftc', '--version'],
    },
    { file: 'test/install-project.test.js', inputs: ['install.sh', 'scripts/verify-node-pty.js'] },
    {
      file: 'test/install-script.test.js',
      inputs: ['scripts/install-claude-code.sh', 'scripts/claude-session-hook.js'],
    },
    { file: 'test/install-summary.test.js', inputs: ['install.sh'] },
    // The real T-Agent Browser (apps/browser), launched headless with Playwright's Electron launcher, when `cd apps/browser && npm install` has
    // downloaded the Electron binary. Set TA_SKIP_ELECTRON_BROWSER=1 to skip it on a Mac too.
    {
      file: 'test/browser-app-electron.test.js',
      inputs: ['apps/browser/**', 'test/fixtures/browser-extensions/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // The chrome.* behaviour of extensions in the real app: offscreen document, event listeners, webRequest and the windows they open.
    {
      file: 'test/browser-app-extension-api-electron.test.js',
      inputs: ['apps/browser/**', 'test/fixtures/browser-extensions/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // The toolbar and daily use of the app: completion, suggestions, downloads, the New Tab page, the language, gestures.
    {
      file: 'test/browser-app-toolbar-electron.test.js',
      inputs: ['apps/browser/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // The right click menus, pinned tabs, sound, many tabs and the bookmarks bar's menus in the real app (no menu is popped: a test reads them).
    {
      file: 'test/browser-app-menus-electron.test.js',
      inputs: ['apps/browser/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // The Chrome Web Store in the real app, with a local stand-in for the update service and packages signed with test keys.
    {
      file: 'test/browser-app-webstore-electron.test.js',
      inputs: ['apps/browser/**', 'test/fixtures/browser-extensions/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // Item 2.2: the real app paired with a real T-Agent bridge server, driven over the wire (tabs, snapshot, click, type, picture, the indicator).
    {
      file: 'test/browser-app-bridge-electron.test.js',
      inputs: ['apps/browser/**', 'lib/browser-shared/**', 'extensions/chrome/page.js', 'services/browser-bridge.js'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // Item 2.5: the gate's screens in the real app: the cover over a session's tab, an approval round trip over the wire, take over.
    {
      file: 'test/browser-app-gate-electron.test.js',
      inputs: ['apps/browser/**', 'lib/browser-shared/**', 'extensions/chrome/page.js', 'services/browser-bridge.js'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // What websites may do and what happens when a page fails (docs/design/browser-app-sites.md): the real app with local test pages, a
    // self-signed https server, a sign-in server, and a T-Agent bridge for the agent rule.
    {
      file: 'test/browser-app-sites-electron.test.js',
      inputs: ['apps/browser/**', 'lib/browser-shared/**', 'services/browser-bridge.js', 'test/fixtures/browser-app-leave/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // The diagnostics (docs/design/browser-app-diagnostics.md): the real app with a failing test extension, delivery to the store, the switch.
    {
      file: 'test/browser-app-diagnostics-electron.test.js',
      inputs: ['apps/browser/**', 'services/browser-bridge.js', 'services/browser-diag.js', 'test/fixtures/browser-app-diagnostics/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // The debug log (browser-app-diagnostics.md): the real app with a made-up extension that replaces navigator.credentials.
    {
      file: 'test/browser-app-debuglog-electron.test.js',
      inputs: ['apps/browser/**', 'test/fixtures/browser-app-passkeys/**'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'],
    },
    // Item 1.7: the packaging of T-Agent Browser.app (scripts/build-browser-app.js, its certificate helper and icon). Everywhere the injected-tools cases
    // run; on a Mac with `cd apps/browser && npm install` done, one real ad-hoc build with its --self-test (a few minutes the first time). VERSION.json
    // is not an input: every release changes it and only the version in Info.plist would differ.
    {
      file: 'test/browser-app-build.test.js',
      inputs: ['apps/browser/**', 'scripts/build-browser-app.js', 'scripts/browser-app-cert.js', 'scripts/browser-app/**', 'lib/browser-app-source.js', 'lib/browser-shared/**', 'extensions/chrome/page.js'],
      toolchain: ['apps/browser/node_modules/.bin/electron', '--version'], env: ['TA_SKIP_ELECTRON_BROWSER'], timeout: 900,
    },
  ],

  // Changed files that select a full run of the kinds named (the runner itself, the manifest, the lock file, the database and the server).
  fullRun: [
    { globs: ['package.json', 'package-lock.json'], kinds: ['unit', 'browser'], reason: 'dependencies or scripts changed' },
    { globs: ['db/schema.sql', 'db/index.js'], kinds: ['unit', 'browser'], reason: 'the database changed' },
    { globs: ['server.js'], kinds: ['unit', 'browser'], reason: 'the server entry changed' },
    { globs: ['scripts/run-tests.js', 'scripts/test-manifest.js', 'scripts/test-select.js', 'scripts/test-watchdog.cjs'], kinds: ['unit', 'browser'], reason: 'the test runner itself changed' },
  ],

  // The tests of the Chrome extension, `extensions/chrome/test/*.test.cjs`. They are not unit tests of test/ (the runner takes them by name:
  // `npm run test:quick -- extensions/chrome/test/<file>.test.cjs`), so `test:changed` selects them here: a changed test file selects itself, and a
  // changed source file selects the tests listed for it (`sources` and `tests` are globs). A source of the extension that a test of test/ names or
  // requires is selected through that test as for any file; list here the ones only these tests reach.
  extensionTests: [
    { name: 'keys', sources: ['extensions/chrome/keys.js'], tests: [T + 'keys.test.cjs', T + 'input-real.test.cjs'] },
    { name: 'frames', sources: ['extensions/chrome/frames.js'], tests: [T + 'frames.test.cjs'] },
    { name: 'actions', sources: ['extensions/chrome/actions.js'], tests: [T + 'actions.test.cjs', T + 'dialog.test.cjs'] },
    { name: 'capture', sources: ['extensions/chrome/capture.js'], tests: [T + 'worker.test.cjs', T + 'gate.test.cjs', T + 'shot-wait-real.test.cjs', T + 'cover-real.test.cjs'] },
    { name: 'downloads', sources: ['extensions/chrome/downloads.js'], tests: [T + 'downloads.test.cjs'] },
    { name: 'gate', sources: ['extensions/chrome/gate.js', 'extensions/chrome/wire.js'], tests: [T + 'gate.test.cjs', T + 'gate-approvals.test.cjs'] },
    { name: 'panel', sources: ['extensions/chrome/{sidepanel,popup,options}.{js,html}', 'extensions/chrome/{sidepanel,ui}.css'], tests: [T + 'sidepanel.test.cjs'] },
    { name: 'overlay', sources: ['extensions/chrome/overlay.js'], tests: [T + 'overlay.test.cjs'] },
    { name: 'cover', sources: ['extensions/chrome/cover.js'], tests: [T + 'cover-real.test.cjs', T + 'ownership.test.cjs', T + 'focus.test.cjs'] },
    { name: 'site', sources: ['extensions/chrome/site.js', 'extensions/chrome/psl-data.js'], tests: [T + 'site.test.cjs'] },
    { name: 'steps', sources: ['extensions/chrome/steps.js'], tests: [T + 'steps.test.cjs'] },
    { name: 'risk', sources: ['extensions/chrome/risk*.js'], tests: [T + 'risk.test.cjs', T + 'approvals.test.cjs'] },
    { name: 'redact', sources: ['extensions/chrome/redact-vectors.json'], tests: [T + 'redact.test.cjs'] },
    { name: 'page recorder', sources: ['extensions/chrome/page.js'], tests: [T + 'page.test.cjs', T + 'input-real.test.cjs', T + 'record-input-real.test.cjs', T + 'record-window.test.cjs', T + 'shot-wait-real.test.cjs'] },
    { name: 'worker', sources: ['extensions/chrome/background.js'], tests: [T + 'worker.test.cjs', T + 'focus.test.cjs', T + 'ownership.test.cjs', T + 'cover-real.test.cjs', T + 'frames.test.cjs', T + 'record-input-real.test.cjs', T + 'record-window.test.cjs', T + 'shot-wait-real.test.cjs'] },
    { name: 'fixture pages', sources: ['extensions/chrome/test/pages/**'], tests: [T + 'extension.test.cjs', T + 'actions.test.cjs', T + 'input-real.test.cjs', T + 'record-input-real.test.cjs', T + 'shot-wait-real.test.cjs', T + 'cover-real.test.cjs', T + 'risk.test.cjs'] },
  ],

  // Changed files that no test can be affected by.
  ignore: ['.gitignore', '.github/**', 'LICENSE*', '.claude/**', '.codex/**'],

  // Unit tests that read whole folders of sources and so name no single file: a changed file that matches `sources` selects the test. It does not count as
  // covered by that (a source that nothing else reaches is still a full run).
  sourceScans: [
    { test: 'test/h5-undeclared-names.test.js', sources: ['scripts/h5-shell/**', 'scripts/mindmap/**', 'scripts/notebook/**', 'public/js/*.js', 'lib/*.{js,mjs}', 'services/attention-schedule.js'] },
  ],

  // Files that tests load without a path the selection can follow: a require() with a computed name (`i18n-zh-${name}.js`), a list of file
  // names read in a loop. A changed file that matches `sources` selects every unit test whose text contains `mention`.
  sharedLoads: [
    { name: 'Chinese dictionaries', sources: ['public/js/i18n-zh-*.js'], mention: 'i18n-zh-' },
  ],

  // Sources of the page. A file here that no area claims selects a full run of the browser scripts, as does any file of "shellWide".
  pageRoots: ['public/', 'scripts/h5-shell/', 'scripts/mindmap/', 'scripts/notebook/'],

  // The built page bundles ("Page bundles and chunks" in docs/design/page-bundles-and-tests.md). They are derived files: a change of an output selects no
  // browser script by itself. The browser scripts that a changed SOURCE of the bundles can affect are the ones whose last passing run loaded an output that
  // contains it (the load records of the runner, "Load records" in "Test runner"); `freshTest` proves that the outputs on disk are the build of the sources, and
  // is selected whenever an output or a source of the bundles changed. Without the records (`--no-loads`, or the build failed) every output is shell-wide.
  //   outputs   globs of the build outputs
  //   urlRoot   the folder that serves them: the URL /js/h5-shell.js is the file <urlRoot>/js/h5-shell.js
  //   freshTest the unit test that builds the bundles in memory and requires the files on disk to be exactly that
  bundle: {
    outputs: ['public/js/h5-shell.js', 'public/js/chunks/**'],
    urlRoot: 'public',
    freshTest: 'test/page-bundles-fresh.test.js',
  },

  // Everything that every page of the shell depends on: a change here selects every browser script.
  shellWide: [
    'public/js/h5.js', 'public/h5.html', 'public/css/h5.css', 'public/css/markdown.css',
    'public/js/i18n.js', 'public/js/i18n-zh-*.js', 'public/js/local-keys.js', 'public/js/page-state.js', 'public/sw.js', 'public/manifest-h5.json',
    'public/vendor/**', 'lib/static-assets.js', 'lib/service-worker.js',
    'scripts/build-page-bundles.js', 'scripts/h5-shell-test-script.cjs', 'scripts/settings-test-helper.cjs', 'scripts/browser-test-wait.cjs', 'scripts/browser-test-text.cjs',
    'scripts/h5-activity-stream-mock.cjs', 'scripts/h5-input-row-kit.cjs',
    H + 'App.jsx', H + 'Confirm.jsx', H + 'waiting.mjs', H + 'store.mjs', H + 'use-store.mjs', H + 'shared-store.mjs', H + 'shell-core.mjs', H + 'theme.mjs', H + 'Form.jsx',
    H + 'Icons.jsx', H + 'TextField.jsx', H + 'common.jsx', H + 'agent-mark.mjs', H + 'entry.jsx', H + 'lazy-screens.jsx', H + 'local-keys.mjs', H + 'Dialogs.jsx',
    H + 'Header.jsx', H + 'back.mjs', H + 'zoom.mjs', H + 'list-drag.jsx', H + 'motion.mjs', H + 'PageTheme.jsx', H + 'undoable-delete.mjs',
    H + 'overlay.mjs', H + 'StateDot.jsx', H + 'session-state.mjs', H + 'session-look.mjs', H + 'SessionIndicator.jsx',
  ],

  // Areas: source globs -> the browser scripts they can affect.
  areas: [
    {
      name: 'attention',
      sources: [H + 'Attention*.jsx', H + 'attention-*.mjs', H + 'bound-schedules.mjs', H + 'Calendar*.jsx', H + 'calendar-*.mjs', H + 'screen-attention.jsx', H + 'guide-model.mjs',
        'services/attention*.js', 'routes/attention*.js', 'lib/attention-*.js', 'lib/lunar.js', 'widgets/macos/**', H + 'map-task-links.mjs', 'lib/map-task-link.js', H + 'map-session-links.mjs', 'lib/map-session-link.js'],
      tests: ['scripts/test-h5-attention*-browser.cjs', 'scripts/test-h5-open-attention-link-browser.cjs', 'scripts/test-h5-map-task-links-browser.cjs', 'scripts/test-h5-mindmap-task-e2e-browser.cjs'],
    },
    {
      name: 'prototypes',
      sources: [H + 'Prototype*.jsx', H + 'prototypes-model.mjs', H + 'ago.mjs', H + 'prototype-canvas.mjs', H + 'prototype-handles.mjs', H + 'prototype-layers.mjs', H + 'prototype-properties.mjs', H + 'prototype-swipe.mjs', H + 'prototype-zoom.mjs', H + 'prototype-hold.mjs', H + 'prototype-pins.mjs', H + 'prototype-icons.mjs', H + 'prototype-words.mjs', H + 'prototype-edit-model.mjs', H + 'screen-prototypes.jsx', H + 'dense-rows.mjs', 'lib/prototype-doc.js', 'lib/prototype-anchor.js', 'lib/prototype-diff.js', 'lib/prototype-edit.js', 'services/prototype*.js', 'routes/prototype.js',
        'routes/tcli-prototype.js', 'scripts/tcli-proto.js'],
      tests: ['scripts/test-h5-prototypes-browser.cjs', 'scripts/test-h5-prototype-versions-browser.cjs', 'scripts/test-h5-prototype-swipe-browser.cjs', 'scripts/test-h5-prototype-zoom-browser.cjs', 'scripts/test-h5-prototype-comment-keyboard-browser.cjs', 'scripts/test-h5-prototype-anchor-browser.cjs', 'scripts/test-h5-prototype-canvas-browser.cjs', 'scripts/test-h5-prototype-handles-browser.cjs', 'scripts/test-h5-prototype-multi-browser.cjs', 'scripts/test-h5-prototype-props-browser.cjs', 'scripts/test-h5-prototype-layers-browser.cjs', 'scripts/test-h5-dense-lists-browser.cjs'],
    },
    {
      name: 'own-words',
      sources: [H + 'keep.mjs', H + 'CommandBar.jsx', H + 'command-index.mjs', H + 'attention-feed.mjs', H + 'Memories*.jsx', H + 'ClipboardApp.jsx'],
      tests: ['scripts/test-h5-own-words-browser.cjs'],
    },
    {
      name: 'mail',
      sources: [H + 'Mail*.jsx', H + 'mail-*.mjs', H + 'screen-mail.jsx', H + 'dense-rows.mjs', 'lib/mail-*.js', 'services/mail*.js', 'routes/mail.js', 'routes/tcli-mail.js', 'scripts/tcli-mail.js', 'test-support/fake-imap.js'],
      tests: ['scripts/test-h5-mail-browser.cjs', 'scripts/test-h5-dense-lists-browser.cjs'],
    },
    {
      name: 'learn-and-listen',
      sources: [H + 'Learn*.jsx', H + 'learn-*.mjs', H + 'screen-learn*.jsx', H + 'ListenDock.jsx', H + 'listen-dock.mjs', H + 'key-feedback.mjs', H + 'key-haptics.mjs', 'routes/learn*.js', 'services/learn*.js',
        'services/phonetics.js', 'services/speech.js', 'services/speech-tencent.js', 'routes/speech.js', 'public/js/learn-collect.js', 'public/js/voice-*.js', 'public/js/word-translate.js'],
      tests: ['scripts/test-h5-learn*-browser.cjs', 'scripts/test-h5-key-haptics-browser.cjs', 'scripts/test-h5-voice-toggle-browser.cjs', 'scripts/test-h5-voice-bubbles-browser.cjs', 'scripts/test-h5-voice-engine-browser.cjs',
        'scripts/test-voice-keep-mic-browser.cjs', 'scripts/test-voice-start-browser.cjs', 'scripts/test-word-translate-browser.cjs', 'scripts/test-h5-link-shared-browser.cjs'],
    },
    {
      name: 'settings',
      sources: [H + 'Settings*.jsx', 'services/claude-backends.js', 'routes/claude-backends.js', 'lib/claude-backends.js', H + 'screen-settings.jsx', H + 'settings-*.mjs', H + 'ScopeLabel.jsx', H + 'DeviceTarget.jsx', H + 'device-*.mjs', H + 'MainEngine.jsx', H + 'main-engine*.mjs', H + 'core-fetch.mjs', H + 'page-scope.mjs', H + 'VersionUpdates.jsx', H + 'AgentChanges.jsx',
        H + 'KeyboardSettings.jsx', H + 'MouseHandleSettings.jsx', H + 'StorageSettings.jsx', H + 'TranslateSettings.jsx', H + 'VoiceSettings.jsx', H + 'WorkdirSettings.jsx', H + 'BailianSettings.jsx', H + 'bailian-status.mjs', H + 'KeyFrom.jsx', H + 'screen-dialogs.jsx', H + 'oss-test.mjs', H + 'passkey-hint.mjs', H + 'unsaved-cards.mjs', 'routes/device-settings.js', 'routes/settings-sync.js', 'services/settings-sync*.js', 'lib/settings-registry.js', 'services/agent-settings.js', 'routes/tcli-settings.js', 'lib/internal-request.js', 'scripts/tcli-settings.js', 'routes/setting-requests.js', 'services/linked-answers.js', H + 'LinkedAnswersSettings.jsx'],
      tests: ['scripts/test-h5-settings*-browser.cjs', 'scripts/test-h5-device-settings-browser.cjs', 'scripts/test-h5-agent-settings-browser.cjs'],
    },
    {
      name: 'engines-and-updates',
      sources: [H + 'Engines.jsx', H + 'engine-errors.mjs', H + 'link-paste.mjs', H + 'LinkedUpdates.jsx', H + 'Update*.jsx', H + 'VersionSkew.jsx', H + 'Restart.jsx', H + 'restart-wait.mjs', H + 'update-check-failure.mjs', H + 'update-source-text.mjs', H + 'UpdateSourceSetting.jsx', H + 'screen-update-ready.jsx', H + 'update-ready.mjs', H + 'update-ready-model.mjs', 'services/update-prepare.js', 'lib/update-check-error.js',
        'services/update-source.js', 'services/update-serve.js', 'routes/update-source.js', 'services/release-store.js', 'services/release-asset.js', 'services/browser-app-fetch.js', 'lib/browser-app-archives.js', 'lib/source-tar.js', 'routes/release-store.js', 'services/archive-updater.js', 'scripts/release-publish.js', 'scripts/build-record.js',
        H + 'EnvironmentCompare.jsx', H + 'environment-compare.mjs', H + 'PairingDialog.jsx', H + 'PeerFs.jsx', H + 'EngineExec.jsx', H + 'RemoteAccess.jsx',
        H + 'ServiceLinks.jsx', H + 'service-links-read.mjs', H + 'SignInHandover.jsx', H + 'sign-in-handover.mjs', H + 'PublicAddress.jsx', H + 'public-address.mjs', 'services/public-address.js', 'routes/public-address.js', 'lib/public-address.js', H + 'Passkeys.jsx', H + 'passkeys.mjs',
        H + 'passkey-codec.mjs', H + 'AccessLog.jsx', H + 'screen-update.jsx', H + 'screen-updated.jsx', H + 'screen-skew.jsx', 'services/update-manager.js', 'services/update-when-idle.js', 'services/service-links.js',
        'services/remote-*.js', 'services/engine-*.js', 'services/peer-fs*.js', 'services/engine-exec*.js', 'scripts/engine-exec-files-child.js', 'services/sign-in-handover.js', 'services/passkeys.js',
        'routes/service-links.js', 'routes/remote-*.js', 'routes/engine-v1.js', 'routes/peer-fs.js', 'routes/engine-exec.js', 'routes/environment.js', 'routes/access.js',
        'routes/sign-in-handover.js', 'routes/updated-notice.js', 'services/updated-notice.js', 'services/access-log.js', 'public/js/passkey-codec.js'],
      tests: ['scripts/test-h5-engine-name-browser.cjs', 'scripts/test-h5-update-linked-browser.cjs', 'scripts/test-h5-update-source-browser.cjs', 'scripts/test-h5-updated-notice-browser.cjs',
        'scripts/test-h5-update-all-browser.cjs', 'scripts/test-h5-update-ready-browser.cjs', 'scripts/test-h5-restart-browser.cjs', 'scripts/test-h5-environment-browser.cjs', 'scripts/test-h5-peer-fs-browser.cjs', 'scripts/test-h5-engine-exec-browser.cjs',
        'scripts/test-h5-service-links-browser.cjs', 'scripts/test-h5-sign-in-browser.cjs', 'scripts/test-h5-passkey-browser.cjs',
        'scripts/test-h5-access-log-browser.cjs', 'scripts/test-h5-phase2-browser.cjs', 'scripts/test-h5-entry-same-browser.cjs', 'scripts/test-h5-one-list-browser.cjs',
        'scripts/test-h5-offline-rows-browser.cjs', 'scripts/test-h5-shared-state-browser.cjs', 'scripts/test-login-handover-browser.cjs',
        'scripts/test-h5-link-shared-browser.cjs', 'scripts/test-h5-remote-open-browser.cjs', 'scripts/test-h5-telegram-relay-browser.cjs'],
    },
    {
      name: 'plugins-and-tools',
      sources: [H + 'Plugin*.jsx', H + 'plugin*.mjs', H + 'CatalogueList.jsx', H + 'catalogue-*.mjs', H + 'AppPage.jsx', 'services/apps-enabled.js', 'routes/apps.js', H + 'DevicePlugins.jsx', 'services/plugins-everywhere.js', 'routes/plugin-market.js', H + 'MarketDialogs.jsx', H + 'market-model.mjs', H + 'VscodeInstall.jsx', H + 'vscode-install-model.mjs', H + 'NotifierSettings.jsx', H + 'BrowserExtSettings.jsx',
        H + 'browser-ext-model.mjs', H + 'BrowserAppSettings.jsx', H + 'BrowserSites.jsx', H + 'AgentSkillsSettings.jsx', H + 'WantedSkills.jsx', H + 'wanted-skills.mjs', H + 'ClaudeCodeSettings.jsx', H + 'SharedRules.jsx', H + 'RestartContinueSettings.jsx', H + 'MacApp.jsx', H + 'mac-app-reopen.mjs', H + 'mac-app-watch.mjs', H + 'IphoneApp.jsx', H + 'AndroidApp.jsx', H + 'AppsGroup.jsx', H + 'PhoneAppGate.jsx', H + 'phone-apps.mjs', 'middleware/phone-apps-main-only.js', 'services/vpn.js', 'routes/vpn.js', 'services/vpn-core*.js', 'lib/engine-proxy.js', 'routes/vpn-engine-core.js', 'services/vpn-log.js', 'routes/vpn-log.js', 'scripts/tcli-vpn.js', 'scripts/tcli-adb.js', 'lib/remote-adb-frames.js', 'scripts/vpn-core.json', 'services/android-skip-rules.js', 'routes/android-skip-rules.js', 'lib/skip-rules*.js', 'lib/safe-fetch.js', H + 'AndroidPhones.jsx', H + 'android-phones-model.mjs', 'services/android-notices.js', 'routes/android-notices.js', 'services/engine-events.js', H + 'AppPairing.jsx',
        H + 'MouseBall.jsx', H + 'mouse-ball-model.mjs', H + 'screen-mouse-ball.jsx', H + 'HandleFan.jsx', H + 'FanButtons.jsx', H + 'idle-fade.mjs', H + 'fan-*.mjs', H + 'handle-options.mjs', H + 'FloatKeys.jsx', H + 'FloatKeysGate.jsx', H + 'float-keys-*.mjs', H + 'key-pad.jsx', H + 'StudyBubble.jsx', H + 'StudyHandle.jsx', H + 'study-*.mjs', H + 'input-block*.mjs', H + 'InputLine.jsx', 'services/browser-*.js', 'routes/browser-*.js', 'services/agent-skills.js', 'services/agent-skills-wanted.js',
        'routes/agent-skills.js', 'services/shared-rules.js', 'routes/shared-rules.js', 'routes/claude-code.js', 'lib/claude-managed.js', 'services/vscode-*.js', 'routes/vscode-gone.js', 'services/mac-app-autobuild.js', 'plugins/**', 'apps/macos/**', 'apps/ios/**', 'scripts/ios-app/**', 'apps/android/**', 'scripts/android-app/**', 'services/android-apk.js', 'services/app-pairing.js', 'public/js/app-pair.js', 'public/app-pair.html'],
      tests: ['scripts/test-h5-market-browser.cjs', 'scripts/test-h5-apps-manage-browser.cjs', 'scripts/test-h5-notifier-browser.cjs', 'scripts/test-h5-browser-ext-browser.cjs', 'scripts/test-h5-browser-app-settings-browser.cjs', 'scripts/test-h5-agent-skills-browser.cjs', 'scripts/test-h5-shared-rules-browser.cjs', 'scripts/test-h5-claude-code-browser.cjs',
        'scripts/test-h5-mac-app-browser.cjs', 'scripts/test-h5-iphone-app-browser.cjs', 'scripts/test-h5-android-app-browser.cjs', 'scripts/test-h5-phone-apps-main-browser.cjs', 'scripts/test-h5-mouse-ball-browser.cjs', 'scripts/test-h5-float-keys-browser.cjs', 'scripts/test-h5-study-browser.cjs', 'scripts/test-h5-study-place-browser.cjs', 'scripts/test-h5-study-keys-browser.cjs', 'scripts/test-h5-study-agent-browser.cjs',
        'scripts/test-h5-telegram-relay-browser.cjs'],
    },
    {
      name: 'browser-workflows',
      sources: [H + 'BrowserWorkflows.jsx', H + 'browser-workflows-model.mjs', H + 'WorkflowRun.jsx', H + 'screen-workflow-run.jsx', H + 'workflow-run-model.mjs',
        'lib/browser-workflow-*.js', 'services/browser-workflows.js', 'routes/browser-workflows.js'],
      tests: ['scripts/test-h5-browser-workflows-browser.cjs', 'scripts/test-h5-workflow-run-browser.cjs', 'scripts/test-h5-workflows-e2e-browser.cjs'],
    },
    {
      name: 'usage',
      sources: [H + 'Usage*.jsx', H + 'Memories*.jsx', H + 'AppSheet.jsx', H + 'screen-usage-time.jsx', H + 'screen-memories.jsx', H + 'dense-rows.mjs', H + 'usage-*.mjs', H + 'PlanUsage.jsx', H + 'plan-usage*.mjs', 'services/usage-*.js', 'routes/usage-*.js', 'routes/agent-usage.js',
        'services/agent-usage.js', 'lib/claude-sdk.js', 'lib/agent-*.js', 'lib/usage-events.js', 'routes/ui-events*.js', 'services/ui-events*.js'],
      tests: ['scripts/test-h5-usage-*-browser.cjs', 'scripts/test-h5-plan-usage-browser.cjs', 'scripts/test-h5-dense-lists-browser.cjs'],
    },
    {
      name: 'engine-proxy',
      sources: [H + 'EngineProxy*.jsx', H + 'engine-proxy*.mjs', H + 'screen-engine-proxy.jsx'],
      tests: ['scripts/test-h5-engine-proxy-browser.cjs'],
    },
    {
      name: 'mesh',
      sources: [H + 'Mesh*.jsx', H + 'mesh*.mjs', H + 'screen-mesh.jsx'],
      tests: ['scripts/test-h5-mesh-browser.cjs'],
    },
    {
      name: 'clipboard',
      sources: [H + 'Clipboard*.jsx', H + 'clipboard*.mjs', H + 'screen-clipboard.jsx', H + 'ago.mjs', H + 'dense-rows.mjs', 'apps/clipboard-macos/**', 'services/clip-panel.js', 'routes/clip-panel.js'],
      tests: ['scripts/test-h5-clipboard-browser.cjs', 'scripts/test-h5-dense-lists-browser.cjs'],
    },
    {
      name: 'mind-maps',
      sources: ['scripts/mindmap/**', 'public/js/mindmap*.js', 'routes/mindmap*.js', 'services/mindmap*.js', H + 'ago.mjs', H + 'map-task-links.mjs', 'lib/map-task-link.js'],
      tests: ['scripts/test-h5-mindmap*-browser.cjs', 'scripts/test-h5-map-task-links-browser.cjs', 'scripts/test-h5-mindmap-task-e2e-browser.cjs'],
    },
    {
      name: 'notebook',
      sources: ['scripts/notebook/**', 'public/js/notebook*.js', 'routes/notebooks.js', 'routes/tcli-notebook.js', 'scripts/tcli-notebook.js', 'services/notebook-kernels.js', 'lib/notebook-format.js'],
      tests: ['scripts/test-h5-notebook*-browser.cjs'],
    },
    {
      name: 'claude-chat',
      sources: ['scripts/h5-shell/chat/**', 'scripts/h5-shell/session-kind.mjs', 'scripts/h5-shell/ChatComposer.jsx', 'scripts/h5-shell/ViewSwitch.jsx', 'scripts/h5-shell/screen-view-switch.jsx', 'scripts/h5-shell/view-switch.mjs', 'scripts/h5-shell/SessionViewSettings.jsx', 'scripts/h5-shell/ClaudeChatLimit.jsx', 'scripts/h5-shell/ComposerGestures.jsx', 'scripts/h5-shell/composer-swipe*.mjs', 'scripts/h5-shell/sheet-pull.mjs', 'scripts/h5-shell/Switcher.jsx', 'services/claude-chat*.js', 'routes/claude-chat*.js', 'test-support/claude-chat-fixtures.js', 'test-support/fake-chat-server.js', 'test-support/fake-claude-person.js', 'test-support/fake-claude-sdk.js', 'lib/own-link.js'],
      tests: ['scripts/test-h5-claude-chat-browser.cjs', 'scripts/test-h5-claude-chat-e2e-browser.cjs', 'scripts/test-h5-claude-chat-scroll-browser.cjs', 'scripts/test-h5-view-switch-browser.cjs', 'scripts/test-h5-chat-swipe-recent-browser.cjs', 'scripts/test-h5-recent-swipe-browser.cjs', 'scripts/test-h5-chat-state-browser.cjs', 'scripts/test-h5-chat-images-browser.cjs', 'scripts/test-h5-chat-row-browser.cjs'],
    },
    {
      name: 'login-page',
      sources: ['public/login.html', 'public/css/auth.css', 'public/js/auth.js', 'public/js/client-auth.js', 'routes/auth.js', 'lib/login-gate.js', 'services/client-auth.js'],
      tests: ['scripts/test-h5-sign-in-browser.cjs', 'scripts/test-login-handover-browser.cjs', 'scripts/test-h5-passkey-browser.cjs'],
    },
    {
      name: 'terminal-and-bottom-bar',
      sources: [H + 'Terminal.jsx', H + 'InputLine.jsx', H + 'upload-model.mjs', H + 'TermMenu.jsx', H + 'terminal-box.mjs', H + 'Osk.jsx', H + 'osk-hide.mjs', H + 'commands.mjs', H + 'cut-title.mjs', H + 'start-commands.mjs', H + 'command-recency.mjs',
        H + 'copy-text.mjs', H + 'shared-draft.mjs', H + 'screen-start-command.jsx', H + 'screen-name-ask.jsx', 'public/js/terminal-*.js', 'public/js/restart-recover.js', H + 'RestartList.jsx', H + 'screen-restart.jsx', 'services/restart-reminder.js', 'public/js/continue-drafts.js', 'public/js/open-link.js', 'lib/own-link.js', 'services/own-addresses.js', 'public/js/toast.js',
        'public/js/voice-*.js', H + 'voice-*.mjs', H + 'VoiceBubbles.jsx', 'public/js/word-translate.js', 'scripts/clipboard-shims/**', 'lib/terminal-*.js', 'lib/clipboard-shims.js', 'services/terminal-*.js',
        'routes/terminal.js', 'services/claude-chat*.js', 'routes/claude-chat*.js', 'lib/chat-*.js', 'lib/git-branch.js', 'lib/claude-transcript.js', 'test-support/fake-claude-sdk.js', 'routes/open-link.js', 'routes/translate.js', 'services/translator.js'],
      tests: ['scripts/test-terminal-*-browser.cjs', 'scripts/test-h5-terminal-gestures-browser.cjs', 'scripts/test-h5-osk-browser.cjs',
        'scripts/test-h5-enter-keys-browser.cjs', 'scripts/test-h5-ime-pairs-browser.cjs', 'scripts/test-h5-key-haptics-browser.cjs',
        'scripts/test-h5-space-key-browser.cjs', 'scripts/test-h5-paste-browser.cjs', 'scripts/test-h5-upload-target-browser.cjs', 'scripts/test-h5-tui-wheel-browser.cjs', 'scripts/test-h5-wheel-stuck-browser.cjs', 'scripts/test-h5-handle-smooth-browser.cjs',
        'scripts/test-h5-warm-terminals-browser.cjs', 'scripts/test-h5-resize-sync-browser.cjs', 'scripts/test-h5-compact-draft-browser.cjs', 'scripts/test-h5-claude-backend-browser.cjs', 'scripts/test-h5-deepseek-recent-e2e-browser.cjs', 'scripts/test-h5-continue-drafts-browser.cjs',
        'scripts/test-h5-initial-command-browser.cjs', 'scripts/test-h5-translate-append-browser.cjs', 'scripts/test-h5-paste-fold-browser.cjs', 'scripts/test-h5-translate-review-browser.cjs', 'scripts/test-h5-peek-after-switch-browser.cjs',
        'scripts/test-h5-viewport-collapse-browser.cjs', 'scripts/test-h5-open-link-browser.cjs', 'scripts/test-h5-own-link-browser.cjs', 'scripts/test-h5-open-terminal-link-browser.cjs',
        'scripts/test-h5-file-links-browser.cjs', 'scripts/test-h5-presence-browser.cjs', 'scripts/test-h5-voice-toggle-browser.cjs', 'scripts/test-h5-voice-bubbles-browser.cjs', 'scripts/test-h5-voice-engine-browser.cjs',
        'scripts/test-voice-keep-mic-browser.cjs', 'scripts/test-voice-start-browser.cjs', 'scripts/test-word-translate-browser.cjs', 'scripts/test-h5-mouse-ball-browser.cjs', 'scripts/test-h5-fan-browser.cjs', 'scripts/test-h5-input-block-browser.cjs', 'scripts/test-h5-input-row-phone-browser.cjs', 'scripts/test-h5-input-row-pixels-browser.cjs', 'scripts/test-h5-chat-row-browser.cjs', 'scripts/test-h5-study-browser.cjs', 'scripts/test-h5-study-place-browser.cjs', 'scripts/test-h5-study-keys-browser.cjs', 'scripts/test-h5-study-agent-browser.cjs', 'scripts/test-h5-study-sentence-browser.cjs', 'scripts/test-h5-key-haptics-browser.cjs',
        'scripts/test-h5-no-default-terminal-browser.cjs', 'scripts/test-h5-restart-recover-browser.cjs', 'scripts/test-h5-restart-report-browser.cjs', 'scripts/test-h5-name-ask-browser.cjs'],
    },
    {
      name: 'task-list',
      sources: [H + 'ArchivedTasks.jsx', H + 'search-nav.mjs', H + 'start-with.mjs', H + 'claude-backend.mjs', H + 'BackendBadge.jsx', H + 'MoveTask.jsx', H + 'TaskDialogs.jsx', H + 'TaskDrawer.jsx', H + 'task-*.mjs', H + 'session-default-name.mjs', H + 'RecentList.jsx', H + 'RecentRow.jsx', H + 'recent-*.mjs',
        H + 'Switcher.jsx', H + 'screen-switcher.jsx', H + 'screen-recent.jsx', H + 'screen-task-dialog.jsx', H + 'DeviceTarget.jsx', H + 'TaskLinks*.jsx', H + 'screen-task-links.jsx', H + 'use-press-menu.mjs', 'public/js/task-link.js', 'routes/task*.js', 'services/task-*.js', 'services/engine-tasks.js',
        'lib/task-*.js', 'lib/agent-sessions.js', 'services/linked-last-tasks.js'],
      tests: ['scripts/test-h5-task-*-browser.cjs', 'scripts/test-h5-compact-browser.cjs', 'scripts/test-h5-recent-tab-browser.cjs', 'scripts/test-h5-session-*-browser.cjs', 'scripts/test-h5-sessions-*-browser.cjs', 'scripts/test-h5-switcher-browser.cjs',
        'scripts/test-h5-one-list-browser.cjs', 'scripts/test-h5-new-session-*-browser.cjs', 'scripts/test-h5-no-default-terminal-browser.cjs',
        'scripts/test-h5-continue-drafts-browser.cjs', 'scripts/test-h5-create-dialogs-browser.cjs', 'scripts/test-h5-offline-rows-browser.cjs',
        'scripts/test-h5-shared-state-browser.cjs', 'scripts/test-h5-recent-stale-list-e2e-browser.cjs', 'scripts/test-h5-design-outline-browser.cjs'],
    },
    {
      name: 'file-editor',
      sources: [H + 'Editor*.jsx', H + 'editor-*.mjs', H + 'screen-editor.jsx'],
      tests: ['scripts/test-h5-editor-browser.cjs', 'scripts/test-h5-editor-server-browser.cjs'],
    },
    {
      name: 'viewers-and-files',
      sources: [H + 'FileTree.jsx', H + 'scroll-memory.mjs', H + 'viewer-nav.mjs', H + 'FileViewers.jsx', H + 'ImageViewer.jsx', H + 'file-*.mjs', H + 'screen-files.jsx', H + 'Design.jsx', H + 'screen-design.jsx', H + 'outline.mjs',
        'public/js/markdown-view.js', 'scripts/markdown-view-entry.js', 'routes/task-files.js', 'routes/fs-read.js', 'services/file-*.js',
        'services/java-definition.js', 'scripts/file-tools-child.js', 'services/oss-*.js', 'routes/oss.js', 'public/js/oss-direct.js'],
      tests: ['scripts/test-h5-file-*-browser.cjs', 'scripts/test-h5-files-login-browser.cjs', 'scripts/test-h5-design-outline-browser.cjs', 'scripts/test-oss-direct-browser.cjs', 'scripts/test-h5-assets-browser.cjs'],
    },
    {
      name: 'navigation-and-dialogs',
      sources: [H + 'NavRail.jsx', H + 'NavMenuButton.jsx', H + 'phone-nav.mjs', H + 'TopLayer.jsx', H + 'Panel*.jsx', H + 'panels.mjs', H + 'top-sheet.jsx', H + 'MindmapLayer.jsx', H + 'layers-*.mjs', H + 'layer-subs.mjs', H + 'PartBoundary.jsx', H + 'nav-model.mjs', H + 'apps-registry.mjs', 'lib/apps-registry.mjs', H + 'apps-screens.jsx', H + 'Notice.jsx', H + 'notices-model.mjs', H + 'screen-dialogs.jsx', H + 'Engines.jsx', H + 'Header.jsx', H + 'CommandBar.jsx', H + 'cut-title.mjs', H + 'CommandGestures.jsx', H + 'command-index.mjs', H + 'command-pull.mjs', H + 'apps-recent.mjs', H + 'apps-nav.mjs', H + 'apps-usage-model.mjs', H + 'app-doors.mjs', H + 'screen-command.jsx', H + 'AllApps.jsx', H + 'AppMenu.jsx', H + 'all-apps-model.mjs', H + 'apps-actions.mjs', H + 'app-open.mjs', H + 'android-apps.mjs', H + 'screen-all-apps.jsx', 'public/offline.html', 'public/js/offline.js', 'services/page-*.js', 'routes/page-state.js',
        'lib/access-gate.js'],
      tests: ['scripts/test-h5-drawer-rail-browser.cjs', 'scripts/test-h5-nav-rail-browser.cjs', 'scripts/test-h5-compact-browser.cjs', 'scripts/test-h5-phone-header-browser.cjs', 'scripts/test-h5-notices-browser.cjs',
        'scripts/test-h5-lazy-screens-browser.cjs', 'scripts/test-h5-touch-targets-browser.cjs', 'scripts/test-h5-phone-targets-browser.cjs', 'scripts/test-h5-dialog-pattern-browser.cjs', 'scripts/test-h5-dense-theme-browser.cjs', 'scripts/test-h5-create-dialogs-browser.cjs',
        'scripts/test-h5-browser.cjs', 'scripts/test-h5-pc-browser.cjs', 'scripts/test-h5-phase2-browser.cjs', 'scripts/test-h5-phase3-browser.cjs', 'scripts/test-h5-load-browser.cjs',
        'scripts/test-h5-render-count-browser.cjs', 'scripts/test-h5-presence-browser.cjs', 'scripts/test-offline-view-browser.cjs', 'scripts/test-session-redirect-browser.cjs',
        'scripts/test-h5-updated-notice-browser.cjs', 'scripts/test-h5-assets-browser.cjs', 'scripts/test-h5-entry-same-browser.cjs',
        'scripts/test-h5-link-shared-browser.cjs', 'scripts/test-h5-command-browser.cjs', 'scripts/test-h5-apps-browser.cjs', 'scripts/test-h5-android-apps-browser.cjs', 'scripts/test-h5-rail-pins-browser.cjs', 'scripts/test-h5-top-layers-browser.cjs', 'scripts/test-h5-panel-browser.cjs',
        'scripts/test-h5-part-boundary-browser.cjs'],
    },
    {
      // The bottom sheets that follow the finger ("Bottom sheets" in docs/design/page-dialogs.md) and the sheets built on them.
      name: 'motion-and-sheets',
      sources: [H + 'BottomSheet.jsx', H + 'sheet-drag.mjs', H + 'TermMenu.jsx'],
      tests: ['scripts/test-h5-motion-sheets-browser.cjs', 'scripts/test-h5-switcher-browser.cjs', 'scripts/test-h5-plan-usage-browser.cjs', 'scripts/test-h5-learn-ask-browser.cjs',
        'scripts/test-h5-learn-listen-browser.cjs', 'scripts/test-h5-dialog-pattern-browser.cjs', 'scripts/test-h5-browser.cjs'],
    },
    {
      // The phone's surfaces that follow the finger besides the sheets ("Follow the finger" in docs/design/page-motion.md): the drawer's edge swipe and drag,
      // the round + of the T-Attention list, the calendar's sideways swipe. The drawer, the list, the calendar and the viewer are in their own areas too.
      name: 'phone-follow',
      sources: [H + 'DrawerGestures.jsx', H + 'drag-model.mjs', H + 'fab-scroll.mjs', H + 'AttentionFab.jsx', H + 'CalendarPager.jsx'],
      tests: ['scripts/test-h5-phone-layout-browser.cjs', 'scripts/test-h5-drawer-rail-browser.cjs', 'scripts/test-h5-chat-swipe-recent-browser.cjs', 'scripts/test-h5-recent-swipe-browser.cjs', 'scripts/test-h5-phone-targets-browser.cjs',
        'scripts/test-h5-attention-browser.cjs', 'scripts/test-h5-attention-calendar-browser.cjs', 'scripts/test-h5-attention-calendar-views-browser.cjs', 'scripts/test-h5-design-outline-browser.cjs'],
    },
    {
      // The Needs you sheet ("The Needs you sheet" in docs/design/page-attention-needs.md): the two-stop bottom sheet, the side sheet of the
      // wide layout, and the row buttons it shares with the T-Attention panel (BottomSheet.jsx and sheet-drag.mjs are in motion-and-sheets too).
      name: 'needs-sheet',
      sources: [H + 'NeedsSheet.jsx', H + 'NeedsList.jsx', H + 'sheet-pull.mjs', H + 'needs-model.mjs', H + 'needs-sheet-state.mjs', H + 'attention-actions.jsx', H + 'screen-needs.jsx', H + 'BottomSheet.jsx', H + 'sheet-drag.mjs', H + 'attention-dense-sizes.mjs'],
      tests: ['scripts/test-h5-needs-sheet-browser.cjs', 'scripts/test-h5-attention-dense-browser.cjs', 'scripts/test-h5-motion-sheets-browser.cjs', 'scripts/test-h5-drawer-rail-browser.cjs', 'scripts/test-h5-attention-browser.cjs'],
    },
    {
      // The page's motion ("Motion" in docs/design/page-motion.md): the list motion and the lists that use it; motion.mjs is in shellWide.
      name: 'page-motion',
      sources: [H + 'list-motion.mjs', H + 'list-motion-plan.mjs'],
      tests: ['scripts/test-h5-motion-browser.cjs', 'scripts/test-h5-task-*-browser.cjs', 'scripts/test-h5-recent-tab-browser.cjs', 'scripts/test-h5-attention-browser.cjs', 'scripts/test-h5-sessions-*-browser.cjs'],
    },
    { name: 'browser-app-ui', sources: ['apps/browser/ui/**', 'apps/browser/main/search-engines.js', 'scripts/build-browser-ui.js'], tests: ['scripts/test-browser-ui-browser.cjs', 'scripts/test-browser-pages-browser.cjs'] },
    { name: 'misc-pages', sources: ['routes/system.js', 'lib/update-*.js'], tests: ['scripts/test-h5-phase2-browser.cjs', 'scripts/test-h5-phase3-browser.cjs'] },
    // T-Agent Browser, the Electron app (docs/design/browser-app.md). It has no page screen: its tests are unit tests of test/ (selected through what they
    // require) and the expensive ones above, so the area names no browser script; it only claims its sources.
    { name: 'browser-app', sources: ['apps/browser/**', 'scripts/build-browser-app.js', 'scripts/browser-app-cert.js', 'scripts/browser-app/**', 'lib/browser-app-source.js', 'services/browser-app-autobuild.js'], tests: [] },
    // Agent backends (docs/design/agent-backends.md). The base branch lists the one page source it adds; the packages extend this block (package A: all planned files).
    {
      name: 'agent-backends',
      sources: [H + 'agent-backend.mjs', H + 'new-session-backend.mjs', H + 'AgentBackends.jsx', 'lib/agent-backends.js', 'services/agent-backends.js', 'routes/agent-backends.js', 'lib/backend-switch.js', H + 'backend-switch.mjs', H + 'BackendSwitch.jsx', H + 'BackendBadge.jsx', H + 'SessionDefaults.jsx', H + 'session-defaults.mjs', 'lib/claude-session-defaults.js', 'services/agent-config.js'],
      tests: ['scripts/test-h5-session-defaults-browser.cjs', 'scripts/test-h5-claude-backend-browser.cjs', 'scripts/test-h5-agent-backends-settings-browser.cjs', 'scripts/test-h5-agent-backend-browser.cjs', 'scripts/test-h5-backend-switch-browser.cjs'],
    },
  ],
};
