# Vida del enlace público de una foto

El token público de una foto se emite con la subida, así que vive 24 horas desde ese
momento y después deja de resolver; `getPhotoByPublicToken` no devuelve nada, que es lo que usan las dos
rutas públicas, de modo que la misma regla cubre `/p/:token` y `/api/reports/photos/public/:token`.
Un `created_at` ilegible se trata como no vivo, nunca como vivo.

Es el único mecanismo de enlace: el token es opaco, aleatorio y está guardado, así que el servidor puede
revocarlo y ninguna clave de firma necesita rotación. El límite es el menor entre esta ventana y la
retención de archivos de 30 días: la retención borra la fila, así que un enlace nunca puede vivir más que su archivo.

Consecuencias que conviene decir sin rodeos: volver a copiar un enlace compartido más tarde no lo extiende, y un
enlace compartido el día anterior ya está muerto salvo que la foto se haya subido ese día. Las fotos
siguen al alcance de las personas con sesión por la ruta autenticada durante toda la ventana de retención. Ninguna columna guarda una marca por
emisión, así que «emitir un enlace nuevo de 24 horas» no está
implementado; añadirlo necesitaría su propia emisión guardada.
