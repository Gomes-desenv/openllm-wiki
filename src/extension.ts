/**
 * Ativação da extensão Axon Wiki: registra árvore, painel e comandos.
 * Toda a lógica de pipeline/LLM vive em módulos puros; aqui só conectamos o
 * VS Code (comandos, seleção de pasta, contexto).
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AxonPanel, KB_STATE_KEY } from './panel';
import { AxonTreeProvider } from './tree';
import { getPublicSettings } from './config';
import { isWikiFolder } from './pipeline/state';
import { sanitizeFolderName } from './util/paths';

async function isDirectory(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function currentWikiFolderName(context: vscode.ExtensionContext): Promise<string> {
  try {
    const settings = await getPublicSettings(context.secrets);
    return sanitizeFolderName(settings.wikiFolderName, 'axon-wiki');
  } catch {
    return 'axon-wiki';
  }
}

/** Procura uma wiki na própria pasta escolhida ou em `<pasta>/<wikiFolderName>` / `<pasta>/axon-wiki`. */
async function findWikiInFolder(folderAbs: string, wikiFolderName: string): Promise<string | null> {
  const candidates = [folderAbs, path.join(folderAbs, wikiFolderName), path.join(folderAbs, 'axon-wiki')];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) {
      continue;
    }
    seen.add(resolved);
    if (await isWikiFolder(resolved)) {
      return resolved;
    }
  }
  return null;
}

/** Localiza a wiki atual: workspaceState (se a pasta existir) e depois pastas do workspace. */
async function locateWiki(context: vscode.ExtensionContext, wikiFolderName: string): Promise<string | null> {
  const saved = context.workspaceState.get<string>(KB_STATE_KEY);
  if (typeof saved === 'string' && saved.trim() && (await isDirectory(saved))) {
    return path.resolve(saved);
  }
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const found = await findWikiInFolder(folder.uri.fsPath, wikiFolderName);
    if (found) {
      return found;
    }
  }
  return null;
}

