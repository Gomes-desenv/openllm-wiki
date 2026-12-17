// Suíte 01: a extensão está presente no Extension Host, ativa e declara as contribuições mínimas.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { suite } from '../harness';
import { EXTENSION_ID, getOpenLlmExtension } from '../context';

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
    const extension = getOpenLlmExtension();
    await extension.activate();
    assert.equal(extension.isActive, true);
    assert.equal(typeof extension.exports === 'object' || extension.exports === undefined || typeof extension.exports === 'function', true);
  })
  .test('VS-04: manifesto aponta para out/extension.js e declara container, view e configurações', () => {
    const p = pkg();
    assert.equal(`${p.publisher}.${p.name}`, EXTENSION_ID);
    assert.equal(p.main, './out/extension.js');
    const container = p.contributes?.viewsContainers?.activitybar?.find((c) => c.id === 'openllm');
    assert.ok(container, 'viewsContainers.activitybar "openllm" ausente');
    const view = p.contributes?.views?.openllm?.find((v) => v.id === 'openllm.explorer');
    assert.ok(view, 'view "openllm.explorer" ausente');
    const props = p.contributes?.configuration?.properties ?? {};
    for (const key of ['openllm.provider', 'openllm.openai.baseUrl', 'openllm.wikiFolderName', 'openllm.maxFiles', 'openllm.excludeGlobs', 'openllm.outputLanguage']) {
      assert.ok(key in props, `configuração ${key} ausente no manifesto`);
    }
    assert.ok((p.contributes?.viewsWelcome ?? []).some((w) => w.view === 'openllm.explorer' && w.contents.includes('openllm.generateWiki')));
  })
  .test('VS-04b: ícone do container existe em media/ (risco L-15)', () => {
    const p = pkg();
    const icon = p.contributes?.viewsContainers?.activitybar?.find((c) => c.id === 'openllm')?.icon ?? '';
    assert.ok(icon, 'ícone não declarado');
    const iconPath = vscode.Uri.joinPath(getOpenLlmExtension().extensionUri, ...icon.split('/')).fsPath;
    assert.ok(existsSync(iconPath), `ícone declarado no manifesto não existe: ${iconPath}`);
  });
