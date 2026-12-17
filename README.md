<div align="center">

<img src="packages/frontend/public/logomarca.png.webp" alt="Trindade Massas" width="300" />

# Trindade Massas — Operaciones de planta

**Plataforma en producción para registrar la producción de masas y las salidas, los informes de higiene y temperatura, los horarios de cargamento y la administración de la planta, en web y en Android nativo, integrada al ERP Aero32.**

[![CI](https://github.com/wilkin-barban/Trindade/actions/workflows/ci.yml/badge.svg)](https://github.com/wilkin-barban/Trindade/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/wilkin-barban/Trindade?label=Release&color=blue)](https://github.com/wilkin-barban/Trindade/releases/latest)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)](https://fastify.dev/)
[![Kotlin](https://img.shields.io/badge/Kotlin-Compose-7F52FF?logo=kotlin&logoColor=white)](https://kotlinlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](https://docs.docker.com/compose/)
[![Licencia: MIT](https://img.shields.io/badge/Licencia-MIT-yellow.svg)](LICENSE)

[Producción](https://trindademasas.duckdns.org/) · [Documentación](docs/README.md) · [Releases Android](https://github.com/wilkin-barban/Trindade/releases) · [Changelog](CHANGELOG.md)

</div>

![Horarios de cargamento en la web con datos ficticios de demostración](docs/assets/web-pc-horarios.png)

> Todas las capturas y los videos de este README usan **datos ficticios de
> demostración** («(demo)», `DEMO-01`…), generados en instancias desechables
> aisladas: nunca producción y sin acceso al ERP. Por eso no se muestran
> flujos ni registros de lanzamiento. La interfaz de planta es **pt-BR** y
> también está en español; esta documentación está en español y conserva los
> nombres propios de pantalla cuando hacen falta para identificarlos.

## ¿Qué es Trindade?

**Trindade Massas** es una fábrica de masas cuya operación diaria se reparte
entre la producción, el patio de cargas y la administración. Esta plataforma
reemplaza los informes a mano, los horarios en papel o en mensajes sueltos y
las planillas separadas por un solo sistema con reglas explícitas y
trazabilidad de quién hizo cada cosa:

- registra el **lanzamiento de masas** por producto y por caja y la
  **Salida/Baja** de embalajes, bobinas y materia prima, primero en Trindade
  y después contra el ERP **Aero32** de la empresa, con espejo de movimientos
  y conciliación por asiento;
- produce el **informe del día** (Relatório) de higiene, organización y
  temperaturas, con tareas configurables, fotos y exportación para WhatsApp;
- organiza los **horarios de cargamento** con fleteros, vehículos propios,
  cupos por horario e historial;
- ofrece la **calculadora de Assaí** en cajas enteras y el **conteo diario de
  cajas** con su historial;
- y centraliza **usuarios y roles, catálogos, conductores, vehículos,
  auditoría y la credencial del ERP de cada trabajador**.

El módulo **Estoque no está operativo**: está sin terminar, solo lo ve el
Administrador y se dibuja degradado con su aviso de «no operativo». No debe
confundirse con el conteo diario de cajas ni con su historial, que son una
calculadora y una lectura, no la conciliación de inventario con el ERP.

### Cómo se trabaja en planta

| Superficie | Dispositivo real | Camino al ERP |
|---|---|---|
| **Web** | iPhone con Safari en el trabajo diario; también PC | La página HTTPS no alcanza la red de la fábrica: el viaje lo hace el script `Aero32Bridge` de **Scriptable**, con un ticket de un solo uso armado por el servidor |
| **Android nativo** | El **teléfono personal de cada trabajador** | La app llama directamente al WebService local de Aero32 en la red de la fábrica, con planes construidos y validados por el servidor |

Cada trabajador tiene su **propia cuenta de Trindade y su propio usuario y
contraseña del ERP Aero32**; nadie usa el teléfono ni la credencial de otro.
La credencial del ERP la puede configurar el propio trabajador o un
administrador desde el panel: se guarda cifrada en el servidor, nunca se
muestra de vuelta y tiene botón de prueba de conexión. No hay cuenta de
invitado.

## Estado

| Dato | Valor |
|---|---|
| Producción | Web y API en [trindademasas.duckdns.org](https://trindademasas.duckdns.org/), en dos contenedores Docker (`web` Nginx + `api` Fastify) |
| Versión pública | `v0.8.14` en [GitHub Releases](https://github.com/wilkin-barban/Trindade/releases); el backend puede servir una compilación interna posterior con la misma versión pública (ver [canal interno](docs/release-android.md)) |
| Android | APK firmado, `com.trindade.app`, Android 8.0 o superior (minSdk 26), con actualizador propio contra el backend |
| Base de datos | SQLite en modo WAL, esquema **revisión 23** (29 tablas), migraciones explícitas: el servidor no migra al arrancar |
| Integración ERP | Aero32 por WebService local, espejo de movimientos en Trindade y conciliación por asiento; en iPhone, puente Scriptable |
| No operativo | **Estoque**, sin terminar y solo visible para el Administrador con aviso |

El detalle de cada entrega está en [CHANGELOG.md](CHANGELOG.md) y el rastro
de APK, hashes y verificaciones en
[docs/release-android-historial.md](docs/release-android-historial.md).

## Demostración

![Recorrido web en PC con datos ficticios: ingreso, horarios, historial de informes y administración](docs/assets/demo-web-pc.gif)

Recorridos con datos ficticios, sin flujos de lanzamiento ni ERP:

- **Web en PC** (21 s): [demo-web-pc.mp4](docs/assets/demo-web-pc.mp4) —
  ingreso, horarios de cargamento, historial de informes y administración
  (trabajadores, conductores y vehículos demo).
- **Web en iPhone** (20 s, 390×844): [demo-web-iphone.mp4](docs/assets/demo-web-iphone.mp4) —
  ingreso, horarios con la barra diaria, menú, historial de informes y
  trabajadores. Es Chromium con viewport, tacto y user-agent de iPhone, no
  Safari real.
- **Android** (31 s, emulador): [demo-android.mp4](docs/assets/demo-android.mp4) —
  Relatórios, Horários, histórico de relatórios y perfil, en portugués, tal
  como se usa en planta.

## Módulos

| Módulo | Para qué sirve | Acceso |
|---|---|---|
| **Panel** (Dashboard) | Indicadores del día, cronograma activo y accesos a la operación diaria | Administrador y Trabajador |
| **Lanzamiento de Masas** | Entradas por caja con cálculo de unidades, resumen colectivo del día, envío al ERP y WhatsApp | Administrador y Trabajador |
| **Historial de Masas** | El día y los días pasados, producción e insumos desde el espejo del ERP, conciliación y verificación en el ERP | Administrador y Trabajador |
| **Salida / Baja** (Saída) | Baja de embalajes, bobinas y materia prima de un catálogo fijo, con fotos opcionales | Administrador y Trabajador |
| **Historial de Salidas** | Movimientos por día, estado real frente al ERP, fotos, compartir y verificación antes de cualquier reenvío | Administrador y Trabajador |
| **Informes** (Relatórios) | Higiene y organización, temperaturas de cámaras, cantidades y fotos, con un informe activo por día y turno | Administrador y Trabajador |
| **Horarios de cargamento** (Horários) | Fleteros en la hora, vehículos propios, cupos por horario y texto para WhatsApp | Administrador y Trabajador |
| **Historiales** | Informes, cargamento y conteo, en lectura para los días cerrados | Administrador y Trabajador |
| **Calculadora de Assaí** | Pedido en cajas enteras, sin redondear, con exportación | Administrador y Trabajador |
| **Conteo diario de cajas** | Calculadora de conteo del día e historial de solo lectura; no es el módulo Estoque | Según rol; el historial es lectura |
| **Compartir app** | Enlaces de descarga y preparación del APK, sin credenciales en el QR | Administrador y Trabajador |
| **Administración** | Usuarios y su credencial del ERP, categorías, tareas, conductores, vehículos y horarios | Administrador; catálogos según rol |
| **Auditoría** | Eventos sensibles con autor y fecha | Solo Administrador |
| **Estoque** | **No operativo**: sin terminar, degradado y con aviso | Solo Administrador |

Web y Android comparten la misma API y las mismas reglas de negocio; cuando
una regla depende de datos, la autoridad es siempre el servidor.

## Capturas

### Web en PC (datos ficticios)

| Historial de informes | Historial de cargamento |
|---|---|
| ![Historial de informes demo en PC](docs/assets/web-pc-historial-reportes.png) | ![Historial de cargamento demo en PC](docs/assets/web-pc-historial-cargamento.png) |

| Administración: trabajadores demo | Ingreso |
|---|---|
| ![Trabajadores demo en administración](docs/assets/web-pc-trabajadores.png) | ![Ingreso a la web de Trindade](docs/assets/web-pc-login.png) |

### Web en iPhone y Android (datos ficticios)

<div align="center">

<img src="docs/assets/web-iphone-horarios.png" alt="Horarios de cargamento demo en iPhone 390×844" width="240" />
<img src="docs/assets/web-iphone-historial-reportes.png" alt="Historial de informes demo en iPhone" width="240" />
<img src="docs/assets/web-iphone-trabajadores.png" alt="Trabajadores demo en iPhone" width="240" />

*Web a 390×844: la vista de teléfono es la prioritaria, porque en planta la web se trabaja con iPhone.*

<img src="docs/assets/android-login.png" alt="Ingreso de la app Android" width="220" />
<img src="docs/assets/android-relatorios.png" alt="Relatórios en Android con datos de demostración" width="220" />
<img src="docs/assets/android-horarios.png" alt="Horários en Android con conductores demo" width="220" />
<img src="docs/assets/android-historico-relatorios.png" alt="Histórico de relatórios de demostración en Android" width="220" />

*Android en emulador, en portugués como en planta: ingreso, Relatórios, Horários e histórico. Estoque no se muestra porque no está operativo.*

</div>

## Flujo de trabajo

El registro nace en Trindade y el ERP se alcanza después, desde el teléfono
que está en la red de la fábrica. Un viaje incierto —timeout o error de host
cuando el ERP pudo haber grabado— **nunca se reenvía a ciegas**: queda
bloqueado de forma durable hasta que una lectura posterior completa del
espejo pruebe si el asiento está o no está.

```mermaid
flowchart TD
    A["Trabajador con su cuenta<br/>web iPhone o Android personal"] --> B["Informe del día y horarios<br/>higiene · temperaturas · fleteros"]
    A --> C["Lanzamiento de masas o salida<br/>se guarda primero en Trindade"]
    C --> D["Servidor valida y arma el plan<br/>idempotencia · reclamo de despacho"]
    D --> E{"¿Desde dónde viaja?"}
    E -->|"iPhone"| F["Scriptable Aero32Bridge<br/>ticket de un solo uso"]
    E -->|"Android"| G["App en la red de la fábrica<br/>credencial propia del trabajador"]
    F --> H["ERP Aero32<br/>WebService local"]
    G --> H
    H --> I["Lectura del espejo<br/>asientos del día con procedencia"]
    I --> J{"¿El asiento está?"}
    J -->|"sí"| K["Conciliado<br/>bloqueado a edición normal"]
    J -->|"ausencia probada"| L["Se puede enviar<br/>con el motivo a la vista"]
    J -->|"viaje incierto"| M["Bloqueado sin reenvío<br/>hasta una lectura completa"]
    M --> I
    B --> N["Historiales, WhatsApp<br/>y auditoría"]
    K --> N
```

Reglas que el diagrama resume y el servidor impone, no solo la interfaz:
creaciones críticas con `Idempotency-Key`, payloads del ERP construidos desde
las filas locales, espejo con procedencia verificada, días cerrados en solo
lectura, registros en despacho, enviados o conciliados sin edición ni borrado
normal (el desbloqueo administrativo es una acción explícita y auditada) y
mensajes únicos y accionables cuando algo bloquea una acción. El detalle está
en [la integración con Aero32](docs/integracion-aero-masas-web.md).

## Arquitectura

Monorepo npm con cuatro paquetes y despliegue en dos contenedores. El ERP no
se alcanza desde la VPS: solo desde el teléfono que está en la red de la
fábrica.

```mermaid
flowchart LR
    subgraph Planta["Planta"]
        IP["iPhone · Safari<br/>web diaria"]
        SC["Scriptable<br/>Aero32Bridge"]
        AN["Android personal<br/>de cada trabajador"]
        ERP["ERP Aero32<br/>WebService local"]
    end
    subgraph VPS["VPS · Docker Compose"]
        WEB["web · Nginx<br/>SPA React + proxy /api"]
        API["api · Fastify 5<br/>reglas, cofre del ERP, APK"]
        DB[("SQLite WAL<br/>revisión 23")]
        PH[("Fotos de informes<br/>y salidas")]
        APK[("APK preparado<br/>volumen propio")]
    end
    PC["PC · navegador"]

    PC --> WEB
    IP --> WEB
    AN --> WEB
    WEB --> API
    API --> DB
    API --> PH
    API --> APK
    IP -. "ticket de un solo uso" .-> SC
    SC --> ERP
    AN --> ERP
```

| Paquete | Contenido | Tecnología |
|---|---|---|
| `packages/frontend` | SPA responsive, puente Scriptable generado en el build | React 19 · Vite 6 · Tailwind CSS · i18next (pt-BR/es) |
| `packages/backend` | API REST, reglas de negocio, migraciones, cofre del ERP y distribución del APK | Fastify 5 · TypeScript · Zod · better-sqlite3 |
| `packages/android` | App nativa con paridad funcional y actualizador firmado | Kotlin · Jetpack Compose · Hilt · Retrofit 3 |
| `packages/contracts` | Contrato OpenAPI 3.1 generado desde los esquemas Zod | OpenAPI generado, verificado en CI |

`packages/contracts/openapi.json` no se edita a mano: se regenera desde el
backend y CI rechaza que quede desactualizado. El mapa completo de módulos,
rutas, datos y flujos está en [docs/arquitectura.md](docs/arquitectura.md).

## Desarrollo local

Requisitos: **Node.js 24** (`.nvmrc`; `engines` pide `>=24.0.0`), npm y,
para las compuertas reproducibles y Android, Docker.

```bash
git clone https://github.com/wilkin-barban/Trindade.git
cd Trindade
make install                 # npm install de todos los workspaces
cp .env.example .env
# Edita .env: un JWT_SECRET propio y una AERO_VAULT_KEY de 32 bytes en base64
# (openssl rand -base64 32). Ningún secreto real se versiona.
make dev
```

- **Web**: `http://localhost:5173`
- **API**: `http://localhost:3000`

`AERO_VAULT_KEY` cifra las credenciales del ERP guardadas en el servidor
(AES-256-GCM). En producción la API no arranca sin ella; perderla obliga a
cargar las credenciales una vez más. El detalle está en
[docs/despliegue.md](docs/despliegue.md).

### Pruebas y CI

```bash
make ci-clone     # compuerta completa en un clon limpio, en el contenedor Node 24
make ci-android   # lane Android en la imagen fijada del SDK
```

La compuerta web (`scripts/ci.sh`) instala con `npm ci`, audita las
dependencias de producción (`npm audit --omit=dev --audit-level=high`),
compila todos los workspaces, verifica tipos, corre las suites de backend y
frontend, los CLI de esquema, el contrato OpenAPI generado y los e2e de
Playwright. La lane Android (`scripts/ci-android.sh`) compila el APK de debug,
corre sus pruebas unitarias y verifica también el camino de release y sus
guardas. GitHub Actions ejecuta las dos compuertas (`verify` y `android`) en
cada push y pull request.

La suite del backend es hermética: no lee el `.env` de quien desarrolla ni
necesita secretos reales; la clave del cofre de CI es efímera y se genera en
cada corrida. Ninguna prueba toca producción ni el ERP.

```bash
npm --workspace=packages/backend test    # compila dist y corre la suite
npm --workspace=packages/frontend test   # node + unitarias
npm run typecheck                        # backend y frontend
```

## Despliegue

Dos servicios (`web` Nginx y `api` Fastify) definidos en
[`docker-compose.yml`](docker-compose.yml), con healthcheck, reinicio
automático, la base y las fotos en un volumen externo y el APK preparado en
su propio volumen para sobrevivir a los despliegues.

```bash
TRINDADE_DRY_RUN=1 scripts/deploy.sh   # muestra el plan sin ejecutarlo
scripts/deploy.sh                      # despliega api y web y verifica el par sano
```

El despliegue de producción no es solo ese script: exige copia de recuperación
verificada antes de tocar datos, migraciones explícitas con la API detenida
cuando el esquema cambia, etiquetas del par de imágenes sano y verificación
posterior de contenedores, rutas públicas y comportamiento visible. El runbook
completo, con rollback, está en [docs/despliegue.md](docs/despliegue.md); la
retención de imágenes, en [docs/docker-retention.md](docs/docker-retention.md).

## Android y releases

- La API sirve el APK firmado en `GET /api/app/download-apk` y anuncia la
  versión en `GET /api/app/latest-release`; la app compara paquete, firma y
  número de compilación antes de pedir a Android que instale, y conserva la
  confirmación del sistema.
- Las [releases con tag](https://github.com/wilkin-barban/Trindade/releases)
  son el registro histórico de cada publicación, con su APK y su `.sha256`.
  El canal `internal` (prerelease, de nombre fijo) es el que lee «Preparar
  APK»: por eso el backend puede servir una compilación posterior con la
  misma versión pública que el último tag.
- El código de compilación interno no se publica como valor en las notas de
  release; el rastro verificable de hashes vive en
  [docs/release-android-historial.md](docs/release-android-historial.md) y el
  procedimiento de firma y publicación en
  [docs/release-android.md](docs/release-android.md).
- En este repositorio la release más antigua es `v0.7.4`; las referencias a
  `v0.7.0`–`v0.7.2` del changelog son del repositorio anterior.

## Seguridad

- **Cuentas propias**: sin invitado, contraseña temporal aleatoria con cambio
  obligatorio, QR de compartir sin credenciales y refresh por cookie que
  nunca devuelve el token en JSON.
- **Credencial del ERP por trabajador**, cifrada en reposo con AES-256-GCM y
  no revelable; la web solo recibe un ticket de un solo uso, con origen, rutas
  y sobre validados en Scriptable.
- **El servidor manda**: payloads del ERP construidos y validados desde las
  filas locales, reclamos de despacho solo del titular o un administrador,
  espejo con procedencia e idempotencia en las creaciones críticas.
- **Secretos fuera del repositorio**: `JWT_SECRET`, `AERO_VAULT_KEY`, el
  keystore de firma y las credenciales del ERP nunca se versionan. La política
  de reporte está en [SECURITY.md](SECURITY.md).

## Límites honestos

- **Estoque no está operativo** ni terminado: falta la investigación de cómo
  debe funcionar en planta. Se muestra solo al Administrador, degradado.
- **Sin red de la fábrica no hay ERP**: el registro queda en Trindade y el
  viaje se hace cuando el teléfono alcanza el WebService; no hay
  sincronización offline completa.
- La media de este README es de instancias desechables sin ERP: prueba las
  pantallas con datos ficticios, no un lanzamiento real ni Safari de un
  iPhone físico. El Android de las capturas es una compilación de demostración
  del mismo código en emulador, no el APK firmado de producción.
- `odd/` y `openspec/` son el archivo histórico de tareas y especificaciones,
  en el idioma en que se escribieron; la documentación vigente en español es
  este README, `docs/` y los documentos de raíz y paquetes.
- La versión de `package.json` raíz no es la versión pública del producto: la
  pública es la de las releases y el canal interno.

## Estructura del repositorio

```text
Trindade/
├── README.md              # este documento (español)
├── CHANGELOG.md           # historial por versión
├── AGENTS.md              # punto de entrada para agentes
├── docs/                  # documentación operativa y técnica
│   └── assets/            # capturas, GIF y MP4 con datos ficticios
├── design/                # sistema de diseño
├── packages/
│   ├── backend/           # API Fastify + SQLite + migraciones
│   ├── frontend/          # SPA React + Vite (web de iPhone y PC)
│   ├── android/           # app nativa Kotlin/Compose
│   └── contracts/         # OpenAPI generado
├── docker/                # Dockerfiles y Nginx
├── docker-compose.yml     # pila web + api
├── scripts/               # CI, despliegue, respaldos y utilidades
├── odd/                   # tareas de ingeniería (histórico)
├── openspec/              # especificaciones y diseño (histórico)
└── Makefile               # desarrollo, CI y base de datos
```

## Documentación

| Documento | Contenido |
|---|---|
| [Índice de documentación](docs/README.md) | Mapa completo de `docs/` y convenciones |
| [Arquitectura](docs/arquitectura.md) | Monorepo, módulos, rutas, datos y flujos |
| [Especificación de producto](docs/PRD_Trindade.md) | Reglas de negocio y alcance |
| [Integración con Aero32](docs/integracion-aero-masas-web.md) | Flujo operativo, puente Scriptable, espejo y conciliación |
| [Contratos del WebService](docs/registro-integracion-aero-webservice.md) | Endpoints exactos que Trindade consume |
| [Auditoría técnica del ERP](docs/integracion-aero32.md) | Ingeniería inversa de Aero32 |
| [Calculadoras y conteo](docs/calculadoras.md) | Assaí, conteo diario e historial |
| [Paridad Android y web](docs/paridad-android-web.md) | Lista de verificación entre clientes |
| [Despliegue y rollback](docs/despliegue.md) | Runbook de producción y migraciones |
| [Release Android](docs/release-android.md) | Firma, versionado, canal interno y publicación |
| [Histórico de builds](docs/release-android-historial.md) | Hashes y verificaciones de cada APK |
| [Contrato OpenAPI](packages/contracts/README.md) | Cómo se genera y se verifica |
| [Sistema de diseño](design/system.md) | Tokens y criterios visuales |
| [Contribuir](CONTRIBUTING.md) | Flujo de trabajo, commits y pruebas |

## Licencia

Distribuido bajo la licencia **MIT**. Consulta [LICENSE](LICENSE).

---

<div align="center">

**Trindade Massas** · Brasil<br/>
Desarrollado por [Wilkin Barban Rosabal](https://github.com/wilkin-barban)

</div>
