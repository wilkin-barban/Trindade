# Retención de imágenes Docker en Trindade

Esta fase no elimina nada. El informe solo inspecciona las imágenes
trindade-api y trindade-web, y valida el par de contenedores sanos del
proyecto trindade con la misma configuración Compose.

    scripts/prune-disk.sh
    python3 -B scripts/report-retention-pairs.py --keep 3

El informe distingue el par real en uso de hasta tres pares históricos
distintos. Una etiqueta duplicada no equivale a otra versión; una etiqueta
que existe solo para API o solo para web no cuenta como par. Las etiquetas
especiales, incluidas las pre-0814, se preservan. El informe detecta cambios
observables entre dos lecturas y se abstiene de publicar un inventario si la
salud, la atribución o la configuración no se pueden verificar.

scripts/deploy.sh toma un bloqueo por usuario antes de construir. Si no hay
una etiqueta compartida para el par actual, lo registra por sus IDs antes
del build. El despliegue espera salud y etiqueta los IDs de ambas imágenes
realmente en ejecución, también si se actualiza un único servicio. Un primer
despliegue debe iniciar API y web. Una instalación ya incompleta se revisa
manualmente. Si el despliegue o la verificación falla, no se registra el
resultado como par sano ni se borra nada. Para simular sin invocar Docker:

    TRINDADE_DRY_RUN=1 scripts/deploy.sh

El bloqueo no coordina comandos Docker hechos fuera de ese script. La
retención automática requiere primero ensayar la recuperación exacta sin
reconstruir y validar los informes de despliegues reales. El borrado manual
anterior (--apply) queda deshabilitado en esta fase.

La caché de compilación es compartida por el VPS y se gestiona por separado.
No se limpia desde el script de despliegue. Tampoco se tocan volúmenes,
imágenes base, imágenes sin tag ni recursos de otros proyectos. La
publicación, el almacenamiento y la reversión del APK de Android son
independientes y no se modifican.
