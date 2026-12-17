/**
 * Árvore lateral (`views.openllm.explorer`):
 * - sem wiki: botões de ação (gerar wiki, configurar IA, abrir wiki existente);
 * - com wiki: raiz = wiki atual, grupo "Ações" clicável (perguntar, reanalisar,
 *   lint, grafo, painel, abrir pasta, atualizar, configurar) e grupos por tipo de
 *   página, cujos itens abrem a página no painel (`openllm.openPage`).
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import type { PageType, WikiPageMeta } from './types';
import { buildWikiGraph } from './pipeline/graph';
import { readState } from './pipeline/state';
import { collapseWhitespace, truncateText } from './util/text';

export interface OpenLlmTreeController {
  /** Caminho absoluto da wiki atual, ou `null` se não houver. */
  getCurrentKbPath(): string | null;
}

type GroupKey = 'actions' | 'overview' | 'sources' | 'entities' | 'concepts' | 'synthesis' | 'queries' | 'meta';

interface GroupDef {
  key: Exclude<GroupKey, 'actions'>;
  label: string;
  types: PageType[];
  icon: string;
}

interface ActionDef {
  id: string;
  label: string;
  description: string;
  tooltip: string;
  icon: string;
  command: string;
}

/** Ações exibidas quando ainda não há wiki aberta. */
const NO_WIKI_ACTIONS: readonly ActionDef[] = [
  {
    id: 'generate',
    label: 'Gerar Wiki de uma Pasta...',
    description: 'Escolha a pasta para analisar',
    tooltip: 'Gerar Wiki de uma Pasta: escolha uma pasta com arquivos e a IA cria a wiki em Markdown dentro dela.',
    icon: 'sparkle',
    command: 'openllm.generateWiki',
  },
  {
    id: 'open',
    label: 'Abrir uma Wiki Existente...',
    description: 'Escolha a pasta que já contém a wiki',
    tooltip: 'Abrir Wiki Existente: localize uma pasta que já tenha a wiki gerada (por exemplo, openllm-wiki).',
    icon: 'folder-opened',
    command: 'openllm.openPanel',
  },
  {
    id: 'configure',
    label: 'Configurar Modelo de IA',
    description: 'Provedor, modelo e chave de API',
    tooltip: 'Configurar Modelo de IA: escolha o provedor, o modelo e salve a chave de API no cofre seguro do VS Code.',
    icon: 'settings-gear',
    command: 'openllm.configure',
  },
];

/** Ações exibidas com uma wiki aberta, no topo da árvore. */
const WIKI_ACTIONS: readonly ActionDef[] = [
  {
    id: 'ask',
    label: 'Perguntar à Wiki',
    description: 'Buscar respostas nas páginas',
    tooltip: 'Perguntar à Wiki: abra a gaveta de pergunta para consultar o conteúdo das páginas.',
    icon: 'comment-discussion',
    command: 'openllm.ask',
  },
  {
    id: 'reanalyze',
    label: 'Reanalisar Pasta',
    description: 'Atualizar a wiki a partir dos arquivos',
    tooltip: 'Reanalisar Pasta: roda a geração novamente usando o cache; só os arquivos alterados são reanalisados.',
    icon: 'sync',
    command: 'openllm.reanalyze',
  },
  {
    id: 'panel',
    label: 'Abrir Painel da Wiki',
    description: 'Leitor, busca, grafo e ajustes',
    tooltip: 'Abrir Painel da Wiki: abre o painel com leitor, busca, grafo, resultado e ajustes.',
    icon: 'book',
    command: 'openllm.openPanel',
  },
  {
    id: 'graph',
    label: 'Abrir Grafo',
    description: 'Mapa de conexões entre páginas',
    tooltip: 'Abrir Grafo: mostra o grafo de conexões entre as páginas da wiki.',
    icon: 'graph',
    command: 'openllm.openGraph',
  },
  {
    id: 'lint',
    label: 'Verificar Saúde (Lint)',
    description: 'Órfãos, links quebrados e fontes',
    tooltip: 'Verificar Saúde: aponta páginas órfãs, links quebrados, páginas sem fontes e perguntas sugeridas.',
    icon: 'checklist',
    command: 'openllm.lint',
  },
  {
    id: 'refresh',
    label: 'Atualizar Árvore e Grafo',
    description: 'Reler páginas alteradas no disco',
    tooltip: 'Atualizar: relê as páginas da wiki, recalcula o grafo e atualiza a árvore e o painel.',
    icon: 'refresh',
    command: 'openllm.refresh',
  },
  {
    id: 'openFolder',
    label: 'Abrir Pasta da Wiki',
    description: 'Mostrar no Explorador de Arquivos',
    tooltip: 'Abrir Pasta da Wiki: revela a pasta da wiki no Explorador de Arquivos.',
    icon: 'folder-opened',
    command: 'openllm.openKbFolder',
  },
  {
    id: 'configure',
    label: 'Configurar Modelo de IA',
    description: 'Provedor, modelo e chave de API',
    tooltip: 'Configurar Modelo de IA: escolha o provedor, o modelo e salve a chave de API no cofre seguro do VS Code.',
    icon: 'settings-gear',
    command: 'openllm.configure',
  },
];

