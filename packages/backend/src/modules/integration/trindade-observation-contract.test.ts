import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { trindadeLaunchIdsIn } from './aero.vault.routes.js';

/**
 * La observación es el único puente entre un ticket y las filas de Trindade.
 *
 * El sobre certificado que viaja a `/entradasitem` no tiene un campo para el id local, así que el id viaja como
 * texto: `Trindade #12, #13` en `ENT_OBS`/`PED_OBS`. Ese texto lo escriben **dos** clientes y lo lee el servidor:
 *
 * - `packages/frontend/src/lib/aero-integration.ts` (`trindadeObservation`), fijado por su test en
 *   `packages/frontend/src/lib/aero-observation.test.ts`.
 * - `packages/android/app/src/main/java/com/trindade/app/aero/AeroLogic.kt` (`trindadeObservation`), fijado por
 *   `AeroLogicTest.kt` y `AeroErpClientTest.kt`.
 * - `trindadeLaunchIdsIn`, en el módulo del puente, que es quien decide si un ticket despacha un lanzamiento
 *   ajeno (`aero.vault.routes.ts`).
 *
 * Un cambio de formato en una sola de las tres puntas no rompe a las otras dos: los tests de cada lado siguen
 * verdes porque cada uno compara contra su propia copia del literal. Y el modo de fallo es el peor posible: si el
 * parser deja de encontrar ids, la lista de lanzamientos reclamados queda vacía y el guard **permite todo en
 * silencio**. Por eso este test no vuelve a escribir el literal: lee los que las otras dos puntas ya declaran y
 * exige que el parser los entienda.
 */
describe('la observación que ata un ticket con sus lanzamientos', () => {
  /** Los literales `Trindade #…` que un archivo de tests declara como formato esperado. */
  function declaredObservations(path: string): string[] {
    const source = readFileSync(path, 'utf8');
    const found: string[] = [];
    // Comillas simples (TS) y escapadas dentro de la cadena JSON (Kotlin): el patrón es el mismo texto.
    for (const match of source.matchAll(/Trindade #\d+(?:, #\d+)*/g)) {
      found.push(match[0]);
    }
    return [...new Set(found)];
  }

  // `import.meta.dirname` es `packages/backend/src/modules/integration`; cuatro niveles arriba está `packages`.
  const packagesRoot = join(import.meta.dirname, '..', '..', '..', '..');
  const frontendTests = join(packagesRoot, 'frontend/src/lib/aero-observation.test.ts');
  const androidTests = join(
    packagesRoot,
    'android/app/src/test/java/com/trindade/app/aero/AeroLogicTest.kt',
  );

  it('understands every observation the web and the phone declare as their format', () => {
    for (const path of [frontendTests, androidTests]) {
      const declared = declaredObservations(path);
      assert.ok(declared.length > 0, `${path} dejó de declarar el formato de la observación`);

      for (const observation of declared) {
        const expected = [...observation.matchAll(/#(\d+)/g)].map((match) => Number(match[1]));
        const parsed = trindadeLaunchIdsIn({ ENT_OBS: observation });
        assert.deepEqual(
          parsed,
          expected,
          `el parser no recupera los ids de «${observation}», que ${path} declara como formato`,
        );
      }
    }
  });

  it('reads the exits body too, which carries the same sentence in PED_OBS', () => {
    assert.deepEqual(trindadeLaunchIdsIn({ PED_OBS: 'Trindade #41, #42' }), [41, 42]);
  });

  it('answers nothing for a hand-written observation, which names no launch', () => {
    // Una observación escrita a mano no la generó ningún cliente: no hay propiedad que revisar sobre ella.
    assert.deepEqual(trindadeLaunchIdsIn({ ENT_OBS: 'Lancamento de massas via Trindade' }), []);
    assert.deepEqual(trindadeLaunchIdsIn({ ENT_OBS: 'correção manual do escritório' }), []);
    assert.deepEqual(trindadeLaunchIdsIn({ ENT_OBS: '#0 y #-3 no son ids' }), []);
    assert.deepEqual(trindadeLaunchIdsIn({}), []);
    assert.deepEqual(trindadeLaunchIdsIn(null), []);
  });
});
