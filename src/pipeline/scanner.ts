/**
 * Varredura da pasta escolhida: percorre a árvore sem seguir links simbólicos,
 * ignora pastas de máquina, lockfiles, minificados e binários, e ordena os
 * arquivos por prioridade (docs de topo, código, configuração, dados).
 * Módulo puro em relação ao VS Code: só usa Node.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type {
  DomainKind,
  FileGroup,
  ScanFile,
  ScanOptions,
  ScanResult,
  ScanSkipped,
} from '../types';
import { ALWAYS_IGNORED_DIRS, LOCKFILES, matchesAnyGlob } from '../util/glob';
import { normalizeNewlines, toPosix } from '../util/paths';

export const DEFAULT_SCAN_LIMITS = {
  maxFiles: 300,
  maxFileBytes: 524288,
  maxTotalChars: 1200000,
  excludeGlobs: [] as string[],
  wikiFolderName: 'openllm-wiki',
} as const;

const LOCKFILE_NAMES = new Set<string>(Array.from(LOCKFILES, (name) => name.toLowerCase()));
const MINIFIED_RE = /\.min\.(js|css|mjs|cjs)$|\.map$/i;

/** Arquivos e pastas de segredo ignorados por padrão para não copiar chaves para raw/ nem enviá-las à IA. */
const SECRET_DIR_NAMES = new Set(['.ssh', '.aws', '.gnupg', '.kube']);
const SECRET_FILE_NAMES = new Set([
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.htpasswd',
  '.pgpass',
  '.git-credentials',
  '.dockercfg',
  'credentials.json',
  'service-account.json',
  'serviceaccount.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
]);
const SECRET_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.ppk', '.kdbx', '.ovpn', '.gpg', '.pgp']);
const ENV_TEMPLATE_RE = /\.env\.(example|sample|template|dist)$/i;

/**
 * Detecta arquivos que costumam conter segredos (.env, chaves privadas, credenciais).
 * Modelos públicos como .env.example e .env.sample continuam sendo analisados.
 */
export function isSecretFile(relPath: string, fileName?: string): boolean {
  const base = (fileName ?? relPath.split('/').pop() ?? '').toLowerCase();
  const lowerPath = relPath.replace(/\\/g, '/').toLowerCase();
  const segments = lowerPath.split('/');
  if (segments.some((segment) => SECRET_DIR_NAMES.has(segment))) {
    return true;
  }
  if (lowerPath.endsWith('.docker/config.json')) {
    return true;
  }
  if (base === '.env' || (base.startsWith('.env.') && !ENV_TEMPLATE_RE.test(base))) {
    return true;
  }
  if (SECRET_FILE_NAMES.has(base)) {
    return true;
  }
  if (SECRET_EXTENSIONS.has(path.extname(base))) {
    return true;
  }
  // Chaves privadas SSH (id_rsa, id_ed25519_sk etc.); a chave pública .pub não é segredo.
  if (/^id_(rsa|dsa|ecdsa|ed25519)(?:_sk)?(\.|$)/.test(base) && !base.endsWith('.pub')) {
    return true;
  }
  return false;
}

/** Extensões conhecidas: idioma, grupo e prioridade de leitura. */
interface ExtInfo {
  language: string;
  group: FileGroup;
}

const EXT_TABLE: Record<string, ExtInfo> = {};

function register(exts: string[], info: ExtInfo): void {
  for (const ext of exts) {
    EXT_TABLE[ext] = info;
  }
}

// Documentos
register(
  ['.md', '.mdx', '.markdown', '.mdown', '.mkd', '.rst', '.adoc', '.asciidoc', '.org', '.txt', '.text', '.tex', '.latex', '.rtf', '.html', '.htm', '.xhtml', '.ipynb'],
  { language: 'markdown', group: 'doc' }
);
EXT_TABLE['.txt'] = { language: 'text', group: 'doc' };
EXT_TABLE['.html'] = { language: 'html', group: 'doc' };
EXT_TABLE['.htm'] = { language: 'html', group: 'doc' };
EXT_TABLE['.tex'] = { language: 'latex', group: 'doc' };
EXT_TABLE['.ipynb'] = { language: 'notebook', group: 'doc' };

