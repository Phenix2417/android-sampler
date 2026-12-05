#!/bin/bash
# PortMaster launch script for Groovebox.

XDG_DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}

if [ -d "/opt/system/Tools/PortMaster/" ]; then
  controlfolder="/opt/system/Tools/PortMaster"
elif [ -d "/opt/tools/PortMaster/" ]; then
  controlfolder="/opt/tools/PortMaster"
elif [ -d "$XDG_DATA_HOME/PortMaster/" ]; then
  controlfolder="$XDG_DATA_HOME/PortMaster"
else
  controlfolder="/roms/ports/PortMaster"
fi

source $controlfolder/control.txt
[ -f "${controlfolder}/mod_${CFW_NAME}.txt" ] && source "${controlfolder}/mod_${CFW_NAME}.txt"
get_controls

GAMEDIR="/$directory/ports/groovebox"
cd "$GAMEDIR"
> "$GAMEDIR/log.txt" && exec > >(tee "$GAMEDIR/log.txt") 2>&1

mkdir -p "$GAMEDIR/projects" "$GAMEDIR/samples" "$GAMEDIR/soundfonts" "$GAMEDIR/conf"
export GROOVEBOX_HOME="$GAMEDIR"
export SDL_GAMECONTROLLERCONFIG="$sdl_controllerconfig"
export LD_LIBRARY_PATH="$GAMEDIR/libs.${DEVICE_ARCH}:$LD_LIBRARY_PATH"

# The app reads the controller itself; gptokeyb only provides the quit hotkey.
$GPTOKEYB "groovebox.${DEVICE_ARCH}" &
pm_platform_helper "$GAMEDIR/groovebox.${DEVICE_ARCH}"
./groovebox.${DEVICE_ARCH}

# Groovebox pauses Knulli's stick-light daemon while it runs; make sure it's running again.
if pgrep -f knulli-rgb-led-daemon >/dev/null 2>&1; then
  pkill -CONT -f knulli-rgb-led-daemon
fi

pm_finish
