#!/usr/bin/env bash
# Crea OboMontajes.app: un lanzador de doble clic que ejecuta `uv run tm app` desde este repositorio. También atiende
# obomontajes://start, el «Arrancar» de la página sin servidor de la app instalada: arranca el servidor sin abrir otra
# pestaña (la ventana de la app se abre sola en cuanto responde).
# Uso: tools/make-launcher.sh [destino]   (por defecto ~/Applications/OboMontajes.app)
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${1:-$HOME/Applications/OboMontajes.app}"
DEST="${DEST%/}"

case "$DEST" in
  *.app) ;;
  *) echo "error: el destino debe terminar en .app (recibido: $DEST)" >&2; exit 1 ;;
esac

command -v uv >/dev/null 2>&1 || { echo "error: no encuentro «uv» en el PATH; instálalo y vuelve a ejecutar" >&2; exit 1; }
command -v osacompile >/dev/null 2>&1 || { echo "error: no encuentro «osacompile» (¿estás en macOS?)" >&2; exit 1; }

# La app no hereda el PATH de la terminal, así que se guarda el de quien la crea.
shell_cmd() { echo "export PATH=$(printf '%q' "$PATH"); cd $(printf '%q' "$REPO") && uv run tm app $1> /dev/null 2>&1 &"; }
# Escapa para un literal de AppleScript: \ y "
applescript() { local s="${1//\\/\\\\}"; echo "${s//\"/\\\"}"; }
OPEN_CMD="$(applescript "$(shell_cmd "")")"
START_CMD="$(applescript "$(shell_cmd "--no-open ")")"

mkdir -p "$(dirname "$DEST")"
# Se compila a un hermano temporal y solo si sale bien se sustituye la app anterior.
TMP="$(mktemp -d "$(dirname "$DEST")/.obomontajes-build.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
APP="$TMP/OboMontajes.app"
osacompile -o "$APP" \
  -e "on run" -e "do shell script \"$OPEN_CMD\"" -e "end run" \
  -e "on open location theURL" -e "do shell script \"$START_CMD\"" -e "end open location"
# Su propio id y el esquema obomontajes:// (CFBundleURLTypes; el applet lo recibe en `on open location`).
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy \
  -c "Add :CFBundleIdentifier string local.obomontajes" \
  -c "Add :CFBundleURLTypes array" \
  -c "Add :CFBundleURLTypes:0 dict" \
  -c "Add :CFBundleURLTypes:0:CFBundleURLName string local.obomontajes" \
  -c "Add :CFBundleURLTypes:0:CFBundleTypeRole string Viewer" \
  -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" \
  -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string obomontajes" \
  "$PLIST"
# El icono del montaje (claqueta del atardecer) sustituye al genérico del applet. osacompile también deja el genérico
# en Assets.car con CFBundleIconName, que macOS prefiere a applet.icns: se quitan los dos.
if [ -f "$REPO/tools/OboMontajes.icns" ]; then
  cp "$REPO/tools/OboMontajes.icns" "$APP/Contents/Resources/applet.icns"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$PLIST" 2>/dev/null || true
  rm -f "$APP/Contents/Resources/Assets.car"
fi
# El sello cubre Info.plist y los recursos: se rehace después de cambiarlos.
codesign --force --sign - "$APP" >/dev/null
touch "$APP"
rm -rf "$DEST"
mv "$APP" "$DEST"
# Launch Services aprende el esquema de la app nueva (si no, hasta que se abre por primera vez).
if [ -z "${TM_LAUNCHER_NO_REGISTER:-}" ]; then
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST"
fi
echo "creado $DEST"
