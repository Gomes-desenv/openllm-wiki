// Empacota cada teste unitário (test/unit/**/*.test.ts) com esbuild para out-test/unit/.
// O alias `vscode` aponta para test/helpers/vscode-stub.ts: testes de contrato rodam sem o VS Code.
import { build } from 'esbuild';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const UNIT_DIR = join(REPO_ROOT, 'test', 'unit');
const OUT_DIR = join(REPO_ROOT, 'out-test', 'unit');
const VSCODE_STUB = join(REPO_ROOT, 'test', 'helpers', 'vscode-stub.ts');

export function listUnitTests() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.test\.ts$/.test(entry.name)) out.push(full);
    }
  };
  walk(UNIT_DIR);
  return out.sort();
}

/** Compila um conjunto de arquivos .ts para .mjs em out-test/<outSubdir>, retornando os caminhos gerados. */
export async function bundleEntries(entries, outSubdir, options = {}) {
  const outRoot = join(REPO_ROOT, 'out-test', outSubdir);
  mkdirSync(outRoot, { recursive: true });
  const outputs = [];
  for (const entry of entries) {
    const rel = relative(options.baseDir ?? dirname(entry), entry).replace(/\\/g, '/');
    const outfile = join(outRoot, rel.replace(/\.ts$/, '.mjs'));
    mkdirSync(dirname(outfile), { recursive: true });
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: options.platform ?? 'node',
      format: options.format ?? 'esm',
      target: options.target ?? 'node22',
      sourcemap: 'inline',
      logLevel: 'warning',
      alias: { vscode: VSCODE_STUB },
      external: options.external ?? DEFAULT_EXTERNAL,
      define: options.define
    });
    outputs.push(outfile);
  }
  return outputs;
}

// Dependências de runtime ficam externas para o Node resolver de node_modules (evita require dinâmico em bundle ESM).
const DEFAULT_EXTERNAL = ['yaml', 'markdown-it', 'd3-force'];

export async function buildUnitTests({ clean = true } = {}) {
  if (clean) rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const entries = listUnitTests();
  const outputs = await bundleEntries(entries, 'unit', { baseDir: UNIT_DIR });
  return outputs;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const started = Date.now();
  buildUnitTests()
    .then((outputs) => {
      console.log(`[test] ${outputs.length} arquivo(s) compilado(s) em ${Date.now() - started} ms -> out-test/unit`);
    })
    .catch((error) => {
      console.error('[test] falha no build dos testes:', error);
      process.exit(1);
    });
}
