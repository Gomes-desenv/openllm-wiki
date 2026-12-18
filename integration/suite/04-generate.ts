// Suíte 04: geração de wiki ponta a ponta no VS Code real, com provedor OpenAI falso em 127.0.0.1.
// Cobre: comando com Uri, estrutura gerada, pasta original intacta, painel, cache incremental e higiene do texto gerado.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { OpenLlmPanel } from '../../src/panel';
import type { OpenLlmTreeProvider } from '../../src/tree';
import { scanFolder } from '../../src/pipeline/scanner';
import { writeRawSnapshot } from '../../src/pipeline/rawStore';
import { fingerprintSources, saveProposalRecord } from '../../src/pipeline/proposalStore';
import { hashManagedWikiArtifacts } from '../../src/pipeline/wikiApply';
import { suite } from '../harness';
import {
  WIKI_FOLDER,
  getOpenLlmExtension,
  makeWorkspace,
  readJsonFile,
  removeDirSafe,
  setOpenLlmConfig,
  sleep,
  treeHashes,
  waitFor,
  webviewTabs
} from '../context';
import { FakeOpenAiServer } from '../fake-llm-server';
import { fake, generated, onCleanup } from '../shared';

interface RunResultLite {
  ok: boolean;
  reused: boolean;
  cancelled?: boolean;
  finishedAt: string;
  durationMs?: number;
  pagesTotal?: number;
  filesIncluded?: number;
  filesSkipped?: number;
  batchesTotal?: number;
  batchesAnalyzed?: number;
  batchesCached?: number;
  links?: number;
  orphans?: number;
  counts?: Record<string, number>;
  provider?: string;
  model?: string;
}

interface StateFile {
  version: number;
  sourceRoot?: string;
  sourceFolderName?: string;
  domain?: string;
  provider?: string;
  model?: string;
  createdAt?: string;
  updatedAt?: string;
  lastRun?: RunResultLite;
  suggestedQuestions?: string[];
  contradictions?: unknown[];
  themes?: unknown[];
}

interface ManifestFile {
  version: number;
  domain: string;
  files: { path: string; rawPath: string; sha256: string; bytes: number; chars: number; language: string; group: string }[];
  skipped: { path: string; reason: string }[];
}

const server = new FakeOpenAiServer();
let workspace = '';
let kbPath = '';
let state: StateFile | undefined;
let beforeHashes: Record<string, string> = {};
let firstRunAt = '';

function statePath(): string {
  return join(kbPath, '.openllm', 'state.json');
}

function readState(): StateFile | undefined {
  try {
    return readJsonFile<StateFile>(statePath());
  } catch {
    return undefined;
  }
}

function wikiPages(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) out.push(relative(kbPath, full).split(sep).join('/'));
    }
  };
  if (existsSync(join(kbPath, 'wiki'))) walk(join(kbPath, 'wiki'));
  return out.sort();
}

async function waitForRun(predicate: (run: RunResultLite) => boolean, label: string, timeoutMs = 60_000): Promise<RunResultLite> {
  return waitFor(
    label,
    () => {
      const current = readState();
      if (current?.lastRun && predicate(current.lastRun)) return current.lastRun;
      return undefined;
    },
    timeoutMs,
    250
  );
}

async function generateWithSourceApproval(): Promise<void> {
  const win = vscode.window as unknown as {
    showQuickPick: (items: readonly unknown[], options?: unknown) => Promise<unknown>;
    showWarningMessage: (message: string, ...items: unknown[]) => Promise<unknown>;
  };
  const originalPick = win.showQuickPick;
  const originalWarning = win.showWarningMessage;
  let previewed = 0;
  let confirmed = 0;
  win.showQuickPick = async (items) => { previewed += 1; return items; };
  win.showWarningMessage = async (message, ...args) => {
    if (message.includes('O provedor de IA configurado receberá o conteúdo')) {
      confirmed += 1;
      return 'Confirmar e enviar';
    }
    return originalWarning.call(vscode.window, message, ...args);
  };
  try {
    await vscode.commands.executeCommand('openllm.generateWiki', vscode.Uri.file(workspace));
  } finally {
    win.showQuickPick = originalPick;
    win.showWarningMessage = originalWarning;
  }
  assert.equal(previewed, 1, 'a seleção de fontes deve aparecer antes da ingestão');
  assert.equal(confirmed, 1, 'a confirmação explícita deve ocorrer antes da ingestão');
}

