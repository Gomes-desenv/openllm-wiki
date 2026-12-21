/**
 * Busca complementar nos arquivos do projeto (usada quando a wiki não cobre a
 * pergunta). Não executa nada: lê os arquivos atuais da pasta de origem pelo
 * scanner (mesmas exclusões de segredos, binários e globs) ou, se a origem não
 * estiver acessível, os retratos textuais em `raw/sources/`. Devolve trechos com
 * arquivo e intervalo de linhas, seguindo um salto de definições chamadas.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { FileGroup, ScanOptions } from '../types';
import { normalizeForSearch } from '../util/slug';
import { tokenize } from '../util/tokens';
import { resolveInside } from '../util/paths';
import { readManifest } from './rawStore';
import { scanFolder } from './scanner';

export type EvidenceKind = 'doc' | 'code' | 'test' | 'config' | 'data' | 'other';

export interface CodeEvidence {
  path: string;
  startLine: number;
  endLine: number;
  kind: EvidenceKind;
  /** `match`: casa com a pergunta; `definition`: definição chamada por um trecho encontrado. */
  reason: 'match' | 'definition';
  score: number;
  text: string;
}

export interface CodeSearchResult {
  origin: 'source' | 'raw';
  filesSearched: number;
  snippets: CodeEvidence[];
  truncated: boolean;
}

export interface CodeSearchLimits {
  windowLines: number;
  maxSnippets: number;
  maxChars: number;
  maxDefinitionSnippets: number;
}

export const CODE_SEARCH_DEFAULTS: CodeSearchLimits = {
  windowLines: 40,
  maxSnippets: 10,
  maxChars: 24_000,
  maxDefinitionSnippets: 4,
};

export interface SearchFile {
  path: string;
  group: FileGroup;
  content: string;
}

export interface SearchProjectParams {
  kbPath: string;
  question: string;
  scanOptions?: Partial<ScanOptions>;
  limits?: Partial<CodeSearchLimits>;
}

/**
 * Vocabulário de perguntas em português → termos comuns em código. Mantido
 * pequeno de propósito: só cobre lacunas frequentes entre a pergunta e o código.
 */
const QUERY_SYNONYMS: Record<string, string[]> = {
  custa: ['preco', 'price', 'valor', 'custo'],
  custo: ['preco', 'price', 'valor'],
  preco: ['price', 'valor'],
  valor: ['preco', 'price', 'total'],
  erro: ['error', 'throw', 'exception', 'raise'],
  erros: ['error', 'throw', 'exception', 'raise'],
  falha: ['error', 'throw', 'exception', 'fail'],
  quebrou: ['error', 'throw', 'exception'],
  tela: ['screen', 'view', 'page', 'component', 'template', 'form'],
  telas: ['screen', 'view', 'page', 'component', 'template'],
  botao: ['button', 'onclick', 'click'],
  campo: ['field', 'input'],
  campos: ['field', 'input'],
  usuario: ['user'],
  cliente: ['customer', 'client'],
  pedido: ['order'],
  pagamento: ['payment', 'pagar'],
  pagar: ['payment', 'pagamento'],
  cancelar: ['cancel', 'cancelamento'],
  criar: ['create', 'new', 'add'],
  cria: ['create', 'criar'],
  agendamento: ['schedule', 'cron', 'job'],
  agendar: ['schedule', 'cron', 'job'],
  configurar: ['config', 'settings', 'setup'],
  configuracao: ['config', 'settings'],
  executar: ['run', 'start', 'main', 'cli'],
  rodar: ['run', 'start', 'main', 'cli'],
  instalar: ['install', 'setup'],
  frete: ['entrega', 'shipping'],
  desconto: ['discount', 'promocao'],
};

const TEST_PATH = /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py)$/i;
const DEFINITION_PATTERNS: RegExp[] = [
  /\b(?:function|def|class|interface|type|enum|func|fn)\s+([A-Za-z_$][\w$]*)/g,
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g,
  /^\s*(?:export\s+)?(?:public|private|protected|static|async|\s)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*[:{]/gm,
];
const CALL_PATTERN = /\b([A-Za-z_$][\w$]{2,})\s*\(/g;
const CALL_IGNORE = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'require', 'import', 'super', 'console', 'print', 'len', 'str', 'int', 'map', 'filter', 'push', 'Error', 'Number', 'String', 'Math']);

export function evidenceKind(filePath: string, group: FileGroup): EvidenceKind {
  if (TEST_PATH.test(filePath)) {
    return 'test';
  }
  return group;
}

/** Divide identificadores (camelCase, snake_case) e normaliza acentos. */
export function codeTokens(text: string): string[] {
  const split = String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return tokenize(split, false).filter((token) => token.length >= 2);
}

