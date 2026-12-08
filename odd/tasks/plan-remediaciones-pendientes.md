# Plan de remediaciones pendientes

Estado al `e15b5df0`, con api+web desplegadas y el build 8023 publicado en el canal. Lo que sigue se divide en tres: lo que se puede atacar con este entorno, lo que necesita un
dispositivo o la planta, y lo que necesita una decisión tuya.

## A · Lo que remediamos ahora

### A1 · El resultado del ERP no puede llegar fuera del día (riesgo alto)

**Qué.** `POST /api/salida/:id/erp-result` acepta hoy el resultado de un envío sin mirar la fecha del movimiento. Un
cliente que reintenta tarde, o un viaje que vuelve días después, escribe el desenlace en un movimiento de otro día.

**Cómo.** Aplicar la misma regla que ya protege las fotos de Salida: sólo se acepta el resultado de un movimiento del
**día de planta** en São Paulo; fuera de eso `409 SALIDA_OUTSIDE_TODAY` con frase accionable, y el movimiento queda
como estaba. La regla no se inventa: se reusa el cálculo de fecha que ya existe en el módulo.

**Dónde.** `packages/backend/src/modules/salida/salida.routes.ts`, `salida.service.ts`, tests del módulo.

**Chequeos.** El mismo día, acepta; ayer y mañana, `409` y estado intacto; un Administrador no salta la regla.

**Riesgo.** Item 1 (efecto irreversible sobre datos del día). Va con verificador independiente.

### A2 · Diagnóstico del envío que no reclama (cierra el hallazgo sin explicación)

**Qué.** Hubo un toque que terminó en «Sem resposta do ERP» **sin crear reclamo**. No se pudo reproducir, y sin
evidencia no se arregla: se instrumenta.

**Cómo.** Cuando el despacho se aborta por `NO_ANSWER` sin reclamo concedido, registrar en la auditoría el motivo
concreto (tiempo agotado, respuesta sin `claimed`, código HTTP) y el `attemptId`, para que la próxima vez el log diga
qué pasó. No cambia el comportamiento: cambia lo que se puede leer después.

**Dónde.** `packages/backend/src/modules/integration/aero.routes.ts` (o el servicio de despacho), Android
`AeroDispatcher` si el fallo es del lado del teléfono.

**Chequeos.** Un rechazo sin reclamo deja una línea con causa y `attemptId`; el resto de los caminos no cambia.

### A3 · Higiene de tests y limpieza de restos

- `LoadingSchedulePage.test.tsx`: el `ReferenceError` tras el teardown; se corrige el desmontaje, no se silencia.
- Restos `.part` con el nombre viejo en el volumen: la retención aprende a borrar temporales de más de un día, que
  ningún proceso puede estar usando.

**Riesgo.** Item 6 en el primer caso (ningún test lo cubre hoy) y ninguno en el segundo.

### A4 · Poda de la caché de fotos en Android

**Qué.** `cacheDir/captures` crece sin límite en el teléfono.

**Cómo.** Podar al abrir Salida lo que tenga más de N días, conservando siempre las fotos de movimientos del día en
curso. Es la misma regla que aplicamos en el servidor: se borra lo viejo y nunca lo que se está mostrando.

**Dónde.** `packages/android/app/src/main/java/com/trindade/app/salida/` + test.

### A5 · Registro de los builds de canal

**Qué.** El 8022 se está sirviendo y no figura en `docs/release-android-historial.md`: el historial sólo conoce
releases con tag.

**Cómo.** Una sección «builds de canal» con `versionCode`, fecha, SHA-256 y si se anunció. Se llena desde el propio
`build.json` del canal, no a mano.

**Riesgo.** Ninguno: es documentación verificable.

### A6 · Build 8023 con las frases que faltan

**Qué.** El 8022 no trae las traducciones de `APK_CHANNEL_*`, `APK_TARGET_BUSY` ni `APK_PREPARE_BUSY`.

**Cómo.** Correr el workflow con `version_code=8023`, preparar desde la web y verificar el hash descargado. Es una
entrega, no un arreglo: no la ejecuto sin que lo pidas.

### A7 · Un envío que falla antes de escribir deja la fila bloqueada diez minutos (riesgo alto)

**Qué pasó.** El 2026-12-04, lanzamiento 335 (producto `005000`, 1 caja, wilkin):

| UTC | São Paulo | Qué |
|---|---|---|
| 12:29:56 | 09:29:56 | se emite el ticket **y se toma el reclamo** |
| 12:30:11 | 09:30:11 | el envío falla con `AERO_WIFI_REQUIRED`: el aparato no estaba en la red de la planta |
| 12:39:56 | 09:39:56 | vence el reclamo; recién ahí se puede reenviar |

`ent_lan` siguió nulo todo el tiempo: nunca llegó al ERP. Y aun así, durante diez minutos, reintentar devolvía `409`
con «está viajando por otro dispositivo» — un mensaje que culpa a un tercero cuando el que falló fue el mismo operario.

