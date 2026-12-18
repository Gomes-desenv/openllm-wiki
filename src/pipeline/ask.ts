/**
 * Consulta ("Perguntar à Wiki"): recuperação lexical nas páginas, prompt com
 * as páginas selecionadas, chamada ao provedor e arquivamento da resposta em
 * `wiki/queries/<slug>.md`.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { AskSourceRef, LlmProvider, OutputLanguage, PageType, WikiPageContent, WikiPageMeta } from '../types';
import { slugify, uniqueSlug } from '../util/slug';
import { collapseWhitespace, firstSentence, isoDate, isoDateTime, truncateText } from '../util/text';
import { cleanRelPath, isSafeRelPath } from '../util/paths';
import { buildWikiGraph, getPageContent, resolvePagePath } from './graph';
import { sanitizeWikilinks } from './normalize';
import { buildQueryPrompt } from './prompts';
import { fallbackPages, selectPages, toSourceRefs, type RetrievalPage, type RetrievedPage } from './retrieval';
import { readManifest } from './rawStore';
import { patchState, readState } from './state';
import { appendLogEntry, composePageFile, labelsFor, regenerateIndex } from './writer';
import { assertSafeManagedWiki, assertSafeWikiPath, writeWikiFile } from '../util/safeWikiPath';
import { makeWikiDirectory } from '../util/nativeWikiFs';

export interface AskWikiParams {
  kbPath: string;
  question: string;
  provider: LlmProvider;
  language?: OutputLanguage;
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onToken?: (chunk: string) => void;
  /** Callback opcional para avisar quando o texto parcial muda. */
  now?: Date;
}

export interface AskWikiResult {
  question: string;
  answer: string;
  sources: AskSourceRef[];
  model: string;
  provider: LlmProvider['id'];
}

async function loadRetrievalPages(kbPath: string): Promise<{ pages: RetrievalPage[]; titles: string[] }> {
  const built = await buildWikiGraph(kbPath);
  const pages: RetrievalPage[] = built.pages.map((meta: WikiPageMeta) => ({
    meta: {
      path: meta.path,
      title: meta.title,
      type: meta.type as PageType,
      summary: meta.summary,
      degree: meta.degree,
      sources: meta.sources,
    },
    body: built.bodies.get(meta.path) ?? '',
  }));
  const titles = built.pages.filter((page) => page.type !== 'index' && page.type !== 'log').map((page) => page.title);
  return { pages, titles };
}

/**
 * Responde uma pergunta usando somente as páginas da wiki.
 * Lança `LlmError` amigável em caso de falha/cancelamento do provedor.
 */
export async function askWiki(params: AskWikiParams): Promise<AskWikiResult> {
  const kbAbs = path.resolve(params.kbPath);
  await assertSafeManagedWiki(kbAbs);
  const question = collapseWhitespace(params.question ?? '');
  if (!question) {
    throw new Error('Digite uma pergunta para consultar a wiki.');
  }
  const { pages, titles } = await loadRetrievalPages(kbAbs);
  if (pages.length === 0) {
    throw new Error('A wiki ainda não tem páginas. Gere a wiki antes de fazer perguntas.');
  }
  const state = await readState(kbAbs);
  const language: OutputLanguage = params.language ?? state?.language ?? 'pt-BR';

  let selected: RetrievedPage[] = selectPages(pages, question);
  if (selected.length === 0) {
    selected = fallbackPages(pages);
  }
  if (selected.length === 0) {
    // Sem visão geral/índice: usa até duas páginas quaisquer para o modelo dizer que não há cobertura.
    selected = pages.slice(0, 2).map((page) => ({
      path: page.meta.path,
      title: page.meta.title,
      type: page.meta.type,
      degree: page.meta.degree,
      score: 0,
      body: truncateText(page.body, 4000),
      fullChars: page.body.length,
    }));
  }

  const prompt = buildQueryPrompt({
    language,
    question,
    pages: selected.map((page) => ({ title: page.title, path: page.path, body: page.body })),
  });

  const response = await params.provider.chat({
    system: prompt.system,
    user: prompt.user,
    temperature: params.temperature ?? 0.2,
    maxOutputTokens: params.maxOutputTokens ?? 2048,
    signal: params.signal,
    onToken: params.onToken,
  });

  const rawAnswer = (response.text ?? '').trim();
  if (!rawAnswer) {
    throw new Error('O modelo não devolveu resposta. Tente novamente.');
  }
  const sanitized = sanitizeWikilinks(rawAnswer, titles).markdown.trim();

  return {
    question,
    answer: sanitized,
    sources: toSourceRefs(selected),
    model: response.model || params.provider.model,
    provider: response.provider || params.provider.id,
  };
}

