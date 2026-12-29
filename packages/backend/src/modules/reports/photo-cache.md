# Descargas confidenciales de fotos

Las tres rutas de descarga de fotos envían `Cache-Control: private, no-store` al tener éxito:
`/p/:token`, `/api/reports/photos/public/:token` y `/api/reports/photos/:photoId`.
La ruta autenticada sigue exigiendo un token de acceso válido. Este cambio no
implementa vencimiento de enlaces firmados, revocación, limpieza por retención ni controles de acceso nuevos.
No puede invalidar copias ya guardadas en caché o descargadas antes del despliegue.