function mutateSource(relativePath: string, marker: string): void {
  const full = join(workspace, ...relativePath.split('/'));
  const current = readFileSync(full, 'utf8');
  writeFileSync(full, `${current}\n${marker}\n`, 'utf8');
}

async function triggerWatcherReviewFlow(options: {
  decision: 'Aplicar mudanças' | 'Editar antes de aplicar' | 'Rejeitar';
  sourcePath: string;
  onBeforeDecision?: () => void;
}): Promise<{ selectedCount: number; totalCount: number; changedMarked: boolean }> {
  const win = vscode.window as unknown as {
    showQuickPick: (items: readonly unknown[], options?: unknown) => Promise<unknown>;
    showWarningMessage: (message: string, ...items: unknown[]) => Promise<unknown>;
    showInformationMessage: (message: string, ...items: unknown[]) => Promise<unknown>;
  };
  const originalPick = win.showQuickPick;
  const originalWarning = win.showWarningMessage;
  const originalInfo = win.showInformationMessage;
  let selectedCount = 0;
  let totalCount = 0;
  let changedMarked = false;
  let reviewPrompted = 0;
  let decisionPrompted = 0;
  win.showQuickPick = async (items) => {
    const list = Array.isArray(items) ? [...items] : [];
    totalCount = list.length;
    changedMarked = list.some((item: any) => item?.path === options.sourcePath && String(item?.description).includes('ALTERADO'));
    const scoped = list.filter((item: any) => item?.picked !== false);
    selectedCount = scoped.length;
    return scoped;
  };
  win.showWarningMessage = async (message, ...args) => {
    if (message.includes('O provedor de IA configurado receberá o conteúdo')) {
      return 'Confirmar e enviar';
    }
    return originalWarning.call(vscode.window, message, ...args);
  };
  win.showInformationMessage = async (message, ...args) => {
    if (message.includes('⚡ Fontes alteradas')) {
      reviewPrompted += 1;
      return 'Revisar alterações';
    }
    if (message.includes('Prévia de atualização pronta')) {
      decisionPrompted += 1;
      options.onBeforeDecision?.();
      return options.decision;
    }
    return originalInfo.call(vscode.window, message, ...args);
  };
  try {
    mutateSource(options.sourcePath, `// watcher-review-${Date.now()}`);
    await waitFor('prompt de revisão de fontes', () => (reviewPrompted > 0 ? true : undefined), 45_000, 150);
    await waitFor('decisão da proposta de atualização', () => (decisionPrompted > 0 ? true : undefined), 90_000, 200);
    if (!options.onBeforeDecision) {
      await waitFor('conclusão da proposta', () => (
        readdirSync(kbPath).some((entry) => entry.startsWith('.openllm-review-')) ? undefined : true
      ), 30_000, 150);
    }
  } finally {
    win.showQuickPick = originalPick;
    win.showWarningMessage = originalWarning;
    win.showInformationMessage = originalInfo;
  }
  return { selectedCount, totalCount, changedMarked };
}

async function attemptPartialWatcherReview(sourcePath: string): Promise<void> {
  const win = vscode.window as unknown as {
    showQuickPick: (items: readonly unknown[], options?: unknown) => Promise<unknown>;
    showInformationMessage: (message: string, ...items: unknown[]) => Promise<unknown>;
    showWarningMessage: (message: string, ...items: unknown[]) => Promise<unknown>;
  };
  const originalPick = win.showQuickPick;
  const originalInfo = win.showInformationMessage;
  const originalWarning = win.showWarningMessage;
  let previewed = false;
  let confirmationRequested = false;
  win.showQuickPick = async (items) => {
    previewed = true;
    return items.filter((item) => !(item && typeof item === 'object' && 'path' in item && item.path === 'Dockerfile'));
  };
  win.showInformationMessage = async (message, ...args) => {
    if (message.includes('⚡ Fontes alteradas')) return 'Revisar alterações';
    return originalInfo.call(vscode.window, message, ...args);
  };
  win.showWarningMessage = async (message, ...args) => {
    if (message.includes('O provedor de IA configurado receberá o conteúdo')) {
      confirmationRequested = true;
      return 'Confirmar e enviar';
    }
    return originalWarning.call(vscode.window, message, ...args);
  };
  try {
    mutateSource(sourcePath, `// partial-review-${Date.now()}`);
    await waitFor('prévia da seleção parcial', () => (previewed ? true : undefined), 45_000, 150);
    await sleep(1500);
    assert.equal(confirmationRequested, false, 'a seleção parcial deve ser bloqueada antes da confirmação e do envio');
  } finally {
    win.showQuickPick = originalPick;
    win.showInformationMessage = originalInfo;
    win.showWarningMessage = originalWarning;
  }
}

