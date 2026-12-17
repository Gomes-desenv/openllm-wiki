/**
 * Painel webview do OpenLLM Wiki (`openllm.panel`): único por janela, mantém o
 * estado da wiki aberta, executa a ingestão com progresso/cancelamento,
 * responde às mensagens do webview e observa mudanças em `wiki/**\/*.md` e
 * `.openllm/state.json`.
 *
 * Segurança: o webview nunca recebe chaves de API (apenas `secretStatus`),
 * mensagens são validadas por tipo e erros são enviados sem stack trace.
 */

import { randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type {
  AskResponsePayload,
  AskSourceRef,
  ExtToWebview,
  GenerationQueueItem,
  GraphData,
  InitPayload,
  KbInfo,
  LintReport,
  LlmErrorCode,
  PanelTab,
  ProviderId,
  RunProgressEvent,
  RunResult,
  RunState,
  SemanticReviewUiState,
  ScanResult,
  SaveSettingsRequest,
  WikiPageContent,
  WikiPageMeta,
  WikiLibraryItem,
} from './types';
import {
  buildProvider,
  getPublicSettings,
  listModelsFor,
  providerDeps,
  saveSettings as saveSettingsToConfig,
  testProviderConnection,
} from './config';
import { isLlmError, providerLabel, toLlmError } from './llm/errors';
import { runLint } from './pipeline/lint';
import { scanFolder } from './pipeline/scanner';
import { selectReviewedSources } from './pipeline/sourceReview';
import { reviewWikiSemantics } from './pipeline/semanticReview';
import { askWiki, saveQueryAnswer } from './pipeline/ask';
import { ingestWiki } from './pipeline/ingest';
import { buildWikiGraph, getPageContent, persistGraph, resolvePagePath } from './pipeline/graph';
import { kbInfoFromState, isWikiFolder, readState } from './pipeline/state';
import { cleanRelPath, isSafeRelPath, resolveInside, toPosix } from './util/paths';
import { sameWikiPath, withoutWikiLibraryReference } from './util/wikiLibrary';
import { isoDateTime } from './util/text';
import type { OpenLlmTreeProvider } from './tree';

export const PANEL_VIEW_TYPE = 'openllm.panel';
const PANEL_TITLE = 'OpenLLM Wiki';
export const KB_STATE_KEY = 'openllm.currentKb';
const WIKI_LIBRARY_KEY = 'openllm.wikiLibrary';
const MAX_LOGS = 60;
const WATCH_DEBOUNCE_MS = 350;
const VALID_TABS: readonly PanelTab[] = ['wiki', 'graph', 'result', 'wikis', 'settings'];
const VALID_PROVIDERS: readonly ProviderId[] = ['vscode-lm', 'openai', 'anthropic', 'gemini'];

interface SourcePickItem extends vscode.QuickPickItem {
  path: string;
}

function emptyGraph(): GraphData {
  return { nodes: [], edges: [], generatedAt: isoDateTime() };
}

function idleRunState(): RunState {
  return {
    id: 'idle',
    status: 'idle',
    stage: 'idle',
    stageLabel: 'Aguardando',
    percent: 0,
    message: 'Nenhuma execução iniciada nesta sessão.',
    startedAt: null,
    finishedAt: null,
    batches: { total: 0, current: 0, cached: 0, analyzed: 0 },
    logs: [],
    result: null,
    error: null,
  };
}

function runStateFromResult(result: RunResult): RunState {
  if (result.cancelled) {
    return {
      id: `saved-${result.finishedAt}`,
      status: 'cancelled',
      stage: 'cancelled',
      stageLabel: 'Cancelado',
      percent: 0,
      message: 'A última execução foi cancelada.',
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      batches: { total: result.batchesTotal, current: result.batchesCached + result.batchesAnalyzed, cached: result.batchesCached, analyzed: result.batchesAnalyzed },
      logs: [],
      result,
      error: null,
    };
  }
  return {
    id: `saved-${result.finishedAt}`,
    status: 'done',
    stage: 'done',
    stageLabel: 'Concluído',
    percent: 100,
    message: result.reused ? 'Última execução reaproveitou o cache.' : 'Última execução concluída.',
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    batches: { total: result.batchesTotal, current: result.batchesTotal, cached: result.batchesCached, analyzed: result.batchesAnalyzed },
    logs: [],
    result,
    error: null,
  };
}

function cloneRun(run: RunState): RunState {
  return {
    ...run,
    batches: { ...run.batches },
    logs: run.logs.map((entry) => ({ ...entry })),
  };
}

function safeErrorMessage(error: unknown): string {
  if (isLlmError(error)) {
    return error.userMessage;
  }
  if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') {
      return 'Sem permissão para acessar a pasta da wiki. Confira as permissões e tente novamente.';
    }
    if (code === 'ENOENT') {
      return 'Arquivo ou pasta não encontrado. Atualize a wiki e tente novamente.';
    }
  }
  if (error instanceof Error && error.message) {
    return error.message.slice(0, 500);
  }
  return 'Algo deu errado. Tente novamente.';
}

function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (VALID_PROVIDERS as readonly string[]).includes(value);
}

function isPanelTab(value: unknown): value is PanelTab {
  return typeof value === 'string' && (VALID_TABS as readonly string[]).includes(value);
}

interface Snapshot {
  kb: KbInfo | null;
  pages: WikiPageMeta[];
  graph: GraphData;
}

export class OpenLlmPanel {
  private static instance: OpenLlmPanel | undefined;

  /** Instância ativa (ou cria o controlador sem abrir o webview ainda). */
  static ensure(context: vscode.ExtensionContext, tree: OpenLlmTreeProvider): OpenLlmPanel {
    if (!OpenLlmPanel.instance) {
      OpenLlmPanel.instance = new OpenLlmPanel(context, tree);
    }
    return OpenLlmPanel.instance;
  }

  static getInstance(): OpenLlmPanel | undefined {
    return OpenLlmPanel.instance;
  }

