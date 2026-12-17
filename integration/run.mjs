#!/usr/bin/env node
// Lançador da integração no VS Code real (Extension Host), sem mocha e sem @vscode/test-electron.
//
// O que faz:
//  1. compila a extensão (node esbuild.js) — a menos que --skip-build seja passado;
//  2. empacota integration/index.ts -> out-test/integration/index.js (CJS, external vscode);
//  3. abre o VS Code instalado com --extensionDevelopmentPath e --extensionTestsPath
//     em um perfil temporário e isolado (user-data-dir e extensions-dir próprios);
//  4. mostra o resultado, lê out-test/integration-report.json e devolve o exit code.
//
// Uso: node integration/run.mjs [--only=<substring>] [--timeout=<ms>] [--keep] [--skip-build] [--verbose]
// Requer que a extensão compile (src/extension.ts deve existir na Fase 2).
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleIntegration, INTEGRATION_ENTRY } from './build.mjs';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPORT_PATH = join(REPO_ROOT, 'out-test', 'integration-report.json');
const VSCODE_UPDATE_MUTEX = /currently being updated|vscode-updating/i;

function parseArgs(argv) {
  const opts = { only: '', timeoutMs: Number(process.env.OPENLLM_IT_TIMEOUT_MS ?? 300_000), keep: false, skipBuild: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--keep') opts.keep = true;
    else if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--verbose') opts.verbose = true;
    else if (arg.startsWith('--only=')) opts.only = arg.slice('--only='.length);
    else if (arg === '--only') opts.only = argv[++i] ?? '';
    else if (arg.startsWith('--timeout=')) opts.timeoutMs = Number(arg.slice('--timeout='.length));
    else if (arg === '--help' || arg === '-h') {
      console.log('Uso: node integration/run.mjs [--only=<substring>] [--timeout=<ms>] [--keep] [--skip-build] [--verbose]');
      process.exit(0);
    } else {
      console.error(`[integration] argumento desconhecido: ${arg}`);
      process.exit(64);
    }
  }
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) opts.timeoutMs = 300_000;
  return opts;
}

/** Localiza o executável do VS Code instalado. OPENLLM_VSCODE_EXE tem prioridade. */
function findVsCodeExe() {
  const candidates = [];
  if (process.env.OPENLLM_VSCODE_EXE) candidates.push(process.env.OPENLLM_VSCODE_EXE);
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? '';
    const programFiles = process.env.ProgramFiles ?? 'C:/Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)';
    candidates.push(
      join(local, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      join(programFiles, 'Microsoft VS Code', 'Code.exe'),
      join(programFilesX86, 'Microsoft VS Code', 'Code.exe'),
      join(local, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
      join(programFiles, 'Microsoft VS Code Insiders', 'Code - Insiders.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
      '/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Electron',
      '/Applications/VSCodium.app/Contents/MacOS/Electron'
    );
  } else {
    candidates.push('/usr/share/code/code', '/usr/bin/code', '/snap/code/current/usr/share/code/code', '/usr/share/codium/codium', '/usr/bin/codium');
  }
  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // tenta o próximo
    }
  }
  return null;
}

function runExtensionBuild() {
  console.log('[integration] build da extensão: node esbuild.js');
  const result = spawnSync(process.execPath, ['esbuild.js'], { cwd: REPO_ROOT, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error('[integration] o build da extensão falhou (veja a saída acima).');
    console.error('[integration] na Fase 1 isso é esperado se src/extension.ts ainda não existe; rode novamente na Fase 2.');
    process.exit(2);
  }
  if (!existsSync(join(REPO_ROOT, 'out', 'extension.js'))) {
    console.error('[integration] out/extension.js não foi gerado pelo build.');
    process.exit(2);
  }
}

function findExthostLogs(userDataDir) {
  const logsRoot = join(userDataDir, 'logs');
  const found = [];
  if (!existsSync(logsRoot)) return found;
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (/exthost\.log$/i.test(entry.name)) found.push(full);
    }
  };
  walk(logsRoot, 0);
  return found;
}

