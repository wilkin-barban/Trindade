# Release Android — Trindade Massas

Este documento explica cómo se firma, versiona, construye y publica la aplicación Android de Trindade. El
histórico de builds, hashes y verificaciones está en [release-android-historial.md](release-android-historial.md).

## 1. Principio fundamental: la firma no se puede reemplazar

Un APK de producción tiene una restricción que ningún otro artefacto del repositorio tiene: **una vez instalado
en un teléfono, solo puede actualizarse con un APK firmado por el mismo certificado**. Android rechaza la
instalación con `INSTALL_FAILED_UPDATE_INCOMPATIBLE` si la clave cambia.

Consecuencias:

- Un APK firmado con la clave equivocada, o sin firmar, no es una release defectuosa: **no es una release**.
- La clave de producción se respalda y se custodia fuera del repositorio.
- La huella del certificado se verifica antes de publicar.
- Un tag publicado no se mueve ni se reutiliza.

## 2. Versionado desde el tag

La versión no se edita a mano en el código. El workflow la deriva del tag de Git, que es la única fuente de
verdad para `versionName` y `versionCode`.

Para un tag `v<major>.<minor>.<patch>`:

```text
versionName = <major>.<minor>.<patch>
versionCode = major * 1000000 + minor * 1000 + patch
```

| Tag | `versionName` | `versionCode` |
| --- | --- | --- |
| `v0.0.1` | `0.0.1` | `1` |
| `v0.5.3` | `0.5.3` | `5003` |
| `v0.6.0` | `0.6.0` | `6000` |
| `v0.7.0` | `0.7.0` | `7000` |
| `v1.2.3` | `1.2.3` | `1002003` |
| `v2.0.0` | `2.0.0` | `2000000` |

### El build interno de producción

El tag fija el `versionName` y el **piso** del `versionCode`. El número que la release lleva es el mayor entre lo
que deriva el tag y el build interno que la instancia de producción ya sirve:

```text
versionCode = max(major * 1000000 + minor * 1000 + patch, LOCAL_APK_BUILD_NUMBER)
```

`LOCAL_APK_BUILD_NUMBER` vive en `packages/backend/src/modules/app/app.service.ts` y es la misma constante que
`/api/app/latest-release` publica como `buildNumber` y la que describe al APK de `/api/app/download-apk`. El
workflow la lee del commit etiquetado, así que el APK de la release y el binario que anuncia la producción no
pueden discrepar: son el mismo literal.

- **El build interno es mayor que el código del tag:** la release lo adopta. Es el caso de una reconstrucción de
  la misma versión pública — `v0.7.1` deriva `7001` y producción ya servía `7012`, así que la release lleva
  `7012`. Publicar `7001` habría sido un downgrade para quien ya instaló la reconstrucción, y Android lo
  rechaza como tal.
- **Es igual o menor:** manda el tag. Toda versión nueva lo supera, porque el código del tag es mayor que el de
  la versión anterior.
- **No es un entero decimal positivo, o el archivo no está:** el job falla cerrado en lugar de adivinar. Un
  fallback silencioso al código del tag es exactamente el downgrade que esta regla evita.
- **Límite conocido:** los builds internos de la línea `0.x` viven por encima del código de su tag, así que una
  seguidilla de reconstrucciones puede adelantarse al código de un `patch` alto del futuro — `7012` es el mismo
  número que derivaría `v0.7.12`. El `max` garantiza monotonía, no unicidad: antes de taggear, el build interno
  tiene que superar el último código publicado.

Reglas:

- `versionCode` es lo que Android compara para decidir si un APK es una actualización. La fórmula ancha evita
  que la línea `0.x` produzca códigos menores que builds ya instaladas. La fórmula anterior,
  `major * 10000 + minor * 100 + patch`, produjo `502` para `v0.5.2` mientras el `511` ya estaba en campo:
  Android habría rechazado esa release como un downgrade.
- `minor` y `patch` tienen tres dígitos cada uno. `v1.1000.0` codificaría `2000000`, el mismo código que
  `v2.0.0`; el workflow lo rechaza en lugar de publicar una colisión. Para superar el límite, subir el major.
- El `versionCode` final nunca es menor que el build interno que producción sirve; ver *El build interno de
  producción*. El `versionName` sí sale sólo del tag.
- La `v` pertenece al tag, no al `versionName`. Un `-PversionName` con `v` inicial falla la validación del
  build.
- Una build release **exige** `-PversionName` y `-PversionCode`. No hay valores por defecto para release, así
  que un APK no puede salir con una versión inventada por el build.
- Una build debug usa el placeholder **`0.6.3` / `6003`**, definido en `packages/android/app/build.gradle.kts`.

Los dos números se calculan una sola vez en `build.gradle.kts` y alimentan tanto el manifiesto como
`BuildConfig`. La app muestra la versión en **Perfil → Versión de la aplicación**.

## 3. Releases y builds

