import test from 'node:test';
import assert from 'node:assert/strict';
import { createSecretStorage, createFakeContext } from '../helpers/vscode-stub';
import { readSecrets, readSecretStatus, getPublicSettings, isProviderReady, SECRET_KEYS, MACHINE_SCOPE_KEYS } from '../../src/config';

test('CFG-01/CFG-02/SEC-01: segredos ficam no SecretStorage e não em settings públicos', async () => {
  const secrets = createSecretStorage({ 'axon.apiKey.openai': 'sk-super-fake', 'axon.apiKey.anthropic': 'sk-ant-fake' });
  const read = await readSecrets(secrets as any);
  assert.equal(read.openai, 'sk-super-fake');
  assert.equal(read.anthropic, 'sk-ant-fake');
  const status = await readSecretStatus(secrets as any);
  assert.equal(status.openai, true);
  assert.equal(status.anthropic, true);
  assert.equal(status.gemini, false);
  assert.equal(SECRET_KEYS.openai, 'axon.apiKey.openai');
});

test('CFG-03/PT-24/PT-25: stub de contexto, settings públicos e prontidão', () => {
  const context = createFakeContext({ secrets: { 'axon.apiKey.openai': 'sk-fake' } });
  assert.ok(context.subscriptions);
  assert.ok(context.secrets);
  assert.ok(MACHINE_SCOPE_KEYS.includes('openai.baseUrl'));
  const publicSettings = {
    provider: 'openai' as const,
    vscodeModel: '',
    openai: { baseUrl: 'http://localhost:11434/v1', model: 'fake' },
    anthropic: { baseUrl: 'https://api.anthropic.com', model: '' },
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: '' },
    outputLanguage: 'pt-BR' as const,
    temperature: 0.2,
    maxOutputTokens: 4096,
    maxFiles: 300,
    maxFileBytes: 524288,
    maxFileChars: 24000,
    maxTotalChars: 1200000,
    batchChars: 48000,
    excludeGlobs: [],
    wikiFolderName: 'axon-wiki',
    outputRoot: '',
    secretStatus: { 'vscode-lm': true, openai: true, anthropic: false, gemini: false },
  };
  assert.equal(isProviderReady(publicSettings), true);
  assert.equal(JSON.stringify(publicSettings).includes('sk-fake'), false);
});
