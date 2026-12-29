# Remediation of the weekly audit (6–13 December): findings H1–H13

Branch `remediacion-auditoria-semana-6-13`, started at `75ee7519`. Local only: nothing is published, tagged, built as an
APK or deployed from here.

Each finding keeps its own commit, its RED for the right reason and the GREEN that followed. The suite that pins it is
named so the next reader can rerun it instead of trusting this file.

## Specs

S1 — Dos lanzamientos idénticos de un día con **un solo** asiento del ERP: el asiento liquida uno y el otro queda
editable y borrable. Ni la propiedad, ni los días congelados, ni las reglas del ERP cambian.

S2 — Un mensaje con fotos esperadas no se comparte si alguna no llegó o si la plataforma no admite adjuntos: no se abre
WhatsApp, ni la hoja, ni se copia. Queda una salida explícita para reintentar o descargar, y el envío sin fotos sigue
igual.

S3 — Android tiene las cuatro pruebas de «Verificar no ERP» que su ODD declaró bloqueantes antes del 8029.

S4 — El pin de piloto del workflow y el `versionCode` del APK no pueden discrepar sin que una prueba lo diga.

S5 — El histórico de Masas acepta un límite sin romper a quien necesita la historia entera, y `days` está documentado.

## Findings

| ID | Estado | Qué quedó | Prueba |
| --- | --- | --- | --- |
| H1 | corregido | `assertLaunchNotReconciled` concilia el día, no la fila: con dos idénticos y un asiento, uno se edita y el otro se borra; el conciliado sigue protegido en ambas operaciones | `massas.service.test.ts` · «settles one of two identical launches…» y «protects only the settled launch from deletion…» |
| H2 | pendiente (bloqueado) | el arreglo existe en web; en el teléfono falta y no hay ejecutor autorizado para la suite JVM | requisito mínimo abajo |
| H3 | pendiente (bloqueado) | faltan las cuatro pruebas de Verificar no ERP en Android; mismo bloqueo | requisito mínimo abajo |
| H4 | **mitigado**, selección ensayada | la elección de `versionCode` por canal está probada con fixtures sobre el texto real del workflow (8/8) y los controles de firma, `versionCode`, procedencia y checksum siguen siendo fallo cerrado. Falta el ensayo de punta a punta del tag, que exige construir | `android-release-selection.test.ts` |
| H5 | documentado | 8025 en el tag público, 8029 en el canal; el canal es el camino recomendado para operadores | `docs/release-android.md` |
| H6 | pendiente (decisión) | reapertura de un `sent` sin asiento | — |
| H7 | corregido | sin soporte de adjuntos no se comparte el mensaje incompleto | `salida-share.test.ts` · «refuses to send the summary…» |
| H8 | corregido | `/massas-launch/history?days=N` (1..366) y la web pide 30 | `massas.service.test.ts` · «bounds the history…» |
| H9 | pendiente (decisión) | `ENT_LAN` multilínea | — |
| H10 | pendiente (decisión) | dos definiciones de conciliado | — |
| H11 | documentado | `days` cuenta días **con datos**, no calendario, en Massas y Salida | comentarios de servicio + esta nota |
| H12 | documentado | la acción vive en pantallas distintas por diseño de cada cliente; ninguna tarea queda bloqueada | esta tabla |
| H13 | pendiente (decisión) | ventana de retención de fotos | — |

## Log

L1 — «Vamos a remediar tu informe semanal H1–H13… Primero H1: fija con datos sintéticos dos lanzamientos idénticos y un
solo asiento; concilia el día con consumo uno a uno y verifica editar y borrar solo el lanzamiento que no quedó
conciliado. Mantén privacidad, propiedad, días congelados y reglas del ERP. No redefinas todavía ENT_LAN ni completes
H9/H10 por suposición.»

L2 — H1. RED: «settles one of two identical launches with a single ERP seat, and only that one is frozen» falló con
`RECONCILED` en el **segundo** lanzamiento (`assertLaunchNotReconciled`, `massas.service.ts:340`). GREEN: la función
reconcilia `massasLaunchDayView(...).launches` completo, así que los asientos se consumen uno a uno y en orden. Suite del
módulo 20/20; backend 1135/1135.

