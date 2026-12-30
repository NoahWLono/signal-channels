#!/usr/bin/env bash
# Requires a JDK, Android SDK 36 and Build Tools 36.
set -euo pipefail
cd "$(dirname "$0")/.."
tools=${BUILD_TOOLS:-$ANDROID_HOME/build-tools/36.0.0}
jar=${ANDROID_JAR:-$ANDROID_HOME/platforms/android-36/android.jar}
mkdir -p build
out=$(mktemp -d "$PWD/build/android-XXXXXXXX")
trap 'rm -r -- "$out"' EXIT
mkdir -p "$out"/{classes,assets/channels,res/drawable-nodpi}
cp dist/{app.js,app.css,index.html,mark.svg,icon-192.png,icon-512.png,manifest.webmanifest} "$out/assets/channels/"
cp web/icon-192.png "$out/res/drawable-nodpi/mark.png"
sed 's/<manifest /<manifest package="org.privatechannels.app" /' platforms/android/src/main/AndroidManifest.xml >"$out/AndroidManifest.xml"
javac --release 11 -classpath "$jar" -d "$out/classes" platforms/android/src/main/java/org/privatechannels/app/ChannelsActivity.java
"$tools/aapt2" compile --dir "$out/res" -o "$out/res.zip"
"$tools/aapt2" link -o "$out/base.apk" -I "$jar" --manifest "$out/AndroidManifest.xml" \
  --min-sdk-version 29 --target-sdk-version 36 --version-code 1 --version-name 1.0.0 \
  -A "$out/assets" "$out/res.zip"
"$tools/d8" --release --min-api 29 --lib "$jar" --output "$out" "$out"/classes/org/privatechannels/app/*.class
(cd "$out"; zip -q -0 base.apk classes.dex)
"$tools/zipalign" -f -p 4 "$out/base.apk" build/channels-unsigned.apk
"$tools/zipalign" -c 4 build/channels-unsigned.apk
"$tools/aapt2" dump badging build/channels-unsigned.apk |sed -n "1,15p"
if [[ -n "${CHANNELS_KEYSTORE:-}" ]]; then
  "$tools/apksigner" sign --ks "$CHANNELS_KEYSTORE" --ks-pass env:CHANNELS_KEYSTORE_PASSWORD --out build/channels.apk build/channels-unsigned.apk
  "$tools/apksigner" verify --verbose --print-certs build/channels.apk
fi
