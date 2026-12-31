# Screenshot tools of the Mac app

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The screenshot tools of the Mac app: hot keys and the Snipaste rule, the menu, capture and drawing, pinned pictures, text recognition, the permission, what is injected.

> Code: `apps/macos/Snip*.swift` (listed in `apps/macos/README.md`). Checks: the app's `--self-test` (`SnipSelfTest.swift`), run by `test/mac-app-swift.test.js`; pictures of the screens: `T-Agent --snip-preview <dir>`.

The owner's request (2026-12-28): screenshots in the Mac app in the manner of Snipaste, with pictures pinned to the screen and text recognition and selection. The app's text is English; icons are SF Symbols; the look is compact and dark on the 4 and 8px grid; menus, keys and windows behave as macOS does.

## Shortcuts

- Global hot keys through Carbon (`RegisterEventHotKey`, no Accessibility permission): **Option+A** capture, **F3** pin the picture on the clipboard (else the last capture), **Shift+F3** hide or show all pins. On a Mac whose top row does media keys: fn+F3. (macOS 15.0 refused global hot keys whose only modifiers are Option or Option+Shift; 15.2 is reported to allow them again, and registering Option+A succeeded on macOS 27.2.1.)
- The keys also work while a menu of the app is open (the menu bar menu, the main menu, a context menu). Carbon does not deliver a hot key while a menu is tracking, and the registered combination does not reach the menu either, so for that time the keys are unregistered and raw key presses are matched against them (`snipMenuKey`), as the MIT-licensed library sindresorhus/KeyboardShortcuts does: from macOS 14 a run loop observer in the event tracking mode and a local event monitor, before that Carbon's raw key events (`SnipHotKeyCenter`). Only keys in effect are matched, so nothing changes while the tools are off or the shortcuts window is open. A repeat is used up without an action.
- From an open menu, Capture freezes the screens first, so the picture shows the menu, then closes it, then shows the overlay. Pin, hide or show, and the permission question close the menu first. Choosing an item with the mouse is as before. The menu is in the picture but is not picked as a window by a click (only layers 0 to 8 are); drag to select it.
- Presets (menu "Shortcuts"): Option+A / F3 (default, and what an invalid saved value means); F1 / F3; Ctrl+Cmd+A / Ctrl+Cmd+P; Option+Cmd+1 / Option+Cmd+2. In all of them, hide or show is the pin key with Shift. A saved choice stays.
- "Custom…" (checked when in use) opens the window "Screenshot Shortcuts": a row each for Capture, Pin, and Hide or Show Pins. A click on a row records the next combination (Esc cancels); the cross removes that action's shortcut; "Reset to Option+A / F3", Cancel and Save. It starts from the keys in effect. Saving the keys of a preset selects that preset.
- Accepted: F1 to F19 alone or with modifiers, any other key with Command, Control or Option. Anything else, and the same combination for two actions, is refused with one line in the window.
- While the window is open, none of the app's hot keys is registered, so that they can be recorded; they are registered again when it closes, however it closes (turning the tools off closes it). A local key monitor hands the presses to the recording row before the menu sees them. A combination macOS itself takes first (for example Shift+Cmd+4) never reaches the window.
- Names of letter and symbol keys come from the current keyboard layout (`UCKeyTranslate`; for an input method, the layout under it). Keys are kept and registered by key position. The presets are named the same way.
- While an app whose bundle id contains "snipaste" (any case) runs, F1 and F3 alone or with Shift are not registered (in a preset or recorded keys) and the menu says "Snipaste is running and uses F3" (or "F1 / F3"); other combinations work, so Option+A of the default still captures. Checked at launch and when apps start or quit (`NSWorkspace` notifications).
- A key that cannot be registered (another app holds it) is named in the menu as not registered.

## Menu

A "Screenshot" group of the menu bar menu: Capture, Pin from Clipboard, Hide or Show Pins, Close All Pins, the Shortcuts submenu, and "Screenshot Tools" (a checkbox, on by default). Off unregisters the hot keys and hides the other items; pins that are open stay. Preferences (`ScreenshotTools`, `ScreenshotPreset`: a preset or `custom`, `ScreenshotKeys`: the recorded keys as JSON, `ScreenshotFolder`) are in the app's defaults. A recorded value that cannot be read or is invalid means the default.

## Capture (macOS 14 or newer)

