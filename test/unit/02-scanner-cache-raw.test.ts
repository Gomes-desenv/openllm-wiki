import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { addEdgeCases, makeSampleWorkspace, makeTempDir, removeDir, tryCreateDirLink, tryCreateFileLink } from '../helpers/fs-cases';
import { classifyFile, detectDomain, isSecretFile, looksBinary, scanFolder } from '../../src/pipeline/scanner';
import { batchCacheKey, synthesisCacheKey, writeCache, readBatchCache, readSynthesisCache, listCacheKeys } from '../../src/pipeline/cache';
import { writeRawSnapshot, readManifest } from '../../src/pipeline/rawStore';

test('UT-SCANNER-01: classificação, domínio, segredo e binário', () => {
  assert.equal(classifyFile('README.md')?.group, 'doc');
  assert.deepEqual(classifyFile('Xxx.py.md'), { language: 'markdown', group: 'doc' }, 'a extensão final .md deve prevalecer sobre .py');
  assert.equal(classifyFile('app.ts')?.group, 'code');
  assert.equal(classifyFile('dados.csv')?.group, 'data');
  assert.equal(detectDomain([{ group: 'code' }, { group: 'code' }, { group: 'doc' }]), 'software');
  assert.equal(detectDomain([{ group: 'doc' }, { group: 'doc' }, { group: 'code' }]), 'software');
  assert.equal(isSecretFile('.env'), true);
  assert.equal(isSecretFile('.env.example'), false);
  assert.equal(isSecretFile('.env.sample'), false);
  assert.equal(isSecretFile('.env.defaults'), true);
  assert.equal(isSecretFile('.env.production.local'), true);
  assert.equal(isSecretFile('config/.npmrc'), true);
  assert.equal(looksBinary(new Uint8Array([0, 1, 2])), true);
  assert.equal(looksBinary(new TextEncoder().encode('texto simples')), false);
});

test('UT-SEC-SSH-01: chaves privadas id_ed25519 e variantes _sk nunca entram em raw', async (t) => {
  const root = await makeSampleWorkspace();
  const privateFiles = ['id_ed25519', 'id_ed25519.old', 'id_ed25519_sk', 'id_ed25519_sk.old'];
  const publicFiles = ['id_ed25519.pub', 'id_ed25519_sk.pub'];
  t.after(async () => await removeDir(root));

  for (const file of [...privateFiles, ...publicFiles]) {
    await writeFile(join(root, file), `fixture ${file}\n`, 'utf8');
  }

  for (const file of privateFiles) {
    assert.equal(isSecretFile(file), true, `${file} deve ser classificado como segredo`);
  }
  for (const file of publicFiles) {
    assert.equal(isSecretFile(file), false, `${file} é uma chave pública`);
  }

  const scan = await scanFolder(root, { wikiFolderName: 'openllm-wiki' });
  assert.ok(privateFiles.every((file) => !scan.files.some((entry) => entry.path === file)));
  assert.ok(privateFiles.every((file) => scan.skipped.some((entry) => entry.path === file && entry.reason === 'secret')));

  const snapshot = await writeRawSnapshot(join(root, 'openllm-wiki'), scan, '2026-12-17T12:00:00Z');
  assert.ok(privateFiles.every((file) => !snapshot.manifest.files.some((entry) => entry.path === file)));
});

test('UT-SCANNER-02: limites, wiki interna, Unicode, symlinks e locks', async (t) => {
  const root = await makeSampleWorkspace();
  const edge = await addEdgeCases(root);
  await mkdir(join(root, 'axon-wiki'), { recursive: true });
  await writeFile(join(root, 'axon-wiki', 'legacy.md'), 'legacy wiki data');
  t.after(async () => { await removeDir(root); await removeDir(edge.externalDir); });

  const scan = await scanFolder(root, { maxFiles: 300, maxFileBytes: 524288, maxTotalChars: 1200000, excludeGlobs: [] });
  assert.ok(scan.files.some((file) => file.path === 'README.md'));
  assert.ok(scan.files.some((file) => file.path.includes('acentuação')));
  assert.ok(!scan.files.some((file) => file.path.startsWith('openllm-wiki/')));
  assert.ok(!scan.files.some((file) => file.path.startsWith('axon-wiki/')));
  assert.ok(!scan.files.some((file) => file.path.startsWith('grande/grande.txt')));
  assert.ok(scan.skipped.some((item) => item.reason === 'binary'));
  assert.ok(scan.skipped.some((item) => item.reason === 'lockfile'));
  if (edge.dirLinks.includes('atalho-externo')) {
    assert.ok(scan.skipped.some((item) => item.reason === 'symlink'));
  }
});

