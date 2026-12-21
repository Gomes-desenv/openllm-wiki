/**
 * Integração de respostas na wiki: em vez de criar uma página solta em
 * `wiki/queries/`, o modelo indica em quais páginas existentes (e seções) o
 * conhecimento novo deve entrar. As edições são aplicadas de forma
 * determinística, revisadas como diff e gravadas só após aprovação, com uma
 * versão salva antes.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { AskEvidenceRef, AskSourceRef, LlmProvider, OutputLanguage, PageType } from '../types';
import { extractJson, isRecord } from '../util/json';
import { slugify } from '../util/slug';
import { collapseWhitespace, isoDate, isoDateTime, truncateText } from '../util/text';
import { assertSafeWikiPath } from '../util/safeWikiPath';
import { derivePage, loadPages, parseFrontmatter, recomputeGraph, type ParsedPage } from './graph';
import { sanitizeWikilinks } from './normalize';
import { patchState, readState } from './state';
import { appendLogEntry, composePageFile, regenerateIndex } from './writer';

const MAX_CANDIDATES = 5;
const MAX_EDITS = 4;
const MAX_EDIT_CHARS = 6000;
const CANDIDATE_BODY_CHARS = 3500;
const NEW_PAGE_FOLDERS: Partial<Record<PageType, string>> = { entity: 'entities', concept: 'concepts', synthesis: 'synthesis' };
const EXCLUDED_TYPES = new Set<PageType>(['index', 'log', 'query']);
const TRAILING_SECTION = /^(fontes|sources|fuentes|refer[eê]ncias|references|p[aá]ginas consultadas|consulted pages|veja tamb[eé]m|see also|v[eé]ase tambi[eé]n)$/i;

export interface IntegrationEdit {
  path: string;
  heading: string;
  mode: 'append' | 'replace' | 'new';
  content: string;
}

export interface IntegrationNewPage {
  type: PageType;
  title: string;
  summary: string;
  content: string;
}

export interface IntegrationPlan {
  edits: IntegrationEdit[];
  newPage: IntegrationNewPage | null;
  note: string;
}

export interface PreparedIntegration {
  /** Conteúdo anterior de cada arquivo tocado (`undefined` = arquivo novo). */
  before: Map<string, string>;
  after: Map<string, string>;
  note: string;
  evidencePaths: string[];
}

