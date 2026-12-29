# mac

The macOS input method (InputMethodKit, Swift). Design: [../docs/design/engine.md](../docs/design/engine.md).

| Path | What it is |
|---|---|
| `Sources/TInputKit/` | Key handling and the Chinese/English mode; no engine, no window. |
| `Sources/TInputRime/`, `Sources/CRime/` | The librime wrapper. |
| `Sources/TInput/` | The app: input controller, candidate window, menu bar item. |
| `Sources/rime-check/` | Command-line check of the engine with the shipped data (spike S1). |
| `Tests/TInputKitTests/` | Unit tests of the key handling. |
| `Resources/` | `Info.plist` and the English and Chinese texts. |

Needs Xcode. Both scripts fetch the pinned files into `vendor/` first and write only inside the repository and temporary folders.

```sh
mac/scripts/check.sh   # unit tests, then nihao and friends through librime
mac/scripts/build.sh   # build/mac/T-Input.app, ad-hoc signed, with a self-check of the bundle
```

`swift test` alone runs the unit tests (from `mac/`, after `python3 -I ../shared/fetch.py librime-macos` once).

## Installing

Installing changes the Mac and **needs the owner's approval**; no script does it.

1. `mac/scripts/build.sh`
2. `mkdir -p "$HOME/Library/Input Methods" && ditto build/mac/T-Input.app "$HOME/Library/Input Methods/T-Input.app"`
3. Log out and log in, so that macOS finds the new input method.
4. System Settings > Keyboard > Text Input > Edit... > + > Chinese, Simplified > T-Input > Add.
5. Choose T-Input in the input menu. The first use compiles the dictionaries (a few seconds; plain letters until then).

It keeps its compiled dictionaries and learned words in `~/Library/Application Support/T-Input/`.

To replace an installed copy: choose another input method, `killall TInput`, repeat steps 1 and 2.

To remove it: remove it in System Settings (step 4, with the - button), `killall TInput`, delete `~/Library/Input Methods/T-Input.app` and, to forget
the learned words, `~/Library/Application Support/T-Input/`.
