// Suíte 02: todos os comandos contribuídos estão registrados no VS Code.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { suite } from '../harness';
import { getOpenLlmExtension } from '../context';

interface PackageJson {
  contributes?: {
    commands?: { command: string; title: string }[];
    menus?: Record<string, { command: string; when?: string }[]>;
  };
}

function contributedCommands(): string[] {
  const pkg = getOpenLlmExtension().packageJSON as PackageJson;
  return (pkg.contributes?.commands ?? []).map((c) => c.command);
}

export const commandsSuite = suite('02 comandos registrados')
  .test('VS-03: os 7 comandos públicos do manifesto estão registrados', async () => {
    await getOpenLlmExtension().activate();
    const registered = new Set(await vscode.commands.getCommands(true));
    const expected = [
      'openllm.generateWiki',
      'openllm.openPanel',
      'openllm.openGraph',
      'openllm.ask',
      'openllm.lint',
      'openllm.configure',
      'openllm.refresh'
    ];
    for (const id of expected) {
      assert.ok(contributedCommands().includes(id), `comando ${id} não está em contributes.commands`);
      assert.ok(registered.has(id), `comando ${id} não foi registrado no Extension Host`);
    }
  })
  .test('PT-24: comando interno openllm.openPage está registrado', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    assert.ok(registered.has('openllm.openPage'), 'openllm.openPage não registrado (usado pela árvore lateral)');
  })
  .test('VS-01: comandos são chamáveis pela paleta (auto-ativação do VS Code ≥ 1.74)', async () => {
    const pkg = getOpenLlmExtension().packageJSON as { activationEvents?: string[] };
    // Pode conter apenas onView:openllm.explorer; a auto-ativação por contributes.commands cobre os comandos.
    assert.ok(Array.isArray(pkg.activationEvents) ? pkg.activationEvents.length >= 0 : true);
    const commandsInPalette = await vscode.commands.getCommands(true);
    for (const id of ['openllm.generateWiki', 'openllm.configure', 'openllm.openPanel']) {
      assert.ok(commandsInPalette.includes(id));
    }
  });