  private panel: vscode.WebviewPanel | undefined;
  private webviewReady = false;
  private panelDisposables: vscode.Disposable[] = [];
  private kbPath: string | null = null;
  private activeTab: PanelTab = 'wiki';
  private pendingOpenAsk = false;
  private pendingQuestion: string | null = null;
  private pendingLint = false;
  private pendingSemanticReview = false;
  private semanticReviewAbort: AbortController | null = null;
  private snapshot: Snapshot = { kb: null, pages: [], graph: emptyGraph() };
  private runState: RunState = idleRunState();
  private abortRun: AbortController | null = null;
  private askState: AskResponsePayload | null = null;
  private askSeq = 0;
  private askAbort: AbortController | null = null;
  private readonly lastPagePath = new Map<string, string>();
  private watcherDisposables: vscode.Disposable[] = [];
  private watchTimer: NodeJS.Timeout | undefined;
  private lastNotifiedError: string | null = null;
  private library: WikiLibraryItem[] = [];
  private generationQueue: GenerationQueueItem[] = [];
  private readonly reviewedScans = new Map<string, ScanResult>();
  private readonly pendingSourceReviews = new Set<string>();
  private activeQueueItemId: string | null = null;
  private processingQueue = false;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly tree: OpenLlmTreeProvider
  ) {
    this.loadLibrary();
  }

  /* ---------------------------------------------------------------------- */
  /*                            Acesso e ciclo de vida                       */
  /* ---------------------------------------------------------------------- */

  getKbPath(): string | null {
    return this.kbPath;
  }

  isPanelOpen(): boolean {
    return Boolean(this.panel);
  }

  isRunning(): boolean {
    return this.runState.status === 'running';
  }

  /** Abre (ou revela) o painel na aba pedida. */
  show(tab: PanelTab = 'wiki', options: { openAsk?: boolean } = {}): void {
    const targetTab: PanelTab = isPanelTab(tab) ? tab : 'wiki';
    this.activeTab = targetTab;
    if (options.openAsk && targetTab === 'wiki') {
      this.pendingOpenAsk = true;
    }
    if (!this.panel) {
      this.createWebviewPanel();
      return;
    }
    this.panel.reveal(vscode.ViewColumn.Active, false);
    if (this.webviewReady) {
      this.sendTab(targetTab, this.pendingOpenAsk);
      this.pendingOpenAsk = false;
    }
  }

  private sendTab(tab: PanelTab, openAsk = false): void {
    const message: Record<string, unknown> = { type: 'tab', tab };
    if (openAsk) {
      // Campo aditivo consumido pelo webview para abrir a gaveta de pergunta.
      message.openAsk = true;
    }
    this.post(message as unknown as ExtToWebview);
  }

  private createWebviewPanel(): void {
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel(
      PANEL_VIEW_TYPE,
      PANEL_TITLE,
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      {
        enableScripts: true,
        enableCommandUris: false,
        localResourceRoots: [mediaRoot],
        retainContextWhenHidden: true,
      }
    );
    this.panel = panel;
    this.webviewReady = false;
    panel.iconPath = vscode.Uri.joinPath(mediaRoot, 'icon.png');
    panel.webview.html = this.buildHtml(panel.webview);

    this.panelDisposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => {
        void this.handleMessage(message);
      })
    );
    this.panelDisposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('openllm')) {
          void this.notifySettingsChanged();
        }
      })
    );
    panel.onDidDispose(() => this.handlePanelDisposed());
    this.setupWatcher();
  }

  private handlePanelDisposed(): void {
    this.abortRun?.abort();
    this.semanticReviewAbort?.abort();
    this.semanticReviewAbort = null;
    this.abortRun = null;
    this.askAbort?.abort();
    this.askAbort = null;
    this.askSeq += 1;
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = undefined;
    }
    this.disposeWatcher();
    for (const disposable of this.panelDisposables) {
      try {
        disposable.dispose();
      } catch {
        // ignora
      }
    }
    this.panelDisposables = [];
    this.panel = undefined;
    this.webviewReady = false;
    this.pendingOpenAsk = false;
    if (OpenLlmPanel.instance === this) {
      OpenLlmPanel.instance = undefined;
    }
  }

  private buildHtml(webview: vscode.Webview): string {
    const nonce = randomBytes(18).toString('base64');
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'webview.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'webview.css'));
    // CSP: scripts só com nonce; estilos aceitam atributos inline porque o
    // webview aplica cores de nós/badges e larguras de barras via style="...".
    // O Markdown é renderizado com html:false e as cores são hex validadas,
    // então não há injeção de CSS a partir do conteúdo.
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>${PANEL_TITLE}</title>
</head>
<body>
  <div id="root"></div>
  <noscript>
    <p>Ative o JavaScript para usar o painel visual do OpenLLM Wiki. A árvore lateral OpenLLM Wiki continua funcionando.</p>
  </noscript>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  /** Envia mensagem ao webview, se ele estiver aberto. */
  private post(message: ExtToWebview): void {
    if (!this.webviewReady && message.type !== 'init') {
      return;
    }
    try {
      void this.panel?.webview.postMessage(message);
    } catch {
      // Webview fechado no meio do envio: ignora.
    }
  }

  private notice(kind: 'info' | 'success' | 'warn' | 'error', message: string): void {
    this.post({ type: 'notice', kind, message });
  }

  /* ---------------------------------------------------------------------- */
  /*                        Wiki atual, contexto e watcher                    */
  /* ---------------------------------------------------------------------- */

  /** Define a wiki atual, persiste no workspaceState, atualiza watcher/contexto/telas. */
  async setKbPath(kbPath: string | null): Promise<void> {
    const next = kbPath ? path.resolve(kbPath) : null;
    if (next === this.kbPath) {
      await this.updateHasWiki();
      return;
    }
    this.kbPath = next;
    try {
      await this.context.workspaceState.update(KB_STATE_KEY, next ?? undefined);
    } catch {
      // estado do workspace é best-effort
    }
    // Cancela consulta pendente e limpa estado da consulta ao trocar de wiki.
    this.askSeq += 1;
    this.askAbort?.abort();
    this.askAbort = null;
    this.askState = null;
    this.pendingQuestion = null;
    this.pendingLint = false;
    this.semanticReviewAbort?.abort();
    this.semanticReviewAbort = null;
    this.pendingSemanticReview = false;
    this.pendingOpenAsk = false;
    this.setupWatcher();
    await this.updateHasWiki();
    await this.refreshWikiState({ resetRunFromDisk: true, sendRun: true, resendPage: false, persistGraph: false });
    if (next) {
      await this.registerInLibrary(next);
    }
  }

  private loadLibrary(): WikiLibraryItem[] {
    const stored = this.context.globalState.get<WikiLibraryItem[]>(WIKI_LIBRARY_KEY)
      ?? this.context.globalState.get<WikiLibraryItem[]>('axon.wikiLibrary');
    const availabilities = new Set(['available', 'missing', 'invalid', 'unavailable']);
    this.library = Array.isArray(stored)
      ? stored
          .filter((item) => item && typeof item.kbPath === 'string')
          .map((item) => ({
            ...item,
            availability: availabilities.has(item.availability || '') ? item.availability : undefined,
          }))
      : [];
    return this.library;
  }

  private async registerInLibrary(kbPath: string, notify = true): Promise<void> {
    if (!kbPath) return;
    try {
      const built = await buildWikiGraph(kbPath, new Date());
      const kb = await kbInfoFromState(kbPath, built.pages.length);
      if (!kb) return;
      const item: WikiLibraryItem = {
        kbPath: kb.kbPath,
        sourceRoot: kb.sourceRoot,
        name: kb.name,
        sourceFolderName: kb.sourceFolderName,
        domain: kb.domain,
        updatedAt: kb.updatedAt,
        pageCount: kb.pageCount,
        availability: 'available',
      };
      const other = this.library.filter((entry) => path.resolve(entry.kbPath) !== path.resolve(kbPath));
      this.library = [item, ...other].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
      await this.context.globalState.update(WIKI_LIBRARY_KEY, this.library);
      if (notify) {
        this.post({ type: 'libraryUpdated', library: this.library });
      }
    } catch {
      // biblioteca é best-effort
    }
  }

  private async libraryAvailability(kbPath: string): Promise<NonNullable<WikiLibraryItem['availability']>> {
    const resolved = path.resolve(kbPath);
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return 'missing';
      }
      if (code === 'EACCES' || code === 'EPERM') {
        return 'unavailable';
      }
      throw error;
    }
    if (!stat.isDirectory()) {
      return 'invalid';
    }
    try {
      await fs.access(path.join(resolved, '.openllm', 'state.json'), fsConstants.R_OK);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        try {
          await fs.access(path.join(resolved, '.axon', 'state.json'), fsConstants.R_OK);
        } catch (legacyError) {
          const legacyCode = (legacyError as NodeJS.ErrnoException).code;
          if (legacyCode === 'ENOENT' || legacyCode === 'ENOTDIR') return 'invalid';
          if (legacyCode === 'EACCES' || legacyCode === 'EPERM') return 'unavailable';
          throw legacyError;
        }
      } else if (code === 'EACCES' || code === 'EPERM') {
        return 'unavailable';
      } else {
        throw error;
      }
    }
    return (await isWikiFolder(resolved)) ? 'available' : 'invalid';
  }

  private async validateLibraryAvailability(): Promise<void> {
    const next = await Promise.all(
      this.library.map(async (item) => ({
        ...item,
        availability: await this.libraryAvailability(item.kbPath),
      }))
    );
    this.library = next;
    await this.context.globalState.update(WIKI_LIBRARY_KEY, this.library);
  }

  private async discoverOutputRootLibrary(outputRoot: string, wikiFolderName: string): Promise<boolean> {
    if (!outputRoot) {
      return true;
    }
    const root = path.resolve(outputRoot);
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => null);
    if (!entries) {
      return false;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const kbPath = path.join(root, entry.name, wikiFolderName);
      if (await isWikiFolder(kbPath)) {
        await this.registerInLibrary(kbPath, false);
      }
    }
    return true;
  }

  private async refreshWikiLibrary(): Promise<void> {
    await this.validateLibraryAvailability();
    const settings = await getPublicSettings(this.context.secrets);
    const discovered = await this.discoverOutputRootLibrary(settings.outputRoot, settings.wikiFolderName);
    if (!discovered) {
      this.post({ type: 'libraryUpdated', library: this.library });
      this.notice('error', 'Não foi possível ler a pasta central configurada. As wikis existentes foram mantidas; verifique o caminho e as permissões.');
      return;
    }
    if (this.kbPath) {
      await this.registerInLibrary(this.kbPath, false);
    }
    this.post({ type: 'libraryUpdated', library: this.library });
    this.notice('success', 'Biblioteca atualizada. Nenhum arquivo da wiki foi alterado.');
  }

  private postQueue(): void {
    this.post({ type: 'queueUpdated', queue: this.generationQueue.map((item) => ({ ...item })) });
  }

  private updateActiveQueueItem(run: RunState): void {
    if (!this.activeQueueItemId) {
      return;
    }
    const item = this.generationQueue.find((entry) => entry.id === this.activeQueueItemId);
    if (!item) {
      return;
    }
    item.percent = run.percent;
    item.stageLabel = run.stageLabel;
    item.message = run.message;
    this.postQueue();
  }

  /** Revisa as fontes e só então adiciona cada pasta à fila serial de gerações. */
  async enqueueGenerationJobs(jobs: Array<{ sourceRoot: string; kbPath: string; force?: boolean }>): Promise<void> {
    for (const job of jobs) {
      const sourceRoot = path.resolve(job.sourceRoot);
      const kbPath = path.resolve(job.kbPath);
      const reviewKey = kbPath.toLowerCase();
      const existing = this.generationQueue.find(
        (item) =>
          ['queued', 'running'].includes(item.status) &&
          path.resolve(item.kbPath).toLowerCase() === kbPath.toLowerCase()
      );
      if (existing || this.pendingSourceReviews.has(reviewKey)) {
        this.notice('info', `${path.basename(sourceRoot)} já está na fila de geração.`);
        continue;
      }
      this.pendingSourceReviews.add(reviewKey);
      try {
        const settings = await getPublicSettings(this.context.secrets);
        const scan = await scanFolder(sourceRoot, {
          maxFiles: settings.maxFiles,
          maxFileBytes: settings.maxFileBytes,
          maxTotalChars: settings.maxTotalChars,
          excludeGlobs: settings.excludeGlobs,
          wikiFolderName: path.basename(kbPath),
          excludeAbsPath: kbPath,
        });
        if (scan.files.length === 0) {
          const ignored = scan.skipped.length ? ` ${scan.skipped.length} arquivo(s) foram ignorados pelo scanner.` : '';
          throw new Error(`Nenhuma fonte textual disponível para revisar.${ignored}`);
        }
        const items: SourcePickItem[] = scan.files.map((file) => ({
          label: file.path,
          path: file.path,
          description: `${file.group} · ${file.chars.toLocaleString()} caracteres · ${Math.ceil(file.bytes / 1024)} KB`,
          detail: file.content.replace(/\s+/g, ' ').trim().slice(0, 220) || '(arquivo sem texto de prévia)',
          picked: true,
        }));
        const selected = await vscode.window.showQuickPick(items, {
          canPickMany: true,
          matchOnDescription: true,
          matchOnDetail: true,
          ignoreFocusOut: true,
          placeHolder: `Revise as ${items.length} fontes. Desmarque o que não deve entrar e pressione Enter.`,
          title: `Fontes para ${path.basename(sourceRoot)}`,
        });
        if (!selected) {
          continue;
        }
        if (selected.length === 0) {
          void vscode.window.showWarningMessage('Selecione pelo menos uma fonte para gerar a wiki.');
          continue;
        }
        const reviewedScan = selectReviewedSources(scan, selected.map((item) => item.path));
        const skippedText = scan.skipped.length
          ? `\n\nO scanner também ignorou ${scan.skipped.length} arquivo(s) por tipo, limite ou segurança.`
          : '';
        const truncationText = scan.truncated ? '\n\nA varredura atingiu um limite configurado; esta prévia representa apenas os arquivos listados.' : '';
        const answer = await vscode.window.showWarningMessage(
          `O provedor de IA configurado receberá o conteúdo completo dos ${reviewedScan.files.length} arquivo(s) selecionado(s) (${reviewedScan.totalChars.toLocaleString()} caracteres). Arquivos desmarcados não serão enviados.\n\nEm uma reanálise, snapshots raw antigos e páginas geradas podem ser atualizados ou removidos de acordo com esse novo conjunto. Páginas editadas manualmente são preservadas.${skippedText}${truncationText}`,
          { modal: true },
          'Confirmar e enviar'
        );
        if (answer !== 'Confirmar e enviar') {
          continue;
        }
        const id = randomBytes(8).toString('hex');
        this.reviewedScans.set(id, reviewedScan);
        this.generationQueue.push({
          id,
          sourceRoot,
          kbPath,
          name: path.basename(sourceRoot) || 'Wiki',
          status: 'queued',
          force: job.force === true,
          percent: 0,
          stageLabel: 'Na fila',
          message: 'Aguardando a execução anterior.',
          queuedAt: isoDateTime(),
          startedAt: null,
          finishedAt: null,
          error: null,
        });
      } catch (error) {
        this.notice('error', safeErrorMessage(error));
      } finally {
        this.pendingSourceReviews.delete(reviewKey);
      }
    }
    if (this.generationQueue.length > 30) {
      this.generationQueue = this.generationQueue.filter((item) => ['queued', 'running'].includes(item.status)).concat(
        this.generationQueue.filter((item) => ['done', 'error', 'cancelled'].includes(item.status)).slice(-20)
      );
    }
    this.postQueue();
    void this.processGenerationQueue();
  }

  private async processGenerationQueue(): Promise<void> {
    if (this.processingQueue) {
      return;
    }
    this.processingQueue = true;
    try {
      let item: GenerationQueueItem | undefined;
      while ((item = this.generationQueue.find((entry) => entry.status === 'queued'))) {
        this.activeQueueItemId = item.id;
        item.status = 'running';
        item.stageLabel = 'Preparando';
        item.message = 'Preparando a geração da wiki.';
        item.startedAt = isoDateTime();
        this.postQueue();
        try {
          const reviewedScan = this.reviewedScans.get(item.id);
          if (!reviewedScan) {
            throw new Error('A prévia aprovada expirou. Revise as fontes novamente.');
          }
          const sourceStat = await fs.stat(item.sourceRoot);
          if (!sourceStat.isDirectory()) {
            throw new Error('A pasta escolhida para análise não existe ou não é uma pasta.');
          }
          await fs.mkdir(item.kbPath, { recursive: true });
          await this.setKbPath(item.kbPath);
          this.show('result');
          await this.runGeneration(item.force, item.sourceRoot, reviewedScan);
          item.status =
            this.runState.status === 'done'
              ? 'done'
              : this.runState.status === 'cancelled'
                ? 'cancelled'
                : 'error';
          item.percent = this.runState.percent;
          item.stageLabel = this.runState.stageLabel;
          item.message = this.runState.message;
          item.error = this.runState.error;
        } catch (error) {
          item.status = 'error';
          item.stageLabel = 'Erro';
          item.message = safeErrorMessage(error);
          item.error = item.message;
          this.notice('error', item.message);
        } finally {
          this.reviewedScans.delete(item.id);
          item.finishedAt = isoDateTime();
          this.activeQueueItemId = null;
          this.postQueue();
        }
      }
    } finally {
      this.processingQueue = false;
      this.postQueue();
      if (this.generationQueue.some((item) => item.status === 'queued')) {
        void this.processGenerationQueue();
      }
    }
  }

  private async handleChooseOutputRoot(): Promise<void> {
    const settings = await getPublicSettings(this.context.secrets);
    const selected = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      defaultUri: settings.outputRoot ? vscode.Uri.file(settings.outputRoot) : undefined,
      openLabel: 'Usar esta pasta',
      title: 'Escolha a pasta central para guardar as wikis',
    });
    if (selected?.[0]) {
      this.post({ type: 'outputRootSelected', path: path.resolve(selected[0].fsPath) });
    }
  }

  private isKnownLibraryPath(kbPath: string): boolean {
    return this.library.some((item) => sameWikiPath(item.kbPath, kbPath));
  }

  private async removeLibraryReference(rawPath: unknown): Promise<void> {
    if (typeof rawPath !== 'string' || !this.isKnownLibraryPath(rawPath)) {
      this.notice('warn', 'Esta wiki não está na biblioteca.');
      return;
    }
    const resolved = path.resolve(rawPath);
    if (this.kbPath && sameWikiPath(this.kbPath, resolved)) {
      await this.setKbPath(null);
    }
    this.library = withoutWikiLibraryReference(this.library, resolved);
    await this.context.globalState.update(WIKI_LIBRARY_KEY, this.library);
    this.post({ type: 'libraryUpdated', library: this.library });
    this.notice('success', 'Referência removida da biblioteca. Os arquivos da wiki não foram alterados.');
  }

  private async revealLibraryFolder(rawPath: unknown): Promise<void> {
    if (typeof rawPath !== 'string' || !this.isKnownLibraryPath(rawPath)) {
      this.notice('warn', 'Esta pasta não está na biblioteca de wikis.');
      return;
    }
    const target = path.resolve(rawPath);
    try {
      const stat = await fs.stat(target);
      if (!stat.isDirectory()) {
        this.notice('warn', 'A pasta registrada não é mais uma pasta.');
        return;
      }
    } catch (error) {
      this.notice('warn', `A pasta da wiki não está disponível: ${safeErrorMessage(error)}`);
      return;
    }
    try {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(target));
    } catch {
      const opened = await vscode.env.openExternal(vscode.Uri.file(target));
      if (!opened) {
        this.notice('warn', 'Não foi possível abrir a pasta no Explorador de Arquivos.');
      }
    }
  }

  /** Atualiza `openllm.hasWiki` conforme a wiki atual tenha `.openllm/state.json`. */
  async updateHasWiki(): Promise<void> {
    const has = this.kbPath ? await isWikiFolder(this.kbPath) : false;
    try {
      await vscode.commands.executeCommand('setContext', 'openllm.hasWiki', has);
    } catch {
      // comando de contexto indisponível em testes
    }
  }

  private disposeWatcher(): void {
    for (const disposable of this.watcherDisposables) {
      try {
        disposable.dispose();
      } catch {
        // ignora
      }
    }
    this.watcherDisposables = [];
  }

  private setupWatcher(): void {
    this.disposeWatcher();
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = undefined;
    }
    const kbPath = this.kbPath;
    if (!kbPath) {
      return;
    }
    const schedule = (): void => {
      if (this.watchTimer) {
        clearTimeout(this.watchTimer);
      }
      this.watchTimer = setTimeout(() => {
        this.watchTimer = undefined;
        void this.handleExternalChange();
      }, WATCH_DEBOUNCE_MS);
    };
    try {
      const wikiWatcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(kbPath), 'wiki/**/*.md')
      );
      const stateWatcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(kbPath), '{.openllm,.axon}/state.json')
      );
      for (const watcher of [wikiWatcher, stateWatcher]) {
        this.watcherDisposables.push(watcher);
        this.watcherDisposables.push(watcher.onDidCreate(schedule));
        this.watcherDisposables.push(watcher.onDidChange(schedule));
        this.watcherDisposables.push(watcher.onDidDelete(schedule));
      }
    } catch {
      // Sem suporte a watcher (testes): segue sem observação em tempo real.
    }
  }

  private async handleExternalChange(): Promise<void> {
    if (!this.kbPath) {
      return;
    }
    if (this.runState.status === 'running') {
      // Durante a ingestão o painel já recebe atualizações; o final recarrega tudo.
      return;
    }
    try {
      await this.refreshWikiState({ persistGraph: true, resendPage: true, sendRun: false, resetRunFromDisk: false });
      await this.updateHasWiki();
    } catch {
      // Uma edição manual inválida não deve derrubar o painel.
    }
  }

  /** Relê páginas/grafo/estado do disco e envia `wikiUpdated` (e opcionalmente `run`/`page`). */
  private async refreshWikiState(options: {
    persistGraph?: boolean;
    resendPage?: boolean;
    resetRunFromDisk?: boolean;
    sendRun?: boolean;
  }): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.snapshot = { kb: null, pages: [], graph: emptyGraph() };
      this.runState = idleRunState();
      this.post({ type: 'wikiUpdated', kb: null, pages: [], graph: this.snapshot.graph });
      if (options.sendRun) {
        this.post({ type: 'run', run: cloneRun(this.runState) });
      }
      this.tree.refresh();
      return;
    }

    let pages: WikiPageMeta[] = [];
    let graph = emptyGraph();
    let kb: KbInfo | null = null;
    try {
      const built = await buildWikiGraph(kbPath, new Date());
      pages = built.pages;
      graph = built.graph;
      if (options.persistGraph && (await isWikiFolder(kbPath))) {
        try {
          await persistGraph(kbPath, graph);
        } catch {
          // persistência do grafo é best-effort
        }
      }
      kb = await kbInfoFromState(kbPath, pages.length);
    } catch {
      pages = [];
      graph = emptyGraph();
      kb = null;
    }
    this.snapshot = { kb, pages, graph };
    this.post({ type: 'wikiUpdated', kb, pages, graph });

    if (options.resetRunFromDisk) {
      const state = await readState(kbPath);
      this.runState = state?.lastRun ? runStateFromResult(state.lastRun) : idleRunState();
    }
    if (options.sendRun || options.resetRunFromDisk) {
      this.post({ type: 'run', run: cloneRun(this.runState) });
    }
    if (options.resendPage) {
      const last = this.lastPagePath.get(kbPath);
      if (last) {
        const page = await getPageContent(kbPath, last);
        if (page) {
          this.post({ type: 'page', page });
        } else {
          this.lastPagePath.delete(kbPath);
          this.notice('warn', 'A página aberta foi removida da wiki.');
        }
      }
    }
    this.tree.refresh();
  }

  private async notifySettingsChanged(): Promise<void> {
    if (!this.webviewReady) {
      return;
    }
    try {
      const settings = await getPublicSettings(this.context.secrets);
      this.post({ type: 'settings', settings });
    } catch {
      // ignora
    }
  }

  /* ---------------------------------------------------------------------- */
  /*                             Inicialização (init)                         */
  /* ---------------------------------------------------------------------- */

  private extensionVersion(): string {
    const pkg = this.context.extension?.packageJSON as { version?: unknown } | undefined;
    return typeof pkg?.version === 'string' ? pkg.version : '0.1.0';
  }

  private async pickInitialPage(kbPath: string): Promise<WikiPageContent | null> {
    const candidates: string[] = [];
    const last = this.lastPagePath.get(kbPath);
    if (last) {
      candidates.push(last);
    }
    candidates.push('wiki/overview.md');
    try {
      const built = await buildWikiGraph(kbPath);
      const preferred =
        built.pages.find((page) => page.type === 'overview') ??
        built.pages.find((page) => page.type !== 'index' && page.type !== 'log') ??
        built.pages[0];
      if (preferred) {
        candidates.push(preferred.path);
      }
    } catch {
      // sem páginas
    }
    for (const candidate of candidates) {
      const page = await getPageContent(kbPath, candidate);
      if (page) {
        this.lastPagePath.set(kbPath, page.path);
        return page;
      }
    }
    return null;
  }

  private async handleReady(): Promise<void> {
    this.webviewReady = false;
    this.loadLibrary();
    const kbPath = this.kbPath;
    const settings = await getPublicSettings(this.context.secrets);
    await this.discoverOutputRootLibrary(settings.outputRoot, settings.wikiFolderName);
    await this.validateLibraryAvailability();
    const library = this.library;
    let snapshot = this.snapshot;
    let initialPage: WikiPageContent | null = null;
    if (kbPath) {
      try {
        const built = await buildWikiGraph(kbPath, new Date());
        const kb = await kbInfoFromState(kbPath, built.pages.length);
        snapshot = { kb, pages: built.pages, graph: built.graph };
        this.snapshot = snapshot;
        if (kb) {
          if (this.runState.status === 'idle') {
            const state = await readState(kbPath);
            if (state?.lastRun) {
              this.runState = runStateFromResult(state.lastRun);
            }
          }
          initialPage = await this.pickInitialPage(kbPath);
        }
      } catch {
        snapshot = { kb: null, pages: [], graph: emptyGraph() };
      }
    }
    const payload: InitPayload = {
      kb: snapshot.kb,
      library,
      queue: this.generationQueue.map((item) => ({ ...item })),
      pages: snapshot.pages,
      graph: snapshot.graph,
      run: cloneRun(this.runState),
      result: this.runState.result ?? null,
      settings,
      initialTab: this.activeTab,
      initialPage,
      initialAsk: this.askState,
      extensionVersion: this.extensionVersion(),
    };
    this.post({ type: 'init', payload });
    this.webviewReady = true;
    this.postQueue();
    if (this.kbPath !== kbPath) {
      await this.refreshWikiState({ resetRunFromDisk: false, sendRun: true, resendPage: true, persistGraph: false });
    }
    if (this.pendingOpenAsk && this.activeTab === 'wiki' && !this.pendingQuestion) {
      this.pendingOpenAsk = false;
      this.sendTab('wiki', true);
    }
    if (kbPath) {
      this.tree.refresh();
    }
    // Ações enfileiradas por comandos antes de o webview ficar pronto.
    if (this.pendingSemanticReview) {
      this.pendingSemanticReview = false;
      await this.handleSemanticReview();
    } else if (this.pendingLint) {
      this.pendingLint = false;
      await this.handleLint();
    } else if (this.pendingQuestion) {
      const question = this.pendingQuestion;
      this.pendingQuestion = null;
      this.pendingOpenAsk = false;
      this.activeTab = 'wiki';
      this.sendTab('wiki', true);
      await this.handleAsk(question);
    }
  }

  /* ---------------------------------------------------------------------- */
  /*                    Entradas públicas usadas por comandos                */
  /* ---------------------------------------------------------------------- */

  /** Abre uma página específica vinda da árvore (ou de um comando). */
  openPageFromTree(pagePath: string): void {
    const kbPath = this.kbPath;
    if (!kbPath || !pagePath) {
      return;
    }
    this.lastPagePath.set(kbPath, pagePath);
    this.activeTab = 'wiki';
    if (this.webviewReady && this.panel) {
      void this.handleOpenPage(pagePath);
    } else {
      this.show('wiki');
    }
  }

  /** Envia uma pergunta vinda de comando (ou abre a gaveta de pergunta). */
  askQuestion(question: string): void {
    const trimmed = String(question ?? '').trim();
    if (!trimmed) {
      this.show('wiki', { openAsk: true });
      return;
    }
    this.activeTab = 'wiki';
    if (this.webviewReady && this.panel) {
      this.sendTab('wiki', true);
      void this.handleAsk(trimmed);
    } else {
      this.pendingQuestion = trimmed;
      this.show('wiki', { openAsk: true });
    }
  }

  /** Executa o lint a pedido de comando (aguarda o webview ficar pronto se preciso). */
  async runLintCommand(): Promise<void> {
    if (this.webviewReady && this.panel) {
      await this.handleLint();
      return;
    }
    this.pendingLint = true;
    this.show('result');
  }

  async runSemanticReviewCommand(): Promise<void> {
    if (this.webviewReady && this.panel) {
      await this.handleSemanticReview();
      return;
    }
    this.pendingSemanticReview = true;
    this.show('result');
  }

  private async handleSemanticReview(): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath || this.runState.status === 'running' || this.semanticReviewAbort) return;
    if (!(await isWikiFolder(kbPath))) {
      this.notice('warn', 'Gere a wiki antes de pedir uma revisão semântica.');
      return;
    }
    const consent = await vscode.window.showWarningMessage(
      'A revisão enviará texto das páginas da wiki e caminhos de fontes do manifesto ao provedor configurado. Os snapshots raw não serão lidos. As sugestões são hipóteses, não validação factual.',
      { modal: true }, 'Enviar para revisão'
    );
    if (consent !== 'Enviar para revisão') {
      this.post({ type: 'semanticReview', state: { status: 'cancelled' } });
      return;
    }
    const controller = new AbortController();
    this.semanticReviewAbort = controller;
    this.post({ type: 'semanticReview', state: { status: 'running' } });
    try {
      const settings = await getPublicSettings(this.context.secrets);
      const provider = await buildProvider(settings, this.context.secrets, undefined, providerDeps());
      const report = await reviewWikiSemantics({ kbPath, provider, language: settings.outputLanguage,
        maxOutputTokens: settings.maxOutputTokens, temperature: settings.temperature, signal: controller.signal });
      this.post({ type: 'semanticReview', state: { status: 'done', report } });
      this.notice('success', `Revisão semântica concluída: ${report.findings.length} candidato(s).`);
    } catch (error) {
      const state: SemanticReviewUiState = controller.signal.aborted
        ? { status: 'cancelled' } : { status: 'error', error: safeErrorMessage(error) };
      this.post({ type: 'semanticReview', state });
      if (state.status === 'error') this.notice('error', state.error ?? 'Falha na revisão semântica.');
    } finally {
      if (this.semanticReviewAbort === controller) this.semanticReviewAbort = null;
    }
  }

  /** Relê arquivos, recalcula grafo e atualiza árvore/painel (comando Atualizar). */
  async refreshAll(): Promise<void> {
    try {
      await this.handleRefresh();
    } finally {
      this.tree.refresh();
    }
  }

  /** Enfileira a wiki atual, sem interromper a geração que já está rodando. */
  async startRun(force = false): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta. Use "Gerar Wiki da Pasta" para escolher uma pasta.');
      return;
    }
    const state = await readState(kbPath);
    await this.enqueueGenerationJobs([
      {
        kbPath,
        sourceRoot: state?.sourceRoot || path.dirname(kbPath),
        force,
      },
    ]);
  }

  /* ---------------------------------------------------------------------- */
  /*                         Mensagens vindas do webview                      */
  /* ---------------------------------------------------------------------- */

  private async handleMessage(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return;
    }
    const message = raw as { type?: unknown; [key: string]: unknown };
    const type = typeof message.type === 'string' ? message.type : '';
    try {
      switch (type) {
        case 'ready':
          await this.handleReady();
          break;
        case 'openPage':
          await this.handleOpenPage(message.path);
          break;
        case 'openTab':
          if (isPanelTab(message.tab)) {
            this.activeTab = message.tab;
            this.sendTab(message.tab);
          }
          break;
        case 'openInEditor':
          await this.handleOpenInEditor(typeof message.path === 'string' ? message.path : undefined);
          break;
        case 'openKbFolder':
          await this.handleOpenKbFolder();
          break;
        case 'openWikiLibraryItem': {
          const kbPath = typeof message.kbPath === 'string' ? message.kbPath : '';
          if (kbPath && this.isKnownLibraryPath(kbPath) && (await isWikiFolder(path.resolve(kbPath)))) {
            await this.setKbPath(path.resolve(kbPath));
            this.show('wiki');
          } else {
            await this.validateLibraryAvailability();
            this.post({ type: 'libraryUpdated', library: this.library });
            this.notice('warn', 'Esta pasta já não contém uma wiki válida. Atualize a biblioteca ou remova apenas a referência.');
          }
          break;
        }
        case 'openWikiLibraryFolder':
          await this.revealLibraryFolder(message.kbPath);
          break;
        case 'removeWikiLibraryItem':
          await this.removeLibraryReference(message.kbPath);
          break;
        case 'refreshWikiLibrary':
          await this.refreshWikiLibrary();
          break;
        case 'chooseOutputRoot':
          await this.handleChooseOutputRoot();
          break;
        case 'cancelQueuedRun': {
          const id = typeof message.id === 'string' ? message.id : '';
          const queued = this.generationQueue.find((item) => item.id === id && item.status === 'queued');
          if (queued) {
            this.reviewedScans.delete(queued.id);
            queued.status = 'cancelled';
            queued.stageLabel = 'Cancelada';
            queued.message = 'Geração removida da fila.';
            queued.finishedAt = isoDateTime();
            this.postQueue();
          }
          break;
        }
        case 'startRun':
          await this.startRun(message.force === true);
          break;
        case 'cancelRun':
          this.handleCancelRun();
          break;
        case 'lint':
          await this.handleLint();
          break;
        case 'semanticReview':
          await this.handleSemanticReview();
          break;
        case 'cancelSemanticReview':
          this.semanticReviewAbort?.abort();
          break;
        case 'openExternal':
          await this.handleOpenExternal(message.url);
          break;
        case 'saveSettings':
          await this.handleSaveSettings(message.request);
          break;
        case 'testConnection':
          await this.handleTestConnection(message.provider);
          break;
        case 'listModels':
          await this.handleListModels(message.provider);
          break;
        case 'ask':
          void this.handleAsk(message.question);
          break;
        case 'saveAnswer':
          await this.handleSaveAnswer(message.question, message.answer, message.sources);
          break;
        case 'generateWiki':
          await vscode.commands.executeCommand('openllm.generateWiki');
          break;
        case 'openSettings':
          await vscode.commands.executeCommand('workbench.action.openSettings', 'openllm');
          break;
        case 'refresh':
          await this.handleRefresh();
          break;
        default:
          // Tipo desconhecido: ignora para manter compatibilidade futura.
          break;
      }
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    }
  }

  private async handleOpenPage(rawPath: unknown): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta. Gere a wiki de uma pasta primeiro.');
      return;
    }
    const requested = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!requested) {
      return;
    }
    let page: WikiPageContent | null = null;
    // Caminho relativo direto (wiki/...), depois título/slug como fallback.
    if (isSafeRelPath(requested)) {
      const rel = cleanRelPath(requested);
      const candidates = rel.endsWith('.md') ? [rel] : [`${rel}.md`, `wiki/${rel}.md`, `wiki/${rel}`];
      for (const candidate of candidates) {
        if (!candidate.startsWith('wiki/')) {
          continue;
        }
        page = await getPageContent(kbPath, candidate);
        if (page) {
          break;
        }
      }
    }
    if (!page) {
      const resolved = await resolvePagePath(kbPath, requested);
      if (resolved) {
        page = await getPageContent(kbPath, resolved);
      }
    }
    if (!page) {
      this.notice('error', `Página não encontrada na wiki: ${requested.slice(0, 120)}`);
      return;
    }
    this.lastPagePath.set(kbPath, page.path);
    if (this.activeTab !== 'wiki') {
      this.activeTab = 'wiki';
      this.sendTab('wiki');
    }
    this.post({ type: 'page', page });
  }

  private async handleOpenInEditor(pathInput?: string): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta.');
      return;
    }
    let rel = typeof pathInput === 'string' && pathInput.trim() ? toPosix(pathInput.trim()) : this.lastPagePath.get(kbPath) ?? '';
    if (!rel) {
      this.notice('warn', 'Abra uma página da wiki antes de usar "Editar no VS Code".');
      return;
    }
    rel = cleanRelPath(rel);
    if (!isSafeRelPath(rel)) {
      throw new Error('Caminho inválido: só é permitido abrir arquivos relativos dentro da pasta da wiki.');
    }
    if (!rel.toLowerCase().endsWith('.md')) {
      rel = `${rel}.md`;
    }
    const allowed = rel.startsWith('wiki/') || rel === 'schema.md' || rel === 'purpose.md' || rel === '.openllm/lint.md';
    if (!allowed) {
      throw new Error('Somente páginas da wiki (wiki/...), schema.md, purpose.md ou .openllm/lint.md podem ser abertos no editor.');
    }
    const abs = resolveInside(kbPath, rel, path);
    if (!abs) {
      throw new Error('Caminho inválido: o arquivo precisa estar dentro da pasta da wiki.');
    }
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile()) {
        throw new Error('not-file');
      }
    } catch {
      this.notice('error', `O arquivo ainda não existe: ${rel}`);
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
    await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });
  }

  private async handleOpenKbFolder(): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta.');
      return;
    }
    try {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(kbPath));
    } catch {
      const opened = await vscode.env.openExternal(vscode.Uri.file(kbPath));
      if (!opened) {
        this.notice('warn', 'Não foi possível abrir a pasta da wiki no Explorador de Arquivos.');
      }
    }
  }

  private handleCancelRun(): void {
    if (!this.abortRun) {
      this.notice('info', 'Nenhuma execução em andamento para cancelar.');
      return;
    }
    this.abortRun.abort();
    this.notice('info', 'Cancelando a execução...');
  }

  private async handleLint(): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta. Gere a wiki antes de rodar a verificação de saúde.');
      return;
    }
    if (this.runState.status === 'running') {
      this.notice('warn', 'Aguarde a geração terminar antes de rodar o lint.');
      return;
    }
    try {
      if (!(await isWikiFolder(kbPath))) {
        this.notice('warn', 'A wiki atual ainda não foi gerada. Rode "Gerar Wiki da Pasta" primeiro.');
        return;
      }
      const report: LintReport = await runLint(kbPath, new Date());
      this.post({ type: 'lint', report });
      await this.refreshWikiState({ persistGraph: false, resendPage: false, sendRun: false, resetRunFromDisk: false });
      this.notice(
        report.ok ? 'success' : 'warn',
        report.ok
          ? `Verificação concluída: wiki saudável (${report.pages} páginas, ${report.links} conexões).`
          : `Verificação concluída: ${report.orphans.length} órfã(s), ${report.brokenLinks.length} link(s) quebrado(s), ${report.withoutSources.length} sem fontes.`
      );
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    }
  }

  private async handleOpenExternal(rawUrl: unknown): Promise<void> {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      this.notice('error', 'Link inválido.');
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      this.notice('error', 'Somente links http:// e https:// podem ser abertos no navegador.');
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(parsed.toString(), true));
  }

  private async handleSaveSettings(rawRequest: unknown): Promise<void> {
    if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
      this.notice('error', 'Configurações inválidas.');
      return;
    }
    try {
      const updated = await saveSettingsToConfig(rawRequest as SaveSettingsRequest, this.context.secrets);
      this.post({ type: 'settings', settings: updated });
      await this.discoverOutputRootLibrary(updated.outputRoot, updated.wikiFolderName);
      this.post({ type: 'libraryUpdated', library: this.library });
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    }
  }

  private async handleTestConnection(rawProvider: unknown): Promise<void> {
    if (!isProviderId(rawProvider)) {
      this.post({ type: 'testResult', ok: false, message: 'Provedor inválido.' });
      return;
    }
    const provider = rawProvider;
    try {
      const result = await testProviderConnection(provider, this.context.secrets, providerDeps());
      this.post({ type: 'testResult', ok: result.ok, message: result.message, model: result.model });
    } catch (error) {
      const llm = toLlmError(error, provider);
      this.post({ type: 'testResult', ok: false, message: llm.userMessage });
    }
  }

  private async handleListModels(rawProvider: unknown): Promise<void> {
    if (!isProviderId(rawProvider)) {
      this.notice('error', 'Provedor inválido para listar modelos.');
      return;
    }
    const provider = rawProvider;
    try {
      const models = await listModelsFor(provider, this.context.secrets, providerDeps());
      this.post({ type: 'models', provider, models });
    } catch (error) {
      const llm = toLlmError(error, provider);
      this.post({ type: 'models', provider, models: [], error: llm.userMessage });
    }
  }

  /* ---------------------------------------------------------------------- */
  /*                            Consulta (ask/save)                           */
  /* ---------------------------------------------------------------------- */

  private async handleAsk(rawQuestion: unknown): Promise<void> {
    const question = typeof rawQuestion === 'string' ? rawQuestion.replace(/\s+/g, ' ').trim() : '';
    this.askSeq += 1;
    const seq = this.askSeq;
    this.askAbort?.abort();
    this.askAbort = null;
    const stale = (): boolean => seq !== this.askSeq;

    if (!question) {
      const payload: AskResponsePayload = { phase: 'error', question: '', error: 'Digite uma pergunta para consultar a wiki.' };
      this.askState = payload;
      this.post({ type: 'ask', payload });
      return;
    }
    const setPayload = (payload: AskResponsePayload, force = false): void => {
      if (!force && stale()) {
        return;
      }
      this.askState = payload;
      this.post({ type: 'ask', payload });
    };
    setPayload({ phase: 'loading', question });
    if (stale()) {
      return;
    }
    const kbPath = this.kbPath;
    if (!kbPath || !(await isWikiFolder(kbPath))) {
      setPayload({ phase: 'error', question, error: 'Nenhuma wiki pronta. Gere a wiki de uma pasta antes de perguntar.' });
      return;
    }
    if (this.runState.status === 'running') {
      setPayload({ phase: 'error', question, error: 'Aguarde a geração da wiki terminar antes de fazer perguntas.' });
      return;
    }

    const controller = new AbortController();
    this.askAbort = controller;
    try {
      const settings = await getPublicSettings(this.context.secrets);
      if (stale()) {
        return;
      }
      const provider = await buildProvider(settings, this.context.secrets, undefined, providerDeps());
      if (stale()) {
        return;
      }
      const answer = await askWiki({
        kbPath,
        question,
        provider,
        language: settings.outputLanguage,
        temperature: settings.temperature,
        maxOutputTokens: settings.maxOutputTokens,
        signal: controller.signal,
      });
      if (stale()) {
        return;
      }
      const payload: AskResponsePayload = {
        phase: 'done',
        question: answer.question,
        answer: answer.answer,
        sources: answer.sources,
      };
      setPayload(payload);
    } catch (error) {
      if (stale() || controller.signal.aborted) {
        return;
      }
      const message = safeErrorMessage(error);
      setPayload({ phase: 'error', question, error: message });
    } finally {
      if (this.askAbort === controller) {
        this.askAbort = null;
      }
    }
  }

  private async handleSaveAnswer(rawQuestion: unknown, rawAnswer: unknown, rawSources: unknown): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta para salvar a resposta.');
      return;
    }
    const question = typeof rawQuestion === 'string' ? rawQuestion : '';
    const answer = typeof rawAnswer === 'string' ? rawAnswer : '';
    const sources = Array.isArray(rawSources) ? rawSources.filter((item): item is string => typeof item === 'string') : [];
    if (!answer.trim()) {
      this.notice('warn', 'Não há resposta para salvar.');
      return;
    }
    try {
      if (!(await isWikiFolder(kbPath))) {
        this.notice('warn', 'Gere a wiki antes de salvar respostas.');
        return;
      }
      const saved = await saveQueryAnswer({ kbPath, question, answer, sources, now: new Date() });
      // Atualiza painel/árvore com a nova página, índice, log e grafo.
      await this.refreshWikiState({ persistGraph: false, resendPage: false, sendRun: false, resetRunFromDisk: false });

      // Fontes da resposta atual (se a pergunta salva for a mesma da consulta exibida).
      const payloadSources: AskSourceRef[] =
        this.askState && this.askState.question === question && Array.isArray(this.askState.sources)
          ? this.askState.sources
          : [];
      const payload: AskResponsePayload = {
        phase: 'done',
        question,
        answer: this.askState && this.askState.question === question && this.askState.answer ? this.askState.answer : answer,
        sources: payloadSources,
        savedPath: saved.path,
      };
      this.askState = payload;
      this.post({ type: 'ask', payload });
      this.notice('success', `Resposta salva em ${saved.path}.`);
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    }
  }

  /* ---------------------------------------------------------------------- */
  /*                              Execução (run)                              */
  /* ---------------------------------------------------------------------- */

  private updateRunFromProgress(run: RunState, event: RunProgressEvent): void {
    if (event.stage !== undefined) {
      run.stage = event.stage;
      run.stageLabel = event.stageLabel ?? run.stageLabel;
    } else if (event.stageLabel !== undefined) {
      run.stageLabel = event.stageLabel;
    }
    if (typeof event.percent === 'number') {
      run.percent = Math.max(0, Math.min(100, event.percent));
    }
    if (typeof event.message === 'string') {
      run.message = event.message;
    }
    if (event.batches) {
      if (typeof event.batches.total === 'number') {
        run.batches.total = event.batches.total;
      }
      if (typeof event.batches.current === 'number') {
        run.batches.current = event.batches.current;
      }
      if (typeof event.batches.cached === 'number') {
        run.batches.cached = event.batches.cached;
      }
      if (typeof event.batches.analyzed === 'number') {
        run.batches.analyzed = event.batches.analyzed;
      }
    }
    if (event.log && typeof event.log.message === 'string') {
      run.logs.push({
        time: isoDateTime(),
        level: event.log.level,
        message: event.log.message,
      });
      while (run.logs.length > MAX_LOGS) {
        run.logs.shift();
      }
    }
    if (event.status !== undefined) {
      run.status = event.status;
    }
    if (event.result !== undefined) {
      run.result = event.result;
    }
    if (event.error !== undefined) {
      run.error = event.error;
    }
  }

  private postRun(): void {
    this.post({ type: 'run', run: cloneRun(this.runState) });
  }

  /**
   * Inicia uma ingestão da wiki atual. Ordem final: atualiza KB/páginas/grafo
   * → envia `wikiUpdated` → envia `run` com status `done` + `result`.
   */
  private async runGeneration(force = false, sourceRootOverride?: string, reviewedScan?: ScanResult): Promise<void> {
    if (this.isRunning()) {
      this.notice('warn', 'Já existe uma geração em andamento.');
      return;
    }
    const kbPath = this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta. Use "Gerar Wiki da Pasta" para escolher uma pasta.');
      return;
    }
    const controller = new AbortController();
    this.abortRun = controller;
    const startedAt = isoDateTime();
    this.runState = {
      id: `${Date.now()}`,
      status: 'running',
      stage: 'scan',
      stageLabel: 'Varredura',
      percent: 0,
      message: 'Iniciando a geração da wiki...',
      startedAt,
      finishedAt: null,
      batches: { total: 0, current: 0, cached: 0, analyzed: 0 },
      logs: [{ time: startedAt, level: 'info', message: 'Execução solicitada.' }],
      result: null,
      error: null,
    };
    this.lastNotifiedError = null;
    this.postRun();
    this.updateActiveQueueItem(this.runState);

    let finalResult: RunResult | null = null;
    let failedMessage: string | null = null;
    let failedLlm = false;

    try {
      const settings = await getPublicSettings(this.context.secrets);
      const state = await readState(kbPath);
      const sourcePath = sourceRootOverride || state?.sourceRoot || path.dirname(kbPath);
      const provider = await buildProvider(settings, this.context.secrets, undefined, providerDeps());

      const result = await ingestWiki({
        sourcePath,
        kbPath,
        provider,
        outputLanguage: settings.outputLanguage,
        maxOutputTokens: settings.maxOutputTokens,
        temperature: settings.temperature,
        maxFiles: settings.maxFiles,
        maxFileBytes: settings.maxFileBytes,
        maxFileChars: settings.maxFileChars,
        maxTotalChars: settings.maxTotalChars,
        batchChars: settings.batchChars,
        excludeGlobs: settings.excludeGlobs,
        wikiFolderName: path.basename(kbPath),
        force,
        reviewedScan,
        signal: controller.signal,
        onProgress: (event: RunProgressEvent) => {
          this.updateRunFromProgress(this.runState, event);
          this.updateActiveQueueItem(this.runState);
          if (event.status === 'done' && event.result) {
            // Adia o envio final: primeiro atualizamos KB/páginas/grafo.
            return;
          }
          if (event.status === 'error' || event.status === 'cancelled') {
            // O fechamento (finishedAt/notificação) acontece após o retorno/lançamento.
            return;
          }
          this.postRun();
        },
      });
      finalResult = result;
    } catch (error) {
      failedLlm = isLlmError(error);
      failedMessage = safeErrorMessage(error);
      this.runState.status = 'error';
      this.runState.stage = 'error';
      this.runState.stageLabel = 'Erro';
      this.runState.finishedAt = isoDateTime();
      this.runState.error = failedMessage;
      this.runState.message = failedMessage;
      this.runState.logs.push({ time: isoDateTime(), level: 'error', message: `Erro: ${failedMessage}` });
      while (this.runState.logs.length > MAX_LOGS) {
        this.runState.logs.shift();
      }
    } finally {
      if (this.abortRun === controller) {
        this.abortRun = null;
      }
    }

    if (finalResult) {
      this.runState.result = finalResult;
      this.runState.finishedAt = finalResult.finishedAt;
      if (finalResult.cancelled) {
        this.runState.status = 'cancelled';
        this.runState.stage = 'cancelled';
        this.runState.stageLabel = 'Cancelado';
        this.runState.error = null;
        this.runState.message = 'Execução cancelada. As páginas existentes não foram alteradas.';
      } else {
        this.runState.status = 'done';
        this.runState.stage = 'done';
        this.runState.stageLabel = 'Concluído';
        this.runState.percent = 100;
        this.runState.error = null;
        this.runState.message = finalResult.reused
          ? `Nada mudou: ${finalResult.pagesTotal} página(s) reaproveitada(s) do cache.`
          : `Wiki gerada: ${finalResult.pagesTotal} página(s) e ${finalResult.links} conexão(ões).`;
      }
      // 1) Atualiza KB/páginas/grafo (com o resultado já gravado pelo ingest).
      this.runState.batches = {
        total: finalResult.batchesTotal,
        current: finalResult.batchesTotal,
        cached: finalResult.batchesCached,
        analyzed: finalResult.batchesAnalyzed,
      };
      try {
        await this.refreshWikiState({ resetRunFromDisk: false, sendRun: false, resendPage: true, persistGraph: false });
        await this.updateHasWiki();
        await this.registerInLibrary(kbPath);
      } catch {
        // falha ao reler não invalida a ingestão concluída
      }
      // 2) Envia o run final com resultado.
      this.postRun();
      if (finalResult.ok) {
        if (!controller.signal.aborted) {
          const text = finalResult.reused
            ? `OpenLLM Wiki: nada mudou, ${finalResult.pagesTotal} página(s) reaproveitada(s) do cache.`
            : `OpenLLM Wiki pronto: ${finalResult.pagesTotal} página(s) e ${finalResult.links} conexão(ões) em ${(finalResult.durationMs / 1000).toFixed(1)}s.`;
          void vscode.window.showInformationMessage(text);
        }
      } else if (finalResult.cancelled) {
        this.notice('info', 'Execução cancelada. As páginas existentes foram preservadas.');
      }
      return;
    }

    // Falha antes/durante a ingestão.
    if (this.lastNotifiedError !== failedMessage) {
      this.lastNotifiedError = failedMessage;
      this.postRun();
      const message = failedMessage ?? 'Falha ao gerar a wiki.';
      if (failedLlm) {
        void vscode.window.showErrorMessage(message, 'Configurar Modelo de IA').then((choice) => {
          if (choice === 'Configurar Modelo de IA') {
            void vscode.commands.executeCommand('openllm.configure');
          }
        });
      } else {
        void vscode.window.showErrorMessage(message);
      }
    }
  }

  private async handleRefresh(): Promise<void> {
    try {
      const settings = await getPublicSettings(this.context.secrets);
      await this.refreshWikiState({ persistGraph: true, resendPage: true, sendRun: false, resetRunFromDisk: false });
      await this.updateHasWiki();
      if (this.webviewReady) {
        this.post({ type: 'settings', settings });
      }
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    }
  }
}

/** Códigos de erro de IA que pedem o botão de configuração (reexportado para testes). */
export const CONFIG_HINT_CODES: readonly LlmErrorCode[] = ['no-model', 'auth', 'config'];
/** Rótulo amigável do provedor (reexportado para conveniência). */
export const providerLabelForUi = providerLabel;
