# Nota Fiscal Fácil

Sistema de exemplo usado nos testes do OpenLLM Wiki. Emite, armazena e consulta notas fiscais de serviço para pequenos prestadores.

## Como funciona

1. O cliente envia os dados do serviço pela API HTTP (`src/api/client.ts`).
2. O hash SHA-256 do payload identifica a nota (`src/util/hash.ts`).
3. A aplicação registra a nota e permite consulta por período.

## Estrutura

- `src/app.ts`: ponto de entrada e rotas.
- `src/api/`: cliente HTTP e testes.
- `src/util/`: utilitários puros.
- `docs/`: guia de uso e decisões de arquitetura.
- `config/`: configuração de ambiente.
- `data/`: massa de exemplo.

## Executar

```bash
npm install
npm start
```
