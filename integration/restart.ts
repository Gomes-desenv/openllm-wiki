import * as assert from 'node:assert/strict';
import { promises as fs, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { applyManagedWikiArtifacts, hashManagedWikiArtifacts } from '../src/pipeline/wikiApply';
import { fingerprintSources, saveProposalRecord } from '../src/pipeline/proposalStore';
import { scanFolder } from '../src/pipeline/scanner';

export async function run(): Promise<void> {
  const workspace = process.env.OPENLLM_RESTART_WORKSPACE;
  const phase = process.env.OPENLLM_RESTART_PHASE;
  if (!workspace || !phase) throw new Error('Teste de reinício sem configuração.');
  const kb = path.join(workspace, 'openllm-wiki');
  const stage = path.join(kb, '.openllm-review-restart');
  const extension = vscode.extensions.getExtension('cerebro-studio.openllm-wiki');
  assert.ok(extension);
  await extension.activate();

  if (phase === 'interrupt') {
    await fs.mkdir(stage);
    for (const name of ['wiki', 'raw', '.openllm', 'schema.md', 'purpose.md']) {
      await fs.cp(path.join(kb, name), path.join(stage, name), { recursive: true });
    }
    await fs.writeFile(path.join(stage, 'wiki', 'overview.md'), '# Proposta editada\n');
    const scan = await scanFolder(workspace, { excludeAbsPath: kb });
    await saveProposalRecord(kb, stage, {
      version: 1,
      id: '0123456789abcdef',
      queueItemId: 'fedcba9876543210',
      sourceRoot: workspace,
      changedPaths: ['source.md'],
      beforeSnapshotHash: await hashManagedWikiArtifacts(kb),
      reviewedSources: fingerprintSources(scan.files),
    });
    const rename: typeof fs.rename = async (from, to) => {
      await fs.rename(from, to);
      if (String(to).endsWith(path.join('backups', '.openllm'))) {
        writeFileSync(path.join(workspace, 'interrupt.json'), JSON.stringify({ pid: process.pid }));
        process.exit(73);
      }
    };
    await applyManagedWikiArtifacts(stage, kb, { rename });
    throw new Error('O Extension Host não foi interrompido.');
  }
  if (phase !== 'verify') throw new Error('Fase de reinício inválida.');
  const interrupted = JSON.parse(await fs.readFile(path.join(workspace, 'interrupt.json'), 'utf8')) as { pid: number };
  assert.notEqual(process.pid, interrupted.pid, 'a verificação precisa de outro Extension Host');
  assert.equal(await fs.readFile(path.join(kb, 'wiki', 'overview.md'), 'utf8'), '# Wiki anterior\n');
  assert.equal(await fs.readFile(path.join(kb, 'schema.md'), 'utf8'), 'schema anterior\n');
  assert.equal(await fs.readFile(path.join(stage, 'wiki', 'overview.md'), 'utf8'), '# Proposta editada\n');
  await fs.access(path.join(stage, '.openllm-proposal.json'));
  const entries = await fs.readdir(kb);
  assert.equal(entries.some((name) => name.startsWith('.openllm-apply-')), false);
  assert.ok(entries.some((name) => name.startsWith('.openllm-recovered-')));
  writeFileSync(path.join(workspace, 'verified.json'), JSON.stringify({ pid: process.pid }));
}
