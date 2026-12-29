#!/bin/sh
# The Mac checks: unit tests of the key handling, then the engine with the shipped
# data (librime from Swift, rime-ice, Lua). Writes only to mac/.build, vendor/ and
# a new temporary folder; installs nothing.
set -eu
cd "$(dirname "$0")/.."
python3 -I ../shared/fetch.py librime-macos rime-ice
swift test
swift build --product rime-check
work=$(mktemp -d "${TMPDIR:-/tmp}/t-input-check.XXXXXX")
trap 'rm -rf "$work"' EXIT
python3 -I ../shared/assemble.py "$work/data"
"$(swift build --show-bin-path)/rime-check" "$work/data" "$work/user"
