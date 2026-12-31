#!/usr/bin/env bash
# Despliega API/web, verifica el par activo y emite un informe. Nunca borra.
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=trindade
DRY_RUN="${TRINDADE_DRY_RUN:-0}"
SERVICES=("$@")
if (("${#SERVICES[@]}" == 0)); then SERVICES=(api web); fi
fail() { printf 'deploy: %s\n' "$*" >&2; exit 1; }
[[ "$DRY_RUN" == 0 || "$DRY_RUN" == 1 ]] || fail 'TRINDADE_DRY_RUN debe ser 0 o 1'
declare -A selected=()
for service in "${SERVICES[@]}"; do
  case "$service" in api|web) ;; *) fail "servicio no admitido: $service" ;; esac
  [[ -z "${selected[$service]+x}" ]] || fail "servicio repetido: $service"
  selected[$service]=1
done
[[ -z "${COMPOSE_PROJECT_NAME:-}" || "$COMPOSE_PROJECT_NAME" == "$PROJECT" ]] || fail 'COMPOSE_PROJECT_NAME debe ser trindade'
COMPOSE=(docker compose --project-name "$PROJECT")
REPORT=(python3 -B scripts/report-retention-pairs.py)
# Un despliegue solo-web no debe tocar la API: web declara depends_on sobre api
# y api tiene sección build, así que un «up --build web» reconstruiría la imagen
# de la API y recrearía su contenedor. En ese caso se construye solo la web y se
# levanta con --no-deps. La API sola o el par completo conservan el «up --build».
WEB_ONLY=0
if [[ -n "${selected[web]+x}" && -z "${selected[api]+x}" ]]; then WEB_ONLY=1; fi
if [[ "$DRY_RUN" == 1 ]]; then
  printf '+ %s\n' "${REPORT[*]} --phase before"
  if [[ "$WEB_ONLY" == 1 ]]; then
    printf '+ %s\n' "${COMPOSE[*]} build ${SERVICES[*]}"
    printf '+ %s\n' "${COMPOSE[*]} up -d --no-deps --wait --wait-timeout 120 ${SERVICES[*]}"
  else
    printf '+ %s\n' "${COMPOSE[*]} up -d --build --wait --wait-timeout 120 ${SERVICES[*]}"
  fi
  printf '+ %s\n' "${REPORT[*]} --phase after"
  exit 0
fi

command -v flock >/dev/null || fail 'falta flock'
STATE="${TRINDADE_RETENTION_STATE_DIR:-$HOME/.local/state/trindade-retention}"
(umask 077; mkdir -p -- "$STATE")
[[ ! -L "$STATE" && -O "$STATE" && "$(stat -c %a "$STATE")" == 700 && ! -L "$STATE/deploy.lock" ]] || fail 'directorio de bloqueo inseguro'
(umask 077; touch -- "$STATE/deploy.lock")
exec 9>>"$STATE/deploy.lock"
flock -n 9 || fail 'otro despliegue de Trindade está activo'

TMP="$(mktemp -d)"
trap 'rm -rf -- "$TMP"' EXIT
stamp() { date -u +%Y%m%dT%H%M%SZ; }
record_pair() {
  local report="$1" tag="$2" actual ref id repo service
  for service in api web; do
    id="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["current_healthy_pair"][sys.argv[2]]["image_id"])' "$report" "$service")"
    repo="trindade-$service"; ref="$repo:$tag"
    actual="$(docker image ls --no-trunc --format '{{.ID}}' --filter "reference=$ref")"
    if [[ -n "$actual" ]]; then
      [[ "$actual" == "$id" ]] || fail "la etiqueta $ref ya identifica otra imagen; no se sobrescribe"
    else
      docker image tag "$id" "$ref"
    fi
    [[ "$(docker image inspect --format '{{.Id}}' "$ref")" == "$id" ]] || fail "no se pudo verificar $ref"
    printf 'Par registrado: %s %s\n' "$ref" "$id"
  done
}

# Un despliegue nuevo solo puede comenzar sin contenedores o con un par sano.
# Un estado parcial existente requiere revisión, no una retención por separado.
existing="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")"
if [[ -n "$existing" ]]; then
  "${REPORT[@]}" --phase before > "$TMP/before.json"
  cat "$TMP/before.json"
  if ! python3 -c 'import json,sys;sys.exit(0 if json.load(open(sys.argv[1]))["current_pair_dated_tags"] else 1)' "$TMP/before.json"; then
    record_pair "$TMP/before.json" "pre-deploy-$(stamp)"
  fi
elif (("${#SERVICES[@]}" != 2)); then
  fail 'el primer despliegue debe iniciar API y web juntas'
fi

if [[ "$WEB_ONLY" == 1 ]]; then
  "${COMPOSE[@]}" build "${SERVICES[@]}"
  "${COMPOSE[@]}" up -d --no-deps --wait --wait-timeout 120 "${SERVICES[@]}"
else
  "${COMPOSE[@]}" up -d --build --wait --wait-timeout 120 "${SERVICES[@]}"
fi
"${REPORT[@]}" --phase after > "$TMP/after.json"
record_pair "$TMP/after.json" "$(stamp)"
# Print the verified post-tag inventory, not the pre-tag snapshot.
"${REPORT[@]}" --phase after
