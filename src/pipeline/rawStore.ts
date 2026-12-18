/**
 * Snapshot `raw/`: grava um retrato textual de cada fonte incluída em
 * `raw/sources/<caminho relativo>` (sem reescrever quando o hash não mudou)
 * e o inventário em `raw/manifest.json`. Remove retratos obsoletos.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ScanResult, SourceManifest, SourceManifestFile } from '../types';
import { sha256Hex } from '../util/hash';
import { cleanRelPath, isSafeRelPath, toPosix } from '../util/paths';
import { assertSafeWikiPath, writeWikiFile } from '../util/safeWikiPath';

export interface RawSnapshotResult {
  manifest: SourceManifest;
  /** Caminhos relativos (à wiki) efetivamente gravados. */
  written: string[];
  /** Caminhos que já estavam idênticos e foram reaproveitados. */
  reused: string[];
  /** Retratos antigos removidos de `raw/sources`. */
  removed: string[];
}

async function readIfExists(fileAbs: string): Promise<string | null> {
  try {
    return await fs.readFile(fileAbs, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function pathExists(fileAbs: string): Promise<boolean> {
  try {
    await fs.access(fileAbs);
    return true;
  } catch {
    return false;
  }
}

async function listFilesRecursive(dirAbs: string, prefix = ''): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return [];
  }
  const result: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      result.push(...(await listFilesRecursive(path.join(dirAbs, entry.name), rel)));
    } else if (entry.isFile()) {
      result.push(rel);
    }
  }
  return result;
}

async function pruneEmptyDirs(dirAbs: string, stopAt: string): Promise<void> {
  if (dirAbs === stopAt) {
    return;
  }
  let entries;
  try {
    entries = await fs.readdir(dirAbs);
  } catch {
    return;
  }
  if (entries.length === 0) {
    await fs.rmdir(dirAbs).catch(() => undefined);
    await pruneEmptyDirs(path.dirname(dirAbs), stopAt);
  }
}

/** Grava `raw/sources` e `raw/manifest.json` a partir do resultado da varredura. */
export async function writeRawSnapshot(
  kbPath: string,
  scan: ScanResult,
  generatedAt: string = new Date().toISOString(),
  options: { preserveUnselected?: boolean } = {}
): Promise<RawSnapshotResult> {
  const kbAbs = path.resolve(kbPath);
  const rawDir = path.join(kbAbs, 'raw');
  const sourcesDir = path.join(rawDir, 'sources');
  await fs.mkdir(kbAbs, { recursive: true });
  await assertSafeWikiPath(kbAbs, sourcesDir);
  await assertSafeWikiPath(kbAbs, path.join(rawDir, 'manifest.json'));
  for (const file of scan.files) {
    const relPath = cleanRelPath(file.path);
    if (!isSafeRelPath(relPath)) continue;
    const targetAbs = path.resolve(sourcesDir, relPath);
    const relative = path.relative(sourcesDir, targetAbs);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    await assertSafeWikiPath(kbAbs, targetAbs);
  }
  await fs.mkdir(sourcesDir, { recursive: true });

  const written: string[] = [];
  const reused: string[] = [];
  const previousManifest = options.preserveUnselected ? await readManifest(kbPath) : null;
  if (options.preserveUnselected && (!previousManifest ||
      typeof previousManifest.sourceRoot !== 'string' ||
      !Array.isArray(previousManifest.skipped) ||
      !previousManifest.files.every((file) => file && typeof file.path === 'string') ||
      !previousManifest.skipped.every((item) => item && typeof item.path === 'string') ||
      path.resolve(previousManifest.sourceRoot) !== path.resolve(scan.root))) {
    throw new Error('O inventário anterior da wiki não está disponível para atualização parcial.');
  }
  const sourceKey = (filePath: string): string => {
    const clean = cleanRelPath(filePath);
    return process.platform === 'win32' ? clean.toLowerCase() : clean;
  };
  const selectedPaths = new Set(scan.files.map((file) => sourceKey(file.path)));
  const manifestFiles: SourceManifestFile[] = previousManifest
    ? previousManifest.files.filter((file) => !selectedPaths.has(sourceKey(file.path)))
    : [];
  const expectedRel = new Set<string>();

  for (const file of scan.files) {
    const relPath = cleanRelPath(file.path);
    if (!isSafeRelPath(relPath)) {
      continue;
    }
    const rawPath = `raw/sources/${relPath}`;
    const targetAbs = path.resolve(kbAbs, rawPath);
    // Garante que o destino está dentro de raw/sources.
    const relToSources = toPosix(path.relative(sourcesDir, targetAbs));
    if (relToSources.startsWith('..') || path.isAbsolute(relToSources)) {
      continue;
    }
    await assertSafeWikiPath(kbAbs, targetAbs);
    expectedRel.add(relToSources);
    const existing = await readIfExists(targetAbs);
    if (existing !== null && existing === file.content) {
      reused.push(rawPath);
    } else {
      await fs.mkdir(path.dirname(targetAbs), { recursive: true });
      await assertSafeWikiPath(kbAbs, targetAbs);
      await writeWikiFile(targetAbs, file.content);
      written.push(rawPath);
    }
    manifestFiles.push({
      path: relPath,
      rawPath,
      sha256: sha256Hex(file.content),
      bytes: file.bytes,
      chars: file.chars,
      language: file.language,
      group: file.group,
    });
  }

  // Remove retratos de arquivos que não existem mais (ou mudaram de caminho).
  const removed: string[] = [];
  const existingRaw = options.preserveUnselected ? [] : await listFilesRecursive(sourcesDir);
  for (const rel of existingRaw) {
    if (!expectedRel.has(rel)) {
      const target = path.join(sourcesDir, rel);
      await assertSafeWikiPath(kbAbs, target);
      await fs.rm(target, { force: true });
      removed.push(`raw/sources/${rel}`);
      await pruneEmptyDirs(path.dirname(path.join(sourcesDir, rel)), sourcesDir);
    }
  }

  manifestFiles.sort((a, b) => a.path.localeCompare(b.path));
  const manifest: SourceManifest = {
    version: 1,
    generatedAt,
    sourceRoot: scan.root,
    folderName: scan.folderName,
    domain: previousManifest?.domain ?? scan.domain,
    files: manifestFiles,
    skipped: previousManifest
      ? previousManifest.skipped.filter((item) => !selectedPaths.has(sourceKey(item.path)))
      : scan.skipped.map((item) => ({ path: item.path, reason: item.reason })),
  };
  const manifestPath = path.join(rawDir, 'manifest.json');
  await assertSafeWikiPath(kbAbs, manifestPath);
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const previous = await readIfExists(manifestPath);
  if (previous !== manifestText) {
    await assertSafeWikiPath(kbAbs, manifestPath);
    await writeWikiFile(manifestPath, manifestText);
  }

  return { manifest, written, reused, removed };
}

/** Lê `raw/manifest.json`, se existir e for válido. */
export async function readManifest(kbPath: string): Promise<SourceManifest | null> {
  try {
    const text = await fs.readFile(path.join(kbPath, 'raw', 'manifest.json'), 'utf8');
    const data = JSON.parse(text) as SourceManifest;
    if (!data || !Array.isArray(data.files)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

/** Verifica se um arquivo existe (utilitário interno exportado para testes). */
export async function fileExists(fileAbs: string): Promise<boolean> {
  return pathExists(fileAbs);
}
