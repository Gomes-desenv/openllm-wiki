// Estado compartilhado entre suítes da mesma execução de integração (ordem definida em suite/index.ts).
import type { FakeOpenAiServer } from './fake-llm-server';

export interface SharedCleanup {
  label: string;
  run: () => Promise<void> | void;
}

export const cleanups: SharedCleanup[] = [];

export function onCleanup(label: string, run: () => Promise<void> | void): void {
  cleanups.push({ label, run });
}

export async function runCleanups(log: (line: string) => void): Promise<void> {
  while (cleanups.length > 0) {
    const item = cleanups.pop()!;
    try {
      await item.run();
      log(`[limpeza] ${item.label}: ok`);
    } catch (error) {
      log(`[limpeza] ${item.label}: falhou (${String(error)})`);
    }
  }
}

/** Servidor falso ativo durante a execução (para conferir que lint/refresh não o chamam). */
export const fake: { server?: FakeOpenAiServer } = {};

/** Dados da wiki gerada na suíte 04, reutilizados pelas suítes seguintes. */
export const generated: {
  workspace?: string;
  kbPath?: string;
  sourceFolderName?: string;
  chatCallsAfterGenerate?: number;
} = {};
