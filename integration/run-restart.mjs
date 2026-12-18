import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const executable = process.env.OPENLLM_VSCODE_EXE ||
  join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe');
if (!existsSync(executable)) throw new Error('VS Code não encontrado para o teste de reinício.');

const buildResult = spawnSync(process.execPath, ['esbuild.js'], { cwd: root, stdio: 'inherit' });
if (buildResult.status !== 0) process.exit(buildResult.status ?? 1);
const output = join(root, 'out-test', 'restart', 'index.cjs');
mkdirSync(dirname(output), { recursive: true });
await build({
  entryPoints: [join(root, 'integration', 'restart.ts')],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  logLevel: 'warning',
});

const base = mkdtempSync(join(tmpdir(), 'openllm-restart-it-'));
const workspace = join(base, 'workspace');
const kb = join(workspace, 'openllm-wiki');
const profile = join(base, 'profile');
const extensions = join(base, 'extensions');
for (const folder of [join(kb, 'wiki'), join(kb, 'raw'), join(kb, '.openllm'), profile, extensions]) {
  mkdirSync(folder, { recursive: true });
}
writeFileSync(join(workspace, 'source.md'), 'fonte anterior\n');
writeFileSync(join(kb, 'wiki', 'overview.md'), '# Wiki anterior\n');
writeFileSync(join(kb, 'schema.md'), 'schema anterior\n');
writeFileSync(join(kb, 'purpose.md'), 'purpose anterior\n');
writeFileSync(join(kb, '.openllm', 'state.json'), JSON.stringify({ version: 1, sourceRoot: workspace }));
writeFileSync(join(kb, 'raw', 'manifest.json'), JSON.stringify({
  version: 1, sourceRoot: workspace, folderName: 'workspace', domain: 'general',
  generatedAt: new Date().toISOString(), files: [], skipped: [],
}));

function stopTree(pid) {
  const command = `$all=Get-CimInstance Win32_Process; $ids=New-Object 'System.Collections.Generic.List[int]'; ` +
    `$ids.Add(${pid}); for($i=0;$i -lt $ids.Count;$i++){ $parent=$ids[$i]; ` +
    `foreach($p in $all){ if($p.ParentProcessId -eq $parent){ $ids.Add([int]$p.ProcessId) } } }; ` +
    `for($i=$ids.Count-1;$i -ge 0;$i--){ Stop-Process -Id $ids[$i] -Force -ErrorAction SilentlyContinue }`;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore' });
}

async function runPhase(phase) {
  const env = { ...process.env, OPENLLM_RESTART_PHASE: phase, OPENLLM_RESTART_WORKSPACE: workspace };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VSCODE_IPC_HOOK_CLI;
  const args = [
    `--extensionDevelopmentPath=${root}`, `--extensionTestsPath=${output}`,
    `--user-data-dir=${profile}`, `--extensions-dir=${extensions}`,
    '--disable-extensions', '--disable-workspace-trust', '--disable-telemetry',
    '--disable-updates', '--skip-welcome', '--skip-release-notes', '--disable-gpu', '--new-window',
    workspace,
  ];
  const child = spawn(executable, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (data) => { log += data.toString(); });
  child.stderr.on('data', (data) => { log += data.toString(); });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (child.pid && child.exitCode === null) stopTree(child.pid);
  }, 50_000);
  const result = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code));
  });
  clearTimeout(timer);
  if (timedOut) throw new Error(`Tempo esgotado na fase ${phase}.\n${log.slice(-3000)}`);
  return { code: result, log };
}

try {
  const first = await runPhase('interrupt');
  if (!existsSync(join(workspace, 'interrupt.json'))) {
    throw new Error(`A primeira execução não interrompeu o Extension Host (código ${first.code}).\n${first.log.slice(-3000)}`);
  }
  const second = await runPhase('verify');
  if (second.code !== 0 || !existsSync(join(workspace, 'verified.json'))) {
    throw new Error(`A recuperação no novo Extension Host falhou (código ${second.code}).\n${second.log.slice(-3000)}`);
  }
  const before = JSON.parse(readFileSync(join(workspace, 'interrupt.json'), 'utf8'));
  const after = JSON.parse(readFileSync(join(workspace, 'verified.json'), 'utf8'));
  console.log(`[restart] Aplicação interrompida e recuperada em Extension Hosts distintos (${before.pid} e ${after.pid}).`);
  rmSync(base, { recursive: true, force: true });
} catch (error) {
  console.error(`[restart] Falha; perfil preservado em ${base}.`);
  throw error;
}
