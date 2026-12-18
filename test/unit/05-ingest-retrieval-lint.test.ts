import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { makeSampleWorkspace, removeDir, tryCreateDirLink } from '../helpers/fs-cases';
import { FakeLlmProvider } from '../helpers/fake-provider';
import { llmFixture } from '../helpers/paths';
import { ingestWiki } from '../../src/pipeline/ingest';
import { scorePage, rankPages, selectPages, fallbackPages, citedTitles } from '../../src/pipeline/retrieval';
import { askWiki, saveQueryAnswer } from '../../src/pipeline/ask';
import { runLint } from '../../src/pipeline/lint';
import { isLlmError } from '../../src/llm/errors';
import { LlmError } from '../../src/llm/errors';
import { scanFolder } from '../../src/pipeline/scanner';
import { selectReviewedSources } from '../../src/pipeline/sourceReview';
import { readManifest } from '../../src/pipeline/rawStore';
import { loadPages } from '../../src/pipeline/graph';
import { changedManifestSources } from '../../src/pipeline/proposalStore';
import { createWikiPlan, writeIncrementalWiki, writeWiki } from '../../src/pipeline/writer';
import type { MergedKnowledge } from '../../src/types';

test('ING-01/ING-02/ING-13/ING-14: ingest ponta a ponta fake, cache, reused e segredo', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(async () => await removeDir(source));
  const provider = FakeLlmProvider.fromFixtures(['batch-ok.json', 'synthesis-ok.json']);
  const first = await ingestWiki({ sourcePath: source, kbPath: kb, provider, now: new Date('2026-12-17T12:00:00Z') });
  assert.equal(first.ok, true);
  assert.equal(first.cancelled, false);
  assert.ok(first.batchesTotal >= 1);
  assert.ok(first.batchesAnalyzed >= 1);
  assert.equal((await readFile(join(kb, 'wiki', 'overview.md'), 'utf8')).includes('[[Inexistente]]'), false);
  const manifest = await readFile(join(kb, 'raw', 'manifest.json'), 'utf8');
  assert.doesNotMatch(manifest, /sk-[A-Za-z0-9]/);
  assert.equal(provider.callCount >= 2, true);

  const secondProvider = FakeLlmProvider.fromFixtures([]);
  const second = await ingestWiki({ sourcePath: source, kbPath: kb, provider: secondProvider, now: new Date('2026-12-17T12:01:00Z') });
  assert.equal(second.ok, true);
  assert.equal(second.cancelled, false);
  assert.equal(second.reused, true);
  assert.equal(second.batchesCached >= 1, true);
  assert.equal(secondProvider.callCount, 0);
});

