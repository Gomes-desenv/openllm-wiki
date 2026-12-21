import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { llmJsonFixture } from '../helpers/paths';
import { canonicalSourceId, MAX_DETAILS, MAX_KEY_POINTS, normalizeBatchDigest, normalizeSynthesis, sanitizeWikilinks } from '../../src/pipeline/normalize';
import { mergeDigests, createWikiPlan, composePageFile, renderDataTable, buildSynthesisDigest } from '../../src/pipeline/writer';
import { extractWikilinks, inferTypeFromPath, parseFrontmatter, buildWikiGraph, persistGraph, recomputeGraph } from '../../src/pipeline/graph';

test('NM-01/NM-02: IDs de fonte, batch e síntese malformados', () => {
  assert.equal(canonicalSourceId('[F01]'), 'F1');
  assert.equal(canonicalSourceId('arquivo.md'), null);
  const batch = normalizeBatchDigest(llmJsonFixture('batch-ok.json'), [
    { id: 'F1', path: 'README.md' },
    { id: 'F2', path: 'src/app.ts' },
    { id: 'F3', path: 'docs/guia.md' },
  ]);
  assert.equal(batch.digest.sources.length, 3);
  assert.ok(batch.digest.entities.length > 0);
  assert.ok(batch.digest.relations.length > 0);
  const invalid = normalizeBatchDigest(llmJsonFixture('batch-missing-fields.json'), [{ id: 'F1', path: 'README.md' }]);
  assert.ok(Array.isArray(invalid.digest.entities));
  const synthesis = normalizeSynthesis(llmJsonFixture('synthesis-ok.json'), ['Pergunta de fallback']);
  assert.match(synthesis.synthesis.overviewMarkdown, /Nota Fiscal|Sistema|API/i);
  assert.equal(synthesis.synthesis.themes.length > 0, true);
  assert.equal(synthesis.synthesis.suggestedQuestions.length >= 3, true);
});

test('NM-03/NM-04: fusão, colisões de título e wikilink inválido', () => {
  const a = normalizeBatchDigest(llmJsonFixture('batch-ok.json'), [
    { id: 'F1', path: 'README.md' },
    { id: 'F2', path: 'src/app.ts' },
  ]).digest;
  const b = normalizeBatchDigest(llmJsonFixture('batch-bad-relations.json'), [
    { id: 'F1', path: 'README.md' },
  ]).digest;
  const merged = mergeDigests([a, b]);
  assert.ok(merged.knowledge.entities.length >= 1);

  const plan = createWikiPlan({
    knowledge: merged.knowledge,
    sources: [],
    files: [
      { path: 'README.md', language: 'markdown' },
      { path: 'docs/README.md', language: 'markdown' },
    ],
    language: 'pt-BR',
  });
  assert.ok(plan.titles.length > 0);
  assert.equal(new Set(plan.titles).size, plan.titles.length);
  assert.ok(plan.sources.every((source) => source.slug && source.wikiPath.startsWith('wiki/sources/')));

  const sanitized = sanitizeWikilinks('Veja [[Cliente]], [[Inexistente]] e [[Cliente#API|API]].', ['Cliente', 'API']);
  assert.match(sanitized.markdown, /Cliente/);
  assert.match(sanitized.markdown, /Inexistente/);
  assert.ok(sanitized.removed.length >= 1);
});