| Versión | Build | Estado | Nota |
| --- | --- | --- | --- |
| 0.5.0 | 501 | Publicada | Primera release con calculadoras |
| 0.5.1 | 506–511 | Publicada | Varias builds bajo el mismo `versionName` |
| 0.5.2 | 512–514 | Publicada | Assets reemplazados; la derivación del tag se corrigió |
| 0.5.3 | 5003 | Publicada | Misma entrega que 514, con un tag propio |
| 0.6.0 | 6000 | Interna | Paridad Android con Aero32 |
| 0.6.1 | 6001 | Interna | Importación por asiento y día pasado en solo lectura |
| 0.6.2 | 6002 | Interna | Códigos de error y atribución por asiento |
| 0.6.3 | 6003 | Interna | Contrato del reporte y alta de operario |
| 0.7.0 | 7000 | Reemplazada | Build histórica; fue el asset inicial de GitHub Release `v0.7.0` |
| 0.7.0 | 7001 | No publicada | Build de respaldo; citada por notas anteriores |
| 0.7.0 | 7002 | Reemplazada | Binario anterior de producción; nunca fue asset de GitHub |
| 0.7.0 | 7003 | Reemplazada | Asset anterior de GitHub Release `v0.7.0` |
| 0.7.0 | 7004 | Reemplazada | Acciones y filtros de históricos, Compartilhar App y resumen del inicio |
| 0.7.0 | 7005 | Reemplazada | Paridad web/Android del ERP: cola drenada con ack reversible, multioperario por asiento, fallos de Aero unificados y errores traducidos |
| 0.7.0 | 7006 | Reemplazada | Histórico de cargamento cerrado en solo lectura, reactivación de lote y reporte, chapas libres sin duplicados, rechazos de tanda en un paso y sync ERP solo del día abierto |
| 0.7.0 | — | Reemplazada | Auditoría ERP Android, payload de movimientos alineado con el puente web, vista de solo lectura para días cerrados del Histórico de Cargamento y orden de Lanzamiento de Masas; asset de GitHub Release `v0.7.0`. El código de build es interno. |
| 0.7.1 | — | **Publicada** | Actualización por `buildNumber` en `/latest-release`, versión pública servida por producción y asset de GitHub Release `v0.7.1`. El código de build es interno. |
| 0.7.3 | 7014 | 2026-11-04 | **Publicada** | Las cajas del día se calculan con el total del producto (redondeo único), la caja abierta se anota en palabras y las dos secciones inferiores se alimentan de las filas unificadas, de modo que un operario que sólo existe en el ERP aparece, se filtra y suma su subtotal. |
| 0.7.2 | 7013 | 2026-11-04 | **Publicada** | Remediación de los hallazgos de auditoría 7006/7007/0.7.1: espejo distinto de backend inalcanzable, sesión que olvida la contraseña del ERP, despacho serializado, cola con traza, borrado de lote sólo Administrador, intento correlacionado y histórico táctil. |
| 0.7.4 | 7018 | 2026-11-04 | **Publicada** | Tercera sustitución de la 0.7.4, sin mover la versión pública: la pantalla de Masas refrescaba el día pero no el espejo de la planta al reanudar, así que un lanzamiento cuyo asiento ya existía en el ERP seguía dibujándose pendiente y ofrecía Editar y Eliminar hasta reiniciar la app. Ahora reanudar —y cada turno del polling— lee día y espejo juntos, y recargar la misma fecha conserva el espejo ya leído. |
| 0.7.4 | 7017 | 2026-11-04 | Reemplazada | Segunda sustitución de la 0.7.4, sin mover la versión pública: el detalle de Relatório escribía encima del día una lectura fallida, así que una red que parpadeaba podía dejarlo en «nada se lanzó hoy»; ahora la lectura vacía conserva lo que se está leyendo. Reemplazada el mismo día por 7018. |
| 0.7.4 | 7016 | 2026-11-04 | Reemplazada | Sustitución de la 0.7.4/7015 sin mover la versión pública: Relatório relee las masas del día al reanudar la pantalla y después de sincronizar, el detalle respeta la fecha del reporte y cada operario muestra su desglose por producto junto al resumen colectivo del día; reemplazada el mismo día por 7017. |
| 0.7.4 | 7015 | 2026-11-04 | Reemplazada | La masa se decide por código: sólo los diez del catálogo son producción y el resto es insumo, así que Relatório separa Masas de Insumos, el WhatsApp del día incluye a los operarios Só ERP desde las filas unificadas y la tableta muestra la caja abierta como un dato compacto (`1 caixa aberta · N un`) en lugar de la explicación larga. |
| 0.7.5 | 7019 | **Publicada** | El enlace **Perfil → Releases** abre el repositorio oficial nuevo (`github.com/wilkin-barban/Trindade`); nada más del producto cambia respecto de 0.7.4/7018. Es la primera subida de versión pública desde 0.7.3 y no es cosmética: `RELEASES_URL` se compila dentro del APK, así que ningún cambio del servidor alcanza a un equipo ya instalado. |

Las builds 0.6.x se distribuyeron por `GET /api/app/download-apk`, no por un tag de GitHub. Los hashes y las
verificaciones completas están en [release-android-historial.md](release-android-historial.md).

