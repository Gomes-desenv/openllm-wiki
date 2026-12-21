/**
 * Consulta ("Perguntar à Wiki"): recuperação lexical nas páginas, prompt com
 * as páginas selecionadas, chamada ao provedor e arquivamento da resposta em
 * `wiki/queries/<slug>.md`.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { AskCoverage, AskEvidenceRef, AskMode, AskSourceRef, LlmProvider, OutputLanguage, PageType, ScanOptions, WikiPageContent, WikiPageMeta } from '../types';
import { slugify, uniqueSlug } from '../util/slug';
import { collapseWhitespace, firstSentence, isoDate, isoDateTime, truncateText } from '../util/text';
import { cleanRelPath, isSafeRelPath } from '../util/paths';
import { buildWikiGraph, getPageContent, resolvePagePath } from './graph';
import { sanitizeWikilinks } from './normalize';
import { buildCodeQueryPrompt, buildQueryPrompt } from './prompts';
import { formatEvidenceList, searchProjectFiles, type CodeSearchLimits } from './codeSearch';
import { fallbackPages, selectPages, toSourceRefs, type RetrievalPage, type RetrievedPage } from './retrieval';
import { readManifest } from './rawStore';
import { patchState, readState } from './state';
import { appendLogEntry, composePageFile, labelsFor, regenerateIndex } from './writer';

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
  coverage: AskCoverage;
  mode: AskMode;
  evidence?: AskEvidenceRef[];
}

const COVERAGE_LINE = /^[\s>*_`-]*cobertura\s*:?\s*[*_`]*\s*(completa|complete|parcial|partial|insuficiente|insufficient)\b[^\n]*$/i;

/** Remove a linha `COBERTURA: …` do fim da resposta e devolve o nível declarado. */
export function extractCoverage(text: string): { answer: string; coverage: AskCoverage } {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (let index = lines.length - 1; index >= 0 && index >= lines.length - 4; index -= 1) {
    const match = COVERAGE_LINE.exec(lines[index]);
    if (match) {
      const level = match[1].toLowerCase();
      const coverage: AskCoverage = level.startsWith('complet') ? 'complete' : level.startsWith('parc') || level === 'partial' ? 'partial' : 'insufficient';
      lines.splice(index, 1);
      return { answer: lines.join('\n').trim(), coverage };
    }
  }
  return { answer: lines.join('\n').trim(), coverage: 'unknown' };
}

