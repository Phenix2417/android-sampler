#!/bin/sh
# Installs the CubeXX USB patch (run by Groovebox: Project page -> CubeXX USB patch).
# Copies the tools to /userdata/system, makes Knulli start them at boot, and starts them now.
SRC=$(cd "$(dirname "$0")" && pwd)
DST=/userdata/system
grep -qi cubexx /proc/device-tree/model 2>/dev/null || { echo "Only for the RG CubeXX"; exit 1; }
case "$(uname -r)" in 4.9.170*) ;; *) echo "Needs Knulli's 4.9.170 kernel (this is $(uname -r))"; exit 1;; esac
for f in cubexx_hostcharge.ko cubexx-menu cubexx-osd cubexx-autohost.sh; do
    [ -f "$SRC/$f" ] || { echo "Missing $f in the package"; exit 1; }
done
[ -x $DST/cubexx-autohost.sh ] && $DST/cubexx-autohost.sh stop >/dev/null 2>&1
for f in cubexx_hostcharge.ko cubexx-menu cubexx-osd cubexx-autohost.sh; do
    cp "$SRC/$f" "$DST/$f.new" && mv -f "$DST/$f.new" "$DST/$f" || { echo "Couldn't copy $f"; exit 1; }
done
chmod +x $DST/cubexx-menu $DST/cubexx-osd $DST/cubexx-autohost.sh
[ -f $DST/cubexx-menu.conf ] || cp "$SRC/cubexx-menu.conf" $DST/
[ -f $DST/cubexx-usb-mode ] || echo stock > $DST/cubexx-usb-mode   # first install: no change until you pick a mode
# Start at boot: one marked line in Knulli's custom.sh (called with "start" / "stop").
C=$DST/custom.sh
[ -f $C ] || printf '#!/bin/sh\n' > $C
if ! grep -q '# cubexx-usb' $C; then
    printf '[ "$1" = start ] && /userdata/system/cubexx-autohost.sh start >/dev/null 2>&1 &  # cubexx-usb\n' >> $C
fi
chmod +x $C
[ -f "$SRC/VERSION" ] && cp "$SRC/VERSION" $DST/cubexx-usb.version
setsid $DST/cubexx-autohost.sh start >/dev/null 2>&1 </dev/null
sleep 1
lsmod | grep -q cubexx_hostcharge || [ "$(cat $DST/cubexx-usb-mode 2>/dev/null)" = stock ] || { echo "Installed, but the module didn't load"; exit 1; }
echo "Installed - SELECT + M for the USB menu"
