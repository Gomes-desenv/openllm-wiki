/**
 * Versionamento da wiki: retratos numerados (0.0.1, 0.0.2…) das páginas,
 * de `schema.md`/`purpose.md` e do grafo, guardados em `.openllm-versions/`
 * com conteúdo deduplicado por SHA-256. Permite listar, comparar (texto e
 * grafo) e restaurar versões sem depender de Git.
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type {
  GraphData,
  GraphEdge,
  GraphNode,
  VersionCompareResult,
  VersionGraphStatus,
  WikiVersionInfo,
  WikiVersionsState,
} from '../types';
import { assertSafeWikiPath } from '../util/safeWikiPath';
import { cleanRelPath, isSafeRelPath } from '../util/paths';
import { recomputeGraph } from './graph';
import { createWikiUpdateDiff } from './wikiDiff';

export const VERSIONS_DIR = '.openllm-versions';
const INDEX_FILE = 'index.json';
const ROOT_FILES = ['schema.md', 'purpose.md'];
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export type VersionBump = 'patch' | 'minor' | 'major';

interface VersionManifest {
  version: string;
  createdAt: string;
  note: string;
  files: Record<string, string>;
  graph: GraphData;
}

interface VersionIndex {
  schema: 1;
  versions: WikiVersionInfo[];
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function versionsRoot(kbPath: string): string {
  return path.join(path.resolve(kbPath), VERSIONS_DIR);
}

function parseVersion(version: string): [number, number, number] | null {
  const match = VERSION_RE.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function compareVersionLabels(a: string, b: string): number {
  const pa = parseVersion(a) ?? [0, 0, 0];
  const pb = parseVersion(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** Próximo número de versão: começa em 0.0.1 e incrementa a parte pedida. */
export function nextVersionLabel(existing: readonly string[], bump: VersionBump = 'patch'): string {
  const latest = existing.filter((v) => parseVersion(v)).sort(compareVersionLabels).pop();
  const [major, minor, patch] = latest ? parseVersion(latest)! : [0, 0, 0];
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, filePath);
}

async function readIndex(kbPath: string): Promise<VersionIndex> {
  const index = await readJson<VersionIndex>(path.join(versionsRoot(kbPath), INDEX_FILE));
  if (!index || !Array.isArray(index.versions)) return { schema: 1, versions: [] };
  return {
    schema: 1,
    versions: index.versions.filter((v) => v && typeof v.version === 'string' && parseVersion(v.version)).sort((a, b) => compareVersionLabels(a.version, b.version)),
  };
}

async function listFilesRecursive(dirAbs: string, prefix: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await listFilesRecursive(path.join(dirAbs, entry.name), rel)));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) files.push(rel);
  }
  return files;
}

