/**
 * Aplicativo da interface do OpenLLM Wiki (webview).
 *
 * Shell persistente com barra superior, abas (Wiki, Grafo, Resultado, Ajustes),
 * onboarding quando não há wiki, leitor Markdown com backlinks e busca, gaveta de
 * consulta, modal de lint, overlay de resultado final e tela de configurações do modelo.
 * Toda a comunicação com a extensão passa por mensagens tipadas (src/types.ts).
 */
import type {
  AskResponsePayload,
  AskCoverage,
  AskEvidenceRef,
  AskMode,
  AskSourceRef,
  DomainKind,
  ExtToWebview,
  InitPayload,
  KbInfo,
  LintReport,
  NoticeAction,
  WebviewToExt,
  SemanticReviewUiState,
  OutputLanguage,
  PageType,
  PanelTab,
  ProviderId,
  ProviderModel,
  PublicSettings,
  GenerationQueueItem,
  RunResult,
  RunState,
  SaveSettingsRequest,
  SourceChangesPending,
  WikiPageContent,
  WikiLibraryItem,
  WikiPageMeta,
  VersionCompareResult,
  WikiUpdateDiff,
  WikiVersionsState
} from '../types';
import { getVsCodeApi, onExtensionMessage, postToExtension } from './api';
import {
  cloneGraphSettings,
  defaultGraphSettings,
  GRAPH_TYPE_ORDER,
  GraphSettings,
  GraphView,
  normalizeGraphSettings,
  typeColor,
  TYPE_GROUP_LABELS,
  TYPE_LABELS,
  typeLabel
} from './graph';
import { openllmMark, icon, type IconName } from './icons';
import { renderMarkdown, slugifyHeading } from './markdown';
import { resolveInitialTab } from './navigation';

/* -------------------------------------------------------------------------- */
/*                       Tipos internos da interface                          */
/* -------------------------------------------------------------------------- */

interface SettingsDraft {
  provider: ProviderId;
  vscodeModel: string;
  openai: { baseUrl: string; model: string };
  anthropic: { baseUrl: string; model: string };
  gemini: { baseUrl: string; model: string };
  outputLanguage: OutputLanguage;
  temperature: number;
  wikiFolderName: string;
  outputRoot: string;
  apiKeys: Partial<Record<ProviderId, string>>;
  clearKeys: ProviderId[];
}

interface AskUiState {
  open: boolean;
  question: string;
  answeredQuestion: string;
  loading: boolean;
  saving: boolean;
  answer: string | null;
  sources: AskSourceRef[];
  savedPath: string | null;
  error: string | null;
  mode: AskMode;
  coverage: AskCoverage;
  evidence: AskEvidenceRef[];
  integrating: boolean;
  integratedPaths: string[];
  /** Clique em "Buscar nos arquivos": enviado → extensão confirmou e aguarda autorização. */
  codeSearch: 'idle' | 'requested' | 'awaiting-consent';
  codeSearchError: string | null;
}

interface ModelsUiState {
  provider: ProviderId | null;
  loading: boolean;
  list: ProviderModel[];
  error: string | null;
}

interface TestUiState {
  state: 'idle' | 'testing' | 'ok' | 'error';
  message: string;
}

interface PersistedUiState {
  tab?: PanelTab;
  pagePath?: string | null;
  graphSettings?: unknown;
  collapsedGroups?: Record<string, boolean>;
}

interface UiState {
  kb: KbInfo | null;
  library: WikiLibraryItem[];
  queue: GenerationQueueItem[];
  pages: WikiPageMeta[];
  graph: { nodes: import('../types').GraphNode[]; edges: import('../types').GraphEdge[]; generatedAt: string };
  run: RunState;
  result: RunResult | null;
  settings: PublicSettings;
  extensionVersion: string;
  currentTab: PanelTab;
  currentPagePath: string | null;
  currentPage: WikiPageContent | null;
  wikiQuery: string;
  collapsedGroups: Record<string, boolean>;
  ask: AskUiState;
  lint: LintReport | null;
  semanticReview: SemanticReviewUiState | null;
  updateDiff: WikiUpdateDiff | null;
  updateDiffDismissed: boolean;
  versions: WikiVersionsState;
  compare: { from: string; to: string; result: VersionCompareResult | null; loading: boolean };
  sourceChanges: SourceChangesPending;
  overlayResult: RunResult | null;
  models: ModelsUiState;
  testStatus: TestUiState;
  draft: SettingsDraft;
  settingsDirty: boolean;
  savingSettings: boolean;
  awaitingSettingsToast: boolean;
  graphSettings: GraphSettings;
}

const PROVIDERS: { id: ProviderId; name: string; desc: string }[] = [
  { id: 'vscode-lm', name: 'VS Code', desc: 'Usa um modelo já conectado ao VS Code (Language Model API).' },
  { id: 'openai', name: 'OpenAI-compatível', desc: 'OpenAI, OpenRouter, Groq, DeepSeek, Ollama local e mais.' },
  { id: 'anthropic', name: 'Anthropic', desc: 'Modelos Claude pela API da Anthropic.' },
  { id: 'gemini', name: 'Google Gemini', desc: 'Modelos Gemini pela API do Google AI.' }
];

const PROVIDER_SHORT: Record<ProviderId, string> = {
  'vscode-lm': 'VS Code',
  openai: 'OpenAI-compatível',
  anthropic: 'Anthropic',
  gemini: 'Gemini'
};

const DEFAULT_BASE_URLS: Record<'openai' | 'anthropic' | 'gemini', string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com/v1beta'
};

const SIDEBAR_GROUPS: PageType[] = ['overview', 'source', 'entity', 'concept', 'synthesis', 'query', 'other', 'index', 'log'];

const RESULT_STAGES: { key: RunState['stage']; title: string; desc: string }[] = [
  { key: 'scan', title: 'Varredura', desc: 'Lendo a pasta e aplicando limites e exclusões.' },
  { key: 'extract', title: 'Fontes brutas', desc: 'Congelando os textos em raw/ e montando o manifesto.' },
  { key: 'analyze', title: 'Análise por lotes', desc: 'A IA extrai entidades, conceitos, relações e contradições.' },
  { key: 'synthesize', title: 'Síntese geral', desc: 'Cruzando tudo em uma visão geral, temas e descobertas.' },
  { key: 'write', title: 'Páginas da wiki', desc: 'Montando Markdown, índice, log e esquema.' },
  { key: 'graph', title: 'Grafo e conexões', desc: 'Calculando links, backlinks, hubs e órfãos.' }
];

/* -------------------------------------------------------------------------- */
/*                              Funções auxiliares                            */
/* -------------------------------------------------------------------------- */

function emptyRun(): RunState {
  return {
    id: '',
    status: 'idle',
    stage: 'idle',
    stageLabel: 'Ocioso',
    percent: 0,
    message: '',
    startedAt: null,
    finishedAt: null,
    batches: { total: 0, current: 0, cached: 0, analyzed: 0 },
    logs: [],
    result: null,
    error: null
  };
}