const GROUPS: readonly GroupDef[] = [
  { key: 'overview', label: 'Visão geral', types: ['overview'], icon: 'book' },
  { key: 'sources', label: 'Fontes', types: ['source'], icon: 'file-text' },
  { key: 'entities', label: 'Entidades', types: ['entity'], icon: 'symbol-class' },
  { key: 'concepts', label: 'Conceitos', types: ['concept'], icon: 'lightbulb' },
  { key: 'synthesis', label: 'Sínteses', types: ['synthesis'], icon: 'sparkle' },
  { key: 'queries', label: 'Perguntas', types: ['query'], icon: 'comment-discussion' },
  { key: 'meta', label: 'Índice e Log', types: ['index', 'log'], icon: 'list-tree' },
];

const PAGE_ICONS: Record<string, string> = {
  overview: 'book',
  source: 'file-text',
  entity: 'symbol-class',
  concept: 'lightbulb',
  synthesis: 'sparkle',
  query: 'comment-discussion',
  index: 'list-tree',
  log: 'history',
  other: 'file',
};

const GROUP_ORDER = new Map<PageType, number>(GROUPS.flatMap((group, groupIndex) => group.types.map((type) => [type, groupIndex] as const)));

interface TreeSnapshot {
  kbPath: string;
  sourceFolderName: string;
  pages: WikiPageMeta[];
}

export class OpenLlmTreeItem extends vscode.TreeItem {
  readonly kind: 'root' | 'group' | 'page' | 'action';
  readonly groupKey?: GroupKey;
  readonly pagePath?: string;
  readonly pageType?: PageType;
  readonly actionId?: string;

  constructor(params: {
    kind: 'root' | 'group' | 'page' | 'action';
    label: string;
    description?: string;
    tooltip?: string;
    collapsibleState: vscode.TreeItemCollapsibleState;
    icon: string;
    contextValue: string;
    groupKey?: GroupKey;
    pagePath?: string;
    pageType?: PageType;
    actionId?: string;
    resourceUri?: vscode.Uri;
    command?: vscode.Command;
  }) {
    super(params.label, params.collapsibleState);
    this.kind = params.kind;
    this.groupKey = params.groupKey;
    this.pagePath = params.pagePath;
    this.pageType = params.pageType;
    this.actionId = params.actionId;
    this.description = params.description;
    this.tooltip = params.tooltip;
    this.iconPath = new vscode.ThemeIcon(params.icon);
    this.contextValue = params.contextValue;
    if (params.resourceUri) {
      this.resourceUri = params.resourceUri;
    }
    if (params.command) {
      this.command = params.command;
    }
  }
}

