# Compartir App: preparar el APK, QR sin operario y modales

Informe de sólo lectura sobre `main` en `90265812`. No se cambió código. Web para ahora; Android queda para una
build futura, con las mismas reglas.

## Lo que se verificó

### H1 — «Compartilhar arquivo APK» hoy descarga, no prepara (confirmado)

`ShareAppPage.tsx:444-497` `handleShareApk`: hace `fetch('/api/app/download-apk')`, arma un `File` y lo comparte con
`navigator.share({files})`; si no puede, dispara una descarga del navegador y muestra `downloadedNotice`
(`:863-870`).

En Android igual: `ShareAppViewModel.kt:406-411` llama `apkSharer.share(...)` y `ApkSharer.kt:45-48` descarga el
archivo a la caché para compartirlo.

El backend **no tiene ningún endpoint que prepare el binario**: `app.routes.ts` sólo expone `GET /latest-release` y
`GET /download-apk`. El código que consulta la última release de GitHub ya existe
(`app.service.ts:90-166`, `api.github.com/repos/.../releases/latest`), pero se usa para **anunciar** la versión que
ya está en disco, no para traerla.

### H2 — El QR exige un operario (confirmado, y con una causa concreta)

`ShareAppPage.tsx:297-312`: el efecto del QR sale sin dibujar nada y limpia `qrDataUrl` cuando
`passwordPending || passwordUnusable || (isAdmin && includeCredentials && credentialMode === 'create' && createdUsername !== quickLogin.trim().toLowerCase())`.

Ese último término es el que muerde: en modo «crear», mientras el usuario escrito no coincida con el que se va a crear,
el QR queda vacío. El destino del QR —`waLink || (platform === 'android' ? release.apkUrl : release.webUrl)`
(`:305`)— **no depende de ninguna credencial**: el código de descarga no tiene por qué esperar a un trabajador.

### H3 — «Copiar mensagem» sigue existiendo (confirmado)

Web: `ShareAppPage.tsx:948` botón con `share.copyMessage`. Android: `ShareAppScreen.kt:353-358`,
`OutlinedButton` que copia `viewModel.message()` al portapapeles.

### H4 — Web y Android **no** coinciden en el botón de WhatsApp (corrección a lo informado)

- **Android** deshabilita el botón cuando no hay número: `enabled = viewModel.whatsappLink() != null …`
  (`ShareAppScreen.kt:383`), y si el enlace no se puede abrir muestra un aviso.
- **Web** sólo lo deshabilita mientras crea el operario (`disabled={creating}`, `:910`). Sin número,
  `handleOpenWhatsApp` hace `if (!waLink) return;` (`:407`): **el botón se puede pulsar y no pasa nada**, sin mensaje.

Lo que el usuario pide («es correcto que el botón esté deshabilitado si no se proporciona un número») ya es el
comportamiento de Android y **falta en la web**.

### H5 — Los modales de éxito/error: web no los tiene, Android sí (corrección parcial)

- **Web**: los avisos del módulo son bloques dibujados dentro de la página —`{createError && …}` (`:744`),
  `{!savingPassword && passwordNotice && …}` (`:827`), `{downloadedNotice && …}` (`:863`)—. El componente
  `MessageDialog` existe y lo usan Masas, Salida y Estoque, pero **no** este módulo.
- **Android**: sí hay modal de feedback (`ShareAppScreen.kt:395-420`, `modalFeedback`), armado desde
  `state.actionFeedback` y de los fallos de la descarga del APK.

O sea: la premisa «no existen ventanas modales» es cierta **sólo en la web**; en Android existen y están conectadas.

## Cómo remediarlo

### R1 · Preparar el APK en vez de descargarlo

- **Backend**: nuevo `POST /api/app/prepare-apk`, sólo Administrador. Consulta `releases/latest` de GitHub (reusa
  `app.service.ts:90-166`), descarga el asset a la ruta servida y responde `{version, buildNumber, size, sha256, storedAt}`.
  Rechaza con una frase accionable si GitHub no contesta o el asset no existe. Nunca borra el binario servido antes de
  tener el nuevo en disco.
- **Web**: el botón «Compartilhar arquivo APK» pasa a llamar ese endpoint y muestra el resultado en modal (éxito con
  versión y tamaño; error con causa). La descarga y el QR quedan como el camino del teléfono.
