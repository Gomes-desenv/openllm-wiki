// Suíte 05: painel webview (abertura, reutilização) e contribuições da árvore lateral no VS Code real.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { suite } from '../harness';
import { closeWebviewPanels, getOpenLlmExtension, sleep, waitFor, webviewTabs } from '../context';

function openllmTabs(): { label: string; viewType: string }[] {
  return webviewTabs().filter((t) => t.viewType === 'openllm.panel' || t.label === 'OpenLLM Wiki');
}

export const panelTreeSuite = suite('05 painel e árvore lateral')
  .test('PT-22/PT-23: HTML do painel possui CSP de estilos e fallback noscript', async () => {
    const extension = getOpenLlmExtension();
    const panelPath = path.join(extension.extensionPath, 'src', 'panel.ts');
    const source = await readFile(panelPath, 'utf8');
    assert.match(source, /style-src \$\{webview\.cspSource\} 'unsafe-inline'/);
    assert.match(source, /<noscript>/);
  })
  .test('VS-10: openllm.openGraph abre (ou reutiliza) um único painel OpenLLM Wiki', async () => {
    await getOpenLlmExtension().activate();
    await vscode.commands.executeCommand('openllm.openGraph');
    const found = await waitFor('aba webview do painel OpenLLM Wiki', () => openllmTabs()[0], 10_000, 200);
    assert.ok(found, 'painel não apareceu entre as abas de webview');
    assert.equal(openllmTabs().length, 1, `esperava 1 painel OpenLLM Wiki; há ${openllmTabs().length}`);
  }, 20_000)
  .test('VS-10b: openllm.openPanel reutiliza o mesmo painel em vez de duplicar', async () => {
    await vscode.commands.executeCommand('openllm.openPanel');
    await sleep(600);
    assert.equal(openllmTabs().length, 1, 'openPanel não deveria criar um segundo painel');
  }, 20_000)
  .test('VS-11: comando de foco do container da árvore executa sem erro', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.openllm');
    const pkg = getOpenLlmExtension().packageJSON as { contributes?: { views?: Record<string, { id: string; type?: string }[]>; viewsWelcome?: { view: string; contents: string }[] } };
    const views = pkg.contributes?.views?.openllm ?? [];
    assert.ok(views.some((v) => v.id === 'openllm.explorer' && (v.type ?? 'tree') === 'tree'), 'view openllm.explorer do tipo tree ausente');
    assert.ok((pkg.contributes?.viewsWelcome ?? []).some((w) => w.view === 'openllm.explorer'));
  }, 20_000)
  .test('VS-14: menus dependentes de openllm.hasWiki estão declarados', () => {
    const pkg = getOpenLlmExtension().packageJSON as { contributes?: { menus?: Record<string, { command: string; when?: string }[]> } };
    const menus = pkg.contributes?.menus ?? {};
    const titleMenus = menus['view/title'] ?? [];
    for (const id of ['openllm.ask', 'openllm.lint']) {
      const item = titleMenus.find((m) => m.command === id);
      assert.ok(item, `${id} deveria estar em view/title`);
      assert.match(item.when ?? '', /openllm\.hasWiki/, `${id} deveria depender de openllm.hasWiki`);
    }
    const palette = menus.commandPalette ?? [];
    assert.ok(palette.some((m) => m.command === 'openllm.refresh' && /openllm\.hasWiki/.test(m.when ?? '')), 'openllm.refresh deveria ser ocultado na paleta sem wiki');
  })
  .test('fecha painéis de webview abertos pela suíte', async () => {
    await closeWebviewPanels();
    await sleep(300);
  });
