Uma nota é emitida por `emitirNota`, que rejeita valores menores ou iguais a zero e calcula o identificador como o hash SHA-256 de prestador, tomador e valor. O módulo [[Cliente HTTP]] envia a nota depois do registro, com timeout de cinco segundos, conforme descrito em [[Resiliência de rede]] e no [[Timeout explícito]].

O registro fica em memória, então tudo se perde ao reiniciar o processo. Uma página citada por engano, [[Página Que Não Existe]], não deve virar fonte.
