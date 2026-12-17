// Suíte 05: painel webview (abertura, reutilização) e contribuições da árvore lateral no VS Code real.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { suite } from '../harness';
import { closeWebviewPanels, getAxonExtension, sleep, waitFor, webviewTabs } from '../context';

function axonTabs(): { label: string; viewType: string }[] {
  return webviewTabs().filter((t) => t.viewType === 'axon.panel' || t.label === 'Axon Wiki');
}

export const panelTreeSuite = suite('05 painel e árvore lateral')
  .test('PT-22/PT-23: HTML do painel possui CSP de estilos e fallback noscript', async () => {
    const extension = getAxonExtension();
    const panelPath = path.join(extension.extensionPath, 'src', 'panel.ts');
    const source = await readFile(panelPath, 'utf8');
    assert.match(source, /style-src \$\{webview\.cspSource\} 'unsafe-inline'/);
    assert.match(source, /<noscript>/);
  })
  .test('VS-10: axon.openGraph abre (ou reutiliza) um único painel Axon Wiki', async () => {
    await getAxonExtension().activate();
    await vscode.commands.executeCommand('axon.openGraph');
    const found = await waitFor('aba webview do painel Axon Wiki', () => axonTabs()[0], 10_000, 200);
    assert.ok(found, 'painel não apareceu entre as abas de webview');
    assert.equal(axonTabs().length, 1, `esperava 1 painel Axon Wiki; há ${axonTabs().length}`);
  }, 20_000)
  .test('VS-10b: axon.openPanel reutiliza o mesmo painel em vez de duplicar', async () => {
    await vscode.commands.executeCommand('axon.openPanel');
    await sleep(600);
    assert.equal(axonTabs().length, 1, 'openPanel não deveria criar um segundo painel');
  }, 20_000)
  .test('VS-11: comando de foco do container da árvore executa sem erro', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.axon');
    const pkg = getAxonExtension().packageJSON as { contributes?: { views?: Record<string, { id: string; type?: string }[]>; viewsWelcome?: { view: string; contents: string }[] } };
    const views = pkg.contributes?.views?.axon ?? [];
    assert.ok(views.some((v) => v.id === 'axon.explorer' && (v.type ?? 'tree') === 'tree'), 'view axon.explorer do tipo tree ausente');
    assert.ok((pkg.contributes?.viewsWelcome ?? []).some((w) => w.view === 'axon.explorer'));
  }, 20_000)
  .test('VS-14: menus dependentes de axon.hasWiki estão declarados', () => {
    const pkg = getAxonExtension().packageJSON as { contributes?: { menus?: Record<string, { command: string; when?: string }[]> } };
    const menus = pkg.contributes?.menus ?? {};
    const titleMenus = menus['view/title'] ?? [];
    for (const id of ['axon.ask', 'axon.lint']) {
      const item = titleMenus.find((m) => m.command === id);
      assert.ok(item, `${id} deveria estar em view/title`);
      assert.match(item.when ?? '', /axon\.hasWiki/, `${id} deveria depender de axon.hasWiki`);
    }
    const palette = menus.commandPalette ?? [];
    assert.ok(palette.some((m) => m.command === 'axon.refresh' && /axon\.hasWiki/.test(m.when ?? '')), 'axon.refresh deveria ser ocultado na paleta sem wiki');
  })
  .test('fecha painéis de webview abertos pela suíte', async () => {
    await closeWebviewPanels();
    await sleep(300);
  });
