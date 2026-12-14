// node ferramentas/validacao/teste_mercados.mjs ui [arquivo-oraculo.jsonl]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { carregarUi } from './contexto_ui.mjs';

const [, , ui = 'ui', saida] = process.argv;
const ctx = carregarUi(ui);
const B = ctx.BettyMarketBreakdown;
const casos = [
  ['Futebol','Total Bookings: Over 3.5','Over cartões — Total — Partida inteira','Cartões'],
  ['Futebol','Under 3.5 cards','Under cartões — Total — Partida inteira','Cartões'],
  ['Futebol','Corner Match Odds: A','Escanteios 1X2 — Partida inteira','Escanteios'],
  ['Futebol','Corners 1X2: Draw','Escanteios 1X2 — Partida inteira','Escanteios'],
  ['Futebol','Double Chance: Home Draw','Dupla chance — Partida inteira','Dupla chance'],
  ['Futebol','Draw No Bet Period 1h: A','Empate anula — 1st Half','Empate anula'],
  ['Futebol','Lay Half Time Result: A','ML — 1st Half — No','ML'],
  ['Futebol','Lay Half Time Total Goals Over/Under: Over 1.5','Over gols — Total — 1st Half — No','Over'],
  ['Futebol','Not tie','Empate — Partida inteira — No','Empate'],
  ['Futebol','Lay Draw','Empate — Partida inteira — No','Empate'],
  ['Futebol','A wins by more than 1.5 goals','Handicap Negativo — Total — Partida Inteira','Handicap'],
  ['Basquete','B','ML — Partida inteira','ML'],
  ['Basquete','NO B','ML — Partida inteira — No','ML'],
  ['Basquete','A +2.5','Handicap Positivo — Total — Partida Inteira','Handicap'],
  ['Basquete','Lay A +2.5','Handicap Positivo — Total — Partida Inteira — No','Handicap'],
  ['Basquete','Quarter Totals: Over 54.5','Over pontos — Total — Quarto não informado','Over'],
  ['Basquete','Over 53.5 (2nd Period)','Over pontos — Total — 2nd Period','Over'],
  ['Basquete','3rd Quarter Totals: Under 51.5','Under pontos — Total — 3rd Quarter','Under'],
  ['Basquete','2Q A Over 22.5','Over pontos — Um time — 2nd Quarter','Over'],
  ['Basquete','2Q A: Over 22.5 pontos','Over pontos — Um time — 2nd Quarter','Over'],
  ['Basquete','Player: Over 22.5 points','Player props','Player props'],
  ['Basquete','Lay C','Outros — Lay C','Outros'],
  ['Futebol Americano','A Over 27.5 pontos','Over pontos — Um time — Partida inteira','Over'],
  ['Futebol Americano','Over 41.5 pontos','Over pontos — Total — Partida inteira','Over'],
  ['Futebol Americano','Player - No','Player props','Player props']
];
const oraculo = [];
for (const [c, selecao, rotulo, tipo] of casos) {
  for (const separador of ['vs', 'v']) {
    const t = 'A ' + separador + ' B - ' + selecao;
    assert.equal(B.describe(t,c), rotulo, t);
    assert.equal(B.marketType(rotulo), tipo, t);
    assert.equal(!!B.unknownReason(rotulo), tipo === 'Outros');
    const o = 1.9;
    oraculo.push({t,c,o,tipo,key:B.key(t,c),summary:JSON.stringify([c,rotulo,ctx.BettyOddsRanges.labelFor(o)])});
  }
}
if (saida) fs.writeFileSync(saida, oraculo.map(v => JSON.stringify(v)).join('\n') + '\n');

// Confere o agrupamento da tela e a tradução sem abrir uma janela.
const titulos = ['Quarter Totals: Over 54.5', '2Q A: Over 22.5 pontos', 'Lay C'];
ctx.amostra = {porCategoria:[{chave:'Basquete',total:3}],
  porMercado:titulos.map(t=>({chave:B.key('A vs B - '+t,'Basquete'),total:1}))};
vm.runInContext('resumoEstatDbAtual = () => amostra;',ctx);
const tela = () => vm.runInContext('renderPorMercado()',ctx);
const pt = tela();
assert.match(pt,/Posições fechadas por data de realização/);
assert.match(pt,/Quarto não informado/);
assert.match(pt,/Formato de seleção não reconhecido/);
assert.equal((pt.match(/data-market-detail="over"/g)||[]).length,2);
ctx.localStorage.setItem('betty:idioma','en');
ctx.document = {documentElement:{},getElementById:()=>null};
for (const f of ['i18n.js','i18n-en.js']) vm.runInContext(fs.readFileSync(path.join(ui,f),'utf8'),ctx);
const html = tela();
assert.match(html,/Closed positions by realization date/);
assert.match(html,/Quarter not specified/);
assert.match(html,/Unrecognized selection format/);
assert.doesNotMatch(html.replace(/<[^>]+>/g,''),/Posições|Basquete|pontos|Quarto|seleção/);
for (const [, , label] of casos) assert.doesNotMatch(ctx.BettyI18n.tRotulo(label),/cartões|Partida|anula|Dupla|Escanteios|Negativo|Positivo|pontos|gols|informado|Empate|Outros/);
console.log(oraculo.length + ' classificações e tela pt-BR/en ok');
