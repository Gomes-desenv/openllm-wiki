// Utilitários puros de hash usados para identificar notas e detectar duplicidade.
import { createHash as cryptoCreateHash } from 'node:crypto';

/** Retorna o SHA-256 hexadecimal de um texto em UTF-8. */
export function createHash(texto: string): string {
  return cryptoCreateHash('sha256').update(texto, 'utf8').digest('hex');
}

/** Compara dois textos pelo hash, sem expor o conteúdo original. */
export function mesmoConteudo(a: string, b: string): boolean {
  return createHash(a) === createHash(b);
}
