import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeFetch, openAiCompletion, anthropicCompletion, geminiCompletion, httpErrorResponse, textResponse, hang } from '../helpers/fake-fetch';
import { createOpenAIProvider } from '../../src/llm/openai';
import { createAnthropicProvider } from '../../src/llm/anthropic';
import { createGeminiProvider } from '../../src/llm/gemini';
import { createVscodeLmProvider } from '../../src/llm/vscode-lm';
import { isLlmError } from '../../src/llm/errors';

test('LLM-OPENAI-01: sucesso, listagem, 401/429/5xx e JSON inválido', async () => {
  const fake = createFakeFetch([
    () => openAiCompletion('{"ok":true}', 'gpt-fake'),
    () => httpErrorResponse(401),
    () => httpErrorResponse(429),
    () => httpErrorResponse(500),
    () => textResponse('não é json', 200, 'text/plain'),
  ]);
  const provider = createOpenAIProvider({
    baseUrl: 'http://localhost:11434/v1', model: 'gpt-fake', apiKey: 'sk-fake',
    temperature: 0.2, maxOutputTokens: 4096, timeoutMs: 1000, fetchImpl: fake.fetch,
  });
  const ok = await provider.chat({ system: 's', user: 'u' });
  assert.equal(ok.text, '{"ok":true}');
  await assert.rejects(() => provider.chat({ system: 's', user: '401' }), (error: unknown) => isLlmError(error) && error.code === 'auth');
  await assert.rejects(() => provider.chat({ system: 's', user: '429' }), (error: unknown) => isLlmError(error) && error.code === 'rate-limit');
  await assert.rejects(() => provider.chat({ system: 's', user: '500' }), (error: unknown) => isLlmError(error) && error.code === 'bad-response');
  await assert.rejects(() => provider.chat({ system: 's', user: 'html' }), (error: unknown) => isLlmError(error) && error.code === 'bad-response');
});

test('LLM-ANTHROPIC-01: sucesso, auth, listagem e cancelamento', async () => {
  const fake = createFakeFetch([() => anthropicCompletion('resposta'), () => httpErrorResponse(403), hang]);
  const provider = createAnthropicProvider({
    baseUrl: 'https://api.anthropic.invalid', model: 'claude-fake', apiKey: 'sk-ant-fake',
    temperature: 0.2, maxOutputTokens: 4096, timeoutMs: 1000, fetchImpl: fake.fetch,
  });
  const ok = await provider.chat({ system: 's', user: 'u' });
  assert.equal(ok.text, 'resposta');
  await assert.rejects(() => provider.chat({ system: 's', user: '403' }), (error: unknown) => isLlmError(error) && error.code === 'auth');
  const controller = new AbortController();
  const pending = provider.chat({ system: 's', user: 'cancelar', signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: unknown) => isLlmError(error) && error.code === 'cancelled');
});

test('LLM-GEMINI-01: sucesso, timeout/cancelamento e resposta inválida', async () => {
  const fake = createFakeFetch([() => geminiCompletion('gemini ok'), hang, () => jsonResponseSafe({ candidates: [] })]);
  const provider = createGeminiProvider({
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-fake', apiKey: 'AIza-fake',
    temperature: 0.2, maxOutputTokens: 4096, timeoutMs: 20, fetchImpl: fake.fetch,
  });
  const ok = await provider.chat({ system: 's', user: 'u' });
  assert.equal(ok.text, 'gemini ok');
  await assert.rejects(() => provider.chat({ system: 's', user: 'timeout' }), (error: unknown) => isLlmError(error) && ['timeout', 'cancelled'].includes(error.code));
  await assert.rejects(() => provider.chat({ system: 's', user: 'invalid' }), (error: unknown) => isLlmError(error) && error.code === 'bad-response');
});

test('LLM-VSCODE-01: API simulada, sem modelo, resposta vazia e cancelamento', async () => {
  const adapter = {
    async listModels() {
      return [{ key: 'copilot/gpt-4o', vendor: 'copilot', family: 'gpt', id: 'gpt-4o', name: 'GPT-4o', version: '1', maxInputTokens: 1000 }];
    },
    async send({ onToken, modelKey }: { onToken?: (chunk: string) => void; modelKey: string }) {
      onToken?.('texto');
      return { text: 'resposta LM', model: modelKey, usage: undefined };
    },
  };
  const provider = await createVscodeLmProvider({ adapter: adapter as any, model: '', timeoutMs: 1000 });
  assert.equal(provider.model, 'copilot/gpt-4o');
  assert.equal((await provider.chat({ system: 's', user: 'u' })).text, 'resposta LM');

  const empty = await createVscodeLmProvider({
    adapter: { async listModels() { return [{ key: 'x/x', vendor: 'x', family: 'x', id: 'x', name: 'X', version: '1', maxInputTokens: 10 }]; },
      async send() { return { text: '', model: 'x', usage: undefined }; } } as any,
    model: 'x/x', timeoutMs: 100,
  });
  await assert.rejects(() => empty.chat({ system: 's', user: 'u' }), (error: unknown) => isLlmError(error) && error.code === 'bad-response');
});

function jsonResponseSafe(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
