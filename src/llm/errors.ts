/**
 * Erros amigáveis dos provedores de IA. Nenhuma mensagem inclui chave de API,
 * cabeçalhos, corpo bruto da resposta ou pilha de execução.
 */

import type { LlmErrorCode, ProviderId } from '../types';

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  'vscode-lm': 'VS Code Language Model',
  openai: 'OpenAI-compatível',
  anthropic: 'Anthropic (Claude)',
  gemini: 'Google Gemini',
};

export function providerLabel(provider: ProviderId | string | undefined): string {
  if (provider && provider in PROVIDER_LABELS) {
    return PROVIDER_LABELS[provider as ProviderId];
  }
  return 'provedor de IA';
}

/** Mensagem padrão em pt-BR para cada código de erro. */
export function friendlyMessage(code: LlmErrorCode, provider?: ProviderId | string): string {
  const label = providerLabel(provider);
  switch (code) {
    case 'no-model':
      return `Nenhum modelo de IA definido para ${label}. Abra "Configurar Modelo de IA" (aba Ajustes), escolha um provedor e um modelo.`;
    case 'auth':
      return `A autenticação com ${label} falhou. Confira a chave de API e o modelo em Ajustes.`;
    case 'network':
      return `Não foi possível falar com ${label}. Verifique a conexão e, se usar um servidor local (como Ollama), confirme que ele está ligado.`;
    case 'timeout':
      return `${label} demorou demais para responder (limite de 180 segundos). Tente novamente ou escolha um modelo mais rápido.`;
    case 'rate-limit':
      return `${label} limitou a taxa de requisições ou a cota acabou. Aguarde um pouco e tente novamente.`;
    case 'bad-response':
      return `${label} respondeu em um formato inesperado. Tente novamente; se continuar, troque de modelo ou de provedor em Ajustes.`;
    case 'config':
      return `A configuração de ${label} está incompleta ou inválida. Abra Ajustes e confira a URL base, o modelo e a chave.`;
    case 'cancelled':
      return 'Operação cancelada.';
    case 'unknown':
    default:
      return `Algo deu errado ao falar com ${label}. Tente novamente; se persistir, confira o provedor em Ajustes.`;
  }
}

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  /** Mensagem segura para exibir ao usuário (pt-BR, sem dados sensíveis). */
  readonly userMessage: string;
  readonly provider?: ProviderId;
  readonly status?: number;

  constructor(
    code: LlmErrorCode,
    userMessage: string,
    options: { provider?: ProviderId; status?: number; cause?: unknown } = {}
  ) {
    super(userMessage);
    this.name = 'LlmError';
    this.code = code;
    this.userMessage = userMessage || friendlyMessage(code, options.provider);
    this.provider = options.provider;
    this.status = options.status;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isLlmError(value: unknown): value is LlmError {
  return value instanceof LlmError;
}

/** Normaliza qualquer erro em LlmError com mensagem amigável. */
export function toLlmError(error: unknown, provider?: ProviderId): LlmError {
  if (error instanceof LlmError) {
    return error;
  }
  if (isAbortError(error)) {
    return new LlmError('cancelled', friendlyMessage('cancelled', provider), { provider });
  }
  return new LlmError('unknown', friendlyMessage('unknown', provider), { provider, cause: error });
}

/** Detecta erros de cancelamento (AbortController, DOMException ou nome AbortError). */
export function isAbortError(error: unknown): boolean {
  if (!error) {
    return false;
  }
  if (typeof error === 'object') {
    const record = error as { name?: unknown; code?: unknown };
    if (record.name === 'AbortError' || record.code === 'ABORT_ERR' || record.name === 'TimeoutError') {
      return true;
    }
  }
  return false;
}