L3 — H7. RED: el caso «refuses to send the summary when the platform cannot carry the photos it expects» abría WhatsApp
y copiaba el texto (comportamiento anterior). GREEN: `shareSalida` y `shareReportMessage` devuelven `photos-failed`
cuando hay fotos y la plataforma no admite adjuntos, antes de hoja, WhatsApp y portapapeles. node 806/806, vitest 368/368.

L4 — H4. El workflow exige `pilot_code >= piso` y después compara el binario commiteado con el pin, así que publicar
`v0.8.14` hoy falla cerrado (pin 8025, APK del canal 8029). Prueba nueva: el pin (si existe) debe ser entero positivo y
**no mayor** que el `versionCode` del APK de esa versión; documentado en `docs/release-android.md` que son dos
artefactos distintos. No se tocó el workflow, ni tags, ni assets.

L5 — H8 y H11. RED: el test del límite pedía dos días y recibía la lista completa. GREEN: `massasLaunchHistory`
acepta `{ days }` (1..366, 400 fuera de rango), la ruta lo valida y la web pide `?days=30`; sin el parámetro la
respuesta es la de siempre. Dejado escrito en los dos servicios que `days` cuenta días con datos y no una ventana de
calendario. Módulo 21/21; backend 1137/1137; node 806/806; vitest 368/368.

L6 — H5 y H12 documentados; H2 y H3 quedan **pendientes** por la restricción de no correr la suite pesada en el host
compartido: agregar pruebas Kotlin sin poder compilarlas deja el árbol peor que sin ellas. Plan exacto en la sección
«Preguntas y pendientes» del informe de sesión.

### Preguntas que necesitan decisión (con recomendación)

- **H6 — reapertura de un `sent` sin asiento.** ¿Quién puede reabrir, con qué auditoría y por cuánto tiempo? Recomiendo:
  sólo Administrador, sólo si la última verificación devolvió sin asiento, registro en `audit_logs` con el `ent_lan`
  esperado, y un máximo de una reapertura por movimiento. Sin esa regla no se habilita nada.
- **H9 — `ENT_LAN` multilínea.** ¿Aero32 agrupa varias líneas por documento? Recomiendo una lectura real de un
  documento multilínea antes de tocar `massas-reconcile.ts`; hoy el consumo uno a uno se respeta y no se cambia.
- **H10 — dos definiciones de «conciliado».** ¿Cuál manda, la del backend (operario exacto) o la del cliente (prefijo)?
  Recomiendo unificar en el backend y que los clientes sólo pinten; requiere contrato y pruebas de ambos lados.
- **H13 — retención de fotos.** ¿Ventana de calendario de planta o rodante de 90×24 h? Recomiendo calendario (misma
  noción de «hoy» que el resto del módulo), pero no se toca sin decisión porque purga datos.

L7 — H1, comprobación de cierre. Nuevo caso de **borrado** con fixture propio (día y cajas distintos del caso de edición, porque aquél cambia el segundo lanzamiento): el conciliado responde `RECONCILED` y el otro se borra. RED demostrado volviendo el guard a la forma defectuosa (fila aislada): fallan los dos casos, edición y borrado, con «Esta produção já foi conciliada». Restaurado el guard: módulo 22/22. Pertenencia y día cerrado conservan sus pruebas: `:483` y `:500` (`HISTORY_FROZEN`), `:514` y `:549` (`FORBIDDEN`).

L8 — H4, reclasificado de «corregido» a **mitigado**. La prueba nueva sólo demuestra `pin <= versionCode` del canal; el workflow compara el binario commiteado con el pin y **exige igualdad**, así que el tag `v0.8.14` sigue fallando cerrado con 8025/8029. Demostrar que se elige el binario correcto por canal requiere artefactos de ensayo (pin que coincida, APK de prueba, `aapt2`), y eso exige publicar o construir: fuera del alcance autorizado. Residual: antes de publicar un tag hay que subir el pin al `versionCode` del APK commiteado, o dejar el tag sin publicar.

