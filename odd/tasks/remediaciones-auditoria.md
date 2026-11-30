# Remediaciones de la auditoría: autoría, espejo y contratos (release de bugs)

Release sin funciones nuevas: sólo defectos de la auditoría del 2026-11-29. Las tres decisiones de producto se
tomaron antes de escribir código y quedan citadas tal cual en las specs.

## Specs

- S1. «Lanzamiento manual con `operator_name` ajeno: sólo Administrador puede nombrar a otro operario» — un
  trabajador que manda `operator_name` de otra persona recibe 403 y nada se guarda.
- S2. «Tickets con dueño»: `POST /api/integration/aero/bridge-tickets` resuelve los `launchIds`/`ent_lan` del
  payload y exige dueño o Administrador.
- S3. «Espejo auditado»: la escritura exitosa de `POST /api/integration/aero/movements` deja su línea de
  auditoría (usuario, fecha, asientos). La escritura sigue abierta a cuentas autenticadas con resultado
  correlacionado, según la decisión.
- S4. «Mentira del modal»: si el backend rechaza el guardado del espejo, el histórico muestra error, no pinta un
  snapshot fantasma y usa la fecha del intento, no la de la pantalla.
- S5. «Já na tablet en el servidor»: el ack deja de vivir en el dispositivo y pasa a un endpoint con dueño o
  Administrador, visible desde cualquier cliente.
- S6. «Guard en el drenaje»: la cola lleva el `user_id` del dueño; el drenaje automático y el botón de reintentar
  no despachan items ajenos.
- S7. «Carrera del espejo»: `loadMirror` descarta respuestas de una fecha que ya no está seleccionada.
- S8. «Fecha de asiento en Massas»: los movimientos del ERP con `entryDate` distinta de la consultada no entran al
  espejo.
- S9. «409 en el contrato»: `PUT`/`DELETE /api/massas-launch/{id}` declaran 409 y el cliente Kotlin se regenera.
- S10. «Cantidades enteras en Stock»: `boxes_added` es entero positivo en el esquema y responde 400 en el borde.
- S11. «Claves de auditoría»: `audit.entities.user`, `audit.entities.loading_batch`, `audit.actions.activate` y
  `audit.actions.deactivate` existen en los dos catálogos y la pantalla los puede filtrar.
- S12. «Fecha de Stock»: `add-entry` y `reset-product` rechazan días futuros y días pasados cerrados, como Massas.
- S13. «Caché de capturas»: las fotos tomadas con la cámara no se acumulan en `cacheDir` después de subirse.

## Tasks

