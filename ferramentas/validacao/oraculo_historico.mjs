// Oráculo dos filtros do Histórico: a regra em JS (`correspondeFiltrosHist`,
// usada no CSV e na leitura sem índice) contra o SQL do Rust (`history.rs`,
// `filtros()`), com contagem e lucro de várias combinações de filtros.
//
// 1. Lista de rotas (os parâmetros saem do `parametrosFiltroHist()` real):
//      node oraculo_historico.mjs urls <pasta ui> <urls.txt>
// 2. Despejo no Rust, sobre uma CÓPIA do banco:
//      BETTY_COMPARAR_DB=<cópia> BETTY_COMPARAR_URLS=<urls.txt> BETTY_COMPARAR_SAIDA=<despejo.jsonl>
//      cargo test --release --lib -- --ignored --exact api::tests::despejar_rotas_para_comparacao
// 3. Comparação (com um controle negativo no fim):
//      node oraculo_historico.mjs comparar <pasta ui> <despejo.jsonl>
//
// O despejo tem dados reais da conta: apague no fim.
import fs from 'node:fs';
import vm from 'node:vm';
import { carregarUi } from './contexto_ui.mjs';

const [modo, ui, arquivo] = process.argv.slice(2);
const ctx = carregarUi(ui);
const vmRun = codigo => JSON.parse(ctxRun(`JSON.stringify((() => { ${codigo} })())`));
function ctxRun(codigo) { return vm.runInContext(codigo, ctx); }

// Combinações: cada opção de cada filtro sozinha, algumas juntas, períodos e buscas.
function combinacoes() {
  const base = vmRun(`return { odds: BettyOddsRanges.ranges.map(r => r.id), mercados: BettyMarketBreakdown.MARKET_TYPES, categorias: ORDEM_CATEGORIA, casas: CASAS_STAKE };`);
  const c = [{}];
  for (const casa of base.casas) c.push({ casa: [casa] });
  c.push({ casa: ['kalshi', 'polymarket'] }, { casa: ['sxbet', 'betdex', 'cloudbet', 'predict'] });
  for (const cat of base.categorias) c.push({ categoria: [cat] });
  c.push({ categoria: ['Futebol', 'Basquete', 'Tênis'] });
  for (const m of base.mercados) c.push({ mercado: [m] });
  c.push({ mercado: ['Over', 'Under'] });
  for (const o of base.odds) c.push({ odds: [o] });
  c.push({ odds: [base.odds[0], base.odds.at(-1)] });
  for (const r of ['win', 'loss', 'void']) c.push({ resultado: [r] });
  c.push({ resultado: ['win', 'void'] }, { lado: ['lay'] }, { lado: ['back'] }, { lado: ['lay'], resultado: ['win'] });
  c.push({ inicio: '2026-10-01', fim: '2026-10-31' }, { inicio: '2026-11-01' }, { fim: '2026-06-30' }, { inicio: '2026-11-15', fim: '2026-11-15' });
  for (const b of ['vs', 'over', 'will', 'lakers', 'flamengo', 'empate', 'são', '100%', 'a_b']) c.push({ busca: b });
  c.push(
    { casa: ['kalshi'], resultado: ['loss'], odds: [base.odds[2]] },
    { categoria: ['Futebol'], mercado: ['ML'], inicio: '2026-09-01', fim: '2026-11-30' },
    { casa: ['polymarket'], busca: 'will', resultado: ['win'] },
    { categoria: ['Basquete'], mercado: ['Over', 'Spread'], resultado: ['loss', 'void'], inicio: '2026-08-01' },
    { casa: ['sxbet', 'betdex'], lado: ['lay', 'back'], busca: 'vs' }
  );
  return c;
}
function aplicar(combo) {
  return `
    for (const nome of Object.keys(hist.sel)) hist.sel[nome] = ${JSON.stringify(combo)}[nome] || [];
    hist.inicio = ${JSON.stringify(combo.inicio || '')}; hist.fim = ${JSON.stringify(combo.fim || '')};
    hist.busca = ${JSON.stringify(combo.busca || '')}; hist.atalho = 'custom';`;
}

if (modo === 'urls') {
  ctxRun('hist.carregadoPara = "fixo";');
  const linhas = ['/api/settings', '/api/history/closed/export'];
  for (const combo of combinacoes()) {
    linhas.push('/api/history/closed/stats?summaryOnly=1&' + vmRun(`${aplicar(combo)} return parametrosFiltroHist().toString();`));
  }
  fs.writeFileSync(arquivo, linhas.join('\n') + '\n');
  console.log(`${linhas.length} rotas em ${arquivo}`);
} else if (modo === 'comparar') {
  const respostas = fs.readFileSync(arquivo, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const porUrl = new Map(respostas.map(r => [r.url, r]));
  const config = porUrl.get('/api/settings')?.body?.config;
  const fechados = porUrl.get('/api/history/closed/export')?.body?.fechados;
  if (!Array.isArray(fechados)) throw new Error('o despejo não tem GET /api/history/closed/export');
  ctxRun(`hist.carregadoPara = "fixo"; aplicarObjetoConfiguracao(${JSON.stringify(config || {})}); globalThis.__fechados = ${JSON.stringify(fechados)};`);
  const comparar = (estragar) => {
    let iguais = 0, diferentes = 0;
    const exemplos = [];
    for (const combo of combinacoes()) {
      const js = vmRun(`${aplicar(combo)}
        // Controle negativo: some uma aposta a cada 97 e soma um centavo a cada 41.
        const lista = __fechados.filter((d, i) => !(${estragar} && i % 97 === 0) && apostaNoPeriodoFechadasConfigurado(d) && correspondeFiltrosHist(d));
        return { url: '/api/history/closed/stats?summaryOnly=1&' + parametrosFiltroHist().toString(), n: lista.length,
          lucro: lista.reduce((s, d, i) => s + (Number(d.realizedPnl || 0) || 0) + (${estragar} && i % 41 === 0 ? 0.01 : 0), 0) };`);
      const r = porUrl.get(js.url);
      if (!r || r.status !== 200) throw new Error('sem resposta do Rust para ' + js.url);
      const rust = { n: Number(r.body.total.total), lucro: Number(r.body.total.lucroD) };
      const ok = rust.n === js.n && Math.abs(rust.lucro - js.lucro) < 1e-6;
      if (ok) iguais++;
      else { diferentes++; if (exemplos.length < 8) exemplos.push({ combo, js, rust }); }
    }
    return { iguais, diferentes, exemplos };
  };
  const r = comparar(false);
  const total = fechados.length;
  console.log(`${total} apostas no export; ${r.iguais} combinações iguais, ${r.diferentes} diferentes`);
  for (const e of r.exemplos) console.log(JSON.stringify(e));
  const neg = comparar(true);
  console.log(`controle negativo (lucro estragado em parte das apostas): ${neg.diferentes} de ${neg.iguais + neg.diferentes} combinações acusadas`);
  process.exitCode = r.diferentes || !neg.diferentes ? 1 : 0;
} else {
  console.error('uso: node oraculo_historico.mjs urls|comparar <pasta ui> <arquivo>');
  process.exitCode = 2;
}
