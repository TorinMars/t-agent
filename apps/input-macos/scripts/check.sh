#!/bin/sh
# The Mac checks: unit tests of the key handling, then the engine with the shipped
# data (librime from Swift, rime-ice, Lua). Writes only to .build, the vendor folder and
# a new temporary folder; installs nothing.
set -eu
cd "$(dirname "$0")/.."
python3 -I ../input-shared/fetch.py librime-macos rime-ice
cp "${T_INPUT_VENDOR:-$HOME/.local/share/t-agent/input-vendor}/librime-macos/1.19.0/dist/include/rime_api.h" Sources/CRime/include/
cp "${T_INPUT_VENDOR:-$HOME/.local/share/t-agent/input-vendor}/librime-macos/1.19.0/dist/include/rime_levers_api.h" Sources/CRime/include/
swift test
swift build --product rime-check
work=$(mktemp -d "${TMPDIR:-/tmp}/t-input-check.XXXXXX")
trap 'rm -rf "$work"' EXIT
python3 -I ../input-shared/assemble.py "$work/data"
"$(swift build --show-bin-path)/rime-check" "$work/data" "$work/user"
