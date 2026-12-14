# Desempenho por mercado

Em **Estatísticas → Por mercado**, a coluna **Posições** conta as posições
fechadas no período. A data é a de realização do resultado em São Paulo.
Também valem os limites configurados por casa.

Várias execuções podem formar uma única posição. Por exemplo, duas compras
do mesmo ativo da Polymarket podem aparecer em uma só linha. A casa pode
consolidar operações de métodos diferentes. O Betty mantém essas posições
no total e não tenta deduzir arbitragem pelos valores ou horários.

## Como o Betty agrupa

A tela usa `GET /api/history/closed/stats?includeMarkets=1`. Em
`src-tauri/src/history.rs`, `stats` conta as linhas de `closed_bets_index`
por `bet_market_group(title_display, category)`. A chave da posição é
`(user_id, platform, bet_key)`.

O classificador de `src-tauri/src/breakdown.rs` e o de
`ui/market-breakdown.js` usam a mesma categoria e o mesmo título antes da
tradução. Uma seleção só com o nome do time precisa corresponder a um
participante do confronto. Totais da partida ficam separados dos totais
de uma equipe. Se o mercado informa que é um total por quarto mas não
indica qual, a tela mostra **Quarto não informado**.

Cada posição entra em um único grupo detalhado. Para conferir a contagem,
o volume e o lucro, some apenas as linhas detalhadas, sem os subtotais.
A classificação preserva o título original e os valores financeiros.

## Como validar

Rode `node ferramentas/validacao/teste_mercados.mjs ui` na raiz. Um segundo
argumento opcional recebe os casos sintéticos em JSONL. Para comparar
o classificador Rust com o JavaScript, defina `BETTY_ORACULO_BREAKDOWN`
com o caminho absoluto desse arquivo e rode
`cargo test --lib breakdown::tests::oraculo_js -- --ignored` em `src-tauri`.
