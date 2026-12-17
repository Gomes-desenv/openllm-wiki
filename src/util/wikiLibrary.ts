import * as path from 'node:path';
import type { WikiLibraryItem } from '../types';

export function sameWikiPath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
}

export function withoutWikiLibraryReference(library: WikiLibraryItem[], kbPath: string): WikiLibraryItem[] {
  return library.filter((item) => !sameWikiPath(item.kbPath, kbPath));
}
