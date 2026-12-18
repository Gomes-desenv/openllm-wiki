/**
 * Orquestração da ingestão (pura, sem `vscode`):
 * varredura → snapshot raw → análise em lotes (com cache SHA-256) → mescla →
 * síntese geral (com cache) → escrita das páginas → grafo/estado.
 *
 * Cancelamento retorna um `RunResult` com `cancelled: true` sem alterar páginas.
 * Falha de IA emite `{ status: 'error' }` e lança `LlmError` amigável.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type {
  DigestSourceSummary,
  DomainKind,
  LlmProvider,
  NormalizedBatchDigest,
  OutputLanguage,
  PageType,
  ProviderId,
  RunProgressEvent,
  RunResult,
  RunStage,
  ScanFile,
  ScanResult,
  SynthesisResult,
  TopHub,
} from '../types';
import { sha256Hex } from '../util/hash';
import { extractJson } from '../util/json';
import { isoDate, isoDateTime, truncateText } from '../util/text';
import { cleanRelPath } from '../util/paths';
import { friendlyMessage, isAbortError, LlmError } from '../llm/errors';
import { scanFolder } from './scanner';
import { validateReviewedSources } from './sourceReview';
import { assertSafeManagedWiki } from '../util/safeWikiPath';
import { writeRawSnapshot } from './rawStore';
import { readWikiGuidance, wikiGuidanceHash } from './guidance';
import {
  DOMAIN_PROFILES,
  PROMPT_VERSION,
  buildBatchPrompt,
  buildRepairPrompt,
  buildSynthesisPrompt,
} from './prompts';
import { normalizeBatchDigest, normalizeSynthesis } from './normalize';
import {
  batchCacheKey,
  readBatchCache,
  readSynthesisCache,
  synthesisCacheKey,
  writeCache,
} from './cache';
import {
  buildSynthesisDigest,
  createWikiPlan,
  mergeDigests,
  writeIncrementalWiki,
  writeWiki,
} from './writer';
import { buildWikiGraph, persistGraph } from './graph';
import { readState, writeState, type OpenLlmState } from './state';

export const INGEST_STAGE_LABELS: Record<string, string> = {
  idle: 'Aguardando',
  scan: 'Varredura',
  extract: 'Fontes brutas',
  analyze: 'Análise por lotes',
  synthesize: 'Síntese geral',
  write: 'Páginas da wiki',
  graph: 'Grafo e conexões',
  done: 'Concluído',
  error: 'Erro',
  cancelled: 'Cancelado',
};

export const INGEST_DEFAULTS = {
  outputLanguage: 'pt-BR' as OutputLanguage,
  maxFiles: 300,
  maxFileBytes: 524_288,
  maxFileChars: 24_000,
  maxTotalChars: 1_200_000,
  batchChars: 48_000,
  temperature: 0.2,
  maxOutputTokens: 4096,
  excludeGlobs: [] as string[],
  wikiFolderName: 'openllm-wiki',
};

const CONTENT_TYPES: ReadonlySet<PageType> = new Set<PageType>(['source', 'entity', 'concept', 'synthesis', 'query']);

export interface IngestOptions {
  /** Pasta original analisada (absoluta). Nunca é modificada. */
  sourcePath: string;
  /** Pasta da wiki (`<sourcePath>/<wikiFolderName>`). */
  kbPath: string;
  provider: LlmProvider;
  outputLanguage?: OutputLanguage;
  maxOutputTokens?: number;
  temperature?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  maxFileChars?: number;
  maxTotalChars?: number;
  batchChars?: number;
  excludeGlobs?: string[];
  wikiFolderName?: string;
  /** Ignora o cache e consulta o modelo em todos os lotes/síntese (regrava o cache). */
  force?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: RunProgressEvent) => void;
  now?: Date;
  /** Varredura filtrada após revisão e confirmação explícitas na interface. */
  reviewedScan?: ScanResult;
  /** Atualiza apenas as fontes revisadas, preservando o restante da wiki. */
  incremental?: boolean;
}

