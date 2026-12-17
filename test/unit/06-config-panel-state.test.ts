import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretStorage, createFakeContext, __state } from '../helpers/vscode-stub';
import { readSecrets, readSecretStatus, getPublicSettings, isProviderReady, SECRET_KEYS, MACHINE_SCOPE_KEYS } from '../../src/config';
import { readState, writeState, stateFilePath } from '../../src/pipeline/state';

test('REN-03: manifesto e ações públicas usam exclusivamente a identidade OpenLLM', async () => {
  const manifest = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8')) as {
    name: string;
    contributes: {
      commands: { command: string }[];
      configuration: { properties: Record<string, unknown> };
      viewsContainers: { activitybar: { id: string }[] };
    };
  };
  assert.equal(manifest.name, 'openllm-wiki');
  assert.ok(manifest.contributes.commands.every(({ command }) => command.startsWith('openllm.')));
  assert.ok(Object.keys(manifest.contributes.configuration.properties).every((key) => key.startsWith('openllm.')));
  assert.ok(manifest.contributes.viewsContainers.activitybar.some(({ id }) => id === 'openllm'));
});

test('REN-01: chaves legadas seguem disponíveis e o estado migra para .openllm', async (t) => {
  const secrets = createSecretStorage({ 'axon.apiKey.openai': 'old-fake-key' });
  assert.equal((await readSecrets(secrets as any)).openai, 'old-fake-key');

  const root = await mkdtemp(join(tmpdir(), 'openllm-legacy-'));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.axon'), { recursive: true });
  await writeFile(join(root, '.axon', 'state.json'), JSON.stringify({ sourceRoot: root, sourceFolderName: 'workspace' }));
  const state = await readState(root);
  assert.equal(state?.sourceRoot, root);
  assert.equal(stateFilePath(root), join(root, '.openllm', 'state.json'));
  await writeState(root, state!);
  assert.equal(JSON.parse(await readFile(stateFilePath(root), 'utf8')).sourceRoot, root);
});

test('REN-04: configurações axon antigas são usadas quando não há valor OpenLLM', async () => {
  __state.config['axon.provider'] = 'openai';
  try {
    const settings = await getPublicSettings(createSecretStorage({}) as any);
    assert.equal(settings.provider, 'openai');
  } finally {
    delete __state.config['axon.provider'];
  }
});

test('CFG-01/CFG-02/SEC-01: segredos ficam no SecretStorage e não em settings públicos', async () => {
  const secrets = createSecretStorage({ 'openllm.apiKey.openai': 'sk-super-fake', 'openllm.apiKey.anthropic': 'sk-ant-fake' });
  const read = await readSecrets(secrets as any);
  assert.equal(read.openai, 'sk-super-fake');
  assert.equal(read.anthropic, 'sk-ant-fake');
  const status = await readSecretStatus(secrets as any);
  assert.equal(status.openai, true);
  assert.equal(status.anthropic, true);
  assert.equal(status.gemini, false);
  assert.equal(SECRET_KEYS.openai, 'openllm.apiKey.openai');
});

test('CFG-03/PT-24/PT-25: stub de contexto, settings públicos e prontidão', () => {
  const context = createFakeContext({ secrets: { 'openllm.apiKey.openai': 'sk-fake' } });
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
    wikiFolderName: 'openllm-wiki',
    outputRoot: '',
    secretStatus: { 'vscode-lm': true, openai: true, anthropic: false, gemini: false },
  };
  assert.equal(isProviderReady(publicSettings), true);
  assert.equal(JSON.stringify(publicSettings).includes('sk-fake'), false);
});
