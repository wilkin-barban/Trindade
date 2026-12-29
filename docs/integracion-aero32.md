# Integración Aero32 ↔ Trindade: auditoría de ingeniería inversa y referencia técnica

Documento de referencia para la interoperabilidad entre los módulos operativos de Trindade y el ERP de la empresa
(**Aero32 / AeroSML**, cliente Windows del proveedor Aero Informática). Conserva la auditoría técnica del ERP; el
flujo operativo implementado está en [integracion-aero-masas-web.md](integracion-aero-masas-web.md) y los contratos
exactos de los endpoints en [registro-integracion-aero-webservice.md](registro-integracion-aero-webservice.md).

Todo lo que sigue proviene de **análisis estático de solo lectura** sobre una copia de trabajo del cliente en Linux.
El host Windows de producción no se modificó: los binarios se copiaron, se desempacaron y se analizaron fuera de él.

- Fecha: 2026-10-25 (cliente de escritorio) · 2026-10-26 (cliente móvil Android)
- Alcance: cliente `aerosml.exe` (versión portable instalada en el equipo de la empresa), DLLs auxiliares y archivos de configuración exportados; más el cliente móvil Android de stock (`br.com.aerosytem.Estoque`, v2.0.0) copiado del teléfono (§13).
- Estado: **auditoría cerrada; integración implementada y en producción desde las versiones 0.6.x/0.7.0**. La integración usa el **WebService HTTP de la fábrica**, no escritura directa sobre Firebird. Las secciones 5–8 se conservan como análisis de alternativas y riesgos, no como trabajo pendiente.
- Dirección de producción: `http://192.168.25.250:1453/api`. Las direcciones `192.168.1.50:8000` que aparecen en ejemplos son ilustrativas.
- Seguridad: este documento no reproduce contraseñas, API keys ni secretos del entorno analizado.

## 0. Implementación actual

| Pieza | Dónde vive | Qué hace |
| --- | --- | --- |
| Panel web de integración | `packages/frontend/src/pages/massas/AeroIntegrationPanel.tsx` y `lib/aero-*.ts` | Guarda URL y usuario, escribe la contraseña una sola vez en el cofre del servidor, prueba la conexión por ticket, encola lanzamientos y lee el espejo |
| Cofre del ERP | `packages/backend/src/modules/integration/vault.crypto.ts` y `aero.settings.service.ts` sobre `aero_integration_settings` | Cifra la contraseña del WebService con AES-256-GCM; la clave vive en el entorno, no en la base |
| Tickets del puente | `packages/backend/src/modules/integration/aero.tickets.service.ts` sobre `aero_bridge_tickets` | Emite y canjea tickets de un solo uso de 120 s; guarda solo el SHA-256 del token |
| Puente iOS | Scriptable, script `Aero32Bridge` (`packages/frontend/scriptable/Aero32Bridge.js`, servido en `/Aero32Bridge.js`) | Recibe `{ ticket, ticketUrl }` por deep link, canjea el ticket por el sobre `{ url, method, headers, body, callback }` y hace el `POST` fuera de Safari para alcanzar HTTP local desde una página HTTPS |
| Cliente Android | `packages/android/app/src/main/java/com/trindade/app/aero/` | Llama al WebService directamente desde la red de la planta, con Basic Auth y ajustes cifrados |
| Backend de integración | `packages/backend/src/modules/integration/` | Cofre, tickets, bitácora, validación y snapshot de movimientos del día |
| Espejo persistido | Tabla `aero_movements` (revisiones 7–9) | Snapshot del día compartido por toda la planta |
| Reporte del día | `GET /api/massas-launch/report` | Clasifica masas vs insumos a partir del espejo del ERP |

### 0.1 Cofre del servidor y ticket de un solo uso

Desde la revisión **10** del esquema, la contraseña del WebService no vive en el navegador. El reparto es:

| Pieza | Qué guarda | Dónde |
| --- | --- | --- |
| `aero_integration_settings` | Una fila por operador (`user_id`) con `ws_url`, `erp_username`, `password_ciphertext`, `password_iv`, `password_tag`, `key_version` | SQLite |
| `AERO_VAULT_KEY` | Clave de 32 bytes en base64 para AES-256-GCM, inyectada por el entorno | `.env` de producción, gitignored, y `docker-compose.yml` |
| `aero_bridge_tickets` | `token_hash` (SHA-256), `user_id`, `action`, `endpoint`, `body`, `bodies`, `callback_url`, `expires_at`, `used_at` | SQLite |

Contratos del servidor:

| Método y ruta | Guard | Qué hace |
| --- | --- | --- |
| `GET /api/integration/aero/settings` | `authenticate` + `requireRole('Administrador', 'Trabalhador')` | Devuelve el cofre del operador autenticado: `{ configured, wsUrl, username, hasPassword, updatedAt }`; nunca la contraseña ni el ciphertext |
| `PUT /api/integration/aero/settings` | ídem | `{ wsUrl, username, password? }`; una contraseña no vacía reemplaza, vacía o ausente conserva |
| `DELETE /api/integration/aero/settings` | ídem | Borra el cofre y los tickets pendientes del operador autenticado (`204`) |
| `POST /api/integration/aero/bridge-tickets` | ídem | `{ action, payloads, callbackPath? }` → `{ ticket, ticketUrl, expiresAt }`, usando el cofre del operador autenticado |
| `POST /api/integration/aero/bridge-tickets/redeem` | Ticket bearer (`X-Trindade-Ticket`) | Devuelve el sobre `{ url, method, headers, body, bodies?, callback, resultUrl, steps? }` |

`redeem` es **unauthenticated por diseño**: la credencial es el ticket bearer de un solo uso y el llamador es
Scriptable, que no tiene sesión. Exigir JWT rompería el caso que el diseño resuelve. El token se lee del header
`X-Trindade-Ticket`, nunca de la URL, y la respuesta lleva `Cache-Control: no-store`.

Para `entrada`, `entrada_lote` (Lanzamiento de Masas) y `saida` (Salida / Baixa), el sobre canjeado agrega
`steps` con dos pasos en orden:
1. Paso 1 (escritura): `url` = `${base}/${ticket.endpoint}` (`entradasitem` o `saidasitem`),
   `method: 'POST'`, `body`/`bodies` del ticket.
2. Paso 2 (lectura del día): `url` = `${base}/movimentoitem?_method=PATCH`, `method: 'POST'`, `body` con `CODFOR: null`,
   `NOMUSU: null`, `CODPRO: null`, `DTINI`/`DTFIM` desde la fecha del primer payload (`ENT_DTA` en entradas,
   `PED_DTA` en salidas), `ENTSAI: 'E'` en entradas y `ENTSAI: 'S'` en salidas, `_method: 'PATCH'`.
Ambos pasos llevan los mismos encabezados Basic. Se conservan `url`, `method`, `body`/`bodies` legacy en el sobre
para que un script viejo que ignore `steps` siga lanzando normalmente.

El flujo completo:

1. La página pide el ticket con la acción (`entrada`, `entrada_lote`, `movimentos` o `test`) y los payloads ya
   armados por el código existente.
2. El API mapea el endpoint (`entradasitem`, `movimentoitem?_method=PATCH`, `usuarios`), serializa `body` y
   `bodies`, valida el callback contra el origen de `PUBLIC_APP_URL`, guarda el hash del token y responde.
3. La página abre Scriptable con el deep link
   `scriptable:///run/Aero32Bridge?ticket=<token>&ticketUrl=<url codificada>`.
4. El script hace `POST` a `ticketUrl` con `X-Trindade-Ticket` y sin cuerpo.
5. El API busca por hash, marca `used_at` en la misma transacción, descifra la contraseña y devuelve el sobre.
6. El script envía contra el ERP exactamente lo que enviaba antes y vuelve al `callback`.

El sobre conserva `body` y `bodies` como **texto JSON**, no como objetos: el script manda ese texto tal cual en el
cuerpo del `POST`, así que la página no arma el pedido y el servidor sigue siendo el único que conoce la credencial.

### 0.2 Puente iOS: Scriptable en lugar del Atajo

El proceso nativo que habla con la red de la fábrica es un script de **Scriptable**, no un Atajo. La página sigue
pidiendo el ticket a `POST /api/integration/aero/bridge-tickets` exactamente como antes; lo único que cambia es el
enlace profundo que abre ese proceso:

```text
scriptable:///run/Aero32Bridge?ticket=<token>&ticketUrl=<url codificada>
```

| Pieza | Dónde vive | Qué hace |
| --- | --- | --- |
| Fuente del script | `packages/frontend/scriptable/Aero32Bridge.js` | JavaScript del puente, sin envoltorio ni escapado |
| Asset que usa la UI | `/Aero32Bridge.js` | JS **crudo**, copia idéntica de la fuente que `scripts/build-scriptable.mjs` publica en `packages/frontend/public/Aero32Bridge.js`; Vite lo copia al build |
| Artefacto interno | `/Aero32Bridge.scriptable` | El mismo texto envuelto en el JSON de Scriptable (`name`, `script`, icono). Ninguna pantalla ofrece su descarga |
| Nombre | `Aero32Bridge` | Constante de integración; el URL scheme lo usa y el usuario no lo configura |
| Instalación | **Copiar código para Scriptable** → Scriptable → **+** → pegar → renombrar | Deja el script en la app con el nombre que el deep link necesita |