> **Estado final del 2026-11-07.** La versión **0.7.5** (build 7019) es la publicada:
> `packages/backend/apk/trindade-0.7.5.apk` son 11.296.176 bytes, sha256
> `c43182756745147fff03a642f79ad614299ebb9db9d11eb59965a634a7758a20`, firmada con el certificado del proyecto y
> publicada como asset de la GitHub Release `v0.7.5`
> (`https://github.com/wilkin-barban/Trindade/releases/tag/v0.7.5`) junto a su `.sha256`. Es la primera versión
> pública nueva desde 0.7.3 y su único cambio de producto es el enlace **Perfil → Releases**, que ahora abre el
> repositorio oficial: `RELEASES_URL` se compila dentro del APK, así que ningún cambio del servidor podía
> alcanzar a un equipo con 0.7.4 instalado. La release `v0.7.4` sigue intacta con el binario de 7018.
>
> **Estado final del 2026-11-04.** La versión **0.7.4** (build 7018) es la publicada: `packages/backend/apk/trindade-0.7.4.apk`
> son 11.296.176 bytes, sha256 `8c9261515359a64b71a6abb9602d60e1f7db28d95c60ad72747e559e0b2eb522`, firmada con el mismo
> certificado del proyecto, y la GitHub Release `v0.7.4` publica ese mismo binario con su `.sha256`
> (`https://github.com/wilkin-barban/Trindade/releases/tag/v0.7.4`). El tag `v0.7.4` no se movió: sus assets se
> reemplazaron tres veces con `--clobber` el mismo día. La release anterior (0.7.3, build 7014)
> sigue intacta como asset de `v0.7.3`.
>
> **Estado anterior, 2026-11-04.** La versión **0.7.4** (build 7017) sustituyó a la 7016 para que el detalle de
> Relatório dejara de escribir una lectura fallida sobre el día: eran 11.296.176 bytes, sha256
> `4e6da04819bb3bc1f7bdfe0de02ce590f2f5493d23d81a3401c5f9e339b21c79`. Reemplazada el mismo día por el build 7018
> porque la pantalla de Masas no releía el espejo al reanudar. Los tamaños de 7015 a 7018 no son prueba de nada:
> lo único que distingue esos binarios es el `buildNumber`.
>
> **Estado anterior, 2026-11-04.** La versión **0.7.4** (build 7016) sustituyó a la 7015 para que Relatório
> dejara de mostrar la foto del espejo ERP que había al abrir la pantalla: eran 11.296.176 bytes, sha256
> `7b4ae3df7d632a55cfa2ed6c09444f000763e01a1703c1d638a08ad4b0df0851`. Reemplazada el mismo día por el build 7017 porque el detalle escribía encima del día una lectura
> fallida. El tamaño de 7016 y 7017 es idéntico: lo único que los distingue es el `buildNumber`.
>
> **Estado anterior, 2026-11-04.** La versión **0.7.4** (build 7015) fue la publicada esa mañana:
> `packages/backend/apk/trindade-0.7.4.apk` eran 11.295.724 bytes, sha256
> `cfde493af39b8a8ef749e4162b84f7a4a8a157c13d0ef14b76f04b1318175342`, firmada con el mismo certificado del
> proyecto. Sustituida el mismo día por el build 7016 bajo la misma versión pública; una instalación de 7015 lo
> detecta por la comparación de `buildNumber` que publica `/api/app/latest-release`
> (`SAME_RELEASE_PATCH`), no por el tamaño ni por la versión.
>
> **Estado anterior, 2026-11-04.** La versión **0.7.3** (build 7014) fue la publicada hasta ese día: `packages/backend/apk/trindade-0.7.3.apk`
> son 11.295.876 bytes, sha256 `593ffc646efc01c4b0e7cedddfe728e9acb45544ec81a3bf4a6a1ba85576aa21`, firmada con el mismo
> certificado del proyecto. La release anterior (0.7.2, build 7013) sigue intacta como asset de `v0.7.2`.
>
> **Estado anterior, 2026-11-04.** La instancia de producción publicó la versión **0.7.2** en
> `GET /api/app/latest-release`, sirve el APK `packages/backend/apk/trindade-0.7.2.apk` en
> `GET /api/app/download-apk` y la GitHub Release `v0.7.2` publica ese mismo binario: `versionName 0.7.2`,
> 11.278.564 bytes, sha256 `0f7c2eef842510fbcce94bc82866fda4b91b9106bd10d2a70f14e9f2ed1c2cb3`. La respuesta
> incluye el `buildNumber` interno para que una rebuild futura sea detectable aunque conserve la versión y el
> tamaño. El código de build no se publica en las notas. Las releases `v0.7.0` y `v0.7.1` no se movieron:
> conservan su asset histórico. El primer run del workflow sobre el tag falló antes de subir nada —un paso
> leía una variable que sólo declaraba su vecino—; el asset se subió verificado y el defecto quedó corregido
> en `main`, con una prueba que rechaza cualquier paso que lea una variable que nadie declara.

## 4. Workflow de publicación

El workflow es `.github/workflows/android-release.yml`.

### 4.1 Disparadores

- Push de un tag `v*`: construye, firma, verifica y **publica**.
- Push a la rama de reparación `feature/android-v0.3.0-ux-repair`: construye y firma una build de prueba
  (`0.3.0` / `301`), pero **no publica**. Es un disparador heredado; no se usa para releases nuevas.

### 4.2 Contenedor

El build corre en la imagen oficial del SDK, fijada por digest:

```text
ghcr.io/cirruslabs/android-sdk:35@sha256:c724009e305b4607157287624033ab97f319af44c244bfc9f73b6293f3bb01b9
```

El mismo digest se usa en `Makefile`, `.github/workflows/ci.yml`, `.github/workflows/android-release.yml` y en
este documento. Si cambia la imagen, hay que actualizar todas las copias.

### 4.3 Pasos del job `build`

1. Checkout del commit del tag.
2. Lectura de `LOCAL_APK_BUILD_NUMBER` desde `app.service.ts`; si falta la declaración con la forma esperada, el
   job falla cerrado.
3. Derivación de `versionName` y `versionCode`, que es el mayor entre el código del tag y ese build interno;
   rechazo de tags mal formados y de `minor`/`patch` mayores a 999.
4. Decodificación del keystore desde `ANDROID_KEYSTORE_BASE64` a un directorio temporal del runner, nunca al
   workspace; se borra al final del job.
5. `:app:assembleRelease` con `-PapiBaseUrl`, `-PversionName`, `-PversionCode` y `-PrequireSigned=true`.
6. Verificación de que el artefacto es `app-release.apk` y no `app-release-unsigned.apk`.
7. `apksigner verify` y comparación de la huella SHA-256 del certificado con la fijada en el workflow.
8. `aapt2 dump badging` para confirmar que el APK declara el `versionName` y el `versionCode` que la release
   decidió.
9. Publicación del artifact para el job `publish`.

### 4.4 Job `publish`

- Calcula el `.sha256` sobre los bytes exactos que va a subir.
- Publica `trindade-<version>.apk` y `trindade-<version>.apk.sha256`.
- Si la release ya existe, actualiza los assets con `--clobber`; nunca crea una release duplicada.
- Consulta VirusTotal **por hash** y, si ese hash no está en el corpus, lo sube y espera el análisis; el veredicto queda en el resumen del run (ver 4.6).
- Si el tag no existe todavía como release, la crea con notas generadas.

### 4.5 Secretos y variables

Configurar una vez en GitHub, en *Settings → Secrets and variables → Actions*:

