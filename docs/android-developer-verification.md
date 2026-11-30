# Verificación de desarrollador de Android: alta y registro del APK

Guía operativa para que los teléfonos de la planta instalen Trindade sin el flujo de excepción de Android. Cubre
lo que hay que hacer, dónde, con qué documento, y qué **no** resuelve.

> Estado del despliegue: la verificación de desarrollador rige desde el **30 de septiembre de 2026** en Brasil,
> Indonesia, Singapur y Tailandia, sobre dispositivos certificados con Android 7 o superior. En 2027 se expande
> globalmente. Trindade se distribuye en São Paulo fuera de Google Play, así que **aplica hoy**.
> Fuente: [developer.android.com/developer-verification](https://developer.android.com/developer-verification/guides).

## 1. Qué es y qué no es

- **Es** un registro que vincula una persona o empresa real con un `packageName` y una clave de firma. Android
  consulta ese registro antes de instalar una app en un dispositivo certificado.
- **No es** una firma de Google sobre el APK. La firma sigue siendo la del proyecto
  (`CN=Trindade Massas Operacoes`, huella `EE:0E:40:4B:21:10:52:B3:11:AE:0E:07:30:60:6E:9C:7D:55:54:31:54:63:D0:2F:9E:F3:3C:95:73:C4:31:F6`).
- **No es** una apelación de Play Protect ni un escaneo de malware. Son tres mecanismos distintos y este documento
  sólo trata el primero.

## 2. Los tres caminos

| Camino | Identidad verificada | Alcance | Experiencia en el teléfono |
| --- | --- | --- | --- |
| **Distribución completa** | Sí | Cualquier canal: la web de Trindade, WhatsApp, el APK del backend | La instalación de siempre: sin bloqueo por verificación ni flujo avanzado |
| **Distribución limitada** | No | Hasta **20 dispositivos** | El usuario acepta una invitación de un desarrollador que conoce |
| **Sideload sin registrar** | No | Fuera de las tiendas que exigen verificación | Flujo avanzado con esperas y advertencias |

Para la planta corresponde **distribución completa**: hay más de veinte teléfonos y las actualizaciones se
publican desde `https://trindademasas.duckdns.org/api/app/download-apk`.

La distribución limitada sirve para una prueba acotada, pero obliga a invitar teléfono por teléfono y no escala a
los operarios.

## 3. Alta paso a paso (distribución completa)

### 3.1 Elegir la consola

| Situación | Consola |
| --- | --- |
| Sólo fuera de Google Play (caso actual) | [Android Developer Console](https://android.google.com/developerconsole) |
| Sólo en Play | Play Console |
| Ambos | Play Console: tiene la funcionalidad para registrar apps y claves de fuera de Play |

### 3.2 Cuenta

Crear la cuenta en Android Developer Console con la cuenta de Google de la empresa, no con una personal de un
empleado: el registro queda atado a esa identidad y mudarlo después es un trámite.

### 3.3 Verificación de identidad

- **Persona individual**: documento de identidad y datos personales.
- **Organización**: documentación de la empresa **y** el sitio web de la organización verificado con
  **Google Search Console**. Para Trindade eso significa tener control de `trindademasas.duckdns.org` (o del
  dominio que se declare) y demostrarlo por DNS o por archivo HTML.

Consejo operativo: si el sitio se publica en un subdominio de DuckDNS, conviene declarar el dominio tal como está
y preparar el registro TXT de Search Console **antes** de empezar el trámite, porque la verificación de Search
Console puede tardar.

### 3.4 Registrar el `packageName` y la clave

El registro pide demostrar que la clave es tuya. Se hace **subiendo un APK firmado con la clave privada del
proyecto**. Ese APK ya existe: es el de la última release.

- `packageName`: `com.trindade.app`
- Firma: la clave de release del proyecto, la misma con la que se firmaron 0.8.6 a 0.8.12.

El workflow de release ya verifica que el binario esté firmado con esa huella antes de publicarlo, así que el APK
que sale de `v0.8.x` es exactamente el insumo que hay que subir.

### 3.5 Repetir por cada clave nueva

Si alguna vez se rota la clave de firma, hay que registrar la nueva. Mientras el registro no incluya la clave que
firma el APK, el teléfono tratará la app como no registrada aunque el `packageName` ya esté dado de alta.

## 4. Qué cambia en el teléfono

| Antes del alta | Después del alta |
| --- | --- |
| «Desarrollador no verificado» y flujo avanzado con esperas | La instalación de siempre, sin ese bloqueo |
| Instalación bloqueada o diferida en dispositivos certificados | Sin bloqueo por verificación |

Ojo: el aviso de **Play Protect** por «app desconocida» puede seguir apareciendo la primera vez que se instala un
binario nuevo, porque Play Protect escanea reputación, no el registro de desarrollador. El diálogo ofrece
«Enviar» (manda el binario a análisis) y, bajo «Más detalles», «Instalar de todos modos»; no hay un formulario de
Google que apague ese aviso. Y el alta **no** quita la confirmación del sistema ni el permiso de instalar apps de
origen desconocido: eso sigue siendo parte de instalar un APK.

## 5. Lo que hay que tener a mano

- Cuenta de Google de la empresa con acceso al sitio web declarado.
- Documento de identidad o documentación de la organización.
- Acceso a la configuración DNS del dominio declarado (para Search Console).
- Un APK firmado de la release vigente, con su `versionCode` y su SHA-256.
- La huella SHA-256 del certificado de firma (ver [release-android.md](release-android.md) §6 y las builds
  verificadas en [release-android-historial.md](release-android-historial.md)).

## 6. Orden recomendado de trabajo

1. Verificar el dominio en Search Console.
2. Crear la cuenta de la organización en Android Developer Console.
3. Completar la verificación de identidad y esperar la aprobación.
4. Registrar `com.trindade.app` subiendo el APK firmado de la release vigente.
5. Probar la actualización en un teléfono de la planta: bajar el APK del endpoint, instalarlo y confirmar que no
   aparece el flujo avanzado.

## 7. Referencias

- [Guía oficial de verificación de desarrollador](https://developer.android.com/developer-verification/guides)
- [Blog: despliegue de la verificación](https://android-developers.googleblog.com/2026/03/android-developer-verification-rolling-out-to-all-developers.html)
- [Guía de avisos de Play Protect para desarrolladores](https://developers.google.com/android/play-protect/warning-dev-guidance)
- [Firma de apps](https://developer.android.com/studio/publish/app-signing)

## 8. Evidencia de análisis del APK

Cuando Play Protect avisa «aplicación desconocida» o un teléfono muestra una advertencia al instalar, la pregunta
razonable del operador es si el archivo que bajó está limpio. La respuesta del proyecto está en el histórico de
builds: cada versión publicada lleva su SHA-256, y desde 0.8.13 también el veredicto de VirusTotal sobre ese hash
exacto (ver [release-android-historial.md](release-android-historial.md), «Escaneo de 0.8.13 en VirusTotal»).

Un veredicto de cero detecciones **no** reemplaza la verificación de desarrollador ni quita la advertencia del
sistema: son mecanismos distintos. Lo que sí hace es descartar que el binario que circula sea otro distinto del
firmado, cuando el hash coincide.
