# T-Agent.app (macOS shell app)

A native window for the T-Agent web service: the page in a WKWebView, a menu bar item (one icon, which shows T-Input's mode while that is the selected input source; then a left click switches Chinese and English and a right click opens the menu) with the service's state, its web addresses and Start / Restart / Stop, and `t-agent://` links. The Node server is not part of the app; PM2 or launchd keeps running it, and browsers, phones and linked devices keep using it. Quitting the app never stops the server. AppKit and WebKit (plus Carbon's input source and hot key calls; Vision, VisionKit and ScreenCaptureKit for the screenshot tools) only, built with the Command Line Tools. The design is in `docs/design/mac-app.md`.

| File | What is in it |
|------|---------------|
| `main.swift` | The entry point (top-level code only here), the overview comment, `--self-test` and `--version` |
| `Config.swift` | The app version, the data home, reading `app.json` (missing or broken file, every field checked), the web addresses |
| `URLPolicy.swift` | Same origin, what stays in the window and what opens in the browser, the links the page hands over (`linkToOpen`), the microphone rule, page URLs, download names |
| `DeepLink.swift` | Parsing `t-agent://show` and `t-agent://open?path=...` |
| `ServiceControl.swift` | The exact pm2 / launchd commands, shell quoting, the process runner, the health check, the timer type |
| `ServiceMonitor.swift` | The state machine (checking, running, not running, starting, restarting, stopping), the one automatic start, the check timing, the injected `AppServices` |
| `Failover.swift` | Another linked engine while this Mac's server is down: `linked` of app.json, the order of the addresses, the pure decision and the title line |
| `Placeholder.swift` | The not-running view and its text per state |
| `StatusMenu.swift` | The menu bar item: entries per state, the web addresses, the icon drawn in code |
| `StatusMark.swift` | The drawing of the menu bar icons; the same file as in T-Input |
| `InputLink.swift` | One menu bar item with T-Input: the names both sides use, the selected input source, reading its state, the mode, the menu entries, the answer and the command sent back, the watch on its process (injected) |
| `MainMenu.swift` | The main menu; the Edit menu makes Cmd+C / V / X / A / Z work in the page |
| `MainWindow.swift` | The window, the web view and its navigation, UI and download delegates, the `tagentOpen`, `tagentInputSource`, `tagentReopen` and `tagentWindow` message handlers, the switch of the title bar |
| `WindowChrome.swift` | The merged title bar: the decision, the values the page is told, the page script (mark, attribute, CSS variables, drag areas), the web view that drags and the window buttons' place |
| `InputSource.swift` | English input while spelling: the `tagentInputSource` messages (`inputSourceRequest`), the remember / switch / restore state, the injected input source calls (Carbon TIS) |
| `Reopen.swift` | Starting the installed app again from the page (`tagentReopen`): which bundle, the detached waiter command, then quit |
| `AppDelegate.swift` | The wiring, the Apple Event for links, the alerts, the preferences, the real services |
| `SnipGeometry.swift` | Screenshot tools: the selection and its handles, toolbar, badge and magnifier placement, window picking, pin zoom and opacity limits, the colour text |
| `SnipHotKeys.swift` | The shortcut presets, the Snipaste rule, the Carbon hot keys and the raw keys while a menu is open, what a key does in the capture overlay |
| `SnipShortcuts.swift` | Recorded shortcuts: the accepted keys, their names in the keyboard layout, the saved text, what a key does while recording |
| `SnipShortcutView.swift` | The content of the "Screenshot Shortcuts" window |
| `SnipDrawing.swift` | The drawings as objects with undo and redo, how they are drawn, the finished picture at pixel size |
| `SnipText.swift` | Recognising and selecting text: Vision lines, VisionKit's overlay, the view over the picture |
| `SnipController.swift` | What the menu and the hot keys do, the permission path, copy, save, pin, the menu entries; every outside effect is injected |
| `SnipOverlayView.swift` | The capture overlay of one display and its toolbar |
| `SnipPin.swift` | A pinned picture: zoom, opacity, text selection, right-click menu |
| `SnipLive.swift` | The real capture, window list, permission, pasteboard, save panel and the windows |
| `SnipPreview.swift` | `--snip-preview <dir>`: the screens drawn offscreen from a made-up picture |
| `SnipSelfTest.swift` | The screenshot tools' checks of `--self-test`, with their fakes |
| `SelfTest.swift` | `--self-test` and its fakes |

## Build and check

```bash
swiftc -O -swift-version 5 -target x86_64-apple-macos12.0 -framework AppKit -framework WebKit -framework Vision -Xlinker -weak_framework -Xlinker ScreenCaptureKit -Xlinker -weak_framework -Xlinker VisionKit $(ls apps/macos/*.swift | sort) -o "$TMPDIR/tagent-app"
"$TMPDIR/tagent-app" --self-test   # ok / FAIL lines, then "N passed, M failed"; exit 0 only when all passed
"$TMPDIR/tagent-app" --snip-preview <dir>   # the screenshot tools' screens as PNG files, offscreen
"$TMPDIR/tagent-app" --version     # CFBundleShortVersionString, "dev" outside a bundle
```

`scripts/build-mac-app.js` builds the bundle (both architectures, Info.plist, icon, signing). The self-test replaces every outside effect with a fake (files, environment, health checks, processes, timers, clock, browser, pasteboard, input sources): it puts no window on screen, opens no connection, runs no process and never reads the real `~/.tagent` or the app's defaults. `test/mac-app-swift.test.js` compiles the files to a temporary folder and runs it (skipped off macOS or without `swiftc`; `TA_SKIP_SWIFT_APP=1` skips it on a Mac).

## Rules

- Never launch the built app on screen while developing or testing; only `--self-test` and `--version`. Never install it into `~/Applications` or `/Applications` from a test, and never control the real PM2 or launchd from a test.
- Top-level statements only in `main.swift`. Every new `*.swift` file is built with the others; add it to the table above (the test checks).
- The app's text is English only in v1 (no translation layer); the test fails on CJK text in this folder.
