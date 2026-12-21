/**
 * Graph View do OpenLLM Wiki — inspirado no Graph View do Obsidian.
 *
 * Canvas 2D + d3-force. Recursos:
 *  - nós coloridos por tipo, tamanho por grau, rótulos com limiar de esmaecimento;
 *  - arestas curvas com direção opcional (setas) e espessura por peso;
 *  - hover destaca a vizinhança e mostra tooltip; clique abre a página;
 *  - arrastar nós (fixa durante o gesto), arrastar fundo (pan), roda (zoom);
 *  - painel de configurações com Filtros, Grupos, Exibição e Forças ao vivo;
 *  - legenda, controles de zoom, ajustar à tela e modo lista acessível;
 *  - fallback textual se o Canvas não estiver disponível e respeito a prefers-reduced-motion.
 */
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum
} from 'd3-force';
import type { GraphData, GraphEdge, GraphNode, PageType, VersionGraphStatus, WikiPageMeta } from '../types';
import { icon } from './icons';

/* -------------------------------------------------------------------------- */
/*                          Configurações do grafo                            */
/* -------------------------------------------------------------------------- */

export interface GraphSettings {
  search: string;
  showOrphans: boolean;
  visibleTypes: Record<string, boolean>;
  groupColors: Record<string, string>;
  arrows: boolean;
  /** 0–100: quanto maior, menos zoom é necessário para os rótulos aparecerem. */
  textFade: number;
  /** 0.5–2.0 */
  nodeSize: number;
  /** 0.5–2.5 */
  linkThickness: number;
  /** 0–1 */
  centerForce: number;
  /** 0–600 */
  repelForce: number;
  /** 0–2 */
  linkForce: number;
  /** 10–300 */
  linkDistance: number;
}

export const GRAPH_TYPE_ORDER: PageType[] = ['overview', 'source', 'entity', 'concept', 'synthesis', 'query', 'other'];

export const DEFAULT_TYPE_COLORS: Record<string, string> = {
  overview: '#FBBF24',
  source: '#34D399',
  entity: '#A78BFA',
  concept: '#22D3EE',
  synthesis: '#F472B6',
  query: '#60A5FA',
  other: '#94A3B8',
  index: '#94A3B8',
  log: '#64748B'
};

export const TYPE_LABELS: Record<string, string> = {
  overview: 'Visão geral',
  source: 'Fonte',
  entity: 'Entidade',
  concept: 'Conceito',
  synthesis: 'Síntese',
  query: 'Pergunta',
  other: 'Outro',
  index: 'Índice',
  log: 'Log'
};

export const TYPE_GROUP_LABELS: Record<string, string> = {
  overview: 'Visão geral',
  source: 'Fontes',
  entity: 'Entidades',
  concept: 'Conceitos',
  synthesis: 'Sínteses',
  query: 'Perguntas',
  other: 'Outros',
  index: 'Índice',
  log: 'Log'
};

export function typeColor(type: string, colors?: Record<string, string>): string {
  return (colors && colors[type]) || DEFAULT_TYPE_COLORS[type] || DEFAULT_TYPE_COLORS.other;
}

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] || type;
}

export function defaultGraphSettings(): GraphSettings {
  const visibleTypes: Record<string, boolean> = {};
  for (const t of GRAPH_TYPE_ORDER) {
    visibleTypes[t] = true;
  }
  return {
    search: '',
    showOrphans: true,
    visibleTypes,
    groupColors: { ...DEFAULT_TYPE_COLORS },
    arrows: true,
    textFade: 40,
    nodeSize: 1,
    linkThickness: 1,
    centerForce: 0.35,
    repelForce: 250,
    linkForce: 0.55,
    linkDistance: 78
  };
}

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

/** Valida dados persistidos (vscode.setState) e devolve configurações sempre seguras. */
export function normalizeGraphSettings(raw: unknown): GraphSettings {
  const base = defaultGraphSettings();
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  const src = raw as Partial<GraphSettings>;
  const out: GraphSettings = {
    search: typeof src.search === 'string' ? src.search.slice(0, 120) : base.search,
    showOrphans: typeof src.showOrphans === 'boolean' ? src.showOrphans : base.showOrphans,
    visibleTypes: { ...base.visibleTypes },
    groupColors: { ...base.groupColors },
    arrows: typeof src.arrows === 'boolean' ? src.arrows : base.arrows,
    textFade: clampNumber(src.textFade, base.textFade, 0, 100),
    nodeSize: clampNumber(src.nodeSize, base.nodeSize, 0.5, 2),
    linkThickness: clampNumber(src.linkThickness, base.linkThickness, 0.5, 2.5),
    centerForce: clampNumber(src.centerForce, base.centerForce, 0, 1),
    repelForce: clampNumber(src.repelForce, base.repelForce, 0, 600),
    linkForce: clampNumber(src.linkForce, base.linkForce, 0, 2),
    linkDistance: clampNumber(src.linkDistance, base.linkDistance, 10, 300)
  };
  if (src.visibleTypes && typeof src.visibleTypes === 'object') {
    for (const t of GRAPH_TYPE_ORDER) {
      const v = (src.visibleTypes as Record<string, unknown>)[t];
      if (typeof v === 'boolean') {
        out.visibleTypes[t] = v;
      }
    }
  }
  if (src.groupColors && typeof src.groupColors === 'object') {
    for (const t of GRAPH_TYPE_ORDER) {
      const v = (src.groupColors as Record<string, unknown>)[t];
      if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) {
        out.groupColors[t] = v.toUpperCase();
      }
    }
  }
  return out;
}

export function cloneGraphSettings(settings: GraphSettings): GraphSettings {
  return {
    ...settings,
    visibleTypes: { ...settings.visibleTypes },
    groupColors: { ...settings.groupColors }
  };
}

/* -------------------------------------------------------------------------- */
/*                            Utilidades internas                             */
/* -------------------------------------------------------------------------- */

interface SimNode extends GraphNode, SimulationNodeDatum {
  /** Raio base em unidades de mundo (antes do zoom e de nodeSize). */
  radius: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  id: string;
  source: SimNode | string;
  target: SimNode | string;
  weight: number;
  mutual: boolean;
}

const COMPARE_COLORS = {
  added: 'rgba(52,211,153,0.92)',
  removed: 'rgba(251,113,133,0.85)',
  changed: 'rgba(251,191,36,0.92)',
} as const;

export interface GraphViewCallbacks {
  onOpenPage: (path: string) => void;
  onSettingsChange: (settings: GraphSettings) => void;
  onNotice: (kind: 'info' | 'success' | 'warn' | 'error', message: string) => void;
}

interface Point {
  x: number;
  y: number;
}

interface Camera {
  x: number;
  y: number;
  zoom: number;
}

function normalizeText(text: string): string {
  return (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hashCode01(text: string): number {
  return (hashString(text) % 100000) / 100000;
}

/** Converte #RRGGBB em rgba(). Aceita qualquer string hex de 6 dígitos. */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  const a = clamp(alpha, 0, 1);
  if (!m) {
    return `rgba(148,163,184,${a})`;
  }
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${a})`;
}

function truncate(text: string, max: number): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 1))}…` : clean;
}

function formatRangeValue(key: string, value: number | boolean | string | Record<string, unknown>): string {
  if (typeof value !== 'number') {
    return '';
  }
  switch (key) {
    case 'textFade':
      return `${Math.round(value)}%`;
    case 'nodeSize':
    case 'linkThickness':
      return `${value.toFixed(2)}×`;
    case 'centerForce':
    case 'linkForce':
      return value.toFixed(2);
    case 'repelForce':
      return `${Math.round(value)}`;
    case 'linkDistance':
      return `${Math.round(value)} px`;
    default:
      return String(value);
  }
}

/* -------------------------------------------------------------------------- */
/*                                GraphView                                   */
/* -------------------------------------------------------------------------- */

export class GraphView {
  private readonly root: HTMLElement;
  private readonly callbacks: GraphViewCallbacks;
  private settings: GraphSettings;

  private readonly wrapper: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly tooltipEl: HTMLElement;
  private readonly drawerEl: HTMLElement;
  private readonly listPanelEl: HTMLElement;
  private readonly legendEl: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly listBtn: HTMLButtonElement;
  private readonly zoomGroup: HTMLElement;

  private ctx: CanvasRenderingContext2D | null = null;
  private fallbackMode = false;
  private readonly reducedMotion: boolean;
  private resizeObserver: ResizeObserver | null = null;

  private dims = { w: 0, h: 0, dpr: 1 };
  private readonly cam: Camera = { x: 0, y: 0, zoom: 1 };
  private cameraAnim: number | null = null;

  private baseNodes: GraphNode[] = [];
  private baseEdges: GraphEdge[] = [];
  private baseById = new Map<string, GraphNode>();
  private pagesByPath = new Map<string, WikiPageMeta>();
  private readonly positions = new Map<string, Point>();
  private visibleIds = new Set<string>();
  private adjacency = new Map<string, Set<string>>();