export interface SaveAnswerParams {
  kbPath: string;
  question: string;
  answer: string;
  /** Caminhos/títulos citados (páginas da wiki) ou caminhos de fontes originais. */
  sources: string[];
  language?: OutputLanguage;
  now?: Date | string;
}

export interface SavedAnswer {
  /** Caminho relativo à raiz da wiki (ex.: wiki/queries/como-funciona.md). */
  path: string;
  title: string;
  slug: string;
  created: boolean;
}

function sanitizeHeading(value: string): string {
  return truncateText(collapseWhitespace(value).replace(/^#+\s*/, '').replace(/[\[\]]/g, ''), 140) || 'Pergunta';
}

/**
 * Arquiva a resposta em `wiki/queries/<slug>.md` (sufixo numérico se colidir),
 * atualiza `index.md`, anexa ao log e recalcula o grafo.
 */
export async function saveQueryAnswer(params: SaveAnswerParams): Promise<SavedAnswer> {
  const kbAbs = path.resolve(params.kbPath);
  await assertSafeManagedWiki(kbAbs);
  const now = params.now ?? new Date();
  const date = isoDate(now);
  const nowIso = isoDateTime(now);
  const question = collapseWhitespace(params.question ?? '');
  const answerBody = String(params.answer ?? '').replace(/\r\n?/g, '\n').trim();
  if (!answerBody) {
    throw new Error('Não há resposta para salvar.');
  }
  const title = sanitizeHeading(question || firstSentence(answerBody, 80));

  const state = await readState(kbAbs);
  const language: OutputLanguage = params.language ?? state?.language ?? 'pt-BR';
  const labels = labelsFor(language);

  // Mapa de páginas (títulos e caminhos) para resolver citações e montar a seção de fontes.
  const built = await buildWikiGraph(kbAbs);
  const pageByPath = new Map(built.pages.map((page) => [page.path, page]));
  const manifest = await readManifest(kbAbs);
  const sourceFilePaths = new Set((manifest?.files ?? []).map((file) => file.path));

  const resolvedRefs: string[] = [];
  const citedPagePaths: string[] = [];
  const addRef = (value: string): void => {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) {
      return;
    }
    if (pageByPath.has(trimmed)) {
      if (!resolvedRefs.includes(trimmed)) {
        resolvedRefs.push(trimmed);
      }
      if (!citedPagePaths.includes(trimmed)) {
        citedPagePaths.push(trimmed);
      }
      return;
    }
    if (sourceFilePaths.has(trimmed) && !resolvedRefs.includes(trimmed)) {
      resolvedRefs.push(trimmed);
      return;
    }
    // Caminho relativo wiki/... ou título/slug de página.
    if (isSafeRelPath(trimmed)) {
      const cleaned = cleanRelPath(trimmed);
      for (const candidate of [cleaned, cleaned.endsWith('.md') ? cleaned : `${cleaned}.md`, `wiki/${cleaned.replace(/^wiki\//, '')}`, `wiki/${cleaned.replace(/^wiki\//, '').replace(/\.md$/, '')}.md`]) {
        if (pageByPath.has(candidate)) {
          if (!resolvedRefs.includes(candidate)) {
            resolvedRefs.push(candidate);
          }
          if (!citedPagePaths.includes(candidate)) {
            citedPagePaths.push(candidate);
          }
          return;
        }
      }
    }
  };

  for (const source of Array.isArray(params.sources) ? params.sources : []) {
    addRef(source);
  }
  // Citações [[Título]] presentes na própria resposta também entram como fontes.
  const citationMatches = answerBody.matchAll(/\[\[([^\[\]\n|#]+)(?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]+)?\]\]/g);
  for (const match of citationMatches) {
    const target = (match[1] ?? '').trim();
    if (!target) {
      continue;
    }
    // Já é caminho de página?
    if (pageByPath.has(target)) {
      addRef(target);
      continue;
    }
    const resolved = await resolvePagePath(kbAbs, target);
    if (resolved && pageByPath.has(resolved)) {
      addRef(resolved);
    } else if (sourceFilePaths.has(target)) {
      addRef(target);
    }
  }

  // Valida wikilinks da resposta contra os títulos existentes (metapáginas não são citáveis).
  const validTitles = built.pages.filter((page) => page.type !== 'index' && page.type !== 'log').map((page) => page.title);
  const sanitizedAnswer = sanitizeWikilinks(answerBody, validTitles).markdown.trim();

  const usedSlugs = new Set<string>();
  const slug = uniqueSlug(slugify(question || title, 60) || 'pergunta', usedSlugs, 60);
  let relPath = `wiki/queries/${slug}.md`;
  let suffix = 2;
  for (;;) {
    try {
      await fs.access(path.join(kbAbs, relPath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        break;
      }
      throw error;
    }
    relPath = `wiki/queries/${slug}-${suffix}.md`;
    suffix += 1;
    if (suffix > 999) {
      throw new Error('Não foi possível criar um nome único para salvar a resposta.');
    }
  }
  const finalSlug = path.basename(relPath).replace(/\.md$/i, '');

  const bodyParts: string[] = [`# ${title}`, '', sanitizedAnswer];
  if (citedPagePaths.length > 0) {
    const lines = citedPagePaths
      .slice()
      .sort((a, b) => (pageByPath.get(a)?.title ?? a).localeCompare(pageByPath.get(b)?.title ?? b))
      .filter((pagePath) => pageByPath.has(pagePath))
      .map((pagePath) => `- [[${pageByPath.get(pagePath)!.title}]]`);
    if (lines.length > 0) {
      const heading = language === 'en' ? 'Consulted pages' : language === 'es' ? 'Páginas consultadas' : 'Páginas consultadas';
      bodyParts.push('', `## ${heading}`, '', ...lines);
    }
  }
  const body = bodyParts.join('\n');
  const summary = firstSentence(sanitizedAnswer) || truncateText(question, 200);
  const content = composePageFile({
    type: 'query',
    title,
    slug: finalSlug,
    summary,
    tags: ['query'],
    sources: resolvedRefs.slice().sort(),
    created: date,
    updated: date,
    body,
  });
  const fileAbs = path.join(kbAbs, relPath);
  await fs.mkdir(kbAbs, { recursive: true });
  await assertSafeManagedWiki(kbAbs);
  await assertSafeWikiPath(kbAbs, fileAbs);
  makeWikiDirectory(kbAbs, path.dirname(fileAbs), true);
  await assertSafeWikiPath(kbAbs, fileAbs);
  await writeWikiFile(kbAbs, fileAbs, content, { exclusive: true });

  // Índice e log (append-only), depois grafo/estado.
  await regenerateIndex(kbAbs, now);
  await appendLogEntry(kbAbs, {
    date,
    operation: 'query',
    heading: `${title}`,
    bullets: [
      `${language === 'en' ? 'Page' : 'Página'}: \`${relPath}\``,
      `${labels.sourcesTag.charAt(0).toUpperCase() + labels.sourcesTag.slice(1)}: ${resolvedRefs.length}`,
    ],
    language,
  });
  const { recomputeGraph } = await import('./graph');
  await recomputeGraph(kbAbs, nowIso);
  await patchState(kbAbs, { updatedAt: nowIso });

  return { path: relPath, title, slug: finalSlug, created: true };
}

/** Lê uma página já resolvida (atalho para o painel). */
export async function readPageForPanel(kbPath: string, query: string): Promise<WikiPageContent | null> {
  const kbAbs = path.resolve(kbPath);
  const direct = await getPageContent(kbAbs, query);
  if (direct) {
    return direct;
  }
  const resolved = await resolvePagePath(kbAbs, query);
  if (!resolved) {
    return null;
  }
  return getPageContent(kbAbs, resolved);
}
