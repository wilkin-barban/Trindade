import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveOperatorUsername,
  operatorDisplayName,
} from './operator-account.js';

describe('operator account', () => {
  it('derives the login without the dot and without the surname initial', () => {
    // The plant writes `JOAO H`; the login is `joaoh`, exactly like the screen's preview says.
    assert.equal(deriveOperatorUsername('JOAO H'), 'joaoh');
    assert.equal(deriveOperatorUsername('JEFFERSON'), 'jefferson');
    assert.equal(deriveOperatorUsername('  Maria   da Silva '), 'mariadasilva');
    assert.equal(deriveOperatorUsername('JOSÉ'), 'jose');
  });


  it('presents the operator as a person, not as a shouted seat name', () => {
    assert.equal(operatorDisplayName('JOAO H'), 'Joao H');
    assert.equal(operatorDisplayName('  JEFFERSON  '), 'Jefferson');
  });
});
