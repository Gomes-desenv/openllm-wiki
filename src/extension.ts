/**
 * Ativação da extensão OpenLLM Wiki: registra árvore, painel e comandos.
 * Toda a lógica de pipeline/LLM vive em módulos puros; aqui só conectamos o
 * VS Code (comandos, seleção de pasta, contexto).
 */

import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { OpenLlmPanel, KB_STATE_KEY } from './panel';
import { OpenLlmTreeProvider } from './tree';
import { getPublicSettings } from './config';
import { isWikiFolder, readState } from './pipeline/state';
import { recoverInterruptedWikiApply } from './pipeline/wikiApply';
import { sanitizeFolderName } from './util/paths';

async function isDirectory(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function isRecoverableWikiFolder(target: string): Promise<boolean> {
  if (await isWikiFolder(target)) return true;
  if (!(await isDirectory(target))) return false;
  try {
    for (const notice of await recoverInterruptedWikiApply(target)) {
      void vscode.window.showWarningMessage(notice);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    throw error;
  }
  return isWikiFolder(target);
}

async function currentWikiFolderName(context: vscode.ExtensionContext): Promise<string> {
  try {
    const settings = await getPublicSettings(context.secrets);
    return sanitizeFolderName(settings.wikiFolderName, 'openllm-wiki');
  } catch {
    return 'openllm-wiki';
  }
}

async function currentOutputRoot(context: vscode.ExtensionContext): Promise<string> {
  try {
    const settings = await getPublicSettings(context.secrets);
    return settings.outputRoot.trim() ? path.resolve(settings.outputRoot.trim()) : '';
  } catch {
    return '';
  }
}

async function kbPathForSource(sourceDir: string, outputRoot: string, wikiFolderName: string, collides = false): Promise<string> {
  if (!outputRoot) {
    return path.join(path.resolve(sourceDir), wikiFolderName);
  }
  const sourceName = sanitizeFolderName(path.basename(path.resolve(sourceDir)), 'projeto');
  const suffix = collides ? `-${createHash('sha256').update(path.resolve(sourceDir)).digest('hex').slice(0, 8)}` : '';
  let candidate = path.join(outputRoot, `${sourceName}${suffix}`, wikiFolderName);
  const state = await readState(candidate);
  if (state && path.resolve(state.sourceRoot) !== path.resolve(sourceDir)) {
    const hash = createHash('sha256').update(path.resolve(sourceDir)).digest('hex').slice(0, 8);
    candidate = path.join(outputRoot, `${sourceName}-${hash}`, wikiFolderName);
  }
  return candidate;
}

function cleanOutputRoot(value: string | undefined): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? path.resolve(text) : '';
}

/** Procura uma wiki na própria pasta escolhida ou em `<pasta>/<wikiFolderName>` / `<pasta>/openllm-wiki`. */
async function findWikiInFolder(folderAbs: string, wikiFolderName: string): Promise<string | null> {
  const candidates = [folderAbs, path.join(folderAbs, wikiFolderName), path.join(folderAbs, 'openllm-wiki'), path.join(folderAbs, 'axon-wiki')];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) {
      continue;
    }
    seen.add(resolved);
    if (await isRecoverableWikiFolder(resolved)) {
      return resolved;
    }
  }
  return null;
}

