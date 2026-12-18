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
import {
  listWikiDirectory,
  makeWikiDirectory,
  readWikiFile,
  removeWikiPathNative,
  wikiPathKind,
} from '../util/nativeWikiFs';

export interface RawSnapshotResult {
  manifest: SourceManifest;
  /** Caminhos relativos (à wiki) efetivamente gravados. */
  written: string[];
  /** Caminhos que já estavam idênticos e foram reaproveitados. */
  reused: string[];
  /** Retratos antigos removidos de `raw/sources`. */
  removed: string[];
}

async function readIfExists(root: string, fileAbs: string): Promise<string | null> {
  try {
    await fs.lstat(fileAbs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return readWikiFile(root, fileAbs, 'utf8');
}

async function pathExists(fileAbs: string): Promise<boolean> {
  try {
    await fs.access(fileAbs);
    return true;
  } catch {
    return false;
  }
}

async function listFilesRecursive(root: string, dirAbs: string, prefix = ''): Promise<string[]> {
  const result: string[] = [];
  for (const name of listWikiDirectory(root, dirAbs)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const absolute = path.join(dirAbs, name);
    const kind = wikiPathKind(root, absolute);
    if (kind === 'directory') {
      result.push(...(await listFilesRecursive(root, absolute, rel)));
    } else if (kind === 'file') {
      result.push(rel);
    } else {
      throw new Error(`Link simbólico não permitido em retrato da wiki: ${absolute}`);
    }
  }
  return result;
}

async function pruneEmptyDirs(root: string, dirAbs: string, stopAt: string): Promise<void> {
  if (dirAbs === stopAt) {
    return;
  }
  if (listWikiDirectory(root, dirAbs).length === 0) {
    removeWikiPathNative(root, dirAbs);
    await pruneEmptyDirs(root, path.dirname(dirAbs), stopAt);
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
  makeWikiDirectory(kbAbs, sourcesDir, true);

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
    const existing = await readIfExists(kbAbs, targetAbs);
    if (existing !== null && existing === file.content) {
      reused.push(rawPath);
    } else {
      await assertSafeWikiPath(kbAbs, targetAbs);
      await writeWikiFile(kbAbs, targetAbs, file.content);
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
  const existingRaw = options.preserveUnselected ? [] : await listFilesRecursive(kbAbs, sourcesDir);
  for (const rel of existingRaw) {
    if (!expectedRel.has(rel)) {
      const target = path.join(sourcesDir, rel);
      await assertSafeWikiPath(kbAbs, target);
      removeWikiPathNative(kbAbs, target);
      removed.push(`raw/sources/${rel}`);
      await pruneEmptyDirs(kbAbs, path.dirname(path.join(sourcesDir, rel)), sourcesDir);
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
  const previous = await readIfExists(kbAbs, manifestPath);
  if (previous !== manifestText) {
    await assertSafeWikiPath(kbAbs, manifestPath);
    await writeWikiFile(kbAbs, manifestPath, manifestText);
  }

  return { manifest, written, reused, removed };
}

/** Lê `raw/manifest.json`, se existir e for válido. */
export async function readManifest(kbPath: string): Promise<SourceManifest | null> {
  const root = path.resolve(kbPath);
  try {
    await fs.lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const manifestPath = path.join(root, 'raw', 'manifest.json');
  await assertSafeWikiPath(root, manifestPath);
  try {
    const text = readWikiFile(root, manifestPath, 'utf8');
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
