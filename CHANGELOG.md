# Changelog — Trindade Massas

Todos los cambios relevantes del proyecto se documentan en este archivo. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el versionado usa
[SemVer](https://semver.org/lang/es/).

Las versiones **0.6.x** se distribuyeron por `GET /api/app/download-apk` y no tienen tag propio en GitHub.
Las entradas **v0.7.0** a **v0.7.3** son del repositorio anterior: en este repositorio
(`wilkin-barban/Trindade`) no existen esos tags ni releases, y la más antigua es `v0.7.4`. Se conservan como
historia del producto, no como descargas disponibles aquí. El detalle de builds, hashes y
verificaciones está en [docs/release-android-historial.md](docs/release-android-historial.md).

---

## [Sin publicar]

### Agente in situ de Estoque: autenticación replay y lectura endurecida (2027-01-01)

- El agente (`tools/estoque-agent`, v0.2.0) adjunta al Firebird del ERP con `FB_PASSWORD` o con `FB_PASSWORD_ENC` (modo replay del `isc_dpb_password_enc`), credenciales excluyentes validadas en la configuración. El driver `node-firebird` queda fijado a la 1.1.9 exacta con lockfile propio y un parche versionado (`tools/estoque-agent/patches/`, documentado en `PATCHES.md`) que fuerza `Legacy_Auth`, no deriva `specific_data` del saludo e inyecta el valor tal cual en el DPB.
- La lectura abre la transacción en `READ COMMITTED READ ONLY` (TPB de solo lectura en el servidor), además del guard de solo-SELECT y el rollback siempre.
- La pasada trae instrumento de tiempos por fase y una estimación de laboratorio de carga (`tools/estoque-agent/bench/load-estimate.js`): 2.894 consultas con el universo de 964 productos y equilibrio de ~83 ms por consulta contra el límite de 4 minutos de la tarea; la medición real queda para la primera pasada en la PC.
- Verificación offline ejecutada: agente 22/22 (también tras `npm ci` en sala limpia), suites del backend de saldos e ingesta 51/51 y E2E desechable con el dataset real de la captura en verde (24 comprobaciones). Nuevo workflow `estoque-agent.yml`: la puerta canónica `scripts/ci.sh` no ejecuta los tests del agente (hueco preexistente).
- Sin despliegue ni instalación: la sesión en vivo en la PC (token, smoke test, primera pasada medida y contraste) queda para el lunes 2027-01-04 con su runbook.

### Despliegue de la remediación a producción (2027-01-01)

- La cadena de PRs #45–#70 quedó integrada en `main` (`899dd20b76f46b27d42bbde8f36f94a30a3ad48b`) y publicada en `origin/main`; no quedan PRs abiertos ni worktrees/ramas de slices.
- Verificación final sobre `main` limpio: `make ci-clone` verde (build, auditoría npm, typecheck, backend/frontend, contratos y Playwright 159/159) y `make ci-android` exit 0 (Android lane passed, 33m52s).
- Baseline de recuperación verificado antes del cutover: `backups/recovery-20270101T032547Z`, `verify-isolated` aprobado (integridad, identidad de esquema y 44 assets).
- Imágenes de producción reconstruidas y contenedores recreados: API `f2eb78afe2f1165d13ff47b96d983599791f976cbd049b0288e103697bf285f2`, web `ebc0312e0abcfb077a45b3c92c72b0bc69ca3c6c6bb04d63e3f092f0e3e506d2`. El arranque no ejecutó migraciones; la base quedó en revisión 30 con 35 tablas presentes (`verdict: current`).
- Publicación verificada tras el deploy: `/api/health` ok; `/api/app/latest-release` mantiene `v0.8.17` / build `8040` (el volumen `prepared` conserva el marcador `prepared-8040.json`, por lo que el APK empaquetado 0.8.14/8029 no degrada la release servida); el APK descargado coincide en tamaño 12 648 583 bytes y SHA-256 `d4df1b66ddc68f8d35611cc05c8374987d935942bd2ec876c9c9ce33423e61c8`. Web raíz responde HTTP 200.

### Verificación integral de la remediación (auditoría T13)

- Suites: backend `npm test` 1322/1322 (194 suites), typecheck raíz y `tsc --noEmit` de backend/frontend sin errores,
  frontend `test:node` 883/883 (210 suites) y Vitest 455/455 (48 archivos); contrato OpenAPI vigente y contrato
  Kotlin regenerado vigente (250 archivos).
- Playwright: suite completa 156/159 con 3 fallas en specs que seguían asumiendo escritorio para acciones Aero; se
  alinearon a `IPHONE_UA` según el gate de dispositivo S4 (commit `1837476b`) y la re-ejecución focalizada de esos 4
  tests quedó 4/4.
- Android: `:app:testDebugUnitTest :app:assembleDebug` BUILD SUCCESSFUL, 1954 pruebas en 232 clases (0 fallas,
  0 errores, 1 skipped) y APK debug generado.
- Smoke en emulador Ubuntu (`emulator-5554`, Android 14, APK debug 0.8.13/build 8018): se recorrieron ambos roles;
  el guard de Estoque quedó en solo lectura sin escrituras ni reset (`stock_counts` y `entries_log` preservados);
  administración no registró FATAL/ANR. En fase worker hubo ANR reales con el host Ubuntu bajo carga (13-16), no
  atribuibles solo al APK ni descartables; el diálogo de actualización obligatoria reapareció una vez pese al gate
  temporal y no quedó aislado; el APK ya instalado tenía el mismo sha/versión (no se probó migración desde otra
  build). TalkBack se enlazó temporalmente con 2 solicitudes TTS automáticas (sin validación auditiva manual) y se
  restauró deshabilitado. Evidencia en `/tmp/t13-smoke/` de la PC Ubuntu.
- Sin producción ni deploy; la publicación quedó en la cadena de PRs apilados #45–#70 (sin merge).

### Administración Android y guarda de Stock no operativo (auditoría A7 / AADM-05 / A9 / AADM-08 / AADM-07)

- Motoristas: en solo lectura el trabajador ya no ve «Excluir definitivo» ni su confirmación; `DriversViewModel`
  restringe `canDelete` a Administrador y conserva el bloqueo por historia.
- Formularios CRUD: Categorías, Vehículos, Motoristas, Usuarios y Horarios deshabilitan «Aceitar» con nombre o
  campos obligatorios vacíos/solo espacios y mantienen la validación del ViewModel.
- Assaí: exige mínimo 1 caja con mensaje explícito, usa singular/plural correctos en PT/ES (`1 caixa`/`N caixas`,
  `1 caja`/`N cajas`) y bloquea WhatsApp con feedback visible si el teléfono falta, queda en blanco o es inválido.
- Stock no operativo (AADM-07): la calculadora muestra aviso de desarrollo y oculta altas/reset; `StockRepository`
  y `StockViewModel` rechazan escrituras/reset sin llamada de red ni nuevas filas `entries_log` (`NotOperational`),
  conservando intactos los registros y la lectura del histórico. No se implementa Estoque Android ni sincronización
  ERP.
- Verificación: `:app:testDebugUnitTest` focalizado con 18 clases afectadas/de contrato/diseño/navegación
  BUILD SUCCESSFUL, 216/216 pruebas, incluyendo `LocaleStringsParityTest`, `SpanishLocaleResolutionTest`,
  `DesignSystemD3Test` y `DailyNavigationD2Test`; `git diff --check` limpio.

### Auditoría: filtros por día São Paulo, opciones reales y reintento (auditoría B-03 / F-ADM-03 / F-ADM-04 / F-ADM-05 / AADM-11)

- Backend: `GET /api/admin/audit` acepta `from`/`to` (`YYYY-MM-DD`) opcionales e inclusivos por día calendario
  de São Paulo sobre `created_at` UTC, con 400 para fechas inválidas o rango invertido; agrega
  `GET /api/admin/audit/options` (solo Administrador) con las acciones y entidades distintas reales de
  `audit_logs` (`{ actions, entityTypes }`, ordenadas). OpenAPI y contrato Kotlin regenerados
  (`AuditOptionsResponse`).
- Web: `AuditPage` carga los selectores desde `/admin/audit/options`, agrega campos de fecha `Desde`/`Hasta`
  con `DateField`, conserva los filtros al paginar y presenta un botón `Reintentar` localizado ante errores;
  se traducen acciones/entidades reales nuevas y se corrige `user_id` nullable.
- Android: `AuditApi`/`AuditRepository`/`AuditViewModel` suman `from`/`to` validados en cliente, `options()`
  fail-closed y reintento de la página fallida; `AuditScreen` usa selectores dinámicos con etiquetas PT/ES,
  campos de fecha con objetivos de 48 dp y banner de error localizado con `report_retry`.
- Verificación: backend `audit.routes.test.ts` 17/17 y contratos 65/65, `tsc` limpio; web `audit-page.test.tsx`
  8/8, paridad i18n 6/6, `tsc` limpio; Android `Audit*` 84/84 (AuditApiPayloadTest, AuditRepositoryTest,
  AuditViewModelTest, AuditScreenTest) y paridad/resolución de strings 5/5, BUILD SUCCESSFUL;
  `git diff --check` limpio.

### URLs públicas configurables: enlaces locales fuera de producción (auditoría F-ADM-11)

- Backend: `app.urls.ts` resuelve el origen público de `/api/app/latest-release` y de la descarga de APK desde
  `PUBLIC_APP_URL`/`APP_URL`; sin configuración válida, producción conserva
  `https://trindademasas.duckdns.org` y desarrollo/pruebas usan `http://localhost:$PORT`. `app.service.ts` deja de
  fijar las URLs en constantes y resuelve `apkUrl`/`webUrl` en cada respuesta.
- Frontend: `ShareAppPage` deriva el origen por defecto de `window.location.origin` y solo usa los enlaces de la
  release cuando llegan del backend; en local el QR nunca apunta a producción.
- Android: `ShareReleaseInfo` deriva `webUrl` de `BuildConfig.API_BASE_URL` y `apkUrl` del mismo origen.
- Documentación: `docs/despliegue.md` y `docs/agents/trindade-development.md` describen la resolución del origen y
  el anclaje del puente Aero en producción.
- Verificación: backend `app.urls.test.ts` + `app.routes.test.ts` 11/11 y `app.prepare-apk.test.ts` 75/75, `tsc`
  limpio; frontend `ShareAppPage.test.tsx` 22/22 y `share-page-wiring.test.ts` verde, `tsc` limpio; Android
  `:app:testDebugUnitTest --tests 'com.trindade.app.share.ShareModelsTest'` junto con las clases focalizadas de
  T9 BUILD SUCCESSFUL (57/57); `git diff --check` limpio.

### i18n de pantallas y auditoría: etiquetas ES/PT y acciones de admin en Android (auditoría B-02 / F4 / F-ADM-08 / AADM-12)

- Web: las etiquetas fijas en portugués pasan a claves i18n en ES/PT. `DaySessionHeader` usa
  `massas.navHistory` / `salida.navHistory` y la línea de fecha recibe `salida.today` (`Hoy` / `Hoje`)
  mediante `salidaDateLine(date, todayLabel)`; `loading.save` queda en `Guardar horario` / `Salvar Horário`,
  la categoría de Estoque en `Tercerizados` / `Terceirizados`, el subtítulo de insumos en
  `incluidos los tercerizados.` y la acción `refresh` de Auditoría se traduce como
  `Renovación de sesión` / `Renovação de sessão`, con paridad de claves ES/PT y sin portugués residual en
  las etiquetas corregidas.
- Android: se agregan `admin_audit_action_refresh` y `admin_audit_action_erp_vault_credential_sync` en
  `values/` y `values-es/`; `AuditScreen` traduce `refresh`, `erp_vault_credential_sync` y la clave cruda
  heredada `ep_vault_credential_sync`, y deja de usar el literal portugués `Sem usuário` como fallback.
  Se normalizan las cadenas españolas de admin/drivers (`Chofer`/`Choferes`, `Tercerizado`/`Tercerizados`,
  `eliminar`) y se corrigen `report_receipts_subtitle` y `salida_delete_failed`.
- Verificación: frontend `node --test --import tsx src/lib/i18n-parity.test.ts src/lib/salida.test.ts`
  84/84; `vitest run` focalizado (`DaySessionHeader`, `LoadingEditPage`, `AuditPage`, `SalidaLaunchPage`,
  `StockCalculatorPage.i18n`) 48/48 en 5 archivos; `tsc --noEmit` sin errores; Android
  `:app:testDebugUnitTest --tests 'com.trindade.app.ui.LocaleStringsParityTest'
  --tests 'com.trindade.app.ui.SpanishLocaleResolutionTest' --tests 'com.trindade.app.admin.AuditScreenTest'
  --tests 'com.trindade.app.admin.DriversScreenTest'` 51/51 en 4 clases, `git diff --check` limpio.

### Accesibilidad de reportes: etiquetas accesibles y objetivos táctiles de 44 px y 48 dp (auditoría M-07 / F5 / B-01)

- Web: las lecturas de temperatura asocian `<label htmlFor>` con el `id` del campo y exponen
  `aria-label` con tarea y número de lectura (`Câmara Superior 1º`, `Câmara Superior 2º`); las notas
  llevan nombre accesible; los controles icon-only (`salida-report-refresh`, quitar/eliminar foto y
  volver a la edición) tienen nombre accesible; las filas de check, producto y switch y los campos de
  notas/alto de upload alcanzan un piso táctil de 44×44 px en el teléfono.
- Android: las filas de check se anuncian como un único nodo toggleable con su etiqueta; el botón «±»
  de temperatura expone `contentDescription` localizado («Inverter o sinal da leitura 1» /
  «Invertir el signo de la lectura 1») y un objetivo de 48 dp; los chips de producto y de turno
  alcanzan 48 dp con `minimumInteractiveComponentSize`.
- Verificación: frontend `test:node` 882/882 (210 suites), `vitest run` 445/445 (47 archivos) y
  `tsc --noEmit` sin errores; Android `:app:testDebugUnitTest --tests 'com.trindade.app.reports.*'
  --tests 'com.trindade.app.MainActivityNavigationTest'` 283/283 en 28 clases (incluye las pruebas
  nuevas de `ReportFormTest`), `git diff --check` limpio.
- La validación manual con TalkBack en dispositivo queda pendiente para T13 (no automatizable aquí).

### Edición de reportes: PATCH parcial en web y Android y acceso al reporte duplicado (auditoría M-06 / A2 / F-ADM-10)

- La edición web de un reporte compara cada sección contra la copia cargada y envía solo las modificadas
  (`turno`, `notes`, `items`, `temperatures`): cambiar solo las notas manda `{ notes }` sin reescribir
  `report_items` ni `report_temperatures`, y cambiar solo un check manda el arreglo completo de items sin
  temperaturas ni notas.
- Android aplica la misma comparación en `ReportEditViewModel` usando las reglas compartidas de
  `ReportPayload.kt`; un cambio de notas manda solo `notes`, un cambio de check manda solo `items` y una
  lectura manda el conjunto completo de temperaturas.
- El backend agrega de forma aditiva `existingReportId` en el rechazo de reporte duplicado, y un test fija que
  un PATCH solo de notas deja intactas las filas de `report_items` y `report_temperatures`.
- Android conserva el id del reporte existente en `ReportWriteResult.Refused`, el generador distingue el
  duplicado y el diálogo ofrece «Abrir/editar o relatório existente» / «Abrir/editar el reporte existente»,
  que abre la edición del reporte ya cargado en ese turno (o el historial si el servidor no dio id).
- Verificación: backend `reports.command.service.test.ts` + `reports.routes.test.ts` 71/71; frontend
  `test:node` 882/882 (210 suites), `vitest run` 440/440 (47 archivos) y `tsc --noEmit` sin errores; Android
  `ReportEditViewModelTest` (16), `ReportGeneratorViewModelTest` (37), `ReportGeneratorScreenTest` (21) y
  `ReportEditScreenTest` (11) en verde; `git diff --check` limpio.

### Masas: acumulado del día separado del envío en la grilla editable (auditoría M-05 / F2 / F-ADM-06 / A3 / AADM-02)

- La grilla editable de Masas en web y Android muestra tres totales separados: «Ya lanzado hoy» por producto y del día
  (lo que el backend ya devolvió en `totalBoxes`/`totalUnits`), «Este envío» (las cajas del input actual) y «Total del día»
  (acumulado más envío). Un día con 10 cx / 88 un ya lanzados deja de verse como 0, y un día vacío muestra 0.
- No cambia la lógica de negocio: el backend sigue siendo la autoridad de los totales; la barra de lanzamiento y la fila
  del producto solo derivan y muestran lo ya devuelto. El modo solo lectura conserva su vista actual.
- Verificación: frontend `test:node` 876/876 (210 suites), `vitest run` 438/438 (47 archivos) y `tsc --noEmit` sin errores;
  Android `:app:testDebugUnitTest --tests 'com.trindade.app.massas.*' --tests 'com.trindade.app.ui.SpanishLocaleResolutionTest'`
  BUILD SUCCESSFUL (incluye `MassasLaunchTripleTotalsTest` con 10 cx / 88 un, día vacío y cálculo del helper); `git diff --check` limpio.

### Salida Android: fecha y hora de planta en el historial (auditoría M-03 / A6 / AADM-10)

- La cabecera de la tarjeta de Salida en Android deja de recortar el timestamp UTC y usa
  `plantDateTimeLabel` de `ui/HistoryFormatting.kt` con `America/Sao_Paulo`: `2026-12-30T21:38:50Z` →
  `30/12/2026 · 18:38`, `2026-12-31T02:02:06Z` → `30/12/2026 · 23:02`; un timestamp inválido devuelve `—`.
- Se agrega la regresión web de `salidaTimeLabel` con los mismos casos de cruce de medianoche y valor inválido.
- Verificación: Android `HistoryFormattingTest` + `SalidaMovementCardTest` 31/31; frontend `test:node` 876/876
  (210 suites); `git diff --check` limpio.

### Compartir con fotos: fallback explícito en web (auditoría M-01 / F3)

- `shareSalida` y `shareReportMessage` distinguen `photos-failed` (una foto esperada no se pudo leer) de
  `files-unsupported` (las fotos están cargadas pero el dispositivo no puede adjuntarlas con Web Share). La
  pantalla ya no cae en silencio al envío de solo texto: avisa que las fotos no viajan y ofrece una acción
  explícita «Copiar resumen»; si la hoja falla después de recibir los archivos devuelve `uncertain` sin abrir
  una segunda vía.
- Salida (día y movimiento) y Relatório muestran el mensaje localizado en ES/PT y ofrecen la copia del resumen
  con `navigator.clipboard`, manteniendo el aviso de fotos ilegibles para los fallos de lectura.
- Verificación: frontend `test:node` 875/875 (209 suites), `vitest run` 436/436 (47 archivos) y `tsc --noEmit`
  sin errores; Android `com.trindade.app.salida.*` y `SpanishLocaleResolutionTest` en verde (el feedback nativo de
  fotos faltantes ya era localizado y no requirió cambios).

### Salida: bloqueos ERP absolutos en web y Android (auditoría M-02 / AADM-01 / A11)

- El backend publica de forma aditiva `lock: { reason, absolute }` en los movimientos de Salida,
  derivado de `ABSOLUTE_ERP_LOCK_REASONS`: `erp-sent`, `erp-partial`, `erp-confirmed`, `reconciled` y
  `reconciled-partial` son absolutos; `claim-active` y `erp-uncertain` siguen siendo sorteables solo por
  un Administrador con motivo auditado. OpenAPI y cliente Kotlin regenerados.
- La web confía en `lock.absolute` (con respaldo en la derivación anterior) y no abre el diálogo de
  desbloqueo ante un bloqueo absoluto; un `409 erp.locked` absoluto o un `403/409 erp.override_forbidden`
  se muestran como error localizado en el diálogo de resultado. El override solo se ofrece sobre
  `claim-active` y `erp-uncertain`.
- Android incorpora `salidaLockIsAbsolute`/`salidaOffersLockedDeleteOverride`, los resultados
  `AbsoluteLocked`/`OverrideForbidden` y dos mensajes localizados; el Administrador ya no ve «Excluir
  definitivo» sobre un movimiento conciliado o aceptado por el ERP, y la negativa del servidor muestra un
  modal accesible en vez de dejar el borrado ofrecido.
- Verificación: backend 1308/1308 (193 suites); contrato OpenAPI/Kotlin regenerado; frontend
  `test:node` 873/873 (209 suites), `vitest run` 431/431 (47 archivos) y `tsc --noEmit` sin errores;
  pruebas Android de Salida en verde (incluye `SalidaDeleteOfferTest`, `SalidaDeleteClassificationTest`,
  `SalidaViewModelBatchTest` y el test Compose del historial).

### Web: gate de dispositivo para acciones ERP (auditoría H-02 / F1 / F-ADM-02)

- `useAeroDeviceGate` centraliza en `DeviceContext` la respuesta de `canControlAero`; `AeroDeviceBanner`
  acepta un `id` y las pantallas que despachan al ERP comparten el mismo gate: `/massas-launch`,
  `/massas-history`, panel de integración, `/reports` (incluida `ReceiptsSection`), `/estoque` admin,
  `/salida-history`, `/salida` y la sección de credencial ERP del admin.
- En desktop o sistema desconocido los controles de sincronización, prueba y reenvío quedan deshabilitados
  con el banner visible (`aeroDevice.actionBlocked` en ES/PT) y cada handler vuelve a validar el dispositivo
  antes de pedir un ticket al servidor o iniciar `triggerAeroMovementsSync`; en `/massas-launch` un
  lanzamiento en escritorio se guarda en Trindade pero no despacha cola al ERP.
- En iPhone con Scriptable y Android nativo el flujo permitido se mantiene; `navigator.userAgent` de los
  tests por defecto es iPhone y los tests nuevos cubren desktop/desconocido sin `POST /bridge-tickets`.
- Verificación focalizada: frontend `test:node` 870/870, `vitest run` 429/429 y `tsc --noEmit` sin errores.

### Estoque: identidad comercial ERP por correspondencia explícita (auditoría H-01)

- `GET /api/integration/aero/stock-balances` ahora devuelve, además de los saldos crudos,
  `matches` con estado `matched`, `unmatched` o `ambiguous` por producto. La identidad se resuelve
  en el backend únicamente con correspondencias explícitas código local→código ERP (`STOCK_ERP_LINKS`)
  validadas contra la descripción del ERP; la tabla queda vacía hasta la validación de planta/Wilkin.
- El frontend dejó de quitar ceros (`stockCodeKey`, `byCodeKey`, `replace(/^0+/, '')`) y de usar el
  neto diario como respaldo: `/estoque` sólo pinta el saldo de un producto que el backend marcó
  `matched`, y para los códigos sin vincular muestra «Sin saldo ERP — código no vinculado». Los
  cinco pares colisionados de la captura (`000039/39`, `000084/84`, `001047/1047`, `001192/1192`,
  `005000/5000`) quedan cubiertos por tests y no reciben saldo ajeno.
- `GET /api/integration/aero/stock-balances/:code` acepta únicamente el código exacto del ERP (con
  su relleno de seis dígitos); `5000` ya no se resuelve como `005000`. OpenAPI y cliente Kotlin
  regenerados.
- Verificación focalizada: backend 35/35 en las suites tocadas y contrato 22/22; frontend
  `aero-stock.ts` 6/6 y `EstoquePage` 9/9; `tsc --noEmit` de backend y frontend sin errores.

### Backend, web y agente: saldo real del ERP en Estoque (revisiones 27-28)

- Saldo real del ERP en `/estoque` (PR #37): migración 27 con `aero_stock_snapshots`,
  `aero_stock_balances` y `aero_stock_lots`; lecturas JWT `GET /api/integration/aero/stock-balances`,
  `/stock-balances/:code`, `/stock-listing`, `/stock-lots` y `/stock-movements`. La página lee la
  última instantánea, muestra «ERP (Saldo)» y «Saldo del ERP sincronizado: {hora}», y un producto
  ausente de la lectura queda pendiente (nunca cero); sin lectura se mantiene el neto del día del
  espejo como respaldo declarado. OpenAPI y contrato Android regenerados.
- Ingesta por token de servicio (PR #38): migración 28 con `aero_service_tokens` (solo hash
  SHA-256, alcance `stock_snapshots:ingest`) y `POST /api/integration/aero/stock-snapshots` sin
  JWT. El cliente publica `EST_QUA` y `EST_OUT`; el servidor deriva `saldo = EST_QUA − EST_OUT`
  y `valorado = costo medio × EST_QUA`, rechaza un `saldo` enviado por el cliente (400) y guarda
  el hash del cuerpo, el momento de captura, el de sincronización y la procedencia `in_situ_agent`.
- Agente in situ (`tools/estoque-agent/`, construido y probado en seco, **no instalado**): lee el
  Firebird 2.5.8 del ERP (base `/aero32/aerosml/aerosml.gdb`, dialecto 1) con las consultas SELECT
  de la captura del 30/12/2026 dentro de una transacción que siempre hace rollback, ciclo sin estado
  (si la lectura falla no publica) y publica solo con la lectura no vacía. Pide UTF8 al servidor
  para que Firebird translitere el texto que el cliente del ERP adjunta en ISO8859_1; la
  configuración ya no expone dialecto/charset que el driver no aplica. Su URL por defecto es la API
  de producción y las credenciales llegan por entorno.
- Remediación de la verificación: instantánea, saldos, lotes y movimientos se confirman en una sola
  transacción; `last_used_at` de la credencial se marca solo tras una ingesta exitosa; `rawHash`
  es el SHA-256 de los bytes JSON recibidos; cada token admite 30 publicaciones por minuto (429 con
  `Retry-After` y código `AERO_STOCK_INGEST_RATE_LIMITED`); la sugerencia de cuadre dice «saldo
  del ERP» y el lector `aero-stock.ts` tiene su propia suite.
- Verificación: backend 1262/1262 (186 suites), `test:node` del frontend 863/863 (207 suites),
  `EstoquePage` 8/8, `tsc --noEmit` sin errores, agente 14/14. Sin verificar: conexión real a
  Firebird (el agente no está instalado) y migración 27-28 en la base de producción.

### Web: los botones de desbloqueo se ven como botones y nunca desbordan

- Pedido de Wilkin (22/12/2026) con capturas de su iPhone: en Salida, «Desbloqueio
  administrativo» era más ancho que su caja y el texto se salía por ambos lados; en Massas,
  «Editar com desbloqueio» y «Excluir com desbloqueio» se veían como texto rojo suelto, sin
  caja, al lado del botón con borde de «Verificar no ERP».
- Causa: la base de `Button` impone `whitespace-nowrap` y la etiqueta de Salida vivía en una
  celda de media fila sin el patrón de envoltura que ya usaban Verificar/Reenviar en la misma
  tarjeta; en Massas las dos acciones eran `variant="ghost"`, sin borde ni fondo.
- Corrección, solo presentación (la lógica de bloqueo/desbloqueo no cambia): los tres botones
  comparten el patrón de peligro —borde rojo claro, fondo rojo suave, texto rojo seminegrita
  que envuelve dentro de un `span`, 48 px de altura mínima— a ancho completo en el teléfono.
  En Salida el desbloqueo ocupa la fila entera como Verificar/Reenviar; en Massas la fila de
  acciones de un lanzamiento bloqueado se apila a ancho completo en el teléfono y vuelve a
  una fila en escritorio. El botón normal de excluir de Salida gana la misma envoltura segura.
- Verificación: spec e2e nuevo `erp-override-buttons-geometry.spec.ts` que mide la caja real
  del texto contra la caja del botón a 390 px en portugués y español (antes: el texto salía
  ~6 px por la derecha en Salida y los «botones» de Massas medían ~150 px, el ancho de su
  texto; después: texto dentro, borde visible y ancho de tarjeta). Suite del frontend en
  verde (858 node + 407 unit) y build con tipos en verde. Sin verificar: Safari real.

### Backend y clientes: conciliado en el ERP sin desbloqueo posible

- Regla de Wilkin (21/12/2026): un lanzamiento de Masas o un movimiento de Salida con asiento
  presente en el ERP no se desbloquea, no se edita y no se borra — de ningún producto y sin
  excepción, tampoco con el override de Administrador. El bloqueo pasa a ser absoluto para las
  causas `reconciled`/`reconciled-partial` (el espejo trae el asiento) y `erp-confirmed`
  (unidad de despacho confirmada por el ERP, con su asiento grabado aunque el espejo aún no
  lo muestre).
- Ampliación de la misma regla (Wilkin, 21/12/2026): también son absolutos `erp-sent` y
  `erp-partial`. El lanzamiento importado de Masas es el propio asiento (`ent_lan`) aunque el
  espejo ya no lo traiga, y el veredicto `sent`/`partial` de Salida es la aceptación registrada
  del ERP de todo o parte del movimiento, aunque ninguna unidad ni el espejo lo prueben por
  separado.
- Backend: `assertErpUnlocked` rechaza esas causas también con override válido; el 409
  `erp.locked` lleva `details.absolute: true` y un mensaje que lo dice. Las unidades de
  despacho se leen por estado sin colapsar (`massasDispatchStatusesByLaunch`; items de Salida
  confirmados/conciliados separados de los solo inciertos).
- El override auditado queda solo para lo que todavía no es un asiento: claim activo
  (`claim-active`, viaje en curso sin desenlace) y resultado incierto sin verificar
  (`erp-uncertain`).
- Web: en Masas desaparecen «Editar com desbloqueio»/«Excluir com desbloqueio» de las filas
  conciliadas, confirmadas o importadas (queda solo «Bloqueado pelo ERP») y en Salida el
  «Desbloqueio administrativo» de los movimientos conciliados, con items ya asentados o con
  veredicto `sent`/`partial`; un 409 absoluto ya no abre el diálogo de desbloqueo. Android: la
  misma regla en la pantalla de Masas (sin botón de desbloqueo en filas
  conciliadas/confirmadas/importadas y sin abrir el diálogo desde el ViewModel); llegará a
  los teléfonos con el próximo build.
- Sin migración y sin cambios de datos del contrato: solo descripciones del OpenAPI
  actualizadas y el artefacto regenerado.

### Backend: expiración de armed huérfanas y reparación de trazabilidad ENT_LAN (revisión 26)

- Revisión de esquema 26, sin tablas nuevas. Cadena: 24 (notificaciones) → 25 (descartados con
  identidad) → 26 (esta auditoría de despacho). La migración expira las unidades `armed`
  huérfanas y repara la trazabilidad; no se aplica a producción con este cambio.
- Una unidad de despacho `armed` cuyo ticket nunca se canjeó se resuelve `failed` al vencer
  el ticket o tras la purga con una gracia de 15 minutos (caso #557); un ticket canjeado
  nunca se libera por esta vía. La expiración también corre al consultar bloqueos y estados
  de despacho, no solo durante la migración.
- Trazabilidad de filas idénticas: el backfill y la resolución contra snapshots guardados
  solo asignan un asiento visto por primera vez después de armar la unidad, en orden
  cronológico. La migración repara las asignaciones reconciliadas que apuntaban a asientos
  anteriores a la fila; un asiento exceso de un duplicado real queda sin asignar, que es la
  verdad auditable.
- Reactivación del PR #18: rebaseado sobre el main actual (tras los PR #19–#27). Su pieza de
  «descartados con identidad» quedó podada por supersecada por la revisión 25 (PR #27) y su
  migración se renumeró de 24 a 26. Esta preparación no incluye merge ni despliegue.

### Backend: identidad de asientos descartados del espejo y ausencia por coincidencia (revisión 25)

- Revisión de esquema 25: tabla `aero_movement_skipped_seats` (identidad legible y motivo exacto de
  cada asiento que el parser del espejo descarta, por snapshot). Migración aditiva; no se aplica a
  producción con este cambio.
- El parser (`parseSeatDetailed`) lee todos los campos antes de validar, como antes, pero ahora el
  primer rechazo produce un motivo (`missing_product_desc`, `invalid_quantity`,
  `entry_date_mismatch`, `side_not_in_read`, …) y la identidad que sí se pudo leer (ENT_LAN,
  producto, descripción, cantidad, fecha, operador, tipo). La ingesta de snapshots (ticket web y
  read-attempt Android) persiste esos descartes en la misma transacción que guarda el espejo.
- Regla de ausencia refinada en `resolveDispatchUnitsFromSnapshot` y
  `resolveDispatchUnitsFromStoredSnapshots`: un descartado solo bloquea el `verified_absent` de las
  unidades con las que podría coincidir — imagen especular de `unitMatchesSeat`, campo a campo —.
  Un descartado de otro producto/cantidad/operador ya no bloquea (caso 21/12/2026: las unidades de
  #615/#616 quedaron `uncertain` todo el día por un descartado de otro producto); uno sin producto
  o cantidad legibles bloquea todo su lado; y los snapshots anteriores a la revisión 25, sin
  identidad registrada, siguen bloqueando por conteo, exactamente como antes. La garantía
  anti-duplicado no cambia en ningún caso dudoso.
- Sin cambios de API ni de clientes: las apps siguen viendo los mismos estados; con el despliegue,
  la próxima «Verificar no ERP» podrá resolver unidades bloqueadas por descartados ajenos.
- Relación con el PR #18 (retenido): la pieza de «descartados con identidad» de aquel PR queda
  supersecada por esta tabla y esta numeración (la suya era la 24, ya tomada por notificaciones);
  el resto del #18 (expiración de `armed`, trazabilidad de backfill, desbloqueo administrativo) no
  está incluido aquí.

### Backend: buzón de notificaciones por usuario (MVP, Vía 1)

- Revisión de esquema 24: tabla `user_notifications` (buzón por usuario con `source_key` UNIQUE de
  deduplicación, índices por usuario/id y usuario/leído). Migración aditiva; no se aplica a producción
  con este cambio.
- Nuevo módulo `modules/notifications` con `GET /api/notifications` (cursor `afterId` para sondeo y
  `beforeId`+`limit` para el centro de avisos), `POST /api/notifications/:id/read` y
  `POST /api/notifications/read-all`, todo con JWT y estrictamente del propio usuario.
- Los avisos se derivan con un barrido idempotente sobre `aero_dispatch_units`, agrupado por intento:
  incierto (C2, «NÃO envie de novo»), fallido (C1), incierto resuelto presente/ausente (C3/C4),
  parcial (C6, incluido el veredicto parcial de Salida sin listas por item), confirmación directa
  solo al buzón (I1), posible duplicado por exceso de asientos del espejo (C5, al autor y a los
  administradores), credencial ERP sin configurar (I2, máximo uno por día de planta), cambio de
  contraseña pendiente (I3) y resumen del día de planta anterior (S3).

### Android: notificaciones del buzón (MVP, Vía 1)

- Cliente del buzón escrito a mano en `network/NotificationsApi.kt` con DTO `@Serializable` propios,
  siguiendo el patrón de `MassasApi`/`SalidaApi`. Elección documentada: NO se regenera el cliente
  generado de `packages/android/contract/` para estos tres endpoints (la regeneración queda como
  paso separado; ver la nota al final).
- Sondeo con WorkManager: trabajo periódico de 15 min con red conectada y backoff exponencial,
  más sondeo inmediato al abrir la app y tras iniciar sesión. Cursor, caché del centro, diferidos,
  recordatorios y permiso persistidos por usuario con el namespace de la Fase 3 (`UserLocalState`).
- Canales: «Erros e pendências do ERP» (alta, sonido+vibración) y «Confirmações» (baja, silencioso),
  creados al arrancar. Permiso `POST_NOTIFICATIONS` pedido una sola vez tras iniciar sesión, con
  explicación previa en `AppAlertDialog`; si se deniega, el centro de avisos sigue funcionando y
  se puede pedir de nuevo desde ahí.
- Política pura y testeable (`NotificationPolicy`, patrón `UpdateDetector`): severidad→canal,
  agrupación por `attemptId` (una notificación por intento, la segunda la sustituye), horas de
  silencio 22:00–06:00 America/Sao_Paulo (las alertas se difieren y se publican al salir de la
  franja, excepto `possible_duplicate`, que se publica siempre) y recordatorio silencioso de
  incierto sin leer con ≥4 h, una sola vez por aviso.
- Centro de avisos: campana con contador de no leídos en la cabecera, lista paginada por `beforeId`,
  estado leído/no leído, recarga, «marcar todos como lidos» y navegación al registro (lado E → día
  de Massas del `movementDate`; lado S → histórico de Saída; el lanzamiento/movimiento exacto no es
  direccionable con la navegación actual, que es por día/módulo). Textos en pt-BR y es.
- I4: cuando el chequeo de actualización existente detecta una versión nueva, se publica además
  una notificación silenciosa, una por versión.
- Nota de contrato: el paso `check-android-contract-types` de `make ci-android` ya fallaba en la
  base de esta rama — el backend publicó los endpoints en OpenAPI sin regenerar
  `packages/android/contract/` (faltan solo los tipos `Notification*`) — y sigue fallando igual con
  este cambio, que no toca ni el contrato ni el cliente generado. La suite JVM (1838 tests) y los
  builds debug y release pasan.

## [0.8.14]

### Contrato Android de exportación

- La exportación del pie de foto declara `captions` como parámetro de consulta en Retrofit y OpenAPI.
  Conserva `captions=1` al compartir con foto y la exportación normal sigue sin ese parámetro.

### Mejoras del APK interno

- Se conserva el actualizador y se verifica paquete, firma y versión antes de pedir a Android que instale.
- Se aclara el aviso de seguridad en portugués y español, se mejora el contraste de WhatsApp y se identifican las fotos.

### Correcciones web

- La prueba de sincronización del ERP usa el día de São Paulo que devuelve la API, no una fecha fija.
- Un trabajador puede adjuntar fotos al informe de hoy aunque no pueda editar el formulario. El adjunto se guarda
  por separado; no habilita guardar el informe ni borrar fotos de otro autor desde esa pantalla.

### Validación y dependencias

- Las tres skills de auditoría móvil están incluidas y fijadas a una revisión concreta.
- Se actualizaron DOMPurify, i18next y React Router para resolver los avisos de la auditoría de dependencias.

## [Unreleased]

### Documentación en español

- README completo en español neutro, con capturas y videos de demostración con datos ficticios (web en PC, web en
  iPhone y Android en emulador, sin flujos de lanzamiento ni ERP), flujo de trabajo y arquitectura en Mermaid,
  roles y dispositivos reales de planta y límites honestos: el módulo Estoque no está operativo.
- Documentación vigente revisada contra `main`: notas técnicas de paquetes y de la guarda F3 traducidas, esquema
  y estado actualizados en arquitectura, PRD y calculadoras, índice de `docs/` completado y discrepancias de
  releases corregidas (hash real de 0.8.6, repositorio anterior para v0.7.0–v0.7.3, encabezados 0.8.6–0.8.9 y
  estado del canal interno sin datos que caduquen). Sin cambios de código de producto.

### Correcciones web: acciones de las tarjetas Admin en el teléfono

- Las tarjetas de Funcionários ya no dibujan Editar, Ativar/Desativar, «Redefinir credencial ERP»
  y Excluir en una sola fila con las etiquetas pisándose. La fila era un `flex` sin `wrap`, cada
  botón lleva `whitespace-nowrap` y el `overflow-wrap: anywhere` de la celda bajaba su min-content,
  así que el flex podía encoger los botones por debajo de su texto (medido en 390px: 149px de texto
  en una caja de 109px). Categorias, Tarefas, Motoristas y Veículos compartían exactamente esa
  estructura, así que la corrección es del patrón completo: en el teléfono todas las acciones de
  tarjeta Admin usan una rejilla de dos columnas con botones de 48px y texto entero, la credencial
  ERP a todo el ancho y Excluir solo debajo, separado. Escritorio sin cambios.
- E2E nuevo de geometría real (cajas de botón y de texto, sin solapes ni desplazamiento horizontal)
  para todas esas tarjetas y Auditoria en 390/430px en portugués y en español, con activo/inactivo
  y con ERP y sin él, más la tabla en 1440px. Android no se tocó: sus usuarios ya usan `FlowRow` y
  el texto puede partirse.

### Correcciones web: barras de lanzamiento en el teléfono

- La barra de Massas y la de Salida ya no quedan flotando en mitad de la lista en Safari iPhone:
  eran `sticky` dentro del contenedor de scroll y su offset sumaba el padding de ese contenedor,
  así que quedaban 103px por encima de la navegación diaria, con productos viéndose en el hueco.
  Ahora son fijas justo encima de esa navegación, con una sola altura compartida
  (`--daily-nav-height`), el área segura contada una vez, botón de 48px y sitio al final del
  scroll para que el último producto no quede tapado, con y sin motivo de deshabilitado.
- La barra de guardar de Relatórios y de su edición usa la misma ancla (antes dejaba 7px de hueco
  y repetía el área segura), y el scroll deja de perder su padding desde 768px: en tablet, con la
  navegación todavía visible, el final del contenido quedaba bajo ella. Escritorio sin cambios.
- E2E nuevo que mide la geometría real tras scrollear en 390, 430, 640, 800 y 1440px, en portugués
  y en español, en vez de asertar clases. Android no se tocó: sus barras viven en el flujo de la
  columna, fuera del scroll, y no tienen el defecto.

### Diseño D4 web: i18n, iconografía y formularios

- Español neutro con «tú» en toda la web (sin voseo ni usted mezclado) y sin restos en
  portugués dentro del español («Salida / Baja», «Calculadora de inventario», «Probar
  conexión ERP») ni en inglés: el título de la pestaña y el `lang` del documento siguen
  el idioma activo. Plurales correctos (1 registro, 1 caja, 1 asiento).
- Emojis de interfaz reemplazados por iconos Lucide consistentes en Dashboard,
  Relatórios y Compartilhar; el Dashboard ya no duplica «Enviar por WhatsApp» en la
  tarjeta de cargamento. Los mensajes de WhatsApp conservan su formato.
- Mostrar/ocultar contraseña en login, cambio de contraseña temporal, registro/reset
  de operario, perfil y credenciales ERP, con un solo componente y objetivo de 44 px.
- Paginación oculta con 0 registros, chip del día sin duplicar el filtro, búsqueda en
  las listas de Admin, progreso por secciones en el informe, labels de WhatsApp
  asociados y a 14 px, columna de cajas de Assaí nunca vacía y botones Adicionar/Resetar
  de la calculadora de stock solo cuando aplican. Estoque sigue degradado y no operativo.

### Diseño D4: consistencia Android (sobre D3, solo Android)

- Idioma: turno y crédito del desarrollador traducidos, mes del histórico en el idioma de la
  app, «fleteros»/«Check» fuera del portugués, claves de detalle de auditoría traducidas y
  voseo fuera del español (tú neutro). Nombres de tareas Admin en el idioma de la app.
- Plurales con `<plurals>` (1 registro, 1 seleccionado, 1 producto, 1 lectura, mercaderías)
  y paginación/compartir ocultos sin datos; vacío único en Massas y Salida.
- Iconografía sin emojis de UI en dashboard, diálogos, turno e histórico; un solo icono de
  histórico, Saída y Estoque distintos en el drawer y drawer en la paleta cálida.
- Mostrar/Ocultar contraseña en registro, cambio obligatorio y perfil, con el mismo
  componente del login. Búsqueda sin acentos en las listas Admin.
- Relatório con contador de secciones/tareas completadas, avance por sección, temperaturas
  en °C y error que nombra cuántas secciones deben lecturas. Filtros de Salida con acento.
- Estoque no operativo intacto; sin cambios web ni backend.

### Diseño D2: usabilidad diaria web y Android (sobre D1)

- Piso táctil: 44 px en controles diarios web a 390 px (enlaces, filas checkbox/radio/switch,
  pestañas Admin, días Assaí, cerrar Ayuda, borrar foto) y 48 dp en Android vía LocalMinimumInteractiveComponentSize (chips de filtro/histórico, radios, switches, botones).
- Tablas Admin/Auditoría web como tarjetas en móvil: acciones siempre visibles, sin scroll
  horizontal escondido.
- Barras inferiores de Lançamento/Saída con safe-area y padding de contenido en web y Android;
  no tapan la última fila ni quedan bajo la navegación diaria.
- Deshabilitados legibles (gris con texto oscuro, sin opacidad pálida) y motivo visible junto a
  Lanzar/WhatsApp cuando falta cantidad o datos, en pt/es.
- Navegación diaria directa: barra inferior móvil web y Android con Dashboard, Relatórios,
  Horários, Massas y Saída; menú/cajón agrupado en Operaciones, Históricos, Herramientas y
  Administración. Estoque sigue solo para el administrador, fuera de Operaciones y rotulado
  «não operativo / no operativo». Sin cambios de rutas ni roles.

### Diseño D1 Android: seguridad y verdad en pantalla

- El trabajador queda en **solo lectura real** en el Panel Admin de Android: Tareas y Conductores ya no
  ofrecen crear/editar (ni lo propio) y el ViewModel rechaza el guardado; el alta rápida de fletero en
  Horários sigue disponible fuera del panel.
- El contador de Horários rotula su ventana horaria («na hora» / «en la hora»): cuenta fleteros hasta
  59 minutos a cada lado, como la web, así un slot vacío junto a uno ocupado ya no parece un error.
- Salida `failed`/`partial` muestra panel con motivo y última tentativa, estado propio «Falha no envio»
  y acción segura: verificar en el ERP antes de reenviar; sin ausencia probada no hay reenvío ciego.
- Sin `buildNumber` comparable, la actualización de la misma versión es un aviso descartable y no bloquea
  la app; el bloqueo queda para versión mayor o `buildNumber` mayor comprobable.
- Con el sistema en modo oscuro, los iconos de la barra de estado siguen visibles sobre el tema claro.

- Un registro ya lanzado/conciliado en el ERP ya no muestra «Excluir» ni editar normales
  en web ni Android (Masas y Salida): solo el desbloqueo administrativo explícito con
  motivo auditado para Administrador. Foto y compartir de Salida siguen permitidos y el
  backend sigue rechazando editar/borrar sin override (`409 erp.locked`).

### Credencial ERP colocada por el Administrador

- En **Administración → Editar usuario**, el Administrador ve si la credencial Aero32 del
  trabajador está configurada y puede colocarla, cambiarla, probarla con **Testar conexão ERP**
  o borrarla tras reautenticarse con su contraseña de cuenta. Se guarda cifrada en el vault del
  trabajador; la senha guardada nunca se muestra ni entra en auditoría/logs.
- Android recibe la credencial propia al login y al sincronizar la pantalla de integración, la
  guarda cifrada local en el namespace del usuario y reemplaza/limpia la anterior si el admin la
  cambia o borra. El trabajador sigue pudiendo configurar, editar, probar y borrar la suya; desde
  Android ese cambio también se guarda en su vault servidor.

- El reset de la credencial ERP desde la tabla de trabajadores y su borrado desde Editar
  usuario ya no usan los diálogos del navegador (`window.confirm`/`window.prompt`, que en el
  iPhone mostraban la contraseña del administrador en claro): confirman en un diálogo propio
  con la contraseña enmascarada, error inline sin cerrar y textos en portugués y español.

### Histórico de Salida: verificar solo salidas y enviar tras ausencia probada

- Verificar un movimiento de Salida en web y Android lee solo el lado **S** del ERP; asientos
  ilegibles de entradas ya no bloquean probar que una salida no entró (caso #66, verificación
  E+S con `skipped=5`). Los descartados se atribuyen por lado y una lectura incompleta del lado
  S sigue sin probar ausencia.
- Las unidades inciertas creadas por backfill se resuelven contra snapshots completos ya
  guardados del mismo día/lado: asiento coincidente concilia sin reenviar; sin asiento y con
  lectura completa posterior pasa a `verified_absent`. El DTO expone
  `erp_verified_absent_item_ids` y web/Android muestran un solo panel claro con botón a ancho
  completo **Enviar ao ERP** para el mismo movimiento, sin duplicar el aviso incierto.

### Fase 4: DB/recovery/reporte único, un solo mensaje Masas, credencial ERP propia, Testar conexão y foto visual de Salida

- **Migración 22**: índice único parcial `uq_reports_active_date_turno` sobre
  `reports(report_date, turno) WHERE is_active = 1`: un solo reporte activo por día/turno, con la
  historia inactiva repetida permitida. Si ya existen duplicados activos, la migración se niega
  (`refused`, sin escribir ni borrar/desactivar nada) y nombra fecha/turno e IDs para resolverlos a
  mano antes de reintentar. Crear/reactivar hacia un turno ya activo responde 400 accionable en vez
  de 500. La misma migración normaliza la deriva legacy que producción traía en la revisión 21 y que
  bloqueó el primer despliegue de la Fase 4: dropea solo los siete índices planos conocidos que
  `schema.sql` no declara (verificados no únicos en el snapshot de backup aprobado) y reconstruye
  `massa_launch_dispatches` con la FK `user_id REFERENCES users(id)` que la revisión 16 no creó,
  preservando filas y `attempt_id`. Un índice homónimo con otra definición o un claim huérfano se
  niega sin escribir ni borrar nada; el resto de la validación de forma queda intacta.
- **Anti-duplicado por timeout/incertidumbre ERP (casos #546 y Salida #66)**: migración **23**
  crea `aero_dispatch_units`, una fila durable por cuerpo ERP (grupo de Masas o item de Salida),
  porque el ticket canjeado sin resultado se purga a los 15 minutos y el claim vence a los 10:
  derivar la incertidumbre de esas tablas era exactamente el hueco que duplicó #546
  (ENT_LAN 36869 y 36871). Tras un canje/envío con desenlace incierto (timeout, resultado
  perdido, HTTP 5xx/408, respuesta ilegible o deadlock SQLSTATE -913), la fila/item queda
  `uncertain` y el backend rechaza todo ticket/claim nuevo con 409 `AERO_BRIDGE_UNCERTAIN` /
  `SALIDA_ERP_UNCERTAIN` hasta verificar el espejo con una lectura posterior del día/lado
  correcto: si encuentra el asiento concilia sin reenviar, si una lectura completa (sin
  asientos descartados) no lo encuentra pasa a `verified_absent`, vence el claim en el acto y
  permite relanzar el mismo movimiento sin esperar el TTL (caso #66: deadlock -913 con
  auto-lectura sin asiento). Sin lectura que lo resuelva sigue bloqueado con acción
  **Verificar** en web y Android (pt/es); el mensaje de deadlock distingue «el host respondió y
  el ERP rechazó por deadlock» de «host inalcanzable». En lote parcial solo bloquean las filas
  inciertas: el veredicto Salida por item (`sentItemIds`/`failedItemIds`/`uncertainItemIds`)
  deja reintentar el fallido cierto sin esperar a los demás. Android clasifica 5xx/408,
  respuesta sin `success` y deadlock como inciertos (antes un 5xx podía liberar el claim y
  duplicar) y auto-lee tras incertidumbre. El backfill 22→23 reconstruye unidades desde
  tickets canjeados y claims huérfanos, reconciliando contra asientos del espejo posteriores
  al intento; nunca declara ausente desde el espejo acumulado. Despliegue: parar la API,
  backup aprobado, `db:migrate` 21→23, confirmar `verdict: current` en revisión 23 con
  **29 tablas**, revisar las filas inciertas que el backfill deje bloqueadas (verificar, no
  reenviar) y recién arrancar; publicar el APK nuevo después del backend. Rollback: restaurar
  el backup previo y la imagen anterior; nunca binario viejo contra DB23 ni bajar
  `user_version` a mano.
- **Validación real de esquema**: `current` ya no mira solo nombres de tablas. En la revisión
  soportada se compara la forma semántica contra `schema.sql` (columnas con tipo/nulabilidad/default/PK,
  FK, CHECK e índices con unicidad/parcialidad/predicado) y se exige `foreign_key_check` limpio; una
  columna o índice ausente, o una fila que viola una FK, clasifica `incompatible`. La deriva de forma
  solo se juzga en la revisión soportada, para no bloquear migraciones de bases viejas.
- **Restore recovery atómico**: el set se verifica en su lugar antes de tocar el destino
  (manifiesto sin rutas que escapen, inventario exacto de assets, checksums, integridad SQLite y FK);
  la DB/assets restaurados se preparan junto al destino y se verifican; el destino actual se respalda
  en `pre-restore-<timestamp>-<set>` junto a la DB (copia SQLite consistente + assets, verificada) y el
  intercambio es por rename conservando los originales hasta que el destino restaurado verifica. Si
  algo falla, los originales vuelven y el destino queda intacto; el resultado nombra
  `preRestoreBackupPath`. La verificación aislada también prepara en staging y renombra: un fallo no
  deja un target parcial. Capturar un set que no verifica lo elimina en vez de dejar un manifiesto
  confiable.
- **Un solo mensaje al volver de Scriptable en Masas web**: el retorno compuesto
  `{launch, read}` abría dos diálogos de éxito apilados (lectura y lanzamiento). Ahora la auto-lectura
  se pliega en el único diálogo del lanzamiento, con su línea de lectura/conciliación; un parcial o
  error de lanzamiento conserva su tono y reintento, y una lectura que no se pudo confirmar degrada el
  éxito a aviso y rearma la auto-lectura al cerrar. La lectura pura `movimentos` sigue con su diálogo
  propio. Sin cambio de contrato API ni de Scriptable.
- **Credencial ERP propia por trabajador**: cada trabajador tiene su propio usuario/senha Aero32.
  La Fase 3 solo dejaba cambiarla a un Administrador, así que Jaime (#543) creó el lanzamiento y
  no pudo despacharlo. Ahora cada cuenta configura/cambia/borra solo la suya en Android y en el
  cofre web, tras reautenticarse con su contraseña de Trindade; queda cifrada/no revelable,
  namespaced por usuario, logout borra la local sin perder trabajo debido y otro usuario no la
  hereda. El Administrador no la conoce ni la coloca: solo ve configurada/no en la lista de
  usuarios y puede resetearla sin ver el valor. Host fijado de planta. Requiere APK firmado nuevo;
  cada trabajador configura la suya en su propio teléfono tras actualizar (no comparten dispositivo; el namespace por usuario se mantiene por seguridad). #543 se envía desde
  su fila existente, sin crear otro.
- **Testar conexão ERP para todos los roles** (web y Android): prueba el usuario/senha escritos
  antes de guardar —en web efímeros cifrados en memoria con reauth, sin guardarlos— o la
  credencial guardada sin mostrarla, contra el host fijado y sin crear movimiento. Mensajes
  distinguen éxito, credencial rechazada, host/red no alcanzado y timeout; freno de 30 pruebas web / 10 Android
  por 15 minutos por cuenta/dispositivo.
- **Foto visual de Salida tras conciliar**: la foto es control visual de la empresa y viaja en el
  relatório de WhatsApp, no forma parte del ERP. Anexarla o quitarla hoy ya no responde
  `erp.locked` en claim activo, enviado, parcial ni conciliado, para dueño, trabajador o
  Administrador, con idempotencia intacta. El bloqueo ERP sigue intacto para borrar el movimiento
  y editar/borrar productos. Web y Android ofrecen anexar/quitar y compartir texto + foto tras
  conciliar.


### Fase 3: duplicados/estado/multi-viaje (backend/DB/contrato)

- **Idempotencia obligatoria en creaciones críticas**: `Idempotency-Key` (UUID) en
  `POST /api/massas-launch`, `POST /api/salida`, `POST /api/reports`,
  `POST /api/loading/schedules` y fotos de Salida/reportes. Misma clave+usuario+acción+payload
  devuelve la respuesta guardada sin duplicar; misma clave con otro payload responde
  `409 idempotency.conflict`; sin clave o no-UUID, `400 idempotency.key_required` /
  `idempotency.key_invalid`. Solo se memoriza el éxito (un rechazo corregido reintenta con la
  misma clave) y la respuesta se guarda en la misma transacción que la fila creada. Retención
  de 7 días con limpieza al arrancar y diaria. Fuera a propósito: claims/tickets/read-attempts
  (attempt de un solo uso; guardar la respuesta guardaría el ticket), `erp-result` e ingestión
  del espejo (atados al attempt), log de integración (auditoría append-only), altas
  admin/referencia (configuración corregible) y Estoque (no operativo). **Un cliente viejo sin
  la cabecera ya no puede crear** en esos endpoints.
- **Bloqueo ERP `erp.locked`**: editar/borrar Masas y borrar Salida/fotos responde
  `409 erp.locked` con `details.reasons` (`claim-active`, `erp-sent`, `erp-partial`,
  `reconciled`, `reconciled-partial`) cuando hay claim activo, veredicto enviado/parcial,
  asiento importado o conciliación por espejo —también para el Administrador—. La única salida
  es el override explícito auditado `X-Admin-Override: true` + `X-Override-Reason: <motivo>`
  (queda en `audit_logs` como `erp_lock_override` con usuario, entidad, operación y razones);
  pedirlo sin ser Administrador es `403 erp.override_forbidden` y incompleto
  `400 erp.override_reason_required`. El override no reabre días pasados ni cambia propiedad.
- **Credencial ERP solo con admin reautenticado**: `PUT`/`DELETE /api/integration/aero/settings`
  exigen Administrador + `current_password` (contraseña de cuenta actual) en el cuerpo;
  `403 auth.admin_required` / `401 auth.reauth_failed`, con límite de fallos (`429` +
  `Retry-After`). La credencial ERP nunca se devuelve y el cambio/borrado se audita sin
  secretos (`erp_vault_update`/`erp_vault_delete`). La fila sigue siendo por usuario: el
  Administrador cambia la suya y un Trabalhador ya no puede crear/cambiar/borrar la propia por
  API (una fila preexistente sigue sirviendo para tickets). Nuevo `POST /api/auth/reauth`
  `{password}` para que Android verifique admin+reauth antes de cambiar su credencial local:
  responde `{ok:true, role}` sin emitir tokens.
- **Salida multi-viaje >8 verificado**: claim de 8 items, veredicto `partial`, renovación con
  `previousAttemptId` y 3 items disjuntos (acumulado 11) sin chocar con el propio claim;
  solapar items se rechaza y el veredicto con el attempt viejo responde
  `409 SALIDA_ERP_RESULT_ATTEMPT_MISMATCH`.
- **Migración 21 aditiva**: crea `idempotency_keys`. Despliegue: parar la API, backup aprobado,
  `db:migrate` 20→21, confirmar `verdict: current` en revisión 21 con 28 tablas y recién
  arrancar. Rollback soportado: restaurar el backup previo y la imagen anterior; nunca binario
  viejo contra DB21 ni bajar `user_version` a mano.
### Fase 3 web: idempotencia, bloqueo ERP, estado por usuario y multi-viaje

- **Idempotencia y doble toque (7A)**: las creaciones críticas web (Masas, Salida, reportes y fotos,
  carga, stock, altas de Admin/ShareApp e importación de asientos) envían `Idempotency-Key` UUID por
  intención lógica —se reutiliza en reintento de la misma intención y se renueva tras éxito o cambio de
  contenido— con guardas síncronas que bloquean el segundo toque antes del primer `await`. El conflicto
  `409 idempotency.*` se muestra con frase veraz en pt-BR/es.
- **Bloqueo editar/borrar (8A)**: un lanzamiento de Masas o una Salida con claim activo, enviado, parcial
  o conciliado se muestra bloqueado antes de intentar; una cuenta común ve el motivo y ningún control, y
  un Administrador solo procede por confirmación explícita con motivo, que viaja en
  `X-Admin-Override: true` + `X-Override-Reason` para auditoría. Un `409 erp.locked` revelado por el
  servidor sigue el mismo flujo. Una cuenta no admin nunca envía esos headers.
- **Credencial ERP**: cambiarla o borrarla exige Administrador y reauth con la contraseña actual de la
  cuenta (`current_password` en el PUT y en el DELETE del vault); el secreto nunca se muestra ni se
  precarga y el campo de reauth nace vacío y se limpia tras cada intento. Una reauth errada
  (`401 auth.reauth_failed`) avisa en la pantalla y no cierra la sesión ni se reintenta sola.
- **Estado local por usuario (9A)**: colas, outbox, marcadores de verificación, attempts, ajustes Aero y
  preferencias sensibles viven bajo `trindade.user.<id>.<clave>`; las claves legacy compartidas se purgan
  sin migrar (sin dueño no se heredan) y al salir se limpia el estado sensible de esa cuenta. Solo se
  conserva, bajo el namespace de su dueño e invisible para otra cuenta, el trabajo debido al ERP
  (outbox de Salida, cola de Masas y pending attempts) para no perder el progreso multi-viaje ni duplicar
  asientos al reingresar.
- **Salida multi-viaje (10A)**: progreso por viaje visible (viaje actual/total, productos confirmados y
  restantes), contadores persistidos por usuario, continuar sin reenviar lo confirmado y, ante un viaje
  incierto, verificar antes de reenviar siempre: la verificación liquida el outbox (cabeza confirmada se
  descarta, ausente queda lista, a medias queda en revisión).
### Fase 3 Android: duplicados, estado por usuario y multi-viaje

- Creaciones críticas con `Idempotency-Key` por intención y guardas síncronas anti doble toque.
- Salida y Masas fail-closed: sin claim/plan confirmado no se escribe al ERP; cancelación real e
  incertidumbre persistida que obliga a verificar antes de reenviar.
- Bloqueo `erp.locked` al editar/borrar con override solo de Administrador y motivo.
- Estado local namespaced por usuario, limpieza al cerrar sesión y credencial ERP no revelable que
  exige Administrador y reautenticación para cambiarse.
- Salida de más de 8 ítems en viajes disjuntos de hasta 8 bajo un claim renovable, con progreso y
  recuperación sin reenviar lo confirmado.

### Fase 2: confianza ERP/Scriptable (backend/DB/contrato)

- **Intención discriminada sin payloads del cliente**: `POST /bridge-tickets` acepta
  `entrada`/`entrada_lote` con `launchGroups[][]`, `saida` con `movementId`+`itemIds` (1–8),
  `movimentos` con `date`+`sides` y `test` sin payload. El servidor construye los payloads
  certificados desde filas locales; `payloads` del cliente se rechaza. La respuesta y el sobre
  llevan `attemptId` del servidor y el callback `aero_attempt`.
- **Claims atados a attempt**: todo-o-nada, ids desconocidos rechazados, renovación solo con
  `previousAttemptId` del titular/Administrador (Salida: items disjuntos entre viajes parciales),
  release solo titular/Administrador con `attemptId`. Android recibe `payloadBodies` del servidor
  en `dispatch-claims`/claim de Salida, más read-attempt de auto-lectura.
- **Espejo con procedencia (migración 20)**: `aero_movement_snapshots` +
  `first/last_snapshot_id` (legacy NULL) y `aero_movement_read_attempts`. El snapshot transformado
  `POST /movements` se rechaza; web ingiere con `POST /movements/from-ticket {attemptId}` y Android
  con read-attempt + `rawResult` crudo parseado por el servidor. Asiento sin `PRO_DES` se descarta
  y se cuenta, como antes.
- **Importación `ent_lan` derivada**: solo asiento exacto de hoy, lado E y con procedencia;
  producto/cajas/operador salen del espejo y cualquier contradicción rechaza sin crear filas
  (`MASSAS_SEAT_MISMATCH`). Administrador puede importar asiento real de otro.
- **Resultado de ticket**: solo tras canje, ventana 15 minutos, inmutable en todas las acciones
  (reintento idéntico OK, distinto 409); `last-result` exige `action`+`attemptId` exactos.
- **Pins Scriptable**: origen producción exacto `https://trindademasas.duckdns.org`, callback con
  lista blanca, `ws_url` canónica `http://192.168.25.250:1453/api`, `vault_version` invalida
  tickets pendientes al guardar settings; errores antes de quemar el ticket. Dev declara
  `PUBLIC_APP_URL` y, si hace falta, `AERO_DEV_WS_URL` exacto (nunca en producción).
- **Veredicto Salida atado al claim**: `POST /api/salida/:id/erp-result` exige `attemptId`
  del claim vigente (titular o Administrador) en web y Android; sin plan, con claim liberado
  o reemplazado, o con attempt ajeno responde `409 SALIDA_ERP_RESULT_ATTEMPT_MISMATCH` sin
  escribir. Un claim vencido pero no reemplazado sí acepta el veredicto tardío del mismo día
  (el TTL gobierna la exclusividad, no la verdad del viaje). El veredicto no retrocede
  (`sent` terminal, `partial` no vuelve a `failed`) y `sent` exige que la cadena reclamada
  cubra todos los items, salvo completar tras un `partial`/`sent` previo con el subconjunto
  pendiente. Registrar no consume el claim (el viaje siguiente renueva con ese attempt) y
  los clientes registran antes de liberar. Sin plan válido Android no registra veredicto.
  Residual: el titular sigue pudiendo afirmar un desenlace falso de su propio viaje —las
  credenciales ERP son locales—; la confirmación sigue siendo el espejo conciliado.
- **Migración 20 aditiva**: parar, backup aprobado, `db:migrate` 19→20 y recién arrancar; la build
  nueva no arranca sobre DB19. Rollback soportado: restaurar backup e imagen anterior (no bajar
  `user_version` ni arrancar binario viejo contra DB20).

### Fase 2: web + Scriptable v2.3.0

- **Web declara intención, nunca payloads ERP**: Masas agrupa por producto/fecha/dueño en
  `launchGroups` (viajes de hasta 8 grupos), Salida envía `movementId`+`itemIds` por viaje con
  `previousAttemptId` solo en el viaje siguiente disjunto, movimientos `date`+`sides` y prueba
  `test`. El `attemptId` del servidor se guarda en cola/outbox/marcadores y el callback
  `aero_attempt` se valida contra el intento guardado: un viaje nunca consume el resultado de otro.
- **Espejo solo desde ticket**: tras movimientos o auto-lectura de escritura la web confirma con
  `POST /movements/from-ticket {attemptId}` (idempotente si el servidor ya ingirió) y muestra los
  conteos/descartados de la API; ya no postea snapshot transformado. Importar un asiento envía solo
  identidad (`date`, `ent_lan`, `product_code`).
- **Ticket validado antes de navegar**: ticket de 43 caracteres, `ticketUrl` exacto de producción
  (o dev declarado en build no-producción) y `attemptId` presente; si no, error accionable sin abrir
  Scriptable y liberación best-effort del claim cuando el ERP provablemente no fue llamado.
- **Colas legacy seguras**: cola Masas sin `launchIds` se descarta (la fila sigue pendiente y se
  reenvía desde el histórico); outbox Salida con payloads se migra por códigos de producto a
  `itemIds` del movimiento y, si no mapea exactamente, se rechaza sin enviar. Nunca se reenvía un
  payload guardado.
- **Puente Scriptable v2.3.0**: constantes fijadas (origen, canje, resultado, base ERP y endpoints
  por acción); antes de cualquier red exige ticket de 43 caracteres y `ticketUrl` exacto
  (`bridge_untrusted_ticket_url`, cero peticiones) y valida el sobre completo —claves exactas,
  `attemptId`, callback de lista blanca con `aero_attempt` coincidente, `resultUrl` exacto, método,
  encabezados, conteos/forma de cuerpos y `steps` espejo+lectura del lado correcto— antes del primer
  POST al ERP (`bridge_envelope_rejected`, sin incertidumbre de escritura). `allowInsecureRequest`
  solo para el ERP validado. Todo callback lleva `aero_bridge=2.3.0`; su ausencia en la web es aviso
  no bloqueante para recopiar el puente. **Un puente viejo sigue recibiendo ticket y sobre
  compatible, pero queda vulnerable hasta recopiar el código v2.3.0 manteniendo el nombre
  `Aero32Bridge`.**

### Fase 2: Android/Kotlin

- **Android declara intención, nunca payloads ERP**: Masas agrupa por producto/fecha/dueño en
  `launchGroups` (viajes de hasta 8 grupos/64 lanzamientos) contra `dispatch-claims` y Salida
  envía `itemIds` por viaje de hasta 8 contra su claim, encadenando `previousAttemptId` en el
  viaje siguiente. Los `payloadBodies`/`readBody` del servidor se ejecutan verbatim tras validar
  plan, endpoint exacto y fecha; ya no hay constructor local de payload como autoridad.
- **Fail-safe de claim/plan**: claim o plan fallido, desconocido, timeout, 403, 409 o 5xx no
  escribe al ERP en Masas ni en Salida (Salida deja de ser fail-open). Release solo con rechazo
  definitivo o cancelación antes de enviar y presentando el `attemptId`, siempre después de
  registrar el veredicto; ante incertidumbre de escritura no se libera. `sent` exige plan y
  todos sus cuerpos aceptados, y `erp-result` lleva el `attemptId` del último plan: el
  servidor solo lo acepta contra el claim vigente de su titular, así que sin plan no se
  registra veredicto alguno.
- **Espejo solo desde read-attempt**: sincronizar pide `movements/read-attempts {date,sides}`,
  ejecuta los cuerpos del servidor y devuelve el `rawResult` crudo (array E+S en orden) a
  `movements/from-read-attempt`; ya no se postea snapshot transformado. La auto-lectura de Masas
  (E) y Salida (S) usa el read-attempt del plan, sin segunda lectura, y los conteos/descartados
  son los de la API. Importar un asiento envía solo identidad (`date`, `ent_lan`).
- **Colas con attempt**: la cola Masas y el outbox Salida guardan `attemptId`/`readAttemptId` del
  último plan; el outbox Salida guarda `itemIds`, nunca payloads. Una cola legacy con payloads se
  mapea por código de producto a `itemIds` del movimiento y, si no mapea exactamente, no se envía.
- **Host ERP fijado**: en release solo la base de planta `http://192.168.25.250:1453/api` exacta
  recibe credenciales y cuerpos del servidor (debug admite además los loopbacks del emulador ya
  eximidos). Residual: las credenciales ERP siguen locales y cifradas en el dispositivo; el pin
  fija el destino, no elimina su extracción o uso local.
- **Cliente Kotlin regenerado** desde OpenAPI con el script/imagen del repo (188→216 archivos),
  sin editar el generado a mano. **Pendiente de despliegue**: APK nuevo con su `versionCode`; un
  APK viejo reclamará en formato anterior y posteará snapshot transformado, que el backend Fase 2
  rechaza, y su Salida fail-open podría intentar escribir sin plan si el backend se despliega
  antes de actualizar la app.

### Fase 1: cuentas, credenciales y sesión

- **Sin cuenta invitado**: la migración a revisión 19 borra la fila `invitado`, sus sesiones y tickets,
  anula su atribución en historiales y aborta si posee filas de negocio. La directiva usa cuentas propias;
  el nombre `invitado` queda reservado. Desplegar exige parar, backup, `db:migrate` a 19 y recién arrancar:
  la build nueva no arranca sobre una base 18.
- **Contraseñas temporales aleatorias generadas por el servidor** al crear o restablecer una cuenta, devueltas
  una sola vez, con cambio obligatorio al primer ingreso en web y Android (`must_change_password`). Las cuentas
  existentes que todavía usan la contraseña determinista derivada del login quedan marcadas para cambiarla;
  el resto no se toca. El QR de Compartir nunca lleva credenciales: apunta a la descarga/web.
- **Refresh por cookie nunca en JSON**: si la petición presenta la cookie, el token rotado viaja solo en
  `Set-Cookie`, aunque falte el encabezado de cliente web. El cliente nativo sin cookie sigue recibiéndolo en el cuerpo.
- **Estoque solo Administrador con aviso de módulo no operativo** en web y Android; su lógica interna no cambió.

### Mensajes ERP veraces y auto-lectura de Salida

- **Salida se concilia en el mismo viaje cuando el asiento aparece**: el ticket web `saida` ahora escribe en
  `saidasitem` y lee el día lado `S` en `movimentoitem`; Android hace la lectura directa equivalente tras una
  escritura completa. Si la lectura falta, falla o no encuentra asiento coincidente, se dice y queda
  **Verificar no ERP**. No se creó un estado «Confirmado por ERP» sin asiento.
- **Verificar responde por fila/movimiento**, no por conteos del día: Masas conserva la fila y Salida nombra
  productos, cantidades, operador, fecha y `ENT_LAN` cuando concilia; parciales nombran aceptados y fallidos.
- **Puente Scriptable v2.2.0**: errores estructurados con código, destino seguro, HTTP status si existe, índice
  de cuerpo, lado E/S e incertidumbre de escritura; canje de ticket y resultado no guardado ya no se disfrazan
  de Wi-Fi ni de guardado correcto. Hay que volver a copiar el código en Scriptable para recibir el detalle nuevo;
  el puente viejo sigue escribiendo en modo legacy.
- Un puente viejo que responde un solo objeto cuando se esperaban varios productos ya no marca la salida/masa
  como completa ni limpia la cola. Los códigos reales de ticket no se muestran como «expirado» salvo el caso
  que realmente es ticket vencido/usado, y la configuración faltante nombra URL, usuario o contraseña.

### Compartir con fotos: si la imagen no llega, no salta a WhatsApp

- Cuando el mensaje llevaba fotos y alguna no se podía leer, el flujo caía al «compartir sólo texto» y abría WhatsApp
  igual: el operario veía el error y el mensaje salía sin la evidencia. Ahora ese caso termina en la app, con el
  motivo («no se pudieron cargar las fotos… el mensaje no se envió») y el botón listo para reintentar.
- La lectura de cada foto tiene **20 s** de presupuesto. Antes, una conexión lenta dejaba el botón girando sin fin y
  una red que cortaba se confundía con «este mensaje no tiene fotos».
- Aplica a **Relatórios** y a **Histórico de Salida**, incluido el share de un movimiento suelto. Salida gana el aviso
  que no tenía: antes no decía nada si una foto quedaba afuera.
- Si no hay fotos, o todas se adjuntaron, el comportamiento es el de siempre: hoja nativa, o el enlace de WhatsApp.


### Rendimiento web: 61 % menos JavaScript en el primer pintado

- **El escritor de PDF salió del arranque.** `index.html` precargaba jsPDF + html2canvas (594 KB crudos / 177 KB gzip)
  en cada visita, por un import estático en la ruta de horarios y un `manualChunks` que lo ataba al entry. Ahora se
  baja sólo al exportar, y el HTML precarga nada más el grupo `vendor` (51 KB).
- **Medición en producción**: JavaScript precargado de 1,14 MB crudos (401 KB gzip) a 499 KB (156 KB gzip).
- **Un solo idioma en el arranque**: el activo se detecta antes de `init()` y el otro llega bajo demanda; el fallback
  portugués se prefetchea cuando la página queda ociosa. El montaje espera `i18nReady`, así que no se ven claves crudas.
- **Histórico de Masas agregado en SQL** (`GROUP BY` por día y producto, más una consulta para los operarios): antes
  leía una fila por lanzamiento de toda la historia para pintar la tira de fechas.
- **`GET /api/salida/history?days=N`** (1..366) y la pantalla pide 30: ya no se construyen todos los días con tres
  consultas cada uno para mostrar uno.
- **Tabla unificada**: el índice de lanzamientos se arma una vez por render en vez de recorrer el arreglo por fila;
  **contexto de sesión memoizado** para no re-renderizar el árbol.
- **gzip nivel 6** en el proxy: 200.701 B → 170.377 B en el entry (−15 %). Brotli no es posible con `nginx:alpine`,
  que no trae `ngx_brotli`.


### Build interno 8029: todo lo de Android que ya estaba en la web

- **Revisión 18** retira `massa_tablet_acks`: la conciliación manual «Já na tablet» se fue con su tabla, sus rutas y
  su campo del contrato.
- **Filtro por producto** en la tabla colectiva de Masas, junto al de trabajador.
- **«Ir para o Lançamento»** en el histórico de Masas: cierra el archivo y deja el lanzamiento en el día de hoy.
- **«Verificar no ERP»** en la tarjeta de Salida y en la fila de Masas: lee el día contra el ERP y concilia si el asiento
  aparece; si no aparece lo dice y habilita el reenvío de esa fila.
- **Fuera «Sincronizar com ERP»** de los dos históricos y la sección «Só ERP» de Salida, con su endpoint.
- **Celular de solo lectura** para el motorista de la casa.
- Mismo `versionName` público (0.8.14); sube el `versionCode` interno. Un teléfono con el 8028 lo detecta por
  `buildNumber`.


### Fuera «Já na tablet»: un lanzamiento no se concilia con la palabra del operario

- El histórico de Masas ofrecía un botón por fila que marcaba el lanzamiento como «já na tablet», y una insignia con
  ese estado. Era una conciliación manual: no le preguntaba nada al ERP. Se retiró en web y Android, con su insignia y
  su estado local.
- Quedan los dos caminos que sí verifican: **Verificar no ERP** (pregunta al ERP y concilia si el asiento aparece) y
  **Enviar ao ERP** (relanza la fila, con el reclamo para no duplicar).
- El endpoint, el campo del contrato y la tabla se retiraron también: **revisión 18** elimina `massa_tablet_acks`
  (tenía 0 filas), con sus rutas, su servicio y sus modelos. Una base 17 sigue siendo «outdated», no «incompatible».


### La verificación concilia: un asiento de otro día ya no tira la lectura

- El histórico de Salida descartaba **toda** la lectura del ERP si un solo asiento venía con otra fecha. El ERP
  devuelve el rango pedido y en los bordes trae el día vecino, así que un día que la empresa **sí** registró quedaba
  sin conciliar (caso del 11/12: el asiento 343071 existía y la tarjeta seguía en «Enviado, sin confirmación»). Ahora se
  guardan los asientos del día consultado y se cuentan los descartados.
- «Verificar no ERP» ya no puede afirmar que el ERP no registró la salida cuando la lectura **falló**. Sólo concluye
  eso una lectura que llegó y se guardó; si el viaje falló, la pantalla lo dice una sola vez.


### Fuera la confirmación manual del puente

- La tarjeta que preguntaba «¿O Scriptable abriu no iPhone e confirmou o lançamento?» con **Sincronizado** / **Falhou**
  se retira: cuando un lanzamiento no llega al ERP, la tarjeta del movimiento lo dice y ofrece **Verificar no ERP** y
  **Enviar ao ERP**. La pregunta manual confundía y pedía al operario un veredicto que no tenía.
- Se va con ella el estado de «esperando confirmación» y sus textos. El resultado del puente, cuando llega solo, se
  sigue registrando como siempre. Android no tenía esa tarjeta; ahí no cambia nada.


### «Verificar no ERP» en la tarjeta, para las salidas sin confirmación

- Una baja enviada que el espejo no muestra queda en «Enviado, sin confirmación». Ahora la tarjeta ofrece
  **Verificar no ERP**: vuelve a leer el día contra el ERP y deja que el servidor recalcule. Si el asiento aparece, la
  tarjeta pasa a «Conciliado»; si no, dice que el ERP no registró esa salida y recién entonces habilita el reenvío de
  esa fila —hoy, dueño o administrador, con el reclamo de siempre—.
- Lo mismo en la fila pendiente del histórico de Masas. En un día cerrado no se ofrece: el espejo de ayer está
  congelado (`MASSAS_HISTORY_FROZEN`) y esa regla no se toca.
- El botón no escribe ningún estado de conciliación: la regla sigue siendo una sola, la del servidor.


### Fuera el botón Sincronizar de los históricos y la sección Só ERP de Salida

- **Los históricos de Masas y de Salida ya no ofrecen "Sincronizar com ERP" ni la hora de la última lectura.** El
  botón confundía: cuando un lanzamiento no llegaba al ERP, lo que hay que reenviar sale con el **"Enviar ao ERP"** de
  esa misma fila, y el espejo se sigue leyendo al abrir el día.
- **El histórico de Salida deja de listar los asientos "Só ERP"**: esa pantalla muestra lo que lanzaron los operarios.
  Con la sección se retiró su endpoint (`GET /api/salida/erp-only`), sus esquemas y los modelos del cliente Android.
- Se conservan la tarjeta resumen del ERP, la lectura del espejo y el reenvío por fila.


### Pendiente para el próximo build de Android: volver al lanzamiento desde el histórico

- **Histórico de Masas: botón «Ir para o Lançamento» / «Ir al Lanzamiento»**, visible bajo la cabecera y de 48 dp.
  Lanzar termina en el histórico, así que ahora el camino de vuelta es un toque: cierra el archivo y deja el
  lanzamiento en el día de hoy, sin arrastrar el día pasado que se estuviera mirando.
- No se publica build: el canal sigue sirviendo el 8028. Esto entra en el próximo `versionCode`, con el filtro por
  producto y la regla del celular de los motoristas de la casa.


### El estado del ERP deja de mentir, y Só ERP aparece (build 8028, canal interno)

- **Un asiento del ERP concilia una sola baja.** El reconciliador del día repartía cada asiento entre todos los
  movimientos idénticos, así que una baja que nunca viajó se leía como «Conciliado» con el documento de otra. Ahora el
  día se recorre una vez y cada asiento se gasta una sola vez, del lanzamiento más antiguo al más nuevo.
- **«Enviado ao ERP» se reserva a lo confirmado por el ERP.** Un envío sin asiento se muestra como «Enviado, sin
  confirmación» en las dos apps, y el teléfono dejó de aceptar un `2xx` sin sobre `success` como escritura exitosa.
- **Sección «Só ERP»** en el histórico de Salida: los asientos que la empresa registró a mano se leen, sin botones,
  en web y Android.
- **El reenvío se reclama antes de escribir.** Una tabla nueva (revisión 17) y dos rutas impiden que dos pestañas o dos
  teléfonos escriban la misma salida; el reclamo se suelta cuando el viaje no llegó al ERP y vence solo a los diez
  minutos. El puente del administrador reclama también los movimientos de salida.
- **Sincronizar siempre contesta**: una lectura en curso, un espejo al día o un reporte que todavía carga terminan en
  un mensaje en lugar de en una pulsación muda.

### Filtro por producto en Masas y motoristas de la casa sin celular

- **La tabla colectiva del día filtra por producto**, además de por trabajador: «todos los trabajadores» + un producto
  muestra todas sus cajas, con subtotal y resumen sobre lo filtrado. En web y Android.
- **Un motorista de la casa no lleva celular.** El campo queda vacío y bloqueado en las dos apps, el servidor rechaza
  un teléfono con `400 ADMIN_DRIVER_PHONE_NOT_ALLOWED`, y un fletero que pasa a la casa pierde el número guardado en
  ese mismo guardado. El alta acepta `phone: null`.


### Después de lanzar, al histórico; y el reclamo que se suelta (build 8027, canal interno)

- **Android: aceptar el resultado de un lanzamiento lleva al histórico del módulo**, como ya hacía la web.
  Lançamento de Massas va a Histórico de Massas y Saída / Baixas a Histórico de Saídas. Sólo después de un
  lanzamiento: cerrar un rechazo sobre una fila existente no mueve al operador de donde está.
- **El reclamo del despacho se libera cuando el teléfono ni siquiera está en la red de la planta.** Antes la fila
  quedaba bloqueada diez minutos con el mensaje «otro dispositivo está enviando», cuando el que había fallado era el
  mismo operador. El endpoint de liberación ya existía; faltaba el test que fijara la secuencia.

### El envío al ERP deja de ser una espera muda (build 8026, canal interno)

- Mientras el envío al ERP corre, la pantalla muestra los segundos transcurridos (`Enviando al ERP… 12 s`) en lugar de un
  botón gris. La espera puede durar hasta 180 s según el tamaño del lote, y no decía nada.
- A los quince segundos aparece un aviso de que el ERP demora, con la opción de **cancelar la espera**. Cancelar no borra
  el lanzamiento ni la cola: sólo deja de esperar algo que ya está guardado.
- El guardado local se anuncia **antes** del veredicto del ERP. Antes el mensaje de éxito llegaba al final, así que
  mientras se esperaba el operario no sabía si su lanzamiento existía.
- El botón ya no puede quedar deshabilitado para siempre: un fallo inesperado se captura y el estado se libera en un
  `finally`. El reloj de progreso se cancela al terminar el viaje — sin eso quedaba una corrutina infinita por cada envío.
- Aplica a **Lançamento de Massas** y a **Saída / Baixas**, con los textos en español y portugués.

### Tanda del build 8023 (canal interno)

- **El veredicto del ERP no entra fuera del día de planta.** `POST /api/salida/:id/erp-result` responde
  `409 SALIDA_OUTSIDE_TODAY` y no escribe nada; reusa el mismo «hoy» que congela las fotos. La web y Android lo
  muestran con frase accionable y ya no anuncian un éxito que no ocurrió.
- **El reclamo que no concede deja rastro.** La auditoría registra causa, código HTTP, `claimed`/`refused` e intento;
  el teléfono manda `X-Trindade-Attempt` para poder correlacionarlo. La instrumentación no puede cambiar la respuesta:
  si el log no se puede escribir, el `409` sigue siendo `409`.
- **El teléfono poda sus capturas.** Las fotos de Salida llevan el día de planta en el nombre y se borran a los siete
  días, salvo las de un movimiento de hoy. La regla es una función pura, probada sin Android.
- **La retención del volumen retira también los temporales** de un código anterior (`.part` con nombre fijo).

### Retenciones: el disco del servidor y la caché del teléfono

- **El deploy etiqueta y poda.** `scripts/deploy.sh` levanta, etiqueta cada build con su fecha UTC y conserva tres
  imágenes por servicio; sin ese tag la imagen anterior es un `<none>` y no sirve como rollback. Después poda imágenes
  sin tag y caché de build de más de siete días. `scripts/prune-disk.sh` informa sin borrar salvo `--apply`.
- **Rollback explícito.** `scripts/rollback.sh` hace los tres pasos que a mano se olvidan: retirar el anuncio
  preparado, mover el tag de la imagen y verificar qué build anuncia la API. El preparado gana por número, así que
  volver la imagen sola no alcanza.
- **Retención de los APK preparados.** Al terminar cada preparación, la API conserva el build anunciado, los cinco más
  nuevos y cualquier archivo que un marcador conservado nombre; borra el resto con más de 30 días y los `.part` que
  dejó un código anterior. Cada borrado queda en el log.
- **El teléfono también poda.** Las capturas de Salida llevan el día de planta en el nombre y se borran a los siete
  días, salvo las de un movimiento de hoy. La regla es una función pura, probada sin Android.

### Canal interno del APK: publicar desde el CI y preparar desde la web

- El CI publica en **cada** build un release de tag `internal` (prerelease) con tres assets de nombre fijo:
  `trindade.apk`, `trindade.apk.sha256` y `build.json` —este último con la versión, el `versionCode` leído del propio
  APK, el hash y el tamaño.
- `POST /api/app/prepare-apk` (sólo Administrador) lee ese canal, exige los tres assets, verifica **los dos** hashes
  contra los bytes y exige que el `versionCode` del APK coincida con el `build.json`. Sólo entonces publica.
- Publicar es **irreversible**: ningún camino de error borra un binario publicado. Un fallo del anuncio deja el
  archivo y mantiene la versión servida anterior, diciéndolo con esas palabras.
- El anuncio es **monótono**: gana el build más alto que valide, venga de un marcador `prepared-<build>.json`, del
  sidecar heredado o del binario empaquetado en la imagen. Un anuncio tardío de un build menor no puede taparlo.
- Lo preparado vive en el volumen `trindade_prepared_apk` y **sobrevive a los despliegues** y a los reinicios.
- La web y Android traducen cada rechazo por su código; nunca muestran el mensaje en inglés del servidor.

### Reemplazo interno del APK, build 8021

Mismo `versionName` `0.8.13`, `versionCode` 8021. El binario se sirve por `/api/app/download-apk` y los teléfonos
con 8020 o anterior lo ven como actualización.

- **Histórico de Masas queda con una sola sección de producción.** «Produção do dia» y «Lançamentos Individuais»
  eran la misma lista dos veces —`massasUnifiedRows` emite una fila por registro—, una con las acciones del ERP y
  otra con editar y borrar. Ahora cada fila lleva todas sus acciones, en web y en Android, y el filtro por
  trabajador gobierna la tabla del día.
- **Un solo reclamo de despacho.** El ViewModel reclamaba y el despachador volvía a reclamar el mismo
  lanzamiento: el segundo reclamo se rechazaba a sí mismo y el envío no llegaba al ERP mientras la pantalla
  culpaba a «outro dispositivo». El despachador es ahora la única puerta, y el reclamo sólo se libera cuando el
  ERP contestó con un código HTTP (una respuesta perdida deja el reclamo para que expire antes que arriesgar un
  duplicado).
- **El relatório se comparte con el pie de foto en Android.** El teléfono caía al texto completo —con la lista de
  URL de las fotos— cuando la descarga fallaba. Ahora manda siempre el pie que arma el servidor y avisa cuando la
  imagen no se adjuntó. La web conserva la lista `📸 *FOTOS:*` como guarda, porque Safari en iPhone no garantiza
  adjuntar el archivo, e intenta la imagen cuando puede.
- **Compartir App reutiliza una cuenta existente.** En la web, el modo «crear» con un usuario que ya existe deja de
  rechazarlo: guarda la contraseña derivada y comparte, como ya hacía Android. Sólo aplica a trabajadores activos.

### Filtro por trabajador y tope de fotos (build interno posterior a 8020)

- **El filtro por trabajador vive donde gobierna.** En Histórico de Masas filtraba las dos tablas desde el pase
  anterior, pero se dibujaba dentro de «Lançamentos Individuais»: elegir un operario y ver arriba el día entero
  parecía un filtro roto. Los chips y el subtotal del operario pasan arriba, en la sección de «Produção do dia»,
  en web (`MassasCollectiveTable.tsx`) y en Android (`MassasLaunchScreen.kt`).
- **Tres fotos por movimiento, garantizadas al guardar.** El tope era un conteo seguido de un `INSERT` con una
  escritura de archivo en el medio: dos altas simultáneas podían contar dos, pasar las dos, y dejar cuatro. El
  conteo y el alta comparten ahora una transacción en `saveSalidaPhoto`, y la ruta responde `409 PHOTO_LIMIT` con el
  archivo ya borrado cuando la negativa viene del almacenamiento.

### Correcciones posteriores a 0.8.13 (reemplazo interno del APK, build 8019)

No hay release nueva: el binario se reemplaza en el mismo `versionName` `0.8.13` con un `versionCode` mayor, para
que los teléfonos instalados vean la actualización.

- **Fotos de Salida: son del turno, no del operario.** Cualquier cuenta con sesión adjunta y borra fotos de un
  movimiento **de hoy**, lo haya lanzado o no; el servidor responde `409 SALIDA_HISTORY_FROZEN` fuera del día del
  movimiento. Android y web dejan de exigir propiedad para la cámara y el borrado (`SalidaHistoryScreen.kt`,
  `SalidaMovementCard.tsx`, `SalidaHistoryPage.tsx`). El envío al ERP conserva su regla: el operario manda lo suyo,
  el Administrador manda lo de todos.
- **Identidad de sesión en Android**: una sesión guardada por una versión anterior no traía el nombre con el que
  se abrió, y sin él la pantalla no reconocía las bajas propias: «Reenviar» desaparecía justo en los movimientos
  del trabajador que las lanzó. Ahora se completa una vez contra `GET /api/auth/me` y se vuelve a leer
  (`AuthRepository.hydrateSessionIdentity`, `MainActivity.kt`).
- **Fotos de Relatório: la regla del día, no la ventana de edición.** Cualquier cuenta con sesión adjunta y borra
  fotos de un reporte **de hoy**, lo haya escrito o no; otro día responde `409`. Android y web dejan de esconder la
  sección de fotos detrás de `readOnly`/`canEdit`, que sigue gobernando el formulario
  (`reports.routes.ts`, `reports.lifecycle.service.ts`, `ReportDetailViewModel`, `ReportEditViewModel`,
  `ReportEditPage`).
- **Propiedad del envío al ERP, decidida por la base y no por un texto.** El ticket del puente declara
  `launchIds`/`movementIds` y el servidor decide con ellos; antes la guarda leía la observación `Trindade #id`, que
  el cliente podía omitir, y el ticket de una baja nunca la llevaba. Un Administrador conserva la facultad de
  reenviar lo de cualquiera; un operario, la de reenviar lo suyo.
- **Lo que el ERP ya registró no se deshace.** `POST /salida/:id/erp-result` no acepta `sent → failed`, el
  borrado de un movimiento de otro día responde `409`, y con eso deja de existir el camino que permitía borrar un
  documento confirmado.
- **Android ya no cierra la app al abrir Salida sin backend**: el catálogo se pide dentro de la misma guarda que el
  día y el historial.
- **La cola del teléfono no despacha trabajo ajeno**: un item con dueño sólo lo drena su dueño y uno sin dueño se
  compara por el operario que firma el asiento; antes cualquier tablet mandaba las cajas de otro al abrir el día.
- **Web: la cola se fusiona al enviar una fila** (antes se pisaba y lo pendiente de un lote parcial se perdía), un
  viaje de Salida sin respuesta vuelve a ofrecer «Reenviar» pasados tres minutos, el Administrador ve las bajas de
  todos, y los reenvíos que no hacían nada ahora dicen por qué.
- **Un lanzamiento no se despacha dos veces.** Migración 16 con `massa_launch_dispatches`: el despacho se reclama
  una vez por fila, con vencimiento, y un lanzamiento que ya tiene `ent_lan` se rechaza como enviado. El puente
  responde `409 AERO_BRIDGE_ALREADY_SENT` / `AERO_BRIDGE_IN_FLIGHT`, y Android reclama antes de escribir directo en
  el ERP (`POST /api/integration/aero/dispatch-claims`), que era el camino que quedaba abierto entre un teléfono y
  la web. La causa fue medida: el lanzamiento 274 entró dos veces el 2026-11-30, a las 17:39 desde el teléfono de
  su dueño y a las 21:03 desde la web de un Administrador, con `200` las dos.
- **El filtro por trabajador del histórico de Masas gobierna todo el módulo.** Los chips se aplicaban sólo a la
  sección de abajo; la tabla «Produção do dia» mostraba el día entero aunque se eligiera un operario.
- **El relatório se comparte como foto con el texto de pie.** El cuerpo del share pide `?captions=1` para no llevar
  la lista de enlaces de las fotos —era la que hacía que WhatsApp mostrara una vista previa del dominio— y un share
  que falla después de abrir la hoja ya no cae en un segundo share del texto, que partía el mensaje en dos burbujas.
- **«Sincronizar» en el Histórico de Salida ahora manda lo pendiente.** Antes sólo leía el espejo del ERP: el botón
  decía sincronizar y las bajas quedaban en «Pendente» sin aviso. Ahora lee el espejo y además reenvía las bajas que
  esa cuenta puede reenviar, informando cuántas salieron y cuántas quedaron (`SalidaViewModel.syncSalidaDay`).


---

## [0.8.13] — 2026-11-29

### Release de correcciones de la auditoría (0.8.13, build 8018)

Sólo correcciones: no hay funciones nuevas. Cada hallazgo de las tres fases de auditoría y de la segunda pasada
Android quedó remediado con su prueba.

- **Propiedad de los lanzamientos manuales (web y API)**: un operario ya no puede nombrar a otro en un lanzamiento
  manual; sólo un Administrador puede hacerlo (`403 MASSAS_FORBIDDEN`). El puente de tickets valida los `launchIds`
  leídos de la observación contra el dueño (`403 AERO_BRIDGE_FORBIDDEN`), con un test de contrato que falla si el
  formato de `Trindade #id` cambia y el guard quedaría abierto en silencio.
- **Escritura del espejo del ERP auditada**: el camino feliz de `POST /integration/aero/movements` deja auditoría con
  usuario, cliente, fecha y asientos, y una escritura fallida ya no se reporta como éxito.
- **«Já na tablet» en el servidor**: migración 15 con `massa_tablet_acks`, `tablet_acked` en el día y
  `POST`/`DELETE /massas-launch/:id/tablet-ack` con dueño o Administrador; un día cerrado responde 409. Web y Android
  leen y escriben el ack del servidor en vez de guardarlo en el dispositivo.
- **Cola del ERP por cuenta**: `AeroQueueItem.ownerUserId`; el drenaje automático y `retryPendingLaunches` saltean
  los items de otra cuenta en vez de enviarlos a nombre del operario equivocado.
- **Massas y espejo**: la web descarta una respuesta vieja del espejo (token de secuencia) y no deja que un asiento de
  otro día se lea como el día en curso (`other_day=N` en la auditoría); Android ignora un `catch` que antes dibujaba
  un snapshot fantasma.
- **Estoque**: contar ayer es sólo lectura (`409 STOCK_HISTORY_FROZEN`) y una fecha futura se rechaza
  (`400 STOCK_FUTURE_DATE`); `boxes_added` es entero positivo; las claves i18n de auditoría y sus filtros existen.
- **Contrato y permisos**: 409 declarado en OpenAPI para `PUT`/`DELETE /massas-launch/:id`; el Administrador puede
  subir y borrar una foto suelta de un movimiento ajeno, como ya podía con el movimiento entero.
- **Relatório Android**: cargar otro informe limpia las fotos pendientes (la evidencia de un turno ya no se sube al
  informe de otro) y las fotos que el servidor no aceptó se informan en pantalla en vez de darse por enviadas.
  Copiar una foto de la galería corre fuera del hilo principal, los temporales se borran al comprimir, una foto
  ilegible responde con mensaje, el texto de export y el error del ERP se limpian al cambiar de informe, la pantalla
  sobrevive una rotación y las miniaturas se decodifican muestreadas (`inSampleSize`), que era obligatorio porque el
  backend sirve el original de hasta 5 MB.
- **Pruebas**: el test de arranque con instalación existente deja que el sistema elija el puerto y espera la línea
  real de `listen` con 30 s de plazo, en lugar de elegir un número por pid y esperar 2,5 s: fallaba con `0 !== 200`
  bajo la suite completa y pasaba aislado.
- **CI**: el generador de OpenAPI se baja del espejo de Google con caché (los 429 de Maven Central teñían la lane de
  Android), Robolectric apunta al mismo espejo, y la release consulta el binario en VirusTotal por hash, sin subirlo y
  sin bloquear la publicación.

## [0.8.12] — 2026-11-27

### Compartir fotos por WhatsApp, selector dual cámara/galería y paridad UI en Android (0.8.12, build 8017)

- **Relatório e Histórico de Salida (WhatsApp con fotos)**: `AndroidShareManager` arma `ACTION_SEND` con imagen individual (`EXTRA_STREAM`) o `ACTION_SEND_MULTIPLE` con `ClipData` completo para adjuntar las fotos junto al mensaje en WhatsApp, descargadas vía `HttpReportPhotoFiles` en `cacheDir/exports/share-photos` con fallback autenticado restringido al origen `/api/` del backend y sin redirección ni fuga de JWT. `PhotoThumbnails` usa únicamente el loader seguro cuando está presente.
- **Selector reutilizable Cámara + Galería (`PhotoSourceChooser`)**: Relatório (detalle, creación y edición) reutiliza el diálogo compartido con cámara (`TakePicture` por `FileProvider`) y galería, además de esperar la subida de fotos pendientes (`uploadPendingPhotos`) y validar `MAX_PHOTO_BYTES` antes de cerrar creación o edición.
- **Módulo Compartir**: reemplaza mensajes inline al registrar operarios o fallar la descarga del APK por `ActionResultDialog`, protege la apertura de WhatsApp con `openExternalUri`, actualiza la versión compartida desde `latestRelease`/`BuildConfig` (sin `v0.5.0` fijo), filtra operarios existentes activos no administradores y valida/sincroniza contraseñas temporales con `PATCH /api/admin/users/:id` según `PasswordPolicy`.
- **Calculadoras Assaí, Stock, Histórico y Masas**: elimina los carteles e indicadores `"Abrindo a conversa…"` / `"Abrindo o e-mail…"` / `"Abrindo WhatsApp…"`, protege todos los `startActivity` externos con `openExternalUri` + diálogo modal de error, unifica feedback modal/copia en `ReportDetailScreen`, evita duplicación modal+inline en `TimeSlotsAdminScreen` y localiza etiquetas en `ReportForm`, `MassasHistoryScreen` y `SalidaHistoryScreen`.

## [0.8.11] — 2026-11-26

### Resiliencia en envíos múltiples al ERP y reparación de codificación de textos ERP (0.8.11, build 8016)

- **Puente Scriptable (`Aero32Bridge`)**: el catálogo de fallos por ítem en un lote ahora se serializa como JSON válido
  para que los envíos con múltiples productos devuelvan errores estructurados sin romper el callback hacia la web.
- **Lanzamiento de Masas (Web y Android)**: la web restaura las filas `inFlight` al recibir error de puente o transporte
  y deduplica callbacks repetidos; Android pre-encola todos los productos del lote con el estado pendiente antes del
  primer envío, escala el timeout por tamaño de lote (`min(25_000 + (n - 1) * 10_000, 180_000) ms`) y corta el resto del
  bucle ante un error de transporte sin dejar filas perdidas.
- **Salida / Baixas (Web y Android)**: el histórico web conserva la acción de reenvío cuando hay múltiples viajes
  o estado de error; Android indexa su cola por clave de movimiento y persiste estados parciales si ocurre timeout.
- **Textos ERP con mojibake**: backend, web y Android reparan secuencias UTF-8 mal decodificadas como Latin-1/Windows-1252
  (por ejemplo `AÃ‡UCAR` / `AÇUCAR`, `PÃƒO` / `PÃO`, `JOÃƒO` / `JOÃO`) al ingerir, listar, generar comprobantes o emitir
  reportes en Masas, Salida y espejo ERP.

## [0.8.10] — 2026-11-25

### Histórico de Salida Android: compartir una baja con sus fotos y tirar la foto desde la app (0.8.10, build 8015)

- **Compartir una baja suelta**: el botón de la tarjeta ahora arma el texto de esa baja con la tabla de
  abreviaturas y adjunta sus fotos -- descargadas a la caché -- en la hoja del sistema, igual que la web. Antes
  llamaba a `wa.me` con el texto y el callback que debía abrir la hoja estaba descolgado en `{}`, así que el botón
  no hacía nada. Si el movimiento no tiene fotos, o ninguna llegó, el mensaje sale solo.
- **Tirar foto con la cámara**: agregar una foto ofrece las dos puertas de la web (`capture="environment"` y el
  carrete). La captura escribe en la caché y se comparte por FileProvider, y al volver se comprime y se sube al
  movimiento; una captura cancelada no se confunde con un error de lectura.

### Salida y Masas: respuestas en ventana, acciones que no se parten y borradores que se retiran (2026-11-20)

- **Salida**: los errores de sync/ERP (sin Wi-Fi de la empresa, ERP no configurado, conexión caída) y los avisos de
  cada acción se leen en la misma ventana de resultado de la app, no como texto debajo de un botón; el histórico
  pierde el contador de pendientes (cada tarjeta mantiene su reenvío) y sus acciones envuelven sin partir palabras.
- **Excluir un borrador de Salida**: `DELETE /api/salida/:movementId`, sólo el dueño o el Administrador y sólo
  mientras el ERP no lo confirmó (`sent`/`partial` responden 409). Web y Android lo ofrecen con confirmación, y el
  resultado se lee en la ventana; se borran ítems, fotos (filas y archivos) y el movimiento, con auditoría
  `salida_delete`.
- **Borrado de Masas en ventana**: web y Android dejan de usar `window.confirm` / avisos inline para el borrado de un
  lanzamiento; el resultado sale en el diálogo de producto. La regla de no borrar conciliados no cambia.

### Salida y Masas: el lanzamiento lanza, el histórico gobierna el día (2026-11-16)

- **Salida**: botón con la cuenta de productos (`Lanzar salida (4)`); la vuelta del puente aterriza en
  `/salida-history`; el catálogo pierde `EMBALAG. NHOQUE 1kg` y `EMBALAG. NHOQUE 400g` (19 productos, 11/3/5) y el API
  los rechaza con `SALIDA_UNKNOWN_PRODUCT`.
- **Masas**: `Produção do dia`, `Lançamentos Individuais`, `Resumo Coletivo do Dia` y `Compartilhar por WhatsApp` se
  mudan al histórico y la producción del día se dibuja como tarjetas; barra de lanzar fija en el teléfono; fuera el
  interruptor de sincronización (si hay conexión configurada, se lanza contra el ERP); `Sincronizar com ERP` vive en
  el histórico y la vuelta del puente aterriza en `/massas-history`.
- **Regla común de los históricos**: el día de hoy se gestiona (compartir, relanzar, editar, fotos) y los días
  pasados son solo lectura, con el compartir disponible porque no muta nada.
- **Paridad Android documentada**: `docs/paridad-android-web.md` con el mapeo de cada comportamiento, endpoint y
  evento de auditoría que la app nativa tiene que replicar.


### Aero: la respuesta del puente deja de viajar en la URL (2026-11-16)

- **Corregido el `414 Request-URI Too Large`** de «Conferir no ERP»: la respuesta del ERP viajaba codificada en el
  query del callback y un día con muchas filas superaba el límite del proxy.
- **Revisión 14**: `aero_bridge_tickets` guarda `result`/`result_at`; `POST /bridge-tickets/result` (autenticado por
  el ticket) y `GET /bridge-tickets/last-result` (por sesión, 10 minutos) mueven la respuesta al servidor.
- **Script `Aero32Bridge`**: postea el resultado y abre un callback corto (`aero_result=stored`); los iPhone con el
  script anterior siguen funcionando. La actualización se hace con el flujo oficial del panel administrativo
  (Instalar Scriptable → **Copiar código para Scriptable**), que ya entrega el script nuevo.


### Salida/Baja: fotos en el histórico y vista previa real (2026-11-16)

- **Fotos (opcional) se movieron** de `/salida` al histórico: se adjuntan sobre un movimiento existente (máximo 3),
  con borrado y aviso al llegar al límite. El lanzamiento ya no pide evidencia antes de existir.
- **Sin botón de copiar** en el bloque de WhatsApp del histórico; queda la acción de enviar.
- **Botón al histórico desde el lanzamiento** (`salida-nav-history`).
- **Previsualización reescrita**: emojis, sin códigos de producto, el operador solo con su nombre, sin línea de estado
  y sin total del día.

### Salida/Baja: veredicto real del lote y compartir en el histórico (2026-11-16)

- **Corregido el falso «no se lanzó»**: un movimiento de varios productos viaja como varios cuerpos en un ticket y el
  puente responde un arreglo; la página lo leía como un solo objeto y lo clasificaba como ilegible aunque el ERP
  hubiera registrado todos los asientos. Ahora lee el lote y dice completo/parcial/fallido/ilegible.
- **Revisión 13**: `salida_movements` guarda `erp_status`/`erp_message`/`erp_sent_at` y
  `POST /api/salida/:id/erp-result` registra el veredicto. «Enviado al ERP» es un estado propio, distinto de
  «conciliado con el asiento».
- **Vista de WhatsApp en el histórico**: bloque con teléfono, previsualización del día y botón de compartir, sin
  filtros de trabajador y solo con los movimientos de la sesión; el diálogo de éxito ya no muestra compartir.
- **Estados y relanzar**: Enviado / Conciliado / Parcial / Pendiente por tarjeta, con relanzar solo cuando el ERP no
  aceptó.
- **Errores de conexión**: mensajes accionables para falta de wifi de la empresa, host inalcanzable, timeout, contenido
  mixto, ticket vencido y respuesta ilegible.

### Tercera iteración: sesión y HEIC en Reportes (2026-11-15)

- **Sesión**: un refresh que repite la rotación hecha segundos antes (dos documentos del mismo navegador, o una
  respuesta perdida y reintentada) ya no responde 401 —se re-autentica con un access token y la cookie queda
  como está—, que era lo que dejaba al operador en la pantalla de login en medio de una pantalla. Pasada la ventana
  de gracia, el replay sigue revocando la familia.
- **Revisión 12 de esquema**: `report_photos.mime_type` admite `image/heic`/`image/heif` mediante reconstrucción de
  la tabla, copiando y contando las filas antes de soltar la original. Reportes acepta HEIC/HEIF de punta a punta y
  ambos formularios los ofrecen. Aplicada en producción el 2026-11-15 con backup previo
  (`trindade.pre-revision12-20261115T114641Z.db`): `user_version = 12`, integridad `ok`, **6 filas antes y 6 después,
  idénticas campo por campo**, y ninguna de las otras 22 tablas cambió.
- **E2E**: el servidor de pruebas gana un reset explícito y el spec del lote lo usa por test; `npm run test:e2e:host`
  da **118/118** en dos corridas consecutivas.

### Re-auditoría de la remediación web (2026-11-15)

- **Vitest** vuelve al pool por defecto (un proceso por archivo): el `vmThreads` que silenciaba un warning podía
  romper la suite entera en otra máquina. `test:unit` 200/200.
- **Cookie de sesión**: el fixture de test declara HTTP plano (`Secure` ya no se hereda del shell) y la producción
  resuelve el flag una vez al registrar las rutas. Backend 917/917 también con `NODE_ENV=production`.
- **Sesión web**: se renueva desde la cookie aunque `localStorage` esté vacío, con tests de recarga, segunda pestaña
  y logout; un login en vuelo ya no puede quedar deslogueado por el fallo de la renovación.
- **HEIC**: Salida acepta `image/heic`/`image/heif` con detección ISO-BMFF y tests; Reportes responde 415 con
  `REPORT_PHOTO_HEIC_UNSUPPORTED` hasta la revisión 12 de esquema (decisión pendiente).
- **HSTS** servido desde el contenedor y verificado en producción; `Server: nginx/<versión>` depende del borde TLS
  externo y quedó documentado.
- **Proxies de confianza**: el default es loopback y el bridge se declara en `docker-compose.yml`
  (`172.19.0.0/16`), en lugar de confiar en todo `172.16.0.0/12`.
- **E2E**: `audit.spec` usa un locator específico; `aero-batch-launch` gana productos propios por test, espera del
  ticket y presupuesto de 60 s, pero sigue siendo intermitente en la corrida completa (reportado).

### Remediación de la auditoría web (2026-11-14)

#### Seguridad

- **Dependencias**: `zod` 4.6.7 y `@asteasolutions/zod-to-openapi` 9 (el contrato generado quedó idéntico), más
  `fastify` 5.12.8, `fast-uri` 3.1.9/4.2.3, `dompurify` 3.4.18 y `@fastify/busboy` 3.2.5. `npm audit --omit=dev`: **0
  vulnerabilidades**, y la compuerta de CI ahora corre `npm audit --omit=dev --audit-level=high`.
- **Headers y CSP**: la web sirve `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy` y `server_tokens off`, con `always`; la API no los duplica.
- **Sesión web**: el refresh token deja `localStorage` y pasa a cookie `HttpOnly; SameSite=Strict; Path=/api/auth`
  (`Secure` en HTTPS) emitida solo al cliente que la pide (`X-Trindade-Client: web`). El access token vive en
  memoria. Android conserva su flujo por body sin cambios.
- **Redacción del log**: `response` y `error` de `logs/aero-integration.log` se redactan antes de escribirse.

#### Añadido

- **Compresión y caché**: gzip en nginx, `immutable` para `/assets`, `no-cache` para el HTML y `no-store` para el
  JSON autenticado de `/api` y `/p`.
- **Retención de fotos de Salida**: `SALIDA_PHOTO_RETENTION_DAYS` (90 por defecto), limpieza de fila y archivo al
  arrancar y cada 24 h; la tarjeta del histórico muestra «foto no disponible» en lugar de una imagen rota.
- **IP real en auditoría**: `trustProxy` con lista explícita (`TRUSTED_PROXY_CIDRS`), sin comodines.

#### Cambiado

- **iPhone**: las notas de reporte usan 16 px (sin zoom de iOS) y los botones de borrar foto tienen 44×44.
- **Copys**: el módulo se llama «Horario de Cargamento» / «Horário de Carregamento» en toda la interfaz, en el
  documento compartido y en el PDF.
- **E2E en este host**: `npm run test:e2e:host` corre Playwright en Ubuntu 26.04 con
  `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64`.
- **Calidad**: la suite del backend es hermética (`AERO_VAULT_KEY` de test explícita, `pretest` construye `dist`),
  Vitest comparte un jsdom por worker y el `lint` que no era un lint se retiró.

### Auditoría local y etiqueta de sesión

Los módulos Salida/Baja y Reportes escriben ahora su alta y sus fotos en el mismo `logs/aero-integration.log` que
la integración Aero, y el operador de `/salida` se rotula como sesión en lugar de como campo de solo lectura.

#### Añadido

- **Cuatro eventos locales en `aero-integration.log`**, escritos por el backend después de guardar la fila:
  `salida_create` (`movementId`, `movementDate`, `itemCount`, `totalUnits`, `blocks`), `salida_photo`
  (`movementId`, `photoId`, `fileSize`, `mimeType`), `report_create` (`reportId`, `reportDate`, `turno`,
  `itemCount`) y `report_photo` (`reportId`, `photoId`, `fileSize`, `mimeType`). Sin credenciales ni
  `Authorization`; `phase`, `httpStatus`, `response`, `error` y `launchId` quedan en `null` porque no son intentos
  contra el ERP. La escritura va en `try/catch` con `request.log.warn`: un volumen sin permiso no convierte una
  salida válida en un `500`.
- **Los cuatro eventos se reconocen en `AeroLogEventSchema`**, con el contrato OpenAPI y el cliente Kotlin generado
  regenerados. La app Android no cambia.

#### Cambiado

- **El operador de `/salida` dice «Sesión»** («Sessão» en portugués) en lugar de «Solo lectura». Es una etiqueta: el
  campo sigue siendo de solo lectura, y la descripción del histórico que habla de «registro de solo lectura» sigue
  siendo correcta.

### Módulo Salida / Baixa (beta privada)

Baja de insumos, embalagens e bobinas desde la web, con histórico propio y conciliación contra los asientos de
salida del ERP. Visible y usable solo por `wilkin`; la liberación al resto de los roles y Android quedan para
después de la beta.

#### Añadido

- **Catálogo fijo de 21 productos** servido por `GET /api/salida/catalog`: 13 embalagens, 3 bobinas y 5
  matéria-prima, en el orden de la planta, con códigos de 4 dígitos en la UI y 6 hacia el ERP. No incluye `1040`
  y `1673` aparece una sola vez. No hay CRUD ni importación desde la UI.
- **Endpoints del módulo**: `POST /api/salida` (movimiento único con todos los productos cargados),
  `GET /api/salida?date=`, `GET /api/salida/history` y las cuatro rutas de fotos opcionales (máximo 3, 5 MB,
  JPEG/PNG/WebP con verificación de bytes reales). Todo responde `401` sin sesión y `403` a cualquier cuenta que
  no sea `wilkin`.
- **Esquema revisión 11**, aditiva: `salida_movements`, `salida_movement_items` y `salida_photos`; el inventario
  pasa de 20 a 23 tablas. `aero_bridge_tickets` es la única tabla existente que cambia, y solo su `CHECK`, que se
  reconstruye copiando y contando las filas antes de soltar el original.
- **Acción `saida` del puente Aero** (`saidasitem`), con uno a ocho payloads por ticket y `bodies` cuando viaja
  más de uno; `entrada`, `entrada_lote`, `movimentos` y `test` siguen igual. La acción responde `403` a cualquier
  cuenta que no sea `wilkin`, después de validar y antes de existir el ticket.
- **Evento de auditoría `salida_sync`**, escrito como par `requested`/`result` con el mismo `attemptId`, sin
  credenciales ni `Authorization`.
- **Pantallas `/salida` y `/salida-history`** con los tres bloques de switch independiente, grilla de cantidades
  enteras, fotos opcionales, resumen sticky en móvil, diálogo de éxito con el veredicto del ERP, chips de día,
  filtro por bloque, estado `ERP OK`/`Pendente`/`Parcial`, `Conferir no ERP` (`ENTSAI: "S"`), `Reenviar ao ERP`
  para lo pendiente y compartir por WhatsApp con las fotos cuando el navegador lo permite.
- **Contrato OpenAPI** regenerado con los nueve endpoints del módulo y los tipos del cliente Android puestos al día
  (código generado, sin cambios de la app).

#### Cambiado

- **Remediación visual iPhone en Salida, Masas, Assaí, Reporte, Auditoría y Dashboard.** Las filas de Salida y
  Masas muestran nombre y cantidad en una sola línea (el código de producto sigue en accesibilidad, tests,
  payload y mensaje); la calculadora Assaí entra en 390 px con tres columnas y sin Quadrada; la tarea Assaí del
  reporte deja de ofrecer Quadrada mientras Cajas pequeñas la conserva (filtro de la web, catálogo del API
  intacto); Cargamento pasa a llamarse «Horario de Cargamento» / «Horário de Carregamento»; la auditoría estrena
  header y tarjeta de filtros; y el Dashboard suma la tarjeta de Salida para `wilkin`.
- **Ajustes del iPhone en el histórico de Salidas, Reporte y Cargamento.** El enlace «Lanzar» del histórico vuelve
  a ser compacto (etiqueta corta en móvil, 44 px de alto); Cajas Assaí deja de preguntar la tarea Quadrada
  mientras Cajas pequeñas la conserva, sin tocar el catálogo del API ni perder la respuesta de un reporte ya
  guardado; y WhatsApp y PDF de Cargamento comparten una fila en 390 px.
- **Pulido de la vista iPhone en toda la web.** El audit a 390 px corrigió seis defectos de clases: el `Input`
  compartido pasa a 16 px en móvil (iOS ya no hace zoom al enfocar), las acciones del reporte recuperan 44 px de
  alto, las filas de título de Dashboard y Nuevo Reporte dejan de apretar su botón de ayuda, las acciones de
  exportación de Cargamento se apilan a ancho completo y la tabla de Assaí se desplaza dentro de su tarjeta en
  lugar de estirar la página. Sin cambios de lógica, permisos ni contratos.
- **El menú pone Histórico de Salidas justo debajo de Histórico de Masas**, y la ayuda de las dos pantallas de
  Salida pasa a la fila del título, como en el resto de los históricos.
- **Salida / Baixa se lee y se comparte en el iPhone.** En 390 px el header de las dos pantallas apila título y
  acciones en vez de partir el título en tres líneas; los chips de bloque quedan 2x2 y las acciones del histórico
  ocupan el ancho completo. El compartir que no se encontraba ahora es un botón verde de WhatsApp en la tarjeta
  de filtros (resumen del día con texto y fotos, deshabilitado con un aviso cuando no hay salidas) y en cada
  movimiento (texto y sus fotos). Si el navegador no tiene hoja de compartir, el helper abre WhatsApp y, si el
  popup se bloquea, copia el texto. La pantalla de lanzamiento ya no muestra «Solo wilkin» ni «Beta privada»: el
  guard del servidor y la ruta siguen iguales.
- **El menú pone Salida/Baja y su histórico justo debajo de Lanzamiento de Masas**, en ese orden.
- **`POST /saidasitem` deja de estar pendiente.** El payload de salida usa `PED_*`, código a 6 dígitos, cantidad
  ×100, usuario en mayúsculas, serie `APL`, sin `PRO_CST` y sin `PED_DTMOVI`, y la observación es «Saida de
  insumos via Trindade».

La contraseña del ERP deja de vivir en el navegador. El servidor la guarda cifrada y entrega al iPhone un ticket de
un solo uso que el script de Scriptable canjea por el sobre del pedido.

### Añadido

- **Cofre del ERP en el servidor.** La contraseña del WebService se guarda en `aero_integration_settings` cifrada
  con AES-256-GCM (IV de 12 bytes, auth tag y `key_version = 1`); la clave `AERO_VAULT_KEY` de 32 bytes en base64
  vive en el entorno de la API y en producción el servicio no arranca sin ella. Ninguna respuesta devuelve la
  contraseña ni el ciphertext.
- **Ticket de un solo uso para el puente Scriptable.** `POST /api/integration/aero/bridge-tickets` emite un token de
  32 bytes con 120 s de vida del que la base guarda solo el SHA-256; el script lo canjea en
  `POST /api/integration/aero/bridge-tickets/redeem` leyendo `X-Trindade-Ticket` y recibe el sobre
  `{ url, method, headers, body|bodies, callback }`. El canje es unauthenticated por diseño: el ticket es la
  credencial.
- **Script del puente para Scriptable.** `Aero32Bridge.js` se sirve en `/Aero32Bridge.js` como JavaScript crudo
  (fuente `packages/frontend/scriptable/Aero32Bridge.js`, publicada por `scripts/build-scriptable.mjs` en
  `packages/frontend/public/Aero32Bridge.js` y copiada por Vite al build) y se instala **copiando el código**: el
  operador toca **Copiar código para Scriptable**, abre Scriptable, toca **+**, pega y renombra el script a
  `Aero32Bridge`. Scriptable se instala desde la App Store (`https://apps.apple.com/app/scriptable/id1405459188`).
  El panel resume el camino en una tarjeta y un único botón, **Cómo instalar Scriptable**, que abre el diálogo
  con el enlace a la App Store y la copia del código: la tarjeta ya no repite esos dos controles.
- **API del cofre:** `GET`, `PUT` y `DELETE /api/integration/aero/settings` para cualquier operador autenticado
  (`Administrador` o `Trabalhador`), siempre sobre su propia fila por `user_id`; el panel limita la dirección al
  owner, pero las credenciales las guarda cada trabajador. Incluye los esquemas Zod y las respuestas del contrato
  OpenAPI de los tres paths nuevos.
- **Esquema revisión 10**, aditiva: `aero_integration_settings` y `aero_bridge_tickets` con sus índices. El
  inventario pasa de 18 a 20 tablas y la migración `9 → 10` se aplica solo con `db:migrate`, nunca al arrancar.

### Cambiado

- **La web ya no guarda la contraseña del ERP.** El panel escribe la contraseña una sola vez, el campo vuelve a
  aparecer vacío y la tarjeta muestra «Senha guardada no servidor». Guardar con la contraseña vacía conserva la
  existente. Una pestaña nueva —el callback de Scriptable, una pestaña duplicada u otro dispositivo del mismo
  owner— consulta, lanza y lee sin volver a pedirla.
- **La prueba de conexión va por ticket** (`test` → `/usuarios`) en lugar del sondeo desde el navegador.
- **Scriptable reemplaza al Atajo de iOS.** La web sigue pidiendo el ticket con
  `POST /api/integration/aero/bridge-tickets` exactamente como antes; solo cambia el enlace profundo que abre el
  proceso nativo, que pasa a `scriptable:///run/Aero32Bridge?ticket=<token>&ticketUrl=<url codificada>`. El script
  canjea el ticket con `POST` a `ticketUrl` y header `X-Trindade-Ticket`, envía cada `body`/`bodies` al ERP con los
  headers que devolvió el servidor y `allowInsecureRequest = true`, y vuelve por `callback`; no registra
  `Authorization`, el ticket ni la contraseña, y no guarda estado.
- **La receta de 23 acciones ya no existe.** Se retiraron las acciones numeradas de Shortcuts, los botones para
  copiar valores y el enlace de iCloud, y con ellos el nombre del atajo como preferencia del dispositivo: no hay
  cuenta de acciones que configurar. La contraseña del ERP sigue cifrada en el cofre del servidor y el iPhone nunca
  la recibe.
- **Backend, esquema y Android sin cambios:** el canje del ticket y la emisión no cambian, no hay migración y esta
  entrega no publica APK, tag ni GitHub Release.

### Corregido
- **Compartir guarda la contraseña del trabajador existente.** Elegir un trabajador activo genera una contraseña
  temporal válida (≥15 grafemas, ≤72 bytes, fuera de la lista débil) y editable; `Abrir chat`, `Copiar mensaje` y
  `Compartir APK` hacen `PATCH /api/admin/users/:id` y esperan la respuesta antes de abrir o copiar nada. El mensaje
  y el QR usan exactamente esa contraseña, el QR queda bloqueado mientras está pendiente y el PATCH no se repite si
  el par (trabajador, contraseña) ya se guardó. La lista se limita a trabajadores activos: nunca administradores,
  invitados ni inactivos; si `/api/admin/users` falla, el modo existente falla cerrado. Se retira el valor por
  defecto `123456789`, que la política del servidor rechaza. Cambiar la contraseña revoca las sesiones del
  trabajador, y la UI lo advierte.

- **La web deja que un trabajador guarde su ERP.** El backend del cofre y de los tickets ya no exige
  `wilkin` + `Administrador`: cada cuenta usa su propia fila. Masas muestra los controles de lanzamiento y
  consulta al trabajador, igual que Android. La dirección sigue bloqueada para quien no sea `wilkin`.
- **La instalación del puente Scriptable es por copia de código, no por descarga.** El `.scriptable` que se servía
  para importar es un JSON; al pegarlo en el editor de Scriptable se ejecutaba el objeto entero y fallaba en el
  primer `:` de `"name"` con `SyntaxError: Unexpected token ':'`. Ahora la página sirve el JavaScript crudo en
  `/Aero32Bridge.js` y el panel y el diálogo ofrecen **Copiar código para Scriptable**: el operador copia, abre
  Scriptable, toca **+**, pega, renombra el script a `Aero32Bridge` y vuelve a Trindade. El `.scriptable` queda solo
  como artefacto interno y ninguna pantalla ofrece su descarga ni el paso **Compartir → Scriptable**.
- **El fallo de alcance del ERP se informa en vez de colgar la pantalla.** El script fija `timeoutInterval`
  explícito en el canje del ticket y en cada `POST` al ERP; si el primer payload falla por red o timeout, corta el
  lote y vuelve por el callback con `aero_error=wifi_required` y `aero_msg`, sin reintentar los demás payloads. Una
  respuesta HTTP del ERP no se trata como error de red. La web parsea `aero_error` antes de `aero_action`, muestra el
  mensaje —el SSID no se puede leer, así que el aviso dice que el iPhone puede no estar en la Wi-Fi *Trindade
  Expedicao* o que el ERP puede no estar disponible—, conserva la cola y los lanzamientos pendientes, no actualiza el
  espejo, libera el botón de prueba y cubre el caso sin retorno con un watchdog de ~150 s. Si el navegador está sin
  conexión (`navigator.onLine === false`) muestra el aviso y no abre Scriptable.

### Notas

- Perder `AERO_VAULT_KEY` obliga a volver a cargar la contraseña del ERP: el ciphertext de los backups queda
  ilegible. La rotación multi-clave no está implementada; `key_version` queda preparado y la deuda documentada.
- El rollback de una base en revisión 10 es restaurar el backup aprobado previo al cutover: la imagen anterior la
  clasifica como `newer` y se niega a abrirla.
- `v0.7.5` no se mueve.

## [0.8.9] — 2026-11-25

Resumen de la release publicada, reconstruido el 2026-12-17 desde el historial de builds y los assets reales de
GitHub; el detalle fechado de esos días quedó bajo la entrada 0.8.10 y no se movió sin prueba de a qué compilación
pertenece cada punto.

- En el Histórico de Masas (Android y web) solo el operario que lanzó la fila o un Administrador puede enviarla al
  ERP o marcarla «Na tablet»; el Histórico de Salidas web aplica la misma regla al reenvío de bajas.

## [0.8.8] — 2026-11-25

- El instalador abre el Package Installer del sistema en primer plano desde el toque en «Atualizar Agora», sin la
  sesión de `PackageInstaller` que desde Android 12 chocaba con el bloqueo de `startActivity` en segundo plano.
- El reenvío de bajas al ERP queda reservado al dueño del movimiento o a un Administrador, con 403
  `SALIDA_NOT_OWNER` en el backend.

## [0.8.7] — 2026-11-25

- Corrección de serialización de `SaidaItemPayload` (`@Serializable`), que hacía fallar el envío a
  `POST /saidasitem` sin que el ERP viera la petición; el reenvío registra el veredicto en Trindade y puede
  rearmarse desde los ítems del movimiento cuando la cola local está vacía y el documento quedó en `failed`.
- Nota actual: el trabajo de stock de esa versión no convierte a Estoque en un módulo operativo en planta.

## [0.8.6] — 2026-11-21

- Primera entrega de 0.8.6: remediación de paridad web/Android, modales en lugar de texto inline, cuota de tres
  fotos y formato DD/MM/YYYY.
- Los dos assets de la release son la revisión posterior del 2026-11-23, con el mismo APK bajo dos nombres:
  conciliación de operario normalizada, bloqueo de doble envío en masa, consulta de entradas y salidas en dos
  peticiones sin HTTP 500, aviso de instalación de Play Protect e instalación desatendida en Android 12+. El tag
  apunta a la publicación original, así que no se enlaza un compare que describiría el código del tag y no el APK
  descargado. Hash verificado en [docs/release-android-historial.md](docs/release-android-historial.md).

---

## [0.7.5] — 2026-11-07

El repositorio oficial del proyecto pasa a `github.com/wilkin-barban/Trindade`, y la versión pública se mueve
por primera vez desde 0.7.3 para que los equipos instalados puedan alcanzarlo.

### Añadido

- APK firmado **0.7.5**, build interno **7019**: el único cambio de producto es el enlace **Perfil → Releases**,
  que ahora abre el repositorio oficial nuevo.

### Cambiado

- El feed de releases del backend, su URL de respaldo del APK y el default `RELEASES_URL` de Gradle apuntan al
  repositorio nuevo; el anterior (`wilkinbarban/Trindade`) ya no resuelve.
- README, guía de despliegue y documentación de release actualizados al repositorio nuevo.

### Notas

- La versión pública se mueve por una razón de empaquetado y no por funcionalidad: `RELEASES_URL` se compila
  dentro del APK, así que ningún cambio del servidor puede corregir el enlace de un equipo que ya tiene 0.7.4.
  Sólo un binario nuevo alcanza esa cadena. El `versionCode` sigue su serie interna para que un equipo con el
  build anterior compare y vea que tiene que actualizarse.
- La instalación no depende de GitHub: la app consulta `GET /api/app/latest-release` y descarga por
  `GET /api/app/download-apk`. La release de GitHub conserva el binario junto a su versión y su `.sha256`.

## [0.7.4] — 2026-11-04

Una sola regla decide qué es masa: el código. Los diez códigos del catálogo son producción; cualquier otro
código es insumo, aunque su descripción empiece con «MASSA». Con eso, Relatório separa Masas de Insumos en dos
bloques, el WhatsApp del día incluye a los trabajadores que sólo existen en el ERP y la tableta deja de explicar
con una frase lo que un dato compacto dice mejor.

### Corregido

- **Un producto terceirizado ya no se cuenta como masa.** `MASSA P PIZZA KIT` y sus parientes son insumos si su
  código no está entre los diez (`1045, 39, 60, 84, 91, 1192, 5000, 1047, 22, 1616`). La clasificación vive en un
  único predicado `isMassa(code)` y no mira la descripción; el espejo del ERP se sigue guardando completo y se
  clasifica al leer, sin migrar `aero_movements`.
- **Relatório muestra dos bloques, no una lista revuelta.** La web y Android dibujan **Masas** e **Insumos** por
  separado, cada uno con su título y su subtítulo, y el botón de sincronización con el ERP sigue siendo uno.
- **El WhatsApp del día incluye a los trabajadores Só ERP.** El mensaje se construye desde las filas unificadas
  (lanzamientos locales + espejo, deduplicadas por asiento y lanzamiento), así que un operario que sólo existe en
  el ERP aparece con su nombre marcado «(só ERP)», sus productos y sus cajas. Un lanzamiento ya conciliado se
  cuenta una sola vez y ningún insumo entra al mensaje. Web y Android generan el mismo texto.
- **La tableta ya no explica la caja abierta dos veces.** Bajo el operario y en el resumen queda un solo dato
  compacto —«1 caixa aberta · 5 un» / «1 caja abierta · 5 un»— y desaparecen la nota larga y la explicación de que
  las unidades no cierran cajas enteras. El significado es el mismo: hay una caja abierta con ese resto.
- **Relatório deja de quedarse con la foto del primer momento.** El bloque del día se leía una sola vez al abrir
  la pantalla, así que un operario que llegaba al espejo del ERP después —porque un compañero lanzó desde el ERP o
  porque la sincronización corrió en otro teléfono— no aparecía hasta salir y volver a entrar. Ahora el generador y
  el detalle releen al retomar la pantalla y después de sincronizar, siempre para el día del reporte y nunca para
  el «hoy» del dispositivo; una respuesta vacía conserva lo que el operario está leyendo. Cada operario muestra su
  desglose por producto y el día cierra con el **Resumo coletivo**, igual que la web.
- **Massas deja de ofrecer Editar para lo que el ERP ya registró.** Al volver a la pantalla sólo se refrescaba
  el día, no el espejo de la planta: dos lanzamientos que el ERP ya tenía como asientos seguían dibujándose
  pendientes y ofrecían Editar y Eliminar hasta reiniciar la app. Ahora reanudar —y cada turno del polling— lee el
  día y el espejo juntos, y recargar la misma fecha conserva el espejo que ya se había leído en vez de vaciarlo.

## [0.7.3] — 2026-11-04

Las cajas del día se cuentan una sola vez. La pantalla redondeaba cada línea y después sumaba las cajas, así que
dos líneas parciales del mismo producto mostraban dos cajas abiertas y la planta cargaba una caja que nadie
había llenado; el operario de la tableta, además, desaparecía del filtro cuando no tenía cuenta en Trindade.

### Corregido

- **Las cajas se calculan con el total del producto, no línea por línea.** El backend, la web y Android suman
  primero las unidades exactas y redondean después: `182 un` de una caja de `15` son `13 cx`, y dos líneas de
  `3 un` con caja de `10` son una caja, no dos. Las unidades se conservan intactas (`182 un`) y ninguna caja se
  guarda redondeada.
- **La caja abierta se dice con palabras.** Cuando el total deja resto, la fila agrega `incluye 1 caja abierta`
  (`inclui 1 caixa aberta` en portugués) en lugar de dejar que el `13` se lea como trece cajas cerradas. La
  nota aparece sólo con resto mayor que cero.
- **Los operarios que sólo existen en el ERP entran al día.** Lançamentos Individuais y Resumo Coletivo se
  alimentan de las filas unificadas (lanzamientos locales + espejo) y el filtro usa una clave estable por
  nombre (`operatorKey`) en vez de `user_id`: un asiento registrado en la tableta por alguien sin cuenta
  aparece, se filtra y suma su subtotal en las dos secciones, y web y Android muestran lo mismo.
- **Un asiento parcial se muestra, pero no se importa.** Las cajas fraccionarias quedan como fila ERP-only de
  sólo lectura con su operario y sus cajas; no se ofrece importar porque la importación local se cuenta en
  cajas y habría que inventar unidades. Los asientos de cajas enteras siguen importables y editables.

### Verificación

- Backend: 17 pruebas de la regla (182/15, 3/10, dos líneas parciales del mismo producto y operador, total del
  producto y del día) y el contrato de `/api/massas/report` sin cambios de campos existentes.
- Web: 26 pruebas de la librería unificada, 18 de las cajas y el componente de las dos secciones; 565 pruebas
  de `node:test` y 125 de `vitest` en verde.
- Android: pruebas de las filas unificadas (asiento parcial, caja abierta, redondeo único, filtro ERP-only y
  subtotal por trabajador), de las dos secciones y de los textos en ES/PT.

## [0.7.2] — 2026-11-04

Remediación de los hallazgos de auditoría de los ciclos 7006, 7007 y 0.7.1. Nada de lo reportado llegó a
producir datos incorrectos que hubiera que reparar: lo que se corrige es el camino por el que un operario
podía perderse, duplicar un envío o creer que había fallado la fábrica cuando fallaba Trindade.

### Corregido

- **El espejo distingue «el ERP contestó y no se guardó» de «no se llegó al backend».** Antes los dos casos
  mostraban el mismo aviso y mandaban a mirar la planta; ahora el primero se reporta con su propio código
  (`AERO_SNAPSHOT_BACKEND_UNREACHABLE`) y el segundo conserva el de red. Las frases existen en español y
  portugués.
- **Cerrar sesión, y que la sesión expire, olvida la contraseña del ERP y la lectura pendiente.** La
  contraseña vive en el `sessionStorage` de la pestaña y la marca de auto-lectura en el navegador: ninguna de
  las dos sobrevive al cierre ni al `401`, así que la próxima persona que abra el teléfono no hereda una
  lectura que ya no pidió.
- **Un lote, una fila suelta y el drenaje de la cola no pueden enviarse dos veces a la vez.** El despacho al
  ERP se serializa y el envío conserva su estado «enviando» hasta que la lectura termina; un reintento ya no
  duplica cajas.
- **La cola que expira deja rastro.** Un lote pendiente que vencía se borraba sin decir nada; ahora escribe
  una línea de auditoría con `AERO_QUEUE_EXPIRED` o `AERO_QUEUE_MALFORMED` y el motivo.
- **El histórico de cargamento sólo ofrece borrar el día al Administrador.** El flag venía de la autoría del
  asiento y la ruta que borra un día es exclusiva del Administrador: al operario se le ofrecía un control que
  terminaba en 403.
- **La lectura del ERP posterior a un envío queda atribuida a su intento.** La web manda su intento en la
  cabecera, el servidor lo registra en la misma línea `sync_refused` y cada llamada declara si viene de la
  web o de Android, para que un rechazo no se confunda con el de otro cliente.
- **El callback de movimientos guarda el día que pidió.** La fecha viaja dentro del intento pendiente y no se
  relee del reloj, así que un turno que cruza la medianoche no escribe el espejo bajo el día equivocado.
- **El histórico de Relatórios usa los mismos objetivos táctiles que Cargamento.** Las acciones pasan a 48 px
  y un día cerrado muestra su chip de solo lectura en vez de acciones ausentes sin explicación.
- **`logout` y `changePassword` aceptan su respuesta real.** Ambos contestan `200` con un cuerpo que el
  cliente no podía deserializar y reportaba como fallo; ahora se declaran como respuesta sin cuerpo.
- **El borrado de un reporte ajeno o de un día pasado se nombra.** El test fija el código
  `REPORT_DELETE_FORBIDDEN` que la web y el teléfono traducen.

### Cambiado

- **El log del ERP se contrasta con los cuerpos que cada cliente envía de verdad.** El contrato cubre los
  eventos canónicos y los alias que un APK ya instalado sigue escribiendo, y las líneas de importación usan
  la fase `result`, igual que la web.
- **El lote importado se registra como resultado, no como respuesta intermedia.** Una sola línea por
  importación, con su asiento y sus cajas.
- **Release Android: el asset no puede divergir de lo que sirve producción.** El workflow prefiere el APK
  firmado que acompaña al tag, valida su digest y su certificado con `aapt2` y `apksigner`, y sólo compila si
  ese archivo no existe.
- **Versión pública 0.7.2, build interno 7013.** Sin downgrade: el `versionCode` sale del mayor entre el que
  deriva el tag y el que anuncia `/api/app/latest-release`.

### Documentación

- Guías y KDoc dejan de describir la contraseña del ERP en `localStorage` y el borrado de un lote como
  derivado de la autoría.
- Nuevo runbook [`docs/verificacion-erp-tablet.md`](docs/verificacion-erp-tablet.md): cómo comprobar en la
  planta, en un día abierto, que un lote termina con su lectura, el espejo completo y las filas conciliadas, y
  qué no tocar si falla. Su ejecución real sigue pendiente: desde fuera de la LAN de la fábrica el ERP no es
  alcanzable.

## [0.7.1] — 2026-11-03

### Añadido

- **La conciliación de Masas ya no depende de un botón.** Después de cada envío confirmado —lote, fila
  individual o cola drenada— Trindade lee `/movimentoitem` por su cuenta y guarda el día completo en
  `/api/integration/aero/movements`: la fila pendiente pasa a conciliada sin que el operario toque
  **Sincronizar com ERP**. Android lee al terminar el envío, con el veredicto del lote intacto y el fallo de
  lectura como aviso discreto; la web arma una marca por día y la paga al cerrar el veredicto, para no tapar
  la respuesta que el operario está leyendo. Una lectura por lote o por cola, una a la vez, sólo el día
  abierto, sólo con credenciales completas y nunca sobre un lote rechazado entero.
- **El espejo guarda el día completo.** Los insumos que el ERP devuelve junto a las masas se persisten y
  siguen alimentando Recebimento y Relatório; la tabla de Masas sólo los oculta. Ocultar una fila no es
  filtrarla en la base.

### Cambiado

- **La contraseña del ERP vive en el `sessionStorage` de la pestaña.** Antes sólo en memoria: cada vuelta del
  atajo abría un documento nuevo y la lectura automática no tenía con qué salir. Sigue sin tocar
  `localStorage`, cookies ni el servidor, no se registra en logs ni avisos, muere con la pestaña y se borra al
  cerrar sesión o con **Limpiar**. El aviso del diálogo ya no pide actualizar el espejo a mano.

- **La actualización Android ya no depende del tamaño del APK.** `/api/app/latest-release` expone el
  `buildNumber` interno y el detector lo compara cuando la versión pública es la misma. Una rebuild futura
  con igual `versionName` y tamaño sigue siendo detectable.
- **Versión pública 0.7.1 servida por `/latest-release`.** Los clientes 0.7.0 la ven como `NEW_RELEASE`; la
  build interna es superior a la instalada y Android acepta la actualización. No se instaló en el emulador.

### Distribución Android

- APK de producción: `versionName 0.7.1`, 11.277.888 bytes, sha256
  `f325edb6d3c03eba2f058b7aa099961fa99ba12243c6ffbec2d8e44e7683de1f`. El código de build es interno.
- GitHub Release `v0.7.1` con ese mismo binario y su `.sha256`. El tag se creó cuando el commit ya estaba en
  verde y no se movió; `v0.7.0` conserva su asset histórico.

---

## [0.7.0] — 2026-11-03

### Corregido

- **La lectura de movimientos del ERP desde Android usa el mismo cuerpo certificado que la web.** El payload
  envía `_method: PATCH` dentro del cuerpo y pide solo entradas (`ENTSAI: "E"`); antes omitía ambos y el ERP
  respondía `HTTP 500` a la sincronización del día.
- **Un día cerrado del Histórico de Cargamento se puede abrir para consulta.** La tarjeta ofrece
  **Ver cronograma** y abre la distribución completa en solo lectura, con las filas inactivas incluidas; no
  ofrece agregar, editar ni eliminar.

### Cambiado

- **Lanzamiento de Masas en Android sigue el orden de la web.** Data de Produção y sincronización, cajas,
  Produção do dia, lançamentos individuales, resumo colectivo y WhatsApp, en ese orden.

### Distribución Android

- El asset de GitHub Release `v0.7.0` (`trindade-0.7.0.apk` y su `.sha256`) y el APK de producción son el
  mismo binario: `versionName 0.7.0`, 11.277.888 bytes y sha256
  `5dd77e331edb1aace6e2b656e899697819a506068dc375528c8dc6f5a5ade922`. El código de build es interno.
- El tag `v0.7.0` no se movió y no se creó una release nueva.

---

## [0.7.0+7006] — 2026-11-02

### Cambiado

- **Un día de cargamento cerrado ya no se puede tocar, y se lee entero.** La grilla de un día pasado abre en
  solo lectura y explica por qué; un lote desactivado se muestra completo, con sus tandas y sus horarios, en
  lugar de aparecer vacío. El servidor rechaza cualquier mutación sobre un día cerrado con `409` y el código
  estable `LOADING_HISTORY_FROZEN`, en vez de aceptarla y dejar el histórico inconsistente.
- **Un administrador puede reactivar un lote o un reporte desde el histórico.** La tarjeta inactiva ofrece la
  reactivación, con confirmación explícita, y el día vuelve para todo el mundo como estaba, con los mismos
  lanzamientos. La misma operación existe en la web y en la aplicación.
- **El selector de motoristas ofrece solo chapas libres y explica las ocupadas.** Una chapa ya asignada al día
  o a la tanda en curso no se repite, y un conductor ocupado dice a qué hora: "já está nas HH:MM". La tanda
  descarta duplicados antes de salir.
- **Una tanda rechazada se informa fila por fila en un solo paso.** El resultado deja de ser un mensaje que se
  pierde al releer el día: el diálogo conserva la lista de rechazos —conductor ocupado, vehículo ocupado— y el
  resto de la tanda se carga igual.
- **La sincronización con el ERP se limita al día abierto.** En un día pasado el botón no aparece y la cola
  descarta el envío en lugar de reintentarlo contra un día congelado; el lanzamiento responde `409`
  `MASSAS_HISTORY_FROZEN` si alguien lo fuerza.
- **El botón de Histórico es el mismo en todos los módulos.** Relatório usa la píldora compartida de Horários y
  Massas, en la misma posición y con el mismo tamaño.

### Corregido

- **Editar un cargamento pasado ya no es posible desde la web.** El histórico deja de abrir el editor en un día
  cerrado y el resultado de la tanda se muestra dentro de la misma ventana.
- **El histórico de la carga dejó de mostrar respuestas viejas.** Abrir el selector relee el día antes de
  ofrecer nombres, y las pestañas descartan la respuesta de una consulta anterior que llega tarde.
- **La placa del fletero ya no ocupa la grilla ni el editor.** Se conserva en la respuesta y en el PDF, y deja
  de competir con la fila de la empresa.
- **El registro de auditoría del ERP recibe lo que los emisores reales mandan.** El contrato se fija con los
  cuerpos de la web y del backend, incluido el par `attemptId`, en lugar de fixtures inventados.

### Distribución Android

- Build **7006** es el asset de GitHub Release `v0.7.0` (`trindade-0.7.0.apk` y su `.sha256`) y la que sirve
  `GET /api/app/download-apk`, con `versionCode 7006`, `versionName 0.7.0`, 11.260.812 bytes y sha256
  `f77643b7…`.
- El tag `v0.7.0` no se movió: se reemplazaron los assets de la misma release.

---

## [0.7.0+7005] — 2026-11-02

### Cambiado

- **La cola de envíos al ERP se vacía entera y se puede deshacer.** El lote se drena en tandas de ocho con
  corte en el primer fallo, así que veinte lanzamientos pendientes salen en una sola apertura de la
  aplicación y lo que sigue no viaja a un servidor que acaba de no contestar. El botón de la pantalla muestra
  cuántos quedan y reintenta los pendientes, y una fila marcada como enviada ofrece **Desfazer** en lugar de
  volver a marcarse.
- **El asiento sin cajas enteras dice por qué no se puede importar.** "3 un não fecham caixas inteiras de 10
  un", "produto desconhecido" y "saída de stock" se explican en la propia fila, con el tamaño de caja del
  catálogo, en vez de ofrecer un botón que el backend iba a rechazar.
- **Una cuenta dada de baja en el ERP no se ofrece para crear.** El estado del operario se lee del espejo y
  del ERP (`owner_status`) y manda sobre la tabla local de vínculos.
- **Guardar la integración ERP responde.** El botón queda en progreso y la pantalla dice si quedó guardado,
  si falta un dato o si el backend rechazó la configuración; el lanzamiento de masas avisa cuando se guardó
  local sin ERP.
- **Una sola forma de contar un fallo de Aero.** El diagnóstico de red, el timeout y el rechazo del
  WebService llegan como una frase propia de la aplicación, con el aviso de Wi-Fi separado de la dirección
  mal escrita.
- **El operario de cada asiento viaja con el asiento.** `items[].operator_name` resuelve el dueño por ítem
  antes de abrir la transacción, con la confirmación de la pestaña como respaldo para clientes anteriores: un
  lote de dos operarios deja de quedar a nombre de quien lo envió.

### Corregido

- **Una conexión probada sin usuario ya no se atribuye a nadie.** El panel HTTP y la aplicación dejaron de
  rellenar el nombre de la cuenta de fábrica cuando el ERP confirmaba las credenciales sin decir de quién
  son, y la importación de un asiento ya no dibuja el texto crudo del servidor: se traduce por código y, si
  no hay uno conocido, queda el mensaje genérico.

### Distribución Android

- Build **7005** es el asset de GitHub Release `v0.7.0` (`trindade-0.7.0.apk` y su `.sha256`) y la que sirve
  `GET /api/app/download-apk`, con `versionCode 7005`, `versionName 0.7.0`, 11.220.352 bytes y sha256
  `87f9a6a3…`.
- El tag `v0.7.0` no se movió: se reemplazaron los assets de la misma release.

---

## [0.7.0+7004] — 2026-11-01

### Cambiado

- **Las decisiones de un histórico se dibujan como iconos.** Desactivar y eliminar ocupaban el ancho de dos
  botones de texto en cada tarjeta, así que la decisión menor de la lista era lo que más pesaba en ella.
  Ahora son dos glifos de 20 dp en la línea de cierre, cada uno dentro de un toque de 48 dp, con la acción
  destructiva en rojo.
- **El filtro de fecha de los históricos es una sola línea de chips.** Día, mes y limpiar conviven en una
  barra compacta que dice qué fecha está aplicada, en lugar de dos campos apilados que empujaban la lista
  media pantalla hacia abajo.
- **El Histórico de Contagem lee la fecha en un panel propio.** La fecha estaba en un campo de texto de
  cuerpo pequeño al lado de un botón aparte. Ahora la superficie entera es el control: la etiqueta arriba,
  la fecha en tipografía de titular y el calendario al extremo.
- **Montagem das Caixas muestra solo los tipos encendidos.** Con el interruptor de un tipo apagado, su grilla
  de cajas desaparece en lugar de seguir ocupando la pantalla sin poder seleccionarse.
- **Compartilhar App explica qué hace y comparte el archivo.** La cabecera tenía el título pegado a la
  izquierda y un vacío hasta Ajuda; ahora lleva título y subtítulo balanceados. La pantalla suma
  **Compartilhar arquivo APK**, que descarga `GET /api/app/download-apk` en la caché de la aplicación y abre
  la hoja de compartir del sistema con el tipo `application/vnd.android.package-archive`, sin exponer rutas
  internas del paquete instalado.
- **El inicio dejó de ofrecer el atajo al Histórico de Contagem** y **Compartilhar App** quedó inmediatamente
  después de **Calculadora de Assaí**, en el orden en que se usan.
- **El resumen del inicio es un solo cuadro.** Tres tarjetas separadas —usuarios activos, relatórios totales y
  historial de cargamentos— pasaron a un panel **Resumo** que además muestra higiene y recepción como
  `hecho/total`, para leer el día sin bajar por la pantalla.

### Distribución Android

- Build **7004** es el asset de GitHub Release `v0.7.0` (`trindade-0.7.0.apk` y su `.sha256`) y la que sirve
  `GET /api/app/download-apk`, con `versionCode 7004`, 11.194.408 bytes y sha256 `7622756d…`.
- El tag `v0.7.0` no se movió: se reemplazaron los assets de la misma release.

---

## [0.7.0+7003] — 2026-11-01

### Cambiado

- **Los cuatro históricos comparten un solo dibujo.** Massas era el único legible; Horário, Relatório y
  Estoque tenían cada uno su cabecera, su tarjeta y su forma de decir que la lectura falló. Ahora usan los
  mismos componentes (`HistoryHeader`, `HistoryRecordCard`, `HistoryPager`, `HistoryStates`): la tarjeta a
  ancho completo con la acción en el cierre, la paginación abajo y el error con reintento.
- **La fecha de la tarjeta dejó de ser un emoji.** El emoji de calendario se dibuja como una hoja con una
  fecha fija impresa, así que todas las tarjetas mostraban el mismo "17 JUL" al lado de fechas distintas.
  Ahora es `ic_calendar` del propio proyecto (`HistoryDateLabel`).
- **Los números concuerdan con lo que cuentan.** "1 produtos lançados · 1 operadores" pasa a
  "1 produto lançado · 1 operador"; igual para cajas, unidades, cargas y días registrados (`<plurals>`).
- **Desactivar y eliminar dejaron de ser los botones más grandes de la tarjeta.** Pasaron de las píldoras de
  administración a acciones de texto (`HistoryActionButton`), con la destructiva en rojo y 48 dp de toque.
- **Montagem das Caixas separa los tipos de caja** con un interruptor por tipo, que limpia la selección del
  anterior en lugar de mezclar las dos cuentas.
- **El horario elige motorista en dos pestañas y con chapa.** Fleteros y Motoristas da Casa son pestañas
  separadas, la marca es múltiple y cada motorista recibe la chapa del camión en la misma pasada.
- **La tabla del horario alinea motorista, vehículo y chapa**, y la lixeira es un icono de 20 dp dentro de un
  toque de 48 dp.
- **El Histórico de Contagem ya no saca al operario del módulo**: abre como overlay de stock y volver lleva a
  la calculadora.
- **Las tarjetas de Compartilhar App ocupan el ancho completo** (`SectionCard`).
- **Las llamadas al ERP se identifican como `Android App / ERP`** también en el test de conexión, con
  `client=android · via=native`, para que el ERP distinga el aplicativo del navegador en su auditoría.

### Distribución Android

- Build **7003** fue el asset de GitHub Release `v0.7.0` hasta el reemplazo por el build 7004, con
  `versionCode 7003`, 11.187.920 bytes y sha256 `82fce07f…`.
- El tag `v0.7.0` no se movió: se reemplazaron los assets de la misma release.

---

## [0.7.0+7000] — 2026-10-31

### Añadido

- **Reporte con el ERP como única fuente de verdad.** El reporte del día se alimenta de `aero_movements` y
  separa los diez códigos de masas de todo lo demás, que se clasifica como **Recepción de Insumos**. Ambos
  bloques viven bajo una sola tarjeta y una sola acción de sincronización.
- **Operarios por asiento del ERP.** Cada asiento conserva el operario que la empresa registró. Si el nombre
  no resuelve a una cuenta, la fila ofrece `+ Crear Operario` en línea; si la cuenta existe pero está
  desactivada, se rechaza con `MASSAS_OPERATOR_INACTIVE`.
- **Alta explícita de operarios.** El botón `+ Registrar Operario` crea la cuenta con rol Trabajador, login
  sin puntos y contraseña de al menos 15 caracteres.
- **Espejo ERP en web y Android.** El snapshot del día queda disponible para toda la planta, con chips por
  operario, conciliación por número de asiento y lectura de solo lectura para los asientos de la empresa.
- **Vista móvil de iPhone** para el espejo y el panel de integración, con el panel de configuración reducido a
  URL, usuario y contraseña.

### Cambiado

- El **Reporte** dejó de leer `massa_launches`: la comparación de balance ya no se dibuja allí y queda en
  Lanzamiento de Masas, que es donde tiene sentido.
- La **importación de un asiento** se rechaza con `MASSAS_OPERATOR_NOT_LINKED` cuando el asiento no tiene
  operario vinculado, en lugar de atribuirlo a quien importa.
- La **verificación de actualización** de Android consulta `GET /api/app/latest-release` en lugar de la API
  anónima de GitHub.
- La tarjeta ERP apila título y acción por debajo de 420 dp para que quepan en pantalla de teléfono.

### Distribución Android (builds históricas)

- Build **7000** fue el asset inicial de GitHub Release `v0.7.0`; quedó reemplazada por la 7003.
- Build **7001** existe en respaldos; no fue publicada.
- Build **7002** fue el binario anterior de producción; quedó reemplazada por la 7003.
- Build **7003** es el asset actual y el binario de producción (ver la entrada `0.7.0+7003`). El tag `v0.7.0`
  no se movió.

---

## [0.6.3+6003] — 2026-10-31

### Corregido

- La tarjeta de reporte de masas interpreta correctamente la respuesta del backend (`name`/`displayName`,
  `erpOnly`/`onlyErp`, `operatorKey` y `entLans`), que antes quedaba vacía porque el contrato Kotlin no
  aceptaba el cuerpo.
- La pantalla **Compartir App** crea el operario antes de enviar el mensaje, con login sugerido desde el
  nombre y contraseña generada.

### Distribución Android

- Build **6003** distribuida por `/api/app/download-apk`; sin tag ni release en GitHub.

---

## [0.6.2+6002] — 2026-10-30

### Corregido

- Las negativas del módulo de masas llegan con `errorCode` y frase en portugués; Android resuelve primero el
  código, de modo que un `409` ya no aparece como un número de estado sin contexto.
- Un lanzamiento importado se atribuye al operario que nombra el asiento del ERP, con `erpOnly` cuando esa
  persona no tiene cuenta en Trindade, en lugar de atribuirlo a quien importó.

### Distribución Android

- Build **6002** distribuida por `/api/app/download-apk`; sin tag ni release en GitHub.

---

## [0.6.1+6001] — 2026-10-30

### Añadido

- La tabla unificada de masas solo ofrece la importación en el asiento que el backend atribuye al lector
  (`canImportRow`, sobre `owner_user_id`).
- Un día pasado es de solo lectura también en el teléfono, igual que en el servidor.

### Distribución Android

- Build **6001** distribuida por `/api/app/download-apk`; sin tag ni release en GitHub.

---

## [0.6.0+6000] — 2026-10-30

### Añadido

- **Paridad Android con el trabajo de Aero32 de la web:** llamadas nativas al WebService por OkHttp con Basic
  Auth leída del almacén cifrado, tabla única de masas sobre los tres estados del día, barra de balance y
  filtro universal por operario.
- Sincronización nativa del día hacia el espejo ERP y tarjeta permanente de masas en las dos pantallas de
  reportes.
- Sección **Integración ERP / Aero32** en el panel de administración.
- Regla de inmutabilidad: un lanzamiento que el ERP ya registró no ofrece editar ni eliminar, para ningún rol.

### Distribución Android

- Build **6000** distribuida por `/api/app/download-apk`; sin tag ni release en GitHub.

---

## [0.5.3+5003] — 2026-10-25

### Distribución Android

- La misma entrega de la build 514, cortada como `v0.5.3` porque la build 514 quedó sobre el tag `v0.5.2`,
  cuyos assets se reemplazaron dos veces. El tag publicado no se mueve ni se reutiliza.
- El workflow del tag construye, firma, verifica la huella del certificado y el `versionCode` empaquetado, y
  publica el APK junto al `.sha256` calculado sobre los bytes enviados.

### Mantenimiento

- Compuerta de pruebas verde en Android, backend y frontend.
- Documentación de la derivación de versión corregida a `major*1000000 + minor*1000 + patch`.
- Contrato OpenAPI regenerado con `MassasErrorResponse`.
- Corregido un test de lanzamiento de masas que dejaba el `viewModelScope` activo entre pruebas.

---

## [0.5.2+514] — 2026-10-24

### Mejorado

- **Perfil:** título en el encabezado junto a Volver y botón de descarga solo cuando existe una actualización
  real o una lectura que se puede reintentar.
- **Temperaturas:** el signo `-` solo existe al inicio; `±` reescribe el valor con un único signo y el campo
  acepta un solo separador decimal.
- **Horario de carga:** teclado numérico, máscara `HH:mm` y selector de hora del sistema.
- **Historial de stock:** lectura del resumen colectivo del día, con envío por WhatsApp o correo y calendario
  limitado a hoy y los treinta días anteriores.
- **Material 3:** sin colores literales fuera del tema y objetivos de toque de 48 dp.

### Distribución Android

- Build **514** publicada sobre `v0.5.2`; assets reemplazados dos veces.

---

## [0.5.2+513] — 2026-10-24

### Mejorado

- Toda la interfaz Android pasa a los tokens de Material 3: colores del esquema, superficies tonales, radio
  de 12 dp y objetivos de toque de 48 dp.
- Los seis paneles de administración confirman antes de escribir y muestran un diálogo de resultado.
- Perfil reorganizado en tarjetas.
- Calculadora de Assaí con título y ayuda en la misma línea.

### Distribución Android

- Build **513** publicada sobre `v0.5.2`.

---

## [0.5.2+512] — 2026-10-24

### Mejorado

- **Navegación Android:** diecisiete iconos vectoriales propios, encabezado sin texto, ocho pestañas raíz,
  menú lateral de trece entradas agrupadas en Operaciones y Administración.
- **Panel de administración:** Tareas y Conductores pasan a ser tarjetas para ambos roles.
- **Módulos raíz:** sin título repetido ni botón Volver en la raíz; las acciones de Historial y Ayuda quedan
  en la barra.
- **Calculador de stock:** opera siempre sobre hoy en São Paulo; la corrección de un día anterior es tarea
  del Historial de stock.
- **Distribución Android:** build **512**, publicada sobre `v0.5.2` con la derivación de versión corregida.

### Mantenimiento

- Se corrigió la derivación de `versionCode` que producía `502` para `v0.5.2` y habría sido un downgrade
  frente al `511` ya instalado.
- El `.sha256` lo genera el propio job de publicación sobre los bytes que sube.

---

## [0.5.1+511] — 2026-10-23

### Mejorado

- **Stock:** el mensaje y el correo dejan de incluir el código de producto; se añade el Resumen Colectivo del
  Día con el total del día.
- **Paridad web/Android** en la ausencia del código y en el resumen colectivo.

### Distribución Android

- Build **511** publicada sobre `v0.5.1`.

---

## [0.5.1+510] — 2026-10-23

### Mejorado

- Los ViewModels de administración (Usuarios, Vehículos, Categorías, Conductores, Tareas, Horarios y
  Auditoría) usan recursos de texto y resuelven el idioma activo en la pantalla.
- Doce claves nuevas por idioma con paridad `pt`/`es`.

### Distribución Android

- Build **510** publicada sobre `v0.5.1`.

---

## [0.5.1+509] — 2026-10-22

### Mejorado

- **Web:** renovación transparente de la sesión con refresh token y reintento único de la petición original.
- **Android:** pantallas administrativas traducidas y mensajes de error modelados como recursos.
- **Permisos:** editar y eliminar un lanzamiento de masas queda restringido al autor en la fecha corriente.
- **Fechas:** el backend rechaza lanzamientos futuros (`MASSAS_FUTURE_DATE`) y los selectores abren en
  `America/Sao_Paulo`.
- **Errores visibles:** las lecturas de vehículos y de versión/QR muestran el fallo con opción de reintentar.

### Distribución Android

- Build **509** publicada sobre `v0.5.1`.

---

## [0.5.1+508] — 2026-10-22

### Corregido

- La exportación de WhatsApp del reporte elimina el prefijo `MASSA` de los nombres de producto en
  `Por Operario:` y `Resumen Colectivo:`.

### Distribución Android

- Build **508** publicada sobre `v0.5.1`.

---

## [0.5.1+507] — 2026-10-22

### Mejorado

- **Lanzamiento de masas:** lanzamientos individuales por encima del resumen colectivo, filtro simultáneo por
  trabajador, nombres por producto, sin total general y con tarjetas ámbar.
- **WhatsApp:** vista previa con resumen colectivo y bloque `Por Trabajador:`; se elimina el prefijo `MASSA`.
- **Distribución Android:** build **507** publicada sobre `v0.5.1`.

---

## [0.5.1] — 2026-10-21

### Añadido

- **Módulo Lanzamiento de Masas** en web y Android: diez productos, resumen colectivo del día, historial,
  polling pasivo cada 15 segundos y exportación a WhatsApp.
- **Modo lectura** en fechas pasadas: sin calculadora, sin edición, sin polling y con retorno al historial.
- **Ayuda contextual** en los módulos principales.
- **Internacionalización** `pt-BR`/`es` con detección automática del locale y paridad de claves.
- **Detector de actualización** basado en digest y tamaño del binario instalado.
- **Panel:** tarjeta de Lanzamiento de Masas en tercera posición y encabezado simplificado.

### Distribución Android

- Builds **506** y **507** publicadas sobre `v0.5.1`.

---

## [0.5.0] — 2026-10-15

### Añadido

- **Calculadora de Assaí:** nueve productos, pedido solo en cajas enteras, validación al salir del campo y
  exportación por WhatsApp.
- **Calculador de stock:** catálogo de veinticinco productos en dos secciones, acumulación de cajas y
  unidades recalculadas, reset por producto y totales del día.
- **Historial de stock:** ruta propia, solo productos contados, selector de fecha, exportación y control de
  rol.
- **Paridad Android** de las tres superficies sobre el contrato publicado.

### Cambiado

- Correo del stock a la dirección de la planta.
- Sesión de acceso de dos horas; la ventana de intentos de login se mantiene en quince minutos.
- **Esquema revisión 5:** tabla `stock_counts`, aditiva y sin reescribir datos.

---

## [0.4.0] — 2026-10-14

### Añadido

- **Teléfono del conductor y del fletero** (`drivers.phone`), opcional, en web y Android.
- **Compartir nativo por WhatsApp** en el cronograma y en el reporte.
- **Envío directo, uno a uno,** a cada fletero del lote con teléfono conocido.
- **Tarjeta del cronograma activo** en el panel.

### Cambiado

- Ventana operativa de quince horas; después del corte, el día activo apunta a la próxima fecha de carga.
- Contrato del panel con `activeScheduleDate`, `activeScheduleCount` y `activeScheduleBatchDate`.

### Base de datos

- **Revisión 4:** columna `drivers.phone`, migración aditiva que no invalida sesiones.

---

## [0.3.0] — 2026-09-29

### Añadido

- **Paridad Android–Web completa:** once pantallas más Perfil, con navegación adaptativa, roles y catálogos.
- **Control de acceso por rol** centralizado en `RolePolicy`, alineado con los guards del backend.

### Base de datos

- **Revisión 3:** `users.security_version` con invalidación atómica de sesiones y refresh tokens.

### Seguridad

- Rate limiting y control de admisión en login y refresh.
- Revocación atómica de sesiones ante cambios administrativos y cambio de contraseña.
- Contratos OpenAPI para las operaciones administrativas y de auditoría.

---

## [0.2.1] — 2026-09-20

- Corrección de la verificación de actualización en Android y alineación de los digests del SDK de build.
- Visualización de la versión instalada en Perfil.

## [0.2.0] — 2026-09-20

- Primera versión pública del APK Android con firma oficial y automatización de release en GitHub Actions.
- Reportes de producción y cronograma de carga con exportación a WhatsApp.

## [0.1.0] — 2026-09-17

- Lanzamiento inicial de la plataforma web y de la infraestructura de producción de Trindade Massas.
