# The Mac input method (T-Input)

The macOS input method (InputMethodKit, Swift). Design: [../../docs/design/input-engine.md](../../docs/design/input-engine.md).

| Path | What it is |
|---|---|
| `Sources/TInputKit/` | Key handling and the Chinese/English mode; no engine, no window. |
| `Sources/TInputRime/`, `Sources/CRime/` | The librime wrapper. |
| `Sources/TInput/` | The app: input controller, candidate window, the mode under the cursor, the input menu (also in T-Agent.app's while it runs). |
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

A Shift tap switches Chinese and English. A small bubble under the text cursor says which, after a switch and on entering a text field. The menu bar shows no mode. "The mode under the cursor" in [../../docs/design/input.md](../../docs/design/input.md).

## Voice input

Hold right Option, speak, release; Esc cancels. "Voice input" in [../../docs/design/input.md](../../docs/design/input.md). It needs T-Agent running on the same Mac with voice input set up there, and macOS asks for the microphone at the first use (not yet tried with an installed copy).

## Installing

Installing changes the Mac and **needs the owner's approval**; no script does it.

1. `npm run build:mac-input`
2. `mkdir -p "$HOME/Library/Input Methods" && ditto apps/input-macos/dist/T-Input.app "$HOME/Library/Input Methods/T-Input.app"`
3. Log out and log in, so that macOS finds the new input method.
4. System Settings > Keyboard > Text Input > Edit... > + > Chinese, Simplified > T-Input > Add.
5. Choose T-Input in the input menu. The first use compiles the dictionaries (a few seconds; plain letters until then).

It keeps its compiled dictionaries and learned words in `~/Library/Application Support/T-Input/`.

`apps/input-macos/dist/T-Input.app/Contents/MacOS/TInput --render-bubble <file.png>` draws the two marks of the mode bubble (also `--render-candidates`, `--render-voice`).

To replace an installed copy: choose another input method, `killall TInput`, repeat steps 1 and 2.

To remove it: remove it in System Settings (step 4, with the - button), `killall TInput`, delete `~/Library/Input Methods/T-Input.app` and, to forget
the learned words, `~/Library/Application Support/T-Input/`.
