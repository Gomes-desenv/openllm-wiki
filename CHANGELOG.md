# Changelog

## [Unreleased]

## [0.3.1] — 2026-12-18

### Segurança

- Rejeitados links simbólicos nos caminhos de artefatos gerenciados da wiki para impedir gravações fora da raiz escolhida.
- Mantida a cópia normal de links fora das áreas gerenciadas.

### Documentação

- Corrigidas as instruções de empacotamento e instalação do VSIX; `npm run package` gera o arquivo na raiz antes da cópia para a pasta pública.

## [0.3.0] — 2026-12-18

### Adicionado

- Revisão de saúde com candidatos semânticos para lacunas de cobertura, possíveis contradições e alegações possivelmente desatualizadas, sempre com referências e confirmação humana.
- Prévia das mudanças detectadas nas fontes, com opções para aplicar, editar ou rejeitar uma proposta de atualização; propostas pendentes podem ser recuperadas após reiniciar o VS Code.
- Revisão incremental limitada a fontes alteradas e fontes a até duas conexões no grafo; permite desmarcar fontes e preserva páginas, retratos e remoções pendentes fora do escopo.
- Visão geral, temas e páginas compartilhadas permanecem intactos durante a atualização parcial; use uma reanálise completa para reconstruí-los.
- Classificação explícita pelo sufixo final; teste cobre `Xxx.py.md` como Markdown.

### Corrigido

- Documentada a regra de sufixo final para evitar confusão com extensões anteriores no nome.

Todas as mudanças notáveis do OpenLLM Wiki são registradas neste arquivo. O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto usa [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [0.2.0] — 2026-12-17

### Alterado

- Revisão explícita de fontes antes do envio ao provedor, com seleção e confirmação.
- Revisão semântica opcional, separada do lint determinístico, com referências a páginas/fontes e aviso de que não valida fatos.
- Links relativos do README são reescritos pelo `vsce` para HTTPS do repositório.
- Marca atualizada para OpenLLM Wiki, autoria de Gomes e crédito de construção ao Cérebro Studio.

## [0.1.0] — 2026-12-17

### Adicionado

- Primeira versão pública da extensão **OpenLLM Wiki** para VS Code.
- Varredura de uma pasta selecionada com foco em sistemas de software e adaptação automática para documentos e conhecimento geral.
- Estrutura LLM Wiki completa: `purpose.md`, `schema.md`, `raw/` (manifesto + retratos imutáveis), `wiki/` (visão geral, fontes, entidades, conceitos, sínteses, consultas), `index.md` e `log.md`.
- Ingestão incremental com cache SHA-256 por lote e por síntese.
- Provedores de IA: modelos do próprio VS Code (Language Model API), OpenAI-compatível, Anthropic e Gemini, com chaves guardadas no SecretStorage.
- Painel dark neon com leitor de wiki, backlinks, busca, resultados da execução e grafo de conexões no estilo Obsidian (filtros, grupos, exibição e forças).
- Comandos de consulta ("Perguntar à Wiki") e revisão de saúde (Lint).
- Árvore nativa "OpenLLM Wiki" na barra lateral do VS Code.
- Exclusão padrão de arquivos e pastas comuns de credenciais antes de copiar fontes ou enviá-las ao provedor de IA.
- Testes unitários e de integração, documentação completa e licença MIT.