test('UT-RW-01: snapshot raw, reuso, remoção e manifesto', async (t) => {
  const root = await makeSampleWorkspace();
  const kb = join(root, 'openllm-wiki');
  t.after(async () => await removeDir(root));
  const scan = await scanFolder(root, { wikiFolderName: 'openllm-wiki' });
  const first = await writeRawSnapshot(kb, scan, '2026-12-17T12:00:00Z');
  assert.ok(first.written.length > 0);
  assert.equal(first.removed.length, 0);
  const second = await writeRawSnapshot(kb, scan, '2026-12-17T12:01:00Z');
  assert.ok(second.reused.length > 0);
  assert.equal(second.written.length, 0);
  const manifest = await readManifest(kb);
  assert.equal(manifest?.version, 1);
  assert.equal(manifest?.files.some((file) => file.path === 'README.md'), true);

  await rm(join(kb, 'raw', 'sources', 'README.md'), { force: true });
  const again = await writeRawSnapshot(kb, scan, '2026-12-17T12:02:00Z');
  assert.ok(again.written.includes('raw/sources/README.md'));
});

test('snapshot bloqueia links nos componentes de destino e preserva arquivos externos à wiki', async (t) => {
  for (const kind of ['wiki-root', 'raw', 'sources', 'nested', 'file', 'manifest'] as const) {
    await t.test(kind, async (subtest) => {
      const root = await makeTempDir('openllm-raw-links-');
      subtest.after(() => removeDir(root));
      const source = join(root, 'source');
      const kb = join(root, 'wiki');
      const external = join(root, 'external');
      await mkdir(join(source, 'docs'), { recursive: true });
      await mkdir(external, { recursive: true });
      await mkdir(kb, { recursive: true });
      await writeFile(join(source, 'docs', 'item.md'), 'novo conteúdo');
      const sentinel = join(external, 'item.md');
      await writeFile(sentinel, 'não alterar');
      const scan = await scanFolder(source);
      let linked = false;
      if (kind === 'wiki-root') {
        await rm(kb, { recursive: true });
        linked = tryCreateDirLink(external, kb);
      } else if (kind === 'raw') {
        linked = tryCreateDirLink(external, join(kb, 'raw'));
      } else {
        await mkdir(join(kb, 'raw'), { recursive: true });
        if (kind === 'sources') {
          linked = tryCreateDirLink(external, join(kb, 'raw', 'sources'));
        } else if (kind === 'manifest') {
          linked = tryCreateFileLink(sentinel, join(kb, 'raw', 'manifest.json'));
        } else {
          await mkdir(join(kb, 'raw', 'sources'), { recursive: true });
          if (kind === 'nested') {
            linked = tryCreateDirLink(external, join(kb, 'raw', 'sources', 'docs'));
          } else {
            await mkdir(join(kb, 'raw', 'sources', 'docs'));
            linked = tryCreateFileLink(sentinel, join(kb, 'raw', 'sources', 'docs', 'item.md'));
          }
        }
      }
      if (!linked) {
        subtest.skip('criação deste tipo de link não está disponível');
        return;
      }
      await assert.rejects(() => writeRawSnapshot(kb, scan), /link simbólico/i);
      assert.equal(await readFile(sentinel, 'utf8'), 'não alterar');
    });
  }
});

test('UT-CACHE-01: chave determinística, troca de modelo/prompt e validação', async (t) => {
  const kb = await (async () => {
    const dir = await makeSampleWorkspace();
    return join(dir, 'openllm-wiki');
  })();
  t.after(async () => await removeDir(join(kb, '..')));
  await mkdir(kb, { recursive: true });
  const files = [{ path: 'README.md', sha256: 'a'.repeat(64) }];
  const key1 = batchCacheKey({ promptVersion: 'v1', guidanceHash: 'g1', model: 'm1', language: 'pt-BR', files });
  const key2 = batchCacheKey({ promptVersion: 'v2', guidanceHash: 'g1', model: 'm1', language: 'pt-BR', files });
  const key3 = batchCacheKey({ promptVersion: 'v1', guidanceHash: 'g1', model: 'm2', language: 'pt-BR', files });
  const key4 = batchCacheKey({ promptVersion: 'v1', guidanceHash: 'g2', model: 'm1', language: 'pt-BR', files });
  assert.equal(key1, key1);
  assert.notEqual(key1, key2);
  assert.notEqual(key1, key3);
  assert.notEqual(key1, key4);
  const batch = { files: [], sources: [], entities: [], concepts: [], relations: [], contradictions: [], openQuestions: [] };
  await writeCache(kb, 'batches', key1, batch);
  assert.deepEqual(await readBatchCache(kb, key1), batch);
  assert.equal((await listCacheKeys(kb, 'batches')).length, 1);

  const synthesisKey = synthesisCacheKey({
    promptVersion: 'v1',
    guidanceHash: 'g1',
    model: 'm1',
    language: 'pt-BR',
    domain: 'software',
    digest: 'd1',
  });
  const synthesis = { overviewMarkdown: 'Visão', themes: [], keyFindings: [], risks: [], openQuestions: [], suggestedQuestions: [] };
  await writeCache(kb, 'synthesis', synthesisKey, synthesis);
  assert.deepEqual(await readSynthesisCache(kb, synthesisKey), synthesis);
  assert.equal((await listCacheKeys(kb, 'synthesis')).length, 1);
});
