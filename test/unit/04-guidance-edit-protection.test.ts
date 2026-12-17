import test from 'node:test';
import assert from 'node:assert/strict';
import { join, basename } from 'node:path';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readWikiGuidance, MAX_WIKI_GUIDANCE_BYTES, wikiGuidanceHash } from '../../src/pipeline/guidance';
import { ingestWiki } from '../../src/pipeline/ingest';
import {
  buildBatchPrompt,
  buildSynthesisPrompt,
  DEFAULT_WIKI_SCHEMA_GUIDANCE,
  DOMAIN_PROFILES,
} from '../../src/pipeline/prompts';
import { createWikiPlan, writeWiki } from '../../src/pipeline/writer';
import type { MergedKnowledge, SynthesisResult } from '../../src/types';
import { withoutWikiLibraryReference } from '../../src/util/wikiLibrary';
import { FakeLlmProvider } from '../helpers/fake-provider';

function tempPath(name: string): string {
  return join(process.env.TEMP ?? process.env.TMP ?? '/tmp', `openllm-${name}-${process.pid}-${Date.now()}`);
}

test('GP-01: schema e purpose são limitados, incluídos nos prompts e invalidam cache', async (t) => {
  const kb = tempPath('guidance');
  const sourceRoot = join(kb, 'workspace');
  await mkdir(kb, { recursive: true });
  t.after(async () => await rm(kb, { recursive: true, force: true }));

  await writeFile(join(kb, 'schema.md'), '# Estrutura definida pelo usuário\nUse nomes concisos.');
  await writeFile(join(kb, 'purpose.md'), `# Propósito\nFoco em integrações. Pasta antiga: ${sourceRoot}`);
  const guidance = await readWikiGuidance(kb, 'software', sourceRoot);
  assert.match(guidance.schema, /Estrutura definida pelo usuário/);
  assert.match(guidance.purpose, /Foco em integrações/);
  assert.equal(guidance.purpose.includes(sourceRoot), false);
  assert.ok(guidance.purpose.includes(basename(sourceRoot)));

  const batch = buildBatchPrompt({ domain: 'software', language: 'pt-BR', files: [], guidance });
  const synthesis = buildSynthesisPrompt({ domain: 'software', language: 'pt-BR', digest: 'digest', titles: [], guidance });
  assert.match(batch.user, /Estrutura definida pelo usuário/);
  assert.match(synthesis.user, /Foco em integrações/);
  assert.notEqual(wikiGuidanceHash(guidance), wikiGuidanceHash({ ...guidance, purpose: 'Outro foco' }));
});

test('GP-02: orientações padrão funcionam e arquivos grandes falham com mensagem clara', async (t) => {
  const kb = tempPath('guidance-limits');
  await mkdir(kb, { recursive: true });
  t.after(async () => await rm(kb, { recursive: true, force: true }));

  const defaults = await readWikiGuidance(kb, 'documents', join(kb, 'source'));
  assert.equal(defaults.schema, DEFAULT_WIKI_SCHEMA_GUIDANCE);
  assert.equal(defaults.purpose, DOMAIN_PROFILES.documents.purpose);

  await writeFile(join(kb, 'schema.md'), 'x'.repeat(MAX_WIKI_GUIDANCE_BYTES + 1));
  await assert.rejects(readWikiGuidance(kb, 'documents', join(kb, 'source')), /schema\.md excede o limite/);

  const root = tempPath('guidance-ingest-limit');
  const source = join(root, 'source');
  const output = join(root, 'wiki');
  await mkdir(source, { recursive: true });
  await mkdir(output, { recursive: true });
  await writeFile(join(source, 'README.md'), 'Conteúdo de teste.');
  await writeFile(join(output, 'schema.md'), 'x'.repeat(MAX_WIKI_GUIDANCE_BYTES + 1));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const provider = new FakeLlmProvider();
  await assert.rejects(ingestWiki({ sourcePath: source, kbPath: output, provider }), /schema\.md excede o limite/);
  assert.equal(provider.callCount, 0);
  await assert.rejects(readFile(join(output, 'raw', 'manifest.json')));
});