/** Termos de busca da pergunta, com sinônimos de peso menor. */
export function queryTerms(question: string): Map<string, number> {
  const terms = new Map<string, number>();
  for (const token of tokenize(question)) {
    terms.set(token, Math.max(terms.get(token) ?? 0, 3));
    for (const synonym of QUERY_SYNONYMS[token] ?? []) {
      terms.set(synonym, Math.max(terms.get(synonym) ?? 0, 1.5));
    }
  }
  // Identificadores literais citados na pergunta (ex.: ESTOQUE_INSUFICIENTE, criarPedido).
  for (const match of String(question ?? '').matchAll(/[A-Za-z_][\w]*[_A-Z][\w]*/g)) {
    const literal = normalizeForSearch(match[0]);
    if (literal.length >= 3) {
      terms.set(`=${literal}`, 6);
    }
  }
  return terms;
}

function termScore(tokens: readonly string[], lowerText: string, terms: Map<string, number>): { score: number; distinct: number } {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  let score = 0;
  let distinct = 0;
  for (const [term, weight] of terms) {
    let hits = 0;
    if (term.startsWith('=')) {
      hits = lowerText.split(term.slice(1)).length - 1;
    } else {
      hits = counts.get(term) ?? 0;
      if (hits === 0 && term.length >= 5) {
        // Prefixo comum (ex.: "pagamento" ~ "pagamentos", "reserva" ~ "reservar").
        const stem = term.slice(0, Math.max(5, term.length - 2));
        for (const [token, count] of counts) {
          if (token.startsWith(stem)) {
            hits += count;
          }
        }
        hits = Math.min(hits, 2) * 0.6;
      }
    }
    if (hits > 0) {
      distinct += 1;
      score += weight * Math.min(1 + Math.log2(1 + hits), 4);
    }
  }
  return { score, distinct };
}

interface Window {
  file: SearchFile;
  kind: EvidenceKind;
  start: number;
  end: number;
  score: number;
}

function windowsFor(file: SearchFile, windowLines: number): Array<{ start: number; end: number; text: string }> {
  const lines = file.content.replace(/\r\n?/g, '\n').split('\n');
  const step = Math.max(1, Math.floor(windowLines / 2));
  const result: Array<{ start: number; end: number; text: string }> = [];
  for (let start = 0; start < lines.length; start += step) {
    const end = Math.min(lines.length, start + windowLines);
    result.push({ start: start + 1, end, text: lines.slice(start, end).join('\n') });
    if (end >= lines.length) {
      break;
    }
  }
  return result;
}

function sliceLines(content: string, start: number, end: number): string {
  return content.replace(/\r\n?/g, '\n').split('\n').slice(start - 1, end).join('\n');
}

function overlaps(a: { path: string; start: number; end: number }, b: { path: string; startLine: number; endLine: number }): boolean {
  return a.path === b.path && a.start <= b.endLine && b.startLine <= a.end;
}

function definitionsIn(content: string): Map<string, number> {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const found = new Map<string, number>();
  lines.forEach((line, index) => {
    for (const pattern of DEFINITION_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of line.matchAll(pattern)) {
        const name = match[1];
        if (name && !CALL_IGNORE.has(name) && !found.has(name)) {
          found.set(name, index + 1);
        }
      }
    }
  });
  return found;
}

