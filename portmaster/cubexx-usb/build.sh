#!/bin/sh
# Builds the CubeXX USB tools (run on an x86-64 Ubuntu 24.04 machine or container).
#   ./build.sh          -> out/cubexx-osd, out/cubexx-menu, out/cubexx_hostcharge.ko
# Needs: gcc-aarch64-linux-gnu, git, make, bc, flex, bison, python3.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$HERE/out
mkdir -p "$OUT" "$HERE/gen"

# Fonts for the overlays, embedded from the app's assets.
python3 - "$HERE/../assets" "$HERE/gen" <<'PY'
import sys
src, dst = sys.argv[1], sys.argv[2]
for f, n in [("inter_semibold.ttf", "font_text"), ("MaterialCommunityIcons.ttf", "font_icons")]:
    b = open(f"{src}/{f}", "rb").read()
    with open(f"{dst}/{n}.h", "w") as o:
        o.write(f"static const unsigned char {n}[] = {{\n")
        for i in range(0, len(b), 20):
            o.write(",".join(str(x) for x in b[i:i + 20]) + ",\n")
        o.write("};\n")
PY

CC=aarch64-linux-gnu-gcc
INC="-I$HERE -I$HERE/gen -I$HERE/../src/third_party"
$CC -O2 -static -s $INC -o "$OUT/cubexx-osd" "$HERE/cubexx-osd.c" -lm
$CC -O2 -static -s $INC -o "$OUT/cubexx-menu" "$HERE/cubexx-menu.c" -lm

# Kernel module: built against Allwinner's H616 4.9 BSP tree with the CubeXX's own config
# (Knulli 4.9.170, from /proc/config.gz). Loads without symbol versions (the module only
# uses exported symbols and kallsyms lookups).
K=${KERNEL_TREE:-$HERE/kernel}
if [ ! -d "$K" ]; then
    git clone --depth 1 -b orange-pi-4.9-sun50iw9 https://github.com/orangepi-xunlong/linux-orangepi.git "$K"
fi
cp "$HERE/module/knulli-cubexx-4.9.170.config" "$K/.config"
touch "$K/.scmversion"
make -C "$K" ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu- LOCALVERSION= olddefconfig >/dev/null
make -C "$K" ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu- LOCALVERSION= modules_prepare >/dev/null
make -C "$K" ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu- LOCALVERSION= M="$HERE/module" \
    EXTRA_CFLAGS="-mno-outline-atomics -fno-stack-protector" modules
cp "$HERE/module/cubexx_hostcharge.ko" "$OUT/"
ls -l "$OUT"