Below macOS 14 the menu item is off with "Capture needs macOS 14". The app itself still starts on macOS 12 and 13: ScreenCaptureKit and VisionKit are linked weakly.

- The screens are frozen first (`SCScreenshotManager`, every display, Retina pixels), then one borderless non-activating panel per display shows its picture, dimmed. The window list is read before the panels exist.
- The window under the pointer is highlighted (`CGWindowListCopyWindowInfo`, layers 0 to 8); a click takes it (outside every window: the display), a drag takes a region. A magnifier shows 15 x 15 pixels, the pixel position and the colour; **C** copies the colour as `#RRGGBB`. A badge gives the size in pixels.
- The selection stays adjustable with any tool chosen and with drawings on it: the 8 handles resize it, and a drag on its border between them (6pt each side) moves it. The cursor is an open hand on the border (closed while moving) and a resize cursor on a handle (the diagonal ones from macOS 15; before that the crosshair). Drawings stay on the screen content where they were made: what falls outside the area is cut off and shows again when the area covers it. Without a tool a drag inside moves it too; arrows move it 1px, Shift+arrows 10px. With drawings or a tool chosen, a drag outside does not start a new selection.
- **Toolbar** under the selection (above it, or inside it, when there is no room; never off the screen): rectangle, ellipse, arrow, pen, highlighter, mosaic, text, numbered step; undo, redo; recognise text, pin, save, close, copy (the coloured one). With a drawing tool a second row: 6 colours and 3 widths. Every button has a tooltip with its name or key.
- Enter or a double click inside copies and closes. Cmd+S saves (PNG with the point size; the save panel opens in the last used folder, else `~/Desktop`), Cmd+C copies, P or the pin key in effect pins at the same place, T recognises text, Cmd+Z and Shift+Cmd+Z undo and redo. Esc leaves the text field, the text mode or the tool first, then cancels.
- Text: a click places a one-line field as wide as what is in it (at least 24pt), which grows while typing and stays inside the selection. A click elsewhere in the selection keeps the text and starts the next one there; Enter keeps it, Esc drops it, an empty one adds nothing. A placed text cannot be dragged (Undo and type it again).
- Drawings are objects until the picture is made; the result is rendered at pixel size.

## Pins

A borderless non-activating panel at the floating level, on all Spaces and over full-screen apps, with a shadow and a thin border that brightens on the focused one. Drag to move; scroll zooms around the pointer (10% to 500%); Cmd+scroll changes the opacity (20% to 100%); a badge shows the value. Double click or Esc closes. Cmd+C copies, Cmd+S saves, T turns text selection on and off. Right click: Copy, Save..., Select Text, Copy All Text, Actual Size, Close, Close All. A picture from the clipboard is put in the middle of the screen, made smaller if it does not fit. Pins are in memory only: they are gone when the app quits.

## Recognise and select text

On this Mac only; nothing is sent anywhere. On macOS 13 or newer with `ImageAnalyzer.isSupported`, VisionKit's `ImageAnalysisOverlayView` gives the system's selection (Cmd+C, look up, links). Else `VNRecognizeTextRequest` (accurate; zh-Hans, zh-Hant, en-US) finds the lines, which are marked and selected by dragging over them. In the capture overlay the selection becomes readable in place, with a small bar: the number of lines (or "No text found"), Copy All, Done. A pin has the same mode.

The first recognition after a new build can take most of a minute, while macOS prepares Apple's text model; the self-test waits 20 s and then skips its two recognition checks.

## Permission

Screen Recording. Without it the app asks the system once per run (`CGRequestScreenCaptureAccess`), then an alert names the setting (System Settings, Privacy & Security, Screen & System Audio Recording) with "Open System Settings" and "Reopen T-Agent", because macOS applies the permission to a newly started app.

The installed app is signed with a certificate of its Mac ("The local signing identity" in [mac-app.md](mac-app.md)), so the permission is given once and stays across rebuilds. The first build signed this way asks once more.

## Code

The decisions are pure functions; every outside effect (capture, window list, pasteboard, save panel, hot keys, running apps, permission, windows) is injected (`SnipServices`, `SnipPresenter`), so the self-test uses fakes, puts no window on screen, registers no key, asks for no permission and takes no picture of the screen.

## Not in this version

Scrolling capture, screen recording, pin groups, pins after a restart, settings in the page, sending to a session (a copied picture can be pasted into a chat).
