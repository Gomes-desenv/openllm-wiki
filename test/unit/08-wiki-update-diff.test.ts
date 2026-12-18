import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build as buildWithEsbuild } from 'esbuild';
import { applyManagedWikiArtifacts, hashManagedWikiArtifacts, prepareReviewWorkspace, recoverInterruptedWikiApply } from '../../src/pipeline/wikiApply';
import { createWikiUpdateDiff, sourcesWithinTwoConnections } from '../../src/pipeline/wikiDiff';
import {
  changedManifestSources, fingerprintSources, fingerprintsUnchanged, loadProposalRecords,
  matchesReviewedInventory, saveProposalRecord,
} from '../../src/pipeline/proposalStore';
import { scanFolder } from '../../src/pipeline/scanner';
import { restrictScanToScope, selectReviewedSources } from '../../src/pipeline/sourceReview';
import { readManifest, writeRawSnapshot } from '../../src/pipeline/rawStore';
import type { GraphData, WikiPageMeta } from '../../src/types';

test('proposta e aplicação recusam links nos artefatos gerenciados', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-review-links-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  const external = join(root, 'external');
  await fs.mkdir(join(live, 'raw'), { recursive: true });
  await fs.mkdir(external);
  const sentinel = join(external, 'item.md');
  await fs.writeFile(sentinel, 'não alterar');
  const link = join(live, 'raw', 'sources');
  try {
    await fs.symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('criação de link de diretório não está disponível');
      return;
    }
    throw error;
  }
  await assert.rejects(() => prepareReviewWorkspace(live), /link simbólico/i);
  assert.equal((await fs.readdir(live)).some((name) => name.startsWith('.openllm-review-')), false);
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'não alterar');
  await fs.rm(link, { recursive: true, force: true });
  const unrelated = join(live, 'external-shortcut');
  await fs.symlink(external, unrelated, process.platform === 'win32' ? 'junction' : 'dir');
  let canCopyLink = true;
  try {
    await fs.cp(unrelated, join(root, 'reference-link'), { recursive: true });
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    canCopyLink = false;
  }
  if (canCopyLink) {
    const copied = await prepareReviewWorkspace(live);
    assert.equal((await fs.lstat(join(copied, 'external-shortcut'))).isSymbolicLink(), true);
    assert.equal(await fs.readFile(join(copied, 'external-shortcut', 'item.md'), 'utf8'), 'não alterar');
    await fs.rm(copied, { recursive: true, force: true });
  } else {
    await assert.rejects(() => prepareReviewWorkspace(live), (error: NodeJS.ErrnoException) =>
      ['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code ?? ''));
  }

  const stage = join(root, 'stage');
  for (const directory of ['wiki', 'raw', '.openllm']) await fs.mkdir(join(stage, directory), { recursive: true });
  for (const file of ['schema.md', 'purpose.md']) await fs.writeFile(join(stage, file), 'orientação');
  await fs.symlink(external, join(stage, 'wiki', 'sources'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => applyManagedWikiArtifacts(stage, live), /link simbólico/i);
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'não alterar');
});

test('proposal recovery keeps manual edits and rejects changed or added sources', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const kb = join(source, 'openllm-wiki');
  const stage = join(kb, '.openllm-review-test');
  await fs.mkdir(join(stage, 'wiki'), { recursive: true });
  await fs.writeFile(join(source, 'original.md'), 'approved\n');
  await fs.writeFile(join(stage, 'wiki', 'page.md'), 'manual edit\n');
  const scan = await scanFolder(source, { excludeAbsPath: kb });
  const fingerprints = fingerprintSources(scan.files);
  const record = {
    version: 1 as const,
    id: '0123456789abcdef',
    queueItemId: 'fedcba9876543210',
    sourceRoot: source,
    changedPaths: ['original.md'],
    beforeSnapshotHash: await hashManagedWikiArtifacts(kb),
    reviewedSources: fingerprints,
  };
  await saveProposalRecord(kb, stage, record);
  const loaded = await loadProposalRecords(kb, source);
  assert.deepEqual(loaded.proposals, [{ stage, record }]);
  assert.equal(await fs.readFile(join(stage, 'wiki', 'page.md'), 'utf8'), 'manual edit\n');
  assert.equal(await fingerprintsUnchanged(source, loaded.proposals[0]!.record.reviewedSources), true);
  assert.equal(matchesReviewedInventory(scan, fingerprints), true);
  await fs.writeFile(join(source, 'new.md'), 'new source\n');
  assert.equal(matchesReviewedInventory(await scanFolder(source, { excludeAbsPath: kb }), fingerprints), false);
  await fs.writeFile(join(source, 'original.md'), 'changed again\n');
  assert.equal(await fingerprintsUnchanged(source, fingerprints), false);
  assert.equal(await fs.readFile(join(stage, 'wiki', 'page.md'), 'utf8'), 'manual edit\n');
});