interface PlannedBatchFile {
  id: string;
  file: ScanFile;
  relPath: string;
  content: string;
  truncated: boolean;
  sha256: string;
}

interface PlannedBatch {
  files: PlannedBatchFile[];
}

function emit(options: IngestOptions, event: RunProgressEvent): void {
  try {
    options.onProgress?.(event);
  } catch {
    // Um erro do ouvinte nunca deve interromper a ingestão.
  }
}

function modelKey(provider: LlmProvider): string {
  return `${provider.id}:${provider.model || 'default'}`;
}

function sleepNoop(): void {
  // Mantido apenas para clareza de que não há esperas artificiais no pipeline.
}

/** Agrupa os arquivos em lotes respeitando `batchChars` (cada arquivo limitado a `maxFileChars`). */
export function planBatches(files: ScanFile[], params: { maxFileChars: number; batchChars: number }): PlannedBatch[] {
  const batches: PlannedBatch[] = [];
  let current: PlannedBatch = { files: [] };
  let currentChars = 0;
  let counter = 0;
  const maxFileChars = Math.max(500, params.maxFileChars);
  const batchChars = Math.max(2000, params.batchChars);

  const pushCurrent = (): void => {
    if (current.files.length > 0) {
      batches.push(current);
      current = { files: [] };
      currentChars = 0;
    }
  };

  for (const file of files) {
    const relPath = cleanRelPath(file.path);
    const content = file.content.length > maxFileChars ? file.content.slice(0, maxFileChars) : file.content;
    const truncated = content.length < file.content.length;
    const size = content.length + relPath.length + 40;
    if (current.files.length > 0 && currentChars + size > batchChars) {
      pushCurrent();
    }
    counter += 1;
    current.files.push({
      id: `F${counter}`,
      file,
      relPath,
      content,
      truncated,
      sha256: sha256Hex(file.content),
    });
    currentChars += size;
    if (currentChars >= batchChars) {
      pushCurrent();
    }
  }
  pushCurrent();

  // Renumera os ids por lote: F1..Fn em cada lote (os ids são internos ao prompt).
  for (const batch of batches) {
    batch.files.forEach((item, index) => {
      item.id = `F${index + 1}`;
    });
  }
  return batches;
}

/** Chamada ao modelo que precisa devolver JSON, com uma única tentativa de reparo. */
async function callJsonModel(params: {
  provider: LlmProvider;
  domain: DomainKind;
  language: OutputLanguage;
  prompt: { system: string; user: string };
  temperature: number;
  maxOutputTokens: number;
  signal?: AbortSignal;
}): Promise<unknown> {
  const first = await params.provider.chat({
    system: params.prompt.system,
    user: params.prompt.user,
    temperature: params.temperature,
    maxOutputTokens: params.maxOutputTokens,
    signal: params.signal,
  });
  const firstText = first.text ?? '';
  try {
    return extractJsonStrict(firstText);
  } catch {
    // Uma única tentativa de reparo com o texto inválido.
  }
  const repair = buildRepairPrompt({ domain: params.domain, language: params.language, invalidOutput: firstText });
  const second = await params.provider.chat({
    system: repair.system,
    user: repair.user,
    temperature: 0,
    maxOutputTokens: params.maxOutputTokens,
    signal: params.signal,
  });
  const secondText = second.text ?? '';
  try {
    return extractJsonStrict(secondText);
  } catch {
    throw new LlmError(
      'bad-response',
      'O modelo não devolveu um JSON válido depois de duas tentativas. Tente novamente ou troque de modelo em Ajustes.',
      { provider: params.provider.id }
    );
  }
}

function extractJsonStrict(text: string): unknown {
  const value = extractJson(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('JSON não é um objeto.');
  }
  return value;
}

function emptyCounts(): RunResult['counts'] {
  return { overview: 0, sources: 0, entities: 0, concepts: 0, synthesis: 0, queries: 0 };
}