function emptyAskUi(): AskUiState {
  return {
    open: false,
    question: '',
    answeredQuestion: '',
    loading: false,
    saving: false,
    answer: null,
    sources: [],
    savedPath: null,
    error: null,
    mode: 'wiki',
    coverage: 'unknown',
    evidence: [],
    integrating: false,
    integratedPaths: [],
    codeSearch: 'idle',
    codeSearchError: null
  };
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalize(text: string): string {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function formatDuration(ms: number): string {
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (value < 1000) {
    return `${Math.round(value)} ms`;
  }
  const seconds = value / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours} h ${minutes % 60} min`;
  }
  return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
}

function formatDateShort(value: string | undefined | null): string {
  if (!value) {
    return '';
  }
  // Datas puras (AAAA-MM-DD) são interpretadas ao meio-dia local para não recuar um dia por fuso.
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return value.slice(0, 10);
  }
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Remove um H1 inicial quando ele apenas repete o título já exibido no cabeçalho da página. */
function stripLeadingTitle(body: string, title: string): string {
  const lines = String(body || '').split('\n');
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') {
    i += 1;
  }
  const first = lines[i] || '';
  const match = /^#\s+(.+?)\s*#*\s*$/.exec(first);
  if (match) {
    const heading = normalize(match[1].trim());
    const target = normalize(title.trim());
    if (heading === target || (target.length > 8 && (heading.startsWith(target) || target.startsWith(heading)))) {
      return lines.slice(i + 1).join('\n').replace(/^\s+/, '');
    }
  }
  return body;
}

function formatNumber(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString('pt-BR') : '0';
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 KB';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

function formatTime(iso: string): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.length > 8 ? iso.slice(0, 8) : iso;
  }
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function domainLabel(domain: DomainKind | string): string {
  if (domain === 'software') {
    return 'Sistema / código';
  }
  if (domain === 'documents') {
    return 'Documentos / pesquisa';
  }
  return 'Conhecimento geral';
}

function draftFromSettings(settings: PublicSettings): SettingsDraft {
  return {
    provider: settings.provider,
    vscodeModel: settings.vscodeModel,
    openai: { ...settings.openai },
    anthropic: { ...settings.anthropic },
    gemini: { ...settings.gemini },
    outputLanguage: settings.outputLanguage,
    temperature: settings.temperature,
    wikiFolderName: settings.wikiFolderName,
    outputRoot: settings.outputRoot,
    apiKeys: {},
    clearKeys: []
  };
}

function isDraftDirty(draft: SettingsDraft, settings: PublicSettings): boolean {
  if (
    draft.provider !== settings.provider ||
    draft.vscodeModel !== settings.vscodeModel ||
    draft.openai.baseUrl !== settings.openai.baseUrl ||
    draft.openai.model !== settings.openai.model ||
    draft.anthropic.baseUrl !== settings.anthropic.baseUrl ||
    draft.anthropic.model !== settings.anthropic.model ||
    draft.gemini.baseUrl !== settings.gemini.baseUrl ||
    draft.gemini.model !== settings.gemini.model ||
    draft.outputLanguage !== settings.outputLanguage ||
    draft.wikiFolderName !== settings.wikiFolderName ||
    draft.outputRoot !== settings.outputRoot ||
    Math.abs(draft.temperature - settings.temperature) > 0.0001
  ) {
    return true;
  }
  for (const key of Object.keys(draft.apiKeys) as ProviderId[]) {
    if ((draft.apiKeys[key] || '').trim().length > 0) {
      return true;
    }
  }
  return draft.clearKeys.length > 0;
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test((url || '').trim());
}

function askFromPayload(payload: AskResponsePayload, open: boolean): AskUiState {
  const base = emptyAskUi();
  return {
    ...base,
    open,
    question: payload.question || '',
    answeredQuestion: payload.question || '',
    loading: payload.phase === 'loading',
    answer: payload.answer ?? null,
    sources: payload.sources ?? [],
    savedPath: payload.savedPath ?? null,
    error: payload.phase === 'error' ? payload.error || 'Não foi possível responder agora.' : null,
    mode: payload.mode ?? 'wiki',
    coverage: payload.coverage ?? 'unknown',
    evidence: payload.evidence ?? []
  };
}

function isFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  if (el.hidden) {
    return false;
  }
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  const selector = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(isFocusable);
}

const MODAL_BACKDROP_ACTIONS = new Set(['ask-backdrop', 'lint-backdrop', 'result-backdrop']);

/**
 * Ações em que o usuário espera a extensão: o webview liga o indicador de
 * carregamento no clique e a extensão o desliga (`activity` com `done`).
 * `yieldsToRun`: a barra de progresso da execução assume quando ela começa.
 */
const TRACKED_ACTIONS: Record<string, { label: string; yieldsToRun?: boolean }> = {
  reviewSourceChanges: { label: 'Preparando a revisão das mudanças…', yieldsToRun: true },
  applyWikiUpdate: { label: 'Aplicando as mudanças na wiki…' },
  editWikiUpdate: { label: 'Abrindo a proposta para edição…' },
  rejectWikiUpdate: { label: 'Descartando a proposta…' },
  createVersion: { label: 'Salvando a versão da wiki…' },
  restoreVersion: { label: 'Restaurando a versão (confirme no VS Code)…' },
  refreshWikiLibrary: { label: 'Atualizando a biblioteca de wikis…' },
  closeWiki: { label: 'Fechando a wiki…' },
  removeWikiLibraryItem: { label: 'Removendo da biblioteca…' },
  openWikiLibraryItem: { label: 'Abrindo a wiki…' },
  semanticReview: { label: 'Iniciando a revisão semântica…' },
  startRun: { label: 'Preparando a análise…', yieldsToRun: true },
  generateWiki: { label: 'Escolha a pasta para gerar a wiki…', yieldsToRun: true },
  chooseOutputRoot: { label: 'Escolha a pasta central no VS Code…' },
  cancelRun: { label: 'Cancelando a execução…' },
};
const ACTIVITY_TIMEOUT_MS = 180_000;

interface ActivityEntry {
  label: string;
  startedAt: number;
  button: HTMLElement | null;
  buttonHtml: string;
  timer: number;
}

/* -------------------------------------------------------------------------- */
/*                                  OpenLlmApp                                   */
/* -------------------------------------------------------------------------- */

export class OpenLlmApp {
  private readonly root: HTMLElement;
  private readonly appEl: HTMLElement;
  private readonly splashEl: HTMLElement;

  private topbarEl!: HTMLElement;
  private tabbarEl!: HTMLElement;
  private onboardingEl!: HTMLElement;
  private viewWikiEl!: HTMLElement;
  private viewGraphEl!: HTMLElement;
  private viewResultEl!: HTMLElement;
  private viewWikisEl!: HTMLElement;
  private viewSettingsEl!: HTMLElement;
  private wikiSidebarEl!: HTMLElement;
  private wikiMainEl!: HTMLElement;
  private wikiLayoutEl!: HTMLElement;
  private wikiScrimEl!: HTMLElement;
  private graphRootEl!: HTMLElement;
  private versionBarEl!: HTMLElement;
  private askOverlayEl!: HTMLElement;
  private resultOverlayEl!: HTMLElement;
  private lintOverlayEl!: HTMLElement;
  private toastsEl!: HTMLElement;

  private graphView: GraphView | null = null;
  private state!: UiState;
  private initialized = false;
  private recoveredPersistedGraph = false;
  private lastRenderedPagePath: string | null = null;
  private pendingHeading: string | null = null;
  private lastResultStatusKey = '';
  private pendingPageRequest: string | null = null;
  private wikiLibraryQuery = '';

  private askReturnFocus: HTMLElement | null = null;
  private lintReturnFocus: HTMLElement | null = null;
  private overlayReturnFocus: HTMLElement | null = null;
  private graphSettingsPersistTimer: number | null = null;
  private codeSearchAckTimer: number | undefined;
  private readonly activities = new Map<string, ActivityEntry>();
  private activityEl: HTMLElement | null = null;
  private activityTicker: number | undefined;

  constructor() {
    const root = document.getElementById('root');
    if (!root) {
      throw new Error('Elemento #root não encontrado.');
    }
    this.root = root;
    this.root.innerHTML = this.rootHtml();
    this.appEl = this.root.querySelector('#app') as HTMLElement;
    this.splashEl = this.root.querySelector('#splash') as HTMLElement;
    this.cacheElements();
    this.bindEvents();
    onExtensionMessage((message) => this.handleMessage(message));
    postToExtension({ type: 'ready' });
  }

  /* ------------------------------ Shell HTML ------------------------------- */

  private rootHtml(): string {
    return `
      <div class="app" id="app" hidden>
        <header class="topbar" id="topbar"></header>
        <nav class="tabbar" id="tabbar" role="tablist" aria-label="Seções do OpenLLM Wiki" hidden></nav>
        <main class="views" id="views">
          <div class="onboarding" id="onboarding" hidden></div>
          <section class="view view-wiki" id="view-wiki" role="tabpanel" aria-labelledby="tab-wiki" hidden>
            <div class="wiki-layout" id="wiki-layout">
              <aside class="wiki-sidebar" id="wiki-sidebar" aria-label="Páginas da wiki"></aside>
              <div class="wiki-scrim" id="wiki-scrim" data-action="close-sidebar" hidden></div>
              <div class="wiki-main-wrap">
                <div class="wiki-mobilebar">
                  <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-sidebar" aria-label="Mostrar lista de páginas">${icon('list', 16)}<span>Páginas</span></button>
                  <span class="wiki-mobile-title" id="wiki-mobile-title"></span>
                </div>
                <div class="wiki-main" id="wiki-main" tabindex="-1"></div>
              </div>
            </div>
          </section>
          <section class="view view-graph" id="view-graph" role="tabpanel" aria-labelledby="tab-graph" hidden>
            <div class="graph-root" id="graph-root"></div>
            <div class="version-bar" id="version-bar" role="toolbar" aria-label="Versões da wiki"></div>
          </section>
          <section class="view view-result" id="view-result" role="tabpanel" aria-labelledby="tab-result" hidden></section>
          <section class="view view-wikis" id="view-wikis" role="tabpanel" aria-labelledby="tab-wikis" hidden></section>
          <section class="view view-settings" id="view-settings" role="tabpanel" aria-labelledby="tab-settings" hidden></section>
        </main>
        <div id="ask-overlay"></div>
        <div id="result-overlay"></div>
        <div id="lint-overlay"></div>
        <div class="activity-dock" id="activity-dock" role="status" aria-live="polite" hidden></div>
        <div class="toasts" id="toasts" aria-live="polite" aria-relevant="additions"></div>
      </div>
      <div class="splash" id="splash" role="status" aria-live="polite">
        <div class="splash-inner">
          ${openllmMark(64)}
          <span class="splash-brand">OPENLLM <em>WIKI</em></span>
          <span class="splash-text">Carregando sua wiki…</span>
        </div>
      </div>`;
  }

  private cacheElements(): void {
    this.topbarEl = this.root.querySelector('#topbar') as HTMLElement;
    this.tabbarEl = this.root.querySelector('#tabbar') as HTMLElement;
    this.onboardingEl = this.root.querySelector('#onboarding') as HTMLElement;
    this.viewWikiEl = this.root.querySelector('#view-wiki') as HTMLElement;
    this.viewGraphEl = this.root.querySelector('#view-graph') as HTMLElement;
    this.viewResultEl = this.root.querySelector('#view-result') as HTMLElement;
    this.viewWikisEl = this.root.querySelector('#view-wikis') as HTMLElement;
    this.viewSettingsEl = this.root.querySelector('#view-settings') as HTMLElement;
    this.wikiSidebarEl = this.root.querySelector('#wiki-sidebar') as HTMLElement;
    this.wikiMainEl = this.root.querySelector('#wiki-main') as HTMLElement;
    this.wikiLayoutEl = this.root.querySelector('#wiki-layout') as HTMLElement;
    this.wikiScrimEl = this.root.querySelector('#wiki-scrim') as HTMLElement;
    this.graphRootEl = this.root.querySelector('#graph-root') as HTMLElement;
    this.versionBarEl = this.root.querySelector('#version-bar') as HTMLElement;
    this.askOverlayEl = this.root.querySelector('#ask-overlay') as HTMLElement;
    this.resultOverlayEl = this.root.querySelector('#result-overlay') as HTMLElement;
    this.lintOverlayEl = this.root.querySelector('#lint-overlay') as HTMLElement;
    this.toastsEl = this.root.querySelector('#toasts') as HTMLElement;
    this.activityEl = this.root.querySelector('#activity-dock') as HTMLElement | null;
    this.buildStaticShell();
  }

  private buildStaticShell(): void {
    this.topbarEl.innerHTML = `
      <div class="brand" aria-label="OpenLLM Wiki">
        ${openllmMark(32)}
        <div class="brand-text">
          <span class="brand-name">OPENLLM <em>WIKI</em></span>
          <span class="brand-sub">LLM Wiki &amp; Grafo</span>
        </div>
      </div>
      <div class="kb-context" id="kb-context">
        <button type="button" class="kb-context-main" id="kb-context-main" data-action="kb-home">
          <span class="kb-icon">${icon('folder', 15)}</span>
          <span class="kb-context-text">
            <span class="kb-name" id="kb-name"></span>
            <span class="kb-meta" id="kb-meta"></span>
          </span>
        </button>
        <div class="kb-context-actions">
          <button type="button" class="kb-chip-btn" data-action="show-wikis" title="Trocar de wiki ou analisar outra pasta" aria-label="Trocar de wiki">${icon('list', 13)}<span class="btn-label">Trocar</span></button>
          <button type="button" class="kb-chip-btn kb-chip-close" id="kb-close-btn" data-action="close-wiki" title="Fechar esta wiki" aria-label="Fechar wiki">${icon('close', 13)}</button>
        </div>
      </div>
      <div class="topbar-actions">
        <button type="button" class="model-pill" id="model-pill" data-action="open-settings" title="Configurar modelo de IA" aria-label="Modelo de IA atual. Clique para configurar."></button>
        <button type="button" class="btn btn-ghost btn-sm" id="topbar-ask-btn" data-action="open-ask" aria-label="Perguntar à Wiki" title="Perguntar à Wiki">${icon('chat', 15)}<span class="btn-label">Perguntar</span></button>
        <button type="button" class="btn btn-primary btn-sm" id="topbar-run-btn" data-action="run-or-cancel" aria-label="Reanalisar pasta" title="Reanalisar a pasta (reaproveita o que não mudou)"></button>
        <button type="button" class="btn btn-ghost btn-sm" id="topbar-edit-btn" data-action="edit-page" aria-label="Editar no VS Code" title="Abrir a página atual no editor do VS Code">${icon('edit', 15)}<span class="btn-label">Editar</span></button>
      </div>`;

    this.tabbarEl.innerHTML = `
      <button type="button" class="tab" role="tab" id="tab-wiki" data-tab="wiki" aria-controls="view-wiki" aria-selected="true" tabindex="0">${icon('book', 15)}<span>Wiki</span></button>
      <button type="button" class="tab" role="tab" id="tab-graph" data-tab="graph" aria-controls="view-graph" aria-selected="false" tabindex="-1">${icon('graph', 15)}<span>Grafo</span></button>
      <button type="button" class="tab" role="tab" id="tab-result" data-tab="result" aria-controls="view-result" aria-selected="false" tabindex="-1">${icon('sparkle', 15)}<span id="tab-result-label">Resultado</span><span class="tab-dot" id="tab-run-dot" title="Execução em andamento" hidden></span></button>
      <button type="button" class="tab" role="tab" id="tab-wikis" data-tab="wikis" aria-controls="view-wikis" aria-selected="false" tabindex="-1">${icon('folder', 15)}<span>Wikis</span></button>
      <button type="button" class="tab" role="tab" id="tab-settings" data-tab="settings" aria-controls="view-settings" aria-selected="false" tabindex="-1">${icon('settings', 15)}<span>Ajustes</span></button>
      <div class="tabbar-spacer"></div>
      <span class="tabbar-signature">Cérebro Studio</span>`;
  }

  /* ------------------------------- Eventos -------------------------------- */

  private bindEvents(): void {
    this.root.addEventListener('click', (e) => this.onRootClick(e));
    this.root.addEventListener('input', (e) => this.onRootInput(e));
    this.root.addEventListener('change', (e) => this.onRootChange(e));
    this.root.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target as HTMLElement | null;
      if (form && form.id === 'ask-form') {
        this.submitAsk();
      } else if (form && form.id === 'wiki-ask-form') {
        const input = form.querySelector<HTMLInputElement>('#wiki-ask-input');
        this.openAsk(input?.value || '');
      }
    });
    this.root.addEventListener('keydown', (e) => this.onRootKeyDown(e));
    document.addEventListener('keydown', (e) => this.onDocumentKeyDown(e));
    this.tabbarEl.addEventListener('keydown', (e) => this.onTabbarKeyDown(e));

    for (const overlay of [this.askOverlayEl, this.resultOverlayEl, this.lintOverlayEl]) {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          // O backdrop interno cobre o contêiner; este caminho é uma segurança extra.
          return;
        }
      });
    }
  }

  private onRootClick(e: Event): void {
    const target = e.target as HTMLElement | null;
    if (!target) {
      return;
    }

    // Links no Markdown (wikilinks, externos e âncoras).
    const anchor = target.closest('a') as HTMLAnchorElement | null;
    if (anchor) {
      const wikiAttr = anchor.getAttribute('data-wikilink');
      const heading = anchor.getAttribute('data-wikilink-heading') || '';
      if (wikiAttr !== null) {
        e.preventDefault();
        this.openPageByLink(wikiAttr, heading || null);
        return;
      }
      if (heading && anchor.classList.contains('wikilink-local')) {
        e.preventDefault();
        this.scrollToHeading(heading);
        return;
      }
      const href = anchor.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault();
        postToExtension({ type: 'openExternal', url: href });
        return;
      }
      if (href.startsWith('#')) {
        e.preventDefault();
        this.scrollToHeading(decodeURIComponent(href.slice(1)));
        return;
      }
      if (anchor.dataset.action) {
        // segue o fluxo normal de data-action abaixo
      } else {
        e.preventDefault();
        return;
      }
    }

    // Aba.
    const tabBtn = target.closest('[data-tab]') as HTMLElement | null;
    if (tabBtn && tabBtn.getAttribute('role') === 'tab') {
      const tab = tabBtn.dataset.tab as PanelTab;
      if (tab) {
        this.setTab(tab, { focusTab: false });
      }
      return;
    }

    const actionEl = target.closest('[data-action]') as HTMLElement | null;
    if (!actionEl) {
      return;
    }
    const action = actionEl.dataset.action || '';
    if (MODAL_BACKDROP_ACTIONS.has(action)) {
      if (e.target !== actionEl) {
        return;
      }
      if (action === 'ask-backdrop') {
        this.closeAsk();
      } else if (action === 'lint-backdrop') {
        this.closeLint();
      } else {
        this.closeResultOverlay('explore');
      }
      return;
    }

    switch (action) {
      case 'generate-wiki':
        this.sendAction({ type: 'generateWiki' }, actionEl);
        break;
      case 'open-settings':
      case 'open-settings-from-empty':
        this.setTab('settings');
        break;
      case 'back-onboarding':
        this.setTab('wiki');
        break;
      case 'open-ask':
        this.openAsk();
        break;
      case 'close-ask':
        this.closeAsk();
        break;
      case 'ask-suggestion':
      case 'ask-from-chip': {
        const q = actionEl.dataset.question || '';
        this.openAsk(q);
        break;
      }
      case 'fill-ask': {
        const q = actionEl.dataset.question || '';
        this.prefillAsk(q);
        break;
      }
      case 'save-answer':
        this.saveAnswer();
        break;
      case 'integrate-answer':
        this.integrateAnswer();
        break;
      case 'version-save':
        this.sendAction({ type: 'createVersion' }, actionEl);
        break;
      case 'version-step': {
        const list = this.state.versions.versions;
        const index = list.findIndex((v) => v.version === this.state.compare.from);
        const next = list[index + (actionEl.dataset.dir === 'older' ? 1 : -1)];
        if (next) this.requestCompare(next.version, this.state.compare.to || 'current');
        break;
      }
      case 'version-diff':
        if (this.state.compare.result) this.openCompareDiff(this.state.compare.result);
        break;
      case 'version-restore':
        if (this.state.compare.from) this.sendAction({ type: 'restoreVersion', version: this.state.compare.from }, actionEl);
        break;
      case 'version-exit':
        this.exitCompare();
        break;
      case 'ask-with-code':
        this.submitAsk('code');
        break;
      case 'run-or-cancel':
        this.toggleRunOrCancel();
        break;
      case 'cancel-run':
        this.sendAction({ type: 'cancelRun' }, actionEl);
        break;
      case 'retry-run':
        this.requestRun(false);
        break;
      case 'force-run':
        this.requestRun(true);
        break;
      case 'edit-page':
      case 'edit-current-page':
        postToExtension({ type: 'openInEditor', path: this.state.currentPage?.path });
        break;
      case 'open-page': {
        const path = actionEl.dataset.pagePath || '';
        if (path) {
          this.closeAsk(false);
          this.openPageByPath(path, null, true);
        }
        break;
      }
      case 'open-library-folder': {
        const kbPath = actionEl.dataset.kbPath || '';
        if (kbPath) {
          postToExtension({ type: 'openWikiLibraryFolder', kbPath });
        }
        break;
      }
      case 'refresh-wiki-library':
        this.sendAction({ type: 'refreshWikiLibrary' }, actionEl);
        break;
      case 'remove-library-item': {
        const kbPath = actionEl.dataset.kbPath || '';
        if (kbPath) {
          this.sendAction({ type: 'removeWikiLibraryItem', kbPath }, actionEl);
        }
        break;
      }
      case 'clear-wiki-library-search': {
        this.wikiLibraryQuery = '';
        const search = this.viewWikisEl.querySelector<HTMLInputElement>('#wiki-library-search');
        if (search) {
          search.value = '';
        }
        this.updateWikiLibraryResults();
        search?.focus({ preventScroll: true });
        break;
      }
      case 'browse-output-root':
        this.sendAction({ type: 'chooseOutputRoot' }, actionEl);
        break;
      case 'show-wikis':
        this.setTab('wikis');
        break;
      case 'kb-home':
        if (this.state.kb) {
          this.setTab('wiki');
          this.openOverview();
        } else {
          this.setTab('wikis');
        }
        break;
      case 'close-wiki':
        if (this.state.kb) {
          this.sendAction({ type: 'closeWiki' }, actionEl);
        }
        break;
      case 'queue-run':
        this.sendAction({ type: 'startRun' }, actionEl);
        break;
      case 'cancel-queued-run': {
        const id = actionEl.dataset.queueId || '';
        if (id) {
          postToExtension({ type: 'cancelQueuedRun', id });
        }
        break;
      }
      case 'view-in-graph':
        if (this.state.currentPage) {
          const path = this.state.currentPage.path;
          this.setTab('graph');
          this.graphView?.focusNode(path);
          this.graphView?.setSelectedPath(path);
        }
        break;
      case 'toggle-group': {
        const group = actionEl.dataset.group || '';
        if (group) {
          this.state.collapsedGroups[group] = !this.state.collapsedGroups[group];
          this.persistUi();
          this.updateWikiPageList();
          const again = this.wikiSidebarEl.querySelector(`[data-action="toggle-group"][data-group="${group}"]`) as HTMLElement | null;
          again?.focus({ preventScroll: true });
        }
        break;
      }
      case 'clear-wiki-search': {
        this.state.wikiQuery = '';
        const input = this.wikiSidebarEl.querySelector('#wiki-search') as HTMLInputElement | null;
        if (input) {
          input.value = '';
          input.focus({ preventScroll: true });
        }
        this.updateWikiPageList();
        break;
      }
      case 'toggle-sidebar':
        this.openMobileSidebar();
        break;
      case 'close-sidebar':
        this.closeMobileSidebar();
        break;
      case 'go-graph':
        this.setTab('graph');
        break;
      case 'go-result':
        this.setTab('result');
        break;
      case 'open-overview':
        this.openOverview();
        break;
      case 'open-hub': {
        const title = actionEl.dataset.title || '';
        this.openPageByLink(title, null);
        break;
      }
      case 'overlay-explore':
        this.closeResultOverlay('explore');
        break;
      case 'overlay-report':
        this.closeResultOverlay('report');
        break;
      case 'overlay-close':
        this.closeResultOverlay('explore');
        break;
      case 'lint-close':
        this.closeLint();
        break;
      case 'semantic-review-start':
        this.sendAction({ type: 'semanticReview' }, actionEl);
        break;
      case 'semantic-review-cancel':
        postToExtension({ type: 'cancelSemanticReview' });
        break;
      case 'open-semantic-report':
        postToExtension({ type: 'openInEditor', path: '.openllm/semantic-review.md' });
        break;
      case 'semantic-review-close':
        this.closeSemanticReview();
        break;
      case 'update-diff-close':
        this.closeUpdateDiff();
        break;
      case 'review-source-changes':
        this.sendAction({ type: 'reviewSourceChanges' }, actionEl);
        break;
      case 'update-diff-apply': {
        const proposalId = actionEl.dataset.proposalId || '';
        if (proposalId) this.sendAction({ type: 'applyWikiUpdate', proposalId }, actionEl);
        break;
      }
      case 'update-diff-edit': {
        const proposalId = actionEl.dataset.proposalId || '';
        if (proposalId) this.sendAction({ type: 'editWikiUpdate', proposalId }, actionEl);
        break;
      }
      case 'update-diff-reject': {
        const proposalId = actionEl.dataset.proposalId || '';
        if (proposalId) this.sendAction({ type: 'rejectWikiUpdate', proposalId }, actionEl);
        break;
      }
      case 'semantic-open-page': {
        const pagePath = actionEl.dataset.pagePath || '';
        this.closeSemanticReview(false);
        if (pagePath) this.openPageByPath(pagePath, null, true);
        break;
      }
      case 'lint-open-report':
        postToExtension({ type: 'openInEditor', path: '.openllm/lint.md' });
        break;
      case 'lint-suggestion': {
        const q = actionEl.dataset.question || '';
        this.closeLint(false);
        this.setTab('wiki');
        this.openAsk(q);
        break;
      }
      case 'lint-open-page': {
        const path = actionEl.dataset.pagePath || '';
        this.closeLint(false);
        if (path) {
          this.openPageByPath(path, null, true);
        }
        break;
      }
      case 'open-kb-folder':
        postToExtension({ type: 'openKbFolder' });
        break;
      case 'open-library-item': {
        const kbPath = actionEl.dataset.kbPath || '';
        if (kbPath) {
          this.sendAction({ type: 'openWikiLibraryItem', kbPath }, actionEl);
        }
        break;
      }
      case 'open-schema':
        postToExtension({ type: 'openInEditor', path: 'schema.md' });
        break;
      case 'open-settings-vs':
        postToExtension({ type: 'openSettings' });
        break;
      case 'save-settings':
        this.saveSettings();
        break;
      case 'test-connection':
        this.testConnection();
        break;
      case 'list-models':
        this.requestModels();
        break;
      case 'pick-model': {
        const id = actionEl.dataset.modelId || '';
        this.pickModel(id);
        break;
      }
      case 'clear-key':
        this.clearKey();
        break;
      case 'undo-clear-key':
        this.undoClearKey();
        break;
      default:
        break;
    }
  }

  private onRootInput(e: Event): void {
    const target = e.target as HTMLElement | null;
    if (!target) {
      return;
    }
    if (target.id === 'wiki-search') {
      this.state.wikiQuery = (target as HTMLInputElement).value || '';
      this.updateWikiPageList();
      return;
    }
    if (target.id === 'wiki-library-search') {
      this.wikiLibraryQuery = (target as HTMLInputElement).value || '';
      this.updateWikiLibraryResults();
      return;
    }
    if (target.id === 'ask-input') {
      this.state.ask.question = (target as HTMLTextAreaElement).value || '';
      const submit = this.root.querySelector('#ask-submit') as HTMLButtonElement | null;
      if (submit) {
        submit.disabled = this.state.ask.loading || this.state.ask.question.trim().length === 0;
      }
      return;
    }
    if (target.id === 'wiki-ask-input') {
      const submit = this.root.querySelector<HTMLButtonElement>('#wiki-ask-submit');
      if (submit) {
        submit.disabled = (target as HTMLInputElement).value.trim().length === 0;
      }
      return;
    }
    const el = target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const setting = el.dataset.setting;
    if (!setting || !this.state.draft) {
      return;
    }
    const draft = this.state.draft;
    const value = el.value;
    if (setting === 'apiKey') {
      const prov = el.dataset.providerKey as ProviderId;
      if (prov) {
        draft.apiKeys[prov] = value;
        if (value.trim().length > 0) {
          draft.clearKeys = draft.clearKeys.filter((k) => k !== prov);
        }
        this.markSettingsDirty();
        this.updateSecretStatusUi();
      }
      return;
    }
    if (setting === 'temperature') {
      const num = Number(value);
      draft.temperature = Number.isFinite(num) ? num : 0.2;
      const out = this.root.querySelector('#temp-out');
      if (out) {
        out.textContent = draft.temperature.toFixed(2);
      }
      this.markSettingsDirty();
      return;
    }
    if (setting === 'vscodeModel') {
      draft.vscodeModel = value;
      this.markSettingsDirty();
      return;
    }
    if (setting === 'wikiFolderName') {
      draft.wikiFolderName = value;
      this.markSettingsDirty();
      return;
    }
    if (setting === 'outputRoot') {
      draft.outputRoot = value;
      this.markSettingsDirty();
      return;
    }
    if (setting.includes('.')) {
      const [prov, field] = setting.split('.') as ['openai' | 'anthropic' | 'gemini', 'baseUrl' | 'model'];
      if (draft[prov] && (field === 'baseUrl' || field === 'model')) {
        draft[prov][field] = value;
        this.markSettingsDirty();
      }
      return;
    }
    if (setting === 'outputLanguage') {
      draft.outputLanguage = value as OutputLanguage;
      this.markSettingsDirty();
    }
  }

  private onRootChange(e: Event): void {
    const target = e.target as HTMLInputElement | HTMLSelectElement | null;
    if (!target) {
      return;
    }
    if (target.dataset.setting === 'provider' && target.name === 'provider') {
      this.onProviderChange(target.value as ProviderId);
      return;
    }
    if (target.dataset.setting === 'outputLanguage') {
      this.onRootInput(e);
      return;
    }
    if (target.id === 'version-from') {
      if (target.value) this.requestCompare(target.value, this.state.compare.to || 'current');
      else this.exitCompare();
      return;
    }
    if (target.id === 'version-to') {
      this.requestCompare(this.state.compare.from, target.value || 'current');
    }
  }

  private onRootKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (!target) {
      return;
    }
    if (target.id === 'ask-input' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.submitAsk();
      return;
    }
    if (target.id === 'ask-input' && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.closeAsk();
      return;
    }
    // Foco preso nos overlays também é tratado no documento; aqui só o atalho do textarea.
  }

  private onTabbarKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (!target || target.getAttribute('role') !== 'tab') {
      return;
    }
    const tabs = Array.from(this.tabbarEl.querySelectorAll<HTMLElement>('[role="tab"]')).filter((tab) => !tab.hidden);
    const idx = tabs.indexOf(target);
    if (idx < 0) {
      return;
    }
    let next = -1;
    if (e.key === 'ArrowRight') {
      next = (idx + 1) % tabs.length;
    } else if (e.key === 'ArrowLeft') {
      next = (idx - 1 + tabs.length) % tabs.length;
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = tabs.length - 1;
    }
    if (next >= 0) {
      e.preventDefault();
      const tab = tabs[next].dataset.tab as PanelTab;
      this.setTab(tab, { focusTab: true });
    }
  }

  /* -------------------------- Modal / foco global -------------------------- */

  private getOpenModal(): { name: 'lint' | 'result' | 'ask'; dialog: HTMLElement; overlay: HTMLElement } | null {
    if (this.lintOverlayEl.childElementCount > 0) {
      const dialog = this.lintOverlayEl.querySelector<HTMLElement>('[role="dialog"]') || this.lintOverlayEl;
      return { name: 'lint', dialog, overlay: this.lintOverlayEl };
    }
    if (this.resultOverlayEl.childElementCount > 0) {
      const dialog = this.resultOverlayEl.querySelector<HTMLElement>('[role="dialog"]') || this.resultOverlayEl;
      return { name: 'result', dialog, overlay: this.resultOverlayEl };
    }
    if (this.askOverlayEl.childElementCount > 0) {
      const dialog = this.askOverlayEl.querySelector<HTMLElement>('[role="dialog"]') || this.askOverlayEl;
      return { name: 'ask', dialog, overlay: this.askOverlayEl };
    }
    return null;
  }

  private onDocumentKeyDown(e: KeyboardEvent): void {
    const modal = this.getOpenModal();
    if (!modal) {
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (modal.name === 'lint') {
        this.closeLint();
      } else if (modal.name === 'result') {
        this.closeResultOverlay('explore');
      } else {
        this.closeAsk();
      }
      return;
    }
    if (e.key === 'Tab') {
      const focusables = getFocusable(modal.dialog);
      if (focusables.length === 0) {
        e.preventDefault();
        (modal.dialog as HTMLElement).focus?.({ preventScroll: true });
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!active || !modal.dialog.contains(active)) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    }
  }

  private restoreFocus(el: HTMLElement | null, fallback?: HTMLElement | null): void {
    const target = el && el.isConnected && isFocusable(el) ? el : fallback;
    target?.focus({ preventScroll: true });
  }

  /* --------------------------- Mensagens da extensão ----------------------- */

  private handleMessage(message: ExtToWebview): void {
    if (!message || typeof message !== 'object') {
      return;
    }
    switch (message.type) {
      case 'init':
        this.handleInit(message.payload);
        break;
      case 'page':
        this.handlePage(message.page);
        break;
      case 'wikiUpdated':
        this.handleWikiUpdated(message.kb, message.pages || [], message.graph);
        break;
      case 'libraryUpdated':
        this.state.library = message.library || [];
        this.updateTabs();
        if (this.state.currentTab === 'wikis') {
          this.renderWikis();
        }
        break;
      case 'queueUpdated':
        this.handleQueue(message.queue || []);
        break;
      case 'outputRootSelected':
        this.handleOutputRootSelected(message.path);
        break;
      case 'run':
        this.handleRun(message.run);
        break;
      case 'settings':
        this.handleSettings(message.settings);
        break;
      case 'models':
        this.state.models = { provider: message.provider, loading: false, list: message.models || [], error: message.error || null };
        if (this.state.currentTab === 'settings') {
          this.renderSettings(true);
        }
        break;
      case 'testResult':
        this.state.testStatus = {
          state: message.ok ? 'ok' : 'error',
          message: message.message || (message.ok ? 'Conexão bem-sucedida.' : 'Não foi possível conectar.')
        };
        if (this.state.currentTab === 'settings') {
          this.renderSettings(true);
        }
        break;
      case 'lint':
        this.handleLint(message.report);
        break;
      case 'semanticReview':
        this.endActivity('semanticReview');
        this.state.semanticReview = message.state;
        this.renderLintOverlay();
        break;
      case 'wikiUpdateDiff':
        this.endActivity('reviewSourceChanges');
        if (message.diff.kind === 'answer') {
          this.state.ask.integrating = false;
          if (this.state.ask.open) this.renderAsk();
          if (!message.diff.proposalId) {
            if (this.state.updateDiff?.kind === 'answer') {
              this.state.updateDiff = null;
              this.state.updateDiffDismissed = false;
              this.renderLintOverlay();
            }
            break;
          }
        }
        this.state.updateDiff = message.diff;
        this.state.updateDiffDismissed = false;
        this.renderLintOverlay();
        break;
      case 'sourceChangesPending':
        this.state.sourceChanges = message.state || { changedPaths: [], reviewQueued: false, reviewPending: false };
        if (this.state.currentTab === 'wiki') {
          this.renderWikiMain();
        }
        break;
      case 'ask':
        this.handleAskPayload(message.payload);
        break;
      case 'activity':
        if (message.done) this.endActivity(message.id);
        else this.beginActivity(message.id, message.label || 'Processando…', null);
        break;
      case 'codeSearchStatus':
        this.handleCodeSearchStatus(message.status, message.error);
        break;
      case 'versions':
        this.state.versions = message.state || { versions: [], latest: null, dirty: false };
        this.renderVersionBar();
        break;
      case 'versionCompare':
        this.handleVersionCompare(message.result, message.showDiff === true);
        break;
      case 'tab':
        this.handleTabMessage(message.tab, message.pagePath, message.openAsk);
        break;
      case 'notice':
        this.showToast(message.kind, message.message, message.action);
        if (message.kind === 'error') {
          if (this.state.savingSettings) {
            this.state.savingSettings = false;
            this.state.awaitingSettingsToast = false;
            if (this.state.currentTab === 'settings') {
              this.renderSettings(false);
            }
          }
          if (this.state.testStatus.state === 'testing') {
            this.state.testStatus = { state: 'error', message: message.message };
            if (this.state.currentTab === 'settings') {
              this.renderSettings(false);
            }
          }
          if (this.state.ask.integrating) {
            this.state.ask.integrating = false;
            if (this.state.ask.open && !this.state.ask.saving) {
              this.renderAsk();
            }
          }
          if (this.state.ask.saving) {
            this.state.ask.saving = false;
            if (this.state.ask.open) {
              this.renderAsk();
            }
          }
        }
        break;
      default:
        break;
    }
  }

  private handleInit(payload: InitPayload): void {
    const persisted = this.readPersisted();
    let graphSettings = defaultGraphSettings();
    if (persisted.graphSettings && !this.recoveredPersistedGraph) {
      graphSettings = normalizeGraphSettings(persisted.graphSettings);
    }
    this.recoveredPersistedGraph = true;

    const settings = payload.settings;
    this.state = {
      kb: payload.kb ?? null,
      library: payload.library ?? [],
      queue: payload.queue ?? [],
      pages: payload.pages ?? [],
      graph: payload.graph ?? { nodes: [], edges: [], generatedAt: '' },
      run: payload.run ?? emptyRun(),
      result: payload.result ?? null,
      settings,
      extensionVersion: payload.extensionVersion || '',
      currentTab: payload.initialTab || 'wiki',
      currentPagePath: payload.initialPage?.path ?? null,
      currentPage: payload.initialPage ?? null,
      wikiQuery: '',
      collapsedGroups: { ...(persisted.collapsedGroups || {}) },
      ask: emptyAskUi(),
      lint: null,
      semanticReview: null,
      updateDiff: null,
      updateDiffDismissed: false,
      versions: { versions: [], latest: null, dirty: false },
      compare: { from: '', to: 'current', result: null, loading: false },
      sourceChanges: { changedPaths: [], reviewQueued: false, reviewPending: false },
      overlayResult: null,
      models: { provider: null, loading: false, list: [], error: null },
      testStatus: { state: 'idle', message: '' },
      draft: draftFromSettings(settings),
      settingsDirty: false,
      savingSettings: false,
      awaitingSettingsToast: false,
      graphSettings
    };
    if (payload.initialAsk) {
      const openAsk = payload.initialTab === 'wiki';
      this.state.ask = askFromPayload(payload.initialAsk, openAsk);
    }
    this.initialized = true;
    this.splashEl.hidden = true;
    this.appEl.hidden = false;

    this.state.currentTab = resolveInitialTab(Boolean(this.state.kb), this.state.currentTab);

    this.updateHeader();
    this.updateTabs();
    this.ensureGraphView();
    this.applyTabVisibility();
    this.onTabShown(this.state.currentTab);
    if (this.state.currentPage && this.state.currentPagePath) {
      this.lastRenderedPagePath = null;
      this.renderWikiMain();
    }
    if (this.state.ask.open) {
      this.renderAsk();
      window.setTimeout(() => {
        const input = this.root.querySelector('#ask-input') as HTMLTextAreaElement | null;
        input?.focus({ preventScroll: true });
      }, 30);
    }
    if (this.state.run.status === 'running') {
      this.updateRunSpinner();
    }
    this.persistUi();
  }

  private handlePage(page: WikiPageContent): void {
    if (!page || !page.path) {
      return;
    }
    if (this.state.currentPagePath && page.path !== this.state.currentPagePath) {
      // Resposta atrasada de uma navegação anterior: ignora.
      return;
    }
    this.pendingPageRequest = null;
    this.state.currentPage = page;
    this.state.currentPagePath = page.path;
    this.updateHeader();
    if (this.state.currentTab === 'wiki') {
      this.renderWikiSidebar();
      this.renderWikiMain();
      if (this.pendingHeading) {
        const heading = this.pendingHeading;
        this.pendingHeading = null;
        window.setTimeout(() => this.scrollToHeading(heading), 60);
      }
    }
    this.persistUi();
  }

  private handleWikiUpdated(kb: KbInfo | null, pages: WikiPageMeta[], graph: UiState['graph']): void {
    const previousKbPath = this.state.kb?.kbPath ?? null;
    const newKbPath = kb?.kbPath ?? null;
    const kbChanged = previousKbPath !== newKbPath;
    this.state.kb = kb;
    this.state.pages = pages;
    this.state.graph = graph ?? { nodes: [], edges: [], generatedAt: '' };

    if (kbChanged) {
      this.state.currentPage = null;
      this.state.currentPagePath = null;
      this.lastRenderedPagePath = null;
      this.pendingPageRequest = null;
      this.state.wikiQuery = '';
      this.state.ask = emptyAskUi();
      this.state.lint = null;
      this.state.versions = { versions: [], latest: null, dirty: false };
      this.state.compare = { from: '', to: 'current', result: null, loading: false };
      this.graphView?.setComparison(null);
      this.renderVersionBar();
      this.renderAsk();
      this.renderLintOverlay();
      if (newKbPath && this.state.currentTab === 'wiki') {
        // A extensão enviará a página inicial; se não enviar, pedimos a visão geral.
        this.requestDefaultPage();
      }
    } else if (this.state.currentPagePath && !pages.some((p) => p.path === this.state.currentPagePath)) {
      this.state.currentPage = null;
      this.state.currentPagePath = null;
    }

    this.updateHeader();
    this.updateTabs();
    this.ensureGraphView();
    this.graphView?.setData(this.graphDataForView(), this.state.pages);
    if (!kbChanged && this.state.compare.result) {
      this.requestCompare(this.state.compare.from, this.state.compare.to);
    }

    if (this.state.currentTab === 'wiki') {
      this.renderWikiSidebar();
      this.renderWikiMain();
      if (!this.state.currentPage && !this.state.currentPagePath && this.state.pages.length > 0) {
        this.requestDefaultPage();
      }
    }
    if (!this.state.kb) {
      this.renderOnboarding();
    }
    this.persistUi();
  }

  private handleRun(run: RunState): void {
    const prevStatus = this.state.run?.status ?? 'idle';
    if (run?.status === 'running') {
      // A barra de progresso da execução assume a partir daqui.
      for (const [id, spec] of Object.entries(TRACKED_ACTIONS)) if (spec.yieldsToRun) this.endActivity(id);
    } else {
      this.endActivity('cancelRun');
    }
    this.state.run = run ?? emptyRun();
    if (run?.result) {
      this.state.result = run.result;
    }
    this.updateHeader();
    this.updateTabs();
    this.updateRunSpinner();

    if (this.state.currentTab === 'result') {
      this.renderResult();
    }

    // Ao concluir uma execução que estava em andamento, o grafo abre com o cartão de resultado por cima.
    if (prevStatus === 'running' && run.status === 'done' && run.result) {
      this.setTab('graph');
      window.setTimeout(() => {
        if (this.state.run.status === 'done' && this.state.run.result) {
          this.graphView?.onShown();
          this.showResultOverlay(this.state.run.result);
        }
      }, 60);
      return;
    }
    if (prevStatus === 'running' && run.status === 'error') {
      this.showToast('error', 'A execução falhou. Abra a aba Resultado para ver os detalhes.');
    }
    if (prevStatus === 'running' && run.status === 'cancelled') {
      this.showToast('info', 'Execução cancelada. Os lotes já analisados ficaram no cache.');
    }
  }

  private handleQueue(queue: GenerationQueueItem[]): void {
    this.state.queue = Array.isArray(queue) ? queue : [];
    this.updateTabs();
    this.updateRunSpinner();
    if (this.state.currentTab === 'result') {
      this.renderResult();
    } else if (this.state.currentTab === 'wikis') {
      this.renderWikis();
    }
  }

  private handleOutputRootSelected(selectedPath: string): void {
    if (!selectedPath || !this.state.draft) {
      return;
    }
    this.state.draft.outputRoot = selectedPath;
    const input = this.viewSettingsEl.querySelector('#set-output-root') as HTMLInputElement | null;
    if (input) {
      input.value = selectedPath;
    }
    this.markSettingsDirty();
    input?.focus({ preventScroll: true });
  }

  private handleSettings(settings: PublicSettings): void {
    this.state.settings = settings;
    this.state.draft = draftFromSettings(settings);
    this.state.settingsDirty = false;
    const wasSaving = this.state.savingSettings;
    this.state.savingSettings = false;
    this.updateHeader();
    if (this.state.currentTab === 'settings') {
      this.renderSettings(true);
    }
    if (wasSaving && this.state.awaitingSettingsToast) {
      this.showToast('success', 'Configurações salvas.');
    }
    this.state.awaitingSettingsToast = false;
  }

  private handleTabMessage(tab: PanelTab, pagePath?: string, openAsk = false): void {
    if (!this.state.kb && tab !== 'settings' && tab !== 'wiki' && tab !== 'wikis' && tab !== 'result') {
      // sem wiki, só faz sentido onboarding/ajustes
      this.state.currentTab = 'wiki';
      this.applyTabVisibility();
      this.updateTabs();
      return;
    }
    if (tab === 'wiki' && pagePath) {
      this.state.currentTab = 'wiki';
      this.persistUi();
      this.updateTabs();
      this.applyTabVisibility();
      this.onTabShown('wiki');
      this.openPageByPath(pagePath, null, true);
      if (openAsk) {
        this.openAsk();
      }
      return;
    }
    if (tab === 'settings') {
      this.state.currentTab = 'settings';
      this.persistUi();
      this.updateTabs();
      this.applyTabVisibility();
      this.onTabShown('settings');
      return;
    }
    this.setTab(tab, { focusTab: false });
    if (openAsk && tab === 'wiki') {
      this.openAsk();
    }
  }

  /* ------------------------------ Persistência ----------------------------- */

  private readPersisted(): PersistedUiState {
    try {
      const raw = getVsCodeApi().getState();
      return raw && typeof raw === 'object' ? (raw as PersistedUiState) : {};
    } catch {
      return {};
    }
  }

  private persistUi(): void {
    if (!this.initialized) {
      return;
    }
    try {
      const persisted: PersistedUiState = {
        tab: this.state.currentTab,
        pagePath: this.state.currentPagePath,
        graphSettings: this.state.graphSettings,
        collapsedGroups: this.state.collapsedGroups
      };
      getVsCodeApi().setState(persisted);
    } catch {
      // Estado é conveniência; nunca deve quebrar a interface.
    }
  }

  /* ------------------------------- Navegação ------------------------------- */

  private setTab(tab: PanelTab, opts: { focusTab?: boolean } = {}): void {
    if (!this.initialized) {
      return;
    }
    const effective = this.canOpenTab(tab) ? tab : this.state.library.length > 0 ? 'wikis' : 'wiki';
    this.state.currentTab = effective;
    this.persistUi();
    this.updateTabs();
    this.applyTabVisibility();
    this.onTabShown(effective);
    if (opts.focusTab) {
      const btn = this.tabbarEl.querySelector(`#tab-${effective}`) as HTMLElement | null;
      btn?.focus({ preventScroll: true });
    }
  }

  private applyTabVisibility(): void {
    if (!this.state.kb && this.state.currentTab !== 'settings' && this.state.currentTab !== 'wikis' && this.state.currentTab !== 'result') {
      this.state.currentTab = 'wiki';
    }
    const hasKb = Boolean(this.state.kb);
    const tab = this.state.currentTab;
    const showSettings = tab === 'settings';
    const showOnboarding = !hasKb && !showSettings && tab !== 'wikis' && tab !== 'result';

    this.tabbarEl.hidden = !(hasKb || this.state.library.length > 0 || tab === 'result' || showSettings);
    this.onboardingEl.hidden = !showOnboarding;
    this.viewWikiEl.hidden = !(hasKb && tab === 'wiki');
    this.viewGraphEl.hidden = !(hasKb && tab === 'graph');
    this.viewResultEl.hidden = tab !== 'result';
    this.viewWikisEl.hidden = !(tab === 'wikis');
    this.viewSettingsEl.hidden = !showSettings;
    if (showOnboarding) {
      this.renderOnboarding();
    }
  }

  private onTabShown(tab: PanelTab): void {
    if (!this.state.kb && tab !== 'settings' && tab !== 'wikis' && tab !== 'result') {
      this.applyTabVisibility();
      return;
    }
    if (tab === 'wiki') {
      this.renderWiki();
      if (!this.state.currentPage && !this.state.currentPagePath && this.state.pages.length > 0) {
        this.requestDefaultPage();
      }
    } else if (tab === 'graph') {
      this.ensureGraphView();
      this.graphView?.setData(this.graphDataForView(), this.state.pages);
      this.graphView?.onShown();
      if (this.state.kb) postToExtension({ type: 'listVersions' });
      this.renderVersionBar();
    } else if (tab === 'result') {
      this.renderResult();
    } else if (tab === 'wikis') {
      this.renderWikis();
    } else if (tab === 'settings') {
      this.renderSettings(false);
    }
  }

  private updateTabs(): void {
    const hasKb = Boolean(this.state.kb);
    const showProgressTab = this.state.currentTab === 'result' || this.hasGenerationActivity();
    this.tabbarEl.hidden = !(hasKb || this.state.library.length > 0 || showProgressTab || this.state.currentTab === 'settings');
    const tabs = Array.from(this.tabbarEl.querySelectorAll<HTMLElement>('[role="tab"]'));
    for (const tabBtn of tabs) {
      const tab = tabBtn.dataset.tab as PanelTab;
      const available = this.canOpenTab(tab);
      tabBtn.hidden = !available;
      const active = available && tab === this.state.currentTab;
      tabBtn.setAttribute('aria-selected', String(active));
      tabBtn.tabIndex = active ? 0 : -1;
      tabBtn.classList.toggle('is-active', active);
    }
    const resultLabel = this.tabbarEl.querySelector<HTMLElement>('#tab-result-label');
    if (resultLabel) {
      resultLabel.textContent = !hasKb || this.hasGenerationActivity() ? 'Andamento' : 'Resultado';
    }
    const dot = this.tabbarEl.querySelector('#tab-run-dot') as HTMLElement | null;
    if (dot) {
      dot.hidden = !this.hasGenerationActivity();
    }
  }

  private canOpenTab(tab: PanelTab): boolean {
    if (this.state.kb) {
      return true;
    }
    if (tab === 'result' || tab === 'settings') {
      return true;
    }
    return tab === 'wikis' && this.state.library.length > 0;
  }

  private hasGenerationActivity(): boolean {
    return this.state.run.status === 'running' || this.state.queue.some((item) => item.status === 'queued' || item.status === 'running');
  }

  private updateRunSpinner(): void {
    const dot = this.tabbarEl.querySelector('#tab-run-dot') as HTMLElement | null;
    if (dot) {
      dot.hidden = !this.hasGenerationActivity();
    }
  }

  private findPageByPath(path: string): WikiPageMeta | null {
    if (!path) {
      return null;
    }
    return this.state.pages.find((p) => p.path === path) || null;
  }

  private resolveLink(target: string): WikiPageMeta | null {
    const raw = (target || '').trim();
    if (!raw) {
      return null;
    }
    const noAnchor = raw.split('#')[0].trim();
    const candidates = [noAnchor, noAnchor.replace(/\\/g, '/')];
    for (const c of candidates) {
      if (!c) {
        continue;
      }
      const direct =
        this.state.pages.find((p) => p.path === c) ||
        this.state.pages.find((p) => p.path === `wiki/${c}` || p.path === `wiki/${c}.md` || p.slug === c) ||
        this.state.pages.find((p) => p.path.toLowerCase() === c.toLowerCase() || p.path.toLowerCase() === `wiki/${c.toLowerCase()}.md`);
      if (direct) {
        return direct;
      }
    }
    const norm = normalize(noAnchor);
    return (
      this.state.pages.find((p) => normalize(p.title) === norm) ||
      this.state.pages.find((p) => normalize(p.slug) === norm) ||
      this.state.pages.find((p) => normalize(p.title.replace(/\s*\([^)]*\)\s*$/, '')) === norm) ||
      null
    );
  }

  private openPageByPath(path: string, heading: string | null = null, switchTab = true): void {
    const meta = this.resolveLink(path);
    if (!meta) {
      this.showToast('warn', 'Página não encontrada na wiki.');
      return;
    }
    if (switchTab) {
      this.state.currentTab = 'wiki';
      this.persistUi();
      this.updateTabs();
      this.applyTabVisibility();
    }
    this.pendingHeading = heading;
    if (this.state.currentPage && this.state.currentPage.path === meta.path && this.state.currentTab === 'wiki') {
      if (heading) {
        this.pendingHeading = null;
        this.scrollToHeading(heading);
      }
      this.closeMobileSidebar();
      return;
    }
    this.state.currentPagePath = meta.path;
    this.state.currentPage = null;
    this.pendingPageRequest = meta.path;
    this.persistUi();
    if (this.state.currentTab === 'wiki') {
      this.renderWikiSidebar();
      this.renderWikiMain();
      this.closeMobileSidebar();
    }
    postToExtension({ type: 'openPage', path: meta.path });
  }

  private openPageByLink(target: string, heading: string | null): void {
    const meta = this.resolveLink(target);
    if (!meta) {
      this.showToast('warn', `Página não encontrada: ${target}`);
      return;
    }
    this.openPageByPath(meta.path, heading, true);
  }

  private requestDefaultPage(): void {
    if (!this.state.kb || this.state.pages.length === 0) {
      return;
    }
    const target =
      this.state.pages.find((p) => p.type === 'overview') ||
      this.state.pages.find((p) => p.path === 'wiki/index.md') ||
      this.state.pages[0];
    if (!target || this.state.currentPagePath === target.path || this.pendingPageRequest === target.path) {
      return;
    }
    this.state.currentPagePath = target.path;
    this.state.currentPage = null;
    this.pendingPageRequest = target.path;
    this.persistUi();
    if (this.state.currentTab === 'wiki') {
      this.renderWikiSidebar();
      this.renderWikiMain();
    }
    postToExtension({ type: 'openPage', path: target.path });
  }

  private openOverview(): void {
    const overview = this.state.pages.find((p) => p.type === 'overview') || this.resolveLink('wiki/overview.md');
    if (overview) {
      this.openPageByPath(overview.path, null, true);
    } else {
      this.setTab('wiki');
    }
  }

  private scrollToHeading(heading: string): void {
    const id = slugifyHeading(heading) || heading;
    const container = this.wikiMainEl;
    if (!container) {
      return;
    }
    let el = container.querySelector<HTMLElement>(`#${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id}`);
    if (!el) {
      const headings = Array.from(container.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'));
      const norm = normalize(heading);
      el = headings.find((h) => normalize(h.textContent || '') === norm) || null;
    }
    if (el) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      el.classList.add('heading-target');
      window.setTimeout(() => el?.classList.remove('heading-target'), 1400);
    } else {
      this.showToast('info', `Seção não encontrada: ${heading}`);
    }
  }

  /* ------------------------------ Barra superior --------------------------- */

  private activeModelName(): { providerShort: string; model: string; dot: 'ok' | 'warn' | 'neutral' } {
    const s = this.state.settings;
    const p = s.provider;
    if (p === 'vscode-lm') {
      const model = s.vscodeModel ? s.vscodeModel.split('/').pop() || s.vscodeModel : 'automático';
      return { providerShort: PROVIDER_SHORT[p], model, dot: s.vscodeModel ? 'ok' : 'neutral' };
    }
    const cfg = s[p];
    const hasKey = Boolean(s.secretStatus[p]) || isLocalUrl(cfg.baseUrl);
    const model = cfg.model || 'escolher modelo';
    return { providerShort: PROVIDER_SHORT[p], model, dot: hasKey && cfg.model ? 'ok' : 'warn' };
  }

  private updateHeader(): void {
    if (!this.initialized) {
      return;
    }
    const kb = this.state.kb;
    this.topbarEl.classList.toggle('no-kb', !kb);
    const nameEl = this.topbarEl.querySelector('#kb-name');
    const metaEl = this.topbarEl.querySelector('#kb-meta');
    const ctx = this.topbarEl.querySelector('#kb-context') as HTMLElement | null;
    if (nameEl && metaEl && ctx) {
      if (kb) {
        ctx.classList.remove('is-empty');
        const name = kb.name || kb.sourceFolderName || 'Wiki';
        nameEl.textContent = name;
        const pageCount = this.state.pages.length;
        metaEl.textContent = `${kb.sourceFolderName || ''} · ${pageCount} ${pageCount === 1 ? 'página' : 'páginas'}`;
        const main = ctx.querySelector('#kb-context-main') as HTMLElement | null;
        main?.setAttribute('title', `Wiki analisada: ${name} — clique para abrir a visão geral`);
        main?.setAttribute('aria-label', `Abrir a visão geral da wiki ${name}`);
      } else {
        ctx.classList.add('is-empty');
        nameEl.textContent = 'Nenhuma wiki aberta';
        metaEl.textContent = 'Clique para escolher ou analisar uma pasta';
        const main = ctx.querySelector('#kb-context-main') as HTMLElement | null;
        main?.setAttribute('title', 'Abrir a biblioteca de wikis');
        main?.setAttribute('aria-label', 'Nenhuma wiki aberta. Abrir a biblioteca de wikis.');
      }
    }

    const pill = this.topbarEl.querySelector('#model-pill') as HTMLElement | null;
    if (pill) {
      const info = this.activeModelName();
      pill.innerHTML = `<span class="pill-dot pill-dot-${info.dot}"></span><span class="pill-provider">${esc(info.providerShort)}</span><span class="pill-model">${esc(info.model)}</span>`;
      pill.title = `Modelo de IA: ${info.providerShort} · ${info.model}. Clique para configurar.`;
      pill.setAttribute('aria-label', `Modelo de IA atual: ${info.providerShort}, ${info.model}. Abrir ajustes.`);
    }

    const hasKb = Boolean(kb);
    const askBtn = this.topbarEl.querySelector('#topbar-ask-btn') as HTMLButtonElement | null;
    if (askBtn) {
      askBtn.disabled = !hasKb || this.state.pages.length === 0;
      askBtn.title = hasKb
        ? this.state.pages.length > 0
          ? 'Perguntar à Wiki (consulta as páginas com citações)'
          : 'Gere a wiki primeiro para poder perguntar'
        : 'Abra uma wiki primeiro';
    }

    const runBtn = this.topbarEl.querySelector('#topbar-run-btn') as HTMLButtonElement | null;
    if (runBtn) {
      const running = this.state.run.status === 'running';
      if (running) {
        runBtn.disabled = false;
        runBtn.className = 'btn btn-sm btn-cancel';
        runBtn.innerHTML = `${icon('stop', 14)}<span class="btn-label">Cancelar</span>`;
        runBtn.title = 'Cancelar a execução em andamento';
        runBtn.setAttribute('aria-label', 'Cancelar execução');
      } else {
        runBtn.disabled = !hasKb;
        runBtn.className = 'btn btn-primary btn-sm';
        runBtn.innerHTML = `${icon('refresh', 14)}<span class="btn-label">Reanalisar</span>`;
        runBtn.title = hasKb ? 'Reanalisar a pasta (reaproveita o que não mudou)' : 'Abra ou gere uma wiki primeiro';
        runBtn.setAttribute('aria-label', 'Reanalisar pasta');
      }
    }

    const editBtn = this.topbarEl.querySelector('#topbar-edit-btn') as HTMLButtonElement | null;
    if (editBtn) {
      const canEdit = hasKb && Boolean(this.state.currentPage || this.state.currentPagePath);
      editBtn.disabled = !canEdit;
      editBtn.title = canEdit ? 'Abrir a página atual no editor do VS Code' : 'Abra uma página na aba Wiki para editar';
    }

    const mobileTitle = this.root.querySelector('#wiki-mobile-title');
    if (mobileTitle) {
      mobileTitle.textContent = this.state.currentPage?.title || '';
    }
  }

  /* -------------------------------- Onboarding ----------------------------- */

  private ingestionDisclosureHtml(): string {
    return `<div class="warn-box ingestion-disclosure" role="note">${icon('info', 16)}<div><strong>Antes de gerar ou reanalisar</strong><p>A extensão lê arquivos de texto e guarda retratos em <code>raw/</code>. O conteúdo incluído e as orientações <code>schema.md</code>/<code>purpose.md</code> podem ser enviados ao provedor configurado; o cache pode evitar chamadas. Segredos comuns são excluídos, mas revise a pasta e as regras de exclusão. Os arquivos originais não são alterados nem executados.</p></div></div>`;
  }

  private renderOnboarding(): void {
    this.onboardingEl.innerHTML = `
      <div class="onboarding-wrap">
        <div class="onboarding-glow" aria-hidden="true"></div>
        <section class="onboarding-card" aria-labelledby="onboarding-title">
          <div class="onboarding-hero">
            <div class="hero-mark">${openllmMark(78)}</div>
            <span class="eyebrow">LLM Wiki para VS Code</span>
            <h1 id="onboarding-title">Sua pasta vira uma <span class="grad-text">wiki viva</span>.</h1>
            <p class="hero-sub">O OpenLLM lê os arquivos da pasta que você escolher, compila o conhecimento em páginas Markdown interligadas por IA e abre um grafo de conexões no estilo Obsidian.</p>
            ${this.ingestionDisclosureHtml()}
            <div class="hero-actions">
              <button type="button" class="btn btn-primary btn-lg" data-action="generate-wiki">${icon('sparkle', 18)}<span>Gerar Wiki da Pasta</span></button>
              <button type="button" class="btn btn-ghost btn-lg" data-action="show-wikis">${icon('folder', 17)}<span>Ver wikis geradas</span></button>
              <button type="button" class="btn btn-ghost btn-lg" data-action="open-settings-from-empty">${icon('settings', 17)}<span>Configurar Modelo de IA</span></button>
            </div>
          </div>
          <div class="onboarding-steps">
            <article class="step-card">
              <span class="step-num">01</span>
              <span class="step-icon">${icon('folder', 20)}</span>
              <h3>Escolha uma pasta</h3>
              <p>Um sistema em código, documentos ou qualquer coleção de arquivos. O OpenLLM detecta o tipo de conteúdo e adapta a análise.</p>
            </article>
            <article class="step-card">
              <span class="step-num">02</span>
              <span class="step-icon">${icon('sparkle', 20)}</span>
              <h3>A IA compila o conhecimento</h3>
              <p>As fontes viram uma camada imutável; a IA analisa em lotes, cruza entidades, conceitos, relações e contradições com progresso visível.</p>
            </article>
            <article class="step-card">
              <span class="step-num">03</span>
              <span class="step-icon">${icon('graph', 20)}</span>
              <h3>Explore a wiki e o grafo</h3>
              <p>Leia páginas interligadas, pergunte à wiki com citações e navegue pelas conexões com zoom, filtros, grupos e forças ajustáveis.</p>
            </article>
          </div>
          <footer class="onboarding-foot">
            <span>Inspirado no padrão LLM Wiki de Andrej Karpathy · arquivos Markdown locais</span>
            <span class="signature">Construído pelo Cérebro Studio</span>
          </footer>
        </section>
      </div>`;
  }

  /* ---------------------------------- Wiki --------------------------------- */

  private renderWiki(): void {
    this.renderWikiSidebar();
    this.renderWikiMain();
  }

  private renderWikiSidebar(): void {
    const activeEl = document.activeElement as HTMLElement | null;
    const wasSearch = activeEl?.id === 'wiki-search';
    this.wikiSidebarEl.innerHTML = `
      <div class="sidebar-top">
        <span class="eyebrow">Páginas</span>
        <span class="sidebar-count">${this.state.pages.length}</span>
      </div>
      <div class="sidebar-search">
        <span class="search-icon">${icon('search', 14)}</span>
        <input type="search" id="wiki-search" placeholder="Buscar título, resumo ou tag..." value="${esc(this.state.wikiQuery)}" autocomplete="off" spellcheck="false" aria-label="Buscar páginas da wiki">
        <button type="button" class="search-clear" id="wiki-search-clear" data-action="clear-wiki-search" aria-label="Limpar busca" title="Limpar busca" ${this.state.wikiQuery ? '' : 'hidden'}>${icon('close', 13)}</button>
      </div>
      <nav class="wiki-page-list" id="wiki-page-list" aria-label="Lista de páginas da wiki"></nav>
      <div class="sidebar-foot">
        <span class="signature">Cérebro Studio</span>
      </div>`;
    this.updateWikiPageList();
    if (wasSearch) {
      const input = this.wikiSidebarEl.querySelector('#wiki-search') as HTMLInputElement | null;
      input?.focus({ preventScroll: true });
    }
  }

  private updateWikiPageList(): void {
    const listEl = this.wikiSidebarEl.querySelector('#wiki-page-list');
    if (!listEl) {
      return;
    }
    listEl.innerHTML = this.wikiGroupsHtml();
    const clear = this.wikiSidebarEl.querySelector('#wiki-search-clear') as HTMLElement | null;
    if (clear) {
      clear.hidden = !this.state.wikiQuery;
    }
  }

  private wikiGroupsHtml(): string {
    const query = normalize(this.state.wikiQuery).trim();
    const terms = query.split(/\s+/).filter(Boolean);
    const searchActive = terms.length > 0;
    const colors = this.state.graphSettings.groupColors;
    const byGroup = new Map<string, WikiPageMeta[]>();
    for (const g of SIDEBAR_GROUPS) {
      byGroup.set(g, []);
    }
    for (const page of this.state.pages) {
      const g = SIDEBAR_GROUPS.includes(page.type) ? page.type : 'other';
      byGroup.get(g)?.push(page);
    }

    const parts: string[] = [];
    let totalMatches = 0;
    for (const group of SIDEBAR_GROUPS) {
      const all = (byGroup.get(group) || []).slice().sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
      if (all.length === 0) {
        continue;
      }
      const matched = searchActive ? all.filter((p) => {
        const hay = normalize(`${p.title} ${p.summary || ''} ${(p.tags || []).join(' ')}`);
        return terms.every((t) => hay.includes(t));
      }) : all;
      if (matched.length === 0) {
        continue;
      }
      totalMatches += matched.length;
      const collapsed = !searchActive && Boolean(this.state.collapsedGroups[group]);
      const color = typeColor(group, colors);
      const label = TYPE_GROUP_LABELS[group] || group;
      const items = matched
        .map((p) => {
          const active = this.state.currentPagePath === p.path;
          return `<button type="button" class="page-item${active ? ' is-active' : ''}" data-action="open-page" data-page-path="${esc(p.path)}" title="${esc(p.summary || p.title)}"${active ? ' aria-current="page"' : ''}>
            <span class="page-item-dot" style="background:${color}"></span>
            <span class="page-item-title">${esc(p.title)}</span>
          </button>`;
        })
        .join('');
      parts.push(`
        <section class="page-group" aria-label="${esc(label)}">
          <button type="button" class="group-head" data-action="toggle-group" data-group="${esc(group)}" aria-expanded="${String(!collapsed)}" title="${collapsed ? 'Expandir' : 'Recolher'} ${esc(label)}">
            <span class="group-chevron${collapsed ? '' : ' is-open'}">${icon('chevron', 13)}</span>
            <span class="dot" style="background:${color}"></span>
            <span class="group-name">${esc(label)}</span>
            <span class="group-count">${searchActive && matched.length !== all.length ? `${matched.length}/${all.length}` : matched.length}</span>
          </button>
          ${collapsed ? '' : `<div class="group-pages">${items}</div>`}
        </section>`);
    }

    if (this.state.pages.length === 0) {
      return `<div class="sidebar-empty"><strong>Nenhuma página ainda</strong><span>Assim que a wiki for gerada, as páginas aparecem aqui organizadas por tipo.</span></div>`;
    }
    if (totalMatches === 0) {
      return `<div class="sidebar-empty"><strong>Nada encontrado</strong><span>Nenhuma página combina com “${esc(this.state.wikiQuery.trim())}”. Tente outras palavras.</span></div>`;
    }
    return parts.join('');
  }

  private renderWikiMain(): void {
    const scroller = this.wikiMainEl;
    const page = this.state.currentPage;
    const previousPath = this.lastRenderedPagePath;
    const prevScroll = page && previousPath === page.path ? scroller.scrollTop : 0;
    const sourceChanges = this.state.sourceChanges || { changedPaths: [], reviewQueued: false, reviewPending: false };
    const pendingChanges = sourceChanges.changedPaths || [];
    const pendingPreview = pendingChanges.slice(0, 5).map((entry) => `<code>${esc(entry)}</code>`).join(' · ');
    const pendingMore = pendingChanges.length > 5 ? `<span class="source-change-more">+${pendingChanges.length - 5}</span>` : '';
    const pendingStatus = sourceChanges.reviewPending
      ? 'Proposta de atualização pronta e pendente de decisão.'
      : sourceChanges.reviewQueued
        ? 'Análise em andamento para montar a proposta de atualização.'
        : 'Mudanças detectadas nas fontes. A wiki atual ainda não foi alterada.';
    const pendingBanner = pendingChanges.length
      ? `<section class="source-change-alert" role="status" aria-live="polite">
          <div class="source-change-head">
            <span class="source-change-badge">⚡ Fontes alteradas</span>
            <strong>${esc(pendingStatus)}</strong>
          </div>
          <p>Arquivos detectados: ${pendingPreview || '<code>alterações detectadas</code>'} ${pendingMore}</p>
          <div class="source-change-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="review-source-changes">${sourceChanges.reviewPending ? 'Reabrir proposta' : 'Revisar alterações'}</button>
            <span class="muted">Sem IA automática: você confirma antes de enviar.</span>
          </div>
        </section>`
      : '';

    if (!this.state.kb) {
      this.wikiMainEl.innerHTML = '';
      return;
    }
    if (!page) {
      if (this.state.currentPagePath) {
        this.wikiMainEl.innerHTML = `
          ${pendingBanner}
          <div class="wiki-state">
            <span class="state-spinner">${icon('spinner', 26, 'spin')}</span>
            <strong>Carregando página…</strong>
            <span>Buscando o conteúdo em Markdown.</span>
          </div>`;
      } else {
        this.wikiMainEl.innerHTML = `
          ${pendingBanner}
          <div class="wiki-state">
            <span class="state-icon">${icon('book', 28)}</span>
            <strong>${this.state.pages.length === 0 ? 'Sua wiki ainda está vazia' : 'Escolha uma página para ler'}</strong>
            <span>${this.state.pages.length === 0 ? 'Use “Reanalisar” para gerar as páginas a partir da pasta.' : 'Selecione uma página na lista ao lado ou abra a visão geral.'}</span>
            ${this.state.pages.length > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-action="open-overview">${icon('book', 14)}<span>Abrir visão geral</span></button>` : ''}
          </div>`;
      }
      this.lastRenderedPagePath = this.state.currentPagePath;
      this.wikiMainEl.scrollTop = 0;
      return;
    }

    const colors = this.state.graphSettings.groupColors;
    const color = typeColor(page.type, colors);
    const label = TYPE_LABELS[page.type] || page.type || 'Página';
    const backlinks: WikiPageMeta[] = [];
    const seen = new Set<string>();
    for (const bp of page.backlinks || []) {
      const meta = this.resolveLink(bp);
      if (meta && !seen.has(meta.path) && meta.path !== page.path) {
        seen.add(meta.path);
        backlinks.push(meta);
      }
    }
    const sources = page.sources || [];
    const words = page.wordCount || 0;
    const wikiAskLauncher = `
      <form class="wiki-ask-launcher" id="wiki-ask-form" aria-label="Perguntar sobre esta wiki">
        <div class="wiki-ask-copy">
          <span class="wiki-ask-icon">${icon('chat', 17)}</span>
          <div>
            <label for="wiki-ask-input">Pergunte à sua wiki</label>
            <p id="wiki-ask-hint">Respostas com links para as páginas usadas como fonte.</p>
          </div>
        </div>
        <div class="wiki-ask-controls">
          <input id="wiki-ask-input" type="text" aria-describedby="wiki-ask-hint" placeholder="Ex.: Como os módulos se conectam?" autocomplete="off">
          <button type="submit" class="btn btn-primary btn-sm" id="wiki-ask-submit" disabled>${icon('send', 14)}<span>Perguntar</span></button>
        </div>
      </form>`;

    const backlinksHtml = backlinks.length
      ? `<div class="backlink-grid">${backlinks
          .map((b) => {
            const c = typeColor(b.type, colors);
            return `<button type="button" class="backlink-card" data-action="open-page" data-page-path="${esc(b.path)}" title="${esc(b.summary || b.title)}">
              <span class="backlink-top"><span class="dot" style="background:${c}"></span><span class="backlink-type">${esc(TYPE_LABELS[b.type] || b.type)}</span></span>
              <span class="backlink-title">${esc(b.title)}</span>
              ${b.summary ? `<span class="backlink-summary">${esc(b.summary)}</span>` : ''}
            </button>`;
          })
          .join('')}</div>`
      : `<p class="backlinks-empty">Nenhuma página aponta para esta ainda. As conexões aparecem aqui conforme a wiki cresce.</p>`;

    const body = page.body || '';
    this.wikiMainEl.innerHTML = `
      ${pendingBanner}
      <article class="page-article">
        ${wikiAskLauncher}
        <header class="page-head">
          <div class="page-kicker">
            <span class="type-badge" style="--badge:${color}"><span class="dot"></span>${esc(label)}</span>
            <span class="page-path" title="${esc(page.path)}">${esc(page.path)}</span>
          </div>
          <h1 class="page-title">${esc(page.title)}</h1>
          ${page.summary ? `<p class="page-summary">${esc(page.summary)}</p>` : ''}
          <div class="page-meta">
            <span>${icon('file', 13)} ${formatNumber(words)} ${words === 1 ? 'palavra' : 'palavras'}</span>
            <span>${icon('link', 13)} ${backlinks.length} ${backlinks.length === 1 ? 'backlink' : 'backlinks'}</span>
            ${sources.length ? `<span>${icon('shield', 13)} ${sources.length} ${sources.length === 1 ? 'fonte' : 'fontes'}</span>` : ''}
            ${page.updated ? `<span>${icon('refresh', 13)} Atualizada em ${esc(formatDateShort(page.updated))}</span>` : ''}
          </div>
          <div class="page-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-action="edit-current-page">${icon('edit', 14)}<span>Editar no VS Code</span></button>
            <button type="button" class="btn btn-sm btn-graph-jump" data-action="view-in-graph" title="Abrir o grafo destacando esta página">${icon('graph', 14)}<span>Ver no grafo</span></button>
          </div>
        </header>
        ${
          sources.length
            ? `<details class="sources-details"><summary>${icon('folder', 14)}<span>Fontes citadas (${sources.length})</span></summary><ul class="sources-list">${sources.map((s) => `<li><code>${esc(s)}</code></li>`).join('')}</ul></details>`
            : ''
        }
        <div class="markdown-body">${body.trim() ? renderMarkdown(stripLeadingTitle(body, page.title)) : '<p class="muted">Esta página ainda não tem conteúdo.</p>'}</div>
        <footer class="backlinks-section" aria-label="Backlinks">
          <div class="backlinks-head">
            <h2>${icon('link', 16)}<span>Backlinks</span></h2>
            <span class="count-pill">${backlinks.length}</span>
          </div>
          ${backlinksHtml}
        </footer>
      </article>`;

    this.lastRenderedPagePath = page.path;
    this.wikiMainEl.scrollTop = prevScroll;
  }

  private openMobileSidebar(): void {
    this.wikiLayoutEl.classList.add('sidebar-open');
    this.wikiScrimEl.hidden = false;
    const first = this.wikiSidebarEl.querySelector('.page-item') as HTMLElement | null;
    first?.focus({ preventScroll: true });
  }

  private closeMobileSidebar(): void {
    this.wikiLayoutEl.classList.remove('sidebar-open');
    this.wikiScrimEl.hidden = true;
  }

  /* ---------------------------------- Ask ---------------------------------- */

  private openAsk(prefill?: string): void {
    if (!this.state.kb) {
      this.showToast('warn', 'Gere ou abra uma wiki antes de perguntar.');
      return;
    }
    if (this.state.pages.length === 0) {
      this.showToast('warn', 'A wiki ainda não tem páginas. Gere a wiki primeiro.');
      return;
    }
    this.askReturnFocus = (document.activeElement as HTMLElement | null) || null;
    if (prefill !== undefined) {
      const q = prefill.trim();
      this.state.ask.question = q;
      if (!this.state.ask.loading && q !== this.state.ask.answeredQuestion) {
        this.state.ask.answer = null;
        this.state.ask.sources = [];
        this.state.ask.savedPath = null;
        this.state.ask.error = null;
      }
    }
    this.state.ask.open = true;
    this.renderAsk();
    window.setTimeout(() => {
      const input = this.root.querySelector('#ask-input') as HTMLTextAreaElement | null;
      if (input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }, 20);
  }

  private prefillAsk(question: string): void {
    this.state.ask.question = question;
    if (!this.state.ask.loading && question.trim() !== this.state.ask.answeredQuestion) {
      this.state.ask.answer = null;
      this.state.ask.sources = [];
      this.state.ask.savedPath = null;
      this.state.ask.error = null;
      this.renderAsk();
    }
    const input = this.root.querySelector('#ask-input') as HTMLTextAreaElement | null;
    if (input) {
      input.value = question;
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
    const submit = this.root.querySelector('#ask-submit') as HTMLButtonElement | null;
    if (submit) {
      submit.disabled = this.state.ask.loading || question.trim().length === 0;
    }
  }

  private closeAsk(restoreFocus = true): void {
    if (!this.state.ask.open && this.askOverlayEl.childElementCount === 0) {
      return;
    }
    this.state.ask.open = false;
    this.renderAsk();
    if (restoreFocus) {
      this.restoreFocus(this.askReturnFocus, this.root.querySelector('#topbar-ask-btn') as HTMLElement | null);
    }
    this.askReturnFocus = null;
  }

  private submitAsk(mode: AskMode = 'wiki'): void {
    const question = (mode === 'code' ? this.state.ask.answeredQuestion || this.state.ask.question : this.state.ask.question).trim();
    if (!question || this.state.ask.loading) {
      return;
    }
    if (mode === 'code') {
      if (this.state.ask.codeSearch !== 'idle') {
        return;
      }
      // A extensão pede autorização antes; a resposta atual fica visível até o carregamento começar.
      this.state.ask.codeSearch = 'requested';
      this.state.ask.codeSearchError = null;
      this.renderAsk();
      window.clearTimeout(this.codeSearchAckTimer);
      this.codeSearchAckTimer = window.setTimeout(() => {
        if (this.state.ask.codeSearch !== 'requested') {
          return;
        }
        this.state.ask.codeSearch = 'idle';
        this.state.ask.codeSearchError =
          'A extensão não respondeu. Se você acabou de instalar ou atualizar o OpenLLM Wiki, recarregue a janela (Ctrl+Shift+P → “Developer: Reload Window”) e tente de novo.';
        this.renderAsk();
      }, 5000);
      postToExtension({ type: 'askWithCode', question });
      return;
    }
    this.state.ask.answeredQuestion = question;
    this.state.ask.loading = true;
    this.state.ask.answer = null;
    this.state.ask.sources = [];
    this.state.ask.savedPath = null;
    this.state.ask.error = null;
    this.state.ask.saving = false;
    this.renderAsk();
    window.setTimeout(() => {
      const input = this.root.querySelector('#ask-input') as HTMLTextAreaElement | null;
      input?.focus({ preventScroll: true });
    }, 20);
    postToExtension({ type: 'ask', question });
  }

  private handleCodeSearchStatus(status: 'received' | 'cancelled' | 'error', error?: string): void {
    window.clearTimeout(this.codeSearchAckTimer);
    const ask = this.state.ask;
    if (status === 'received') {
      if (ask.codeSearch === 'requested') {
        ask.codeSearch = 'awaiting-consent';
      }
    } else {
      ask.codeSearch = 'idle';
      ask.codeSearchError = status === 'error' ? error || 'Não foi possível iniciar a busca nos arquivos.' : null;
      if (status === 'cancelled') {
        this.showToast('info', 'Busca nos arquivos cancelada.');
      }
    }
    this.renderAsk();
  }

  private handleAskPayload(payload: AskResponsePayload): void {
    const current = this.state.ask;
    const isSameQuestion = !current.answeredQuestion || payload.question === current.answeredQuestion;
    if (payload.phase === 'done' || payload.phase === 'error') {
      if (!isSameQuestion) {
        // Resposta de uma pergunta antiga: guarda apenas se não houver nada atual.
        return;
      }
    }
    const wasOpen = current.open;
    const merged: AskUiState = {
      ...current,
      question: current.question || payload.question || '',
      answeredQuestion: payload.question || current.answeredQuestion,
      loading: payload.phase === 'loading',
      answer: payload.phase === 'done' ? payload.answer ?? '' : null,
      sources: payload.phase === 'done' ? payload.sources ?? [] : [],
      savedPath: payload.savedPath !== undefined ? payload.savedPath ?? null : payload.phase === 'done' ? null : current.savedPath,
      error: payload.phase === 'error' ? payload.error || 'Não foi possível responder agora.' : null,
      mode: payload.mode ?? 'wiki',
      coverage: payload.phase === 'done' ? payload.coverage ?? 'unknown' : 'unknown',
      evidence: payload.phase === 'done' ? payload.evidence ?? [] : [],
      integrating: payload.phase === 'done' && payload.savedPath !== undefined ? false : current.integrating && payload.phase !== 'loading',
      integratedPaths: payload.integratedPaths ?? (payload.savedPath !== undefined ? current.integratedPaths : []),
      codeSearch: payload.savedPath !== undefined ? current.codeSearch : 'idle',
      codeSearchError: payload.savedPath !== undefined ? current.codeSearchError : null
    };
    if (payload.savedPath === undefined) {
      window.clearTimeout(this.codeSearchAckTimer);
    }
    if (payload.phase === 'loading') {
      merged.answer = null;
      merged.sources = [];
      merged.savedPath = null;
      merged.saving = current.saving;
    }
    if (payload.savedPath !== undefined) {
      // Confirmação de resposta salva: preserva o conteúdo já exibido.
      merged.answer = current.answer ?? payload.answer ?? null;
      merged.sources = payload.sources ?? current.sources;
      merged.savedPath = payload.savedPath ?? null;
      merged.loading = false;
      merged.saving = false;
      merged.error = null;
      merged.question = current.question || payload.question || '';
      merged.answeredQuestion = current.answeredQuestion || payload.question || '';
      merged.mode = payload.mode ?? current.mode;
      merged.coverage = payload.coverage ?? current.coverage;
      merged.evidence = payload.evidence ?? current.evidence;
    }
    this.state.ask = merged;
    if (wasOpen || payload.savedPath !== undefined) {
      this.renderAsk();
    }
    if (payload.phase === 'done' && !wasOpen) {
      if (payload.savedPath !== undefined) {
        this.showToast('success', 'Resposta salva na wiki.');
      } else {
        this.showToast('info', 'Resposta pronta. Abra “Perguntar” para ver.');
      }
    }
    if (payload.savedPath !== undefined && wasOpen) {
      this.showToast('success', 'Resposta salva na wiki como uma nova página.');
    }
  }

  private saveAnswer(): void {
    const ask = this.state.ask;
    if (!ask.answer || ask.loading || ask.saving || ask.savedPath) {
      return;
    }
    ask.saving = true;
    this.renderAsk();
    postToExtension({
      type: 'saveAnswer',
      question: ask.answeredQuestion || ask.question,
      answer: ask.answer,
      sources: ask.sources.map((s) => s.path)
    });
  }

  private integrateAnswer(): void {
    const ask = this.state.ask;
    if (!ask.answer || ask.loading || ask.integrating || ask.integratedPaths.length) {
      return;
    }
    ask.integrating = true;
    this.renderAsk();
    postToExtension({ type: 'integrateAnswer', question: ask.answeredQuestion || ask.question, answer: ask.answer });
  }

  private codeSearchButtonHtml(variant: 'ghost' | 'primary' | 'cta'): string {
    const state = this.state.ask.codeSearch;
    const busy = state !== 'idle';
    const label = state === 'requested' ? 'Iniciando busca…' : state === 'awaiting-consent' ? 'Aguardando sua autorização…' : 'Buscar nos arquivos do projeto';
    const cls = variant === 'ghost' ? 'btn btn-ghost btn-sm' : variant === 'cta' ? 'btn btn-primary ask-code-cta-btn' : 'btn btn-primary btn-sm';
    return `<button type="button" class="${cls}" data-action="ask-with-code" ${busy ? 'disabled aria-busy="true"' : ''} title="Lê trechos dos arquivos atuais do projeto, sem executar nada, e pede autorização antes de enviar ao provedor">${busy ? icon('spinner', variant === 'cta' ? 16 : 14, 'spin') : icon('search', variant === 'cta' ? 16 : 14)}<span>${label}</span></button>`;
  }

  private codeSearchStatusHtml(): string {
    const ask = this.state.ask;
    if (ask.codeSearchError) {
      return `<div class="ask-code-cta-status ask-code-cta-error" role="alert">${icon('alert', 13)}<span>${esc(ask.codeSearchError)}</span></div>`;
    }
    if (ask.codeSearch === 'awaiting-consent') {
      return `<div class="ask-code-cta-status" role="status" aria-live="polite">${icon('shield', 13)}<span>Confirme na janela do VS Code para iniciar a busca.</span></div>`;
    }
    return '';
  }

  private codeSearchCtaHtml(coverage: AskCoverage | 'error'): string {
    const title = coverage === 'insufficient' ? 'A wiki não tem esta resposta' : coverage === 'error' ? 'Tente buscar direto no projeto' : 'A wiki responde só em parte';
    const text = coverage === 'error'
      ? 'A consulta à wiki falhou, mas a resposta pode estar nos arquivos do projeto.'
      : 'A resposta pode estar nos arquivos do projeto. A busca lê o código e a documentação atuais, sem executar nada, e responde citando <code>arquivo:linha</code>.';
    return `<div class="ask-code-cta" role="note">
        <div class="ask-code-cta-text">${icon('alert', 16)}<div><strong>${esc(title)}</strong><span>${text}</span></div></div>
        ${this.codeSearchButtonHtml('cta')}
        ${this.codeSearchStatusHtml()}
      </div>`;
  }

  private askCoverageHtml(ask: AskUiState): string {
    if (ask.mode === 'wiki' && (ask.coverage === 'partial' || ask.coverage === 'insufficient')) {
      return this.codeSearchCtaHtml(ask.coverage);
    }
    if (ask.mode === 'code') {
      const text = ask.integratedPaths.length || ask.savedPath
        ? 'Descoberta registrada na wiki.'
        : 'Resposta montada a partir dos arquivos do projeto. Revise e use “Integrar na wiki” para colocar esta descoberta nas páginas certas.';
      return `<div class="ask-coverage" role="note">${icon('sparkle', 14)}<span>${esc(text)}</span></div>`;
    }
    return '';
  }

  private askSuggestions(): string[] {
    const fromResult = this.state.run.result?.suggestedQuestions || this.state.result?.suggestedQuestions || [];
    return Array.from(new Set(fromResult.filter((q) => typeof q === 'string' && q.trim().length > 0))).slice(0, 4);
  }

  private renderAsk(): void {
    const ask = this.state.ask;
    if (!ask.open) {
      this.askOverlayEl.innerHTML = '';
      return;
    }
    const suggestions = this.askSuggestions();
    const activeEl = document.activeElement as HTMLElement | null;
    const activeId = activeEl && this.askOverlayEl.contains(activeEl) ? activeEl.id : '';
    const inputWasFocused = activeId === 'ask-input';

    const suggestionsHtml = suggestions.length
      ? `<div class="ask-suggestions"><span class="mini-label">Sugestões</span><div class="chip-row">${suggestions
          .map((q) => `<button type="button" class="suggestion-chip" data-action="fill-ask" data-question="${esc(q)}">${icon('sparkle', 12)}<span>${esc(q)}</span></button>`)
          .join('')}</div></div>`
      : '';

    let answerHtml = '';
    if (ask.loading) {
      answerHtml = ask.mode === 'code'
        ? `<div class="ask-loading" role="status" aria-live="polite"><span class="state-spinner">${icon('spinner', 22, 'spin')}</span><div><strong>Buscando nos arquivos do projeto…</strong><span>Localizando trechos relacionados e as funções que eles chamam, e pedindo uma explicação com <code>arquivo:linha</code>.</span></div></div>`
        : `<div class="ask-loading" role="status" aria-live="polite"><span class="state-spinner">${icon('spinner', 22, 'spin')}</span><div><strong>Consultando a wiki…</strong><span>Buscando páginas relevantes e pedindo uma resposta com citações ao modelo.</span></div></div>`;
    } else if (ask.error) {
      answerHtml = `<div class="ask-error" role="alert">${icon('alert', 18)}<div><strong>Não foi possível responder</strong><span>${esc(ask.error)}</span></div></div>`;
      if (ask.mode === 'wiki' && ask.answeredQuestion) {
        answerHtml += this.codeSearchCtaHtml('error');
      }
    } else if (ask.answer !== null) {
      const sourcesHtml = ask.sources.length
        ? `<div class="ask-sources"><span class="mini-label">Fontes consultadas</span><div class="chip-row">${ask.sources
            .map((s) => `<button type="button" class="source-chip" data-action="open-page" data-page-path="${esc(s.path)}" title="Abrir página">${icon('file', 12)}<span>${esc(s.title)}</span></button>`)
            .join('')}</div></div>`
        : '';
      const busy = ask.saving || ask.integrating;
      const savedHtml = ask.integratedPaths.length
        ? `<div class="saved-note">${icon('check', 14)}<span>Integrada em</span>${ask.integratedPaths
            .map((p) => `<button type="button" class="btn btn-ghost btn-xs" data-action="open-page" data-page-path="${esc(p)}">${esc(p.replace(/^wiki\//, ''))}</button>`)
            .join('')}</div>`
        : ask.savedPath
          ? `<div class="saved-note">${icon('check', 14)}<span>Salva em <code>${esc(ask.savedPath)}</code></span><button type="button" class="btn btn-ghost btn-xs" data-action="open-page" data-page-path="${esc(ask.savedPath)}">Abrir página</button></div>`
          : `<button type="button" class="btn btn-primary btn-sm" id="btn-integrate-answer" data-action="integrate-answer" ${busy ? 'disabled' : ''} title="O modelo indica em quais páginas e seções existentes a resposta deve entrar; você revisa o diff antes de gravar">${ask.integrating ? icon('spinner', 14, 'spin') : icon('book', 14)}<span>${ask.integrating ? 'Preparando prévia…' : 'Integrar na wiki'}</span></button>
             <button type="button" class="btn btn-ghost btn-sm" id="btn-save-answer" data-action="save-answer" ${busy ? 'disabled' : ''} title="Arquiva a resposta como página separada em wiki/queries/">${ask.saving ? icon('spinner', 14, 'spin') : icon('file', 14)}<span>${ask.saving ? 'Salvando…' : 'Salvar como consulta'}</span></button>`;
      const coverageHtml = this.askCoverageHtml(ask);
      const evidenceHtml = ask.mode === 'code' && ask.evidence.length
        ? `<div class="ask-sources"><span class="mini-label">Trechos analisados</span><div class="chip-row">${ask.evidence
            .map((e) => `<span class="source-chip" title="${esc(e.kind)}">${icon('file', 12)}<span>${esc(`${e.path}:${e.startLine}-${e.endLine}`)}</span></span>`)
            .join('')}</div></div>`
        : '';
      const needsCode = ask.coverage === 'partial' || ask.coverage === 'insufficient';
      const codeButton = ask.mode === 'wiki' && !needsCode ? `${this.codeSearchButtonHtml('ghost')}${this.codeSearchStatusHtml()}` : '';
      const footHint = ask.mode === 'code'
        ? `${icon('shield', 12)} Wiki + leitura dos arquivos do projeto (nada foi executado)`
        : `${icon('shield', 12)} Resposta baseada apenas nesta wiki`;
      answerHtml = `
        <div class="ask-answer-wrap">
          ${coverageHtml}
          <div class="ask-answer-head"><span class="mini-label">${ask.mode === 'code' ? 'Resposta com evidências do código' : 'Resposta'}</span><span class="ask-answer-q" title="${esc(ask.answeredQuestion)}">${esc(ask.answeredQuestion)}</span></div>
          <div class="ask-answer markdown-body">${ask.answer.trim() ? renderMarkdown(ask.answer) : '<p class="muted">O modelo não retornou texto.</p>'}</div>
          ${sourcesHtml}
          ${evidenceHtml}
          <div class="ask-answer-actions">
            ${savedHtml}
            ${codeButton}
            <span class="ask-foot-hint">${footHint}</span>
          </div>
        </div>`;
    }

    this.askOverlayEl.innerHTML = `
      <div class="overlay-backdrop ask-backdrop" data-action="ask-backdrop">
        <section class="ask-drawer" role="dialog" aria-modal="true" aria-labelledby="ask-title" tabindex="-1">
          <header class="ask-head">
            <div class="ask-title-wrap">
              <span class="ask-icon">${icon('chat', 18)}</span>
              <div>
                <span class="eyebrow">Consulta</span>
                <h2 id="ask-title">Perguntar à Wiki</h2>
              </div>
            </div>
            <button type="button" class="icon-btn" data-action="close-ask" aria-label="Fechar consulta" title="Fechar (Esc)">${icon('close', 16)}</button>
          </header>
          <div class="ask-body">
            <form id="ask-form" class="ask-form">
              <label class="sr-only" for="ask-input">Sua pergunta sobre a wiki</label>
              <textarea id="ask-input" class="ask-textarea" rows="3" placeholder="Ex.: Quais são os módulos centrais deste sistema e como eles se conectam?" spellcheck="false">${esc(ask.question)}</textarea>
              <div class="ask-form-row">
                <span class="ask-shortcut"><kbd>Ctrl</kbd> + <kbd>Enter</kbd> para perguntar</span>
                <button type="submit" class="btn btn-primary btn-sm" id="ask-submit" ${ask.loading || ask.question.trim().length === 0 ? 'disabled' : ''}>${ask.loading ? icon('spinner', 14, 'spin') : icon('send', 14)}<span>${ask.loading ? 'Consultando…' : 'Perguntar'}</span></button>
              </div>
            </form>
            ${suggestionsHtml}
            <div class="ask-result" aria-live="polite">${answerHtml || `<div class="ask-placeholder">${icon('sparkle', 20)}<span>O modelo vai ler as páginas mais relevantes da wiki e responder com citações <code>[[Página]]</code> clicáveis.</span></div>`}</div>
          </div>
        </section>
      </div>`;

    if (inputWasFocused) {
      const input = this.root.querySelector('#ask-input') as HTMLTextAreaElement | null;
      if (input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
      }
    } else if (!this.askOverlayEl.contains(document.activeElement)) {
      const dialog = this.askOverlayEl.querySelector<HTMLElement>('[role="dialog"]');
      dialog?.focus({ preventScroll: true });
    }
  }

  /* --------------------------------- Resultado ----------------------------- */

  private toggleRunOrCancel(): void {
    if (this.state.run.status === 'running') {
      this.sendAction({ type: 'cancelRun' });
      return;
    }
    this.requestRun(false);
  }

  private requestRun(force: boolean): void {
    if (!this.state.kb) {
      this.showToast('warn', 'Abra ou gere uma wiki antes de reanalisar.');
      return;
    }
    this.sendAction({ type: 'startRun', force });
  }

  private stageIndex(stage: RunState['stage']): number {
    const map: Record<string, number> = { scan: 0, extract: 1, analyze: 2, synthesize: 3, write: 4, graph: 5, done: 6 };
    return map[stage] ?? 0;
  }

  private filteredWikiLibraryItems(): WikiLibraryItem[] {
    const query = normalize(this.wikiLibraryQuery).trim();
    const terms = query.split(/\s+/).filter(Boolean);
    return this.state.library
      .filter((item) => {
        const searchable = normalize([
          item.name,
          item.sourceFolderName,
          item.sourceRoot,
          item.kbPath,
          domainLabel(item.domain)
        ].join(' '));
        return terms.every((term) => searchable.includes(term));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
  }

  private wikiLibraryCardsHtml(): string {
    const items = this.filteredWikiLibraryItems();
    if (items.length === 0) {
      return this.state.library.length === 0
        ? `<div class="wiki-library-empty">${icon('folder', 24)}<h3>Nenhuma wiki gerada ainda</h3><p>Escolha uma pasta para gerar a primeira wiki.</p></div>`
        : `<div class="wiki-library-empty">${icon('search', 24)}<h3>Nenhuma wiki corresponde à busca</h3><p>Tente outro nome de projeto, caminho ou tipo.</p><button type="button" class="btn btn-ghost btn-sm" data-action="clear-wiki-library-search">${icon('close', 14)}<span>Limpar busca</span></button></div>`;
    }
    return items.map((item) => {
          const itemPath = item.kbPath.replace(/\\/g, '/').toLowerCase();
          const jobs = this.state.queue.filter((job) => job.kbPath.replace(/\\/g, '/').toLowerCase() === itemPath);
          const activity = jobs.slice().reverse().find((job) => job.status === 'running')
            || jobs.slice().reverse().find((job) => job.status === 'queued')
            || jobs[jobs.length - 1];
          const activityState = activity?.status || 'idle';
              const availability = item.availability || 'unknown';
              const missing = availability === 'missing' || availability === 'invalid' || availability === 'unavailable';
              const visibleState = missing ? availability : availability === 'unknown' ? 'unknown' : activityState;
          const statusText: Record<string, string> = {
            idle: 'Disponível',
            queued: 'Na fila',
            running: 'Gerando',
            done: 'Concluída',
            error: 'Falhou',
                cancelled: 'Cancelada',
                missing: 'Pasta ausente',
                invalid: 'Wiki inválida',
                unavailable: 'Sem acesso',
                unknown: 'Verificando'
          };
          const progress = Math.max(0, Math.min(100, Math.round(activity?.percent || 0)));
              const availabilityMessage: Record<string, string> = {
                missing: 'A pasta foi movida ou não existe mais.',
                invalid: 'A pasta existe, mas não contém uma wiki válida.',
                unavailable: 'Não foi possível verificar as permissões desta pasta.',
                unknown: 'Atualize a lista para verificar a pasta.'
              };
              const activityHtml = missing || availability === 'unknown'
                ? `<p class="wiki-library-activity-copy is-error">${availabilityMessage[availability]}</p>`
                : activityState === 'running'
            ? `<div class="wiki-library-progress">
                 <div class="wiki-library-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}" aria-label="Progresso da geração de ${esc(item.name)}"><span style="width:${progress}%"></span></div>
                 <span>${progress}%</span>
               </div><p class="wiki-library-activity-copy">${esc(activity?.stageLabel || activity?.message || 'Gerando wiki')}</p>`
            : activityState === 'queued'
              ? `<p class="wiki-library-activity-copy">${esc(activity?.message || 'Aguardando na fila de geração')}</p>`
              : activityState === 'error'
                ? `<p class="wiki-library-activity-copy is-error" title="${esc(activity?.error || activity?.message || '')}">${esc(activity?.error || activity?.message || 'A geração falhou')}</p>`
                : `<p class="wiki-library-activity-copy">${activityState === 'done' ? 'Última geração concluída' : activityState === 'cancelled' ? 'Última geração cancelada' : `Atualizada em ${esc(formatDateShort(item.updatedAt))}`}</p>`;
          return `
            <article class="wiki-library-card">
              <div class="wiki-library-icon">${icon('book', 18)}</div>
              <div class="wiki-library-main">
                <div class="wiki-library-title-row">
                  <h3>${esc(item.name)}</h3>
                  <span class="wiki-library-status is-${visibleState}"><span class="wiki-library-status-dot"></span>${statusText[visibleState]}</span>
                </div>
                <p>${esc(item.sourceFolderName)} · ${formatNumber(item.pageCount)} ${item.pageCount === 1 ? 'página' : 'páginas'} · ${esc(domainLabel(item.domain))}</p>
                <code title="${esc(item.kbPath)}">${esc(item.kbPath)}</code>
                <div class="wiki-library-activity">${activityHtml}</div>
              </div>
              <div class="wiki-library-actions">
                <button type="button" class="btn btn-primary btn-sm" data-action="open-library-item" data-kb-path="${esc(item.kbPath)}" ${item.availability && item.availability !== 'available' ? 'disabled' : ''}>${icon('book', 14)}<span>Abrir wiki</span></button>
                <button type="button" class="icon-btn" data-action="open-library-folder" data-kb-path="${esc(item.kbPath)}" aria-label="Abrir pasta de ${esc(item.name)}" title="Mostrar pasta no Explorador de Arquivos" ${item.availability === 'missing' ? 'disabled' : ''}>${icon('folder', 15)}</button>
                <button type="button" class="btn btn-ghost btn-sm" data-action="remove-library-item" data-kb-path="${esc(item.kbPath)}" title="Remove somente esta referência; os arquivos da wiki permanecem intactos">${icon('close', 13)}<span>Remover da lista</span></button>
              </div>
            </article>`;
        }).join('');
  }

  private updateWikiLibraryResults(): void {
    const list = this.viewWikisEl.querySelector<HTMLElement>('#wiki-library-list');
    if (list) {
      list.innerHTML = this.wikiLibraryCardsHtml();
    }
    const count = this.viewWikisEl.querySelector<HTMLElement>('#wiki-library-results');
    if (count) {
      const visible = this.filteredWikiLibraryItems().length;
      const total = this.state.library.length;
      count.textContent = this.wikiLibraryQuery.trim()
        ? `Exibindo ${formatNumber(visible)} de ${formatNumber(total)} wikis`
        : `${formatNumber(total)} ${total === 1 ? 'wiki disponível' : 'wikis disponíveis'}`;
    }
    const clear = this.viewWikisEl.querySelector<HTMLButtonElement>('#wiki-library-clear');
    if (clear) {
      clear.hidden = !this.wikiLibraryQuery;
    }
  }

  private renderWikis(): void {
    const items = this.state.library;
    const runningCount = this.state.queue.filter((item) => item.status === 'running').length;
    const queuedCount = this.state.queue.filter((item) => item.status === 'queued').length;
    const totalPages = items.reduce((total, item) => total + Math.max(0, item.pageCount), 0);
    const previousScroller = this.viewWikisEl.querySelector('.settings-scroll') as HTMLElement | null;
    const previousScrollTop = previousScroller?.scrollTop ?? 0;
    const searchWasFocused = document.activeElement?.id === 'wiki-library-search';
    const selectionStart = searchWasFocused ? (document.activeElement as HTMLInputElement).selectionStart : null;
    const selectionEnd = searchWasFocused ? (document.activeElement as HTMLInputElement).selectionEnd : null;
    this.viewWikisEl.innerHTML = `
      <div class="settings-scroll">
        <div class="settings-head">
          <span class="eyebrow">Biblioteca</span>
          <h1>Wikis geradas</h1>
          <p class="settings-sub">Todas as wikis encontradas e abertas neste VS Code ficam disponíveis aqui.</p>
        </div>
        <div class="wiki-library-toolbar">
          <div class="wiki-library-search">
            <label class="sr-only" for="wiki-library-search">Buscar wikis por projeto, caminho ou tipo</label>
            <span class="search-icon">${icon('search', 14)}</span>
            <input id="wiki-library-search" type="search" value="${esc(this.wikiLibraryQuery)}" placeholder="Buscar por projeto, caminho ou tipo..." autocomplete="off">
            <button type="button" class="search-clear" id="wiki-library-clear" data-action="clear-wiki-library-search" aria-label="Limpar busca de wikis" title="Limpar busca" ${this.wikiLibraryQuery ? '' : 'hidden'}>${icon('close', 13)}</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-action="refresh-wiki-library" title="Procurar wikis novas sem alterar as existentes">${icon('refresh', 14)}<span>Atualizar lista</span></button>
        </div>
        <p class="wiki-library-results" id="wiki-library-results" aria-live="polite"></p>
        <section class="wiki-library-overview" aria-label="Resumo da biblioteca">
          <div class="wiki-library-stat"><span class="mini-label">Wikis</span><strong>${formatNumber(items.length)}</strong></div>
          <div class="wiki-library-stat"><span class="mini-label">Páginas</span><strong>${formatNumber(totalPages)}</strong></div>
          <div class="wiki-library-stat"><span class="mini-label">Em andamento</span><strong>${formatNumber(runningCount)}</strong></div>
          <div class="wiki-library-stat"><span class="mini-label">Na fila</span><strong>${formatNumber(queuedCount)}</strong></div>
        </section>
        <section class="wiki-library-list" id="wiki-library-list" aria-label="Lista de wikis">${this.wikiLibraryCardsHtml()}</section>
      </div>`;
    const scroller = this.viewWikisEl.querySelector('.settings-scroll') as HTMLElement | null;
    if (scroller) {
      scroller.scrollTop = previousScrollTop;
    }
    if (searchWasFocused) {
      const search = this.viewWikisEl.querySelector<HTMLInputElement>('#wiki-library-search');
      search?.focus({ preventScroll: true });
      if (search && selectionStart !== null && selectionEnd !== null) {
        search.setSelectionRange(selectionStart, selectionEnd);
      }
    }
    this.updateWikiLibraryResults();
  }

  private renderResult(): void {
    const view = this.viewResultEl;
    const previousScroller = view.querySelector('.result-scroll') as HTMLElement | null;
    const prevScroll = previousScroller?.scrollTop ?? 0;
    const previousActiveId = (document.activeElement as HTMLElement | null)?.id || '';
    const run = this.state.run;
    const result = run.result || this.state.result;
    const queuedItem = this.state.queue.find((item) => item.status === 'running') ??
      this.state.queue.find((item) => item.status === 'queued');
    const statusKey = `${run.id}:${run.status}:${run.stage}`;
    const statusChanged = this.lastResultStatusKey !== statusKey;
    this.lastResultStatusKey = statusKey;

    let html = '';
    if (run.status === 'running') {
      html = this.runningResultHtml(run);
    } else if (queuedItem) {
      html = this.queuedResultHtml(queuedItem);
    } else if (run.status === 'done' && result) {
      html = this.doneResultHtml(result);
    } else if (run.status === 'error') {
      html = this.errorResultHtml(run.error || 'A execução não pôde ser concluída.');
    } else if (run.status === 'cancelled') {
      html = this.cancelledResultHtml();
    } else {
      html = this.idleResultHtml();
    }
    view.innerHTML = html;

    const scroller = view.querySelector('.result-scroll') as HTMLElement | null;
    if (scroller) {
      scroller.scrollTop = statusChanged ? 0 : prevScroll;
    }
    if (previousActiveId) {
      const again = view.querySelector(`#${CSS.escape(previousActiveId)}`) as HTMLElement | null;
      again?.focus({ preventScroll: true });
    }
    if (run.status === 'running') {
      const log = view.querySelector('#run-log') as HTMLElement | null;
      if (log) {
        log.scrollTop = log.scrollHeight;
      }
    }
  }

  private runningResultHtml(run: RunState): string {
    const percent = Math.max(0, Math.min(100, Math.round(run.percent || 0)));
    const current = this.stageIndex(run.stage);
    const batches = run.batches || { total: 0, current: 0, cached: 0, analyzed: 0 };
    const logs = (run.logs || []).slice(-60);
    const stepItems = RESULT_STAGES.map((s, i) => {
      const stateCls = i < current ? 'is-done' : i === current ? 'is-active' : '';
      const bullet = i < current ? icon('check', 12) : i === current ? icon('spinner', 12, 'spin') : '';
      return `<li class="stage-step ${stateCls}"><span class="step-bullet">${bullet}</span><div class="stage-text"><strong>${esc(s.title)}</strong><span>${esc(s.desc)}</span></div></li>`;
    }).join('');
    const logLines = logs.length
      ? logs
          .map((entry) => {
            const level = entry.level || 'info';
            return `<div class="log-line log-${esc(level)}"><span class="log-time">${esc(formatTime(entry.time))}</span><span class="log-dot"></span><span class="log-msg">${esc(entry.message)}</span></div>`;
          })
          .join('')
      : `<div class="log-line log-info"><span class="log-time">${esc(formatTime(run.startedAt || new Date().toISOString()))}</span><span class="log-dot"></span><span class="log-msg">Preparando a execução…</span></div>`;
    return `
      <div class="result-scroll">
        <div class="result-hero is-running">
          <span class="eyebrow">Ingestão em andamento</span>
          <h1>Construindo sua wiki<span class="dots-anim" aria-hidden="true">…</span></h1>
          <p class="result-sub" id="run-message" aria-live="polite">${esc(run.message || 'Preparando a análise…')}</p>
          <div class="progress-row">
            <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-label="Progresso da geração da wiki"><div class="progress-fill" style="width:${percent}%"></div></div>
            <span class="progress-pct">${percent}%</span>
          </div>
          <div class="progress-meta">
            <span class="stage-pill">${esc(run.stageLabel || 'Em andamento')}</span>
            ${batches.total > 0 ? `<span class="meta-chip">Lote ${Math.min(batches.current || 0, batches.total)} de ${batches.total}</span><span class="meta-chip">${batches.cached} do cache</span><span class="meta-chip">${batches.analyzed} analisados</span>` : ''}
            <button type="button" class="btn btn-ghost btn-sm btn-danger-ghost" id="btn-cancel-run" data-action="cancel-run">${icon('stop', 13)}<span>Cancelar</span></button>
          </div>
        </div>
        ${this.generationQueueHtml()}
        <ol class="stage-steps" aria-label="Etapas da geração">${stepItems}</ol>
        <div class="run-log-wrap">
          <div class="run-log-head"><span class="mini-label">Registro</span><span class="muted">Últimas ${logs.length} entradas</span></div>
          <div class="run-log" id="run-log" role="log" aria-live="polite" aria-label="Registro da execução">${logLines}</div>
        </div>
      </div>`;
  }

  private queuedResultHtml(item: GenerationQueueItem): string {
    const isQueued = item.status === 'queued';
    const percent = Math.max(0, Math.min(100, Math.round(item.percent || 0)));
    const message = item.message || (isQueued ? 'A geração começará assim que chegar sua vez.' : 'Preparando as fontes para análise.');
    const cancel = isQueued
      ? `<button type="button" class="btn btn-ghost btn-sm btn-danger-ghost" data-action="cancel-queued-run" data-queue-id="${esc(item.id)}">${icon('close', 13)}<span>Remover da fila</span></button>`
      : '';
    return `
      <div class="result-scroll">
        <div class="result-hero is-running">
          <span class="eyebrow">${isQueued ? 'Na fila de geração' : 'Preparando a geração'}</span>
          <h1>${isQueued ? 'Sua wiki está na fila' : 'Preparando sua wiki'}<span class="dots-anim" aria-hidden="true">…</span></h1>
          <p class="result-sub" aria-live="polite">${esc(message)}</p>
          <div class="progress-row">
            <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-label="Progresso da preparação da wiki"><div class="progress-fill" style="width:${percent}%"></div></div>
            <span class="progress-pct">${percent}%</span>
          </div>
          <div class="progress-meta">
            <span class="stage-pill">${esc(item.stageLabel || (isQueued ? 'Na fila' : 'Preparando'))}</span>
            ${cancel}
          </div>
        </div>
        ${this.generationQueueHtml()}
      </div>`;
  }

  private generationQueueHtml(): string {
    const items = (this.state.queue || []).slice(-8).reverse();
    const running = this.state.queue.filter((item) => item.status === 'running').length;
    const queued = this.state.queue.filter((item) => item.status === 'queued').length;
    const rows = items.map((item) => {
      const stateLabel = item.status === 'running'
        ? `${esc(item.stageLabel)} · ${Math.round(item.percent)}%`
        : item.status === 'queued'
          ? 'Aguardando vez'
          : item.status === 'done'
            ? 'Concluída'
            : item.status === 'cancelled'
              ? 'Cancelada'
              : item.error ? esc(item.error) : 'Falhou';
      const statusIcon = item.status === 'running'
        ? icon('spinner', 14, 'spin')
        : item.status === 'queued'
          ? icon('info', 14)
          : item.status === 'done'
            ? icon('check', 14)
            : item.status === 'cancelled'
              ? icon('close', 14)
              : icon('alert', 14);
      const cancel = item.status === 'queued'
        ? `<button type="button" class="icon-btn icon-btn-sm" data-action="cancel-queued-run" data-queue-id="${esc(item.id)}" aria-label="Remover ${esc(item.name)} da fila" title="Remover da fila">${icon('close', 13)}</button>`
        : '';
      return `<li class="generation-queue-item is-${item.status}">
        <span class="queue-spinner" aria-hidden="true">${statusIcon}</span>
        <div class="queue-item-copy"><strong>${esc(item.name)}</strong><span>${stateLabel}</span></div>
        ${cancel}
      </li>`;
    }).join('');
    const queueLabel = `${running} em execução · ${queued} aguardando`;
    return `<section class="generation-queue" aria-label="Fila de geração" aria-live="polite">
      <div class="generation-queue-head">
        <span class="mini-label">Fila de geração</span>
        <span class="queue-count">${queueLabel}</span>
        <button type="button" class="btn btn-ghost btn-xs" data-action="queue-run" ${this.state.kb ? '' : 'disabled'} title="Adicionar uma reanálise da wiki atual ao fim da fila">${icon('plus', 12)}<span>Enfileirar reanálise</span></button>
      </div>
      ${items.length ? `<ol class="generation-queue-list">${rows}</ol>` : '<p class="queue-empty">Nenhuma geração na fila.</p>'}
    </section>`;
  }

  private primaryMetricsHtml(result: RunResult): string {
    const counts = result.counts || { overview: 0, sources: 0, entities: 0, concepts: 0, synthesis: 0, queries: 0 };
    return `
      <div class="metrics-grid">
        <div class="metric-card">
          <span class="metric-label">Páginas na wiki</span>
          <strong class="metric-value">${formatNumber(result.pagesTotal)}</strong>
          <span class="metric-sub">${counts.sources} fontes · ${counts.entities} entidades · ${counts.concepts} conceitos · ${counts.synthesis} sínteses${counts.queries ? ` · ${counts.queries} perguntas` : ''}</span>
        </div>
        <div class="metric-card">
          <span class="metric-label">Conexões</span>
          <strong class="metric-value">${formatNumber(result.links)}</strong>
          <span class="metric-sub">${result.orphans} ${result.orphans === 1 ? 'órfão' : 'órfãos'} · ${result.topHubs.length} ${result.topHubs.length === 1 ? 'hub em destaque' : 'hubs em destaque'}</span>
        </div>
        <div class="metric-card">
          <span class="metric-label">Fontes incluídas</span>
          <strong class="metric-value">${formatNumber(result.filesIncluded)}</strong>
          <span class="metric-sub">de ${formatNumber(result.filesScanned)} encontradas · ${formatNumber(result.filesSkipped)} ignoradas</span>
        </div>
        <div class="metric-card">
          <span class="metric-label">Lotes do cache</span>
          <strong class="metric-value">${result.batchesCached}<span class="metric-of">/${result.batchesTotal}</span></strong>
          <span class="metric-sub">${formatNumber(result.filesCached)} arquivos reaproveitados · ${formatNumber(result.filesAnalyzed)} analisados</span>
        </div>
      </div>`;
  }

  private findingsCardHtml(result: RunResult): string {
    const findings = result.keyFindings || [];
    return `
      <section class="report-card">
        <div class="report-card-head"><h2>${icon('sparkle', 16)}<span>Principais descobertas</span></h2></div>
        ${
          findings.length
            ? `<ul class="finding-list">${findings.map((f) => `<li><span class="finding-bullet"></span><span>${esc(f)}</span></li>`).join('')}</ul>`
            : `<p class="muted">O modelo não destacou descobertas individuais nesta execução. Abra a visão geral para ler a síntese completa.</p>`
        }
      </section>`;
  }

  private hubsCardHtml(result: RunResult, colors: Record<string, string>): string {
    const hubs = (result.topHubs || []).slice(0, 6);
    const max = Math.max(1, ...hubs.map((h) => h.degree || 0));
    return `
      <section class="report-card">
        <div class="report-card-head"><h2>${icon('graph', 16)}<span>Conexões mais fortes</span></h2></div>
        ${
          hubs.length
            ? `<div class="hub-list">${hubs
                .map((h, i) => {
                  const c = typeColor(h.type, colors);
                  return `<button type="button" class="hub-row" data-action="open-hub" data-title="${esc(h.title)}" title="Abrir ${esc(h.title)}">
                    <span class="hub-rank">${i + 1}</span>
                    <span class="hub-main">
                      <span class="hub-title"><span class="dot" style="background:${c}"></span><span>${esc(h.title)}</span></span>
                      <span class="hub-bar"><span class="hub-bar-fill" style="width:${Math.max(8, Math.round(((h.degree || 0) / max) * 100))}%;background:${c}"></span></span>
                    </span>
                    <span class="hub-degree">${h.degree}<small>conexões</small></span>
                  </button>`;
                })
                .join('')}</div>`
            : `<p class="muted">Ainda não há conexões suficientes para destacar hubs.</p>`
        }
      </section>`;
  }

  private doneResultHtml(result: RunResult): string {
    const colors = this.state.graphSettings.groupColors;
    const reused = Boolean(result.reused);
    const title = reused ? 'Wiki já está atualizada' : 'Wiki pronta';
    const warnings: string[] = [];
    if (result.warnings && result.warnings.length) {
      for (const w of result.warnings.slice(0, 6)) {
        warnings.push(w);
      }
    }
    if (result.skippedReasons && result.skippedReasons.length) {
      const reasonLabels: Record<string, string> = {
        binary: 'binários',
        'too-large': 'grandes demais',
        excluded: 'excluídos por regra',
        lockfile: 'arquivos de lock',
        minified: 'minificados',
        secret: 'arquivos de segredo protegidos',
        'limit-files': 'acima do limite de arquivos',
        'limit-chars': 'acima do limite de caracteres',
        unreadable: 'ilegíveis',
        symlink: 'links simbólicos'
      };
      warnings.push(
        `Arquivos ignorados: ${result.skippedReasons
          .map((r) => `${reasonLabels[r.reason] || r.reason} (${r.count})`)
          .join(' · ')}.`
      );
    }
    const suggestions = (result.suggestedQuestions || []).slice(0, 5);
    const risks = result.risks || [];
    const questions = result.openQuestions || [];
    return `
      <div class="result-scroll">
        <div class="result-hero">
          <div class="result-hero-top">
            <span class="result-seal">${icon('check', 20)}</span>
            <div>
              <span class="eyebrow">Resultado final</span>
              <h1>${esc(title)}</h1>
              <p class="result-sub">${esc(result.folderName)} · ${esc(domainLabel(result.domain))} · ${esc(PROVIDER_SHORT[result.provider] || result.provider)}${result.model ? ` (${esc(result.model)})` : ''} · ${esc(formatDuration(result.durationMs))}</p>
            </div>
          </div>
          <div class="result-hero-actions">
            <button type="button" class="btn btn-primary" data-action="go-graph">${icon('graph', 16)}<span>Explorar grafo</span></button>
            <button type="button" class="btn btn-ghost" data-action="open-overview">${icon('book', 15)}<span>Ler visão geral</span></button>
          </div>
        </div>
        ${this.primaryMetricsHtml(result)}
        <div class="report-grid">
          ${this.findingsCardHtml(result)}
          ${this.hubsCardHtml(result, colors)}
        </div>
        <div class="report-grid">
          <section class="report-card">
            <div class="report-card-head"><h2>${icon('alert', 16)}<span>Riscos e lacunas</span></h2></div>
            ${
              risks.length
                ? `<ul class="plain-list">${risks.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`
                : `<p class="muted">Nenhum risco destacado pelo modelo nesta execução.</p>`
            }
          </section>
          <section class="report-card">
            <div class="report-card-head"><h2>${icon('chat', 16)}<span>Perguntas abertas</span></h2></div>
            ${
              questions.length
                ? `<ul class="plain-list">${questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ul>`
                : `<p class="muted">Nenhuma pergunta em aberto registrada.</p>`
            }
          </section>
        </div>
        ${
          suggestions.length
            ? `<section class="report-card suggestions-card">
                <div class="report-card-head"><h2>${icon('sparkle', 16)}<span>Pergunte à wiki</span></h2></div>
                <div class="chip-row">${suggestions
                  .map((q) => `<button type="button" class="suggestion-chip" data-action="ask-from-chip" data-question="${esc(q)}">${icon('chat', 12)}<span>${esc(q)}</span></button>`)
                  .join('')}</div>
              </section>`
            : ''
        }
        ${
          warnings.length
            ? `<div class="warn-box">${icon('info', 16)}<div><strong>Limites e avisos desta execução</strong><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div></div>`
            : ''
        }
        ${this.ingestionDisclosureHtml()}
        <div class="result-footer">
          <div class="result-footer-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-action="retry-run">${icon('refresh', 14)}<span>Reanalisar (incremental)</span></button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="force-run" title="Ignora o cache e chama o modelo novamente para todos os lotes">${icon('reset', 14)}<span>Regerar tudo</span></button>
          </div>
          <span class="result-origin">${esc(result.sourceRoot || '')}</span>
        </div>
      </div>`;
  }

  private idleResultHtml(): string {
    const hasKb = Boolean(this.state.kb);
    return `
      <div class="result-scroll">
        <div class="empty-hero">
          <span class="empty-icon">${icon('sparkle', 26)}</span>
          <h1>${hasKb ? 'Pronto para gerar conhecimento' : 'Sua wiki começa aqui'}</h1>
          <p>${hasKb ? 'Reanalise a pasta para acompanhar cada etapa: varredura, análise por lotes, síntese, páginas e grafo.' : 'Escolha uma pasta para começar. Esta tela acompanha as etapas, a fila e o resultado final em tempo real.'}</p>
          ${
            hasKb
              ? `<button type="button" class="btn btn-primary" data-action="retry-run">${icon('play', 15)}<span>Reanalisar pasta</span></button>`
              : `<button type="button" class="btn btn-primary" data-action="generate-wiki">${icon('sparkle', 16)}<span>Escolher pasta e gerar Wiki</span></button>`
          }
          ${this.ingestionDisclosureHtml()}
        </div>
      </div>`;
  }

  private errorResultHtml(message: string): string {
    return `
      <div class="result-scroll">
        <div class="state-hero is-error" role="alert">
          <span class="state-hero-icon">${icon('alert', 26)}</span>
          <span class="eyebrow">Algo saiu do caminho</span>
          <h1>Não foi possível gerar a wiki</h1>
          <p class="state-hero-msg">${esc(message)}</p>
          <div class="state-tips">
            <strong>O que verificar</strong>
            <ul>
              <li>O provedor de IA e o nome do modelo estão configurados em <em>Ajustes</em>?</li>
              <li>A chave de API está salva (ou o servidor local, como Ollama, está no ar)?</li>
              <li>O limite de uso ou a cota do modelo não foi atingido?</li>
            </ul>
            <p class="muted">Nada da sua pasta original foi alterado. Os lotes já analisados permanecem no cache para a próxima tentativa.</p>
          </div>
          ${this.ingestionDisclosureHtml()}
          <div class="state-actions">
            <button type="button" class="btn btn-primary" data-action="retry-run">${icon('refresh', 15)}<span>Tentar novamente</span></button>
            <button type="button" class="btn btn-ghost" data-action="open-settings">${icon('settings', 15)}<span>Configurar modelo</span></button>
          </div>
        </div>
      </div>`;
  }

  private cancelledResultHtml(): string {
    return `
      <div class="result-scroll">
        <div class="state-hero">
          <span class="state-hero-icon">${icon('stop', 24)}</span>
          <span class="eyebrow">Execução interrompida</span>
          <h1>Execução cancelada</h1>
          <p class="state-hero-msg">Nada foi perdido: os lotes já analisados ficaram guardados no cache e a wiki existente continua intacta.</p>
          ${this.ingestionDisclosureHtml()}
          <div class="state-actions">
            <button type="button" class="btn btn-primary" data-action="retry-run">${icon('play', 15)}<span>Retomar análise</span></button>
          </div>
        </div>
      </div>`;
  }

  /* -------------------------- Overlay de resultado ------------------------- */

  private showResultOverlay(result: RunResult): void {
    this.overlayReturnFocus = (document.activeElement as HTMLElement | null) || null;
    this.state.overlayResult = result;
    this.renderResultOverlay();
    window.setTimeout(() => {
      const primary = this.resultOverlayEl.querySelector('#overlay-explore-btn') as HTMLElement | null;
      primary?.focus({ preventScroll: true });
    }, 30);
  }

  private closeResultOverlay(action: 'explore' | 'report'): void {
    const wasOpen = this.state.overlayResult !== null;
    this.state.overlayResult = null;
    this.renderResultOverlay();
    if (!wasOpen) {
      return;
    }
    if (action === 'report') {
      this.setTab('result', { focusTab: true });
    } else {
      const canvas = this.viewGraphEl.querySelector('.graph-canvas') as HTMLElement | null;
      canvas?.focus({ preventScroll: true });
    }
  }

  private renderResultOverlay(): void {
    const result = this.state.overlayResult;
    if (!result) {
      this.resultOverlayEl.innerHTML = '';
      return;
    }
    const reused = Boolean(result.reused);
    const counts = result.counts || { overview: 0, sources: 0, entities: 0, concepts: 0, synthesis: 0, queries: 0 };
    const findings = (result.keyFindings || []).slice(0, 4);
    const hubs = (result.topHubs || []).slice(0, 4);
    const colors = this.state.graphSettings.groupColors;
    const findingsHtml = findings.length
      ? `<div class="overlay-block"><span class="mini-label">O que mais importa</span><ul class="overlay-findings">${findings.map((f) => `<li><span class="finding-bullet"></span><span>${esc(f)}</span></li>`).join('')}</ul></div>`
      : hubs.length
        ? `<div class="overlay-block"><span class="mini-label">Conexões em destaque</span><div class="chip-row">${hubs.map((h) => `<span class="overlay-hub-chip"><span class="dot" style="background:${typeColor(h.type, colors)}"></span>${esc(h.title)}</span>`).join('')}</div></div>`
        : `<div class="overlay-block"><span class="mini-label">Tudo pronto</span><p class="muted">Abra o grafo para explorar as ${formatNumber(result.pagesTotal)} páginas e ${formatNumber(result.links)} conexões.</p></div>`;
    this.resultOverlayEl.innerHTML = `
      <div class="overlay-backdrop result-backdrop" data-action="result-backdrop">
        <section class="result-card" role="dialog" aria-modal="true" aria-labelledby="result-card-title" tabindex="-1">
          <button type="button" class="icon-btn result-close" data-action="overlay-close" aria-label="Fechar resumo" title="Fechar (Esc)">${icon('close', 16)}</button>
          <div class="result-card-head">
            <span class="result-seal">${icon('check', 20)}</span>
            <div>
              <span class="eyebrow">Resultado final</span>
              <h2 id="result-card-title">${reused ? 'Sua wiki já está em dia' : 'Sua wiki está pronta'}</h2>
              <p class="result-card-sub">${esc(result.folderName)} · ${esc(domainLabel(result.domain))} · ${esc(formatDuration(result.durationMs))}</p>
            </div>
          </div>
          <div class="result-card-stats" aria-label="Resumo em números">
            <div class="mini-stat"><strong>${formatNumber(result.pagesTotal)}</strong><span>páginas</span></div>
            <div class="mini-stat"><strong>${formatNumber(result.links)}</strong><span>conexões</span></div>
            <div class="mini-stat"><strong>${formatNumber(counts.entities)}</strong><span>entidades</span></div>
            <div class="mini-stat"><strong>${formatNumber(counts.concepts)}</strong><span>conceitos</span></div>
            <div class="mini-stat"><strong>${formatNumber(result.orphans)}</strong><span>órfãos</span></div>
          </div>
          ${findingsHtml}
          <div class="result-card-actions">
            <button type="button" class="btn btn-primary btn-lg" id="overlay-explore-btn" data-action="overlay-explore">${icon('graph', 18)}<span>Explorar o grafo</span></button>
            <button type="button" class="btn btn-ghost btn-lg" data-action="overlay-report">${icon('book', 17)}<span>Ver relatório completo</span></button>
          </div>
          <p class="result-card-hint">O grafo já está aberto atrás deste cartão. Pressione <kbd>Esc</kbd> para fechar e explorar as conexões.</p>
        </section>
      </div>`;
  }

  /* ---------------------------------- Lint --------------------------------- */

  private handleLint(report: LintReport): void {
    this.lintReturnFocus = (document.activeElement as HTMLElement | null) || null;
    this.state.lint = report;
    this.renderLintOverlay();
    window.setTimeout(() => {
      const card = this.lintOverlayEl.querySelector<HTMLElement>('[role="dialog"]');
      card?.focus({ preventScroll: true });
    }, 20);
  }

  private closeLint(restoreFocus = true): void {
    if (this.state.updateDiff) {
      this.closeUpdateDiff(restoreFocus);
      return;
    }
    if (this.state.semanticReview) {
      this.closeSemanticReview(restoreFocus);
      return;
    }
    if (!this.state.lint) {
      this.lintOverlayEl.innerHTML = '';
      return;
    }
    this.state.lint = null;
    this.renderLintOverlay();
    if (restoreFocus) {
      this.restoreFocus(this.lintReturnFocus, this.root.querySelector('#tab-result') as HTMLElement | null);
    }
    this.lintReturnFocus = null;
  }

  private closeSemanticReview(restoreFocus = true): void {
    this.state.semanticReview = null;
    this.renderLintOverlay();
    if (restoreFocus) this.lintOverlayEl.querySelector<HTMLElement>('[data-action="semantic-review-start"]')?.focus();
  }

  private closeUpdateDiff(restoreFocus = true): void {
    if (this.state.updateDiff?.requiresDecision) {
      this.state.updateDiffDismissed = true;
    } else {
      this.state.updateDiff = null;
      this.state.updateDiffDismissed = false;
    }
    this.renderLintOverlay();
    if (restoreFocus) this.root.querySelector<HTMLElement>('#tab-wiki')?.focus();
  }

  private renderLintOverlay(): void {
    const updateDiff = this.state.updateDiff;
    if (updateDiff && !this.state.updateDiffDismissed) {
      const files = updateDiff.files.map((file) => {
        const label = file.status === 'added' ? 'Nova página' : file.status === 'removed' ? 'Removida' : 'Atualizada';
        const reordered = file.reordered ? '<span class="wiki-diff-flag">Ordem alterada</span>' : '';
        const changes = [
          ...file.removals.map((line) => `<div class="wiki-diff-line is-removed"><span>−</span><code>${esc(line || ' ')}</code></div>`),
          ...file.additions.map((line) => `<div class="wiki-diff-line is-added"><span>+</span><code>${esc(line || ' ')}</code></div>`)
        ].join('');
        return `<article class="wiki-diff-file"><header><span class="wiki-diff-state ${file.status}">${label}</span>${reordered}<code>${esc(file.path)}</code></header><div class="wiki-diff-content">${changes || '<p class="muted">Sem diferenças textuais resumíveis.</p>'}</div></article>`;
      }).join('');
      const sourceList = updateDiff.changedSources.map((source) => `<code>${esc(source)}</code>`).join(' · ');
      const decisionButtons = updateDiff.requiresDecision && updateDiff.proposalId
        ? `<button class="btn btn-primary" data-action="update-diff-apply" data-proposal-id="${esc(updateDiff.proposalId)}">Aplicar mudanças</button>
           ${updateDiff.kind === 'answer' ? '' : `<button class="btn btn-ghost" data-action="update-diff-edit" data-proposal-id="${esc(updateDiff.proposalId)}">Editar antes de aplicar</button>`}
           <button class="btn btn-ghost btn-danger-ghost" data-action="update-diff-reject" data-proposal-id="${esc(updateDiff.proposalId)}">Rejeitar</button>`
        : '<button class="btn btn-primary" data-action="update-diff-close">Concluído</button>';
      const decisionHint = updateDiff.requiresDecision
        ? updateDiff.kind === 'answer'
          ? '<p class="wiki-diff-decision">Nada foi gravado ainda. Ao aplicar, o estado atual da wiki é salvo como uma nova versão antes da mudança.</p>'
          : '<p class="wiki-diff-decision">Nenhum arquivo da wiki foi gravado ainda. Escolha aplicar, editar ou rejeitar.</p>'
        : '';
      const noteHtml = updateDiff.note && updateDiff.kind === 'answer' ? `<p class="wiki-diff-note">${esc(updateDiff.note)}</p>` : '';
      const heads = updateDiff.kind === 'answer'
        ? { eyebrow: 'Integração de resposta', title: 'Onde a resposta entraria na wiki', sources: 'evidências' }
        : updateDiff.kind === 'version'
          ? { eyebrow: 'Comparação de versões', title: updateDiff.note || 'Diferenças entre versões', sources: 'fontes' }
          : { eyebrow: 'Atualização revisável', title: 'O que mudaria na wiki', sources: 'fontes' };
      this.lintOverlayEl.innerHTML = `<div class="overlay-backdrop lint-backdrop" data-action="lint-backdrop"><section class="modal-card lint-card wiki-diff-card" role="dialog" aria-modal="true" aria-labelledby="wiki-diff-title" tabindex="-1"><header class="modal-head"><div><span class="eyebrow">${esc(heads.eyebrow)}</span><h2 id="wiki-diff-title">${esc(heads.title)}</h2><p class="modal-sub">${updateDiff.files.length} arquivo(s) com diferenças${sourceList ? ` · ${heads.sources}: ${sourceList}` : ''}</p></div><button class="icon-btn" data-action="update-diff-close" aria-label="Fechar diferenças">×</button></header><div class="modal-body lint-body">${noteHtml}${decisionHint}${files || '<section class="wiki-diff-empty"><span>✓</span><h3>A wiki já estava em dia</h3><p>As alterações não mudaram o conteúdo das páginas geradas.</p></section>'}${updateDiff.truncated ? '<p class="wiki-diff-truncated">Prévia resumida para manter a revisão leve. Abra as páginas no editor para conferir o conteúdo completo.</p>' : ''}</div><footer class="modal-foot">${decisionButtons}</footer></section></div>`;
      window.setTimeout(() => this.lintOverlayEl.querySelector<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true }), 20);
      return;
    }
    const semantic = this.state.semanticReview;
    if (semantic) {
      const report = semantic.report;
      const findings = report?.findings.map((f) => `<article class="lint-section"><h3>${esc(f.title)}</h3><p>${esc(f.rationale)}</p><p>${esc(f.suggestedCheck)}</p><div class="chip-row">${f.pagePaths.map((p) => `<button class="lint-link" type="button" data-action="semantic-open-page" data-page-path="${esc(p)}">${esc(p)}</button>`).join('')}</div><p class="muted">Fontes: ${f.sourcePaths.map((p) => `<code>${esc(p)}</code>`).join(', ')}</p></article>`).join('') ?? '';
      const body = semantic.status === 'running' ? '<p role="status">Analisando páginas e referências…</p><button class="btn btn-ghost" data-action="semantic-review-cancel">Cancelar</button>' : semantic.status === 'error' ? `<p role="alert">${esc(semantic.error)}</p>` : semantic.status === 'cancelled' ? '<p>Revisão cancelada.</p>' : `<p>São candidatos heurísticos, não uma validação factual. Páginas revisadas: ${report?.reviewedPages.length ?? 0}; omitidas: ${report?.omittedPages ?? 0}.</p>${findings || '<p>Nenhum candidato retornado. Isso não prova ausência de problemas.</p>'}<button class="btn btn-ghost" data-action="open-semantic-report">Abrir relatório</button>`;
      this.lintOverlayEl.innerHTML = `<div class="overlay-backdrop lint-backdrop" data-action="lint-backdrop"><section class="modal-card lint-card" role="dialog" aria-modal="true" aria-labelledby="semantic-title" tabindex="-1"><header class="modal-head"><h2 id="semantic-title">Revisão semântica opcional</h2><button class="icon-btn" data-action="semantic-review-close" aria-label="Fechar">×</button></header><div class="modal-body lint-body">${body}</div><footer class="modal-foot"><button class="btn btn-primary" data-action="semantic-review-close">Fechar</button></footer></section></div>`;
      return;
    }
    const report = this.state.lint;
    if (!report) {
      this.lintOverlayEl.innerHTML = '';
      return;
    }
    const issues = report.orphans.length + report.brokenLinks.length + report.withoutSources.length + report.contradictions.length;
    const statusText = report.ok ? 'Wiki saudável' : issues > 0 ? `${issues} ${issues === 1 ? 'ponto de atenção' : 'pontos de atenção'}` : 'Há sugestões de melhoria';
    const pageBtn = (p: { path: string; title: string }): string =>
      `<button type="button" class="lint-link" data-action="lint-open-page" data-page-path="${esc(p.path)}">${icon('file', 12)}<span>${esc(p.title)}</span></button>`;
    const section = (title: string, count: number, bodyHtml: string, emptyText: string, tone = ''): string => `
      <section class="lint-section ${tone}">
        <div class="lint-section-head"><h3>${esc(title)}</h3><span class="count-pill">${count}</span></div>
        ${count > 0 ? bodyHtml : `<p class="muted">${esc(emptyText)}</p>`}
      </section>`;
    const orphansHtml = report.orphans.length ? `<div class="chip-row">${report.orphans.map(pageBtn).join('')}</div>` : '';
    const noSourcesHtml = report.withoutSources.length ? `<div class="chip-row">${report.withoutSources.map(pageBtn).join('')}</div>` : '';
    const brokenHtml = report.brokenLinks.length
      ? `<ul class="lint-list">${report.brokenLinks.map((b) => `<li><button type="button" class="lint-link" data-action="lint-open-page" data-page-path="${esc(b.path)}">${icon('file', 12)}<span>${esc(b.title)}</span></button><span class="lint-arrow">→</span><code>${esc(b.target)}</code></li>`).join('')}</ul>`
      : '';
    const contradictionsHtml = report.contradictions.length
      ? `<ul class="lint-list">${report.contradictions.map((c) => `<li><strong>${esc(c.about)}</strong><p>${esc(c.description)}</p>${c.sources && c.sources.length ? `<span class="muted">Fontes: ${c.sources.map((s) => `<code>${esc(s)}</code>`).join(', ')}</span>` : ''}</li>`).join('')}</ul>`
      : '';
    const suggestions = (report.suggestedQuestions || []).slice(0, 5);
    this.lintOverlayEl.innerHTML = `
      <div class="overlay-backdrop lint-backdrop" data-action="lint-backdrop">
        <section class="modal-card lint-card" role="dialog" aria-modal="true" aria-labelledby="lint-title" tabindex="-1">
          <header class="modal-head">
            <div class="modal-title">
              <span class="modal-icon ${report.ok ? 'is-ok' : 'is-warn'}">${report.ok ? icon('shield', 20) : icon('alert', 20)}</span>
              <div>
                <span class="eyebrow">Saúde da wiki</span>
                <h2 id="lint-title">${esc(statusText)}</h2>
                <p class="modal-sub">Verificação em ${esc(formatDateShort(report.generatedAt))} · ${report.pages} páginas · ${report.links} conexões</p>
              </div>
            </div>
            <button type="button" class="icon-btn" data-action="lint-close" aria-label="Fechar relatório de saúde" title="Fechar (Esc)">${icon('close', 16)}</button>
          </header>
          <div class="modal-body lint-body">
            <div class="lint-stats">
              <span class="stat-chip">${report.orphans.length} órfãos</span>
              <span class="stat-chip">${report.brokenLinks.length} links quebrados</span>
              <span class="stat-chip">${report.withoutSources.length} sem fontes</span>
              <span class="stat-chip">${report.contradictions.length} contradições</span>
            </div>
            ${section('Páginas órfãs', report.orphans.length, orphansHtml, 'Nenhuma página de conteúdo está isolada.')}
            ${section('Links quebrados', report.brokenLinks.length, brokenHtml, 'Todos os [[wikilinks]] apontam para páginas existentes.')}
            ${section('Páginas sem fontes', report.withoutSources.length, noSourcesHtml, 'Todas as páginas de conteúdo citam ao menos uma fonte.')}
            ${section('Contradições registradas', report.contradictions.length, contradictionsHtml, 'Nenhuma contradição foi sinalizada na última análise.')}
            ${
              suggestions.length
                ? `<section class="lint-section"><div class="lint-section-head"><h3>Perguntas sugeridas</h3></div><div class="chip-row">${suggestions
                    .map((q) => `<button type="button" class="suggestion-chip" data-action="lint-suggestion" data-question="${esc(q)}">${icon('chat', 12)}<span>${esc(q)}</span></button>`)
                    .join('')}</div></section>`
                : ''
            }
          </div>
          <footer class="modal-foot">
            <button type="button" class="btn btn-ghost btn-sm" data-action="semantic-review-start">Revisão semântica opcional com IA</button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="lint-open-report">${icon('file', 14)}<span>Abrir relatório (.openllm/lint.md)</span></button>
            <button type="button" class="btn btn-primary btn-sm" data-action="lint-close">${icon('check', 14)}<span>Fechar</span></button>
          </footer>
        </section>
      </div>`;
  }

  /* --------------------------------- Ajustes ------------------------------- */

  private renderSettings(restoreFocus: boolean): void {
    const view = this.viewSettingsEl;
    if (!this.initialized) {
      return;
    }
    const activeEl = restoreFocus ? (document.activeElement as HTMLElement | null) : null;
    const activeId = activeEl && view.contains(activeEl) ? activeEl.id : '';
    const activeSetting = activeEl && view.contains(activeEl) ? activeEl.dataset.setting || '' : '';
    const prevScroll = (view.querySelector('.settings-scroll') as HTMLElement | null)?.scrollTop ?? 0;

    const draft = this.state.draft || draftFromSettings(this.state.settings);
    const settings = this.state.settings;
    const p = draft.provider;
    const hasKb = Boolean(this.state.kb);
    const testing = this.state.testStatus.state === 'testing';
    const dirty = this.state.settingsDirty;

    const providerCards = PROVIDERS.map((prov) => {
      const active = draft.provider === prov.id;
      return `<label class="provider-card${active ? ' is-active' : ''}">
        <input type="radio" id="provider-${prov.id}" name="provider" value="${prov.id}" data-setting="provider" ${active ? 'checked' : ''}>
        <span class="provider-radio" aria-hidden="true"></span>
        <span class="provider-body">
          <span class="provider-name">${esc(prov.name)}</span>
          <span class="provider-desc">${esc(prov.desc)}</span>
        </span>
      </label>`;
    }).join('');

    const testBlock =
      this.state.testStatus.state === 'idle'
        ? ''
        : `<div class="test-status test-${this.state.testStatus.state}" role="${this.state.testStatus.state === 'error' ? 'alert' : 'status'}">
            <span class="test-icon">${testing ? icon('spinner', 15, 'spin') : this.state.testStatus.state === 'ok' ? icon('check', 15) : icon('alert', 15)}</span>
            <span>${esc(this.state.testStatus.message || (testing ? 'Testando conexão…' : ''))}</span>
          </div>`;

    const kbInfo = hasKb && this.state.kb
      ? `<div class="info-grid">
          <div><span class="info-label">Pasta analisada</span><code>${esc(this.state.kb.sourceRoot)}</code></div>
          <div><span class="info-label">Wiki</span><code>${esc(this.state.kb.kbPath)}</code></div>
          <div><span class="info-label">Limites atuais</span><span>${formatNumber(settings.maxFiles)} arquivos · ${formatBytes(settings.maxFileBytes)} por arquivo · ${formatNumber(settings.maxFileChars)} caracteres por arquivo · ${formatNumber(settings.batchChars)} por lote</span></div>
        </div>
        <div class="card-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-action="open-kb-folder">${icon('folder', 14)}<span>Abrir pasta da wiki</span></button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="open-schema">${icon('file', 14)}<span>Abrir schema.md</span></button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="open-settings-vs">${icon('sliders', 14)}<span>Limites nas Configurações do VS Code</span></button>
        </div>`
      : `<p class="muted">Abra ou gere uma wiki para ver os caminhos e os limites atuais. Você pode alterar limites e pastas ignoradas nas Configurações do VS Code.</p>
        <div class="card-actions"><button type="button" class="btn btn-ghost btn-sm" data-action="open-settings-vs">${icon('sliders', 14)}<span>Abrir Configurações do VS Code</span></button></div>`;

    view.innerHTML = `
      <div class="settings-scroll">
        <div class="settings-head">
          ${!hasKb ? `<button type="button" class="btn btn-ghost btn-sm settings-back" data-action="back-onboarding">${icon('arrow-left', 14)}<span>Voltar</span></button>` : ''}
          <span class="eyebrow">Configurações</span>
          <h1>Ajustes do OpenLLM Wiki</h1>
          <p class="settings-sub">Escolha qual modelo de IA vai compilar suas wikis. As chaves ficam no cofre seguro do VS Code (SecretStorage) e nunca são gravadas nos arquivos do projeto.</p>
        </div>

        <section class="settings-card" aria-labelledby="set-ai-title">
          <div class="settings-card-head">
            <span class="card-icon">${icon('sparkle', 18)}</span>
            <div>
              <h2 id="set-ai-title">Modelo de IA</h2>
              <p>Usado para analisar as fontes, sintetizar a visão geral e responder às perguntas.</p>
            </div>
          </div>
          <div class="provider-grid" role="radiogroup" aria-label="Provedor de IA">${providerCards}</div>
          <div class="provider-fields" id="provider-fields">
            ${this.providerFieldsHtml()}
          </div>
          <div class="form-grid two settings-common">
            <div class="form-field">
              <label for="set-language">Idioma das páginas e respostas</label>
              <select id="set-language" data-setting="outputLanguage">
                <option value="pt-BR" ${draft.outputLanguage === 'pt-BR' ? 'selected' : ''}>Português (Brasil)</option>
                <option value="en" ${draft.outputLanguage === 'en' ? 'selected' : ''}>English</option>
                <option value="es" ${draft.outputLanguage === 'es' ? 'selected' : ''}>Español</option>
              </select>
            </div>
            <div class="form-field">
              <label for="set-temperature">Criatividade (temperatura) <output id="temp-out" for="set-temperature">${draft.temperature.toFixed(2)}</output></label>
              <input id="set-temperature" data-setting="temperature" type="range" min="0" max="1" step="0.05" value="${draft.temperature}">
              <p class="field-hint">Valores baixos deixam a análise mais precisa e estável.</p>
            </div>
          </div>
          ${testBlock}
          <div class="settings-footer">
            <span class="dirty-label${dirty ? ' is-dirty' : ''}" id="settings-dirty-label">${dirty ? 'Alterações ainda não salvas' : 'Tudo salvo'}</span>
            <div class="settings-footer-actions">
              <button type="button" class="btn btn-ghost" id="btn-test-connection" data-action="test-connection" ${!dirty && !testing && !this.state.savingSettings ? '' : 'disabled'} title="${dirty ? 'Salve as configurações antes de testar' : 'Envia uma mensagem curta ao modelo para confirmar a conexão'}">${testing ? icon('spinner', 15, 'spin') : icon('shield', 15)}<span>${testing ? 'Testando…' : 'Testar conexão'}</span></button>
              <button type="button" class="btn btn-primary" id="btn-save-settings" data-action="save-settings" ${this.state.savingSettings ? 'disabled' : ''}>${this.state.savingSettings ? icon('spinner', 15, 'spin') : icon('check', 15)}<span>${this.state.savingSettings ? 'Salvando…' : 'Salvar'}</span></button>
            </div>
          </div>
        </section>

        <section class="settings-card" aria-labelledby="set-wiki-title">
          <div class="settings-card-head">
            <span class="card-icon">${icon('folder', 18)}</span>
            <div>
              <h2 id="set-wiki-title">Controles da wiki</h2>
              <p>Onde a wiki fica e quais limites regem a varredura da pasta.</p>
            </div>
          </div>
          <div class="form-grid two">
            <div class="form-field">
              <label for="set-wiki-folder">Nome da pasta da wiki</label>
              <input id="set-wiki-folder" data-setting="wikiFolderName" type="text" value="${esc(draft.wikiFolderName)}" placeholder="openllm-wiki" autocomplete="off" spellcheck="false">
              <p class="field-hint">Nome usado dentro de cada projeto ou dentro da pasta central.</p>
            </div>
            <div class="form-field">
              <label for="set-output-root">Pasta central das wikis</label>
              <div class="field-action-row">
                <input id="set-output-root" data-setting="outputRoot" type="text" value="${esc(draft.outputRoot)}" placeholder="Ex.: C:\\Usuarios\\Nome\\Documentos\\OpenLLM Wiki" autocomplete="off" spellcheck="false">
                <button type="button" class="btn btn-ghost" data-action="browse-output-root" aria-label="Escolher pasta central das wikis">${icon('folder', 14)}<span>Escolher</span></button>
              </div>
              <p class="field-hint">Deixe vazio para criar a wiki dentro da pasta analisada.</p>
            </div>
          </div>
          ${kbInfo}
        </section>

        <section class="settings-card about-card" aria-labelledby="set-about-title">
          <div class="about-row">
            ${openllmMark(40)}
            <div>
              <h2 id="set-about-title">OpenLLM Wiki <span class="version-pill">v${esc(this.state.extensionVersion || '0.1.0')}</span></h2>
              <p>Uma implementação do padrão LLM Wiki de Andrej Karpathy para VS Code: sua pasta vira uma wiki viva em Markdown, com leitor integrado e grafo de conexões.</p>
            </div>
          </div>
          <div class="about-foot">
            <span class="signature">Construído pelo Cérebro Studio</span>
            <span class="muted">Fontes em Markdown · grafo local · seus dados ficam com você</span>
          </div>
        </section>
      </div>`;

    // A chave nunca é interpolada no HTML: o valor digitado fica apenas na memória do webview.
    const keyInput = view.querySelector('#set-api-key') as HTMLInputElement | null;
    if (keyInput && p !== 'vscode-lm') {
      keyInput.value = draft.apiKeys[p] || '';
    }
    const scroller = view.querySelector('.settings-scroll') as HTMLElement | null;
    if (scroller) {
      scroller.scrollTop = prevScroll;
    }
    if (restoreFocus) {
      if (activeId) {
        const again = view.querySelector(`#${CSS.escape(activeId)}`) as HTMLElement | null;
        again?.focus({ preventScroll: true });
      } else if (activeSetting && activeSetting !== 'apiKey') {
        const again = view.querySelector(`[data-setting="${CSS.escape(activeSetting)}"]`) as HTMLElement | null;
        again?.focus({ preventScroll: true });
      }
    }
  }

  private providerFieldsHtml(): string {
    const draft = this.state.draft || draftFromSettings(this.state.settings);
    const settings = this.state.settings;
    const p = draft.provider;

    if (p === 'vscode-lm') {
      return `
        <div class="form-grid">
          <div class="form-field span-2">
            <label for="set-vscodeModel">Modelo do VS Code</label>
            <div class="field-action-row">
              <input id="set-vscodeModel" data-setting="vscodeModel" type="text" value="${esc(draft.vscodeModel)}" placeholder="Deixe vazio para usar o primeiro modelo disponível" autocomplete="off" spellcheck="false">
              <button type="button" class="btn btn-ghost" id="btn-list-models" data-action="list-models">${icon('refresh', 14)}<span>Buscar modelos do VS Code</span></button>
            </div>
            <p class="field-hint">Usa um modelo já conectado ao VS Code pela Language Model API, como os oferecidos por extensões de chat com IA instaladas e autorizadas.</p>
            ${this.modelsBlockHtml('vscode-lm')}
          </div>
        </div>`;
    }

    const hasSaved = Boolean(settings.secretStatus[p]);
    const willClear = draft.clearKeys.includes(p);
    const typed = Boolean((draft.apiKeys[p] || '').trim());
    let badgeCls = 'is-muted';
    let badgeText = 'Sem chave salva';
    if (willClear) {
      badgeCls = 'is-warn';
      badgeText = 'Chave será removida ao salvar';
    } else if (hasSaved) {
      badgeCls = 'is-ok';
      badgeText = 'Chave salva no cofre do VS Code';
    } else if (typed) {
      badgeCls = 'is-info';
      badgeText = 'Nova chave será salva';
    }

    const hints: Record<'openai' | 'anthropic' | 'gemini', string> = {
      openai: 'Funciona com OpenAI, OpenRouter, Groq, DeepSeek, Ollama local (ex.: http://localhost:11434/v1) e outros endpoints compatíveis. Em servidores locais a chave é opcional.',
      anthropic: 'URL base e nome do modelo conforme a documentação da Anthropic. A chave é enviada apenas no cabeçalho da requisição.',
      gemini: 'URL base e nome do modelo conforme a API do Google AI. A chave vai no cabeçalho da requisição e nunca aparece em URLs ou logs.'
    };
    const modelPlaceholders: Record<'openai' | 'anthropic' | 'gemini', string> = {
      openai: 'Ex.: digite ou busque o nome do modelo',
      anthropic: 'Ex.: digite ou busque o nome do modelo Claude',
      gemini: 'Ex.: digite ou busque o nome do modelo Gemini'
    };
    const keyPlaceholder = willClear
      ? 'Chave será removida ao salvar'
      : hasSaved
        ? 'Chave salva — deixe em branco para manter'
        : p === 'openai'
          ? 'Cole a chave (opcional em servidores locais)'
          : 'Cole a chave de API aqui';
    const removeBtn =
      hasSaved && !willClear
        ? `<button type="button" class="btn btn-ghost btn-xs btn-danger-ghost" data-action="clear-key">${icon('trash', 13)}<span>Remover chave</span></button>`
        : willClear
          ? `<button type="button" class="btn btn-ghost btn-xs" data-action="undo-clear-key">${icon('reset', 13)}<span>Desfazer remoção</span></button>`
          : '';

    return `
      <div class="form-grid">
        <div class="form-field span-2">
          <label for="set-baseUrl">URL base</label>
          <input id="set-baseUrl" data-setting="${p}.baseUrl" type="url" value="${esc(draft[p].baseUrl)}" placeholder="${esc(DEFAULT_BASE_URLS[p])}" autocomplete="off" spellcheck="false">
          <p class="field-hint">${esc(hints[p])}</p>
        </div>
        <div class="form-field span-2">
          <label for="set-model">Modelo</label>
          <div class="field-action-row">
            <input id="set-model" data-setting="${p}.model" type="text" value="${esc(draft[p].model)}" placeholder="${esc(modelPlaceholders[p])}" autocomplete="off" spellcheck="false">
            <button type="button" class="btn btn-ghost" id="btn-list-models" data-action="list-models">${icon('refresh', 14)}<span>Buscar modelos</span></button>
          </div>
          ${this.modelsBlockHtml(p)}
        </div>
        <div class="form-field span-2">
          <label for="set-api-key">Chave de API</label>
          <div class="key-row">
            <input id="set-api-key" data-setting="apiKey" data-provider-key="${p}" type="password" placeholder="${esc(keyPlaceholder)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="secret-badge">
            <span class="status-badge ${badgeCls}" id="secret-badge" data-secret-badge>${esc(badgeText)}</span>
            ${removeBtn}
          </div>
          <p class="field-hint">A chave fica guardada apenas no cofre seguro do VS Code e nunca é exibida de volta, registrada em logs ou gravada nos arquivos da wiki.</p>
        </div>
      </div>`;
  }

  private modelsBlockHtml(provider: ProviderId): string {
    const models = this.state.models;
    if (!models || models.provider !== provider) {
      return '';
    }
    if (models.loading) {
      return `<div class="models-block"><div class="models-loading">${icon('spinner', 14, 'spin')}<span>Buscando modelos disponíveis…</span></div></div>`;
    }
    if (models.error) {
      return `<div class="models-block"><p class="inline-error" role="alert">${icon('alert', 13)}<span>${esc(models.error)}</span></p></div>`;
    }
    if (!models.list.length) {
      return `<div class="models-block"><p class="section-hint">Nenhum modelo foi listado pelo provedor. Você pode digitar o nome manualmente no campo acima.</p></div>`;
    }
    const draft = this.state.draft;
    const current = provider === 'vscode-lm' ? draft.vscodeModel : draft[provider].model;
    const chips = models.list
      .slice(0, 40)
      .map((m) => {
        const active = current === m.id;
        return `<button type="button" class="model-chip${active ? ' is-active' : ''}" data-action="pick-model" data-model-id="${esc(m.id)}" title="${esc(m.details ? `${m.id} · ${m.details}` : m.id)}">
          <span class="chip-main">${esc(m.label)}</span>
          ${m.label !== m.id ? `<span class="chip-sub">${esc(m.id)}</span>` : ''}
          ${m.details ? `<span class="chip-sub">${esc(m.details)}</span>` : ''}
        </button>`;
      })
      .join('');
    const more = models.list.length > 40 ? `<span class="section-hint">Mostrando 40 de ${models.list.length} modelos. Digite para refinar ou use o campo de modelo.</span>` : '';
    return `<div class="models-block">
      <div class="models-head"><span class="mini-label">${models.list.length} ${models.list.length === 1 ? 'modelo encontrado' : 'modelos encontrados'}</span><span class="muted">Clique para escolher</span></div>
      <div class="model-chips">${chips}</div>
      ${more}
    </div>`;
  }

  private markSettingsDirty(): void {
    this.state.settingsDirty = isDraftDirty(this.state.draft, this.state.settings);
    if (this.state.testStatus.state !== 'idle') {
      this.state.testStatus = { state: 'idle', message: '' };
      const statusEl = this.viewSettingsEl.querySelector('.test-status') as HTMLElement | null;
      if (statusEl) {
        statusEl.remove();
      }
    }
    this.updateDirtyUi();
  }

  private updateDirtyUi(): void {
    const dirty = this.state.settingsDirty;
    const label = this.viewSettingsEl.querySelector('#settings-dirty-label') as HTMLElement | null;
    if (label) {
      label.textContent = dirty ? 'Alterações ainda não salvas' : 'Tudo salvo';
      label.classList.toggle('is-dirty', dirty);
    }
    const testBtn = this.viewSettingsEl.querySelector('#btn-test-connection') as HTMLButtonElement | null;
    if (testBtn) {
      const testing = this.state.testStatus.state === 'testing';
      testBtn.disabled = dirty || testing || this.state.savingSettings;
      testBtn.title = dirty ? 'Salve as configurações antes de testar' : 'Envia uma mensagem curta ao modelo para confirmar a conexão';
    }
    const saveBtn = this.viewSettingsEl.querySelector('#btn-save-settings') as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.disabled = this.state.savingSettings;
      saveBtn.innerHTML = `${this.state.savingSettings ? icon('spinner', 15, 'spin') : icon('check', 15)}<span>${this.state.savingSettings ? 'Salvando…' : 'Salvar'}</span>`;
    }
  }

  private updateSecretStatusUi(): void {
    const draft = this.state.draft;
    if (!draft) {
      return;
    }
    const p = draft.provider;
    if (p === 'vscode-lm') {
      return;
    }
    const badge = this.viewSettingsEl.querySelector('#secret-badge') as HTMLElement | null;
    if (!badge) {
      return;
    }
    const hasSaved = Boolean(this.state.settings.secretStatus[p]);
    const willClear = draft.clearKeys.includes(p);
    const typed = Boolean((draft.apiKeys[p] || '').trim());
    let cls = 'is-muted';
    let text = 'Sem chave salva';
    if (willClear) {
      cls = 'is-warn';
      text = 'Chave será removida ao salvar';
    } else if (hasSaved) {
      cls = 'is-ok';
      text = 'Chave salva no cofre do VS Code';
    } else if (typed) {
      cls = 'is-info';
      text = 'Nova chave será salva';
    }
    badge.className = `status-badge ${cls}`;
    badge.textContent = text;
  }

  private onProviderChange(provider: ProviderId): void {
    const draft = this.state.draft;
    if (!draft || draft.provider === provider) {
      return;
    }
    draft.provider = provider;
    this.state.models = { provider: null, loading: false, list: [], error: null };
    this.state.testStatus = { state: 'idle', message: '' };
    this.markSettingsDirty();
    this.renderSettings(false);
    const radio = this.viewSettingsEl.querySelector(`#provider-${provider}`) as HTMLElement | null;
    radio?.focus({ preventScroll: true });
  }

  private requestModels(): void {
    const draft = this.state.draft;
    if (!draft || this.state.models.loading) {
      return;
    }
    const provider = draft.provider;
    this.state.models = { provider, loading: true, list: [], error: null };
    this.renderSettings(true);
    const btn = this.viewSettingsEl.querySelector('#btn-list-models') as HTMLElement | null;
    btn?.focus({ preventScroll: true });
    postToExtension({ type: 'listModels', provider });
  }

  private pickModel(id: string): void {
    const draft = this.state.draft;
    if (!draft || !id) {
      return;
    }
    const provider = draft.provider;
    const field = provider === 'vscode-lm' ? 'vscodeModel' : `${provider}.model`;
    if (provider === 'vscode-lm') {
      draft.vscodeModel = id;
    } else {
      draft[provider].model = id;
    }
    const input = this.viewSettingsEl.querySelector(`[data-setting="${field}"]`) as HTMLInputElement | null;
    if (input) {
      input.value = id;
    }
    this.viewSettingsEl.querySelectorAll<HTMLElement>('.model-chip').forEach((chip) => {
      chip.classList.toggle('is-active', chip.dataset.modelId === id);
    });
    this.markSettingsDirty();
  }

  private clearKey(): void {
    const draft = this.state.draft;
    if (!draft) {
      return;
    }
    const p = draft.provider;
    if (p === 'vscode-lm') {
      return;
    }
    delete draft.apiKeys[p];
    if (!draft.clearKeys.includes(p)) {
      draft.clearKeys.push(p);
    }
    this.markSettingsDirty();
    this.renderSettings(true);
    const el = this.viewSettingsEl.querySelector('#set-api-key') as HTMLInputElement | null;
    el?.focus({ preventScroll: true });
  }

  private undoClearKey(): void {
    const draft = this.state.draft;
    if (!draft) {
      return;
    }
    const p = draft.provider;
    draft.clearKeys = draft.clearKeys.filter((k) => k !== p);
    this.markSettingsDirty();
    this.renderSettings(true);
    const el = this.viewSettingsEl.querySelector('#set-api-key') as HTMLInputElement | null;
    el?.focus({ preventScroll: true });
  }

  private saveSettings(): void {
    const draft = this.state.draft;
    if (!draft || this.state.savingSettings) {
      return;
    }
    const request: SaveSettingsRequest = {
      provider: draft.provider,
      vscodeModel: draft.vscodeModel.trim(),
      openai: { baseUrl: draft.openai.baseUrl.trim(), model: draft.openai.model.trim() },
      anthropic: { baseUrl: draft.anthropic.baseUrl.trim(), model: draft.anthropic.model.trim() },
      gemini: { baseUrl: draft.gemini.baseUrl.trim(), model: draft.gemini.model.trim() },
      outputLanguage: draft.outputLanguage,
      temperature: draft.temperature,
      wikiFolderName: draft.wikiFolderName.trim(),
      outputRoot: draft.outputRoot.trim()
    };
    const apiKeys: Partial<Record<ProviderId, string>> = {};
    for (const prov of ['openai', 'anthropic', 'gemini'] as ProviderId[]) {
      const value = draft.apiKeys[prov];
      if (value && value.trim().length > 0) {
        apiKeys[prov] = value.trim();
      }
    }
    if (Object.keys(apiKeys).length > 0) {
      request.apiKeys = apiKeys;
    }
    if (draft.clearKeys.length > 0) {
      request.clearKeys = draft.clearKeys.slice();
    }
    this.state.savingSettings = true;
    this.state.awaitingSettingsToast = true;
    this.updateDirtyUi();
    postToExtension({ type: 'saveSettings', request });
  }

  private testConnection(): void {
    const draft = this.state.draft;
    if (!draft) {
      return;
    }
    if (this.state.settingsDirty) {
      this.showToast('warn', 'Salve as configurações antes de testar a conexão.');
      return;
    }
    if (this.state.testStatus.state === 'testing' || this.state.savingSettings) {
      return;
    }
    this.state.testStatus = { state: 'testing', message: 'Testando conexão com o modelo…' };
    this.renderSettings(true);
    const testBtn = this.viewSettingsEl.querySelector('#btn-test-connection') as HTMLElement | null;
    testBtn?.focus({ preventScroll: true });
    postToExtension({ type: 'testConnection', provider: draft.provider });
  }

  /* ---------------------------------- Grafo -------------------------------- */

  private graphDataForView(): UiState['graph'] {
    return this.state.compare.result?.graph ?? this.state.graph;
  }

  private requestCompare(from: string, to: string): void {
    if (!from) return;
    this.state.compare = { ...this.state.compare, from, to, loading: true };
    this.renderVersionBar();
    postToExtension({ type: 'compareVersions', from, to });
  }

  private exitCompare(): void {
    this.state.compare = { from: '', to: 'current', result: null, loading: false };
    this.graphView?.setComparison(null);
    this.graphView?.setData(this.state.graph, this.state.pages);
    this.renderVersionBar();
  }

  private handleVersionCompare(result: VersionCompareResult | null, showDiff: boolean): void {
    if (!result) {
      this.exitCompare();
      return;
    }
    if (result.from !== this.state.compare.from || result.to !== (this.state.compare.to || 'current')) {
      return;
    }
    this.state.compare = { from: result.from, to: result.to, result, loading: false };
    this.graphView?.setData(result.graph, this.state.pages);
    this.graphView?.setComparison(result.status);
    this.renderVersionBar();
    if (showDiff) this.openCompareDiff(result);
  }

  private openCompareDiff(result: VersionCompareResult): void {
    const target = result.to === 'current' ? 'estado atual' : `v${result.to}`;
    this.state.updateDiff = { ...result.diff, kind: 'version', requiresDecision: false, note: `v${result.from} → ${target}` };
    this.state.updateDiffDismissed = false;
    this.renderLintOverlay();
  }

  private renderVersionBar(): void {
    const el = this.versionBarEl;
    if (!el) return;
    const { versions, latest, dirty } = this.state.versions;
    if (!this.state.kb) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    const compare = this.state.compare;
    const options = (selected: string, includeCurrent: boolean, placeholder: string): string =>
      [
        placeholder ? `<option value="">${esc(placeholder)}</option>` : '',
        includeCurrent ? `<option value="current" ${selected === 'current' ? 'selected' : ''}>Estado atual</option>` : '',
        ...versions.map((v) => `<option value="${esc(v.version)}" ${selected === v.version ? 'selected' : ''} title="${esc(v.note)}">v${esc(v.version)} · ${esc(formatDateShort(v.createdAt))}</option>`)
      ].join('');
    const badge = latest
      ? `<span class="version-badge" title="Última versão salva">v${esc(latest)}</span>${dirty ? '<span class="version-dirty" title="Há mudanças desde a última versão">alterações não salvas</span>' : ''}`
      : '<span class="version-badge is-empty">sem versão</span>';
    const saveBtn = `<button type="button" class="btn btn-ghost btn-xs" data-action="version-save" ${latest && !dirty ? 'disabled' : ''} title="Guarda o estado atual como próxima versão (${esc(latest ? 'incrementa 0.0.1' : 'cria 0.0.1')})">${icon('check', 12)}<span>Salvar versão</span></button>`;
    if (!compare.from) {
      el.innerHTML = `${badge}${saveBtn}${versions.length ? `<label class="version-select"><span class="sr-only">Comparar com uma versão</span><select id="version-from">${options('', false, 'Comparar com…')}</select></label>` : ''}`;
      return;
    }
    const index = versions.findIndex((v) => v.version === compare.from);
    const r = compare.result;
    const summary = compare.loading || !r
      ? '<span class="version-summary">Comparando…</span>'
      : `<span class="version-summary"><span class="vs-added">+${r.pages.added}</span><span class="vs-removed">−${r.pages.removed}</span><span class="vs-changed">~${r.pages.changed}</span> páginas · <span class="vs-added">+${r.links.added}</span><span class="vs-removed">−${r.links.removed}</span> conexões</span>`;
    const fromInfo = versions[index];
    el.innerHTML = `
      <button type="button" class="icon-btn" data-action="version-step" data-dir="older" ${index < 0 || index >= versions.length - 1 ? 'disabled' : ''} aria-label="Versão anterior">‹</button>
      <label class="version-select"><span class="sr-only">Versão de origem</span><select id="version-from">${options(compare.from, false, '')}</select></label>
      <button type="button" class="icon-btn" data-action="version-step" data-dir="newer" ${index <= 0 ? 'disabled' : ''} aria-label="Versão seguinte">›</button>
      <span class="version-arrow">→</span>
      <label class="version-select"><span class="sr-only">Versão de destino</span><select id="version-to">${options(compare.to || 'current', true, '')}</select></label>
      ${summary}
      <span class="version-legend"><i class="is-added"></i>nova <i class="is-removed"></i>removida <i class="is-changed"></i>alterada</span>
      ${fromInfo?.note ? `<span class="version-note" title="${esc(fromInfo.note)}">${esc(fromInfo.note)}</span>` : ''}
      <button type="button" class="btn btn-ghost btn-xs" data-action="version-diff" ${r ? '' : 'disabled'}>Ver diferenças</button>
      <button type="button" class="btn btn-ghost btn-xs btn-danger-ghost" data-action="version-restore" title="Substitui as páginas atuais pelas da v${esc(compare.from)} (o estado atual é salvo antes)">Restaurar v${esc(compare.from)}</button>
      <button type="button" class="icon-btn" data-action="version-exit" aria-label="Sair da comparação">×</button>`;
  }

  private ensureGraphView(): void {
    if (this.graphView) {
      return;
    }
    this.graphView = new GraphView(this.graphRootEl, this.state.graphSettings, {
      onOpenPage: (path) => {
        if (this.state.compare.result?.status.nodes[path] === 'removed') {
          this.showToast('info', 'Esta página não existe na versão de destino. Use “Ver diferenças” para ver o conteúdo removido.');
          return;
        }
        this.openPageByPath(path, null, true);
      },
      onSettingsChange: (settings) => {
        this.state.graphSettings = settings;
        if (this.graphSettingsPersistTimer !== null) {
          window.clearTimeout(this.graphSettingsPersistTimer);
        }
        this.graphSettingsPersistTimer = window.setTimeout(() => {
          this.graphSettingsPersistTimer = null;
          this.persistUi();
        }, 100);
      },
      onNotice: (kind, message) => this.showToast(kind, message)
    });
    this.graphView.setData(this.state.graph, this.state.pages);
  }

  /* --------------------------------- Toasts -------------------------------- */

  /* ------------------------- Carregamento e avisos ------------------------ */

  /** Envia uma ação e, se ela for demorada, liga o carregamento até a extensão responder. */
  private sendAction(message: WebviewToExt, button?: HTMLElement | null): void {
    const tracked = TRACKED_ACTIONS[message.type];
    if (tracked) {
      if (this.activities.has(message.type)) {
        // Clique repetido enquanto a ação anterior não terminou.
        this.pulseActivity();
        return;
      }
      this.beginActivity(message.type, tracked.label, button ?? null);
    }
    postToExtension(message);
  }

  private beginActivity(id: string, label: string, button: HTMLElement | null): void {
    const previous = this.activities.get(id);
    if (previous) {
      previous.label = label || previous.label;
      this.renderActivity();
      return;
    }
    let buttonHtml = '';
    if (button && button.tagName === 'BUTTON' && !button.closest('.toast')) {
      buttonHtml = button.innerHTML;
      const compact = button.classList.contains('icon-btn') || !button.textContent?.trim();
      button.innerHTML = compact ? icon('spinner', 14, 'spin') : `${icon('spinner', 14, 'spin')}<span>${esc(label.replace(/\s*\(.*\)/, ''))}</span>`;
      button.setAttribute('aria-busy', 'true');
      button.classList.add('is-busy');
      (button as HTMLButtonElement).disabled = true;
    }
    const timer = window.setTimeout(() => this.endActivity(id), ACTIVITY_TIMEOUT_MS);
    this.activities.set(id, { label, startedAt: Date.now(), button: buttonHtml ? button : null, buttonHtml, timer });
    this.renderActivity();
  }

  private endActivity(id: string): void {
    const entry = this.activities.get(id);
    if (!entry) {
      return;
    }
    window.clearTimeout(entry.timer);
    this.activities.delete(id);
    if (entry.button && entry.button.isConnected) {
      entry.button.innerHTML = entry.buttonHtml;
      entry.button.removeAttribute('aria-busy');
      entry.button.classList.remove('is-busy');
      (entry.button as HTMLButtonElement).disabled = false;
    }
    this.renderActivity();
  }

  private pulseActivity(): void {
    if (!this.activityEl) return;
    this.activityEl.classList.remove('is-pulse');
    void this.activityEl.offsetWidth;
    this.activityEl.classList.add('is-pulse');
  }

  private renderActivity(): void {
    const el = this.activityEl;
    if (!el) return;
    const entries = Array.from(this.activities.values());
    if (entries.length === 0) {
      window.clearInterval(this.activityTicker);
      this.activityTicker = undefined;
      if (!el.hidden) {
        el.classList.add('is-leaving');
        window.setTimeout(() => {
          if (this.activities.size === 0) {
            el.hidden = true;
            el.classList.remove('is-leaving');
            el.innerHTML = '';
          }
        }, 180);
      }
      return;
    }
    const latest = entries[entries.length - 1];
    const seconds = Math.floor((Date.now() - Math.min(...entries.map((e) => e.startedAt))) / 1000);
    const more = entries.length > 1 ? `<span class="activity-more">+${entries.length - 1}</span>` : '';
    el.classList.remove('is-leaving');
    el.hidden = false;
    el.innerHTML = `<span class="activity-orb">${openllmMark(18)}</span>
      <span class="activity-text"><strong>${esc(latest.label)}</strong><span class="activity-time">${seconds > 0 ? `${seconds} s` : 'agora'}</span></span>${more}
      <span class="activity-bar" aria-hidden="true"><i></i></span>`;
    if (this.activityTicker === undefined) {
      this.activityTicker = window.setInterval(() => this.renderActivity(), 1000);
    }
  }

  private showToast(kind: 'info' | 'success' | 'warn' | 'error', message: string, action?: NoticeAction): void {
    if (!this.toastsEl) {
      return;
    }
    const existing = Array.from(this.toastsEl.querySelectorAll<HTMLElement>('.toast'));
    const duplicate = existing.find((t) => t.dataset.message === `${kind}:${message}`);
    if (duplicate) {
      duplicate.remove();
    } else if (existing.length >= 3) {
      existing[0].remove();
    }
    const titles = { success: 'Concluído', error: 'Algo deu errado', warn: 'Atenção', info: 'Aviso' } as const;
    const duration = kind === 'error' ? 8000 : kind === 'warn' ? 6000 : 4500;
    const div = document.createElement('div');
    div.className = `toast toast-${kind}`;
    div.dataset.message = `${kind}:${message}`;
    div.style.setProperty('--toast-duration', `${duration}ms`);
    div.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    const iconName: IconName = kind === 'success' ? 'check' : kind === 'error' || kind === 'warn' ? 'alert' : 'info';
    div.innerHTML = `<span class="toast-icon">${icon(iconName, 18)}</span><span class="toast-body"><strong class="toast-title">${titles[kind]}</strong><span class="toast-msg"></span></span><button type="button" class="toast-close" aria-label="Fechar aviso">${icon('close', 13)}</button><span class="toast-timer" aria-hidden="true"></span>`;
    const msgEl = div.querySelector('.toast-msg');
    if (msgEl) {
      msgEl.textContent = message;
    }
    const closeBtn = div.querySelector('.toast-close');
    let timer = 0;
    const remove = (): void => {
      window.clearTimeout(timer);
      div.classList.add('is-leaving');
      window.setTimeout(() => div.remove(), 180);
    };
    if (action) {
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'toast-action';
      actionBtn.textContent = action.label;
      actionBtn.addEventListener('click', () => {
        this.setTab('settings');
        remove();
      });
      if (closeBtn) {
        div.insertBefore(actionBtn, closeBtn);
      }
    }
    closeBtn?.addEventListener('click', remove);
    // Pausa enquanto o mouse está sobre o aviso, para dar tempo de ler.
    div.addEventListener('mouseenter', () => window.clearTimeout(timer));
    div.addEventListener('mouseleave', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(remove, 2500);
    });
    this.toastsEl.appendChild(div);
    timer = window.setTimeout(remove, duration);
  }

}
