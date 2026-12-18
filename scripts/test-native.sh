#!/usr/bin/env bash
# Compiles the pure-Java network core and runs the real-socket tests (loopback TCP/UDP).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=build/native-test
rm -rf "$OUT" && mkdir -p "$OUT"
javac -Xlint:all -d "$OUT" $(find android-native/core -name '*.java') test/java/*.java 2>&1 | grep -v 'Picked up' || true
java -cp "$OUT" NetSelfTest
java -cp "$OUT" DownloadSelfTest