test('atualização parcial envia só a seleção e preserva fontes, páginas e remoções pendentes', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(() => removeDir(source));
  const first = FakeLlmProvider.fromFixtures(['batch-ok.json', 'synthesis-ok.json']);
  await ingestWiki({ sourcePath: source, kbPath: kb, provider: first, now: new Date('2026-01-01') });
  const before = await readManifest(kb);
  assert.ok(before);
  const selected = before.files.find((file) => file.path === 'src/app.ts');
  const excluded = before.files.find((file) => file.path === 'src/api/client.ts');
  const deleted = before.files.find((file) => file.path === 'README.md');
  assert.ok(selected && excluded && deleted);
  const pages = await loadPages(kb);
  const selectedPage = pages.find((page) => page.meta.type === 'source' && page.meta.sources.includes(selected.path));
  const excludedPage = pages.find((page) => page.meta.type === 'source' && page.meta.sources.includes(excluded.path));
  assert.ok(selectedPage && excludedPage);
  const oldSelected = await readFile(join(kb, selectedPage.meta.path), 'utf8');
  const oldExcluded = await readFile(join(kb, excludedPage.meta.path), 'utf8');
  const oldRaw = await readFile(join(kb, excluded.rawPath), 'utf8');
  const oldDeletedRaw = await readFile(join(kb, deleted.rawPath), 'utf8');
  const overview = await readFile(join(kb, 'wiki', 'overview.md'), 'utf8');
  const sharedPages = new Map(await Promise.all(pages.filter((page) =>
    ['entity', 'concept', 'synthesis'].includes(page.meta.type)
  ).map(async (page) => [page.meta.path, await readFile(join(kb, page.meta.path), 'utf8')] as const)));

  await writeFile(join(source, selected.path), 'selected-content-marker\n');
  await writeFile(join(source, excluded.path), 'excluded-content-marker\n');
  await rm(join(source, deleted.path));
  const scan = await scanFolder(source, { excludeAbsPath: kb });
  const selection = selectReviewedSources(scan, [selected.path]);
  const provider = FakeLlmProvider.fromFixtures(['batch-ok.json']);
  const result = await ingestWiki({
    sourcePath: source, kbPath: kb, provider, reviewedScan: selection, incremental: true,
    now: new Date('2026-01-02'),
  });
  assert.equal(result.ok, true);
  assert.equal(provider.callCount, 1, 'a síntese geral não deve ser enviada');
  assert.match(provider.calls[0].user, /selected-content-marker/);
  assert.doesNotMatch(provider.calls[0].user, /excluded-content-marker/);
  assert.match(await readFile(join(kb, selectedPage.meta.path), 'utf8'), /2026-01-02/);
  assert.notEqual(await readFile(join(kb, selectedPage.meta.path), 'utf8'), oldSelected);
  assert.equal(await readFile(join(kb, excludedPage.meta.path), 'utf8'), oldExcluded);
  assert.equal(await readFile(join(kb, excluded.rawPath), 'utf8'), oldRaw);
  assert.equal(await readFile(join(kb, deleted.rawPath), 'utf8'), oldDeletedRaw);
  assert.equal(await readFile(join(kb, 'wiki', 'overview.md'), 'utf8'), overview);
  for (const [file, contents] of sharedPages) assert.equal(await readFile(join(kb, file), 'utf8'), contents);
  const after = await readManifest(kb);
  assert.ok(after);
  assert.notEqual(after.files.find((file) => file.path === selected.path)?.sha256, selected.sha256);
  assert.deepEqual(after.files.find((file) => file.path === excluded.path), excluded);
  assert.deepEqual(after.files.find((file) => file.path === deleted.path), deleted);
  assert.equal(after.skipped.some((item) => item.path === excluded.path && item.reason === 'user-excluded'), false);
  assert.deepEqual(changedManifestSources(scan, after.files, after.skipped).sort(), [deleted.path.toLowerCase(), excluded.path.toLowerCase()].sort());
});

test('atualização parcial preserva página editada e evita colisão de título e arquivo', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(() => removeDir(source));
  await ingestWiki({ sourcePath: source, kbPath: kb, provider: FakeLlmProvider.fromFixtures(['batch-ok.json', 'synthesis-ok.json']) });
  const original = (await loadPages(kb)).find((page) => page.meta.type === 'source' && page.meta.sources.includes('src/app.ts'));
  assert.ok(original);
  const originalPath = join(kb, original.meta.path);
  const edited = `${await readFile(originalPath, 'utf8')}\nEDICAO MANUAL\n`;
  await writeFile(originalPath, edited);
  await mkdir(join(source, 'other'), { recursive: true });
  await writeFile(join(source, 'other', 'app.ts'), 'new independent source\n');
  const scan = await scanFolder(source, { excludeAbsPath: kb });
  const selection = selectReviewedSources(scan, ['src/app.ts', 'other/app.ts']);
  const result = await ingestWiki({
    sourcePath: source, kbPath: kb, reviewedScan: selection, incremental: true, force: true,
    provider: FakeLlmProvider.fromFixtures(['batch-ok.json']),
  });
  assert.equal(await readFile(originalPath, 'utf8'), edited);
  assert.ok(result.warnings.some((warning) => warning.includes('editada')));
  const pages = (await loadPages(kb)).filter((page) => page.meta.type === 'source');
  const added = pages.find((page) => page.meta.sources.includes('other/app.ts'));
  assert.ok(added);
  assert.notEqual(added.meta.path, original.meta.path);
  assert.notEqual(added.meta.title, original.meta.title);
  assert.match(await readFile(join(kb, 'wiki', 'index.md'), 'utf8'), new RegExp(added.meta.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('atualização parcial sem inventário anterior falha antes de chamar IA', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(() => removeDir(source));
  await ingestWiki({ sourcePath: source, kbPath: kb, provider: FakeLlmProvider.fromFixtures(['batch-ok.json', 'synthesis-ok.json']) });
  const scan = await scanFolder(source, { excludeAbsPath: kb });
  const reviewedScan = selectReviewedSources(scan, ['src/app.ts']);
  const before = await readFile(join(kb, 'wiki', 'overview.md'), 'utf8');
  await rm(join(kb, 'raw', 'manifest.json'));
  const provider = FakeLlmProvider.fromFixtures([]);
  await assert.rejects(() => ingestWiki({ sourcePath: source, kbPath: kb, provider, reviewedScan, incremental: true }), /inventário anterior/);
  assert.equal(provider.callCount, 0);
  assert.equal(await readFile(join(kb, 'wiki', 'overview.md'), 'utf8'), before);
});

test('atualização parcial não grava páginas através de link de diretório', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(() => removeDir(source));
  await ingestWiki({ sourcePath: source, kbPath: kb, provider: FakeLlmProvider.fromFixtures(['batch-ok.json', 'synthesis-ok.json']) });
  const external = join(source, 'external');
  await mkdir(external);
  const sentinel = join(external, 'sentinel.md');
  await writeFile(sentinel, 'não alterar');
  const sourcesDir = join(kb, 'wiki', 'sources');
  await rename(sourcesDir, join(kb, 'wiki', 'original-sources'));
  if (!tryCreateDirLink(external, sourcesDir)) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }
  await writeFile(join(source, 'src', 'app.ts'), 'fonte alterada');
  const scan = await scanFolder(source, { excludeAbsPath: kb });
  const reviewedScan = selectReviewedSources(scan, ['src/app.ts']);
  await assert.rejects(() => ingestWiki({
    sourcePath: source, kbPath: kb, reviewedScan, incremental: true, force: true,
    provider: FakeLlmProvider.fromFixtures(['batch-ok.json']),
  }), /link simbólico/i);
  assert.equal(await readFile(sentinel, 'utf8'), 'não alterar');
});

