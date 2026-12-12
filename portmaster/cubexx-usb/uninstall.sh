#!/bin/sh
# Removes the CubeXX USB patch and puts USB back to stock.
DST=/userdata/system
[ -x $DST/cubexx-autohost.sh ] && $DST/cubexx-autohost.sh stop >/dev/null 2>&1
[ -f $DST/custom.sh ] && sed -i '/# cubexx-usb/d' $DST/custom.sh
rm -f $DST/cubexx_hostcharge.ko $DST/cubexx-menu $DST/cubexx-osd $DST/cubexx-autohost.sh $DST/cubexx-usb.version
rm -f /tmp/cubexx-usb-state /tmp/cubexx-usb-mode
echo "Uninstalled - USB is back to stock"
