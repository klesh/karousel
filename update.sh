#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT_ID="karousel"
SCRIPT_DIR_LOCAL="${XDG_DATA_HOME:-$HOME/.local/share}/kwin/scripts/${SCRIPT_ID}"

dbus_call() {
    "$DBUS_CMD" org.kde.KWin "$@"
}

has_scripting_method() {
    dbus_call /Scripting 2>/dev/null | grep -q "$1("
}

cd "$SCRIPT_DIR"

echo "==> Building $SCRIPT_ID"
make build

echo "==> Installing/upgrading $SCRIPT_ID"
if [ -d "$SCRIPT_DIR_LOCAL" ]; then
    kpackagetool6 --type=KWin/Script --upgrade=./package
else
    kpackagetool6 --type=KWin/Script --install=./package
fi

DBUS_CMD=""
if command -v qdbus6 >/dev/null 2>&1; then
    DBUS_CMD="qdbus6"
elif command -v qdbus >/dev/null 2>&1; then
    DBUS_CMD="qdbus"
else
    echo "Warning: qdbus6/qdbus not found. Script installed, but KWin was not reconfigured."
    exit 0
fi


echo "==> Unloading running script instance"
dbus_call /Scripting unloadScript "$SCRIPT_ID" >/dev/null 2>&1 || true

echo "==> Reloading KWin configuration"
dbus_call /KWin reconfigure

echo "Done. $SCRIPT_ID was reinstalled and reloaded."
