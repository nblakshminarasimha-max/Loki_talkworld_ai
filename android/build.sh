#!/usr/bin/env bash
# Builds and signs public/talkworld.apk without Gradle, using the Debian/Ubuntu packages:
#   aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 aidl  (plus a JDK)
# Usage: KEYSTORE=/path/release.keystore KEYSTORE_PASS_FILE=/path/pass.txt android/build.sh
# Keep the keystore and its password outside the repository and back them up:
# an update must be signed with the same key or the phone will not install it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${KEYSTORE:?set KEYSTORE to your signing keystore}"
: "${KEYSTORE_PASS_FILE:?set KEYSTORE_PASS_FILE to a file holding its password}"
ANDROID_JAR="${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}"
OUT="$HERE/build"
rm -rf "$OUT" && mkdir -p "$OUT/gen" "$OUT/classes"

for f in "$HERE"/aidl/android/support/customtabs/*.aidl; do
  # android/net/Uri.aidl and android/os/Bundle.aidl only declare those framework types for aidl
  aidl -I"$HERE/aidl" -o"$OUT/gen" "$f"
done
javac --release 8 -nowarn -encoding utf-8 -classpath "$ANDROID_JAR" -d "$OUT/classes" \
  $(find "$OUT/gen" "$HERE/src" -name '*.java')
dalvik-exchange --dex --min-sdk-version=21 --output="$OUT/classes.dex" "$OUT/classes"

aapt package -f -0 arsc -M "$HERE/AndroidManifest.xml" -S "$HERE/res" -I "$ANDROID_JAR" -F "$OUT/unsigned.apk"
(cd "$OUT" && aapt add unsigned.apk classes.dex > /dev/null)
zipalign -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
apksigner sign --ks "$KEYSTORE" --ks-pass "file:$KEYSTORE_PASS_FILE" \
  --out "$HERE/../public/talkworld.apk" "$OUT/aligned.apk"
rm -f "$HERE/../public/talkworld.apk.idsig"
apksigner verify --print-certs "$HERE/../public/talkworld.apk" | grep -E "SHA-256 digest"