function friendlyFsMessage(error: unknown): string | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const code = (error as NodeJS.ErrnoException).code;
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return 'Sem permissão para ler ou gravar na pasta da wiki. Confira as permissões da pasta e tente novamente.';
    case 'ENOENT':
      return 'Uma pasta necessária não foi encontrada. Escolha novamente a pasta e tente de novo.';
    case 'ENOSPC':
      return 'Não há espaço em disco suficiente para gravar a wiki.';
    case 'EBUSY':
      return 'Um arquivo da wiki está em uso por outro programa. Feche-o e tente novamente.';
    case 'EROFS':
      return 'A pasta está em um local somente leitura. Escolha uma pasta com permissão de escrita.';
    default:
      return null;
  }
}

function buildCancelledResult(params: {
  options: IngestOptions;
  startedAt: string;
  startedMs: number;
  sourceRoot: string;
  folderName: string;
  domain: DomainKind;
  filesScanned: number;
  filesIncluded: number;
  filesSkipped: number;
  filesAnalyzed: number;
  filesCached: number;
  batchesTotal: number;
  batchesAnalyzed: number;
  batchesCached: number;
  charsIncluded: number;
  rawSnapshots: number;
  skippedReasons: { reason: string; count: number }[];
}): RunResult {
  const finished = new Date();
  return {
    ok: false,
    cancelled: true,
    kbPath: path.resolve(params.options.kbPath),
    sourceRoot: params.sourceRoot,
    folderName: params.folderName,
    domain: params.domain,
    provider: params.options.provider.id,
    model: params.options.provider.model || '',
    startedAt: params.startedAt,
    finishedAt: isoDateTime(finished),
    durationMs: Math.max(0, finished.getTime() - params.startedMs),
    filesScanned: params.filesScanned,
    filesIncluded: params.filesIncluded,
    filesSkipped: params.filesSkipped,
    filesAnalyzed: params.filesAnalyzed,
    filesCached: params.filesCached,
    batchesTotal: params.batchesTotal,
    batchesAnalyzed: params.batchesAnalyzed,
    batchesCached: params.batchesCached,
    charsIncluded: params.charsIncluded,
    rawSnapshots: params.rawSnapshots,
    pagesTotal: 0,
    counts: emptyCounts(),
    links: 0,
    orphans: 0,
    topHubs: [],
    keyFindings: [],
    risks: [],
    openQuestions: [],
    suggestedQuestions: [],
    warnings: [],
    skippedReasons: params.skippedReasons,
    reused: false,
  };
}

function countSkipped(skipped: { reason: string }[]): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of skipped) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

/**
 * Executa a ingestão completa da pasta `sourcePath` para a wiki em `kbPath`.
 */