/** Conteúdo versionável atual: páginas de `wiki/` e orientações da raiz. */
export async function readVersionableFiles(kbPath: string): Promise<Map<string, string>> {
  const kbAbs = path.resolve(kbPath);
  const rels = (await listFilesRecursive(path.join(kbAbs, 'wiki'), 'wiki')).sort();
  const files = new Map<string, string>();
  for (const rel of [...rels, ...ROOT_FILES]) {
    try {
      files.set(rel, await fs.readFile(path.join(kbAbs, rel), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return files;
}

async function readCurrentGraph(kbPath: string): Promise<GraphData> {
  const graph = await readJson<GraphData>(path.join(path.resolve(kbPath), '.openllm', 'graph.json'));
  return graph && Array.isArray(graph.nodes) && Array.isArray(graph.edges) ? graph : { nodes: [], edges: [], generatedAt: '' };
}

function fingerprint(files: ReadonlyMap<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [rel, content] of [...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) result[rel] = sha256(content);
  return result;
}

function sameFingerprint(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

async function loadManifest(kbPath: string, version: string): Promise<VersionManifest> {
  if (!parseVersion(version)) throw new Error(`Versão inválida: ${version}`);
  const manifest = await readJson<VersionManifest>(path.join(versionsRoot(kbPath), 'manifests', `${version}.json`));
  if (!manifest) throw new Error(`Versão ${version} não encontrada.`);
  return manifest;
}

async function loadManifestFiles(kbPath: string, manifest: VersionManifest): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const [rel, hash] of Object.entries(manifest.files)) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error(`Retrato corrompido na versão ${manifest.version}: ${rel}`);
    files.set(rel, await fs.readFile(path.join(versionsRoot(kbPath), 'blobs', hash), 'utf8'));
  }
  return files;
}

/** Estado das versões: lista e se o conteúdo atual difere da última versão. */
export async function getVersionsState(kbPath: string): Promise<WikiVersionsState> {
  const index = await readIndex(kbPath);
  const latest = index.versions[index.versions.length - 1] ?? null;
  let dirty = true;
  if (latest) {
    const manifest = await loadManifest(kbPath, latest.version).catch(() => null);
    dirty = !manifest || !sameFingerprint(manifest.files, fingerprint(await readVersionableFiles(kbPath)));
  }
  return { versions: index.versions.slice().reverse(), latest: latest?.version ?? null, dirty };
}

export interface CreateVersionResult {
  info: WikiVersionInfo;
  created: boolean;
}

/**
 * Salva o estado atual como nova versão. Se nada mudou desde a última,
 * devolve a última versão sem criar outra.
 */
export async function createVersion(
  kbPath: string,
  options: { note?: string; bump?: VersionBump; now?: Date } = {},
): Promise<CreateVersionResult> {
  const kbAbs = path.resolve(kbPath);
  const root = versionsRoot(kbAbs);
  await assertSafeWikiPath(kbAbs, root);
  const files = await readVersionableFiles(kbAbs);
  if (files.size === 0) throw new Error('A wiki ainda não tem páginas para versionar.');
  const index = await readIndex(kbAbs);
  const hashes = fingerprint(files);
  const latest = index.versions[index.versions.length - 1];
  if (latest) {
    const manifest = await loadManifest(kbAbs, latest.version).catch(() => null);
    if (manifest && sameFingerprint(manifest.files, hashes)) return { info: latest, created: false };
  }
  await fs.mkdir(path.join(root, 'blobs'), { recursive: true });
  for (const [rel, content] of files) {
    const blob = path.join(root, 'blobs', hashes[rel]);
    try {
      await fs.writeFile(blob, content, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const graph = await readCurrentGraph(kbAbs);
  const version = nextVersionLabel(index.versions.map((v) => v.version), options.bump);
  const createdAt = (options.now ?? new Date()).toISOString();
  const note = String(options.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const manifest: VersionManifest = { version, createdAt, note, files: hashes, graph };
  await writeJsonAtomic(path.join(root, 'manifests', `${version}.json`), manifest);
  const info: WikiVersionInfo = {
    version,
    createdAt,
    note,
    pageCount: [...files.keys()].filter((rel) => rel.startsWith('wiki/')).length,
    linkCount: graph.edges.length,
  };
  await writeJsonAtomic(path.join(root, INDEX_FILE), { schema: 1, versions: [...index.versions, info] } satisfies VersionIndex);
  return { info, created: true };
}

function pagePathOf(rel: string): boolean {
  return rel.startsWith('wiki/');
}

/** Status de nós e arestas entre dois grafos; nós alterados = página com conteúdo diferente. */
export function diffGraphs(
  before: GraphData,
  after: GraphData,
  beforeFiles: ReadonlyMap<string, string>,
  afterFiles: ReadonlyMap<string, string>,
): { graph: GraphData; status: VersionGraphStatus } {
  const status: VersionGraphStatus = { nodes: {}, edges: {} };
  const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const nodes: GraphNode[] = [...after.nodes];
  for (const node of after.nodes) {
    if (!beforeNodes.has(node.id)) status.nodes[node.id] = 'added';
    else if (beforeFiles.get(node.path) !== afterFiles.get(node.path)) status.nodes[node.id] = 'changed';
  }
  for (const node of before.nodes) {
    if (!afterNodes.has(node.id)) {
      status.nodes[node.id] = 'removed';
      nodes.push(node);
    }
  }
  const afterEdges = new Map(after.edges.map((e) => [e.id, e]));
  const beforeEdges = new Map(before.edges.map((e) => [e.id, e]));
  const edges: GraphEdge[] = [...after.edges];
  for (const edge of after.edges) if (!beforeEdges.has(edge.id)) status.edges[edge.id] = 'added';
  for (const edge of before.edges) {
    if (!afterEdges.has(edge.id)) {
      status.edges[edge.id] = 'removed';
      edges.push(edge);
    }
  }
  return { graph: { nodes, edges, generatedAt: after.generatedAt }, status };
}

/** Compara duas versões (ou uma versão com o estado atual, `to = 'current'`). */
export async function compareVersions(kbPath: string, from: string, to: string): Promise<VersionCompareResult> {
  const fromManifest = await loadManifest(kbPath, from);
  const fromFiles = await loadManifestFiles(kbPath, fromManifest);
  let toFiles: Map<string, string>;
  let toGraph: GraphData;
  if (to === 'current') {
    toFiles = await readVersionableFiles(kbPath);
    toGraph = await readCurrentGraph(kbPath);
  } else {
    const toManifest = await loadManifest(kbPath, to);
    toFiles = await loadManifestFiles(kbPath, toManifest);
    toGraph = toManifest.graph;
  }
  const diff = createWikiUpdateDiff(fromFiles, toFiles, [], { maxFiles: 200, maxLinesPerSide: 400 });
  const { graph, status } = diffGraphs(fromManifest.graph, toGraph, fromFiles, toFiles);
  const counts = { added: 0, removed: 0, changed: 0 };
  for (const file of diff.files) {
    if (!pagePathOf(file.path)) continue;
    if (file.status === 'added') counts.added += 1;
    else if (file.status === 'removed') counts.removed += 1;
    else counts.changed += 1;
  }
  const edgeCounts = { added: 0, removed: 0 };
  for (const value of Object.values(status.edges)) edgeCounts[value] += 1;
  return { from, to, diff, graph, status, pages: counts, links: edgeCounts };
}

/**
 * Restaura uma versão: antes, salva o estado atual como nova versão (se mudou),
 * para que a restauração também possa ser desfeita.
 */
export async function restoreVersion(kbPath: string, version: string, now = new Date()): Promise<{ backup: WikiVersionInfo }> {
  const kbAbs = path.resolve(kbPath);
  const manifest = await loadManifest(kbAbs, version);
  const target = await loadManifestFiles(kbAbs, manifest);
  for (const rel of target.keys()) {
    if (!isSafeRelPath(rel) || cleanRelPath(rel) !== rel || !(rel.startsWith('wiki/') || ROOT_FILES.includes(rel))) {
      throw new Error(`Caminho inválido na versão ${version}: ${rel}`);
    }
  }
  const backup = await createVersion(kbAbs, { note: `Antes de restaurar a versão ${version}`, now });
  const current = await readVersionableFiles(kbAbs);
  for (const rel of current.keys()) {
    if (!target.has(rel) && rel.startsWith('wiki/')) {
      const abs = path.join(kbAbs, rel);
      await assertSafeWikiPath(kbAbs, abs);
      await fs.rm(abs, { force: true });
    }
  }
  for (const [rel, content] of target) {
    if (current.get(rel) === content) continue;
    const abs = path.join(kbAbs, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await assertSafeWikiPath(kbAbs, abs);
    await fs.writeFile(abs, content, 'utf8');
  }
  await recomputeGraph(kbAbs, now);
  return { backup: backup.info };
}
