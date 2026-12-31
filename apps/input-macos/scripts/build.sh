#!/bin/sh
# Builds apps/input-macos/dist/T-Input.app with an ad-hoc signature, for this Mac's processor.
# Writes only inside the repository and a temporary folder; installs nothing.
set -eu
cd "$(dirname "$0")/.."
version=$(cat VERSION)
app="$PWD/dist/T-Input.app"
rime="${T_INPUT_VENDOR:-$HOME/.local/share/t-agent/input-vendor}/librime-macos/1.19.0/dist/lib"

python3 -I ../input-shared/fetch.py librime-macos rime-ice
cp "${T_INPUT_VENDOR:-$HOME/.local/share/t-agent/input-vendor}/librime-macos/1.19.0/dist/include/rime_api.h" Sources/CRime/include/
cp "${T_INPUT_VENDOR:-$HOME/.local/share/t-agent/input-vendor}/librime-macos/1.19.0/dist/include/rime_levers_api.h" Sources/CRime/include/
swift build -c release --product TInput
binary="$(swift build -c release --show-bin-path)/TInput"

work=$(mktemp -d "${TMPDIR:-/tmp}/t-input-build.XXXXXX")
trap 'rm -rf "$work"' EXIT
python3 -I ../input-shared/assemble.py "$work/rime"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Frameworks/rime-plugins" "$app/Contents/Resources"
cp "$binary" "$app/Contents/MacOS/TInput"
sed "s/@VERSION@/$version/g" Resources/Info.plist > "$app/Contents/Info.plist"
# The hash of the build inputs: T-Agent rebuilds an installed copy whose value differs from the current sources (lib/mac-input-source.js).
source_hash=${TAGENT_SOURCE_HASH:-$(node ../../scripts/build-mac-input.js --print-hash 2>/dev/null || true)}
[ -z "$source_hash" ] || plutil -insert TAgentInputSourceHash -string "$source_hash" "$app/Contents/Info.plist"
cp -R Resources/en.lproj Resources/zh-Hans.lproj "$app/Contents/Resources/"
cp -R "$work/rime" "$app/Contents/Resources/rime"
cp "$rime/librime.1.19.0.dylib" "$app/Contents/Frameworks/librime.1.dylib"
# librime loads every plugin of the folder beside it; only rime-ice's need is shipped.
cp "$rime/rime-plugins/librime-lua.dylib" "$app/Contents/Frameworks/rime-plugins/"
"$app/Contents/MacOS/TInput" --write-icon "$app/Contents/Resources/icon.tiff"
# The app's icon (icon.tiff above is the input menu's template mark), drawn like T-Agent.app's from its own master picture.
swiftc -Onone -swift-version 5 -framework AppKit ../../scripts/mac-app/make-icon.swift -o "$work/make-icon"
"$work/make-icon" "$work/AppIcon.iconset" ../../scripts/app-icons/t-input.png
iconutil -c icns "$work/AppIcon.iconset" -o "$app/Contents/Resources/AppIcon.icns"

for library in "$app/Contents/Frameworks/librime.1.dylib" "$app/Contents/Frameworks/rime-plugins/librime-lua.dylib"; do
    codesign --force --sign - "$library"
done
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"

"$app/Contents/MacOS/TInput" --self-check "$work/user"
codesign --verify --deep --strict "$app"
echo "built $app (version $version, $(lipo -archs "$app/Contents/MacOS/TInput"))"
