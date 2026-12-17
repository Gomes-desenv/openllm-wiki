// Utilitários de asserção independentes de src/: oráculos próprios para frontmatter, wikilinks e higiene de arquivos.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface ParsedPage {
  data: Record<string, unknown>;
  body: string;
  raw: string;
  hasFrontmatter: boolean;
}

/** Lê o frontmatter YAML (entre as duas primeiras linhas ---) e devolve dados + corpo. */
export function parseFrontmatter(markdown: string): ParsedPage {
  const text = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { data: {}, body: text, raw: text, hasFrontmatter: false };
  const data = (parseYaml(match[1]) ?? {}) as Record<string, unknown>;
  return { data, body: text.slice(match[0].length), raw: text, hasFrontmatter: true };
}

export function assertUtf8NoBomNoCrlf(content: string | Buffer, label: string): void {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new Error(`${label}: arquivo gerado contém BOM UTF-8.`);
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new Error(`${label}: arquivo gerado não é UTF-8 válido.`);
  }
  if (buf.includes(0x0d)) {
    throw new Error(`${label}: arquivo gerado contém CR (\\r); o contrato exige apenas \\n.`);
  }
}

export interface WikiLink {
  raw: string;
  target: string;
  alias?: string;
  heading?: string;
}

/** Oráculo simples de wikilinks, usado nos testes para não depender do parser de src/. */
export function extractWikilinks(markdown: string): WikiLink[] {
  const links: WikiLink[] = [];
  const re = /!?\[\[([^\[\]\n]+?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const raw = m[0];
    const inner = m[1];
    const [beforeAlias, ...aliasParts] = inner.split('|');
    const [targetPart, ...headingParts] = beforeAlias.split('#');
    const target = targetPart.trim();
    if (!target) continue;
    links.push({
      raw,
      target,
      alias: aliasParts.length ? aliasParts.join('|') : undefined,
      heading: headingParts.length ? headingParts.join('#').trim() : undefined
    });
  }
  return links;
}

/** Lista recursiva de arquivos relativos (posix) em uma pasta. */
export function listFiles(root: string, options: { only?: (rel: string) => boolean } = {}): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      if (entry.isDirectory()) walk(full);
      else if (!options.only || options.only(rel)) out.push(rel);
    }
  };
  walk(root);
  return out.sort();
}

export function listWikiPages(kbPath: string): string[] {
  return listFiles(join(kbPath, 'wiki'), { only: (rel) => rel.endsWith('.md') });
}

export function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

/** Falha se algum segredo aparecer no texto (comparação literal). */
export function assertNoSecrets(content: string, secrets: string[], label: string): void {
  for (const secret of secrets) {
    if (secret && content.includes(secret)) {
      throw new Error(`${label}: segredo vazou no conteúdo.`);
    }
  }
}

/** Data local no formato AAAA-MM-DD, como o log e o frontmatter usam. */
export function localDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
