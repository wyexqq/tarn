#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/.."
OUT="$PWD/e2e-android"
mkdir -p "$OUT"
adb wait-for-device
adb shell settings put global window_animation_scale 1
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb logcat -c
ANDROID=1 MOCK_URL=http://127.0.0.1:18766 node tests/e2e.cjs "$OUT"
CODE=$?
adb logcat -d > "$OUT/logcat.txt"
if grep -q "FATAL EXCEPTION" "$OUT/logcat.txt"; then
  echo "Найдено падение приложения"
  grep -A 20 "FATAL EXCEPTION" "$OUT/logcat.txt" | head -40
  CODE=3
fi
grep -i "chromium\|Capacitor/Console" "$OUT/logcat.txt" | grep -i "error" | head -30
exit $CODE