test('geração completa não grava páginas através de link de diretório', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(() => removeDir(source));
  const external = join(source, 'external');
  await mkdir(kb);
  await mkdir(external);
  const sentinel = join(external, 'overview.md');
  await writeFile(sentinel, 'não alterar');
  if (!tryCreateDirLink(external, join(kb, 'wiki'))) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }
  await assert.rejects(() => ingestWiki({
    sourcePath: source, kbPath: kb,
    provider: FakeLlmProvider.fromFixtures(['batch-ok.json', 'synthesis-ok.json']),
  }), /link simbólico/i);
  assert.equal(await readFile(sentinel, 'utf8'), 'não alterar');
});

test('geração rejeita link no armazenamento de estado antes de chamar IA', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(() => removeDir(source));
  const external = join(source, 'external');
  await mkdir(kb);
  await mkdir(external);
  const sentinel = join(external, 'sentinel.md');
  await writeFile(sentinel, 'não alterar');
  if (!tryCreateDirLink(external, join(kb, '.openllm'))) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }
  const provider = new FakeLlmProvider();
  await assert.rejects(() => ingestWiki({ sourcePath: source, kbPath: kb, provider }), /link simbólico/i);
  assert.equal(provider.callCount, 0);
  assert.equal(await readFile(sentinel, 'utf8'), 'não alterar');
});

test('escritores recusam diretório da wiki ligado para fora da raiz', async (t) => {
  const root = await makeSampleWorkspace();
  t.after(() => removeDir(root));
  const kb = join(root, 'kb');
  const external = join(root, 'external');
  await mkdir(kb);
  await mkdir(external);
  const sentinel = join(external, 'overview.md');
  await writeFile(sentinel, 'não alterar');
  if (!tryCreateDirLink(external, join(kb, 'wiki'))) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }
  const knowledge: MergedKnowledge = { entities: [], concepts: [], relations: [], contradictions: [], openQuestions: [] };
  const input = {
    kbPath: kb, sourceRoot: root, folderName: 'source', domain: 'general' as const,
    language: 'pt-BR' as const, knowledge, sources: [],
    plan: createWikiPlan({ knowledge, sources: [], files: [], language: 'pt-BR' }),
    provider: 'test', model: 'test',
  };
  await assert.rejects(() => writeIncrementalWiki(input), /link simbólico/i);
  await assert.rejects(() => writeWiki({
    ...input,
    synthesis: { overviewMarkdown: 'resumo', themes: [], keyFindings: [], risks: [], openQuestions: [], suggestedQuestions: [] },
  }), /link simbólico/i);
  assert.equal(await readFile(sentinel, 'utf8'), 'não alterar');
});