Instalación, una sola vez por teléfono: Scriptable se instala desde la App Store
(<https://apps.apple.com/app/scriptable/id1405459188>), el operador toca **Copiar código para Scriptable** en el panel
o en el diálogo, abre Scriptable, toca **+**, pega el código y renombra el script a **`Aero32Bridge`**. No se arman
acciones a mano y **no se descarga ningún archivo**.

El `.scriptable` dejó de usarse para instalar porque es un JSON: al pegarlo en el editor de Scriptable se ejecuta el
objeto entero y el parser falla en el primer `:` de `"name"` con `SyntaxError: Unexpected token ':'`. El texto que
Scriptable ejecuta es el de adentro de `script`, así que el camino corto es copiar ese código. El paso
**Compartir → Scriptable** y la descarga del `.scriptable` fueron retirados de la UI; el archivo queda como artefacto
interno del build, no como instalación.

Qué hace el script en cada ejecución:

1. Lee `args.queryParameters.ticket` y `args.queryParameters.ticketUrl`; si falta alguno, avisa y termina sin
   inventar callback.
2. Canjea el ticket con `POST` a `ticketUrl`, header `X-Trindade-Ticket`, `Accept: application/json`, sin cuerpo,
   `allowInsecureRequest = true` y `timeoutInterval` explícito (8–10 s). Si el canje no llega (sin internet), muestra
   un `Alert` corto y termina sin callback. La respuesta es el sobre `{ url, method, headers, body, bodies?, callback, resultUrl?, steps? }`.
3. Si el sobre incluye `steps` (`entrada`, `entrada_lote` o `saida`), ejecuta en orden cada paso en el mismo viaje:
   - Paso 1 (lanzamiento): envía a la URL del paso con su método y encabezados cada cuerpo (`bodies` o `body`). Si el
     primer intento falla, corta y vuelve con código estructurado (`erp_timeout` o `erp_unreachable`), destino seguro, índice del cuerpo e incertidumbre si era escritura.
   - Paso 2 (lectura del día): consulta `movimentoitem?_method=PATCH`. Si falla la lectura, no anula el lanzamiento
     previo y registra el error.
   - Empaqueta el resultado compuesto `{ launch, read }`. Si supera la guarda de 2 MB del cofre, reemplaza `read` por `read_omitted_too_large`
     para asegurar el reporte de `launch` y decir que la lectura se omitió por tamaño.
   Si el sobre no incluye `steps`, ejecuta el comportamiento legacy de un solo paso enviando `bodies` o `body`.
4. Envía el resultado a `resultUrl` vía `POST` (con `X-Trindade-Ticket`). Solo regresa con `&aero_result=stored`
   si Trindade aceptó guardarlo; si el guardado falla o responde HTTP de error, vuelve con
   `aero_error=result_not_stored`, HTTP status si Scriptable lo expone e incertidumbre en escrituras. Si
   `resultUrl` no está presente, vuelve con el resultado codificado en la query string. Termina con `Script.complete()`.
5. Al volver al frontend, si `read` está presente y válido, guarda el snapshot y responde por la fila/movimiento
   concreto: conciliado con `ENT_LAN`, parcial con productos, o aceptado pero sin asiento coincidente. Si falta o
   falló la lectura, lo dice y deja **Verificar no ERP**; no afirma conciliación sin asiento.

Diagnóstico de red: **el SSID no se puede leer**. iOS entrega el nombre de la red Wi-Fi solo a apps nativas con
permiso de ubicación precisa y el entitlement correspondiente; Safari y Scriptable no exponen esa API. Lo que el
script mide es si **el host del ERP responde**: un error de red o un timeout en el primer `POST` corta el lote y
devuelve un callback estructurado sobre `callback` (`erp_timeout`/`erp_unreachable`, `aero_endpoint` seguro,
`aero_body_index`, `aero_side` en movimientos, `aero_http_status` si existe y `aero_uncertain=1` en escrituras),
porque no tiene sentido esperar los demás payloads. Una respuesta HTTP del ERP (incluido `4xx`/`5xx`) **no** es un
error de red: vuelve como `erp_http_error` con status. `wifi_required` solo se acepta como código legacy de puentes
viejos; el puente v2.2.0 ya no lo emite para todo fallo.

Límites del script: no registra ni muestra `Authorization`, el ticket ni contraseñas, y no guarda estado. En
consecuencia, lo que se retira es la receta numerada de 23 acciones, los botones para copiar valores y el enlace de
iCloud: no hay acciones que renumerar ni cuenta de acciones que mantener. El contrato del servidor no cambia y el
backend no cambia.

El resto de este documento explica **cómo funciona el ERP por dentro** y por qué se eligió el WebService como
camino de integración. Para operar la integración no hace falta leerlo completo; para diagnosticar un endpoint o
entender sus límites, sí.

### 0.3 Anti-duplicado por incertidumbre ERP (revisión 23)

Cada cuerpo ERP (grupo de Masas o item de Salida) tiene una unidad durable en
`aero_dispatch_units`. Derivarla del ticket/claim no alcanzaba: el ticket canjeado sin
resultado se purga a los 15 minutos y el claim vence a los 10, que fue el hueco del caso
#546 (timeout sin resultado guardado, el ERP sí grabó ENT_LAN 36869 y el reintento creó
36871).

- Ticket web emitido: unidad `armed`. Canjeado, o claim Android concedido (el plan ya viaja
  en la respuesta): `uncertain` hasta un desenlace cierto.
- Éxito del ERP sin asiento espejado: `confirmed`. Rechazo cierto: `failed`.
- `uncertain`/`confirmed`/`reconciled` bloquean en el **backend** todo ticket/claim nuevo
  que toque la fila/item: 409 `AERO_BRIDGE_UNCERTAIN` (Masas/Salida web y Android Masas) o
  `SALIDA_ERP_UNCERTAIN` (claim Android de Salida), con mensaje de verificar antes de
  reenviar. Presentar `previousAttemptId` no sortea el bloqueo del mismo item; los items
  disjuntos de un lote parcial siguen enviables.
- La resolución ocurre al ingerir un snapshot: solo una lectura posterior al intento, del
  día/lado correctos, concilia (`reconciled`, consumiendo el asiento) o verifica la ausencia
  (`verified_absent`, solo si la lectura es completa, sin asientos descartados). Una lectura
  con descartados y sin asiento coincidente no prueba ausencia y la fila sigue bloqueada.
- `verified_absent`/`failed` vence el claim en el acto: relanzar el mismo movimiento no
  espera el TTL de 10 minutos (caso Salida #66, deadlock SQLSTATE -913 con auto-lectura sin
  asiento). El claim se vence, no se borra, para que el veredicto de ese attempt todavía
  pueda registrarse.
- Deadlock -913: el host respondió y el ERP rechazó por conflicto de bloqueo; no es host
  inalcanzable. Aun así es incierto hasta que la lectura posterior pruebe que no grabó.
  Web y Android lo nombran así (pt/es) y ofrecen **Verificar**.
- Android clasifica como inciertos timeout/transporte, HTTP 5xx/408, respuesta sin
  `success` legible y deadlock; un `success: false` explícito u otro 4xx es rechazo cierto
  liberable. Tras incertidumbre o parcial, Android auto-lee el lado S/E con el read-attempt
  del plan para que el servidor resuelva la unidad.
- El veredicto Salida acepta desenlace por item (`sentItemIds`/`failedItemIds`/
  `uncertainItemIds`, disjuntos y dentro de la cadena reclamada); sin listas, `sent`
  confirma la cadena y `partial`/`failed` no resuelve nada (fail-closed).
- Liberar un claim solo resuelve lo que provablemente no escribió: rechazo definitivo
  Android afirmado por su titular o ticket web nunca canjeado. Una unidad web ya canjeada
  sigue incierta aunque se libere el claim.
- Backfill 22→23: tickets de escritura canjeados y claims sin ticket nacen con su desenlace
  o inciertos, reconciliando contra asientos del espejo de snapshots posteriores al intento.
  Si ticket y claim ya se purgaron/liberaron, no hay evidencia durable que reconstruir.


---

## 1. Resumen ejecutivo

**Hallazgo principal: Aero32 no expone una API HTTP para sus operaciones nucleares.** Es un monolito de escritorio
en Delphi que habla **directamente con Firebird** (protocolo nativo, puerto 3050) mediante FireDAC y, en rutas
heredadas, dbExpress/BDE. No hay capa de servicio que Trindade pueda consumir: toda la lógica de negocio está en el
ejecutable y en objetos de base de datos (procedimientos y triggers).

Consecuencias directas:

1. La única vía de datos es la base Firebird (`aerosml.gdb`, dialecto **1**), con **una base por empresa** (`EMPRESA.EMP_GDB`).
2. Escribir stock "a mano" desde Trindade significa **replicar una secuencia transaccional** que hoy ejecuta el
   cliente Delphi: saldo (`SALDOESTOQUE`), costo medio (`CUSTOMEDIO`), contadores (`KEYCONT`) y, según la ruta,
   documentos (`ENTRADA`/`ENTRADADET`) u orden de producción (`OPR00000`/`OPR10000`).
3. Existe una **segunda base, MySQL, para el producto móvil del proveedor** (`Aeromobile`), alimentada por un
   conector propio. Es una vía de solo lectura de catálogo, no un canal de escritura fiable para producción.
   El cliente móvil de stock y el de fuerza de ventas usan replicación por scripts PHP y espejo SQLite (§13).
