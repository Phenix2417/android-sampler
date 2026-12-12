#!/bin/sh
# cubexx-autohost.sh - USB-C modes for the RG CubeXX (Knulli, kernel 4.9.170)
#
# Modes (pick one with the SELECT+MENU overlay, or "cubexx-autohost.sh set MODE"):
#   charge   Charge + USB host. Port parked: host role, CubeXX 5V OFF (PI16 locked),
#            PMIC Type-C set to sink so a powered hub always feeds us.
#            A keyboard needs a hub WITH a charger.
#   battery  Battery USB host. Host role, CubeXX powers the port (5V ON), PMIC set to
#            source. For a keyboard (or unpowered hub) on battery. Not charging.
#   stock    Anbernic's own behaviour (module unloaded).
# Action:
#   kick     Re-detect: briefly "re-plug" the Type-C lines (charge mode), for a hub
#            whose charger was plugged in after the hub.
#
# Usage: cubexx-autohost.sh start | stop | status | set MODE | kick | mode
#        Manual only: the mode changes only with "set" (the menu calls it). "start" applies the
#        mode picked last time (kept in /userdata/system/cubexx-usb-mode) and starts the menu
#        and a watcher that only shows pop-ups / the status icon.

DIR=/userdata/system
KO=$DIR/cubexx_hostcharge.ko
MODEF=$DIR/cubexx-usb-mode
U=/sys/devices/platform/soc/usbc0
P=/sys/kernel/debug/sunxi_pinctrl
ONLINE=/sys/class/power_supply/axp2202-usb/online
PARAM=/sys/module/cubexx_hostcharge/parameters
PIN=PI16
PIDF=/var/run/cubexx-autohost.pid
MENUPIDF=/var/run/cubexx-menu.pid
LOG=/tmp/cubexx-autohost.log

[ -d "$P" ] || mount -t debugfs none /sys/kernel/debug 2>/dev/null

log()      { echo "$(date +%H:%M:%S) $*" >> $LOG; }
role()     { cat $U/otg_role; }              # show only - safe to read
online()   { cat $ONLINE; }
mod_on()   { lsmod | grep -q '^cubexx_hostcharge'; }
mod_cc()   { cat $PARAM/cc 2>/dev/null; }
pin_func() { echo $PIN > $P/sunxi_pin; sed -n 's/.*funciton: *//p' $P/function; }
pin_data() { echo $PIN > $P/sunxi_pin; sed -n 's/.*data: *//p' $P/data; }
want()     { m=$(cat $MODEF 2>/dev/null); case "$m" in charge|battery|stock) echo $m;; *) echo charge;; esac; }
midi_name() { sed -n 's/.*USB-Audio - //p' /proc/asound/cards | head -1; }

lock_vbus() {                        # CubeXX 5V can't come on
    echo $PIN > $P/sunxi_pin
    echo "$PIN 0" > $P/function      # input: drives nothing
    echo "$PIN 2" > $P/pull          # pull-down: switch held off
    [ "$(pin_func)" = 0 ]
}
unlock_vbus() {                      # kernel controls 5V again
    echo $PIN > $P/sunxi_pin
    echo "$PIN 0" > $P/pull
    echo "$PIN 1" > $P/function
}
vbus_on() {                          # battery mode: CubeXX powers the port
    unlock_vbus
    [ "$(pin_data)" = 1 ] || echo "$PIN 1" > $P/data
}
load_mod() {                         # load_mod CC (2 = sink, 1 = source)
    if mod_on && [ "$(mod_cc)" != "$1" ]; then rmmod cubexx_hostcharge; fi
    mod_on || insmod $KO cc=$1
}

notify() {   # notify ICON "message"
    echo "$2" > /tmp/cubexx-usb-status
    $DIR/cubexx-osd -i "$1" -t 3000 "$2" >/dev/null 2>&1 &
    log "popup: $2"
}

