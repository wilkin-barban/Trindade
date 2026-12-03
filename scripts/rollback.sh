#!/usr/bin/env bash
# Vuelve a un build anterior, de forma explícita y verificable.
#
# El servidor sirve siempre el build **más alto que valide**: lo preparado desde la web gana sobre el binario de la
# imagen. Por eso volver a una imagen anterior no basta -- hay que retirar también el anuncio --, y hacerlo a mano en
# una urgencia es donde se olvidan la mitad de los pasos.
#
# Este script hace los tres y comprueba el resultado:
#   1. retira el anuncio preparado (el volumen queda vacío, como en el rollback documentado);
#   2. apunta `latest` de la imagen al tag pedido;
#   3. levanta el servicio y verifica qué build anuncia la API.
#
# Uso:
#   scripts/rollback.sh --image trindade-api:20261203T005058Z
#   scripts/rollback.sh --prepared-only          # sólo retira lo preparado, sin tocar imágenes
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE=""
SERVICE="api"
PREPARED_ONLY=0
ASSUME_YES=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --image) IMAGE="${2:?--image necesita un tag, por ejemplo trindade-api:20261203T005058Z}"; shift 2 ;;
    --service) SERVICE="${2:?--service necesita un nombre}"; shift 2 ;;
    --prepared-only) PREPARED_ONLY=1; shift ;;
    --yes) ASSUME_YES=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) printf 'Argumento desconocido: %s\n' "$1" >&2; exit 2 ;;
  esac
done

if (( ! PREPARED_ONLY )) && [[ -z "$IMAGE" ]]; then
  printf 'Falta --image (o --prepared-only).\n' >&2
  exit 2
fi

printf '== Antes ==\n'
curl -fsS https://trindademasas.duckdns.org/api/app/latest-release | grep -oE '"buildNumber":[0-9]+' || true

if (( ! ASSUME_YES )); then
  printf '\nSe va a retirar el anuncio preparado'
  (( PREPARED_ONLY )) || printf ' y apuntar %s a %s' "$SERVICE" "$IMAGE"
  printf '.\n¿Seguir? [s/N] '
  read -r answer
  case "$answer" in
    s|S|si|sí|y|Y) ;;
    *) printf 'Cancelado.\n'; exit 1 ;;
  esac
fi

# 1. El anuncio preparado es lo que gana por número: se retira para que la imagen pueda servir.
printf '\n== Retirando el anuncio preparado ==\n'
docker compose exec -T api sh -lc 'find /app/packages/backend/apk/prepared -mindepth 1 -maxdepth 1 ! -name ".gitignore" -delete' \
  && printf 'Volumen despejado.\n'

if (( PREPARED_ONLY )); then
  printf '\nSólo se retiró lo preparado: la imagen en uso no cambió.\n'
  curl -fsS https://trindademasas.duckdns.org/api/app/latest-release | grep -oE '"buildNumber":[0-9]+' || true
  exit 0
fi

# 2. La imagen pedida pasa a ser `latest` del servicio.
printf '\n== Apuntando %s a %s ==\n' "$SERVICE" "$IMAGE"
docker image inspect "$IMAGE" >/dev/null 2>&1 || { printf 'No existe la imagen %s.\n' "$IMAGE" >&2; exit 1; }
repo="${IMAGE%%:*}"
docker tag "$IMAGE" "$repo:latest"
printf 'Etiquetada %s:latest -> %s.\n' "$repo" "$IMAGE"

# 3. Levantar y comprobar. Una etiqueta movida sin recrear el contenedor no cambia lo que corre.
docker compose up -d "$SERVICE"

printf '\n== Después ==\n'
for _ in $(seq 1 20); do
  body="$(curl -fsS https://trindademasas.duckdns.org/api/app/latest-release 2>/dev/null || true)"
  if [[ -n "$body" ]]; then
    printf '%s\n' "$body" | grep -oE '"buildNumber":[0-9]+'
    printf 'Verificá que ese build sea el de %s.\n' "$IMAGE"
    exit 0
  fi
  sleep 3
done

printf 'La API no contestó después del rollback: revisá `docker compose ps`.\n' >&2
exit 1
