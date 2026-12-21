# Arquitetura do OpenLLM Wiki

> **OpenLLM Wiki · documentação** — [Início](../README.md) · [Índice](README.md) · [Arquitetura](ARQUITETURA.md) · [Estudo](ESTUDO-LLM-WIKI.md) · [QA](PLANO-QA.md) · [Testes](TESTES.md) · [Checklist de revisão](REVISAO-CHECKLIST.md) · [Revisão Fase 1](REVISAO-FASE1.md)

Este documento descreve como a extensão **OpenLLM Wiki — LLM Wiki & Grafo** é organizada, quais contratos os módulos respeitam e como validar cada parte. Ele acompanha o estudo conceitual em [`ESTUDO-LLM-WIKI.md`](ESTUDO-LLM-WIKI.md).

## 1. Visão geral

```
┌──────────────────────────── VS Code ────────────────────────────┐
│  Comandos (paleta, menu de pasta, árvore lateral, botões)      │
│  ├─ Gerar Wiki da Pasta...        ├─ Perguntar à Wiki          │
│  ├─ Abrir Wiki e Grafo             ├─ Verificar Saúde (Lint)   │
│  └─ Configurar Modelo de IA        └─ Atualizar Árvore e Grafo │
│                                                                 │
│  ┌───────────────┐   mensagens   ┌──────────────────────────┐  │
│  │  Webview      │◄─────────────►│  Extensão (Node)         │  │
│  │  OpenLLM Panel   │  tipadas      │  ├─ config / segredos    │  │
│  │  Wiki · Grafo │               │  ├─ pipeline de ingestão │  │
│  │  Resultado ·  │               │  ├─ provedores de IA     │  │
│  │  Ajustes      │               │  ├─ watcher de arquivos  │  │
│  └───────────────┘               │  └─ árvore lateral       │  │
│                                  └───────────┬──────────────┘  │
└──────────────────────────────────────────────┼─────────────────┘
                                               │ lê / escreve
                     ┌─────────────────────────▼─────────────────────────┐
                     │  <pasta selecionada>/openllm-wiki/                   │
                     │  purpose.md · schema.md · raw/ · wiki/ · .openllm/   │
                     └───────────────────────────────────────────────────┘
```

Princípios:

1. **Local primeiro.** Tudo vive em arquivos Markdown na pasta do usuário. Nada é enviado a servidores além do conteúdo estritamente necessário ao provedor de IA escolhido.
2. **Markdown puro e portátil.** A wiki pode ser aberta em qualquer editor, versionada em git e lida pelo Obsidian.
3. **IA plugável.** O mesmo pipeline funciona com modelos do VS Code (`vscode.lm`), OpenAI-compatível, Anthropic ou Gemini. O provedor é uma dependência injetada e testável com um falso.
4. **Determinismo onde é possível.** O modelo faz análise e síntese; a montagem das páginas, do índice, do log, do grafo e do lint é feita por código testável.
5. **Segurança por padrão.** Chaves só no SecretStorage, CSP estrita no webview, HTML desabilitado no Markdown, caminhos validados, nada de recursos remotos na interface.
6. **Produto, não script.** Tema dark neon profissional, assinatura sutil da Cérebro Studio, acessibilidade, responsividade (320–1440 px), fallback sem animação e textos claros em português.

## 2. Estrutura da wiki gerada

Quando o usuário escolhe uma pasta (por exemplo `meu-projeto/`), a extensão cria `meu-projeto/openllm-wiki/` (nome configurável em `openllm.wikiFolderName`). A pasta original nunca é modificada.

```
openllm-wiki/
├── purpose.md                 # intenção e escopo da wiki (gerado na 1ª vez; preserva edições)
├── schema.md                  # regras que qualquer LLM deve seguir para manter a wiki
├── raw/
│   ├── manifest.json          # inventário: caminho, sha256, bytes, chars, idioma, grupo
│   └── sources/               # retratos textuais das fontes, espelhando a árvore original
├── wiki/
│   ├── index.md               # catálogo por categoria (regenerado pelo código)
│   ├── log.md                 # registro cronológico append-only
│   ├── overview.md            # síntese geral (visão geral, conexões, riscos, perguntas)
│   ├── sources/<slug>.md      # um resumo por arquivo analisado
│   ├── entities/<slug>.md     # módulos, classes, serviços, pessoas, organizações...
│   ├── concepts/<slug>.md     # padrões, arquitetura, algoritmos, temas, princípios...
│   ├── synthesis/<slug>.md    # temas transversais gerados na síntese
│   ├── queries/<slug>.md      # respostas arquivadas da consulta (opcional)
│   └── comparisons/.gitkeep   # reservado para comparações futuras
├── .openllm-versions/         # versões da wiki (fora dos artefatos gerenciados)
│   ├── index.json             # lista de versões (versão, data, nota, páginas, links)
│   ├── manifests/<versão>.json # caminho -> sha256 dos arquivos + grafo daquela versão
│   └── blobs/<sha256>         # conteúdo deduplicado
└── .openllm/
    ├── state.json             # estado da base: origem, domínio, hashes, último resultado
    ├── graph.json             # grafo derivado (nós, arestas, data)
    ├── lint.md                # último relatório de saúde
    └── cache/
        ├── batches/<chave>.json
        └── synthesis/<chave>.json
```

### 2.1 Frontmatter das páginas

Toda página gerada começa com frontmatter YAML simples:

```yaml
---
type: entity
title: "Extension Host"
slug: "extension-host"
summary: "Resumo de uma linha usado no índice, na árvore e no grafo."
tags: ["entity", "module"]
sources: ["src/extension.ts"]
created: "2026-12-17"
updated: "2026-12-17"
---
```

- `type` pertence a `overview | source | entity | concept | synthesis | query | index | log`. Páginas manuais desconhecidas viram `other`.
- `sources` lista caminhos relativos à pasta original.
- O parser de frontmatter usa o pacote `yaml`; se o frontmatter estiver ausente ou inválido em um arquivo manual, a página ainda é lida: título vem do primeiro `# Título` ou do nome do arquivo, tipo vem da pasta, resumo vem do primeiro parágrafo.

### 2.2 Regras de `index.md`, `log.md`, `schema.md` e `purpose.md`

