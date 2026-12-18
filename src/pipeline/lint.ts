/**
 * Lint determinístico da wiki (sem chamadas à IA): órfãos, links quebrados,
 * páginas sem fontes, contradições registradas e perguntas sugeridas.
 * Gera `.openllm/lint.md` e anexa a operação ao `wiki/log.md`.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type {
  LintBrokenLink,
  LintContradiction,
  LintPageRef,
  LintReport,
  OutputLanguage,
  PageType,
} from '../types';
import { normalizeTitle, slugify } from '../util/slug';
import { isoDate, isoDateTime } from '../util/text';
import { appendLogEntry, labelsFor } from './writer';
import { buildWikiGraph, extractWikilinks, type ParsedPage } from './graph';
import { readState } from './state';
import { assertSafeManagedWiki, assertSafeWikiPath, writeWikiFile } from '../util/safeWikiPath';
import { makeWikiDirectory } from '../util/nativeWikiFs';

/** Tipos considerados páginas de conteúdo para a regra de órfãos. */
export const CONTENT_TYPES: ReadonlySet<PageType> = new Set<PageType>([
  'source',
  'entity',
  'concept',
  'synthesis',
  'query',
]);

/** Tipos que precisam declarar ou citar fontes. */
const SOURCED_TYPES: ReadonlySet<PageType> = new Set<PageType>(['source', 'entity', 'concept', 'synthesis']);

export const DEFAULT_LINT_QUESTIONS = [
  'Quais são os módulos mais conectados?',
  'O que mudou recentemente?',
  'Quais páginas estão órfãs?',
] as const;

interface LintTexts {
  reportTitle: string;
  generatedAt: string;
  pages: string;
  links: string;
  orphans: string;
  broken: string;
  withoutSources: string;
  contradictions: string;
  suggested: string;
  none: string;
  ok: string;
  notOk: string;
  summary: string;
  target: string;
  logHeading: string;
}

const LINT_TEXTS: Record<OutputLanguage, LintTexts> = {
  'pt-BR': {
    reportTitle: 'Relatório de saúde da wiki (Lint)',
    generatedAt: 'Gerado em',
    pages: 'Páginas',
    links: 'Conexões',
    orphans: 'Páginas órfãs',
    broken: 'Links quebrados',
    withoutSources: 'Páginas sem fontes',
    contradictions: 'Contradições registradas',
    suggested: 'Perguntas sugeridas',
    none: 'Nenhum item encontrado.',
    ok: 'A wiki está saudável.',
    notOk: 'A wiki precisa de atenção nos itens acima.',
    summary: 'Resumo',
    target: 'alvo',
    logHeading: 'Verificação de saúde',
  },
  en: {
    reportTitle: 'Wiki health report (Lint)',
    generatedAt: 'Generated on',
    pages: 'Pages',
    links: 'Connections',
    orphans: 'Orphan pages',
    broken: 'Broken links',
    withoutSources: 'Pages without sources',
    contradictions: 'Recorded contradictions',
    suggested: 'Suggested questions',
    none: 'No items found.',
    ok: 'The wiki is healthy.',
    notOk: 'The wiki needs attention on the items above.',
    summary: 'Summary',
    target: 'target',
    logHeading: 'Health check',
  },
  es: {
    reportTitle: 'Informe de salud de la wiki (Lint)',
    generatedAt: 'Generado el',
    pages: 'Páginas',
    links: 'Conexiones',
    orphans: 'Páginas huérfanas',
    broken: 'Enlaces rotos',
    withoutSources: 'Páginas sin fuentes',
    contradictions: 'Contradicciones registradas',
    suggested: 'Preguntas sugeridas',
    none: 'No se encontró ningún elemento.',
    ok: 'La wiki está saludable.',
    notOk: 'La wiki necesita atención en los elementos anteriores.',
    summary: 'Resumen',
    target: 'destino',
    logHeading: 'Verificación de salud',
  },
};

function textFor(language: OutputLanguage | undefined): LintTexts {
  return language === 'en' || language === 'es' ? LINT_TEXTS[language] : LINT_TEXTS['pt-BR'];
}

function ref(page: { meta: { path: string; title: string } }): LintPageRef {
  return { path: page.meta.path, title: page.meta.title };
}

/**
 * Calcula e grava o relatório de lint em `.openllm/lint.md` e anexa a entrada no log.
 * Nunca chama a IA e nunca lança exceção por páginas ausentes.
 */
