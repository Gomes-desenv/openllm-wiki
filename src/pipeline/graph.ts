/**
 * Grafo de conexões da wiki: lê `wiki/**\/*.md` (gerados e manuais), extrai
 * frontmatter, wikilinks, backlinks e arestas. Páginas meta (`index.md` e
 * `log.md`) são lidas para leitor/árvore, mas ficam FORA do grafo.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { GraphData, GraphEdge, GraphNode, PageType, WikiPageContent, WikiPageMeta } from '../types';
import { cleanRelPath, isSafeRelPath, toPosix } from '../util/paths';
import { normalizeTitle, slugify } from '../util/slug';
import { firstParagraph, isoDate, truncateText } from '../util/text';
import { countWords } from '../util/text';
import { assertSafeWikiPath, writeWikiFile } from '../util/safeWikiPath';
import { listWikiDirectory, makeWikiDirectory, readWikiFile, wikiPathKind } from '../util/nativeWikiFs';

const PAGE_TYPES: ReadonlySet<string> = new Set([
  'overview', 'source', 'entity', 'concept', 'synthesis', 'query', 'index', 'log', 'other',
]);

/** Páginas meta: aparecem na árvore/leitor, mas não viram nós nem arestas do grafo. */
export const META_PAGE_TYPES: ReadonlySet<PageType> = new Set<PageType>(['index', 'log']);

export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  body: string;
}

/** Extrai o frontmatter YAML (se existir) e o corpo Markdown. Nunca lança exceção. */
export function parseFrontmatter(content: string): ParsedFrontmatter {
  const text = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.startsWith('---\n')) {
    return { data: {}, body: text };
  }
  const rest = text.slice(4);
  const closing = /^---[ \t]*$/m.exec(rest);
  if (!closing) {
    return { data: {}, body: text };
  }
  const yamlText = rest.slice(0, closing.index);
  const body = rest.slice(closing.index + closing[0].length).replace(/^\n/, '');
  let data: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(yamlText) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }
  return { data, body };
}

export interface WikiLinkRef {
  /** Alvo completo sem alias/âncora, já sem espaços nas pontas. */
  target: string;
  alias?: string;
  anchor?: string;
}

/** Extrai todos os [[wikilinks]] do Markdown (aceita alias, âncora e caminho). */
export function extractWikilinks(markdown: string): WikiLinkRef[] {
  const result: WikiLinkRef[] = [];
  const re = /\[\[([^\[\]\n]+?)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(String(markdown ?? ''))) !== null) {
    const inner = match[1];
    const pipe = inner.indexOf('|');
    const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : undefined;
    const beforePipe = pipe >= 0 ? inner.slice(0, pipe) : inner;
    const hash = beforePipe.indexOf('#');
    const anchor = hash >= 0 ? beforePipe.slice(hash + 1).trim() : undefined;
    const target = (hash >= 0 ? beforePipe.slice(0, hash) : beforePipe).trim();
    result.push({ target, alias: alias || undefined, anchor: anchor || undefined });
  }
  return result;
}

/** Infere o tipo de página pela pasta/caminho relativo dentro da wiki. */
export function inferTypeFromPath(relPath: string): PageType {
  const rel = cleanRelPath(relPath);
  if (rel === 'wiki/index.md' || rel === 'index.md') {
    return 'index';
  }
  if (rel === 'wiki/log.md' || rel === 'log.md') {
    return 'log';
  }
  if (rel === 'wiki/overview.md' || rel === 'overview.md') {
    return 'overview';
  }
  if (/(^|\/)sources\//.test(rel)) {
    return 'source';
  }
  if (/(^|\/)entities\//.test(rel)) {
    return 'entity';
  }
  if (/(^|\/)concepts\//.test(rel)) {
    return 'concept';
  }
  if (/(^|\/)synthesis\//.test(rel)) {
    return 'synthesis';
  }
  if (/(^|\/)queries\//.test(rel)) {
    return 'query';
  }
  return 'other';
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === 'string' ? entry.trim() : typeof entry === 'number' ? String(entry) : ''))
      .filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function dateString(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return isoDate(value);
  }
  return fallback;
}

