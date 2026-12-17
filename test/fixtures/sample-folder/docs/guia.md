# Guia de uso

## Emitir uma nota

Envie `prestador`, `tomador` e `valorCentavos` para `emitirNota`. O sistema gera um identificador pelo hash dos dados e registra a data de emissão.

## Consultar por período

Use `listarNotas({ de, ate })` com datas no formato `AAAA-MM-DD`. O resultado vem ordenado por data de emissão.

## Limites conhecidos

- O valor mínimo é um centavo.
- O timeout padrão da API é de cinco segundos.
- Notas canceladas não são removidas do registro; ficam marcadas para auditoria.
