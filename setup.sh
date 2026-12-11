#!/usr/bin/env bash
# OboMontajes: deja este Mac listo para hacer montajes. Instala con Homebrew lo que falte (ffmpeg, Node, uv y Claude
# Code), las dependencias del repo, la skill de Claude y la app, y pregunta tu nombre. Se puede repetir (por ejemplo,
# después de un `git pull`): lo que ya está, se queda como está.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
REPO="$(pwd -P)"
step() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }
stop() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || stop "OboMontajes necesita un Mac con chip Apple (M1 o posterior)."

if ! xcrun --find swiftc >/dev/null 2>&1; then
  step "Instalando las herramientas de Xcode (macOS abrirá una ventana)"
  xcode-select --install || true
  stop "Cuando termine esa instalación, vuelve a ejecutar ./setup.sh"
fi

if ! command -v brew >/dev/null 2>&1 && [[ -x /opt/homebrew/bin/brew ]]; then
  eval "$(/opt/homebrew/bin/brew shellenv)"
fi
command -v brew >/dev/null 2>&1 || stop "Falta Homebrew: instálalo siguiendo https://brew.sh y vuelve a ejecutar ./setup.sh"

step "Programas: ffmpeg, Node, uv y Claude Code"
for tool in ffmpeg node uv; do
  command -v "$tool" >/dev/null 2>&1 && echo "  $tool: ya está" || brew install "$tool"
done
command -v claude >/dev/null 2>&1 && echo "  claude: ya está" || brew install --cask claude-code

step "Dependencias del repo (la primera vez tarda unos minutos)"
uv sync --quiet
# `npm install` y no `npm ci`: no borra node_modules, que puede estar usando la app abierta
(cd app && npm install --no-audit --no-fund --loglevel=error)
(cd render && npm install --no-audit --no-fund --loglevel=error)
(cd app && npx vite build --emptyOutDir false --logLevel error)

step "La skill de montajes para Claude"
OLD="$HOME/.claude/skills/travel-montage"  # su nombre de antes, enlazado a esta copia: se quita
if [[ -L "$OLD" && "$(readlink "$OLD")" == "$REPO/skill/travel-montage" ]]; then
  rm "$OLD"
  echo "  quitado el enlace de antes ($OLD)"
fi
SKILL="$HOME/.claude/skills/obomontajes"
if [[ -e "$SKILL" || -L "$SKILL" ]]; then
  if [[ "$(cd "$SKILL" 2>/dev/null && pwd -P)" == "$REPO/skill/obomontajes" ]]; then
    echo "  ya está"
  else
    echo "  $SKILL ya existe y apunta a otra parte: no lo toco (bórralo y repite si quieres usar esta copia)"
  fi
else
  mkdir -p "$(dirname "$SKILL")"
  ln -s "$REPO/skill/obomontajes" "$SKILL"
  echo "  instalada en $SKILL"
fi

if ! uv run python -c 'import json, subprocess, sys
out = subprocess.run(["claude", "auth", "status", "--json"], capture_output=True, text=True).stdout
sys.exit(0 if json.loads(out or "{}").get("loggedIn") else 1)' 2>/dev/null; then
  step "Inicia sesión en Claude (hace falta una suscripción de Claude)"
  claude auth login
fi

step "Tu nombre, los conversores y el permiso de Fotos"
uv run tm setup

step "La app"
if [[ -e "$HOME/Applications/OboMontajes.app" ]]; then
  echo "  ya está en ~/Applications/OboMontajes.app"
else
  tools/make-launcher.sh
fi

step "Comprobación"
if uv run tm doctor; then
  printf '\n\033[1;32mListo.\033[0m Abre OboMontajes desde ~/Applications (o con «uv run tm app»).\n'
fi
