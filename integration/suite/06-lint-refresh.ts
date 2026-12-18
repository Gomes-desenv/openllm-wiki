// Suíte 06: lint e atualização (refresh) sobre a wiki gerada na suíte 04, sem chamar IA.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { suite } from '../harness';
import { fake, generated } from '../shared';
import { getOpenLlmExtension, waitFor } from '../context';

function requireKbPath(): string {
  assert.ok(generated.kbPath, 'a wiki da suíte 04 não foi gerada; a suíte de lint depende dela');
  return generated.kbPath;
}

function logBody(content: string): string {
  const frontmatter = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  return (frontmatter ? content.slice(frontmatter[0].length) : content).trim();
}

export const lintRefreshSuite = suite('06 lint e atualização')
  .test('VS-08/LT-09/LT-10: openllm.lint gera relatório e preserva o histórico ao anexar entrada', async () => {
    await getOpenLlmExtension().activate();
    const kbPath = requireKbPath();
    const logPath = join(kbPath, 'wiki', 'log.md');
    const logBefore = logBody(readFileSync(logPath, 'utf8'));
    await vscode.commands.executeCommand('openllm.lint');
    await waitFor('arquivo .openllm/lint.md', () => existsSync(join(kbPath, '.openllm', 'lint.md')), 15_000, 200);
    const report = readFileSync(join(kbPath, '.openllm', 'lint.md'), 'utf8');
    assert.ok(report.trim().length > 20, 'relatório de lint vazio ou curto demais');
    assert.match(report, /\d{4}-\d{2}-\d{2}/, 'relatório deveria conter a data');
    await waitFor('entrada de lint em wiki/log.md', () => {
      if (!existsSync(logPath)) return false;
      return /^## \[\d{4}-\d{2}-\d{2}\] lint \| Verificação de saúde/m.test(readFileSync(logPath, 'utf8'));
    }, 15_000, 100);
    const logAfter = readFileSync(logPath, 'utf8');
    assert.ok(logBody(logAfter).startsWith(logBefore), 'o histórico do log foi alterado; o contrato é append-only');
    assert.match(logAfter, /^## \[\d{4}-\d{2}-\d{2}\] lint \| Verificação de saúde/m, 'entrada de lint ausente no log');
  }, 30_000)
  .test('LT-11: lint não chama o provedor de IA', async () => {
    const kbPath = requireKbPath();
    const callsBefore = fake.server?.chatRequests.length ?? 0;
    rmSync(join(kbPath, '.openllm', 'lint.md'), { force: true });
    await vscode.commands.executeCommand('openllm.lint');
    await waitFor('novo .openllm/lint.md', () => existsSync(join(kbPath, '.openllm', 'lint.md')), 15_000, 200);
    const callsAfter = fake.server?.chatRequests.length ?? 0;
    assert.equal(callsAfter, callsBefore, 'lint não deveria chamar o modelo');
  }, 30_000)
  .test('VS-09: openllm.refresh recalcula graph.json a partir das páginas', async () => {
    await getOpenLlmExtension().activate();
    const kbPath = requireKbPath();
    const graphPath = join(kbPath, '.openllm', 'graph.json');
    rmSync(graphPath, { force: true });
    assert.equal(existsSync(graphPath), false);
    await vscode.commands.executeCommand('openllm.refresh');
    await waitFor('graph.json recalculado pelo refresh', () => existsSync(graphPath), 15_000, 200);
    const graph = JSON.parse(readFileSync(graphPath, 'utf8')) as { nodes: unknown[]; edges: unknown[] };
    assert.ok(Array.isArray(graph.nodes) && graph.nodes.length > 0, 'grafo recalculado sem nós');
    assert.ok(Array.isArray(graph.edges) && graph.edges.length > 0, 'grafo recalculado sem arestas');
  }, 30_000)
  .test('WR-09: schema.md e purpose.md continuam presentes após lint e refresh', () => {
    const kbPath = requireKbPath();
    assert.ok(existsSync(join(kbPath, 'schema.md')));
    assert.ok(existsSync(join(kbPath, 'purpose.md')));
  });
