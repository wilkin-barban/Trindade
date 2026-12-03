import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import jwt from 'jsonwebtoken';
import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import { writeFileSync } from 'node:fs';
import { AERO_LOG_FILE } from './aero.log.service.js';

/**
 * El reclamo que no concede y no deja rastro.
 *
 * Hubo un toque que terminó en «Sem resposta do ERP» sin crear reclamo de despacho y no se pudo reproducir. El
 * teléfono traduce a `NO_ANSWER` toda respuesta del reclamo que no reconoce: un 5xx, un 2xx que no nombra el
 * lanzamiento en `claimed`, un 409 con un código que no es ninguno de los dos esperados. En esos casos el envío
 * nace muerto y, hasta ahora, el servidor no escribía nada: la única evidencia era la frase en la pantalla.
 *
 * Estas pruebas fijan la fila que tiene que quedar cuando el reclamo no concede, y que el camino feliz no la
 * escribe. El comportamiento del endpoint no cambia: las respuestas son las mismas de antes.
 */
describe('auditoría del reclamo de despacho', () => {
  const DESTINATION = '/api/integration/aero/dispatch-claims';

  let originalLogDir: string | undefined;
  let tempLogDir: string;
  let app: import('fastify').FastifyInstance;
  let db: import('better-sqlite3').Database;
  let fixtures: TestFixtures;
  let token: string;

  before(async () => {
    originalLogDir = process.env.AERO_LOG_DIR;
    tempLogDir = mkdtempSync(join(tmpdir(), 'aero-claim-audit-test-'));
    process.env.AERO_LOG_DIR = tempLogDir;

    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;

    token = jwt.sign(
      {
        sub: fixtures.admin.id,
        username: fixtures.admin.username,
        role: 'Administrador',
        security_version: 1,
      },
      fixtures.jwtSecret,
    );
  });

  after(async () => {
    await app.close();
    db.close();
    if (originalLogDir !== undefined) {
      process.env.AERO_LOG_DIR = originalLogDir;
    } else {
      delete process.env.AERO_LOG_DIR;
    }
    rmSync(tempLogDir, { recursive: true, force: true });
  });

  /** Una fila de lanzamiento que todavía no está en el ERP, que es lo que el reclamo puede conceder. */
  function launch(boxes = 2): number {
    const now = new Date().toISOString();
    const row = db
      .prepare(
        `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
         VALUES ('2026-11-29', '1045', ?, ?, NULL, ?, ?)`,
      )
      .run(boxes, fixtures.admin.id, now, now);
    return Number(row.lastInsertRowid);
  }

  function logPath(): string {
    return join(tempLogDir, AERO_LOG_FILE);
  }

  function auditLines(): Record<string, unknown>[] {
    if (!existsSync(logPath())) return [];
    return readFileSync(logPath(), 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  function claim(launchIds: number[], attemptId: string) {
    return app.inject({
      method: 'POST',
      url: '/api/integration/aero/dispatch-claims',
      headers: {
        authorization: `Bearer ${token}`,
        'x-trindade-client': 'android',
        'x-trindade-attempt': attemptId,
      },
      payload: { launchIds },
    });
  }

  it('deja la causa y el attemptId cuando la respuesta no nombra el lanzamiento en `claimed`', async () => {
    const mine = launch();
    // El id que no existe no se reclama ni se rechaza: la respuesta sale 201 con el lanzamiento propio y sin
    // mencionar al otro. El teléfono la lee como concedida y viaja al ERP con una fila que nunca se reclamó.
    const unknown = 987_654;
    const before = auditLines().length;

    const res = await claim([mine, unknown], 'attempt-a2-partial');

    // La respuesta no cambia: el endpoint sigue contestando lo mismo que antes de instrumentar.
    assert.equal(res.statusCode, 201, res.body);
    assert.deepEqual(JSON.parse(res.body), { claimed: [mine] });

    const lines = auditLines();
    assert.equal(lines.length, before + 1, 'un reclamo que no concede deja exactamente una línea');
    const line = lines[lines.length - 1];
    assert.equal(line.event, 'launch_sync');
    assert.equal(line.phase, 'result');
    assert.equal(line.destinationUrl, DESTINATION);
    assert.equal(line.httpStatus, 201);
    assert.equal(line.error, 'AERO_DISPATCH_NOT_CLAIMED');
    assert.equal(line.attemptId, 'attempt-a2-partial');
    assert.equal(line.client, 'android');
    assert.equal(line.user, fixtures.admin.username);
    assert.match(String(line.note), /cause=not-claimed/);
    assert.deepEqual(line.payload, { launchIds: [mine, unknown], claimed: [mine], refused: [] });
  });

  it('deja la causa y el attemptId cuando la respuesta no trae `claimed` para nada', async () => {
    const unknown = 987_655;
    const before = auditLines().length;

    const res = await claim([unknown], 'attempt-a2-empty');

    // Un 409 que no dice por qué: es la respuesta que el teléfono no reconoce y resume como `NO_ANSWER`.
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(JSON.parse(res.body).code, 'AERO_BRIDGE_ALREADY_SENT');

    const lines = auditLines();
    assert.equal(lines.length, before + 1);
    const line = lines[lines.length - 1];
    assert.equal(line.httpStatus, 409);
    assert.equal(line.error, 'AERO_DISPATCH_NOT_CLAIMED');
    assert.equal(line.attemptId, 'attempt-a2-empty');
    assert.match(String(line.note), /cause=not-claimed/);
    assert.deepEqual(line.payload, { launchIds: [unknown], claimed: [], refused: [] });
    assert.equal(line.launchId, unknown);
  });

  it('deja el código HTTP cuando el reclamo falla con 5xx', async () => {
    const mine = launch();
    // Un fallo del propio reclamo: la tabla rechaza la escritura, así que el servidor contesta 5xx -- lo que el
    // teléfono convierte en `NO_ANSWER` -- y antes no quedaba ni una línea que dijera que el intento existió.
    db.exec(
      `CREATE TRIGGER a2_claim_gate_down BEFORE INSERT ON massa_launch_dispatches
       BEGIN SELECT RAISE(ABORT, 'claim gate down'); END`,
    );
    const before = auditLines().length;
    let res: Awaited<ReturnType<typeof claim>>;
    try {
      res = await claim([mine], 'attempt-a2-5xx');
    } finally {
      db.exec('DROP TRIGGER a2_claim_gate_down');
    }

    assert.equal(res.statusCode, 500, res.body);

    const lines = auditLines();
    assert.equal(lines.length, before + 1);
    const line = lines[lines.length - 1];
    assert.equal(line.httpStatus, 500);
    assert.equal(line.error, 'AERO_DISPATCH_CLAIM_FAILED');
    assert.equal(line.attemptId, 'attempt-a2-5xx');
    assert.equal(line.launchId, mine);
    assert.equal(line.client, 'android');
    assert.match(String(line.note), /cause=internal-error/);
    // No hubo cuerpo: la fila dice que el cuerpo no traía `claimed` ni `refused` en lugar de inventar listas.
    assert.deepEqual(line.payload, { launchIds: [mine], claimed: null, refused: null });
  });

  it('deja la causa del rechazo conocido con su código y el attemptId', async () => {
    // El lanzamiento ya tiene `ent_lan`: el reclamo no se concede por una razón que la respuesta sí nombra. La fila
    // usa el mismo código que contesta la ruta, para que un grep por `AERO_BRIDGE_ALREADY_SENT` encuentre las dos.
    const mine = launch();
    db.prepare('UPDATE massa_launches SET ent_lan = 36435 WHERE id = ?').run(mine);
    const before = auditLines().length;

    const res = await claim([mine], 'attempt-a2-refused');

    assert.equal(res.statusCode, 409, res.body);
    assert.equal(JSON.parse(res.body).code, 'AERO_BRIDGE_ALREADY_SENT');

    const lines = auditLines();
    assert.equal(lines.length, before + 1);
    const line = lines[lines.length - 1];
    assert.equal(line.httpStatus, 409);
    assert.equal(line.error, 'AERO_BRIDGE_ALREADY_SENT');
    assert.equal(line.attemptId, 'attempt-a2-refused');
    assert.equal(line.launchId, mine);
    assert.match(String(line.note), /cause=already-sent/);
    assert.deepEqual(line.payload, {
      launchIds: [mine],
      claimed: [],
      refused: [{ launchId: mine, reason: 'already-sent' }],
    });
  });

  it('no agrega la fila de diagnóstico cuando el reclamo concede el lanzamiento', async () => {
    const mine = launch();
    const before = auditLines().length;

    const res = await claim([mine], 'attempt-a2-happy');

    assert.equal(res.statusCode, 201, res.body);
    assert.deepEqual(JSON.parse(res.body), { claimed: [mine] });
    assert.equal(auditLines().length, before, 'el camino feliz no ensucia la auditoría');
  });

  it('answers the same when the audit log cannot be written', async () => {
    // La instrumentación no puede cambiar la respuesta: si el almacén del log no se puede crear, un rechazo sigue
    // siendo 409 y no se convierte en 500. Se apunta el log debajo de un archivo, que nunca puede ser directorio.
    const blocker = join(tempLogDir, 'not-a-directory');
    writeFileSync(blocker, 'x');
    process.env.AERO_LOG_DIR = join(blocker, 'inner');

    const launchId = launch();
    const first = await claim([launchId], 'attempt-a');
    assert.strictEqual(first.statusCode, 201);
    const second = await claim([launchId], 'attempt-b');

    // Lo que importa es que la respuesta siga siendo el rechazo del reclamo y no un 500 por el log:
    // el segundo intento encuentra el reclamo del primero en vuelo.
    assert.strictEqual(second.statusCode, 409);
    assert.strictEqual(JSON.parse(second.body).code, 'AERO_BRIDGE_IN_FLIGHT');
  });
});
