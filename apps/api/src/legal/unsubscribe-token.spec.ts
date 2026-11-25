import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUnsubscribeToken, verifyUnsubscribeToken } from './unsubscribe-token';

const SECRET = 'a'.repeat(32);
const OLD_SECRET = 'b'.repeat(32);
const USER = '019a0000-0000-7000-8000-000000000104';

test('un token firmado se verifica y devuelve usuario y categoría', () => {
  const token = createUnsubscribeToken(USER, 'MARKETING', SECRET);
  assert.deepEqual(verifyUnsubscribeToken(token, [SECRET]), { userId: USER, category: 'MARKETING' });
});

test('cambiar la categoría o el usuario invalida la firma', () => {
  const token = createUnsubscribeToken(USER, 'MARKETING', SECRET);
  const otherCategory = token.replace('.MARKETING.', '.PRODUCT_UPDATES.');
  const otherUser = token.replace(USER, '019a0000-0000-7000-8000-000000000105');
  assert.equal(verifyUnsubscribeToken(otherCategory, [SECRET]), null);
  assert.equal(verifyUnsubscribeToken(otherUser, [SECRET]), null);
});

test('un token firmado con otro secreto no es válido', () => {
  const token = createUnsubscribeToken(USER, 'ACTIVITY_DIGEST', OLD_SECRET);
  assert.equal(verifyUnsubscribeToken(token, [SECRET]), null);
});

test('los secretos anteriores siguen verificando enlaces ya enviados', () => {
  const token = createUnsubscribeToken(USER, 'ACTIVITY_DIGEST', OLD_SECRET);
  assert.deepEqual(verifyUnsubscribeToken(token, [SECRET, OLD_SECRET]), { userId: USER, category: 'ACTIVITY_DIGEST' });
});

test('tokens mal formados devuelven null sin lanzar', () => {
  for (const bad of ['', 'v1', 'v2.x.y.z', `v1.${USER}.NOPE.abc`, `v1.not-a-uuid.MARKETING.abc`, 'x'.repeat(500)]) {
    assert.equal(verifyUnsubscribeToken(bad, [SECRET]), null);
  }
});

test('rechaza secretos cortos', () => {
  assert.throws(() => createUnsubscribeToken(USER, 'MARKETING', 'corto'));
});
