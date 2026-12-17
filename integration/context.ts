// Utilitários compartilhados pelas suítes de integração (rodam dentro do Extension Host do VS Code real).
import * as vscode from 'vscode';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, cpSync, statSync, chmodSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

export const EXTENSION_ID = 'cerebro-studio.openllm-wiki';
export const WIKI_FOLDER = 'openllm-wiki';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sampleFolderPath(root: string): string {
  return join(root, 'test', 'fixtures', 'sample-folder');
}

export function logDir(): string {
  return join(tmpdir(), 'openllm-qa-integration');
}

function ensureLogDir(): string {
  const dir = logDir();
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Cria uma pasta temporária exclusiva para a geração de wiki. */
export async function makeWorkspace(name: string): Promise<string> {
  const base = ensureLogDir();
  const dir = mkdtempSync(join(base, `${name}-`));
  cpSync(sampleFolderPath(repoRootOfCaller()), dir, { recursive: true });
  return dir;
}

// A raiz do repositório vem de OPENLLM_REPO_ROOT (definida por integration/run.mjs). Fallback: dois níveis acima de out-test/integration.
let cachedRoot: string | null = null;
export function repoRootOfCaller(): string {
  if (cachedRoot) return cachedRoot;
  const candidates = [process.env.OPENLLM_REPO_ROOT, join(__dirname, '..', '..'), process.cwd()];
  for (const candidate of candidates) {
    if (candidate && existsSync(join(candidate, 'package.json')) && existsSync(join(candidate, 'test', 'fixtures', 'sample-folder'))) {
      cachedRoot = candidate;
      return candidate;
    }
  }
  throw new Error(`Raiz do repositório não encontrada. Tentativas: ${candidates.join(' | ')}`);
}

export function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/** Mapa caminho relativo (posix) -> sha256 de todos os arquivos de uma pasta (sem seguir links). */
export function treeHashes(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out[rel] = sha256(readFileSync(full));
    }
  };
  walk(root);
  return out;
}

export async function removeDirSafe(dir: string): Promise<void> {
  if (!dir || !existsSync(dir)) return;
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  } catch {
    // melhor esforço: pastas temporárias ficam para trás se algum processo ainda estiver usando
  }
}

export async function waitFor<T>(label: string, probe: () => T | undefined | false | null | Promise<T | undefined | false | null>, timeoutMs = 45_000, intervalMs = 250): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Tempo esgotado esperando: ${label}${lastError ? ` (último erro: ${String(lastError)})` : ''}`);
}

export function readJsonFile<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function fileExists(path: string): boolean {
  return existsSync(path);
}

export function fileSize(path: string): number {
  return statSync(path).size;
}

export function writeText(path: string, content: string): void {
  writeFileSync(path, content, 'utf8');
}

/** Atualiza chaves de configuração da extensão no escopo global do perfil temporário de teste. */
export async function setOpenLlmConfig(entries: Record<string, unknown>): Promise<void> {
  const config = vscode.workspace.getConfiguration('openllm');
  for (const [key, value] of Object.entries(entries)) {
    await config.update(key, value, vscode.ConfigurationTarget.Global);
  }
}

export function getOpenLlmExtension(): vscode.Extension<unknown> {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  if (!extension) {
    throw new Error(`Extensão ${EXTENSION_ID} não encontrada no Extension Host. Verifique --extensionDevelopmentPath e o build (out/extension.js).`);
  }
  return extension;
}

/** Lista abas de webview abertas no VS Code, com o viewType e o rótulo. */
export function webviewTabs(): { label: string; viewType: string }[] {
  const tabs: { label: string; viewType: string }[] = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputWebview) {
        tabs.push({ label: tab.label, viewType: tab.input.viewType });
      }
    }
  }
  return tabs;
}

export async function closeWebviewPanels(): Promise<void> {
  const groups = vscode.window.tabGroups;
  for (const group of groups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputWebview) {
        try {
          await groups.close(tab);
        } catch {
          // ignora
        }
      }
    }
  }
}

/** Aceita qualquer chmod para limpar arquivos somente leitura antes de apagar. */
export function forceWritable(dir: string): void {
  try {
    chmodSync(dir, 0o777);
  } catch {
    // ignora
  }
}
