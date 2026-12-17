// Smoke test do harness: prova que fixtures, provedor falso, fetch falso, casos de borda e stub do vscode funcionam
// sem depender de src/ (os testes dos módulos reais entram na Fase 2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FakeLlmError, FakeLlmProvider, isFakeCancellation } from '../helpers/fake-provider';
import { createFakeFetch, delayed, hang, httpErrorResponse, jsonResponse, networkFailure, openAiCompletion, textResponse } from '../helpers/fake-fetch';
import { addEdgeCases, listTree, makeSampleWorkspace, makeTempDir, removeDir, treeHashes } from '../helpers/fs-cases';
import { llmFixture, llmJsonFixture, repoRoot } from '../helpers/paths';
import { assertUtf8NoBomNoCrlf, extractWikilinks, listFiles, parseFrontmatter } from '../helpers/assertions';
import * as vscode from '../helpers/vscode-stub';

test('fixtures: sample-folder é um projeto realista e estável', () => {
  assert.ok(existsSync(join(repoRoot(), 'package.json')));
  const files = listFiles(join(repoRoot(), 'test', 'fixtures', 'sample-folder'));
  assert.equal(files.length, 11);
  assert.ok(files.includes('README.md'));
  assert.ok(files.includes('Dockerfile'));
  assert.ok(files.includes('src/app.ts'));
  assert.match(readFileSync(join(repoRoot(), 'test', 'fixtures', 'sample-folder', 'README.md'), 'utf8'), /^# Nota Fiscal Fácil/);
});

test('fixtures llm: respostas válidas fazem parse direto e as "sujas" exigem extração', () => {
  for (const name of ['batch-ok.json', 'batch-missing-fields.json', 'batch-bad-relations.json', 'synthesis-ok.json', 'synthesis-6-themes.json', 'synthesis-no-overview.json']) {
    const parsed = llmJsonFixture<Record<string, unknown>>(name);
    assert.equal(typeof parsed, 'object', name);
    assert.ok(parsed && Object.keys(parsed).length > 0, name);
  }
  for (const name of ['batch-fenced.json', 'batch-prose.json', 'batch-trailing-commas.json', 'batch-invalid.json', 'batch-invalid-2.json']) {
    assert.throws(() => JSON.parse(llmFixture(name)), `esperava falha de JSON.parse em ${name}`);
  }
  const ok = llmJsonFixture<{ sources: { id: string }[] }>('batch-ok.json');
  assert.deepEqual(ok.sources.map((s) => s.id), ['[F1]', '[F2]', '[F3]']);
});

test('fixtures llm: modelos e erros HTTP', () => {
  assert.equal(llmJsonFixture<{ models: unknown[] }>('models-gemini.json').models.length, 2);
  assert.equal(llmJsonFixture<{ data: unknown[] }>('models-anthropic.json').data.length, 2);
  assert.equal(llmJsonFixture<{ data: unknown[] }>('models-openai.json').data.length, 2);
  assert.equal(httpErrorResponse(401).status, 401);
  assert.equal(httpErrorResponse(429).status, 429);
  assert.equal(httpErrorResponse(503).status, 503);
});

test('fake provider: roteiro, streaming, erro e cancelamento', async () => {
  const provider = new FakeLlmProvider({
    script: ['primeira resposta', { text: 'segunda resposta', tokens: ['seg', 'unda', ' resposta'] }, { error: 'rate-limit', message: 'limite atingido' }],
    stream: true
  });

  const first = await provider.chat({ system: 's', user: 'u1' });
  assert.equal(first.text, 'primeira resposta');
  assert.equal(first.provider, 'openai');
  assert.equal(first.model, 'openllm-fake-model');

  const chunks: string[] = [];
  const second = await provider.chat({ system: 's2', user: 'u2', onToken: (c) => chunks.push(c) });
  assert.equal(second.text, 'segunda resposta');
  assert.deepEqual(chunks, ['seg', 'unda', ' resposta']);

  await assert.rejects(
    () => provider.chat({ system: 's', user: 'u3' }),
    (error: unknown) => error instanceof FakeLlmError && error.code === 'rate-limit'
  );
  assert.equal(provider.callCount, 3);
  assert.equal(provider.calls[1]?.system, 's2');
  assert.equal(provider.calls[1]?.user, 'u2');

  await assert.rejects(
    () => provider.chat({ system: 's', user: 'u4' }),
    (error: unknown) => error instanceof FakeLlmError && error.code === 'unexpected-call'
  );

  // cancelamento durante a espera
  const slow = new FakeLlmProvider({ script: [{ hang: true }] });
  const controller = new AbortController();
  const pending = slow.chat({ system: 's', user: 'u', signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(pending, (error: unknown) => isFakeCancellation(error));
  assert.equal(slow.calls[0]?.aborted, true);

  // sinal já abortado não consome o roteiro
  const already = new FakeLlmProvider({ script: ['nunca deveria ser consumido'] });
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => already.chat({ system: 's', user: 'u', signal: aborted.signal }), (e: unknown) => isFakeCancellation(e));
  assert.equal(already.remaining, 1);
});

test('fake provider: fromFixtures lê os arquivos de test/fixtures/llm', async () => {
  const provider = FakeLlmProvider.fromFixtures(['batch-ok.json', 'batch-fenced.json']);
  assert.equal(provider.remaining, 2);
  const response = await provider.chat({ system: 'sistema', user: 'usuario' });
  assert.match(response.text, /"entities"/);
  assert.equal(provider.remaining, 1);
});

test('fake fetch: grava requisição, devolve respostas prontas e simula falhas', async () => {
  const fake = createFakeFetch([
    () => openAiCompletion('olá do modelo'),
    () => httpErrorResponse(429),
    () => textResponse('<html>erro</html>', 200, 'text/html'),
    networkFailure,
    hang
  ]);

  const ok = await fake.fetch('https://exemplo.invalid/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-teste-NAO-e-uma-chave-real' },
    body: JSON.stringify({ model: 'm', messages: [] })
  });
  assert.equal(ok.status, 200);
  const data = (await ok.json()) as { choices: { message: { content: string } }[] };
  assert.equal(data.choices[0]?.message.content, 'olá do modelo');

  const recorded = fake.requests[0];
  assert.equal(recorded?.method, 'POST');
  assert.equal(recorded?.headers['authorization'], 'Bearer sk-teste-NAO-e-uma-chave-real');
  assert.deepEqual(recorded?.body, { model: 'm', messages: [] });

  const limited = await fake.fetch('https://exemplo.invalid/v1/chat/completions', { method: 'POST' });
  assert.equal(limited.status, 429);

  const html = await fake.fetch('https://exemplo.invalid/v1/chat/completions', { method: 'POST' });
  assert.equal(html.status, 200);
  await assert.rejects(() => html.json());

  await assert.rejects(() => fake.fetch('https://exemplo.invalid/v1/chat/completions', { method: 'POST' }), /fetch failed/);

  const controller = new AbortController();
  const hanging = fake.fetch('https://exemplo.invalid/v1/chat/completions', { method: 'POST', signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(() => hanging, (error: unknown) => (error as Error).name === 'AbortError');

  assert.equal(fake.requests.length, 5);
  assert.equal(fake.countFor('POST', '/chat/completions'), 5);
});

test('fake fetch: delayed respeita o abort e jsonResponse define content-type', async () => {
  const fake = createFakeFetch([delayed(20, () => jsonResponse({ ok: true }, 201))]);
  const res = await fake.fetch('https://exemplo.invalid/x', { method: 'POST' });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('content-type'), 'application/json');

  const controller = new AbortController();
  const fake2 = createFakeFetch([delayed(5000, () => jsonResponse({}))]);
  const pending = fake2.fetch('https://exemplo.invalid/y', { method: 'POST', signal: controller.signal });
  controller.abort();
  await assert.rejects(() => pending, (error: unknown) => (error as Error).name === 'AbortError');
});

test('fs-cases: pasta de exemplo copiada, casos de borda criados e pasta original intacta', async (t) => {
  const root = await makeSampleWorkspace();
  const externalHolder: string[] = [];
  t.after(async () => {
    await removeDir(root);
    for (const dir of externalHolder) await removeDir(dir);
  });

  const before = treeHashes(root);
  assert.equal(Object.keys(before).length, 11);

  const edge = await addEdgeCases(root, { manyFiles: 5 });
  externalHolder.push(edge.externalDir);

  // binário e desconhecido
  assert.ok(readFileSync(join(root, 'bin/disfarcado.ts')).includes(0));
  // unicode e espaços
  assert.ok(existsSync(join(root, 'texto/acentuação ção.md')));
  assert.ok(existsSync(join(root, 'texto/com espaço.md')));
  assert.ok(existsSync(join(root, 'texto/emoji 🚀.md')));
  // fronteiras de tamanho
  assert.equal(statSync(join(root, 'grande/exato.txt')).size, 524288);
  assert.equal(statSync(join(root, 'grande/grande.txt')).size, 524289);
  // BOM + CRLF e UTF-16
  const bom = readFileSync(join(root, 'crlf/bom-crlf.txt'));
  assert.deepEqual([...bom.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(bom.includes(0x0d));
  assert.deepEqual([...readFileSync(join(root, 'crlf/utf16le.txt')).subarray(0, 2)], [0xff, 0xfe]);
  // nomes duplicados
  assert.ok(existsSync(join(root, 'dup/a/index.md')) && existsSync(join(root, 'dup/b/index.md')));
  // wiki dentro da pasta
  assert.ok(existsSync(join(root, 'openllm-wiki/wiki/overview.md')));
  // profundidade e nome longo
  assert.ok(edge.deepFile.split('/').length === 32);
  assert.equal(edge.longName.split('/')[1]?.length, 184);
  // muitos arquivos
  assert.equal(edge.manyFiles.length, 5);
  // links (junction no Windows não exige privilégio; se o ambiente negar, o teste não falha)
  if (edge.dirLinks.includes('atalho-externo')) {
    assert.match(readFileSync(join(root, 'atalho-externo/segredo-externo.txt'), 'utf8'), /NÃO DEVE SER LIDO/);
  } else {
    t.diagnostic('links de diretório não puderam ser criados neste ambiente');
  }
  // cópia da fixture original não foi tocada: a pasta versionada continua com 11 arquivos
  assert.equal(listFiles(join(repoRoot(), 'test', 'fixtures', 'sample-folder')).length, 11);
  // a árvore original (sem os novos arquivos) mantém os hashes
  const after = treeHashes(root);
  for (const [rel, hash] of Object.entries(before)) assert.equal(after[rel], hash, rel);
  // listTree vê diretórios e arquivos
  assert.ok(listTree(root).includes('texto'));
});

test('fs-cases: makeTempDir + writeFiles + removeDir', async () => {
  const dir = await makeTempDir('openllm-qa-unit-');
  assert.ok(existsSync(dir));
  await removeDir(dir);
  assert.equal(existsSync(dir), false);
  await removeDir(dir); // idempotente
});

test('assertions: frontmatter, wikilinks e higiene de arquivo', () => {
  const md = '---\ntype: entity\ntitle: "Cliente HTTP"\nslug: cliente-http\ntags: ["entity"]\nsources: ["src/api/client.ts"]\n---\n\n# Cliente HTTP\n\nVeja [[Timeout explícito]], [[Resiliência de rede|rede]] e [[Nota Fiscal Fácil#Risco]].\n';
  const page = parseFrontmatter(md);
  assert.equal(page.hasFrontmatter, true);
  assert.equal(page.data.type, 'entity');
  assert.equal(page.data.title, 'Cliente HTTP');
  assert.deepEqual(page.data.sources, ['src/api/client.ts']);
  assert.match(page.body, /^\n?# Cliente HTTP/);

  const links = extractWikilinks(page.body);
  assert.deepEqual(
    links.map((l) => ({ target: l.target, alias: l.alias, heading: l.heading })),
    [
      { target: 'Timeout explícito', alias: undefined, heading: undefined },
      { target: 'Resiliência de rede', alias: 'rede', heading: undefined },
      { target: 'Nota Fiscal Fácil', alias: undefined, heading: 'Risco' }
    ]
  );

  assert.doesNotThrow(() => assertUtf8NoBomNoCrlf(Buffer.from('# Título\n\nlinha\n', 'utf8'), 'teste'));
  assert.throws(() => assertUtf8NoBomNoCrlf(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x')]), 'bom'), /BOM/);
  assert.throws(() => assertUtf8NoBomNoCrlf(Buffer.from('a\r\nb'), 'crlf'), /CR/);

  const semFront = parseFrontmatter('# Só título\n\nTexto.');
  assert.equal(semFront.hasFrontmatter, false);
  assert.equal(semFront.data.title, undefined);
});

test('vscode stub: Uri, configuração, comandos, painel e watcher', async () => {
  vscode.__state.reset();
  const uri = vscode.Uri.file('C:/tmp/openllm-wiki/wiki/index.md');
  assert.equal(uri.fsPath, 'C:\\tmp\\openllm-wiki\\wiki\\index.md');
  assert.equal(vscode.Uri.joinPath(vscode.Uri.file('C:/tmp/openllm-wiki'), 'wiki', 'index.md').fsPath, 'C:\\tmp\\openllm-wiki\\wiki\\index.md');

  const config = vscode.workspace.getConfiguration('openllm');
  assert.equal(config.get('provider'), undefined);
  await config.update('provider', 'openai', vscode.ConfigurationTarget.Global);
  assert.equal(config.get('provider'), 'openai');
  assert.equal(vscode.__state.configUpdates[0]?.key, 'openllm.provider');

  const disposable = vscode.commands.registerCommand('openllm.teste', (a: number, b: number) => a + b);
  assert.equal(await vscode.commands.executeCommand<number>('openllm.teste', 2, 3), 5);
  assert.ok((await vscode.commands.getCommands()).includes('openllm.teste'));
  disposable.dispose();
  await assert.rejects(() => vscode.commands.executeCommand('openllm.teste'));

  const panel = vscode.window.createWebviewPanel('openllm.panel', 'OpenLLM Wiki', vscode.ViewColumn.Active, { enableScripts: true });
  await panel.webview.postMessage({ type: 'init' });
  assert.equal(panel.webview.posted[0]?.type, 'init');
  assert.equal(panel.disposed, false);
  panel.dispose();
  assert.equal(panel.disposed, true);

  const watcher = vscode.workspace.createFileSystemWatcher('**/wiki/**/*.md');
  let fired = 0;
  watcher.onDidChange(() => (fired += 1));
  watcher.__fire('change', vscode.Uri.file('C:/tmp/openllm-wiki/wiki/index.md'));
  assert.equal(fired, 1);

  const secrets = vscode.createSecretStorage({ 'openllm.apiKey.openai': 'sk-teste-NAO-e-uma-chave-real' });
  assert.equal(await secrets.get('openllm.apiKey.openai'), 'sk-teste-NAO-e-uma-chave-real');
  await secrets.delete('openllm.apiKey.openai');
  assert.equal(await secrets.get('openllm.apiKey.openai'), undefined);

  const ctx = vscode.createFakeContext();
  assert.equal(ctx.subscriptions.length, 0);
  assert.equal(typeof ctx.secrets.store, 'function');
});
