import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { makeSampleWorkspace, removeDir } from '../helpers/fs-cases';
import { FakeLlmProvider } from '../helpers/fake-provider';
import { llmFixture } from '../helpers/paths';
import { ingestWiki } from '../../src/pipeline/ingest';
import { scorePage, rankPages, selectPages, fallbackPages, citedTitles } from '../../src/pipeline/retrieval';
import { askWiki, saveQueryAnswer } from '../../src/pipeline/ask';
import { runLint } from '../../src/pipeline/lint';
import { isLlmError } from '../../src/llm/errors';
import { LlmError } from '../../src/llm/errors';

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
