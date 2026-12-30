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

Solo lectura de verdad: todas las consultas pasan un guard que rechaza cualquier sentencia que no
sea `SELECT` simple, y la lectura corre dentro de una transacción que **siempre hace rollback**
(nunca `commit`), así que el agente no puede escribir ni dejar bloqueos vivos en la base del ERP.

## Estado: construido y probado en seco — NO instalado

- ✅ El código y sus tests con el Firebird simulado (`npm test`): el ciclo forma la instantánea,
  la publica con el token, y ante cualquier fallo no publica ni deja estado.
- ✅ El endpoint de ingesta y su credencial están en el backend (PR de esta etapa), verificados en
  el banco desechable con la misma forma de payload que este agente manda.
- ✅ La captura del tráfico del 2026-12-30 confirmó el camino Firebird: servidor 2.5.8 en el puerto
  3050, base `/aero32/aerosml/aerosml.gdb` en dialecto 1 con adjunto `ISO8859_1`, y las consultas
  de stock de `src/queries.js` iguales a las que corre AeroSML; no hay ruta MySQL ni HTTP para los
  saldos. El agente pide UTF8 al servidor para que Firebird translitere el texto (el driver
  `node-firebird@1.1.x` decodifica strings como UTF8 y no expone el dialecto en el attach).
- ⛔ **La autenticación contra Firebird sigue pendiente:** el diseño original suponía un usuario de
  solo lectura `TRINDADE_SYNC` en el servidor del ERP, pero **no se puede crear ese usuario**: la
  empresa solo pone la PC de Trindade y no da acceso de administración al servidor Firebird. La
  captura no reemplaza una prueba de conexión con credenciales reales; hasta que la empresa dé
  una credencial válida:
  - el agente recibe las credenciales por entorno (`FB_USER`/`FB_PASSWORD`) sin suponer ningún
    usuario concreto ni mecanismo;
  - **no se instala en la PC** y no se toca el servidor del ERP;
  - el instalador (`install/instalar-agente.ps1`) queda escrito pero marcado como no ejecutar.

## El día que exista la vía de acceso

1. Cargar en la PC las variables de entorno de máquina: `TRINDADE_SERVICE_TOKEN` (emitido en el
   servidor con `provision-service-token`, alcance `stock_snapshots:ingest`), `FB_DATABASE`
   (`/aero32/aerosml/aerosml.gdb`, la ruta que el propio cliente del ERP pide según la captura),
   `FB_HOST`/`FB_PORT` y las credenciales que la empresa defina.
2. Copiar esta carpeta a `C:\ProgramData\TrindadeEstoque`, correr `npm install`.
3. Una pasada a mano (`node src/main.js --once`) y verificar en Trindade que la instantánea llegó
   con procedencia `in_situ_agent` y que los saldos cuadran con la pantalla Consulta Saldo del ERP
   para dos o tres productos.
4. Registrar la tarea con `install/instalar-agente.ps1` y confirmar la segunda pasada automática.

## Configuración (entorno)

| Variable | Qué es |
|---|---|
| `TRINDADE_API_URL` | Base de la API (por defecto `https://trindademasas.duckdns.org`) |
| `TRINDADE_SERVICE_TOKEN` | El token de servicio de la ingesta (obligatoria) |
| `FB_HOST` / `FB_PORT` | El servidor Firebird (por defecto `192.168.25.250:3050`) |
| `FB_DATABASE` | La ruta de la base en el servidor (obligatoria) |
| `FB_USER` / `FB_PASSWORD` | Las credenciales de lectura — **pendientes de la empresa**, ver arriba |
| `PLANT_START_HOUR` / `PLANT_END_HOUR` / `PLANT_WEEKDAYS` | La ventana de planta (por defecto 06–18, lun–vie, America/Sao_Paulo) |

No hay variables `FB_DIALECT` ni `FB_CHARSET`: `node-firebird@1.1.9` no envía el dialecto en el
attach y fija la decodificación de strings en UTF8. La base del ERP es dialecto 1 y su cliente
adjunta en `ISO8859_1`; el agente pide `UTF8` para que Firebird translitere el texto.
