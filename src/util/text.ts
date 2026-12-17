/** Funções de texto para Markdown, resumos e relatórios. */

import { normalizeForSearch } from './slug';

/** Limita o tamanho de um texto, cortando em limite de palavra e adicionando reticências. */
export function truncateText(value: string, maxLength: number): string {
  const text = String(value ?? '').trim();
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength <= 1) {
    return text.slice(0, Math.max(0, maxLength));
  }
  const cut = text.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const base = lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s,;:.]+$/g, '')}…`;
}

/** Colapsa espaços em branco e quebras de linha em um único espaço. */
export function collapseWhitespace(value: string): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** Remove marcações Markdown simples para gerar resumo em texto puro. */
export function stripMarkdownInline(value: string): string {
  return collapseWhitespace(
    String(value ?? '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => (alias || target).trim())
      .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d+[.)]\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
  );
}

/**
 * Extrai o primeiro parágrafo textual de um corpo Markdown, ignorando títulos,
 * listas, citações, tabelas, blocos de código e linhas de imagem.
 */
export function firstParagraph(body: string): string {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  let inCode = false;
  const collected: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('```') || line.startsWith('~~~')) {
      inCode = !inCode;
      if (collected.length > 0) {
        break;
      }
      continue;
    }
    if (inCode) {
      continue;
    }
    if (!line) {
      if (collected.length > 0) {
        break;
      }
      continue;
    }
    if (
      line.startsWith('#') ||
      line.startsWith('|') ||
      line.startsWith('>') ||
      /^!\[/.test(line) ||
      /^([-*+]|\d+[.)])\s+/.test(line) ||
      /^---+$/.test(line) ||
      /^===/.test(line)
    ) {
      if (collected.length > 0) {
        break;
      }
      continue;
    }
    collected.push(line);
  }
  return stripMarkdownInline(collected.join(' '));
}

/** Extrai a primeira frase de um texto (até 220 caracteres por padrão). */
export function firstSentence(value: string, maxLength = 220): string {
  const text = stripMarkdownInline(value);
  if (!text) {
    return '';
  }
  const match = /^(.*?[.!?])(\s|$)/.exec(text);
  const sentence = match && match[1].length >= 12 ? match[1] : text;
  return truncateText(sentence, maxLength);
}

/** Conta palavras de um texto (sequências não vazias separadas por espaço). */
export function countWords(value: string): number {
  const matches = String(value ?? '').match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu);
  return matches ? matches.length : 0;
}

/** Escapa um valor para string YAML entre aspas duplas (JSON é YAML válido). */
export function yamlQuote(value: string): string {
  return JSON.stringify(String(value ?? ''));
}

/** Escapa um texto para uso em link Markdown (parênteses e colchetes). */
export function escapeMarkdownLinkText(value: string): string {
  return String(value ?? '').replace(/([\\\[\]()`*_])/g, '\\$1');
}

/** Compara dois textos sem acento e sem diferenciar maiúsculas. */
export function includesNormalized(haystack: string, needle: string): boolean {
  const n = normalizeForSearch(needle).trim();
  if (!n) {
    return false;
  }
  return normalizeForSearch(haystack).includes(n);
}

/** Remove acentos (para tags e comparações). */
export function deburr(value: string): string {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Devolve uma data ISO (AAAA-MM-DD) a partir de Date ou string ISO. */
export function isoDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  return date.toISOString().slice(0, 10);
}

/** Converte string/Date em ISO completo, garantindo validade. */
export function isoDateTime(value: Date | string = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}
