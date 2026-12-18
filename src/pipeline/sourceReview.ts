import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ScanFile, ScanResult } from '../types';
import { detectDomain } from './scanner';
import { normalizeNewlines } from '../util/paths';

export function hasScannableSourcesInScope(scan: ScanResult, scopePaths: ReadonlySet<string>): boolean {
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const normalizedScope = new Set([...scopePaths].map(normalize));
  return scan.files.some((file) => normalizedScope.has(normalize(file.path)));
}

export async function reviewedSourcesUnchanged(files: readonly ScanFile[]): Promise<boolean> {
  for (const file of files) {
    try {
      const stat = await fs.lstat(file.absPath);
      if (!stat.isFile() || normalizeNewlines(await fs.readFile(file.absPath, 'utf8')) !== file.content) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  return true;
}

export function preservesIncrementalInventory(scan: ScanResult, reviewed: ScanResult, previousPaths: readonly string[]): boolean {
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const selected = new Set(reviewed.files.map((file) => normalize(file.path)));
  return reviewed.files.length === scan.files.length && previousPaths.every((filePath) => selected.has(normalize(filePath)));
}

/** Retorna a varredura exata aprovada pelo usuário, sem arquivos desmarcados. */
export function selectReviewedSources(scan: ScanResult, selectedPaths: readonly string[]): ScanResult {
  const selected = new Set(selectedPaths.map((entry) => String(entry).replace(/\\/g, '/')));
  if (selected.size === 0) {
    throw new Error('Selecione pelo menos uma fonte antes de continuar.');
  }

  const byPath = new Map(scan.files.map((file) => [file.path, file]));
  for (const filePath of selected) {
    if (!byPath.has(filePath)) {
      throw new Error(`A fonte selecionada não pertence à varredura aprovada: ${filePath}`);
    }
  }

  const files = scan.files.filter((file) => selected.has(file.path));
  const excluded = scan.files
    .filter((file) => !selected.has(file.path))
    .map((file) => ({ path: file.path, reason: 'user-excluded' as const, bytes: file.bytes }));
  return {
    ...scan,
    files,
    skipped: [...scan.skipped, ...excluded],
    domain: detectDomain(files),
    totalChars: files.reduce((total, file) => total + file.content.length, 0),
  };
}

/** Confere que uma varredura já revisada continua vinculada à pasta solicitada. */
export function validateReviewedSources(scan: ScanResult, sourceRoot: string): void {
  const root = path.resolve(sourceRoot);
  if (path.resolve(scan.root) !== root) {
    throw new Error('A prévia aprovada pertence a outra pasta. Faça a revisão das fontes novamente.');
  }
  if (scan.files.length === 0) {
    throw new Error('A prévia aprovada não contém fontes selecionadas.');
  }
  const seen = new Set<string>();
  for (const file of scan.files) {
    const rel = file.path.replace(/\\/g, '/');
    const resolved = path.resolve(root, rel);
    const key = rel.toLowerCase();
    if (!rel || rel.startsWith('/') || rel.split('/').some((part) => part === '..') || seen.has(key) || resolved !== path.resolve(file.absPath)) {
      throw new Error('A prévia aprovada contém um caminho inválido. Faça a revisão das fontes novamente.');
    }
    seen.add(key);
  }
}
