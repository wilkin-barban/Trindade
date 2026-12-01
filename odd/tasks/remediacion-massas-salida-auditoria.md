# Remediar la auditoría de Massas y Salida (backend, web y Android)

Base `a00d8749`. Sólo correcciones: no hay release nueva ni cambio de `versionName`. El APK se arma al final de la tanda.

## Specs

- **S1.** «prepara el artefacto con la Prioridad que recomiendas, vamos a remediar todo»
- **S2.** Prioridad acordada en la auditoría: (1) crash al abrir Salida sin backend; (2) propiedad y drenaje ajeno; (3) borrar un movimiento que el ERP ya registró; (4) cola pisada y watchdog; (5) las regresiones de la remediación anterior.
- **S3.** Regla que no se toca: «solamente el trabajador que lanza puede reconciliar o relanzar con el ERP luego de que tenga conexión o después de un error, y el admin puede relanzar el de cualquiera».
- **S4.** Las fotos y el compartir por WhatsApp son de todos, sólo de hoy; el envío al ERP conserva la regla de propiedad (S3).
- **S5.** Nada de mensajes que no se dibujan: todo rechazo o fallo se muestra con una frase accionable.

## Tasks

- T1 · S2(1) · Android: abrir Salida sin backend no cierra la app; el catálogo se pide dentro de la misma guarda que el día y el historial. Commit.
- T2 · S2(2) · Android: la cola no despacha ítems sin dueño desde otra cuenta (`mayDrain` deja de tratar `ownerUserId == null` como «de todos»). Commit.
- T3 · S2(2) · Android: el lote y el drenaje también reclaman el despacho, y un fallo del envío libera el reclamo. Commit.
- T4 · S2(3) · Backend: `POST /salida/:id/erp-result` no reescribe un documento ya confirmado, y `DELETE` no borra lo que el ERP ya registró. Commit.
- T5 · S2(2) · Backend: propiedad derivada de la base, no del texto de la observación; el ticket de Salida nombra su movimiento. Commit.
- T6 · S2(5) · Backend: el reclamo se libera y se purga; un lote rechazado no deja reclamos tomados; `/dispatch-claims` no contesta éxito vacío. Commit.
- T7 · S2(4) · Web: enviar una fila fusiona la cola en vez de pisarla; aviso cuando la cola guardada caduca. Commit.
- T8 · S2(4) · Web: watchdog del viaje de Salida; un viaje perdido vuelve a ofrecer «Reenviar» con mensaje. Commit.
- T9 · S2(4) · Web: el Administrador no queda filtrado de las bajas ajenas. Commit.
- T10 · S5 · Web: los avisos que quedaban tapados por un modal o por un `return` mudo se dibujan (Masas y Salida). Commit.
- T11 · S2(5) · Web: el botón de la fila vuelve a habilitarse y dice qué pasó (arreglo de `sendingLaunchIds`). Commit.
- T12 · S5 · Android: `notice` y `erpError` no se pisan; el fallo de conexión se narra como lo que es. Commit.
- T13 · Cierre: suites completas (backend, frontend unit+node, Android) y documentación en `CHANGELOG.md`. Commit.
- T14 · S6 (filtro por trabajador) · Web y Android: los chips y el subtotal del operario suben a la sección de
  «Produção do dia», que es la que gobiernan. Commit `df2a6839`.
- T15 · S6 (tope de fotos) · Backend: conteo y alta de foto comparten transacción; la negativa del almacenamiento
  también es `409 PHOTO_LIMIT` y el archivo se borra. Commit `df2a6839`.

## Log

- L1 (usuario): «prepara el artefacto con la Prioridad que recomiendas, vamos a remediar todo»
- L2 (auditoría previa): tres informes de sólo lectura sobre Massas y Salida. Hallazgos propios del pase anterior: `sendingLaunchIds` nunca se limpia (`MassasHistoryPage.tsx:478-479`), el reclamo cubre un solo camino en Android (`MassasLaunchViewModel.kt:821`), `releaseDispatchClaim`/`purgeExpiredDispatchClaims` sin llamador y `/dispatch-claims` contestando `201 {"claimed":[]}`.
- L6 (usuario): «en el módulo Histórico de Masas, el filtrado de trabajadores colocá-lo en la opción Produção do
  dia ahora esta en Lançamentos Individuais … remedia esto en ambas aplicaciones … remedia también el pendiente de
  cupo de 3 fotos».
- L7 (evidencia): chips fuera de «Produção do dia» en `MassasCollectiveTable.tsx` (web) y dentro del PASO 4 en
  `MassasLaunchScreen.kt` (Android); el tope de fotos era `count` + `INSERT` con `await writeFile` entre medio en
  `salida.routes.ts`.