/** Localiza a wiki atual: workspaceState (se a pasta existir) e depois pastas do workspace. */
async function locateWiki(context: vscode.ExtensionContext, wikiFolderName: string, outputRoot = ''): Promise<string | null> {
  const saved = context.workspaceState.get<string>(KB_STATE_KEY) ?? context.workspaceState.get<string>('axon.currentKb');
  if (typeof saved === 'string' && saved.trim() && (await isDirectory(saved))) {
    return path.resolve(saved);
  }
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const found = await findWikiInFolder(folder.uri.fsPath, wikiFolderName);
    if (found) {
      return found;
    }
  }
  if (outputRoot && (await isDirectory(outputRoot))) {
    const entries = await fs.readdir(outputRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) {
        const candidate = path.join(outputRoot, entry.name, wikiFolderName);
        if (await isRecoverableWikiFolder(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

/** Garante que o painel tenha uma wiki existente em disco (ou localiza no workspace). */
async function ensureWikiOpen(context: vscode.ExtensionContext, panel: OpenLlmPanel): Promise<string | null> {
  const existing = panel.getKbPath();
  if (existing && (await isDirectory(existing))) {
    return existing;
  }
  const wikiFolderName = await currentWikiFolderName(context);
  const outputRoot = await currentOutputRoot(context);
  const found = await locateWiki(context, wikiFolderName, outputRoot);
  if (found) {
    await panel.setKbPath(found);
    return found;
  }
  return null;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const tree = new OpenLlmTreeProvider({
    getCurrentKbPath: () => OpenLlmPanel.getInstance()?.getKbPath() ?? null,
  });
  context.subscriptions.push(tree);
  context.subscriptions.push(vscode.window.registerTreeDataProvider('openllm.explorer', tree));

  const panel = OpenLlmPanel.ensure(context, tree);

  // Localiza a wiki atual no workspace/estado e sincroniza contexto/árvore.
  try {
    const wikiFolderName = await currentWikiFolderName(context);
    const outputRoot = await currentOutputRoot(context);
    const initial = await locateWiki(context, wikiFolderName, outputRoot);
    await panel.setKbPath(initial);
  } catch {
    await panel.setKbPath(null);
  }

  /* ------------------------------ Gerar Wiki ------------------------------ */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.generateWiki', async (uri?: unknown) => {
      panel.show('result');
      try {
        let sourceDirs: string[] = [];
        if (uri instanceof vscode.Uri) {
          if (!(await isDirectory(uri.fsPath))) {
            panel.showNotice('error', 'Escolha uma pasta para gerar a wiki.');
            return;
          }
          sourceDirs = [uri.fsPath];
        } else {
          const picked = await vscode.window.showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: true,
            defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
            openLabel: 'Gerar Wiki',
            title: 'Escolha uma ou mais pastas para transformar em wiki',
          });
          if (!picked || picked.length === 0) {
            panel.showNotice('info', 'Seleção cancelada. Nenhuma geração foi iniciada.');
            return;
          }
          sourceDirs = picked.map((folder) => folder.fsPath);
        }
        if (sourceDirs.length === 0) {
          panel.showNotice('info', 'Nenhuma pasta foi selecionada. A geração não foi iniciada.');
          return;
        }
        const settings = await getPublicSettings(context.secrets).catch(() => null);
        const folderName = sanitizeFolderName(settings?.wikiFolderName ?? 'openllm-wiki', 'openllm-wiki');
        const outputRoot = cleanOutputRoot(settings?.outputRoot);
        const nameCounts = new Map<string, number>();
        for (const sourceRoot of sourceDirs) {
          const key = path.basename(path.resolve(sourceRoot)).toLowerCase();
          nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
        }
        const jobs = await Promise.all(
          sourceDirs.map(async (sourceRoot) => ({
            sourceRoot,
            kbPath: await kbPathForSource(
              sourceRoot,
              outputRoot,
              folderName,
              (nameCounts.get(path.basename(path.resolve(sourceRoot)).toLowerCase()) ?? 0) > 1
            ),
          }))
        );
        await panel.enqueueGenerationJobs(jobs);
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'Não foi possível iniciar a geração da wiki. Confira a pasta escolhida e tente novamente.';
        panel.showNotice('error', message);
      }
    })
  );

  /* ------------------------------ Abrir painel ----------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.openPanel', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (kb) {
          panel.show('wiki');
          return;
        }
        const picked = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: 'Abrir Wiki',
          title: 'Escolha a pasta que contém a wiki (com .openllm/state.json)',
        });
        if (!picked || picked.length === 0) {
          return;
        }
        const folderName = await currentWikiFolderName(context);
        const found = await findWikiInFolder(picked[0].fsPath, folderName);
        if (!found) {
          panel.showNotice(
            'error',
            'Nenhuma wiki encontrada nessa pasta. Escolha a pasta que contém a pasta da wiki (por exemplo, openllm-wiki) ou a própria pasta da wiki.'
          );
          return;
        }
        await panel.setKbPath(found);
        panel.show('wiki');
      } catch (error) {
        panel.showNotice(
          'error',
          error instanceof Error && error.message ? error.message : 'Não foi possível abrir o painel da wiki.'
        );
      }
    })
  );

  /* ------------------------------- Abrir Grafo ------------------------------ */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.openGraph', async () => {
      try {
        await ensureWikiOpen(context, panel);
        panel.show('graph');
      } catch {
        panel.show('graph');
      }
    })
  );

  /* ----------------------------- Perguntar à Wiki --------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.ask', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isWikiFolder(kb))) {
          panel.showNotice('warn', 'Nenhuma wiki encontrada. Gere a wiki de uma pasta antes de fazer perguntas.');
          return;
        }
        if (panel.isPanelOpen()) {
          // Com o painel aberto, apenas pede ao webview para abrir a aba Wiki com a gaveta de pergunta.
          panel.show('wiki', { openAsk: true });
          return;
        }
        const question = await vscode.window.showInputBox({
          title: 'Perguntar à Wiki',
          prompt: 'Digite sua pergunta sobre o conteúdo da wiki',
          placeHolder: 'Ex.: Quais são os módulos mais conectados?',
          ignoreFocusOut: true,
        });
        if (question === undefined) {
          return;
        }
        if (!question.trim()) {
          panel.show('wiki', { openAsk: true });
          return;
        }
        panel.askQuestion(question.trim());
      } catch (error) {
        panel.showNotice(
          'error',
          error instanceof Error && error.message ? error.message : 'Não foi possível iniciar a consulta à wiki.'
        );
      }
    })
  );

  /* ---------------------------------- Lint --------------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.lint', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isWikiFolder(kb))) {
          panel.showNotice('warn', 'Nenhuma wiki pronta. Gere a wiki antes de rodar a verificação de saúde.');
          return;
        }
        if (panel.isRunning()) {
          panel.showNotice('warn', 'Aguarde a geração da wiki terminar para rodar a verificação de saúde.');
          return;
        }
        await panel.runLintCommand();
      } catch (error) {
        panel.showNotice(
          'error',
          error instanceof Error && error.message ? error.message : 'Não foi possível verificar a saúde da wiki.'
        );
      }
    })
  );

  /* ---------------------------- Configurar Modelo --------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.configure', () => {
      panel.show('settings');
    })
  );

  /* --------------------------- Atualizar árvore/grafo ----------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.refresh', async () => {
      try {
        await ensureWikiOpen(context, panel);
        await panel.refreshAll();
      } catch (error) {
        panel.showNotice(
          'error',
          error instanceof Error && error.message ? error.message : 'Não foi possível atualizar a wiki.'
        );
      }
    })
  );

  /* ------------------------------ Abrir página ----------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.openPage', async (pagePath?: unknown) => {
      try {
        if (typeof pagePath !== 'string' || !pagePath.trim()) {
          return;
        }
        if (!panel.getKbPath()) {
          const kb = await ensureWikiOpen(context, panel);
          if (!kb) {
            return;
          }
        }
        panel.openPageFromTree(pagePath.trim());
      } catch (error) {
        panel.showNotice(
          'error',
          error instanceof Error && error.message ? error.message : 'Não foi possível abrir a página.'
        );
      }
    })
  );

  /* ---------------------- Reanalisar pasta (botão lateral) ----------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.reanalyze', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isWikiFolder(kb))) {
          panel.showNotice('warn', 'Nenhuma wiki encontrada. Use "Gerar Wiki de uma Pasta..." primeiro.');
          return;
        }
        if (panel.isRunning()) {
          panel.showNotice('warn', 'Já existe uma geração em andamento. Aguarde ou cancele no painel antes de reanalisar.');
          panel.show('wiki');
          return;
        }
        panel.show('wiki');
        await panel.startRun(false);
      } catch (error) {
        panel.showNotice(
          'error',
          error instanceof Error && error.message ? error.message : 'Não foi possível reanalisar a pasta.'
        );
      }
    })
  );

  /* ------------------------ Abrir pasta da wiki (lateral) ------------------ */
  context.subscriptions.push(
    vscode.commands.registerCommand('openllm.openKbFolder', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isDirectory(kb))) {
          panel.showNotice('warn', 'Nenhuma wiki aberta. Gere a wiki de uma pasta primeiro.');
          return;
        }
        try {
          await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(kb));
        } catch {
          await vscode.env.openExternal(vscode.Uri.file(kb));
        }
      } catch (error) {
        panel.showNotice(
          'error',
          error instanceof Error && error.message ? error.message : 'Não foi possível abrir a pasta da wiki.'
        );
      }
    })
  );
}

export function deactivate(): void {
  // O VS Code descarta os recursos registrados em `context.subscriptions`.
}
