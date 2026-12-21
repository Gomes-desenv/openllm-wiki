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
  AskMode,
  AskResponsePayload,
  AskSourceRef,
  ExtToWebview,
  GenerationQueueItem,
  GraphData,
  InitPayload,
  KbInfo,
  LintReport,
  LlmErrorCode,
  NoticeAction,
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
  WikiUpdateDiff,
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
import { hasAmbiguousSourcePaths, hasScannableSourcesInScope, restrictScanToScope, reviewedSourcesUnchanged, selectReviewedSources } from './pipeline/sourceReview';
import { reviewWikiSemantics } from './pipeline/semanticReview';
import { askWiki, askWithCode, saveQueryAnswer } from './pipeline/ask';
import { CODE_SEARCH_DEFAULTS } from './pipeline/codeSearch';
import { applyAnswerIntegration, prepareAnswerIntegration, type PreparedIntegration } from './pipeline/integrate';
import { compareVersions, createVersion, getVersionsState, restoreVersion } from './pipeline/versions';
import { ingestWiki } from './pipeline/ingest';
import { createWikiUpdateDiff, sourcesWithinTwoConnections } from './pipeline/wikiDiff';
import { applyManagedWikiArtifacts, hashManagedWikiArtifacts, prepareReviewWorkspace, recoverInterruptedWikiApply } from './pipeline/wikiApply';
import { readManifest } from './pipeline/rawStore';
import {
  changedManifestSources, fingerprintSources, fingerprintsUnchanged, loadProposalRecords, matchesReviewedInventory,
  retireProposalRecord, saveProposalRecord,
} from './pipeline/proposalStore';
import type { SourceFingerprint, StoredProposal } from './pipeline/proposalStore';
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

