// Ponto de entrada da aplicação: recebe requisições e aplica as regras de emissão.
import { createHash } from './util/hash.ts';
import { enviarNota } from './api/client.ts';

export interface NotaFiscal {
  id: string;
  prestador: string;
  tomador: string;
  valorCentavos: number;
  emitidaEm: string;
}

const REGISTROS = new Map<string, NotaFiscal>();

export async function emitirNota(dados: Omit<NotaFiscal, 'id' | 'emitidaEm'>): Promise<NotaFiscal> {
  if (dados.valorCentavos <= 0) {
    throw new Error('O valor da nota deve ser positivo.');
  }
  const id = createHash(`${dados.prestador}:${dados.tomador}:${dados.valorCentavos}`);
  const nota: NotaFiscal = { ...dados, id, emitidaEm: new Date().toISOString() };
  REGISTROS.set(id, nota);
  return nota;
}

export async function consultarNota(id: string): Promise<NotaFiscal | undefined> {
  return REGISTROS.get(id);
}

export async function emitirERegistrar(nota: Omit<NotaFiscal, 'id' | 'emitidaEm'>): Promise<NotaFiscal> {
  const salva = await emitirNota(nota);
  await enviarNota(salva);
  return salva;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log('Nota Fiscal Fácil pronta para receber requisições.');
}