| Secreto | Contenido |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Keystore de release codificado en base64, en una sola línea |
| `ANDROID_KEYSTORE_PASSWORD` | Contraseña del keystore |
| `ANDROID_KEY_ALIAS` | Alias de la clave: `trindade` |
| `ANDROID_KEY_PASSWORD` | **Opcional**. Solo si la clave usa una contraseña distinta de la del store; en PKCS12 normalmente no se define |
| `VIRUSTOTAL_API_KEY` | **Opcional**. Clave de la API pública de VirusTotal. Sin ella, el paso 4.6 informa «sin consultar» y sigue |

> Los secretos y la variable `ANDROID_API_BASE_URL` están configurados en el repositorio (2026-11-08).

Variable de repositorio:

| Variable | Contenido |
| --- | --- |
| `ANDROID_API_BASE_URL` | URL base del APK, por ejemplo `https://trindademasas.duckdns.org/`. Debe ser `https://`, con host y barra final |

Si la variable no está definida, el workflow usa `https://trindademasas.duckdns.org/`. Una URL inválida hace
fallar el build en lugar de publicar un APK apuntando al loopback de desarrollo.

La huella del certificado no es un secreto: es el dato público que permite verificar que el APK fue firmado por
la clave del proyecto.

### 4.6 VirusTotal: consulta por hash y envío sólo cuando el hash es desconocido

El job `publish`, antes de crear la release, pregunta a la API pública de VirusTotal por el SHA-256 del APK que
está por publicar:

```
GET https://www.virustotal.com/api/v3/files/<sha256>
x-apikey: <VIRUSTOTAL_API_KEY>
```

Si VirusTotal no conoce ese hash (**404**), el binario se sube y se espera el análisis:

```
POST https://www.virustotal.com/api/v3/files      (multipart, campo `file`)
GET  https://www.virustotal.com/api/v3/analyses/<id>
```

El envío es aceptable porque **el APK ya es público**: se publica como asset de la release de GitHub, así que
entregarlo a VirusTotal no lo expone más de lo que ya está. Antes de esa release, el paso se negaba a subir y la
consulta quedaba siempre en «sin reporte», que es un estado sin veredicto.

Un segundo workflow, `virustotal-scan.yml`, repite esto bajo demanda para cualquier tag publicado -- sin
recompilar nada -- con dos entradas: `tag` y `upload`. Sirve para los binarios publicados antes de que existiera el
envío automático y para análisis que no terminaron dentro del presupuesto del paso.

Lo que este paso **no** hace, y por qué:

1. **No bloquea la release.** La propia documentación de VirusTotal dice que «sin reporte» o «cero detecciones» no
   garantizan que algo sea seguro. Un falso positivo deteniendo el pipeline dejaría los teléfonos en una versión
   vieja por un motivo sobre el que nadie puede actuar.
3. **No sustituye a Play Protect.** Que VirusTotal no detecte nada no quita el aviso de «app desconocida» ni la
   verificación de desarrollador: son mecanismos distintos (ver
   [android-developer-verification.md](android-developer-verification.md)).

Qué informa, en el resumen del run:

| Situación | Resumen | Efecto |
| --- | --- | --- |
| Falta el secreto | «sin consultar» | Sigue |
| HTTP 404 y envío correcto | «sin reporte previo — se subió y se analizó» con los motores | Sigue |
| HTTP 404 con la subida desactivada | «sin reporte» — ese binario no está en el corpus | Sigue |
| 404, subida fallida o análisis sin terminar | «envío fallido (HTTP n)» / «análisis en curso» | Sigue; el veredicto queda disponible por hash |
| HTTP 200 | `malicious`/`suspicious`/`undetected`/`harmless` y la fecha del último análisis | Sigue; si hay detecciones, escribe una anotación `::error` visible en el run |
| Otro código (429, 500…) | «consulta fallida (HTTP n)» | Sigue |

Límites de la API pública: **500 pedidos por día y 4 por minuto**, con un máximo de **32 MB por archivo** (el APK
ronda los 11 MB). La subida aporta un archivo nuevo, que es lo que los términos de la API pública esperan de un
flujo de negocio; aun así, si Trindade se usa como producto comercial conviene revisar la licencia de VirusTotal,
porque la API pública está pensada para uso no comercial. Un envío por release queda lejos de los límites.

## 5. Build y firma local

El keystore y su contraseña se pasan desde fuera del repositorio, por propiedades `-P`, variables de entorno o
un `keystore.properties` ignorado por Git.

| Propiedad `-P` | Variable de entorno | Clave en `keystore.properties` |
| --- | --- | --- |
| `trindadeKeystorePath` | `TRINDADE_KEYSTORE_PATH` | `trindadeKeystorePath` |
| `trindadeKeystorePassword` | `TRINDADE_KEYSTORE_PASSWORD` | `trindadeKeystorePassword` |
| `trindadeKeyAlias` | `TRINDADE_KEY_ALIAS` | `trindadeKeyAlias` |
| `trindadeKeyPassword` | `TRINDADE_KEY_PASSWORD` | `trindadeKeyPassword` |

Precedencia: `-P` gana sobre la variable de entorno, que gana sobre el archivo.

Ejemplo de build firmado en el contenedor oficial:

```bash
docker run --rm --user "$(id -u):$(id -g)" \
  --env GRADLE_USER_HOME=/gradle-home --env HOME=/gradle-home \
  --env TRINDADE_KEYSTORE_PATH=/keys/trindade-release.jks \
  --env TRINDADE_KEYSTORE_PASSWORD=<contraseña-del-store> \
  --env TRINDADE_KEY_ALIAS=trindade \
  --volume "$HOME/.cache/trindade-gradle:/gradle-home" \
  --volume "$HOME/.cache/trindade-android-sdk:/opt/android-sdk-linux" \
  --volume "$HOME/.android-keystores:/keys" \
  --volume "$(git rev-parse --show-toplevel):/work" \
  --workdir /work/packages/android \
  ghcr.io/cirruslabs/android-sdk:35@sha256:c724009e305b4607157287624033ab97f319af44c244bfc9f73b6293f3bb01b9 \
  bash -c './gradlew :app:assembleRelease --no-daemon -PapiBaseUrl=https://trindade.example/ -PversionName=1.0.0 -PversionCode=1000000 -PrequireSigned=true'
```

