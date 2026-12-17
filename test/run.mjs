// Roda a suíte unitária: compila com esbuild e executa com o test runner nativo do Node (sem dependências extras).
// Uso: node test/run.mjs [filtro-no-nome-do-arquivo]
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, buildUnitTests } from './build.mjs';

const filter = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2].toLowerCase() : null;

if (!existsSync(`${REPO_ROOT}/package.json`)) {
  console.error('[test] package.json não encontrado em', REPO_ROOT);
  process.exit(1);
}

let files;
try {
  files = await buildUnitTests();
} catch (error) {
  console.error('[test] build falhou. Rode com mais detalhes: node test/build.mjs');
  console.error(error);
  process.exit(1);
}

if (filter) files = files.filter((file) => file.toLowerCase().includes(filter));
if (files.length === 0) {
  console.error(`[test] nenhum teste encontrado${filter ? ` para o filtro "${filter}"` : ''} em test/unit.`);
  process.exit(1);
}

console.log(`[test] ${files.length} arquivo(s) de teste -> node --test`);
const args = ['--test', '--test-reporter=spec', ...files];
const child = spawn(process.execPath, args, { stdio: 'inherit', cwd: REPO_ROOT, env: { ...process.env, OPENLLM_REPO_ROOT: REPO_ROOT } });
child.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 1);
});
