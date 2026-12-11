# Conciliar desde la tarjeta: «Verificar no ERP»

Un movimiento enviado que el espejo no muestra queda en «Enviado, sin confirmación» y hoy no tiene salida: el botón de
sincronizar se retiró y reenviar a ciegas duplicaría el asiento. La tarjeta gana una acción por fila que pregunta al ERP
y deja que el servidor recalcule.

## Specs

S1 — **El botón no marca nada.** «Verificar no ERP» dispara una **lectura** del día contra el ERP, guarda el espejo y
relee el día. El estado de la tarjeta lo recalcula el servidor con la regla de siempre (fecha + código + unidades +
operador, un asiento por baja). Nunca escribe un estado de conciliación a mano.

S2 — **Sólo aparece donde hoy falta salida.** En Salida, cuando la transmisión es `sent` y la conciliación no tiene
asiento («Enviado, sin confirmación»). En Masas, en un lanzamiento local sin `ent_lan`. En cualquier otro estado la
tarjeta no lo muestra: `failed`/`pending` ya tienen «Enviar ao ERP», y `reconciled` está conciliado.

S3 — **Verifica primero, reenvía después.** Si la lectura trae el asiento, la tarjeta pasa a «Conciliado» sin más. Si
no lo trae, la tarjeta dice que **el ERP no registró esa salida** y recién entonces se habilita el reenvío de esa fila
(sólo hoy, dueño o administrador), con el reclamo de siempre para que dos clientes no escriban dos veces.

S4 — **El pasado no verifica.** El servidor congela el espejo de un día cerrado (`MASSAS_HISTORY_FROZEN`), así que la
lectura de ayer no puede guardarse ni recalcular la conciliación: en un día pasado la acción no se ofrece y la tarjeta
muestra lo que el espejo congelado dice. Verificar y reenviar son cosas del día de planta.

S5 — **Un viaje a la vez y resultado siempre visible.** La acción usa la guarda de intento en vuelo que ya existe y
termina siempre en un mensaje: encontrado, no registrado, o no se pudo leer (sin red, sin bóveda, puente caído), con la
clasificación de fallos que cada app ya tiene. Mientras corre, la tarjeta muestra que está verificando.

## Tasks

| ID | Spec | Qué | Ruta |
| --- | --- | --- | --- |
| T1 | S1–S5 | Web: acción en la tarjeta de Salida y en la fila unificada de Masas | frontend — hecho |
| T2 | S1–S5 | Android: la misma acción en las dos tablas | android — hecho; faltan pruebas de los flujos |
| T3 | — | Suites, docs y despliegue web | en curso |

## Log

L1 — «En casos como este que el producto lanzado quede ENVIADO, SEM CONFIRMAÇÃO tenemos que crear un botón en la misma
targeta que concilie el lanzamiento, esto en ambos módulos históricos y en ambas aplicaciones, como lo implementáramos?»
y, a la propuesta de verificar primero y ofrecer reenvío después, «Si».

L3 — Conflicto detectado al implementar: `aero.movements.service.ts` rechaza guardar el espejo de una fecha anterior a
hoy con `MASSAS_HISTORY_FROZEN`. S4 se corrigió en consecuencia: el pasado queda sin la acción, no con una acción que
siempre falla.

L2 — Evidencia del caso que lo motivó (2026-12-11): movimiento #59, wilkin, 001673 GORDURA VEGETAL × 6, creado 15:11Z;
`POST /saidasitem` respondió 200 «Despesa lançada com sucesso» a las 15:11:18Z; la lectura del espejo de las 15:26Z
tiene los asientos 343000 (001068), 343003 (001012) y 343004 (001011) del mismo operador y día, y **ninguno** de
001673. La etiqueta estaba diciendo la verdad.

L4 — Entregado. **Web**: «Verificar no ERP» en la tarjeta de Salida cuando está «Enviado, sin confirmación», con lectura
del día, aviso de «el ERP no registró esta salida» y reenvío habilitado por `verifiedMissing`; en Masas, el mismo botón
en la fila pendiente del día, y ausente en un día cerrado (con prueba). Node 800, unit 366, `tsc` limpio.

L5 — **Android**: misma acción en las dos tablas, con estado por fila y cadenas PT/ES. `retryVerifiedMissing` reconstruye
la cola sólo con los ítems que la conciliación no matcheó, y se corrigió el orden: las credenciales se preguntan antes
de tocar la cola, para que un dispositivo sin integración no deje filas pendientes de un viaje que nunca salió.

L6 — Brecha declarada antes del build: Android todavía no tiene pruebas de «asiento encontrado», «asiento ausente»,
propiedad del reenvío y fallos clasificados; la suite verde cubre la visibilidad de la acción y la ausencia en días
cerrados. Debe cerrarse antes de publicar el 8029.
