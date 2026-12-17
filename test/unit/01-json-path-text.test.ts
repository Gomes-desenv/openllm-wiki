import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, tryExtractJson } from '../../src/util/json';
import { globToRegExp, matchesGlob, matchesAnyGlob } from '../../src/util/glob';
import { normalizeForSearch, slugify, uniqueSlug } from '../../src/util/slug';
import { cleanRelPath, isSafeRelPath, toPosix, sanitizeFolderName } from '../../src/util/paths';
import { truncateText, collapseWhitespace, stripMarkdownInline, isoDate, isoDateTime } from '../../src/util/text';
import { sha256Hex, shortHash } from '../../src/util/hash';
import { llmFixture } from '../helpers/paths';

test('UT-JSON-01: cercas, texto ao redor e objeto externo', () => {
  const fenced = extractJson(llmFixture('batch-fenced.json')) as Record<string, unknown>;
  assert.ok(fenced.sources);
  const prose = extractJson(llmFixture('batch-prose.json')) as Record<string, unknown>;
  assert.ok(prose.entities);
  const wrapped = extractJson('prefixo sem JSON\n```json\n{"ok":true}\n```\nsufixo') as Record<string, unknown>;
  assert.equal(wrapped.ok, true);
});

test('UT-JSON-02: JSON inválido e reparo leve', () => {
  assert.equal(tryExtractJson('sem objeto').ok, false);
  assert.equal(tryExtractJson(llmFixture('batch-invalid.json')).ok, false);
  const repaired = extractJson('{"a":1, "b":[2,3,], // ok\n "c":"x"}') as Record<string, unknown>;
  assert.deepEqual(repaired, { a: 1, b: [2, 3], c: 'x' });
});

test('UT-GLOB-01: glob, exclusões e caminhos seguros', () => {
  assert.match(globToRegExp('docs/**/*.md').source, /docs/);
  assert.equal(matchesGlob('docs/guia.md', '**/*.md'), true);
  assert.equal(matchesGlob('docs/guia.md', 'docs/*.txt'), false);
  assert.equal(matchesAnyGlob('src/app.ts', ['dist/**', 'src/*.ts']), true);
  assert.equal(cleanRelPath('a\\\\b'), 'a/b');
  assert.equal(isSafeRelPath('src/app.ts'), true);
  assert.equal(isSafeRelPath('../secreto.txt'), false);
  assert.equal(isSafeRelPath('C:/Windows/x'), false);
  assert.equal(toPosix('docs\\arquivo.md'), 'docs/arquivo.md');
  assert.equal(sanitizeFolderName('  '), 'openllm-wiki');
});

test('UT-SLUG-01: slug, título normalizado e colisões', () => {
  assert.equal(slugify('Cliente & API HTTP'), 'cliente-api-http');
  assert.equal(normalizeForSearch('Ação pública'), 'acao publica');
  const used = new Set<string>();
  assert.equal(uniqueSlug('Cliente', used), 'cliente');
  assert.equal(uniqueSlug('Cliente', used), 'cliente-2');
  assert.equal(uniqueSlug('Cliente', used), 'cliente-3');
});

test('UT-TXT-01: texto, datas e hash determinísticos', () => {
  assert.equal(collapseWhitespace('  a   \n b '), 'a b');
  assert.equal(truncateText('abcdef', 3), 'ab…');
  assert.equal(stripMarkdownInline('**Cliente** [API](url)'), 'Cliente API');
  assert.equal(isoDate('2026-12-17T12:00:00Z'), '2026-12-17');
  assert.match(isoDateTime('2026-12-17T12:00:00Z'), /^2026-12-17T/);
  assert.equal(shortHash(sha256Hex('openllm')).length, 12);
  assert.equal(sha256Hex('openllm'), sha256Hex('openllm'));
});
