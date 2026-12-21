#!/usr/bin/env bash
# Runs the Android emulator (AVD tagent-api35) in the foreground, so PM2 can supervise it.
# Console port 5554 gives the stable adb serial emulator-5554.
set -eu

AVD_NAME="${ANDROID_AVD_NAME:-tagent-api35}"
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$HOME/.local/android-sdk}"
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-/Volumes/Data/torin/android/avd}"
export JAVA_HOME="${JAVA_HOME:-$HOME/.local/jdk17/Contents/Home}"
export PATH="$ANDROID_SDK_ROOT/emulator:$ANDROID_SDK_ROOT/platform-tools:$PATH"

# The AVD lives on an external SSD that may not be mounted yet at boot: wait instead of
# exiting, so PM2 does not crash-loop.
waited=0
while [ ! -d "$ANDROID_AVD_HOME/$AVD_NAME.avd" ]; do
  if [ $((waited % 60)) -eq 0 ]; then
    echo "waiting for $ANDROID_AVD_HOME/$AVD_NAME.avd (volume not mounted?)"
  fi
  sleep 5
  waited=$((waited + 5))
done

# Never start a second copy of the same virtual device.
if pgrep -f "qemu-system.*-avd $AVD_NAME" >/dev/null 2>&1; then
  echo "an emulator of $AVD_NAME already runs; not starting another" >&2
  exit 1
fi

exec emulator -avd "$AVD_NAME" -no-window -no-audio -no-boot-anim -no-snapshot-save -port 5554
