// Suíte 03: valores padrão e leitura/escrita das configurações axon.* no VS Code real (perfil temporário isolado).
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { suite } from '../harness';
import { getAxonExtension, setAxonConfig } from '../context';

export const settingsSuite = suite('03 configurações')
  .test('VS-04c: padrões do manifesto batem com a especificação', async () => {
    await getAxonExtension().activate();
    const c = vscode.workspace.getConfiguration('axon');
    assert.equal(c.get('provider'), 'vscode-lm');
    assert.equal(c.get('openai.baseUrl'), 'https://api.openai.com/v1');
    assert.equal(c.get('anthropic.baseUrl'), 'https://api.anthropic.com');
    assert.equal(c.get('gemini.baseUrl'), 'https://generativelanguage.googleapis.com/v1beta');
    assert.equal(c.get('outputLanguage'), 'pt-BR');
    assert.equal(c.get('temperature'), 0.2);
    assert.equal(c.get('maxOutputTokens'), 4096);
    assert.equal(c.get('maxFiles'), 300);
    assert.equal(c.get('maxFileBytes'), 524288);
    assert.equal(c.get('maxFileChars'), 24000);
    assert.equal(c.get('maxTotalChars'), 1200000);
    assert.equal(c.get('batchChars'), 48000);
    assert.equal(c.get('wikiFolderName'), 'axon-wiki');
    assert.equal(c.get('outputRoot'), '');
    assert.deepEqual(c.get('excludeGlobs'), []);
    assert.equal(c.get('vscodeModel'), '');
  })
  .test('VS-04d: escopo das configurações sensíveis é machine', () => {
    const pkg = getAxonExtension().packageJSON as { contributes?: { configuration?: { properties: Record<string, { scope?: string }> } } };
    const props = pkg.contributes?.configuration?.properties ?? {};
    for (const key of ['axon.provider', 'axon.vscodeModel', 'axon.openai.baseUrl', 'axon.anthropic.baseUrl', 'axon.gemini.baseUrl', 'axon.outputRoot']) {
      assert.equal(props[key]?.scope, 'machine', `${key} deveria ter scope machine`);
    }
  })
  .test('escrita de configuração no perfil de teste é lida de volta', async () => {
    await setAxonConfig({ provider: 'openai', 'openai.baseUrl': 'http://127.0.0.1:9/v1', 'openai.model': 'axon-fake-model', outputLanguage: 'pt-BR' });
    const c = vscode.workspace.getConfiguration('axon');
    assert.equal(c.get('provider'), 'openai');
    assert.equal(c.get('openai.baseUrl'), 'http://127.0.0.1:9/v1');
    assert.equal(c.get('openai.model'), 'axon-fake-model');
  });