4. El "lanzamiento de masas" tiene un equivalente nativo confirmado: el módulo **Estoque Avulso** con tipo de
   lanzamiento **Industrialização** (y su variante **Acerto**), más el módulo **Ordem de Produção** con fórmulas
   (`PROF0000`/`PROM0000`).

**Recomendación**: no escribir tablas de Aero desde el backend de Trindade en la fase 1. Empezar con **lectura**
(catálogo, saldos, operaciones) para validar el modelo, y habilitar la escritura recién con un **puente on-prem**
que reproduzca la secuencia por transacción, credenciales propias y auditoría. Detalle y alternativas en §8.

---

## 2. Método, evidencia y límites

### 2.1 Qué se hizo (reproducible)

| Paso | Técnica | Resultado |
| --- | --- | --- |
| Copia del cliente | `scp` desde `ssh windows` a zona aislada | `aerosml.exe`, `AEROLib.dll`, `AeroNFe.dll`, `aeroconecta.exe`, `KIRConfig.exe`, INIs, `.reg`, `idapi32.cfg`, `iphist.dat` |
| Desempaquetado | `upx -d` sobre ejecutables comprimidos | `aerosml.exe` 11,7 MB → 52,5 MB |
| Cadenas | extracción ASCII y UTF-16, indexada por línea | >9.500 sentencias SQL; ~1.600 candidatas a catálogo de parámetros (93 validadas en el rango `005xxx`–`006xxx`) |
| Formularios | parseo de recursos `RT_RCDATA` (DFM binario, firma `TPF0`) | **1.134 recursos**, **943 formularios** `TF_*` con sus datasets, `SQL.Strings`, `FieldDefs` y parámetros |
| Índice SQL | extracción de `INSERT/UPDATE/DELETE/FROM/JOIN` por formulario | mapa tabla → formularios que la escriben/leen (§14-B) |

Herramienta reutilizable: [`scripts/aero32/dfm_extract.py`](../scripts/aero32/dfm_extract.py). Se debe volver a
ejecutar cuando el proveedor actualice el cliente: el esquema cambia sin aviso y sin documentación pública.

### 2.2 Límites explícitos

- **No** se accedió a la base de datos real: no hay metadatos `RDB$` (triggers, generadores, procedimientos) ni
  datos. Todo lo afirmado sobre triggers o procedimientos es **inferencia desde el cliente** y está marcado como tal.
- **No** se ejecutó el cliente ni se instalaron dependencias en Windows.
- Los secretos del entorno (contraseñas ofuscadas, API keys) **no se reproducen** en este documento (§10).
- El análisis del código Delphi (handlers de eventos) es parcial: se leyeron los datasets y su SQL declarado, no la
  lógica procedural completa de cada `OnClick`.

---

## 3. Arquitectura del sistema Aero32

### 3.1 Stack observado

| Capa | Tecnología | Evidencia |
| --- | --- | --- |
| Cliente | Delphi / C++Builder, VCL, formularios MDI (`fsMDIChild`) | DFMs `TF_*`, 943 formularios |
| Acceso a datos (actual) | **FireDAC** (`TADQuery`, `TADTransaction`, `TADUpdateSQL`), módulo `F_DMFD.AeroSisFD` | `TF_DMFD`, `AeroSisFD`, `TrGeral` |
| Acceso a datos (heredado) | dbExpress InterBase (`dbexpint.dll`, `getSQLDriverINTERBASE`) y BDE (`idapi32.cfg`) | cadenas del ejecutable |
| Driver nativo | `fbclient.dll` (y `gds32.dll` por compatibilidad) | `isc_attach_database`, `isc_dsql_*` |
| Motor | **Firebird**, `Protocol=TCPIP`, puerto **3050**, `SQLDialect=1` | plantillas de conexión en el binario |
| Reportes | `TPrintFast`, `TRLXLSPageSetup` (export a Excel), export a PDF/planilla | DFMs |
| Fiscal | `AeroNFe.dll`, ACBr (NFe/CTe/MDFe), `Capicom` | DLLs y formularios `TF_NOTAFISCAL*` |
| App móvil del proveedor | MySQL remoto (`3306`) + endpoint HTTP `…/aeromob/` | `AeromobConfig.reg`, cadenas `MYSQL`, `AeroMobile` |

### 3.2 Dónde vive la configuración de conexión

La conexión principal **no** está en los `.INI` (esos solo guardan estado de ventanas): está en el registro.

```
HKCU\Software\Aero Informatica\AeroSML\DBAERO        ← conexión Firebird del ERP (form TF_ConfiguracaoBanco)
HKCU\Software\Aero Informatica\Aeromobile            ← conector AeroMobile (Firebird + MySQL + API key)
```

Formato de parámetros observado (plantillas FireDAC dentro del binario):

```
Protocol=TCPIP
Database=<ruta o alias de la base>
User_Name=<usuario>
Password=<secreto>
SQLDialect=1            ← dialecto heredado: fechas y strings con semántica antigua
RoleName=
```

Existe además `iphist.dat` (historial de IPs de servidor) y `TF_Registry` (registro/serial de licencia del producto).

**Dato de red observado** (export de registro del equipo de la empresa, en el conector móvil):

- Firebird on-prem: `192.168.25.250`, base `/aero32/aerosml/aerosml.gdb`, usuario `SYSDBA`.
- MySQL del proveedor: host `aeromob.vpshost8232.mysql.dbaas.com.br`, puerto `3306`, esquema `aeromob`, usuario `aeromob`.
- `COMMIT=1000` (tamaño de lote del sincronizador).

### 3.3 Multiempresa: una base por empresa

La tabla `EMPRESA` incluye `EMP_GDB` (ruta de la base) y `EMP_ALIAUX` (alias), editables desde `TF_EMPGDBUPDATE`:

```sql
SELECT EMP_COD, EMP_NOM, …, EMP_GDB, …, EMP_ALIAUX, … FROM EMPRESA WHERE EMP_COD = :EMP_COD
INSERT INTO … (EMP_COD, EMP_GDB, EMP_ALIAUX) VALUES (:NEW_EMP_COD, :NEW_EMP_GDB, :NEW_EMP_ALIAUX)
```

Implicación: **el stock no es global**; cada empresa/filial es un archivo `.gdb` distinto. Cualquier integración
necesita resolver `empresa → base` antes de escribir, y las tablas de producción usan sufijo numérico por empresa
(`OPR00000`, `OPR10000`, `OPR20000` aparecen en el binario). Verificar la regla exacta en sitio (§11-A, consulta 3).

### 3.4 Componentes auxiliares

- `AeroNFe.dll` / ACBr: emisión y distribución de NF-e, CTe, MDFe.
- `KIRConfig.exe`: configurador (impresoras/reportes).
- `aeroconecta.exe`: conector del ecosistema móvil.
- Módulo `Aeromobile`: replica catálogo y pedidos entre Firebird y MySQL; el ERP muestra "Permite liberar pedido
  AeroMobile" y "Avisar Clientes Novos Cadastrados no AeroMob".

---

## 4. Modelo de datos relevante

Nomenclatura Aero: prefijo de 3-4 letras por tabla (`PRO`, `EST`, `ENT`, `OPE`, `MED`, `LOG`, `F_`), y en las tablas
"nuevas" (fórmulas, OP) columnas con prefijo `F_`. Tipos numéricos con 2-4 decimales para cantidades.

### 4.1 `SALDOESTOQUE` — saldo por producto

Una fila por producto (clave `EST_PRO`). El saldo se reparte en columnas, no en filas por depósito.

```sql
-- lectura que usa el cliente (FetchRow de QrySaldoEstoque)
SELECT EST_PRO, EST_QUA, EST_COM, EST_VEN, EST_VAL, EST_CUS, EST_PRA, EST_SEM,
       EST_G01, EST_G02, EST_G03, EST_G04, EST_G05, EST_G06, EST_G07, EST_G08,
       EST_G09, EST_G10, EST_G11, EST_G12, EST_FOR, EST_DEP, EST_ENT, EST_SAI,
       EST_EGF, EST_AGF, SAL_TRO, EST_TELVEN, SAL_VIR, EST_OUT, SAL_ESTOUT,
       EST_CUSANT, EST_SALDIS, EST_QUA2, EST_CUS2, EST_VLRFOR, EST_QTDCONT,
       EST_QTDINI, EST_SALATU, EST_TABFOR, EST_ALTER, EST_IPL, EST_QRT, EST_QUABKP
FROM SALDOESTOQUE
WHERE EST_PRO = :EST_PRO
```

```sql
-- escritura (TADUpdateSQL declarado en TF_EstoqueAvulso)
INSERT INTO SALDOESTOQUE
  (EST_PRO, EST_QUA, EST_FOR, EST_DEP, EST_ENT, EST_SAI, EST_EGF, EST_AGF,
   EST_TELVEN, SAL_VIR, EST_OUT, SAL_ESTOUT)
VALUES
  (:NEW_EST_PRO, :NEW_EST_QUA, :NEW_EST_FOR, :NEW_EST_DEP, :NEW_EST_ENT, :NEW_EST_SAI,
   :NEW_EST_EGF, :NEW_EST_AGF, :NEW_EST_TELVEN, :NEW_SAL_VIR, :NEW_EST_OUT, :NEW_SAL_ESTOUT)

UPDATE SALDOESTOQUE SET
  EST_QUA = :NEW_EST_QUA, EST_FOR = :NEW_EST_FOR, EST_DEP = :NEW_EST_DEP,
  EST_ENT = :NEW_EST_ENT, EST_SAI = :NEW_EST_SAI, EST_EGF = :NEW_EST_EGF,
  EST_AGF = :NEW_EST_AGF, EST_TELVEN = :NEW_EST_TELVEN, SAL_VIR = :NEW_SAL_VIR,
  EST_OUT = :NEW_EST_OUT, SAL_ESTOUT = :NEW_SAL_ESTOUT
WHERE EST_PRO = :OLD_EST_PRO
```

