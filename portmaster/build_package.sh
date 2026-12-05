#!/bin/bash
# Builds groovebox.zip for PortMaster: ./build_package.sh <path to the aarch64 binary> <out dir>
set -e
here="$(cd "$(dirname "$0")" && pwd)"
bin="$1"; out="$2"
stage="$(mktemp -d)"
cp "$here/package/Groovebox.sh" "$stage/"
mkdir -p "$stage/groovebox"
cp -r "$here/package/groovebox/." "$stage/groovebox/"
cp -r "$here/assets" "$stage/groovebox/assets"
mkdir -p "$stage/groovebox/samples" "$stage/groovebox/soundfonts" "$stage/groovebox/projects" "$stage/groovebox/conf"
mv "$stage/groovebox/samples-README.txt" "$stage/groovebox/samples/README.txt"
echo "Put SoundFonts here (.sf2 or .sf3)." > "$stage/groovebox/soundfonts/README.txt"
cp "$bin" "$stage/groovebox/groovebox.aarch64"
chmod +x "$stage/groovebox/groovebox.aarch64" "$stage/Groovebox.sh"
mkdir -p "$out"
(cd "$stage" && zip -qr "$out/groovebox.zip" Groovebox.sh groovebox)
rm -rf "$stage"
echo "$out/groovebox.zip"
