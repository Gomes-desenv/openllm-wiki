/**
 * Validação e normalização das respostas do modelo (lotes e síntese).
 * Converte ids [F#] em caminhos reais, descarta campos inválidos, limita
 * tamanhos e aplica valores padrão determinísticos.
 */

import type {
  DataTable,
  DigestContribution,
  DigestSourceSummary,
  NormalizedBatchDigest,
  NormalizedRelation,
  RawSynthesis,
  RelationType,
  SynthesisResult,
  SynthesisTheme,
} from '../types';
import { isRecord, stripCodeFences } from '../util/json';
import { normalizeTitle, slugify } from '../util/slug';
import { collapseWhitespace, firstSentence, stripMarkdownInline, truncateText } from '../util/text';

export const RELATION_TYPES: readonly RelationType[] = [
  'depends_on',
  'uses',
  'implements',
  'contains',
  'part_of',
  'calls',
  'documents',
  'relates_to',
  'contradicts',
  'derives_from',
  'supports',
];

const RELATION_TYPE_SET: ReadonlySet<string> = new Set(RELATION_TYPES);

// Tetos de segurança contra respostas descontroladas; não devem cortar conteúdo útil.
export const MAX_KEY_POINTS = 40;
export const MAX_DETAILS = 40;
const MAX_TABLES = 10;
const MAX_TABLE_COLUMNS = 12;
const MAX_TABLE_ROWS = 80;
const MAX_TABLE_CELL = 240;

function tableCell(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return cleanString(value, MAX_TABLE_CELL);
}

/** Normaliza "data_tables"; aceita linhas como listas ou como objetos coluna→valor. */
export function normalizeDataTables(value: unknown): DataTable[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const tables: DataTable[] = [];
  for (const entry of value) {
    if (tables.length >= MAX_TABLES) {
      break;
    }
    if (!isRecord(entry) || !Array.isArray(entry.rows)) {
      continue;
    }
    let columns = Array.isArray(entry.columns) ? entry.columns.map(tableCell).slice(0, MAX_TABLE_COLUMNS) : [];
    if (columns.length === 0) {
      const firstObject = entry.rows.find(isRecord);
      columns = firstObject ? Object.keys(firstObject).map((key) => tableCell(key)).slice(0, MAX_TABLE_COLUMNS) : [];
    }
    if (columns.length === 0 || columns.every((c) => !c)) {
      continue;
    }
    const rows: string[][] = [];
    for (const row of entry.rows) {
      if (rows.length >= MAX_TABLE_ROWS) {
        break;
      }
      let cells: string[];
      if (Array.isArray(row)) {
        cells = row.slice(0, columns.length).map(tableCell);
      } else if (isRecord(row)) {
        cells = columns.map((column) => tableCell(row[column]));
      } else {
        continue;
      }
      while (cells.length < columns.length) {
        cells.push('');
      }
      if (cells.some((c) => c)) {
        rows.push(cells);
      }
    }
    if (rows.length === 0) {
      continue;
    }
    tables.push({ title: cleanString(entry.title ?? entry.name, LIMITS.title) || 'Dados', columns, rows });
  }
  return tables;
}

const LIMITS = {
  title: 140,
  name: 120,
  summary: 900,
  description: 2400,
  detail: 600,
  keyPoint: 400,
  relationDescription: 600,
  contradictionDescription: 1200,
  question: 320,
  about: 200,
  complexity: 120,
};

export interface BatchFileRef {
  id: string;
  path: string;
}

export interface NormalizeBatchResult {
  digest: NormalizedBatchDigest;
  warnings: string[];
}

/** Texto simples: colapsa espaços e limita o tamanho. */
function cleanString(value: unknown, maxLength: number): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== 'string') {
    return '';
  }
  return truncateText(collapseWhitespace(value), maxLength);
}

