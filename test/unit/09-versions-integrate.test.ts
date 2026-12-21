import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPages, recomputeGraph } from '../../src/pipeline/graph';
import { composePageFile } from '../../src/pipeline/writer';
import {
  compareVersions, createVersion, getVersionsState, nextVersionLabel, restoreVersion,
} from '../../src/pipeline/versions';
import {
  applyAnswerIntegration, materializePlan, parseIntegrationPlan, selectIntegrationTargets, upsertSection,
} from '../../src/pipeline/integrate';
import { inferCoverageFromText } from '../../src/pipeline/ask';

function page(type: 'overview' | 'entity' | 'concept', title: string, body: string, sources: string[] = []): string {
  return composePageFile({ type, title, slug: title.toLowerCase(), summary: title, tags: [], sources, created: '2025-01-01', updated: '2025-01-01', body });
}

async function makeKb(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const kb = await mkdtemp(join(tmpdir(), 'wiki-versions-'));
  t.after(async () => await rm(kb, { recursive: true, force: true }));
  await mkdir(join(kb, 'wiki', 'entities'), { recursive: true });
  await writeFile(join(kb, 'wiki', 'overview.md'), page('overview', 'Visão geral', '# Visão geral\n\nVeja [[Estoque]].'));
  await writeFile(join(kb, 'wiki', 'entities', 'estoque.md'), page('entity', 'Estoque', '# Estoque\n\nReserva itens.\n\n## Fontes\n\n- src/estoque.js', ['src/estoque.js']));
  await recomputeGraph(kb);
  return kb;
}

test('nextVersionLabel incrementa a partir da maior versão', () => {
  assert.equal(nextVersionLabel([]), '0.0.1');
  assert.equal(nextVersionLabel(['0.0.1', '0.0.10', '0.0.9']), '0.0.11');
  assert.equal(nextVersionLabel(['0.0.3'], 'minor'), '0.1.0');
  assert.equal(nextVersionLabel(['0.4.2'], 'major'), '1.0.0');
});

test('versões: não duplica sem mudanças, compara grafo e restaura com backup', async (t) => {
  const kb = await makeKb(t);
  const v1 = await createVersion(kb, { note: 'inicial' });
  assert.equal(v1.created, true);
  assert.equal(v1.info.version, '0.0.1');
  assert.equal((await createVersion(kb)).created, false);
  assert.equal((await getVersionsState(kb)).dirty, false);

  await writeFile(join(kb, 'wiki', 'entities', 'preco.md'), page('entity', 'Preço', '# Preço\n\nCafé custa 12. Ver [[Estoque]].'));
  await writeFile(join(kb, 'wiki', 'overview.md'), page('overview', 'Visão geral', '# Visão geral\n\nVeja [[Preço]].'));
  await recomputeGraph(kb);
  assert.equal((await getVersionsState(kb)).dirty, true);

  const cmp = await compareVersions(kb, '0.0.1', 'current');
  assert.deepEqual(cmp.pages, { added: 1, removed: 0, changed: 1 });
  assert.equal(cmp.status.nodes['wiki/entities/preco.md'], 'added');
  assert.equal(cmp.status.nodes['wiki/overview.md'], 'changed');
  assert.equal(cmp.status.nodes['wiki/entities/estoque.md'], undefined);
  assert.ok(cmp.links.added >= 2);
  assert.equal(cmp.links.removed, 1);
  const removedEdge = Object.entries(cmp.status.edges).find(([, s]) => s === 'removed')?.[0];
  assert.ok(removedEdge && cmp.graph.edges.some((edge) => edge.id === removedEdge), 'aresta removida continua no grafo de comparação');

  const { backup } = await restoreVersion(kb, '0.0.1');
  assert.equal(backup.version, '0.0.2');
  await assert.rejects(readFile(join(kb, 'wiki', 'entities', 'preco.md'), 'utf8'), { code: 'ENOENT' });
  assert.match(await readFile(join(kb, 'wiki', 'overview.md'), 'utf8'), /\[\[Estoque\]\]/);
  const back = await compareVersions(kb, '0.0.2', 'current');
  assert.equal(back.status.nodes['wiki/entities/preco.md'], 'removed');
});