  private simulation: Simulation<SimNode, SimLink> | null = null;
  private simNodes: SimNode[] = [];
  private simLinks: SimLink[] = [];
  private simById = new Map<string, SimNode>();

  private hoveredId: string | null = null;
  private hoverNeighbors = new Set<string>();
  private selectedPath: string | null = null;
  private lastPointer: Point | null = null;

  private draggingNodeId: string | null = null;
  private dragMoved = false;
  private dragStart: Point = { x: 0, y: 0 };
  private panning = false;
  private panLast: Point = { x: 0, y: 0 };

  private rafId: number | null = null;
  private fitPending = true;
  private hasShownOnce = false;
  private persistTimer: number | null = null;
  private listOpen = false;
  private drawerOpen = false;
  private destroyed = false;
  private drawerTypesKey = '';
  private comparison: VersionGraphStatus | null = null;
  private spotlightId: string | null = null;
  private spotlightNeighbors = new Set<string>();
  private spotlightStart = 0;
  private spotlightEl!: HTMLElement;

  constructor(root: HTMLElement, initialSettings: GraphSettings, callbacks: GraphViewCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.settings = cloneGraphSettings(initialSettings);
    this.reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    root.innerHTML = this.template();
    this.wrapper = root.querySelector('.graph-canvas-wrap') as HTMLElement;
    this.canvas = root.querySelector('.graph-canvas') as HTMLCanvasElement;
    this.tooltipEl = root.querySelector('#graph-tooltip') as HTMLElement;
    this.spotlightEl = root.querySelector('#graph-spotlight') as HTMLElement;
    this.drawerEl = root.querySelector('#graph-drawer') as HTMLElement;
    this.listPanelEl = root.querySelector('#graph-list-panel') as HTMLElement;
    this.legendEl = root.querySelector('#graph-legend') as HTMLElement;
    this.statsEl = root.querySelector('#graph-stats') as HTMLElement;
    this.emptyEl = root.querySelector('#graph-empty') as HTMLElement;
    this.settingsBtn = root.querySelector('#graph-settings-btn') as HTMLButtonElement;
    this.listBtn = root.querySelector('#graph-list-btn') as HTMLButtonElement;
    this.zoomGroup = root.querySelector('.graph-zoom-group') as HTMLElement;

    try {
      this.ctx = this.canvas.getContext('2d');
    } catch {
      this.ctx = null;
    }
    if (!this.ctx) {
      this.enterFallback();
    }

    this.buildDrawer();
    this.bindEvents();
    this.updateChrome();
    this.updateLegend();
    this.updateEmpty();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.wrapper);
    }
    this.resize();
  }

  /* ------------------------------ Template ------------------------------- */

  private template(): string {
    return `
      <div class="graph-shell">
        <div class="graph-canvas-wrap">
          <canvas class="graph-canvas" tabindex="0" role="img"
            aria-label="Grafo de conexões da wiki. Use mais e menos para zoom, setas para mover, F para ajustar à tela e o botão Lista para navegar por páginas."></canvas>
          <div class="graph-topbar">
            <div class="graph-heading">
              <span class="eyebrow">Visualizador</span>
              <h2>Grafo de conexões</h2>
              <div class="graph-stats" id="graph-stats" aria-live="polite"></div>
            </div>
            <div class="graph-actions" role="toolbar" aria-label="Controles do grafo">
              <button type="button" class="icon-btn" id="graph-list-btn" aria-pressed="false" title="Ver como lista (navegação por teclado)" aria-label="Ver como lista">${icon('list', 17)}</button>
              <div class="graph-zoom-group" role="group" aria-label="Zoom">
                <button type="button" class="icon-btn" data-graph-action="zoom-in" title="Aumentar zoom (+)" aria-label="Aumentar zoom">${icon('plus', 17)}</button>
                <button type="button" class="icon-btn" data-graph-action="zoom-out" title="Diminuir zoom (−)" aria-label="Diminuir zoom">${icon('minus', 17)}</button>
                <button type="button" class="icon-btn" data-graph-action="fit" title="Ajustar à tela (F)" aria-label="Ajustar à tela">${icon('fit', 17)}</button>
              </div>
              <button type="button" class="icon-btn" id="graph-settings-btn" aria-expanded="false" aria-controls="graph-drawer" title="Configurações do grafo" aria-label="Configurações do grafo">${icon('settings', 17)}</button>
            </div>
          </div>
          <div class="graph-legend" id="graph-legend" aria-label="Legenda por tipo de página"></div>
          <div class="graph-hint">Arraste para mover · roda para zoom · clique para abrir</div>
          <div class="graph-tooltip" id="graph-tooltip" role="tooltip" hidden></div>
          <div class="graph-spotlight" id="graph-spotlight" role="status" aria-live="polite" hidden></div>
          <div class="graph-empty" id="graph-empty" hidden></div>
          <aside class="graph-drawer" id="graph-drawer" aria-label="Configurações do grafo" hidden></aside>
          <aside class="graph-list-panel" id="graph-list-panel" aria-label="Lista de nós do grafo" hidden></aside>
        </div>
      </div>`;
  }

  /* ---------------------------- Painel/Drawer ----------------------------- */

  private buildDrawer(): void {
    const s = this.settings;
    const counts = this.typeCounts();
    const presentTypes = GRAPH_TYPE_ORDER.filter((t) => (counts[t] || 0) > 0);
    this.drawerTypesKey = presentTypes.join('|');

    const typeFilters = presentTypes
      .map(
        (t) => `
          <label class="check-row">
            <input type="checkbox" data-graph-type="${t}" ${s.visibleTypes[t] !== false ? 'checked' : ''}>
            <span class="check-box" aria-hidden="true">${icon('check', 12)}</span>
            <span class="dot" data-dot-type="${t}" style="background:${typeColor(t, s.groupColors)}"></span>
            <span class="check-label">${TYPE_GROUP_LABELS[t] || t}</span>
            <span class="check-count">${counts[t] || 0}</span>
          </label>`
      )
      .join('');

    const colorRows = presentTypes
      .map(
        (t) => `
          <label class="color-row" title="Alterar cor de ${TYPE_GROUP_LABELS[t] || t}">
            <input type="color" data-graph-color="${t}" value="${typeColor(t, s.groupColors)}" aria-label="Cor de ${TYPE_GROUP_LABELS[t] || t}">
            <span class="dot" data-dot-type="${t}" style="background:${typeColor(t, s.groupColors)}"></span>
            <span class="color-label">${TYPE_GROUP_LABELS[t] || t}</span>
            <span class="check-count">${counts[t] || 0}</span>
          </label>`
      )
      .join('');

    const rangeRow = (key: keyof GraphSettings, label: string, min: number, max: number, step: number, hint = ''): string => {
      const value = s[key] as number;
      return `
        <div class="range-row">
          <div class="range-head">
            <label for="g-${key}" title="${hint}">${label}</label>
            <output data-range-value="${key}" for="g-${key}">${formatRangeValue(String(key), value)}</output>
          </div>
          <input type="range" id="g-${key}" data-graph-range="${String(key)}" min="${min}" max="${max}" step="${step}" value="${value}">
        </div>`;
    };

    this.drawerEl.innerHTML = `
      <div class="drawer-head">
        <div>
          <span class="eyebrow">Ajustes visuais</span>
          <h3>Configurações do grafo</h3>
        </div>
        <div class="drawer-head-actions">
          <button type="button" class="btn btn-ghost btn-xs" data-graph-action="reset" title="Restaurar configurações padrão do grafo">${icon('reset', 13)}<span>Padrões</span></button>
          <button type="button" class="icon-btn icon-btn-sm" data-graph-action="close-drawer" aria-label="Fechar configurações do grafo" title="Fechar">${icon('close', 15)}</button>
        </div>
      </div>
      <div class="drawer-scroll">
        <section class="drawer-section" aria-labelledby="gd-filters">
          <h4 id="gd-filters">Filtros</h4>
          <label class="field" for="graph-search">
            <span class="field-label">Buscar páginas</span>
            <span class="input-with-icon">
              ${icon('search', 14)}
              <input type="search" id="graph-search" placeholder="Título, resumo ou tag..." autocomplete="off" spellcheck="false" value="${this.escapeAttr(s.search)}">
            </span>
          </label>
          <div class="switch-row">
            <span id="g-showOrphans-label">Mostrar órfãos</span>
            <label class="switch">
              <input type="checkbox" data-graph-setting="showOrphans" aria-labelledby="g-showOrphans-label" ${s.showOrphans ? 'checked' : ''}>
              <span class="switch-track" aria-hidden="true"></span>
            </label>
          </div>
          <div class="type-filter-list" role="group" aria-label="Tipos de página visíveis">
            ${typeFilters || '<p class="section-hint">Nenhuma página no grafo ainda.</p>'}
          </div>
        </section>

        <section class="drawer-section" aria-labelledby="gd-groups">
          <h4 id="gd-groups">Grupos</h4>
          <p class="section-hint">Cores por tipo de página. Clique para personalizar.</p>
          <div class="color-list">${colorRows || '<p class="section-hint">Sem grupos ainda.</p>'}</div>
        </section>

        <section class="drawer-section" aria-labelledby="gd-display">
          <h4 id="gd-display">Exibição</h4>
          <div class="switch-row">
            <span id="g-arrows-label">Setas de direção</span>
            <label class="switch">
              <input type="checkbox" data-graph-setting="arrows" aria-labelledby="g-arrows-label" ${s.arrows ? 'checked' : ''}>
              <span class="switch-track" aria-hidden="true"></span>
            </label>
          </div>
          ${rangeRow('textFade', 'Esmaecimento dos rótulos', 0, 100, 1, 'Quanto maior, menos zoom é preciso para os nomes aparecerem.')}
          ${rangeRow('nodeSize', 'Tamanho dos nós', 0.5, 2, 0.05)}
          ${rangeRow('linkThickness', 'Espessura dos links', 0.5, 2.5, 0.05)}
        </section>

        <section class="drawer-section" aria-labelledby="gd-forces">
          <h4 id="gd-forces">Forças</h4>
          ${rangeRow('centerForce', 'Força central', 0, 1, 0.01, 'Compacta o grafo em direção ao centro.')}
          ${rangeRow('repelForce', 'Repulsão', 0, 600, 10, 'O quanto os nós se afastam entre si.')}
          ${rangeRow('linkForce', 'Força do link', 0, 2, 0.05, 'Rigidez das ligações, como um elástico.')}
          ${rangeRow('linkDistance', 'Distância do link', 10, 300, 5, 'Comprimento das linhas entre as páginas.')}
        </section>

        <p class="drawer-foot">As alterações são aplicadas ao vivo e lembradas neste painel.</p>
      </div>`;
  }

  private escapeAttr(text: string): string {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  private escapeHtml(text: string): string {
    return this.escapeAttr(text).replace(/'/g, '&#39;');
  }

  private syncDrawerControls(): void {
    const s = this.settings;
    const search = this.drawerEl.querySelector('#graph-search') as HTMLInputElement | null;
    if (search) {
      search.value = s.search;
    }
    this.drawerEl.querySelectorAll<HTMLInputElement>('input[data-graph-range]').forEach((el) => {
      const key = el.dataset.graphRange as keyof GraphSettings;
      el.value = String(s[key]);
    });
    this.drawerEl.querySelectorAll<HTMLOutputElement>('output[data-range-value]').forEach((el) => {
      const key = el.dataset.rangeValue as keyof GraphSettings;
      el.textContent = formatRangeValue(String(key), s[key] as number);
    });
    this.drawerEl.querySelectorAll<HTMLInputElement>('input[data-graph-setting]').forEach((el) => {
      const key = el.dataset.graphSetting as 'showOrphans' | 'arrows';
      el.checked = Boolean(s[key]);
    });
    this.drawerEl.querySelectorAll<HTMLInputElement>('input[data-graph-type]').forEach((el) => {
      el.checked = s.visibleTypes[el.dataset.graphType || ''] !== false;
    });
    this.drawerEl.querySelectorAll<HTMLInputElement>('input[data-graph-color]').forEach((el) => {
      const t = el.dataset.graphColor || '';
      el.value = typeColor(t, s.groupColors);
    });
  }

  private setDrawerOpen(open: boolean, focusBack = true): void {
    this.drawerOpen = open;
    this.drawerEl.hidden = !open;
    this.settingsBtn.setAttribute('aria-expanded', String(open));
    this.settingsBtn.classList.toggle('is-active', open);
    if (!open && focusBack) {
      this.settingsBtn.focus({ preventScroll: true });
    } else if (open) {
      const search = this.drawerEl.querySelector('#graph-search') as HTMLInputElement | null;
      search?.focus({ preventScroll: true });
    }
  }

  /* ----------------------------- Modo lista ------------------------------ */

  private setListOpen(open: boolean, focusBack = true): void {
    this.listOpen = open;
    this.listPanelEl.hidden = !open;
    this.listBtn.setAttribute('aria-pressed', String(open));
    this.listBtn.classList.toggle('is-active', open);
    if (open) {
      this.rebuildList();
    } else if (focusBack) {
      this.listBtn.focus({ preventScroll: true });
    }
  }

  private rebuildList(): void {
    if (!this.listOpen) {
      return;
    }
    const s = this.settings;
    const visible = this.simNodes
      .slice()
      .sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title, 'pt-BR'));
    const rows = visible
      .map((n) => {
        const color = typeColor(n.type, s.groupColors);
        const neighbors = this.adjacency.get(n.id)?.size ?? 0;
        return `
          <li>
            <button type="button" class="node-row" data-open-node="${this.escapeAttr(n.path)}">
              <span class="dot" style="background:${color}"></span>
              <span class="node-row-main">
                <span class="node-row-title">${this.escapeHtml(n.title)}</span>
                ${n.summary ? `<span class="node-row-summary">${this.escapeHtml(truncate(n.summary, 110))}</span>` : ''}
              </span>
              <span class="node-row-degree" title="${neighbors} conexões">${neighbors}</span>
            </button>
          </li>`;
      })
      .join('');
    const note = this.fallbackMode
      ? `<div class="graph-fallback-note">${icon('info', 15)}<span>Seu ambiente não permitiu desenhar o canvas. O grafo continua disponível em lista, com todas as páginas e conexões.</span></div>`
      : '';
    this.listPanelEl.innerHTML = `
      <div class="list-head">
        <div>
          <span class="eyebrow">Modo lista</span>
          <h3>Páginas e conexões</h3>
        </div>
        <button type="button" class="icon-btn icon-btn-sm" data-graph-action="close-list" aria-label="Fechar lista" title="Fechar">${icon('close', 15)}</button>
      </div>
      ${note}
      <p class="list-hint">Use Tab para percorrer e Enter para abrir uma página. O número à direita é a quantidade de conexões.</p>
      ${
        rows
          ? `<ul class="graph-node-list">${rows}</ul>`
          : `<p class="list-empty">${this.baseNodes.length === 0 ? 'Ainda não há páginas no grafo.' : 'Nenhuma página corresponde aos filtros atuais.'}</p>`
      }`;
  }

  private enterFallback(): void {
    this.fallbackMode = true;
    this.root.classList.add('is-fallback');
    this.wrapper.classList.add('is-fallback');
    this.canvas.setAttribute('hidden', '');
    this.zoomGroup.setAttribute('hidden', '');
    this.settingsBtn.setAttribute('hidden', '');
    this.drawerEl.hidden = true;
    this.listBtn.classList.add('is-active');
    this.listBtn.setAttribute('aria-pressed', 'true');
    this.listOpen = true;
    this.listPanelEl.hidden = false;
  }

  /* ------------------------------- Eventos -------------------------------- */

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointerleave', () => this.onPointerLeave());
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('keydown', (e) => this.onCanvasKeyDown(e));

    this.root.addEventListener('click', (e) => this.onRootClick(e));
    this.drawerEl.addEventListener('input', (e) => this.onDrawerInput(e));
    this.drawerEl.addEventListener('change', (e) => this.onDrawerChange(e));
    this.root.addEventListener('keydown', (e) => this.onRootKeyDown(e));
  }

  private onRootClick(e: Event): void {
    const target = e.target as HTMLElement | null;
    if (!target) {
      return;
    }
    const openBtn = target.closest('[data-open-node]') as HTMLElement | null;
    if (openBtn) {
      const path = openBtn.dataset.openNode || '';
      if (path) {
        this.callbacks.onOpenPage(path);
      }
      return;
    }
    const actionBtn = target.closest('[data-graph-action]') as HTMLElement | null;
    if (actionBtn) {
      const action = actionBtn.dataset.graphAction;
      switch (action) {
        case 'zoom-in':
          this.zoomAt(this.dims.w / 2, this.dims.h / 2, 1.25);
          break;
        case 'zoom-out':
          this.zoomAt(this.dims.w / 2, this.dims.h / 2, 1 / 1.25);
          break;
        case 'fit':
          this.fit(true);
          break;
        case 'spotlight-clear':
          this.setSpotlight(null);
          break;
        case 'spotlight-center':
          if (this.spotlightId) {
            this.focusNode(this.spotlightId);
          }
          break;
        case 'reset':
          this.resetSettings();
          break;
        case 'close-drawer':
          this.setDrawerOpen(false, true);
          break;
        case 'close-list':
          this.setListOpen(false, true);
          break;
        default:
          break;
      }
      return;
    }
    if (target.closest('#graph-settings-btn')) {
      this.setDrawerOpen(!this.drawerOpen, true);
      return;
    }
    if (target.closest('#graph-list-btn')) {
      this.setListOpen(!this.listOpen, true);
    }
  }

  private onRootKeyDown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') {
      return;
    }
    if (this.listOpen) {
      e.stopPropagation();
      this.setListOpen(false, true);
    } else if (this.drawerOpen) {
      e.stopPropagation();
      this.setDrawerOpen(false, true);
    } else if (this.spotlightId) {
      e.stopPropagation();
      this.setSpotlight(null);
    }
  }

  private onDrawerInput(e: Event): void {
    const target = e.target as HTMLInputElement | null;
    if (!target) {
      return;
    }
    if (target.id === 'graph-search') {
      this.settings.search = target.value || '';
      this.onStructuralFilterChange();
      return;
    }
    if (target.dataset.graphRange) {
      const key = target.dataset.graphRange as keyof GraphSettings;
      const value = Number(target.value);
      if (typeof this.settings[key] !== 'number' || !Number.isFinite(value)) {
        return;
      }
      (this.settings as unknown as Record<string, number>)[String(key)] = value;
      const output = this.drawerEl.querySelector(`output[data-range-value="${String(key)}"]`);
      if (output) {
        output.textContent = formatRangeValue(String(key), value);
      }
      if (key === 'centerForce' || key === 'repelForce' || key === 'linkForce' || key === 'linkDistance') {
        this.reheat(0.5);
      } else {
        this.scheduleDraw();
      }
      this.queuePersist();
      return;
    }
    if (target.dataset.graphColor) {
      const t = target.dataset.graphColor;
      if (/^#[0-9a-fA-F]{6}$/.test(target.value)) {
        this.settings.groupColors[t] = target.value.toUpperCase();
        this.refreshColorDots(t);
        this.updateLegend();
        this.scheduleDraw();
        this.queuePersist();
      }
    }
  }

  private onDrawerChange(e: Event): void {
    const target = e.target as HTMLInputElement | null;
    if (!target) {
      return;
    }
    if (target.dataset.graphSetting === 'showOrphans') {
      this.settings.showOrphans = target.checked;
      this.onStructuralFilterChange();
      return;
    }
    if (target.dataset.graphSetting === 'arrows') {
      this.settings.arrows = target.checked;
      this.scheduleDraw();
      this.queuePersist();
      return;
    }
    if (target.dataset.graphType) {
      const t = target.dataset.graphType;
      this.settings.visibleTypes[t] = target.checked;
      this.onStructuralFilterChange();
    }
  }

  private refreshColorDots(type: string): void {
    const color = typeColor(type, this.settings.groupColors);
    this.drawerEl.querySelectorAll<HTMLElement>(`[data-dot-type="${type}"]`).forEach((dot) => {
      dot.style.background = color;
    });
    const colorInput = this.drawerEl.querySelector(`input[data-graph-color="${type}"]`) as HTMLInputElement | null;
    if (colorInput && colorInput.value.toUpperCase() !== color.toUpperCase()) {
      colorInput.value = color;
    }
  }

  private resetSettings(): void {
    const search = '';
    this.settings = defaultGraphSettings();
    this.settings.search = search;
    this.buildDrawer();
    this.onStructuralFilterChange();
    this.updateLegend();
    this.updateChrome();
    const resetBtn = this.drawerEl.querySelector('[data-graph-action="reset"]') as HTMLElement | null;
    resetBtn?.focus({ preventScroll: true });
    this.callbacks.onNotice('info', 'Configurações do grafo restauradas.');
  }

  private onStructuralFilterChange(): void {
    this.visibleIds = this.computeVisibleIds();
    this.rebuildSimulation(true);
    this.updateChrome();
    this.updateEmpty();
    if (this.listOpen) {
      this.rebuildList();
    }
    this.queuePersist();
    this.scheduleDraw();
  }

  private queuePersist(): void {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
    }
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      this.callbacks.onSettingsChange(cloneGraphSettings(this.settings));
    }, 120);
  }

  /* ------------------------------ Dados/API ------------------------------- */

  setData(graph: GraphData | null | undefined, pages?: WikiPageMeta[]): void {
    if (this.destroyed) {
      return;
    }
    const previousCount = this.baseNodes.length;
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const edges = Array.isArray(graph?.edges) ? graph.edges : [];
    if (pages) {
      this.pagesByPath = new Map(pages.map((p) => [p.path, p]));
    }
    this.baseNodes = nodes.slice();
    this.baseEdges = edges.slice();
    this.baseById = new Map(this.baseNodes.map((n) => [n.id, n]));

    // Descarta posições de nós que não existem mais.
    for (const id of Array.from(this.positions.keys())) {
      if (!this.baseById.has(id)) {
        this.positions.delete(id);
      }
    }
    if (this.selectedPath && !this.baseById.has(this.selectedPath)) {
      this.selectedPath = null;
    }
    if (this.hoveredId && !this.baseById.has(this.hoveredId)) {
      this.hoveredId = null;
      this.hoverNeighbors.clear();
      this.tooltipEl.hidden = true;
    }

    this.visibleIds = this.computeVisibleIds();
    this.rebuildSimulation(true);
    if (this.spotlightId) {
      if (this.simById.has(this.spotlightId)) {
        this.spotlightNeighbors = new Set([this.spotlightId, ...(this.adjacency.get(this.spotlightId) ?? [])]);
      } else {
        this.setSpotlight(null);
      }
    }
    if (previousCount === 0 && this.baseNodes.length > 0 && !this.hasShownOnce) {
      this.fitPending = true;
    }
    // O painel é construído antes dos dados (para o layout inicial); quando os tipos
    // presentes mudam, ele é remontado para refletir filtros, grupos e contagens.
    const typesKey = GRAPH_TYPE_ORDER.filter((t) => this.baseNodes.some((n) => n.type === t)).join('|');
    if (typesKey !== this.drawerTypesKey) {
      this.buildDrawer();
    }
    this.updateLegend();
    this.updateChrome();
    this.updateEmpty();
    if (this.listOpen) {
      this.rebuildList();
    }
    this.scheduleDraw();
  }

  /** Destaca nós/arestas adicionados, removidos e alterados entre duas versões (`null` desliga). */
  setComparison(status: VersionGraphStatus | null): void {
    this.comparison = status;
    this.scheduleDraw();
  }

  /** Chamado quando a aba Grafo fica visível. */
  onShown(): void {
    if (this.destroyed) {
      return;
    }
    this.hasShownOnce = true;
    this.resize();
    if (this.fitPending && this.dims.w > 0 && this.dims.h > 0) {
      this.fitPending = false;
      this.fit(false);
    }
    this.scheduleDraw();
  }

  setSelectedPath(path: string | null): void {
    this.selectedPath = path;
    this.scheduleDraw();
  }

  /** Centraliza a câmera em um nó específico (botão "Ver no grafo"). */
  focusNode(path: string, notifyIfHidden = true): void {
    const node = this.baseById.get(path);
    if (!node) {
      return;
    }
    const simNode = this.simById.get(path);
    if (!simNode || !this.visibleIds.has(path)) {
      if (notifyIfHidden) {
        this.callbacks.onNotice('info', 'Esta página está oculta pelos filtros do grafo. Ajuste os filtros para vê-la.');
      }
      return;
    }
    this.selectedPath = path;
    this.setSpotlight(path);
    const targetZoom = Math.max(this.cam.zoom, 1.35);
    this.animateCamera({ x: simNode.x ?? 0, y: simNode.y ?? 0, zoom: targetZoom }, this.reducedMotion ? 0 : 420);
    this.scheduleDraw();
  }

  /** Destaca fortemente um nó ("você está aqui") até o usuário dispensar. */
  setSpotlight(path: string | null): void {
    const node = path ? this.simById.get(path) : undefined;
    if (!path || !node) {
      this.spotlightId = null;
      this.spotlightNeighbors = new Set();
      this.spotlightEl.hidden = true;
      this.spotlightEl.innerHTML = '';
      this.scheduleDraw();
      return;
    }
    this.spotlightId = path;
    this.spotlightStart = performance.now();
    this.spotlightNeighbors = new Set([path, ...(this.adjacency.get(path) ?? [])]);
    const color = typeColor(node.type, this.settings.groupColors);
    const peers = this.spotlightNeighbors.size - 1;
    this.spotlightEl.style.setProperty('--spot-color', color);
    this.spotlightEl.innerHTML = `
      <span class="spot-beacon" aria-hidden="true"><i></i></span>
      <div class="spot-text">
        <span class="spot-eyebrow">Você está aqui</span>
        <strong class="spot-title">${this.escapeHtml(node.title)}</strong>
        <span class="spot-meta">${this.escapeHtml(typeLabel(node.type))} · ${peers} ${peers === 1 ? 'conexão destacada' : 'conexões destacadas'}</span>
      </div>
      <div class="spot-actions">
        <button type="button" class="btn btn-primary btn-xs" data-open-node="${this.escapeHtml(path)}" title="Voltar para a página">${icon('book', 13)}<span>Abrir página</span></button>
        <button type="button" class="icon-btn" data-graph-action="spotlight-center" title="Centralizar novamente" aria-label="Centralizar novamente">${icon('fit', 14)}</button>
        <button type="button" class="icon-btn" data-graph-action="spotlight-clear" title="Remover destaque (Esc)" aria-label="Remover destaque">${icon('close', 14)}</button>
      </div>`;
    this.spotlightEl.hidden = false;
    this.spotlightEl.classList.remove('is-enter');
    void this.spotlightEl.offsetWidth;
    this.spotlightEl.classList.add('is-enter');
    this.scheduleDraw();
  }

  resize(): void {
    if (this.fallbackMode) {
      return;
    }
    const rect = this.wrapper.getBoundingClientRect();
    const w = Math.max(0, Math.round(rect.width));
    const h = Math.max(0, Math.round(rect.height));
    if (w === 0 || h === 0) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    if (w === this.dims.w && h === this.dims.h && dpr === this.dims.dpr) {
      return;
    }
    this.dims = { w, h, dpr };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.scheduleDraw();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.simulation) {
      this.simulation.stop();
      this.simulation = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.cameraAnim !== null) {
      cancelAnimationFrame(this.cameraAnim);
      this.cameraAnim = null;
    }
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }

  /* --------------------------- Dados derivados ---------------------------- */

  private typeCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const n of this.baseNodes) {
      counts[n.type] = (counts[n.type] || 0) + 1;
    }
    return counts;
  }

  private computeVisibleIds(): Set<string> {
    const s = this.settings;
    const terms = normalizeText(s.search).split(/\s+/).filter(Boolean);
    const ids = new Set<string>();
    for (const n of this.baseNodes) {
      const t = n.type || 'other';
      if (s.visibleTypes[t] === false) {
        continue;
      }
      if (!s.showOrphans && (n.degree || 0) <= 0) {
        continue;
      }
      if (terms.length > 0) {
        const haystack = normalizeText(`${n.title} ${n.summary || ''} ${(n.tags || []).join(' ')}`);
        if (!terms.every((term) => haystack.includes(term))) {
          continue;
        }
      }
      ids.add(n.id);
    }
    return ids;
  }

  private baseRadius(node: Pick<GraphNode, 'degree' | 'type'>): number {
    const deg = Math.max(0, node.degree || 0);
    const overviewBonus = node.type === 'overview' ? 1.8 : 0;
    return 4.2 + Math.min(9, Math.sqrt(deg) * 1.9) + overviewBonus;
  }

  private screenRadius(node: SimNode): number {
    const zoomFactor = clamp(Math.pow(this.cam.zoom, 0.5), 0.45, 1.9);
    return Math.max(2.8, node.radius * this.settings.nodeSize * zoomFactor);
  }

  private endNode(value: SimNode | string | number): SimNode | null {
    if (value && typeof value === 'object') {
      return value as SimNode;
    }
    if (typeof value === 'string') {
      return this.simById.get(value) || null;
    }
    return null;
  }

  private initialPosition(node: GraphNode): Point {
    const h1 = hashCode01(`${node.id}#a`);
    const h2 = hashCode01(`${node.id}#b`);
    const h3 = hashCode01(`${node.id}#c`);
    const typeIdx = Math.max(0, GRAPH_TYPE_ORDER.indexOf(node.type));
    const sector = (typeIdx / GRAPH_TYPE_ORDER.length) * Math.PI * 2;
    const angle = sector + (h1 - 0.5) * 1.7 + (h3 - 0.5) * 0.35;
    const radius = 85 + h2 * 175;
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.78 };
  }

  private savePositions(): void {
    if (!this.simulation) {
      return;
    }
    for (const n of this.simulation.nodes()) {
      if (Number.isFinite(n.x) && Number.isFinite(n.y)) {
        this.positions.set(n.id, { x: n.x as number, y: n.y as number });
      }
    }
  }

  private rebuildSimulation(preservePositions: boolean): void {
    this.savePositions();
    if (this.simulation) {
      this.simulation.stop();
    }
    if (this.hoveredId && !this.visibleIds.has(this.hoveredId)) {
      this.hoveredId = null;
      this.hoverNeighbors.clear();
      this.tooltipEl.hidden = true;
    }

    this.simNodes = [];
    this.simById = new Map();
    let allHadPosition = true;
    for (const base of this.baseNodes) {
      if (!this.visibleIds.has(base.id)) {
        continue;
      }
      const preserved = preservePositions ? this.positions.get(base.id) : undefined;
      if (!preserved) {
        allHadPosition = false;
      }
      const pos = preserved || this.initialPosition(base);
      const simNode: SimNode = {
        ...base,
        radius: this.baseRadius(base),
        x: pos.x,
        y: pos.y,
        vx: 0,
        vy: 0
      };
      this.simNodes.push(simNode);
      this.simById.set(base.id, simNode);
    }

    this.simLinks = [];
    for (const edge of this.baseEdges) {
      if (!this.visibleIds.has(edge.source) || !this.visibleIds.has(edge.target)) {
        continue;
      }
      if (edge.source === edge.target) {
        continue;
      }
      this.simLinks.push({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        weight: Math.max(1, edge.weight || 1),
        mutual: Boolean(edge.mutual)
      });
    }

    this.adjacency = new Map();
    for (const l of this.simLinks) {
      const sId = typeof l.source === 'string' ? l.source : l.source.id;
      const tId = typeof l.target === 'string' ? l.target : l.target.id;
      if (!this.adjacency.has(sId)) {
        this.adjacency.set(sId, new Set());
      }
      if (!this.adjacency.has(tId)) {
        this.adjacency.set(tId, new Set());
      }
      this.adjacency.get(sId)?.add(tId);
      this.adjacency.get(tId)?.add(sId);
    }

    if (this.simNodes.length === 0) {
      this.simulation = forceSimulation<SimNode, SimLink>([]).stop();
      this.simulation.on('tick', () => this.scheduleDraw());
      this.scheduleDraw();
      return;
    }

    const simulation = forceSimulation<SimNode, SimLink>(this.simNodes).stop();
    this.simulation = simulation;
    this.configureForces();

    // Pré-assentamento: primeira montagem precisa de mais ticks para um layout bonito;
    // filtros que preservam posições precisam de poucos.
    if (this.reducedMotion) {
      simulation.tick(allHadPosition ? 70 : 320);
      simulation.alpha(0);
      this.savePositions();
      this.scheduleDraw();
      return;
    }
    simulation.tick(allHadPosition ? 16 : 170);
    this.savePositions();
    simulation.on('tick', () => {
      this.savePositions();
      this.scheduleDraw();
    });
    simulation.alpha(allHadPosition ? 0.18 : 0.1).restart();
    this.scheduleDraw();
  }

  private configureForces(): void {
    const sim = this.simulation;
    if (!sim) {
      return;
    }
    const s = this.settings;
    const linkForce = forceLink<SimNode, SimLink>(this.simLinks)
      .id((d) => d.id)
      .distance((l) => {
        const src = this.endNode(l.source);
        const tgt = this.endNode(l.target);
        const degreeBonus = Math.min(38, ((src?.degree || 0) + (tgt?.degree || 0)) * 1.3);
        return s.linkDistance + degreeBonus;
      })
      .strength(() => Math.max(0, Math.min(1, s.linkForce * 0.8)));

    const charge = forceManyBody<SimNode>()
      .strength(-Math.max(0, s.repelForce))
      .distanceMin(22)
      .distanceMax(1700);

    const collide = forceCollide<SimNode>()
      .radius((n) => n.radius + 7)
      .strength(0.85)
      .iterations(2);

    const centerStrength = 0.015 + s.centerForce * 0.17;
    sim.force('link', linkForce);
    sim.force('charge', charge);
    sim.force('collide', collide);
    sim.force('x', forceX<SimNode>(0).strength(centerStrength));
    sim.force('y', forceY<SimNode>(0).strength(centerStrength));
  }

  private reheat(alpha: number): void {
    const sim = this.simulation;
    if (!sim) {
      return;
    }
    this.configureForces();
    if (this.simNodes.length === 0) {
      return;
    }
    if (this.reducedMotion) {
      sim.tick(90);
      this.savePositions();
      this.scheduleDraw();
      return;
    }
    sim.alpha(Math.max(0.08, alpha)).restart();
  }

  /* ------------------------------ Câmera ---------------------------------- */

  private worldToScreen(wx: number, wy: number): Point {
    return {
      x: this.dims.w / 2 + (wx - this.cam.x) * this.cam.zoom,
      y: this.dims.h / 2 + (wy - this.cam.y) * this.cam.zoom
    };
  }

  private screenToWorld(sx: number, sy: number): Point {
    return {
      x: this.cam.x + (sx - this.dims.w / 2) / this.cam.zoom,
      y: this.cam.y + (sy - this.dims.h / 2) / this.cam.zoom
    };
  }

  private zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.screenToWorld(sx, sy);
    const next = clamp(this.cam.zoom * factor, 0.12, 4.5);
    this.cam.zoom = next;
    this.cam.x = before.x - (sx - this.dims.w / 2) / next;
    this.cam.y = before.y - (sy - this.dims.h / 2) / next;
    this.scheduleDraw();
  }

  private animateCamera(target: Camera, duration: number): void {
    if (this.cameraAnim !== null) {
      cancelAnimationFrame(this.cameraAnim);
      this.cameraAnim = null;
    }
    if (this.reducedMotion || duration <= 0) {
      this.cam.x = target.x;
      this.cam.y = target.y;
      this.cam.zoom = target.zoom;
      this.scheduleDraw();
      return;
    }
    const from = { ...this.cam };
    const start = performance.now();
    const step = (now: number): void => {
      const t = clamp((now - start) / duration, 0, 1);
      const e = 1 - Math.pow(1 - t, 3);
      this.cam.x = from.x + (target.x - from.x) * e;
      this.cam.y = from.y + (target.y - from.y) * e;
      this.cam.zoom = from.zoom + (target.zoom - from.zoom) * e;
      this.scheduleDraw();
      if (t < 1) {
        this.cameraAnim = requestAnimationFrame(step);
      } else {
        this.cameraAnim = null;
      }
    };
    this.cameraAnim = requestAnimationFrame(step);
  }

  private fit(animate: boolean): void {
    if (this.dims.w === 0 || this.dims.h === 0) {
      this.fitPending = true;
      return;
    }
    const nodes = this.simNodes.filter((n) => Number.isFinite(n.x) && Number.isFinite(n.y));
    if (nodes.length === 0) {
      const target = { x: 0, y: 0, zoom: 1 };
      if (animate) {
        this.animateCamera(target, 260);
      } else {
        this.cam.x = 0;
        this.cam.y = 0;
        this.cam.zoom = 1;
        this.scheduleDraw();
      }
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      const x = n.x as number;
      const y = n.y as number;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const compact = this.dims.w < 600;
    const padX = compact ? 14 : Math.min(150, this.dims.w * 0.12);
    const padTop = compact ? 56 : Math.min(150, this.dims.h * 0.2);
    const padBottom = compact ? 84 : Math.min(110, this.dims.h * 0.16);
    const usableW = Math.max(80, this.dims.w - padX * 2);
    const usableH = Math.max(80, this.dims.h - padTop - padBottom);
    const bw = Math.max(80, maxX - minX);
    const bh = Math.max(80, maxY - minY);
    const zoom = clamp(Math.min(usableW / bw, usableH / bh), compact ? 0.24 : 0.2, 1.85);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    // Centraliza o conteúdo na área útil (descontando barras superior/inferior).
    const shiftY = (padBottom - padTop) / (2 * zoom);
    const target: Camera = { x: cx, y: cy + shiftY, zoom };
    if (animate) {
      this.animateCamera(target, 280);
    } else {
      this.cam.x = target.x;
      this.cam.y = target.y;
      this.cam.zoom = target.zoom;
      this.scheduleDraw();
    }
  }

  /* ---------------------------- Ponteiros/Teclado -------------------------- */

  private pointerPos(e: PointerEvent | WheelEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private hitTest(sx: number, sy: number): SimNode | null {
    let best: SimNode | null = null;
    let bestDist = Infinity;
    for (const n of this.simNodes) {
      const sp = this.worldToScreen(n.x ?? 0, n.y ?? 0);
      const r = this.screenRadius(n);
      const hitR = Math.max(r + 4, 10);
      const dx = sx - sp.x;
      const dy = sy - sp.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= hitR && dist < bestDist) {
        best = n;
        bestDist = dist;
      }
    }
    return best;
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === 'mouse') {
      return;
    }
    this.canvas.focus({ preventScroll: true });
    if (this.cameraAnim !== null) {
      cancelAnimationFrame(this.cameraAnim);
      this.cameraAnim = null;
    }
    const pos = this.pointerPos(e);
    this.lastPointer = pos;
    const node = this.hitTest(pos.x, pos.y);
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Alguns ambientes podem não suportar captura; o gesto continua.
    }
    if (node) {
      this.draggingNodeId = node.id;
      this.dragMoved = false;
      this.dragStart = pos;
      node.fx = node.x;
      node.fy = node.y;
      this.tooltipEl.hidden = true;
      this.canvas.style.cursor = 'grabbing';
      this.simulation?.alphaTarget(0.16).restart();
    } else {
      this.panning = true;
      this.panLast = pos;
      this.canvas.style.cursor = 'grabbing';
      this.setHover(null, pos);
    }
  }

  private onPointerMove(e: PointerEvent): void {
    const pos = this.pointerPos(e);
    this.lastPointer = pos;

    if (this.draggingNodeId) {
      const node = this.simById.get(this.draggingNodeId);
      if (!node) {
        return;
      }
      if (!this.dragMoved && Math.hypot(pos.x - this.dragStart.x, pos.y - this.dragStart.y) > 4) {
        this.dragMoved = true;
      }
      const world = this.screenToWorld(pos.x, pos.y);
      node.fx = world.x;
      node.fy = world.y;
      node.x = world.x;
      node.y = world.y;
      this.positions.set(node.id, { x: world.x, y: world.y });
      this.scheduleDraw();
      return;
    }

    if (this.panning) {
      const dx = pos.x - this.panLast.x;
      const dy = pos.y - this.panLast.y;
      this.panLast = pos;
      this.cam.x -= dx / this.cam.zoom;
      this.cam.y -= dy / this.cam.zoom;
      this.scheduleDraw();
      return;
    }

    const node = this.hitTest(pos.x, pos.y);
    this.canvas.style.cursor = node ? 'pointer' : 'grab';
    this.setHover(node, pos);
  }

  private onPointerUp(e: PointerEvent): void {
    try {
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignora
    }
    if (this.draggingNodeId) {
      const node = this.simById.get(this.draggingNodeId);
      const nodeId = this.draggingNodeId;
      const wasClick = !this.dragMoved;
      this.draggingNodeId = null;
      this.dragMoved = false;
      if (node) {
        node.fx = null;
        node.fy = null;
      }
      this.simulation?.alphaTarget(0);
      if (this.simulation && this.simNodes.length > 0) {
        this.simulation.alpha(Math.max(this.simulation.alpha(), 0.18)).restart();
      }
      this.canvas.style.cursor = 'grab';
      if (wasClick) {
        const base = this.baseById.get(nodeId);
        if (base) {
          this.selectedPath = base.path;
          if (this.spotlightId && this.spotlightId !== base.path) {
            this.setSpotlight(base.path);
          }
          this.scheduleDraw();
          this.callbacks.onOpenPage(base.path);
        }
      } else {
        this.scheduleDraw();
      }
      return;
    }
    if (this.panning) {
      this.panning = false;
      this.canvas.style.cursor = 'grab';
      const pos = this.pointerPos(e);
      this.setHover(this.hitTest(pos.x, pos.y), pos);
    }
  }

  private onPointerLeave(): void {
    if (!this.draggingNodeId && !this.panning) {
      this.setHover(null, null);
      this.canvas.style.cursor = 'grab';
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const pos = this.pointerPos(e);
    this.lastPointer = pos;
    const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
    const factor = Math.exp(-clamp(delta, -240, 240) * 0.0017);
    this.zoomAt(pos.x, pos.y, factor);
  }

  private onCanvasKeyDown(e: KeyboardEvent): void {
    const panStep = e.shiftKey ? 160 : 70;
    switch (e.key) {
      case '+':
      case '=':
        e.preventDefault();
        this.zoomAt(this.dims.w / 2, this.dims.h / 2, 1.25);
        break;
      case '-':
      case '_':
        e.preventDefault();
        this.zoomAt(this.dims.w / 2, this.dims.h / 2, 1 / 1.25);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        this.cam.x -= panStep / this.cam.zoom;
        this.scheduleDraw();
        break;
      case 'ArrowRight':
        e.preventDefault();
        this.cam.x += panStep / this.cam.zoom;
        this.scheduleDraw();
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.cam.y -= panStep / this.cam.zoom;
        this.scheduleDraw();
        break;
      case 'ArrowDown':
        e.preventDefault();
        this.cam.y += panStep / this.cam.zoom;
        this.scheduleDraw();
        break;
      case 'f':
      case 'F':
      case '0':
      case 'Home':
        e.preventDefault();
        this.fit(true);
        break;
      default:
        break;
    }
  }

  /* ------------------------------- Tooltip -------------------------------- */

  private setHover(node: SimNode | null, pointer: Point | null): void {
    const nextId = node ? node.id : null;
    if (nextId === this.hoveredId) {
      if (pointer) {
        this.lastPointer = pointer;
        this.positionTooltip();
      }
      return;
    }
    this.hoveredId = nextId;
    this.hoverNeighbors = new Set();
    if (node) {
      this.hoverNeighbors.add(node.id);
      const adj = this.adjacency.get(node.id);
      if (adj) {
        for (const id of adj) {
          this.hoverNeighbors.add(id);
        }
      }
      this.fillTooltip(node);
      if (pointer) {
        this.lastPointer = pointer;
      }
      this.positionTooltip();
    } else {
      this.tooltipEl.hidden = true;
    }
    this.scheduleDraw();
  }

  private fillTooltip(node: SimNode): void {
    const color = typeColor(node.type, this.settings.groupColors);
    const peers = this.adjacency.get(node.id)?.size ?? node.degree ?? 0;
    const label = typeLabel(node.type);
    this.tooltipEl.innerHTML = `
      <div class="tt-head">
        <span class="dot" style="background:${color}"></span>
        <span class="tt-title">${this.escapeHtml(node.title)}</span>
        <span class="tt-type">${this.escapeHtml(label)}</span>
      </div>
      ${node.summary ? `<p class="tt-summary">${this.escapeHtml(truncate(node.summary, 170))}</p>` : ''}
      <div class="tt-meta"><strong>${peers}</strong> ${peers === 1 ? 'conexão' : 'conexões'} <span class="tt-sep">·</span> Clique para abrir</div>`;
  }

  private positionTooltip(): void {
    const node = this.hoveredId ? this.simById.get(this.hoveredId) : null;
    const pointer = this.lastPointer;
    if (!node || !pointer || this.draggingNodeId || this.panning) {
      if (!node) {
        this.tooltipEl.hidden = true;
      }
      return;
    }
    this.tooltipEl.hidden = false;
    const tw = this.tooltipEl.offsetWidth || 250;
    const th = this.tooltipEl.offsetHeight || 84;
    const pad = 10;
    let x = pointer.x + 18;
    let y = pointer.y + 18;
    if (x + tw + pad > this.dims.w) {
      x = pointer.x - tw - 14;
    }
    if (y + th + pad > this.dims.h) {
      y = pointer.y - th - 14;
    }
    x = clamp(x, pad, Math.max(pad, this.dims.w - tw - pad));
    y = clamp(y, pad, Math.max(pad, this.dims.h - th - pad));
    this.tooltipEl.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  /* --------------------------- Chrome (stats/legenda) --------------------- */

  private updateChrome(): void {
    const total = this.baseNodes.length;
    const edges = this.baseEdges.length;
    const orphans = this.baseNodes.filter((n) => (n.degree || 0) <= 0).length;
    const visible = this.simNodes.length;
    const parts = [`${total} ${total === 1 ? 'página' : 'páginas'}`, `${edges} ${edges === 1 ? 'conexão' : 'conexões'}`, `${orphans} ${orphans === 1 ? 'órfão' : 'órfãos'}`];
    if (visible !== total) {
      parts.push(`${visible} visíveis`);
    }
    this.statsEl.innerHTML = parts.map((p) => `<span class="stat-chip">${p}</span>`).join('');
  }

  private updateLegend(): void {
    const counts = this.typeCounts();
    const s = this.settings;
    const items = GRAPH_TYPE_ORDER.filter((t) => (counts[t] || 0) > 0)
      .map(
        (t) => `
          <span class="legend-item">
            <span class="dot" style="background:${typeColor(t, s.groupColors)}"></span>
            <span class="legend-label">${TYPE_GROUP_LABELS[t] || t}</span>
            <span class="legend-count">${counts[t] || 0}</span>
          </span>`
      )
      .join('');
    this.legendEl.innerHTML = items;
    this.legendEl.hidden = !items;
  }

  private updateEmpty(): void {
    if (this.baseNodes.length === 0) {
      this.emptyEl.hidden = false;
      this.emptyEl.innerHTML = `
        <div class="empty-card">
          ${icon('graph', 26)}
          <strong>Ainda não há conexões para mostrar</strong>
          <span>Gere a wiki de uma pasta para ver as páginas e os links se formando aqui.</span>
        </div>`;
      return;
    }
    if (this.simNodes.length === 0) {
      this.emptyEl.hidden = false;
      this.emptyEl.innerHTML = `
        <div class="empty-card">
          ${icon('search', 26)}
          <strong>Nenhuma página corresponde aos filtros</strong>
          <span>Ajuste a busca ou reative tipos de página em Configurações do grafo.</span>
        </div>`;
      return;
    }
    this.emptyEl.hidden = true;
  }

  /* -------------------------------- Desenho ------------------------------- */

  private scheduleDraw(): void {
    if (this.destroyed || this.rafId !== null || this.fallbackMode) {
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.draw();
    });
  }

  private drawGrid(): void {
    const ctx = this.ctx;
    if (!ctx) {
      return;
    }
    const { w, h } = this.dims;
    const zoom = this.cam.zoom;
    let spacing = 30 * zoom;
    while (spacing < 22) {
      spacing *= 2;
    }
    while (spacing > 70) {
      spacing /= 2;
    }
    const ox = w / 2 - this.cam.x * zoom;
    const oy = h / 2 - this.cam.y * zoom;
    let startX = ((ox % spacing) + spacing) % spacing;
    let startY = ((oy % spacing) + spacing) % spacing;
    if (spacing < 26) {
      startX = 0;
      startY = 0;
    }
    ctx.fillStyle = 'rgba(148,163,184,0.14)';
    for (let y = startY; y < h; y += spacing) {
      for (let x = startX; x < w; x += spacing) {
        ctx.beginPath();
        ctx.arc(x, y, 1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx || this.fallbackMode) {
      return;
    }
    const { w, h, dpr } = this.dims;
    if (w === 0 || h === 0) {
      return;
    }
    const s = this.settings;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.drawGrid();

    const zoom = this.cam.zoom;
    const screen = new Map<string, Point>();
    for (const n of this.simNodes) {
      screen.set(n.id, this.worldToScreen(n.x ?? 0, n.y ?? 0));
    }

    const realHover = this.hoveredId && this.simById.has(this.hoveredId) ? this.hoveredId : null;
    const spotlight = this.spotlightId && this.simById.has(this.spotlightId) ? this.spotlightId : null;
    // Sem hover, o nó em destaque age como "hover fixo": vizinhos acesos e o resto esmaecido.
    const hovered = realHover ?? spotlight;
    const hasHover = hovered !== null;
    const focusNeighbors = realHover ? this.hoverNeighbors : this.spotlightNeighbors;

    // Arestas
    ctx.lineCap = 'round';
    for (const link of this.simLinks) {
      const src = this.endNode(link.source);
      const tgt = this.endNode(link.target);
      if (!src || !tgt) {
        continue;
      }
      const a = screen.get(src.id);
      const b = screen.get(tgt.id);
      if (!a || !b) {
        continue;
      }
      const incident = hasHover && (src.id === hovered || tgt.id === hovered);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.5) {
        continue;
      }
      const sign = hashString(link.id) % 2 === 0 ? 1 : -1;
      const curve = Math.min(34, dist * 0.11) * sign;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const nx = -dy / dist;
      const ny = dx / dist;
      const cx = mx + nx * curve;
      const cy = my + ny * curve;

      let alpha: number;
      if (hasHover) {
        alpha = incident ? 0.88 : 0.045;
      } else {
        alpha = clamp(0.17 + link.weight * 0.06, 0.17, 0.5);
      }
      const width = (1 + Math.min(link.weight - 1, 3) * 0.35) * s.linkThickness * clamp(Math.pow(zoom, 0.35), 0.6, 1.45);
      const hoverColor = src.id === hovered ? typeColor(src.type, s.groupColors) : typeColor(tgt.type, s.groupColors);
      const edgeStatus = this.comparison ? this.comparison.edges[link.id] : undefined;
      let stroke = incident ? withAlpha(hoverColor, alpha) : `rgba(148,163,184,${alpha})`;
      if (this.comparison && !incident) {
        stroke = edgeStatus === 'added' ? COMPARE_COLORS.added : edgeStatus === 'removed' ? COMPARE_COLORS.removed : 'rgba(148,163,184,0.07)';
      }

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cx, cy, b.x, b.y);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = incident ? width + 0.7 : edgeStatus ? width + 0.9 : width;
      ctx.setLineDash(edgeStatus === 'removed' ? [5, 4] : []);
      ctx.stroke();
      ctx.setLineDash([]);

      if (s.arrows && !link.mutual && alpha > 0.25) {
        // Seta próxima ao destino, sobre a curva.
        const t = 0.86;
        const it = 1 - t;
        const px = it * it * a.x + 2 * it * t * cx + t * t * b.x;
        const py = it * it * a.y + 2 * it * t * cy + t * t * b.y;
        let tx = 2 * it * (cx - a.x) + 2 * t * (b.x - cx);
        let ty = 2 * it * (cy - a.y) + 2 * t * (b.y - cy);
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl;
        ty /= tl;
        const targetR = this.screenRadius(tgt);
        const pull = Math.max(2, Math.min(10, targetR * 0.45));
        const ax = px - tx * (targetR + pull);
        const ay = py - ty * (targetR + pull);
        const size = clamp(4.6 * Math.pow(zoom, 0.25), 3.6, 6.2);
        const p1x = ax - tx * size * 1.6 - ty * size * 0.8;
        const p1y = ay - ty * size * 1.6 + tx * size * 0.8;
        const p2x = ax - tx * size * 1.6 + ty * size * 0.8;
        const p2y = ay - ty * size * 1.6 - tx * size * 0.8;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(p1x, p1y);
        ctx.lineTo(p2x, p2y);
        ctx.closePath();
        ctx.fillStyle = stroke;
        ctx.fill();
      }
    }

    // Nós
    for (const n of this.simNodes) {
      const sp = screen.get(n.id);
      if (!sp) {
        continue;
      }
      const r = this.screenRadius(n);
      const color = typeColor(n.type, s.groupColors);
      const isHover = n.id === hovered;
      const isNeighbor = hasHover && focusNeighbors.has(n.id);
      const nodeStatus = this.comparison ? this.comparison.nodes[n.id] : undefined;
      const dimmed = (hasHover && !isNeighbor) || (this.comparison !== null && !nodeStatus && !isHover && !isNeighbor);
      const alpha = dimmed ? 0.16 : 1;
      const isSelected = this.selectedPath === n.id;

      // Halo de hub ou destaque.
      if (isHover) {
        const halo = ctx.createRadialGradient(sp.x, sp.y, r * 0.4, sp.x, sp.y, r * 4.4);
        halo.addColorStop(0, withAlpha(color, 0.34));
        halo.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r * 4.4, 0, Math.PI * 2);
        ctx.fill();
      } else if ((n.degree || 0) >= 6 && !dimmed) {
        const halo = ctx.createRadialGradient(sp.x, sp.y, r * 0.5, sp.x, sp.y, r * 2.9);
        halo.addColorStop(0, withAlpha(color, 0.17));
        halo.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r * 2.9, 0, Math.PI * 2);
        ctx.fill();
      }

      if (n.id === spotlight) {
        const elapsed = (performance.now() - this.spotlightStart) / 1000;
        const glow = ctx.createRadialGradient(sp.x, sp.y, r * 0.6, sp.x, sp.y, r * 6);
        glow.addColorStop(0, withAlpha(color, 0.55));
        glow.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r * 6, 0, Math.PI * 2);
        ctx.fill();
        const waves = this.reducedMotion ? 0 : 2;
        for (let i = 0; i < waves; i++) {
          const t = ((elapsed + i * 0.8) % 1.6) / 1.6;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, r + 6 + t * 34, 0, Math.PI * 2);
          ctx.strokeStyle = withAlpha(color, 0.75 * (1 - t));
          ctx.lineWidth = 2.4 * (1 - t) + 0.6;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r + 7, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.lineWidth = 2.2;
        ctx.setLineDash([6, 4]);
        ctx.lineDashOffset = this.reducedMotion ? 0 : -elapsed * 14;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }

      if (isSelected && !dimmed) {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r + 4.2, 0, Math.PI * 2);
        ctx.strokeStyle = withAlpha(color, 0.9);
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      if (nodeStatus) {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r + 4.6, 0, Math.PI * 2);
        ctx.strokeStyle = COMPARE_COLORS[nodeStatus];
        ctx.lineWidth = 2.4;
        ctx.setLineDash(nodeStatus === 'removed' ? [3, 3] : []);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.beginPath();
      ctx.arc(sp.x, sp.y, Math.max(1.6, r), 0, Math.PI * 2);
      ctx.fillStyle = dimmed || nodeStatus === 'removed' ? withAlpha(color, 0.2) : color;
      ctx.fill();
      if (!dimmed) {
        ctx.strokeStyle = isHover ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.3)';
        ctx.lineWidth = isHover ? 1.8 : 1;
        ctx.stroke();
      }
    }

    // Rótulos: prioriza hubs e evita sobreposição entre nomes (como um "anti-colisão" leve).
    const tau = 1.15 - (s.textFade / 100) * 1.05;
    const labelBase = clamp((zoom - tau * 0.55) / Math.max(0.0001, tau * 0.45), 0, 1);

    interface LabelCandidate {
      node: SimNode;
      x: number;
      y: number;
      tx: number;
      ty: number;
      width: number;
      alpha: number;
      font: string;
      text: string;
      align: 'left' | 'right';
      forced: boolean;
      hovered: boolean;
    }

    const compact = this.dims.w < 600;
    const candidates: LabelCandidate[] = [];
    for (const n of this.simNodes) {
      const sp = screen.get(n.id);
      if (!sp) {
        continue;
      }
      const r = this.screenRadius(n);
      const isHover = n.id === hovered;
      const isNeighbor = hasHover && focusNeighbors.has(n.id);
      let alpha: number;
      if (hasHover) {
        alpha = isNeighbor ? 1 : 0.04;
      } else {
        alpha = labelBase;
        if (n.type === 'overview') {
          alpha = Math.max(alpha, 0.55 * labelBase);
        }
      }
      const forced = isHover || isNeighbor || this.selectedPath === n.id;
      if (alpha < 0.04 && !forced) {
        continue;
      }
      const emphasize = isHover || isNeighbor || (n.degree || 0) >= 5;
      const isSpot = n.id === spotlight;
      const fontSize = isSpot ? 14 : isHover ? 12.2 : compact ? 10.3 : 11.2;
      const font = `${isSpot ? 700 : emphasize ? 600 : 500} ${fontSize}px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`;
      const compactMax = compact ? (this.dims.w < 340 ? 20 : 23) : 42;
      const text = truncate(n.title, isHover ? (compact ? 28 : 42) : compactMax);
      ctx.font = font;
      const width = ctx.measureText(text).width;
      const rightX = sp.x + r + (isSpot ? 14 : 6);
      // Perto da borda direita o rótulo é desenhado à esquerda do nó para não ser cortado.
      const placeLeft = rightX + width > this.dims.w - 6;
      const tx = placeLeft ? sp.x - r - (isSpot ? 14 : 6) : rightX;
      const ty = sp.y + 0.5;
      candidates.push({
        node: n,
        x: sp.x,
        y: sp.y,
        tx,
        ty,
        width,
        alpha: Math.max(alpha, forced ? 1 : alpha),
        font,
        text,
        align: placeLeft ? 'right' : 'left',
        forced,
        hovered: isHover
      });
    }

    const boxes: { left: number; right: number; top: number; bottom: number }[] = [];
    const overlaps = (left: number, right: number, top: number, bottom: number): boolean => {
      for (const b of boxes) {
        if (left < b.right && right > b.left && top < b.bottom && bottom > b.top) {
          return true;
        }
      }
      return false;
    };
    const boxFor = (c: LabelCandidate) =>
      c.align === 'right'
        ? { left: c.tx - c.width - 3, right: c.tx + 2, top: c.ty - 8, bottom: c.ty + 8 }
        : { left: c.tx - 2, right: c.tx + c.width + 3, top: c.ty - 8, bottom: c.ty + 8 };

    const forcedCandidates = candidates.filter((c) => c.forced);
    const normalCandidates = candidates
      .filter((c) => !c.forced)
      .sort((a, b) => (b.node.degree || 0) - (a.node.degree || 0) || a.node.title.localeCompare(b.node.title, 'pt-BR'));

    // Reserva primeiro os rótulos forçados (hover/seleção) para que os demais não colidam com eles.
    for (const c of forcedCandidates) {
      const b = boxFor(c);
      boxes.push(b);
    }
    const acceptedNormal: LabelCandidate[] = [];
    for (const c of normalCandidates) {
      const b = boxFor(c);
      if (overlaps(b.left, b.right, b.top, b.bottom)) {
        continue;
      }
      boxes.push(b);
      acceptedNormal.push(c);
    }

    ctx.lineJoin = 'round';
    ctx.textBaseline = 'middle';
    const drawLabel = (c: LabelCandidate): void => {
      ctx.font = c.font;
      ctx.textAlign = c.align;
      ctx.lineWidth = 3.4;
      ctx.strokeStyle = `rgba(8,10,20,${0.86 * c.alpha})`;
      ctx.strokeText(c.text, c.tx, c.ty);
      ctx.fillStyle = c.hovered ? `rgba(255,255,255,${0.98 * c.alpha})` : `rgba(232,234,246,${0.93 * c.alpha})`;
      ctx.fillText(c.text, c.tx, c.ty);
    };
    for (const c of acceptedNormal) {
      if (c.alpha > 0.02) {
        drawLabel(c);
      }
    }
    for (const c of forcedCandidates) {
      drawLabel(c);
    }
    ctx.textAlign = 'left';

    if (this.hoveredId && this.lastPointer && !this.draggingNodeId && !this.panning) {
      this.positionTooltip();
    }
    if (spotlight && !this.reducedMotion) {
      this.scheduleDraw();
    }
  }
}
