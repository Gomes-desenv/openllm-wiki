/**
 * Recuperação lexical para a consulta ("Perguntar à Wiki"): pontua páginas
 * por acerto no título (6), resumo (3) e corpo (1 por ocorrência, saturando),
 * com bônus para a visão geral e páginas mais conectadas. Sem embeddings.
 */

import type { AskSourceRef, PageType, WikiPageMeta } from '../types';
import { normalizeForSearch, normalizeTitle } from '../util/slug';
import { countToken, tokenize } from '../util/tokens';
import { collapseWhitespace, truncateText } from '../util/text';

export interface RetrievalPage {
  meta: Pick<WikiPageMeta, 'path' | 'title' | 'type' | 'summary' | 'degree' | 'sources'>;
  body: string;
}

export interface RetrievedPage {
  path: string;
  title: string;
  type: PageType;
  degree: number;
  score: number;
  /** Corpo truncado para caber no orçamento de contexto. */
  body: string;
  fullChars: number;
}

export interface RetrieveOptions {
  maxPages?: number;
  maxChars?: number;
  maxCharsPerPage?: number;
}

export const RETRIEVAL_DEFAULTS = {
  maxPages: 8,
  maxChars: 28000,
  maxCharsPerPage: 6000,
  titleWeight: 6,
  summaryWeight: 3,
  bodyWeight: 1,
  bodyOccurrenceCap: 6,
  overviewBonus: 1.5,
  degreeBonusFactor: 0.35,
} as const;

/** Páginas que nunca entram na consulta (meta e índice). */
const EXCLUDED_TYPES: ReadonlySet<PageType> = new Set<PageType>(['index', 'log']);

/** Pontua uma única página para os tokens da pergunta. */
export function scorePage(page: RetrievalPage, queryTokens: readonly string[]): number {
  if (queryTokens.length === 0) {
    return 0;
  }
  const titleTokens = new Set(tokenize(page.meta.title, false));
  const titleNorm = normalizeForSearch(page.meta.title);
  const summaryTokens = new Set(tokenize(page.meta.summary, false));
  const summaryNorm = normalizeForSearch(page.meta.summary);
  const bodyTokens = tokenize(page.body, false);
  const bodyNorm = normalizeForSearch(page.body);

  let score = 0;
  const uniqueTokens = Array.from(new Set(queryTokens));
  for (const token of uniqueTokens) {
    let hit = false;
    if (titleTokens.has(token)) {
      score += RETRIEVAL_DEFAULTS.titleWeight;
      hit = true;
    } else if (token.length >= 4 && titleNorm.includes(token)) {
      // Acerto parcial no título (ex.: "autenticação" casa com "autenticacao-token").
      score += RETRIEVAL_DEFAULTS.titleWeight * 0.5;
      hit = true;
    }
    if (summaryTokens.has(token)) {
      score += RETRIEVAL_DEFAULTS.summaryWeight;
      hit = true;
    } else if (token.length >= 5 && summaryNorm.includes(token)) {
      score += RETRIEVAL_DEFAULTS.summaryWeight * 0.5;
      hit = true;
    }
    const occurrences = countToken(bodyTokens, token);
    if (occurrences > 0) {
      score += Math.min(occurrences, RETRIEVAL_DEFAULTS.bodyOccurrenceCap) * RETRIEVAL_DEFAULTS.bodyWeight;
      hit = true;
    } else if (token.length >= 5 && bodyNorm.includes(token)) {
      score += RETRIEVAL_DEFAULTS.bodyWeight;
      hit = true;
    }
    void hit;
  }
  if (score <= 0) {
    return 0;
  }
  // Bônus: visão geral e páginas mais conectadas no grafo.
  if (page.meta.type === 'overview') {
    score += RETRIEVAL_DEFAULTS.overviewBonus;
  }
  const degree = Number.isFinite(page.meta.degree) ? page.meta.degree : 0;
  score += Math.log2(1 + degree) * RETRIEVAL_DEFAULTS.degreeBonusFactor;
  return score;
}

