# Auditoría móvil en Trindade

El proyecto incluye las tres skills MIT de [Mobile App Checks](https://github.com/pinak3748/mobile-app-checks/tree/e5092c201cd497cb51fbae11d30b7b08e5f61880), revisión fija `e5092c201cd497cb51fbae11d30b7b08e5f61880`. La copia canónica está en `.agents/skills/`, con archivos reales y sin enlaces simbólicos. En Codex, recarga el proyecto si es necesario. Si otro cliente no descubre esa ruta, abre sus archivos `SKILL.md` directamente. No se instala nada en las máquinas de los usuarios.

| Skill | Qué revisar antes de distribuir |
| --- | --- |
| `settings-check` | Permisos de Android, versión, firma y rutas desde el perfil; probar las confirmaciones del instalador. |
| `security-check` | Secretos, permisos del backend, HTTPS, dependencias y validación de la descarga. |
| `accessibility-check` | Contraste, tamaños de toque, nombres accesibles y lectura con TalkBack en portugués y español. |

Aplicar estas listas en modo **solo lectura** en el código. No ejecutar scripts externos ni transmitir hallazgos sin autorización. Si se usa el escáner local incluido, ejecutarlo sobre una copia de archivos versionados, sin archivos de entorno, claves, bases de datos ni datos reales. Revisar coincidencias sin copiar valores sensibles. Las reglas de App Store, Google Play, compras y seguimiento no aplican al APK empresarial fuera de las tiendas. Las skills no sustituyen el CI ni la prueba del actualizador.
