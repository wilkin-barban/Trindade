# Salida y Relatório: fotos por todos, envío al ERP por roles y reemplazo del APK

Base `f1651b18` (tag `v0.8.13` = `10789147`, build 8018). Reemplazo interno del binario: mismo `versionName`, build mayor.

## Specs

- **S1.** «el rol trabajador debe poder mandar sus salidas con las fotos que ellos mismos tomen»
- **S2.** «la salvedad de los roles en los módulos Relatório Lanzamiento de masas, Horario, Salida / Bajas y sus históricos es que los administradores pueden mandar jacu el ERP lo de todos y los trabajadores solamente lo que ellos lanzen, pero las fotos y compartir por WhatsApp con las fotos es posible por todos, las fotos solamente de hoy por supuesto»
- **S3.** «en el módulo Relatório que también se usa la cámara para las fotos y se compartem en WhatsApp esto esta remediado» / «también el rol trabajador debe poder tirar fotos en el módulo Relatório»
- **S4.** «al Sincronizar en el módulo de Histórico de salida, no se envia para ERP unas Gorduras que estavan pendientes»
- **S5.** «no crees un nuevo release, sustitulle el apk resultante por el nuevo corregido, pero ten en cuenta que los celulares tienen que ver la actualizacion y actualizar»

## Tasks

- T1 · **cerrada** (`23088134`) · S2 · Fotos de Salida: cualquier cuenta con sesión adjunta y borra fotos de un movimiento **de hoy**; el servidor deja de exigir propiedad para fotos y conserva el límite de hoy. Commit.
- T2 · **cerrada** (`dad4963b`) · S2 · Android: la acción de foto en el Histórico de Salida deja de exigir propiedad; el único límite es hoy y el cupo de 3. Commit.
- T3 · **cerrada** (`dad4963b`) · S2 · Web: mismo criterio en `SalidaHistoryPage`/`SalidaMovementCard`. Commit.
- T4 · **cerrada** (`dad4963b`, `ad292a02`) · S4 · «Sincronizar» del Histórico de Salida lee el espejo **y** reenvía los pendientes que la cuenta puede enviar (trabajador: los propios; Administrador: todos), informando cuántos salieron. Commit.
- T5 · **cerrada** (`ae91aa0a`) · S1/S3 · Identidad de sesión Android: el `username` sobrevive al refresco del token, para que «propio» y «Reenviar» funcionen. Commit.
- T6 · **cerrada** (`ae91aa0a`) · S3 · Relatório: verificar cámara y compartir con fotos para el rol Trabajador; remediar lo que falte. Commit.
- T7 · **pendiente** · S5 · Reemplazo del APK: `versionCode`/`buildNumber` 8019 con `versionName` 0.8.13, APK firmado por CI, reemplazo en repo y backend, deploy y verificación de `/api/app/latest-release`.

## Log

- L1 (usuario): «Las pruebas las realize desde el usuario de Jaime que es trabajador, el rol trabajador debe poder mandar sus salidas con las fotos que ellos mismos tomen, de paso verifica si en el módulo Relatório que también se usa la cámara para las fotos y se compartem en WhatsApp esto esta remediado, también el rol trabajador debe poder tirar fotos en el módulo Relatório, la salvedad de los roles en los módulos Relatório Lanzamiento de masas, Horario, Salida / Bajas y sus históricos es que los administradores pueden mandar jacu el ERP lo de todos y los trabajadores solamente lo que ellos lanzen, pero las fotos y compartir por WhatsApp con las fotos es posible por todos, las fotos solamente de hoy por supuesto, después de la investigacion comienza con las remediaciones de la aplicación Android, no crees un nuevo release, sustitulle el apk resultante por el nuevo corregido, pero ten en cuenta que los celulares tienen que ver la actualizacion y actualizar»
- L2 (investigación): el botón «Sincronizar ERP» del Histórico de Salida sólo lee el espejo (`SalidaViewModel.kt:358-397`); ningún camino automático reenvía en Salida. Las fotos de Salida exigen propiedad en ambos clientes (`SalidaHistoryScreen.kt:411`, `SalidaHistoryPage.tsx:906`) mientras el servidor ya admite Administrador (`salida.routes.ts:280-284`). `viewerUsername` puede llegar vacío porque el usuario de sesión sólo se guarda en el login (`AuthRepository.kt:157`, `:378`; `MainActivity.kt:726`).
- L3 (usuario): «Como no vas a crear una nueva release, solamente documenta las remediaciones». Se cierran T1–T4 con
  sus suites en verde (backend 1023/1023, frontend 336+783, Android `salida` 124) y se documentan en `CHANGELOG.md`
  y `docs/paridad-android-web.md`. T5, T6 y T7 quedan pendientes: sin el build 8019 los teléfonos siguen con el APK
  anterior y no ven ninguna de estas correcciones.
- L4 (usuario): «Vamos con T5 y T6». Cerradas en `ae91aa0a`: identidad de sesión hidratada desde
  `GET /api/auth/me` y fotos de Relatório regidas por el día del reporte (cualquier cuenta, hoy; otro día 409).
  Suites: backend 1023/1023, Android `reports` 231, frontend unit 336. Queda T7: el APK 8019.
- L5 (usuario): «Remedia los dos problemas en las dos aplicaciones, no crees nueva release, deja el build de la apk
  para el final» y, en el mismo pase, la foto del Relatório que llegaba partida. Cerrado en `4b066c27` y
  `078e2484`: reclamo de despacho (migración 16) para el puente y para Android, filtro por trabajador aplicado a
  las dos tablas, y caption del relatório sin la lista de enlaces. Suites: backend 1028, Android massas+reports 397,
  frontend 336+783. Queda el APK de reemplazo para el final de la tanda.
