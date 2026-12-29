# Build tools on this Mac

> Part of the T-Input design. The index of all parts is [DESIGN.md](../../DESIGN.md).

Looked up on 2026-12-29 (Apple silicon, macOS 27). The finders in t-agent's `scripts/android-app/build.js` use the
same places.

## Present

| Tool | Version and place |
|---|---|
| Xcode, Swift | 27.3, Swift 6.4.4 (`/Applications/Xcode.app`) |
| git, gh, python3 | system git, gh 2.107.0, Python 3.9.6 |
| JDK | 17 (`~/.local/jdk17`) |
| Android SDK | `~/.local/android-sdk`: platforms 34, 35, 36; build tools 34.0.0 |
| NDK | 27.2.12479018 |
| CMake and Ninja | 3.22.1 and 3.31.6, from the Android SDK (3.31.6 installed with the owner's approval, 2026-12-29) |
| Gradle | 8.11.1 in the wrapper cache |
| Emulator | `emulator-5554`, arm64-v8a, API 35 |

## Missing

| Missing | Needed for | What to do |
|---|---|---|
| Boost 1.83 or newer | building librime | not an installation: the source is fetched into `vendor/` by the build (S2) |
| A code-signing identity | keeping macOS permissions across builds | a self-signed certificate made once, with the owner's approval (S5) |

The Mac spike (S1) needs no new tool: it uses the official librime binaries and Xcode.