export const generateSuite = suite('04 geração de wiki (provedor OpenAI falso)')
  .test('prepara servidor falso e configura provedor openai local', async () => {
    await getOpenLlmExtension().activate();
    const baseUrl = await server.start();
    fake.server = server;
    server.reset();
    await setOpenLlmConfig({
      provider: 'openai',
      'openai.baseUrl': baseUrl,
      'openai.model': 'openllm-fake-model',
      outputLanguage: 'pt-BR',
      maxFiles: 100,
      excludeGlobs: []
    });
    workspace = await makeWorkspace('gen');
    kbPath = join(workspace, WIKI_FOLDER);
    beforeHashes = treeHashes(workspace);
    assert.equal(Object.keys(beforeHashes).length, 11, 'fixture copiada deveria ter 11 arquivos');
    generated.workspace = workspace;
    generated.kbPath = kbPath;
    generated.sourceFolderName = workspace.split(/[\\/]/).pop();
    onCleanup('servidor OpenAI falso', () => server.stop());
    onCleanup('pasta temporária da wiki gerada', () => removeDirSafe(workspace));
  }, 60_000)
  .test('VS-05/PT-26: comando openllm.generateWiki com Uri gera a estrutura completa', async () => {
    await generateWithSourceApproval();
    const run = await waitForRun((r) => r.ok === true || r.cancelled === true, 'state.json com lastRun.ok = true');
    state = readState();
    assert.equal(run.ok, true, `execução terminou com ok=${String(run.ok)} (cancelled=${String(run.cancelled)})`);
    assert.equal(run.cancelled, false);
    for (const rel of ['purpose.md', 'schema.md', 'raw/manifest.json', 'wiki/index.md', 'wiki/log.md', 'wiki/overview.md', '.openllm/state.json', '.openllm/graph.json']) {
      assert.ok(existsSync(join(kbPath, ...rel.split('/'))), `arquivo esperado ausente: ${rel}`);
    }
    assert.ok(server.chatRequests.length >= 2, `esperava ao menos 1 lote + 1 síntese no servidor falso; recebeu ${server.chatRequests.length} chamada(s)`);
  }, 90_000)
  .test('ING-01/RW-02: manifesto e domínio coerentes com a fixture', () => {
    const manifest = readJsonFile<ManifestFile>(join(kbPath, 'raw', 'manifest.json'));
    assert.equal(manifest.version, 1);
    assert.equal(manifest.domain, 'software');
    assert.equal(manifest.files.length, 11, `todos os 11 arquivos da fixture deveriam ser incluídos; vieram ${manifest.files.length}`);
    for (const file of manifest.files) {
      assert.match(file.sha256, /^[0-9a-f]{64}$/, `sha256 inválido em ${file.path}`);
      assert.ok(existsSync(join(kbPath, ...file.rawPath.split('/'))), `retrato ausente em raw/: ${file.rawPath}`);
    }
    assert.ok(manifest.files.some((f) => f.path === 'Dockerfile'));
    assert.ok(manifest.files.some((f) => f.path === 'src/app.ts'));
    assert.equal(state?.domain, 'software');
    assert.equal(state?.sourceFolderName, workspace.split(/[\\/]/).pop());
    assert.equal(state?.version, 1);
  })
  .test('RW-07/ING-02: pasta original do usuário não foi alterada', () => {
    const after = treeHashes(workspace);
    const originalAfter: Record<string, string> = {};
    for (const [rel, hash] of Object.entries(after)) {
      if (!rel.startsWith(`${WIKI_FOLDER}/`)) originalAfter[rel] = hash;
    }
    assert.deepEqual(originalAfter, beforeHashes);
  })
  .test('WR-05/WR-06/WR-11/WR-12: índice, páginas de fonte, entidade e conceito foram gerados', () => {
    const pages = wikiPages();
    const sources = pages.filter((p) => p.startsWith('wiki/sources/'));
    assert.equal(sources.length, 11, `deveria haver 11 páginas de fonte; há ${sources.length}`);
    assert.ok(pages.some((p) => p.startsWith('wiki/entities/')), 'nenhuma página de entidade gerada');
    assert.ok(pages.some((p) => p.startsWith('wiki/concepts/')), 'nenhuma página de conceito gerada');
    assert.ok(pages.some((p) => p.startsWith('wiki/synthesis/')), 'nenhuma página de síntese (tema) gerada');
    const index = readFileSync(join(kbPath, 'wiki', 'index.md'), 'utf8');
    assert.match(index, /Sistema de exemplo/);
    assert.match(index, /Fluxo principal/);
    assert.match(index, /fontes: \d+/);
    const overview = readFileSync(join(kbPath, 'wiki', 'overview.md'), 'utf8');
    assert.match(overview, /^---\n/);
    assert.match(overview, /type:\s*overview/);
  })
  .test('WR-13: wikilink inválido vindo do modelo foi sanitizado na visão geral', () => {
    const overview = readFileSync(join(kbPath, 'wiki', 'overview.md'), 'utf8');
    assert.ok(overview.includes('Sistema de exemplo'));
    assert.ok(!overview.includes('[[Página Inexistente de QA]]'), 'link para página inexistente deveria ter virado texto simples');
    assert.ok(overview.includes('Página Inexistente de QA'), 'o texto do link deve permanecer como texto simples');
  })
  .test('GR-08/GR-16: graph.json tem nós para as páginas de conteúdo e arestas reais', () => {
    const graph = readJsonFile<{ nodes: { id: string; title: string; type: string; degree: number }[]; edges: { source: string; target: string; weight: number; mutual: boolean }[]; generatedAt: string }>(
      join(kbPath, '.openllm', 'graph.json')
    );
    const pages = wikiPages();
    // Contrato (ARQUITETURA §3.5): index.md e log.md são páginas meta e ficam FORA do grafo.
    const contentPages = pages.filter((p) => p !== 'wiki/index.md' && p !== 'wiki/log.md');
    assert.equal(graph.nodes.length, contentPages.length, 'cada página de conteúdo deve ser um nó do grafo');
    assert.deepEqual(
      graph.nodes.map((n) => n.id).sort(),
      [...contentPages].sort(),
      'os nós do grafo devem ser exatamente as páginas de conteúdo (sem index.md/log.md)'
    );
    assert.ok(!graph.nodes.some((n) => n.id === 'wiki/index.md' || n.id === 'wiki/log.md'), 'páginas meta não devem virar nós do grafo');
    assert.ok(graph.edges.length > 0, 'grafo sem arestas');
    for (const edge of graph.edges) {
      assert.ok(graph.nodes.some((n) => n.id === edge.source), `aresta com origem inexistente: ${edge.source}`);
      assert.ok(graph.nodes.some((n) => n.id === edge.target), `aresta com destino inexistente: ${edge.target}`);
    }
    assert.ok(typeof graph.generatedAt === 'string' && graph.generatedAt.length > 0);
  })
  .test('VS-07: painel webview "OpenLLM Wiki" ficou aberto', async () => {
    const found = await waitFor('aba webview do painel', () => webviewTabs().find((t) => t.viewType === 'openllm.panel' || t.label === 'OpenLLM Wiki'), 10_000, 200);
    assert.ok(found, 'painel não encontrado entre as abas de webview');
  }, 20_000)
  .test('IN-02/VS-06: segunda execução sem mudanças não chama o modelo e marca reused', async () => {
    firstRunAt = state?.lastRun?.finishedAt ?? '';
    assert.ok(firstRunAt, 'finishedAt da primeira execução ausente');
    const callsBefore = server.chatRequests.length;
    await sleep(1100); // garante finishedAt diferente (precisão de segundos/ms conforme implementação)
    await generateWithSourceApproval();
    const second = await waitForRun((r) => r.ok === true && r.finishedAt !== firstRunAt, 'segunda execução concluída');
    assert.equal(server.chatRequests.length, callsBefore, 'nenhuma nova chamada ao modelo era esperada na reexecução sem mudanças');
    assert.equal(second.reused, true, 'lastRun.reused deveria ser true');
    assert.equal(second.batchesCached, second.batchesTotal, 'todos os lotes deveriam vir do cache');
    assert.equal(second.batchesAnalyzed, 0);
    generated.chatCallsAfterGenerate = server.chatRequests.length;
  }, 90_000)
  .test('WR-08: log.md é append-only e registra as duas ingestões', () => {
    const log = readFileSync(join(kbPath, 'wiki', 'log.md'), 'utf8');
    assert.match(log, /^---\ntype:\s*log\n/, 'log.md deve ter frontmatter type: log');
    const body = log.replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/^\n+/, '');
    assert.match(body, /^# Log de operações\n/, 'o corpo do log deve começar com "# Log de operações"');
    const entries = body.split('\n').filter((line) => /^## \[\d{4}-\d{2}-\d{2}\] ingest \| /.test(line));
    assert.equal(entries.length, 2, `esperava 2 entradas de ingestão no log; encontrou ${entries.length}`);
    assert.match(entries[0] ?? '', /\(\d+ fontes?, \d+ páginas?\)/);
  })
  .test('INC-01/INC-02: proposta rejeitada mantém wiki e seleciona todas as fontes', async () => {
    await sleep(1200); // garante watcher rearmado após as execuções anteriores
    const callsBefore = server.chatRequests.length;
    const beforeFinishedAt = readState()?.lastRun?.finishedAt ?? '';
    const overviewPath = join(kbPath, 'wiki', 'overview.md');
    const overviewBefore = readFileSync(overviewPath, 'utf8');
    const review = await triggerWatcherReviewFlow({ decision: 'Rejeitar', sourcePath: 'src/api/client.ts' });
    await sleep(900);
    assert.ok(review.totalCount > 0, 'a seleção de fontes deveria mostrar arquivos');
    assert.equal(review.selectedCount, review.totalCount, 'todas as fontes devem permanecer selecionadas');
    assert.ok(review.changedMarked, 'a fonte alterada deve ser sinalizada');
    assert.ok(server.chatRequests.length > callsBefore, 'a proposta deveria consumir chamadas de IA após confirmação explícita');
    assert.equal(readState()?.lastRun?.finishedAt ?? '', beforeFinishedAt, 'rejeitar a proposta não deve alterar state.json da wiki ativa');
    assert.equal(readFileSync(overviewPath, 'utf8'), overviewBefore, 'rejeitar a proposta não deve alterar páginas da wiki ativa');
  }, 90_000)
  .test('INC-02b: seleção parcial não remove fontes nem envia dados à IA', async () => {
    const beforeManifest = readFileSync(join(kbPath, 'raw', 'manifest.json'), 'utf8');
    const beforePages = wikiPages();
    const beforeCalls = server.chatRequests.length;
    await attemptPartialWatcherReview('src/app.ts');
    assert.equal(server.chatRequests.length, beforeCalls);
    assert.equal(readFileSync(join(kbPath, 'raw', 'manifest.json'), 'utf8'), beforeManifest);
    assert.deepEqual(wikiPages(), beforePages);
  }, 60_000)
  .test('INC-03: aplicar proposta preserva fontes e páginas não alteradas', async () => {
    const beforeFinishedAt = readState()?.lastRun?.finishedAt ?? '';
    const manifestBefore = readJsonFile<ManifestFile>(join(kbPath, 'raw', 'manifest.json'));
    const pagesBefore = wikiPages().filter((page) => page.startsWith('wiki/sources/'));
    const unchanged = manifestBefore.files.find((file) => file.path === 'Dockerfile');
    const changed = manifestBefore.files.find((file) => file.path === 'src/app.ts');
    assert.ok(unchanged && changed);
    const unchangedRaw = readFileSync(join(kbPath, ...unchanged.rawPath.split('/')), 'utf8');
    const review = await triggerWatcherReviewFlow({ decision: 'Aplicar mudanças', sourcePath: 'src/app.ts' });
    assert.equal(review.selectedCount, review.totalCount, 'a proposta deve manter o inventário completo');
    assert.ok(review.changedMarked, 'a fonte alterada deve ser sinalizada');
    const updated = await waitForRun((run) => run.ok === true && run.finishedAt !== beforeFinishedAt, 'state.json atualizado após aplicar proposta', 90_000);
    assert.ok(updated.finishedAt !== beforeFinishedAt);
    const manifestAfter = readJsonFile<ManifestFile>(join(kbPath, 'raw', 'manifest.json'));
    assert.deepEqual(manifestAfter.files.map((file) => file.path).sort(), manifestBefore.files.map((file) => file.path).sort());
    assert.deepEqual(wikiPages().filter((page) => page.startsWith('wiki/sources/')), pagesBefore);
    assert.equal(readFileSync(join(kbPath, ...unchanged.rawPath.split('/')), 'utf8'), unchangedRaw);
    assert.notEqual(manifestAfter.files.find((file) => file.path === changed.path)?.sha256, changed.sha256);
    assert.match(readFileSync(join(kbPath, ...changed.rawPath.split('/')), 'utf8'), /watcher-review-/);
  }, 120_000)
  .test('INC-04: nova edição da mesma fonte bloqueia proposta desatualizada', async () => {
    const beforeFinishedAt = readState()?.lastRun?.finishedAt ?? '';
    const beforeManifest = readFileSync(join(kbPath, 'raw', 'manifest.json'), 'utf8');
    const sourcePath = 'docs/guia.md';
    await triggerWatcherReviewFlow({
      decision: 'Aplicar mudanças',
      sourcePath,
      onBeforeDecision: () => {
        mutateSource(sourcePath, '<!-- alterada-novamente -->');
      }
    });
    await sleep(1200);
    assert.equal(readState()?.lastRun?.finishedAt ?? '', beforeFinishedAt, 'uma proposta desatualizada não deve sobrescrever o estado ativo');
    assert.equal(readFileSync(join(kbPath, 'raw', 'manifest.json'), 'utf8'), beforeManifest);
    assert.match(readFileSync(join(workspace, ...sourcePath.split('/')), 'utf8'), /alterada-novamente/);
  }, 120_000)
  .test('INC-05: proposta editada e pendências sobrevivem à troca de wiki e reinício', async () => {
    const source = await makeWorkspace('recovery');
    const otherSource = await makeWorkspace('recovery-other');
    onCleanup('pastas de recuperação', async () => {
      await removeDirSafe(source);
      await removeDirSafe(otherSource);
    });
    const kb = join(source, WIKI_FOLDER);
    const otherKb = join(otherSource, WIKI_FOLDER);
    mkdirSync(kb);
    mkdirSync(otherKb);
    for (const name of ['wiki', 'raw', '.openllm', 'schema.md', 'purpose.md']) {
      cpSync(join(kbPath, name), join(kb, name), { recursive: true });
    }
    const scan = await scanFolder(source, { maxFiles: 100, excludeAbsPath: kb });
    const originalSource = readFileSync(join(source, 'src', 'app.ts'), 'utf8');
    await writeRawSnapshot(kb, scan);
    const stage = join(kb, '.openllm-review-test');
    mkdirSync(stage);
    for (const name of ['wiki', 'raw', '.openllm', 'schema.md', 'purpose.md']) {
      cpSync(join(kb, name), join(stage, name), { recursive: true });
    }
    const stagePage = join(stage, 'wiki', 'overview.md');
    writeFileSync(stagePage, `${readFileSync(stagePage, 'utf8')}\nEDICAO MANUAL PRESERVADA\n`);
    const proposalId = '0123456789abcdef';
    await saveProposalRecord(stage, {
      version: 1,
      id: proposalId,
      queueItemId: 'fedcba9876543210',
      sourceRoot: source,
      changedPaths: ['src/app.ts'],
      beforeSnapshotHash: await hashManagedWikiArtifacts(kb),
      reviewedSources: fingerprintSources(scan.files),
    });
    const state = { get: () => undefined, update: async () => undefined };
    const context = {
      subscriptions: [],
      extensionUri: vscode.Uri.file(source),
      globalState: state,
      workspaceState: state,
      secrets: { get: async () => undefined },
    } as unknown as vscode.ExtensionContext;
    const tree = { refresh: () => undefined } as unknown as OpenLlmTreeProvider;
    const callsBefore = server.chatRequests.length;
    const panel = OpenLlmPanel.ensure(context, tree);
    const notices: string[] = [];
    Reflect.set(panel, 'notice', (_kind: string, message: string) => notices.push(message));
    try {
      await panel.setKbPath(kb);
      const proposals = Reflect.get(panel, 'pendingWikiProposals');
      assert.ok(proposals instanceof Map && proposals.has(proposalId), 'proposta deve ser recuperada');
      await panel.setKbPath(otherKb);
      assert.ok(existsSync(stagePage), 'trocar de wiki não deve apagar a edição manual');
      await panel.setKbPath(kb);
      assert.ok(proposals.has(proposalId), 'proposta deve continuar acessível ao voltar');
      await panel.setKbPath(null);

      Reflect.set(OpenLlmPanel, 'instance', undefined);
      writeFileSync(join(source, 'src', 'app.ts'), 'alterada com o host fechado');
      writeFileSync(join(source, 'offline-new.md'), 'adicionada com o host fechado');
      const restarted = OpenLlmPanel.ensure(context, tree);
      Reflect.set(restarted, 'notice', (_kind: string, message: string) => notices.push(message));
      try {
        await restarted.setKbPath(kb);
        const restored = Reflect.get(restarted, 'pendingWikiProposals');
        const pending = Reflect.get(restarted, 'pendingSourceChanges');
        assert.ok(restored instanceof Map && restored.has(proposalId), 'proposta deve sobreviver ao reinício');
        assert.ok(pending instanceof Set && pending.has('src/app.ts') && pending.has('offline-new.md'));
        const messages: unknown[] = [];
        Reflect.set(restarted, 'post', (message: unknown) => messages.push(message));
        await Reflect.apply(Reflect.get(restarted, 'postPendingWikiProposal'), restarted, [kb]);
        assert.ok(messages.some((message) => JSON.stringify(message).includes('EDICAO MANUAL PRESERVADA')));
        const liveBefore = readFileSync(join(kb, 'wiki', 'overview.md'), 'utf8');
        await Reflect.apply(Reflect.get(restarted, 'applyWikiUpdateProposal'), restarted, [proposalId]);
        assert.equal(readFileSync(join(kb, 'wiki', 'overview.md'), 'utf8'), liveBefore);
        assert.match(readFileSync(stagePage, 'utf8'), /EDICAO MANUAL PRESERVADA/);
        assert.ok(notices.some((message) => message.includes('aplicação foi bloqueada')));
        writeFileSync(join(source, 'src', 'app.ts'), originalSource);
        rmSync(join(source, 'offline-new.md'));
        writeFileSync(join(source, 'unscannable.bin'), Buffer.from([0, 1, 2]));
        await waitFor('aviso de fonte não analisável', () => pending.has('unscannable.bin') || undefined, 10_000, 100);
        await sleep(1200);
        await restarted.setKbPath(otherKb);
        await restarted.setKbPath(kb);
        const schemaPath = join(kb, 'schema.md');
        const schemaBefore = readFileSync(schemaPath, 'utf8');
        writeFileSync(schemaPath, `${schemaBefore}\nALTERACAO NA WIKI ATIVA\n`);
        await Reflect.apply(Reflect.get(restarted, 'applyWikiUpdateProposal'), restarted, [proposalId]);
        assert.equal(readFileSync(join(kb, 'wiki', 'overview.md'), 'utf8'), liveBefore);
        assert.match(readFileSync(stagePage, 'utf8'), /EDICAO MANUAL PRESERVADA/);
        writeFileSync(schemaPath, schemaBefore);
        await Reflect.apply(Reflect.get(restarted, 'applyWikiUpdateProposal'), restarted, [proposalId]);
        assert.match(readFileSync(join(kb, 'wiki', 'overview.md'), 'utf8'), /EDICAO MANUAL PRESERVADA/);
        assert.equal(existsSync(stage), false, 'a proposta aplicada deve ser encerrada');
        assert.equal(pending.has('offline-new.md'), false, 'arquivo adicionado e removido não deve continuar pendente');
        assert.equal(pending.has('src/app.ts'), false, 'fonte revertida e aplicada não deve continuar pendente');
        assert.equal(pending.has('unscannable.bin'), true, 'mudança não analisável deve continuar pendente');
        assert.equal(server.chatRequests.length, callsBefore, 'recuperação não deve chamar a IA');
      } finally {
        await restarted.setKbPath(null);
      }
    } finally {
      await panel.setKbPath(null);
      await vscode.commands.executeCommand('setContext', 'openllm.hasWiki', true);
    }
  }, 60_000)
  .test('ING-13: nenhuma chave de API nem segredo em arquivos gerados', () => {
    const secret = 'sk-NAO-DEVERIA-APARECER-123';
    for (const f of ['state.json', 'graph.json']) {
      const text = readFileSync(join(kbPath, '.openllm', f), 'utf8');
      assert.ok(!text.includes(secret), `segredo simulado encontrado em .openllm/${f}`);
    }
    const index = readFileSync(join(kbPath, 'wiki', 'index.md'), 'utf8');
    assert.ok(!/\bsk-[A-Za-z0-9]{10,}/.test(index), 'padrão de chave de API encontrado no index.md');
  });
