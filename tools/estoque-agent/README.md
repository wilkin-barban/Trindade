# Agente in situ de estoque — Trindade

El lector que alimenta el espejo de saldos: un servicio Node pequeño para la PC de la empresa que
cada 5 minutos en horario de planta lee los saldos del ERP (Firebird, puerto 3050) con las
consultas de las propias pantallas de estoque de AeroSML — extraídas de la captura del tráfico del
2026-12-30, en `src/queries.js` — y publica la instantánea cruda en
`POST /api/integration/aero/stock-snapshots` con la credencial de máquina (token de servicio de
alcance único). El servidor deriva el saldo (`EST_QUA − EST_OUT`); el agente manda componentes,
nunca un saldo calculado.

Sin estado propio: si la lectura falla no publica nada; si la publicación falla, la próxima
pasada vuelve a leer el ERP tal como esté. Nada se escribe en disco fuera del log de la tarea.

Solo lectura de verdad, por construcción y en tres piezas que se refuerzan: la lectura corre en
una transacción `READ COMMITTED READ ONLY` (el TPB lleva `isc_tpb_read`: el propio servidor
rechaza escrituras dentro de esa transacción), todas las consultas pasan un guard que rechaza
cualquier sentencia que no sea `SELECT` simple, y la transacción **siempre hace rollback**
(nunca `commit`), así que el agente no puede escribir ni dejar bloqueos vivos en la base del ERP.

## Estado: construido y verificado offline — NO instalado todavía

- ✅ El código y sus tests (`npm test`, 22 casos): el ciclo forma la instantánea, la publica con
  el token, y ante cualquier fallo no publica ni deja estado. Incluye la prueba de red del driver
  real contra un servidor Firebird falso (protocolo 11): el contrato del modo replay, byte a byte.
- ✅ El endpoint de ingesta y su credencial están en el backend, y las suites de saldos e ingesta
  corren en verde (51/51 en las enfocadas). El E2E desechable con el **dataset real** de la
  captura (solo 005000 completo con sus 485 lotes y los 7 movimientos reales; los demás
  productos con saldo atestiguado verificados ausentes, nunca fabricados) pasa entero: ingesta
  201, saldo derivado en el servidor, procedencia `in_situ_agent`, 400/401/403/429, revocación
  y atomicidad.
- ✅ La captura del tráfico del 2026-12-30 confirmó el camino Firebird: servidor 2.5.8 en el
  puerto 3050, base `/aero32/aerosml/aerosml.gdb` en dialecto 1 con adjunto `ISO8859_1`, y las
  consultas de stock de `src/queries.js` iguales a las que corre AeroSML; no hay ruta MySQL ni
  HTTP para los saldos. El agente pide UTF8 al servidor para que Firebird translitere el texto
  (el driver `node-firebird@1.1.x` decodifica strings como UTF8 y no expone el dialecto en el
  attach).
- ✅ **La autenticación contra Firebird tiene vía definida** (ya no es el bloqueo que esta
  página contaba): no existe administración del servidor para crear un usuario de solo lectura
  — la empresa de soporte del ERP ya no existe y quien trabaja el sistema es Wilkin —, así que
  el agente adjunta con la credencial del propio sistema en una de dos formas excluyentes por
  entorno: `FB_PASSWORD` (la contraseña plana) o `FB_PASSWORD_ENC` (el `isc_dpb_password_enc`
  ya calculado, tal como viaja en el attach del cliente del ERP). El modo replay necesita el
  driver parcheado: `node-firebird` queda fijado a la **1.1.9 exacta** con su lockfile propio y
  el parche versionado en `patches/` (ver `PATCHES.md`), que `npm ci` aplica solo en el
  `postinstall`. El valor de `FB_PASSWORD_ENC` es un secreto equivalente a la contraseña: vive
  solo como variable de entorno de máquina en la PC, nunca en este repo ni en los logs.
- ✅ La pasada trae instrumento de tiempos por fase (línea `[tiempos]` en el log): la lectura
  recorre **toda** la tabla SALDOESTOQUE, así que con N productos hace 3N+2 consultas
  secuenciales. La estimación de laboratorio (`node bench/load-estimate.js`, lector real contra
  un servidor falso en memoria, N=964) cuenta **2.894 consultas** por pasada y un punto de
  equilibrio de ~83 ms por consulta contra el límite de 4 minutos de la tarea: la cifra que
  manda es la de la primera pasada real, medida con el instrumento.
- ⛔ **No instalado en la PC todavía.** Falta la sesión en vivo (runbook del frente): instalar
  Node y el agente, cargar los secretos de máquina, emitir el token de servicio, el smoke test
  de attach, la primera pasada manual **medida** y el contraste de dos o tres saldos contra la
  pantalla Consulta Saldo del ERP. La tarea programada se registra solo tras dos ciclos
  limpios; hasta entonces el instalador (`install/instalar-agente.ps1`) no se ejecuta.

## El día de la instalación (resumen; el detalle va en el runbook)

1. Cargar en la PC las variables de entorno de máquina: `TRINDADE_SERVICE_TOKEN` (emitido en el
   servidor con `provision-service-token`, alcance `stock_snapshots:ingest`), `FB_DATABASE`
   (`/aero32/aerosml/aerosml.gdb`, la ruta que el propio cliente del ERP pide según la captura),
   `FB_HOST`/`FB_PORT`, `FB_USER` y **una sola** de `FB_PASSWORD` / `FB_PASSWORD_ENC`.
2. Copiar esta carpeta a `C:\ProgramData\TrindadeEstoque` y correr `npm ci` (aplica el parche
   del driver; verificar que `patches/` viajó con la copia).
3. Smoke test de attach y una pasada a mano (`node src/main.js --once`) revisando la línea
   `[tiempos]`; verificar en Trindade que la instantánea llegó con procedencia `in_situ_agent`
   y que los saldos cuadran con la pantalla Consulta Saldo del ERP para dos o tres productos.
4. Registrar la tarea con `install/instalar-agente.ps1` solo tras la segunda pasada limpia y
   confirmar la primera automática.

## Configuración (entorno)

| Variable | Qué es |
|---|---|
| `TRINDADE_API_URL` | Base de la API (por defecto `https://trindademasas.duckdns.org`) |
| `TRINDADE_SERVICE_TOKEN` | El token de servicio de la ingesta (obligatoria) |
| `FB_HOST` / `FB_PORT` | El servidor Firebird (por defecto `192.168.25.250:3050`) |
| `FB_DATABASE` | La ruta de la base en el servidor (obligatoria) |
| `FB_USER` | El usuario del attach (obligatoria) |
| `FB_PASSWORD` | La contraseña plana — una de las dos formas de credencial (excluyentes) |
| `FB_PASSWORD_ENC` | El `isc_dpb_password_enc` ya calculado (modo replay, driver parcheado — ver `PATCHES.md`). Secreto de máquina: nunca en el repo ni en los logs |
| `PLANT_START_HOUR` / `PLANT_END_HOUR` / `PLANT_WEEKDAYS` | La ventana de planta (por defecto 06–18, lun–vie, America/Sao_Paulo) |

Con las dos credenciales a la vez, o sin ninguna, la configuración se rechaza y el agente no
arranca. Ningún mensaje de error incluye el valor de una credencial.

No hay variables `FB_DIALECT` ni `FB_CHARSET`: `node-firebird@1.1.9` no envía el dialecto en el
attach y fija la decodificación de strings en UTF8. La base del ERP es dialecto 1 y su cliente
adjunta en `ISO8859_1`; el agente pide `UTF8` para que Firebird translitere el texto.
