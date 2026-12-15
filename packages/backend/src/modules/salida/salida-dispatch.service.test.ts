import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { REFERENCE_DATASET, verifyReferencePrerequisites } from '../../db/reference-data.js';
import { createSalidaMovement } from './salida.service.js';
import {
  SALIDA_DISPATCH_TTL_MS,
  claimSalidaMovement,
  releaseSalidaMovement,
  salidaDispatchClaimActive,
} from './salida-dispatch.service.js';

/**
 * El reclamo del reenvío de una baja al ERP.
 *
 * La escritura la hace el cliente, así que lo único que el servidor puede hacer es no dejar que dos clientes crean
 * a la vez que les toca escribir. Lo que se fija acá es que el reclamo sea uno solo, que venza solo y que soltarlo
 * devuelva el movimiento al siguiente intento.
 */
describe('salida dispatch claim', () => {
  let db: Database.Database;
  let userId: number;
  let otherUserId: number;
  let movementId: number;

  before(async () => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(readFileSync(join(import.meta.dirname, '../../db/schema.sql'), 'utf8'));
    db.exec(readFileSync(join(import.meta.dirname, '../../db/seed.sql'), 'utf8'));
    verifyReferencePrerequisites(db);

    const inserted = db
      .prepare('INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, ?, 1)')
      .run(
        'jaime',
        'hash',
        'Jaime',
        REFERENCE_DATASET.roles.find((role) => role.name === 'Trabalhador')!.id,
      );
    userId = Number(inserted.lastInsertRowid);

    // Otra cuenta real: el reclamo ajeno tiene que chocar con el de la primera, no con una clave foránea.
    const other = db
      .prepare('INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, ?, 1)')
      .run('wilkin', 'hash', 'Wilkin Admin', REFERENCE_DATASET.roles.find((role) => role.name === 'Administrador')!.id);
    otherUserId = Number(other.lastInsertRowid);

    movementId = createSalidaMovement(db, {
      items: [{ code: '1673', quantity: 5 }],
      userId,
      date: '2026-12-10',
    }).id;
  });

  after(() => db.close());

  it('grants the claim once and refuses the second caller while it is alive', () => {
    const clock = () => new Date('2026-12-10T12:00:00.000Z');
    const first = claimSalidaMovement(db, movementId, userId, { attemptId: 'attempt-1', itemIds: [1], clock });
    assert.equal(first.claimed, true);

    // El segundo llamador puede ser otro dispositivo o un administrador: no puede saber si el primero llegó al ERP.
    const second = claimSalidaMovement(db, movementId, otherUserId, { attemptId: 'attempt-other', itemIds: [2], clock });
    assert.equal(second.claimed, false);
    assert.equal(second.claimed === false && second.reason, 'in-flight');
    assert.equal(salidaDispatchClaimActive(db, movementId, clock), true);

    releaseSalidaMovement(db, movementId, { userId, attemptId: 'attempt-1' });
  });

  it('lets the claim expire on its own without anyone cleaning it', () => {
    const start = new Date('2026-12-10T12:00:00.000Z');
    assert.equal(claimSalidaMovement(db, movementId, userId, { attemptId: 'attempt-1', itemIds: [1], clock: () => start }).claimed, true);

    const alive = new Date(start.getTime() + SALIDA_DISPATCH_TTL_MS - 1000);
    assert.equal(claimSalidaMovement(db, movementId, otherUserId, { attemptId: 'attempt-other', itemIds: [2], clock: () => alive }).claimed, false);

    const expired = new Date(start.getTime() + SALIDA_DISPATCH_TTL_MS + 1000);
    assert.equal(claimSalidaMovement(db, movementId, otherUserId, { attemptId: 'attempt-expired', itemIds: [2], clock: () => expired }).claimed, true);

    // El reclamo vigente lo tiene la otra cuenta: se suelta con su titular, no con el dueño del movimiento.
    releaseSalidaMovement(db, movementId, { userId: otherUserId, attemptId: 'attempt-expired' });
    assert.equal(salidaDispatchClaimActive(db, movementId, () => expired), false);
  });

  it('does not let another account release the claim that is in flight', () => {
    const clock = () => new Date('2026-12-10T12:00:00.000Z');
    assert.equal(claimSalidaMovement(db, movementId, userId, { attemptId: 'attempt-1', itemIds: [1], clock }).claimed, true);

    // Sin attempt exacto nadie libera; con attempt exacto, titular o Administrador sí.
    assert.equal(releaseSalidaMovement(db, movementId, { userId: otherUserId, attemptId: 'wrong' }), false);
    assert.equal(salidaDispatchClaimActive(db, movementId, clock), true);
    assert.equal(releaseSalidaMovement(db, movementId, { userId: otherUserId, isAdmin: true, attemptId: 'attempt-1' }), true);
    assert.equal(salidaDispatchClaimActive(db, movementId, clock), false);
  });

  it('hands the movement back as soon as the failed trip releases it', () => {
    const clock = () => new Date('2026-12-10T12:00:00.000Z');
    assert.equal(claimSalidaMovement(db, movementId, userId, { attemptId: 'attempt-1', itemIds: [1], clock }).claimed, true);

    releaseSalidaMovement(db, movementId, { userId, attemptId: 'attempt-1' });
    assert.equal(salidaDispatchClaimActive(db, movementId, clock), false);
    assert.equal(claimSalidaMovement(db, movementId, otherUserId, { attemptId: 'attempt-other', itemIds: [2], clock }).claimed, true);
    releaseSalidaMovement(db, movementId, { userId: otherUserId, attemptId: 'attempt-other' });
  });
});
