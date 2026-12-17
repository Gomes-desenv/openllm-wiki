// Suíte 06: lint e atualização (refresh) sobre a wiki gerada na suíte 04, sem chamar IA.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { suite } from '../harness';
import { fake, generated } from '../shared';
import { getAxonExtension, waitFor } from '../context';

function requireKbPath(): string {
  assert.ok(generated.kbPath, 'a wiki da suíte 04 não foi gerada; a suíte de lint depende dela');
  return generated.kbPath;
}

export const lintRefreshSuite = suite('06 lint e atualização')
  .test('VS-08/LT-09/LT-10: axon.lint gera .axon/lint.md e anexa entrada ao log sem reescrevê-lo', async () => {
    await getAxonExtension().activate();
    const kbPath = requireKbPath();
    const logPath = join(kbPath, 'wiki', 'log.md');
    const logBefore = readFileSync(logPath, 'utf8');
    await vscode.commands.executeCommand('axon.lint');
    await waitFor('arquivo .axon/lint.md', () => existsSync(join(kbPath, '.axon', 'lint.md')), 15_000, 200);
    const report = readFileSync(join(kbPath, '.axon', 'lint.md'), 'utf8');
    assert.ok(report.trim().length > 20, 'relatório de lint vazio ou curto demais');
    assert.match(report, /\d{4}-\d{2}-\d{2}/, 'relatório deveria conter a data');
    const logAfter = readFileSync(logPath, 'utf8');
    assert.ok(logAfter.startsWith(logBefore), 'log.md foi reescrito; o contrato é append-only');
    assert.match(logAfter, /^## \[\d{4}-\d{2}-\d{2}\] lint \| Verificação de saúde/m, 'entrada de lint ausente no log');
  }, 30_000)
  .test('LT-11: lint não chama o provedor de IA', async () => {
    const kbPath = requireKbPath();
    const callsBefore = fake.server?.chatRequests.length ?? 0;
    rmSync(join(kbPath, '.axon', 'lint.md'), { force: true });
    await vscode.commands.executeCommand('axon.lint');
    await waitFor('novo .axon/lint.md', () => existsSync(join(kbPath, '.axon', 'lint.md')), 15_000, 200);
    const callsAfter = fake.server?.chatRequests.length ?? 0;
    assert.equal(callsAfter, callsBefore, 'lint não deveria chamar o modelo');
  }, 30_000)
  .test('VS-09: axon.refresh recalcula graph.json a partir das páginas', async () => {
    await getAxonExtension().activate();
    const kbPath = requireKbPath();
    const graphPath = join(kbPath, '.axon', 'graph.json');
    rmSync(graphPath, { force: true });
    assert.equal(existsSync(graphPath), false);
    await vscode.commands.executeCommand('axon.refresh');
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