interface PendingWikiProposal {
  id: string;
  queueItemId: string;
  kbPath: string;
  sourceRoot: string;
  changedPaths: string[];
  stagedKbPath: string;
  beforeSnapshotHash: string;
  sourceRevision: number;
  reviewedSources: SourceFingerprint[];
  diff: WikiUpdateDiff;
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

function normalizeSourcePath(value: string): string {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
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
  private readonly pendingNotices: Extract<ExtToWebview, { type: 'notice' }>[] = [];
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
  /** Wikis cujo envio de trechos de arquivos ao provedor já foi autorizado nesta sessão. */
  private readonly codeSearchConsent = new Set<string>();
  private readonly lastPagePath = new Map<string, string>();
  private watcherDisposables: vscode.Disposable[] = [];
  private sourceWatcherDisposables: vscode.Disposable[] = [];
  private sourceWatcherGeneration = 0;
  private sourceChangeTimer: NodeJS.Timeout | undefined;
  private pendingSourceChanges = new Set<string>();
  private readonly sourceChangesByKb = new Map<string, Set<string>>();
  private sourceChangeRevision = 0;
  private sourcePromptInFlight = false;
  private watchTimer: NodeJS.Timeout | undefined;
  private lastNotifiedError: string | null = null;
  private library: WikiLibraryItem[] = [];
  private generationQueue: GenerationQueueItem[] = [];
  private readonly reviewedScans = new Map<string, ScanResult>();
  private readonly reviewedInventories = new Map<string, SourceFingerprint[]>();
  private readonly reviewedScanRevisions = new Map<string, number>();
  private readonly pendingSourceReviews = new Set<string>();
  private readonly reviewQueuedByKb = new Set<string>();
  private readonly pendingWikiProposals = new Map<string, PendingWikiProposal>();
  private readonly applyingWikiProposals = new Set<string>();
  private readonly pendingAnswerIntegrations = new Map<string, { id: string; kbPath: string; question: string; prepared: PreparedIntegration }>();
  private integrating = false;
  private activeQueueItemId: string | null = null;
  private processingQueue = false;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly tree: OpenLlmTreeProvider
  ) {
    this.loadLibrary();
    this.context.subscriptions.push({ dispose: () => this.disposeSourceWatcher() });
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

  showNotice(
    kind: 'info' | 'success' | 'warn' | 'error',
    message: string,
    action?: NoticeAction
  ): void {
    if (!this.panel) {
      this.show(this.activeTab);
    }
    const notice: Extract<ExtToWebview, { type: 'notice' }> = {
      type: 'notice',
      kind,
      message,
      ...(action ? { action } : {}),
    };
    if (this.webviewReady) {
      this.post(notice);
    } else {
      this.pendingNotices.push(notice);
    }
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
    this.pendingNotices.length = 0;
    this.pendingOpenAsk = false;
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

  private notice(
    kind: 'info' | 'success' | 'warn' | 'error',
    message: string,
    action?: NoticeAction
  ): void {
    this.showNotice(kind, message, action);
  }

  /* ---------------------------------------------------------------------- */
  /*                        Wiki atual, contexto e watcher                    */
  /* ---------------------------------------------------------------------- */

  /** Define a wiki atual, persiste no workspaceState, atualiza watcher/contexto/telas. */
  async setKbPath(kbPath: string | null): Promise<void> {
    const next = kbPath ? path.resolve(kbPath) : null;
    if (next === this.kbPath) {
      await this.updateHasWiki();
      this.postSourceChangesState();
      return;
    }
    if (this.applyingWikiProposals.size) {
      throw new Error('Aguarde a aplicação da proposta terminar antes de trocar de wiki.');
    }
    if (next) {
      try {
        for (const message of await recoverInterruptedWikiApply(next)) this.recoveryWarning(message);
      } catch (error) {
        const message = safeErrorMessage(error);
        void vscode.window.showErrorMessage(message);
        throw error;
      }
    }
    if (this.kbPath) this.sourceChangesByKb.set(this.kbPath.toLowerCase(), this.pendingSourceChanges);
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
    this.pendingSourceChanges = next ? this.sourceChangesByKb.get(next.toLowerCase()) ?? new Set<string>() : new Set<string>();
    if (next) this.sourceChangesByKb.set(next.toLowerCase(), this.pendingSourceChanges);
    this.sourcePromptInFlight = false;
    this.setupWatcher();
    await this.setupSourceWatcher();
    if (next) await this.recoverSourceReviewState(next);
    if (this.kbPath !== next) return;
    await this.updateHasWiki();
    await this.refreshWikiState({ resetRunFromDisk: true, sendRun: true, resendPage: false, persistGraph: false });
    if (next) {
      await this.registerInLibrary(next);
    }
    this.postSourceChangesState();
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
  async enqueueGenerationJobs(jobs: Array<{ sourceRoot: string; kbPath: string; force?: boolean; changedPaths?: string[] }>): Promise<number> {
    let queuedCount = 0;
    for (const job of jobs) {
      const sourceRoot = path.resolve(job.sourceRoot);
      const kbPath = path.resolve(job.kbPath);
      const reviewKey = kbPath.toLowerCase();
      if (this.hasPendingProposalForKb(kbPath)) {
        this.notice('warn', 'Já existe uma proposta pendente para esta wiki. Aplique, edite ou rejeite antes de iniciar outra.');
        continue;
      }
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
        const sourceRevision = this.sourceChangeRevision;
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
        let incrementalPaths: Set<string> | null = null;
        const changedSet = new Set((job.changedPaths ?? []).map(normalizeSourcePath));
        const previous = job.changedPaths?.length ? await readManifest(kbPath) : null;
        if (job.changedPaths?.length) {
          if (!previous || typeof previous.sourceRoot !== 'string' ||
              !previous.files.every((file) => file && typeof file.path === 'string') ||
              !sameWikiPath(previous.sourceRoot, sourceRoot)) {
            throw new Error('O inventário anterior da wiki não está disponível para atualização parcial.');
          }
          if (hasAmbiguousSourcePaths([...scan.files.map((file) => file.path), ...previous.files.map((file) => file.path)])) {
            throw new Error('A atualização parcial não distingue fontes cujos caminhos diferem apenas em maiúsculas e minúsculas.');
          }
          const current = await buildWikiGraph(kbPath);
          incrementalPaths = sourcesWithinTwoConnections(job.changedPaths, current.pages, current.graph);
          if (!hasScannableSourcesInScope(scan, incrementalPaths)) incrementalPaths = null;
          if (!incrementalPaths) {
            this.notice('warn', 'Nenhuma fonte analisável corresponde a estas mudanças. A wiki não foi enviada para análise.');
            continue;
          }
        }
        const scope = incrementalPaths && new Set([...incrementalPaths].map(normalizeSourcePath));
        const scopeScan = scope ? restrictScanToScope(scan, scope) : scan;
        const items: SourcePickItem[] = scopeScan.files.map((file) => ({
          label: file.path,
          path: file.path,
          description: `${changedSet.has(normalizeSourcePath(file.path)) ? 'ALTERADO · ' : scope?.has(normalizeSourcePath(file.path)) ? 'ATÉ 2 CONEXÕES · ' : ''}${file.group} · ${file.chars.toLocaleString()} caracteres · ${Math.ceil(file.bytes / 1024)} KB`,
          detail: file.content.replace(/\s+/g, ' ').trim().slice(0, 220) || '(arquivo sem texto de prévia)',
          picked: true,
        }));
        const selected = await vscode.window.showQuickPick(items, {
          canPickMany: true,
          matchOnDescription: true,
          matchOnDetail: true,
          ignoreFocusOut: true,
          placeHolder: incrementalPaths
            ? 'Fontes alteradas e até 2 conexões; desmarque o que não deseja analisar.'
            : `Revise as ${items.length} fontes. Desmarque o que não deve entrar e pressione Enter.`,
          title: `Fontes para ${path.basename(sourceRoot)}`,
        });
        if (!selected) {
          this.notice('info', 'Seleção cancelada. Nenhum conteúdo foi enviado ao modelo.');
          continue;
        }
        if (selected.length === 0) {
          this.notice('warn', 'Selecione pelo menos uma fonte para gerar a wiki.');
          continue;
        }
        const reviewedScan = selectReviewedSources(scopeScan, selected.map((item) => item.path));
        if (previous) {
          reviewedScan.domain = previous.domain;
        }
        const skippedText = scan.skipped.length
          ? `\n\nO scanner também ignorou ${scan.skipped.length} arquivo(s) por tipo, limite ou segurança.`
          : '';
        const truncationText = scan.truncated ? '\n\nA varredura atingiu um limite configurado; esta prévia representa apenas os arquivos listados.' : '';
        const answer = await vscode.window.showWarningMessage(
          `O provedor de IA configurado receberá o conteúdo dos arquivos selecionados que precisarem de análise: até ${reviewedScan.files.length} arquivo(s) (${reviewedScan.totalChars.toLocaleString()} caracteres). Arquivos desmarcados não serão enviados. Lotes inalterados podem ser reutilizados do cache.${job.changedPaths?.length ? '\n\nA atualização parcial preserva as demais fontes e páginas. A visão geral e páginas compartilhadas não são reconstruídas.' : ' A síntese geral pode exigir uma chamada.\n\nEm uma reanálise completa, snapshots raw antigos e páginas geradas podem ser atualizados ou removidos. Páginas editadas manualmente são preservadas.'}${skippedText}${truncationText}`,
          { modal: true },
          'Confirmar e enviar'
        );
        if (answer !== 'Confirmar e enviar') {
          this.notice('info', 'Envio cancelado. Nenhum conteúdo foi enviado ao modelo.');
          continue;
        }
        if (job.changedPaths?.length && sourceRevision !== this.sourceChangeRevision) {
          throw new Error('As fontes mudaram durante a prévia. Revise as fontes novamente.');
        }
        const id = randomBytes(8).toString('hex');
        if (job.changedPaths?.length) this.reviewQueuedByKb.add(reviewKey);
        this.reviewedScans.set(id, reviewedScan);
        if (job.changedPaths?.length) this.reviewedInventories.set(id, fingerprintSources(scan.files));
        this.reviewedScanRevisions.set(id, sourceRevision);
        this.generationQueue.push({
          id,
          sourceRoot,
          kbPath,
          changedPaths: job.changedPaths ? [...new Set(job.changedPaths.map(normalizeSourcePath))] : undefined,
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
        queuedCount += 1;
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
    this.postSourceChangesState();
    return queuedCount;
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
          const reviewMode = Array.isArray(item.changedPaths) && item.changedPaths.length > 0;
          if (reviewMode) {
            await this.runSourceUpdateReview(item, reviewedScan);
          } else {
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
          }
        } catch (error) {
          item.status = 'error';
          item.stageLabel = 'Erro';
          item.message = safeErrorMessage(error);
          item.error = item.message;
          this.reviewQueuedByKb.delete(item.kbPath.toLowerCase());
          this.notice('error', item.message);
        } finally {
          this.reviewedScans.delete(item.id);
          this.reviewedInventories.delete(item.id);
          this.reviewedScanRevisions.delete(item.id);
          item.finishedAt = isoDateTime();
          this.activeQueueItemId = null;
          this.postQueue();
          this.postSourceChangesState();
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

  private async runSourceUpdateReview(item: GenerationQueueItem, reviewedScan: ScanResult): Promise<void> {
    const changedPaths = item.changedPaths ? [...item.changedPaths] : [];
    const inventory = this.reviewedInventories.get(item.id);
    if (!inventory) throw new Error('O inventário revisado não está disponível. Revise as fontes novamente.');
    const before = await this.readWikiSnapshot(item.kbPath);
    const beforeHash = await hashManagedWikiArtifacts(item.kbPath);
    const stagedKbPath = await prepareReviewWorkspace(item.kbPath);
    const revisionAtStart = this.reviewedScanRevisions.get(item.id);
    if (revisionAtStart === undefined || revisionAtStart !== this.sourceChangeRevision || !(await reviewedSourcesUnchanged(reviewedScan.files))) {
      await fs.rm(stagedKbPath, { recursive: true, force: true });
      throw new Error('As fontes mudaram após a prévia. Revise as fontes novamente.');
    }
    await this.runGeneration(item.force, item.sourceRoot, reviewedScan, {
      kbPathOverride: stagedKbPath,
      skipStateRefresh: true,
      suppressSuccessNotice: true,
      incremental: true,
    });
    const runStatus = this.runState.status;
    if (runStatus !== 'done' || !this.runState.result || this.runState.result.cancelled) {
      item.status = runStatus === 'cancelled' ? 'cancelled' : 'error';
      item.percent = this.runState.percent;
      item.stageLabel = this.runState.stageLabel;
      item.message = runStatus === 'cancelled'
        ? 'Proposta cancelada. As mudanças de fonte continuam pendentes.'
        : this.runState.message || 'Falha ao preparar a proposta.';
      item.error = runStatus === 'cancelled' ? null : item.message;
      this.reviewQueuedByKb.delete(item.kbPath.toLowerCase());
      await fs.rm(stagedKbPath, { recursive: true, force: true }).catch(() => undefined);
      this.postSourceChangesState(item.sourceRoot);
      return;
    }
    if (this.sourceChangeRevision !== revisionAtStart) {
      item.status = 'error';
      item.stageLabel = 'Conflito';
      item.message = 'As fontes mudaram durante a análise. Gere uma nova proposta para evitar aplicar conteúdo desatualizado.';
      item.error = item.message;
      this.reviewQueuedByKb.delete(item.kbPath.toLowerCase());
      await fs.rm(stagedKbPath, { recursive: true, force: true }).catch(() => undefined);
      this.notice('warn', item.message);
      this.postSourceChangesState(item.sourceRoot);
      return;
    }

    const diff = createWikiUpdateDiff(before, await this.readWikiSnapshot(stagedKbPath), changedPaths);
    const proposalId = randomBytes(8).toString('hex');
    const updateDiff: WikiUpdateDiff = { ...diff, proposalId, requiresDecision: true };
    const record: StoredProposal = {
      version: 1,
      id: proposalId,
      queueItemId: item.id,
      sourceRoot: item.sourceRoot,
      changedPaths,
      beforeSnapshotHash: beforeHash,
      reviewedSources: inventory,
    };
    try {
      await saveProposalRecord(stagedKbPath, record);
    } catch (error) {
      throw new Error(`Não foi possível salvar a proposta para recuperação. Os arquivos foram mantidos em ${stagedKbPath}. ${safeErrorMessage(error)}`);
    }
    this.pendingWikiProposals.set(proposalId, {
      id: proposalId,
      queueItemId: item.id,
      kbPath: item.kbPath,
      sourceRoot: item.sourceRoot,
      changedPaths,
      stagedKbPath,
      beforeSnapshotHash: beforeHash,
      sourceRevision: revisionAtStart,
      reviewedSources: record.reviewedSources,
      diff: updateDiff,
    });
    item.status = 'done';
    item.percent = 100;
    item.stageLabel = 'Prévia pronta';
    item.message = 'Nenhum arquivo da wiki foi alterado ainda. Revise e escolha aplicar, editar ou rejeitar.';
    item.error = null;
    this.post({
      type: 'wikiUpdateDiff',
      diff: updateDiff,
    });
    this.show('wiki');
    this.notice('info', 'Prévia pronta. Revise o diff e decida antes de gravar.');
    this.postSourceChangesState(item.sourceRoot);

    const choice = await vscode.window.showInformationMessage(
      'Prévia de atualização pronta. A wiki atual não foi alterada. O que deseja fazer agora?',
      'Aplicar mudanças',
      'Editar antes de aplicar',
      'Rejeitar'
    );
    if (choice === 'Aplicar mudanças') {
      await this.applyWikiUpdateProposal(proposalId);
    } else if (choice === 'Editar antes de aplicar') {
      await this.editWikiUpdateProposal(proposalId);
    } else if (choice === 'Rejeitar') {
      await this.rejectWikiUpdateProposal(proposalId);
    } else {
      this.notice('info', 'Proposta mantida pendente para decisão posterior.');
    }
  }

  private async applyWikiUpdateProposal(proposalId: string): Promise<void> {
    if (this.applyingWikiProposals.has(proposalId)) {
      this.notice('warn', 'A aplicação desta proposta já está em andamento.');
      return;
    }
    this.applyingWikiProposals.add(proposalId);
    try {
      await this.applyWikiUpdateProposalLocked(proposalId);
    } finally {
      this.applyingWikiProposals.delete(proposalId);
    }
  }

  private async applyWikiUpdateProposalLocked(proposalId: string): Promise<void> {
    const proposal = this.pendingWikiProposals.get(proposalId);
    if (!proposal) {
      this.notice('warn', 'A proposta já não está disponível. Gere uma nova revisão.');
      return;
    }
    if (!this.kbPath || !sameWikiPath(this.kbPath, proposal.kbPath)) {
      this.notice('warn', 'Abra a wiki da proposta antes de aplicá-la.');
      return;
    }
    const queueItem = this.generationQueue.find((item) => item.id === proposal.queueItemId);
    const proposalUnchanged = async (): Promise<boolean> => {
      const sourcesUnchanged = await fingerprintsUnchanged(proposal.sourceRoot, proposal.reviewedSources);
      if (!sourcesUnchanged) return false;
      const settings = await getPublicSettings(this.context.secrets);
      const scan = await scanFolder(proposal.sourceRoot, {
        maxFiles: settings.maxFiles,
        maxFileBytes: settings.maxFileBytes,
        maxTotalChars: settings.maxTotalChars,
        excludeGlobs: settings.excludeGlobs,
        wikiFolderName: path.basename(proposal.kbPath),
        excludeAbsPath: proposal.kbPath,
      });
      if (!matchesReviewedInventory(scan, proposal.reviewedSources)) return false;
      const currentHash = await hashManagedWikiArtifacts(proposal.kbPath);
      return Boolean(this.kbPath && sameWikiPath(this.kbPath, proposal.kbPath)) &&
        currentHash === proposal.beforeSnapshotHash && this.sourceChangeRevision === proposal.sourceRevision;
    };
    if (!(await proposalUnchanged())) {
      const message = 'A wiki ou as fontes mudaram enquanto a proposta era revisada. Para segurança, a aplicação foi bloqueada.';
      if (queueItem) {
        queueItem.status = 'error';
        queueItem.stageLabel = 'Conflito';
        queueItem.message = message;
        queueItem.error = message;
        queueItem.finishedAt = isoDateTime();
      }
      this.notice('warn', `${message} Gere uma nova proposta.`);
      this.postQueue();
      this.postSourceChangesState(proposal.sourceRoot);
      return;
    }

    await fs.mkdir(proposal.kbPath, { recursive: true });
    if (await isWikiFolder(proposal.kbPath)) {
      try {
        await createVersion(proposal.kbPath, { note: 'Antes de aplicar atualização das fontes' });
      } catch (error) {
        this.notice('warn', `Não foi possível salvar a versão anterior: ${safeErrorMessage(error)}`);
      }
    }
    const cleanupWarning = await applyManagedWikiArtifacts(proposal.stagedKbPath, proposal.kbPath, {
      beforeSwap: async () => {
        if (!(await proposalUnchanged())) {
          throw new Error('A wiki ou as fontes mudaram durante a preparação. A aplicação foi bloqueada; gere uma nova proposta.');
        }
      },
      afterCommit: async () => {
        await retireProposalRecord(proposal.stagedKbPath);
        await fs.rm(proposal.stagedKbPath, { recursive: true, force: true });
      },
    });
    if (cleanupWarning) this.notice('warn', cleanupWarning);
    this.pendingWikiProposals.delete(proposalId);
    this.reviewQueuedByKb.delete(proposal.kbPath.toLowerCase());
    await this.reconcileAppliedSourceChanges(proposal);

    await this.setKbPath(proposal.kbPath);
    await this.refreshWikiState({ persistGraph: true, resendPage: true, sendRun: true, resetRunFromDisk: true });
    await this.updateHasWiki();
    await this.registerInLibrary(proposal.kbPath);

    if (queueItem) {
      queueItem.status = 'done';
      queueItem.stageLabel = 'Aplicado';
      queueItem.message = 'Proposta aplicada com wiki, estado e cache sincronizados.';
      queueItem.error = null;
      queueItem.finishedAt = isoDateTime();
    }
    this.notice('success', this.pendingSourceChanges.size
      ? 'Proposta aplicada. Outras mudanças de fontes continuam pendentes de revisão.'
      : 'Proposta aplicada. A wiki agora reflete as mudanças aprovadas.');
    this.postQueue();
    this.postSourceChangesState(proposal.sourceRoot);
  }

  private async editWikiUpdateProposal(proposalId: string): Promise<void> {
    if (this.applyingWikiProposals.has(proposalId)) {
      this.notice('warn', 'Aguarde a aplicação desta proposta terminar.');
      return;
    }
    const proposal = this.pendingWikiProposals.get(proposalId);
    if (!proposal) {
      this.notice('warn', 'A proposta já não está disponível para edição.');
      return;
    }
    const queueItem = this.generationQueue.find((item) => item.id === proposal.queueItemId);
    try {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(proposal.stagedKbPath));
    } catch {
      await vscode.env.openExternal(vscode.Uri.file(proposal.stagedKbPath));
    }
    if (queueItem) {
      queueItem.stageLabel = 'Em edição';
      queueItem.message = 'Proposta aberta em pasta temporária. Aplique ou rejeite quando terminar.';
      queueItem.finishedAt = isoDateTime();
    }
    this.notice('info', 'Proposta aberta para edição manual antes da aplicação.');
    this.postQueue();
    this.postSourceChangesState(proposal.sourceRoot);
  }

  private async rejectWikiUpdateProposal(proposalId: string): Promise<void> {
    if (this.applyingWikiProposals.has(proposalId)) {
      this.notice('warn', 'Aguarde a aplicação desta proposta terminar.');
      return;
    }
    const proposal = this.pendingWikiProposals.get(proposalId);
    if (!proposal) {
      return;
    }
    await fs.rm(proposal.stagedKbPath, { recursive: true, force: true });
    this.pendingWikiProposals.delete(proposalId);
    this.reviewQueuedByKb.delete(proposal.kbPath.toLowerCase());
    const queueItem = this.generationQueue.find((item) => item.id === proposal.queueItemId);
    if (queueItem) {
      queueItem.status = 'cancelled';
      queueItem.stageLabel = 'Rejeitada';
      queueItem.message = 'Proposta rejeitada. Nenhum arquivo da wiki foi alterado.';
      queueItem.error = null;
      queueItem.finishedAt = isoDateTime();
    }
    this.notice('info', 'Proposta rejeitada. As mudanças nas fontes continuam pendentes para nova revisão.');
    this.postQueue();
    this.postSourceChangesState(proposal.sourceRoot);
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

  private disposeSourceWatcher(): void {
    this.sourceWatcherGeneration += 1;
    for (const disposable of this.sourceWatcherDisposables) {
      try { disposable.dispose(); } catch { /* ignore */ }
    }
    this.sourceWatcherDisposables = [];
  }

  private recoveryWarning(message: string): void {
    if (this.panel) this.notice('warn', message);
    else this.pendingNotices.push({ type: 'notice', kind: 'warn', message });
  }

  private async reconcileAppliedSourceChanges(proposal: PendingWikiProposal): Promise<void> {
    const revision = this.sourceChangeRevision;
    if (revision !== proposal.sourceRevision) return;
    const pending = this.pendingSourceChanges;
    try {
      const manifest = await readManifest(proposal.kbPath);
      if (!manifest || !sameWikiPath(manifest.sourceRoot, proposal.sourceRoot)) {
        throw new Error('O manifesto atualizado não está disponível.');
      }
      const settings = await getPublicSettings(this.context.secrets);
      const scan = await scanFolder(proposal.sourceRoot, {
        maxFiles: settings.maxFiles,
        maxFileBytes: settings.maxFileBytes,
        maxTotalChars: settings.maxTotalChars,
        excludeGlobs: settings.excludeGlobs,
        wikiFolderName: path.basename(proposal.kbPath),
        excludeAbsPath: proposal.kbPath,
      });
      const changed = new Set(changedManifestSources(scan, manifest.files, Array.isArray(manifest.skipped) ? manifest.skipped : []));
      const scanned = new Set(scan.files.map((file) => normalizeSourcePath(file.path)));
      const skipped = scan.skipped.map((file) => normalizeSourcePath(file.path));
      const cleared: string[] = [];
      for (const entry of pending) {
        const key = normalizeSourcePath(entry);
        if (changed.has(key)) continue;
        if (scanned.has(key)) {
          cleared.push(entry);
          continue;
        }
        if (skipped.some((filePath) => key === filePath || key.startsWith(`${filePath}/`))) continue;
        const absolute = resolveInside(proposal.sourceRoot, entry, path);
        if (!absolute || !isSafeRelPath(entry)) continue;
        try {
          await fs.lstat(absolute);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
          cleared.push(entry);
        }
      }
      if (this.sourceChangeRevision !== revision || this.pendingSourceChanges !== pending ||
          !this.kbPath || !sameWikiPath(this.kbPath, proposal.kbPath)) return;
      for (const entry of cleared) pending.delete(entry);
      for (const entry of changed) pending.add(entry);
    } catch (error) {
      this.notice('warn', `A proposta foi aplicada, mas não foi possível conferir as mudanças pendentes: ${safeErrorMessage(error)}`);
    }
  }

  private async recoverSourceReviewState(kbPath: string): Promise<void> {
    const manifest = await readManifest(kbPath);
    const sourceRoot = manifest?.sourceRoot;
    if (!manifest || typeof sourceRoot !== 'string' || !path.isAbsolute(sourceRoot)) return;
    try {
      const recovered = await loadProposalRecords(kbPath, sourceRoot);
      if (this.kbPath !== kbPath) return;
      for (const stage of recovered.invalidStages) {
        this.recoveryWarning(`Não foi possível recuperar a proposta em ${stage}. Os arquivos foram preservados para revisão manual.`);
      }
      for (const stage of recovered.completedStages) {
        this.recoveryWarning(`A cópia de uma proposta já aplicada foi preservada em ${stage}.`);
      }
      for (const { stage, record } of recovered.proposals) {
        const existing = this.pendingWikiProposals.get(record.id);
        if (existing) {
          if (!sameWikiPath(existing.stagedKbPath, stage)) {
            this.recoveryWarning(`Há propostas com o mesmo identificador. Os arquivos foram preservados em ${stage}.`);
          } else {
            existing.sourceRevision = this.sourceChangeRevision;
          }
          continue;
        }
        const diff = createWikiUpdateDiff(
          await this.readWikiSnapshot(kbPath), await this.readWikiSnapshot(stage), record.changedPaths
        );
        if (this.kbPath !== kbPath) return;
        this.pendingWikiProposals.set(record.id, {
          id: record.id,
          queueItemId: record.queueItemId,
          kbPath,
          sourceRoot,
          changedPaths: record.changedPaths,
          stagedKbPath: stage,
          beforeSnapshotHash: record.beforeSnapshotHash,
          sourceRevision: this.sourceChangeRevision,
          reviewedSources: record.reviewedSources,
          diff: { ...diff, proposalId: record.id, requiresDecision: true },
        });
        for (const changed of record.changedPaths) this.pendingSourceChanges.add(normalizeSourcePath(changed));
      }
    } catch (error) {
      this.recoveryWarning(`Não foi possível verificar as propostas de ${kbPath}: ${safeErrorMessage(error)}`);
    }

    try {
      const settings = await getPublicSettings(this.context.secrets);
      if (!(await fs.stat(sourceRoot)).isDirectory()) throw new Error('A origem não é uma pasta.');
      const scan = await scanFolder(sourceRoot, {
        maxFiles: settings.maxFiles,
        maxFileBytes: settings.maxFileBytes,
        maxTotalChars: settings.maxTotalChars,
        excludeGlobs: settings.excludeGlobs,
        wikiFolderName: path.basename(kbPath),
        excludeAbsPath: kbPath,
      });
      if (this.kbPath !== kbPath) return;
      for (const changed of changedManifestSources(scan, manifest.files, Array.isArray(manifest.skipped) ? manifest.skipped : [])) {
        this.pendingSourceChanges.add(changed);
      }
      this.postSourceChangesState(sourceRoot);
    } catch (error) {
      this.recoveryWarning(`Não foi possível verificar alterações na pasta de origem ${sourceRoot}: ${safeErrorMessage(error)}`);
    }
  }

  private async setupSourceWatcher(): Promise<void> {
    this.disposeSourceWatcher();
    const generation = this.sourceWatcherGeneration;
    if (this.sourceChangeTimer) clearTimeout(this.sourceChangeTimer);
    this.sourceChangeTimer = undefined;
    const kbPath = this.kbPath;
    if (!kbPath) return;
    const manifest = await readManifest(kbPath);
    const sourceRoot = manifest?.sourceRoot;
    if (generation !== this.sourceWatcherGeneration || this.kbPath !== kbPath) return;
    if (!sourceRoot || !path.isAbsolute(sourceRoot)) return;
    try { if (!(await fs.stat(sourceRoot)).isDirectory()) return; } catch { return; }
    if (generation !== this.sourceWatcherGeneration || this.kbPath !== kbPath) return;
    const schedule = (uri: vscode.Uri): void => {
      const relative = path.relative(sourceRoot, uri.fsPath).replace(/\\/g, '/');
      const kbRelative = path.relative(sourceRoot, kbPath).replace(/\\/g, '/');
      if (!relative || relative.startsWith('../') || relative === '.' || (kbRelative && !kbRelative.startsWith('../') && (relative === kbRelative || relative.startsWith(`${kbRelative}/`)))) return;
      if (relative.split('/').some((part) => ['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.cache'].includes(part.toLowerCase()))) return;
      const normalized = normalizeSourcePath(relative);
      const before = this.pendingSourceChanges.size;
      this.pendingSourceChanges.add(normalized);
      this.sourceChangeRevision += 1;
      if (this.pendingSourceChanges.size !== before) {
        this.postSourceChangesState(sourceRoot);
      }
      if (!this.panel) return;
      if (this.sourceChangeTimer) clearTimeout(this.sourceChangeTimer);
      this.sourceChangeTimer = setTimeout(() => {
        this.sourceChangeTimer = undefined;
        void this.promptSourceUpdate(sourceRoot, kbPath);
      }, 900);
    };
    try {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(sourceRoot), '**/*'));
      this.sourceWatcherDisposables.push(watcher);
      this.sourceWatcherDisposables.push(watcher.onDidChange(schedule));
      this.sourceWatcherDisposables.push(watcher.onDidCreate(schedule));
      this.sourceWatcherDisposables.push(watcher.onDidDelete(schedule));
    } catch {
      // Watchers may be unavailable in tests or remote filesystems.
    }
  }

  private async promptSourceUpdate(sourceRoot: string, kbPath: string): Promise<void> {
    if (this.sourcePromptInFlight) return;
    this.sourcePromptInFlight = true;
    try {
      const reviewKey = kbPath.toLowerCase();
      if (this.reviewQueuedByKb.has(reviewKey) || this.hasPendingProposalForKb(kbPath)) {
        this.postSourceChangesState(sourceRoot);
        return;
      }
      if (this.runState.status === 'running') {
        if (this.sourceChangeTimer) clearTimeout(this.sourceChangeTimer);
        this.sourceChangeTimer = setTimeout(() => {
          this.sourceChangeTimer = undefined;
          void this.promptSourceUpdate(sourceRoot, kbPath);
        }, 1500);
        return;
      }
      const changedPaths = [...this.pendingSourceChanges].sort();
      if (!changedPaths.length) return;
      const fileList = changedPaths.slice(0, 5).join(', ');
      const more = changedPaths.length > 5 ? ` e mais ${changedPaths.length - 5}` : '';
      const choice = await vscode.window.showInformationMessage(
        `⚡ Fontes alteradas (${fileList}${more}). Quer revisar e preparar uma proposta antes de aplicar? Nenhuma IA será chamada sem sua confirmação.`,
        'Revisar alterações',
        'Depois'
      );
      if (this.kbPath !== kbPath) return;
      if (choice !== 'Revisar alterações') {
        this.postSourceChangesState(sourceRoot);
        return;
      }
      const queued = await this.enqueueGenerationJobs([{ sourceRoot, kbPath, changedPaths }]);
      if (queued <= 0) {
        this.postSourceChangesState(sourceRoot);
      }
    } finally {
      this.sourcePromptInFlight = false;
    }
  }

  private hasPendingProposalForKb(kbPath: string): boolean {
    const key = path.resolve(kbPath).toLowerCase();
    for (const proposal of this.pendingWikiProposals.values()) {
      if (path.resolve(proposal.kbPath).toLowerCase() === key) {
        return true;
      }
    }
    return false;
  }

  private async postPendingWikiProposal(kbPath: string): Promise<boolean> {
    const key = path.resolve(kbPath).toLowerCase();
    const proposal = [...this.pendingWikiProposals.values()].find(
      (item) => path.resolve(item.kbPath).toLowerCase() === key
    );
    if (!proposal) return false;
    const diff = createWikiUpdateDiff(
      await this.readWikiSnapshot(kbPath), await this.readWikiSnapshot(proposal.stagedKbPath), proposal.changedPaths
    );
    if (this.kbPath !== kbPath || !this.pendingWikiProposals.has(proposal.id)) return false;
    proposal.diff = { ...diff, proposalId: proposal.id, requiresDecision: true };
    this.post({ type: 'wikiUpdateDiff', diff: proposal.diff });
    return true;
  }

  private async reviewSourceChanges(): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath) return;
    if (await this.postPendingWikiProposal(kbPath)) return;
    const manifest = await readManifest(kbPath);
    const sourceRoot = manifest?.sourceRoot;
    if (!sourceRoot) {
      this.notice('warn', 'Não foi possível localizar a pasta de origem da wiki atual.');
      return;
    }
    await this.promptSourceUpdate(sourceRoot, kbPath);
  }

  private postSourceChangesState(sourceRoot?: string): void {
    this.post({
      type: 'sourceChangesPending',
      state: {
        changedPaths: [...this.pendingSourceChanges].sort(),
        sourceRoot,
        reviewQueued: this.kbPath ? this.reviewQueuedByKb.has(this.kbPath.toLowerCase()) : false,
        reviewPending: this.kbPath ? this.hasPendingProposalForKb(this.kbPath) : false,
      },
    });
  }

  private async readWikiSnapshot(kbPath: string): Promise<Map<string, string>> {
    const root = path.join(kbPath, 'wiki');
    const snapshot = new Map<string, string>();
    const visit = async (directory: string): Promise<void> => {
      let entries: import('node:fs').Dirent[];
      try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) await visit(absolute);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          try { snapshot.set(path.relative(kbPath, absolute).replace(/\\/g, '/'), await fs.readFile(absolute, 'utf8')); } catch { /* file changed during snapshot */ }
        }
      }
    };
    await visit(root);
    return snapshot;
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
    void this.postVersions();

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
    for (const notice of this.pendingNotices.splice(0)) {
      this.post(notice);
    }
    this.postSourceChangesState();
    this.postQueue();
    if (kbPath) await this.postPendingWikiProposal(kbPath);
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
    if (this.hasPendingProposalForKb(kbPath)) {
      this.notice('warn', 'Existe uma proposta pendente. Aplique, edite ou rejeite antes de iniciar outra execução.');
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
        case 'closeWiki':
          if (!this.kbPath) break;
          if (this.isRunning()) {
            this.notice('warn', 'Aguarde a análise terminar (ou cancele) antes de fechar a wiki.');
            break;
          }
          await this.setKbPath(null);
          this.show('wikis');
          this.notice('success', 'Wiki fechada. Escolha outra wiki ou analise uma nova pasta.');
          break;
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
            this.reviewedInventories.delete(queued.id);
            this.reviewedScanRevisions.delete(queued.id);
            if (queued.changedPaths?.length) {
              this.reviewQueuedByKb.delete(queued.kbPath.toLowerCase());
            }
            queued.status = 'cancelled';
            queued.stageLabel = 'Cancelada';
            queued.message = 'Geração removida da fila.';
            queued.finishedAt = isoDateTime();
            this.postQueue();
            this.postSourceChangesState();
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
        case 'reviewSourceChanges':
          await this.reviewSourceChanges();
          break;
        case 'applyWikiUpdate':
          if (typeof message.proposalId === 'string' && this.pendingAnswerIntegrations.has(message.proposalId)) {
            await this.applyAnswerIntegrationProposal(message.proposalId);
          } else if (typeof message.proposalId === 'string') {
            await this.applyWikiUpdateProposal(message.proposalId);
          }
          break;
        case 'editWikiUpdate':
          if (typeof message.proposalId === 'string') {
            await this.editWikiUpdateProposal(message.proposalId);
          }
          break;
        case 'rejectWikiUpdate':
          if (typeof message.proposalId === 'string' && this.pendingAnswerIntegrations.delete(message.proposalId)) {
            this.post({ type: 'wikiUpdateDiff', diff: { changedSources: [], files: [], truncated: false, kind: 'answer' } });
            this.notice('info', 'Integração descartada. Nada foi gravado na wiki.');
          } else if (typeof message.proposalId === 'string') {
            await this.rejectWikiUpdateProposal(message.proposalId);
          }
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
        case 'askWithCode':
          void this.handleAsk(message.question, 'code');
          break;
        case 'saveAnswer':
          await this.handleSaveAnswer(message.question, message.answer, message.sources);
          break;
        case 'integrateAnswer':
          await this.handleIntegrateAnswer(message.question, message.answer);
          break;
        case 'listVersions':
          await this.postVersions();
          break;
        case 'createVersion':
          await this.handleCreateVersion(typeof message.note === 'string' ? message.note : '');
          break;
        case 'compareVersions':
          await this.handleCompareVersions(message.from, message.to, message.showDiff === true);
          break;
        case 'restoreVersion':
          await this.handleRestoreVersion(message.version);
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
    } finally {
      // Libera o indicador de carregamento que o webview liga ao enviar a ação.
      if (type) this.post({ type: 'activity', id: type, done: true });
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
    this.post({ type: 'activity', id: 'lint', label: 'Verificando a saúde da wiki…' });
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
    } finally {
      this.post({ type: 'activity', id: 'lint', done: true });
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

  private async handleAsk(rawQuestion: unknown, mode: AskMode = 'wiki'): Promise<void> {
    const question = typeof rawQuestion === 'string' ? rawQuestion.replace(/\s+/g, ' ').trim() : '';
    if (mode === 'code') {
      // Confirma o clique na hora: o webview mostra "aguardando autorização" em vez de parecer parado.
      this.post({ type: 'codeSearchStatus', status: 'received' });
    }
    if (mode === 'code' && question && this.kbPath && !this.codeSearchConsent.has(path.resolve(this.kbPath))) {
      let choice: string | undefined;
      try {
        const settingsForLabel = await getPublicSettings(this.context.secrets);
        choice = await vscode.window.showWarningMessage(
          'Buscar nos arquivos do projeto?',
          {
            modal: true,
            detail:
              `Trechos dos arquivos atuais da pasta de origem (até ${CODE_SEARCH_DEFAULTS.maxSnippets} trechos) serão enviados ao provedor "${settingsForLabel.provider}" junto com a pergunta. ` +
              'Arquivos de segredos e exclusões configuradas continuam ignorados. Nada é executado e a wiki só muda se você aprovar a integração da resposta.',
          },
          'Buscar nesta sessão',
        );
      } catch (error) {
        this.post({ type: 'codeSearchStatus', status: 'error', error: safeErrorMessage(error) });
        return;
      }
      if (choice !== 'Buscar nesta sessão') {
        this.post({ type: 'codeSearchStatus', status: 'cancelled' });
        return;
      }
      this.codeSearchConsent.add(path.resolve(this.kbPath));
    }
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
    setPayload({ phase: 'loading', question, mode });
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
      const common = {
        kbPath,
        question,
        provider,
        language: settings.outputLanguage,
        temperature: settings.temperature,
        maxOutputTokens: settings.maxOutputTokens,
        signal: controller.signal,
      };
      const answer =
        mode === 'code'
          ? await askWithCode({
              ...common,
              scanOptions: {
                maxFiles: settings.maxFiles,
                maxFileBytes: settings.maxFileBytes,
                maxTotalChars: settings.maxTotalChars,
                excludeGlobs: settings.excludeGlobs,
              },
            })
          : await askWiki(common);
      if (stale()) {
        return;
      }
      const payload: AskResponsePayload = {
        phase: 'done',
        question: answer.question,
        answer: answer.answer,
        sources: answer.sources,
        mode: answer.mode,
        coverage: answer.coverage,
        evidence: answer.evidence,
      };
      setPayload(payload);
    } catch (error) {
      if (stale() || controller.signal.aborted) {
        return;
      }
      const message = safeErrorMessage(error);
      setPayload({ phase: 'error', question, error: message, mode });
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
      const current = this.askState && this.askState.question === question ? this.askState : null;
      const evidencePaths = (current?.evidence ?? []).map((item) => item.path);
      const saved = await saveQueryAnswer({ kbPath, question, answer, sources: [...sources, ...evidencePaths], now: new Date() });
      // Atualiza painel/árvore com a nova página, índice, log e grafo.
      await this.refreshWikiState({ persistGraph: false, resendPage: false, sendRun: false, resetRunFromDisk: false });

      // Fontes da resposta atual (se a pergunta salva for a mesma da consulta exibida).
      const payloadSources: AskSourceRef[] = current && Array.isArray(current.sources) ? current.sources : [];
      const payload: AskResponsePayload = {
        phase: 'done',
        question,
        answer: current?.answer ? current.answer : answer,
        sources: payloadSources,
        savedPath: saved.path,
        mode: current?.mode,
        coverage: current?.coverage,
        evidence: current?.evidence,
      };
      this.askState = payload;
      this.post({ type: 'ask', payload });
      this.notice('success', `Resposta salva em ${saved.path}.`);
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    }
  }

  private async handleIntegrateAnswer(rawQuestion: unknown, rawAnswer: unknown): Promise<void> {
    const kbPath = this.kbPath;
    const question = typeof rawQuestion === 'string' ? rawQuestion.replace(/\s+/g, ' ').trim() : '';
    const answer = typeof rawAnswer === 'string' ? rawAnswer : '';
    if (!kbPath || !(await isWikiFolder(kbPath))) {
      this.notice('warn', 'Abra uma wiki gerada antes de integrar respostas.');
      return;
    }
    if (!answer.trim()) {
      this.notice('warn', 'Não há resposta para integrar.');
      return;
    }
    if (this.runState.status === 'running' || this.integrating) {
      this.notice('warn', 'Aguarde a operação em andamento terminar.');
      return;
    }
    const current = this.askState && this.askState.question === question ? this.askState : null;
    this.integrating = true;
    this.notice('info', 'Procurando o lugar certo na wiki para esta resposta…');
    try {
      const settings = await getPublicSettings(this.context.secrets);
      const provider = await buildProvider(settings, this.context.secrets, undefined, providerDeps());
      const prepared = await prepareAnswerIntegration({
        kbPath,
        question,
        answer,
        sources: current?.sources ?? [],
        evidence: current?.evidence ?? [],
        provider,
        language: settings.outputLanguage,
        temperature: 0.1,
        maxOutputTokens: settings.maxOutputTokens,
      });
      if (this.kbPath !== kbPath) return;
      for (const id of [...this.pendingAnswerIntegrations.keys()]) {
        if (this.pendingAnswerIntegrations.get(id)?.kbPath === kbPath) this.pendingAnswerIntegrations.delete(id);
      }
      const id = randomBytes(8).toString('hex');
      this.pendingAnswerIntegrations.set(id, { id, kbPath, question, prepared });
      const diff = createWikiUpdateDiff(prepared.before, prepared.after, prepared.evidencePaths, { maxFiles: 20, maxLinesPerSide: 120 });
      this.post({
        type: 'wikiUpdateDiff',
        diff: { ...diff, proposalId: id, requiresDecision: true, kind: 'answer', note: prepared.note },
      });
      this.notice('info', 'Prévia pronta. Revise onde a resposta entraria antes de aplicar.');
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    } finally {
      this.integrating = false;
    }
  }

  private async applyAnswerIntegrationProposal(id: string): Promise<void> {
    const pending = this.pendingAnswerIntegrations.get(id);
    if (!pending) {
      this.notice('warn', 'Esta prévia não está mais disponível. Gere a integração novamente.');
      return;
    }
    if (!this.kbPath || !sameWikiPath(this.kbPath, pending.kbPath)) {
      this.notice('warn', 'A wiki aberta mudou. Volte para a wiki original para aplicar.');
      return;
    }
    if (this.runState.status === 'running') {
      this.notice('warn', 'Aguarde a geração da wiki terminar antes de aplicar.');
      return;
    }
    this.pendingAnswerIntegrations.delete(id);
    try {
      const backup = await createVersion(pending.kbPath, { note: `Antes de integrar: ${pending.question}` });
      const touched = await applyAnswerIntegration(pending.kbPath, pending.prepared, pending.question);
      await this.refreshWikiState({ persistGraph: false, resendPage: true, sendRun: false, resetRunFromDisk: false });
      this.post({ type: 'wikiUpdateDiff', diff: { changedSources: [], files: [], truncated: false, kind: 'answer' } });
      if (this.askState && this.askState.question === pending.question && this.askState.phase === 'done') {
        this.askState = { ...this.askState, savedPath: touched[0], integratedPaths: touched };
        this.post({ type: 'ask', payload: this.askState });
      }
      this.notice(
        'success',
        `Resposta integrada em ${touched.length} página(s). Estado anterior guardado na versão ${backup.info.version}.`,
      );
    } catch (error) {
      this.notice('error', safeErrorMessage(error));
    }
  }

  private async postVersions(): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath || !(await isWikiFolder(kbPath))) {
      this.post({ type: 'versions', state: { versions: [], latest: null, dirty: false } });
      return;
    }
    try {
      const state = await getVersionsState(kbPath);
      if (this.kbPath === kbPath) this.post({ type: 'versions', state });
    } catch (error) {
      this.notice('error', `Não foi possível ler as versões: ${safeErrorMessage(error)}`);
    }
  }

  private async handleCreateVersion(note: string): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath || !(await isWikiFolder(kbPath))) {
      this.notice('warn', 'Abra uma wiki gerada para salvar uma versão.');
      return;
    }
    if (this.runState.status === 'running') {
      this.notice('warn', 'Aguarde a geração da wiki terminar antes de salvar uma versão.');
      return;
    }
    const result = await createVersion(kbPath, { note });
    await this.postVersions();
    this.notice(
      result.created ? 'success' : 'info',
      result.created ? `Versão ${result.info.version} salva.` : `Nada mudou desde a versão ${result.info.version}.`,
    );
  }

  private async handleCompareVersions(from: unknown, to: unknown, showDiff: boolean): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath || typeof from !== 'string' || !from) {
      this.post({ type: 'versionCompare', result: null });
      return;
    }
    const target = typeof to === 'string' && to ? to : 'current';
    const result = await compareVersions(kbPath, from, target);
    if (this.kbPath === kbPath) this.post({ type: 'versionCompare', result, showDiff });
  }

  private async handleRestoreVersion(version: unknown): Promise<void> {
    const kbPath = this.kbPath;
    if (!kbPath || typeof version !== 'string' || !version) return;
    if (this.runState.status === 'running') {
      this.notice('warn', 'Aguarde a geração da wiki terminar antes de restaurar.');
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `Restaurar a versão ${version}?`,
      {
        modal: true,
        detail: 'As páginas atuais serão substituídas pelas da versão escolhida. Antes disso, o estado atual é salvo como uma nova versão, então dá para desfazer.',
      },
      'Restaurar',
    );
    if (choice !== 'Restaurar') return;
    const { backup } = await restoreVersion(kbPath, version);
    await this.refreshWikiState({ persistGraph: true, resendPage: true, sendRun: false, resetRunFromDisk: false });
    this.post({ type: 'versionCompare', result: null });
    this.notice('success', `Versão ${version} restaurada. O estado anterior ficou na versão ${backup.version}.`);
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
  private async runGeneration(
    force = false,
    sourceRootOverride?: string,
    reviewedScan?: ScanResult,
    options: { kbPathOverride?: string; skipStateRefresh?: boolean; suppressSuccessNotice?: boolean; incremental?: boolean } = {}
  ): Promise<RunResult | null> {
    if (this.isRunning()) {
      this.notice('warn', 'Já existe uma geração em andamento.');
      return null;
    }
    const kbPath = options.kbPathOverride ? path.resolve(options.kbPathOverride) : this.kbPath;
    if (!kbPath) {
      this.notice('warn', 'Nenhuma wiki aberta. Use "Gerar Wiki da Pasta" para escolher uma pasta.');
      return null;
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
        incremental: options.incremental,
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
      if (!options.skipStateRefresh) {
        try {
          await this.refreshWikiState({ resetRunFromDisk: false, sendRun: false, resendPage: true, persistGraph: false });
          await this.updateHasWiki();
          await this.registerInLibrary(kbPath);
        } catch {
          // falha ao reler não invalida a ingestão concluída
        }
      }
      // 2) Envia o run final com resultado.
      this.postRun();
      if (finalResult.ok) {
        if (!controller.signal.aborted && !options.suppressSuccessNotice) {
          const text = finalResult.reused
            ? `OpenLLM Wiki: nada mudou, ${finalResult.pagesTotal} página(s) reaproveitada(s) do cache.`
            : `OpenLLM Wiki pronto: ${finalResult.pagesTotal} página(s) e ${finalResult.links} conexão(ões) em ${(finalResult.durationMs / 1000).toFixed(1)}s.`;
          this.notice('success', text);
        }
      } else if (finalResult.cancelled) {
        this.notice('info', 'Execução cancelada. As páginas existentes foram preservadas.');
      }
      if (!options.skipStateRefresh) {
        try {
          await this.setupSourceWatcher();
        } catch {
          // best effort
        }
        this.postSourceChangesState();
      }
      return finalResult;
    }

    // Falha antes/durante a ingestão.
    if (this.lastNotifiedError !== failedMessage) {
      this.lastNotifiedError = failedMessage;
      this.postRun();
      const message = failedMessage ?? 'Falha ao gerar a wiki.';
      if (failedLlm) {
        this.notice('error', message, { id: 'openSettings', label: 'Configurar Modelo de IA' });
      } else {
        this.notice('error', message);
      }
    }
    return null;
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