test('reconciliation detects offline additions, edits and removals without reintroducing excluded sources', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-reconcile-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const kb = join(root, 'openllm-wiki');
  for (const name of ['changed.md', 'removed.md', 'excluded.md']) await fs.writeFile(join(root, name), name);
  const before = await scanFolder(root, { excludeAbsPath: kb });
  const reviewed = {
    ...before,
    files: before.files.filter((file) => file.path !== 'excluded.md'),
    skipped: [...before.skipped, { path: 'excluded.md', reason: 'user-excluded' }],
  };
  await writeRawSnapshot(kb, reviewed);
  const manifest = await readManifest(kb);
  assert.ok(manifest);
  assert.deepEqual(changedManifestSources(before, manifest.files, manifest.skipped), []);
  await fs.writeFile(join(root, 'changed.md'), 'edited while closed');
  await fs.rm(join(root, 'removed.md'));
  await fs.writeFile(join(root, 'added.md'), 'new');
  const after = await scanFolder(root, { excludeAbsPath: kb });
  assert.deepEqual(changedManifestSources(after, manifest.files, manifest.skipped), ['added.md', 'changed.md', 'removed.md']);
});

test('invalid saved proposals are reported without deleting user edits', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-invalid-review-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stage = join(root, '.openllm-review-damaged');
  await fs.mkdir(stage);
  await fs.writeFile(join(stage, '.openllm-proposal.json'), JSON.stringify({
    version: 1,
    id: '0123456789abcdef',
    queueItemId: 'fedcba9876543210',
    sourceRoot: root,
    changedPaths: ['source.md'],
    beforeSnapshotHash: 'a'.repeat(64),
    reviewedSources: [{ path: '../outside.md', sha256: 'b'.repeat(64) }],
  }));
  await fs.writeFile(join(stage, 'manual.md'), 'keep this');
  const result = await loadProposalRecords(root, root);
  assert.deepEqual(result.proposals, []);
  assert.deepEqual(result.invalidStages, [stage]);
  assert.equal(await fs.readFile(join(stage, 'manual.md'), 'utf8'), 'keep this');
});

test('wiki update diff reports added, changed, and removed pages with duplicate lines intact', () => {
  const diff = createWikiUpdateDiff(
    new Map([
      ['wiki/changed.md', 'intro\nrepeated\nrepeated\nold'],
      ['wiki/removed.md', 'gone'],
    ]),
    new Map([
      ['wiki/changed.md', 'intro\nrepeated\nnew\nnew'],
      ['wiki/added.md', 'fresh'],
    ]),
    ['src/app.ts', 'src/app.ts']
  );

  assert.deepEqual(diff.files.map((file) => [file.path, file.status]), [
    ['wiki/added.md', 'added'],
    ['wiki/changed.md', 'updated'],
    ['wiki/removed.md', 'removed'],
  ]);
  assert.deepEqual(diff.files[1]?.removals, ['repeated', 'old']);
  assert.deepEqual(diff.files[1]?.additions, ['new', 'new']);
  assert.deepEqual(diff.changedSources, ['src/app.ts']);
});