El host de `-PapiBaseUrl` es un placeholder a propósito: lo que este build verifica es la firma, no el endpoint.

### `-PrequireSigned=true`

- Sin keystore, `assembleRelease` produce `app-release-unsigned.apk`. Eso es lo que usa la lane de CI para
  comprobar que el camino de release compila sin clave.
- Con `-PrequireSigned=true`, un keystore irresoluble es fatal. El workflow lo pasa; la lane de CI no.
- Un keystore parcialmente configurado también es fatal aunque no se pase `-PrequireSigned=true`: si falta una
  de las tres propiedades o el archivo no se puede leer, el build falla y nombra lo que falta.

### Verificación manual

```bash
# Firma y certificado
$ANDROID_HOME/build-tools/<versión>/apksigner verify --verbose --print-certs \
  app/build/outputs/apk/release/app-release.apk

# Versión declarada por el APK
$ANDROID_HOME/build-tools/<versión>/aapt2 dump badging \
  app/build/outputs/apk/release/app-release.apk | head -1
```

## 6. La clave y la huella oficial

| Dato | Valor |
| --- | --- |
| Archivo | `~/.android-keystores/trindade-release.jks` (fuera del repositorio) |
| Tipo / alias | PKCS12 / `trindade` |
| Clave | RSA 4096, autofirmada, válida hasta 2054 |
| DN del certificado | `CN=Trindade Massas Operacoes, OU=Mobile, O=Trindade, L=Sao Paulo, ST=SP, C=BR` |
| **Huella SHA-256** | `EE:0E:40:4B:21:10:52:B3:11:AE:0E:07:30:60:6E:9C:7D:55:54:31:54:63:D0:2F:9E:F3:3C:95:73:C4:31:F6` |
| SHA-1 (informativa) | `D4:8B:1B:D4:D9:8D:76:24:ED:1D:74:BA:BA:C6:9B:11:9A:1A:33:DF` |

`keytool` imprime la huella con dos puntos; `apksigner` la imprime como hex minúsculo sin separadores. Comparar
siempre SHA-256.

```bash
keytool -list -v -keystore ~/.android-keystores/trindade-release.jks -alias trindade | grep SHA256

apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk | grep 'certificate SHA-256'
```

Si la huella del APK no coincide, **no publicar y no instalar**. La clave equivocada es el único error que no se
puede reparar después.

### Respaldo del keystore

Perder el keystore significa que ninguna copia instalada de la app podrá actualizarse nunca más. Hay que:

- Respaldar el `.jks` **y su contraseña**, por separado, en al menos dos lugares fuera del repositorio y fuera de
  la máquina que construye releases.
- No copiar el keystore al checkout ni escribir la contraseña en un archivo versionado.
- Recordar que no hay rotación posible que conserve la actualizabilidad de las apps instaladas.

## 7. Distribución

Hay dos vías:

1. **GitHub Releases:** <https://github.com/wilkin-barban/Trindade/releases/latest>. El asset se llama
   `trindade-<versión>.apk` y va acompañado de su `.sha256`.
2. **Instancia de producción:** `GET /api/app/download-apk`, que sirve el APK incluido en
   `packages/backend/apk/`. La app consulta `GET /api/app/latest-release` para verificar la versión.

En el teléfono, abrir el enlace, descargar el APK y permitir la instalación desde esa fuente la primera vez. La
versión instalada se lee en **Perfil → Versión de la aplicación**.

## 8. Lane de CI

`scripts/ci-android.sh` (`make ci-android` y el job `android` de `ci.yml`) compila un release **sin firma y sin
keystore**:

- Pasa `-PversionName=0.0.1 -PversionCode=1`, placeholders consistentes.
- Pasa `-PapiBaseUrl=https://ci.invalid/`, una URL válida pero deliberadamente irresoluble.
- No pasa `-PrequireSigned=true`, para ejercitar el camino sin firma.
- Verifica que un release sin `-PapiBaseUrl` falla con el mensaje de la guarda.
- Verifica el `network_security_config.xml` y el contrato Android.

La única lane con keystore es el workflow de release, y la única forma de que la versión deje de ser un
placeholder es un tag.

## 9. Checklist de release

- [ ] El commit a etiquetar está verde en `ci.yml`.
- [ ] El tag sigue el formato `v<major>.<minor>.<patch>`.
- [ ] `minor` y `patch` están entre 0 y 999.
- [ ] El tag no existe ni se mueve.
- [ ] Los secretos de firma están configurados.
- [ ] `ANDROID_API_BASE_URL` termina en `/` y usa `https://`.
- [ ] El workflow construye, verifica la huella y publica APK + `.sha256`.
- [ ] La descarga publicada se verifica con `sha256sum -c` y `apksigner`.
- [ ] Las notas de la release declaran el mismo `versionName` y hash que el asset publicado. El `versionCode`
      es interno: no se publica como valor.
- [ ] El APK se instala sobre la versión anterior con `adb install -r`.
- [ ] El histórico de builds se actualiza con la versión, el build y el hash.

## 10. Problemas frecuentes

| Síntoma | Causa probable | Acción |
| --- | --- | --- |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | APK firmado con otra clave | Detener la publicación; recuperar el keystore correcto |
| El workflow falla al decodificar el keystore | `ANDROID_KEYSTORE_BASE64` vacío o con formato inválido | Regenerar el base64 en una sola línea |
| `A release build requires -PversionName` | Faltan las propiedades de versión | Pasar `-PversionName` y `-PversionCode` |
| `A release build requires -PapiBaseUrl=` | Falta la URL base o no es `https` | Configurar `ANDROID_API_BASE_URL` con barra final |
| `versionCode` menor que el instalado | Tag o fórmula incorrectos, o el build interno quedó por debajo de lo publicado | Revisar la fórmula y `LOCAL_APK_BUILD_NUMBER`; subir el build interno o usar un tag superior; no mover el tag |
| El APK no aparece en la release | Job `publish` falló o no se ejecutó | Revisar logs del job y reejecutarlo |
| El `.sha256` no coincide | Asset reemplazado por una build distinta | Regenerar el sidecar desde el job de publicación |