export class OpenLlmTreeProvider implements vscode.TreeDataProvider<OpenLlmTreeItem>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<OpenLlmTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private snapshot: TreeSnapshot | null = null;

  constructor(private readonly controller: OpenLlmTreeController) {}

  /** Invalida o cache e atualiza a árvore. */
  refresh(): void {
    this.snapshot = null;
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }

  getTreeItem(element: OpenLlmTreeItem): vscode.TreeItem {
    return element;
  }

  private actionItems(defs: readonly ActionDef[]): OpenLlmTreeItem[] {
    return defs.map(
      (action) =>
        new OpenLlmTreeItem({
          kind: 'action',
          actionId: action.id,
          label: action.label,
          description: action.description,
          tooltip: action.tooltip,
          collapsibleState: vscode.TreeItemCollapsibleState.None,
          icon: action.icon,
          contextValue: `openllmAction:${action.id}`,
          command: {
            command: action.command,
            title: action.label,
          },
        })
    );
  }

  private async load(): Promise<TreeSnapshot | null> {
    const kbPath = this.controller.getCurrentKbPath();
    if (!kbPath) {
      this.snapshot = null;
      return null;
    }
    if (this.snapshot && this.snapshot.kbPath === kbPath) {
      return this.snapshot;
    }
    try {
      const [built, state] = await Promise.all([buildWikiGraph(kbPath), readState(kbPath)]);
      this.snapshot = {
        kbPath,
        sourceFolderName: state?.sourceFolderName || path.basename(state?.sourceRoot ?? kbPath),
        pages: built.pages,
      };
      return this.snapshot;
    } catch {
      this.snapshot = { kbPath, sourceFolderName: path.basename(kbPath), pages: [] };
      return this.snapshot;
    }
  }

  async getChildren(element?: OpenLlmTreeItem): Promise<OpenLlmTreeItem[]> {
    // Sem wiki aberta: mostra os botões de ação direto na árvore.
    if (!this.controller.getCurrentKbPath()) {
      return element ? [] : this.actionItems(NO_WIKI_ACTIONS);
    }
    const data = await this.load();
    if (!data) {
      return [];
    }
    if (!element) {
      return [
        new OpenLlmTreeItem({
          kind: 'root',
          label: path.basename(data.kbPath),
          description: data.sourceFolderName,
          tooltip: `Wiki: ${path.basename(data.kbPath)}\nPasta analisada: ${data.sourceFolderName}`,
          collapsibleState: vscode.TreeItemCollapsibleState.Expanded,
          icon: 'book',
          contextValue: 'openllmRoot',
        }),
      ];
    }
    if (element.kind === 'root') {
      const counts = new Map<GroupKey, number>();
      for (const page of data.pages) {
        const group = GROUPS.find((candidate) => candidate.types.includes(page.type));
        if (group) {
          counts.set(group.key, (counts.get(group.key) ?? 0) + 1);
        }
      }
      const actionsGroup = new OpenLlmTreeItem({
        kind: 'group',
        groupKey: 'actions',
        label: 'Ações',
        description: 'Clique para executar',
        collapsibleState: vscode.TreeItemCollapsibleState.Expanded,
        icon: 'zap',
        contextValue: 'openllmGroup:actions',
        tooltip: 'Ações da wiki: perguntar, reanalisar, grafo, painel, lint, atualizar e configurações.',
      });
      const pageGroups = GROUPS.map((group) => {
        const count = counts.get(group.key) ?? 0;
        const hasChildren = count > 0;
        return new OpenLlmTreeItem({
          kind: 'group',
          groupKey: group.key,
          label: `${group.label} (${count})`,
          collapsibleState: hasChildren ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
          icon: group.icon,
          contextValue: `openllmGroup:${group.key}`,
          tooltip: `${group.label}: ${count} página(s)`,
        });
      });
      return [actionsGroup, ...pageGroups];
    }
    if (element.kind === 'group' && element.groupKey === 'actions') {
      return this.actionItems(WIKI_ACTIONS);
    }
    if (element.kind === 'group' && element.groupKey) {
      const group = GROUPS.find((candidate) => candidate.key === element.groupKey);
      if (!group) {
        return [];
      }
      const pages = data.pages
        .filter((page) => group.types.includes(page.type))
        .sort((a, b) => {
          const orderA = GROUP_ORDER.get(a.type) ?? 99;
          const orderB = GROUP_ORDER.get(b.type) ?? 99;
          return orderA - orderB || a.title.localeCompare(b.title, 'pt-BR');
        });
      return pages.map((page) => {
        const summary = collapseWhitespace(page.summary || '');
        const description = summary ? truncateText(summary, 80) : undefined;
        const absPath = path.join(data.kbPath, page.path);
        return new OpenLlmTreeItem({
          kind: 'page',
          pagePath: page.path,
          pageType: page.type,
          label: page.title,
          description,
          tooltip: `${page.title}\n${page.path}${summary ? `\n\n${truncateText(summary, 400)}` : ''}`,
          collapsibleState: vscode.TreeItemCollapsibleState.None,
          icon: PAGE_ICONS[page.type] ?? 'file',
          contextValue: `openllmPage:${page.type}`,
          resourceUri: vscode.Uri.file(absPath),
          command: {
            command: 'openllm.openPage',
            title: 'Abrir página no painel',
            arguments: [page.path],
          },
        });
      });
    }
    return [];
  }
}