Semántica de columnas (inferida de uso y de los parámetros `006xxx`):

| Columna | Uso observado |
| --- | --- |
| `EST_QUA` | saldo general del producto |
| `EST_DEP` | saldo de **depósito** (parámetro 006025: saldo por depósito S/N) |
| `EST_ENT` / `EST_SAI` | acumulados de entrada/salida |
| `EST_EGF` / `EST_AGF` | saldos de "estoque gerenciado" / agrícola-fiscal (variantes del mismo stock) |
| `EST_CUS`, `EST_CUSANT`, `EST_CUS2` | costo actual / anterior / alternativo |
| `EST_G01…G12` | saldos por **grade** (talle/color): hasta 12 posiciones |
| `EST_TELVEN`, `SAL_VIR`, `EST_OUT`, `SAL_ESTOUT` | saldo de telas/venta, saldo virtual, salidas pendientes |
| `EST_QTDCONT`, `EST_QTDINI` | contador y saldo inicial de inventario |
| `EST_SALATU`, `EST_ALTER`, `EST_IPL`, `EST_QRT`, `EST_QUABKP` | saldo actualizado, marca de alteración, y respaldos de saldo |

Tablas satélite de saldo: `SALDOESTOQUECLIENTE` (saldo por cliente, clave `SAL_CLI + SAL_PRO`),
`SALDOESTOQUECLIENTEDIARIO`, `SALDOESTOQUETIPOPH` (saldo por tipo/PH), `saldoestoquesetoremp`, `SALDOLOTESETOR`,
`SALDODEPOSITOPROPRIEDADE`, `PRODUTO_SALDOESTOQUEPALM` (coletor portátil).

### 4.2 `PRODUTO` — catálogo

Campos usados en las consultas de stock: `PRO_COD` (clave, string), `PRO_DES`, `PRO_DESGRA`, `PRO_GRU`, `PRO_MAT`
(materia prima: `PRO_MAT = 1` en la consulta de "producto intermedio"), `PRO_UNI`, `PRO_PES`, `PRO_PRA`, precios.

### 4.3 `ENTRADA` / `ENTRADADET` — documento de entrada

Cabecera y detalle de notas de entrada (compra, devolución, ajuste documentado):

```sql
INSERT INTO ENTRADA
  (ENT_EMP, ENT_COD, ENT_FOR, ENT_LAN, ENT_DTA, ENT_TOT, ENT_ICMBAS, ENT_ICMVLR,
   ENT_OUT, ENT_OPE, ENT_CTA, ENT_COF, ENT_DTMOVI, ENT_SER, ENT_PRO, ENT_CLIEST,
   ENT_VLRENT, ENT_CENCUS)
VALUES
  (:ENT_EMP, :ENT_COD, :ENT_FOR, :ENT_LAN, :ENT_DTA, :ENT_TOT, :ENT_ICMBAS, :ENT_ICMVLR,
   :ENT_OUT, :ENT_OPE, :ENT_CTA, :ENT_COF, :ENT_DTMOVI, :ENT_SER, :ENT_PRO, :ENT_CLIEST,
   :ENT_VLRENT, :ENT_CENCUS)

INSERT INTO ENTRADADET
  (ENT_EMP, ENT_COD, ENT_FOR, PRO_COD, ENT_LAN, ENT_DTA, PRO_QTD, PRO_PRE,
   ENT_TOT, ENT_OPE, PRO_DES, ENT_SER, ENT_DTANOT)
VALUES
  (:ENT_EMP, :ENT_COD, :ENT_FOR, :PRO_COD, :ENT_LAN, :ENT_DTA, :PRO_QTD, :PRO_PRE,
   :ENT_TOT, :ENT_OPE, :PRO_DES, :ENT_SER, :ENT_DTANOT)
```

`ENT_EMP` ata el documento a la empresa; `ENT_OPE` referencia la operación (tipo de movimiento).

### 4.4 `OPERACOES` — tipos de movimiento (135 columnas)

Cada movimiento de stock pasa por una **operación**, que define su comportamiento fiscal, de costo y de stock. Las
columnas relevantes para integración:

| Columna | Efecto |
| --- | --- |
| `OPE_COD`, `OPE_DES`, `OPE_HIS` | código, descripción y **texto de histórico** del movimiento |
| `OPE_TIP`, `OPE_SEQ`, `OPE_SER` | tipo (entrada/salida/transferencia), secuencia y serie de numeración |
| `OPE_EST` | **mueve stock** (si está desactivado, el movimiento no toca saldo) |
| `OPE_CUS`, `OPE_CUSENT` | recalcula / toma costo |
| `OPE_ENT`, `OPE_DEP`, `OPE_EGF`, `OPE_AGF` | a qué bolsón de saldo impacta (`EST_QUA`, `EST_DEP`, `EST_EGF`, `EST_AGF`) |
| `OPE_FIS`, `OPE_FISCAL`, `OPE_CST`, `OPE_PISCOF`, `OPE_ALICBS`… | comportamiento fiscal (no tocar) |
| `OPE_DUP`, `OPE_PGT`, `OPE_CON`, `OPE_VEN` | generación de cuentas a pagar/cobrar y condiciones |
| `OPE_RASTRO`, `OPE_SALLOT` | control de lote / trazabilidad |
| `OPE_ENVIAMOB` | marca el movimiento para replicación al móvil |
| `OPE_DEV`, `OPE_SUB`, `OPE_SUBINT`, `OPE_CONDB`, `OPE_TROCA`, `OPE_BON`, `OPE_FIE` | devolución, sustitución, combos, troca, bonificación, fianza |

Consulta declarada por `TF_EstoqueAvulso`:

```sql
SELECT OPE_COD, OPE_DES, OPE_EST, OPE_DUP, OPE_DEP, OPE_FIX, OPE_FIS, OPE_CON,
       OPE_EGF, OPE_AGF, OPE_CUS, OPE_VEN, OPE_PGT, OPE_TPR, OPE_FIE, OPE_CONDB,
       OPE_SUB, OPE_SUBINT, OPE_DEV, OPE_RASTRO, OPE_CHK
FROM OPERACOES
WHERE OPE_COD = :CODIGO
```

**Regla de oro**: la operación la define el usuario/administrador del ERP, no Trindade. La integración debe
referenciar `OPE_COD` por configuración (nunca inventarlo) y validar `OPE_EST` antes de escribir.

### 4.5 `CUSTOMEDIO` — costo medio por índice

```sql
SELECT MED_PRO, MED_IND, MED_CUS, MED_QUA, MED_CUSMED, MED_CUSINV, MED_CUSPAR, MED_VALOR
FROM CUSTOMEDIO WHERE MED_IND = :INDICE AND MED_PRO = :PRODUTO
```

Columnas: `MED_PRO`, `MED_IND` (índice desde `INDEXADOR.IND_COD`), `MED_CUS`, `MED_QUA`, `MED_CUSMED` (costo medio),
`MED_CUSINV`, `MED_CUSPAR`, `MED_VALOR`, `MED_CUSVER`, `MED_CUSICM`, `MED_CUSSUBBAS`, `MED_CUSSUB`, `MED_CUSMEDUSS`.
Se escribe junto con `CUSTOMEDIODIARIO` (histórico diario). **Toda** escritura de entrada con costo debe
mantener la coherencia `MED_QUA`/`MED_CUSMED`, o el costo medio del ERP queda corrupto (efecto contable).

### 4.6 `KEYCONT` — contadores manuales (crítico)

El ERP **no usa generadores** para los códigos de documentos: usa una tabla de contadores.

```sql
SELECT KEY_VLR FROM KEYCONT WHERE KEY_NOM = :KEY_NOM
SELECT Coalesce(KEY_VLR, 0) + 1 AS VALOR FROM KEYCONT WHERE KEY_NOM = :KEY_NOM
UPDATE KEYCONT SET KEY_VLR = (Coalesce(KEY_VLR, 0) + 1) WHERE KEY_NOM = :KEY_NOM
INSERT INTO KEYCONT (KEY_NOM, KEY_DES, KEY_VLR) VALUES (:KEY_NOM, :KEY_DES, :KEY_VLR)
```

Contadores nombrados observados: `NotaEnt`, `Orcamento`, `CentroCust`, `CTe`, y otros por módulo.

Riesgos: (a) el patrón `SELECT`+`UPDATE` **no es atómico** → dos escritores concurrentes pueden colisionar en la
clave; (b) si Trindade inserta documentos debe incrementar el contador correcto en la **misma transacción**, o el
ERP reutilizará el código. Ver §6.

### 4.7 Fórmulas (recetas) — `PROF0000` / `PROM0000` / `COMPOSICAO`

