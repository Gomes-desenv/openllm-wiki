/**
 * Provedor VS Code Language Model API (`vscode.lm`). Este módulo é puro: o
 * acesso real à API do VS Code entra por um adapter injetado (`VscodeLmAdapter`),
 * permitindo testes sem `vscode` e mantendo o pipeline desacoplado do host.
 */

import type { ChatRequest, ChatResponse, LlmProvider, ProviderId, ProviderModel } from '../types';
import { friendlyMessage, LlmError } from './errors';
import type { LlmProviderWithModels } from './openai';

const PROVIDER: ProviderId = 'vscode-lm';

export interface VscodeLmModelInfo {
  /** Identificador `vendor/id`. */
  key: string;
  id: string;
  vendor: string;
  name: string;
  family?: string;
  maxInputTokens?: number;
}

export interface VscodeLmSendParams {
  modelKey: string;
  system: string;
  user: string;
  signal?: AbortSignal;
  onToken?: (chunk: string) => void;
}

export interface VscodeLmAdapter {
  /** Lista os modelos de chat disponíveis no VS Code. */
  listModels(): Promise<VscodeLmModelInfo[]>;
  /** Envia system + user ao modelo e devolve o texto completo. */
  send(params: VscodeLmSendParams): Promise<{ text: string; model: string }>;
}

export interface VscodeLmProviderConfig {
  adapter: VscodeLmAdapter;
  /** Modelo preferido (`vendor/id` ou `id`); vazio usa o primeiro disponível. */
  model?: string;
  timeoutMs?: number;
}

export function modelInfoToKey(vendor: string, id: string): string {
  if (id.includes('/')) {
    return id;
  }
  return vendor ? `${vendor}/${id}` : id;
}

/** Converte um modelo do VS Code em item da lista de modelos da UI. */
export function toProviderModel(info: VscodeLmModelInfo): ProviderModel {
  const detailsParts: string[] = [];
  if (info.family) {
    detailsParts.push(info.family);
  }
  if (typeof info.maxInputTokens === 'number' && info.maxInputTokens > 0) {
    detailsParts.push(`${info.maxInputTokens} tokens de entrada`);
  }
  return {
    id: info.key,
    label: info.name || info.key,
    details: detailsParts.length > 0 ? detailsParts.join(' · ') : undefined,
  };
}

