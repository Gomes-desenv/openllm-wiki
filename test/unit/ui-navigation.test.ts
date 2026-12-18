import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveInitialTab } from '../../src/webview-src/navigation';

test('a tela de andamento pode abrir antes da primeira wiki', () => {
  assert.equal(resolveInitialTab(false, 'result'), 'result');
  assert.equal(resolveInitialTab(false, 'settings'), 'settings');
  assert.equal(resolveInitialTab(false, 'graph'), 'wiki');
  assert.equal(resolveInitialTab(true, 'graph'), 'graph');
});