function scanExthostLogs(userDataDir) {
  const hits = [];
  for (const file of findExthostLogs(userDataDir)) {
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (/\bopenllm\b/i.test(line) && /(error|exception|unhandled|rejei|failed|falh)/i.test(line)) {
        hits.push(line.trim().slice(0, 300));
        if (hits.length >= 25) return hits;
      }
    }
  }
  return hits;
}

function killTree(child) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // melhor esforço
  }
}

function removeDirSafe(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch {
    // perfil temporário pode ficar para trás se algum processo ainda o estiver usando
  }
}

function printReport(report) {
  if (!report) return;
  console.log(`\n[integration] VS Code ${report.vscodeVersion} | início ${report.startedAt} | fim ${report.finishedAt}`);
  for (const suiteName of [...new Set(report.results.map((r) => r.suite))]) {
    console.log(`  ${suiteName}`);
    for (const r of report.results.filter((x) => x.suite === suiteName)) {
      const mark = r.status === 'passed' ? 'PASS' : r.status === 'failed' ? 'FAIL' : 'SKIP';
      console.log(`    ${mark}  ${r.name} (${r.durationMs} ms)`);
      if (r.status === 'failed' && r.error) {
        console.log(`          ${String(r.error).split('\n').join('\n          ')}`);
      }
    }
  }
  const c = report.counts;
  console.log(`\n[integration] ${c.passed} passou, ${c.failed} falhou, ${c.skipped} pulado`);
}

const opts = parseArgs(process.argv.slice(2));

const exe = findVsCodeExe();
if (!exe) {
  console.error('[integration] executável do VS Code não encontrado.');
  console.error('[integration] Defina OPENLLM_VSCODE_EXE apontando para Code.exe (ou instale o VS Code no caminho padrão).');
  process.exit(2);
}

if (!opts.skipBuild) runExtensionBuild();
else if (!existsSync(join(REPO_ROOT, 'out', 'extension.js'))) {
  console.error('[integration] --skip-build foi usado, mas out/extension.js não existe. Rode antes: node esbuild.js');
  process.exit(2);
}

try {
  await bundleIntegration();
} catch (error) {
  console.error('[integration] falha ao empacotar integration/index.ts:', error);
  process.exit(2);
}

// Perfil temporário e isolado: não toca nas configurações nem nas extensões do usuário.
const baseTmp = mkdtempSync(join(tmpdir(), 'openllm-it-'));
const userDataDir = join(baseTmp, 'user-data');
const extensionsDir = join(baseTmp, 'extensions');
const workspaceDir = join(baseTmp, 'workspace');
mkdirSync(userDataDir, { recursive: true });
mkdirSync(extensionsDir, { recursive: true });
mkdirSync(workspaceDir, { recursive: true });
cpSync(join(REPO_ROOT, 'test', 'fixtures', 'sample-folder'), workspaceDir, { recursive: true });

rmSync(REPORT_PATH, { force: true });

const env = { ...process.env };
// Se a integração for disparada de dentro de um terminal do VS Code, essas variáveis fariam o Code.exe rodar como Node.
delete env.ELECTRON_RUN_AS_NODE;
delete env.VSCODE_IPC_HOOK_CLI;
env.OPENLLM_REPO_ROOT = REPO_ROOT;
env.OPENLLM_TEST_REPORT = REPORT_PATH;
if (opts.only) env.OPENLLM_TEST_ONLY = opts.only;
else delete env.OPENLLM_TEST_ONLY;

const args = [
  `--extensionDevelopmentPath=${REPO_ROOT}`,
  `--extensionTestsPath=${INTEGRATION_ENTRY}`,
  `--user-data-dir=${userDataDir}`,
  `--extensions-dir=${extensionsDir}`,
  '--disable-extensions',
  '--disable-workspace-trust',
  '--disable-telemetry',
  '--disable-updates',
  '--skip-welcome',
  '--skip-release-notes',
  '--disable-gpu',
  '--new-window',
  workspaceDir
];

console.log(`[integration] VS Code: ${exe}`);
console.log(`[integration] perfil temporário: ${baseTmp}`);
console.log(`[integration] extensão: ${REPO_ROOT}${opts.only ? ` | filtro: "${opts.only}"` : ''}`);
console.log('[integration] aguardando o Extension Host executar as suítes...\n');