## Canal interno: entregar un build sin publicar una versión

Además de las releases con tag semántico, cada corrida de `android-release.yml` publica el release de tag `internal`
(prerelease) con tres assets de nombre fijo:

```
trindade.apk          el binario firmado que se puede servir
trindade.apk.sha256   su hash
build.json            {"version":"v0.8.13","buildNumber":8022,"sha256":"…","size":11908166}
```

Ese es el único release que lee `POST /api/app/prepare-apk`. El `buildNumber` y el `versionName` los toma **del APK**
con `aapt2`, no de una variable: un run de reemplazo declara su `versionCode` por input y el fuente puede decir otro.

### Actualizador interno en móviles corporativos

- No se cambia el identificador de paquete ni el certificado de firma. El número de build debe subir en cada actualización.
- El actualizador valida localmente que el APK sea legible, corresponda al mismo paquete, tenga los mismos firmantes que la
  app instalada y sea más reciente, antes de abrir el instalador del sistema. No sustituye las comprobaciones de Android.
- Se conserva la confirmación de Android. La autorización para instalar desde una fuente interna y una advertencia de
  Play Protect son cosas distintas. Si Play Protect indica riesgo o bloquea el APK, detener la instalación, comprobar el
  origen y escalar a TI. No desactivar protecciones ni habilitar orígenes desconocidos de forma general.
- En móviles gestionados, evaluar Android Enterprise con TI para que la empresa distribuya y actualice la app según sus
  políticas de dispositivo. Esto es distinto de publicar Trindade para el público.
- Antes de enviar un APK interno, probar una actualización sobre la versión que usa la planta, con el mismo certificado,
  sin perder sesión ni preferencias. Incluir Android 8/9 si siguen en uso, Android 14 y Android 15/16, más un dispositivo
  certificado representativo para observar Play Protect. Validar alineación de 16 KB en el APK firmado; el emulador de
  desarrollo por sí solo no cubre los avisos de Play Protect.

### Estado del canal interno

La instancia de producción sirve **`versionName 0.8.14`, build interno 8029**: 11.957.202 bytes, sha256
`244082da313463d02ecf06f7109feb122ad3a893eb477dc7a059789c5760f1b1`, firmado con el mismo certificado del proyecto
(`EE:0E:40:4B…`, el que fija el workflow). Reemplaza al build 8028 bajo la misma versión pública: un teléfono con 8028
lo detecta por la comparación de `buildNumber`, no por la versión ni por el tamaño. El binario viaja empaquetado en la
imagen (`packages/backend/apk/trindade-0.8.14.apk` con su `.sha256`), así que gana por número sobre el preparado
anterior. No se creó ni se movió ningún tag ni release.

Los tres assets del tag `internal` se reemplazaron con `--clobber` para que la release describa el mismo binario que
producción sirve: `build.json` anuncia `v0.8.14` / 8028 y el `trindade.apk` descargado de la release tiene el mismo
sha256. Con eso, **Preparar APK** sigue rechazando por `APK_RELEASE_NOT_NEWER` (8028 no es mayor que 8028), que es lo
correcto: no hay nada que preparar hasta que exista un build 8029 o superior.

### Dos artefactos distintos con la misma versión pública

- **Canal interno** (`GET /api/app/download-apk`, release `internal`): es lo que los teléfonos instalan y actualizan, y
  lo que el repositorio guarda en `packages/backend/apk/trindade-<versión>.apk`. Hoy: **8029**.
- **Tag público** (`v0.8.14` y su asset): la foto del día en que se publicó, con su propio pin
  `packages/backend/apk/trindade-<versión>.build`. Hoy: **8025**.
- El pin pertenece al artefacto del tag, **no** al del canal, y por eso no coinciden. El workflow exige que el pin sea
  igual o mayor que el piso del tag y después comprueba que el binario commiteado lleve ese `versionCode`: si el pin
  describe un build anterior al que el canal sirve, la publicación de ese tag **falla cerrada** en vez de publicar un
  binario que no es el que los teléfonos tienen.
- Regla al publicar: actualizar el pin y el APK commiteado al mismo build, o no publicar. Para operadores nuevos, el
  **camino recomendado es el canal** (`/api/app/download-apk`), que siempre sirve el build más alto y es el que el
  actualizador consulta; el asset del tag queda como registro histórico de esa publicación.

### Cómo se entrega un build

1. Correr el workflow con `version_name` y un `version_code` mayor al que se sirve.
2. Entrar a la web como Administrador → **Compartir App** → **Preparar APK**.
3. El modal informa versión, build, tamaño y SHA-256; los teléfonos ven la actualización al abrir la app.

La API contrasta los tres datos del canal antes de reemplazar nada: los dos hashes contra los bytes y el `versionCode`
del APK contra el `build.json`. Cualquier discrepancia se rechaza sin tocar lo que se sirve.

### Qué se sirve y qué sobrevive

- Los anuncios y los APK preparados viven en el volumen `trindade_prepared_apk`
  (`/app/packages/backend/apk/prepared`), así que **sobreviven a `docker compose up` y a un reinicio del host**.
- Gana siempre el **build más alto que valide**: entre lo preparado y el binario empaquetado en la imagen. Si se
  despliega una imagen con un build mayor, ese pasa a servirse aunque haya un preparado anterior.
- Un fallo del anuncio (disco lleno, permisos) no borra el binario publicado: la versión servida no cambia y el
  archivo queda en el volumen, sin anunciar.

### Rollback: hay que vaciar el volumen

Como el preparado gana sobre la imagen, **volver a una imagen anterior no alcanza** si su build es menor:

```bash
docker compose stop api
docker volume rm trindade_prepared_apk
docker compose up -d api
```

Después de eso la API sirve el binario de la imagen. Volver a preparar lo recrea.

### Límites conocidos

