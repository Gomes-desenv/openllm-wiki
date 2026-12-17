import { normalizeForSearch } from './slug';

/** Palavras vazias em português e inglês, removidas na tokenização de busca. */
export const STOPWORDS: ReadonlySet<string> = new Set([
  // português
  'a', 'o', 'e', 'ou', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas',
  'um', 'uma', 'uns', 'umas', 'para', 'por', 'com', 'sem', 'que', 'se', 'ao', 'aos',
  'as', 'os', 'como', 'mais', 'menos', 'muito', 'muita', 'pouco', 'qual', 'quais',
  'quando', 'onde', 'porque', 'pois', 'sobre', 'entre', 'ate', 'apos', 'antes',
  'depois', 'foi', 'sao', 'ser', 'estar', 'tem', 'tem', 'ha', 'ja', 'nao', 'sim',
  'tambem', 'mas', 'pelo', 'pela', 'pelos', 'pelas', 'deste', 'desta', 'desse',
  'dessa', 'disso', 'isto', 'isso', 'aquilo', 'ele', 'ela', 'eles', 'elas', 'voce',
  'meu', 'minha', 'seu', 'sua', 'nosso', 'nossa', 'cada', 'todo', 'toda', 'todos',
  'todas', 'outro', 'outra', 'algum', 'alguma', 'qualquer', 'mesmo', 'mesma', 'sera',
  'pode', 'podem', 'fazer', 'feito', 'algo', 'aqui', 'ali', 'la', 'entao', 'assim',
  // inglês
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'what',
  'which', 'who', 'whom', 'how', 'when', 'where', 'why', 'will', 'would', 'could',
  'should', 'can', 'into', 'about', 'over', 'under', 'between', 'than', 'then',
  'there', 'their', 'they', 'them', 'his', 'her', 'its', 'our', 'your', 'you', 'not',
  'but', 'all', 'any', 'each', 'some', 'such', 'been', 'being', 'have', 'has', 'had',
  'does', 'did', 'doing', 'of', 'to', 'in', 'on', 'at', 'by', 'as', 'is', 'it', 'be',
  'or', 'an', 'if', 'so', 'no', 'yes', 'do',
]);

/**
 * Converte texto em tokens normalizados (minúsculos, sem acento).
 * Com `removeStopwords`, descarta palavras vazias e tokens de 1 caractere.
 */
export function tokenize(text: string, removeStopwords = true): string[] {
  const normalized = normalizeForSearch(String(text ?? ''));
  const raw = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const result: string[] = [];
  for (const token of raw) {
    if (removeStopwords) {
      if (token.length < 2 && !/^\d+$/.test(token)) {
        continue;
      }
      if (STOPWORDS.has(token)) {
        continue;
      }
    }
    result.push(token);
  }
  return result;
}

/** Conta ocorrências de um token em uma lista de tokens. */
export function countToken(tokens: readonly string[], target: string): number {
  let count = 0;
  for (const token of tokens) {
    if (token === target) {
      count += 1;
    }
  }
  return count;
}

/** Converte texto livre em slug de tags (minúsculo, sem espaços). */
export function toTag(value: string): string {
  const normalized = normalizeForSearch(String(value ?? ''))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.slice(0, 32);
}
