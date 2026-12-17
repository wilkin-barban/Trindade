# Entropía de los tokens de foto nuevos

Las fotos nuevas usan 16 bytes aleatorios criptográficos, codificados como 32 caracteres hexadecimales.
Los tokens y las fotos existentes no se reescriben ni se revocan con este cambio.
Siguen siendo credenciales opacas de portador, no enlaces firmados: la vida de
24 horas del enlace público y el límite de retención del archivo están en
[`reports.public-token-ttl.md`](reports.public-token-ttl.md).
Las URL, los metadatos, las comprobaciones de autoría y el límite de cinco fotos no cambian.
