# Salida: verdad del estado ERP y reenvío recuperable

Incidente del 2026-12-10, módulo Salida/Bajas: una baja de 5 cajas de GORDURA VEGETAL quedó imposible de reenviar
tras un error de conexión, y la web la mostró conciliada con el ERP sin que ese envío hubiera viajado. Reparación por
cortes: primero la verdad del estado, después el reenvío y el diálogo del botón.

## Specs

S1 — «el operario que lanza cualquier producto y por problema de conexion con el host no logra completar la consulta,
debe poder de manera inmediata que se restablezca la conexion poder enviar los productos que ya estaran en la BD de
Trindade». El operario dueño del movimiento debe poder reenviarlo hoy, y sólo si el ERP no lo registró.

S2 — «toda la informacion de Conciliado, Enviado ao ERP o Só ERP debe ser la realidad en ambas aplicaciones». Web y
Android muestran el mismo estado para el mismo movimiento, derivado de la misma evidencia.

S3 — «"Enviado ao ERP" lo reservamos a lo confirmado por el ERP, más estricto». Ningún envío se publica como enviado
sin una respuesta del ERP que lo confirme.

S4 — «en el pasado no tenemos que reenviar nada». El reenvío sigue limitado al día de planta; el pasado es solo
lectura.

S5 — «el administrador podra enviarlos luego de un tiempo prudencial si es que siguen sin Conciliar con la ERP». El
administrador puede reenviar lo que siga sin conciliar, sin depender del almacenamiento local de un teléfono.

S6 — «intentamos con el boton de Sincronizar con ERP y no optuvimos ningun resultado, ni ventana de sincronizacion, ni
mensaje, ni nada». Toda pulsación de sincronizar termina en un mensaje visible.

S7 — «ya el stock en la empresa se corrigio». Este frente no escribe ni corrige datos del ERP ni movimientos pasados.

## Tasks

| ID | Spec | Qué | Ruta | Commit |
| --- | --- | --- | --- | --- |
| T1 | S2 | Un asiento del ERP concilia una sola baja del día: consumo compartido entre movimientos | backend | — hecho |
| T2 | S2 | La web deja de ofrecer reenvío sobre un movimiento ya conciliado (paridad con Android) | frontend | — hecho |
| T3 | S3 | «Enviado ao ERP» exige confirmación: un 2xx sin cuerpo o sin `success` no es éxito | android + backend | hecho (web y Android) |
| T4 | S2 | Asientos del ERP sin baja se publican como `Só ERP` en Salida (web y Android) | backend + contrato + ambas apps | revertido el 2026-12-11: el dueño no quiere la sección |
| T5 | S1, S5 | Reenvío del operario y del administrador sin depender del teléfono; reclamo único por movimiento | backend + ambas apps | hecho |
| T6 | S6 | Sincronizar siempre contesta: sin salidas mudas en Salida, Masas y Relatório | android | hecho |

## Log

L1 — «en Trindade hoy paso un problema en la aplicacion Android que es claramente un bug, el operario Jaime lanzo en
el modulo Salida / Bajas 5 gorduras y esta dio error por conexion, el problema fue que despues no se pudo lanzar hacia
ERP de ninguna manera desde su usuario y desde el mio en la aplicacion web aparecia como que estaba en ERP lo que no
era cierto ya que se verifico y no se lanzo nunca hacia ERP, luego se lanzo a mano desde el aplicativo de la empresa
para que no cerrara en falso la empresa, lo que quiero es que verifiques este comportamiento en la aplicacion android
en los modulos de lanzamiento de productos, aun estamos con problemas en relanzar los productos si nos dan error al
lanzarlo a la primera por falta de conexion, ademas intentamos con el boton de Sincronizar con ERP y no optuvimos
ningun resultado, ni ventana de sincronizacion, ni mensaje, ni nada que nos dijera que paso o que hizo, tambien
verifica el comportamiento de este boton en los modulos de historico que lo utilizan, vamos a tratar de identificar el
problema y a planificar una remediacion que cubra este problema, el operario que lanza cualquier producto y por
problema de conexion con el host no logra completar la consulta, debe poder de manera inmediata que se restablezca la
conexion poder enviar los productos que ya estaran en la BD de Trindade, el administrador podra enviarlos luego de un
tiempo prudencial si es que siguen sin Conciliar con la ERP, pero toda la informacion de Conciliado, Enviado ao ERP o
Só ERP debe ser la realidad en ambas aplicaciones, primero investiga y entregame los hallazgos para ver como podemos
remediar este bug»

L2 — «ya el stock en la empresa se corrigio, y en el pasado no tenemos que reenviar nada, y Enviado ao ERP" lo
reservamos a lo confirmado por el ERP, más estricto»

