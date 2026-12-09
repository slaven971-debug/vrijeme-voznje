#!/bin/bash
# poziva se iz android-emulator-runner (emulator već radi)
set -o pipefail
mkdir -p emu-out
adb install -r vrijeme-voznje.apk
OUT=emu-out node app/test/emu-test.mjs 2>&1 | tee emu-out/log.txt
rc=$?
adb logcat -d > emu-out/logcat.txt 2>/dev/null || true
exit $rc
