# Tarefa 18 de desenvolvimento: P0-05 · F3.5, a app lê os dados privados da cópia separada

Ramo `fix/p0-05-f35-ler-privados`, a partir de `main` em `4b46a93`. Decisão sobre a saúde: B, fica como está
(30/11/2026). Fica tudo **desligado por defeito**: nada muda até o Administrador ligar o interruptor novo.

## O que muda

- **Interruptor novo, por clube:** Clube → "Ler os dados privados (teste)", só para o Administrador da plataforma,
  guardado em `system/dadosPrivados.clubesLeitura`.
  - Só aparece quando a cópia separada (F3.4) está ligada.
  - Desligar a cópia separada desliga também a leitura.
- **Leitura:** com o interruptor ligado, os aparelhos de quem pode ver dados privados leem `private/*` só das suas
  equipas e juntam essas cópias aos atletas e aos jogos (`joinPrivateKeepingProfile`).
  - Se um tipo ainda não tem cópia para um atleta, fica o que está na ficha, para nunca aparecer vazio por engano.
- **Proteção ao gravar (`keepUnwritablePrivate`):** se alguém mudar um dado privado que o seu papel não escreve
  (decisões D1 a D8), a mudança é desfeita antes de gravar e aparece um aviso, por exemplo "Não guardado: o seu papel
  no clube não muda as notas". O resto da mudança é guardado.
- **A escrita dupla continua.** A ficha do atleta (`records/player`) mantém tudo até à F3.6.

### Diferença em relação ao plano

O plano (`TAREFA_18_PLANO.md`) previa campos só de leitura em cerca de 6 ecrãs. Os dados privados mudam-se em mais
sítios do que isso: o formulário do atleta, a ficha, as competências, os objetivos, os testes físicos, a importação do
Excel e as notas dos jogos. Por isso a proteção ficou num único sítio, onde a app grava, e apanha todos os caminhos.
Os campos continuam editáveis no ecrã; uma mudança proibida é desfeita com um aviso.

## Testes

| Teste                                                                                               | Resultado    |
| --------------------------------------------------------------------------------------------------- | ------------ |
| `privateRead.test.ts`: cada tipo vem da sua cópia; sem cópia, fica a ficha                          | ✅           |
| `privateRead.test.ts`: o coordenador não muda contactos nem notas; o resto da mudança fica guardado | ✅           |
| `privateRead.test.ts`: o treinador muda tudo; o dono não muda notas nem notas de jogo; atleta novo  | ✅           |
| Emuladores: desligado por defeito; só lê onde a cópia separada está ligada                          | ✅           |
| Emuladores: o treinador e o diretor leem as cópias da sua equipa; staff e outras equipas recusados  | ✅           |
| Emuladores: só o Administrador liga ou desliga a leitura                                            | ✅           |
| `npm test`                                                                                          | ✅ 778/778   |
| Emuladores (todos)                                                                                  | 234/235 (\*) |
| Teste de ecrã `dadosPrivados.e2e.ts`                                                                | ✅           |
| Tipos, lint                                                                                         | ✅           |

(\*) `clubCloud.emulator.ts` → "keeps working on the single document" falha também na `main` sem esta alteração,
neste computador ("could not strip the records rules"). Não está ligado à F3.5.

**Não testado no navegador:** o aviso "Não guardado" a aparecer no ecrã quando um coordenador muda um contacto. A
lógica está coberta pelos testes unitários; vê-se ao usar, depois de ligar o interruptor.

## Capturas

`capturas/f35/{antes,depois}/{mobile,desktop}/f01-clube-interruptores.jpg`: no Clube, como Administrador, com a cópia
separada ligada. Depois, aparece o interruptor "Ler os dados privados".

## Depois do merge

1. Sincronizar no AI Studio.
2. Clube → "Ler os dados privados (teste)" → ligar.
3. Usar a app normalmente; se alguém disser que uma mudança "não ficou", é o aviso a funcionar (ver o papel).
4. Nova cópia cifrada e `npm.cmd run verificar:privados`: o resultado tem de continuar OK.

## Reversão

Desligar o interruptor: a app volta a mostrar a ficha do atleta. `git revert` do merge e um novo Pull no AI Studio,
se for preciso retirar o código. Nada é apagado.