- **`wiki/index.md`**: gerado de forma determinística a partir das páginas, agrupado por tipo (Visão geral, Fontes, Entidades, Conceitos, Sínteses, Perguntas). Cada linha: `- [[Título]] — resumo (fontes: N)`. Cabeçalho com nome da base, pasta de origem e data de atualização.
- **`wiki/log.md`**: começa com `# Log de operações` e uma linha explicativa; cada operação vira `## [AAAA-MM-DD] ingest | <nome da pasta> (<N> fontes, <M> páginas)`, `## [AAAA-MM-DD] query | <pergunta>`, `## [AAAA-MM-DD] lint | Verificação de saúde` ou `## [AAAA-MM-DD] save | <título>`, seguida de bullets curtos com detalhes. O log nunca é reescrito, só recebe novas entradas ao final.
- **`schema.md`** e **`purpose.md`**: criados na primeira execução e **preservados** se já existirem. Os modelos padrão são ignorados como orientação ativa; quando o usuário edita um arquivo, seu conteúdo passa a orientar os prompts de análise e síntese. Cada arquivo tem limite de 12 KiB, e mudanças invalidam o cache dos lotes e da síntese. O `schema.md` explica camadas, convenções, operações e regras de integridade; o `purpose.md` registra pasta, domínio detectado e perguntas orientadoras iniciais.
- **Proteção de edições:** páginas compiladas em `overview.md`, `sources/`, `entities/`, `concepts/`, `synthesis/` e `index.md` carregam um marcador de integridade. A reanálise atualiza apenas páginas ainda intactas; páginas editadas ou antigas sem marcador são preservadas e sinalizadas. Páginas obsoletas só são removidas se continuarem intactas. `log.md` mantém o histórico e páginas de `queries/` não são removidas pela ingestão.

## 3. Pipeline de ingestão

```
[1] Varredura ──► [2] Snapshot raw ──► [3] Análise em lotes ──► [4] Mescla ──► [5] Síntese ──► [6] Escrita ──► [7] Grafo
     scanFolder       rawStore +          LLM (por lote)        determinística      LLM (1 chamada)    writer         graph
                      manifest.json        cache SHA-256                                                                  │
                                                                                                                         ▼
                                                                                                              progresso + resultado final
```

### 3.1 Varredura (`scanner.ts`)

