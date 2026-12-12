#!/bin/bash
# Builds groovebox.zip for PortMaster: ./build_package.sh <path to the aarch64 binary> <out dir> [cubexx tools dir]
# With the third argument (cubexx-usb/build.sh's out/), the CubeXX USB patch goes in groovebox/cubexx-usb;
# it is installed only from the app (Project page -> CubeXX USB patch).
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
if [ -n "$3" ] && [ -f "$3/cubexx_hostcharge.ko" ]; then
  mkdir -p "$stage/groovebox/cubexx-usb"
  cp "$3/cubexx_hostcharge.ko" "$3/cubexx-menu" "$3/cubexx-osd" "$stage/groovebox/cubexx-usb/"
  cp "$here/cubexx-usb/cubexx-autohost.sh" "$here/cubexx-usb/cubexx-menu.conf" "$here/cubexx-usb/install.sh" \
     "$here/cubexx-usb/uninstall.sh" "$here/cubexx-usb/README.md" "$stage/groovebox/cubexx-usb/"
  chmod +x "$stage/groovebox/cubexx-usb/"*.sh "$stage/groovebox/cubexx-usb/cubexx-menu" "$stage/groovebox/cubexx-usb/cubexx-osd"
  # VERSION: a fingerprint of the patch, so the app can tell when a different one has arrived.
  (cd "$stage/groovebox/cubexx-usb" && cat cubexx_hostcharge.ko cubexx-menu cubexx-osd cubexx-autohost.sh install.sh | sha256sum | cut -c1-12) > "$stage/groovebox/cubexx-usb/VERSION"
fi
chmod +x "$stage/groovebox/groovebox.aarch64" "$stage/Groovebox.sh"
mkdir -p "$out"
(cd "$stage" && zip -qr "$out/groovebox.zip" Groovebox.sh groovebox)
rm -rf "$stage"
echo "$out/groovebox.zip"
