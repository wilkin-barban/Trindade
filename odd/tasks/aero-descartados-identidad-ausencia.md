# Descartados del espejo con identidad y ausencia por coincidencia (revisión 25)

Trabajar en `main`; no modificar datos reales ni contactar el ERP de planta. Sin merge ni
despliegue sin aprobación expresa: este frente se entrega en PR.

## Specs

- S1. «Cuando el parser del espejo ERP descarte un asiento, registrar su identidad disponible
  (ENT_LAN y todo campo legible: producto, cantidad, operador, lado, fecha) y el motivo exacto
  del rechazo, en vez de solo el conteo.»
- S2. «Un asiento descartado solo bloquea la declaración `verified_absent` de las unidades con
  las que podría coincidir (mismo lado y, cuando los campos sean legibles, mismo
  producto/cantidad/operador). Si del descartado no se puede leer producto o cantidad, sigue
  bloqueando todo su lado, como hoy. Ante la duda, bloquea.»
- S3. «Migración aditiva correctamente numerada tras la revisión 24 vigente (la siguiente
  libre; no reutilizar la “24” del PR #18).»
- S4. «No tocar el PR #18 ni incluir sus otras piezas (expiración de armed, desbloqueo
  administrativo): alcance enfocado solo en descartados + regla de ausencia. La pieza de
  identidad de descartados del #18 queda supersecada por esta.»

## Tasks

- T1 · S1 · `parseSeatDetailed` en `aero.movements.service.ts`: lee todos los campos antes de
  validar (sin cambiar qué se acepta) y produce, por descarte, motivo e identidad. La ingesta
  (`saveAeroMovementSnapshot`) persiste las filas en `aero_movement_skipped_seats` en la misma
  transacción del espejo y las pasa al resolvedor.
- T2 · S3 · `skipped-seats-migration.ts`: revisión 25, tabla e índice, sello; `schema.sql`,
  `schema-version.ts` (inventarios por revisión) y `migrations.ts` actualizados.
- T3 · S2 · `skippedSeatCouldMatchUnit` en `aero.dispatch-units.service.ts`: imagen especular de
  `unitMatchesSeat`. Campo legible que difiere ⇒ no es el asiento; campo ilegible ⇒ no excluye
  y bloquea. Aplicado en la resolución en vivo y en la de snapshots guardados; en esta última,
  un snapshot sin filas de identidad y con `skipped_count > 0` (anterior a la 25) bloquea como
  bloqueaba antes.
- T4 · S2,S3 · Tests: escenario del 21/12/2026 reconstruido (descartado de otro
  producto/operador no bloquea a dos unidades inciertas), descartado coincidente bloquea,
  descartado ilegible bloquea todo el lado, vía de snapshots guardados con identidad y legado
  sin identidad, identidad/motivos del parser y migración 24→25. Suite backend completa verde.

## Casos límite de la regla (S2)

- Descartado con lado desconocido (sobre único sin `ENTSAI` legible): puede ser de cualquier
  lado; bloquea según el resto de campos en ambos.
- Descartado con fecha legible distinta de la del día leído: no puede ser el asiento de una
  unidad de ese día (la conciliación exige la misma fecha); no bloquea.
- Descartado cuyo `ENTSAI` legible es el lado contrario al del sobre: su propio tipo lo
  descarta como asiento de la unidad; no bloquea.
- Conteo de descartados mayor que las identidades registradas (base a medio migrar o
  escritura parcial): los que faltan cuentan como desconocidos y bloquean todo.
- Sin `skippedSeats` (llamadas anteriores a la 25): rige la regla vieja por conteo por lado.

## Log

- L1. Origen: verificación del 21/12/2026 — las unidades 93/94 (lanzamientos #615/#616)
  quedaron `uncertain` porque toda lectura de entradas desde las 12:07 descartaba exactamente
  un asiento y la regla exigía cero descartados en el lado. El espejo no contenía los asientos
  y el host ya había vuelto; el bloqueo era la regla, no el ERP.
- L2. La identidad sí es recuperable: `parseSeat` ya leía ENT_LAN, PRO_COD, PRO_DES, PRO_QTD,
  ENT_DTA, ENT_USU y ENTSAI antes de validar; solo faltaba conservarlos al descartar.
- L3. Entregado en PR sin merge ni despliegue. Con el despliegue futuro, la próxima
  «Verificar no ERP» de las unidades 93/94 debería pasarlas a `verified_absent` si el
  descartado de ese día no coincide con ellas; se verificará entonces, sin tocar estados a mano.
