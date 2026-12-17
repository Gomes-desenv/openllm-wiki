/**
 * Provedor Anthropic (Claude): POST {base}/v1/messages com x-api-key e
 * anthropic-version. Aceita URL base com ou sem /v1 no final.
 */

import type { ChatRequest, ChatResponse, ChatUsage, ProviderId, ProviderModel } from '../types';
import { friendlyMessage, LlmError } from './errors';
import { fetchJson, trimTrailingSlash } from './http';
import type { LlmProviderWithModels } from './openai';

export interface AnthropicProviderConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature: number;
  maxOutputTokens: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const PROVIDER: ProviderId = 'anthropic';
const API_VERSION = '2023-06-01';
const DEFAULT_BASE = 'https://api.anthropic.com';

/** Separa a raiz da base de uma eventual versão /v1 final. */
export function anthropicRoot(baseUrl: string): string {
  const base = trimTrailingSlash(baseUrl || DEFAULT_BASE);
  return base.replace(/\/v1$/i, '');
}

function extractAnthropicText(data: unknown): { text: string; usage?: ChatUsage } {
  const root = data as { content?: unknown; usage?: { input_tokens?: unknown; output_tokens?: unknown } } | null;
  if (!root || !Array.isArray(root.content)) {
    throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
  }
  const text = root.content
    .filter((block): block is { type?: unknown; text?: unknown } => !!block && typeof block === 'object')
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('');
  if (!text.trim()) {
    throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
  }
  const usage: ChatUsage | undefined = root.usage
    ? {
        inputTokens: typeof root.usage.input_tokens === 'number' ? root.usage.input_tokens : undefined,
        outputTokens: typeof root.usage.output_tokens === 'number' ? root.usage.output_tokens : undefined,
      }
    : undefined;
  return { text, usage };
}

/** Cria o provedor Anthropic. */
export function createAnthropicProvider(config: AnthropicProviderConfig): LlmProviderWithModels {
  const root = anthropicRoot(config.baseUrl);
  const apiKey = (config.apiKey ?? '').trim();
  const provider: LlmProviderWithModels = {
    id: PROVIDER,
    model: config.model.trim(),
    async listModels(): Promise<ProviderModel[]> {
      if (!apiKey) {
        throw new LlmError('auth', friendlyMessage('auth', PROVIDER), { provider: PROVIDER });
      }
      const data = await fetchJson(
        `${root}/v1/models`,
        {
          method: 'GET',
          headers: { 'x-api-key': apiKey, 'anthropic-version': API_VERSION, Accept: 'application/json' },
        },
        { provider: PROVIDER, fetchImpl: config.fetchImpl, timeoutMs: config.timeoutMs }
      );
      const list = (data as { data?: unknown } | null)?.data;
      if (!Array.isArray(list)) {
        throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
      }
      const models: ProviderModel[] = [];
      for (const item of list) {
        const record = item as { id?: unknown; display_name?: unknown; type?: unknown } | null;
        if (record && typeof record.id === 'string' && record.id.trim()) {
          models.push({
            id: record.id.trim(),
            label: typeof record.display_name === 'string' && record.display_name.trim() ? record.display_name.trim() : record.id.trim(),
          });
        }
        if (models.length >= 300) {
          break;
        }
      }
      return models.sort((a, b) => a.id.localeCompare(b.id));
    },
    async chat(request: ChatRequest): Promise<ChatResponse> {
      if (!provider.model) {
        throw new LlmError('no-model', friendlyMessage('no-model', PROVIDER), { provider: PROVIDER });
      }
      if (!apiKey) {
        throw new LlmError('auth', friendlyMessage('auth', PROVIDER), { provider: PROVIDER });
      }
      const body = {
        model: provider.model,
        max_tokens: request.maxOutputTokens ?? config.maxOutputTokens,
        temperature: request.temperature ?? config.temperature,
        system: request.system,
        messages: [{ role: 'user', content: request.user }],
      };
      const data = await fetchJson(
        `${root}/v1/messages`,
        {
          method: 'POST',
          headers: {
            'x-api-key': apiKey,
            'anthropic-version': API_VERSION,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        },
        { provider: PROVIDER, fetchImpl: config.fetchImpl, signal: request.signal, timeoutMs: config.timeoutMs }
      );
      if (request.signal?.aborted) {
        throw new LlmError('cancelled', friendlyMessage('cancelled', PROVIDER), { provider: PROVIDER });
      }
      const { text, usage } = extractAnthropicText(data);
      request.onToken?.(text);
      return { text, provider: PROVIDER, model: provider.model, usage };
    },
  };
  return provider;
}

/** Teste curto de conexão. */
export async function testAnthropicConnection(config: AnthropicProviderConfig): Promise<{ ok: boolean; message: string; model?: string }> {
  try {
    const provider = createAnthropicProvider(config);
    const response = await provider.chat({
      system: 'Você é um assistente conciso. Responda em uma palavra.',
      user: 'Responda apenas: ok',
      maxOutputTokens: 24,
      temperature: 0,
    });
    return { ok: true, message: 'Conexão com a Anthropic funcionou.', model: response.model };
  } catch (error) {
    const llm = error instanceof LlmError ? error : new LlmError('unknown', friendlyMessage('unknown', PROVIDER), { provider: PROVIDER });
    return { ok: false, message: llm.userMessage, model: config.model || undefined };
  }
}