/** Busca pura sobre uma lista de arquivos (testável sem disco). */
export function searchFiles(files: readonly SearchFile[], question: string, limits: Partial<CodeSearchLimits> = {}): { snippets: CodeEvidence[]; truncated: boolean } {
  const opts = { ...CODE_SEARCH_DEFAULTS, ...limits };
  const terms = queryTerms(question);
  if (terms.size === 0) {
    return { snippets: [], truncated: false };
  }
  const minDistinct = terms.size > 2 ? 2 : 1;
  const candidates: Window[] = [];
  for (const file of files) {
    const kind = evidenceKind(file.path, file.group);
    const pathTokens = codeTokens(file.path);
    for (const window of windowsFor(file, opts.windowLines)) {
      const lower = normalizeForSearch(window.text);
      const tokens = codeTokens(window.text);
      const { score, distinct } = termScore([...tokens, ...pathTokens], lower, terms);
      if (score <= 0 || distinct < Math.min(minDistinct, terms.size)) {
        continue;
      }
      const kindBoost = kind === 'code' ? 1.15 : kind === 'doc' ? 1.1 : kind === 'test' ? 1.0 : 0.85;
      candidates.push({ file, kind, start: window.start, end: window.end, score: score * kindBoost * (1 + distinct * 0.15) });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path) || a.start - b.start);

  const snippets: CodeEvidence[] = [];
  let chars = 0;
  let truncated = false;
  const push = (item: CodeEvidence): boolean => {
    if (snippets.length >= opts.maxSnippets || chars + item.text.length > opts.maxChars) {
      truncated = true;
      return false;
    }
    snippets.push(item);
    chars += item.text.length;
    return true;
  };

  const matchBudget = Math.max(1, opts.maxSnippets - opts.maxDefinitionSnippets);
  for (const candidate of candidates) {
    if (snippets.length >= matchBudget) {
      truncated = truncated || candidates.length > snippets.length;
      break;
    }
    if (snippets.some((existing) => overlaps({ path: candidate.file.path, start: candidate.start, end: candidate.end }, existing))) {
      continue;
    }
    push({
      path: candidate.file.path,
      startLine: candidate.start,
      endLine: candidate.end,
      kind: candidate.kind,
      reason: 'match',
      score: Math.round(candidate.score * 100) / 100,
      text: sliceLines(candidate.file.content, candidate.start, candidate.end),
    });
  }

  // Um salto: funções/classes chamadas nos trechos encontrados e definidas em outros arquivos.
  const called = new Set<string>();
  for (const snippet of snippets) {
    for (const match of snippet.text.matchAll(CALL_PATTERN)) {
      if (!CALL_IGNORE.has(match[1])) {
        called.add(match[1]);
      }
    }
  }
  let definitions = 0;
  if (called.size > 0) {
    for (const file of files) {
      if (definitions >= opts.maxDefinitionSnippets) {
        break;
      }
      const kind = evidenceKind(file.path, file.group);
      if (kind === 'test' || kind === 'data') {
        continue;
      }
      for (const [name, line] of definitionsIn(file.content)) {
        if (definitions >= opts.maxDefinitionSnippets) {
          break;
        }
        if (!called.has(name)) {
          continue;
        }
        const start = line;
        const end = Math.min(file.content.split('\n').length, line + Math.floor(opts.windowLines / 2));
        if (snippets.some((existing) => overlaps({ path: file.path, start, end }, existing))) {
          continue;
        }
        if (push({ path: file.path, startLine: start, endLine: end, kind, reason: 'definition', score: 0, text: sliceLines(file.content, start, end) })) {
          definitions += 1;
        }
      }
    }
  }
  return { snippets, truncated };
}

async function rawSnapshotFiles(kbAbs: string): Promise<SearchFile[]> {
  const manifest = await readManifest(kbAbs);
  const files: SearchFile[] = [];
  for (const entry of manifest?.files ?? []) {
    const abs = resolveInside(kbAbs, entry.rawPath, path);
    if (!abs || !entry.rawPath.startsWith('raw/sources/')) {
      continue;
    }
    try {
      files.push({ path: entry.path, group: entry.group, content: await fs.readFile(abs, 'utf8') });
    } catch {
      // Retrato ausente: segue com os demais.
    }
  }
  return files;
}

/**
 * Busca nos arquivos atuais da pasta de origem da wiki; cai para `raw/sources/`
 * quando a origem não existe mais neste computador.
 */
export async function searchProjectFiles(params: SearchProjectParams): Promise<CodeSearchResult> {
  const kbAbs = path.resolve(params.kbPath);
  const manifest = await readManifest(kbAbs);
  let files: SearchFile[] | null = null;
  let origin: CodeSearchResult['origin'] = 'raw';
  const sourceRoot = manifest?.sourceRoot;
  if (sourceRoot && path.isAbsolute(sourceRoot)) {
    try {
      if ((await fs.stat(sourceRoot)).isDirectory()) {
        const scan = await scanFolder(sourceRoot, {
          ...params.scanOptions,
          wikiFolderName: path.basename(kbAbs),
          excludeAbsPath: kbAbs,
        });
        files = scan.files.map((file) => ({ path: file.path, group: file.group, content: file.content }));
        origin = 'source';
      }
    } catch {
      files = null;
    }
  }
  if (!files) {
    files = await rawSnapshotFiles(kbAbs);
  }
  const { snippets, truncated } = searchFiles(files, params.question, params.limits);
  return { origin, filesSearched: files.length, snippets, truncated };
}

/** Lista determinística de evidências para anexar à resposta salva. */
export function formatEvidenceList(snippets: readonly CodeEvidence[], language: 'pt-BR' | 'en' | 'es' = 'pt-BR'): string {
  if (snippets.length === 0) {
    return '';
  }
  const heading = language === 'en' ? 'Evidence in project files' : language === 'es' ? 'Evidencias en los archivos' : 'Evidências nos arquivos do projeto';
  const kindLabel: Record<EvidenceKind, string> = { doc: 'doc', code: 'código', test: 'teste', config: 'config', data: 'dados', other: 'outro' };
  const lines = snippets.map((snippet) => `- \`${snippet.path}:${snippet.startLine}-${snippet.endLine}\` (${kindLabel[snippet.kind]})`);
  return [`## ${heading}`, '', ...lines].join('\n');
}
