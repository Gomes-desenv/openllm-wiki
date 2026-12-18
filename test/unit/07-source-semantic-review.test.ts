import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasScannableSourcesInScope, preservesIncrementalInventory, reviewedSourcesUnchanged, selectReviewedSources, validateReviewedSources } from '../../src/pipeline/sourceReview';
import { reviewWikiSemantics } from '../../src/pipeline/semanticReview';
import { FakeLlmProvider } from '../helpers/fake-provider';
import type { ScanResult } from '../../src/types';

test('source review filters selections and rejects empty, unknown, or mismatched roots', () => {
  const root = join(tmpdir(), 'source-review');
  const scan: ScanResult = { root, folderName: 'source-review', domain: 'general', files: [
    { path: 'a.md', absPath: join(root, 'a.md'), bytes: 3, chars: 3, language: 'markdown', group: 'doc', content: 'one' },
    { path: 'b.md', absPath: join(root, 'b.md'), bytes: 3, chars: 3, language: 'markdown', group: 'doc', content: 'two' },
  ], skipped: [], filesSeen: 2, totalChars: 6, truncated: false, warnings: [] };
  const reviewed = selectReviewedSources(scan, ['a.md']);
  assert.deepEqual(reviewed.files.map((file) => file.path), ['a.md']);
  assert.equal(reviewed.totalChars, 3);
  assert.ok(reviewed.skipped.some((item) => item.path === 'b.md' && item.reason === 'user-excluded'));
  validateReviewedSources(reviewed, root);
  assert.throws(() => selectReviewedSources(scan, []), /pelo menos uma fonte/);
  assert.throws(() => selectReviewedSources(scan, ['missing.md']), /não pertence/);
  assert.throws(() => validateReviewedSources(reviewed, join(root, 'other')), /outra pasta/);
  assert.equal(preservesIncrementalInventory(scan, reviewed, ['a.md', 'b.md']), false);
  const all = selectReviewedSources(scan, ['a.md', 'b.md']);
  assert.equal(preservesIncrementalInventory(scan, all, ['a.md', 'b.md']), true);
  assert.equal(preservesIncrementalInventory(scan, all, ['a.md', 'missing.md']), false);
  assert.equal(hasScannableSourcesInScope(scan, new Set(['./A.MD'])), true);
  assert.equal(hasScannableSourcesInScope(scan, new Set(['deleted.md'])), false);
});

test('reviewed sources detect a second edit or deletion before application', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'reviewed-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'a.md');
  await writeFile(file, 'one\r\ntwo');
  const scanFile = { path: 'a.md', absPath: file, bytes: 8, chars: 7, language: 'markdown', group: 'doc' as const, content: 'one\ntwo' };
  assert.equal(await reviewedSourcesUnchanged([scanFile]), true);
  await writeFile(file, 'one\nchanged');
  assert.equal(await reviewedSourcesUnchanged([scanFile]), false);
  await rm(file);
  assert.equal(await reviewedSourcesUnchanged([scanFile]), false);
});

test('semantic review bounds citations, saves a traceable report, and logs the run', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'semantic-review-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'wiki'), { recursive: true });
  await mkdir(join(root, 'raw'), { recursive: true });
  await writeFile(join(root, 'wiki', 'overview.md'), '---\ntype: overview\ntitle: Overview\nsummary: Product overview\nsources: [docs/api.md]\n---\n\nAPI v1 is used by the client.');
  await writeFile(join(root, 'raw', 'manifest.json'), JSON.stringify({ version: 1, generatedAt: '2026-01-01', sourceRoot: root, folderName: 'source', domain: 'general', files: [{ path: 'docs/api.md', rawPath: 'raw/sources/docs/api.md', sha256: 'a'.repeat(64), bytes: 2, chars: 2, language: 'markdown', group: 'doc' }], skipped: [] }));
  const provider = new FakeLlmProvider({ script: [JSON.stringify({ findings: [
    { kind: 'possible-staleness', severity: 'medium', title: 'Version claim', rationale: 'The page states API v1.', suggestedCheck: 'Check the current API version.', pagePaths: ['wiki/overview.md', 'wiki/../../secret.md'], sourcePaths: ['docs/api.md', '../outside'] },
    { kind: 'possible-contradiction', severity: 'medium', title: 'Conflicting API versions', rationale: 'The overview says v1 while a source page cites v2.', suggestedCheck: 'Compare the cited source passages.', pagePaths: ['wiki/overview.md'], sourcePaths: ['docs/api.md'] },
  ] })] });
  const report = await reviewWikiSemantics({ kbPath: root, provider, now: new Date('2026-12-17T00:00:00Z') });
  assert.equal(provider.callCount, 1);
  assert.equal(report.findings.length, 2);
  assert.deepEqual(report.findings[0]?.pagePaths, ['wiki/overview.md']);
  assert.deepEqual(report.findings[0]?.sourcePaths, ['docs/api.md']);
  assert.match(provider.calls[0]?.system ?? '', /not factual|factual validation/);
  const output = await readFile(join(root, '.openllm', 'semantic-review.md'), 'utf8');
  assert.match(output, /not factual validation|não valida fatos|no valida hechos/i);
  assert.match(await readFile(join(root, 'wiki', 'log.md'), 'utf8'), /semantic-review/);
});
