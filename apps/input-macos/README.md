# The Mac input method (T-Input)

The macOS input method (InputMethodKit, Swift). Design: [../../docs/design/input-engine.md](../../docs/design/input-engine.md).

| Path | What it is |
|---|---|
| `Sources/TInputKit/` | Key handling and the Chinese/English mode; no engine, no window. |
| `Sources/TInputRime/`, `Sources/CRime/` | The librime wrapper. |
| `Sources/TInput/` | The app: input controller, candidate window, the label of the mode under the cursor, the input menu and the mode icon in the menu bar (both in T-Agent.app's item while it runs). |
| `Sources/rime-check/` | Command-line check of the engine with the shipped data (spike S1). |
| `Tests/TInputKitTests/` | Unit tests of the key handling. |
| `Resources/` | `Info.plist` and the English and Chinese texts. |

Needs Xcode. Both scripts fetch the pinned files into `~/.local/share/t-agent/input-vendor` first (`T_INPUT_VENDOR` overrides it) and write only there, inside this
folder and in temporary folders.

```sh
apps/input-macos/scripts/check.sh   # unit tests, then nihao and friends through librime
apps/input-macos/scripts/build.sh   # apps/input-macos/dist/T-Input.app (also: npm run build:mac-input), ad-hoc signed, with a self-check of the bundle
```

`swift test` alone runs the unit tests (from this folder, after `python3 -I ../input-shared/fetch.py librime-macos` once).

## The mode

A newly started T-Input types English, and so does every switch to another app or text field. A Shift tap (or the menu) switches Chinese and English, and the chosen mode holds until the next such switch. While T-Input is the selected input source, the menu bar icon says which: T-Agent.app's one icon while it runs, else T-Input's own icon of the same size. A left click on it switches Chinese and English, a right, Control- or Option-click opens its menu; a mode chosen there while no field is active is kept by the next field. "The mode in the menu bar" in [../../docs/design/input.md](../../docs/design/input.md). While a field is typed in, a small label under the text cursor says it too (none in an app that reports no cursor position): "The mode under the cursor" there.

### Tracing the Shift keys

For a Shift tap that does not switch in some application. Off by default. When on, each modifier change of a Shift key (key codes 56 and 60) writes one line to the macOS log: key code, down or up ("down": a Shift is held after the change), event timestamp and the application's bundle identifier. No other key, no characters, no text, and nothing while Secure Event Input is on.

```sh
defaults write com.torinmars.inputmethod.TInput traceShift -bool true     # on
# tap Shift in the application, then
log show --last 5m --style compact --predicate 'subsystem == "com.torinmars.inputmethod.TInput" AND category == "shift"'
defaults delete com.torinmars.inputmethod.TInput traceShift               # off
```

The lines use the default (notice) level, so `log show` lists them without `--info` or `--debug`. If none appear right after switching it on, log out and in again. (`killall TInput` is quicker, but apps that are open then type English only until they are quit and opened again.)

## Voice input

Hold right Option, speak, release; Esc cancels. "Voice input" in [../../docs/design/input.md](../../docs/design/input.md). It needs T-Agent running on the same Mac with voice input set up there, and macOS asks for the microphone at the first use (not yet tried with an installed copy).

## Installing

The **first** install changes the Mac and **needs the owner's approval**; no script does it. After that T-Agent keeps the installed copy up to date by
itself (below).

1. `npm run build:mac-input`
2. `mkdir -p "$HOME/Library/Input Methods" && ditto apps/input-macos/dist/T-Input.app "$HOME/Library/Input Methods/T-Input.app"`
3. Log out and log in, so that macOS finds the new input method.
4. System Settings > Keyboard > Text Input > Edit... > + > Chinese, Simplified > T-Input > Add.
5. Choose T-Input in the input menu. The first use compiles the dictionaries (a few seconds; plain letters until then).

It keeps its compiled dictionaries and learned words in `~/Library/Application Support/T-Input/`.

`apps/input-macos/dist/T-Input.app/Contents/MacOS/TInput --render-candidates <file.png>` draws the candidate window with sample words (also `--render-voice`, `--render-mode-label` and `--render-update-notice`; an unknown `--` option exits, and the file must be the only argument).

### Updates

At server start T-Agent compares the installed copy's `TAgentSourceHash` (in its `Info.plist`) with the current sources. When they differ it builds, signs the
new copy with this Mac's own certificate (the one of T-Agent.app) and puts it in place of the installed one (`node scripts/build-mac-input.js --install`). It never
installs where nothing is installed; `TA_MAC_INPUT_AUTOBUILD=0` turns it off. Settings, the Mac app part, shows what happened.

**Nothing restarts T-Input without a click.** The new version starts at the next login. A notice (and "Restart to use the new version…" in the input menu) offers to
start it sooner: **Restart** quits the apps that used T-Input (the normal quit, never forced), restarts T-Input and opens them again. Tasks running inside those
apps stop. An app that does not quit within 30 s is left alone and has to be reopened by hand. `killall TInput` does none of this: apps that are open then type
English only until they are quit and opened again. See "Updating" in [../../docs/design/input.md](../../docs/design/input.md).

The first replacement changes the signature (ad hoc to the certificate), so macOS may ask once more for the microphone. Replacing by hand still works (repeat
steps 1 and 2, then log out and in), but needs the owner's approval like the first install, and the engine replaces the copy again.

To remove it: remove it in System Settings (step 4, with the - button), `killall TInput`, delete `~/Library/Input Methods/T-Input.app` and, to forget
the learned words, `~/Library/Application Support/T-Input/`.
