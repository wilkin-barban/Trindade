# Conciliado en el ERP sin desbloqueo posible (regla de Wilkin, 21/12/2026)

Trabajar en `main`; no modificar datos reales ni contactar el ERP de planta. Sin merge ni
despliegue sin aprobación expresa: este frente se entrega en PR.

Origen: captura de la web del 21/12/2026 — lanzamientos en estado «Conciliado» mostraban
«Bloqueado pelo ERP» con las acciones «Editar com desbloqueio» y «Excluir com desbloqueio»
(el override que trajo el PR #18). Wilkin fijó la regla: conciliado en el ERP no se
desbloquea, no se edita y no se elimina, de ningún producto y sin excepción.

## Specs

- S1. «Editar o eliminar un lanzamiento de Masas o un movimiento de Salida que tenga alguna
  unidad de despacho con asiento presente en el ERP (estados `reconciled` y `confirmed`)
  queda rechazado SIEMPRE, también por la vía del desbloqueo administrativo, con error claro
  y accionable.»
- S2. «La conciliación por espejo manda igual que la unidad: `reconciled` (Masas y Salida) y
  `reconciled-partial` (Salida: algún item ya tiene asiento) son causas absolutas.»
- S3. «El override auditado sigue existiendo para los casos bloqueados sin asiento probado:
  `claim-active` (viaje en curso) y `erp-uncertain` (resultado incierto sin verificar), y no
  cambia para las demás causas previas.»
- S4. «Web y Android reflejan la regla antes de intentar: en las filas/movimientos
  asentados no se ofrece desbloqueo alguno, y un 409 absoluto no abre el diálogo de
  desbloqueio.»

## Tasks

- T1 · S1,S2 · `erp-lock.service.ts`: causa nueva `erp-confirmed`; conjunto
  `ABSOLUTE_ERP_LOCK_REASONS` (`erp-confirmed`, `reconciled`, `reconciled-partial`);
  `ErpLockedError.absolute`; `assertErpUnlocked` rechaza lo absoluto también con override.
- T2 · S1 · Estados por unidad sin colapsar: `massasDispatchStatusesByLaunch` (el DTO sigue
  usando el estado único de siempre) e items `confirmedItemIds`/`reconciledItemIds` en
  `salidaDispatchItemsByMovement`. `massaLaunchLockReasons` y `salidaMovementLockReasons`
  emiten las causas precisas.
- T3 · S1 · Rutas Masas PUT/DELETE y Salida DELETE: con `error.absolute`, mensaje «já está
  conciliado no ERP… nem com desbloqueio de administrador» y `details.absolute: true`.
  Descripciones del OpenAPI actualizadas y artefacto regenerado.
- T4 · S4 · Web: `massasLockIsAbsolute`/`salidaLockIsAbsolute`/`isAbsoluteErpLockedError` en
  `lib/erp-lock.ts`; MasasUnifiedTable y MassasHistoryPage sin desbloqueo para
  conciliado/confirmado; SalidaMovementCard y SalidaHistoryPage sin «Desbloqueio
  administrativo» para movimientos asentados.
- T5 · S4 · Android: `MassasLaunchRowActions` sin botón de desbloqueo en filas RECONCILED ni
  con unidad confirmada/conciliada (solo incierto lo conserva); `MassasLaunchViewModel` no
  abre el diálogo de override para lanzamientos asentados, ni por la acción explícita ni
  tras un rechazo del servidor.
- T6 · S1–S4 · Tests: backend (override rechazado con unidad reconciled y confirmed, espejo
  total y parcial absolutos, override vivo en claim e incierto), frontend (helpers y tabla
  sin botones de desbloqueo para el admin) y Android (el ViewModel no abre el override para
  asentados y sí para inciertos).

## Casos límite y decisiones

- Unidad `confirmed` sin `resolved_ent_lan`: el ERP contestó éxito al grabar el asiento; el
  espejo todavía no lo muestra, pero el asiento existe. Absoluta.
- Lanzamiento con una unidad conciliada y otra incierta: la lectura por estados sin
  colapsar detecta la asentada; el bloqueo es absoluto aunque otra unidad siga incierta.
- Casos que NO cambian (quedan con override, señalados en el PR para decisión de Wilkin):
  el lanzamiento importado de Masas (`erp-sent` por `ent_lan` propio, sin unidad de
  despacho) y los veredictos de Salida `erp-sent`/`erp-partial` cuando ninguna unidad ni el
  espejo prueban el asiento. En la práctica, un envío exitoso deja unidades `confirmed`,
  que sí quedan blindadas por S1.
- Las fotos visuales de Salida no se tocan: no forman parte del ERP (Fase 4) y su
  anexado/retirado tras conciliar sigue permitido.
- Sin migración: la regla vive en el servicio de bloqueo y en los clientes.