const MISSING_INFO_PATTERNS: RegExp[] = [
  /\bnao (e|eh) possivel (determinar|calcular|afirmar|responder|saber|confirmar)/,
  /\bnao da para (determinar|calcular|afirmar|responder|saber|confirmar)/,
  /\b(a wiki|as paginas|a pagina|a documentacao|o contexto|o material)( consultadas?)? nao (informa|mencion|especific|contem|detalha|descreve|cobre|traz|explica|define|indica)/,
  /\bfalta(m)? (dados|informac|detalhes|o dado|a informac)/,
  /\b(sem|com) informac\w* insuficiente/,
  /\b(not possible|impossible|unable|cannot|can't) (to )?(determine|calculate|tell|answer)/,
  /\b(the wiki|the pages|the documentation|the context) (does not|do not|doesn't|don't) (mention|specify|say|contain|describe|cover|explain|define)/,
  /\bmissing (data|information|details)/,
  /\bno es posible (determinar|calcular|responder)/,
];

/**
 * Quando o modelo não escreve a linha de cobertura, deduz pelo texto se a
 * resposta admite falta de informação (ex.: "não é possível determinar").
 */
export function inferCoverageFromText(answer: string): AskCoverage {
  const text = String(answer ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');
  return MISSING_INFO_PATTERNS.some((pattern) => pattern.test(text)) ? 'partial' : 'unknown';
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
  const { question, language, selected, titles, usedFallback } = await prepareQuery(params);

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

  const parsed = extractCoverage((response.text ?? '').trim());
  if (!parsed.answer) {
    throw new Error('O modelo não devolveu resposta. Tente novamente.');
  }
  const sanitized = sanitizeWikilinks(parsed.answer, titles).markdown.trim();
  // Sem nenhuma página relevante, a falta de marcador também indica que a wiki não cobre a pergunta.
  const coverage: AskCoverage =
    parsed.coverage !== 'unknown' ? parsed.coverage : usedFallback ? 'insufficient' : inferCoverageFromText(sanitized);

  return {
    question,
    answer: sanitized,
    sources: toSourceRefs(selected),
    model: response.model || params.provider.model,
    provider: response.provider || params.provider.id,
    coverage,
    mode: 'wiki',
  };
}

export interface AskWithCodeParams extends AskWikiParams {
  /** Opções do scanner (limites e exclusões das configurações). */
  scanOptions?: Partial<ScanOptions>;
  limits?: Partial<CodeSearchLimits>;
}

/**
 * Consulta complementar: wiki + trechos atuais dos arquivos do projeto, com
 * citações `arquivo:linha`. Não executa código nem altera a wiki.
 */
export async function askWithCode(params: AskWithCodeParams): Promise<AskWikiResult> {
  const { question, language, selected, titles, usedFallback, kbAbs } = await prepareQuery(params);
  const search = await searchProjectFiles({ kbPath: kbAbs, question, scanOptions: params.scanOptions, limits: params.limits });
  if (search.snippets.length === 0) {
    throw new Error(
      search.filesSearched === 0
        ? 'Nenhum arquivo do projeto está disponível para busca (origem ausente e sem retratos em raw/sources).'
        : `Nenhum trecho relacionado à pergunta foi encontrado em ${search.filesSearched} arquivo(s) do projeto. Tente usar nomes de telas, funções, erros ou termos do código.`,
    );
  }
  params.signal?.throwIfAborted?.();

  // Com evidência de código, a wiki entra só como contexto: menos páginas e mais curtas.
  const wikiPages = usedFallback ? [] : selected.slice(0, 4).map((page) => ({ title: page.title, path: page.path, body: truncateText(page.body, 3000) }));
  const prompt = buildCodeQueryPrompt({ language, question, pages: wikiPages, snippets: search.snippets });

  const response = await params.provider.chat({
    system: prompt.system,
    user: prompt.user,
    temperature: params.temperature ?? 0.2,
    maxOutputTokens: Math.max(params.maxOutputTokens ?? 2048, 3072),
    signal: params.signal,
    onToken: params.onToken,
  });
  const parsed = extractCoverage((response.text ?? '').trim());
  if (!parsed.answer) {
    throw new Error('O modelo não devolveu resposta. Tente novamente.');
  }
  const sanitized = sanitizeWikilinks(parsed.answer, titles).markdown.trim();
  const evidenceList = formatEvidenceList(search.snippets, language);
  const origin =
    search.origin === 'raw'
      ? language === 'en'
        ? '_Searched the text snapshots in `raw/sources/` (the original folder is not available)._'
        : '_Busca feita nos retratos de `raw/sources/` (a pasta original não está disponível)._'
      : '';

  return {
    question,
    answer: [sanitized, evidenceList, origin].filter(Boolean).join('\n\n'),
    sources: wikiPages.length ? toSourceRefs(selected.slice(0, 4)) : [],
    model: response.model || params.provider.model,
    provider: response.provider || params.provider.id,
    coverage: parsed.coverage,
    mode: 'code',
    evidence: search.snippets.map((snippet) => ({ path: snippet.path, startLine: snippet.startLine, endLine: snippet.endLine, kind: snippet.kind })),
  };
}

async function prepareQuery(params: AskWikiParams): Promise<{
  kbAbs: string;
  question: string;
  language: OutputLanguage;
  selected: RetrievedPage[];
  titles: string[];
  usedFallback: boolean;
}> {
  const kbAbs = path.resolve(params.kbPath);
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
  const usedFallback = selected.length === 0;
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
  return { kbAbs, question, language, selected, titles, usedFallback };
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
  await fs.mkdir(path.dirname(fileAbs), { recursive: true });
  await fs.writeFile(fileAbs, content, 'utf8');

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