L9 — H2/H3, sondeo del ejecutor. `ssh ubuntu` responde y tiene el clon, `~/Android/Sdk` (build-tools, emulator, platforms, system-images) y `adb`; **no** tiene `~/.gradle` y `adb devices` no lista ningún dispositivo. El host tiene la imagen `ghcr.io/cirruslabs/android-sdk:35`, que es justamente el camino pesado del VPS compartido. No hay ejecutor **autorizado** para Kotlin/emulador: usar la PC del dueño sin permiso ni instalar nada no está autorizado, y una primera corrida de Gradle ahí descarga todo el grafo de dependencias.

### Requisito mínimo reproducible para cerrar H2 y H3

En una máquina aislada con autorización, con el clon en `b9042014` (o su descendiente) y red para el primer Gradle:

```bash
cd packages/android && ./gradlew :app:testDebugUnitTest --tests '*SalidaErpStateTest' --tests '*SharePhotosTest'
```

Debe observar: las cuatro pruebas de «Verificar no ERP» (encontrado, ausente, propiedad del reenvío, fallo clasificado) y las de share (parcial, fallo total, timeout/cancelación de OkHttp, éxito, sin fotos). Sin ese ejecutor no se escribe Kotlin nuevo: dejaría el árbol sin compilar y un 8030 sobre código no verificado.

L10 — H4, ensayo reversible. `android-release-selection.test.ts` extrae del YAML el bloque real que decide el
`versionCode` (piso de producción + pin de piloto) y lo ejecuta con fixtures en un directorio temporal: sólo imprime,
no publica. Cubre: piso del tag (8014), producción por encima del piso (8029), pin por encima del piso (8029), pin
8025 con producción 8029 (**falla cerrado**, el caso de hoy), pin no numérico o cero, pin sin APK o sin sidecar, y que
el bloque no contenga `gh release`, `git tag`, `git push`, `curl` ni `docker`. Además fija por texto que sigan
existiendo `aapt2 dump badging`, la igualdad `versionCode='$VERSION_CODE'`, `apksigner verify --verbose --print-certs`
y `sha256sum -c`. Sin tag, sin asset, sin build.

L11 — H9, fixture sin acceso al ERP. Dos lanzamientos importados del mismo documento (`ent_lan 9001`) con productos
distintos y sus dos líneas: se liquida **uno** y el que lo toma es el último importado, aunque su producto no coincida
con la línea. Es el comportamiento de hoy, fijado para pedir la evidencia: un documento multilínea real del ERP.

### Preparación del entorno Android (H2/H3), sin ejecutar nada

Lo que exige el repo, leído de sus archivos:

| Requisito | Valor | Dónde |
| --- | --- | --- |
| Gradle | wrapper 9.6.0 (`-bin`) | `packages/android/gradle/wrapper/gradle-wrapper.properties` |
| JDK | 17 o superior (Gradle 9.6); el host tiene 21 | `gradle-wrapper.properties` |
| SDK | `compileSdk 37`, `minSdk 26`, `targetSdk 35` | `packages/android/app/build.gradle.kts` |
| Pruebas JVM | `junit`, `mockwebserver`, `kotlinx-coroutines-test` | `app/build.gradle.kts:490-492` |

Sólo pruebas JVM dirigidas, sin emulador (las cuatro de «Verificar no ERP» y las de share son unitarias):

```bash
cd packages/android && ./gradlew :app:testDebugUnitTest --tests '*SalidaErpStateTest' --tests '*SharePhotos*'
```

Ejecutores posibles y su estado:

1. **Contenedor `ghcr.io/cirruslabs/android-sdk:35`, ya presente en este host** — es el camino documentado del repo,
   pero corre en el VPS compartido: prohibido mientras no se autorice carga.
2. **PC Ubuntu (`ssh ubuntu`)** — tiene clon, `~/Android/Sdk` y `adb`, pero **no** tiene `~/.gradle` ni la plataforma
   SDK 37, así que la primera corrida descargaría el grafo completo. **No autorizada** por Wilkin.
3. **Máquina o servicio nuevo** — descartado: no se mueve código privado a servicios nuevos.

Descargas estimadas (no medidas): distribución de Gradle ~200 MB, caché de dependencias ~1–2 GB, plataforma SDK 37
~100 MB. Ninguna se hizo.

### Cortes de entrega