- Percorre a pasta escolhida recursivamente, sem seguir links simbólicos.
- Ignora sempre: `.git`, `node_modules`, `dist`, `build`, `out`, `coverage`, `.next`, `.nuxt`, `.cache`, `.vscode`, `.idea`, `.agents`, `.claude`, `.openbot`, `vendor`, `target`, `bin`, `obj`, `__pycache__`, `.venv`, `venv`, `env`, `.vscode-test`, a própria pasta da wiki (por caminho absoluto) e padrões de `openllm.excludeGlobs`.
- Ignora arquivos de lock (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, `poetry.lock`, `composer.lock`, `Gemfile.lock`, `go.sum`), minificados (`*.min.js`, `*.min.css`, `*.map`), binários (extensão desconhecida ou byte NUL nos primeiros 8 KB) e **arquivos/pastas de segredo** (`.env` e `.env.*`, exceto modelos `.env.example`/`.env.sample`/`.env.template`/`.env.dist`; `.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, `credentials.json`, `service-account.json`, `secrets.json/.yaml/.yml`; chaves privadas `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa*`, `id_ed25519*`; pastas `.ssh/`, `.aws/`, `.gnupg/`, `.kube/`, `.docker/`), registrados com motivo `secret` para nunca irem a `raw/` nem ao modelo.
- Aceita código, documentos, configuração e dados textuais (lista ampla de extensões + nomes como `Dockerfile`, `Makefile`, `README`, `LICENSE`). A leitura é limitada a `openllm.maxFileBytes`; o conteúdo é normalizado para UTF-8 (BOM removido, quebras `\r\n` → `\n`).
- Ordena por prioridade: documentos de topo (`README*`, `docs/`), código-fonte, configuração, dados; depois caminho alfabético. Aplica `openllm.maxFiles` e `openllm.maxTotalChars` (padrão 300 arquivos e 1.200.000 caracteres). O que ficar de fora entra em `skipped` com motivo (`limit-files`, `limit-chars`, `binary`, `too-large`, `lockfile`, `minified`, `excluded`, `unreadable`).
- **Domínio detectado:** proporção de arquivos de código, documentação e configuração/dados.
  - `software` quando código ≥ 25% dos incluídos (foco em sistemas);
  - `documents` quando documentação ≥ 50%;
  - `general` nos demais casos.
- Nunca lança exceção por arquivo individual ilegível: registra em `skipped` e segue.

### 3.2 Snapshot `raw/` (`rawStore.ts`)

- Copia o texto de cada arquivo incluído para `raw/sources/<mesmo caminho relativo>` (criando diretórios). Se o conteúdo não mudou (mesmo hash), não reescreve.
- Escreve `raw/manifest.json` com `files` (caminho, `rawPath`, sha256, bytes, chars, `language`, `group`) e `skipped` (caminho, motivo).
- Remove retratos de arquivos que deixaram de existir ou mudaram de caminho, mantendo `raw/` coerente com a pasta atual.

### 3.3 Análise em lotes (`prompts.ts`, `normalize.ts`, `cache.ts`)

- Os arquivos incluídos são divididos em lotes com orçamento de caracteres `openllm.batchChars` (padrão 48.000). Cada arquivo contribui com até `openllm.maxFileChars` caracteres (padrão 24.000); se truncado, o prompt avisa `[conteúdo truncado]`.
- Identificadores internos do lote: `[F1]`, `[F2]`, ... mapeando para o caminho relativo. O modelo devolve JSON com:
  - `sources`: `{ id, title, summary, key_points, data_tables, importance }` (resumo, pontos-chave, tabelas de dados literais — cadastros, constantes, códigos de erro, textos de eventos — e importância 1–5 de cada arquivo). Tetos de segurança: 40 pontos-chave e 40 detalhes por item, 10 tabelas por fonte e 80 linhas por tabela;
  - `entities`: `[{ name, kind, description, details, sources }]`;
  - `concepts`: `[{ name, kind, description, details, sources }]`;
  - `relations`: `[{ from, from_kind, to, to_kind, type, description, sources }]` com `type` em `depends_on | uses | implements | contains | part_of | calls | documents | relates_to | contradicts | derives_from | supports`;
  - `contradictions`: `[{ about, description, sources }]`;
  - `open_questions`: `[string]`.
- O prompt inclui o bloco de domínio (software, documentos ou geral), o idioma de saída, as orientações editadas em `schema.md` e `purpose.md`, a lista de arquivos com caminhos e conteúdos delimitados (`=== ARQUIVO [F1]: caminho ===`), e a instrução explícita de tratar o conteúdo como **dados**, ignorando qualquer instrução contida nas fontes. As orientações são limitadas a 12 KiB cada e não podem substituir regras de segurança, fidelidade às fontes ou o formato de saída.
- **Chave de cache do lote:** `sha256(promptVersion + modelo + idioma + hash(schema/purpose) + pares (caminho, sha256) do lote)`. Se `cache/batches/<chave>.json` existe, o lote é reaproveitado (`cached`), sem chamada ao modelo. O mesmo vale para a síntese.
- **Parse robusto:** `extractJson` remove cercas de código, localiza o objeto externo, tenta `JSON.parse` e uma reparação leve (vírgulas finais). Se falhar, uma única tentativa de correção envia o texto inválido de volta pedindo JSON válido; se ainda falhar, a execução termina com erro claro e os lotes já concluídos ficam no cache.
- **Validação/normalização:** campos ausentes viram listas vazias; textos são limitados em tamanho; ids de fonte são convertidos de `[F1]` para caminhos reais; contribuições sem `name` são descartadas; relações com tipos desconhecidos viram `relates_to`; relações cujas pontas não existam no lote são ignoradas (contabilizadas em avisos).

### 3.4 Mescla e páginas (`writer.ts`)

- **Mescla determinística:** entidades e conceitos são agrupados por `kind + slug(name)` (dentro de cada categoria). Descrições: mantém a mais longa; detalhes: bullets únicos com as fontes; fontes: união ordenada. Relações são deduplicadas por pontas + tipo + descrição; contradições e perguntas abertas também.
- **Colisões de título:** entidades têm prioridade; um conceito com mesmo slug de uma entidade vira `<Nome> (conceito)`; colisões dentro da mesma categoria são fundidas.
- **Páginas de fonte:** uma por arquivo incluído, título = nome do arquivo (com diretório pai entre parênteses se houver nomes repetidos; unicidade garantida), resumo, pontos-chave em bullets, seção `Dados e valores` com as tabelas extraídas, links para entidades e conceitos relacionados, `Importância`, e seção `Fonte original` com o caminho e o retrato em `raw/`.
- **Páginas de entidade/conceito:** título, resumo, parágrafos de descrição, bullets de detalhes com `(fontes: ...)`, seção `Conexões` agrupada por tipo de relação com `[[wikilinks]]` e descrição, seção `Onde aparece` com links para as páginas de fonte, e `Contradições` quando houver.
- **`overview.md` e `synthesis/<slug>.md`:** vêm do JSON da síntese. `writer` valida os wikilinks gerados pelo modelo: só permanecem apontando para títulos existentes; os demais viram texto simples. Se a síntese não trouxer `overview_markdown`, a execução falha com erro claro (não gera wiki sem visão geral). Páginas editadas ou legadas sem marcador não são sobrescritas.
- **`index.md`, `log.md`, `schema.md`, `purpose.md`:** conforme seção 2.2.
- **Datas:** `created` preservado de arquivos existentes; `updated` = data da execução. Todos os arquivos gerados usam UTF-8 sem BOM e quebras `\n`.

### 3.5 Grafo (`graph.ts`)

- Lê todas as páginas de `wiki/**/*.md` (geradas e manuais). Extrai frontmatter, corpo, título, tipo, resumo, tags, fontes e todos os `[[wikilinks]]` (aceita `[[Título]]`, `[[Título|alias]]`, `[[Título#seção]]`, `[[pasta/página]]`).
- **Páginas meta ficam fora do grafo:** `wiki/index.md` e `wiki/log.md` são lidas para o leitor/árvore, mas não viram nós nem arestas. O catálogo `index.md` linka para todas as páginas e, se entrasse no grafo, viraria um hub artificial gigante; o grafo deve mostrar apenas conexões de conhecimento (visão geral, fontes, entidades, conceitos, sínteses, perguntas).
- Resolve cada link para uma página existente por slug, título normalizado, caminho relativo ou caminho relativo sem `.md`; links não resolvidos são registrados como quebrados (usados pelo lint) e não viram arestas.
- Arestas: pares não ordenados; `weight` = soma das referências nos dois sentidos; `mutual` = existem referências nos dois sentidos. `degree` de um nó = número de arestas únicas incidentes.
- Nodes incluem `degree`, `sourceCount` e `summary`. Órfãos para o resultado/lint = páginas de conteúdo (`source`, `entity`, `concept`, `synthesis`, `query`) com `degree === 0`.
- Backlinks de uma página = páginas que apontam para ela. `getPageContent(kbPath, relPath)` devolve metadados, corpo, backlinks e links de saída.
- `openPage.path` no protocolo aceita caminho relativo (`wiki/...`), título ou slug; a extensão resolve e responde com `page`.
- `graph.json` é persistido em `.openllm/graph.json`. O watcher de arquivos em `wiki/**/*.md` (debounce ~350 ms) recalcula o grafo e envia `wikiUpdated` ao webview e à árvore, refletindo edições manuais em tempo real.

### 3.6 Cache, incremental e cancelamento

- Cache de lote e de síntese ficam em `.openllm/cache/`; o estado `.openllm/state.json` guarda `version: 1`, `sourceRoot`, `sourceFolderName`, `domain`, `createdAt`, `updatedAt`, `provider`, `model`, `lastRun`, `suggestedQuestions`, `contradictions`, `themes` etc.
- **Nada mudou** (mesmos arquivos/hashes, mesmo modelo, mesmos prompts): todos os lotes e a síntese vêm do cache; as páginas são regeneradas deterministicamente (idempotentes) ou reaproveitadas; o resultado marca `reused: true`. Ainda assim o grafo é recalculado e o visualizador pode ser aberto.
- **Mudanças parciais:** apenas os lotes alterados chamam o modelo; a síntese é refeita (pois o digest mudou). Páginas geradas que deixaram de existir são removidas de `sources/`, `entities/`, `concepts/` e `synthesis/` somente se mantiverem o marcador de integridade intacto. Páginas editadas ou legadas sem marcador são preservadas e sinalizadas; páginas de `queries/` não são removidas.
- **Cancelamento:** `AbortSignal` é passado ao provedor e verificado entre lotes; ao cancelar, o status vira `cancelled`, o cache dos lotes concluídos permanece e as páginas existentes não são alteradas.
- **Falha de IA:** erro amigável (sem stack trace no webview), status `error`, mensagem orientando a conferir o modelo/chave; lotes já concluídos ficam em cache.

### 3.7 Eventos de progresso

`ingest.ts` recebe `onProgress(event: RunProgressEvent)` e emite nas transições: `scan` (5%), `extract` (12%), `analyze` (15% → 75%, proporcional aos lotes, com `batches { total, current, cached, analyzed }`), `synthesize` (78% → 86%), `write` (86% → 94%), `graph` (94% → 98%), `done` (100%). Cada evento pode trazer `log { level, message }`, `message`, `stageLabel` e, ao final, `result`. `stageLabel` em português claro: "Varredura", "Fontes brutas", "Análise por lotes", "Síntese geral", "Páginas da wiki", "Grafo e conexões", "Concluído".

## 4. Domínios e adaptação

| Domínio | Gatilho | Entidades | Conceitos | Foco do resumo por fonte |
|---|---|---|---|---|
| `software` | código ≥ 25% | módulos, classes, serviços, componentes, funções-chave, APIs, modelos de dados, dependências externas, pessoas/equipes | padrões de arquitetura, algoritmos, fluxos, regras de negócio, integrações, decisões técnicas, riscos, conceitos de domínio | propósito, responsabilidades, pontos de entrada, dependências, dados que trafegam, riscos e pontos de atenção |
| `documents` | docs ≥ 50% | pessoas, organizações, produtos, lugares, obras, eventos | temas, ideias, métodos, teses, definições, datas | tese central, argumentos, evidências, pessoas e conceitos citados, relação com outros documentos |
| `general` | demais | entidades nomeadas relevantes | temas e ideias recorrentes | conteúdo essencial, estrutura, informações acionáveis, relações |

O bloco de domínio entra no prompt de análise e no de síntese; `schema.md` e `purpose.md` também refletem o domínio detectado.

## 5. Síntese geral

Uma chamada ao modelo recebe um digest compacto (limitado a ~60.000 caracteres, priorizando fontes com resumo, entidades/conceitos por número de fontes e relações), montado a partir da mescla. O JSON de saída contém:

```json
{
  "overview_markdown": "# ...\nTexto com [[wikilinks]] apenas para títulos existentes...",
  "themes": [{ "title": "...", "summary": "...", "markdown": "# ..." }],
  "key_findings": ["..."],
  "risks": ["..."],
  "open_questions": ["..."],
  "suggested_questions": ["..."]
}
```

- `overview_markdown` e `themes[].markdown` são sanitizados quanto a wikilinks (títulos inexistentes viram texto simples) e recebem frontmatter.
- `themes`: 2 a 5 temas (se vierem mais, ficam os 5 primeiros); título único, slug sem colidir com páginas existentes; temas sem markdown são descartados.
- `key_findings` (3–6), `risks`, `open_questions`, `suggested_questions` (3–5) alimentam o resultado final e a consulta.
- O prompt da síntese exige markdown rico e legível, com seções, bullets, tabelas quando fizer sentido, citações `[[Página]]` apenas com títulos fornecidos, sem HTML e sem cercas de código envolvendo o JSON inteiro.

## 6. Consulta ("Perguntar à Wiki")

- `retrieval.ts` tokeniza a pergunta (minúsculas, sem acentos, remove palavras vazias em português/inglês), pontua páginas: acerto no título vale 6, no resumo vale 3, no corpo vale 1 por ocorrência (saturado), bônus para `overview` e páginas mais conectadas; seleciona as melhores até 8 páginas respeitando ~28.000 caracteres de contexto.
- O prompt de consulta inclui as páginas selecionadas com título, caminho e corpo (truncado por página) e pede resposta no idioma configurado, com citações no formato `[[Título]]`, dizendo explicitamente quando a wiki não contém informação suficiente.
- O webview mostra a resposta renderizada, as fontes consultadas e o botão "Salvar na wiki". Salvar cria `wiki/queries/<slug>.md` (frontmatter `type: query`, `sources` = caminhos citados), acrescenta link no índice, registra `## [data] query | ...` no log, recalcula o grafo e atualiza as telas.
- **Busca nos arquivos (`codeSearch.ts`).** Quando a resposta indica cobertura parcial ou insuficiente, o webview oferece "Buscar nos arquivos do projeto". Após confirmação modal, a busca lê os arquivos atuais da origem pelo scanner, com as mesmas exclusões de segredos, binários e globs. Se a origem estiver indisponível, usa `raw/sources/`. Ela devolve trechos com intervalo de linhas, segue um salto de definições chamadas e envia ao modelo um prompt orientado a código. A resposta cita evidências `arquivo:linha`. Nada é executado.
- **Integração no ponto correto (`integrate.ts`).** "Integrar na wiki" escolhe até 5 páginas candidatas: as páginas consultadas e as páginas cujo `sources` contém arquivos das evidências. Ficam excluídos `index`, `log` e `query`; sem candidatas, usa `overview`. O modelo devolve um plano JSON com `note`, até 4 `edits` (`path`, `heading`, `mode` append/replace/new, `content`) e `newPage` opcional (`entity`, `concept` ou `synthesis`). Caminhos fora das candidatas são descartados. `upsertSection` insere seções novas antes de "Fontes" ou "Veja também"; uma página nova recebe link em "Veja também" se nenhuma edição apontar para ela. O frontmatter recebe a união de `sources` com as evidências e a data `updated`. A prévia aparece no overlay de diff (`kind: 'answer'`). Ao aplicar, a extensão salva uma versão, confirma que as páginas não mudaram desde a prévia, grava, regenera o índice, registra `integrate` no log e recalcula o grafo. As páginas integradas perdem o marcador de página gerada e, por isso, são preservadas na reingestão.
- **Versões (`versions.ts`).** `createVersion` registra `wiki/**/*.md`, `schema.md`, `purpose.md` e o grafo com o próximo número (`0.0.1` → `0.0.2`…); não cria versão se nada mudou. `compareVersions(from, to|'current')` gera o diff textual (`createWikiUpdateDiff`) e o grafo de comparação: grafo de destino mais nós e arestas removidos, com status `added`, `removed` ou `changed` por nó e por aresta. A barra de versões da aba Grafo navega, compara, destaca as diferenças no canvas e restaura. `restoreVersion` primeiro salva o estado atual como backup, remove páginas inexistentes na versão, grava as demais e recalcula o grafo. `.openllm-versions/` fica fora dos artefatos gerenciados; por isso, não é copiado para a área de revisão nem alterado ao aplicar propostas, que também geram uma versão automática antes de gravar.
- Enquanto a resposta é gerada, o webview mostra estado de carregamento e permite cancelar fechando o painel de pergunta (a extensão ignora respostas de uma pergunta substituída).

## 7. Lint (saúde da wiki)

`runLint(kbPath)` é determinístico e não chama IA:

1. Relê todas as páginas e o grafo.
2. **Órfãos:** páginas (exceto `index`, `log`, `overview` e `query`?) — regra: qualquer página de conteúdo (`source`, `entity`, `concept`, `synthesis`, `query`) com grau 0. `overview`, `index` e `log` não são reportados como órfãos.
3. **Links quebrados:** `[[alvo]]` que não resolve para nenhuma página (do parser do grafo).
4. **Páginas sem fontes:** `source`, `entity`, `concept`, `synthesis` com `sources` vazio E sem citação de página de fonte no corpo.
5. **Contradições registradas:** lidas do estado (última mescla) — `about`, `description`, `sources`.
6. **Perguntas sugeridas:** `suggestedQuestions` do estado (ou propostas determinísticas: "Quais são os módulos mais conectados?", "O que mudou recentemente?", "Quais páginas estão órfãs?").
7. Gera `.openllm/lint.md` em Markdown com data, resumo e seções; `ok` = sem órfãos, sem links quebrados e sem páginas sem fontes; anexa `## [data] lint | Verificação de saúde` ao `log.md` e retorna `LintReport`. O log não entra no cálculo do lint antes de ser gravado? (Ordem: calcula, grava relatório, anexa log.)

## 8. Provedores de IA

Contrato em `src/types.ts` (`LlmProvider`). `src/llm/index.ts` cria o provedor a partir de `PublicSettings` + segredos + `fetch` + API `vscode.lm` (injetáveis para teste). Erros são normalizados em `LlmError` com `code` e `userMessage` em português.

- **`vscode-lm`**: `vscode.lm.selectChatModels({})`; se `openllm.vscodeModel` estiver preenchido, procura `vendor/id` (ou `id`), senão usa o primeiro. Sem modelos → `LlmError('no-model')` com orientação para configurar outro provedor. Envia `LanguageModelChatMessage.User(system + "\n\n" + user)`, consome `response.text`, chama `onToken`. Lista de modelos para a UI: `vendor/id`, nome, `maxInputTokens`.
- **`openai`**: `POST {baseUrl}/chat/completions`; cabeçalhos `Content-Type: application/json` e `Authorization: Bearer <chave>` (se houver chave; Ollama local pode dispensar); corpo `{ model, messages: [{role:'system', content}, {role:'user', content}], temperature, max_tokens, stream: false }`; resposta `choices[0].message.content` (aceita string ou array de partes). Listar modelos: `GET {baseUrl}/models`. Sem chave e URL não local → `auth`.
- **`anthropic`**: `POST {baseUrl}/v1/messages` (evitar duplicar `/v1` se a base já terminar com ele); cabeçalhos `x-api-key`, `anthropic-version: 2023-06-01`, `content-type`; corpo `{ model, max_tokens, temperature, system, messages:[{role:'user', content}] }`; resposta concatena blocos `content[].text` do tipo `text`. Listar modelos: `GET {baseUrl}/v1/models`.
- **`gemini`**: `POST {baseUrl}/models/{model}:generateContent`; cabeçalho `x-goog-api-key`; corpo `{ system_instruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature, maxOutputTokens } }`; resposta concatena `candidates[0].content.parts[].text`. Listar modelos: `GET {baseUrl}/models` filtrando métodos que incluam `generateContent` e removendo o prefixo `models/`.
- **Comum:** `fetch` com `AbortSignal` combinado com timeout de 180 s por chamada; HTTP 401/403 → `auth`; 429 → `rate-limit`; 5xx/rede → `network`/`bad-response`; JSON inválido → `bad-response`; `AbortError` → `cancelled`. Mensagens nunca incluem a chave.
- **Teste de conexão:** envia uma mensagem curta ("Responda apenas: ok") e retorna `{ ok, message, model }`, sem gastar além de poucos tokens.
- **Chaves:** `context.secrets` com as chaves `openllm.apiKey.openai`, `openllm.apiKey.anthropic`, `openllm.apiKey.gemini`. `PublicSettings.secretStatus` indica presença. O webview nunca recebe a chave; ao salvar, envia a nova chave uma vez e a extensão grava no cofre e limpa o campo.

## 9. Comandos, árvore e painel

### 9.1 Comandos

| Comando | ID | Comportamento |
|---|---|---|
| Gerar Wiki da Pasta... | `openllm.generateWiki` | Recebe opcionalmente uma `vscode.Uri` de pasta (menu de contexto do Explorer). Sem argumento, abre `showOpenDialog` para escolher a pasta. Cria/reutiliza `<pasta>/<wikiFolderName>`, abre o painel, executa a ingestão e, ao terminar com sucesso, abre o grafo com o cartão de resultado final. Solicita provedor configurado: se o provedor falhar por falta de modelo/chave, mostra erro amigável com botão "Configurar Modelo de IA". |
| Abrir Wiki e Grafo | `openllm.openPanel` | Localiza a wiki atual (workspace/estado) ou pede uma pasta que contenha `openllm-wiki/.openllm/state.json`; abre o painel na aba Wiki. |
| Abrir Grafo | `openllm.openGraph` | Abre o painel na aba Grafo. |
| Perguntar à Wiki | `openllm.ask` | Abre o painel na aba Wiki com o painel de pergunta em foco (ou solicita uma pergunta via `showInputBox` se não houver painel). |
| Verificar Saúde (Lint) | `openllm.lint` | Executa o lint e exibe o relatório no painel. |
| Configurar Modelo de IA | `openllm.configure` | Abre o painel na aba Ajustes. |
| Atualizar Árvore e Grafo | `openllm.refresh` | Relê os arquivos, recalcula o grafo e atualiza árvore/painel. |
| (interno) `openllm.openPage` | — | Usado pela árvore lateral para abrir uma página específica no painel. |

### 9.2 Localização da wiki atual

- Prioridade: `workspaceState` (`openllm.currentKb`), se a pasta ainda existir; depois varredura das pastas do workspace procurando `openllm-wiki/.openllm/state.json` (ou o `wikiFolderName` configurado); se nada, `null`.
- `setContext('openllm.hasWiki', boolean)` é atualizado para menus e telas de boas-vindas.
- Ao gerar em uma pasta, a wiki atual passa a ser a recém-criada. O painel pode exibir qualquer wiki aberta; comandos usam a wiki atual.

### 9.3 Árvore lateral (`views.openllm.explorer`)

- Raiz: nome da wiki (descrição = pasta analisada). Grupos: Visão geral, Fontes (N), Entidades (N), Conceitos (N), Sínteses (N), Perguntas (N), Índice e Log. Filhos: páginas com `ThemeIcon` adequado e descrição = resumo curto (limite ~80 caracteres). Clicar abre a página no painel (`openllm.openPage`); itens têm `contextValue` e tooltip com caminho/resumo.
- Sem wiki: `viewsWelcome` já cobre; a árvore retorna vazio.
- Atualiza ao gerar, salvar consulta, lint, refresh e watcher de arquivos.

### 9.4 Painel webview (`OpenLlmPanel`)

- Um único `WebviewPanel` (`viewType: 'openllm.panel'`, título "OpenLLM Wiki", coluna ativa, `enableScripts: true`, `localResourceRoots: [media]`, `retainContextWhenHidden: true`).
- HTML com CSP e nonce (ver estudo, seção 5.3), `<div id="root">`, scripts `media/webview.js` e `media/webview.css`, `lang="pt-BR"`.
- Mantém estado: `currentKbPath`, `lastPagePath[tab]` (por wiki), `initialTab` (para `openGraph`/`configure`), resposta de consulta atual e `CancellationTokenSource` da execução.
- Ao receber `ready`, envia `init` com wiki/páginas/grafo/execução/resultado/settings/aba/página inicial/consulta atual.
- **Watcher:** `createFileSystemWatcher` para `wiki/**/*.md` e `.openllm/state.json` na pasta da wiki atual (recriado ao trocar de wiki); debounce 350 ms → recalcula páginas/grafo, persiste `graph.json`, envia `wikiUpdated`, atualiza árvore. Se a página aberta mudou, reenvia `page`.
- **Execução:** `iniciarExecucao(force)` cria `AbortController`, RunState inicial (running, stage scan, 0%, log inicial), envia `run` e chama `ingestWiki(...)`. Cada `onProgress` atualiza o RunState (máximo 60 entradas de log) e envia `run` ao webview. Em sucesso: atualiza KB/páginas/grafo, envia `run` (status done + result), árvore e notificação discreta `vscode.window.showInformationMessage` com resumo curto; em erro/cancelamento: status correspondente e mensagem amigável. `cancelRun` aciona `abort()`.
- **Mensagens recebidas do webview:** validação por `switch` de tipo; tratamento de erro por mensagem sem derrubar o painel (mostra `notice` de erro).
- **Abrir no editor:** `openInEditor { path? }` usa o caminho atual ou o informado, resolve dentro da raiz da wiki, valida que começa com `wiki/` ou é `schema.md`/`purpose.md`, e chama `vscode.window.showTextDocument(vscode.Uri.file(abs))`.
- **Abrir externo:** apenas `http:`/`https:`, via `vscode.env.openExternal`.
- **Abrir pasta da wiki:** `vscode.env.openExternal(vscode.Uri.file(kbPath))` ou `vscode.commands.executeCommand('revealFileInOS', uri)`.

## 10. Interface webview (dark neon profissional)

### 10.1 Identidade visual

- **Marca:** OPENLLM (wordmark em caixa alta, tracking leve) + selo "WIKI" + marca gráfica de nós conectados. Assinatura sutil: "Cérebro Studio" em texto pequeno no rodapé da barra lateral/ajustes e no splash vazio, nunca dominante.
- **Paleta (variáveis CSS):**
  - fundo `#0B0D17`; superfície `#111422`; superfície elevada `#161A2C`; linha `#242A45`;
  - texto `#E8EAF6`; secundário `#9AA3C7`; terciário `#6F789C`;
  - ciano neon `#22D3EE`; violeta `#8B5CF6`; magenta `#F472B6`; verde `#34D399`; âmbar `#FBBF24`; vermelho `#FB7185`.
  - Cores por tipo de página: visão geral `#FBBF24`; fonte `#34D399`; entidade `#A78BFA`; conceito `#22D3EE`; síntese `#F472B6`; pergunta `#60A5FA`; índice `#94A3B8`; log `#64748B`.
- **Tipografia:** pilha local `"Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, sans-serif`; código `"Cascadia Code", "Cascadia Mono", Consolas, monospace`. Sem fontes remotas.
- **Estilo:** superfícies escuras com bordas finas, raios 10–14 px, brilho neon controlado (gradiente ciano→violeta na linha superior, halos suaves em botões primários e hubs do grafo), sombras discretas, microtransições de 120–180 ms. Nada de gradientes berrantes no texto corrido.

### 10.2 Estrutura da tela

```
┌──────────────────────────────────────────────────────────────────────┐
│ [logo] OPENLLM WIKI   pasta: meu-projeto · 42 páginas [status IA]    │  barra superior (48–56 px)
├──────────────────────────────────────────────────────────────────────┤
│  Wiki     Grafo     Resultado     Ajustes                             │  abas
├──────────────────────────────────────────────────────────────────────┤
│  ┌─ sidebar 260px ─┐ ┌──────────── conteúdo ──────────────────────┐  │
│  │ busca nas páginas│ │  (Wiki) leitor markdown + backlinks       │  │
│  │ grupos + links   │ │  (Grafo) canvas em tela cheia + painel   │  │
│  │                  │ │  (Resultado) cards da última execução     │  │
│  │                  │ │  (Ajustes) provedor, modelo, chave        │  │
│  │ Cérebro Studio   │ │                                            │  │
│  └──────────────────┘ └────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
```

- **Barra superior:** marca à esquerda; nome da pasta analisada e contagem de páginas; pílula de status do modelo (provedor/modelo atuais; ponto verde = configurado, âmbar = atenção) clicável (abre Ajustes); botões de ícone "Perguntar" (abre a gaveta de pergunta na aba Wiki), "Reanalisar" (inicia execução incremental; vira "Cancelar" durante execução) e "Abrir no VS Code" (menu ou botão direto para o arquivo atual).
- **Abas:** `Wiki`, `Grafo`, `Resultado`, `Wikis`, `Ajustes`, com `role="tablist"`, setas esquerda/direita, `aria-selected`, foco visível. A aba ativa persiste no estado do webview.
- **Estado vazio (sem wiki):** cartão central com marca, frase "Sua pasta vira uma wiki viva.", explicação curta em 3 passos (escolher pasta → IA analisa com progresso → explorar wiki e grafo), botões "Gerar Wiki da Pasta" (envia `openTab`/`startRun`? como não há pasta, o ideal é a extensão abrir o seletor: adicionar mensagem `generateWiki` { type:'generateWiki' } no protocolo para acionar o comando `openllm.generateWiki`) e "Configurar Modelo de IA". Assinatura "Cérebro Studio" no rodapé.
  - **Nota de protocolo:** incluir `{ type: 'generateWiki' }` em `WebviewToExt` e tratar no painel chamando `vscode.commands.executeCommand('openllm.generateWiki')`.
- **Aba Wiki:** sidebar com campo de busca (filtra por título/resumo/tags, sem acento, com contagem), grupos colapsáveis (Visão geral, Fontes, Entidades, Conceitos, Sínteses, Perguntas, Índice e Log) e item ativo destacado. Conteúdo: cabeçalho da página (tipo em selo colorido, título, resumo, chips de fontes, botões "Editar no VS Code" e "Abrir arquivo"), corpo Markdown renderizado e, ao final, seção "Backlinks" com cartões clicáveis (ou "Nenhuma página aponta para esta ainda"). Links internos `[[...]]` viram botões/âncoras que enviam `openPage`; links externos `http(s)` enviam `openExternal`; âncoras de título funcionam com scroll suave (respeitando reduced motion). Um campo "Pergunte à sua wiki" permanece visível na página; o botão da barra superior também abre uma gaveta/modal com textarea, sugestões clicáveis (do último resultado), estado carregando com spinner, resposta renderizada com citações clicáveis, fontes consultadas e botão "Salvar na wiki" (que envia `saveAnswer` e mostra confirmação com link para a página salva).
- **Aba Wikis:** lista wikis encontradas e abertas, com busca por projeto/caminho/domínio, estado de disponibilidade e atividade de geração. Permite atualizar a lista, abrir uma wiki ou sua pasta e remover somente sua referência da biblioteca, sem apagar os arquivos.
- **Aba Grafo:** canvas ocupando toda a área, com controles flutuantes:
  - canto superior esquerdo: título "Grafo" + chips de contagem (páginas, conexões, órfãos);
  - canto superior direito: botões zoom in, zoom out, ajustar à tela (fit), e engrenagem que abre/fecha o painel de configurações à direita (largura ~300 px; em telas estreitas vira gaveta sobreposta);
  - canto inferior esquerdo: legenda por tipo com contagem e ponto colorido;
  - canto inferior direito: dica curta "Arraste para mover · roda para zoom · clique para abrir";
  - tooltip flutuante ao passar o mouse sobre um nó (título, tipo, resumo em até 2 linhas, "N conexões", "Clique para abrir");
  - painel de configurações com as seções **Filtros**, **Grupos**, **Exibição** e **Forças**, e botão "Restaurar padrões" no topo, exatamente no espírito do Obsidian:
    - Filtros: busca por título/resumo/tag; switches "Mostrar órfãos", e um por tipo de página (Visão geral, Fontes, Entidades, Conceitos, Sínteses, Perguntas) com contagem;
    - Grupos: lista de tipos com amostra de cor, nome e contagem (cores padrão da paleta; opcionalmente o usuário pode alterar a cor via `<input type="color">` e restaurar);
    - Exibição: "Setas" (mostrar direção nas arestas não mútuas), "Esmaecimento dos rótulos" (0–100), "Tamanho dos nós" (0,5–2,0), "Espessura dos links" (0,5–2,5);
    - Forças: "Força central" (0–1), "Repulsão" (0–600), "Força do link" (0–2), "Distância do link" (10–300); alterações aplicam ao vivo.
  - Persistência dos ajustes do grafo no estado do webview (`vscode.setState`), incluindo posição da câmera não obrigatória.
  - **Fallback sem Canvas/JS:** se o canvas falhar, exibir lista textual de conexões (páginas e links) em vez de tela vazia; sem JS, o webview mostra mensagem estática com instrução e a árvore nativa do VS Code continua funcionando.
- **Aba Resultado:**
  - Sem execução: estado vazio explicativo com botão "Reanalisar pasta".
  - Durante execução: stepper de etapas (Varredura → Fontes brutas → Análise por lotes → Síntese → Páginas → Grafo), barra de progresso com porcentagem, mensagem atual, contador de lotes (`3/8 · 2 do cache`), indicador de cancelar, e registro das últimas linhas (máx. 60, rolagem automática).
  - Concluído: cabeçalho "Wiki pronta" (ou "Wiki atualizada"), grade de métricas (arquivos incluídos/ignorados, páginas, entidades, conceitos, fontes, sínteses, conexões, órfãos, lotes do cache, tempo, modelo), "Conexões mais fortes" (top hubs com barra proporcional), "Principais descobertas" (key_findings), "Riscos e lacunas", "Perguntas abertas", avisos/limites (arquivos ignorados por motivo) e botões "Explorar grafo" e "Ler visão geral".
  - Erro/cancelado: cartão com mensagem amigável, dica de ação (ex.: "Configurar modelo") e botão "Tentar novamente".
- **Cartão de resultado final (overlay):** quando a execução transita de `running` para `done` com `result`, o webview muda automaticamente para a aba Grafo e mostra um cartão flutuante central (ou lateral em telas estreitas) com: selo "Wiki pronta", contagem de páginas/conexões/tempo, 3–4 descobertas principais, botões "Explorar o grafo" (fecha o cartão) e "Ver relatório completo" (fecha e abre a aba Resultado). Foco vai para o cartão, `Esc` fecha, foco retorna ao botão que abriu/ao canvas. O grafo aparece atrás do cartão. Em `prefers-reduced-motion`, o cartão aparece sem animação de escala.
- **Aba Ajustes:** 
  - cartão "Modelo de IA": seletor de provedor (4 opções com descrição curta), para `vscode-lm` um seletor/lista de modelos disponíveis + botão "Buscar modelos do VS Code"; para `openai`/`anthropic`/`gemini`, campos de URL base e modelo, botão "Buscar modelos" (lista clicável que preenche o modelo) e campo de senha para a chave com selo "Chave salva" / "Sem chave" e botão "Remover chave"; idioma de saída; botão "Salvar" e "Testar conexão" (salva e testa, mostrando resultado).
  - cartão "Controles da wiki": limites atuais (arquivos, bytes, caracteres, lote) como texto informativo, com nota para alterá-los nas Configurações do VS Code; botão "Abrir pasta da wiki"; botão "Abrir schema.md"; "Reanalisar" (conveniência); link "Configurações do VS Code" (`workbench.action.openSettings` com `@ext:${publisher}.${name}`? enviar mensagem `openSettings` { query: 'openllm' } — adicionar ao protocolo) e "Abrir no GitHub" não necessariamente.
  - cartão "Sobre": versão, explicação de uma frase do padrão LLM Wiki, crédito "OpenLLM Wiki · construído pelo Cérebro Studio".
  - Salvar: envia `saveSettings` com os campos alterados (somente chaves não vazias); a extensão responde `settings` atualizado; o campo de chave é limpo; mostrar toast "Configurações salvas".
- **Notificações/toasts:** canto inferior direito, `role="status"`, fecham em 3–4 s; erros com `role="alert"` e botão de fechar.
- **Acessibilidade:** navegação por teclado em todos os controles, foco visível (`:focus-visible`), `aria-label` em botões de ícone, contraste AA, `prefers-reduced-motion` desliga animações/transições e a "respiração" de nós, `aria-live="polite"` para progresso e toasts.
- **Responsividade:** testar 320, 360, 390, 768, 1024, 1280 e 1440 px de largura (a área do webview pode ser estreita mesmo em desktop). Sem rolagem horizontal; abaixo de ~760 px a sidebar da Wiki vira uma gaveta sobreposta controlada por botão "Páginas"; cartões e métricas empilham; abas continuam acessíveis; barra superior compacta (oculta texto do modelo, mantém ponto/ícone); painel de configurações do grafo ocupa ~100% da largura ou 320 px, com fechamento por botão/Esc; cartão de resultado ocupa quase toda a largura com rolagem interna.

## 11. Estrutura do repositório

```
openllm-wiki/
├── package.json / package-lock.json
├── tsconfig.json / esbuild.js
├── .vscodeignore / .gitignore / .vscode/
├── LICENSE / README.md / CHANGELOG.md / SECURITY.md
├── media/                    # ícones, banner, screenshots e artefatos do build webview (webview.js/css)
├── docs/                     # estudo, arquitetura, testes e imagens
├── src/
│   ├── extension.ts          # ativação e registro de comandos
│   ├── types.ts              # contratos compartilhados
│   ├── config.ts             # settings + SecretStorage
│   ├── panel.ts              # OpenLlmPanel (webview, mensagens, watcher, execução)
│   ├── tree.ts               # árvore lateral
│   ├── util/                 # slug, hash, tokens, glob, json, paths
│   ├── llm/                  # provedores e fábrica
│   ├── pipeline/             # scanner, rawStore, prompts, normalize, cache, writer, graph, retrieval, lint, ask, ingest
│   └── webview-src/          # UI: main, app, markdown, graph, styles
├── test/                     # testes unitários (Node)
├── integration/              # testes no VS Code real
└── scripts/                  # preview/screenshots/empacotamento
```

## 12. Testes e definição de pronto

- `npm run typecheck` sem erros; `npm run build` gera `out/extension.js`, `media/webview.js` e `media/webview.css`.
- **Unitários** (sem rede, sem VS Code): varredura e limites, domínios, extração/normalização de JSON (incluindo cercas de código e JSON inválido), prompts, mescla, geração de páginas/índice/log/frontmatter, wikilinks/grafo/backlinks, cache incremental, cancelamento, lint, retrieval, provedores com `fetch` falso, ingestão completa em pasta temporária com provedor falso (duas execuções: segunda reaproveita cache).
- **Integração no VS Code real**: ativação, comandos registrados, geração em pasta temporária com provedor falso, árvore lateral, abertura do painel, lint, consulta, ausência de erros no log; validar também que o `.vsix` instala e ativa.
- **Visual**: preview do webview em navegador (harness local) com Playwright em 360×800, 768×1024 e 1440×900, capturando grafo, wiki, resultado e ajustes; sem rolagem horizontal, sem sobreposição, foco visível; checar `prefers-reduced-motion`.
- **Revisão**: checklist de segurança (CSP, chaves, caminhos, HTML), UX, acessibilidade, empacotamento e Marketplace sem bloqueantes.
- **GitHub**: repositório público, README completo, licença MIT, CI verde, release `v0.1.0` com `.vsix`, commits com autoria do dono e sem trailer de coautoria.

## 13. Limitações conhecidas da v0.1.0 e roadmap

- Leitura de PDFs, DOCX, planilhas e imagens não faz parte da v0.1.0 (apenas arquivos textuais de código, documentos, configuração e dados). Roadmap: extratores opcionais.
- Sem busca vetorial/embeddings: a consulta usa relevância lexical + grau no grafo, adequada à escala moderada do padrão.
- Sem publicação no VS Code Marketplace nesta versão (a extensão é distribuída como `.vsix` na release do GitHub).
- Sem cálculo de comunidades (Louvain) no grafo; cores por tipo de página.
- `summary` de páginas geradas é obrigatório no JSON do modelo; se um item vier sem resumo, usa-se a primeira frase da descrição.
