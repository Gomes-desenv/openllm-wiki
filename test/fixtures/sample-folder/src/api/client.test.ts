import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, mesmoConteudo } from '../util/hash.ts';

test('createHash é estável e devolve 64 caracteres hexadecimais', () => {
  const h = createHash('nota-123');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, createHash('nota-123'));
});

test('mesmoConteudo compara pelo hash', () => {
  assert.equal(mesmoConteudo('a', 'a'), true);
  assert.equal(mesmoConteudo('a', 'b'), false);
});
