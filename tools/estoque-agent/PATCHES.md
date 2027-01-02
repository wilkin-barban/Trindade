# Parches sobre dependencias

Este agente no usa `node-firebird` tal como se publica: aplica **un** parche,
versionado en `patches/` con [patch-package](https://github.com/ds300/patch-package),
sobre la versión exacta **1.1.9** (fijada sin rango en `package.json` y en
`package-lock.json`). El parche se aplica solo en el `postinstall`
(`npm ci` / `npm install` lo dejan aplicado; no hay pasos manuales).

## node-firebird 1.1.9 — modo replay (`options.passwordEnc`)

**Fichero tocado:** `lib/wire/connection.js` (6 cambios puntuales).

**Por qué existe.** El ERP habla Firebird 2.5.8 con autenticación heredada
(`Legacy_Auth`, protocolo 11): en el `op_attach`, el cliente envía el
`isc_dpb_password_enc` ya calculado en el DPB (tag 30) y el servidor lo compara
contra su verificador, sin desafío. El agente recibe esa credencial ya calculada
por entorno (`FB_PASSWORD_ENC`, ver `src/config.js`) y necesita inyectarla tal
cual. El driver publicado no lo permite: siempre recalcula el valor desde la
contraseña plana (`crypt(password, '9z')`), y con contraseña vacía su guard
omite el tag por completo. No hay administración del servidor para crear un
usuario de solo lectura (la empresa de soporte del ERP ya no existe), así que
esta es la vía de attach del agente.

**Qué cambia, solo cuando `options.passwordEnc` viene configurado** (sin esa
opción, el comportamiento es idéntico al driver publicado):

1. `connect()`: el plugin del saludo queda forzado a `Legacy_Auth`, en el nombre
   (`CNCT_plugin_name`) y en la lista ofrecida (`CNCT_plugin_list`). El plugin
   por defecto del driver es Srp y aquí no aplica.
2. `connect()`: el saludo **no** lleva `CNCT_specific_data`. El driver, en modo
   Legacy, derivaría ese bloque de la contraseña plana; el cliente real del ERP
   no envía `specific_data` en el saludo (verificado en la captura del
   2026-12-30) y el agente reproduce eso exactamente.
3. `attach()`: el DPB lleva el tag 30 (`isc_dpb_password_enc`) con el valor
   configurado, byte a byte, sin recalcular (protocolos 11/12; en la práctica,
   todo protocolo < 13 distinto del camino con `authData`).
4. Ramas del accept con `authData` (tag 84, `isc_dpb_specific_auth_data`):
   cuando el servidor responde `op_accept_data` con plugin Legacy, o pide el
   fallback a Legacy en `op_cont_auth`, el driver calculaba el `authData` desde
   la contraseña plana; con `passwordEnc` configurado se prefiere el valor
   configurado.

**Fuera de alcance, a propósito:** `createDatabase` y `svcattach` no se tocan.
El agente nunca crea bases ni adjunta servicios: adjunta la base del ERP, lee
en una transacción `READ_COMMITTED READ ONLY` y deshace siempre.

**Prueba.** `test/firebird-wire.test.js` ejercita el driver real contra un
servidor Firebird falso que acepta con protocolo 11: afirma que el DPB lleva el
tag 30 con los 11 bytes exactos del valor configurado, que no hay doble cifrado,
que el saludo no filtra el valor en ningún sitio y que el plugin queda forzado
a `Legacy_Auth`; y que con contraseña plana el comportamiento de siempre se
conserva (regresión). El valor de las pruebas es ficticio: el real es un
secreto de máquina en la PC de la empresa y no entra en este repo.

**Regenerar el parche** (solo si cambia el driver o el parche):

```sh
npm_config_allow_remote=true npx patch-package node-firebird
```

La variable es necesaria en esta máquina: el npm 12 de la VPS rechaza por
defecto (`EALLOWREMOTE`) la URL directa del tarball que patch-package pone en
su `package.json` temporal al generar el parche. No hace falta para instalar
ni para aplicar el parche (`npm ci` funciona sin ella).
