import test from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, renameSync, symlinkSync } from 'node:fs';
import { link, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeTempDir, removeDir, tryCreateDirLink } from '../helpers/fs-cases';
import { FakeLlmProvider } from '../helpers/fake-provider';
import { askWiki, saveQueryAnswer } from '../../src/pipeline/ask';
import { writeCache, readCache } from '../../src/pipeline/cache';
import { persistGraph } from '../../src/pipeline/graph';
import { runLint } from '../../src/pipeline/lint';
import { saveProposalRecord } from '../../src/pipeline/proposalStore';
import { reviewWikiSemantics } from '../../src/pipeline/semanticReview';
import { readState, writeState } from '../../src/pipeline/state';
import { recoverInterruptedWikiApply } from '../../src/pipeline/wikiApply';
import {
  copyWikiPathNative,
  listWikiDirectory,
  makeWikiDirectory,
  readWikiFile,
  removeWikiPathNative,
  renameWikiPathNative,
  writeWikiFileNativeWithHook,
} from '../../src/util/nativeWikiFs';
import { writeWikiFile } from '../../src/util/safeWikiPath';

test('native directory copy, list e cleanup ficam dentro da raiz e recusam links gerenciados', async (t) => {
  const root = await makeTempDir('openllm-native-copy-');
  t.after(() => removeDir(root));
  const kb = join(root, 'wiki');
  const source = join(kb, 'source');
  const destination = join(kb, 'destination');
  const external = join(root, 'external');
  await mkdir(kb);
  await mkdir(external);
  await writeFile(join(external, 'sentinel.txt'), 'não alterar');
  makeWikiDirectory(kb, join(source, 'nested'), true);
  await writeWikiFile(kb, join(source, 'nested', 'page.md'), 'página');
  assert.deepEqual(listWikiDirectory(kb, source), ['nested']);
  copyWikiPathNative(kb, source, kb, destination);
  assert.equal(readWikiFile(kb, join(destination, 'nested', 'page.md'), 'utf8'), 'página');
  removeWikiPathNative(kb, destination, true);

  if (!tryCreateDirLink(external, join(source, 'linked'))) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }
  assert.throws(() => copyWikiPathNative(kb, source, kb, destination), /link simbólico/i);
  removeWikiPathNative(kb, destination, true);
  assert.equal(await readFile(join(external, 'sentinel.txt'), 'utf8'), 'não alterar');
});

test('native read, write e rename usam handles e recusam hard links', async (t) => {
  const root = await makeTempDir('openllm-native-writers-');
  t.after(() => removeDir(root));
  const kb = join(root, 'wiki');
  const external = join(root, 'external.txt');
  const source = join(kb, 'source.md');
  const moved = join(kb, 'moved.md');
  const linked = join(kb, 'linked.md');
  const renameLinked = join(kb, 'rename-linked.md');
  await mkdir(kb);
  await writeFile(external, 'sentinel externo');
  await writeWikiFile(kb, source, 'conteúdo gerenciado');
  assert.equal(readWikiFile(kb, source, 'utf8'), 'conteúdo gerenciado');
  renameWikiPathNative(kb, source, moved);
  assert.equal(readWikiFile(kb, moved, 'utf8'), 'conteúdo gerenciado');

  try {
    await link(external, linked);
  } catch {
    t.skip('hard links não estão disponíveis');
    return;
  }
  await writeWikiFile(kb, linked, 'conteúdo substituto');
  assert.equal(readWikiFile(kb, linked, 'utf8'), 'conteúdo substituto');
  await link(external, renameLinked);
  assert.throws(() => readWikiFile(kb, renameLinked));
  assert.throws(() => renameWikiPathNative(kb, renameLinked, join(kb, 'renamed.md')));
  assert.equal(await readFile(external, 'utf8'), 'sentinel externo');
});