function firstHeading(body: string): string {
  const match = /^#\s+(.+?)\s*#*\s*$/m.exec(body);
  return match ? match[1].replace(/[*_`]/g, '').trim() : '';
}

/** Constrói os metadados de uma página a partir do caminho e do conteúdo. */
export function derivePage(relPath: string, content: string, fallbackUpdated = ''): { meta: WikiPageMeta; body: string } {
  const rel = cleanRelPath(relPath);
  const { data, body } = parseFrontmatter(content);
  const inferred = inferTypeFromPath(rel);
  const rawType = typeof data.type === 'string' ? data.type.trim().toLowerCase() : '';
  const type: PageType = PAGE_TYPES.has(rawType) ? (rawType as PageType) : inferred;
  const fileBase = (rel.split('/').pop() ?? rel).replace(/\.md$/i, '');
  const title =
    (typeof data.title === 'string' && data.title.trim()) ||
    firstHeading(body) ||
    fileBase.replace(/[-_]+/g, ' ').trim() ||
    fileBase;
  const fmSummary = typeof data.summary === 'string' ? data.summary.trim() : '';
  const summary = fmSummary || truncateText(firstParagraph(body), 240);
  const slug =
    (typeof data.slug === 'string' && data.slug.trim()) ||
    slugify(fileBase === 'index' || fileBase === 'log' ? fileBase : title);
  return {
    meta: {
      path: rel,
      title,
      slug,
      type,
      summary,
      tags: stringArray(data.tags),
      sources: stringArray(data.sources),
      updated: dateString(data.updated, fallbackUpdated),
      wordCount: countWords(body),
      degree: 0,
    },
    body,
  };
}

export interface ParsedPage {
  meta: WikiPageMeta;
  body: string;
}

async function listMdFiles(root: string, dirAbs: string, prefix = ''): Promise<string[]> {
  try {
    await fs.lstat(dirAbs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const files: string[] = [];
  for (const name of listWikiDirectory(root, dirAbs)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const absolute = path.join(dirAbs, name);
    const kind = wikiPathKind(root, absolute);
    if (kind === 'directory') {
      files.push(...(await listMdFiles(root, absolute, rel)));
    } else if (kind === 'file' && name.toLowerCase().endsWith('.md')) {
      files.push(rel);
    }
  }
  return files;
}

/** Lê todas as páginas de `wiki/` (incluindo index e log) em ordem determinística. */
export async function loadPages(kbPath: string): Promise<ParsedPage[]> {
  const kbAbs = path.resolve(kbPath);
  const wikiDir = path.join(kbAbs, 'wiki');
  const relFiles = (await listMdFiles(kbAbs, wikiDir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const pages: ParsedPage[] = [];
  for (const rel of relFiles) {
    const abs = path.join(wikiDir, rel);
    let content: string;
    try {
      content = readWikiFile(kbAbs, abs, 'utf8');
    } catch {
      continue;
    }
    let updated = '';
    try {
      updated = isoDate((await fs.stat(abs)).mtime);
    } catch {
      updated = '';
    }
    const { meta, body } = derivePage(`wiki/${rel}`, content, updated);
    pages.push({ meta, body });
  }
  pages.sort((a, b) => (a.meta.path < b.meta.path ? -1 : a.meta.path > b.meta.path ? 1 : 0));
  return pages;
}

export interface BrokenWikiLink {
  pagePath: string;
  pageTitle: string;
  target: string;
}

export interface GraphBuildResult {
  graph: GraphData;
  /** Todas as páginas (com index/log), com degree preenchido (meta = 0). */
  pages: WikiPageMeta[];
  brokenLinks: BrokenWikiLink[];
  /** pagePath → páginas (não-meta) que apontam para ela. */
  backlinks: Map<string, string[]>;
  /** pagePath → caminhos resolvidos (não-meta) para os quais ela aponta. */
  outbound: Map<string, string[]>;
  /** pagePath → corpo Markdown (sem frontmatter). */
  bodies: Map<string, string>;
}

interface ResolverMaps {
  byPath: Map<string, string>;
  bySlug: Map<string, string>;
  byTitle: Map<string, string>;
}

function buildResolver(pages: ParsedPage[]): ResolverMaps {
  const byPath = new Map<string, string>();
  const bySlug = new Map<string, string>();
  const byTitle = new Map<string, string>();
  // Ordem determinística: páginas de conteúdo antes de meta, depois caminho.
  const ordered = [...pages].sort((a, b) => {
    const ma = META_PAGE_TYPES.has(a.meta.type) ? 1 : 0;
    const mb = META_PAGE_TYPES.has(b.meta.type) ? 1 : 0;
    return ma - mb || (a.meta.path < b.meta.path ? -1 : a.meta.path > b.meta.path ? 1 : 0);
  });
  for (const page of ordered) {
    const rel = page.meta.path;
    const withoutWiki = rel.replace(/^wiki\//, '');
    const withoutExt = rel.replace(/\.md$/i, '');
    const wikiWithoutExt = withoutWiki.replace(/\.md$/i, '');
    for (const key of [rel, withoutWiki, withoutExt, wikiWithoutExt]) {
      if (!byPath.has(key.toLowerCase())) {
        byPath.set(key.toLowerCase(), rel);
      }
    }
    const slugKey = page.meta.slug.toLowerCase();
    if (slugKey && !bySlug.has(slugKey)) {
      bySlug.set(slugKey, rel);
    }
    const baseSlug = slugify((rel.split('/').pop() ?? rel).replace(/\.md$/i, ''));
    if (baseSlug && !bySlug.has(baseSlug)) {
      bySlug.set(baseSlug, rel);
    }
    const titleKey = normalizeTitle(page.meta.title);
    if (titleKey && !byTitle.has(titleKey)) {
      byTitle.set(titleKey, rel);
    }
    const fileTitleKey = normalizeTitle((rel.split('/').pop() ?? rel).replace(/\.md$/i, ''));
    if (fileTitleKey && !byTitle.has(fileTitleKey)) {
      byTitle.set(fileTitleKey, rel);
    }
  }
  return { byPath, bySlug, byTitle };
}

/** Resolve o alvo de um wikilink para o caminho de uma página existente. */
export function resolveLinkTarget(target: string, maps: ResolverMaps): string | null {
  const raw = String(target ?? '').trim();
  if (!raw) {
    return null;
  }
  const cleaned = raw.replace(/^\/+/, '').replace(/\\/g, '/');
  const lower = cleaned.toLowerCase();
  for (const candidate of [lower, `${lower}.md`, `wiki/${lower}`, `wiki/${lower}.md`, lower.replace(/^wiki\//, '')]) {
    const found = maps.byPath.get(candidate);
    if (found) {
      return found;
    }
  }
  const base = cleaned.split('/').pop() ?? cleaned;
  const titleKey = normalizeTitle(cleaned);
  const baseTitleKey = normalizeTitle(base.replace(/\.md$/i, ''));
  const titleMatch = maps.byTitle.get(titleKey) ?? maps.byTitle.get(baseTitleKey);
  if (titleMatch) {
    return titleMatch;
  }
  const slugMatch = maps.bySlug.get(slugify(cleaned)) ?? maps.bySlug.get(slugify(base.replace(/\.md$/i, '')));
  return slugMatch ?? null;
}

function closeGraph(kbPath: string): GraphData {
  return { nodes: [], edges: [], generatedAt: new Date().toISOString() };
}

/**
 * Constrói o grafo da wiki (sem gravar em disco). Páginas meta (index/log)
 * ficam fora dos nós e das arestas; links quebrados são registrados para o lint.
 */
export async function buildWikiGraph(kbPath: string, now: Date | string = new Date()): Promise<GraphBuildResult> {
  const kbAbs = path.resolve(kbPath);
  const parsed = await loadPages(kbAbs);
  const maps = buildResolver(parsed);
  const metaPaths = new Set(parsed.filter((page) => META_PAGE_TYPES.has(page.meta.type)).map((page) => page.meta.path));
  const bodies = new Map<string, string>();
  const outbound = new Map<string, string[]>();
  const backlinkSets = new Map<string, Set<string>>();
  const brokenLinks: BrokenWikiLink[] = [];

  // Contagem direcionada de referências entre páginas não-meta.
  interface PairCounts {
    a: string;
    b: string;
    aToB: number;
    bToA: number;
  }
  const pairCounts = new Map<string, PairCounts>();

  for (const page of parsed) {
    bodies.set(page.meta.path, page.body);
    const links = extractWikilinks(page.body);
    const targetCounts = new Map<string, number>();
    const pageBroken = new Set<string>();
    if (!metaPaths.has(page.meta.path)) {
      for (const link of links) {
        if (!link.target) {
          continue;
        }
        const resolved = resolveLinkTarget(link.target, maps);
        if (!resolved) {
          if (!pageBroken.has(link.target)) {
            pageBroken.add(link.target);
            brokenLinks.push({ pagePath: page.meta.path, pageTitle: page.meta.title, target: link.target });
          }
          continue;
        }
        if (resolved === page.meta.path) {
          continue; // auto-referência não vira aresta
        }
        if (metaPaths.has(resolved)) {
          continue; // index/log ficam fora do grafo
        }
        targetCounts.set(resolved, (targetCounts.get(resolved) ?? 0) + 1);
        let back = backlinkSets.get(resolved);
        if (!back) {
          back = new Set();
          backlinkSets.set(resolved, back);
        }
        back.add(page.meta.path);
      }
    }
    const targets = Array.from(targetCounts.keys()).sort();
    outbound.set(page.meta.path, targets);
    for (const [target, count] of targetCounts.entries()) {
      const [a, b] = page.meta.path < target ? [page.meta.path, target] : [target, page.meta.path];
      const key = `${a}\u0000${b}`;
      let pair = pairCounts.get(key);
      if (!pair) {
        pair = { a, b, aToB: 0, bToA: 0 };
        pairCounts.set(key, pair);
      }
      if (page.meta.path === a) {
        pair.aToB += count;
      } else {
        pair.bToA += count;
      }
    }
  }

  const edges: GraphEdge[] = [];
  for (const pair of pairCounts.values()) {
    if (pair.aToB + pair.bToA <= 0) {
      continue;
    }
    edges.push({
      id: `${pair.a}->${pair.b}`,
      source: pair.a,
      target: pair.b,
      weight: pair.aToB + pair.bToA,
      mutual: pair.aToB > 0 && pair.bToA > 0,
    });
  }
  edges.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

  const degreeByPath = new Map<string, number>();
  for (const edge of edges) {
    degreeByPath.set(edge.source, (degreeByPath.get(edge.source) ?? 0) + 1);
    degreeByPath.set(edge.target, (degreeByPath.get(edge.target) ?? 0) + 1);
  }

  const nodes: GraphNode[] = [];
  const pages: WikiPageMeta[] = [];
  for (const page of parsed) {
    const isMeta = metaPaths.has(page.meta.path);
    const degree = isMeta ? 0 : degreeByPath.get(page.meta.path) ?? 0;
    const meta: WikiPageMeta = { ...page.meta, degree };
    pages.push(meta);
    if (!isMeta) {
      nodes.push({
        id: meta.path,
        path: meta.path,
        title: meta.title,
        type: meta.type,
        summary: meta.summary,
        tags: meta.tags,
        degree,
        sourceCount: meta.sources.length,
      });
    }
  }
  nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  pages.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const backlinks = new Map<string, string[]>();
  for (const page of pages) {
    const set = backlinkSets.get(page.path);
    backlinks.set(page.path, set ? Array.from(set).sort() : []);
  }
  brokenLinks.sort((a, b) => (a.pagePath < b.pagePath ? -1 : a.pagePath > b.pagePath ? 1 : a.target < b.target ? -1 : 1));

  const generatedAt = typeof now === 'string' ? now : now.toISOString();
  const graph: GraphData = { nodes, edges, generatedAt };
  // Garante forma consistente mesmo quando a pasta wiki ainda não existe.
  if (parsed.length === 0) {
    return { ...closeGraph(kbAbs), graph, pages, brokenLinks, backlinks, outbound, bodies };
  }
  return { graph, pages, brokenLinks, backlinks, outbound, bodies };
}

/** Persiste o grafo em `.openllm/graph.json`. */
export async function persistGraph(kbPath: string, graph: GraphData): Promise<void> {
  const kbAbs = path.resolve(kbPath);
  const fileAbs = path.join(kbAbs, '.openllm', 'graph.json');
  await fs.mkdir(kbAbs, { recursive: true });
  await assertSafeWikiPath(kbAbs, fileAbs);
  makeWikiDirectory(kbAbs, path.dirname(fileAbs), true);
  await assertSafeWikiPath(kbAbs, fileAbs);
  await writeWikiFile(kbAbs, fileAbs, `${JSON.stringify(graph, null, 2)}\n`);
}

/** Recalcula o grafo e grava `.openllm/graph.json`. */
export async function recomputeGraph(kbPath: string, now: Date | string = new Date()): Promise<GraphBuildResult> {
  const result = await buildWikiGraph(kbPath, now);
  await persistGraph(kbPath, result.graph);
  return result;
}

/** Lê o conteúdo completo de uma página (metadados, corpo, backlinks e links de saída). */
export async function getPageContent(kbPath: string, relPath: string): Promise<WikiPageContent | null> {
  const kbAbs = path.resolve(kbPath);
  const input = toPosix(String(relPath ?? '')).trim();
  if (!input || !isSafeRelPath(input)) {
    return null;
  }
  let rel = cleanRelPath(input);
  if (!rel.startsWith('wiki/')) {
    rel = `wiki/${rel}`;
  }
  if (!rel.endsWith('.md')) {
    rel = `${rel}.md`;
  }
  // Verifica se o arquivo está mesmo dentro de wiki/.
  const abs = path.resolve(kbAbs, rel);
  const wikiAbs = path.resolve(kbAbs, 'wiki');
  const relative = path.relative(wikiAbs, abs);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  const built = await buildWikiGraph(kbAbs);
  const meta = built.pages.find((page) => page.path === rel);
  if (!meta) {
    return null;
  }
  return {
    ...meta,
    body: built.bodies.get(rel) ?? '',
    backlinks: built.backlinks.get(rel) ?? [],
    outbound: built.outbound.get(rel) ?? [],
  };
}

/**
 * Resolve uma referência vinda do webview/árvore para o caminho de uma página:
 * aceita caminho relativo (`wiki/...`) e, como fallback, título ou slug.
 */
export async function resolvePagePath(kbPath: string, input: string): Promise<string | null> {
  const kbAbs = path.resolve(kbPath);
  const raw = toPosix(String(input ?? '')).trim();
  if (!raw) {
    return null;
  }
  if (isSafeRelPath(raw)) {
    const rel = cleanRelPath(raw);
    const candidates = rel.endsWith('.md') ? [rel] : [`${rel}.md`];
    if (!rel.startsWith('wiki/')) {
      candidates.push(`wiki/${rel}.md`);
    }
    candidates.push(`wiki/${rel}`);
    for (const candidate of candidates) {
      if (!candidate.startsWith('wiki/') || !candidate.endsWith('.md') || !isSafeRelPath(candidate)) {
        continue;
      }
      const abs = path.resolve(kbAbs, candidate);
      const relative = path.relative(path.resolve(kbAbs, 'wiki'), abs);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        continue;
      }
      try {
        const stat = await fs.stat(abs);
        if (stat.isFile()) {
          return candidate;
        }
      } catch {
        // tenta próximo candidato
      }
    }
  }
  const pages = await loadPages(kbAbs);
  const maps = buildResolver(pages);
  const resolved = resolveLinkTarget(raw.replace(/^wiki\//, '').replace(/\.md$/i, ''), maps);
  return resolved;
}