/** Markdown de páginas: preserva quebras de linha, remove cercas externas e limita. */
export function cleanMarkdown(value: unknown, maxLength = 24000): string {
  if (typeof value !== 'string') {
    return '';
  }
  let text = stripCodeFences(value).replace(/\r\n?/g, '\n').trim();
  // Remove HTML perigoso que não deve existir no Markdown gerado.
  text = text.replace(/<\s*\/?\s*(script|iframe|object|embed|style|link|meta)\b[^>]*>/gi, '');
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength).trimEnd()}\n…`;
  }
  return text;
}

function cleanStringList(value: unknown, maxItems: number, maxLength: number): string[] {
  const items: string[] = [];
  const push = (entry: unknown): void => {
    const text = cleanString(entry, maxLength);
    if (text) {
      items.push(text);
    }
  };
  if (typeof value === 'string') {
    push(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) {
      if (items.length >= maxItems) {
        break;
      }
      if (typeof entry === 'string' || typeof entry === 'number') {
        push(entry);
      } else if (isRecord(entry)) {
        push(entry.text ?? entry.description ?? entry.name);
      }
    }
  }
  return items;
}

/** Converte um id vindo do modelo ("F1", "[F1]", "f1", "[F01]") para a forma canônica F1. */
export function canonicalSourceId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  const raw = String(value).trim().replace(/^\[+|\]+$/g, '').trim();
  const match = /^f?\s*0*(\d+)$/i.exec(raw);
  if (match) {
    return `F${Number(match[1])}`;
  }
  return null;
}

/** Resolve ids de fonte para caminhos reais do lote (aceita também o caminho direto). */
export function resolveSourceIds(
  values: unknown,
  idToPath: ReadonlyMap<string, string>,
  knownPaths: ReadonlySet<string>
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const rawList = Array.isArray(values) ? values : values === undefined || values === null ? [] : [values];
  for (const value of rawList) {
    let path: string | null = null;
    if (typeof value === 'string' && knownPaths.has(value.trim())) {
      path = value.trim();
    } else {
      const canonical = canonicalSourceId(value);
      if (canonical && idToPath.has(canonical)) {
        path = idToPath.get(canonical) ?? null;
      }
    }
    if (path && !seen.has(path)) {
      seen.add(path);
      result.push(path);
    }
  }
  return result;
}

function normalizeKind(value: unknown, fallback: 'entity' | 'concept'): 'entity' | 'concept' {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'concept' || lower === 'concepts' || lower === 'conceito' || lower === 'conceitos') {
      return 'concept';
    }
    if (lower === 'entity' || lower === 'entities' || lower === 'entidade' || lower === 'entidades') {
      return 'entity';
    }
  }
  return fallback;
}

/** Normaliza um tipo de relação; desconhecidos viram "relates_to". */
export function normalizeRelationType(value: unknown): RelationType {
  if (typeof value !== 'string') {
    return 'relates_to';
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z_]/g, '');
  return RELATION_TYPE_SET.has(normalized) ? (normalized as RelationType) : 'relates_to';
}

function normalizeImportance(value: unknown): number {
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(num)) {
    return 3;
  }
  return Math.min(5, Math.max(1, Math.round(num)));
}

function fallbackTitleForPath(filePath: string): string {
  const base = filePath.split('/').pop() ?? filePath;
  return truncateText(base.replace(/\.[^.]+$/, '') || base, LIMITS.title);
}

function cleanKind(value: unknown, fallback: string): string {
  const text = cleanString(value, 48);
  return text || fallback;
}

/**
 * Normaliza a resposta bruta de um lote. Nunca lança exceção para campos
 * ausentes: devolve listas vazias e registra avisos.
 */
export function normalizeBatchDigest(raw: unknown, batchFiles: BatchFileRef[]): NormalizeBatchResult {
  const warnings: string[] = [];
  const digest: NormalizedBatchDigest = {
    files: batchFiles.map((file) => file.path),
    sources: [],
    entities: [],
    concepts: [],
    relations: [],
    contradictions: [],
    openQuestions: [],
  };
  if (!isRecord(raw)) {
    warnings.push('A resposta do modelo não é um objeto JSON; o lote foi tratado como vazio.');
    digest.sources = batchFiles.map((file) => ({
      path: file.path,
      title: fallbackTitleForPath(file.path),
      summary: '',
      keyPoints: [],
      importance: 3,
      entities: [],
      concepts: [],
    }));
    return { digest, warnings };
  }

  const idToPath = new Map<string, string>();
  const knownPaths = new Set<string>(batchFiles.map((file) => file.path));
  const allBatchPaths = batchFiles.map((file) => file.path);
  for (const file of batchFiles) {
    idToPath.set(canonicalSourceId(file.id) ?? file.id.toUpperCase(), file.path);
  }
  const resolveWithDefault = (values: unknown): string[] => {
    const resolved = resolveSourceIds(values, idToPath, knownPaths);
    return resolved.length > 0 ? resolved : allBatchPaths.slice();
  };

  // ---- sources ----
  const sourceByPath = new Map<string, DigestSourceSummary>();
  const rawSources = Array.isArray((raw as RawSynthesis & { sources?: unknown }).sources) ? (raw as { sources: unknown[] }).sources : [];
  for (const item of rawSources) {
    if (!isRecord(item)) {
      continue;
    }
    const id = canonicalSourceId(item.id ?? item.file ?? item.ref);
    const path = id ? idToPath.get(id) : undefined;
    if (!path) {
      continue;
    }
    if (sourceByPath.has(path)) {
      continue;
    }
    const keyPoints = cleanStringList(item.key_points, MAX_KEY_POINTS, LIMITS.keyPoint);
    const dataTables = normalizeDataTables(item.data_tables ?? item.dataTables);
    const summary = cleanString(item.summary ?? item.description, LIMITS.summary);
    sourceByPath.set(path, {
      path,
      title: cleanString(item.title, LIMITS.title) || fallbackTitleForPath(path),
      summary,
      keyPoints,
      ...(dataTables.length > 0 ? { dataTables } : {}),
      importance: normalizeImportance(item.importance),
      entities: [],
      concepts: [],
    });
  }
  // Garante um resumo para cada arquivo do lote, na ordem do lote.
  digest.sources = batchFiles.map((file) => {
    const existing = sourceByPath.get(file.path);
    if (existing) {
      return existing;
    }
    return {
      path: file.path,
      title: fallbackTitleForPath(file.path),
      summary: '',
      keyPoints: [],
      importance: 3,
      entities: [],
      concepts: [],
    };
  });

  // ---- contribuições (entities / concepts) ----
  const normalizeContributions = (value: unknown, fallbackKind: string, category: 'entity' | 'concept'): DigestContribution[] => {
    const list: DigestContribution[] = [];
    if (!Array.isArray(value)) {
      return list;
    }
    for (const item of value) {
      if (!isRecord(item)) {
        continue;
      }
      const name = cleanString(item.name ?? item.title, LIMITS.name);
      if (!name) {
        continue;
      }
      const sources = resolveWithDefault(item.sources);
      const details: DigestContribution['details'] = [];
      const rawDetails = item.details;
      const detailEntries: unknown[] = Array.isArray(rawDetails) ? rawDetails : rawDetails === undefined || rawDetails === null ? [] : [rawDetails];
      for (const entry of detailEntries) {
        if (details.length >= MAX_DETAILS) {
          break;
        }
        if (typeof entry === 'string' || typeof entry === 'number') {
          const text = cleanString(entry, LIMITS.detail);
          if (text) {
            details.push({ text, sources: sources.slice() });
          }
        } else if (isRecord(entry)) {
          const text = cleanString(entry.text ?? entry.description ?? entry.detail, LIMITS.detail);
          if (text) {
            details.push({ text, sources: resolveWithDefault(entry.sources) });
          }
        }
      }
      const description = cleanString(item.description, LIMITS.description);
      list.push({
        name,
        kind: cleanKind(item.kind, fallbackKind),
        description,
        details,
        sources,
      });
      void category;
    }
    return list;
  };

  digest.entities = normalizeContributions(raw.entities, 'entidade', 'entity');
  digest.concepts = normalizeContributions(raw.concepts, 'conceito', 'concept');

  // Nomes disponíveis no lote (para validar pontas de relações).
  const knownNames = new Map<string, 'entity' | 'concept'>();
  for (const entity of digest.entities) {
    knownNames.set(normalizeTitle(entity.name), 'entity');
  }
  for (const concept of digest.concepts) {
    if (!knownNames.has(normalizeTitle(concept.name))) {
      knownNames.set(normalizeTitle(concept.name), 'concept');
    }
  }

  // ---- relations ----
  const relationSeen = new Set<string>();
  if (Array.isArray(raw.relations)) {
    for (const item of raw.relations) {
      if (!isRecord(item)) {
        continue;
      }
      const from = cleanString(item.from ?? item.source, LIMITS.name);
      const to = cleanString(item.to ?? item.target, LIMITS.name);
      if (!from || !to) {
        continue;
      }
      const fromKey = normalizeTitle(from);
      const toKey = normalizeTitle(to);
      const fromKnown = knownNames.get(fromKey);
      const toKnown = knownNames.get(toKey);
      if (!fromKnown || !toKnown) {
        warnings.push(`Relação ignorada (${from} → ${to}): ponta não existe no lote.`);
        continue;
      }
      if (fromKey === toKey) {
        continue;
      }
      const type = normalizeRelationType(item.type);
      const description = cleanString(item.description, LIMITS.relationDescription);
      const sources = resolveWithDefault(item.sources);
      const dedupeKey = `${fromKey}|${toKey}|${type}|${normalizeTitle(description)}`;
      if (relationSeen.has(dedupeKey)) {
        continue;
      }
      relationSeen.add(dedupeKey);
      const relation: NormalizedRelation = {
        from,
        fromKind: normalizeKind(item.from_kind, fromKnown),
        to,
        toKind: normalizeKind(item.to_kind, toKnown),
        type,
        description,
        sources,
      };
      digest.relations.push(relation);
    }
  }

  // ---- contradictions ----
  const contradictionSeen = new Set<string>();
  if (Array.isArray(raw.contradictions)) {
    for (const item of raw.contradictions) {
      if (!isRecord(item) || digest.contradictions.length >= 10) {
        continue;
      }
      const about = cleanString(item.about ?? item.topic, LIMITS.about);
      const description = cleanString(item.description, LIMITS.contradictionDescription);
      if (!about || !description) {
        continue;
      }
      const key = `${normalizeTitle(about)}|${normalizeTitle(description)}`;
      if (contradictionSeen.has(key)) {
        continue;
      }
      contradictionSeen.add(key);
      digest.contradictions.push({ about, description, sources: resolveWithDefault(item.sources) });
    }
  }

  // ---- open questions ----
  const questionSeen = new Set<string>();
  if (Array.isArray(raw.open_questions)) {
    for (const item of raw.open_questions) {
      if (digest.openQuestions.length >= 8) {
        break;
      }
      const text = cleanString(item, LIMITS.question);
      const key = normalizeTitle(text);
      if (text && !questionSeen.has(key)) {
        questionSeen.add(key);
        digest.openQuestions.push(text);
      }
    }
  }

  return { digest, warnings };
}

/** Normaliza a resposta bruta da síntese geral. */
export function normalizeSynthesis(raw: unknown, fallbackQuestions: string[] = []): { synthesis: SynthesisResult; warnings: string[] } {
  const warnings: string[] = [];
  const data: RawSynthesis = isRecord(raw) ? (raw as RawSynthesis) : {};
  if (!isRecord(raw)) {
    warnings.push('A resposta da síntese não é um objeto JSON.');
  }
  const overviewMarkdown = cleanMarkdown(data.overview_markdown, 60000);
  if (!overviewMarkdown) {
    warnings.push('A síntese não trouxe overview_markdown.');
  }

  const themes: SynthesisTheme[] = [];
  const usedTitles = new Set<string>();
  const rawThemes = Array.isArray(data.themes) ? data.themes : [];
  if (rawThemes.length > 5) {
    warnings.push(`A síntese trouxe ${rawThemes.length} temas; apenas os 5 primeiros foram mantidos.`);
  }
  for (const item of rawThemes) {
    if (themes.length >= 5) {
      break;
    }
    if (!isRecord(item)) {
      continue;
    }
    const markdown = cleanMarkdown(item.markdown, 24000);
    if (!markdown) {
      continue;
    }
    let title = cleanString(item.title ?? (item as { name?: unknown }).name, LIMITS.title) || `Tema ${themes.length + 1}`;
    // Títulos únicos entre temas.
    if (usedTitles.has(normalizeTitle(title))) {
      let counter = 2;
      while (usedTitles.has(normalizeTitle(`${title} (${counter})`))) {
        counter += 1;
      }
      title = `${title} (${counter})`;
    }
    usedTitles.add(normalizeTitle(title));
    const summary = cleanString(item.summary, LIMITS.summary) || firstSentence(markdown);
    themes.push({ title, summary, markdown });
  }
  if (rawThemes.length > 0 && themes.length < 2) {
    warnings.push('A síntese trouxe menos de 2 temas válidos.');
  }

  const cleanList = (value: unknown, maxItems: number): string[] => {
    const seen = new Set<string>();
    const result: string[] = [];
    clearList: {
      if (!Array.isArray(value)) {
        break clearList;
      }
      for (const entry of value) {
        if (result.length >= maxItems) {
          break;
        }
        const text = cleanString(entry, LIMITS.question);
        const key = normalizeTitle(text);
        if (text && !seen.has(key)) {
          seen.add(key);
          result.push(text);
        }
      }
    }
    return result;
  };

  const keyFindings = cleanList(data.key_findings, 6);
  const risks = cleanList(data.risks, 8);
  const openQuestions = cleanList(data.open_questions, 10);
  let suggestedQuestions = cleanList(data.suggested_questions, 5);
  if (suggestedQuestions.length < 3) {
    for (const fallback of fallbackQuestions) {
      if (suggestedQuestions.length >= 3) {
        break;
      }
      const text = cleanString(fallback, LIMITS.question);
      if (text && !suggestedQuestions.some((q) => normalizeTitle(q) === normalizeTitle(text))) {
        suggestedQuestions.push(text);
      }
    }
  }
  suggestedQuestions = suggestedQuestions.slice(0, 5);

  return {
    synthesis: {
      overviewMarkdown,
      themes,
      keyFindings,
      risks,
      openQuestions,
      suggestedQuestions,
    },
    warnings,
  };
}

/**
 * Sanitiza [[wikilinks]] em Markdown: só permanecem links para títulos válidos
 * (normalizados por título ou slug); os demais viram texto simples.
 */
export function sanitizeWikilinks(
  markdown: string,
  validTitles: Iterable<string>
): { markdown: string; removed: string[] } {
  const byTitle = new Map<string, string>();
  const bySlug = new Map<string, string>();
  for (const title of validTitles) {
    const trimmed = String(title ?? '').trim();
    if (!trimmed) {
      continue;
    }
    if (!byTitle.has(normalizeTitle(trimmed))) {
      byTitle.set(normalizeTitle(trimmed), trimmed);
    }
    const slug = slugify(trimmed);
    if (!bySlug.has(slug)) {
      bySlug.set(slug, trimmed);
    }
  }
  const removed: string[] = [];
  const output = String(markdown ?? '').replace(/\[\[([^\[\]\n]+?)\]\]/g, (match, inner: string) => {
    const pipeIndex = inner.indexOf('|');
    const alias = pipeIndex >= 0 ? inner.slice(pipeIndex + 1).trim() : '';
    const beforePipe = pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner;
    const hashIndex = beforePipe.indexOf('#');
    const anchor = hashIndex >= 0 ? beforePipe.slice(hashIndex + 1).trim() : '';
    const target = (hashIndex >= 0 ? beforePipe.slice(0, hashIndex) : beforePipe).trim();
    if (!target) {
      // [[#âncora]] local: preserva.
      return match;
    }
    const canonical = byTitle.get(normalizeTitle(target)) ?? bySlug.get(slugify(target));
    if (!canonical) {
      removed.push(target);
      const plain = alias || target;
      return plain;
    }
    const anchorPart = anchor ? `#${anchor}` : '';
    const aliasPart = alias ? `|${alias}` : '';
    return `[[${canonical}${anchorPart}${aliasPart}]]`;
  });
  return { markdown: output, removed };
}

/** Extrai título de um wikilink ou texto simples. */
export function plainText(value: string): string {
  return stripMarkdownInline(value);
}