```sql
-- materiales de una fórmula
SELECT * FROM PROM0000 WHERE F_PROCOD = :PROCOD
-- costo unitario calculado por el motor
SELECT F_CUSUNI, F_CUSCOM FROM PROC_GETPROF0000(:FOR_PRO, :FOR_COD)
-- fórmulas donde el producto participa
SELECT P.* FROM PROF0000 P …
SELECT Sum(F_PROPRE) As SLDTOTAL FROM PROM0000 …
```

| Tabla | Rol | Columnas |
| --- | --- | --- |
| `PROF0000` | cabecera de fórmula | `F_FORCOD`, `F_FORDES`, `F_FORPRO` (producto resultante), `F_FORDUP`, `F_FOREEM`, `F_FORMIX`, `F_FORMMO` (mano de obra), `F_FORSAC`, `F_FORTCV`, `F_FORTIR`, `F_CUSPER`, `F_TCVCOD` |
| `PROM0000` | materiales/insumos | `F_PROCOD`, `F_PROFOR`, `F_PROMAT` (materia prima), `F_PROQTD`, `F_PROPRE`, `F_PROPER` (pérdida %), `F_PROIMP`, `F_PROALT`, `F_PROREF`, `F_PROTIP` |
| `COMPOSICAO` | composición/combo comercial | referenciada por 12 formularios (producto, NF de entrada, contratos, reportes) |

`PROC_GETPROF0000` demuestra que hay **procedimientos almacenados con lógica de negocio** en la base: el modelo de
datos no es solo tablas.

### 4.8 Orden de Producción — `OPR00000` / `OPR10000`

```sql
SELECT * FROM OPR00000                     -- cabecera
SELECT * FROM OPR00000 Opr
  LEFT OUTER JOIN PRODUTO Pro …
  LEFT OUTER JOIN PROF0000 Formula …       -- la OP se ata a una fórmula
ORDER BY Opr.F_OPRPRE, Opr.F_OPRPRO

SELECT * FROM OPR10000 WHERE F_OPRCOD = :F_OPRCOD   -- ítems / insumos de la OP
```

Campos de cabecera observados: `F_OPRCOD`, `F_OPRDTA`, `F_OPRPRO` (producto), `F_OPRFOR` (fórmula/proveedor interno),
`F_OPRPRE`, `F_OPRSTA` (estado; el código maneja `'B'` y `'P'`), `F_OPRVEN`, `F_OPRPED`, `F_OPRMST`, `F_CUSPER`.

Tablas "paralelas" detectadas: `OPR00000`, `OPR10000`, `OPR20000` (patrón `<base><empresa>0000`). En sitio hay que
listar `RDB$RELATIONS LIKE 'OPR%'` y `'PRO%0000'` para fijar la regla exacta (§11-A).

### 4.9 Ubicaciones y lotes

- `LOGISTICA` (dirección logística del producto): `LOG_RUA`, `LOG_BLO`, `LOG_NIV`, `LOG_APT`, `LOG_PRO`, `LOG_TIP`
  (`'1'`/`'3'` en la consulta de stock), `LOG_SAL`, `LOG_ALT`, `LOG_VEN`, `LOG_ORD`, `LOG_SALMIN`, `LOG_SALMAX`,
  `DEP_COD`, `DEP_DTAQUA`.
- `LOGISTICAMVTO`: movimientos entre ubicaciones (lo escribe `TF_CONFERENCIACEGA`, `TF_ALIMENTACAOMANUAL`, NF, etc.).
- `LOTE`, `LOTEMVTO`, `RASTREAMENTO_LOTE`: trazabilidad; lo escriben `TF_LOTE`, `TF_NOTAAVULSOLOTE`,
  `TF_ORDEMENTREGA(-GALOTE)`.

### 4.10 Parámetros que gobiernan el stock (`PARAMETROS`, códigos `006xxx`)

Interruptores que cambian el significado de una escritura. **La integración debe leerlos, no asumirlos.**

| Código | Parámetro |
| --- | --- |
| 006001 | Controla Estoque |
| 006002 | Controla Saldo Depósito por Nota |
| 006003 | Permite Estoque Negativo |
| 006004 | Gravar estoque ao gerar inventário |
| 006005 | Estoque compartilhado com Filiais? |
| 006006 / 006007 | Operação de Saída / Entrada p/ Transferência |
| 006012 / 006013 | Inventário "de trás pra frente" (1/2) · Modelo de transferência |
| 006016 | Informar fornecedor diferenciado no estoque avulso? |
| 006020 | **Controlar Estoque por Gatilho S/N** (indica trigger/automatismo) |
| 006022 | **Estoque Avulso** (habilita el módulo) |
| 006025 | Poder escolher se controla saldo p/ depósito S/N |
| 006026 | Usar movimento avulso nos inventários S/N |
| 006030 | Número de casas decimais no inventário |
| 006031 | Estoque individual por Setor? (S/N) |
| 006034 | Retroagir custo médio |
| 006038 | Saldo no lugar de giro – consulta de estoque |

Además, en el binario aparece el mensaje **"Desativando triggers"**: el cliente desactiva triggers en operaciones
masivas (inventario/actualización). Consecuencia: el estado de los triggers **no** es estable en todo momento y la
integración no puede asumir que un `UPDATE` dispara siempre la misma lógica.

---

## 5. Rutas de escritura de stock identificadas

Mapa de quién escribe `SALDOESTOQUE` (19 formularios) y las tablas asociadas:

| Ruta (formulario) | Escribe | Cuándo se usa |
| --- | --- | --- |
| `TF_ESTOQUEAVULSO` | `SALDOESTOQUE`, `CUSTOMEDIO`, `SALDOESTOQUECLIENTE`, `LOGISTICA`, `KEYCONT` | **lanzamiento manual**: Industrialização / Acerto |
| `TF_ATUALIZAESTOQUE`, `TF_IMPLANTACAOESTOQUE` | `SALDOESTOQUE` | ajuste puntual / carga inicial |
| `TF_RELINVENTARIO` (+ `SALDOAFIXAR`, `NCMINVENTARIO`, `PRC_RELINVENTARIO`) | `NCMINVENTARIO`, `SALDOAFIXAR` | inventario/contagem |
| `TF_NOTAFISCALENTRADA` (`…2`, `…ACERTO`, `…CANCEL`) | `ENTRADA`, `ENTRADADET`, `SALDOESTOQUE`, `CUSTOMEDIO`, `PAGARDET` | entrada documentada (NF) |
| `TF_ORDEMPRODUCAO` | `OPR00000`, `OPR10000` | **producción con fórmula** |
| `TF_CONFERENCIACEGA` | `LOGISTICA`, `LOGISTICAMVTO`, `PRENOTA` | picking/conferencia |
| `TF_CORTEMERCADORIA(-CLIENTE)`, `TF_DEVOLUCAOAVULSO`, `TF_ORDEMENTREGA` | `SALDOESTOQUE`, `CUSTOMEDIO`, `SALDOESTOQUECLIENTE` | cortes, devoluciones, entregas |

### 5.1 Estoque Avulso — la pantalla que hoy usan a mano

Estructura del formulario `TF_EstoqueAvulso` (evidencia del DFM):

- Cabecera: **Cliente**, **Representante**, **Operação**, **Motivo**, **Observação**, **Centro de Custo**, **Requisição**.
- `rdgTipoLcto` ("Tipo Lançamento"): **`Industrialização` | `Acerto`**.
- Grilla de productos (`DbgProdutos` sobre `RxProdutos`, `TRxMemoryData` — memoria local, se confirma al grabar):
  `RxProduto`, `RxDescricao`, `RxGramatura`, `RxPh`, `RxEstoque`, `RxDesejado`, `RxQuantidade`, `RxCustoReal`,
  `RxUnitario`, `RxTotal`, `RxFornecedor`, `RxPrecoVenda`, `RxVarejo`.
- Pestañas: **Estoque** · **Acerto de Custos** · **Relatório** · **Acerto de Saldo**.
- "Acerto de Saldo": operaciones padrón de entrada/salida, producto, saldo actual, nuevo saldo → botón
  **"Atualizar Estoque"**.

Consulta de producto usada al editar una línea:

```sql
SELECT pro.*, est.est_Qua
FROM PRODUTO pro
LEFT OUTER JOIN saldoestoque est ON pro.pro_cod = est.est_pro
WHERE pro.PRO_COD = :PRODUTO
```

**Diferencia clave entre los dos tipos de lanzamiento** (inferida, a confirmar con captura del cliente):

- **Acerto**: fija/ajusta el saldo del producto (una línea = un producto, sin insumos).
- **Industrialização**: convierte insumos en producto terminado; es el equivalente funcional del **lanzamiento de
  masas** de Trindade (consumo de materia prima + alta de producto terminado).

### 5.2 Secuencia transaccional inferida (y sus invariantes)

Del SQL declarado y de los `TADTransaction` (`TrGeral`) se desprende que cada movimiento se ejecuta en **una
transacción** que, como mínimo:

1. Lee `OPERACOES` y valida `OPE_EST` (si no mueve stock, no toca saldo).
2. Actualiza/inserta `SALDOESTOQUE` (`EST_QUA` ± cantidad, `EST_ENT`/`EST_SAI`, `EST_DEP`/`EST_EGF`/`EST_AGF` según `OPE_*`).
3. Recalcula `CUSTOMEDIO` (+ `CUSTOMEDIODIARIO` si el movimiento cambia costo).
4. Actualiza saldos auxiliares: `SALDOESTOQUECLIENTE`, `SALDOESTOQUETIPOPH`, `LOGISTICA` (si hay ubicación).
5. Si genera documento, toma el código de `KEYCONT` e inserta cabecera/detalle (`ENTRADA`/`ENTRADADET`).
6. Escribe lote/trazabilidad si `OPE_RASTRO` / `OPE_SALLOT`.

