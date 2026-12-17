/** Extração e reparo leve de JSON devolvido por modelos de IA. */

export interface JsonExtractResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

/** Remove cercas de código (```json ... ```) que envolvem a resposta inteira. */
export function stripCodeFences(input: string): string {
  let text = String(input ?? '').trim();
  const fenced = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```\s*$/;
  let match = fenced.exec(text);
  if (match) {
    return match[1].trim();
  }
  // Cerca no início sem fechamento no fim (resposta truncada): remove a linha de abertura.
  if (/^```/.test(text)) {
    text = text.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, '');
    text = text.replace(/\n?```\s*$/, '');
    match = null;
    return text.trim();
  }
  return text;
}

/**
 * Localiza o objeto JSON externo no texto: procura o primeiro "{" e devolve
 * o trecho até o "}" correspondente, respeitando strings e escapes.
 */
export function findOuterJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  // Sem fechamento: devolve do início até o fim para o reparo tentar.
  return text.slice(start);
}

/**
 * Reparação leve: remove vírgulas finais antes de "}" ou "]", remove
 * comentários de linha e normaliza aspas "inteligentes" em torno de chaves.
 */
export function lightJsonRepair(candidate: string): string {
  let text = candidate
    .replace(/^\uFEFF/, '')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
  // Remove comentários // e /* */ fora de strings.
  text = stripComments(text);
  // Vírgulas finais (repetidamente, para ",,}" etc.).
  let previous = '';
  while (previous !== text) {
    previous = text;
    text = text.replace(/,(\s*[}\]])/g, '$1');
  }
  return text;
}

function stripComments(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1;
      }
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Extrai JSON do texto do modelo, removendo cercas de código e tentando
 * `JSON.parse` no objeto externo; em caso de falha aplica reparação leve.
 * Lança `JsonExtractError` se não for possível obter JSON válido.
 */
export class JsonExtractError extends Error {
  readonly raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.name = 'JsonExtractError';
    this.raw = raw;
  }
}

export function extractJson(input: string): unknown {
  const cleaned = stripCodeFences(String(input ?? ''));
  const candidate = findOuterJsonObject(cleaned);
  if (!candidate) {
    throw new JsonExtractError('A resposta do modelo não contém um objeto JSON.', String(input ?? ''));
  }
  try {
    return JSON.parse(candidate);
  } catch {
    // Tenta reparação leve.
  }
  try {
    return JSON.parse(lightJsonRepair(candidate));
  } catch (error) {
    throw new JsonExtractError(
      `A resposta do modelo não é um JSON válido: ${error instanceof Error ? error.message : String(error)}`,
      String(input ?? '')
    );
  }
}

/** Versão sem exceção: devolve `{ ok, value }` ou `{ ok: false, error }`. */
export function tryExtractJson(input: string): JsonExtractResult {
  try {
    return { ok: true, value: extractJson(input) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Garante que o valor é um objeto simples (não array, não null). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