/** Lista os modelos de chat do VS Code já convertidos para a UI. */
export async function listVscodeModels(adapter: VscodeLmAdapter): Promise<ProviderModel[]> {
  const models = await adapter.listModels();
  return models.map(toProviderModel).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/**
 * Escolhe o modelo: `requested` pode ser `vendor/id`, somente `id` ou o nome;
 * vazio usa o primeiro modelo devolvido pelo VS Code.
 */
export async function resolveVscodeLmModel(adapter: VscodeLmAdapter, requested?: string): Promise<VscodeLmModelInfo> {
  let models: VscodeLmModelInfo[];
  try {
    models = await adapter.listModels();
  } catch (error) {
    if (error instanceof LlmError) {
      throw error;
    }
    throw new LlmError('unknown', friendlyMessage('unknown', PROVIDER), { provider: PROVIDER, cause: error });
  }
  if (!models || models.length === 0) {
    throw new LlmError(
      'no-model',
      'Nenhum modelo do VS Code (Language Model API) está disponível nesta janela. Instale/entre com uma extensão que ofereça modelos (como o Copilot) ou escolha outro provedor em Ajustes (por exemplo, OpenAI-compatível, Anthropic ou Gemini).',
      { provider: PROVIDER }
    );
  }
  const wanted = (requested ?? '').trim();
  if (!wanted) {
    return models[0];
  }
  const lower = wanted.toLowerCase();
  const exact = models.find((model) => model.key.toLowerCase() === lower);
  if (exact) {
    return exact;
  }
  const byId = models.find((model) => model.id.toLowerCase() === lower || model.id.toLowerCase().endsWith(`/${lower}`));
  if (byId) {
    return byId;
  }
  const byName = models.find((model) => (model.name || '').toLowerCase() === lower || model.family?.toLowerCase() === lower);
  if (byName) {
    return byName;
  }
  throw new LlmError(
    'config',
    `O modelo "${wanted}" não está disponível no VS Code. Abra Ajustes, atualize a lista de modelos e escolha outro (ou deixe em branco para usar o primeiro disponível).`,
    { provider: PROVIDER }
  );
}

/** Cria o provedor `vscode-lm` escolhendo o modelo configurado no momento da criação. */
export async function createVscodeLmProvider(config: VscodeLmProviderConfig): Promise<LlmProviderWithModels> {
  const selected = await resolveVscodeLmModel(config.adapter, config.model);
  const provider: LlmProviderWithModels = {
    id: PROVIDER,
    model: selected.key,
    async listModels(): Promise<ProviderModel[]> {
      return listVscodeModels(config.adapter);
    },
    async chat(request: ChatRequest): Promise<ChatResponse> {
      if (request.signal?.aborted) {
        throw new LlmError('cancelled', friendlyMessage('cancelled', PROVIDER), { provider: PROVIDER });
      }
      const timeoutMs = config.timeoutMs ?? 180_000;
      let timedOut = false;
      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      if (request.signal) {
        request.signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      try {
        const response = await config.adapter.send({
          modelKey: selected.key,
          system: request.system,
          user: request.user,
          signal: controller.signal,
          onToken: request.onToken,
        });
        if (request.signal?.aborted) {
          throw new LlmError('cancelled', friendlyMessage('cancelled', PROVIDER), { provider: PROVIDER });
        }
        const text = (response.text ?? '').trim();
        if (!text) {
          throw new LlmError('bad-response', friendlyMessage('bad-response', PROVIDER), { provider: PROVIDER });
        }
        return { text: response.text, provider: PROVIDER, model: response.model || selected.key };
      } catch (error) {
        if (error instanceof LlmError) {
          throw error;
        }
        if (request.signal?.aborted) {
          throw new LlmError('cancelled', friendlyMessage('cancelled', PROVIDER), { provider: PROVIDER });
        }
        if (timedOut) {
          throw new LlmError('timeout', friendlyMessage('timeout', PROVIDER), { provider: PROVIDER, cause: error });
        }
        const anyError = error as { name?: string; message?: string; code?: string | number } | null;
        if (anyError?.name === 'AbortError' || anyError?.code === 'AbortError' || anyError?.name === 'Canceled') {
          throw new LlmError('cancelled', friendlyMessage('cancelled', PROVIDER), { provider: PROVIDER, cause: error });
        }
        const message = String(anyError?.message ?? '').toLowerCase();
        if (message.includes('quota') || message.includes('rate') || message.includes('too many')) {
          throw new LlmError('rate-limit', friendlyMessage('rate-limit', PROVIDER), { provider: PROVIDER, cause: error });
        }
        if (message.includes('not found') || message.includes('no access') || message.includes('permission') || message.includes('unauthorized') || message.includes('consent') || message.includes('sign in')) {
          throw new LlmError(
            'auth',
            'O VS Code não autorizou o uso deste modelo (consentimento ou permissão). Entre na conta do provedor no VS Code ou escolha outro modelo/provedor em Ajustes.',
            { provider: PROVIDER, cause: error }
          );
        }
        throw new LlmError('unknown', friendlyMessage('unknown', PROVIDER), { provider: PROVIDER, cause: error });
      } finally {
        clearTimeout(timer);
        if (request.signal) {
          request.signal.removeEventListener('abort', onAbort);
        }
      }
    },
  };
  return provider;
}

/** Interface mínima do provedor (reexportada para conveniência de testes). */
export type VscodeLmProvider = LlmProvider;