apply() {    # apply MODE
    case "$1" in
    charge)
        lock_vbus || { log "PI16 lock FAILED"; return 1; }
        load_mod 2 || { log "insmod failed"; return 1; }
        ;;
    battery)
        lock_vbus                    # stay off while the role changes
        load_mod 1 || { log "insmod failed"; return 1; }
        vbus_on
        ;;
    stock)
        mod_on && rmmod cubexx_hostcharge
        unlock_vbus
        ;;
    esac
    echo "$1" > /tmp/cubexx-usb-mode
    log "mode -> $1"
}

# Watcher: only pop-ups and the status-bar icon. It never changes the mode - modes change
# only when you pick one (menu or "set").
loop() {
    log "watcher started"
    last_on=$(online); last_midi=$(midi_name); last_st=
    while :; do
        cur=$(cat /tmp/cubexx-usb-mode 2>/dev/null)

        on=$(online)
        if [ "$on" != "$last_on" ]; then
            if [ "$on" = 1 ]; then
                [ "$cur" = charge ] && notify charge "Charging · USB host on" || notify charge "Charging"
            else notify usb "USB-C unplugged"; fi
            last_on=$on
        fi
        m=$(midi_name)
        if [ "$m" != "$last_midi" ]; then
            [ -n "$m" ] && notify midi "$m connected"
            last_midi=$m
        fi
        # status-bar icon (Groovebox): "<mode> <status>", status = midi / power / idle
        if [ -n "$m" ] && { [ "$on" = 1 ] || [ "$cur" = battery ]; }; then stt=midi
        elif [ "$on" = 1 ]; then stt=power
        else stt=idle; fi
        st="$cur $stt"
        [ "$st" = "$last_st" ] || { echo "$st" > /tmp/cubexx-usb-state; last_st=$st; }
        sleep 1
    done
}

case "$1" in
start)
    [ -f $PIDF ] && kill -0 "$(cat $PIDF)" 2>/dev/null && { echo "already running"; exit 0; }
    apply "$(want)"                  # the mode you picked last time
    loop </dev/null >/dev/null 2>&1 &
    echo $! > $PIDF
    if [ -x $DIR/cubexx-menu ] && ! { [ -f $MENUPIDF ] && kill -0 "$(cat $MENUPIDF)" 2>/dev/null; }; then
        $DIR/cubexx-menu </dev/null >>/tmp/cubexx-menu.log 2>&1 &
        echo $! > $MENUPIDF
    fi
    echo "started (pid $(cat $PIDF)), mode $(want)"
    ;;
stop)
    [ -f $PIDF ] && kill "$(cat $PIDF)" 2>/dev/null; rm -f $PIDF
    [ -f $MENUPIDF ] && kill "$(cat $MENUPIDF)" 2>/dev/null; rm -f $MENUPIDF
    rm -f /tmp/cubexx-usb-state /tmp/cubexx-usb-mode
    apply stock
    echo "stopped, back to stock"
    ;;
set)
    case "$2" in charge|battery|stock) ;; *) echo "modes: charge battery stock" >&2; exit 2;; esac
    echo "$2" > $MODEF
    apply "$2"
    case "$2" in
        charge)  notify charge "Mode: Charge + USB host" ;;
        battery) notify usb "Mode: Battery USB host" ;;
        stock)   notify usb "Mode: Stock" ;;
    esac
    ;;
kick)
    if echo 1 > $PARAM/kick 2>/dev/null; then notify usb "Re-detecting hub…"
    else notify usb "Re-detect needs Charge mode"; fi
    ;;
mode)
    want
    ;;
status)
    echo "daemon: $([ -f $PIDF ] && kill -0 "$(cat $PIDF)" 2>/dev/null && echo running || echo stopped)"
    echo "wanted: $(want)  applied: $(cat /tmp/cubexx-usb-mode 2>/dev/null)  module: $(mod_on && echo "loaded cc=$(mod_cc)" || echo no)"
    echo "role=$(role)  charger=$(online)  PI16=$(pin_func)/$(pin_data)"
    lsusb | grep -v "root hub"
    tail -5 $LOG 2>/dev/null
    ;;
*)
    echo "usage: $0 start|stop|status|set charge|battery|stock|kick|mode" >&2; exit 2
    ;;
esac