test('wiki update diff bounds the review summary and marks truncation', () => {
  const long = Array.from({ length: 60 }, (_, index) => `line-${index}`).join('\n');
  const manyPages = new Map(Array.from({ length: 14 }, (_, index) => [`wiki/page-${index}.md`, `page-${index}`]));
  const diff = createWikiUpdateDiff(new Map([['wiki/long.md', '']]), new Map([['wiki/long.md', long], ...manyPages]), []);

  assert.equal(diff.files.length, 12);
  assert.equal(diff.files[0]?.additions.length, 48);
  assert.equal(diff.truncated, true);
});

test('wiki update diff marks pure line reorder as a meaningful change', () => {
  const diff = createWikiUpdateDiff(
    new Map([['wiki/reordered.md', 'a\nb\nc']]),
    new Map([['wiki/reordered.md', 'c\na\nb']]),
    ['docs/guide.md']
  );
  assert.equal(diff.files.length, 1);
  assert.equal(diff.files[0]?.status, 'updated');
  assert.equal(diff.files[0]?.reordered, true);
  assert.deepEqual(diff.files[0]?.removals, ['[linhas reordenadas]']);
  assert.deepEqual(diff.files[0]?.additions, ['[linhas reordenadas]']);
});

test('incremental scope includes changed sources and graph sources up to two connections', () => {
  const page = (path: string, sources: string[]): WikiPageMeta => ({
    path, sources, title: path, slug: path, type: 'source', summary: '', tags: [], updated: '', wordCount: 0, degree: 0,
  });

  const pages = [
    page('wiki/a.md', ['src/changed.ts', 'docs/a.md']),
    page('wiki/b.md', ['docs/b.md']),
    page('wiki/c.md', ['docs/c.md']),
    page('wiki/d.md', ['docs/d.md']),
  ];
  const graph: GraphData = {
    generatedAt: '',
    nodes: [],
    edges: [
      { id: 'a-b', source: 'wiki/a.md', target: 'wiki/b.md', weight: 1, mutual: false },
      { id: 'b-c', source: 'wiki/b.md', target: 'wiki/c.md', weight: 1, mutual: false },
      { id: 'c-d', source: 'wiki/c.md', target: 'wiki/d.md', weight: 1, mutual: false },
    ],
  };

  const scope = sourcesWithinTwoConnections(['src/changed.ts'], pages, graph);
  assert.deepEqual([...scope].sort(), [
    'docs/a.md', 'docs/b.md', 'docs/c.md', 'src/changed.ts',
  ]);
  const root = join(tmpdir(), 'scope');
  const files = ['src/changed.ts', 'docs/a.md', 'docs/b.md', 'docs/c.md', 'docs/d.md'].map((filePath) => ({
    path: filePath, absPath: join(root, filePath), bytes: 1, chars: 1,
    language: 'markdown', group: 'doc' as const, content: 'x',
  }));
  const scan = restrictScanToScope({
    root, folderName: 'scope', domain: 'general', files, skipped: [], filesSeen: files.length,
    totalChars: files.length, truncated: false, warnings: [],
  }, scope);
  assert.deepEqual(scan.files.map((file) => file.path), ['src/changed.ts', 'docs/a.md', 'docs/b.md', 'docs/c.md']);
  assert.throws(() => selectReviewedSources(scan, ['docs/d.md']), /não pertence/);
  assert.deepEqual(selectReviewedSources(scan, ['src/changed.ts']).files.map((file) => file.path), ['src/changed.ts']);
});

