import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { activeWorkerCandidates, type ShareCandidate } from './share-credentials.js';

const users: ShareCandidate[] = [
  { id: 1, display_name: 'Wilkin', username: 'wilkin', role_name: 'Administrador', is_active: 1 },
  { id: 2, display_name: 'Ana', username: 'ana', role_name: 'Trabalhador', is_active: 1 },
  { id: 3, display_name: 'Beto', username: 'beto', role_name: 'Trabalhador', is_active: 0 },
  { id: 5, display_name: 'Carla', username: 'carla', role_name: 'Trabalhador', is_active: 1, must_change_password: true },
];

describe('the candidates for the existing mode', () => {
  it('keeps active workers only: no administrators and no inactive accounts', () => {
    const kept = activeWorkerCandidates(users);

    assert.deepEqual(kept.map((user) => user.username), ['ana', 'carla']);
  });

  it('treats a missing role or activity as not a candidate, so a partial answer cannot leak an admin', () => {
    const partial: ShareCandidate[] = [
      { id: 10, display_name: 'Sin rol', username: 'sinrol' },
      { id: 11, display_name: 'Sin estado', username: 'sinestado', role_name: 'Trabalhador' },
    ];

    assert.deepEqual(activeWorkerCandidates(partial), []);
  });
});
