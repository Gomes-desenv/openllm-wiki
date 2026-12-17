// fetch falso para testar os provedores HTTP sem rede: grava requisições e simula status, erros e cancelamento.
import { llmFixture } from './paths';

export interface RecordedRequest {
  index: number;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  rawBody: string | null;
  signalAbortedAtStart: boolean;
}

export type Responder = (request: RecordedRequest, signal?: AbortSignal | null) => Response | Promise<Response>;

export interface FakeFetch {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  countFor(method: string, pathIncludes: string): number;
}

function normalizeHeaders(init: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init) return out;
  if (init instanceof Headers) {
    init.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  if (Array.isArray(init)) {
    for (const [key, value] of init) out[key.toLowerCase()] = String(value);
    return out;
  }
  for (const [key, value] of Object.entries(init)) {
    if (value !== undefined) out[key.toLowerCase()] = String(value);
  }
  return out;
}

function absoluteUrl(input: RequestInfo | URL): string {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  return new URL(raw, 'https://fake.local').toString();
}

/** Cria um fetch falso que consome os responders em ordem. */
export function createFakeFetch(responders: Responder[]): FakeFetch {
  const requests: RecordedRequest[] = [];
  let cursor = 0;

  const fakeFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const rawBody = typeof init.body === 'string' ? init.body : init.body == null ? null : String(init.body);
    let body: unknown = rawBody;
    if (rawBody !== null) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    const recorded: RecordedRequest = {
      index: requests.length,
      url: absoluteUrl(input),
      method: (init.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase(),
      headers: normalizeHeaders(init.headers),
      body,
      rawBody,
      signalAbortedAtStart: Boolean(init.signal?.aborted)
    };
    requests.push(recorded);

    const responder = responders[cursor];
    cursor += 1;
    if (!responder) {
      throw new Error(`fetch falso sem resposta roteirizada para ${recorded.method} ${recorded.url}`);
    }
    return responder(recorded, init.signal ?? null);
  };

  return {
    fetch: fakeFetch as unknown as typeof fetch,
    requests,
    countFor(method: string, pathIncludes: string): number {
      return requests.filter((r) => r.method === method.toUpperCase() && r.url.includes(pathIncludes)).length;
    }
  };
}

/* ----------------------------- respostas prontas ----------------------------- */

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });
}

export function textResponse(text: string, status = 200, contentType = 'text/plain'): Response {
  return new Response(text, { status, headers: { 'content-type': contentType } });
}

export function emptyResponse(status = 204): Response {
  return new Response(null, { status });
}

/** Resposta de erro HTTP com corpo realista de test/fixtures/llm (401, 429, 500). */
export function httpErrorResponse(status: number): Response {
  if (status === 401 || status === 403) {
    return new Response(llmFixture('http-401.json'), { status, headers: { 'content-type': 'application/json' } });
  }
  if (status === 429) {
    return new Response(llmFixture('http-429.json'), { status, headers: { 'content-type': 'application/json' } });
  }
  if (status >= 500) {
    return new Response(llmFixture('http-500.json'), { status, headers: { 'content-type': 'application/json' } });
  }
  return jsonResponse({ error: { message: `Erro HTTP ${status} simulado.` } }, status);
}

export function abortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

/** Responder que nunca resolve até o sinal ser abortado (simula timeout/cancelamento). */
export const hang: Responder = (_request, signal) =>
  new Promise<Response>((_resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    signal?.addEventListener('abort', () => reject(abortError()), { once: true });
  });

/** Responder que falha como fetch real sem rede (DNS, conexão recusada). */
export const networkFailure: Responder = () => Promise.reject(new TypeError('fetch failed'));

/** Responder com atraso antes de devolver a resposta seguinte. */
export function delayed(ms: number, then: Responder): Responder {
  return (request, signal) =>
    new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const timer = setTimeout(() => resolve(then(request, signal)), ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(abortError());
        },
        { once: true }
      );
    });
}

/** Responder em sequência: cada chamada usa o próximo. */
export function sequence(...responders: Responder[]): Responder {
  let i = 0;
  return (request, signal) => {
    const next = responders[Math.min(i, responders.length - 1)];
    i += 1;
    return next(request, signal);
  };
}

/* ------------------------- formatos de resposta dos provedores ------------------------- */

export function openAiCompletion(text: string, model = 'openllm-fake-model'): Response {
  return jsonResponse({
    id: 'chatcmpl-fake',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
  });
}

export function openAiCompletionParts(parts: string[]): Response {
  return jsonResponse({
    id: 'chatcmpl-fake',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content: parts.map((text) => ({ type: 'text', text })) }, finish_reason: 'stop' }]
  });
}

export function anthropicCompletion(text: string, model = 'claude-fake'): Response {
  return jsonResponse({
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model,
    content: [
      { type: 'thinking', thinking: 'raciocínio interno que não deve entrar no texto' },
      { type: 'text', text }
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 20 }
  });
}

export function geminiCompletion(text: string): Response {
  return jsonResponse({
    candidates: [
      {
        content: { role: 'model', parts: [{ text }] },
        finishReason: 'STOP'
      }
    ],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 }
  });
}