test('GP-03: páginas editadas e legadas não são sobrescritas nem removidas', async (t) => {
  const kb = tempPath('edit-protection');
  const knowledge: MergedKnowledge = {
    entities: [],
    concepts: [],
    relations: [],
    contradictions: [],
    openQuestions: [],
  };
  const plan = createWikiPlan({ knowledge, sources: [], files: [], language: 'pt-BR' });
  const baseSynthesis: SynthesisResult = {
    overviewMarkdown: '# Visão geral\n\nVersão inicial.',
    themes: [],
    keyFindings: [],
    risks: [],
    openQuestions: [],
    suggestedQuestions: [],
  };
  const input = {
    kbPath: kb,
    sourceRoot: join(kb, 'source'),
    folderName: 'source',
    domain: 'general' as const,
    language: 'pt-BR' as const,
    knowledge,
    sources: [],
    plan,
    synthesis: baseSynthesis,
    now: new Date('2026-01-02T00:00:00.000Z'),
    provider: 'test',
    model: 'test-model',
  };
  t.after(async () => await rm(kb, { recursive: true, force: true }));

  await writeWiki(input);
  const generatedGuidance = await readWikiGuidance(kb, 'general', input.sourceRoot);
  assert.equal(generatedGuidance.schema, DEFAULT_WIKI_SCHEMA_GUIDANCE);
  assert.equal(generatedGuidance.purpose, DOMAIN_PROFILES.general.purpose);
  const overviewPath = join(kb, 'wiki', 'overview.md');
  const first = await readFile(overviewPath, 'utf8');
  assert.match(first, /openllm-wiki-generated-sha256/);

  await writeWiki({
    ...input,
    synthesis: { ...baseSynthesis, overviewMarkdown: '# Visão geral\n\nVersão atualizada.' },
  });
  const updated = await readFile(overviewPath, 'utf8');
  assert.match(updated, /Versão atualizada/);
  assert.doesNotMatch(updated, /Versão inicial/);

  const manualOverview = `${updated}\nNota escrita por uma pessoa.\n`;
  await writeFile(overviewPath, manualOverview);
  const legacyPage = join(kb, 'wiki', 'entities', 'pagina-manual.md');
  await mkdir(join(kb, 'wiki', 'entities'), { recursive: true });
  await writeFile(legacyPage, '# Página manual\n\nNão remover.');

  const output = await writeWiki({
    ...input,
    synthesis: { ...baseSynthesis, overviewMarkdown: '# Visão geral\n\nNova tentativa.' },
  });
  assert.equal(await readFile(overviewPath, 'utf8'), manualOverview);
  assert.match(await readFile(legacyPage, 'utf8'), /Não remover/);
  assert.ok(output.warnings.some((warning) => warning.includes('editada ou sem marcador preservada')));
  assert.ok(output.warnings.some((warning) => warning.includes('obsoleta editada ou sem marcador preservada')));
});

test('GP-04: remover uma referência da biblioteca não apaga a wiki', async (t) => {
  const kb = tempPath('library-reference');
  await mkdir(kb, { recursive: true });
  const contentPath = join(kb, 'wiki', 'overview.md');
  await mkdir(join(kb, 'wiki'), { recursive: true });
  await writeFile(contentPath, '# Conteúdo que permanece');
  t.after(async () => await rm(kb, { recursive: true, force: true }));

  const library = [
    {
      kbPath: kb,
      sourceRoot: join(kb, 'source'),
      name: 'Wiki',
      sourceFolderName: 'source',
      domain: 'general' as const,
      updatedAt: '',
      pageCount: 1,
      availability: 'available' as const,
    },
  ];
  assert.deepEqual(withoutWikiLibraryReference(library, kb), []);
  assert.equal(await readFile(contentPath, 'utf8'), '# Conteúdo que permanece');
});
