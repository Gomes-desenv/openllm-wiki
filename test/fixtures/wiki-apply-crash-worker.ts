import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { applyManagedWikiArtifacts } from '../../src/pipeline/wikiApply';

async function main(): Promise<void> {
  const [mode, live, stage] = process.argv.slice(2);
  if (!mode || !live || !stage) throw new Error('Argumentos ausentes.');
  const rename: typeof fs.rename = async (from, to) => {
    await fs.rename(from, to);
    if ((mode === 'backup' && String(to).endsWith(path.join('backups', '.openllm'))) ||
        (mode === 'install' && String(from).endsWith(path.join('prepared', 'raw')))) {
      process.exit(73);
    }
  };
  await applyManagedWikiArtifacts(stage, live, {
    rename,
    afterCommit: async () => {
      if (mode === 'committed') process.exit(73);
    },
  });
  throw new Error('A interrupção esperada não ocorreu.');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
