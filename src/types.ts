/**
 * Tipos compartilhados do OpenLLM Wiki.
 *
 * Este arquivo é a fonte única de verdade para os contratos entre:
 * extensão (Node), pipeline de ingestão, provedores de IA e webview (browser).
 * Ele não importa `vscode` nem APIs de runtime para poder ser usado em testes unitários.
 */

export type ProviderId = 'vscode-lm' | 'openai' | 'anthropic' | 'gemini';
export type OutputLanguage = 'pt-BR' | 'en' | 'es';
export type DomainKind = 'software' | 'documents' | 'general';
export type PageType = 'overview' | 'source' | 'entity' | 'concept' | 'synthesis' | 'query' | 'index' | 'log' | 'other';
export type PanelTab = 'wiki' | 'graph' | 'result' | 'wikis' | 'settings';
export type RunStage = 'idle' | 'scan' | 'extract' | 'analyze' | 'synthesize' | 'write' | 'graph' | 'done' | 'error' | 'cancelled';

/* -------------------------------------------------------------------------- */
/*                                   Wiki                                     */
/* -------------------------------------------------------------------------- */

export interface WikiPageMeta {
  /** Caminho relativo à raiz da wiki, sempre com barras normais (ex.: wiki/entities/host.md). */
  path: string;
  title: string;
  slug: string;
  type: PageType;
  summary: string;
  tags: string[];
  /** Caminhos relativos das fontes originais citadas no frontmatter. */
  sources: string[];
  updated: string;
  wordCount: number;
  /** Número de conexões (arestas únicas incidentes) no grafo. */
  degree: number;
}

export interface WikiPageContent extends WikiPageMeta {
  /** Corpo Markdown sem o frontmatter. */
  body: string;
  /** Caminhos relativos das páginas que apontam para esta. */
  backlinks: string[];
  /** Caminhos relativos das páginas para as quais esta aponta. */
  outbound: string[];
}

export interface GraphNode {
  /** Id do nó = caminho relativo da página. */
  id: string;
  path: string;
  title: string;
  type: PageType;
  summary: string;
  tags: string[];
  degree: number;
  sourceCount: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  /** Quantidade de referências (ida e volta somadas), usada para espessura. */
  weight: number;
  /** Verdadeiro quando as duas páginas se referenciam mutuamente. */
  mutual: boolean;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  generatedAt: string;
}

export interface KbInfo {
  /** Caminho absoluto da pasta da wiki (ex.: <pasta-selecionada>/openllm-wiki). */
  kbPath: string;
  /** Nome amigável da base (nome da pasta da wiki). */
  name: string;
  /** Pasta original analisada (absoluta). */
  sourceRoot: string;
  sourceFolderName: string;
  domain: DomainKind;
  createdAt: string;
  updatedAt: string;
  pageCount: number;
}

export interface WikiLibraryItem {
  kbPath: string;
  sourceRoot: string;
  name: string;
  sourceFolderName: string;
  domain: DomainKind;
  updatedAt: string;
  pageCount: number;
  availability?: 'available' | 'missing' | 'invalid' | 'unavailable';
}