test('ING-09/ING-12/ING-15: cancelamento e erro não corrompem a wiki', async (t) => {
  const source = await makeSampleWorkspace();
  const kb = join(source, 'openllm-wiki');
  t.after(async () => await removeDir(source));
  const provider = new FakeLlmProvider({ script: [{ hang: true }] });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 5);
  const cancelled = await ingestWiki({ sourcePath: source, kbPath: kb, provider, signal: controller.signal });
  assert.equal(cancelled.cancelled, true);

  const errorProvider = new FakeLlmProvider({ script: [{ throw: new LlmError('bad-response', '500 falso', { provider: 'openai' }) }] });
  await assert.rejects(
    () => ingestWiki({ sourcePath: source, kbPath: kb, provider: errorProvider, force: true }),
    (error: unknown) => isLlmError(error) && error.code === 'bad-response'
  );
});

test('RET-01/RET-02/ASK-01/ASK-02: ranking, fallback, consulta e salvar resposta', async (t) => {
  const kb = join(process.env.TEMP ?? process.env.TMP ?? '/tmp', `openllm-ask-${process.pid}-${Date.now()}`);
  await mkdir(join(kb, 'wiki', 'entities'), { recursive: true });
  await writeFile(join(kb, 'wiki', 'overview.md'), '---\ntype: overview\ntitle: Visão Geral\nsummary: Visão da API\ntags: [api]\n---\n\nA API usa autenticação e timeout.');
  await writeFile(join(kb, 'wiki', 'entities', 'cliente.md'), '---\ntype: entity\ntitle: Cliente HTTP\nsummary: Cliente da API\n---\n\nO Cliente HTTP usa autenticação.');
  await writeFile(join(kb, 'wiki', 'index.md'), '---\ntype: index\ntitle: Índice\n---\n\nÍndice.');
  t.after(async () => await removeDir(kb));

  const pages = [
    { meta: { path: 'wiki/overview.md', title: 'Visão Geral', type: 'overview' as const, summary: 'Visão da API', degree: 1, sources: [] }, body: 'A API usa autenticação e timeout.' },
    { meta: { path: 'wiki/entities/cliente.md', title: 'Cliente HTTP', type: 'entity' as const, summary: 'Cliente da API', degree: 2, sources: [] }, body: 'O Cliente HTTP usa autenticação.' },
  ];
  assert.ok(scorePage(pages[0], ['api']) > 0);
  const ranked = rankPages(pages, 'autenticação');
  assert.ok(ranked.length >= 1);
  const selected = selectPages(pages, 'API', { maxPages: 1, maxChars: 1000, maxCharsPerPage: 400 });
  assert.equal(selected.length, 1);
  assert.equal(fallbackPages(pages).length, 1);
  assert.ok(citedTitles('A resposta cita Cliente HTTP', [{ path: 'wiki/entities/cliente.md', title: 'Cliente HTTP', type: 'entity', degree: 2, score: 1, body: '', fullChars: 0 }]).includes('Cliente HTTP'));

  const provider = new FakeLlmProvider({ script: [llmFixture('query-answer.md')] });
  const result = await askWiki({ kbPath: kb, question: 'Como funciona a autenticação?', provider });
  assert.match(result.answer, /API|autenticação|timeout/i);
  assert.ok(result.sources.length >= 1);
  const saved = await saveQueryAnswer({
    kbPath: kb,
    question: 'Como funciona a autenticação?',
    answer: result.answer,
    sources: result.sources.map((source) => source.path),
    now: new Date('2026-12-17T12:00:00Z'),
  });
  assert.equal(saved.created, true);
  assert.match(saved.path, /^wiki\/queries\/.+\.md$/);
});

test('LT-01/LT-08/LT-09: lint detecta links quebrados sem chamar IA', async (t) => {
  const kb = join(process.env.TEMP ?? process.env.TMP ?? '/tmp', `openllm-lint-${process.pid}-${Date.now()}`);
  await mkdir(join(kb, 'wiki', 'entities'), { recursive: true });
  await writeFile(join(kb, 'wiki', 'overview.md'), '---\ntype: overview\ntitle: Visão Geral\n---\n\nVeja [[Inexistente]].');
  await writeFile(join(kb, 'wiki', 'entities', 'cliente.md'), '---\ntype: entity\ntitle: Cliente\n---\n\nSem conteúdo suficiente.');
  t.after(async () => await removeDir(kb));
  const report = await runLint(kb, new Date('2026-12-17T12:00:00Z'));
  assert.ok(report.brokenLinks.length >= 1);
  assert.ok(report.pages >= 1);
});