**La causa, en el código.** El reclamo se toma al emitir el ticket (`aero.vault.routes.ts:288`) y se suelta en un solo
caso: cuando el lote entero se rechaza (`:293`). Si el ticket se emite y después la escritura del cliente falla, nadie
lo suelta. La purga de vencidos corre sólo cuando alguien intenta reclamar (`aero.routes.ts:277`), así que los
reclamos vencidos se acumulan hasta el próximo intento.

**El diseño que hay detrás es correcto**: sin reclamo, el 2026-11-30 dos cuentas acuñaron dos tickets para el
lanzamiento 274 y el ERP registró dos asientos. Lo que falta es distinguir dos situaciones distintas.

**Remediación propuesta**

1. El resultado del viaje lleva una clase: `preflight` (sin red, sin puente, sin configuración) contra `ambiguous`
   (se envió y no llegó la respuesta). Sólo `preflight` libera el reclamo.
2. Dos vencimientos: 90 segundos para un reclamo sin escritura, 10 minutos para uno en vuelo.
3. El mensaje deja de mentir: «tu envío anterior no llegó al ERP, podés reintentar en 1 minuto» en vez de «otro
   dispositivo».
4. El botón se habilita cuando el reclamo es propio y el último desenlace fue de preflight.
5. Purga al leer, no sólo al reclamar.

**Riesgo.** Item 1: liberar de más es exactamente el camino al asiento duplicado. La clasificación `preflight` tiene
que ser conservadora —ante la duda, `ambiguous`— y el cambio va con verificador independiente.

**Hoy no urge**: el reclamo vence solo. Pero el mensaje va a volver a confundir a quien lo vea.

## B · Lo que este entorno no permite

| Qué | Por qué no | Qué haría falta |
|---|---|---|
| Verificar la hoja de compartir del relatório en pantalla | el System UI del emulador quedó en «no responde» y sobrevive a reinicios | un emulador nuevo o un teléfono |
| Confirmar que la foto se muestra **arriba** del mensaje en WhatsApp | depende de WhatsApp real y de Safari en iPhone | un Android y un iPhone de la planta |
| Reproducir el «Sem resposta do ERP» original | requiere la red de la planta y el ERP real | acceso a `192.168.25.250` (A2 lo instrumenta, no lo reproduce) |
| Validar el inventario contra el ERP | el host es privado, no alcanzable desde acá | estar en la red de la empresa |
| Recuperar los 22 GB de imágenes ajenas | son de supabase, navidrome, evolution, asados, engram… | decidir proyecto por proyecto; no es de este repositorio |
| Retención con volumen realmente lleno | hay un solo build preparado | que se acumulen builds con el canal en uso |

## C · Lo que necesita una decisión tuya

1. **¿Un rollback de la imagen debe seguir exigiendo vaciar `trindade_prepared_apk`**, o preferís que el deploy baje
   también el anuncio cuando la imagen trae un build menor? Hoy el preparado gana por número, y eso protege la
   entrega pero complica la urgencia.
2. **¿Los builds de canal se podan también por cantidad en el historial**, o se conservan todos como rastro?
3. **¿Qué se hace con las imágenes de los otros proyectos** del host: se podan las de stacks que ya no se usan?

## Orden propuesto

1. **A1** — integridad de datos, con verificador.
2. **A2** — instrumentación barata que evita repetir una tarde de diagnóstico.
3. **A5** y **A3** — documentación y restos, sin riesgo.
4. **A4** — caché del teléfono, entra en la próxima build.
5. **A6** — la build, cuando lo digas.

## Estado al cerrar la pasada

| | Qué | Estado |
|---|---|---|
| A1 | `erp-result` fuera del día | ✅ desplegado y verificado por un tercero |
| A1b | la web muestra el 409 | ✅ desplegado |
| A2 | auditoría del reclamo sin concesión | ✅ desplegado |
| A3 | `.part` viejos y leak del test | ✅ desplegado |
| A4 | poda de capturas en Android | ✅ en el build 8023 |
| Paridad | 409 visible y `X-Trindade-Attempt` en Android | ✅ en el build 8023 |
| A6 | build 8023 | ✅ publicado y sirviendo |
| A7 | reclamo retenido tras un fallo de preflight | 🔧 en curso |

Queda abierto lo de la sección B (entorno) y la deuda del intento por contexto de corrutina.

## A8 · Después de lanzar, ir al histórico del módulo

En la web, aceptar el diálogo de resultado deja al operario en el histórico de lo que acaba de lanzar. En Android se
queda en la pantalla de lanzamiento, con las cajas ya limpias y sin ver si el lanzamiento quedó donde corresponde.

Regla: al cerrar el diálogo de éxito o de error de un lanzamiento, la pantalla navega al histórico del mismo módulo —
Salida/Bajas al Histórico de Salidas, Lançamento de Massas al Histórico de Massas. Sólo después de un lanzamiento, no
en cada diálogo: un rechazo al enviar desde una fila existente no mueve al operario de donde está.

