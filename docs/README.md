# Documentação do Axon Wiki

<p>
  <img src="https://img.shields.io/badge/Axon%20Wiki-v0.1.0-38bdf8?style=flat-square" alt="Axon Wiki v0.1.0" />
  <img src="https://img.shields.io/badge/licen%C3%A7a-MIT-22c55e?style=flat-square" alt="Licença MIT" />
  <img src="https://img.shields.io/badge/idioma-pt--BR-8b5cf6?style=flat-square" alt="Idioma pt-BR" />
</p>

> **Voltar ao início:** [README principal](../README.md)

Esta pasta reúne o estudo de base, a arquitetura vinculante, o plano e o runbook de testes e os documentos de revisão do **Axon Wiki — LLM Wiki & Grafo** (extensão `cerebro-studio.axon-wiki` para VS Code).

## Mapa da documentação

| Documento | O que cobre | Quando consultar |
| --- | --- | --- |
| [`ARQUITETURA.md`](ARQUITETURA.md) | Visão geral, estrutura da wiki gerada, pipeline de ingestão, protocolo do painel, grafo, segurança, testes e definição de pronto. | Antes de alterar código ou combinar comportamento novo. É a especificação vinculante. |
| [`ESTUDO-LLM-WIKI.md`](ESTUDO-LLM-WIKI.md) | Origem do padrão LLM Wiki de Andrej Karpathy, o que o ecossistema construiu, Graph View do Obsidian, APIs do VS Code e decisões de produto. | Para entender o porquê das escolhas e a lacuna que a extensão ocupa. |
| [`PLANO-QA.md`](PLANO-QA.md) | Objetivo e escopo, estratégia em camadas, ambientes, massa de teste, matriz de casos, severidades e lacunas conhecidas. | Para planejar, executar ou revisar a validação de uma versão. |
| [`TESTES.md`](TESTES.md) | Runbook dos testes unitários e de contrato (`test/`) e da integração no VS Code real (`integration/`), com caminhos e comandos. | Para rodar a suíte localmente ou investigar uma falha. |
| [`REVISAO-CHECKLIST.md`](REVISAO-CHECKLIST.md) | Itens verificáveis por prioridade (P0, P1, P2): segurança, qualidade, UX, acessibilidade, empacotamento `.vsix` e publicação. | Como guia de revisão de código e de release. |
| [`REVISAO-FASE1.md`](REVISAO-FASE1.md) | Revisão antecipada da Fase 1, achados por prioridade e análise crítica do produto e do Graph View. | Para acompanhar o histórico da revisão e o que já foi antecipado. |

## Documentos na raiz do repositório

| Documento | Conteúdo |
| --- | --- |
| [`README.md`](../README.md) | Visão do produto, instalação, primeiros passos, comandos, configurações, provedores de IA, privacidade, custos e solução de problemas. |
| [`SECURITY.md`](../SECURITY.md) | Política de segurança e canal privado para relatar vulnerabilidades. |
| [`CHANGELOG.md`](../CHANGELOG.md) | Histórico de versões no formato *Keep a Changelog*. |
| [`LICENSE`](../LICENSE) | Licença MIT. |

## Convenções destes documentos

- **Idioma:** português do Brasil, com termos técnicos em inglês quando são o nome oficial do recurso (por exemplo, *Graph View* e *SecretStorage*).
- **Autoridade:** quando dois documentos divergirem sobre comportamento, vale [`ARQUITETURA.md`](ARQUITETURA.md); quando o assunto é validação, vale [`PLANO-QA.md`](PLANO-QA.md).
- **Evidência:** achados de revisão e resultados de teste devem citar arquivo, linha, comando ou saída, não só uma conclusão.
- **Links relativos:** todos os links usam caminhos relativos para funcionar no GitHub, no VS Code e no pacote do repositório.

---

<p align="center">
  <sub>Axon Wiki · um produto <strong>Cérebro Studio</strong> · feito com cuidado por <strong>Gomes-desenv</strong></sub>
</p>
