// Empacota integration/index.ts -> out-test/integration/index.js (CJS, external `vscode`).
// Usado por integration/run.mjs e também standalone (ex.: antes de depurar por F5 com a config "Extension Tests").
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const INTEGRATION_OUT_DIR = join(REPO_ROOT, 'out-test', 'integration');
export const INTEGRATION_ENTRY = join(INTEGRATION_OUT_DIR, 'index.js');

export async function bundleIntegration() {
  rmSync(INTEGRATION_OUT_DIR, { recursive: true, force: true });
  mkdirSync(INTEGRATION_OUT_DIR, { recursive: true });
  await build({
    entryPoints: [join(REPO_ROOT, 'integration', 'index.ts')],
    outfile: INTEGRATION_ENTRY,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
    sourcemap: 'inline',
    logLevel: 'warning'
  });
  return INTEGRATION_ENTRY;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  bundleIntegration()
    .then((outfile) => console.log(`[integration] bundle gerado: ${outfile}`))
    .catch((error) => {
      console.error('[integration] falha ao empacotar integration/index.ts:', error);
      process.exit(1);
    });
}
