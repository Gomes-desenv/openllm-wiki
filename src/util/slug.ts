/** Geração de slugs ASCII, estáveis e seguros para nomes de arquivo. */

/** Remove acentos e normaliza para minúsculas, preservando letras a-z e números. */
export function normalizeForSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Converte um título em slug: minúsculas, sem acentos, apenas [a-z0-9-].
 * Nunca retorna vazio (fallback "pagina").
 */
export function slugify(value: string, maxLength = 60): string {
  const base = normalizeForSearch(String(value ?? ''))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const trimmed = base.slice(0, Math.max(1, maxLength)).replace(/-+$/g, '');
  return trimmed || 'pagina';
}

/**
 * Devolve um slug único em relação ao conjunto `used` e registra o resultado nele.
 * Ex.: "host" já usado vira "host-2", "host-3"...
 */
export function uniqueSlug(base: string, used: Set<string>, maxLength = 60): string {
  const first = slugify(base, maxLength);
  if (!used.has(first)) {
    used.add(first);
    return first;
  }
  let counter = 2;
  // Garante que o sufixo caiba no limite máximo.
  while (true) {
    const suffix = `-${counter}`;
    const stem = first.slice(0, Math.max(1, maxLength - suffix.length)).replace(/-+$/g, '');
    const candidate = `${stem}${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    counter += 1;
  }
}

/** Normaliza um título para comparação: sem acento, minúsculo, espaços colapsados. */
export function normalizeTitle(value: string): string {
  return normalizeForSearch(String(value ?? ''))
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
