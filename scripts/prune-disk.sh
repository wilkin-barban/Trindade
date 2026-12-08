#!/usr/bin/env bash
# Compatibilidad con el nombre anterior: esta fase solo genera un informe.
# No toca las imágenes sin tag ni la caché compartida. --apply no existe.
set -euo pipefail
cd "$(dirname "$0")"
exec python3 -B ./report-retention-pairs.py "$@"
