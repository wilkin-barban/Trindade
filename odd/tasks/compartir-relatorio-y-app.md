# Compartir relatorio y app: foto arriba, sin enlaces, y paridad

Base: `b1900d1e`. Trunk-based en `main`. Web y Android. Sin release: el binario se arma al final.

El texto del relatorio lo arma el servidor (`export.service.ts`), y ya existe la opción de omitir la lista de
fotos (`?captions=1`): quita sólo el bloque `📸 *FOTOS:*` con las URLs y deja el resto del mensaje intacto.
Hoy las dos apps piden ese texto sin la opción cuando no pueden adjuntar la imagen, así que el receptor lee una
lista de enlaces en lugar de ver la foto.

## Specs

- S1. «hoy intente mandar el Relatorio y la foto no se acomodo encima del mensaje en whatsapp, quiero que quede de
  esta forma»: la foto se comparte como **imagen adjunta** y el texto del relatorio va como pie, encima de la foto
  se ve la imagen, no un enlace.
- S2. «quita la parte final del mensaje que se comparte a whatsapp que tiene la direccion de la foto, este … y deja
  solamente la foto y que se muestre en la parte de encima del mensaje»: **en Android** el mensaje compartido nunca
  lleva la lista `📸 *FOTOS:*` ni URLs de fotos, por ningún camino, porque la imagen se adjunta siempre.
- S2bis. «deja entonces en la web en la aplicacion de los iphone la lista 📸 *FOTOS:* asi tenemos una guarda, en
  android no es necesario»: **en la web** el mensaje conserva la lista `📸 *FOTOS:*` como guarda, porque en iPhone
  Safari no garantiza adjuntar el archivo. La web igual intenta compartir la imagen; si lo logra, el receptor ve la
  foto arriba y la lista abajo.
- S3. «verifica en android si este comportamiento es igual para que lo remedies en ambos»: cuando la imagen no se
  pueda adjuntar, las dos apps comparten el mismo texto sin enlaces y lo dicen, en vez de mandar una lista de
  direcciones como si fueran las fotos.
- S4. «Alinear la web con Android» (decisión del usuario) en Compartir App: en modo «crear», un usuario que ya
  existe no se rechaza — se trata como existente, se le reescribe la contraseña derivada y se comparte, igual que
  hace Android hoy. Un usuario que no existe se crea como siempre.
- S5. El resto del mensaje del relatorio no cambia: encabezado, checklist, temperaturas, observaciones y pie.

## Tasks

- T1 · S1-S2bis, S4 · Web: compartir el relatorio con la imagen como archivo **y** con la lista `📸 *FOTOS:*` como
  guarda (texto sin `captions`). Compartir App: el modo «crear» acepta una cuenta existente. Tests y despliegue.
  Commit.
- T2 · S1-S3 · Android: compartir el relatorio siempre con el texto de pie de foto, también cuando la descarga de
  las fotos falle; nunca con la lista de URLs. Tests. Commit.

## Log

- L1 (usuario): «antes del 8021, vamos a remediar algunas cosas, hoy intente mandar el Relatorio y la foto no se
  acomodo encima del mensaje en whatsapp, quiero que quede de esta forma [imagen con foto arriba del texto], quita
  la parte final del mensaje que se comparte a whatsapp que tiene la direccion de la foto, este [lista FOTOS], y
  deja solamente la foto y que se muestre en la parte de encima del mensaje, prove en la aplicacion web en un
  iphone pero verifica en android si este comportamiento es igual para que lo remedies en ambos, otra cosa, verifica
  en el modulo Compartir cuando creamos un usuario o compartimos uno ya existente si el comportamiento esta
  correcto en ambas aplicaciones»
- L2 (evidencia): `export.service.ts:424-431` agrega `📸 *FOTOS:*` + URLs absolutas salvo `omitPhotoLinks`;
  `ReportViewPage.tsx:221-226` sólo pide `captions:1` si logra descargar las fotos, así que en iPhone cae al texto
  con enlaces; `ReportDetailViewModel.kt:329-350` manda el texto completo cuando la descarga falla.
- L3 (evidencia): Compartir App diverge — web rechaza una cuenta existente en modo «crear»
  (`ShareAppPage.tsx:364-372`), Android la acepta y le reescribe la contraseña (`ShareAppViewModel.kt:229-238`,
  `:314`).
- L4 (usuario, decisión): «Alinear la web con Android». La contraseña derivada se reescribe en el camino
  existente, como ya pasa en las dos apps.
- L5 (usuario, corrige L1 en la web): «deja entonces en la web en la aplicacion de los iphone la lista 📸 *FOTOS:*,
  asi tenemos una guarda, en android no es necesario». La web conserva la lista; Android la pierde en todos los
  caminos.