export async function ingestWiki(options: IngestOptions): Promise<RunResult> {
  const startedMs = Date.now();
  const started = options.now ?? new Date(startedMs);
  const startedAt = isoDateTime(started);
  const sourceRoot = path.resolve(options.sourcePath);
  const kbPath = path.resolve(options.kbPath);
  const folderName = path.basename(sourceRoot) || sourceRoot;
  const language: OutputLanguage = options.outputLanguage ?? INGEST_DEFAULTS.outputLanguage;
  const maxOutputTokens = options.maxOutputTokens ?? INGEST_DEFAULTS.maxOutputTokens;
  const temperature = options.temperature ?? INGEST_DEFAULTS.temperature;
  const maxFiles = options.maxFiles ?? INGEST_DEFAULTS.maxFiles;
  const maxFileBytes = options.maxFileBytes ?? INGEST_DEFAULTS.maxFileBytes;
  const maxFileChars = options.maxFileChars ?? INGEST_DEFAULTS.maxFileChars;
  const maxTotalChars = options.maxTotalChars ?? INGEST_DEFAULTS.maxTotalChars;
  const batchChars = options.batchChars ?? INGEST_DEFAULTS.batchChars;
  const excludeGlobs = options.excludeGlobs ?? INGEST_DEFAULTS.excludeGlobs;
  const wikiFolderName = options.wikiFolderName ?? path.basename(kbPath) ?? INGEST_DEFAULTS.wikiFolderName;
  const provider = options.provider;
  const signal = options.signal;
  const force = options.force === true;

  let percent = 0;
  let domain: DomainKind = 'general';
  let filesScanned = 0;
  let filesIncluded = 0;
  let filesSkipped = 0;
  let filesAnalyzed = 0;
  let filesCached = 0;
  let batchesTotal = 0;
  let batchesAnalyzed = 0;
  let batchesCached = 0;
  let charsIncluded = 0;
  let rawSnapshots = 0;
  let skippedReasons: { reason: string; count: number }[] = [];
  let scanWarnings: string[] = [];

  const checkCancelled = (): void => {
    if (signal?.aborted) {
      throw new LlmError('cancelled', friendlyMessage('cancelled', provider.id), { provider: provider.id });
    }
  };

  const makeCancelled = (): RunResult =>
    buildCancelledResult({
      options,
      startedAt,
      startedMs,
      sourceRoot,
      folderName,
      domain,
      filesScanned,
      filesIncluded,
      filesSkipped,
      filesAnalyzed,
      filesCached,
      batchesTotal,
      batchesAnalyzed,
      batchesCached,
      charsIncluded,
      rawSnapshots,
      skippedReasons,
    });

  const emitStage = (stage: RunStage, value: number, message: string, extra: RunProgressEvent = {}): void => {
    percent = value;
    emit(options, {
      stage,
      stageLabel: INGEST_STAGE_LABELS[stage] ?? stage,
      percent: value,
      message,
      ...extra,
    });
  };

  try {
    /* ------------------------------ [1] Varredura ----------------------------- */
    emitStage('scan', 5, `Varrendo a pasta ${folderName}...`, {
      log: { level: 'info', message: `Varredura iniciada em ${sourceRoot}` },
    });
    if (options.incremental && !options.reviewedScan) {
      throw new Error('Uma atualização parcial exige uma seleção de fontes revisada.');
    }
    const scan = options.reviewedScan
      ? options.reviewedScan
      : await scanFolder(sourceRoot, {
          maxFiles,
          maxFileBytes,
          maxTotalChars,
          excludeGlobs,
          wikiFolderName,
          excludeAbsPath: kbPath,
        });
    if (options.reviewedScan) {
      validateReviewedSources(scan, sourceRoot);
    }
    domain = scan.domain;
    filesScanned = scan.filesSeen;
    filesIncluded = scan.files.length;
    filesSkipped = scan.skipped.length;
    charsIncluded = scan.totalChars;
    skippedReasons = countSkipped(scan.skipped);
    scanWarnings = scan.warnings.slice();
    checkCancelled();

    if (scan.files.length === 0) {
      const skippedNote =
        scan.skipped.length > 0
          ? ` ${scan.skipped.length} arquivo(s) foram ignorados (${skippedReasons.map((s) => `${s.reason}: ${s.count}`).join(', ')}).`
          : '';
      throw new Error(
        `Nenhum arquivo textual foi encontrado em ${folderName} para analisar.${skippedNote} Escolha uma pasta com documentos, código ou dados textuais.`
      );
    }
    await fs.mkdir(kbPath, { recursive: true });
    await assertSafeManagedWiki(kbPath);

    const previousState = options.incremental ? await readState(kbPath) : null;
    if (options.incremental && (!previousState || path.resolve(previousState.sourceRoot) !== sourceRoot)) {
      throw new Error('O estado anterior da wiki não está disponível para atualização parcial.');
    }
    const guidance = await readWikiGuidance(kbPath, domain, sourceRoot);
    const guidanceHash = wikiGuidanceHash(guidance);

    emit(options, {
      log: {
        level: 'info',
        message: `Varredura: ${filesIncluded} arquivo(s) incluído(s), ${filesSkipped} ignorado(s), domínio ${domain}. ${charsIncluded} caracteres.`,
      },
      message: `${filesIncluded} arquivo(s) incluído(s) na análise.`,
    });

    /* ---------------------------- [2] Snapshot raw ---------------------------- */
    emitStage('extract', 12, 'Guardando retratos das fontes em raw/...');
    const raw = await writeRawSnapshot(kbPath, scan, startedAt, { preserveUnselected: options.incremental });
    rawSnapshots = raw.manifest.files.length;
    emit(options, {
      log: {
        level: 'info',
        message: `Fontes brutas: ${raw.written.length} retrato(s) gravado(s), ${raw.reused.length} reaproveitado(s), ${raw.removed.length} removido(s).`,
      },
    });
    checkCancelled();

    /* --------------------------- [3] Análise em lotes -------------------------- */
    const batches = planBatches(scan.files, { maxFileChars, batchChars });
    batchesTotal = batches.length;
    const model = modelKey(provider);
    const digests: NormalizedBatchDigest[] = [];
    const runWarnings: string[] = [...scanWarnings];

    const batchProgress = (current: number): number => {
      if (batchesTotal <= 0) {
        return 75;
      }
      return Math.round(15 + (60 * current) / batchesTotal);
    };

    emitStage('analyze', 15, `Analisando ${batchesTotal} lote(s) de arquivos com o modelo...`, {
      batches: { total: batchesTotal, current: 0, cached: 0, analyzed: 0 },
      log: {
        level: 'info',
        message: `Análise em lotes: ${batchesTotal} lote(s), provedor ${provider.id} (${provider.model || 'padrão'}), idioma ${language}.`,
      },
    });

    for (let index = 0; index < batches.length; index += 1) {
      checkCancelled();
      const batch = batches[index];
      const batchFiles: { id: string; path: string }[] = batch.files.map((item) => ({ id: item.id, path: item.relPath }));
      const key = batchCacheKey({
        promptVersion: PROMPT_VERSION,
        guidanceHash,
        model,
        language,
        files: batch.files.map((item) => ({ path: item.relPath, sha256: item.sha256 })),
      });

      let digest: NormalizedBatchDigest | null = null;
      let fromCache = false;
      if (!force) {
        const cached = await readBatchCache(kbPath, key);
        if (cached) {
          // Confere se o cache cobre exatamente os arquivos do lote atual.
          const cachedPaths = new Set(cached.files);
          if (cachedPaths.size === batchFiles.length && batchFiles.every((file) => cachedPaths.has(file.path))) {
            digest = cached;
            fromCache = true;
          }
        }
      }

      if (digest) {
        batchesCached += 1;
        filesCached += batch.files.length;
        emit(options, {
          batches: { total: batchesTotal, current: index + 1, cached: batchesCached, analyzed: batchesAnalyzed },
          percent: batchProgress(index + 1),
          stage: 'analyze',
          stageLabel: INGEST_STAGE_LABELS.analyze,
          message: `Lote ${index + 1} de ${batchesTotal} reaproveitado do cache (${batch.files.length} arquivo(s)).`,
          log: { level: 'info', message: `Lote ${index + 1}/${batchesTotal} reaproveitado do cache (${batch.files.length} arquivo(s)).` },
        });
      } else {
        const prompt = buildBatchPrompt({
          domain,
          language,
          guidance,
          files: batch.files.map((item) => ({
            id: item.id,
            path: item.relPath,
            language: item.file.language,
            content: item.content,
            truncated: item.truncated,
          })),
        });
        const rawJson = await callJsonModel({
          provider,
          domain,
          language,
          prompt,
          temperature,
          maxOutputTokens,
          signal,
        });
        checkCancelled();
        const normalized = normalizeBatchDigest(rawJson, batchFiles);
        digest = normalized.digest;
        for (const warning of normalized.warnings) {
          runWarnings.push(`Lote ${index + 1}: ${warning}`);
        }
        await writeCache(kbPath, 'batches', key, digest);
        batchesAnalyzed += 1;
        filesAnalyzed += batch.files.length;
        const logMessage = `Lote ${index + 1}/${batchesTotal} analisado pelo modelo (${batch.files.length} arquivo(s)).`;
        emit(options, {
          batches: { total: batchesTotal, current: index + 1, cached: batchesCached, analyzed: batchesAnalyzed },
          percent: batchProgress(index + 1),
          stage: 'analyze',
          stageLabel: INGEST_STAGE_LABELS.analyze,
          message: logMessage,
          log: { level: 'success', message: logMessage },
        });
        if (normalized.warnings.length > 0) {
          emit(options, {
            log: {
              level: 'warn',
              message: `${normalized.warnings.length} ajuste(s) na resposta do lote ${index + 1}: ${normalized.warnings[0]}`,
            },
          });
        }
      }
      if (!digest) {
        throw new LlmError('bad-response', 'Não foi possível obter a análise de um lote.', { provider: provider.id });
      }
      digests.push(digest);
    }
    sleepNoop();
    checkCancelled();

    /* ------------------------------ [4] Mescla -------------------------------- */
    const merged = mergeDigests(digests);
    for (const warning of merged.warnings) {
      runWarnings.push(warning);
    }
    const plan = createWikiPlan({
      knowledge: merged.knowledge,
      sources: merged.sources,
      files: scan.files.map((file) => ({ path: cleanRelPath(file.path), language: file.language })),
      language,
    });

    /* ---------------------------- [5] Síntese geral ---------------------------- */
    emitStage('synthesize', 78, 'Montando o digest e gerando a síntese geral...', {
      batches: { total: batchesTotal, current: batchesTotal, cached: batchesCached, analyzed: batchesAnalyzed },
      log: { level: 'info', message: `Mescla concluída: ${merged.knowledge.entities.length} entidade(s), ${merged.knowledge.concepts.length} conceito(s), ${merged.knowledge.relations.length} relação(ões).` },
    });

    const digestText = buildSynthesisDigest({ knowledge: merged.knowledge, sources: merged.sources });
    const synthKey = synthesisCacheKey({
      promptVersion: PROMPT_VERSION,
      guidanceHash,
      model,
      language,
      domain,
      digest: digestText,
    });
    let synthesis: SynthesisResult | null = options.incremental && previousState
      ? {
          overviewMarkdown: '',
          themes: [],
          keyFindings: previousState.keyFindings ?? [],
          risks: previousState.risks ?? [],
          openQuestions: previousState.openQuestions ?? [],
          suggestedQuestions: previousState.suggestedQuestions,
        }
      : null;
    let synthesisFromCache = false;
    if (!force && !options.incremental) {
      const cached = await readSynthesisCache(kbPath, synthKey);
      if (cached) {
        synthesis = cached;
        synthesisFromCache = true;
      }
    }
    if (!synthesis) {
      checkCancelled();
      const synthPrompt = buildSynthesisPrompt({
        domain,
        language,
        guidance,
        digest: digestText,
        titles: plan.titles,
      });
      const rawSynth = await callJsonModel({
        provider,
        domain,
        language,
        prompt: synthPrompt,
        temperature,
        maxOutputTokens,
        signal,
      });
      checkCancelled();
      const normalized = normalizeSynthesis(rawSynth, DOMAIN_PROFILES[domain]?.defaultQuestions ?? []);
      for (const warning of normalized.warnings) {
        runWarnings.push(warning);
      }
      if (!normalized.synthesis.overviewMarkdown.trim()) {
        throw new LlmError(
          'bad-response',
          'A síntese geral não trouxe a visão geral (overview_markdown). A wiki não foi alterada; tente novamente ou troque de modelo em Ajustes.',
          { provider: provider.id }
        );
      }
      synthesis = normalized.synthesis;
      await writeCache(kbPath, 'synthesis', synthKey, synthesis);
      emit(options, {
        log: {
          level: 'success',
          message: `Síntese geral concluída pelo modelo: ${synthesis.themes.length} tema(s), ${synthesis.keyFindings.length} descoberta(s).`,
        },
      });
    } else if (options.incremental) {
      emit(options, {
        log: { level: 'info', message: 'A síntese geral foi preservada durante a atualização parcial.' },
      });
    } else {
      emit(options, {
        log: { level: 'info', message: `Síntese geral reaproveitada do cache (${synthesis.themes.length} tema(s)).` },
      });
    }
    // Garante que a síntese traz a visão geral mesmo quando veio do cache.
    if (!synthesis || (!options.incremental && !synthesis.overviewMarkdown.trim())) {
      throw new LlmError(
        'bad-response',
        'A síntese geral não trouxe a visão geral (overview_markdown). A wiki não foi alterada; limpe o cache ou rode com "Reanalisar tudo".',
        { provider: provider.id }
      );
    }
    emitStage('synthesize', 86, 'Síntese geral pronta.', {
      batches: { total: batchesTotal, current: batchesTotal, cached: batchesCached, analyzed: batchesAnalyzed },
    });

    /* ---------------------------- [6] Escrita da wiki -------------------------- */
    checkCancelled();
    emitStage('write', 86, `Gravando as páginas da wiki em ${path.basename(kbPath)}...`);
    const writeInput = {
      kbPath,
      sourceRoot,
      folderName,
      domain,
      language,
      knowledge: merged.knowledge,
      sources: merged.sources as DigestSourceSummary[],
      plan,
      now: started,
      provider: provider.id,
      model: provider.model || '',
      batches: { total: batchesTotal, cached: batchesCached, analyzed: batchesAnalyzed },
    };
    const writeOut = options.incremental
      ? await writeIncrementalWiki(writeInput)
      : await writeWiki({ ...writeInput, synthesis });
    for (const warning of writeOut.warnings) {
      runWarnings.push(warning);
    }
    emit(options, {
      log: {
        level: 'success',
        message: `Páginas da wiki: ${writeOut.pagesWritten.length} gravada(s), ${writeOut.pagesUnchanged.length} inalterada(s), ${writeOut.removed.length} removida(s).`,
      },
      message: `${writeOut.pagesWritten.length} página(s) gravada(s).`,
    });
    emitStage('write', 94, 'Páginas gravadas.', {
      log: writeOut.removed.length > 0 ? { level: 'info', message: `${writeOut.removed.length} página(s) obsoleta(s) removida(s).` } : undefined,
    });
    checkCancelled();

    /* ------------------------------- [7] Grafo -------------------------------- */
    emitStage('graph', 94, 'Calculando o grafo de conexões...');
    const built = await buildWikiGraph(kbPath, isoDateTime(new Date()));
    await persistGraph(kbPath, built.graph);

    const orphans = built.pages.filter((page) => CONTENT_TYPES.has(page.type) && page.degree === 0).length;
    const topHubs: TopHub[] = built.graph.nodes
      .filter((node) => node.degree > 0)
      .slice()
      .sort((a, b) => b.degree - a.degree || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
      .slice(0, 5)
      .map((node) => ({ title: node.title, degree: node.degree, type: node.type }));

    emitStage('graph', 98, `Grafo: ${built.graph.edges.length} conexão(ões), ${orphans} página(s) órfã(s).`, {
      log: {
        level: 'info',
        message: `Grafo e conexões: ${built.graph.nodes.length} nó(s), ${built.graph.edges.length} aresta(s), ${orphans} órfão(s).`,
      },
    });

    /* --------------------------- [8] Estado e resultado ------------------------ */
    const finished = new Date();
    const finishedAt = isoDateTime(finished);
    const durationMs = Math.max(0, finished.getTime() - startedMs);
    const reused = !force && batchesTotal > 0 && batchesCached === batchesTotal && synthesisFromCache;

    const result: RunResult = {
      ok: true,
      cancelled: false,
      kbPath,
      sourceRoot,
      folderName,
      domain,
      provider: provider.id as ProviderId,
      model: provider.model || '',
      startedAt,
      finishedAt,
      durationMs,
      filesScanned,
      filesIncluded,
      filesSkipped,
      filesAnalyzed,
      filesCached,
      batchesTotal,
      batchesAnalyzed,
      batchesCached,
      charsIncluded,
      rawSnapshots,
      pagesTotal: built.pages.length,
      counts: {
        overview: writeOut.counts.overview,
        sources: writeOut.counts.sources,
        entities: writeOut.counts.entities,
        concepts: writeOut.counts.concepts,
        synthesis: writeOut.counts.synthesis,
        queries: writeOut.counts.queries,
      },
      links: built.graph.edges.length,
      orphans,
      topHubs,
      keyFindings: synthesis.keyFindings.slice(),
      risks: synthesis.risks.slice(),
      openQuestions: synthesis.openQuestions.slice(),
      suggestedQuestions: synthesis.suggestedQuestions.slice(),
      warnings: Array.from(new Set(runWarnings)).slice(0, 50),
      skippedReasons,
      reused,
    };

    const existingState = await readState(kbPath);
    const state: OpenLlmState = {
      version: 1,
      kbPath,
      sourceRoot,
      sourceFolderName: folderName,
      domain,
      createdAt: existingState?.createdAt ?? startedAt,
      updatedAt: finishedAt,
      provider: provider.id,
      model: provider.model || '',
      language,
      lastRun: result,
      suggestedQuestions: synthesis.suggestedQuestions.slice(),
      contradictions: options.incremental ? previousState?.contradictions ?? [] : merged.knowledge.contradictions,
      themes: options.incremental ? previousState?.themes ?? [] : writeOut.themes,
      keyFindings: synthesis.keyFindings.slice(),
      risks: synthesis.risks.slice(),
      openQuestions: synthesis.openQuestions.slice(),
    };
    await writeState(kbPath, state);

    const summaryMessage = reused
      ? `Nada mudou: wiki reaproveitada do cache (${writeOut.pagesUnchanged.length} página(s) inalterada(s)).`
      : `Wiki gerada: ${result.pagesTotal} página(s), ${result.links} conexão(ões) em ${(durationMs / 1000).toFixed(1)}s.`;

    emit(options, {
      stage: 'done',
      stageLabel: INGEST_STAGE_LABELS.done,
      percent: 100,
      status: 'done',
      message: summaryMessage,
      batches: { total: batchesTotal, current: batchesTotal, cached: batchesCached, analyzed: batchesAnalyzed },
      log: {
        level: 'success',
        message: reused
          ? `Concluído (cache): ${writeOut.pagesUnchanged.length} página(s) inalterada(s), ${result.links} conexão(ões).`
          : `Concluído: ${result.pagesTotal} página(s), ${result.links} conexão(ões), ${orphans} órfão(s) em ${(durationMs / 1000).toFixed(1)}s.`,
      },
      result,
    });
    return result;
  } catch (error) {
    const cancelled = signal?.aborted === true || isAbortError(error) || (error instanceof LlmError && error.code === 'cancelled');
    if (cancelled) {
      const cancelledResult = makeCancelled();
      emit(options, {
        stage: 'cancelled',
        stageLabel: INGEST_STAGE_LABELS.cancelled,
        percent,
        status: 'cancelled',
        message: 'Execução cancelada. As páginas existentes não foram alteradas.',
        batches: { total: batchesTotal, current: batchesCached + batchesAnalyzed, cached: batchesCached, analyzed: batchesAnalyzed },
        result: cancelledResult,
        log: { level: 'warn', message: 'Execução cancelada pelo usuário; páginas existentes preservadas.' },
      });
      return cancelledResult;
    }
    const fsMessage = friendlyFsMessage(error);
    const isLlm = error instanceof LlmError;
    const message = isLlm
      ? (error as LlmError).userMessage
      : fsMessage ?? (error instanceof Error && error.message ? error.message : 'Falha inesperada ao gerar a wiki. Tente novamente.');
    emit(options, {
      stage: 'error',
      stageLabel: INGEST_STAGE_LABELS.error,
      percent,
      status: 'error',
      message,
      error: message,
      result: null,
      log: { level: 'error', message: `Erro: ${message}` },
    });
    if (isLlm) {
      throw error;
    }
    if (fsMessage) {
      throw new Error(fsMessage);
    }
    throw error instanceof Error ? error : new Error(String(message));
  }
}

/** Data de início formatada para exibição rápida em testes. */
export function ingestDateLabel(date: Date | string): string {
  return isoDate(date);
}

/** Resume os lotes em texto curto (diagnóstico). */
export function describeBatches(result: Pick<RunResult, 'batchesTotal' | 'batchesCached' | 'batchesAnalyzed'>): string {
  return truncateText(
    `${result.batchesTotal} lote(s): ${result.batchesAnalyzed} analisado(s), ${result.batchesCached} em cache`,
    160
  );
}
