# Contribuindo com o OpenLLM Wiki

Obrigado pelo interesse! O projeto é uma extensão de código aberto (MIT) para VS Code que transforma uma pasta em uma wiki viva em Markdown com leitura integrada e grafo de conexões. Contribuições de código, documentação, testes, tradução e relatos de bugs são bem-vindos.

## Antes de abrir uma issue

- Procure issues existentes para não duplicar.
- Para vulnerabilidades, **não** abra issue pública: use o canal privado de Security Advisories descrito em [`SECURITY.md`](SECURITY.md).
- Em bugs, informe versão da extensão e do VS Code, sistema operacional, provedor de IA (sem chaves!) e passos para reproduzir.

## Preparando o ambiente

Requisitos: Node.js 20 ou superior (recomendado 24 LTS ou mais novo), npm e VS Code 1.95+.

```bash
git clone https://github.com/Gomes-desenv/openllm-wiki.git
cd openllm-wiki
npm install
npm run build
```

Abra a pasta no VS Code e pressione `F5` para iniciar o Extension Development Host. Para empacotar localmente:

```bash
npm run package   # gera openllm-wiki-0.1.0.vsix com build de produção
```

No Windows, se o PowerShell bloquear `npm.ps1`, use `npm.cmd` / `npx.cmd`.

## Verificações antes de abrir um pull request

```bash
npm run typecheck
npm run test:types
npm test
npm run build:production
npm run package
```

- `npm test` roda os testes unitários e de contrato em Node com `node --test` e provedor de IA falso (sem rede).
- `npm run test:integration` abre o VS Code real com um servidor OpenAI falso local em `127.0.0.1` (sem gasto de tokens).
- `python scripts/preview/verify.py` executa a verificação visual/funcional do webview com Playwright e Chrome/Edge (opcional; requer Python e Playwright).
- Mudanças de interface devem ser conferidas em larguras de 320 a 1440 px, com teclado, `prefers-reduced-motion` e fallback sem Canvas.
- Nunca faça commit de chaves, `.env`, capturas com dados pessoais ou arquivos gerados em `out/`, `out-test/` e `*.vsix`.

## Estilo de código

- TypeScript estrito; evite `any` desnecessário e mantenha os módulos puros (`src/pipeline/`, `src/util/`) sem imports de `vscode` quando possível.
- Comentários e textos de interface em português do Brasil, claros e objetivos.
- Siga a estrutura e os contratos de [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md) e os tipos de `src/types.ts`.
- Novas configurações devem entrar em `package.json`, `src/types.ts`, `src/config.ts` e no README.
- Preserve a segurança: HTML desligado no Markdown, validação de caminhos, segredos apenas no SecretStorage e nenhuma chave no webview/logs/arquivos.
- Ao alterar comportamento, atualize `CHANGELOG.md` (seção `Não lançado`) e a documentação afetada.

## Commits e pull requests

- Commits pequenos e descritivos, com autoria sua; descreva o porquê e o que mudou.
- Um pull request por assunto, com resumo, motivação, testes executados e capturas quando houver mudança visual.
- A CI do GitHub Actions precisa passar (typecheck, testes unitários, build de produção e empacotamento).
- Ao enviar uma contribuição, você concorda em licenciá-la sob a licença MIT do projeto.

## Estrutura útil

- `src/extension.ts`, `src/panel.ts`, `src/tree.ts`, `src/config.ts`: integração com o VS Code.
- `src/pipeline/`: varredura, cache, ingestão, escrita das páginas, grafo, consulta e lint (testável sem VS Code).
- `src/llm/`: provedores de IA (VS Code LM, OpenAI-compatível, Anthropic, Gemini).
- `src/webview-src/`: interface do painel (abas Wiki, Grafo, Resultado e Ajustes).
- `test/` e `integration/`: testes unitários e de integração; `scripts/preview/`: harness visual.
- `docs/`: estudo do padrão LLM Wiki, arquitetura, plano de QA e runbook de testes.

Obrigado por ajudar a deixar o OpenLLM Wiki melhor!