Invariantes que una integración **debe** respetar:

- `EST_PRO` es la clave; el saldo no puede quedar negativo si `006003` lo prohíbe.
- Un movimiento sin `OPE_COD` válido es un huérfano contable (el ERP lo ignora o lo rechaza).
- El costo medio debe cuadrar con `MED_QUA`; un ajuste de cantidad sin costo descuadra el costo promedio.
- Los códigos de documento se consumen de `KEYCONT`, no de `MAX(codigo)+1`.
- La base es por empresa: escribir en la base equivocada contamina otra razón social.

---

## 6. Riesgos técnicos del motor (Firebird antiguo)

| Riesgo | Detalle | Control propuesto |
| --- | --- | --- |
| **Dialecto 1** | El cliente conecta con `SQLDialect=1`: fechas como `DATE`/`TIMESTAMP` con semántica heredada, strings `CHAR` con relleno, sin `BIGINT` idiomático | Fijar `dialect: 1` en el driver, probar fechas/horas contra la base real, nunca usar `RETURNING` |
| **Charset** | Datos en `WIN1252` (cp1252); el cliente Delphi muestra acentos ya en ese charset | Trindade (UTF-8) debe transcodificar en el borde; probar `ç ã õ é` en `PRO_DES` y `OPE_HIS` |
| **Contadores** | `KEYCONT` con `SELECT`+`UPDATE` no atómico | Un solo escritor (puente), y `UPDATE … SET KEY_VLR = KEY_VLR + 1` en la misma transacción |
| **Triggers inestables** | El cliente desactiva triggers en procesos masivos; hay lógica en SPs (`PROC_GETPROF0000`) | Auditar `RDB$TRIGGERS`/`RDB$PROCEDURES` antes de escribir; no duplicar lógica que ya hace un trigger |
| **Sin API** | Cualquier cambio de esquema rompe la integración sin aviso | Re-ejecutar el extractor (§2.1) en cada actualización del proveedor; test de contrato contra la base real |
| **Licencias** | Hay registro/serial (`TF_Registry`) y módulos habilitados por licencia | Confirmar con la empresa qué módulos están licenciados (Estoque, Produção, NF) antes de depender de ellos |
| **Acceso** | El cliente usa `SYSDBA`; Firebird puede no aceptar conexiones remotas desde fuera de la LAN | Usuario propio `TRINDADE_SYNC` con permisos mínimos y túnel/VPN; decisión de IT |
| **Concurrencia** | El ERP no bloquea filas de `SALDOESTOQUE` de forma explícita | Escrituras fuera del horario o con reintento/verificación posterior |

---

## 7. Correspondencia Trindade → Aero

| Concepto Trindade | Tabla/objeto Aero | Dirección | Nota |
| --- | --- | --- | --- |
| Catálogo de productos | `PRODUTO` | Aero → Trindade | lectura; mapear `PRO_COD` como clave externa |
| Lanzamiento de masas (consumo + producción) | `SALDOESTOQUE` (+ `CUSTOMEDIO`, `OPERACOES`) o `OPR00000`/`OPR10000` | Trindade → Aero | decidir ruta: "Industrialização" (simple) vs OP (trazable) |
| Cálculo de stock / consulta | `SALDOESTOQUE`, `SALDOESTOQUECLIENTE`, `CUSTOMEDIO` | Aero → Trindade | solo lectura en fase 1 |
| Fórmulas/recetas | `PROF0000` + `PROM0000` | Aero → Trindade (o bidireccional) | el costo lo calcula `PROC_GETPROF0000` |
| Operarios / sectores | `SETOR`, `FUNCIONARIOSETOR` | Aero → Trindade | en Trindade ya hay usuarios propios |
| Históricos de movimientos | `ENTRADA*`, `LOGISTICAMVTO`, `OPR*` | Aero → Trindade | no hay tabla única de "movimientos" |
| Ubicaciones/depósitos | `LOGISTICA`, `LOGISTICAMVTO`, `CADASTRODEPOSITO` | lectura | si se quiere depositar por ubicación |

**Decisión pendiente del negocio** (bloqueante para implementar): ¿el lanzamiento de masas debe entrar como
*Industrialização* (mueve stock del producto terminado y, opcionalmente, insumos) o como *Ordem de Produção*
(documento con fórmula, consumos y estado)? La OP es más rica y auditable; Industrialização es más simple y es lo
que probablemente se hace hoy a mano. Se resuelve con una captura de pantalla del flujo real en el cliente.

---

## 8. Opciones de integración

| # | Opción | Ventajas | Riesgos | Veredicto |
| --- | --- | --- | --- | --- |
| **A** | Escritura directa Firebird desde el backend de Trindade (`node-firebird`) | simple, sin infraestructura extra | expone la base a Internet, dialecto 1, sin validaciones del ERP, concurrencia con `KEYCONT` | **no recomendada** |
| **B** | **Puente on-prem** (servicio pequeño en la LAN que expone HTTP/JSON a Trindade y escribe Firebird por transacción) | aísla credenciales, controla validaciones/auditoría, reintentos, un solo escritor, mismo lenguaje que Trindade | una pieza más que operar (Docker en la LAN o en el server Windows) | **recomendada** |
| **C** | Usar `Aeromobile` (MySQL + endpoint del proveedor) como bus de datos | ya existe | es del proveedor, orientado a pedidos/catálogo; sin garantía de stock ni de producción; API key de terceros; protocolo móvil propietario (§13) | descartada para escritura |
| **D** | Importación por archivo/planilla (el ERP lee Excel/CSV en varios módulos) | cero riesgo de esquema | manual, no idempotente, depende del operador | solo como contingencia |
| **E** | RPA sobre la UI del cliente (automatizar `Estoque Avulso`) | respeta toda la lógica | frágil, requiere sesión Windows, no auditable | última ratio |

> El cofre de la §0.1 **no** es el puente on-prem de la opción B: guarda y cifra la contraseña, pero sigue siendo el
> script de Scriptable en el teléfono el único proceso que alcanza la LAN de la fábrica. La opción B continúa
> pendiente como servicio en la LAN que hable Firebird por transacción.

**Fase 1 (lectura)**: cualquiera de A/B en modo `SELECT`. **Fase 2 (escritura)**: B, con estas reglas:

1. Credenciales propias (`TRINDADE_SYNC`), permisos mínimos por tabla.
2. Una transacción por lanzamiento, con la secuencia de §5.2 y `KEYCONT` bloqueado.
3. Idempotencia: clave de correlación de Trindade (`launch_id`) registrada en una tabla propia **dentro de la misma
   transacción**; si el `launch_id` ya existe, no se reescribe el movimiento.
4. Verificación posterior: releer `SALDOESTOQUE`/`CUSTOMEDIO` y devolver el resultado a Trindade (saldo antes/después).
5. Modo seco (`dry_run`) que arma la transacción y hace `ROLLBACK`, para pruebas.

---

## 9. Contrato de datos propuesto (lanzamiento de masas)

```jsonc
{
  "launch_id": "uuid",                 // idempotencia, origen Trindade
  "empresa": 1,                        // EMP_COD → resuelve la base
  "tipo": "industrializacao",          // industrializacao | acerto
  "fecha": "2026-10-25",
  "operacao_entrada": 0,               // OPE_COD configurado (validar OPE_EST)
  "operacao_saida": 0,                 // OPE_COD para consumo de insumos (opcional)
  "centro_custo": "…",                 // ENT_CENCUS / EditCenCus
  "motivo": "…",                       // EditMotivo
  "observacao": "…",                   // EditObs (≤ maxlength del campo)
  "cliente": null,                     // opcional; impacta SALDOESTOQUECLIENTE
  "lineas": [
    { "produto": "000123", "cantidad": 12.5, "custo_unitario": 4.75, "sentido": "entrada" },
    { "produto": "000045", "cantidad": 25.0, "sentido": "saida" }
  ]
}
```

Respuesta esperada del puente: `{ ok, saldo_antes, saldo_despues, custo_medio_antes, custo_medio_despues, documento }`.

Validaciones mínimas antes de escribir: producto existe y `PRO_MAT` coherente con el sentido; operación existe y
`OPE_EST` activo; cantidad > 0; stock suficiente si `006003` prohíbe negativos; `006022` (Estoque Avulso) habilitado
si se usa esa ruta.

---

## 10. Seguridad y secretos

- El export de registro del equipo contiene **credenciales en claro u ofuscadas** (usuario `SYSDBA`, contraseña
  ofuscada en hexadecimal, usuario/clave del MySQL del proveedor y una **API key** de un servicio externo).
  En este documento **no se reproducen los valores**; el archivo original no debe versionarse.
- La ofuscación de las contraseñas (`PSORIA`, `PSORIADO`) es reversible con el mismo cliente: se resuelve
  dinámicamente en `aeroconecta.exe`. **No se necesita descifrarla**: la integración debe usar credenciales nuevas.
- Recomendaciones: rotar la clave del MySQL del proveedor y la API key (ya viajaron fuera del equipo), no reutilizar
  `SYSDBA` en la integración, y guardar los secretos en variables de entorno del puente, nunca en el repositorio.