export async function runLint(kbPath: string, now: Date | string = new Date()): Promise<LintReport> {
  const kbAbs = path.resolve(kbPath);
  await fs.mkdir(kbAbs, { recursive: true });
  await assertSafeManagedWiki(kbAbs);
  const date = isoDate(now);
  const generatedAt = isoDateTime(now);
  const state = await readState(kbAbs);
  const language: OutputLanguage = state?.language ?? 'pt-BR';
  const texts = textFor(language);
  const labels = labelsFor(language);

  const built = await buildWikiGraph(kbAbs, generatedAt);
  const pages: ParsedPage[] = built.pages.map((meta) => ({ meta, body: built.bodies.get(meta.path) ?? '' }));
  const byPath = new Map(pages.map((page) => [page.meta.path, page]));

  // Fontes: títulos/slugs/caminhos das páginas de fonte para detectar citações.
  const sourceTitles = new Set<string>();
  const sourceSlugs = new Set<string>();
  const sourcePaths = new Set<string>();
  for (const page of built.pages) {
    if (page.type !== 'source') {
      continue;
    }
    sourceTitles.add(normalizeTitle(page.title));
    if (page.slug) {
      sourceSlugs.add(slugify(page.slug));
    }
    sourcePaths.add(page.path.toLowerCase());
    sourcePaths.add(page.path.replace(/^wiki\//, '').replace(/\.md$/i, '').toLowerCase());
  }

  const orphans: LintPageRef[] = [];
  const withoutSources: LintPageRef[] = [];
  for (const page of pages) {
    const meta = page.meta;
    if (CONTENT_TYPES.has(meta.type) && meta.degree === 0) {
      orphans.push({ path: meta.path, title: meta.title });
    }
    if (SOURCED_TYPES.has(meta.type) && meta.sources.length === 0) {
      let citesSource = false;
      for (const link of extractWikilinks(page.body)) {
        const target = link.target.trim();
        if (!target) {
          continue;
        }
        const clean = target.replace(/^wiki\//i, '').replace(/\.md$/i, '').toLowerCase();
        if (
          sourceTitles.has(normalizeTitle(target)) ||
          sourceSlugs.has(slugify(target.replace(/\.md$/i, ''))) ||
          sourcePaths.has(target.toLowerCase()) ||
          sourcePaths.has(clean)
        ) {
          citesSource = true;
          break;
        }
      }
      if (!citesSource) {
        withoutSources.push({ path: meta.path, title: meta.title });
      }
    }
  }

  const brokenLinks: LintBrokenLink[] = built.brokenLinks
    .filter((link) => byPath.has(link.pagePath))
    .map((link) => ({ path: link.pagePath, title: link.pageTitle, target: link.target }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.target.localeCompare(b.target));

  const contradictions: LintContradiction[] = (state?.contradictions ?? [])
    .filter((item) => item && item.about && item.description)
    .map((item) => ({ about: item.about, description: item.description, sources: Array.isArray(item.sources) ? item.sources : [] }));

  const stateQuestions = (state?.suggestedQuestions ?? []).filter((q) => typeof q === 'string' && q.trim());
  const suggestedQuestions = stateQuestions.length > 0 ? stateQuestions.slice(0, 5) : [...DEFAULT_LINT_QUESTIONS];

  const ok = orphans.length === 0 && brokenLinks.length === 0 && withoutSources.length === 0;
  const reportPath = '.openllm/lint.md';
  const pageCount = pages.length;
  const linkCount = built.graph.edges.length;

  const lines: string[] = [
    `# ${texts.reportTitle} — ${path.basename(kbAbs)}`,
    '',
    `**${texts.generatedAt}:** ${generatedAt}`,
    '',
    `## ${texts.summary}`,
    '',
    `- ${texts.pages}: ${pageCount}`,
    `- ${texts.links}: ${linkCount}`,
    `- ${texts.orphans}: ${orphans.length}`,
    `- ${texts.broken}: ${brokenLinks.length}`,
    `- ${texts.withoutSources}: ${withoutSources.length}`,
    `- ${texts.contradictions}: ${contradictions.length}`,
    '',
    ok ? `**${texts.ok}**` : `**${texts.notOk}**`,
    '',
    `## ${texts.orphans} (${orphans.length})`,
    '',
  ];
  if (orphans.length === 0) {
    lines.push(texts.none);
  } else {
    for (const orphan of orphans) {
      lines.push(`- [[${orphan.title}]] (\`${orphan.path}\`)`);
    }
  }
  lines.push('', `## ${texts.broken} (${brokenLinks.length})`, '');
  if (brokenLinks.length === 0) {
    lines.push(texts.none);
  } else {
    for (const link of brokenLinks) {
      lines.push(`- [[${link.title}]] → \`${link.target}\` (\`${link.path}\`, ${texts.target})`);
    }
  }
  lines.push('', `## ${texts.withoutSources} (${withoutSources.length})`, '');
  if (withoutSources.length === 0) {
    lines.push(texts.none);
  } else {
    for (const page of withoutSources) {
      lines.push(`- [[${page.title}]] (\`${page.path}\`)`);
    }
  }
  lines.push('', `## ${texts.contradictions} (${contradictions.length})`, '');
  if (contradictions.length === 0) {
    lines.push(texts.none);
  } else {
    for (const contradiction of contradictions) {
      const sources = contradiction.sources.length > 0 ? ` (${labels.sourcesTag}: ${contradiction.sources.map((s) => `\`${s}\``).join(', ')})` : '';
      lines.push(`- **${contradiction.about}:** ${contradiction.description}${sources}`);
    }
  }
  lines.push('', `## ${texts.suggested} (${suggestedQuestions.length})`, '');
  for (const question of suggestedQuestions) {
    lines.push(`- ${question}`);
  }
  lines.push('');

  const reportAbs = path.join(kbAbs, '.openllm', 'lint.md');
  await assertSafeManagedWiki(kbAbs);
  await assertSafeWikiPath(kbAbs, reportAbs);
  makeWikiDirectory(kbAbs, path.dirname(reportAbs), true);
  await assertSafeWikiPath(kbAbs, reportAbs);
  await writeWikiFile(kbAbs, reportAbs, `${lines.join('\n')}\n`);

  const logBullets = [
    `${texts.pages}: ${pageCount} · ${texts.links}: ${linkCount}`,
    `${texts.orphans}: ${orphans.length} · ${texts.broken}: ${brokenLinks.length} · ${texts.withoutSources}: ${withoutSources.length}`,
    `${texts.contradictions}: ${contradictions.length}`,
  ];
  await appendLogEntry(kbAbs, {
    date,
    operation: 'lint',
    heading: texts.logHeading,
    bullets: logBullets,
    language,
  });

  return {
    generatedAt,
    pages: pageCount,
    links: linkCount,
    orphans,
    brokenLinks,
    withoutSources,
    contradictions,
    suggestedQuestions,
    ok,
    reportPath,
  };
}
