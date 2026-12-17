/** Conjuntos de caminhos e utilitários de caminho relativo seguro. */

/** Converte separadores do Windows em barras normais. */
export function toPosix(filePath: string): string {
  return String(filePath ?? '').replace(/\\/g, '/');
}

/** Remove BOM, normaliza quebras de linha para \n e remove \r solto. */
export function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** Remove "./" iniciais, barras duplicadas e barras finais. */
export function cleanRelPath(relPath: string): string {
  let value = toPosix(relPath).trim();
  value = value.replace(/^\.\/+/, '').replace(/\/+/g, '/').replace(/\/+$/, '');
  return value;
}

/**
 * Verifica se um caminho relativo é seguro: não é absoluto, não tem drive,
 * não contém segmentos ".." e não é vazio nem ".".
 */
export function isSafeRelPath(relPath: string): boolean {
  if (typeof relPath !== 'string') {
    return false;
  }
  const value = toPosix(relPath).trim();
  if (!value || value.startsWith('/') || /^[a-zA-Z]:/.test(value) || value.startsWith('~')) {
    return false;
  }
  // Remove query/anchor de links markdown antes de validar.
  const bare = value.split(/[?#]/)[0];
  const segments = bare.split('/');
  for (const segment of segments) {
    if (segment === '..' || segment === '.') {
      return false;
    }
  }
  if (segments.some((segment) => segment.includes('\0'))) {
    return false;
  }
  return !bare.split('/').some((segment, index) => index === 0 && segment === '');
}

/** Junta segmentos seguros em um caminho relativo posix. */
export function joinRel(...parts: string[]): string {
  return cleanRelPath(parts.map((p) => toPosix(p).replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/'));
}

/** Comprimento máximo de caminho aceito em validações. */
const MAX_PATH_LENGTH = 4096;

/**
 * Resolve `relPath` dentro de `rootAbs` e devolve o caminho absoluto normalizado.
 * Retorna `null` se o caminho for inseguro ou escapar da raiz.
 */
export function resolveInside(rootAbs: string, relPath: string | undefined | null, pathApi: PathApi): string | null {
  if (typeof relPath !== 'string') {
    return null;
  }
  const raw = toPosix(relPath).trim();
  if (!raw || raw.length > MAX_PATH_LENGTH || raw.includes('\0')) {
    return null;
  }
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw) || raw.startsWith('~')) {
    return null;
  }
  const segments = raw.split('/');
  if (segments.some((segment) => segment === '..')) {
    return null;
  }
  const root = pathApi.resolve(rootAbs);
  const resolved = pathApi.resolve(root, ...segments.filter((s) => s !== '' && s !== '.'));
  if (!isInside(root, resolved, pathApi)) {
    return null;
  }
  return resolved;
}

/** Subconjunto mínimo da API `path` do Node, para manter o módulo testável. */
export interface PathApi {
  resolve(...parts: string[]): string;
  relative(from: string, to: string): string;
  basename(p: string, ext?: string): string;
  dirname(p: string): string;
  join(...parts: string[]): string;
  sep: string;
}

/** Verdadeiro se `candidate` é igual a `root` ou está dentro dele (comparação case-insensitive no Windows). */
export function isInside(root: string, candidate: string, pathApi: PathApi): boolean {
  const rel = pathApi.relative(root, candidate);
  if (rel === '') {
    return true;
  }
  if (rel.startsWith('..')) {
    return false;
  }
  // No Windows, caminhos em drives diferentes retornam absolutos.
  return !/^[a-zA-Z]:/.test(rel) && !rel.startsWith('/') && !rel.startsWith('\\');
}

/** Converte um caminho absoluto em relativo posix a partir de `rootAbs`. */
export function toRelPosix(rootAbs: string, absPath: string, pathApi: PathApi): string {
  return toPosix(pathApi.relative(rootAbs, absPath));
}

/** Escapa um texto para uso dentro de HTML (fallback textual do webview). */
export function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Valida nome de pasta da wiki: sem separadores nem caracteres proibidos. */
export function sanitizeFolderName(value: string, fallback = 'openllm-wiki'): string {
  const cleaned = String(value ?? '').trim().replace(/[\\/:*?"<>|]/g, '').replace(/^\.+/, '').trim();
  return cleaned || fallback;
}