- La preparación toma un cerrojo de directorio; una segunda preparación simultánea responde `APK_PREPARE_BUSY` en vez
  de competir. Si un proceso muere con el cerrojo tomado, bloquea hasta que pasan dos minutos.
- El cerrojo vence por antigüedad: un proceso que se demore más de dos minutos puede perderlo. La publicación
  irreversible y los anuncios monótonos hacen que eso no pueda dejar un anuncio apuntando a un archivo ausente, pero
  dos preparaciones a la vez pueden dejar un binario sin anunciar.
- Los binarios preparados **sí tienen retención**: al terminar cada preparación exitosa la API poda el volumen y
  registra en el log una línea por archivo borrado. Conserva el build anunciado, los `PREPARED_KEEP` más nuevos (5
  por defecto) y cualquier binario que un marcador conservado nombre; borra el resto con más de
  `PREPARED_MAX_AGE_DAYS` días (30 por defecto) y los binarios sin marcador de la misma edad. La edad se mide por la
  fecha del archivo en disco, no por lo que el anuncio declare.
- La misma pasada retira los temporales que dejó un código anterior (`.part` con nombre fijo). Los temporales del
  nombre nuevo —`.algo.apk.part-<pid>-<aleatorio>`— no los toca: los suyos los borra la preparación que los creó.
- Un volumen que nunca prepara nada no se poda nunca: la retención corre como cola de una preparación exitosa. Si
  hiciera falta adelgazarlo sin preparar, se vacía el volumen (es también el procedimiento de rollback).

### Retención Docker: informe por pares, sin borrado

La retención de imágenes de API/web es independiente del canal Android. Ver
[retención de Docker](docker-retention.md) para el informe por pares y los
controles del despliegue. El informe no lee ni modifica los APK, sus anuncios
ni los volúmenes de preparación. Una reversión de imágenes no requiere vaciar
el volumen de APK preparados.

### Publicación por etapas de un APK piloto

Un APK piloto firmado puede quedar junto a su `.sha256` y su número de build en
`packages/backend/apk/trindade-<versión>.build`, sin cambiar las constantes que
seleccionan el binario servido por la imagen. El tag solo toma ese número si es
válido, corresponde a la versión del tag y no rebaja el mínimo exigido.
El workflow comprueba el hash, versión, build y firma del APK versionado y
publica esos mismos bytes, tanto en la release pública como en el canal `internal`.

1. Validar el commit en `main`; compilar y firmar el APK para HTTPS de producción.
2. Verificar APK y piloto. Incorporar el binario, su hash y el pin a `main`.
3. Esperar CI verde en ese commit y etiquetarlo. Comparar los bytes de las dos
   descargas de GitHub; descargar el APK usando el endpoint de pruebas aislado.
4. Desplegar web/API y verificar salud sin activar el anuncio. En el flujo
   habitual de preparación, **Preparar APK** es la activación: lee el canal
   `internal` y publica un marcador que sobrevive al reinicio.
5. Comprobar desde HTTPS público `/api/app/latest-release` y
   `/api/app/download-apk`: versión, build, hash, firma y tamaño.
6. Conservar el anuncio previo y el binario anterior. Para frenar el despliegue,
   retirar solo el marcador del build nuevo y comprobar que vuelve el anterior.
   No borrar el volumen: puede contener el anterior. Esto no degrada los
   teléfonos que ya se actualizaron; esos requieren un build correctivo superior.

En un dispositivo certificado de la empresa, verificar que la app previa detecta
y descarga la actualización, que la sesión y las preferencias se conservan y qué
confirmación muestra Android. No desactivar Play Protect. Un emulador no certifica
el comportamiento de los avisos en dispositivos físicos.

La publicación en GitHub no activa el envío del APK a VirusTotal. El gate de
release consulta el hash si hay credenciales; un envío automático del binario
requiere habilitar explícitamente la variable `VIRUSTOTAL_UPLOAD_PUBLIC_APK`.

## Canal interno: la ruta real, cuándo se ve y cómo se vuelve atrás

**La ruta, tal como está en el workflow.** Un `workflow_dispatch` de `android-release.yml` construye y firma el APK y su
job `channel` **reemplaza** (`--clobber`) los tres assets de la release `internal`: `trindade.apk`,
`trindade.apk.sha256` y `build.json`. Después, `POST /api/app/prepare-apk` consume ese canal y deja el binario y su
marcador `prepared-<buildNumber>.json` en el volumen `trindade_prepared_apk`; el selector compara esos marcadores con el
APK empaquetado. El teléfono se entera por `/api/app/latest-release`.

Eso significa: **no hace falta tag público, ni release nueva, ni desplegar la API ni la web**. La ruta
`prepare-apk` y el volumen ya están en el código servido. El pin de `trindade-<version>.build` es el piso del
`versionCode` en la construcción; con un build interno por encima del pin no bloquea nada, y sólo bloquea publicar un
tag público cuyo número quede por debajo de lo que producción ya sirve.

**Cuándo lo ve el teléfono.** El actualizador compara primero el `versionName` público y, si es igual, el
`buildNumber` de `latest-release`. Basta con que ese número suba.

**Cómo verificar archivo y manifiesto.** Descargar `/api/app/download-apk`, calcular `sha256sum` y compararlo con el
`sha256` de `build.json`; después `aapt2 dump badging` sobre el descargado. Manifiesto, `build.json` y badging tienen
que decir el mismo `versionCode`.

**Cómo volver atrás sin pedir un downgrade.** Android no instala un `versionCode` menor: revertir es publicar un build
con número **mayor** que restaure el comportamiento anterior (`8029 → 8030 → 8031`), nunca reinstalar un APK viejo.

## Firma protegida por entorno: migración, verificación y rollback

**Qué protege.** El job de firma corre con `environment: signing`. Las **reglas de despliegue de ese entorno** —no un
`if:` del YAML— deciden qué refs pueden pedirlo. Un `if:` ordena pasos dentro de un run que ya tiene los secretos; no
impide que otro ref los pida.