- Corte 1 — `96333bae`: Massas (H1 edición y borrado), share web (H7), histórico acotado (H8/H11), pin (H4).
- Corte 2 — `fce087e9`: ensayo de selección por canal (H4) y fixture multilínea (H9).

La rama ya pasa las ~400 líneas de un corte revisable: al publicar conviene entregar los dos cortes por separado.

### H3 — Verificar no ERP en Android, con evidencia real

Ejecutor autorizado: PC Ubuntu, copia aislada `/tmp/trindade-66cd` en `66cd7dfd`, `ANDROID_HOME=$HOME/Android/Sdk`,
`--tests com.trindade.app.salida.SalidaVerifySeatFoundTest`, un proceso a la vez, salidas en `/tmp/trindade-66cd/logs/`.

`SalidaVerifySeatFoundTest` (commit `4c723d86`, y el caso ausente en el siguiente):

| Caso | Estado inicial | Refresco | Espera |
| --- | --- | --- | --- |
| asiento encontrado | `sent` + `pending` = `Unconfirmed` | mismo id `reconciled` | id **fuera** de `verifiedMissingMovementIds`, indicador limpio |
| asiento ausente | `sent` + `pending` = `Unconfirmed` | mismo id `sent` + `pending` | id **dentro**, indicador limpio |

Historial de corridas, con código real:

| Corrida | Fallo | Causa |
| --- | --- | --- |
| 1 | compilación | `SalidaCreateResponse(movement = null)`; el modelo exige movimiento |
| 2 | compilación | `AeroMovementsResult.Ok(movements, skipped)` exige `skipped` |
| 3 | aserción `historyCalls > 0` | el fixture usaba `erp = null`, que da `Pending` y `verifyMovement` sólo actúa sobre `Unconfirmed` |
| 4 | **verde** | fixture corregido a `sent` + `pending`; `EXIT=0`, 3m11s |
| 5 (sensibilidad) | rojo a propósito | se quitó el refresco del historial: `EXIT=1`, 1m56s |
| 6 (restaurado) | **verde** | `cmp` del archivo idéntico al respaldo; `EXIT=0`, 5m8s; copia sin cambios tracked |
| 7 (asiento ausente) | **verde** | `tests="2" failures="0" errors="0"` en el XML de resultados |

Lección de la corrida 3: el estado que ofrece verificar es `Unconfirmed` (`erp = sent` sin asiento), no la fila sin
transmisión. Una fila `erp = null` es `Pending` y la verificación ni empieza.

| 8 (propiedad y fallo) | **verde** | `tests="5" failures="0" errors="0"`; `EXIT=0`, 2m38s |
| 9 (sensibilidad de los dos nuevos) | rojo a propósito | `owns()` sin comparar usuario y el fallo del ERP sin escribirse en la fila: `failures="2"`, justo los dos casos |
| 10 (restaurado) | **verde** | `cmp` idéntico de los dos archivos; `failures="0"`; copia sin cambios tracked |

Casos de propiedad y fallo clasificado, en `SalidaVerifySeatFoundTest`:

- **Otro operario sin admin no encola**: `resendPending(movimiento de wilkin, viewerUsername = "ana", isAdmin = false)` deja
  la frase «Solo quien lanzó la baja puede reenviarla al ERP.», la anuncia como error y **no** escribe la entrada de cola
  (`outbox.loadFor(id) == null`). El control es la prueba gemela: el mismo movimiento con `"wilkin"` no recibe esa frase.
- **Fallo clasificado**: con la red de planta fuera (`AeroDiagnosis(wifiConnected = false)`), `syncDay` corta en el
  diagnóstico, la fila muestra `erpError`, el id **no** entra en `verifiedMissingMovementIds` y no hay refresco
  (`historyCalls == 0`). La frase exacta del fallo la fija su tabla: acá sólo se exige que el motivo llegue.

La negativa de propiedad no se prueba mutando la regla sino con el par de pruebas: mismo pedido, misma baja, sólo cambia
quien mira. La sensibilidad de las dos se demostró mutando `owns()` y la escritura de `erpError`, y ambas cayeron solas.

**H3 queda cerrado** en esta puesta: asiento encontrado, asiento ausente, propiedad del reenvío (negada y permitida) y
fallo clasificado, con XML, códigos de salida y control de sensibilidad.