// Código-fonte
register(
  ['.ts', '.mts', '.cts', '.tsx'], { language: 'typescript', group: 'code' }
);
register(['.js', '.mjs', '.cjs', '.jsx'], { language: 'javascript', group: 'code' });
register(['.py', '.pyw'], { language: 'python', group: 'code' });
register(['.rb', '.rake', '.gemspec'], { language: 'ruby', group: 'code' });
register(['.go'], { language: 'go', group: 'code' });
register(['.rs'], { language: 'rust', group: 'code' });
register(['.java'], { language: 'java', group: 'code' });
register(['.kt', '.kts'], { language: 'kotlin', group: 'code' });
register(['.c', '.h'], { language: 'c', group: 'code' });
register(['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'], { language: 'cpp', group: 'code' });
register(['.cs'], { language: 'csharp', group: 'code' });
register(['.php'], { language: 'php', group: 'code' });
register(['.swift'], { language: 'swift', group: 'code' });
register(['.scala', '.sc'], { language: 'scala', group: 'code' });
register(['.sh', '.bash', '.zsh', '.fish', '.ksh'], { language: 'shell', group: 'code' });
register(['.ps1', '.psm1', '.psd1'], { language: 'powershell', group: 'code' });
register(['.bat', '.cmd'], { language: 'batch', group: 'code' });
register(['.sql'], { language: 'sql', group: 'code' });
register(['.vue'], { language: 'vue', group: 'code' });
register(['.svelte'], { language: 'svelte', group: 'code' });
register(['.astro'], { language: 'astro', group: 'code' });
register(['.dart'], { language: 'dart', group: 'code' });
register(['.lua'], { language: 'lua', group: 'code' });
register(['.r'], { language: 'r', group: 'code' });
register(['.pl', '.pm'], { language: 'perl', group: 'code' });
register(['.ex', '.exs'], { language: 'elixir', group: 'code' });
register(['.erl', '.hrl'], { language: 'erlang', group: 'code' });
register(['.clj', '.cljs', '.cljc'], { language: 'clojure', group: 'code' });
register(['.hs', '.lhs'], { language: 'haskell', group: 'code' });
register(['.fs', '.fsx', '.fsi'], { language: 'fsharp', group: 'code' });
register(['.groovy'], { language: 'groovy', group: 'code' });
register(['.sol'], { language: 'solidity', group: 'code' });
register(['.zig'], { language: 'zig', group: 'code' });
register(['.nim'], { language: 'nim', group: 'code' });
register(['.v'], { language: 'verilog', group: 'code' });
register(['.asm', '.s'], { language: 'assembly', group: 'code' });
register(['.css', '.scss', '.sass', '.less', '.styl'], { language: 'css', group: 'code' });
register(['.graphql', '.gql'], { language: 'graphql', group: 'code' });
register(['.proto'], { language: 'protobuf', group: 'code' });
register(['.prisma'], { language: 'prisma', group: 'code' });
register(['.m', '.mm'], { language: 'objective-c', group: 'code' });
register(['.vhd', '.vhdl'], { language: 'vhdl', group: 'code' });
register(['.jl'], { language: 'julia', group: 'code' });
register(['.cr'], { language: 'crystal', group: 'code' });
register(['.elm'], { language: 'elm', group: 'code' });
register(['.tf', '.tfvars', '.hcl'], { language: 'hcl', group: 'config' });