export interface GenerationQueueItem {
  id: string;
  kbPath: string;
  sourceRoot: string;
  changedPaths?: string[];
  name: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  force: boolean;
  percent: number;
  stageLabel: string;
  message: string;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface SourceManifestFile {
  /** Caminho relativo dentro da pasta original, com barras normais. */
  path: string;
  /** Caminho relativo do retrato textual dentro da wiki (ex.: raw/sources/src/app.ts). */
  rawPath: string;
  sha256: string;
  bytes: number;
  chars: number;
  language: string;
  group: FileGroup;
  truncated?: boolean;
}

export interface SourceManifestSkipped {
  path: string;
  reason: string;
}

export interface SourceManifest {
  version: 1;
  generatedAt: string;
  sourceRoot: string;
  folderName: string;
  domain: DomainKind;
  files: SourceManifestFile[];
  skipped: SourceManifestSkipped[];
}

/* -------------------------------------------------------------------------- */
/*                            Varredura de arquivos                           */
/* -------------------------------------------------------------------------- */

export type FileGroup = 'doc' | 'code' | 'config' | 'data' | 'other';

export interface ScanFile {
  /** Caminho relativo à pasta original, com barras normais. */
  path: string;
  absPath: string;
  bytes: number;
  chars: number;
  language: string;
  group: FileGroup;
  /** Conteúdo textual completo (até maxFileBytes), sem BOM. */
  content: string;
}

export interface ScanSkipped {
  path: string;
  reason: 'binary' | 'too-large' | 'excluded' | 'lockfile' | 'minified' | 'secret' | 'symlink' | 'unreadable' | string;
  bytes?: number;
}

export interface ScanOptions {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalChars: number;
  excludeGlobs: string[];
  /** Nome da pasta da wiki (ignorada caso esteja dentro da pasta analisada). */
  wikiFolderName?: string;
  /** Caminho absoluto da wiki, para nunca escanear a própria base. */
  excludeAbsPath?: string;
}

export interface ScanResult {
  root: string;
  folderName: string;
  domain: DomainKind;
  files: ScanFile[];
  skipped: ScanSkipped[];
  /** Total de arquivos vistos antes dos limites de quantidade. */
  filesSeen: number;
  totalChars: number;
  truncated: boolean;
  warnings: string[];
}

/* -------------------------------------------------------------------------- */
/*                          Configurações e segredos                          */
/* -------------------------------------------------------------------------- */

export interface PublicSettings {
  provider: ProviderId;
  vscodeModel: string;
  openai: { baseUrl: string; model: string };
  anthropic: { baseUrl: string; model: string };
  gemini: { baseUrl: string; model: string };
  outputLanguage: OutputLanguage;
  temperature: number;
  maxOutputTokens: number;
  maxFiles: number;
  maxFileBytes: number;
  maxFileChars: number;
  maxTotalChars: number;
  batchChars: number;
  excludeGlobs: string[];
  wikiFolderName: string;
  outputRoot: string;
  /** Apenas indica se há chave salva no SecretStorage; a chave nunca sai da extensão. */
  secretStatus: Record<ProviderId, boolean>;
}

export interface SaveSettingsRequest {
  provider?: ProviderId;
  vscodeModel?: string;
  openai?: { baseUrl?: string; model?: string };
  anthropic?: { baseUrl?: string; model?: string };
  gemini?: { baseUrl?: string; model?: string };
  outputLanguage?: OutputLanguage;
  temperature?: number;
  maxOutputTokens?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  maxFileChars?: number;
  maxTotalChars?: number;
  batchChars?: number;
  excludeGlobs?: string[];
  wikiFolderName?: string;
  outputRoot?: string;
  /** Novas chaves digitadas pelo usuário. Ficam somente no SecretStorage. */
  apiKeys?: Partial<Record<ProviderId, string>>;
  /** Provedores cujas chaves salvas devem ser apagadas. */
  clearKeys?: ProviderId[];
}

export interface ProviderModel {
  /** Valor a gravar em openllm.vscodeModel ou no campo de modelo do provedor. */
  id: string;
  label: string;
  details?: string;
}

/* -------------------------------------------------------------------------- */
/*                             Provedores de IA                               */
/* -------------------------------------------------------------------------- */

export interface ChatRequest {
  system: string;
  user: string;
  maxOutputTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onToken?: (chunk: string) => void;
}

export interface ChatUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface ChatResponse {
  text: string;
  provider: ProviderId;
  model: string;
  usage?: ChatUsage;
}

export interface LlmProvider {
  id: ProviderId;
  /** Nome do modelo efetivamente selecionado (para exibir no resultado). */
  model: string;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

export type LlmErrorCode =
  | 'no-model'
  | 'auth'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'rate-limit'
  | 'bad-response'
  | 'config'
  | 'unknown';

/* -------------------------------------------------------------------------- */
/*                           Ingestão e análise                                */
/* -------------------------------------------------------------------------- */

export type RelationType =
  | 'depends_on'
  | 'uses'
  | 'implements'
  | 'contains'
  | 'part_of'
  | 'calls'
  | 'documents'
  | 'relates_to'
  | 'contradicts'
  | 'derives_from'
  | 'supports';

/** Formato bruto pedido ao modelo na análise de um lote. */
export interface RawDigestSource {
  id: string;
  title?: string;
  summary?: string;
  key_points?: string[];
  importance?: number;
}

export interface RawDigestItem {
  name: string;
  kind?: string;
  description?: string;
  details?: string[] | string;
  sources?: string[];
}

export interface RawDigestRelation {
  from: string;
  from_kind?: 'entity' | 'concept' | string;
  to: string;
  to_kind?: 'entity' | 'concept' | string;
  type?: string;
  description?: string;
  sources?: string[];
}

export interface RawContradiction {
  about: string;
  description: string;
  sources?: string[];
}

export interface RawDigestAnalysis {
  sources?: RawDigestSource[];
  entities?: RawDigestItem[];
  concepts?: RawDigestItem[];
  relations?: RawDigestRelation[];
  contradictions?: RawContradiction[];
  open_questions?: string[];
}

/** Análise normalizada de um lote (já com caminhos de origem no lugar de [F1]). */
export interface DigestContribution {
  name: string;
  kind: string;
  description: string;
  details: { text: string; sources: string[] }[];
  sources: string[];
}

export interface DataTable {
  title: string;
  columns: string[];
  rows: string[][];
}

export interface DigestSourceSummary {
  path: string;
  title: string;
  summary: string;
  keyPoints: string[];
  /** Cadastros, constantes e códigos extraídos literalmente da fonte. */
  dataTables?: DataTable[];
  importance: number;
  entities: string[];
  concepts: string[];
}

export interface NormalizedRelation {
  from: string;
  fromKind: 'entity' | 'concept';
  to: string;
  toKind: 'entity' | 'concept';
  type: RelationType;
  description: string;
  sources: string[];
}

export interface NormalizedBatchDigest {
  files: string[];
  sources: DigestSourceSummary[];
  entities: DigestContribution[];
  concepts: DigestContribution[];
  relations: NormalizedRelation[];
  contradictions: { about: string; description: string; sources: string[] }[];
  openQuestions: string[];
}

export interface MergedEntity {
  name: string;
  kind: string;
  description: string;
  details: { text: string; sources: string[] }[];
  sources: string[];
}

export interface MergedRelation {
  from: string;
  fromKind: 'entity' | 'concept';
  to: string;
  toKind: 'entity' | 'concept';
  type: RelationType;
  description: string;
  sources: string[];
}

export interface MergedContradiction {
  about: string;
  description: string;
  sources: string[];
}

export interface MergedKnowledge {
  entities: MergedEntity[];
  concepts: MergedEntity[];
  relations: MergedRelation[];
  contradictions: MergedContradiction[];
  openQuestions: string[];
}

/** Saída bruta pedida ao modelo na síntese geral. */
export interface RawSynthesis {
  overview_markdown?: string;
  themes?: { title?: string; summary?: string; markdown?: string }[];
  key_findings?: string[];
  risks?: string[];
  open_questions?: string[];
  suggested_questions?: string[];
}

export interface SynthesisTheme {
  title: string;
  summary: string;
  markdown: string;
}

export interface SynthesisResult {
  overviewMarkdown: string;
  themes: SynthesisTheme[];
  keyFindings: string[];
  risks: string[];
  openQuestions: string[];
  suggestedQuestions: string[];
}

/* -------------------------------------------------------------------------- */
/*                            Execução e resultado                            */
/* -------------------------------------------------------------------------- */

export interface RunLogEntry {
  time: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface TopHub {
  title: string;
  degree: number;
  type: PageType;
}

export interface RunResult {
  ok: boolean;
  cancelled: boolean;
  kbPath: string;
  sourceRoot: string;
  folderName: string;
  domain: DomainKind;
  provider: ProviderId;
  model: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  filesScanned: number;
  filesIncluded: number;
  filesSkipped: number;
  filesAnalyzed: number;
  filesCached: number;
  batchesTotal: number;
  batchesAnalyzed: number;
  batchesCached: number;
  charsIncluded: number;
  rawSnapshots: number;
  pagesTotal: number;
  counts: {
    overview: number;
    sources: number;
    entities: number;
    concepts: number;
    synthesis: number;
    queries: number;
  };
  links: number;
  orphans: number;
  topHubs: TopHub[];
  keyFindings: string[];
  risks: string[];
  openQuestions: string[];
  suggestedQuestions: string[];
  warnings: string[];
  skippedReasons: { reason: string; count: number }[];
  /** Verdadeiro quando nada mudou e tudo foi reaproveitado do cache. */
  reused: boolean;
}

export interface RunState {
  id: string;
  status: 'idle' | 'running' | 'done' | 'error' | 'cancelled';
  stage: RunStage;
  stageLabel: string;
  percent: number;
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  batches: { total: number; current: number; cached: number; analyzed: number };
  logs: RunLogEntry[];
  result: RunResult | null;
  error: string | null;
}

export interface RunProgressEvent {
  stage?: RunStage;
  stageLabel?: string;
  percent?: number;
  message?: string;
  batches?: { total?: number; current?: number; cached?: number; analyzed?: number };
  log?: Omit<RunLogEntry, 'time'>;
  result?: RunResult | null;
  error?: string | null;
  status?: RunState['status'];
}

/* -------------------------------------------------------------------------- */
/*                                    Lint                                    */
/* -------------------------------------------------------------------------- */

export interface LintPageRef {
  path: string;
  title: string;
}

export interface LintBrokenLink extends LintPageRef {
  target: string;
}

export interface LintContradiction {
  about: string;
  description: string;
  sources: string[];
}

export interface LintReport {
  generatedAt: string;
  pages: number;
  links: number;
  orphans: LintPageRef[];
  brokenLinks: LintBrokenLink[];
  withoutSources: LintPageRef[];
  contradictions: LintContradiction[];
  suggestedQuestions: string[];
  ok: boolean;
  reportPath: string;
}

export type SemanticReviewKind = 'possible-staleness' | 'coverage-gap' | 'possible-contradiction';
export type SemanticReviewSeverity = 'low' | 'medium';

export interface SemanticReviewFinding {
  kind: SemanticReviewKind;
  severity: SemanticReviewSeverity;
  title: string;
  rationale: string;
  suggestedCheck: string;
  pagePaths: string[];
  sourcePaths: string[];
}

export interface SemanticReviewReport {
  generatedAt: string;
  provider: string;
  model: string;
  reviewedPages: string[];
  omittedPages: number;
  truncatedPages: number;
  reviewedSources: string[];
  omittedSources: number;
  findings: SemanticReviewFinding[];
  warnings: string[];
  reportPath: string;
}

export interface SemanticReviewUiState {
  status: 'running' | 'done' | 'error' | 'cancelled';
  report?: SemanticReviewReport;
  error?: string;
}

export interface WikiDiffFile {
  path: string;
  status: 'added' | 'updated' | 'removed';
  additions: string[];
  removals: string[];
  reordered?: boolean;
}

export interface WikiUpdateDiff {
  changedSources: string[];
  files: WikiDiffFile[];
  truncated: boolean;
  proposalId?: string;
  requiresDecision?: boolean;
  /** `answer` = integração de resposta em páginas existentes (sem edição manual em pasta temporária). */
  kind?: 'source' | 'answer' | 'version';
  /** Explicação curta do que foi integrado e onde. */
  note?: string;
}

/* -------------------------------------------------------------------------- */
/*                               Versionamento                                */
/* -------------------------------------------------------------------------- */

export interface WikiVersionInfo {
  /** Número semântico (0.0.1, 0.0.2…). */
  version: string;
  createdAt: string;
  note: string;
  pageCount: number;
  linkCount: number;
}

export interface WikiVersionsState {
  /** Mais recente primeiro. */
  versions: WikiVersionInfo[];
  latest: string | null;
  /** Conteúdo atual difere da última versão salva (ou não há versão). */
  dirty: boolean;
}

export interface VersionGraphStatus {
  nodes: Record<string, 'added' | 'removed' | 'changed'>;
  edges: Record<string, 'added' | 'removed'>;
}

export interface VersionCompareResult {
  from: string;
  /** Versão de destino ou `current`. */
  to: string;
  diff: WikiUpdateDiff;
  /** Grafo do destino acrescido dos nós e arestas removidos. */
  graph: GraphData;
  status: VersionGraphStatus;
  pages: { added: number; removed: number; changed: number };
  links: { added: number; removed: number };
}

export interface SourceChangesPending {
  changedPaths: string[];
  sourceRoot?: string;
  reviewQueued: boolean;
  reviewPending: boolean;
}

/* -------------------------------------------------------------------------- */
/*                              Consulta (Query)                              */
/* -------------------------------------------------------------------------- */

export interface AskSourceRef {
  path: string;
  title: string;
}

export type AskPhase = 'loading' | 'done' | 'error';

/** Cobertura declarada pelo modelo (`unknown` quando a linha de cobertura falta). */
export type AskCoverage = 'complete' | 'partial' | 'insufficient' | 'unknown';

/** Origem da resposta: só a wiki, ou wiki + trechos dos arquivos do projeto. */
export type AskMode = 'wiki' | 'code';

export interface AskEvidenceRef {
  path: string;
  startLine: number;
  endLine: number;
  kind: string;
}

/* -------------------------------------------------------------------------- */
/*                          Protocolo do Webview                              */
/* -------------------------------------------------------------------------- */

export interface AskResponsePayload {
  phase: AskPhase;
  question: string;
  answer?: string;
  sources?: AskSourceRef[];
  savedPath?: string;
  error?: string;
  mode?: AskMode;
  coverage?: AskCoverage;
  evidence?: AskEvidenceRef[];
  /** Páginas que receberam a resposta via "Integrar na wiki". */
  integratedPaths?: string[];
}

export interface InitPayload {
  kb: KbInfo | null;
  library: WikiLibraryItem[];
  queue: GenerationQueueItem[];
  pages: WikiPageMeta[];
  graph: GraphData;
  run: RunState;
  result: RunResult | null;
  settings: PublicSettings;
  initialTab: PanelTab;
  initialPage: WikiPageContent | null;
  initialAsk: AskResponsePayload | null;
  extensionVersion: string;
}

export interface NoticeAction {
  id: 'openSettings';
  label: string;
}

export type ExtToWebview =
  | { type: 'init'; payload: InitPayload }
  | { type: 'page'; page: WikiPageContent }
  | { type: 'wikiUpdated'; kb: KbInfo | null; pages: WikiPageMeta[]; graph: GraphData }
  | { type: 'libraryUpdated'; library: WikiLibraryItem[] }
  | { type: 'queueUpdated'; queue: GenerationQueueItem[] }
  | { type: 'outputRootSelected'; path: string }
  | { type: 'run'; run: RunState }
  | { type: 'settings'; settings: PublicSettings }
  | { type: 'models'; provider: ProviderId; models: ProviderModel[]; error?: string }
  | { type: 'testResult'; ok: boolean; message: string; model?: string }
  | { type: 'lint'; report: LintReport }
  | { type: 'semanticReview'; state: SemanticReviewUiState }
  | { type: 'wikiUpdateDiff'; diff: WikiUpdateDiff }
  | { type: 'sourceChangesPending'; state: SourceChangesPending }
  | { type: 'ask'; payload: AskResponsePayload }
  /** Indicador de carregamento: liga com `label`, desliga com `done`. `id` = tipo da ação. */
  | { type: 'activity'; id: string; label?: string; done?: boolean }
  | { type: 'codeSearchStatus'; status: 'received' | 'cancelled' | 'error'; error?: string }
  | { type: 'versions'; state: WikiVersionsState }
  | { type: 'versionCompare'; result: VersionCompareResult | null; showDiff?: boolean }
  | { type: 'tab'; tab: PanelTab; pagePath?: string; openAsk?: boolean }
  | { type: 'notice'; kind: 'info' | 'success' | 'warn' | 'error'; message: string; action?: NoticeAction };

export type WebviewToExt =
  | { type: 'ready' }
  | { type: 'openPage'; path: string }
  | { type: 'openTab'; tab: PanelTab }
  | { type: 'openWikiLibraryItem'; kbPath: string }
  | { type: 'closeWiki' }
  | { type: 'openWikiLibraryFolder'; kbPath: string }
  | { type: 'removeWikiLibraryItem'; kbPath: string }
  | { type: 'refreshWikiLibrary' }
  | { type: 'openInEditor'; path?: string }
  | { type: 'chooseOutputRoot' }
  | { type: 'openKbFolder' }
  | { type: 'startRun'; force?: boolean }
  | { type: 'cancelQueuedRun'; id: string }
  | { type: 'cancelRun' }
  | { type: 'lint' }
  | { type: 'semanticReview' }
  | { type: 'cancelSemanticReview' }
  | { type: 'reviewSourceChanges' }
  | { type: 'applyWikiUpdate'; proposalId: string }
  | { type: 'editWikiUpdate'; proposalId: string }
  | { type: 'rejectWikiUpdate'; proposalId: string }
  | { type: 'openExternal'; url: string }
  | { type: 'saveSettings'; request: SaveSettingsRequest }
  | { type: 'testConnection'; provider: ProviderId }
  | { type: 'listModels'; provider: ProviderId }
  | { type: 'ask'; question: string }
  | { type: 'askWithCode'; question: string }
  | { type: 'saveAnswer'; question: string; answer: string; sources: string[] }
  | { type: 'integrateAnswer'; question: string; answer: string }
  | { type: 'listVersions' }
  | { type: 'createVersion'; note?: string }
  | { type: 'compareVersions'; from: string; to: string; showDiff?: boolean }
  | { type: 'restoreVersion'; version: string }
  | { type: 'generateWiki' }
  | { type: 'openSettings' }
  | { type: 'refresh' };
