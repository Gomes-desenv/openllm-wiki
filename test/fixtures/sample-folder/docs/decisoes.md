# Decisões de arquitetura

## AD-01: hash como identificador

O identificador da nota é o SHA-256 de prestador, tomador e valor. A escolha evita coordenar sequências numéricas entre instâncias e torna a emissão idempotente para os mesmos dados.

## AD-02: cliente HTTP com timeout explícito

Toda chamada ao serviço de armazenamento usa um `AbortController` com timeout configurável. Sem isso, uma falha de rede deixaria a requisição do usuário pendurada indefinidamente.

## AD-03: regras no domínio, não no cliente

A validação de valor positivo fica em `src/app.ts`, não no cliente HTTP. Assim, qualquer ponto de entrada respeita a mesma regra.

## Risco aberto

Não há persistência durável na v0.1: os registros vivem em memória e se perdem ao reiniciar o processo.
