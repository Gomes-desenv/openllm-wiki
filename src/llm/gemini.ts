/**
 * Provedor Google Gemini: POST {base}/models/{model}:generateContent com a
 * chave no cabeçalho x-goog-api-key (nunca na URL).
 */

import type { ChatRequest, ChatResponse, ChatUsage, ProviderId, ProviderModel } from '../types';
import { friendlyMessage, LlmError } from './errors';
import { fetchJson, trimTrailingSlash } from './http';
import type { LlmProviderWithModels } from './openai';

export interface GeminiProviderConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature: number;
  maxOutputTokens: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const PROVIDER: ProviderId = 'gemini';
const DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';

function extractGeminiText(data: unknown): { text: string; usage?: ChatUsage } {
  const root = data as {
    candidates?: unknown;
    usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown };
    promptFeedback?: { blockReason?: unknown };
  } | null;
  if (!root || !Array.isArray(root.candidates) || root.candidates.length === 0) {
    throw new LlmError(
      'bad-response',
      'O Gemini não devolveu uma resposta (pode ter sido bloqueada por segurança ou filtro de conteúdo). Tente reformular ou trocar de modelo.',
      { provider: PROVIDER }
    );
  }
  const first = root.candidates[0] as { content?: { parts?: unknown } } | null;
  const parts = first?.content?.parts;
  let text = '';
  if (Array.isArray(parts)) {
    for (const part of parts) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        text += (part as { text: string }).text;
      }
    }
  }
  if (!text.trim()) {
    throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
  }
  const usage: ChatUsage | undefined = root.usageMetadata
    ? {
        inputTokens: typeof root.usageMetadata.promptTokenCount === 'number' ? root.usageMetadata.promptTokenCount : undefined,
        outputTokens: typeof root.usageMetadata.candidatesTokenCount === 'number' ? root.usageMetadata.candidatesTokenCount : undefined,
      }
    : undefined;
  return { text, usage };
}

/** Cria o provedor Gemini. */
export function createGeminiProvider(config: GeminiProviderConfig): LlmProviderWithModels {
  const baseUrl = trimTrailingSlash(config.baseUrl || DEFAULT_BASE);
  const apiKey = (config.apiKey ?? '').trim();
  const provider: LlmProviderWithModels = {
    id: PROVIDER,
    model: config.model.trim(),
    async listModels(): Promise<ProviderModel[]> {
      if (!apiKey) {
        throw new LlmError('auth', friendlyMessage('auth', PROVIDER), { provider: PROVIDER });
      }
      const data = await fetchJson(
        `${baseUrl}/models`,
        { method: 'GET', headers: { 'x-goog-api-key': apiKey, Accept: 'application/json' } },
        { provider: PROVIDER, fetchImpl: config.fetchImpl, timeoutMs: config.timeoutMs }
      );
      const list = (data as { models?: unknown } | null)?.models;
      if (!Array.isArray(list)) {
        throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
      }
      const models: ProviderModel[] = [];
      for (const item of list) {
        const record = item as { name?: unknown; displayName?: unknown; supportedGenerationMethods?: unknown } | null;
        if (!record || typeof record.name !== 'string') {
          continue;
        }
        const methods = Array.isArray(record.supportedGenerationMethods) ? record.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) {
          continue;
        }
        const id = record.name.replace(/^models\//, '');
        if (!id) {
          continue;
        }
        models.push({
          id,
          label: typeof record.displayName === 'string' && record.displayName.trim() ? record.displayName.trim() : id,
        });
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
        system_instruction: { parts: [{ text: request.system }] },
        contents: [{ role: 'user', parts: [{ text: request.user }] }],
        generationConfig: {
          temperature: request.temperature ?? config.temperature,
          maxOutputTokens: request.maxOutputTokens ?? config.maxOutputTokens,
        },
      };
      const url = `${baseUrl}/models/${encodeURIComponent(provider.model)}:generateContent`;
      const data = await fetchJson(
        url,
        {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { provider: PROVIDER, fetchImpl: config.fetchImpl, signal: request.signal, timeoutMs: config.timeoutMs }
      );
      if (request.signal?.aborted) {
        throw new LlmError('cancelled', friendlyMessage('cancelled', PROVIDER), { provider: PROVIDER });
      }
      const { text, usage } = extractGeminiText(data);
      request.onToken?.(text);
      return { text, provider: PROVIDER, model: provider.model, usage };
    },
  };
  return provider;
}

/** Teste curto de conexão. */
export async function testGeminiConnection(config: GeminiProviderConfig): Promise<{ ok: boolean; message: string; model?: string }> {
  try {
    const provider = createGeminiProvider(config);
    const response = await provider.chat({
      system: 'Você é um assistente conciso. Responda em uma palavra.',
      user: 'Responda apenas: ok',
      maxOutputTokens: 24,
      temperature: 0,
    });
    return { ok: true, message: 'Conexão com o Google Gemini funcionou.', model: response.model };
  } catch (error) {
    const llm = error instanceof LlmError ? error : new LlmError('unknown', friendlyMessage('unknown', PROVIDER), { provider: PROVIDER });
    return { ok: false, message: llm.userMessage, model: config.model || undefined };
  }
}