test('troca concorrente do destino por link não grava no arquivo externo', async (t) => {
  const root = await makeTempDir('openllm-native-race-');
  t.after(() => removeDir(root));
  const kb = join(root, 'wiki');
  const external = join(root, 'external.txt');
  const target = join(kb, 'page.md');
  const backup = join(kb, 'page.old');
  const absentTarget = join(kb, 'new.md');
  await mkdir(kb);
  await writeFile(external, 'sentinel externo');
  await writeFile(target, 'conteúdo anterior');
  let linkError: unknown;
  writeWikiFileNativeWithHook(kb, target, 'conteúdo novo', false, () => {
    renameSync(target, backup);
    try {
      symlinkSync(external, target, 'file');
    } catch (error) {
      linkError = error;
      renameSync(backup, target);
    }
  });
  if (linkError) {
    t.skip('criação de link de arquivo não está disponível');
    return;
  }
  assert.equal(readWikiFile(kb, target, 'utf8'), 'conteúdo novo');
  assert.equal(await readFile(backup, 'utf8'), 'conteúdo anterior');
  assert.equal(await readFile(external, 'utf8'), 'sentinel externo');

  assert.throws(() => writeWikiFileNativeWithHook(kb, absentTarget, 'não instalar', true, () => {
    symlinkSync(external, absentTarget, 'file');
  }));
  assert.equal(lstatSync(absentTarget).isSymbolicLink(), true);
  assert.equal(await readFile(external, 'utf8'), 'sentinel externo');
});

test('writers e leitores recusam caminhos gerenciados ligados para fora da wiki', async (t) => {
  const root = await makeTempDir('openllm-safe-writers-');
  t.after(() => removeDir(root));
  const kb = join(root, 'wiki');
  const external = join(root, 'external');
  await mkdir(kb, { recursive: true });
  await mkdir(external);
  const sentinel = join(external, 'sentinel.txt');
  await writeFile(sentinel, 'não alterar');
  if (!tryCreateDirLink(external, join(kb, '.openllm'))) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }

  const state = {
    version: 1 as const,
    sourceRoot: root,
    sourceFolderName: 'source',
    domain: 'general' as const,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    provider: '',
    model: '',
    suggestedQuestions: [],
    contradictions: [],
    themes: [],
  };
  const key = 'a'.repeat(64);
  const provider = new FakeLlmProvider();
  const graph = { nodes: [], edges: [], generatedAt: '2026-12-18T00:00:00.000Z' };

  await assert.rejects(readState(kb), /link simbólico/i);
  await assert.rejects(writeState(kb, state), /link simbólico/i);
  await assert.rejects(readCache(kb, 'batches', key), /link simbólico/i);
  await assert.rejects(writeCache(kb, 'batches', key, { value: true }), /link simbólico/i);
  await assert.rejects(persistGraph(kb, graph), /link simbólico/i);
  await assert.rejects(runLint(kb), /link simbólico/i);
  await assert.rejects(reviewWikiSemantics({ kbPath: kb, provider }), /link simbólico/i);
  await assert.rejects(askWiki({ kbPath: kb, question: 'O que existe?', provider }), /link simbólico/i);
  await assert.rejects(saveQueryAnswer({ kbPath: kb, question: 'Pergunta', answer: 'Resposta', sources: [] }), /link simbólico/i);
  assert.equal(provider.callCount, 0);
  assert.equal(await readFile(sentinel, 'utf8'), 'não alterar');
  assert.deepEqual(await readdir(external), ['sentinel.txt']);
});

test('propostas e recuperação validam a raiz antes de usar caminhos', async (t) => {
  const root = await makeTempDir('openllm-safe-recovery-');
  t.after(() => removeDir(root));
  const kb = join(root, 'wiki');
  const external = join(root, 'external');
  await mkdir(kb);
  await mkdir(external);
  await writeFile(join(external, 'sentinel.txt'), 'não alterar');
  const stage = join(kb, '.openllm-review-link');
  if (!tryCreateDirLink(external, stage)) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }
  const record = {
    version: 1 as const,
    id: '0123456789abcdef',
    queueItemId: 'fedcba9876543210',
    sourceRoot: root,
    changedPaths: ['source.md'],
    beforeSnapshotHash: 'a'.repeat(64),
    reviewedSources: [{ path: 'source.md', sha256: 'b'.repeat(64) }],
  };
  await assert.rejects(saveProposalRecord(kb, stage, record), /link simbólico/i);
  assert.equal(await readFile(join(external, 'sentinel.txt'), 'utf8'), 'não alterar');
  assert.deepEqual(await recoverInterruptedWikiApply(join(root, 'missing')), []);

  const linkedRoot = join(root, 'linked-root');
  if (!tryCreateDirLink(external, linkedRoot)) {
    t.skip('criação de link de diretório não está disponível');
    return;
  }
  await assert.rejects(recoverInterruptedWikiApply(linkedRoot), /raiz da wiki/i);
});
