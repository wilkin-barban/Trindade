# Entrega local — rama `remediacion-auditoria-semana-6-13`

Base de todo: `75ee7519` (= `origin/main`, comprobado con `git ls-remote`, sin cambios).
Cabeza revisada: `4c142a97`. Nada publicado: sin push, sin PR remoto, sin tags.

## 1. Mapa exacto de commits y archivos

| Corte | Commits | Archivos |
| --- | --- | --- |
| **A · Massas: conciliación y días con datos** | `43eb14b3`, `96333bae`, `24210314` | `massas.service.ts`, `massas.service.test.ts`, `massas.routes.ts`, `salida.service.ts`, `MassasHistoryPage.tsx` |
| **B · Compartir web sin fotos** | `8a4bc048` | `report-share.ts`, `salida.ts`, `salida-share.test.ts` |
| **C · Android: fotos y cancelación** | `4c723d86`, `68901d70`, `5d1e6126`, `1f8afdf5`, `8c3043a1` | `SalidaViewModel.kt`, `ReportPhotoFiles.kt`, `SalidaVerifySeatFoundTest.kt`, `SalidaSharePhotosTest.kt`, `SalidaShareWithPhotosTest.kt`, `PhotoCallAwaitTest.kt` |
| **D · Release: ensayo de versionCode y documentación** | `d9ed673a`, `b9042014`, `fce087e9` (parte), `66cd7dfd` (parte) | `android-release-selection.test.ts`, `app.apk-version.test.ts`, `docs/release-android.md` |
| **E · Fixture H9** | `fce087e9` (parte) | `massas-reconcile.test.ts` |
| transversal | docs del ODD | `odd/tasks/auditoria-semana-6-13-remediacion.md` |

## 2. Independencia real de los cortes

- **A y B son independientes.** No comparten un solo archivo: A toca `massas.*` y `salida.service.ts` (backend); B toca
  `report-share.ts`, `salida.ts` y su prueba (frontend). La dependencia que había anotado antes («B depende de A por
  `days`») era falsa: B no toca el histórico ni el parámetro.
- **A internamente sí está acoplado**: `massas.service.ts` y `massas.service.test.ts` reciben tanto H1 como `days`, así
  que separarlos exigiría reescribir; van juntos y el título lo dice.
- **E arrastra producto ajeno**: `fce087e9` mezcla el ensayo de release con el fixture de Massas. Si E va con D, entra un
  test de Massas en un PR de release. **Se separa por ruta**, no por reescritura de commits.
- **C y D no comparten archivos** con nadie más: independientes.

## 3. Local vs CI

| Verificación | Dónde se hizo | Estado |
| --- | --- | --- |
| Backend completo | local, en `fce087e9` | 1147/1147. Después sólo hay archivos Android y documentos |
| Frontend `test:node` / `test:unit` | local, en `96333bae` | 806/806 · 368/368 |
| **Playwright chromium** | — | **nunca se corrió en esta rama** → obligatorio en CI para A y B |
| Android dirigidas (17) | copia aislada Ubuntu | 17/17, con sensibilidad |
| **Android suite completa** | — | **no se corrió** → obligatorio en CI para C |
| Contratos (`contracts:generate` sin diff) | no | obligatorio en CI para A |

Ninguna de las dos puertas se puede cerrar en este entorno sin ampliar el uso autorizado del VPS o de la PC Ubuntu.

## 4. PR 1 — borrador listo

**Base**: `75ee7519` · **rama sugerida**: `fix/massas-conciliacion-dia`
**Título**: `fix(massas): settle the day's seats once and bound the history`

**Descripción**:

> Dos defectos con la misma raíz: el día como unidad.
>
> 1. El congelamiento de un lanzamiento preguntaba por esa fila sola contra los asientos del día. Con dos lanzamientos
>    idénticos, los dos reclamaban el mismo asiento y quedaban congelados: la caja duplicada no se podía corregir. Ahora
>    la conciliación se decide sobre el día completo y los asientos se consumen uno a uno, en orden.
> 2. `GET /massas-launch/history` devolvía toda la historia. El parámetro `days` acota cuántos días **con datos** se
>    devuelven (1..366, 400 fuera de rango). Sin el parámetro, el comportamiento es el de antes: la web pide 30.
>
> Sin cambios en las reglas del ERP, en la propiedad de los lanzamientos ni en la protección de días cerrados.
>
> Verificado localmente: backend 1147/1147, incluido el caso de borrado con dos lanzamientos del mismo día y el
> fixture multilínea de `ENT_LAN`. Frontend `test:node` 806/806 y `test:unit` 368/368.

**Checks concretos**:
1. `npm --workspace=packages/backend test`
2. `npm run contracts:generate --workspace=packages/backend` y `git diff --exit-code`
3. `npm --workspace=packages/frontend test:node`
4. `NODE_ENV=test npm --workspace=packages/frontend run test:unit`
5. `npx playwright test --project=chromium` ← **pendiente de CI**
