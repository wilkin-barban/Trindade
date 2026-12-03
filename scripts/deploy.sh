#!/usr/bin/env bash
# Levanta los servicios y después poda lo viejo, en ese orden.
#
# El orden importa: la poda conserva las imágenes que acaban de quedar en uso y las N anteriores. Si se podara antes
# de levantar, la imagen que el rollback necesita sería la que se borra.
#
# Uso:
#   scripts/deploy.sh                # api y web
#   scripts/deploy.sh api            # sólo api
set -euo pipefail

cd "$(dirname "$0")/.."

SERVICES=("$@")
if (( ${#SERVICES[@]} == 0 )); then
  SERVICES=(api web)
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

docker compose up -d --build "${SERVICES[@]}"

# Cada build queda etiquetado: sin tag, la imagen anterior es un `<none>` que la poda no puede conservar como ventana
# de rollback. El tag lleva la fecha UTC, que es lo que ordena la retención.
for service in "${SERVICES[@]}"; do
  repo="trindade-$service"
  if docker image inspect "$repo:latest" >/dev/null 2>&1; then
    docker tag "$repo:latest" "$repo:$STAMP"
    printf 'Etiquetada %s:%s para la ventana de rollback.\n' "$repo" "$STAMP"
  fi
done

scripts/prune-disk.sh --apply --keep 3
