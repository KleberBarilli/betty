# Betty: instruções para agentes

## Idioma da interface (obrigatório)

O Betty tem interface em **português (pt-BR) e inglês (en)**, escolhida em
Configurações. A pessoa vê tudo no idioma que escolheu: com inglês
selecionado, **nenhum texto em português pode aparecer**, nem em títulos de
apostas, seleções, avisos ou mensagens de erro.

Como funciona:

- O texto-fonte é sempre pt-BR. A tradução inglesa fica em `ui/i18n-en.js`,
  com a chave igual ao texto pt-BR exato (marcadores `{nome}` iguais dos dois
  lados).
- Texto da interface: sempre por `tx("...")`, com a entrada em `ui/i18n-en.js`.
- Mensagens do backend (`error`, `warning` das rotas): a tela passa por
  `BettyI18n.tMsg` / `tRotulo`. Cada mensagem nova precisa da entrada exata em
  `ui/i18n-en.js`; mensagens com números ou nomes variáveis usam um padrão
  `RegExp` no fim do arquivo. Várias frases numa mensagem são separadas por
  ` — ` (o `tRotulo` traduz cada uma).
- Títulos e seleções de apostas montados pelo backend: trechos em pt-BR
  ("Empate", "Múltipla (2)", "Evento 123"…) são gravados assim e
  traduzidos só na exibição pela tabela `TRECHOS` em `ui/i18n.js`
  (`tTitulo`). **Todo trecho novo em pt-BR que o backend coloca num título ou
  seleção precisa de uma linha em `TRECHOS`.** A regex não pode pegar nome de
  time por engano (existe "Contra Costa", por exemplo).
- Termos que já vêm em inglês das casas (nomes de times, "Over", "Under",
  nomes de mercado) ficam como vieram.
- Jargão de apostas usado igual nos dois idiomas fica no original e não se
  traduz nem se inventa equivalente: aposta contra numa exchange é **"Lay"**,
  sempre na frente da aposta inteira, em qualquer casa que tenha isso
  ("Lay Atletico Mineiro MG", "Lay Goal Handicap: RCD Mallorca +0.0"), nunca
  "Contra" nem "Against".

Antes de terminar qualquer mudança visível, confira os dois idiomas: troque
para inglês em Configurações (ou rode `tTitulo`/`tMsg` com `idioma = 'en'`) e
procure texto em português na tela.

## Nome do app

O app se chama **Betty**. Nomes antigos (MyBettys) só aparecem no código que
migra dados da versão anterior.
