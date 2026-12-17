/**
 * Fábrica de provedores de IA e utilitários de modelos/teste de conexão.
 * Módulo puro: `vscode` entra apenas pelo adapter `VscodeLmAdapter`.
 */

import type { LlmProvider, ProviderId, ProviderModel, PublicSettings } from '../types';
import { friendlyMessage, LlmError, providerLabel, toLlmError } from './errors';
import { isValidHttpUrl, isLocalBaseUrl } from './http';
import { createOpenAIProvider, type LlmProviderWithModels } from './openai';
import { createAnthropicProvider } from './anthropic';
import { createGeminiProvider } from './gemini';
import { createVscodeLmProvider, listVscodeModels, type VscodeLmAdapter } from './vscode-lm';

export const DEFAULT_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
} as const;

export type ProviderSecrets = Partial<Record<ProviderId, string | undefined>>;

export interface ProviderDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  vscodeLm?: VscodeLmAdapter;
}

export interface CreateProviderParams {
  settings: PublicSettings;
  /** Sobrescreve `settings.provider` (usado por testes de conexão por provedor). */
  provider?: ProviderId;
  /** Chave avulsa; tem prioridade sobre `secrets`. */
  secret?: string;
  secrets?: ProviderSecrets;
  deps?: ProviderDeps;
}

export interface ProviderModelsParams {
  provider: ProviderId;
  settings: PublicSettings;
  secret?: string;
  secrets?: ProviderSecrets;
  deps?: ProviderDeps;
}

export interface TestConnectionResult {
  ok: boolean;
  message: string;
  model?: string;
}

function resolveSecret(provider: ProviderId, params: { secret?: string; secrets?: ProviderSecrets }): string {
  const direct = params.secret !== undefined ? params.secret : params.secrets?.[provider];
  return String(direct ?? '').trim();
}

function invalidUrlError(provider: ProviderId): LlmError {
  return new LlmError(
    'config',
    `A URL base de ${providerLabel(provider)} é inválida. Use um endereço começando com http:// ou https:// em Ajustes.`,
    { provider }
  );
}

/**
 * Cria o provedor configurado. Valida modelo, URL e presença de chave (exceto
 * endpoints locais no provedor OpenAI-compatível) e lança `LlmError` amigável.
 */
export async function createProvider(params: CreateProviderParams): Promise<LlmProvider> {
  const settings = params.settings;
  const providerId: ProviderId = params.provider ?? settings.provider;
  const deps = params.deps ?? {};
  const apiKey = resolveSecret(providerId, params);

  if (providerId === 'vscode-lm') {
    const adapter = deps.vscodeLm;
    if (!adapter) {
      throw new LlmError(
        'config',
        'A API de modelos do VS Code não está disponível nesta janela. Abra Ajustes e escolha outro provedor (OpenAI-compatível, Anthropic ou Gemini).',
        { provider: providerId }
      );
    }
    return createVscodeLmProvider({ adapter, model: settings.vscodeModel, timeoutMs: deps.timeoutMs });
  }

  if (providerId === 'openai') {
    const baseUrl = (settings.openai.baseUrl || DEFAULT_BASE_URLS.openai).trim();
    const model = (settings.openai.model || '').trim();
    if (!isValidHttpUrl(baseUrl)) {
      throw invalidUrlError(providerId);
    }
    if (!model) {
      throw new LlmError(
        'no-model',
        'Nenhum modelo OpenAI-compatível foi definido. Abra Ajustes, informe o nome do modelo (ex.: gpt-4o-mini) e salve.',
        { provider: providerId }
      );
    }
    if (!apiKey && !isLocalBaseUrl(baseUrl)) {
      throw new LlmError(
        'auth',
        'Falta a chave de API do provedor OpenAI-compatível. Abra Ajustes e salve a chave (para Ollama/LM Studio locais a chave pode ficar vazia).',
        { provider: providerId }
      );
    }
    return createOpenAIProvider({
      baseUrl,
      model,
      apiKey,
      temperature: settings.temperature,
      maxOutputTokens: settings.maxOutputTokens,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.timeoutMs,
    });
  }

  if (providerId === 'anthropic') {
    const baseUrl = (settings.anthropic.baseUrl || DEFAULT_BASE_URLS.anthropic).trim();
    const model = (settings.anthropic.model || '').trim();
    if (!isValidHttpUrl(baseUrl)) {
      throw invalidUrlError(providerId);
    }
    if (!model) {
      throw new LlmError(
        'no-model',
        'Nenhum modelo Claude foi definido. Abra Ajustes, escolha um modelo Anthropic e salve.',
        { provider: providerId }
      );
    }
    if (!apiKey) {
      throw new LlmError(
        'auth',
        'Falta a chave de API da Anthropic. Abra Ajustes e salve a chave para usar os modelos Claude.',
        { provider: providerId }
      );
    }
    return createAnthropicProvider({
      baseUrl,
      model,
      apiKey,
      temperature: settings.temperature,
      maxOutputTokens: settings.maxOutputTokens,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.timeoutMs,
    });
  }

  if (providerId === 'gemini') {
    const baseUrl = (settings.gemini.baseUrl || DEFAULT_BASE_URLS.gemini).trim();
    const model = (settings.gemini.model || '').trim();
    if (!isValidHttpUrl(baseUrl)) {
      throw invalidUrlError(providerId);
    }
    if (!model) {
      throw new LlmError(
        'no-model',
        'Nenhum modelo Gemini foi definido. Abra Ajustes, escolha um modelo do Google Gemini e salve.',
        { provider: providerId }
      );
    }
    if (!apiKey) {
      throw new LlmError(
        'auth',
        'Falta a chave de API do Google Gemini. Abra Ajustes e salve a chave para usar os modelos Gemini.',
        { provider: providerId }
      );
    }
    return createGeminiProvider({
      baseUrl,
      model,
      apiKey,
      temperature: settings.temperature,
      maxOutputTokens: settings.maxOutputTokens,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.timeoutMs,
    });
  }

  throw new LlmError('config', 'Provedor de IA desconhecido. Abra Ajustes e escolha um provedor válido.', {
    provider: providerId,
  });
}