- El análisis se hizo sobre copias; el binario original queda intacto y versionado por el proveedor.

---

## 11. Verificación en sitio (solo lectura)

Ejecutar en la base real con `isql`/DBeaver, sin privilegios de escritura. Estas consultas cierran las incógnitas
que el análisis estático no puede resolver.

**A. Metadatos del motor**

```sql
-- 1. versión y dialecto
SELECT rdb$get_context('SYSTEM', 'ENGINE_VERSION') AS version FROM rdb$database;

-- 2. triggers por tabla (y su estado: el cliente los desactiva en procesos masivos)
SELECT TRIM(r.RDB$RELATION_NAME) AS tabla, TRIM(t.RDB$TRIGGER_NAME) AS trigger,
       t.RDB$TRIGGER_TYPE, t.RDB$TRIGGER_INACTIVE, t.RDB$SYSTEM_FLAG
FROM RDB$TRIGGERS t JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = t.RDB$RELATION_NAME
WHERE COALESCE(t.RDB$SYSTEM_FLAG, 0) = 0 AND r.RDB$SYSTEM_FLAG = 0
ORDER BY 1, 2;

-- 3. regla de tablas por empresa (OPR/PROM/PROF y demás sufijadas)
SELECT TRIM(RDB$RELATION_NAME) FROM RDB$RELATIONS
WHERE RDB$RELATION_NAME LIKE 'OPR%' OR RDB$RELATION_NAME LIKE 'PRO%0000'
   OR RDB$RELATION_NAME LIKE 'PROM%' OR RDB$RELATION_NAME LIKE 'PROF%'
ORDER BY 1;

-- 4. procedimientos y su código fuente (hay lógica de negocio embebida)
SELECT TRIM(RDB$PROCEDURE_NAME), RDB$PROCEDURE_SOURCE FROM RDB$PROCEDURES
WHERE COALESCE(RDB$SYSTEM_FLAG,0) = 0 ORDER BY 1;

-- 5. generadores vs KEYCONT (¿qué usa realmente el motor?)
SELECT TRIM(RDB$GENERATOR_NAME) FROM RDB$GENERATORS WHERE COALESCE(RDB$SYSTEM_FLAG,0) = 0 ORDER BY 1;
SELECT * FROM KEYCONT ORDER BY KEY_NOM;

-- 6. claves y constraints de las tablas de stock
SELECT TRIM(rc.RDB$RELATION_NAME) AS tabla, TRIM(i.RDB$INDEX_NAME) AS indice,
       i.RDB$UNIQUE_FLAG, i.RDB$INDEX_TYPE
FROM RDB$INDICES i JOIN RDB$RELATION_CONSTRAINTS rc ON rc.RDB$INDEX_NAME = i.RDB$INDEX_NAME
WHERE rc.RDB$RELATION_NAME IN ('SALDOESTOQUE','CUSTOMEDIO','ENTRADA','ENTRADADET','OPERACOES','OPR00000')
ORDER BY 1,2;
```

**B. Contraste funcional (lectura)**

```sql
-- saldo actual de un producto de prueba (antes y después de un lanzamiento manual en el ERP)
SELECT EST_PRO, EST_QUA, EST_DEP, EST_EGF, EST_ENT, EST_SAI FROM SALDOESTOQUE WHERE EST_PRO = '…';
SELECT MED_PRO, MED_IND, MED_QUA, MED_CUSMED FROM CUSTOMEDIO WHERE MED_PRO = '…' ORDER BY MED_IND;
-- últimas operaciones y su efecto declarado
SELECT OPE_COD, OPE_DES, OPE_EST, OPE_CUS, OPE_TIP FROM OPERACOES ORDER BY OPE_COD;
```

**C. Prueba de extremo a extremo recomendada**: hacer **un** lanzamiento manual en el cliente Windows (tipo
Industrialização, 1 producto, 1 insumo) y capturar antes/después con las consultas de B. Eso fija la secuencia real
(qué tablas cambian, con qué valores) y es la prueba que valida o corrige este documento.

---

## 12. Plan por fases

| Fase | Entregable | Criterio de aceptación |
| --- | --- | --- |
| **0. Acceso** | Usuario Firebird propio + conectividad (LAN/VPN) + lectura de metadatos | §11-A ejecutado, volcado guardado en `docs/` |
| **1. Lectura** | Adaptador de solo lectura (catálogo + saldos + operaciones) en backend | paridad de datos contra el cliente para 10 productos de muestra |
| **2. Prueba funcional** | Un lanzamiento manual en el ERP capturado | diff antes/después documentado, secuencia confirmada |
| **3. Puente** | Servicio on-prem con `dry_run`, idempotencia y auditoría | transacción de prueba en ROLLBACK idéntica al diff de fase 2 |
| **4. Escritura asistida** | Lanzamiento real desde Trindade, con aprobación humana | 5 lanzamientos reales sin diferencias contra el proceso manual |
| **5. Operación** | Monitoreo, reintentos, reconciliación diaria | alerta si `SALDOESTOQUE` de Trindade ≠ Aero |

Fuera de alcance por ahora: facturación/NF-e, contabilidad, y cualquier escritura en tablas fiscales (`OPE_FIS`,
`NOTAFISCAL*`, `PAGARDET`, `RECEBERDET`).

---

## 13. Cliente móvil Android: ecosistema, protocolo y vías de interoperabilidad

Existen dos clientes móviles distintos bajo el mismo publicador: la app de **stock** (`br.com.aerosytem.Estoque`) y
la de **fuerza de ventas** (`br.com.aero.aeromob`, «Aero Mob»). Ninguno expone API pública; ambos forman parte del
mismo ecosistema del proveedor y se sincronizan contra el servidor del cliente.

### 13.1 Artefactos analizados y autenticidad

| Artefacto | Versión | SHA-256 | Origen |
| --- | --- | --- | --- |
| `base.apk` (stock) | 2.0.0 (código 80) | `40bad7018bee9d44ceafd237a4a967839e093cc8b0b2c8b7b867ad3a20813560` | copia del equipo Windows (extraída del teléfono) |
| `config.arm64_v8a.apk` (stock) | 1.0.1 (código 79) | `d7b296c198870fd8dd3c80416e3907a99cdba642c9a908810f5e1fe61dc29f1a` | espejo público, solo para contraste |
| `br.com.aero.aeromob.apk` | 1.23.1 (código 149) | `a59b3d612332107f00f8e16ccecff90b29fba675ef02a538feec6e9805b087f9` | espejo público, contraste de protocolo |

Los tres artefactos declaran el mismo `META-INF/stamp-cert-sha256`
(`3257d599a49d2c961a471ca9843f59d341a405884583fc087df4237b733bbd6d`), es decir el mismo certificado de
distribución (Play App Signing) del proveedor. **Precaución de lectura**: el *stamp* acredita mismo publicador, **no**
misma build; por eso el split 1.0.1 no puede tomarse como el binario de la versión instalada.

Copia y verificación (solo lectura, el original no se modifica):

```bash
scp windows:'C:/Users/<usuario>/OneDrive/Desktop/Trindade/base.apk' /tmp/base_apk/base.apk
sha256sum /tmp/base_apk/base.apk           # comparar con la tabla
unzip -p /tmp/base_apk/base.apk stamp-cert-sha256 | xxd -p   # digest del certificado de distribución
```

### 13.2 Qué es la app instalada (2.0.0)

- **Flutter** (`meta-data flutterEmbedding=2`, 9 entradas `flutter_assets/`), `minSdk 24`, `targetSdk 36`.
- **Play Integrity Protection**: el *shell* `com.pairip.application.Application` y `LicenseActivity` envuelven la app.
- **Permisos mínimos**: `INTERNET`, `com.android.vending.CHECK_LICENSE` y un permiso propio de *receiver*. La 1.0.1
  pedía cámara, almacenamiento y ubicación; la 2.0.0 no.
- **`usesCleartextTraffic="true"`**: el cliente tolera HTTP sin TLS, señal de que el servidor del cliente puede ser
  HTTP plano (hosting compartido del proveedor).
- **No trae `lib/`**: se distribuye como App Bundle y el código Dart AOT (`libapp.so`) viaja en un split ABI. Con el
  `base.apk` solo **no se pueden extraer endpoints**: la lógica y las constantes de red viven en el *snapshot* Dart.

### 13.3 La 1.0.1 no es la misma aplicación

El split `arm64-v8a` de la 1.0.1 contiene `libEstoque.so` (45.234.984 bytes) que es **Delphi FMX**, no Flutter:
4.693 ocurrencias de `FMX`, referencias `androidapi.jni.*` y `www.embarcadero.com`, y cero marcadores de Dart
(`_kDartIsolateSnapshotData`, `libflutter`). Además sus literales de negocio están protegidos: **cero** ocurrencias de
`.php`, `CREATE TABLE` de negocio o `saldoestoque`, y solo 3 de `Estoque` en 45 MB.

Conclusión: el proveedor **reescribió el cliente móvil de Delphi FMX a Flutter** en la 2.0.0. Analizar la 1.0.1 no
aporta el contrato de la versión instalada, y la extracción de cadenas tampoco lo entregaría.

### 13.4 Protocolo del ecosistema (evidencia cruzada desde Aero Mob)

La app de fuerza de ventas está escrita en Java/Kotlin y conserva el andamiaje de red sin ofuscar, lo que revela el
modelo de integración que el proveedor reutiliza entre productos:

