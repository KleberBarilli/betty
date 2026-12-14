# Betty: instruções para agentes

App de Windows que reúne posições, histórico e estatísticas de apostas da
Polymarket, Kalshi, Predict.fun, SX Bet, Cloudbet e BetDEX. Rust + Tauri 2 +
WebView2, SQLite e interface em HTML, CSS e JavaScript puros.

O app se chama **Betty**. Nomes antigos (MyBettys) só aparecem no código que
migra dados da versão anterior.

## Mapa do repositório

| Caminho | O que tem |
|---|---|
| `src-tauri/src/` | Backend. Cada módulo começa com um comentário `//!` que explica o papel dele. |
| `ui/` | Interface, sem npm e sem etapa de build. |
| `ferramentas/validacao/` | Testes da interface, oráculos e medições. |
| `docs/desempenho.md` | Plano de desempenho, como validar e armadilhas conhecidas. Leia antes de mexer em banco, ledger, índice ou abertura. |

## Comandos

Os comandos do Cargo rodam em `src-tauri/`; os do Node, na raiz.

```powershell
cargo test
```

```powershell
cargo run
```

```powershell
cargo tauri build
```

Rode a cada mudança no `ui/dashboard.js`:

```powershell
node ferramentas/validacao/teste_abertura.mjs ui
```

```powershell
node ferramentas/validacao/teste_versoes.mjs ui
```

## Regras que não podem quebrar

- **Só leitura nas casas.** O Betty consulta saldo e apostas e nunca envia,
  altera ou cancela apostas.
- **Credenciais** ficam cifradas no computador da pessoa, com a chave no Cofre
  de Credenciais do Windows. Nunca as grave em texto puro, log ou commit. Não
  há servidor próprio nem telemetria.
- **Dados financeiros são reais.** Teste numa cópia do banco, nunca no
  original, e apague as cópias, despejos e capturas no fim.
- **Regras duplicadas.** Várias regras (título, categoria, índice, datas, PnL)
  existem em JS na interface e em Rust no backend, e os dois lados precisam dar
  o mesmo resultado. Mudou um, mude o outro e compare com um oráculo
  (`docs/desempenho.md`, seção "Como validar").
- **Otimização não muda comportamento.** Títulos, categorias, datas, PnL,
  índice e ledger continuam idênticos.
- **CSP.** Nada de script nem `onclick=` inline: ações no HTML usam
  `data-on-click` e afins, tratados por `ui/acoes.js`.

## Cuidados no ambiente

- **Builds só na pasta liberada no Kaspersky.** O `~/.cargo/config.toml` desta
  máquina manda todo build do Cargo, de qualquer pasta, cópia ou worktree, para
  `C:\Users\kleber\.cargo\target`, a única pasta que o Kaspersky libera. Não
  use `--target-dir` nem `CARGO_TARGET_DIR` fora dela: o Kaspersky apaga o
  `build_script_build.exe` e trava o build (os error 5/32), e às vezes só sai
  reiniciando o PC. Precisa de um build separado? Use uma subpasta, como
  `--target-dir C:\Users\kleber\.cargo\target\outro`.
- **Não abra o app nem outras janelas sem combinar antes.** Quem usa a máquina
  pode estar no meio de outra coisa. Prefira testes sem interface.
- Para abrir um build de teste sem mexer no app instalado, siga
  `docs/desempenho.md` (outro identificador e `BETTY_DATA_DIR`).
- Não rode `cargo fmt` no projeto: o código não segue o formato padrão do
  rustfmt e o diff tomaria o repositório inteiro. Siga o estilo do arquivo.
- O repositório usa `core.autocrlf=true`: confira os finais de linha antes do
  commit se um script regravou arquivos.

## Idioma da interface (obrigatório)

O Betty tem interface em **português (pt-BR) e inglês (en)**, escolhida em
Configurações. **O padrão é inglês**: o pt-BR só vale quando a pessoa escolhe.
Os testes do Node rodam em pt-BR, o texto-fonte, e escolhem o idioma ao
montar o `localStorage` falso. A pessoa vê tudo no idioma que escolheu: com inglês
selecionado, **nenhum texto em português pode aparecer**, nem em títulos de
apostas, seleções, avisos ou mensagens de erro. A única exceção são as notas de
versão, sempre em inglês (ver [Notas de versão](#notas-de-versão)).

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

## Git

- Mensagens de commit em português, curtas, dizendo o que muda para quem usa
  ("Soma todas as casas conectadas no patrimônio").
- Commit, push e release só quando pedidos.
- O trabalho acontece direto na `main`, sem PR.

## Publicar uma versão

"Gerar a nova versão e subir" significa publicar uma release no GitHub, por onde
o app instalado se atualiza.

1. Atualize o número em `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` e
   `src-tauri/Cargo.lock`, num commit separado: `Versão X.Y.Z`.
2. Rode `cargo test` e os dois testes do Node.
3. Envie a branch e a tag: `git push origin main`, depois
   `git tag vX.Y.Z` e `git push origin vX.Y.Z`.
4. A tag dispara o workflow `Release` (`.github/workflows/release.yml`).
   Ele roda os testes, gera o instalador no GitHub e cria a release
   `Betty X.Y.Z` **em rascunho**, com o instalador anexado. Acompanhe com
   `gh run watch`. Se falhar, conserte, apague a tag (local e remota) e envie
   de novo. O instalador não é mais gerado nesta máquina: assim qualquer pessoa
   confere que ele saiu do código público.
5. Escreva as notas (ver abaixo) e publique:
   `gh release edit vX.Y.Z --notes-file notas.md --draft=false --latest`.
   Rascunho não aparece para o atualizador, que exige um arquivo terminado em
   `_x64-setup.exe` com o SHA-256 (`digest`) do GitHub.
6. Confira com `gh release view vX.Y.Z`.

## Notas de versão

**Sempre em inglês, simples e objetivas.** O texto aparece na janela de
atualização do app, para quem usa o Betty em qualquer idioma.

- Só uma seção, `## What's new`, com um item por mudança que a pessoa percebe.
- Cada item em uma ou duas frases curtas: o que mudou, com um exemplo se ajudar.
- Sem introdução, sem versão repetida em português e sem instruções de
  instalação (elas já estão no README).
- Sem detalhes internos (arquivos, funções, refatorações, testes).
- Avise só o que exige ação ou atenção da pessoa (ex.: uma chave de API que
  também permite apostar).
- Nomes de tela e botões como aparecem na interface em inglês
  ("**Connections**").

Modelo:

```markdown
## What's new

- **Predict.fun spreads** bet on the other team now show that team's line (e.g. "Jaguars +1.5").
- **Portfolio** now adds up every connected platform.
```
