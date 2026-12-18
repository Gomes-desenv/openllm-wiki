import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { DomainKind } from '../types';
import { sha256Hex } from '../util/hash';
import { DEFAULT_WIKI_SCHEMA_GUIDANCE, DOMAIN_PROFILES, type WikiGuidance } from './prompts';
import { readWikiFile } from '../util/nativeWikiFs';

export const MAX_WIKI_GUIDANCE_BYTES = 12 * 1024;
const GENERATED_GUIDANCE_MARKER = /^<!-- openllm-wiki-guidance-sha256: ([a-f0-9]{64}) -->\r?\n/;

export function markGeneratedGuidance(content: string): string {
  return `<!-- openllm-wiki-guidance-sha256: ${sha256Hex(content)} -->\n${content}`;
}

function isUnmodifiedGeneratedGuidance(content: string): boolean {
  const match = GENERATED_GUIDANCE_MARKER.exec(content);
  return Boolean(match && sha256Hex(content.replace(GENERATED_GUIDANCE_MARKER, '')) === match[1]);
}

async function readGuidanceFile(root: string, filePath: string, fallback: string): Promise<string> {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return fallback;
    }
    throw new Error(`Não foi possível verificar ${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${path.basename(filePath)} precisa ser um arquivo regular dentro da pasta da wiki.`);
  }
  if (stat.size > MAX_WIKI_GUIDANCE_BYTES) {
    throw new Error(
      `${path.basename(filePath)} excede o limite de ${MAX_WIKI_GUIDANCE_BYTES} bytes. Reduza o arquivo antes de gerar a wiki.`
    );
  }
  let content: string;
  try {
    content = readWikiFile(root, filePath, 'utf8');
  } catch (error) {
    throw new Error(`Não foi possível ler ${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_WIKI_GUIDANCE_BYTES) {
    throw new Error(
      `${path.basename(filePath)} excede o limite de ${MAX_WIKI_GUIDANCE_BYTES} bytes. Reduza o arquivo antes de gerar a wiki.`
    );
  }
  if (isUnmodifiedGeneratedGuidance(content)) {
    return fallback;
  }
  return content.trim() || fallback;
}

export async function readWikiGuidance(
  kbPath: string,
  domain: DomainKind,
  sourceRoot: string
): Promise<WikiGuidance> {
  const wikiPath = path.resolve(kbPath);
  const profile = DOMAIN_PROFILES[domain] ?? DOMAIN_PROFILES.general;
  const [schema, purpose] = await Promise.all([
    readGuidanceFile(wikiPath, path.join(wikiPath, 'schema.md'), DEFAULT_WIKI_SCHEMA_GUIDANCE),
    readGuidanceFile(wikiPath, path.join(wikiPath, 'purpose.md'), profile.purpose),
  ]);
  const localRootName = path.basename(path.resolve(sourceRoot));
  const sanitizedPurpose = purpose.split(sourceRoot).join(localRootName);
  return { schema, purpose: sanitizedPurpose };
}

export function wikiGuidanceHash(guidance: WikiGuidance): string {
  return sha256Hex(JSON.stringify([guidance.schema, guidance.purpose]));
}
