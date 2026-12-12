# CubeXX USB tools: USB host while charging

For the **Anbernic RG CubeXX on Knulli** (kernel 4.9.170). Lets the CubeXX be the USB host for a
MIDI keyboard (MPK mini, …) **while it charges** through a powered USB-C hub, with a
**SELECT + M** overlay menu to pick the USB mode by hand.

Stock firmware can't do this: Anbernic's `usb_pmu_scan` thread forces device mode whenever power
comes in, and the AXP2202 PMIC's Type-C logic is dual-role, so a powered hub only sometimes feeds
the CubeXX.

## Modes (SELECT + M)

| Mode | What it does |
|---|---|
| **Charge + USB host** | Host role, CubeXX 5V **off** (PI16 re-muxed to input + pull-down), PMIC Type-C set to **sink** so a powered hub always charges it. Keyboard through a hub **with** charger. |
| **Battery USB host** | Host role, CubeXX powers the port (PI16 output high), PMIC set to source. Keyboard on battery. |
| **Stock** | Module unloaded, Anbernic's own behaviour. |
| **Re-detect hub** | Briefly opens the CC lines, for a hub whose charger was plugged in after the hub. |

Modes change only when you pick one; the choice is kept in `/userdata/system/cubexx-usb-mode`.
Pop-ups (charging / MIDI connected / unplugged) are drawn on their own display layer, over any
app. Groovebox shows the mode as an icon after the battery in its bottom bar.

## Files

| File | What it is |
|---|---|
| `module/cubexx_hostcharge.c` | Kernel module. Pauses `usb_pmu_scan` (`thread_suspend_flag`), runs the stock host switch, sets AXP2202 reg `0xE3` (CC mode: 1 sink, 2 source, 3 dual role) via the `axp2202-usb` power supply; restores both on unload. `cc=2` sink (default) or `cc=1` source; `echo 1 > /sys/module/cubexx_hostcharge/parameters/kick` re-detects. |
| `cubexx-autohost.sh` | `start` / `stop` / `status` / `set charge\|battery\|stock` / `kick`. Applies modes, starts the menu and a watcher for pop-ups and the status icon (`/tmp/cubexx-usb-state`). |
| `cubexx-menu.c` | SELECT + M overlay (sunxi disp2 channel 3, double-buffered ION buffers). Grabs the controller while open and hands SELECT back so the app never sees a stuck button. Button codes in `cubexx-menu.conf`. |
| `cubexx-osd.c` | Pop-up toasts (disp2 channel 2). `cubexx-osd -i charge\|usb\|midi -t ms "text"`. |
| `module/knulli-cubexx-4.9.170.config` | The CubeXX kernel config (`/proc/config.gz`), for building the module. |

## Build

```
./build.sh        # out/cubexx-osd, out/cubexx-menu, out/cubexx_hostcharge.ko
```

## Install (on the CubeXX, as root)

Copy `out/*`, `cubexx-autohost.sh` and `cubexx-menu.conf` to `/userdata/system/`, then
`chmod +x` them and run `/userdata/system/cubexx-autohost.sh start`. To start it at boot, add
that line to `/userdata/system/custom.sh` (`start` case).

## Hardware notes (CubeXX, Knulli 4.9.170)

- USB0 OTG manager: `/sys/devices/platform/soc/usbc0/otg_role`; writing it hangs on this
  firmware (it waits for a scanner flag Anbernic's thread never sets) - the module does the
  switch instead.
- 5V boost enable: **PI16** (gpio 272); ID line: PI4 (gpio 260, not reliable while parked).
- PMIC: **AXP2202**; Type-C CC control reg `0xE3`, status `0xE7`.
- Display: sunxi disp2 with IOMMU; the framebuffer is channel 1 layer 0. Overlays use ION `cma`
  buffers passed by dmabuf fd.
- Controller (event1): SELECT 310, M 312, A 304, B 305, D-pad = `ABS_HAT0X/Y`.
- Safety: the CubeXX's 5V is locked off before any role change in Charge mode, so it never
  drives 5V onto a port the hub is powering.
