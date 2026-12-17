// Entrada executada pelo Extension Host (--extensionTestsPath). Exporta run(testsRoot, callback), como o VS Code espera.
import * as vscode from 'vscode';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runSuites, type TestResult } from './harness';
import { suites } from './suite';
import { runCleanups } from './shared';

interface IntegrationReport {
  startedAt: string;
  finishedAt: string;
  vscodeVersion: string;
  only: string | null;
  results: TestResult[];
  unhandled: string[];
  counts: { passed: number; failed: number; skipped: number };
}

function count(results: TestResult[]): IntegrationReport['counts'] {
  return {
    passed: results.filter((r) => r.status === 'passed').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: results.filter((r) => r.status === 'skipped').length
  };
}

export async function run(testsRoot: string, callback: (error?: Error | null) => void): Promise<void> {
  const log = (line: string) => console.log(line);
  const startedAt = new Date().toISOString();
  const unhandled: string[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason instanceof Error ? `${reason.message}` : String(reason));
  };
  process.on('unhandledRejection', onUnhandled);

  let results: TestResult[] = [];
  log(`[openllm-qa] VS Code ${vscode.version} | testsRoot=${testsRoot}`);
  try {
    results = await runSuites(
      suites,
      { repoRoot: process.env.OPENLLM_REPO_ROOT ?? join(__dirname, '..', '..') },
      { only: process.env.OPENLLM_TEST_ONLY || undefined, log }
    );
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    log(`[openllm-qa] erro fatal no runner: ${message}`);
    unhandled.push(`fatal: ${message}`);
  }

  await runCleanups(log);
  process.off('unhandledRejection', onUnhandled);

  const counts = count(results);
  const report: IntegrationReport = {
    startedAt,
    finishedAt: new Date().toISOString(),
    vscodeVersion: vscode.version,
    only: process.env.OPENLLM_TEST_ONLY || null,
    results,
    unhandled,
    counts
  };
  const reportPath = process.env.OPENLLM_TEST_REPORT || join(__dirname, '..', 'integration-report.json');
  try {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    log(`[openllm-qa] relatório: ${reportPath}`);
  } catch (error) {
    log(`[openllm-qa] não foi possível gravar o relatório: ${String(error)}`);
  }

  log(`\n[openllm-qa] resumo: ${counts.passed} passou, ${counts.failed} falhou, ${counts.skipped} pulado, ${unhandled.length} rejeição(ões) não tratada(s)`);
  if (unhandled.length > 0) {
    for (const item of unhandled) log(`[openllm-qa] rejeição não tratada: ${item}`);
  }

  const failed = counts.failed > 0 || unhandled.length > 0;
  callback(failed ? new Error(`${counts.failed} teste(s) falharam e ${unhandled.length} rejeição(ões) não tratada(s)`) : null);
}
