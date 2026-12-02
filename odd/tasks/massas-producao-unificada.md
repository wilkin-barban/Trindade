# Histórico de Masas: una sola sección de producción

Base: `a84dee38`. Trunk-based en `main`. Web y Android. Sin release: el binario se arma al final.

Hoy el día se lee en dos bloques que repiten producto, cajas, unidades y estado, y cada uno guarda acciones
que el otro no tiene: el día manda al ERP e importa asientos, la lista individual edita, borra y comparte un
lanzamiento. Se fusionan en una sola sección agrupada.

## Specs

- S1. «Produção do dia» es la única sección de producción del día. **Cada fila es un registro del día** —un
  lanzamiento o un asiento del ERP—, que es como ya los construye `massasUnifiedRows`: no se agrupa por operario
  y producto. Cada fila conserva sus totales, su estado, su caja abierta y las acciones del ERP (Enviar,
  Importar, ya na tablet, crear operario, reactivar usuario). La tarjeta «Lançamentos Individuais» deja de
  existir como sección aparte.
- S2. Una fila que viene de un lanzamiento local suma, en la misma fila, sus acciones de **Editar cajas** y
  **Borrar**, con las reglas de permiso y de día cerrado que ya tenía la tarjeta individual. El lanzamiento
  **no** se comparte: el compartir del día sigue donde está, fuera de la tabla, y no se inventa una acción nueva.
- S3. Una fila sin lanzamiento local (sólo en el ERP) no ofrece Editar ni Borrar: no hay nada que corregir de
  este lado. Si una fila llegara a tener más de un lanzamiento, los muestra con sus acciones, uno debajo del otro.
- S4. Ninguna acción se pierde ni cambia de dueño: las del ERP quedan en la fila padre, las del lanzamiento en
  cada hijo, con las mismas reglas de permiso y de día cerrado que hoy.
- S5. El filtro por trabajador y su subtotal siguen arriba, gobernando la sección; el resumen colectivo sigue
  debajo, con una sola redondeada por producto.
- S6. Web y Android muestran la misma estructura y las mismas acciones, en español y portugués.
- S7. El reclamo del despacho se pide **una sola vez** por lanzamiento y lo pide el despachador, que es por donde
  pasan la fila, el lote y el drenaje. Un envío desde el propio teléfono nunca se rechaza a sí mismo, y el
  mensaje de rechazo dice la causa real.

## Tasks

- T1 · S1-S6 · Web: `MassasUnifiedTable` despliega los lanzamientos de cada fila y `MassasCollectiveTable`
  elimina la tarjeta individual y le pasa los datos y los manejadores. Commit.
- T2 · S1-S6 · Android: `MassasUnifiedTable` despliega los lanzamientos y `MassasLaunchScreen` elimina el PASO 4.
  Commit.
- T3 · S7 · Android: un solo reclamo de despacho. El ViewModel deja de reclamar antes de despachar; el
  `AeroDispatcher` queda como única puerta, con el mensaje que corresponde a cada rechazo. Commit.

## Log

- L1 (usuario): «En el Histórico de masas, que diferencia hay en la opción Produção do dia y Lançamentos
  Individuais? Será que podemos hacer una única opción con lo mismo que entregam esas dos? Por lo que veo
  entregan casi la misma información. Verifica y dime si es posible, para hacerlo en una pasada en ambas
  aplicaciones»
- L2 (evidencia): se solapan producto, cajas, unidades, caja abierta y estado; las acciones son disjuntas
  (`massas-unified-send`/`massas-import-*` sólo en el día, editar/borrar/compartir sólo en el individual).
- L3 (usuario, decisión): «Una sección agrupada, con filas desplegables».
- L4 (evidencia, corrección de L2): **no existe** compartir por lanzamiento en ninguna de las dos apps. Lo único
  que se comparte es el día (`MassasWhatsAppShare` en web y `PASO 6` en Android). La fila «Compartilhar» del
  cuadro comparativo de L2 estaba equivocada: los hijos llevan Editar y Borrar, nada más.
- L5 (evidencia, corrige L3): `massasUnifiedRows` **no** agrupa por operario y producto — emite una fila por
  lanzamiento (`key: launch-<id>`, `launchIds: [id]`) y una por asiento. La premisa de «fila agrupada» era falsa:
  las dos secciones eran casi la misma lista, una con las acciones del ERP y otra con editar y borrar. La fusión
  correcta no necesita jerarquía: es una sola fila por registro con todas sus acciones.
- L6 (evidencia, verificación en emulador con el mock): pulsar «Enviar» crea el reclamo, **no** llega al ERP y
  la pantalla acusa «outro dispositivo». Causa: `MassasLaunchViewModel.sendPendingRow` reclama y luego
  `AeroDispatcher.dispatch` vuelve a reclamar el mismo lanzamiento, así que el segundo reclamo se concede a
  nadie y aborta el envío. Cero escrituras al ERP, cero datos modificados.

