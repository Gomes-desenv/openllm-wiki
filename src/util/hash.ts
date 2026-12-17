import { createHash } from 'node:crypto';

/** SHA-256 em hexadecimal minúsculo de um texto UTF-8. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Versão curta do hash (primeiros 12 caracteres), útil em logs e chaves. */
export function shortHash(text: string): string {
  return sha256Hex(text).slice(0, 12);
}