test('WR-01/WR-02/WR-03: frontmatter, composição e determinismo', () => {
  const fm = parseFrontmatter('---\ntype: entity\ntitle: "Cliente"\nslug: cliente\nupdated: "2026-12-17"\ntags: [api]\nsources: [src/app.ts]\n---\n\n# Cliente\n\nCorpo');
  assert.equal(fm.data.type, 'entity');
  assert.equal(fm.data.title, 'Cliente');
  assert.match(fm.body, /# Cliente/);
  const page = composePageFile({
    type: 'entity',
    title: 'Cliente',
    slug: 'cliente',
    summary: 'Resumo',
    tags: ['entity', 'api'],
    sources: ['src/app.ts'],
    created: '2026-12-17',
    updated: '2026-12-17',
    body: 'Corpo',
  });
  assert.match(page, /^---\n/);
  assert.match(page, /title: "Cliente"/);
  assert.equal(composePageFile({
    type: 'entity', title: 'Cliente', slug: 'cliente', summary: 'Resumo', tags: ['entity', 'api'],
    sources: ['src/app.ts'], created: '2026-12-17', updated: '2026-12-17', body: 'Corpo',
  }), page);
});

test('GR-01/GR-02/GR-08/GR-16: wikilinks, backlinks, broken links e meta excluída', async (t) => {
  const kb = join(process.env.TEMP ?? process.env.TMP ?? '/tmp', `openllm-qa-${process.pid}-${Date.now()}`);
  await mkdir(join(kb, 'wiki', 'entities'), { recursive: true });
  await mkdir(join(kb, 'wiki', 'synthesis'), { recursive: true });
  t.after(async () => await rm(kb, { recursive: true, force: true }));
  await writeFile(join(kb, 'wiki', 'overview.md'), '---\ntype: overview\ntitle: Visão Geral\n---\n\nVeja [[Cliente]] e [[Quebrado]].');
  await writeFile(join(kb, 'wiki', 'index.md'), '---\ntype: index\ntitle: Índice\n---\n\n[[Cliente]]');
  await writeFile(join(kb, 'wiki', 'log.md'), '---\ntype: log\ntitle: Log\n---\n\n[[Cliente]]');
  await writeFile(join(kb, 'wiki', 'entities', 'cliente.md'), '---\ntype: entity\ntitle: Cliente\n---\n\nUsa [[Visão Geral]].');
  await writeFile(join(kb, 'wiki', 'synthesis', 'resumo.md'), '---\ntype: synthesis\ntitle: Resumo\n---\n\nSem links.');

  const links = extractWikilinks('[[Cliente]], [[API|serviço]], [[Cliente#Base]]');
  assert.equal(links.length, 3);
  assert.equal(links[1]?.alias, 'serviço');
  assert.equal(links[2]?.anchor, 'Base');
  assert.equal(inferTypeFromPath('wiki/entities/cliente.md'), 'entity');
  assert.equal(inferTypeFromPath('wiki/index.md'), 'index');

  const built = await buildWikiGraph(kb);
  assert.equal(built.graph.nodes.some((node) => node.type === 'index' || node.type === 'log'), false);
  assert.equal(built.brokenLinks.some((item) => item.target === 'Quebrado'), true);
  assert.ok(built.backlinks.get('wiki/entities/cliente.md')?.includes('wiki/overview.md'));
  await persistGraph(kb, built.graph);
  const recomputed = await recomputeGraph(kb);
  assert.equal(recomputed.graph.nodes.length, built.graph.nodes.length);
});

test('NM-DT: data_tables preserva valores literais, une lotes e vira tabela Markdown', () => {
  const files = [{ id: 'F1', path: 'src/estoque.js' }];
  const first = normalizeBatchDigest({
    sources: [{
      id: '[F1]',
      title: 'Estoque',
      data_tables: [
        { title: 'Produtos', columns: ['código', 'preço', 'estoque'], rows: [['cafe', 12, 8], { código: 'cha', preço: '9', estoque: 7 }] },
        { title: 'Vazia', columns: ['a'], rows: [] },
        'inválida',
      ],
    }],
  }, files).digest;
  assert.deepEqual(first.sources[0].dataTables, [
    { title: 'Produtos', columns: ['código', 'preço', 'estoque'], rows: [['cafe', '12', '8'], ['cha', '9', '7']] },
  ]);

  const second = normalizeBatchDigest({
    sources: [{ id: 'F1', data_tables: [{ title: 'produtos', columns: ['código', 'preço', 'estoque'], rows: [['cha', '9', '7'], ['bolo', '25|x', '3']] }] }],
  }, files).digest;
  const merged = mergeDigests([first, second]);
  const tables = merged.sources.find((s) => s.path === 'src/estoque.js')?.dataTables ?? [];
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows.map((r) => r[0]), ['cafe', 'cha', 'bolo']);

  assert.deepEqual(renderDataTable(tables[0]).slice(2), [
    '| código | preço | estoque |',
    '| --- | --- | --- |',
    '| cafe | 12 | 8 |',
    '| cha | 9 | 7 |',
    '| bolo | 25\\|x | 3 |',
  ]);
});

test('NM-CAP: teto de 40 pontos-chave e detalhes chega ao digest da síntese', () => {
  const files = [{ id: 'F1', path: 'src/pedidos.js' }];
  const points = Array.from({ length: 45 }, (_, i) => `Regra ${i + 1}`);
  const details = Array.from({ length: 45 }, (_, i) => `Detalhe ${i + 1}`);
  const digest = normalizeBatchDigest({
    sources: [{ id: 'F1', title: 'Pedidos', summary: 'Pedidos', key_points: points }],
    entities: [{ name: 'Pedido', kind: 'modulo', description: 'Agregado', sources: ['F1'], details }],
  }, files).digest;
  assert.equal(digest.sources[0].keyPoints.length, MAX_KEY_POINTS);
  assert.equal(digest.entities[0].details.length, MAX_DETAILS);

  const merged = mergeDigests([digest]);
  const text = buildSynthesisDigest({
    knowledge: merged.knowledge,
    sources: merged.sources,
  });
  assert.match(text, /Regra 40\b/);
  assert.doesNotMatch(text, /Regra 41\b/);
  assert.match(text, /Detalhe 40\b/);
  assert.doesNotMatch(text, /Detalhe 41\b/);
});
