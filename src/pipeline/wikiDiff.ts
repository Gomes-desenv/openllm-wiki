import type { GraphData, WikiDiffFile, WikiPageMeta, WikiUpdateDiff } from '../types';

const MAX_FILES = 12;
const MAX_LINES_PER_SIDE = 48;

function unmatchedLines(lines: string[], other: string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of other) counts.set(line, (counts.get(line) ?? 0) + 1);
  const unmatched: string[] = [];
  for (const line of lines) {
    const count = counts.get(line) ?? 0;
    if (count > 0) counts.set(line, count - 1);
    else unmatched.push(line);
  }
  return unmatched;
}

/** Produces a bounded, review-only summary of generated wiki page changes. */
export function createWikiUpdateDiff(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  changedSources: string[],
  limits: { maxFiles?: number; maxLinesPerSide?: number } = {}
): WikiUpdateDiff {
  const maxFiles = limits.maxFiles ?? MAX_FILES;
  const maxLines = limits.maxLinesPerSide ?? MAX_LINES_PER_SIDE;
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const files: WikiDiffFile[] = [];
  let truncated = false;
  for (const pagePath of paths) {
    const oldText = before.get(pagePath);
    const newText = after.get(pagePath);
    if (oldText === newText) continue;
    const status = oldText === undefined ? 'added' : newText === undefined ? 'removed' : 'updated';
    const oldLines = oldText?.split(/\r?\n/) ?? [];
    const newLines = newText?.split(/\r?\n/) ?? [];
    const removedLines = unmatchedLines(oldLines, newLines);
    const addedLines = unmatchedLines(newLines, oldLines);
    const reordered = oldText !== undefined && newText !== undefined && oldText !== newText && removedLines.length === 0 && addedLines.length === 0;
    if (reordered) {
      removedLines.push('[linhas reordenadas]');
      addedLines.push('[linhas reordenadas]');
    }
    const removals = removedLines.slice(0, maxLines);
    const additions = addedLines.slice(0, maxLines);
    if (removedLines.length > maxLines || addedLines.length > maxLines) truncated = true;
    files.push({ path: pagePath, status, additions, removals, reordered });
    if (files.length >= maxFiles) {
      truncated ||= paths.slice(paths.indexOf(pagePath) + 1).some((candidate) => before.get(candidate) !== after.get(candidate));
      break;
    }
  }
  return { changedSources: [...new Set(changedSources)].slice(0, 24), files, truncated };
}

/** Expands changed sources to sources cited by wiki pages up to two graph edges away. */
export function sourcesWithinTwoConnections(
  changedSources: string[],
  pages: WikiPageMeta[],
  graph: GraphData
): Set<string> {
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const changed = new Set(changedSources.map(normalize));
  const pageByPath = new Map(pages.map((page) => [normalize(page.path), page]));
  const neighbors = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    const a = normalize(edge.source);
    const b = normalize(edge.target);
    if (!neighbors.has(a)) neighbors.set(a, new Set());
    if (!neighbors.has(b)) neighbors.set(b, new Set());
    neighbors.get(a)?.add(b);
    neighbors.get(b)?.add(a);
  }
  const distance = new Map<string, number>();
  const queue: string[] = [];
  for (const page of pages) {
    if (page.sources.some((source) => changed.has(normalize(source)))) {
      const pagePath = normalize(page.path);
      distance.set(pagePath, 0);
      queue.push(pagePath);
    }
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    const depth = distance.get(current) ?? 0;
    if (depth >= 2) continue;
    for (const next of neighbors.get(current) ?? []) {
      if (distance.has(next)) continue;
      distance.set(next, depth + 1);
      queue.push(next);
    }
  }
  const result = new Set(changedSources.map((source) => source.replace(/\\/g, '/').replace(/^\.\//, '')));
  for (const pagePath of distance.keys()) {
    const page = pageByPath.get(pagePath);
    for (const source of page?.sources ?? []) result.add(source.replace(/\\/g, '/').replace(/^\.\//, ''));
  }
  return result;
}
