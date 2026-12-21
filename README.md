<p align="center">
  <img src="media/icon.png" alt="Ícone do OpenLLM Wiki" width="112" />
</p>

<h1 align="center">OpenLLM Wiki · LLM Wiki &amp; Grafo</h1>

<p align="center">
  <strong>Sua pasta vira uma wiki viva.</strong><br />
  Transforme qualquer pasta em uma wiki em Markdown gerada por IA, com leitor integrado e grafo de conexões no estilo Obsidian, direto no VS Code.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licen%C3%A7a-MIT-22c55e?style=flat-square" alt="Licença MIT" /></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/vers%C3%A3o-0.4.0-38bdf8?style=flat-square" alt="Versão 0.4.0" /></a>
  <img src="https://img.shields.io/badge/VS%20Code-%5E1.95-007ACC?style=flat-square&logo=visualstudiocode&logoColor=white" alt="VS Code 1.95 ou superior" />
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.7" />
  <img src="https://img.shields.io/badge/distribui%C3%A7%C3%A3o-.vsix-8b5cf6?style=flat-square" alt="Distribuição em .vsix" />
</p>

| | |
| --- | --- |
| **Extensão** | `cerebro-studio.openllm-wiki` |
| **Versão** | 0.4.0 |
| **VS Code** | 1.95 ou superior |
| **Licença** | MIT |
| **Provedores de IA** | Modelos do VS Code, OpenAI-compatível, Anthropic e Gemini |
| **Autor** | Gomes |
| **Construído por** | Cérebro Studio |

## Índice

