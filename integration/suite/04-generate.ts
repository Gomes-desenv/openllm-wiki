// Suíte 04: geração de wiki ponta a ponta no VS Code real, com provedor OpenAI falso em 127.0.0.1.
// Cobre: comando com Uri, estrutura gerada, pasta original intacta, painel, cache incremental e higiene do texto gerado.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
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
  .test('ING-13: nenhuma chave de API nem segredo em arquivos gerados', () => {
    const secret = 'sk-NAO-DEVERIA-APARECER-123';
    for (const f of ['state.json', 'graph.json']) {
      const text = readFileSync(join(kbPath, '.openllm', f), 'utf8');
      assert.ok(!text.includes(secret), `segredo simulado encontrado em .openllm/${f}`);
    }
    const index = readFileSync(join(kbPath, 'wiki', 'index.md'), 'utf8');
    assert.ok(!/\bsk-[A-Za-z0-9]{10,}/.test(index), 'padrão de chave de API encontrado no index.md');
  });
