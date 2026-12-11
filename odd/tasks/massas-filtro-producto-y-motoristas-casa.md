# Filtro por producto en Masas y celular de motoristas de la casa

Dos remediaciones pedidas juntas: encontrar todas las cajas de un producto en el día colectivo de Masas, y dejar de
pedirle teléfono a un motorista que no lo necesita.

## Specs

S1 — «en el modulo de Historico de Masas, el filtro que existe es de Trabajador, pero necesito otro, un filtro por
producto, ejemplo, selecciono el filto de -todos los trabajadores-y el filtro de -Rolo 1Kg- y me muestra todos los
Rolo 1kg lanzados por todos los trabajadores, de esta forma tengo mas control con el estoque lanzado, esto en ambas
aplicaciones».

S2 — «Donde ya está el de trabajador»: el filtro por producto vive en la tabla colectiva del día, junto al de
trabajador, en web y Android. Los días cerrados del histórico no cambian.

S3 — «cuando se crean motoristas fleteros el campo de celular es opcional, pero cuando el motorista pasa a ser de la
Casa, el campo de celular deberia estar de solo lectura, los motoristas de la casa no tienen por que tener telefonos
celulares configurados, no los necesitan, en ambas aplicaciones tambien».

S4 — «Bloquear y vaciar al guardar»: el campo se bloquea con el motorista de la casa, el servidor rechaza un teléfono
para ese tipo, y el que ya estuviera guardado se vacía la próxima vez que ese motorista se guarde.

## Tasks

| ID | Spec | Qué | Ruta | Commit |
| --- | --- | --- | --- | --- |
| T1 | S3, S4 | El servidor rechaza un teléfono para un motorista de la casa | backend | — |
| T2 | S1, S2 | Filtro por producto junto al de trabajador en la tabla colectiva | web | — |
| T3 | S1, S2 | El mismo filtro en la pantalla del día de Android | android | — |
| T4 | S3, S4 | Celular de solo lectura cuando el motorista es de la casa | web | — |
| T5 | S3, S4 | El mismo bloqueo en el formulario de Android | android | — |
| T6 | — | Suites de las cuatro capas y contrato regenerado | todas | — |

## Log

L1 — «antes vamos a implementar/remediar algunas cosas en las dos aplicaciones, en la actualidad, en el modulo de
Historico de Masas, el filtro que existe es de Trabajador, pero necesito otro, un filtro por producto, ejemplo,
selecciono el filto de -todos los trabajadores-y el filtro de -Rolo 1Kg- y me muestra todos los Rolo 1kg lanzados
por todos los trabajadores, de esta forma tengo mas control con el estoque lanzado, esto en ambas aplicaciones,
ademas tenemos que correjir algo en la creacion de Motoristas en el modulo Panel del Admin, cuando se crean
motoristas fleteros el campo de celular es opcional, pero cuando el motorista pasa a ser de la Casa, el campo de
celular deberia estar de solo lectura, los motoristas de la casa no tienen por que tener telefonos celulares
configurados, no los necesitan, en ambas aplicaciones tambien, vamos con estas remediaciones»

L2 — Decisiones del dueño: el filtro se aplica «Donde ya está el de trabajador»; el celular de la casa se
«Bloquear y vaciar al guardar».

L3 — Mapa: el producto ya viaja en el payload de las dos apps (`product_code`/`product_name` por lanzamiento y en
los asientos del ERP), así que el filtro no necesita backend. `driver_type` (`casa`/`fletero`) ya existe de punta a
punta y hoy ningún tipo restringe `phone`.

L4 — Entregado y desplegado. Filtro por producto en la tabla colectiva (web y Android): opciones de las filas
unificadas, deduplicadas por código, combinado con trabajador y búsqueda, y el resumen calculado sobre lo filtrado.
Motorista de la casa: campo vacío y bloqueado en las dos apps, `phone: null` en el payload, y el servidor rechaza un
teléfono con 400 `ADMIN_DRIVER_PHONE_NOT_ALLOWED`; pasar de fletero a casa borra el número guardado. El alta acepta
`phone: null` para no trabar el submit. Suites: backend 1137/1137, web 800 node / 370 vitest, `tsc` limpio, Android
1763 (0 fallos, 1 omitida). CI verde sobre `0e18fbb2` (verify 6m04s, android 8m56s) y desplegado: api y web healthy,
health 200, bundle `index-DnwrhuOS.js` con `massas.allProducts`, y la regla del teléfono comprobada contra el build
desplegado (rechazo con código, casa en null, fletero intacto, conversión a casa vacía el número).