- **Android** (build futura): el botón llama al mismo endpoint; el compartir el archivo deja de existir como acción.

Pregunta de producto pendiente: hoy el botón también manda el mensaje con credenciales junto al archivo. Con la nueva
definición, **preparar no comparte nada**; el mensaje se comparte con el botón de WhatsApp.

### R2 · El QR no mira credenciales

- **Web**: el efecto del QR depende sólo de `platform`, `release.apkUrl`/`release.webUrl` y, si hay número, `waLink`.
  Se elimina `passwordPending`, `passwordUnusable` y `createdUsername` de sus dependencias.
- **Android** (build futura): **no existe QR** en este módulo —hay que agregarlo para la paridad—; mismo destino que la web.

### R3 · Quitar «Copiar mensagem»

- Web: borrar el botón y su clave `share.copyMessage` de `es.json`/`pt-BR.json`.
- Android (build futura): borrar el `OutlinedButton` de copia y su string.

### R4 · WhatsApp deshabilitado sin número, en la web

- `disabled={creating || !waLink}`, igual que Android, y con el aviso en modal si igual se llega al handler sin enlace.
- Se mantiene la regla actual: crear el operario o cambiar la contraseña del existente **antes** de abrir WhatsApp.

### R5 · Un solo camino de avisos: modal

- Web: un estado `feedback: { tone: 'ok' | 'error'; title: string; text: string } | null` que abre `MessageDialog`,
  igual que en Masas y Salida. Migrar `passwordNotice`, `createError` y `downloadedNotice` sin perder ningún mensaje:
  hoy hay rechazos que sólo se dibujan inline.
- Android (build futura): mantener el modal existente y hacer que **todos** los avisos del módulo pasen por él.

## Tasks

- T1 · R2, R3, R4, R5 · Web: el QR no mira credenciales; WhatsApp deshabilitado sin número con aviso en modal; fuera
  «Copiar mensagem»; todos los avisos del módulo por `MessageDialog`. Tests y despliegue. Commit.
- T2 · R1 · Backend + web: `POST /api/app/prepare-apk` y el botón que prepara en vez de descargar, con el resultado en
  modal. Tests y despliegue. Commit.
- T3 · R1-R5 · Android: la misma paridad, incluido el QR que hoy no existe. Para la build futura.
- T4 · R6 · Web: se quita la acción suelta de crear operario. Crear la cuenta y cambiar la contraseña ocurren
  únicamente al pulsar «Enviar por WhatsApp». El botón de preparar el APK no toca cuentas. Commit.
- T5 · R6 · Android: la misma regla, junto con el resto de la paridad (R2-R5). El código se cambia ahora; el
  binario sale en la próxima build, junto con el resto de los cambios de Android.
- T6 · R1 · Android: el botón del APK prepara en vez de descargar, con los rechazos del servidor traducidos en
  `strings.xml` y `values-es` — empezando por `APK_RELEASE_NOT_NEWER`, que hoy llegaría en inglés. Primera tajada de
  T3; el binario sale en la próxima build.

## Diseño de T2 · preparar el APK

- **Endpoint**: `POST /api/app/prepare-apk`, sólo Administrador. Consulta `releases/latest` de GitHub, exige el asset
  `trindade-<version>.apk` **y** su sidecar `.sha256` —sin checksum no hay preparación: no se puede verificar lo que se
  baja—, descarga a un temporal y compara el hash.
- **número de build**: se lee del propio APK (`versionCode`), no del tag ni de una constante. Si no se puede leer, la
  preparación se rechaza con una frase accionable: anunciar un build equivocado dejaría teléfonos sin actualizar.
- **Dónde queda**: el binario se escribe como `trindade-<version>.apk` junto a los demás y un sidecar
  `prepared-release.json` guarda `{version, buildNumber, fileName, sha256, size, preparedAt}`.
  `/api/app/latest-release` y `/api/app/download-apk` resuelven **primero** por ese sidecar y caen a las constantes
  actuales cuando no existe, así el despliegue de siempre sigue funcionando.
- **Atomicidad**: se descarga a `.part`, se verifica, y sólo entonces se renombra. Un fallo en cualquier paso deja el
  binario y el sidecar anteriores intactos.