**Secretos: tres obligatorios y uno opcional.** Viven en el entorno, nunca en el repositorio.

```bash
gh secret set SIGNING_KEYSTORE_BASE64   --env signing --repo wilkin-barban/Trindade
gh secret set SIGNING_KEYSTORE_PASSWORD --env signing --repo wilkin-barban/Trindade
gh secret set SIGNING_KEY_ALIAS         --env signing --repo wilkin-barban/Trindade
# Opcional: un almacén PKCS12 creado con keytool usa una sola contraseña para el almacén y para la clave.
gh secret set SIGNING_KEY_PASSWORD      --env signing --repo wilkin-barban/Trindade
```

`SIGNING_KEY_PASSWORD` es opcional porque el build cae a la del almacén cuando no está; lo que **no** es opcional es
`-PrequireSigned=true`, que convierte un keystore sin resolver en un fallo en vez de un APK sin firmar que instalaría y
después no aceptaría ninguna actualización.

**El ensayo interno desde `main`.** El entorno admite `main` y los tags `v*` para esto: un `workflow_dispatch` sobre
`main`, **sin** `publish_internal_channel`, firma el APK y lo deja como artefacto del run, con el canal `internal`
intacto. **No se abre a ramas arbitrarias**: desde otra rama el entorno no se obtiene y el run falla cerrado, que es el
comportamiento buscado.

**Identidad entre el ensayo y el canal.** El run produce el `.apk`, su `.sha256` y un `build.json` con `sha256` y `size`.
La identidad se prueba con tres valores iguales: el artefacto del run de ensayo, el asset descargado de `internal` y el
archivo que sirve `/api/app/download-apk`. Los tres contra el `sha256` de `build.json`; si el tercero difiere, el
manifiesto y el archivo servido no son el mismo artefacto.

**Verificación de las reglas.** `gh api repos/<owner>/<repo>/environments/signing` debe mostrar la política de ramas con
`main` y `refs/tags/v*`. Sin política, el entorno es una etiqueta.

**Rollback sin reexponer la clave.** Revertir el workflow mientras los secretos vivan sólo en el entorno rompe la firma
y devuelve la clave al alcance de cualquier ref. Se revierten las **reglas**, no los secretos; si hay que suspender la
firma, se desactiva el workflow.

**Promocionar el artefacto del ensayo sin recompilar.** Un segundo despacho *con* publicación compila otro APK y
reemplaza el del canal antes de compararlo con el que se probó. Para evitarlo, `scripts/promote_rehearsal.py` toma el
artefacto del run de ensayo y sólo lo promociona si puede demostrar cinco cosas: que viene del workflow de firma
aprobado, que el run tiene commit identificado, que el `sha256` del archivo coincide con el del ensayo, que `build.json`
declara el mismo hash, versión y `buildNumber`, y que el certificado es el de la clave de producción. Ante cualquier
discrepancia **se detiene y no toca el canal**.

```bash
python3 scripts/promote_rehearsal.py trindade.apk build.json expected.json <run-head-sha> <cert-sha256>
# OK: el artefacto puede promocionarse; el reemplazo se hace aparte, a mano y a propósito.
```

**Recuperación.** Si el canal quedó con un APK que no pasó el ensayo, se restaura el asset anterior desde la release
`internal` —sus tres archivos se versionan con cada publicación— y se vuelve a correr el ensayo. La promoción nunca
borra: sólo reemplaza, y el hash previo queda en el `build.json` que se descargó antes.

**Qué valida el preflight y qué no.** Antes de compilar, en el job que pide el entorno `signing`, el control abre el
almacén **en sólo lectura**, exige que el alias sea una entrada privada y compara la huella con
`ee0e404b…31f6`. No firma nada: no usa `-certreq` ni ninguna operación que toque la clave. La contraseña del almacén
viaja por `-storepass:env`, nunca en `argv`. **La contraseña de clave distinta de la del almacén todavía no se valida**:
si se configura una y no abre la entrada, el primer síntoma será `packageRelease`, no el preflight.

**Contraseña: cómo recuperarla y rotarla sin perder la clave.** La clave privada no se regenera nunca; lo único que rota
es la contraseña que la envuelve. El preflight `scripts/verify_signing_material.py` corre antes de compilar y falla con
`KEYSTORE_WRONG_PASSWORD`, `ALIAS_MISSING`, `CERT_MISMATCH` o `MATERIAL_MISSING`, sin imprimir valores.

1. **Pausar los builds firmados** y esperar a que terminen los que estén en curso. Antes de cambiar nada,
   confirmar que se puede recuperar el par anterior: dos copias cifradas del almacén en medios distintos
   y la contraseña en el gestor, separada del archivo.
2. Cambiar la contraseña del almacén con `keytool -storepasswd`, sin regenerar la clave ni cambiar el alias.
   Con PKCS12, `keytool` no admite `-keypasswd` por separado. `SIGNING_KEY_PASSWORD` es opcional: si se omite,
   la compilación usa la contraseña del almacén. Si está configurada, debe corresponder a la clave privada;
   el preflight no comprueba una contraseña de clave distinta.
3. **Actualizar el par en el entorno protegido `signing`.** Cambiar la contraseña modifica el archivo.
   Volver a codificar el almacén modificado en Base64 y sustituir `SIGNING_KEYSTORE_BASE64` y
   `SIGNING_KEYSTORE_PASSWORD` en la misma intervención. No iniciar builds entre ambas actualizaciones.
4. **Verificar sin publicar.** Ejecutar únicamente un `workflow_dispatch` de comprobación desde `main`.
   Confirmar que el preflight pasa con el mismo alias y que la huella SHA-256 del certificado del APK
   firmado coincide con la de producción. Solo entonces reanudar los builds.
5. **Si falla algún paso**, mantener la pausa y restaurar juntos el almacén codificado y su contraseña
   anteriores. Si se modificó la contraseña opcional de la clave, restaurarla también. Repetir la
   verificación sin publicar antes de reanudar los builds.
