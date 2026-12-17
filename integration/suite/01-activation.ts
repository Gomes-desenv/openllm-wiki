// Suíte 01: a extensão está presente no Extension Host, ativa e declara as contribuições mínimas.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { suite } from '../harness';
import { EXTENSION_ID, getAxonExtension } from '../context';

interface PackageJson {
  name: string;
  publisher: string;
  version: string;
  main: string;
  engines?: { vscode?: string };
  activationEvents?: string[];
  contributes?: {
    commands?: { command: string; title: string }[];
    viewsContainers?: { activitybar?: { id: string; icon: string }[] };
    views?: Record<string, { id: string; name: string; type?: string }[]>;
    viewsWelcome?: { view: string; contents: string }[];
    configuration?: { properties: Record<string, unknown> };
    menus?: Record<string, { command: string; when?: string }[]>;
  };
}

function pkg(): PackageJson {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `Extensão ${EXTENSION_ID} não encontrada`);
  return extension.packageJSON as PackageJson;
}

export const activationSuite = suite('01 ativação e manifesto')
  .test('VS-02: extensão presente, ativa e com activate()', async () => {
    const extension = getAxonExtension();
    await extension.activate();
    assert.equal(extension.isActive, true);
    assert.equal(typeof extension.exports === 'object' || extension.exports === undefined || typeof extension.exports === 'function', true);
  })
  .test('VS-04: manifesto aponta para out/extension.js e declara container, view e configurações', () => {
    const p = pkg();
    assert.equal(`${p.publisher}.${p.name}`, EXTENSION_ID);
    assert.equal(p.main, './out/extension.js');
    const container = p.contributes?.viewsContainers?.activitybar?.find((c) => c.id === 'axon');
    assert.ok(container, 'viewsContainers.activitybar "axon" ausente');
    const view = p.contributes?.views?.axon?.find((v) => v.id === 'axon.explorer');
    assert.ok(view, 'view "axon.explorer" ausente');
    const props = p.contributes?.configuration?.properties ?? {};
    for (const key of ['axon.provider', 'axon.openai.baseUrl', 'axon.wikiFolderName', 'axon.maxFiles', 'axon.excludeGlobs', 'axon.outputLanguage']) {
      assert.ok(key in props, `configuração ${key} ausente no manifesto`);
    }
    assert.ok((p.contributes?.viewsWelcome ?? []).some((w) => w.view === 'axon.explorer' && w.contents.includes('axon.generateWiki')));
  })
  .test('VS-04b: ícone do container existe em media/ (risco L-15)', () => {
    const p = pkg();
    const icon = p.contributes?.viewsContainers?.activitybar?.find((c) => c.id === 'axon')?.icon ?? '';
    assert.ok(icon, 'ícone não declarado');
    const iconPath = vscode.Uri.joinPath(getAxonExtension().extensionUri, ...icon.split('/')).fsPath;
    assert.ok(existsSync(iconPath), `ícone declarado no manifesto não existe: ${iconPath}`);
  });