- [O que é o OpenLLM Wiki](#o-que-é-o-openllm-wiki)
- [Propósito: por que ele existe](#propósito-por-que-ele-existe)
- [Capturas de tela](#capturas-de-tela)
- [Como funciona](#como-funciona)
- [Recursos](#recursos)
- [Requisitos](#requisitos)
- [Instalação](#instalação)
- [Primeiros passos](#primeiros-passos)
- [Comandos](#comandos)
- [Configurações](#configurações)
- [Provedores de IA](#provedores-de-ia)
- [Privacidade, custos e segurança](#privacidade-custos-e-segurança)
- [Estrutura da wiki gerada](#estrutura-da-wiki-gerada)
- [Idioma](#idioma)
- [Atalhos de teclado](#atalhos-de-teclado)
- [Boas práticas com git](#boas-práticas-com-git)
- [Solução de problemas](#solução-de-problemas)
- [Limitações conhecidas da v0.4.0](#limitações-conhecidas-da-v040)
- [Desenvolvimento e testes](#desenvolvimento-e-testes)
- [Documentação](#documentação)
- [Licença e créditos](#licença-e-créditos)

---

## O que é o OpenLLM Wiki

O **OpenLLM Wiki** é uma extensão para o Visual Studio Code que lê os arquivos de uma pasta escolhida (um sistema em código, uma coleção de documentos ou qualquer conjunto de arquivos de texto), usa um modelo de IA para entender o conteúdo e **escreve uma wiki em Markdown** dentro dessa pasta, na subpasta `openllm-wiki/`.

A wiki não é um chat nem uma resposta solta: é um conjunto de arquivos que você pode abrir, editar, versionar e ler em qualquer editor. Cada página tem resumo, fontes, links `[[wikilinks]]` e um lugar no grafo de conexões. A pasta original não é modificada: tudo o que o OpenLLM Wiki cria fica dentro de `openllm-wiki/`.

Ele segue o padrão **LLM Wiki** proposto por Andrej Karpathy: em vez de o modelo reler documentos brutos a cada pergunta (como em RAG), o conhecimento é **compilado e mantido** em páginas interligadas, que ficam mais ricas a cada fonte analisada e a cada resposta arquivada.

## Propósito: por que ele existe

- **Entender rápido o que já existe.** Ao abrir um projeto desconhecido, em vez de ler dezenas de arquivos, você recebe uma visão geral, módulos, conceitos, decisões, riscos e perguntas em aberto já organizados e ligados às fontes.
- **Acumular conhecimento em vez de recomeçar.** A wiki fica persistente no seu disco. Quando os arquivos mudam, só os trechos alterados são reenviados ao modelo, graças ao cache por hash SHA-256.
- **Perguntar com rastreabilidade.** A consulta responde usando as páginas da wiki, mostra as fontes consultadas e permite **salvar a resposta de volta** na wiki como uma nova página.
- **Gerenciar várias wikis.** A biblioteca permite buscar projetos, atualizar a lista e remover uma referência sem apagar os arquivos; pastas ausentes ou inválidas são identificadas.
- **Enxergar a forma do conhecimento.** O grafo no estilo Obsidian mostra quais páginas são centrais, quais estão conectadas e quais estão órfãs, com filtros, grupos, cores e forças ajustáveis.
- **Revisar a saúde da wiki sem gastar tokens.** O lint aponta páginas órfãs, links quebrados, páginas sem fontes e contradições registradas, gera um relatório e registra tudo no log.

**Para quem:** pessoas desenvolvedoras entrando em um código novo, equipes que querem documentar decisões de arquitetura, pesquisadores e estudantes que juntam artigos e notas, e qualquer pessoa que precise transformar uma pasta bagunçada em conhecimento navegável.

> O conteúdo gerado é produzido por IA e pode conter erros ou omissões. As páginas indicam as fontes; confira antes de compartilhar ou decidir com base nelas.

## Capturas de tela

As imagens abaixo foram produzidas com o harness de pré-visualização da interface (`scripts/preview/`), com dados de demonstração ("Pulse CRM"). A interface é responsiva de 320 px a 1440 px de largura.

| | |
| --- | --- |
| ![Tela inicial sem wiki](media/screenshots/onboarding-1440.png) **Tela inicial:** três passos para começar | ![Aba Wiki](media/screenshots/wiki-1440.png) **Aba Wiki:** leitor, busca, grupos e backlinks |
| ![Aba Grafo](media/screenshots/graph-1440.png) **Aba Grafo:** conexões coloridas por tipo, zoom e ajuste de forças | ![Aba Resultado](media/screenshots/result-1440.png) **Aba Resultado:** métricas, descobertas, riscos e perguntas abertas |
| ![Perguntar à Wiki](media/screenshots/ask-1440.png) **Perguntar à Wiki:** resposta com fontes consultadas e botão "Salvar na wiki" | ![Aba Ajustes](media/screenshots/settings-1440.png) **Aba Ajustes:** provedor, modelo, chave no cofre do VS Code e idioma |
| ![Configurações do grafo](media/screenshots/graph-settings-1440.png) **Configurações do grafo:** filtros, grupos, exibição e forças | ![Tela estreita](media/screenshots/mobile-graph-390.png) **Mesmo painel em 390 px de largura** |

Mais capturas (mobile 320/390 px, estados de execução, lint e grafo em lista) ficam em [`media/screenshots/`](media/screenshots).

## Como funciona

```
sua pasta/                                   nada aqui é alterado
   │
   │  1. Varredura         escolhe arquivos de texto por prioridade; ignora pastas de build,
   │                       binários, lockfiles, minificados, segredos e padrões de openllm.excludeGlobs
   │  2. Fontes brutas     copia o texto de cada arquivo para openllm-wiki/raw/sources/ e anota
   │                       o hash SHA-256 no raw/manifest.json
   │  3. Análise em lotes  a IA lê lotes de até openllm.batchChars caracteres e devolve resumo,
   │                       pontos-chave, tabelas de dados, entidades, conceitos, relações e contradições (JSON)
   │  4. Mescla            o código (não a IA) funde entidades e conceitos por slug e
   │                       deduplica relações, contradições e perguntas
   │  5. Síntese           1 chamada à IA lê um digest da mescla e escreve overview.md,
   │                       temas, descobertas, riscos, perguntas e perguntas sugeridas
   │  6. Páginas           o código escreve as páginas com frontmatter YAML, valida os
   │                       [[wikilinks]] gerados e monta index.md e log.md
   │  7. Grafo             o código lê os wikilinks de todas as páginas e gera .openllm/graph.json
   ▼
openllm-wiki/
   purpose.md · schema.md · raw/ · wiki/ · .openllm/
```

1. **Varredura determinística.** O código decide o que ler (código, documentos, configuração e dados textuais), o que ignorar e em que ordem. O domínio é detectado automaticamente: `software` (código ≥ 25%), `documents` (documentação ≥ 50%) ou `general`.
2. **Camada bruta imutável.** `raw/` guarda um retrato textual de cada arquivo incluído e o manifesto com hash, tamanho e grupo. É a fonte da verdade para auditoria.
3. **IA para entender e sintetizar; código para montar.** O modelo analisa lotes e escreve a síntese. A montagem das páginas, do índice, do log, do grafo e do lint é feita por código testável, então a estrutura não depende do humor do modelo.
4. **Cache por hash.** Cada lote tem uma chave SHA-256 (versão do prompt + modelo + idioma + caminhos e hashes dos arquivos). Se os arquivos e o modelo não mudaram, **nada é enviado à IA**: a wiki é reaproveitada do cache. Em mudanças parciais, só os lotes alterados vão ao modelo e a síntese é refeita.
5. **Cancelamento seguro.** Ao cancelar, a execução para, o status vira "cancelada", as páginas existentes são preservadas e os lotes já concluídos continuam no cache.

## Recursos

- **Wiki em Markdown puro.** `overview.md`, uma página por fonte, páginas de entidades e conceitos, temas de síntese e respostas salvas. Tudo com frontmatter YAML e `[[wikilinks]]`, portátil para GitHub, Obsidian ou qualquer editor.
- **Leitor integrado (aba Wiki).** Busca sem acento por título, resumo e tags, grupos colapsáveis, cabeçalho com tipo, fontes e datas, corpo renderizado, backlinks clicáveis e botões "Editar no VS Code" e "Ver no grafo". "Ver no grafo" abre o grafo com a página em destaque ("Você está aqui"): o nó pulsa, as conexões diretas ficam acesas e o restante é esmaecido. O cartão do destaque permite voltar à página, recentralizar ou remover o destaque (`Esc`).
- **Wiki aberta sempre visível.** No topo do painel, o nome da wiki analisada é clicável e leva à visão geral. Ao lado ficam **Trocar** (biblioteca de wikis, para abrir outra ou analisar uma nova pasta) e **Fechar wiki**.
- **Retorno visual em todas as ações.** Ações que exigem espera mostram uma pílula de progresso no topo, com o tempo decorrido, e o botão acionado indica que está carregando. Os resultados aparecem em avisos destacados de sucesso, erro ou atenção.
- **Grafo de conexões (aba Grafo).** Canvas com zoom, arrastar, ajustar à tela, busca, filtros por tipo (incluindo "mostrar órfãos"), cores por grupo, setas para relações de mão única, esmaecimento de rótulos, tamanho dos nós, espessura dos links e forças físicas ajustáveis ao vivo. As preferências ficam guardadas no estado do painel. Páginas `index.md` e `log.md` não entram no grafo.
- **Resultado de cada execução (aba Resultado).** Progresso por etapa com porcentagem, lotes analisados e do cache, cancelar, métricas finais, conexões mais fortes (top hubs), principais descobertas, riscos e lacunas, perguntas abertas, limites e arquivos ignorados por motivo. Ao terminar, um cartão com o resumo aparece sobre o grafo.
- **Perguntar à Wiki.** A consulta seleciona até 8 páginas relevantes (relevância lexical + grau no grafo), responde no idioma configurado e cita as fontes.
- **Busca nos arquivos do projeto.** Quando a wiki não cobre a pergunta, o botão **Buscar nos arquivos do projeto** (com confirmação) lê os arquivos da pasta de origem, ou os retratos de `raw/sources/`, e responde com evidências `arquivo:linha`. Nada é executado.
- **Integrar na wiki.** Uma resposta útil é incorporada **nas páginas certas**: seções novas ou ampliadas nas páginas consultadas e nas que já citam os arquivos das evidências e, se preciso, uma página de entidade, conceito ou síntese ligada a elas. Antes de gravar, o painel mostra um diff para aprovar ou rejeitar. **Salvar como consulta** continua disponível e cria uma página em `wiki/queries/`.
- **Versões da wiki (aba Grafo).** **Salvar versão** registra o estado atual como 0.0.1, 0.0.2 e assim por diante. A barra de versões permite navegar entre elas, comparar uma versão com outra ou com o estado atual e destacar no grafo páginas e conexões adicionadas (verde), removidas (vermelho tracejado) e alteradas (âmbar). Também é possível ver o diff textual e restaurar uma versão, com backup automático do estado atual. Antes de aplicar uma atualização das fontes ou integrar uma resposta, a extensão salva uma versão automaticamente.
- **Lint sem IA.** Relatório em `.openllm/lint.md` com órfãos, links quebrados, páginas sem fontes, contradições registradas e perguntas sugeridas; tambem anexa uma entrada ao log. Não consome tokens.
- **Revisão antes da ingestão.** Antes de qualquer chamada ao modelo, confira a lista e a prévia dos arquivos. Na atualização automática, somente fontes alteradas e fontes a até 2 conexões no grafo aparecem na seleção; você pode desmarcar qualquer uma. Apenas as selecionadas são analisadas, e lotes inalterados podem usar o cache.
- **Proposta revisável antes de gravar.** Quando as fontes mudam, o painel mostra um alerta neon, prepara uma proposta em área temporária e exibe um diff no estilo da extensão. A wiki atual só muda depois de **Aplicar**; você também pode **Editar antes de aplicar** ou **Rejeitar**.
- **Revisão semântica opcional.** Uma ação separada do lint envia páginas da wiki e caminhos do manifesto ao modelo configurado; não envia os snapshots `raw/`. Sugere possíveis trechos desatualizados ou lacunas, com referências a páginas e fontes. O relatório fica em `.openllm/semantic-review.md` e no log. São hipóteses para conferência humana, não validação factual.
- **Árvore nativa na barra lateral.** Ícone próprio do OpenLLM Wiki na barra de atividades, com grupos por tipo e abertura de páginas com um clique. Sem wiki, mostra a tela de boas-vindas com os botões para gerar ou configurar.
- **Quatro provedores de IA.** Modelos do próprio VS Code (`vscode.lm`), qualquer endpoint compatível com OpenAI (OpenAI, OpenRouter, Groq, DeepSeek, Ollama, LM Studio...), Anthropic e Google Gemini.
- **Incremental e offline-friendly.** Cache local por hash, suporte a modelos locais sem chave, nenhuma telemetria e nenhuma dependência de servidor da Cérebro Studio.
- **Interface dark neon, acessível e responsiva.** Navegação por teclado, `prefers-reduced-motion`, contraste AA e layout de 320 px a 1440 px, com fallback em lista se o canvas do grafo falhar.

## Requisitos

- **VS Code 1.95.0 ou superior.** A extensão foi declarada para `^1.95.0`.
- **Um provedor de IA configurado**, entre as quatro opções:
  - modelos disponíveis no VS Code (por exemplo, Copilot Chat conectado ou outra extensão que exponha a Language Model API);
  - endpoint compatível com OpenAI (na nuvem ou local, como Ollama e LM Studio);
  - chave da Anthropic;
  - chave do Google Gemini.
- **Conexão de rede** apenas para provedores remotos. Ollama e LM Studio rodam na sua máquina.
- Para usar a extensão não é preciso instalar Node.js nem ferramentas de build. Isso só é necessário para desenvolver ou empacotar.

## Instalação

### Opção 1: arquivo `.vsix` da v0.4.0

1. Baixe [OpenLLM Wiki 0.4.0 (.vsix)](https://github.com/Gomes-desenv/openllm-wiki/releases/download/v0.4.0/openllm-wiki-0.4.0.vsix). No repositório, o arquivo fica em `baixei-aqui/openllm-wiki-0.4.0.vsix`.
2. No VS Code, abra a aba **Extensões**, clique em `...` (canto superior direito) e escolha **Install from VSIX...**. Ou use o terminal:

```bash
code --install-extension "caminho/para/openllm-wiki-0.4.0.vsix"
```

3. Confie na pasta ou no workspace ao abrir (veja abaixo).

### Opção 2: a partir do código-fonte

```bash
git clone https://github.com/Gomes-desenv/openllm-wiki.git
cd openllm-wiki
npm install
npm run build
```

Depois, abra a pasta do projeto no VS Code e pressione `F5` para iniciar uma janela de desenvolvimento, ou gere o `.vsix` com `npm run package` e instale como na opção 1.

### Opção 3: VS Code Marketplace

A publicação no Marketplace não faz parte da v0.4.0; a distribuição do pacote é pelo arquivo `.vsix`.

### Confiança no workspace (Restricted Mode)

O OpenLLM Wiki **funciona em workspaces não confiáveis (Restricted Mode)**: não executa código do projeto, não instala nada e só lê ou escreve quando você inicia um comando. Chamadas ao provedor só acontecem após ações suas, como Gerar, Reanalisar, Perguntar, Revisar semanticamente, Testar conexão ou Buscar modelos. Ainda assim, gere wikis apenas de pastas confiáveis: o conteúdo dos arquivos incluídos é enviado ao provedor escolhido e copiado para `raw/sources/`.

## Primeiros passos

### 1. Configure o modelo de IA

1. Abra a paleta de comandos (`Ctrl+Shift+P`) e rode **OpenLLM Wiki: Configurar Modelo de IA**, ou clique em **Configurar Modelo de IA** na tela inicial do painel ou na barra lateral.
2. Na aba **Ajustes**, escolha o provedor:
   - **VS Code:** usa um modelo conectado ao VS Code; clique em **Buscar modelos do VS Code** e escolha um.
   - **OpenAI-compatível:** informe a URL base (padrão `https://api.openai.com/v1`), o modelo (use **Buscar modelos** para listar) e a chave de API. Em URLs locais (`localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]`) a chave é opcional.
   - **Anthropic:** informe o modelo Claude e a chave da API.
   - **Google Gemini:** informe o modelo Gemini e a chave da API.
3. Cole a chave no campo **Chave de API**. Ela é gravada no **cofre seguro do VS Code** (SecretStorage) e o campo é limpo; depois disso a tela mostra apenas "Chave salva". Para trocar, informe outra; para apagar, use **Remover chave**.
4. Clique em **Salvar**. Use **Testar conexão** para enviar uma mensagem curta ao modelo e confirmar que ele responde.
5. Escolha o **Idioma das páginas e respostas** e, se quiser, a **Criatividade (temperatura)**.

### 2. Gere a wiki de uma pasta

Você pode iniciar de três jeitos:

- clique no ícone do **OpenLLM Wiki** na barra de atividades e depois em **Gerar Wiki de uma Pasta**;
- na paleta de comandos, rode **OpenLLM Wiki: Gerar Wiki da Pasta...**;
- no Explorador de Arquivos, clique com o botão direito em uma pasta e escolha **Gerar Wiki da Pasta...**.

Escolha a pasta. A extensão cria `<pasta>/openllm-wiki/`, abre o painel e começa a execução. Acompanhe na aba **Resultado**; para interromper, use **Cancelar** (no topo) ou o botão de cancelar do progresso. Ao terminar com sucesso, o grafo aparece com um cartão de resumo da wiki pronta.

> **Atenção aos tokens:** a v0.4.0 não exibe uma prévia de custo. A primeira execução chama o provedor somente depois da seleção e confirmação das fontes. Veja [Privacidade, custos e segurança](#privacidade-custos-e-segurança) para estimar o consumo e limitar os custos.

### 3. Explore

- **Wiki:** leia a visão geral, navegue pelos grupos, use a busca e clique nos links e backlinks.
- **Grafo:** arraste para mover, use a roda para zoom, clique em um nó para abrir a página e abra a engrenagem para filtrar tipos, trocar cores e ajustar forças.
- **Resultado:** releia as métricas, descobertas, riscos e perguntas da última execução.
- **Ajustes:** troque de provedor ou modelo quando quiser.

### 4. Pergunte à wiki e arquive boas respostas

Use **Perguntar à Wiki** (botão no topo do painel, ícone na barra lateral ou comando na paleta). Digite a pergunta e envie com `Ctrl+Enter` (ou pelo botão **Perguntar**). A resposta cita páginas com `[[Título]]` clicáveis e lista as fontes consultadas. Se a wiki não tiver a informação, clique em **Buscar nos arquivos do projeto** e confirme: a resposta passa a citar trechos `arquivo:linha`. Se a resposta for útil, clique em **Integrar na wiki**. O modelo propõe onde incluí-la; você revisa o diff e aplica. Uma versão da wiki é salva antes da alteração. Também é possível usar **Salvar como consulta** para arquivar a resposta em `wiki/queries/`.

> Páginas que receberam uma integração passam a contar como editadas. Por isso, a reanálise as **preserva** e não as reescreve automaticamente.

### 5. Reanalise quando algo mudar

Clique em **Reanalisar** no topo do painel (ou rode **OpenLLM Wiki: Gerar Wiki da Pasta...** de novo na mesma pasta). A extensão compara os hashes dos arquivos:

- **nada mudou:** nenhuma chamada à IA é feita; as páginas são reaproveitadas e o resultado marca "reaproveitada do cache";
- **algo mudou:** um alerta neon avisa as fontes alteradas. Após sua confirmação, a extensão monta uma proposta com diff e pede decisão antes de gravar;
- **quer começar do zero:** na aba Resultado, use **Regerar tudo** (ignora o cache e chama o modelo para todos os lotes).

Uma proposta pendente, incluindo edições feitas nela, é preservada ao trocar de wiki ou reiniciar o VS Code. Ao reabrir, a extensão compara as fontes locais com o manifesto sem chamar IA. Se a wiki ou as fontes mudaram depois da prévia, a aplicação é bloqueada para evitar sobrescrever alterações.

Na atualização revisável, fontes não selecionadas, seus retratos e suas páginas são preservados; alterações e remoções ainda não analisadas permanecem pendentes. A visão geral, os temas e as páginas compartilhadas também são preservados, pois um resumo parcial poderia apagar informações de outras fontes. Use **Reanalisar** para reconstruí-los a partir do conjunto completo. Páginas ou índice editados manualmente não são sobrescritos; se o índice tiver sido editado, novas páginas podem precisar ser adicionadas a ele manualmente.

Se duas fontes tiverem caminhos que diferem apenas em maiúsculas e minúsculas, a atualização parcial é bloqueada para evitar confusão entre elas.

Se o processo da extensão for interrompido durante a aplicação, ao reabrir a wiki a extensão tenta restaurar a versão anterior e mantém a proposta e cópias de segurança em uma pasta `.openllm-recovered-*`. Se a aplicação já havia terminado, a versão aplicada é mantida e a cópia da proposta é marcada como concluída. A recuperação bloqueia arquivos alterados ou registros não reconhecidos e informa onde estão as cópias para revisão manual. Se a própria recuperação for interrompida, ela também exige revisão manual; não apague essas pastas antes de conferir os arquivos.

Feche outras janelas ou programas que possam editar a mesma wiki durante a aplicação ou a recuperação. Edições simultâneas por programas externos não podem ser protegidas integralmente; a recuperação não garante proteção contra queda de energia ou falha do disco.

Por segurança, a preparação e a aplicação de propostas recusam links simbólicos nas pastas e arquivos gerenciados da wiki. A gravação dos retratos também verifica o destino real e recusa links nos caminhos usados.

### 6. Verifique a saúde da wiki (lint)

Rode **OpenLLM Wiki: Verificar Saúde da Wiki (Lint)**. O relatório fica em `.openllm/lint.md`, aparece no painel e uma entrada é anexada ao `log.md`. O lint não chama a IA.

## Comandos

Todos os comandos ficam na categoria **OpenLLM Wiki** da paleta de comandos e têm ícones na barra de título da view "Wiki" (na barra lateral).

| Comando | ID | O que faz |
| --- | --- | --- |
| **OpenLLM Wiki: Gerar Wiki da Pasta...** | `openllm.generateWiki` | Recebe opcionalmente a pasta pelo menu de contexto do Explorador; sem argumento, abre o seletor de pasta. Cria/reutiliza `<pasta>/openllm-wiki/`, abre o painel e executa a ingestão. |
| **OpenLLM Wiki: Abrir Wiki e Grafo** | `openllm.openPanel` | Localiza a wiki atual do workspace (ou pede a pasta que contém a wiki) e abre o painel na aba Wiki. |
| **OpenLLM Wiki: Abrir Grafo** | `openllm.openGraph` | Abre o painel na aba Grafo. |
| **OpenLLM Wiki: Perguntar à Wiki** | `openllm.ask` | Abre a gaveta de pergunta na aba Wiki; sem painel aberto, pede a pergunta em uma caixa de entrada. |
| **OpenLLM Wiki: Verificar Saúde da Wiki (Lint)** | `openllm.lint` | Gera o relatório de saúde em `.openllm/lint.md`, anexa ao log e exibe no painel. |
| **OpenLLM Wiki: Configurar Modelo de IA** | `openllm.configure` | Abre o painel na aba Ajustes. |
| **OpenLLM Wiki: Atualizar Árvore e Grafo** | `openllm.refresh` | Relê os arquivos, recalcula o grafo e atualiza a árvore e o painel. |
| (interno) `openllm.openPage` | `openllm.openPage` | Usado pela árvore lateral para abrir uma página no painel. |

Na barra lateral, **Perguntar** e **Lint** só aparecem quando há uma wiki pronta no workspace (`openllm.hasWiki`); na paleta de comandos, **Atualizar Árvore e Grafo** também fica oculto enquanto não há wiki.

**Compatibilidade:** os comandos e configurações internas continuam com o prefixo `openllm.*`, e a pasta padrão de wikis continua sendo `openllm-wiki` para encontrar projetos e wikis existentes.

## Configurações

Todas as configurações usam o prefixo `openllm.`. As de provedor e modelo são de **máquina** (salvas nas configurações de usuário). As de idioma e limites são de **janela**: quando há um workspace aberto, o painel Ajustes as salva no workspace; sem workspace, nas configurações de usuário. Você também pode editá-las em **Configurações do VS Code** (`Ctrl+,`) procurando por `openllm`.

| Configuração | Padrão | Escopo | Descrição |
| --- | --- | --- | --- |
| `openllm.provider` | `vscode-lm` | máquina | Provedor de IA: `vscode-lm`, `openai`, `anthropic` ou `gemini`. |
| `openllm.vscodeModel` | vazio | máquina | Modelo do VS Code no formato `vendor/id` (ex.: `copilot/gpt-4o`). Vazio escolhe o primeiro modelo disponível. |
| `openllm.openai.baseUrl` | `https://api.openai.com/v1` | máquina | URL base do endpoint compatível com OpenAI (ex.: `http://localhost:11434/v1` para Ollama). |
| `openllm.openai.model` | vazio | máquina | Nome do modelo no endpoint compatível com OpenAI. |
| `openllm.anthropic.baseUrl` | `https://api.anthropic.com` | máquina | URL base da API da Anthropic. |
| `openllm.anthropic.model` | vazio | máquina | Nome do modelo Claude. |
| `openllm.gemini.baseUrl` | `https://generativelanguage.googleapis.com/v1beta` | máquina | URL base da API do Google Gemini. |
| `openllm.gemini.model` | vazio | máquina | Nome do modelo Gemini. |
| `openllm.outputLanguage` | `pt-BR` | janela | Idioma das páginas, resumos, respostas e perguntas sugeridas: `pt-BR`, `en` ou `es`. |
| `openllm.temperature` | `0.2` | janela | Criatividade do modelo, de 0 (mais preciso e estável) a 1 (mais criativo). |
| `openllm.maxOutputTokens` | `4096` | janela | Limite de tokens de saída por chamada ao modelo (256 a 64000). |
| `openllm.maxFiles` | `300` | janela | Número máximo de arquivos incluídos na análise por execução (1 a 2000). |
| `openllm.maxFileBytes` | `524288` | janela | Tamanho máximo, em bytes, de cada arquivo lido; arquivos maiores são ignorados (mínimo 4096). |
| `openllm.maxFileChars` | `24000` | janela | Máximo de caracteres de cada arquivo enviado ao modelo (arquivos maiores são truncados). |
| `openllm.maxTotalChars` | `1200000` | janela | Orçamento total de caracteres de conteúdo enviados ao modelo por execução. |
| `openllm.batchChars` | `48000` | janela | Tamanho aproximado de cada lote de arquivos analisado pelo modelo. |
| `openllm.excludeGlobs` | `[]` | janela | Padrões glob adicionais de arquivos ou pastas a ignorar (ex.: `**/*.snap`, `docs/legacy/**`, `**/.env`). |
| `openllm.wikiFolderName` | `openllm-wiki` | janela | Nome da pasta criada dentro da pasta selecionada para guardar a wiki. Não pode conter `/ \ : * ? " < > |`. |

**Sobre a chave de API:** ela **não** é uma configuração. Nunca coloque a chave em `settings.json` nem em arquivos do projeto; use o campo "Chave de API" da aba Ajustes ou o comando **Configurar Modelo de IA**. A chave fica somente no cofre seguro do VS Code (SecretStorage).

## Provedores de IA

| Provedor (`openllm.provider`) | O que precisa | Onde a chave fica | Padrão |
| --- | --- | --- | --- |
| `vscode-lm` | Um modelo disponível no VS Code (Language Model API), por exemplo Copilot Chat conectado. | Gerenciada pelo próprio VS Code e pela extensão que fornece o modelo. | Escolhe o primeiro modelo disponível ou `openllm.vscodeModel`. |
| `openai` | URL base, nome do modelo e, para provedores remotos, chave de API. Em `localhost`, `127.0.0.1`, `0.0.0.0` ou `[::1]` a chave é opcional. | SecretStorage (`openllm.apiKey.openai`). | `https://api.openai.com/v1`; funciona com OpenAI, OpenRouter, Groq, DeepSeek, Ollama, LM Studio e outros. |
| `anthropic` | Nome do modelo Claude e chave. | SecretStorage (`openllm.apiKey.anthropic`). | `https://api.anthropic.com`. |
| `gemini` | Nome do modelo Gemini e chave. | SecretStorage (`openllm.apiKey.gemini`). | `https://generativelanguage.googleapis.com/v1beta`. |

- **Buscar modelos** consulta o endpoint do provedor selecionado e lista os modelos disponíveis para clicar e preencher o campo.
- **Testar conexão** envia uma mensagem curta ("Responda apenas: ok") e mostra o resultado; salve antes de testar.
- **Botão "Configurar Modelo de IA" nos erros:** se a geração falhar por falta de modelo, chave inválida ou cota, a notificação oferece esse atalho.
- **Erros comuns:** 401/403 viram aviso de autenticação; 429 vira limite de uso; falhas de rede ou 5xx viram erro de conexão; JSON inválido do modelo é tentado de novo uma vez e, se persistir, a execução para com uma mensagem clara. As mensagens nunca incluem a chave.

### Exemplos de configuração local

**Ollama** (na aba Ajustes ou em `settings.json` de usuário, sem chave):

```json
{
  "openllm.provider": "openai",
  "openllm.openai.baseUrl": "http://localhost:11434/v1",
  "openllm.openai.model": "llama3.1"
}
```

**LM Studio** (o servidor local costuma usar a porta 1234):

```json
{
  "openllm.provider": "openai",
  "openllm.openai.baseUrl": "http://localhost:1234/v1",
  "openllm.openai.model": "nome-do-modelo-carregado"
}
```

## Privacidade, custos e segurança

> **Atualização de segurança:** a v0.3.0 podia seguir links simbólicos em caminhos gerenciados da wiki. Use a v0.3.1 ou mais recente, que recusa esses links antes de gravar.

### O que sai do seu computador

O OpenLLM Wiki **não tem servidor próprio, não coleta telemetria e não envia dados para a Cérebro Studio**. As únicas requisições de rede são feitas diretamente do seu VS Code para o provedor de IA que você configurou (`baseUrl`), usando a sua chave.

O que é enviado ao provedor:

- **Análise em lotes:** as instruções do sistema (domínio, idioma, regras de formato) e, para cada lote, os caminhos relativos e o conteúdo textual dos arquivos incluídos, delimitados por `=== ARQUIVO [F1]: caminho ===`. Cada arquivo entra com no máximo `openllm.maxFileChars` caracteres (padrão 24.000); acima disso é truncado e o prompt avisa `[conteúdo truncado]`.
- **Síntese:** o digest compacto da mescla (resumos, entidades, conceitos e relações, limitado a cerca de 60.000 caracteres) e as instruções de síntese.
- **Consulta:** a sua pergunta e o conteúdo de até 8 páginas selecionadas da wiki (cerca de 28.000 caracteres de contexto).
- **Revisão semântica opcional:** até 36 páginas da wiki (corpos limitados a 1.400 caracteres por página e 34.000 caracteres de contexto no total) e até 240 caminhos relativos do manifesto. Os snapshots de texto em `raw/sources/` não são lidos nem enviados por essa ação.
- **Teste de conexão e busca de modelos:** uma mensagem curta ("Responda apenas: ok") ou a listagem de modelos do endpoint.
- **Reparo de JSON:** se um lote voltar sem JSON válido, o texto inválido é reenviado uma vez pedindo correção.

O que **não** é enviado: chaves de API, configurações, estado do VS Code, histórico de outros projetos, arquivos fora da pasta escolhida e arquivos ignorados pela varredura. A revisão semântica envia texto limitado das páginas da wiki e caminhos de fontes, não os snapshots em `raw/sources/`. O provedor escolhido pode reter os dados conforme a política de privacidade dele; consulte essa política.

### O que fica local

Tudo o mais fica na sua máquina: `raw/` (retratos textuais das fontes e `manifest.json`), `wiki/` (páginas Markdown), `.openllm/` (`state.json`, `graph.json`, `lint.md` e o cache de lotes e síntese), árvore lateral, grafo e relatórios. A pasta original não é alterada; a extensão só cria e mantém a subpasta `openllm-wiki/`.

### Antes de gerar: proteja segredos

- **Arquivos de segredo comuns são ignorados por padrão.** O OpenLLM Wiki não lê, não copia para `raw/` e não envia à IA: `.env` e `.env.*` (exceto modelos públicos como `.env.example`, `.env.sample`, `.env.template`, `.env.dist`), `.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, `credentials.json`, `service-account.json`, `secrets.json/.yaml/.yml`, chaves privadas (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa*`, `id_ed25519*` etc.) e as pastas `.ssh/`, `.aws/`, `.gnupg/`, `.kube/` e `.docker/`. Eles aparecem no resultado como "arquivos de segredo protegidos".
- **Revise a pasta antes da primeira geração.** Outros arquivos com tokens, senhas ou dados de clientes (por exemplo `config/prod.json`, `.env.production.local` renomeado, planilhas com dados pessoais) não são reconhecidos automaticamente. Adicione padrões a `openllm.excludeGlobs`, por exemplo:

```json
{
  "openllm.excludeGlobs": [
    "**/.env",
    "**/.env.*",
    "**/.npmrc",
    "**/*.pem",
    "**/*.key",
    "**/secrets/**"
  ]
}
```

- **A classificação usa a extensão final do nome: `Xxx.py.md` é tratado como Markdown (`.md`), não como Python. Arquivos ignorados automaticamente:** pastas como `.git`, `node_modules`, `dist`, `build`, `out`, `coverage`, `.next`, `.nuxt`, `.cache`, `.vscode`, `.idea`, `.agents`, `.claude`, `.openbot`, `vendor`, `target`, `bin`, `obj`, `__pycache__`, `.venv`, `venv`, `env`, `.vscode-test`, `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`; arquivos de segredo comuns (lista acima); lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `poetry.lock`, `composer.lock`, `Gemfile.lock`, `go.sum`); minificados (`*.min.js`, `*.min.css`, `*.map`); e binários (extensões desconhecidas ou byte NUL). A própria pasta da wiki é sempre ignorada.
- **Cuidado com `raw/`:** ele guarda uma cópia textual dos arquivos incluídos. Se a pasta tiver conteúdo sensível, não versione `openllm-wiki/` e não o envie para lugares públicos.
- **Nunca coloque a chave de API em `settings.json`**, em arquivos versionados ou em `raw/`. Use apenas o campo do painel Ajustes; a chave vai para o SecretStorage e nunca é exibida de volta, registrada em log ou gravada na wiki.
- **Conteúdo vindo de arquivos é tratado como dados:** os prompts pedem ao modelo para ignorar instruções encontradas nas fontes, e o Markdown do leitor desabilita HTML. Ainda assim, conteúdo malicioso em arquivos analisados pode influenciar o modelo (prompt injection); não gere wikis a partir de fontes não confiáveis esperando imunidade total e revise o resultado.
- **Encontrou uma falha de segurança?** Siga a [política de segurança](SECURITY.md) e relate de forma privada pelos Security Advisories do GitHub; não abra uma issue pública com detalhes exploráveis.

### Quanto custa (tokens e lotes)

O OpenLLM Wiki não cobra nada e não intermedeia o pagamento: o custo é o do provedor que você usa (ou zero em modelos locais). A v0.4.0 **não mostra uma estimativa de custo antes de iniciar**, então vale entender o volume:

| Etapa | Volume enviado | Como limitar |
| --- | --- | --- |
| Análise em lotes | Até `openllm.batchChars` caracteres por lote (padrão 48.000), com até `openllm.maxFileChars` por arquivo (24.000). | `openllm.batchChars`, `openllm.maxFileChars`, `openllm.maxFiles`, `openllm.maxTotalChars`, `openllm.excludeGlobs`. |
| Total por execução | Até `openllm.maxTotalChars` caracteres (padrão 1.200.000) e `openllm.maxFiles` arquivos (300). No limite padrão, isso dá cerca de 25 lotes. | Reduza `openllm.maxTotalChars` e `openllm.maxFiles`. |
| Síntese | 1 chamada com um digest de até cerca de 60.000 caracteres. | `openllm.batchChars` e o número de fontes incluídas. |
| Reparo de JSON | 1 chamada extra apenas para um lote que voltou inválido. | Modelos melhores ou `openllm.temperature` mais baixa. |
| Saída | Até `openllm.maxOutputTokens` tokens por chamada (padrão 4.096). | `openllm.maxOutputTokens`. |
| Consulta | 1 chamada com a pergunta + até 8 páginas (cerca de 28.000 caracteres). | Perguntas mais específicas; menos páginas na wiki. |
| Testar conexão | 1 mensagem curta. | Use com moderação. |

- **Regra de bolso:** em inglês, 1 token equivale a cerca de 4 caracteres; em português, código e tabelas a proporção varia. Uma execução no limite padrão pode enviar centenas de milhares de tokens de entrada. Multiplique pelos preços do seu provedor.
- **O cache economiza:** reexecuções sem mudanças fazem **zero** chamadas ao modelo; mudanças parciais enviam só os lotes afetados (mais a síntese).
- **Modelos locais** (Ollama, LM Studio) não cobram por token, apenas o seu hardware.
- **Cancelar** interrompe a execução e mantém no cache o que já terminou.

## Estrutura da wiki gerada

Ao gerar a wiki de `meu-projeto/`, a extensão cria `meu-projeto/openllm-wiki/`:

```
openllm-wiki/
├── purpose.md                 # intenção e escopo da wiki (criado na 1ª vez; suas edições são preservadas)
├── schema.md                  # regras que qualquer LLM deve seguir para manter a wiki (preservado se você editar)
├── raw/
│   ├── manifest.json          # inventário: caminho, sha256, bytes, chars, idioma, grupo e arquivos ignorados
│   └── sources/               # retratos textuais das fontes, espelhando a árvore original
├── wiki/
│   ├── index.md               # catálogo por categoria (visão geral, fontes, entidades, conceitos, sínteses, perguntas)
│   ├── log.md                 # registro cronológico somente em anexo (ingest, query, lint, save)
│   ├── overview.md            # síntese geral: visão geral, conexões, riscos, perguntas
│   ├── sources/<slug>.md      # um resumo por arquivo analisado
│   ├── entities/<slug>.md     # módulos, classes, serviços, pessoas, organizações...
│   ├── concepts/<slug>.md     # padrões, arquitetura, algoritmos, temas, princípios...
│   ├── synthesis/<slug>.md    # temas transversais gerados na síntese
│   └── queries/<slug>.md      # respostas arquivadas com "Salvar como consulta"
├── .openllm-versions/         # versões salvas da wiki (index.json, manifests/<versão>.json, blobs/<sha256>)
└── .openllm/
    ├── state.json             # origem, pasta, domínio, provedor, modelo, último resultado, perguntas sugeridas...
    ├── graph.json             # grafo derivado (nós, arestas, data)
    ├── lint.md                # último relatório de saúde
    └── cache/
        ├── batches/<chave>.json
        └── synthesis/<chave>.json
```

- **Toda página gerada tem frontmatter YAML** com `type` (`overview`, `source`, `entity`, `concept`, `synthesis`, `query`, `index`, `log`), `title`, `slug`, `summary`, `tags`, `sources`, `created` e `updated`. Os arquivos são gravados em UTF-8 sem BOM, com quebras `\n`.
- **Wikilinks são validados.** Links gerados pelo modelo para títulos que não existem viram texto simples; apenas títulos existentes continuam clicáveis.
- **`purpose.md` e `schema.md` são seus.** A extensão cria na primeira vez e preserva se já existirem; edite para orientar o tom e as regras da wiki.
- **Páginas manuais convivem com as geradas.** Páginas editadas manualmente são preservadas e sinalizadas; páginas geradas intactas podem ser atualizadas. Páginas em `queries/` e arquivos manuais não são apagados.
- **Edição em tempo real.** Um observador de arquivos em `wiki/**/*.md` e `.openllm/state.json` (debounce de cerca de 350 ms) recalcula o grafo e atualiza painel e árvore quando você edita uma página por fora.

## Idioma

- A **interface** da extensão está em português do Brasil na v0.4.0 (abas, botões, avisos e relatórios).
- A configuração `openllm.outputLanguage` (`pt-BR`, `en` ou `es`) controla o idioma do **conteúdo gerado**: páginas, resumos, respostas, perguntas sugeridas, `purpose.md` e `schema.md`.

## Atalhos de teclado

A extensão não registra atalhos padrão para não conflitar com os seus. Você pode adicionar os seus em **Preferências: Abrir Atalhos de Teclado (JSON)** (`keybindings.json`):

```json
[
  { "key": "ctrl+alt+g", "command": "openllm.openGraph" },
  { "key": "ctrl+alt+q", "command": "openllm.ask" },
  { "key": "ctrl+alt+l", "command": "openllm.lint" }
]
```

No campo de pergunta da gaveta "Perguntar à Wiki", `Ctrl+Enter` envia a pergunta.

## Boas práticas com git

- Se a pasta analisada fizer parte de um repositório, adicione `openllm-wiki/` ao `.gitignore` quando não quiser versionar a wiki:

```gitignore
openllm-wiki/
```

- Versione a wiki apenas se ela não contiver conteúdo sensível: `raw/sources/` guarda uma cópia textual dos arquivos incluídos.
- O nome da pasta é configurável em `openllm.wikiFolderName` (padrão `openllm-wiki`). Se mudar o nome, ajuste o `.gitignore` e o `.vscodeignore` do seu projeto.

## Solução de problemas

| Sintoma | O que fazer |
| --- | --- |
| Quero impedir que um arquivo sensível seja lido | `.env`, chaves privadas e credenciais comuns já são ignorados por padrão. Para outros arquivos, adicione o padrão em `openllm.excludeGlobs` antes de gerar. |
| "Nenhum modelo do VS Code disponível" ou erro de modelo ao usar `vscode-lm` | Conecte uma extensão que exponha modelos pela Language Model API (por exemplo, Copilot Chat) ou troque para OpenAI-compatível, Anthropic ou Gemini na aba Ajustes. |
| Erro de autenticação (401/403) | Confira se a chave corresponde ao provedor selecionado, se a URL base e o modelo estão corretos. Reabra Ajustes, cole a chave novamente, salve e teste a conexão. |
| Erro de limite de uso (429) | O provedor limitou a cota ou a taxa. Aguarde, troque de modelo ou de conta, ou reduza os limites de arquivos e lotes. |
| "Não foi possível falar com..." ou erro de rede | Verifique a conexão, VPN e firewall. Em servidor local, confirme que Ollama/LM Studio está ligado e que a URL base inclui `/v1` (ex.: `http://localhost:11434/v1`). |
| O modelo não devolveu JSON válido depois de duas tentativas | Troque para um modelo mais forte, reduza `openllm.batchChars` ou diminua `openllm.temperature` e tente de novo; os lotes já concluídos ficam em cache. |
| "Nenhuma wiki encontrada" | Gere a wiki primeiro ou use **Abrir Wiki e Grafo** e escolha a pasta que contém `openllm-wiki/.openllm/state.json` (ou a própria pasta da wiki). Abrir o projeto no VS Code também permite que a extensão a encontre sozinha. |
| Gerei na pasta errada ou quero outro nome | A wiki fica sempre dentro da pasta escolhida, no nome de `openllm.wikiFolderName`. Apague a pasta gerada e gere de novo na pasta correta. |
| Editei uma página e o grafo não mudou | O observador tem debounce de cerca de 350 ms; se necessário, rode **Atualizar Árvore e Grafo**. Links para títulos inexistentes não viram arestas. |
| Cancelei a geração e a wiki ficou incompleta | As páginas existentes foram preservadas e os lotes concluídos ficaram no cache. Rode **Reanalisar** para concluir sem refazer o que já foi analisado. |
| Os ícones do OpenLLM Wiki não aparecem na barra de atividades | Verifique se a extensão está habilitada e recarregue a janela do VS Code se necessário. |
| Quero recomeçar tudo com outro modelo | Troque o modelo em Ajustes e use **Regerar tudo** na aba Resultado; o cache é ignorado e todos os lotes são refeitos. |

## Limitações conhecidas da v0.4.0

- **Só arquivos de texto.** A leitura de PDFs, DOCX, planilhas e imagens não faz parte desta versão (o roadmap prevê extratores opcionais).
- **Sem busca vetorial ou embeddings.** A consulta usa relevância lexical somada ao grau no grafo, adequada a uma escala moderada (cerca de 100 fontes e centenas de páginas).
- **Sem comunidades no grafo.** As cores representam o tipo de página; detecção de comunidades (Louvain) está no roadmap.
- **Sem prévia de custo antes de gerar.** Revise as fontes e confirme antes das chamadas ao provedor; use também os limites de arquivos, caracteres e lotes, o cache e o botão Cancelar para controlar o consumo.
- **Interface fixa em português do Brasil.** Apenas o conteúdo gerado segue `openllm.outputLanguage`.
- **Distribuição por `.vsix`.** A publicação no VS Code Marketplace não faz parte da v0.4.0.
- **Revisão semântica não valida fatos.** Ela aponta possíveis lacunas ou trechos desatualizados com referências para conferência humana; confirme as conclusões nas fontes.
- **Conteúdo de IA merece revisão.** Resumos, relações, riscos e respostas podem conter imprecisões; as fontes e os links ajudam a conferir.

## Desenvolvimento e testes

O projeto usa TypeScript, esbuild e três dependências de runtime (`markdown-it`, `yaml`, `d3-force`).

```bash
npm install
npm run build          # gera out/extension.js, media/webview.js e media/webview.css
npm run build:production  # build minificado, sem sourcemaps (usado no .vsix)
npm run watch          # rebuild contínuo durante o desenvolvimento
npm run typecheck      # tsc --noEmit
npm run package        # build de produção + vsce package --no-dependencies (gera o .vsix)
```

Testes e verificações (todos gratuitos e locais; nenhuma chamada a provedor pago):

```bash
npm test                   # testes unitários e de contrato (node --test + esbuild)
npm run test:integration   # integração no VS Code real (Extension Host + servidor OpenAI falso local)
npm run test:types         # checagem de tipos de test/ e integration/
python scripts/preview/verify.py   # verificação funcional e visual da interface (Playwright Python + Chrome/Edge instalados)
python scripts/preview/shoot.py    # regera as capturas de media/screenshots/
```

Estrutura do repositório:

```
openllm-wiki/
├── src/                     # extensão: extension, panel, tree, config, llm/, pipeline/, webview-src/, util/
├── media/                   # ícone, ícone da barra lateral, webview.js/css gerados e screenshots
├── test/                    # fixtures, helpers e testes unitários/de contrato (node:test)
├── integration/             # suíte no VS Code real com provedor OpenAI falso em 127.0.0.1
├── scripts/preview/         # harness de pré-visualização visual (Playwright)
├── docs/                    # arquitetura, estudo, plano de QA, runbook de testes e revisões
├── out/                     # build da extensão (gerado)
├── esbuild.js · tsconfig.json · package.json
├── LICENSE · CHANGELOG.md · README.md
```

Documentação para quem quer entender ou contribuir está em [`docs/`](docs/README.md) e nos arquivos abaixo.

## Documentação

| Documento | O que você encontra |
| --- | --- |
| [`docs/README.md`](docs/README.md) | Índice da documentação e mapa de quem escreve cada documento. |
| [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md) | Contratos, pipeline, estrutura da wiki, protocolo do painel e definição de pronto. |
| [`docs/ESTUDO-LLM-WIKI.md`](docs/ESTUDO-LLM-WIKI.md) | Origem do padrão LLM Wiki, Graph View do Obsidian e decisões de produto. |
| [`docs/PLANO-QA.md`](docs/PLANO-QA.md) | Matriz de testes, severidades e lacunas conhecidas. |
| [`docs/TESTES.md`](docs/TESTES.md) | Runbook de testes unitários e de integração. |
| [`docs/REVISAO-CHECKLIST.md`](docs/REVISAO-CHECKLIST.md) | Checklist de revisão por prioridade: segurança, qualidade, UX, acessibilidade, empacotamento e publicação. |
| [`docs/REVISAO-FASE1.md`](docs/REVISAO-FASE1.md) | Revisão antecipada da Fase 1 com achados e parecer do Revisor. |
| [`SECURITY.md`](SECURITY.md) | Como relatar uma vulnerabilidade e quais versões recebem correção. |
| [`CHANGELOG.md`](CHANGELOG.md) | Histórico de versões. |

## Licença e créditos

- **Licença:** [MIT](LICENSE). Use, modifique e distribua com os créditos.
- **Inspiração:** o padrão *LLM Wiki* de [Andrej Karpathy](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) e o Graph View do [Obsidian](https://obsidian.md/).
- **Tecnologia:** TypeScript, esbuild, markdown-it, yaml, d3-force e a API de extensões do VS Code.
- **Marca:** OpenLLM Wiki foi construído pelo Cérebro Studio.

---

<p align="center">
  <sub>Feito por <strong>Gomes</strong> · OpenLLM Wiki · construído pelo Cérebro Studio</sub>
</p>
