/** Suporte a padrões glob simples para exclusão de arquivos na varredura. */

import { toPosix } from './paths';

/** Pastas sempre ignoradas pela varredura (independente de configuração). */
export const ALWAYS_IGNORED_DIRS: ReadonlySet<string> = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt',
  '.cache', '.vscode', '.idea', '.agents', '.claude', '.openbot', 'vendor',
  'target', 'bin', 'obj', '__pycache__', '.venv', 'venv', 'env', '.vscode-test',
]);

/** Nomes de arquivos de lock sempre ignorados. */
export const LOCKFILES: ReadonlySet<string> = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock', 'poetry.lock',
  'composer.lock', 'Gemfile.lock', 'go.sum',
]);

/** Converte um padrão glob em expressão regular sobre caminhos posix. */
export function globToRegExp(pattern: string): RegExp {
  let glob = toPosix(pattern.trim()).replace(/^\.\//, '');
  if (!glob) {
    return /^$/;
  }
  let regex = '';
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // "**/" casa zero ou mais diretórios; "**" no fim casa tudo.
        if (glob[i + 2] === '/') {
          regex += '(?:[^/]+/)*';
          i += 3;
        } else {
          regex += '.*';
          i += 2;
        }
      } else {
        regex += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const close = glob.indexOf('}', i);
      if (close > i) {
        const options = glob.slice(i + 1, close).split(',').map(escapeRegExp);
        regex += `(?:${options.join('|')})`;
        i = close + 1;
      } else {
        regex += '\\{';
        i += 1;
      }
    } else {
      regex += escapeRegExp(ch);
      i += 1;
    }
  }
  return new RegExp(`^${regex}$`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verdadeiro se o caminho relativo (posix) casa com o padrão.
 * - Padrões sem "/" casam com qualquer segmento do caminho (nome de arquivo ou pasta).
 * - "docs/legacy/**" também casa com a própria pasta "docs/legacy".
 * - Padrões terminados em "/" casam com a pasta e seu conteúdo.
 */
export function matchesGlob(relPath: string, pattern: string): boolean {
  const pathValue = toPosix(relPath).replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  const rawPattern = toPosix(pattern.trim()).replace(/^\.\//, '');
  if (!rawPattern || !pathValue) {
    return false;
  }
  const dirPattern = rawPattern.endsWith('/');
  const patternValue = rawPattern.replace(/^\/+|\/+$/g, '');
  if (!patternValue) {
    return false;
  }
  if (!patternValue.includes('/')) {
    // Nome simples: casa com qualquer segmento (arquivo ou diretório).
    const segments = pathValue.split('/');
    const re = globToRegExp(patternValue);
    return segments.some((segment) => re.test(segment));
  }
  const re = globToRegExp(patternValue);
  if (re.test(pathValue)) {
    return true;
  }
  // "docs/legacy/**" também deve excluir a pasta "docs/legacy" inteira.
  if (patternValue.endsWith('/**')) {
    const prefix = patternValue.slice(0, -3);
    const prefixRe = globToRegExp(prefix);
    const segments = pathValue.split('/');
    for (let len = 1; len < segments.length; len += 1) {
      if (prefixRe.test(segments.slice(0, len).join('/'))) {
        return true;
      }
    }
  }
  if (dirPattern) {
    const prefixRe = globToRegExp(patternValue);
    const segments = pathValue.split('/');
    for (let len = 1; len <= segments.length; len += 1) {
      if (prefixRe.test(segments.slice(0, len).join('/'))) {
        return true;
      }
    }
  }
  return false;
}

/** Verdadeiro se o caminho casa com qualquer um dos padrões. */
export function matchesAnyGlob(relPath: string, patterns: readonly string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) {
    return false;
  }
  for (const pattern of patterns) {
    if (typeof pattern === 'string' && pattern.trim() && matchesGlob(relPath, pattern)) {
      return true;
    }
  }
  return false;
}