test('wiki application restores artifacts on swap failure and blocks a late conflict', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-apply-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  const staged = join(root, 'staged');
  for (const [dir, content] of [[live, 'old'], [staged, 'new']]) {
    for (const folder of ['wiki', 'raw', '.openllm']) {
      await fs.mkdir(join(dir, folder), { recursive: true });
      await fs.writeFile(join(dir, folder, 'file.txt'), `${content}-${folder}`);
    }
    for (const file of ['schema.md', 'purpose.md']) {
      await fs.writeFile(join(dir, file), `${content}-${file}`);
    }
  }
  let failed = false;
  const rename: typeof fs.rename = async (from, to) => {
    if (!failed && String(from).endsWith(join('prepared', 'raw'))) {
      failed = true;
      throw new Error('injected rename failure');
    }
    await fs.rename(from, to);
  };
  await assert.rejects(applyManagedWikiArtifacts(staged, live, { rename }), /injected rename failure/);
  for (const folder of ['wiki', 'raw', '.openllm']) {
    assert.equal(await fs.readFile(join(live, folder, 'file.txt'), 'utf8'), `old-${folder}`);
  }
  for (const file of ['schema.md', 'purpose.md']) {
    assert.equal(await fs.readFile(join(live, file), 'utf8'), `old-${file}`);
  }
  assert.ok(!(await fs.readdir(live)).some((entry) => entry.startsWith('.openllm-apply-')));
  await assert.rejects(applyManagedWikiArtifacts(staged, live, {
    beforeSwap: async () => {
      await fs.writeFile(join(live, 'schema.md'), 'manual-edit');
      throw new Error('conflict detected');
    },
  }), /conflict detected/);
  assert.equal(await fs.readFile(join(live, 'schema.md'), 'utf8'), 'manual-edit');
  assert.equal(await fs.readFile(join(live, 'wiki', 'file.txt'), 'utf8'), 'old-wiki');
  assert.ok(!(await fs.readdir(live)).some((entry) => entry.startsWith('.openllm-apply-')));
});

test('wiki application leaves live artifacts intact when preparation fails', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-prepare-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  const staged = join(root, 'staged');
  await fs.mkdir(join(live, 'wiki'), { recursive: true });
  await fs.mkdir(join(staged, 'wiki'), { recursive: true });
  await fs.writeFile(join(live, 'wiki', 'old.md'), 'preserved');
  await fs.writeFile(join(staged, 'wiki', 'new.md'), 'proposed');
  await assert.rejects(applyManagedWikiArtifacts(staged, live));
  assert.equal(await fs.readFile(join(live, 'wiki', 'old.md'), 'utf8'), 'preserved');
  assert.ok(!(await fs.readdir(live)).some((entry) => entry.startsWith('.openllm-apply-')));
});

test('wiki application retains backups and reports their location if rollback fails', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-rollback-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  const staged = join(root, 'staged');
  for (const [dir, content] of [[live, 'old'], [staged, 'new']]) {
    for (const folder of ['wiki', 'raw', '.openllm']) {
      await fs.mkdir(join(dir, folder), { recursive: true });
      await fs.writeFile(join(dir, folder, 'file.txt'), content);
    }
    for (const file of ['schema.md', 'purpose.md']) await fs.writeFile(join(dir, file), content);
  }
  const rename: typeof fs.rename = async (from, to) => {
    if (String(from).endsWith(join('prepared', 'raw')) || String(from).endsWith(join('backups', 'wiki'))) {
      throw new Error('injected failure');
    }
    await fs.rename(from, to);
  };
  await assert.rejects(applyManagedWikiArtifacts(staged, live, { rename }), /Cópias de segurança em/);
  const transaction = (await fs.readdir(live)).find((entry) => entry.startsWith('.openllm-apply-'));
  assert.ok(transaction);
  assert.equal(await fs.readFile(join(live, transaction, 'backups', 'wiki', 'file.txt'), 'utf8'), 'old');
});

