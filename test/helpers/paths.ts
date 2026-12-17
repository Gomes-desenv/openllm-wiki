// Resolve caminhos do repositório independentemente do diretório de onde o teste foi chamado.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

let cached: string | null = null;

export function repoRoot(): string {
  if (cached) return cached;
  const here = dirname(fileURLToPath(import.meta.url));
  const seeds = [process.env.OPENLLM_REPO_ROOT, process.cwd(), here].filter((s): s is string => Boolean(s));
  for (const seed of seeds) {
    let dir = resolve(seed);
    for (let depth = 0; depth < 8; depth++) {
      if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'docs', 'ARQUITETURA.md'))) {
        cached = dir;
        return dir;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error(`Raiz do openllm-wiki não encontrada. Sementes: ${seeds.join(' | ')}`);
}

export function fixturesDir(): string {
  return join(repoRoot(), 'test', 'fixtures');
}

export function sampleFolder(): string {
  return join(fixturesDir(), 'sample-folder');
}

/** Lê uma resposta simulada do modelo em test/fixtures/llm. */
export function llmFixture(name: string): string {
  return readFileSync(join(fixturesDir(), 'llm', name), 'utf8');
}

/** Lê e faz parse de um JSON de test/fixtures/llm. */
export function llmJsonFixture<T = unknown>(name: string): T {
  return JSON.parse(llmFixture(name)) as T;
}

export function outTestDir(...parts: string[]): string {
  return join(repoRoot(), 'out-test', ...parts);
}
