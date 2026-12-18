/**
 * Cache em disco do OpenLLM Wiki: lotes analisados e síntese geral.
 * Chaves são SHA-256 determinísticos (versão do prompt + modelo + idioma + conteúdo).
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { NormalizedBatchDigest, SynthesisResult } from '../types';
import { sha256Hex } from '../util/hash';
import { assertSafeWikiPath, writeWikiFile } from '../util/safeWikiPath';
import { listWikiDirectory, makeWikiDirectory, readWikiFile } from '../util/nativeWikiFs';

export type CacheKind = 'batches' | 'synthesis';

export interface BatchCacheFile {
  path: string;
  sha256: string;
}

/** Chave do lote: inclui versão do prompt, orientações, modelo, idioma e conteúdo. */
export function batchCacheKey(params: {
  promptVersion: string;
  guidanceHash: string;
  model: string;
  language: string;
  files: BatchCacheFile[];
}): string {
  const payload = JSON.stringify([
    'batch',
    params.promptVersion,
    params.guidanceHash,
    params.model,
    params.language,
    params.files.map((file) => [file.path, file.sha256]),
  ]);
  return sha256Hex(payload);
}

/** Chave da síntese: inclui versão do prompt e orientações da wiki. */
export function synthesisCacheKey(params: {
  promptVersion: string;
  guidanceHash: string;
  model: string;
  language: string;
  domain: string;
  digest: string;
}): string {
  const payload = JSON.stringify([
    'synthesis',
    params.promptVersion,
    params.guidanceHash,
    params.model,
    params.language,
    params.domain,
    params.digest,
  ]);
  return sha256Hex(payload);
}

interface CacheEnvelope<T> {
  version: 1;
  kind: CacheKind;
  key: string;
  createdAt: string;
  value: T;
}

function cacheFilePath(kbPath: string, kind: CacheKind, key: string): string {
  if (!/^[a-f0-9]{16,128}$/i.test(key)) {
    throw new Error('Chave de cache inválida.');
  }
  return path.join(kbPath, '.openllm', 'cache', kind, `${key}.json`);
}

async function readJson<T>(kbPath: string, fileAbs: string): Promise<T | null> {
  try {
    const text = readWikiFile(kbPath, fileAbs, 'utf8');
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** Lê um item do cache; devolve `null` se não existir ou estiver corrompido. */
export async function readCache<T>(kbPath: string, kind: CacheKind, key: string): Promise<T | null> {
  let fileAbs: string;
  try {
    fileAbs = cacheFilePath(kbPath, kind, key);
  } catch {
    return null;
  }
  try {
    await fs.lstat(path.resolve(kbPath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  await assertSafeWikiPath(kbPath, fileAbs);
  const envelope = await readJson<CacheEnvelope<T>>(kbPath, fileAbs);
  if (!envelope || envelope.version !== 1 || envelope.kind !== kind || envelope.key !== key) {
    return null;
  }
  if (!('value' in envelope) || envelope.value === undefined) {
    return null;
  }
  return envelope.value;
}

/** Grava um item do cache de forma atômica (arquivo temporário + rename). */
export async function writeCache<T>(kbPath: string, kind: CacheKind, key: string, value: T): Promise<void> {
  const fileAbs = cacheFilePath(kbPath, kind, key);
  const dir = path.dirname(fileAbs);
  await fs.mkdir(kbPath, { recursive: true });
  await assertSafeWikiPath(kbPath, fileAbs);
  makeWikiDirectory(kbPath, dir, true);
  await assertSafeWikiPath(kbPath, fileAbs);
  const envelope: CacheEnvelope<T> = {
    version: 1,
    kind,
    key,
    createdAt: new Date().toISOString(),
    value,
  };
  await writeWikiFile(kbPath, fileAbs, `${JSON.stringify(envelope)}\n`);
  await assertSafeWikiPath(kbPath, fileAbs);
}

/** Lê o digest normalizado de um lote do cache, validando a forma mínima. */
export async function readBatchCache(kbPath: string, key: string): Promise<NormalizedBatchDigest | null> {
  const value = await readCache<NormalizedBatchDigest>(kbPath, 'batches', key);
  return isValidBatchDigest(value) ? value : null;
}

/** Lê a síntese do cache, validando a forma mínima. */
export async function readSynthesisCache(kbPath: string, key: string): Promise<SynthesisResult | null> {
  const value = await readCache<SynthesisResult>(kbPath, 'synthesis', key);
  return isValidSynthesis(value) ? value : null;
}

export function isValidBatchDigest(value: unknown): value is NormalizedBatchDigest {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const digest = value as Partial<NormalizedBatchDigest>;
  return (
    Array.isArray(digest.files) &&
    Array.isArray(digest.sources) &&
    Array.isArray(digest.entities) &&
    Array.isArray(digest.concepts) &&
    Array.isArray(digest.relations) &&
    Array.isArray(digest.contradictions) &&
    Array.isArray(digest.openQuestions)
  );
}

export function isValidSynthesis(value: unknown): value is SynthesisResult {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const synthesis = value as Partial<SynthesisResult>;
  return (
    typeof synthesis.overviewMarkdown === 'string' &&
    Array.isArray(synthesis.themes) &&
    Array.isArray(synthesis.keyFindings) &&
    Array.isArray(synthesis.risks) &&
    Array.isArray(synthesis.openQuestions) &&
    Array.isArray(synthesis.suggestedQuestions)
  );
}

/** Lista as chaves de cache existentes (para diagnóstico e testes). */
export async function listCacheKeys(kbPath: string, kind: CacheKind): Promise<string[]> {
  try {
    await fs.lstat(path.resolve(kbPath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  await assertSafeWikiPath(kbPath, path.join(kbPath, '.openllm', 'cache', kind));
  try {
    const entries = listWikiDirectory(kbPath, path.join(kbPath, '.openllm', 'cache', kind));
    return entries.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).sort();
  } catch {
    return [];
  }
}