test('interrupted application recovers across processes without overwriting later edits', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-crash-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = process.env.OPENLLM_REPO_ROOT;
  assert.ok(repo);
  const worker = join(root, 'crash-worker.cjs');
  await buildWithEsbuild({
    entryPoints: [join(repo, 'test', 'fixtures', 'wiki-apply-crash-worker.ts')],
    outfile: worker,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
  });

  for (const mode of ['backup', 'install', 'conflict', 'recovery-lock', 'committed']) {
    const live = join(root, mode);
    const stage = join(live, '.openllm-review-test');
    for (const [dir, content] of [[live, 'old'], [stage, 'new']]) {
      for (const folder of ['wiki', 'raw', '.openllm']) {
        await fs.mkdir(join(dir, folder), { recursive: true });
        await fs.writeFile(join(dir, folder, 'file.txt'), `${content}-${folder}`);
      }
      for (const file of ['schema.md', 'purpose.md']) await fs.writeFile(join(dir, file), `${content}-${file}`);
    }
    await fs.writeFile(join(stage, '.openllm-proposal.json'), '{"manual":"record"}');
    const before = await hashManagedWikiArtifacts(live);
    const crashMode = mode === 'conflict' ? 'install' : mode === 'recovery-lock' ? 'backup' : mode;
    const child = spawnSync(process.execPath, [worker, crashMode, live, stage], { encoding: 'utf8' });
    assert.equal(child.status, 73, `${mode}: ${child.stderr}`);
    const transaction = (await fs.readdir(live)).find((name) => name.startsWith('.openllm-apply-'));
    assert.ok(transaction);
    await fs.writeFile(join(live, transaction, 'manual-note.txt'), 'preserve');
    if (mode === 'conflict') {
      const target = join(live, 'wiki', 'file.txt');
      await fs.writeFile(target, 'edited after interruption');
      await assert.rejects(recoverInterruptedWikiApply(live), /alterado/);
      assert.equal(await fs.readFile(target, 'utf8'), 'edited after interruption');
      assert.equal(await fs.readFile(join(live, transaction, 'backups', 'wiki', 'file.txt'), 'utf8'), 'old-wiki');
      await fs.writeFile(target, 'new-wiki');
    }
    if (mode === 'recovery-lock') {
      const lock = join(live, transaction, '.recovery-in-progress');
      await fs.mkdir(lock);
      await assert.rejects(recoverInterruptedWikiApply(live), /Outra recuperação/);
      await fs.rmdir(lock);
    }
    const notices = await recoverInterruptedWikiApply(live);
    assert.ok(notices.length);
    const archived = (await fs.readdir(live)).find((name) => name.startsWith('.openllm-recovered-'));
    assert.ok(archived);
    assert.equal(await fs.readFile(join(live, archived, 'manual-note.txt'), 'utf8'), 'preserve');
    assert.equal((await fs.readdir(live)).some((name) => name.startsWith('.openllm-apply-')), false);
    if (mode === 'committed') {
      assert.equal(await fs.readFile(join(live, 'wiki', 'file.txt'), 'utf8'), 'new-wiki');
      assert.equal(await fs.readFile(join(stage, '.openllm-proposal.json.finished'), 'utf8'), '{"manual":"record"}');
    } else {
      assert.equal(await hashManagedWikiArtifacts(live), before);
      assert.equal(await fs.readFile(join(stage, '.openllm-proposal.json'), 'utf8'), '{"manual":"record"}');
    }
  }
});

test('only one application can run for the same wiki', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-apply-lock-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  const staged = join(root, 'staged');
  for (const dir of [live, staged]) {
    for (const folder of ['wiki', 'raw', '.openllm']) {
      await fs.mkdir(join(dir, folder), { recursive: true });
    }
    for (const file of ['schema.md', 'purpose.md']) await fs.writeFile(join(dir, file), 'content');
  }
  let release!: () => void;
  let signalStarted!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });
  const first = applyManagedWikiArtifacts(staged, live, {
    beforeSwap: async () => { signalStarted(); await wait; },
  });
  await started;
  try {
    await assert.rejects(applyManagedWikiArtifacts(staged, live), /aplicação anterior/);
  } finally {
    release();
    await first;
  }
});

test('an unrecognized transaction is preserved and blocks automatic recovery', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-unknown-transaction-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const transaction = join(root, '.openllm-apply-legacy');
  await fs.mkdir(transaction);
  await fs.writeFile(join(transaction, 'manual.txt'), 'keep');
  await assert.rejects(recoverInterruptedWikiApply(root), /revisão manual/);
  assert.equal(await fs.readFile(join(transaction, 'manual.txt'), 'utf8'), 'keep');
});

test('conflict fingerprint detects changes outside wiki pages', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiki-fingerprint-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(join(root, 'schema.md'), 'before');
  const before = await hashManagedWikiArtifacts(root);
  await fs.writeFile(join(root, 'schema.md'), 'after');
  assert.notEqual(await hashManagedWikiArtifacts(root), before);
});
