#!/usr/bin/env bash
# Poda del disco del servidor: imágenes viejas, colgantes y caché de build.
#
# Las imágenes de este proyecto se construyen con `latest` y cada build deja la anterior **sin tag**. Conservar una
# ventana de rollback exige etiquetar cada build, y eso lo hace `deploy.sh` antes de llamar acá: este script se limita
# a decidir qué se puede borrar.
#
# Reglas:
#   * `latest` de cada servicio nunca se toca: es lo que corre.
#   * Por servicio se conservan las N imágenes más nuevas (por fecha de creación), N=3 por defecto. Es la ventana de
#     rollback: volver atrás es `docker tag` de una de ellas sobre `latest` y `up -d`.
#   * Las imágenes **sin tag** se borran: son restos de builds anteriores a este mecanismo.
#   * La caché de build se poda por antigüedad (7 días por defecto): se reconstruye sola y no es un artefacto de
#     rollback.
#
# Uso:
#   scripts/prune-disk.sh                 # informe, no borra nada
#   scripts/prune-disk.sh --apply         # borra, con las reglas de arriba
#   scripts/prune-disk.sh --apply --keep 5
set -euo pipefail

REPOS=(trindade-api trindade-web)
KEEP=3
APPLY=0
CACHE_AGE=168h

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --keep) KEEP="${2:?--keep necesita un número}"; shift 2 ;;
    --cache-age) CACHE_AGE="${2:?--cache-age necesita un valor, por ejemplo 168h}"; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) printf 'Argumento desconocido: %s\n' "$1" >&2; exit 2 ;;
  esac
done

if ! [[ "$KEEP" =~ ^[1-9][0-9]*$ ]]; then
  printf -- '--keep debe ser un entero positivo, no "%s".\n' "$KEEP" >&2
  exit 2
fi

run() {
  if (( APPLY )); then
    "$@"
  else
    printf '  (no se ejecuta) %s\n' "$*"
  fi
}

report_space() {
  # El daemon puede fallar al calcular el uso (por ejemplo, un directorio de otro proyecto desaparecido a mitad de
  # escritura). Un informe de espacio roto no puede tumbar una poda ni el despliegue que la llama.
  df -h / | tail -1 || true
  docker system df 2>&1 | head -5 || true
}

printf '== Antes ==\n'
report_space

printf '\n== Imágenes por servicio (se conservan las %s más nuevas de cada uno) ==\n' "$KEEP"
for repo in "${REPOS[@]}"; do
  # La fecha va primero para ordenar; el nombre queda al final por si tiene espacios.
  mapfile -t rows < <(docker images "$repo" --format '{{.ID}}\t{{.Tag}}\t{{.CreatedAt}}' | sort -k3 -r)
  kept=0
  for row in "${rows[@]}"; do
    id="$(cut -f1 <<<"$row")"
    tag="$(cut -f2 <<<"$row")"
    when="$(cut -f3 <<<"$row")"
    if [[ "$tag" == "latest" ]]; then
      printf '  conserva  %s:%s (%s)  [en uso]\n' "$repo" "$tag" "$when"
      continue
    fi
    if (( kept < KEEP )); then
      printf '  conserva  %s:%s (%s)  [rollback]\n' "$repo" "$tag" "$when"
      kept=$(( kept + 1 ))
      continue
    fi
    printf '  borra     %s:%s (%s)\n' "$repo" "$tag" "$when"
    run docker image rm --no-prune "$repo:$tag"
  done
done

printf '\n== Imágenes sin tag (restos de builds anteriores) ==\n'
# Una imagen sin tag no se puede atribuir a un proyecto **por su nombre**: no tiene. La atribución existe, pero es
# la etiqueta que Docker pone al construir con compose (`com.docker.compose.project`). Sin ese filtro, esta línea
# borraba los restos de todos los proyectos del servidor: pasó la primera vez que se corrió, y el log sólo guardó
# IDs, así que no se puede saber de quién eran.
#
# Las huérfanas sin esa etiqueta (un `docker build` a mano, por ejemplo) no se tocan: no se borra lo que no se puede
# atribuir.
PROJECT_LABEL="com.docker.compose.project"
for repo in "${REPOS[@]}"; do
  project="${repo#trindade-}"
  owned="$(docker images --filter 'dangling=true' --filter "label=$PROJECT_LABEL=$project" -q | wc -l)"
  printf '  %s: %s imágenes sin tag atribuibles al proyecto\n' "$repo" "$owned"
  if (( owned > 0 )); then
    run docker image prune --force --filter "label=$PROJECT_LABEL=$project"
  fi
done

unattributed="$(comm -23 <(docker images --filter 'dangling=true' -q | sort -u) <(for repo in "${REPOS[@]}"; do docker images --filter 'dangling=true' --filter "label=$PROJECT_LABEL=${repo#trindade-}" -q; done | sort -u) | wc -l)"
printf '  %s imágenes sin tag sin proyecto atribuible: se dejan intactas\n' "$unattributed"

printf '\n== Caché de build de más de %s ==\n' "$CACHE_AGE"
printf '  (el caché es compartido por todos los proyectos del host: Docker no lo atribuye)\n'
if ! run docker builder prune --force --filter "until=$CACHE_AGE"; then
  printf '  la caché no se pudo podar; se sigue sin abortar\n' >&2
fi

printf '\n== Después ==\n'
report_space

if (( APPLY )); then
  printf '\nPoda aplicada.\n'
else
  printf '\nInforme solamente: nada se borró. Volvé a correrlo con --apply.\n'
fi