// Configuração
register(
  ['.json', '.jsonc', '.json5', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.xml', '.plist', '.editorconfig', '.env', '.npmrc', '.nvmrc', '.babelrc', '.eslintrc', '.prettierrc', '.stylelintrc', '.dockerignore', '.gitignore', '.gitattributes', '.csproj', '.vbproj', '.fsproj', '.sln', '.slnx', '.vcxproj', '.props', '.targets', '.mk', '.mak', '.cmake'],
  { language: 'config', group: 'config' }
);

// Dados
register(
  ['.csv', '.tsv', '.jsonl', '.ndjson', '.geojson', '.svg', '.srt', '.vtt', '.log', '.dat', '.srt'],
  { language: 'data', group: 'data' }
);
EXT_TABLE['.csv'] = { language: 'csv', group: 'data' };
EXT_TABLE['.tsv'] = { language: 'tsv', group: 'data' };
EXT_TABLE['.jsonl'] = { language: 'jsonl', group: 'data' };
EXT_TABLE['.ndjson'] = { language: 'jsonl', group: 'data' };
EXT_TABLE['.svg'] = { language: 'svg', group: 'data' };
EXT_TABLE['.log'] = { language: 'log', group: 'data' };

/** Nomes de arquivo sem extensão (ou compostos) reconhecidos. */
const NAME_TABLE: Record<string, ExtInfo> = {
  dockerfile: { language: 'dockerfile', group: 'config' },
  containerfile: { language: 'dockerfile', group: 'config' },
  makefile: { language: 'makefile', group: 'code' },
  gnumakefile: { language: 'makefile', group: 'code' },
  cmakelists: { language: 'cmake', group: 'config' },
  jenkinsfile: { language: 'groovy', group: 'config' },
  vagrantfile: { language: 'ruby', group: 'config' },
  procfile: { language: 'config', group: 'config' },
  gemfile: { language: 'ruby', group: 'config' },
  rakefile: { language: 'ruby', group: 'code' },
  justfile: { language: 'just', group: 'code' },
  codeowners: { language: 'config', group: 'config' },
  license: { language: 'text', group: 'doc' },
  licence: { language: 'text', group: 'doc' },
  readme: { language: 'markdown', group: 'doc' },
  changelog: { language: 'markdown', group: 'doc' },
  contributing: { language: 'markdown', group: 'doc' },
  authors: { language: 'text', group: 'doc' },
  notice: { language: 'text', group: 'doc' },
  '.gitignore': { language: 'config', group: 'config' },
  '.gitattributes': { language: 'config', group: 'config' },
  '.dockerignore': { language: 'config', group: 'config' },
  '.editorconfig': { language: 'ini', group: 'config' },
  '.npmrc': { language: 'ini', group: 'config' },
  '.nvmrc': { language: 'text', group: 'config' },
  '.env': { language: 'dotenv', group: 'config' },
  '.prettierrc': { language: 'json', group: 'config' },
  '.babelrc': { language: 'json', group: 'config' },
  'package.json': { language: 'json', group: 'config' },
  'tsconfig.json': { language: 'json', group: 'config' },
};

const TOP_DOC_RE = /^(readme|changelog|contributing|license|licence|notice|authors|architecture|design|overview|index)(\.|$)/i;

/** Classifica um arquivo por nome/extensão. Retorna `null` para extensão desconhecida. */
export function classifyFile(fileName: string): ExtInfo | null {
  const lower = fileName.toLowerCase();
  if (NAME_TABLE[lower]) {
    return NAME_TABLE[lower];
  }
  // Dockerfile.dev, Makefile.win, README.md etc.
  const baseStem = lower.replace(/\.(md|txt|rst|markdown|html?|adoc)$/i, '');
  if (NAME_TABLE[baseStem]) {
    return NAME_TABLE[baseStem];
  }
  if (/^dockerfile([.-].*)?$/i.test(lower)) {
    return { language: 'dockerfile', group: 'config' };
  }
  if (/^makefile([.-].*)?$/i.test(lower)) {
    return { language: 'makefile', group: 'code' };
  }
  if (/^(readme|changelog|contributing|license|licence|notice|authors)([.-].*)?$/i.test(lower)) {
    return { language: lower.endsWith('.md') ? 'markdown' : 'text', group: 'doc' };
  }
  // Classify by the rightmost suffix only: `Xxx.py.md` is Markdown, not Python.
  const ext = path.extname(lower);
  if (ext && EXT_TABLE[ext]) {
    return EXT_TABLE[ext];
  }
  if (lower.startsWith('.env.')) {
    return { language: 'dotenv', group: 'config' };
  }
  return null;
}

/** Prioridade de leitura: documentos de topo, código, configuração, dados, outros. */
export function priorityRank(relPath: string, info: ExtInfo): number {
  const base = path.posix.basename(relPath).toLowerCase();
  if (info.group === 'doc') {
    if (relPath.startsWith('docs/') || TOP_DOC_RE.test(base)) {
      return 0;
    }
    return 2;
  }
  switch (info.group) {
    case 'code':
      return 1;
    case 'config':
      return 2;
    case 'data':
      return 3;
    default:
      return 4;
  }
}

/** Detecta binário pelo conteúdo: byte NUL ou muitos caracteres de controle. */
export function looksBinary(buf: Uint8Array): boolean {
  const len = Math.min(buf.length, 8192);
  if (len === 0) {
    return false;
  }
  let suspicious = 0;
  for (let i = 0; i < len; i += 1) {
    const byte = buf[i];
    if (byte === 0) {
      return true;
    }
    // Caracteres de controle que não são tab/LF/CR/escape/formfeed.
    if (byte < 9 || (byte > 13 && byte < 27) || byte === 127) {
      suspicious += 1;
    }
  }
  return suspicious / len > 0.3;
}

/** Regra de domínio: software >= 25% de código; documents >= 50% de docs; senão general. */
export function detectDomain(files: readonly { group: FileGroup }[]): DomainKind {
  const total = files.length;
  if (total === 0) {
    return 'general';
  }
  let code = 0;
  let docs = 0;
  for (const file of files) {
    if (file.group === 'code') {
      code += 1;
    } else if (file.group === 'doc') {
      docs += 1;
    }
  }
  if (code / total >= 0.25) {
    return 'software';
  }
  if (docs / total >= 0.5) {
    return 'documents';
  }
  return 'general';
}

interface Candidate {
  relPath: string;
  absPath: string;
  priority: number;
  order: number;
}

/** Varre a pasta e devolve os arquivos textuais dentro dos limites configurados. */
export async function scanFolder(root: string, options: Partial<ScanOptions> = {}): Promise<ScanResult> {
  const rootAbs = path.resolve(root);
  const opts: ScanOptions = {
    maxFiles: options.maxFiles ?? DEFAULT_SCAN_LIMITS.maxFiles,
    maxFileBytes: options.maxFileBytes ?? DEFAULT_SCAN_LIMITS.maxFileBytes,
    maxTotalChars: options.maxTotalChars ?? DEFAULT_SCAN_LIMITS.maxTotalChars,
    excludeGlobs: options.excludeGlobs ?? [],
    wikiFolderName: options.wikiFolderName ?? DEFAULT_SCAN_LIMITS.wikiFolderName,
    excludeAbsPath: options.excludeAbsPath,
  };
  const folderName = path.basename(rootAbs) || rootAbs;
  const skipped: ScanSkipped[] = [];
  const candidates: Candidate[] = [];
  const warnings: string[] = [];
  let filesSeen = 0;
  let order = 0;

  const excludedAbs = new Set<string>();
  if (opts.excludeAbsPath) {
    excludedAbs.add(path.resolve(opts.excludeAbsPath).toLowerCase());
  }
  if (opts.wikiFolderName) {
    excludedAbs.add(path.resolve(rootAbs, opts.wikiFolderName).toLowerCase());
  }

  const statRoot = await fs.stat(rootAbs).catch(() => null);
  if (!statRoot || !statRoot.isDirectory()) {
    throw new Error(`A pasta selecionada não existe ou não é uma pasta: ${rootAbs}`);
  }

  async function walk(dirAbs: string, dirRel: string): Promise<void> {
    const entries = await fs.readdir(dirAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = path.join(dirAbs, entry.name);
      const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      const relPosix = toPosix(rel);
      if (entry.isSymbolicLink()) {
        skipped.push({ path: relPosix, reason: 'symlink' });
        continue;
      }
      const lowerName = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (ALWAYS_IGNORED_DIRS.has(lowerName) || lowerName === opts.wikiFolderName?.toLowerCase() || lowerName === 'axon-wiki') {
          continue;
        }
        if (SECRET_DIR_NAMES.has(lowerName) || lowerName === '.docker') {
          skipped.push({ path: relPosix, reason: 'secret' });
          continue;
        }
        if (excludedAbs.has(path.resolve(abs).toLowerCase())) {
          continue;
        }
        if (matchesAnyGlob(relPosix, opts.excludeGlobs) || matchesAnyGlob(`${relPosix}/`, opts.excludeGlobs)) {
          skipped.push({ path: relPosix, reason: 'excluded' });
          continue;
        }
        try {
          await walk(abs, relPosix);
        } catch {
          warnings.push(`Não foi possível ler a pasta ${relPosix}.`);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      filesSeen += 1;
      // Ignores baratos por nome antes de ler o arquivo.
      if (LOCKFILE_NAMES.has(lowerName)) {
        skipped.push({ path: relPosix, reason: 'lockfile' });
        continue;
      }
      if (MINIFIED_RE.test(lowerName)) {
        skipped.push({ path: relPosix, reason: 'minified' });
        continue;
      }
      if (isSecretFile(relPosix, entry.name)) {
        skipped.push({ path: relPosix, reason: 'secret' });
        continue;
      }
      if (matchesAnyGlob(relPosix, opts.excludeGlobs)) {
        skipped.push({ path: relPosix, reason: 'excluded' });
        continue;
      }
      const classified = classifyFile(entry.name);
      let info = classified;
      if (!info) {
        // Extensão desconhecida: só inclui se parecer texto (sem NUL).
        try {
          const handle = await fs.open(abs, 'r');
          try {
            const head = Buffer.alloc(8192);
            const { bytesRead } = await handle.read(head, 0, head.length, 0);
            if (bytesRead === 0 || looksBinary(head.subarray(0, bytesRead))) {
              skipped.push({ path: relPosix, reason: 'binary' });
              continue;
            }
          } finally {
            await handle.close();
          }
          info = { language: 'text', group: 'other' };
        } catch {
          skipped.push({ path: relPosix, reason: 'unreadable' });
          continue;
        }
      }
      candidates.push({
        relPath: relPosix,
        absPath: abs,
        priority: priorityRank(relPosix, info),
        order: order++,
      });
    }
  }

  try {
    await walk(rootAbs, '');
  } catch (error) {
    warnings.push(`A varredura encontrou um problema: ${error instanceof Error ? error.message : String(error)}`);
  }

  candidates.sort((a, b) => a.priority - b.priority || a.relPath.localeCompare(b.relPath) || a.order - b.order);

  const files: ScanFile[] = [];
  let totalChars = 0;
  let truncated = false;

  for (const candidate of candidates) {
    if (files.length >= opts.maxFiles) {
      skipped.push({ path: candidate.relPath, reason: 'limit-files' });
      truncated = true;
      continue;
    }
    let stat;
    try {
      stat = await fs.stat(candidate.absPath);
    } catch {
      skipped.push({ path: candidate.relPath, reason: 'unreadable' });
      continue;
    }
    if (stat.size > opts.maxFileBytes) {
      skipped.push({ path: candidate.relPath, reason: 'too-large', bytes: stat.size });
      continue;
    }
    let buffer: Buffer;
    try {
      buffer = await fs.readFile(candidate.absPath);
    } catch {
      skipped.push({ path: candidate.relPath, reason: 'unreadable' });
      continue;
    }
    if (looksBinary(buffer)) {
      skipped.push({ path: candidate.relPath, reason: 'binary' });
      continue;
    }
    const rawText = buffer.toString('utf8');
    const content = normalizeNewlines(rawText);
    const chars = content.length;
    if (totalChars + chars > opts.maxTotalChars && files.length > 0) {
      skipped.push({ path: candidate.relPath, reason: 'limit-chars', bytes: stat.size });
      truncated = true;
      continue;
    }
    let info = classifyFile(path.basename(candidate.absPath));
    if (!info) {
      info = { language: 'text', group: 'other' };
    }
    files.push({
      path: candidate.relPath,
      absPath: candidate.absPath,
      bytes: buffer.length,
      chars,
      language: info.language,
      group: info.group,
      content,
    });
    totalChars += chars;
    if (files.length >= opts.maxFiles) {
      truncated = true;
    }
  }

  // Ordem alfabética dos ignorados para saída determinística.
  skipped.sort((a, b) => a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason));

  return {
    root: rootAbs,
    folderName,
    domain: detectDomain(files),
    files,
    skipped,
    filesSeen,
    totalChars,
    truncated: truncated || skipped.some((item) => item.reason.startsWith('limit-')),
    warnings,
  };
}