| Elemento | Evidencia |
| --- | --- |
| Scripts del servidor | `lib.php?c=`, `recebe.php?`, `recebefile.php`, `cargasqlite.php?id=`, `processasqlite.php?` |
| Cliente HTTP | `Http.doPost`, `Http.doPostJson`, `Http.readString`, `Http.downloadArquivo`, `Http.downloadImagem` |
| Identidad del equipo | `IMEI`, `SERIAL`, `CNPJ` (sin OAuth ni *tokens*; el vínculo es el aparato + la carga) |
| Transporte | `BASE64` + `GZIP`; acciones `ENVIARDB` / `ENVIARDADOS` |
| Servidor | campo editable «Endereco do Servidor»: **la URL no está compilada**, se configura en el equipo |
| Modelo de datos | espejo SQLite con el esquema del ERP (`cliente`, `clienteinforma`, `clientefoto`, `condicaopgto`, `contasreceber`, `distribuicao`, `cidade`…), con el mismo *naming* Firebird (`cli_cod`, `cli_nom`, `cli_lim NUMERIC(15,2)`) |
| Sincronización | por tabla («Recebendo Produtos», «Recebendo Pedidos Faturados»), con confirmación en servidor («Enviou os dados, Processando…») |

Esto encaja con lo ya documentado del escritorio: endpoint `http://<host-del-cliente>/aeromob/`, base MySQL
`aeromob` y la marca `OPE_ENVIAMOB` («Avisar AeroMob») en las operaciones del ERP.

**No es REST**: es replicación de archivos y sentencias SQL a través de scripts PHP sin contrato publicado. El
servidor móvil es una instalación por cliente en hosting compartido, no un servicio multi-tenant con API versionada.

### 13.5 Por qué no conviene reimplementar ese protocolo

1. **Sin contrato**: los paths y el formato (`base64`+`gzip`, SQL, archivos) no están documentados ni versionados;
   una actualización del proveedor los cambia sin aviso.
2. **Autenticación débil**: identidad por `IMEI`/`SERIAL` + datos de carga, sobre HTTP claro permitido. Reproducirla
   obliga a custodiar identificadores de aparato, no credenciales revocables.
3. **Efectos colaterales**: un POST mal formado puede dejar la cola de sincronización del cliente a medias, porque el
   servidor no es idempotente ni expone estado consultable.
4. **Titularidad**: el endpoint es del proveedor y del cliente, no de Trindade; automatizarlo sin autorización escrita
   queda fuera de las condiciones de uso y complica el soporte.
5. **El dato de verdad está en otro lado**: el stock autoritativo es `SALDOESTOQUE`/`CUSTOMEDIO` en Firebird (§4), no el
   espejo SQLite del teléfono.

### 13.6 Cómo se desbloquearía el contrato exacto de la versión instalada

Si en el futuro hiciera falta el contrato literal de la 2.0.0, hay tres vías y ninguna es gratis:

1. **Captura de tráfico** (mitmproxy en la LAN del teléfono de pruebas). Viable si el cliente usa HTTP (el manifest lo
   permite); para HTTPS haría falta una CA de usuario, que Flutter no confía por defecto. Requiere un aparato de
   pruebas, nunca el de producción, y autorización del cliente.
2. **Obtener `libapp.so` de la 2.0.0**: split ABI extraído del teléfono (root o Shizuku) o cuando un espejo publique el
   `versionCode 80`; después, filtrar el *snapshot* Dart por `http`, `php`, `api`, `login`, `estoque`.
3. **Pedir documentación al proveedor** y una autorización escrita para consumir su endpoint (recomendado si el
   requisito real es escribir stock en su nube).

### 13.7 Veredicto para Trindade

La integración sigue siendo **por ERP** (§8, opción B): el móvil es un cliente del ecosistema del proveedor, no una
API. El stock se escribe en Firebird con la secuencia de §5.2 y `KEYCONT` bloqueado; el teléfono es un consumidor
más de ese dato.

Reglas si alguna vez se consume su nube: endpoints autorizados por escrito, credenciales propias, `dry_run`,
idempotencia por `launch_id` (§9), nunca escribir en el MySQL del proveedor y no versionar artefactos del APK más
allá de su hash y su descripción.

---

## 14. Anexos

### A. Índice de formularios relevantes (943 en total)

`TF_ESTOQUEAVULSO`, `TF_INVENTARIO`, `TF_RELINVENTARIO`, `TF_RELCONTAGEMDEESTOQUE`, `TF_ESTOQUECONSULTA`,
`TF_ESTOQUECONSULTALOTES`, `TF_MOVIMENTOCONSULTA`, `TF_ATUALIZAESTOQUE`, `TF_IMPLANTACAOESTOQUE`,
`TF_OPERACOES`, `TF_ORDEMPRODUCAO`, `TF_PROCOMPOSICAO`, `TF_PRODUTO`, `TF_NOTAFISCALENTRADA`(`2`, `ACERTO`,
`CANCEL`, `CONSULTA`), `TF_NOTAFISCALSAIDAAVULSO`, `TF_CONFERENCIACEGA`, `TF_LOGISTICAPOSICAO`, `TF_LOTE`,
`TF_MERPERDASDEPRODUTOS`, `TF_MERTROCASDEPRODUTOS`, `TF_CORTEMERCADORIA`(-CLIENTE), `TF_DEVOLUCAOAVULSO`,
`TF_ORDEMENTREGA`, `TF_MONITORPRODUCAO`, `TF_LISTAMATERIALOS`, `TF_SAIDAAVULSA`, `TF_ENTRADALOGISTICA`,
`TF_PARAMETRO`, `TF_EMPGDBUPDATE`, `TF_CONFIGURACAOBANCO`, `TF_REGISTRY`.

### B. Tablas por cantidad de formularios distintos que escriben (extracto)

`SALDOESTOQUE` 19 · `RECEBERDET` 13 · `CUSTOMEDIO` 12 · `LOGISTICA` 10 · `SALDOESTOQUECLIENTE` 9 ·
`CUSTOMEDIODIARIO` 9 · `KEYCONT` 8 · `BLOQUETO` 8 · `PRODUTO` 8 · `PEDIDODET` 8 · `ENTRADADET` 6 ·
`LOGISTICAMVTO` 6 · `PAGARDET` 6 · `PEDIDO` 5 · `NOTAFISCAL` 5 · `ENTRADA` 5 · `LOTE` 4 ·
`OPR00000`/`OPR10000` 1 · `PROM0000`/`PROF0000` 1.

### C. Parámetros `005xxx` (comerciales) y `006xxx` (stock)

Los `005xxx` gobiernan clientes, límites, descuentos y bloqueos (no tocar). Los `006xxx` están en §4.10. Catálogo
validado: 93 entradas `005xxx`–`006xxx` extraídas del binario; el resto del catálogo requiere lectura de la tabla
`PARAMETROS` en la base real.

### D. Reproducir la auditoría

```bash
# 1. copiar binarios (solo lectura) desde Windows
scp windows:'C:/Users/wilki/proyectos/Aero32/aerosml.exe' /tmp/aero32/

# 2. desempaquetar UPX y extraer formularios + SQL
upx -d -o /tmp/aero32/unpacked/aerosml.exe /tmp/aero32/aerosml.exe
python3 scripts/aero32/dfm_extract.py --exe /tmp/aero32/unpacked/aerosml.exe --out /tmp/aero32/res

# 3. cadenas e índice de tablas
strings -n 8 /tmp/aero32/unpacked/aerosml.exe > /tmp/aero32/strings.txt
grep -iE 'insert into|update .* set' /tmp/aero32/strings.txt | sort -u | less
```

### E. Glosario

- **Estoque Avulso**: pantalla de lanzamiento manual de stock (Industrialização / Acerto).
- **Industrialização**: transformación de insumos en producto terminado; equivalente a "lanzamiento de masas".
- **Ordem de Produção (OP)**: documento de producción con fórmula, consumos y estado (`OPR*`).
- **Operação (`OPE_*`)**: tipo de movimiento que define efecto fiscal, de costo y de stock.
- **KEYCONT**: tabla de contadores de códigos (no hay generadores para documentos).
- **GDB**: archivo de base Firebird de Aero (una por empresa).

### F. Preguntas abiertas (bloqueantes para implementar)

1. ¿El lanzamiento de masas se registra hoy como **Estoque Avulso > Industrialização** o como **Ordem de Produção**?
   (captura de pantalla del flujo real).
2. ¿Qué `OPE_COD` usa la empresa para producción, y cuál para ajuste de inventario?
3. ¿La empresa habilita `006022` (Estoque Avulso) y `006020` (control por gatilho)? ¿`006003` permite negativos?
4. ¿Hay triggers activos sobre `SALDOESTOQUE`/`CUSTOMEDIO`? ¿Cuáles y desde qué versión del ERP?
5. ¿La red permite un puente on-prem con salida a Trindade (o Trindade hacia la LAN)? ¿Quién administra Firebird?
6. ¿Qué módulos están licenciados (Estoque, Produção, NF) y quién es el contacto del proveedor Aero para cambios de esquema?
7. ¿El proveedor documenta y autoriza por escrito el consumo de su endpoint móvil (§13), o el servidor móvil a usar es
   propio del cliente? Sin esa respuesta no se implementa nada contra la nube del proveedor.
