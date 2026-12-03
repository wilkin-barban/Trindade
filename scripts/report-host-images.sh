#!/usr/bin/env bash
# Informe de las imágenes de otros proyectos en este host. **No borra nada.**
#
# El disco de este servidor no lo llena Trindade: lo llenan las imágenes de los otros stacks. Decidir cuáles se pueden
# ir exige evidencia, no intuición. Para cada imagen este script dice cuánto ocupa, si tiene contenedores corriendo o
# parados, y si hay un proyecto en disco que la nombre.
#
# Lectura de la última columna:
#   * «en ejecución»                        → intocable;
#   * «contenedor parado»                   → es lo que permite levantarlo: no borrar sin decidirlo;
#   * «sin contenedores, proyecto presente» → probablemente reconstruible, pero es del stack: decidir;
#   * «candidato a borrar»                  → sin contenedores y sin proyecto en disco.
#
# Uso:
#   scripts/report-host-images.sh
#   scripts/report-host-images.sh --project-roots /home/wilkin/proyectos,/opt/stacks
set -euo pipefail

ROOTS="/home/wilkin/proyectos"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-roots) ROOTS="${2:?--project-roots necesita rutas separadas por coma}"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) printf 'Argumento desconocido: %s\n' "$1" >&2; exit 2 ;;
  esac
done

IFS=',' read -r -a root_list <<<"$ROOTS"

# Los contenedores se comparan por **ID de imagen**: `docker ps --format {{.Image}}` devuelve la referencia tal como
# se creó (a veces sin tag), así que comparar cadenas deja «corriendo» a imágenes que sí lo están.
# Los IDs se recortan a los doce caracteres que muestra `docker images`: `inspect` devuelve `sha256:` completo y
# compararlos tal cual deja «corriendo» a imágenes que sí lo están.
running_ids="$(docker ps -q | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null | sed 's/^sha256://' | cut -c1-12 | sort -u)"
stopped_ids="$(docker ps -aq | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null | sed 's/^sha256://' | cut -c1-12 | sort -u)"

count_ids() {
  local ids="$1" id="$2" total=0
  while read -r candidate; do
    [[ -n "$candidate" && "$candidate" == "$id" ]] && total=$(( total + 1 ))
  done <<<"$ids"
  printf '%s' "$total"
}

printf '%-40s %9s %7s %6s %-10s %s\n' "IMAGEN" "TAMAÑO" "CORRE" "PARADOS" "PROYECTO" "LECTURA"
printf '%.0s─' {1..104}; printf '\n'

docker images --format '{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.ID}}' | while IFS=$'\t' read -r ref size id; do
  [[ "$ref" == "<none>:<none>" ]] && continue

  running="$(count_ids "$running_ids" "$id")"
  stopped="$(count_ids "$stopped_ids" "$id")"

  # ¿Hay un proyecto en disco que nombre esta imagen? Se compara por el prefijo del repositorio, sin el sufijo de
  # servicio: `trindade-api` vive en `Trindade`, `asados-web` en `asados`.
  repo_name="${ref%%:*}"
  repo_name="${repo_name##*/}"
  prefix="${repo_name%%-*}"
  project="ausente"
  for root in "${root_list[@]}"; do
    [[ -d "$root" ]] || continue
    if find "$root" -maxdepth 2 -iname "*${prefix}*" -print -quit 2>/dev/null | grep -q .; then
      project="presente"
      break
    fi
  done

  if (( running > 0 )); then
    verdict="en ejecución · no tocar"
  elif (( stopped > 0 )); then
    verdict="contenedor parado · no borrar sin decidir"
  elif [[ "$project" == "presente" ]]; then
    verdict="sin contenedores · proyecto vivo"
  else
    verdict="candidato a borrar"
  fi

  printf '%-40s %9s %7s %6s %-10s %s\n' "$ref" "$size" "$running" "$stopped" "$project" "$verdict"
done

printf '\nEste informe no borra nada. Un «candidato a borrar» se confirma a mano:\n'
printf '  docker image rm <imagen>\n\n'
printf 'Espacio del host ahora:\n'
df -h / | tail -1
docker system df 2>&1 | head -5 || true