L3 — Diagnóstico con evidencia de producción (2026-12-10): `salida_movements` #55 `sent` y #56 `failed`, ambos
jaime/001673/5; el espejo tiene dos asientos S de JAIME (342755, 342888); replicando el reconciliador, ambos
movimientos se resuelven `reconciled` contra 342755. Causa: el consumo de asientos no se comparte entre movimientos
del día. `isPending` de Android corta en `reconciled` antes de mirar `erp_status`, así que `failed` no se ofrece.

L4 — T1 y T2 entregados. RED: `salida.service.test.ts` («never settles two identical baixas of the day with the same
ERP seat») daba `reconciled` donde debía dar `pending`; GREEN con `consumedSeats` compartido en `readMovementsOfDate`.
RED web: `salidaOffersResend` ofrecía reenvío sobre `reconciled`; GREEN alineando el orden de verdad con
`SalidaViewModel.isPending`. Suites: backend 1121/1121, node 794/794, vitest 364/364, `tsc` limpio. Comprobación sobre
copia de producción (`VACUUM INTO` + `listSalidaMovements`): #55→342755 y #56→342888, sin reescribir datos.

L5 — T3 en la web. `salidaPrimaryStatus` pasa a cinco estados: `reconciled` gana sobre todo, `sent` sin asiento se
publica como `unconfirmed` («Enviado, sin confirmación» / «Enviado, sem confirmação»), y `partial`/`pending` siguen
igual. `salida.erpSent` queda sin uso y se retira de los dos idiomas. Badge: ámbar para `unconfirmed`, verde solo
para `reconciled`. RED: 795 pasaban y 2 fallaban (`sent` ganaba indebidamente); GREEN: node 799/799, vitest 364/364,
`tsc` limpio, Playwright de Salida 2/2 (27,7 s).

L6 — T3 y T6 en Android. `AeroErpClient` deja de aceptar un 2xx sin sobre `success` (entradas y salidas pasan el
cuerpo a `readAeroWriteResult`). La tarjeta de Salida deriva su estado de `salidaCardState(erp, reconciliation)` con
el mismo orden que la web, y `salida_status_sent` queda reemplazado por `salida_status_unconfirmed`. T6: las cuatro
pulsaciones de sincronizar dejan mensaje (Salida con el espejo al día o sincronización en curso, Masas con
`noticeMessage`, Reportes con `erpError`/`message`). Base medida antes del GREEN: 1747 tests, 1 fallo (el RED nuevo),
1 skip.

L7 — Suite Android completa en verde: 216 clases, 1752 tests, 0 fallos, 1 skip (`BUILD SUCCESSFUL in 9m 14s`). Los
tests nuevos corrieron: `an erp seat reconciles the baixa whatever the transmission says`,
`a transmission without a seat is not published as sent`, `partial and pending keep their own sentence`,
`empty successful writes are not accepted and success envelopes are accepted`, y los dos de carga del reporte.
Sin commit: el árbol queda para revisión.

L8 — T4: `GET /api/salida/erp-only?date=` devuelve los asientos `S` del día que ninguna baja consumió, con el
mismo consumo compartido que la conciliación. Web y Android dibujan la sección de solo lectura «Só ERP»; vacía no
dibuja nada, y un asiento de otro día nunca se pinta. Backend 1123/1123; web 800/800, 367/367, `tsc` limpio y
390 px 4/4 (una corrida de Playwright falló por `ERR_NETWORK_CHANGED`, repetida aislada dio 4/4); Android 1755
pruebas, 0 fallos.

L9 — T5: `salida_movement_dispatches` en la revisión 17 (16 → 17 verificado sobre copia de producción: 38
movimientos, 48 ítems y 6483 asientos intactos). Rutas `dispatch-claim` / `dispatch-release` (dueño o
Administrador, solo el día de planta, 409 `SALIDA_DISPATCH_IN_FLIGHT`). Android reclama antes de escribir, suelta
el reclamo cuando el viaje no escribió nada y falla abierto si el endpoint no contesta. El puente del
administrador reclama también los `movementIds` y suelta todo lo tomado si rechaza el lote. Backend 1133/1133.

L10 — Verificación independiente (item de riesgo 1) sobre la migración y el reclamo. Hallazgos y su remedio:
(a) la tabla migrada no declaraba la clave foránea a `users` que sí declara `schema.sql` — se igualó el DDL;
(b) la soltura borraba por id de movimiento, así que otro titular podía liberar un viaje ajeno — ahora borra solo
su propio reclamo (`movement_id` + `user_id`), con prueba de que un administrador no puede;
(c) en Android un fallo al guardar el outbox dejaba el reclamo puesto hasta el TTL, y el camino de payload vacío
soltaba un reclamo que no tenía — el guardado entró al `try` y el reclamo se toma antes y se suelta después;
(d) una excepción al emitir el ticket del puente dejaba filas reclamadas — ahora se sueltan y se relanza;
(e) faltaba la migración 16→17 con datos: agregada, con las dos claves foráneas y las filas del día intactas.
Backend 1135/1135.
