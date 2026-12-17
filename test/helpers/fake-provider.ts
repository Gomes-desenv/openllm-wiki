// Provedor de IA falso e reutilizável: grava chamadas, simula streaming, atraso, cancelamento e erros.
// Não importa nada de src/ em runtime; usa apenas tipos, para funcionar antes de os módulos existirem.
import type { ChatRequest, ChatResponse, LlmErrorCode, LlmProvider, ProviderId } from '../../src/types';
import { llmFixture } from './paths';

export class FakeLlmError extends Error {
  code: LlmErrorCode | string;

  constructor(code: LlmErrorCode | string, message?: string) {
    super(message ?? `Erro simulado do provedor: ${code}`);
    this.name = 'FakeLlmError';
    this.code = code;
  }
}

export type FakeStep =
  | string
  | { text: string; tokens?: string[]; delayMs?: number }
  | { error: LlmErrorCode | string; message?: string; delayMs?: number }
  | { hang: true }
  | { throw: Error }
  | { raw: (request: ChatRequest, call: ProviderCall) => Promise<ChatResponse> };

export interface ProviderCall {
  index: number;
  system: string;
  user: string;
  maxOutputTokens?: number;
  temperature?: number;
  aborted: boolean;
  startedAt: number;
}

export interface FakeProviderOptions {
  id?: ProviderId;
  model?: string;
  script?: FakeStep[];
  /** Atraso padrão entre tokens (ms) quando o passo não define o próprio. */
  delayMs?: number;
  /** Emite o texto em pedaços via onToken. */
  stream?: boolean;
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

export class FakeLlmProvider implements LlmProvider {
  readonly id: ProviderId;
  model: string;
  readonly calls: ProviderCall[] = [];

  private script: FakeStep[];
  private cursor = 0;
  private readonly delayMs: number;
  private readonly stream: boolean;

  constructor(options: FakeProviderOptions = {}) {
    this.id = options.id ?? 'openai';
    this.model = options.model ?? 'openllm-fake-model';
    this.script = [...(options.script ?? [])];
    this.delayMs = options.delayMs ?? 0;
    this.stream = options.stream ?? false;
  }

  /** Cria um provedor cujas respostas são arquivos de test/fixtures/llm. */
  static fromFixtures(names: string[], options: FakeProviderOptions = {}): FakeLlmProvider {
    return new FakeLlmProvider({ ...options, script: [...(options.script ?? []), ...names.map((name) => llmFixture(name))] });
  }

  get callCount(): number {
    return this.calls.length;
  }

  get remaining(): number {
    return this.script.length - this.cursor;
  }

  push(...steps: FakeStep[]): void {
    this.script.push(...steps);
  }

  get pendingCalls(): ProviderCall[] {
    return this.calls.slice(this.cursor);
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const call: ProviderCall = {
      index: this.calls.length,
      system: request.system,
      user: request.user,
      maxOutputTokens: request.maxOutputTokens,
      temperature: request.temperature,
      aborted: false,
      startedAt: Date.now()
    };
    this.calls.push(call);

    const signal = request.signal;
    // Sinal já abortado não consome o roteiro nem chama o provedor.
    if (signal?.aborted) {
      call.aborted = true;
      throw new FakeLlmError('cancelled', 'Requisição cancelada.');
    }

    const step = this.script[this.cursor];
    this.cursor += 1;
    if (step === undefined) {
      throw new FakeLlmError('unexpected-call', `Chamada #${call.index + 1} ao provedor sem resposta roteirizada.`);
    }

    const cancelled = (): never => {
      call.aborted = true;
      throw new FakeLlmError('cancelled', 'Requisição cancelada.');
    };
    const wait = (ms: number): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          call.aborted = true;
          reject(new FakeLlmError('cancelled', 'Requisição cancelada.'));
          return;
        }
        if (ms <= 0) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = (): void => {
          clearTimeout(timer);
          call.aborted = true;
          reject(new FakeLlmError('cancelled', 'Requisição cancelada.'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });

    if (signal?.aborted) cancelled();

    if (typeof step === 'string') {
      return this.respond(request, call, step, undefined, undefined, wait);
    }
    if ('raw' in step) {
      const response = await step.raw(request, call);
      if (signal?.aborted) cancelled();
      return response;
    }
    if ('throw' in step) {
      throw step.throw;
    }
    if ('hang' in step) {
      return new Promise<never>((_, reject) => {
        if (signal?.aborted) {
          call.aborted = true;
          reject(new FakeLlmError('cancelled', 'Requisição cancelada.'));
          return;
        }
        signal?.addEventListener(
          'abort',
          () => {
            call.aborted = true;
            reject(new FakeLlmError('cancelled', 'Requisição cancelada.'));
          },
          { once: true }
        );
      });
    }
    if ('error' in step) {
      if (step.delayMs) await wait(step.delayMs);
      throw new FakeLlmError(step.error, step.message);
    }
    return this.respond(request, call, step.text, step.tokens, step.delayMs ?? this.delayMs, wait);
  }

  private async respond(
    request: ChatRequest,
    call: ProviderCall,
    text: string,
    tokens: string[] | undefined,
    delayMs: number | undefined,
    wait: (ms: number) => Promise<void>
  ): Promise<ChatResponse> {
    const chunks = tokens ?? (this.stream ? text.match(/[\s\S]{1,24}/g) ?? [] : []);
    const gap = delayMs ?? this.delayMs;
    if (request.onToken) {
      for (const chunk of chunks) {
        if (gap > 0) await wait(gap);
        if (request.signal?.aborted) {
          call.aborted = true;
          throw new FakeLlmError('cancelled', 'Requisição cancelada.');
        }
        request.onToken(chunk);
      }
    } else if (gap > 0) {
      await wait(gap);
    }
    if (request.signal?.aborted) {
      call.aborted = true;
      throw new FakeLlmError('cancelled', 'Requisição cancelada.');
    }
    return {
      text,
      provider: this.id,
      model: this.model,
      usage: { inputTokens: Math.ceil((request.system.length + request.user.length) / 4), outputTokens: Math.ceil(text.length / 4) }
    };
  }
}

/** Verifica se um erro capturado é um erro de cancelamento do provedor falso. */
export function isFakeCancellation(error: unknown): boolean {
  return error instanceof FakeLlmError && error.code === 'cancelled';
}

export { isAbortError };
