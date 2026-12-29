#!/usr/bin/env bash
# Instala, actualiza, quita o exporta esta configuración de Herdr. Uso: ./install.sh --help
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
command -v node >/dev/null || { echo "Falta Node.js (18 o posterior): https://nodejs.org" >&2; exit 1; }
exec node setup.mjs "$@"
