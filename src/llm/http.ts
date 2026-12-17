/**
 * Utilitários HTTP dos provedores: timeout de 180 s por chamada, combinação
 * com o AbortSignal da execução, mapeamento de status HTTP em LlmError e
 * leitura segura de JSON. Nada aqui registra cabeçalhos ou chaves.
 */

import type { ProviderId } from '../types';
import { friendlyMessage, LlmError, toLlmError } from './errors';

export const DEFAULT_TIMEOUT_MS = 180_000;

export interface RequestContext {
  provider: ProviderId;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Verdadeiro para endpoints locais (Ollama, LM Studio etc.) que podem dispensar chave. */
export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

/** Remove barras finais de uma URL base. */
export function trimTrailingSlash(url: string): string {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

/** Valida que a URL base usa http:// ou https://. */
export function isValidHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

interface LinkedAbort {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

/** Combina o signal externo com um timer de timeout, sem depender de AbortSignal.any. */
export function linkAbort(external: AbortSignal | undefined, timeoutMs: number): LinkedAbort {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onExternalAbort = (): void => {
    controller.abort();
  };
  if (external) {
    if (external.aborted) {
      controller.abort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
      }
      if (external) {
        external.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/** Converte um status HTTP em LlmError amigável (sem expor corpo da resposta). */
export function httpError(status: number, provider: ProviderId): LlmError {
  if (status === 401 || status === 403) {
    return new LlmError('auth', friendlyMessage('auth', provider), { provider, status });
  }
  if (status === 429) {
    return new LlmError('rate-limit', friendlyMessage('rate-limit', provider), { provider, status });
  }
  if (status === 404) {
    return new LlmError(
      'config',
      `O provedor não encontrou o modelo ou o endereço (HTTP 404). Confira o nome do modelo e a URL base em Ajustes.`,
      { provider, status }
    );
  }
  if (status >= 500) {
    return new LlmError(
      'bad-response',
      `O servidor do provedor está com problemas (HTTP ${status}). Tente novamente em instantes.`,
      { provider, status }
    );
  }
  if (status === 400 || status === 422) {
    return new LlmError(
      'config',
      `O provedor recusou a requisição (HTTP ${status}). Confira o modelo escolhido e os limites de tokens em Ajustes.`,
      { provider, status }
    );
  }
  return new LlmError('bad-response', friendlyMessage('bad-response', provider), { provider, status });
}

export interface JsonResponse {
  status: number;
  data: unknown;
}

/**
 * Executa `fetchImpl(url, init)` com timeout, cancelamento e leitura de JSON.
 * Lança sempre LlmError com mensagem amigável.
 */
export async function fetchJson(url: string, init: RequestInit, ctx: RequestContext): Promise<unknown> {
  if (!isValidHttpUrl(url)) {
    throw new LlmError('config', friendlyMessage('config', ctx.provider), { provider: ctx.provider });
  }
  if (ctx.signal?.aborted) {
    throw new LlmError('cancelled', friendlyMessage('cancelled', ctx.provider), { provider: ctx.provider });
  }
  const fetchImpl = ctx.fetchImpl ?? fetch;
  const link = linkAbort(ctx.signal, ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: link.signal });
  } catch (error) {
    if (ctx.signal?.aborted) {
      throw new LlmError('cancelled', friendlyMessage('cancelled', ctx.provider), { provider: ctx.provider });
    }
    if (link.didTimeout()) {
      throw new LlmError('timeout', friendlyMessage('timeout', ctx.provider), {
        provider: ctx.provider,
        cause: error,
      });
    }
    if (isAbortLike(error)) {
      throw new LlmError('cancelled', friendlyMessage('cancelled', ctx.provider), { provider: ctx.provider });
    }
    throw new LlmError('network', friendlyMessage('network', ctx.provider), { provider: ctx.provider, cause: error });
  } finally {
    // O timer é limpo depois da leitura do corpo? Não: mantemos até terminar o texto abaixo.
  }

  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error) {
    link.cleanup();
    if (ctx.signal?.aborted) {
      throw new LlmError('cancelled', friendlyMessage('cancelled', ctx.provider), { provider: ctx.provider });
    }
    if (link.didTimeout()) {
      throw new LlmError('timeout', friendlyMessage('timeout', ctx.provider), { provider: ctx.provider, cause: error });
    }
    throw new LlmError('network', friendlyMessage('network', ctx.provider), { provider: ctx.provider, cause: error });
  }
  link.cleanup();

  if (!response.ok) {
    throw httpError(response.status, ctx.provider);
  }
  if (!bodyText.trim()) {
    throw new LlmError('bad-response', friendlyMessage('bad-response', ctx.provider), {
      provider: ctx.provider,
      status: response.status,
    });
  }
  try {
    return JSON.parse(bodyText) as unknown;
  } catch (error) {
    throw new LlmError('bad-response', friendlyMessage('bad-response', ctx.provider), {
      provider: ctx.provider,
      status: response.status,
      cause: error,
    });
  }
}

function isAbortLike(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const record = error as { name?: unknown; code?: unknown };
  return record.name === 'AbortError' || record.code === 'ABORT_ERR';
}

/** Normaliza erros inesperados de provedores em LlmError. */
export function normalizeProviderError(error: unknown, provider: ProviderId): LlmError {
  return error instanceof LlmError ? error : toLlmError(error, provider);
}