### H2 — Compartir con fotos en Android

Regla: si la baja tiene fotos y alguna no llega, **no** se abre la hoja del sistema, **ni** WhatsApp, **ni** se manda el
texto solo. Se avisa en la fila y se reintenta. Distinguir: sin fotos (`NoPhotosExpected`), todas (`SharedWithPhotos`),
falta alguna (`PhotosFailed`). Una foto que consta sin URL utilizable cuenta como esperada y ausente.

Estado: `shareSalidaWithPhotosCandidates` devuelve `SalidaShareOutcome`; `expectedPhotos` cuenta fotos del reporte, no
URLs; `shareMovementWithPhotos` no filtra fotos sin URL. Verdes: `SalidaSharePhotosTest` 4/4 (incluye el caso mixto con
y sin URL), `SalidaShareWithPhotosTest` 6/6, aviso por la ruta pública cubierto en `SalidaVerifySeatFoundTest` 6/6.

Pendiente: cancelación real de la descarga. `ReportPhotoFiles.fetchBytes` usaba `execute()` bloqueante dentro de
`withContext(IO)` y `runCatching`, que además se tragaba la cancelación. Ahora espera con `PhotoCallAwait.await`
(`enqueue` + `suspendCancellableCoroutine` + `call.cancel()`), y la cancelación se propaga. `PhotoCallAwaitTest` (commit `1f8afdf5`) lo fija: `MockWebServer` con
`SocketPolicy.NO_RESPONSE` y `readTimeout(30s)`, cancela a los 300 ms y exige `call.isCanceled()` **y** menos de 5 s de
espera. Sensibilidad quitando sólo `invokeOnCancellation`: `EXIT=1` en la aserción de `isCanceled`, log
`h2-cancel-red.log`; restauración con `cp` y `cmp` idéntico; `EXIT=0`, `failures="0"`, log `h2-cancel-restored.log`.

Recuentos de H2 en la copia aislada: `SalidaSharePhotosTest` 4/4 · `SalidaShareWithPhotosTest` 6/6 ·
`SalidaVerifySeatFoundTest` 6/6 · `PhotoCallAwaitTest` 1/1.

**No verificado acá**: la hoja del sistema y el aviso en pantalla de un teléfono. Requiere dispositivo, fuera del
alcance de la rama.

### Cortes de entrega (actualizado)

- Corte 1 — `96333bae`: Massas (H1), share web (H7), histórico acotado (H8/H11), pin (H4).
- Corte 2 — `66cd7dfd`: ensayo de selección por canal (H4) y fixture multilínea (H9).
- Corte 3 — `5d1e6126`: H3 completo en Android (asiento encontrado y ausente, propiedad, fallo clasificado).
- Corte 4 — `1f8afdf5`: H2 en Android (fotos fail-closed, aviso en la fila, cancelación real de OkHttp).

### Plan de PRs (sin push, sin abrir)

Base de todos: `75ee7519`. `origin/main` sigue en `75ee7519` (comprobado con `git ls-remote`, solo lectura).

| PR | Título | Alcance | Depende de |
| --- | --- | --- | --- |
| 1 | `fix(massas): settle the day's seats once and bound the history` | `massas.service.ts`, `massas.routes.ts`, pruebas de H1 y H9 | — |
| 2 | `fix(share): refuse to send a message whose photos cannot travel` | `report-share.ts`, `salida.ts`, `salida-share.test.ts`, `MassasHistoryPage.tsx` | PR 1 (mismo `days`) |
| 3 | `fix(salida): stop sharing without photos and cancel the download` | 7 archivos Android | — |
| 4 | `test(release): rehearse the versionCode choice; docs for H4/H5/H12` | `android-release-selection.test.ts`, `app.apk-version.test.ts`, `docs/release-android.md` | — |

Sin cambios en `.github/`, migraciones, esquemas ni tags en ningún corte: H4 es ensayo, no autorización para publicar.

CI mínimo por bloque: PR 1 y 2 — backend test, `contracts:generate` sin diff, frontend `test:node` + `test:unit`, playwright chromium. PR 3 — `:app:testDebugUnitTest` completo en CI (local sólo se corrieron las 17 dirigidas). PR 4 — backend test; no toca workflow.