- **Web**: el botón «Compartilhar arquivo APK» deja de descargar; llama al endpoint y muestra en modal la versión, el
  tamaño y el hash preparados, o la causa del fallo. El mensaje con credenciales se sigue compartiendo con el botón de
  WhatsApp, que ya existe.

### R6 · Sólo el botón de WhatsApp crea cuentas

Hoy tres caminos crean el operario o le reescriben la contraseña en la web (WhatsApp, Compartir archivo APK, y el
botón suelto de crear) y dos en Android (WhatsApp y Copiar mensagem). Desde esta tanda:

- Crear la cuenta y cambiar la contraseña ocurren **sólo** al pulsar «Enviar por WhatsApp».
- La acción suelta de crear operario **desaparece** de las dos apps: no hay un botón que cree cuentas por su cuenta.
- Preparar el APK y el QR no tocan cuentas ni contraseñas.

Motivo: un botón que dice «compartir» o «preparar» y por detrás resetea la contraseña de un trabajador real es un
efecto silencioso sobre datos de una persona.

## Orden propuesto

1. R2 y R4 (web): dos cambios chicos, sin backend, quitan dos defectos de uso.
2. R3 y R5 (web): limpieza de botón y avisos en modal.
3. R1 (backend + web): el endpoint de preparación y el botón nuevo.
4. Paridad Android (R1-R5) en la build futura.

Cada paso con su test: el del QR sin operario y el del botón deshabilitado se pueden escribir **antes** del cambio y
verlos fallar hoy.
- L1 (usuario, decisión): «solamente el boton "Enviar por WhatsApp" debe crear operario y cambiar senha», y al
  preguntar por el botón suelto: quitarlo, «sólo WhatsApp crea».
- L2 (usuario): «eso es en ambas aplicaciones». La regla R6 no es sólo de la web: Android también deja de tener un
  botón que cree cuentas por su cuenta, y «Copiar mensagem» desaparece allí también.
- L3 (usuario): «¿Remediaste esto también en Android?». Android no tiene el botón de preparar: sigue descargando el
  archivo, así que el rechazo del servidor y su idioma no existen ahí todavía. Se implementa como T6, con las frases
  en `strings.xml`, para que no herede el mensaje en inglés cuando llegue.

## Canal interno (paso 1 de A, hecho)

Contrato que ahora produce el CI en cada build, con tag o a mano:

- Release de tag **`internal`**, marcado *prerelease*, sin notas públicas de versión.
- Tres assets, siempre con el mismo nombre: `trindade.apk`, `trindade.apk.sha256`, `build.json`.
- `build.json`: `{"version":"v0.8.13","buildNumber":8022,"sha256":"…","size":11908166}`.
- El `buildNumber` y el `versionName` **se leen del APK** con el `aapt2` de `$BUILD_TOOLS`, no de una variable: el
  run de reemplazo declaraba 8022 mientras el fuente decía 8021, y publicar la variable habría anunciado un build
  que el archivo desmiente.

Evidencia (run 46932478834): `build: success`, `channel: success`; descarga del canal con `sha256sum -c` en OK,
`build.json` con 8022, y `aapt2 dump badging` sobre el asset publicado informando `versionCode='8022'`.

Tres correcciones que costó: `gh` corre sin `.git` en ese job (necesita `--repo`), no hay que salir del workspace
para publicar, y `aapt2` no está en el `PATH` aunque `$BUILD_TOOLS` sí existe.

Producción sigue sirviendo el 8021: el canal existe pero la API todavía no lo lee — eso es el paso 2.

## Anuncios monótonos (última vuelta de T2)

El anuncio dejó de ser un archivo único que se pisa. Cada preparación escribe `prepared-<buildNumber>.json` y el
lector enumera los marcadores, los ordena por build descendente y sirve el primero que valide (archivo presente,
tamaño y sha256). Gana el build más alto que valide, venga de un marcador o del heredado: si ninguno valida se cae a las constantes.

Cierra la carrera entre leer el anuncio y renombrarlo: un anuncio tardío de un build menor no puede tapar al mayor,
porque no comparten nombre y el lector ordena. Los marcadores se acumulan a razón de ~300 B por build; es deliberado y
funciona como rastro de lo anunciado. El heredado ya no se escribe, pero se sigue leyendo.

