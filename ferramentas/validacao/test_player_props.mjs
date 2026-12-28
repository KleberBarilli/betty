// Player props and Kalshi NO bets in the interface, from the same cases the
// Rust tests read (`player_props.json`): text in pt-BR and English, matchup and
// selection columns, "Player props" in the statistics, and old titles corrected.
//
//   node ferramentas/validacao/test_player_props.mjs ui
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { carregarUi } from './contexto_ui.mjs';

const ui = process.argv[2] || 'ui';
const cases = JSON.parse(fs.readFileSync(new URL('./player_props.json', import.meta.url), 'utf8'));
const ctx = carregarUi(ui);
const { BettyMarketTitles: T, BettyMarketBreakdown: B } = ctx;
const title = row => { ctx.row = JSON.stringify(row); return vm.runInContext('_tituloExibicaoCache.clear(); tituloExibicao(JSON.parse(row))', ctx); };
const category = row => { ctx.row = JSON.stringify(row); return vm.runInContext('classificarAposta(JSON.parse(row))', ctx); };
const english = [];
let checked = 0;
const equal = (a, b, message) => { assert.equal(a, b, message); checked++; };

function player(text, expected, en, sport) {
  equal(text, 'Team A vs Team B - ' + expected);
  const columns = T.positionColumns(text, 'No', { _platform: 'kalshi' });
  equal(columns.game, 'Team A vs Team B');
  equal(columns.bet, expected);
  for (const c of [sport, 'Outros Esportes', 'Outros']) equal(B.marketType(B.describe(text, c)), 'Player props', text + ' / ' + c);
  english.push([expected, en]);
}

const kalshi = (c, side, extra = {}) => ({
  _platform: 'kalshi', slug: c.ticker, outcome: side, title: 'Team A vs Team B - ' + c.sub_title, _kalshiTitleFormatVersion: 4,
  _titleDisplay: 'Team A vs Team B - ' + c.sub_title,
  _kalshiTitleMeta: { matchup: 'Team A vs Team B', scope: 'Team A vs Team B', market: { title: c.title, yes_sub_title: c.sub_title, no_sub_title: c.sub_title, floor_strike: c.floor_strike, strike_type: c.strike_type ?? 'greater' } }, ...extra,
});
for (const c of cases.kalshi) {
  for (const side of ['yes', 'no']) {
    // Stored with the old text: the contract data corrects it.
    const row = kalshi(c, side === 'yes' ? 'Yes' : 'No');
    player(title(row), c[side], c[side + '_en'], c.category);
    equal(category(row), c.category);
    // Open position: the backend already sends the new text.
    const open = { _platform: 'kalshi', slug: c.ticker, outcome: row.outcome, title: 'Team A vs Team B - ' + c[side], _kalshiTitleFormatVersion: 5 };
    equal(title(open), open.title);
    // No matchup anywhere: the side stays in the text, once.
    const alone = T.positionColumns(c[side], row.outcome, open);
    equal(alone.bet, c[side]);
  }
}
for (const c of [...cases.kalshi_other, ...cases.kalshi_unconfirmed]) {
  const [yes, no] = ['Yes', 'No'].map(side => title(kalshi(c, side, { _titleDisplay: undefined })));
  equal(yes, 'Team A vs Team B - ' + c.yes);
  equal(no, 'Team A vs Team B - ' + c.no);
  assert.notEqual(yes, no);
}
// Spreads are margins: never Under, never the winner's ML, always a handicap.
const spreadLabels = [];
for (const c of cases.kalshi_spreads) {
  for (const [side, outcome] of [['yes', 'Yes'], ['no', 'No']]) {
    const row = kalshi(c, outcome, { _titleDisplay: undefined });
    row._kalshiTitleMeta.scope = c.scope;
    const text = title(row), group = c.group + (side === 'no' ? ' — No' : '');
    equal(text, 'Team A vs Team B - ' + c[side]);
    equal(T.positionColumns(text, outcome, row).bet, c[side]);
    equal(B.describe(text, c.category), group, text);
    equal(B.marketType(group), 'Handicap');
    spreadLabels.push([group, text]);
  }
}
for (const [text, sport] of [['Team A wins by 6 to 10 points', 'Basquete'], ['Team A wins by 15+ points', 'Futebol Americano']]) equal(B.marketType(B.describe('Team A vs Team B - ' + text, sport)), 'Outros');
for (const c of cases.kalshi_unconfirmed) equal(B.describe('Team A vs Team B - ' + c.no, 'Hóquei'), 'Player props');
// Old titles without the contract data still do not hide a NO.
for (const text of ['Ryan Hartman: 1+', 'Cam Skattebo: over 12.5 yards', 'Team A wins by more than 1.5 goals', 'Team A advances', 'Reg Time: Team A', 'Team A']) {
  const row = { _platform: 'kalshi', title: 'Team A vs Team B - ' + text, _kalshiTitleFormatVersion: 4 };
  assert.match(title({ ...row, outcome: 'No' }), / No$/);
  assert.notEqual(title({ ...row, outcome: 'No' }), title({ ...row, outcome: 'Yes' }));
  checked += 2;
}

const polymarket = (c, outcome, m = {}) => ({
  _platform: 'polymarket', title: c.question, slug: 'market', outcome,
  _sportMeta: { texts: ['Team A vs. Team B - Player Props', 'team-a-team-b'], markets: [{ slug: 'market', question: c.question, sportsMarketType: c.type, line: c.line, ...m }] },
});
for (const c of cases.polymarket) {
  for (const o of c.outcomes) player(title(polymarket(c, o.outcome)), o.pt, o.en, c.category);
  // A type or a line that does not match is not guessed.
  const wrong = title(polymarket(c, c.outcomes[0].outcome, { line: 99.5 }));
  assert.ok(!wrong.endsWith(' - ' + c.outcomes[0].pt), wrong);
}
for (const c of cases.sxbet) {
  for (const side of ['over', 'under']) {
    const text = 'Team A vs Team B - ' + c[side + '_pt'];
    player(title({ _platform: 'sxbet', title: text, outcome: c[side] }), c[side + '_pt'], c[side + '_en'], 'Futebol Americano');
  }
}
// Team totals keep their own groups.
equal(B.describe('Arizona vs Dallas - Arizona Over 27.5 pontos', 'Futebol Americano'), 'Over pontos — Um time — Partida inteira');
equal(B.marketType(B.describe('Lakers vs Celtics - Lakers Over 45.5 rebotes', 'Basquete')), 'Over');

ctx.localStorage.setItem('betty:idioma', 'en');
ctx.document = { documentElement: {}, getElementById: () => null };
for (const f of ['i18n.js', 'i18n-en.js']) vm.runInContext(fs.readFileSync(path.join(ui, f), 'utf8'), ctx);
for (const [pt, en] of english) {
  equal(ctx.BettyI18n.tTitulo(pt), en);
  const statistic = en.replace(/^.+ (?:Over|Under) [\d.]+ /, '');
  assert.ok(ctx.BettyI18n.tituloContem(pt, statistic), statistic);
  assert.ok(pt.toLowerCase().includes(ctx.BettyI18n.termoNoIndice(statistic) || statistic), 'search: ' + statistic);
}
for (const [group, text] of spreadLabels) for (const shown of [ctx.BettyI18n.tRotulo(group), ctx.BettyI18n.tTitulo(text)]) assert.doesNotMatch(shown, /pontos|gols|mapas|Negativo|Partida|Handicap de/);
console.log(checked + ' player prop and NO checks ok');
