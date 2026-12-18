import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ScanFile, ScanResult, SourceManifestFile, SourceManifestSkipped } from '../types';
import { sha256Hex } from '../util/hash';
import { isSafeRelPath, normalizeNewlines, resolveInside } from '../util/paths';
import { sameWikiPath } from '../util/wikiLibrary';
import { assertSafeWikiPath, writeWikiFile } from '../util/safeWikiPath';
import { listWikiDirectory, readWikiFile, renameWikiPathNative, wikiPathKind } from '../util/nativeWikiFs';

const RECORD_NAME = '.openllm-proposal.json';
const STAGE_PREFIX = '.openllm-review-';

export interface SourceFingerprint {
  path: string;
  sha256: string;
}

export interface StoredProposal {
  version: 1;
  id: string;
  queueItemId: string;
  sourceRoot: string;
  changedPaths: string[];
  beforeSnapshotHash: string;
  reviewedSources: SourceFingerprint[];
}

const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

export function fingerprintSources(files: readonly ScanFile[]): SourceFingerprint[] {
  return files.map((file) => ({ path: file.path, sha256: sha256Hex(file.content) }));
}

export async function fingerprintsUnchanged(sourceRoot: string, files: readonly SourceFingerprint[]): Promise<boolean> {
  for (const file of files) {
    const absolute = resolveInside(sourceRoot, file.path, path);
    if (!absolute || !isSafeRelPath(file.path)) return false;
    try {
      const stat = await fs.lstat(absolute);
      if (!stat.isFile() || sha256Hex(normalizeNewlines(await fs.readFile(absolute, 'utf8'))) !== file.sha256) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  return true;
}

export function matchesReviewedInventory(scan: ScanResult, files: readonly SourceFingerprint[]): boolean {
  const expected = new Map(files.map((file) => [normalize(file.path), file.sha256]));
  return expected.size === scan.files.length &&
    scan.files.every((file) => expected.get(normalize(file.path)) === sha256Hex(file.content));
}

export function changedManifestSources(
  scan: ScanResult,
  previous: readonly SourceManifestFile[],
  skipped: readonly SourceManifestSkipped[]
): string[] {
  const excluded = new Set(skipped.filter((file) => file.reason === 'user-excluded').map((file) => normalize(file.path)));
  const current = new Map(scan.files.filter((file) => !excluded.has(normalize(file.path)))
    .map((file) => [normalize(file.path), sha256Hex(file.content)]));
  const old = new Map(previous.map((file) => [normalize(file.path), file.sha256]));
  const changed = new Set<string>();
  for (const [filePath, hash] of current) if (old.get(filePath) !== hash) changed.add(filePath);
  for (const [filePath, hash] of old) if (current.get(filePath) !== hash) changed.add(filePath);
  return [...changed].sort();
}

function validRecord(value: unknown, sourceRoot: string): value is StoredProposal {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<StoredProposal>;
  if (record.version !== 1 || typeof record.id !== 'string' || !/^[a-f0-9]{16}$/.test(record.id) ||
      typeof record.queueItemId !== 'string' || !/^[a-f0-9]{16}$/.test(record.queueItemId) ||
      typeof record.sourceRoot !== 'string' || !path.isAbsolute(record.sourceRoot) ||
      !sameWikiPath(record.sourceRoot, sourceRoot) ||
      typeof record.beforeSnapshotHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.beforeSnapshotHash) ||
      !Array.isArray(record.changedPaths) || !record.changedPaths.every((item) => typeof item === 'string' && isSafeRelPath(item)) ||
      !Array.isArray(record.reviewedSources) || record.reviewedSources.length === 0) return false;
  const seen = new Set<string>();
  return record.reviewedSources.every((item) => {
    if (!item || typeof item.path !== 'string' || !isSafeRelPath(item.path) || !resolveInside(sourceRoot, item.path, path) ||
        typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) return false;
    const key = normalize(item.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function saveProposalRecord(kbPath: string, stage: string, record: StoredProposal): Promise<void> {
  const temporary = path.join(stage, `${RECORD_NAME}.tmp`);
  await assertSafeWikiPath(kbPath, stage);
  await writeWikiFile(kbPath, temporary, JSON.stringify(record), { exclusive: true });
  const recordPath = path.join(stage, RECORD_NAME);
  await assertSafeWikiPath(kbPath, recordPath);
  renameWikiPathNative(kbPath, temporary, recordPath, true);
  await assertSafeWikiPath(kbPath, recordPath);
}

export async function loadProposalRecords(kbPath: string, sourceRoot: string): Promise<{
  proposals: Array<{ stage: string; record: StoredProposal }>;
  invalidStages: string[];
  completedStages: string[];
}> {
  await assertSafeWikiPath(kbPath, kbPath);
  const proposals: Array<{ stage: string; record: StoredProposal }> = [];
  const invalidStages: string[] = [];
  const completedStages: string[] = [];
  const entries = listWikiDirectory(kbPath, kbPath);
  for (const name of entries) {
    if (!name.startsWith(STAGE_PREFIX)) continue;
    const stage = path.join(kbPath, name);
    try {
      if (wikiPathKind(kbPath, stage) !== 'directory') continue;
      const recordPath = path.join(stage, RECORD_NAME);
      let recordExists = true;
      try {
        await fs.lstat(recordPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        recordExists = false;
      }
      if (!recordExists) {
        const finishedPath = `${recordPath}.finished`;
        await fs.lstat(finishedPath);
        const finished = wikiPathKind(kbPath, finishedPath);
        if (finished !== 'file') throw new Error('Registro inválido');
        completedStages.push(stage);
        continue;
      }
      if (wikiPathKind(kbPath, recordPath) !== 'file') throw new Error('Registro inválido');
      const content = readWikiFile(kbPath, recordPath);
      if (content.length > 5_000_000) throw new Error('Registro inválido');
      const record: unknown = JSON.parse(content.toString('utf8'));
      if (!validRecord(record, sourceRoot)) throw new Error('Registro inválido');
      proposals.push({ stage, record });
    } catch {
      invalidStages.push(stage);
    }
  }
  return { proposals, invalidStages, completedStages };
}

export async function retireProposalRecord(kbPath: string, stage: string): Promise<void> {
  const recordPath = path.join(stage, RECORD_NAME);
  const finishedPath = `${recordPath}.finished`;
  await assertSafeWikiPath(kbPath, recordPath);
  await assertSafeWikiPath(kbPath, finishedPath);
  renameWikiPathNative(kbPath, recordPath, finishedPath);
  await assertSafeWikiPath(kbPath, finishedPath);
}
