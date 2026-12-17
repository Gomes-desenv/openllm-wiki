// Cliente HTTP da API de notas. Toda requisição usa timeout e repassa erro legível.
import type { NotaFiscal } from '../app.ts';

export interface ClienteConfig {
  baseUrl: string;
  timeoutMs: number;
  apiKey?: string;
}

const PADRAO: ClienteConfig = { baseUrl: 'http://localhost:8787', timeoutMs: 5000 };

export async function enviarNota(nota: NotaFiscal, config: Partial<ClienteConfig> = {}): Promise<void> {
  const { baseUrl, timeoutMs, apiKey } = { ...PADRAO, ...config };
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), timeoutMs);
  try {
    const resposta = await fetch(`${baseUrl}/notas`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify(nota),
      signal: controlador.signal
    });
    if (!resposta.ok) {
      throw new Error(`API respondeu ${resposta.status}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function listarNotas(periodo: { de: string; ate: string }, config: Partial<ClienteConfig> = {}): Promise<NotaFiscal[]> {
  const { baseUrl, timeoutMs } = { ...PADRAO, ...config };
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), timeoutMs);
  try {
    const resposta = await fetch(`${baseUrl}/notas?de=${periodo.de}&ate=${periodo.ate}`, { signal: controlador.signal });
    if (!resposta.ok) {
      throw new Error(`API respondeu ${resposta.status}`);
    }
    return (await resposta.json()) as NotaFiscal[];
  } finally {
    clearTimeout(timer);
  }
}