/** Garante que o painel tenha uma wiki existente em disco (ou localiza no workspace). */
async function ensureWikiOpen(context: vscode.ExtensionContext, panel: AxonPanel): Promise<string | null> {
  const existing = panel.getKbPath();
  if (existing && (await isDirectory(existing))) {
    return existing;
  }
  const wikiFolderName = await currentWikiFolderName(context);
  const found = await locateWiki(context, wikiFolderName);
  if (found) {
    await panel.setKbPath(found);
    return found;
  }
  return null;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const tree = new AxonTreeProvider({
    getCurrentKbPath: () => AxonPanel.getInstance()?.getKbPath() ?? null,
  });
  context.subscriptions.push(tree);
  context.subscriptions.push(vscode.window.registerTreeDataProvider('axon.explorer', tree));

  const panel = AxonPanel.ensure(context, tree);

  // Localiza a wiki atual no workspace/estado e sincroniza contexto/árvore.
  try {
    const wikiFolderName = await currentWikiFolderName(context);
    const initial = await locateWiki(context, wikiFolderName);
    await panel.setKbPath(initial);
  } catch {
    await panel.setKbPath(null);
  }

  /* ------------------------------ Gerar Wiki ------------------------------ */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.generateWiki', async (uri?: unknown) => {
      try {
        let sourceDir: string | undefined;
        if (uri instanceof vscode.Uri) {
          if (!(await isDirectory(uri.fsPath))) {
            void vscode.window.showErrorMessage('Escolha uma pasta para gerar a wiki.');
            return;
          }
          sourceDir = uri.fsPath;
        } else {
          const picked = await vscode.window.showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
            defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
            openLabel: 'Gerar Wiki',
            title: 'Escolha a pasta para transformar em wiki',
          });
          if (!picked || picked.length === 0) {
            return;
          }
          sourceDir = picked[0].fsPath;
        }
        if (!sourceDir) {
          return;
        }
        const settings = await getPublicSettings(context.secrets).catch(() => null);
        const folderName = sanitizeFolderName(settings?.wikiFolderName ?? 'axon-wiki', 'axon-wiki');
        const kbPath = path.join(path.resolve(sourceDir), folderName);
        await fs.mkdir(kbPath, { recursive: true });
        await panel.setKbPath(kbPath);
        panel.show('wiki');
        // startRun trata erros de provedor/pasta com mensagens amigáveis e notificações.
        await panel.startRun(false);
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'Não foi possível iniciar a geração da wiki. Confira a pasta escolhida e tente novamente.';
        void vscode.window.showErrorMessage(message);
      }
    })
  );

  /* ------------------------------ Abrir painel ----------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.openPanel', async () => {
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
          title: 'Escolha a pasta que contém a wiki (com .axon/state.json)',
        });
        if (!picked || picked.length === 0) {
          return;
        }
        const folderName = await currentWikiFolderName(context);
        const found = await findWikiInFolder(picked[0].fsPath, folderName);
        if (!found) {
          void vscode.window.showErrorMessage(
            'Nenhuma wiki encontrada nessa pasta. Escolha a pasta que contém a pasta da wiki (por exemplo, axon-wiki) ou a própria pasta da wiki.'
          );
          return;
        }
        await panel.setKbPath(found);
        panel.show('wiki');
      } catch (error) {
        void vscode.window.showErrorMessage(
          error instanceof Error && error.message ? error.message : 'Não foi possível abrir o painel da wiki.'
        );
      }
    })
  );

  /* ------------------------------- Abrir Grafo ------------------------------ */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.openGraph', async () => {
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
    vscode.commands.registerCommand('axon.ask', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isWikiFolder(kb))) {
          void vscode.window.showWarningMessage('Nenhuma wiki encontrada. Gere a wiki de uma pasta antes de fazer perguntas.');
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
        void vscode.window.showErrorMessage(
          error instanceof Error && error.message ? error.message : 'Não foi possível iniciar a consulta à wiki.'
        );
      }
    })
  );

  /* ---------------------------------- Lint --------------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.lint', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isWikiFolder(kb))) {
          void vscode.window.showWarningMessage('Nenhuma wiki pronta. Gere a wiki antes de rodar a verificação de saúde.');
          return;
        }
        if (panel.isRunning()) {
          void vscode.window.showWarningMessage('Aguarde a geração da wiki terminar para rodar a verificação de saúde.');
          return;
        }
        await panel.runLintCommand();
      } catch (error) {
        void vscode.window.showErrorMessage(
          error instanceof Error && error.message ? error.message : 'Não foi possível verificar a saúde da wiki.'
        );
      }
    })
  );

  /* ---------------------------- Configurar Modelo --------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.configure', () => {
      panel.show('settings');
    })
  );

  /* --------------------------- Atualizar árvore/grafo ----------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.refresh', async () => {
      try {
        await ensureWikiOpen(context, panel);
        await panel.refreshAll();
      } catch (error) {
        void vscode.window.showErrorMessage(
          error instanceof Error && error.message ? error.message : 'Não foi possível atualizar a wiki.'
        );
      }
    })
  );

  /* ------------------------------ Abrir página ----------------------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.openPage', async (pagePath?: unknown) => {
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
        void vscode.window.showErrorMessage(
          error instanceof Error && error.message ? error.message : 'Não foi possível abrir a página.'
        );
      }
    })
  );

  /* ---------------------- Reanalisar pasta (botão lateral) ----------------- */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.reanalyze', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isWikiFolder(kb))) {
          void vscode.window.showWarningMessage('Nenhuma wiki encontrada. Use "Gerar Wiki de uma Pasta..." primeiro.');
          return;
        }
        if (panel.isRunning()) {
          void vscode.window.showWarningMessage('Já existe uma geração em andamento. Aguarde ou cancele no painel antes de reanalisar.');
          panel.show('wiki');
          return;
        }
        panel.show('wiki');
        await panel.startRun(false);
      } catch (error) {
        void vscode.window.showErrorMessage(
          error instanceof Error && error.message ? error.message : 'Não foi possível reanalisar a pasta.'
        );
      }
    })
  );

  /* ------------------------ Abrir pasta da wiki (lateral) ------------------ */
  context.subscriptions.push(
    vscode.commands.registerCommand('axon.openKbFolder', async () => {
      try {
        const kb = await ensureWikiOpen(context, panel);
        if (!kb || !(await isDirectory(kb))) {
          void vscode.window.showWarningMessage('Nenhuma wiki aberta. Gere a wiki de uma pasta primeiro.');
          return;
        }
        try {
          await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(kb));
        } catch {
          await vscode.env.openExternal(vscode.Uri.file(kb));
        }
      } catch (error) {
        void vscode.window.showErrorMessage(
          error instanceof Error && error.message ? error.message : 'Não foi possível abrir a pasta da wiki.'
        );
      }
    })
  );
}

export function deactivate(): void {
  // O VS Code descarta os recursos registrados em `context.subscriptions`.
}