/** Ranking de páginas relevantes (sem aplicar orçamento de contexto). */
export function rankPages(pages: readonly RetrievalPage[], question: string): RetrievedPage[] {
  const queryTokens = tokenize(question);
  if (queryTokens.length === 0) {
    return [];
  }
  const ranked: RetrievedPage[] = [];
  for (const page of pages) {
    if (EXCLUDED_TYPES.has(page.meta.type)) {
      continue;
    }
    const score = scorePage(page, queryTokens);
    if (score <= 0) {
      continue;
    }
    const body = page.body ?? '';
    ranked.push({
      path: page.meta.path,
      title: page.meta.title,
      type: page.meta.type,
      degree: page.meta.degree ?? 0,
      score,
      body,
      fullChars: body.length,
    });
  }
  ranked.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return ranked;
}

/**
 * Seleciona até `maxPages` páginas relevantes respeitando o orçamento de
 * caracteres de contexto. Cada página é truncada em `maxCharsPerPage`.
 */
export function selectPages(
  pages: readonly RetrievalPage[],
  question: string,
  options: RetrieveOptions = {}
): RetrievedPage[] {
  const maxPages = options.maxPages ?? RETRIEVAL_DEFAULTS.maxPages;
  const maxChars = options.maxChars ?? RETRIEVAL_DEFAULTS.maxChars;
  const maxCharsPerPage = options.maxCharsPerPage ?? RETRIEVAL_DEFAULTS.maxCharsPerPage;
  const ranked = rankPages(pages, question);

  const selected: RetrievedPage[] = [];
  let used = 0;
  for (const page of ranked) {
    if (selected.length >= maxPages) {
      break;
    }
    const remaining = maxChars - used;
    if (remaining < 400 && selected.length > 0) {
      break;
    }
    const limit = Math.max(400, Math.min(maxCharsPerPage, remaining));
    const body = truncateText(page.body, limit);
    if (selected.length > 0 && used + body.length > maxChars) {
      break;
    }
    selected.push({ ...page, body });
    used += body.length;
  }
  return selected;
}

/**
 * Fallback quando nenhuma página pontua: usa visão geral e índice (se existirem)
 * para o modelo ainda poder responder dizendo que a wiki não cobre o assunto.
 */
export function fallbackPages(pages: readonly RetrievalPage[], options: RetrieveOptions = {}): RetrievedPage[] {
  const maxCharsPerPage = Math.min(options.maxCharsPerPage ?? RETRIEVAL_DEFAULTS.maxCharsPerPage, 4000);
  const order: PageType[] = ['overview', 'index'];
  const chosen: RetrievedPage[] = [];
  for (const type of order) {
    const page = pages.find((candidate) => candidate.meta.type === type);
    if (page) {
      const body = page.body ?? '';
      chosen.push({
        path: page.meta.path,
        title: page.meta.title,
        type: page.meta.type,
        degree: page.meta.degree ?? 0,
        score: 0,
        body: truncateText(body, maxCharsPerPage),
        fullChars: body.length,
      });
    }
  }
  return chosen;
}

/** Converte páginas recuperadas nas referências de fonte enviadas ao webview. */
export function toSourceRefs(pages: readonly RetrievedPage[]): AskSourceRef[] {
  return pages.map((page) => ({ path: page.path, title: page.title }));
}

/** Verifica se a resposta cita alguma das páginas (usado em diagnósticos). */
export function citedTitles(answer: string, pages: readonly RetrievedPage[]): string[] {
  const answerNorm = normalizeTitle(answer);
  return pages
    .filter((page) => answerNorm.includes(normalizeTitle(page.title)))
    .map((page) => page.title);
}

/** Texto curto da página para exibição em logs (sem markdown). */
export function pageSnippet(page: RetrievedPage): string {
  return collapseWhitespace(page.body).slice(0, 140);
}