test('upsertSection acrescenta, substitui e insere antes das seções finais', () => {
  const body = '# Estoque\n\n## Regras\n\nLimite 8.\n\n## Fontes\n\n- a.js';
  assert.match(upsertSection(body, 'Regras', 'Café custa 12.', 'append'), /Limite 8\.\n\nCafé custa 12\.\n\n## Fontes/);
  const replaced = upsertSection(body, 'regras', 'Limite 10.', 'replace');
  assert.doesNotMatch(replaced, /Limite 8/);
  assert.match(replaced, /## Regras\n\nLimite 10\./);
  const added = upsertSection(body, 'Preços', 'Café 12, chá 9.', 'new');
  assert.ok(added.indexOf('## Preços') < added.indexOf('## Fontes'));
  assert.equal(upsertSection(body, 'Regras', 'x', 'new').match(/## Regras/g)?.length, 1);
});

test('integração: valida o plano, liga página nova e recusa gravar se a página mudou', async (t) => {
  const kb = await makeKb(t);
  const pages = await loadPages(kb);
  const targets = selectIntegrationTargets(pages, [], ['./src/estoque.js']);
  assert.deepEqual(targets.map((p) => p.meta.path), ['wiki/entities/estoque.md']);

  const allowed = new Set(targets.map((p) => p.meta.path));
  assert.throws(() => parseIntegrationPlan('{"edits":[{"path":"wiki/outra.md","heading":"X","content":"y"}]}', allowed));
  const plan = parseIntegrationPlan(
    'Plano:\n```json\n{"note":"preço","edits":[{"path":"wiki/entities/estoque.md","heading":"Preços","mode":"new","content":"Café custa 12 (`src/estoque.js:2`)."}],"newPage":{"type":"concept","title":"Tabela de preços","summary":"Preços","content":"Café 12."}}\n```',
    allowed,
  );
  assert.equal(plan.edits.length, 1);

  const originals = new Map<string, string>();
  for (const p of pages) originals.set(p.meta.path, await readFile(join(kb, p.meta.path), 'utf8'));
  const { before, after } = materializePlan({ plan, pages, originals, evidencePaths: ['src/estoque.js'], language: 'pt-BR', date: '2025-02-02' });
  const estoque = after.get('wiki/entities/estoque.md')!;
  assert.match(estoque, /## Preços[\s\S]*## Veja também\n\n- \[\[Tabela de preços\]\]/);
  assert.match(estoque, /updated: "?2025-02-02/);
  assert.ok(after.has('wiki/concepts/tabela-de-precos.md'));

  const prepared = { before, after, note: plan.note, evidencePaths: ['src/estoque.js'] };
  await writeFile(join(kb, 'wiki', 'entities', 'estoque.md'), page('entity', 'Estoque', '# Estoque\n\nEditado.'));
  await assert.rejects(applyAnswerIntegration(kb, prepared, 'Preço?'), /mudou depois da prévia/);
  await assert.rejects(readFile(join(kb, 'wiki', 'concepts', 'tabela-de-precos.md'), 'utf8'), { code: 'ENOENT' });

  await writeFile(join(kb, 'wiki', 'entities', 'estoque.md'), originals.get('wiki/entities/estoque.md')!);
  const touched = await applyAnswerIntegration(kb, prepared, 'Preço?');
  assert.equal(touched.length, 2);
  assert.match(await readFile(join(kb, 'wiki', 'entities', 'estoque.md'), 'utf8'), /Café custa 12/);
  const graph = JSON.parse(await readFile(join(kb, '.openllm', 'graph.json'), 'utf8')) as { nodes: { id: string }[] };
  assert.ok(graph.nodes.some((node) => node.id === 'wiki/concepts/tabela-de-precos.md'));
});

test('inferCoverageFromText detecta respostas que admitem falta de informação', () => {
  assert.equal(inferCoverageFromText('Não é possível determinar o valor exato: as páginas não informam o preço do café.'), 'partial');
  assert.equal(inferCoverageFromText('A wiki não informa como o pagamento com cartão funciona.'), 'partial');
  assert.equal(inferCoverageFromText('Portanto, faltam dados para calcular o total.'), 'partial');
  assert.equal(inferCoverageFromText('Não. O sistema aplica apenas o maior desconto, sem somá-los.'), 'unknown');
});