/**
 * Lista os modelos disponíveis para um provedor (para a UI de Ajustes).
 * Lança `LlmError` amigável quando falta chave/modelo ou a chamada falha.
 */
export async function listModels(params: ProviderModelsParams): Promise<ProviderModel[]> {
  const providerId = params.provider;
  if (providerId === 'vscode-lm') {
    const adapter = params.deps?.vscodeLm;
    if (!adapter) {
      return [];
    }
    return listVscodeModels(adapter);
  }
  const provider = (await createProvider({
    settings: params.settings,
    provider: providerId,
    secret: params.secret,
    secrets: params.secrets,
    deps: params.deps,
  })) as LlmProviderWithModels;
  if (typeof provider.listModels !== 'function') {
    return [];
  }
  return provider.listModels();
}

/**
 * Testa a conexão com o provedor enviando uma mensagem curta. Nunca lança:
 * devolve `{ ok, message, model? }` com mensagem amigável em pt-BR.
 */
export async function testConnection(params: ProviderModelsParams): Promise<TestConnectionResult> {
  const providerId = params.provider;
  let fallbackModel: string | undefined;
  if (providerId === 'vscode-lm') {
    fallbackModel = params.settings.vscodeModel || undefined;
  } else if (providerId === 'openai') {
    fallbackModel = params.settings.openai.model || undefined;
  } else if (providerId === 'anthropic') {
    fallbackModel = params.settings.anthropic.model || undefined;
  } else if (providerId === 'gemini') {
    fallbackModel = params.settings.gemini.model || undefined;
  }
  try {
    const provider = await createProvider({
      settings: params.settings,
      provider: providerId,
      secret: params.secret,
      secrets: params.secrets,
      deps: params.deps,
    });
    const response = await provider.chat({
      system: 'Você é um assistente conciso. Responda em uma palavra.',
      user: 'Responda apenas: ok',
      maxOutputTokens: 24,
      temperature: 0,
    });
    return {
      ok: true,
      message: `Conexão com ${providerLabel(providerId)} funcionou.`,
      model: response.model || provider.model || fallbackModel,
    };
  } catch (error) {
    const llm = toLlmError(error, providerId);
    return {
      ok: false,
      message: llm.userMessage,
      model: fallbackModel,
    };
  }
}

/** Mensagem padrão para erro de provedor ausente (reexport amigável). */
export function missingProviderMessage(provider: ProviderId): string {
  return friendlyMessage('no-model', provider);
}

export * from './errors';
export * from './http';
export { createOpenAIProvider, testOpenAIConnection } from './openai';
export { createAnthropicProvider, testAnthropicConnection } from './anthropic';
export { createGeminiProvider, testGeminiConnection } from './gemini';
export {
  createVscodeLmProvider,
  listVscodeModels,
  resolveVscodeLmModel,
  toProviderModel,
  type VscodeLmAdapter,
  type VscodeLmModelInfo,
  type VscodeLmSendParams,
} from './vscode-lm';