- T1 · S1–S4 · ✓ Fase 1 cerrada. S1 y S2 en `11526bce`; S3 y S4 en `d5e9c6c6`. Backend **1012/1012** (11 casos nuevos), frontend **334 unit + 783 node**. Evidencia: 403 `MASSAS_FORBIDDEN` ante `operator_name` ajeno salvo Administrador; 403 `AERO_BRIDGE_FORBIDDEN` ante un ticket que cita un lanzamiento ajeno (leído de la observación `Trindade #id`); línea de auditoría por guardado del espejo; el histórico de Masas ya no dice «sincronizado» cuando el servidor rechazó.
- T2 · S5–S8 · Fase 2 cerrada. Hechos: **S7** (token del espejo) y **S8** (asientos de otro día) en `4845cf31`; **S6** (guard del drenaje, `ownerUserId` en `AeroQueueItem`) en `b4579aa1`, con dos casos nuevos y **182 pruebas** de `massas`+`aero` verdes. **S5** cerrado: migración 15 con `massa_tablet_acks`, `tablet_acked` en la lectura del día, `POST`/`DELETE /:id/tablet-ack` (dueño o Administrador, 409 en día cerrado) en `d6cf08e3` y `e65b4d28`; web en `95b92234` y Android en `ae54ad7f`. Los acks viejos de los dispositivos se pierden, por decisión del usuario.
- Nota S7: la carrera no tiene test automático fiable en este harness (la página no deja resolver promesas fuera de orden de forma determinista). El arreglo es el mismo patrón de token que `loadDay`, que sí está probado; queda verificado por lectura, no por test.
- T3 · S9–S13 · Fase 3 cerrada salvo S12-pasado. **S9** 409 en el contrato + regeneración (commit `a1545e24`), **S10** `boxes_added` entero positivo, **S11** claves de auditoría y filtros, **S14** (extra) el Administrador puede con una foto suelta lo que ya podía con el movimiento entero. **S12** cerrado el 2026-11-29 tras la decisión del usuario («ayer es solamente de lectura»): 409 `STOCK_HISTORY_FROZEN` para el pasado y 400 para el futuro (`2c92d319`). **S13** cerrado: la copia en caché se borra al terminar la subida (`63a842f8`).
- Contrato de la observación: `trindade-observation-contract.test.ts` (`46bd1ceb`) lee el formato que declaran los tests de web y Android y exige que el parser lo entienda; verificado en rojo cambiando el literal de Kotlin.
- T4 · Release: versión, CHANGELOG, tag, APK, deploy y verificación. **Desbloqueada**: S1–S23 cerrados; sólo falta la publicación.
- T5 · S16–S23 · Segunda pasada de auditoría Android (2026-11-29). **Cerrada**: S16–S23 remediados y verificados por suites (`ea17a6f6`, `664b3139`, `ac351d7e`, `96fa97d9`).
  - S16 · **Crítico** · `ReportEditViewModel.load()` no limpia `pendingPhotos` (`:217`): las fotos elegidas en el
    reporte A se suben al reporte B. Evidencia fotográfica de un turno en el informe de otro.
  - S17 · **Crítico** · `uploadPendingPhotos` ignora el resultado de `attachPhoto` y vacía la lista
    (`ReportGeneratorViewModel.kt:531-534`, `ReportEditViewModel.kt:389-390`): con la red caída las fotos se
    pierden y la pantalla anuncia éxito.
  - S18 · Alto · `PhotoSourceChooser.stagePickedPhoto` (`:34-56`) copia la foto en el hilo principal; cinco fotos
    de 12 MP pueden producir ANR.
  - S19 · Alto · Fotos temporales de `reports/` nunca se borran (`PhotoSourceChooser.kt:39-42`,
    `ReportDetailScreen.kt:285-288`); Salida ya lo hace en `finally`.
  - S20 · Medio · Fallo de compresión silencioso al elegir foto (`PhotoSourceChooser.kt:178-188`), sin mensaje.
  - S21 · Medio · `ReportDetailViewModel.load()` no limpia `exportText`: se puede copiar el texto del reporte
    anterior con los botones del nuevo (`:323-328`). Sospecha adyacente: `erpError` del reporte anterior.
  - S22 · Medio · `MainActivity` usa `remember` y no `rememberSaveable`: rotar el tablet vuelve al Dashboard
    (`:332-357`, `onCreate:313-316`).
  - S23 · Sospecha · `PhotoThumbnails.kt:82` decodifica la imagen completa sin `inSampleSize`; riesgo de OOM con
    originales grandes. Sin verificar qué tamaño sirve el servidor.
  - **Cierre**: S16/S17 `ea17a6f6`; S18/S19/S20 `664b3139`; S21/S22 `ac351d7e`; S23 `96fa97d9`. S23 dejó de ser
    sospecha: `reports.routes.ts:483` sirve el archivo original (`readFile`) con techo de 5 MB, así que el
    `inSampleSize` es obligatorio; `decodeSampled` lee dimensiones con `inJustDecodeBounds` y muestrea a 112 px.
- Áreas sin defectos demostrables en la segunda pasada: `loading/` (sin polling; los tokens de lectura están),
  `stock/` (la carrera existe pero no tiene llamador en el contador), `export/ShareManager` (no crea clientes por
  llamada) y `ui/` (sin `BackHandler` colgado ni permisos mal pedidos).

## Log

- L1 — Auditoría del 2026-11-29: 12 hallazgos verificados más 3 reportados sin verificación propia. El frente
  Android quedó incompleto porque el explorador murió por `rate_limit`; se cubrió a mano la zona de riesgo.
- L2 — «estoy de acuerdo con las 3 decisiones»: (a) sólo Administrador nombra a otro operario; (a) ack en el
  servidor; (b) escritura del espejo abierta a cuentas autenticadas **pero auditada**.
- L3 — «esta será la release de remediaciones de problemas y bug, no se incorporará funciones nuevas».
