/**
 * Provedor compatível com OpenAI: OpenAI, OpenRouter, Groq, DeepSeek,
 * Ollama, LM Studio e outros com /chat/completions.
 */

import type { ChatRequest, ChatResponse, ChatUsage, LlmProvider, ProviderId, ProviderModel } from '../types';
import { friendlyMessage, LlmError } from './errors';
import { fetchJson, isLocalBaseUrl, trimTrailingSlash } from './http';

export interface OpenAIProviderConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature: number;
  maxOutputTokens: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface LlmProviderWithModels extends LlmProvider {
  listModels(): Promise<ProviderModel[]>;
}

const PROVIDER: ProviderId = 'openai';

function extractContent(data: unknown): { text: string; usage?: ChatUsage } {
  const root = data as { choices?: unknown; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } } | null;
  if (!root || !Array.isArray(root.choices) || root.choices.length === 0) {
    throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
  }
  const first = root.choices[0] as { message?: { content?: unknown }; text?: unknown } | null;
  const content = first?.message?.content ?? first?.text;
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (typeof part === 'string') {
          return part;
        }
        if (part && typeof part === 'object') {
          const record = part as { text?: unknown; content?: unknown };
          if (typeof record.text === 'string') {
            return record.text;
          }
          if (typeof record.content === 'string') {
            return record.content;
          }
        }
        return '';
      })
      .join('');
  }
  if (!text || !text.trim()) {
    throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
  }
  const usage: ChatUsage | undefined = root.usage
    ? {
        inputTokens: typeof root.usage.prompt_tokens === 'number' ? root.usage.prompt_tokens : undefined,
        outputTokens: typeof root.usage.completion_tokens === 'number' ? root.usage.completion_tokens : undefined,
      }
    : undefined;
  return { text, usage };
}

/** Cria o provedor OpenAI-compatível. */
export function createOpenAIProvider(config: OpenAIProviderConfig): LlmProviderWithModels {
  const baseUrl = trimTrailingSlash(config.baseUrl || 'https://api.openai.com/v1');
  const apiKey = (config.apiKey ?? '').trim();
  const provider: LlmProviderWithModels = {
    id: PROVIDER,
    model: config.model.trim(),
    async listModels(): Promise<ProviderModel[]> {
      if (!apiKey && !isLocalBaseUrl(baseUrl)) {
        throw new LlmError('auth', friendlyMessage('auth', PROVIDER), { provider: PROVIDER });
      }
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const data = await fetchJson(`${baseUrl}/models`, { method: 'GET', headers }, {
        provider: PROVIDER,
        fetchImpl: config.fetchImpl,
        timeoutMs: config.timeoutMs,
      });
      const list = (data as { data?: unknown } | null)?.data;
      if (!Array.isArray(list)) {
        throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
      }
      const models: ProviderModel[] = [];
      for (const item of list) {
        const id = typeof item === 'string' ? item : (item as { id?: unknown } | null)?.id;
        if (typeof id === 'string' && id.trim()) {
          const owned = (item as { owned_by?: unknown } | null)?.owned_by;
          models.push({ id: id.trim(), label: id.trim(), details: typeof owned === 'string' && owned ? owned : undefined });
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
      if (!apiKey && !isLocalBaseUrl(baseUrl)) {
        throw new LlmError('auth', friendlyMessage('auth', PROVIDER), { provider: PROVIDER });
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const body = {
        model: provider.model,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
        temperature: request.temperature ?? config.temperature,
        max_tokens: request.maxOutputTokens ?? config.maxOutputTokens,
        stream: false,
      };
      const data = await fetchJson(
        `${baseUrl}/chat/completions`,
        { method: 'POST', headers, body: JSON.stringify(body) },
        { provider: PROVIDER, fetchImpl: config.fetchImpl, signal: request.signal, timeoutMs: config.timeoutMs }
      );
      if (request.signal?.aborted) {
        throw new LlmError('cancelled', friendlyMessage('cancelled', PROVIDER), { provider: PROVIDER });
      }
      const { text, usage } = extractContent(data);
      request.onToken?.(text);
      return { text, provider: PROVIDER, model: provider.model, usage };
    },
  };
  return provider;
}

/** Teste curto de conexão (poucos tokens). */
export async function testOpenAIConnection(config: OpenAIProviderConfig): Promise<{ ok: boolean; message: string; model?: string }> {
  try {
    const provider = createOpenAIProvider(config);
    const response = await provider.chat({
      system: 'Você é um assistente conciso. Responda em uma palavra.',
      user: 'Responda apenas: ok',
      maxOutputTokens: 24,
      temperature: 0,
    });
    return { ok: true, message: 'Conexão com o provedor OpenAI-compatível funcionou.', model: response.model };
  } catch (error) {
    const llm = error instanceof LlmError ? error : new LlmError('unknown', friendlyMessage('unknown', PROVIDER), { provider: PROVIDER });
    return { ok: false, message: llm.userMessage, model: config.model || undefined };
  }
}