function normalizeHeading(value: string): string {
  return collapseWhitespace(value.replace(/[#*_`]/g, ''))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function sectionHeadings(body: string): string[] {
  return [...body.matchAll(/^##\s+(.+?)\s*#*\s*$/gm)].map((match) => match[1].trim());
}

/** Insere ou substitui uma seção `## heading` no corpo Markdown. */
export function upsertSection(body: string, heading: string, content: string, mode: IntegrationEdit['mode']): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const target = normalizeHeading(heading);
  const isBoundary = (line: string): boolean => /^#{1,2}\s/.test(line);
  const start = lines.findIndex((line) => /^##\s/.test(line) && normalizeHeading(line.replace(/^##\s+/, '')) === target);
  const block = content.trim();
  if (start >= 0 && mode !== 'new') {
    let end = start + 1;
    while (end < lines.length && !isBoundary(lines[end])) end += 1;
    if (mode === 'replace') {
      lines.splice(start + 1, end - start - 1, '', block, '');
    } else {
      let insertAt = end;
      while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt -= 1;
      lines.splice(insertAt, end - insertAt, '', block, '');
    }
  } else if (start >= 0) {
    // Seção já existe com o mesmo título: acrescenta em vez de duplicar o título.
    return upsertSection(body, heading, content, 'append');
  } else {
    let insertAt = lines.length;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const match = /^##\s+(.+?)\s*#*\s*$/.exec(lines[i]);
      if (match && TRAILING_SECTION.test(match[1].trim())) insertAt = i;
      else if (match) break;
    }
    while (insertAt > 0 && lines[insertAt - 1].trim() === '') insertAt -= 1;
    lines.splice(insertAt, 0, '', `## ${collapseWhitespace(heading)}`, '', block, '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Páginas candidatas: consultadas na resposta e as que citam os arquivos das evidências. */
export function selectIntegrationTargets(
  pages: readonly ParsedPage[],
  sources: readonly AskSourceRef[],
  evidencePaths: readonly string[],
): ParsedPage[] {
  const usable = pages.filter((page) => !EXCLUDED_TYPES.has(page.meta.type));
  const byPath = new Map(usable.map((page) => [page.meta.path, page]));
  const scores = new Map<string, number>();
  const bump = (pagePath: string, value: number): void => {
    if (byPath.has(pagePath)) scores.set(pagePath, (scores.get(pagePath) ?? 0) + value);
  };
  sources.forEach((source, index) => bump(source.path, 10 - Math.min(index, 5)));
  const evidence = new Set(evidencePaths.map((p) => normalizePath(p).toLowerCase()));
  for (const page of usable) {
    const hits = page.meta.sources.filter((source) => evidence.has(normalizePath(source).toLowerCase())).length;
    if (hits > 0) bump(page.meta.path, hits * 4 + (page.meta.type === 'source' ? 0 : 1));
  }
  if (scores.size === 0) {
    const overview = usable.find((page) => page.meta.type === 'overview');
    if (overview) scores.set(overview.meta.path, 1);
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_CANDIDATES)
    .map(([pagePath]) => byPath.get(pagePath)!);
}

export function buildIntegrationPrompt(params: {
  language: OutputLanguage;
  question: string;
  answer: string;
  candidates: readonly ParsedPage[];
  titles: readonly string[];
}): { system: string; user: string } {
  const lang = params.language === 'en' ? 'English' : params.language === 'es' ? 'español' : 'português do Brasil';
  const system = [
    'Você mantém uma wiki em Markdown que deve explicar profundamente um sistema: como usar, como funciona, telas, regras, erros e como corrigi-los.',
    'Recebe uma pergunta, a resposta validada e páginas candidatas. Decida ONDE esse conhecimento deve morar na wiki para que a próxima pergunta parecida seja respondida diretamente.',
    'Regras:',
    '- Prefira atualizar páginas existentes. Escolha a página e a seção onde um leitor procuraria essa informação (ex.: preço na página do produto/estoque; erro na página do módulo que o lança).',
    '- Pode distribuir o conhecimento em várias páginas (no máximo 4 edições), cada uma com a parte que lhe pertence. Não copie a resposta inteira em todas.',
    '- mode "append" acrescenta ao fim de uma seção existente; "replace" reescreve uma seção existente (use só para corrigir algo errado ou desatualizado, preservando o que continua válido); "new" cria uma seção nova na página.',
    '- Escreva conteúdo de referência, não uma conversa: sem "Pergunta:", sem "conforme perguntado". Use listas, passo a passo, tabelas curtas quando ajudar.',
    '- Mantenha as citações `arquivo:linha` e marque deduções com "Inferência:". Não invente fatos que não estejam na resposta.',
    '- Use [[Título]] apenas com títulos existentes da lista fornecida (ou o título da nova página).',
    '- Crie newPage só se nenhuma página candidata for um lugar adequado (ex.: um fluxo ou tela que ainda não tem página). Tipos permitidos: entity, concept, synthesis.',
    '- Não repita informação que a página já contém.',
    `Escreva o conteúdo em ${lang}. Responda SOMENTE com JSON válido, sem texto fora dele, no formato:`,
    '{"note":"frase curta explicando onde e por quê","edits":[{"path":"wiki/...md","heading":"Título da seção","mode":"append|replace|new","content":"markdown sem título de nível 1 ou 2"}],"newPage":null}',
    'ou com "newPage":{"type":"concept","title":"...","summary":"uma frase","content":"markdown"}.',
  ].join('\n');
  const candidates = params.candidates
    .map((page) => {
      const headings = sectionHeadings(page.body);
      return [
        `### ${page.meta.path}`,
        `Título: ${page.meta.title} · Tipo: ${page.meta.type}`,
        `Seções: ${headings.length ? headings.map((h) => `"${h}"`).join(', ') : '(nenhuma)'}`,
        '```markdown',
        truncateText(page.body, CANDIDATE_BODY_CHARS),
        '```',
      ].join('\n');
    })
    .join('\n\n');
  const user = [
    `## Pergunta\n${params.question}`,
    `## Resposta validada\n${truncateText(params.answer, 9000)}`,
    `## Páginas candidatas\n${candidates || '(nenhuma)'}`,
    `## Títulos existentes na wiki\n${params.titles.slice(0, 300).join(' · ')}`,
  ].join('\n\n');
  return { system, user };
}

function stripTopHeadings(content: string): string {
  return content
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line, index) => !(index < 3 && /^#{1,2}\s/.test(line)))
    .join('\n')
    .trim();
}

/** Valida o JSON do modelo contra as páginas candidatas. */
export function parseIntegrationPlan(text: string, allowedPaths: ReadonlySet<string>): IntegrationPlan {
  const data = extractJson(text);
  if (!isRecord(data)) throw new Error('O modelo não devolveu um plano de integração válido.');
  const edits: IntegrationEdit[] = [];
  for (const raw of Array.isArray(data.edits) ? data.edits : []) {
    if (!isRecord(raw) || edits.length >= MAX_EDITS) continue;
    const pagePath = typeof raw.path === 'string' ? normalizePath(raw.path.trim()) : '';
    const heading = typeof raw.heading === 'string' ? collapseWhitespace(raw.heading.replace(/^#+\s*/, '')).slice(0, 120) : '';
    const content = typeof raw.content === 'string' ? stripTopHeadings(raw.content).slice(0, MAX_EDIT_CHARS) : '';
    const mode = raw.mode === 'replace' || raw.mode === 'new' ? raw.mode : 'append';
    if (!allowedPaths.has(pagePath) || !heading || !content) continue;
    edits.push({ path: pagePath, heading, mode, content });
  }
  let newPage: IntegrationNewPage | null = null;
  if (isRecord(data.newPage)) {
    const type = data.newPage.type === 'entity' || data.newPage.type === 'synthesis' ? data.newPage.type : 'concept';
    const title = typeof data.newPage.title === 'string' ? collapseWhitespace(data.newPage.title.replace(/[\[\]#]/g, '')).slice(0, 120) : '';
    const content = typeof data.newPage.content === 'string' ? stripTopHeadings(data.newPage.content).slice(0, MAX_EDIT_CHARS * 2) : '';
    const summary = typeof data.newPage.summary === 'string' ? collapseWhitespace(data.newPage.summary).slice(0, 240) : '';
    if (title && content) newPage = { type, title, summary, content };
  }
  if (edits.length === 0 && !newPage) throw new Error('O modelo não indicou nenhuma página para integrar a resposta.');
  const note = typeof data.note === 'string' ? collapseWhitespace(data.note).slice(0, 300) : '';
  return { edits, newPage, note };
}

function seeAlsoHeading(language: OutputLanguage): string {
  return language === 'en' ? 'See also' : language === 'es' ? 'Véase también' : 'Veja também';
}

function updatedPageFile(page: ParsedPage, original: string, body: string, extraSources: readonly string[], date: string): string {
  const { data } = parseFrontmatter(original);
  const { meta } = derivePage(page.meta.path, original);
  const created = typeof data.created === 'string' && data.created.trim() ? data.created.trim() : date;
  return composePageFile({
    type: meta.type,
    title: meta.title,
    slug: meta.slug,
    summary: meta.summary,
    tags: meta.tags,
    sources: [...new Set([...meta.sources, ...extraSources])].sort(),
    created,
    updated: date,
    body,
  });
}

/** Converte o plano em conteúdos finais (antes/depois) sem gravar nada. */
export function materializePlan(params: {
  plan: IntegrationPlan;
  pages: readonly ParsedPage[];
  originals: ReadonlyMap<string, string>;
  evidencePaths: readonly string[];
  language: OutputLanguage;
  date: string;
}): { before: Map<string, string>; after: Map<string, string> } {
  const { plan, pages, originals, language, date } = params;
  const byPath = new Map(pages.map((page) => [page.meta.path, page]));
  const titles = pages.filter((page) => page.meta.type !== 'index' && page.meta.type !== 'log').map((page) => page.meta.title);
  const edits = plan.edits.slice();
  let newPagePath: string | null = null;
  if (plan.newPage) {
    titles.push(plan.newPage.title);
    const folder = NEW_PAGE_FOLDERS[plan.newPage.type] ?? 'concepts';
    const base = slugify(plan.newPage.title, 60) || 'pagina';
    let candidate = `wiki/${folder}/${base}.md`;
    for (let suffix = 2; byPath.has(candidate) || originals.has(candidate); suffix += 1) candidate = `wiki/${folder}/${base}-${suffix}.md`;
    newPagePath = candidate;
    const linkRe = new RegExp(`\\[\\[${plan.newPage.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\]\\]|\\|)`, 'i');
    if (!edits.some((edit) => linkRe.test(edit.content))) {
      const anchor = edits[0]?.path ?? pages.find((page) => page.meta.type === 'overview')?.meta.path;
      if (anchor) edits.push({ path: anchor, heading: seeAlsoHeading(language), mode: 'append', content: `- [[${plan.newPage.title}]] — ${plan.newPage.summary || plan.newPage.title}` });
    }
  }
  const before = new Map<string, string>();
  const bodies = new Map<string, string>();
  for (const edit of edits) {
    const page = byPath.get(edit.path);
    const original = originals.get(edit.path);
    if (!page || original === undefined) continue;
    if (!before.has(edit.path)) before.set(edit.path, original);
    const content = sanitizeWikilinks(edit.content, titles).markdown.trim();
    bodies.set(edit.path, upsertSection(bodies.get(edit.path) ?? page.body, edit.heading, content, edit.mode));
  }
  const after = new Map<string, string>();
  for (const [pagePath, body] of bodies) {
    after.set(pagePath, updatedPageFile(byPath.get(pagePath)!, before.get(pagePath)!, body, params.evidencePaths, date));
  }
  if (plan.newPage && newPagePath) {
    const content = sanitizeWikilinks(plan.newPage.content, titles).markdown.trim();
    after.set(
      newPagePath,
      composePageFile({
        type: plan.newPage.type,
        title: plan.newPage.title,
        slug: path.basename(newPagePath, '.md'),
        summary: plan.newPage.summary || truncateText(content.replace(/\s+/g, ' '), 200),
        tags: [],
        sources: [...new Set(params.evidencePaths)].sort(),
        created: date,
        updated: date,
        body: `# ${plan.newPage.title}\n\n${content}`,
      }),
    );
  }
  for (const [pagePath, content] of [...after]) {
    if (before.get(pagePath) === content) {
      after.delete(pagePath);
      before.delete(pagePath);
    }
  }
  return { before, after };
}

export interface PrepareIntegrationParams {
  kbPath: string;
  question: string;
  answer: string;
  sources: readonly AskSourceRef[];
  evidence: readonly AskEvidenceRef[];
  provider: LlmProvider;
  language?: OutputLanguage;
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  now?: Date;
}

/** Pede ao modelo o plano de integração e devolve a prévia (nada é gravado). */
export async function prepareAnswerIntegration(params: PrepareIntegrationParams): Promise<PreparedIntegration> {
  const kbAbs = path.resolve(params.kbPath);
  const answer = String(params.answer ?? '').trim();
  if (!answer) throw new Error('Não há resposta para integrar.');
  const state = await readState(kbAbs);
  const language: OutputLanguage = params.language ?? state?.language ?? 'pt-BR';
  const pages = await loadPages(kbAbs);
  const evidencePaths = [...new Set(params.evidence.map((item) => normalizePath(item.path)))];
  const candidates = selectIntegrationTargets(pages, params.sources, evidencePaths);
  if (candidates.length === 0) throw new Error('A wiki não tem páginas onde integrar a resposta.');
  const titles = pages.filter((page) => !EXCLUDED_TYPES.has(page.meta.type)).map((page) => page.meta.title);
  const prompt = buildIntegrationPrompt({ language, question: params.question, answer, candidates, titles });
  const response = await params.provider.chat({
    system: prompt.system,
    user: prompt.user,
    temperature: params.temperature ?? 0.1,
    maxOutputTokens: Math.max(params.maxOutputTokens ?? 2048, 4096),
    signal: params.signal,
  });
  const plan = parseIntegrationPlan(response.text ?? '', new Set(candidates.map((page) => page.meta.path)));
  const originals = new Map<string, string>();
  for (const page of pages) {
    try {
      originals.set(page.meta.path, await fs.readFile(path.join(kbAbs, page.meta.path), 'utf8'));
    } catch {
      /* página removida durante a leitura: ignorada */
    }
  }
  const { before, after } = materializePlan({ plan, pages, originals, evidencePaths, language, date: isoDate(params.now ?? new Date()) });
  if (after.size === 0) throw new Error('A integração proposta não muda nenhuma página (o conteúdo já estava na wiki).');
  return { before, after, note: plan.note, evidencePaths };
}

/**
 * Grava a integração aprovada. Falha sem gravar se alguma página mudou desde
 * a prévia. O chamador deve salvar uma versão antes.
 */
export async function applyAnswerIntegration(
  kbPath: string,
  prepared: PreparedIntegration,
  question: string,
  now = new Date(),
): Promise<string[]> {
  const kbAbs = path.resolve(kbPath);
  for (const pagePath of prepared.after.keys()) {
    const abs = path.join(kbAbs, pagePath);
    await assertSafeWikiPath(kbAbs, abs);
    let current: string | undefined;
    try {
      current = await fs.readFile(abs, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (current !== prepared.before.get(pagePath)) {
      throw new Error(`A página ${pagePath} mudou depois da prévia. Gere a integração novamente.`);
    }
  }
  for (const [pagePath, content] of prepared.after) {
    const abs = path.join(kbAbs, pagePath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
  const state = await readState(kbAbs);
  const language: OutputLanguage = state?.language ?? 'pt-BR';
  await regenerateIndex(kbAbs, now);
  const touched = [...prepared.after.keys()];
  await appendLogEntry(kbAbs, {
    date: isoDate(now),
    operation: 'integrate',
    heading: collapseWhitespace(question) || 'Resposta integrada',
    bullets: [
      ...touched.map((pagePath) => `${prepared.before.has(pagePath) ? 'Atualizada' : 'Criada'}: \`${pagePath}\``),
      ...(prepared.evidencePaths.length ? [`Evidências: ${prepared.evidencePaths.slice(0, 12).map((p) => `\`${p}\``).join(', ')}`] : []),
    ],
    language,
  });
  await recomputeGraph(kbAbs, isoDateTime(now));
  await patchState(kbAbs, { updatedAt: isoDateTime(now) });
  return touched;
}