const started = Date.now();
let output = '';
const MAX_OUTPUT = 400_000;
let timedOut = false;

const child = spawn(exe, args, { env, cwd: REPO_ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

const echo = (chunk, stream) => {
  const text = chunk.toString('utf8');
  if (output.length < MAX_OUTPUT) output += text;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (opts.verbose || /\[openllm-qa\]|\[suite\]|^\s*(PASS|FAIL)\s|\[limpeza\]|currently being updated/i.test(line)) {
      (stream === 'stderr' ? process.stderr : process.stdout).write(`[code] ${line}\n`);
    }
  }
};
child.stdout?.on('data', (chunk) => echo(chunk, 'stdout'));
child.stderr?.on('data', (chunk) => echo(chunk, 'stderr'));

const timer = setTimeout(() => {
  timedOut = true;
  console.error(`\n[integration] TEMPO ESGOTADO após ${opts.timeoutMs} ms. Encerrando o processo do VS Code (PID ${child.pid ?? '?'}).`);
  killTree(child);
}, opts.timeoutMs);

const exit = await new Promise((resolve) => {
  child.once('error', (error) => resolve({ code: null, signal: null, spawnError: error }));
  child.once('exit', (code, signal) => resolve({ code, signal, spawnError: null }));
});
clearTimeout(timer);

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
const updateMutex = VSCODE_UPDATE_MUTEX.test(output);

let report = null;
if (existsSync(REPORT_PATH)) {
  try {
    report = JSON.parse(readFileSync(REPORT_PATH, 'utf8'));
  } catch (error) {
    console.error(`[integration] relatório existe mas não pôde ser lido: ${String(error)}`);
  }
}

if (exit.spawnError) {
  console.error(`[integration] não foi possível iniciar o VS Code: ${String(exit.spawnError)}`);
  removeDirSafe(baseTmp);
  process.exit(2);
}

if (updateMutex) {
  console.error('\n[integration] BLOQUEADO: o VS Code está sendo atualizado neste computador ("Code is currently being updated" / mutex vscode-updating).');
  console.error('[integration] Não é um bug da extensão. Aguarde o instalador terminar, feche e reabra o VS Code, e rode de novo.');
  console.error(`[integration] Saída do processo (${elapsed}s, exit=${String(exit.code)}):`);
  console.error(output.split(/\r?\n/).filter(Boolean).slice(-8).map((l) => `  ${l}`).join('\n'));
  if (!opts.keep) removeDirSafe(baseTmp);
  process.exit(3);
}

printReport(report);

if (report && report.unhandled?.length) {
  console.log('\n[integration] rejeições/erros não tratados no Extension Host:');
  for (const item of report.unhandled) console.log(`  - ${item}`);
}

const logHits = scanExthostLogs(userDataDir);
if (logHits.length > 0) {
  console.log('\n[integration] linhas de erro relacionadas a "openllm" no exthost.log (até 25):');
  for (const line of logHits) console.log(`  ${line}`);
}

const ok = !timedOut && exit.code === 0 && Boolean(report) && report.counts.failed === 0 && (report.unhandled?.length ?? 0) === 0;

if (!report && !ok) {
  console.error(`\n[integration] nenhum relatório foi gravado em ${REPORT_PATH} (exit=${String(exit.code)}, sinal=${String(exit.signal)}, ${elapsed}s).`);
  console.error('[integration] Últimas linhas da saída do VS Code:');
  console.error(output.split(/\r?\n/).filter(Boolean).slice(-30).map((l) => `  ${l}`).join('\n') || '  (sem saída)');
} else if (!ok) {
  console.error(`\n[integration] FALHOU em ${elapsed}s (exit=${String(exit.code)}${timedOut ? ', tempo esgotado' : ''}).`);
} else {
  console.log(`\n[integration] OK em ${elapsed}s.`);
}

if (opts.keep || (!ok && report)) {
  console.log(`[integration] perfil temporário preservado para diagnóstico: ${baseTmp}`);
} else {
  removeDirSafe(baseTmp);
}

process.exit(ok ? 0 : 1);
