// Histórico: filtros de várias opções, faixa com os números do recorte,
// tabela agrupada por dia, ligação com o calendário e exportação CSV.
//
// Mesmo padrão das Estatísticas (classes `.est-*` e `.visao-*`). Os filtros
// valem para a lista (`/api/history/closed/query`), para o calendário
// (`/calendar`) e para o CSV. O SQL fica em `history.rs` (`filtros()`); a
// mesma regra em JS (`correspondeFiltrosHist`) serve o CSV e a leitura sem
// índice, e as duas precisam dar o mesmo resultado.
//
// Carregado depois do dashboard.js: usa as funções e constantes globais dele.

const FILTROS_HIST = {
casa: { param: "platform", rotulo: "Casas", todas: "Todas", faceta: "casas" },
categoria: { param: "category", rotulo: "Categorias", todas: "Todas", faceta: "categorias" },
mercado: { param: "market", rotulo: "Mercados", todas: "Todos", faceta: "mercados" },
odds: { param: "oddsRange", rotulo: "Odds", todas: "Todas", faceta: "odds" },
resultado: { param: "result", rotulo: "Resultado", todas: "Todos", faceta: "resultados" },
lado: { param: "side", rotulo: "Lado", todas: "Todos", faceta: "lados" }
};
// Ids iguais aos do `history.rs` (`RESULTADOS`, `lado_sql`).
const RESULTADOS_HIST = [["win", "Ganhas"], ["loss", "Perdidas"], ["void", "Devolvidas"]];
const LADOS_HIST = [["back", "Back"], ["lay", "Lay"]];
const HIST_STORAGE_PREFIX = "betty:historyFilters:";

const hist = {
sel: { casa: [], categoria: [], mercado: [], odds: [], resultado: [], lado: [] },
atalho: "tudo", inicio: "", fim: "", busca: "", unidade: "dolar",
carregadoPara: null,
resumo: null, resumoChave: "", resumoPendente: null,
aberto: null, buscaOpcoes: {},
calMes: new Date(), calAberto: false, calCampo: "start",
diasPagina: null
};

// ---- Regras de uma aposta (as mesmas do SQL) ----
// Ganha (PnL positivo), perdida (negativo) ou devolvida (zero), como `won`/`losses` no índice.
function resultadoDaAposta(d) {
const pnl = Number(d?.realizedPnl || 0) || 0;
return pnl > 0 ? "win" : pnl < 0 ? "loss" : "void";
}
// "Lay": aposta contra numa exchange ("Jogo - Lay X" na BetDEX, "Jogo - Not X" na SX Bet).
function ladoDaAposta(d, titulo = tituloExibicao(d)) {
const t = String(titulo || "");
return t.includes(" - Lay ") || (casaDaAposta(d) === "sxbet" && t.includes(" - Not ")) ? "lay" : "back";
}
// ROI de uma aposta em %, como o `sort=roi` do backend (sem stake, 0).
function roiDaAposta(d) {
const stake = Number(getStake(d)) || 0;
return stake > 0 ? (Number(d?.realizedPnl || 0) || 0) / stake * 100 : 0;
}
function correspondePeriodoHist(d) {
if (!hist.inicio && !hist.fim) return true;
const data = chaveDataInicioEstat(d);
if (!data) return false;
return (!hist.inicio || data >= hist.inicio) && (!hist.fim || data <= hist.fim);
}
// Mesmos filtros do backend (`history.rs`), para o CSV e a leitura sem índice.
// O recorte por casa configurado em Configurações fica de fora: quem chama aplica.
function correspondeFiltrosHist(d) {
const s = hist.sel;
if (s.casa.length && !s.casa.includes(casaDaAposta(d))) return false;
const categoria = classificarAposta(d);
if (s.categoria.length && !s.categoria.includes(categoria)) return false;
if (s.odds.length && !s.odds.some(id => BettyOddsRanges.matches(getOddNum(d), id))) return false;
const titulo = tituloExibicao(d);
if (s.mercado.length && !s.mercado.includes(BettyMarketBreakdown.marketType(BettyMarketBreakdown.describe(titulo, categoria)))) return false;
if (s.resultado.length && !s.resultado.includes(resultadoDaAposta(d))) return false;
if (s.lado.length && !s.lado.includes(ladoDaAposta(d, titulo))) return false;
if (!correspondePeriodoHist(d)) return false;
const termo = termoBuscaHist();
return !termo || BettyI18n.tituloContem(titulo, termo);
}
function termoBuscaHist() { return String(hist.busca || "").toLowerCase().trim(); }

// ---- Estado salvo ----
function chaveHistSalvo() { return HIST_STORAGE_PREFIX + (BETTY_USER?.id || "local"); }
function carregarFiltrosHist() {
const chave = chaveHistSalvo();
if (hist.carregadoPara === chave) return;
hist.carregadoPara = chave;
try {
const salvo = JSON.parse(localStorage.getItem(chave) || "null") || {};
const lista = (v, valido) => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === "string" && valido(x)))] : [];
hist.inicio = /^\d{4}-\d{2}-\d{2}$/.test(salvo.inicio || "") ? salvo.inicio : "";
hist.fim = /^\d{4}-\d{2}-\d{2}$/.test(salvo.fim || "") ? salvo.fim : "";
hist.atalho = typeof salvo.atalho === "string" ? salvo.atalho : "tudo";
hist.sel.casa = lista(salvo.casas, v => CASAS_STAKE.includes(v));
hist.sel.categoria = lista(salvo.categorias, v => v !== "todos");
hist.sel.mercado = lista(salvo.mercados, v => BettyMarketBreakdown.MARKET_TYPES.includes(v));
hist.sel.odds = lista(salvo.odds, v => Boolean(BettyOddsRanges.get(v)));
hist.sel.resultado = lista(salvo.resultados, v => RESULTADOS_HIST.some(([id]) => id === v));
hist.sel.lado = lista(salvo.lados, v => LADOS_HIST.some(([id]) => id === v));
hist.unidade = salvo.unidade === "stake" ? "stake" : "dolar";
} catch (_) {
hist.inicio = ""; hist.fim = ""; hist.atalho = "tudo";
for (const nome of Object.keys(hist.sel)) hist.sel[nome] = [];
}
atualizarAtalhoRelativoHist();
}
function salvarFiltrosHist() {
try {
localStorage.setItem(chaveHistSalvo(), JSON.stringify({
inicio: hist.inicio, fim: hist.fim, atalho: hist.atalho, unidade: hist.unidade,
casas: hist.sel.casa, categorias: hist.sel.categoria, mercados: hist.sel.mercado,
odds: hist.sel.odds, resultados: hist.sel.resultado, lados: hist.sel.lado
}));
} catch (_) {}
}
// Atalhos relativos ("30 dias") acompanham o calendário mesmo após reabrir o app.
function datasDoAtalhoHist(atalho) {
const hoje = ymdBrasil(new Date());
return {
hoje: [hoje, hoje], "7": [ymdOffset(-6), hoje], "30": [ymdOffset(-29), hoje],
mes: [primeiroDiaMes(0), hoje], mesant: [primeiroDiaMes(-1), ultimoDiaMes(-1)], ano: [hoje.slice(0, 4) + "-01-01", hoje]
}[atalho] || null;
}
function atualizarAtalhoRelativoHist() {
const datas = datasDoAtalhoHist(hist.atalho);
if (datas) [hist.inicio, hist.fim] = datas;
else if (hist.atalho !== "custom") { hist.atalho = "tudo"; hist.inicio = ""; hist.fim = ""; }
}

// ---- Parâmetros para o backend ----
function parametrosFiltroHist() {
const s = hist.sel;
const params = new URLSearchParams({
platform: s.casa.join(",") || "todas",
category: s.categoria.join(",") || "todos",
oddsRange: s.odds.join(",") || "todas"
});
if (s.mercado.length) params.set("market", s.mercado.join(","));
if (s.resultado.length) params.set("result", s.resultado.join(","));
if (s.lado.length) params.set("side", s.lado.join(","));
if (hist.inicio) params.set("start", hist.inicio);
if (hist.fim) params.set("end", hist.fim);
const termo = termoBuscaHist();
if (termo) {
params.set("title", termo);
// Em inglês, procura também as palavras que o índice guarda em português.
const termoIndice = BettyI18n.termoNoIndice(termo);
if (termoIndice) params.set("titleAlt", termoIndice);
}
return params;
}
function chaveFiltrosHist() { return parametrosFiltroHist().toString(); }
function filtrosHistAtivos() {
return Object.values(hist.sel).some(v => v.length) || Boolean(hist.inicio || hist.fim || termoBuscaHist());
}

// ---- Opções de cada filtro ----
function facetaHist(nome) {
const lista = hist.resumo?.facetas?.[FILTROS_HIST[nome].faceta];
return Array.isArray(lista) ? new Map(lista.map(r => [String(r.chave), { total: Number(r.total) || 0 }])) : null;
}
// [{valor, rotulo, icone, grupo}] na ordem de exibição. Opções sem apostas
// continuam listadas quando já estão selecionadas, para poderem ser desmarcadas.
function opcoesFiltroHist(nome) {
const faceta = facetaHist(nome);
const sel = new Set(hist.sel[nome]);
const presente = v => sel.has(v) || !faceta || faceta.has(v);
if (nome === "casa") {
return CASAS_STAKE.filter(c => BETTY_CONNECTIONS?.[c] || faceta?.has(c) || sel.has(c))
.map(c => ({ valor: c, rotulo: NOMES_CASAS[c], icone: `<img class="casa-logo" src="/assets/platforms/${c}.png" alt="">` }));
}
if (nome === "categoria") {
const conhecidas = ORDEM_CATEGORIA.filter(presente);
const extras = [...(faceta?.keys() || []), ...sel].filter(c => !ORDEM_CATEGORIA.includes(c));
return [...conhecidas, ...new Set(extras)].map(c => ({ valor: c, rotulo: tx(c), icone: iconeCategoria(c), grupo: ehCategoriaEsporte(c) ? "Esportes" : "Outros temas" }));
}
if (nome === "mercado") return BettyMarketBreakdown.MARKET_TYPES.filter(presente).map(t => ({ valor: t, rotulo: tx(t) }));
if (nome === "odds") return BettyOddsRanges.ranges.map(r => ({ valor: r.id, rotulo: BettyI18n.tRotulo(r.label) }));
if (nome === "resultado") return RESULTADOS_HIST.map(([valor, rotulo]) => ({ valor, rotulo: tx(rotulo), icone: `<span class="hist-marca ${valor}" aria-hidden="true"></span>` }));
// "Back" e "Lay" são jargão de exchange: iguais nos dois idiomas.
return LADOS_HIST.map(([valor, rotulo]) => ({ valor, rotulo }));
}
// O lado só interessa a quem usa exchange (BetDEX, SX Bet) ou já filtrou por ele.
function mostrarFiltroLadoHist() {
return Boolean(BETTY_CONNECTIONS?.betdex || BETTY_CONNECTIONS?.sxbet || hist.sel.lado.length || (facetaHist("lado")?.get("lay")?.total || 0) > 0);
}
function rotuloSelecaoHist(nome) {
const sel = hist.sel[nome];
if (!sel.length) return tx(FILTROS_HIST[nome].todas);
const opcoes = opcoesFiltroHist(nome);
const rotulo = v => opcoes.find(o => o.valor === v)?.rotulo || tx(v);
if (sel.length <= 2) return sel.map(rotulo).join(", ");
const fora = opcoes.filter(o => !sel.includes(o.valor));
if (fora.length && fora.length <= 2 && nome !== "odds") return tx("Exceto {lista}", { lista: fora.map(o => o.rotulo).join(", ") });
return tx("{n} selecionadas", { n: sel.length });
}
function rotuloPeriodoHist() {
const rotulos = Object.fromEntries(ATALHOS_PERIODO_ESTAT);
if (hist.atalho !== "custom" && rotulos[hist.atalho]) return tx(rotulos[hist.atalho]);
if (!hist.inicio && !hist.fim) return tx("Tudo");
if (hist.inicio && hist.inicio === hist.fim) return BettyI18n.dataYmd(hist.inicio);
return (BettyI18n.dataYmd(hist.inicio) || "…") + " – " + (BettyI18n.dataYmd(hist.fim) || "…");
}
function atualizarBotoesFiltroHist() {
for (const nome of [...Object.keys(FILTROS_HIST), "periodo"]) {
const valor = document.getElementById("histValor-" + nome);
const botao = document.getElementById("histBtn-" + nome);
const ativo = nome === "periodo" ? Boolean(hist.inicio || hist.fim) : hist.sel[nome].length > 0;
if (valor) valor.textContent = nome === "periodo" ? rotuloPeriodoHist() : rotuloSelecaoHist(nome);
if (botao) botao.classList.toggle("ativo", ativo);
}
const lado = document.querySelector('.hist-filtros .est-f[data-filtro="lado"]');
if (lado) lado.hidden = !mostrarFiltroLadoHist();
const limpar = document.getElementById("histLimpar");
if (limpar) limpar.hidden = !filtrosHistAtivos();
const busca = document.getElementById("histBusca");
if (busca && busca.value !== hist.busca && document.activeElement !== busca) busca.value = hist.busca;
document.querySelectorAll(".hist-unidade button").forEach(b => {
const on = b.dataset.unidade === hist.unidade;
b.classList.toggle("on", on);
b.setAttribute("aria-pressed", String(on));
});
const texto = data => data ? BettyI18n.dataYmd(data) : tx("dd/mm/aaaa");
for (const [campo, data] of [["Start", hist.inicio], ["End", hist.fim]]) {
const v = document.getElementById(`histDate${campo}Value`);
const b = document.getElementById(`histDate${campo}Button`);
if (v) v.textContent = texto(data);
if (b) b.classList.toggle("active", Boolean(data));
}
if (hist.aberto) renderPopFiltroHist(hist.aberto);
}

// ---- Mudanças de filtro ----
let temporizadorFiltrosHist = null;
function aoMudarFiltrosHist({ adiar = false } = {}) {
salvarFiltrosHist();
atualizarBotoesFiltroHist();
clearTimeout(temporizadorFiltrosHist);
const aplicar = () => {
paginaAtual = 1;
atualizarHistorico();
};
if (adiar) temporizadorFiltrosHist = setTimeout(aplicar, 200);
else aplicar();
}
// Redesenha o que estiver aberto no Histórico com os filtros atuais.
function atualizarHistorico() {
if (secaoAtual !== "historico") return;
renderResumoHist();
if (viewAtual === "calendario") renderProfitCalendar();
else if (viewAtual === "posicoes" && abaAtual === "fechado") aplicarFiltros();
}
// Chamada ao entrar no Histórico (lista ou calendário).
function prepararHistorico() {
carregarFiltrosHist();
atualizarAtalhoRelativoHist();
profitCalendarState.unit = hist.unidade === "stake" ? "stake" : "usd";
atualizarBotoesFiltroHist();
renderResumoHist();
}
function aplicarSelecaoHist(nome, valores) {
const todas = opcoesFiltroHist(nome).map(o => o.valor);
let lista = [...new Set(valores)];
// Marcar todas as opções é o mesmo que não filtrar.
if (lista.length && todas.length && todas.every(v => lista.includes(v)) && lista.every(v => todas.includes(v))) lista = [];
hist.sel[nome] = lista;
aoMudarFiltrosHist();
}
function marcarOpcaoHist(nome, el) {
const valor = el?.value;
if (!FILTROS_HIST[nome] || valor == null) return;
const base = hist.sel[nome].length ? hist.sel[nome] : opcoesFiltroHist(nome).map(o => o.valor);
aplicarSelecaoHist(nome, el.checked ? [...base, valor] : base.filter(v => v !== valor));
}
function marcarTodasHist(nome) {
if (FILTROS_HIST[nome]) aplicarSelecaoHist(nome, []);
}
function somenteOpcaoHist(nome, el) {
const valor = el?.dataset?.valor;
if (!FILTROS_HIST[nome] || valor == null) return;
const sel = hist.sel[nome];
aplicarSelecaoHist(nome, sel.length === 1 && sel[0] === valor ? [] : [valor]);
}
function buscarOpcaoHist(nome, el) {
hist.buscaOpcoes[nome] = el?.value || "";
const termo = hist.buscaOpcoes[nome].trim().toLowerCase();
document.querySelectorAll(`#histPop-${nome} .est-op-linha`).forEach(linha => {
linha.hidden = Boolean(termo) && !linha.dataset.busca.includes(termo);
});
}
function buscarHist(el) {
hist.busca = el?.value || "";
aoMudarFiltrosHist({ adiar: true });
}
function selecionarAtalhoHist(atalho) {
hist.atalho = datasDoAtalhoHist(atalho) ? atalho : "tudo";
atualizarAtalhoRelativoHist();
aoMudarFiltrosHist();
}
function definirPeriodoHist(inicio, fim) {
if (inicio && fim && inicio > fim) [inicio, fim] = [fim, inicio];
hist.inicio = inicio || "";
hist.fim = fim || "";
const atalho = ATALHOS_PERIODO_ESTAT.map(([id]) => id).find(id => {
const datas = datasDoAtalhoHist(id);
return datas ? datas[0] === hist.inicio && datas[1] === hist.fim : !hist.inicio && !hist.fim;
});
hist.atalho = atalho || "custom";
aoMudarFiltrosHist();
}
function limparFiltrosHist() {
for (const nome of Object.keys(hist.sel)) hist.sel[nome] = [];
hist.atalho = "tudo"; hist.inicio = ""; hist.fim = ""; hist.busca = "";
const busca = document.getElementById("histBusca");
if (busca) busca.value = "";
aoMudarFiltrosHist();
}
function definirUnidadeHist(unidade) {
if ((unidade !== "dolar" && unidade !== "stake") || hist.unidade === unidade) return;
hist.unidade = unidade;
profitCalendarState.unit = unidade === "stake" ? "stake" : "usd";
salvarFiltrosHist();
atualizarBotoesFiltroHist();
renderFaixaHist();
if (viewAtual === "calendario") { pintarProfitCalendar(); renderProfitCalendarDetail(); }
else if (viewAtual === "posicoes" && abaAtual === "fechado") renderizarTabela(listaPaginaHist);
}
// Leva para o Histórico com os filtros de outra tela (Estatísticas, calendário).
function abrirHistoricoCom({ casas, categorias, mercados, odds, inicio = "", fim = "", atalho } = {}) {
carregarFiltrosHist();
for (const nome of Object.keys(hist.sel)) hist.sel[nome] = [];
hist.sel.casa = [...(casas || [])];
hist.sel.categoria = [...(categorias || [])];
hist.sel.mercado = [...(mercados || [])];
hist.sel.odds = [...(odds || [])];
hist.busca = "";
hist.inicio = inicio; hist.fim = fim;
hist.atalho = atalho && datasDoAtalhoHist(atalho) ? atalho : inicio || fim ? "custom" : "tudo";
atualizarAtalhoRelativoHist();
salvarFiltrosHist();
modoHistorico = "lista";
paginaAtual = 1;
irPara("historico");
rolarParaOTopoHist();
}
// "Ver no Histórico" das Estatísticas: os filtros de lá, mais a linha clicada.
function verNoHistoricoEstat(filtro, valor, ev) {
ev?.stopPropagation?.();
const s = selecaoEstat;
const recorte = { casas: s.casa, categorias: s.categoria, mercados: s.mercado, odds: s.odds, inicio: dataInicioEstat, fim: dataFimEstat, atalho: atalhoPeriodoEstat };
const chave = { casa: "casas", categoria: "categorias", mercado: "mercados", odds: "odds" }[filtro];
if (chave && typeof valor === "string") recorte[chave] = [valor];
abrirHistoricoCom(recorte);
}
function verNoHistoricoEstatLinha(filtro, el, ev) {
verNoHistoricoEstat(filtro, el?.dataset?.valor, ev);
}
// Calendário: "Ver na lista" mostra as apostas do dia com os mesmos filtros.
function verDiaNaListaHist(dia) {
if (!/^\d{4}-\d{2}-\d{2}$/.test(dia || "")) return;
hist.inicio = dia; hist.fim = dia; hist.atalho = "custom";
salvarFiltrosHist();
modoHistorico = "lista";
paginaAtual = 1;
irPara("historico");
rolarParaOTopoHist();
}
// O body é quem rola na janela do app.
function rolarParaOTopoHist() {
for (const el of [document.body, document.scrollingElement, document.querySelector(".main")]) if (el?.scrollTo) el.scrollTo({ top: 0 });
}

// ---- Painéis dos filtros ----
function renderPopFiltroHist(nome) {
const pop = document.getElementById("histPop-" + nome);
if (!pop) return;
if (nome === "periodo") {
const atalhos = document.getElementById("histAtalhos");
if (atalhos) atalhos.innerHTML = ATALHOS_PERIODO_ESTAT.map(([id, rotulo]) =>
`<button type="button" class="est-atalho${hist.atalho === id ? " on" : ""}" data-on-click="selecionarAtalhoHist('${id}')">${escapeHtml(tx(rotulo))}</button>`).join("");
return;
}
const opcoes = opcoesFiltroHist(nome);
const faceta = facetaHist(nome);
const sel = hist.sel[nome];
const marcada = v => !sel.length || sel.includes(v);
const fmtN = n => Number(n || 0).toLocaleString(BettyI18n.locale);
const lista = pop.querySelector(".est-opcoes");
const rolagem = lista ? lista.scrollTop : 0;
// O painel é redesenhado a cada mudança: devolve o foco ao mesmo controle.
const ativo = pop.contains(document.activeElement) ? document.activeElement : null;
const focoAntes = ativo ? { so: ativo.matches(".est-so"), valor: ativo.value ?? "", dado: ativo.dataset?.valor ?? "", busca: ativo.type === "search" } : null;
const busca = opcoes.length > 8 ? `<div class="est-busca"><input type="search" placeholder="${escapeHtml(tx("Buscar"))}" aria-label="${escapeHtml(tx("Buscar"))}" value="${escapeHtml(hist.buscaOpcoes[nome] || "")}" data-on-input="buscarOpcaoHist('${nome}', this)"></div>` : "";
let grupoAtual = null;
const linhas = opcoes.map(o => {
const n = faceta ? (faceta.get(o.valor)?.total || 0) : null;
const cab = o.grupo && o.grupo !== grupoAtual ? `<div class="est-op-grupo">${escapeHtml(tx(o.grupo))}</div>` : "";
grupoAtual = o.grupo || grupoAtual;
const so = sel.length === 1 && sel[0] === o.valor;
return `${cab}<div class="est-op-linha${n === 0 ? " vazia" : ""}" data-busca="${escapeHtml(String(o.rotulo).toLowerCase())}">
<label class="est-op"><input type="checkbox" value="${escapeHtml(o.valor)}"${marcada(o.valor) ? " checked" : ""} data-on-change="marcarOpcaoHist('${nome}', this)">${o.icone || ""}<span class="est-op-nome">${escapeHtml(o.rotulo)}</span>${n == null ? "" : `<span class="est-op-n">${fmtN(n)}</span>`}</label>
<button type="button" class="est-so${so ? " on" : ""}" data-valor="${escapeHtml(o.valor)}" data-on-click="somenteOpcaoHist('${nome}', this)" title="${escapeHtml(so ? tx("Voltar a todas") : tx("Mostrar só esta"))}">${escapeHtml(so ? tx("Todas") : tx("Só"))}</button>
</div>`;
}).join("");
const totalTodas = faceta ? [...faceta.values()].reduce((s, r) => s + r.total, 0) : null;
const nota = nome === "lado" ? tx("Lay é a aposta contra numa exchange (BetDEX, SX Bet).")
: nome === "resultado" ? tx("Devolvida: PnL zero (anulada, empate ou venda pelo preço de entrada).")
: tx("Números: apostas fechadas com os outros filtros aplicados.");
pop.innerHTML = `${busca}<div class="est-op-linha est-op-todas"><label class="est-op"><input type="checkbox"${sel.length ? "" : " checked"} data-on-change="marcarTodasHist('${nome}')"${sel.length ? "" : " disabled"}><span class="est-op-nome">${escapeHtml(tx(FILTROS_HIST[nome].todas))}</span>${totalTodas == null ? "" : `<span class="est-op-n">${fmtN(totalTodas)}</span>`}</label></div>
<div class="est-opcoes">${linhas || `<p class="est-op-vazio">${escapeHtml(tx("Sem opções para os filtros atuais"))}</p>`}</div>
<p class="est-pop-nota">${escapeHtml(nota)}</p>`;
const novaLista = pop.querySelector(".est-opcoes");
if (novaLista) novaLista.scrollTop = rolagem;
if (hist.buscaOpcoes[nome]) buscarOpcaoHist(nome, { value: hist.buscaOpcoes[nome] });
if (focoAntes) {
const alvo = focoAntes.busca ? pop.querySelector(".est-busca input")
: focoAntes.so ? [...pop.querySelectorAll(".est-so")].find(el => el.dataset.valor === focoAntes.dado)
: [...pop.querySelectorAll("input[type=checkbox]")].find(el => el.value === focoAntes.valor);
alvo?.focus({ preventScroll: true });
}
}
function abrirFiltroHist(nome, ev) {
ev?.stopPropagation?.();
if (hist.aberto === nome) { fecharFiltroHist(); return; }
fecharFiltroHist();
fecharCsvHist();
const pop = document.getElementById("histPop-" + nome);
const botao = document.getElementById("histBtn-" + nome);
if (!pop || !botao) return;
hist.aberto = nome;
renderPopFiltroHist(nome);
pop.hidden = false;
botao.setAttribute("aria-expanded", "true");
// Abre para a esquerda quando não cabe à direita do botão.
pop.classList.remove("a-direita");
if (botao.getBoundingClientRect().left + pop.offsetWidth > window.innerWidth - 12) pop.classList.add("a-direita");
pop.querySelector(".est-busca input, input:not([disabled]), button")?.focus({ preventScroll: true });
document.addEventListener("pointerdown", fecharFiltroHistFora, true);
document.addEventListener("keydown", teclaFiltroHist, true);
}
function fecharFiltroHist() {
if (!hist.aberto) return;
const nome = hist.aberto;
hist.aberto = null;
const pop = document.getElementById("histPop-" + nome);
if (pop) pop.hidden = true;
document.getElementById("histBtn-" + nome)?.setAttribute("aria-expanded", "false");
if (hist.calAberto) fecharCalendarioHist();
document.removeEventListener("pointerdown", fecharFiltroHistFora, true);
document.removeEventListener("keydown", teclaFiltroHist, true);
}
function fecharFiltroHistFora(ev) {
const caixa = document.querySelector(`.hist-filtros .est-f[data-filtro="${hist.aberto}"]`);
const calendario = document.getElementById("histDatePopup");
if (caixa?.contains(ev.target) || calendario?.contains(ev.target)) return;
fecharFiltroHist();
}
function teclaFiltroHist(ev) {
if (ev.key !== "Escape") return;
if (hist.calAberto) { fecharCalendarioHist(); return; }
const botao = document.getElementById("histBtn-" + hist.aberto);
fecharFiltroHist();
botao?.focus();
}

// ---- Calendário do período (De / Até) ----
function toggleCalendarioHist(campo, ev) {
ev?.stopPropagation?.();
const popup = document.getElementById("histDatePopup");
if (!popup) return;
if (hist.calAberto && hist.calCampo === campo) { fecharCalendarioHist(); return; }
hist.calCampo = campo;
const selecionada = campo === "start" ? hist.inicio : hist.fim;
const base = selecionada ? selecionada.split("-").map(Number) : null;
const hoje = new Date();
hist.calMes = base ? new Date(base[0], base[1] - 1, 1) : new Date(hoje.getFullYear(), hoje.getMonth(), 1);
renderCalendarioHist();
hist.calAberto = true;
popup.classList.add("open");
document.getElementById(`histDate${campo === "start" ? "Start" : "End"}Button`)?.setAttribute("aria-expanded", "true");
requestAnimationFrame(posicionarCalendarioHist);
}
function fecharCalendarioHist() {
const popup = document.getElementById("histDatePopup");
if (popup) { popup.classList.remove("open"); popup.style.top = ""; popup.style.left = ""; }
document.getElementById("histDateStartButton")?.setAttribute("aria-expanded", "false");
document.getElementById("histDateEndButton")?.setAttribute("aria-expanded", "false");
hist.calAberto = false;
}
function posicionarCalendarioHist() {
const popup = document.getElementById("histDatePopup");
const botao = document.getElementById(`histDate${hist.calCampo === "start" ? "Start" : "End"}Button`);
if (!popup || !botao || !popup.classList.contains("open")) return;
const r = botao.getBoundingClientRect();
const margem = 8, largura = popup.offsetWidth || 260, altura = popup.offsetHeight || 330;
let esquerda = Math.max(margem, Math.min(r.left, window.innerWidth - largura - margem));
let topo = r.bottom + 8;
if (topo + altura > window.innerHeight - margem) topo = Math.max(margem, r.top - altura - 8);
popup.style.left = `${esquerda}px`;
popup.style.top = `${topo}px`;
}
function navegarMesCalendarioHist(delta, ev) {
ev?.stopPropagation?.();
hist.calMes = new Date(hist.calMes.getFullYear(), hist.calMes.getMonth() + delta, 1);
renderCalendarioHist();
}
function renderCalendarioHist() {
const popup = document.getElementById("histDatePopup");
if (!popup) return;
const ano = hist.calMes.getFullYear(), mes = hist.calMes.getMonth();
const nomesMes = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const primeiroDia = new Date(ano, mes, 1).getDay(), diasNoMes = new Date(ano, mes + 1, 0).getDate(), diasMesAnterior = new Date(ano, mes, 0).getDate();
const pad2 = n => String(n).padStart(2, "0"), hoje = ymdBrasil(new Date());
const selecionada = hist.calCampo === "start" ? hist.inicio : hist.fim;
let celulas = "";
for (let i = primeiroDia - 1; i >= 0; i--) celulas += `<div class="day other">${diasMesAnterior - i}</div>`;
for (let dia = 1; dia <= diasNoMes; dia++) {
const ymd = `${ano}-${pad2(mes + 1)}-${pad2(dia)}`;
const noIntervalo = hist.inicio && hist.fim && ymd >= hist.inicio && ymd <= hist.fim;
const classe = "day" + (ymd === hoje ? " today" : "") + (ymd === selecionada ? " selected" : noIntervalo ? " in-range" : "");
celulas += `<div class="${classe}" data-on-click="selecionarDiaHist('${ymd}', event)">${dia}</div>`;
}
const resto = (primeiroDia + diasNoMes) % 7;
if (resto) for (let dia = 1; dia <= 7 - resto; dia++) celulas += `<div class="day other">${dia}</div>`;
const dows = tx("D S T Q Q S S").split(" ");
popup.innerHTML = `<div class="date-popup-head"><span>${tx("{mes} de {ano}", { mes: tx(nomesMes[mes]), ano })}</span><div class="date-popup-nav"><button type="button" aria-label="${escapeHtml(tx("Mês anterior"))}" data-on-click="navegarMesCalendarioHist(-1,event)">‹</button><button type="button" aria-label="${escapeHtml(tx("Próximo mês"))}" data-on-click="navegarMesCalendarioHist(1,event)">›</button></div></div><div class="date-grid">${dows.map(d => `<div class="dow">${d}</div>`).join("")}${celulas}</div><div class="date-popup-foot"><button type="button" class="limpar" data-on-click="selecionarDiaHist('', event)">${tx("Limpar")}</button><button type="button" data-on-click="selecionarDiaHist('${hoje}',event)">${tx("Hoje")}</button></div>`;
}
function selecionarDiaHist(ymd, ev) {
ev?.stopPropagation?.();
const campo = hist.calCampo;
fecharCalendarioHist();
if (campo === "start") definirPeriodoHist(ymd, hist.fim);
else definirPeriodoHist(hist.inicio, ymd);
}

// ---- Números do recorte (faixa) ----
function fmtHist(v, comSinal = false, unidade = hist.unidade) {
const n = Number(v) || 0;
if (unidade === "stake") {
const abs = Math.abs(n);
const corpo = abs.toFixed(abs >= 100 ? 1 : 2) + " u";
if (comSinal) return (n > 0 ? "+" : n < 0 ? "-" : "") + corpo;
return (n < 0 ? "-" : "") + corpo;
}
return comSinal ? (n > 0 ? "+" : "") + fmtDinheiro(n) : fmtDinheiro(n);
}
function valorUnidadeHist(linha, campo) {
// campo: "lucro" ou "volume"
const chave = campo === "lucro" ? (hist.unidade === "stake" ? "lucroStake" : "lucroD") : (hist.unidade === "stake" ? "volumeStake" : "volumeD");
return Number(linha?.[chave]) || 0;
}
function limparResumoHist() {
hist.resumo = null;
hist.resumoChave = "";
hist.resumoPendente = null;
}
async function carregarResumoHist() {
if (!indiceHistoricoLegivel()) return null;
const chave = chaveFiltrosHist() + "|" + versaoLeituraHistorico() + "|" + chavePeriodoFechadasConfigurado();
if (hist.resumo && hist.resumoChave === chave) return hist.resumo;
if (hist.resumoPendente?.chave === chave) return hist.resumoPendente.promise;
const versao = versaoLeituraHistorico();
const params = parametrosFiltroHist();
params.set("summaryOnly", "1");
params.set("includeFacets", "1");
params.set("includePrevious", "1");
const promise = fetch(urlLeituraHistorico("/api/history/closed/stats?" + params.toString()), { cache: "no-store" })
.then(r => { if (!r.ok) throw new Error("histórico HTTP " + r.status); return r.json(); })
.then(data => {
if (!data?.ok) throw new Error("resumo do histórico inválido");
if (!resumoHistoricoPodeSerPublicado(versao)) return null;
if (chaveFiltrosHist() + "|" + versaoLeituraHistorico() + "|" + chavePeriodoFechadasConfigurado() === chave) {
hist.resumo = data;
hist.resumoChave = chave;
}
return data;
})
.catch(e => { console.warn("Resumo do histórico indisponível:", e); return null; })
.finally(() => { if (hist.resumoPendente?.chave === chave) hist.resumoPendente = null; });
hist.resumoPendente = { chave, promise };
return promise;
}
async function renderResumoHist() {
if (secaoAtual !== "historico") return;
const chave = chaveFiltrosHist();
if (!dadosFinanceirosConfirmados()) { renderFaixaHist(null, tx("Sincronizando histórico...")); return; }
const data = await carregarResumoHist();
if (secaoAtual !== "historico" || chave !== chaveFiltrosHist()) return;
renderFaixaHist(data ? hist.resumo : null, data ? "" : tx("Histórico indisponível"));
atualizarBotoesFiltroHist();
}
function renderFaixaHist(resumo = hist.resumo, aviso = "") {
const el = document.getElementById("histFaixa");
if (!el) return;
const t = resumo?.total;
if (!t) {
el.innerHTML = ["Lucro", "Apostas", "Taxa de acerto", "ROI", "Odd média", "Stake média"]
.map((k, i) => `<div class="fx"><div class="k">${tx(k)}</div><div class="v2 mu">—</div>${i === 0 && aviso ? `<div class="sm mu">${escapeHtml(aviso)}</div>` : ""}</div>`).join("");
return;
}
const total = Number(t.total) || 0;
const wins = Number(t.wins) || 0, losses = Number(t.losses) || 0;
const lucro = valorUnidadeHist(t, "lucro"), volume = valorUnidadeHist(t, "volume");
const roi = Number(t.roi) || 0, oddMedia = Number(t.oddMedia) || 0;
const equilibrio = oddMedia > 0 ? 100 / oddMedia : 0;
const anterior = resumo.anterior;
let comparacao = "";
if (anterior && (hist.inicio || hist.fim)) {
const diferenca = lucro - valorUnidadeHist(anterior, "lucro");
comparacao = `<div class="sm mu">${tx("{variacao} vs. período anterior", { variacao: `<b class="${tomEstat(diferenca)}">${diferenca >= 0 ? "▲" : "▼"} ${fmtHist(diferenca, true)}</b>` })}</div>`;
}
const celulas = [
[tx("Lucro"), `<span class="${tomEstat(lucro)}">${fmtHist(lucro, true)}</span>`, `<div class="sm mu">${tx("sobre {volume} apostados", { volume: fmtHist(volume) })}</div>${comparacao}`],
[tx("Apostas"), total.toLocaleString(BettyI18n.locale), `<div class="sm mu">${tx("{g} ganhas · {p} perdidas · {d} devolvidas", { g: wins, p: losses, d: Math.max(0, total - wins - losses) })}</div>`],
[tx("Taxa de acerto"), total ? (wins / total * 100).toFixed(1) + "%" : "—", equilibrio ? `<div class="sm mu">${tx("Empata com {pct}% na odd média", { pct: equilibrio.toFixed(1) })}</div>` : ""],
["ROI", `<span class="${tomEstat(roi)}">${fmtPctEstat(roi)}</span>`, `<div class="sm mu">${tx("Lucro / volume em US$")}</div>`],
[tx("Odd média"), oddMedia > 0 ? oddMedia.toFixed(2) : "—", ""],
[tx("Stake média"), total ? fmtHist(volume / total) : "—", ""]
];
el.innerHTML = celulas.map(([k, v, sub]) => `<div class="fx"><div class="k">${k}</div><div class="v2">${v}</div>${sub}</div>`).join("");
}

// ---- Tabela ----
let listaPaginaHist = [];
function formatoHoraHist() {
return formatoHoraHist.f ||= new Intl.DateTimeFormat(BettyI18n.locale, { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}
function formatoDataHoraHist() {
return formatoDataHoraHist.f ||= new Intl.DateTimeFormat(BettyI18n.locale, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}
function rotuloDiaHist(ymd) {
const anoAtual = ymdBrasil(new Date()).slice(0, 4);
const opcoes = { weekday: "short", day: "numeric", month: "short", timeZone: "UTC", ...(ymd.slice(0, 4) !== anoAtual ? { year: "numeric" } : {}) };
rotuloDiaHist.f ||= new Map();
const k = JSON.stringify(opcoes);
if (!rotuloDiaHist.f.has(k)) rotuloDiaHist.f.set(k, new Intl.DateTimeFormat(BettyI18n.locale, opcoes));
const bruto = rotuloDiaHist.f.get(k).format(new Date(ymd + "T12:00:00Z"));
const texto = bruto.charAt(0).toLocaleUpperCase(BettyI18n.locale) + bruto.slice(1);
const hoje = ymdBrasil(new Date());
if (ymd === hoje) return tx("Hoje") + " · " + texto;
if (ymd === ymdOffset(-1)) return tx("Ontem") + " · " + texto;
return texto;
}
// Só agrupa por dia com a ordem por data (a padrão ou o clique na coluna Data).
function agruparPorDiaHist() { return !sortCol || sortCol === "data"; }
function diaDaLinhaHist(d) {
const data = dataPosicaoTabela(d, false);
return data ? ymdBrasil(data) : "";
}
// Totais de cada dia: os do banco (o dia inteiro, não só a página) ou, sem
// índice, os da lista filtrada em memória.
function totaisDiasHist(listaCompleta) {
if (Array.isArray(hist.diasPagina)) return new Map(hist.diasPagina.map(r => [String(r.chave), r]));
const mapa = new Map();
for (const d of listaCompleta || []) {
const dia = diaDaLinhaHist(d);
if (!dia) continue;
const r = mapa.get(dia) || { total: 0, wins: 0, losses: 0, lucroD: 0, volumeD: 0, lucroStake: 0, volumeStake: 0 };
const pnl = Number(d.realizedPnl || 0) || 0, stake = Number(getStake(d)) || 0, ts = getTsPnL(d);
r.total++; r.wins += pnl > 0 ? 1 : 0; r.losses += pnl < 0 ? 1 : 0;
r.lucroD += pnl; r.volumeD += stake;
r.lucroStake += dolarParaUnidades(pnl, ts, d._platform); r.volumeStake += dolarParaUnidades(stake, ts, d._platform);
mapa.set(dia, r);
}
return mapa;
}
const COLUNAS_HIST = 9;
function theadHist() {
const th = (col, rotulo, classe, titulo = "") => {
if (!col) return `<th class="${classe}"${titulo ? ` title="${escapeHtml(titulo)}"` : ""}>${rotulo}</th>`;
const ativa = sortCol === col || (!sortCol && col === "data");
const seta = ativa ? ((sortCol ? sortDir : "desc") === "asc" ? "▲" : "▼") : "";
const ordem = ativa ? ((sortCol ? sortDir : "desc") === "asc" ? "ascending" : "descending") : "none";
return `<th class="${classe}${ativa ? " ordenada" : ""}" aria-sort="${ordem}"${titulo ? ` title="${escapeHtml(titulo)}"` : ""}><button type="button" data-on-click="ordenarColunaHist('${col}')">${rotulo}<span class="est-seta" aria-hidden="true">${seta}</span></button></th>`;
};
const moeda = hist.unidade === "stake" ? "(u)" : "($)";
return `<thead><tr>
${th("data", tx("Data"), "h-data", tx("Data da venda ou resolução da aposta"))}
${th("", tx("Casa"), "h-casa")}
${th("titulo", tx("Jogo"), "h-jogo")}
${th("", tx("Aposta"), "h-aposta")}
${th("odd", tx("Odd"), "h-num")}
${th("stake", "Stake " + moeda, "h-num")}
${th("", tx("Resultado"), "h-res")}
${th("pnl", "PnL " + moeda, "h-num")}
${th("roi", "ROI", "h-num", tx("Lucro da aposta dividido pela stake"))}
</tr></thead>`;
}
// Clique no cabeçalho: alterna a ordem; a data começa pela mais recente.
function ordenarColunaHist(col) {
if (sortCol === col || (!sortCol && col === "data")) {
const atual = sortCol ? sortDir : "desc";
sortCol = col;
sortDir = atual === "asc" ? "desc" : "asc";
} else {
sortCol = col;
sortDir = col === "titulo" ? "asc" : "desc";
}
if (sortCol === "data" && sortDir === "desc") sortCol = null;
paginaAtual = 1;
aplicarFiltros();
}
function linkDaAposta(d) {
const plat = casaDaAposta(d);
return plat === "kalshi" ? linkKalshi(d)
: plat === "predict" ? "https://predict.fun/" + (d._marketSlug ? "market/" + encodeURIComponent(d._marketSlug) : "")
: plat === "sxbet" ? "https://sx.bet/"
: plat === "cloudbet" ? "https://www.cloudbet.com/"
: plat === "betdex" ? "https://www.betdex.com/"
: (d.eventSlug || d.slug) ? `https://polymarket.com/event/${d.eventSlug || d.slug}` : "#";
}
const ROTULO_RESULTADO_HIST = { win: "Ganha", loss: "Perdida", void: "Devolvida" };
function linhaHist(d, agrupado) {
const plat = casaDaAposta(d);
const nomeCasa = NOMES_CASAS[plat];
const categoria = classificarAposta(d);
const tituloOriginal = tituloExibicao(d) || "—";
const tituloPosicao = BettyI18n.tTitulo(tituloOriginal);
const colunas = BettyI18n.tColunas(BettyMarketTitles.positionColumns(tituloOriginal, d.outcome, d));
const data = dataPosicaoTabela(d, false);
const dataTexto = data ? (agrupado ? formatoHoraHist() : formatoDataHoraHist()).format(data) : "—";
const pnl = Number(d.realizedPnl || 0) || 0;
const stake = Number(getStake(d)) || 0;
const ts = getTsPnL(d);
const stakeU = hist.unidade === "stake" ? dolarParaUnidades(stake, ts, d._platform) : stake;
const pnlU = hist.unidade === "stake" ? dolarParaUnidades(pnl, ts, d._platform) : pnl;
const resultado = resultadoDaAposta(d);
const roi = roiDaAposta(d);
const link = linkDaAposta(d);
const inicioJogo = plat === "predict" && dataInicioAposta(d);
const descricaoJogo = inicioJogo ? " · " + tx("Início {data}", { data: formatoDataHoraHist().format(inicioJogo) }) : "";
const tom = pnl > 0 ? "pos" : pnl < 0 ? "neg" : "";
return `<tr class="hist-linha r-${resultado}">
<td class="h-data" data-label="${escapeHtml(tx("Data"))}">${dataTexto}</td>
<td class="h-casa" data-label="${escapeHtml(tx("Casa"))}"><span class="hist-casa"><img class="casa-logo" src="/assets/platforms/${plat}.png" alt="">${escapeHtml(nomeCasa)}</span></td>
<td class="h-jogo" data-label="${escapeHtml(tx("Jogo"))}"><a href="${link}" target="_blank" rel="noopener" title="${escapeHtml(tituloPosicao + descricaoJogo)}">${escapeHtml(colunas.game)}</a><span class="hist-cat">${iconeCategoria(categoria)}${escapeHtml(tx(categoria))}</span></td>
<td class="h-aposta" data-label="${escapeHtml(tx("Aposta"))}"><a href="${link}" target="_blank" rel="noopener" title="${escapeHtml(tituloPosicao)}">${escapeHtml(colunas.bet)}</a></td>
<td class="h-num mu" data-label="${escapeHtml(tx("Odd"))}">${getOdd(d)}</td>
<td class="h-num" data-label="Stake">${fmtHist(stakeU)}</td>
<td class="h-res" data-label="${escapeHtml(tx("Resultado"))}"><span class="hist-res ${resultado}"><span class="hist-marca ${resultado}" aria-hidden="true"></span>${escapeHtml(tx(ROTULO_RESULTADO_HIST[resultado]))}</span></td>
<td class="h-num b ${tom}" data-label="PnL">${fmtHist(pnlU, true)}</td>
<td class="h-num ${tom}" data-label="ROI">${stake > 0 ? fmtPctEstat(roi) : "—"}</td>
</tr>`;
}
function linhaDiaHist(dia, r) {
const total = Number(r?.total) || 0;
if (!total) return `<tr class="hist-dia"><td colspan="${COLUNAS_HIST}"><div class="hist-dia-linha"><strong>${escapeHtml(rotuloDiaHist(dia))}</strong></div></td></tr>`;
const lucro = valorUnidadeHist(r, "lucro"), volume = valorUnidadeHist(r, "volume");
const wins = Number(r.wins) || 0, losses = Number(r.losses) || 0;
const roi = (Number(r.volumeD) || 0) > 0 ? (Number(r.lucroD) || 0) / Number(r.volumeD) * 100 : 0;
return `<tr class="hist-dia"><td colspan="${COLUNAS_HIST}"><div class="hist-dia-linha">
<strong>${escapeHtml(rotuloDiaHist(dia))}</strong>
<span class="mu">${tx(total === 1 ? "{n} aposta" : "{n} apostas", { n: total })} · ${tx("{g} ganhas · {p} perdidas", { g: wins, p: losses })}</span>
<span class="hist-dia-tot">${tx("Stake")} <b>${fmtHist(volume)}</b> · ROI <b class="${tomEstat(roi)}">${fmtPctEstat(roi)}</b> · <b class="${tomEstat(lucro)}">${fmtHist(lucro, true)}</b></span>
</div></td></tr>`;
}
// Chamada por renderizarTabela() na aba das fechadas (Histórico > Lista).
function renderTabelaHistorico(lista) {
const content = document.getElementById("content");
if (!content) return;
listaPaginaHist = lista;
const abre = `<div class="hist-tabela-rolagem"><table class="hist-tabela">${theadHist()}<tbody>`;
const fecha = `</tbody></table></div>`;
if (!lista.length) {
if (carregandoAba && !snapshotAoVivoConfirmado) {
content.innerHTML = `${abre}<tr class="linha-vazia"><td colspan="${COLUNAS_HIST}"><div class="estado-vazio carregando"><span class="giro" aria-hidden="true"></span><span>${tx("Carregando apostas…")}</span></div></td></tr>${fecha}`;
return;
}
const termo = String(hist.busca || "").trim();
const titulo = filtrosHistAtivos() ? tx("Nada encontrado com estes filtros") : tx("Nenhuma aposta fechada ainda");
const texto = !filtrosHistAtivos() ? tx("As apostas aparecem aqui quando são vendidas ou resolvidas.")
: termo ? tx("Nenhuma aposta corresponde a “{termo}”.", { termo: escapeHtml(termo) })
: tx("Ajuste o período ou os filtros.");
const acao = filtrosHistAtivos() ? `<button type="button" class="btn" data-on-click="limparFiltrosHist()">${tx("Limpar filtros")}</button>` : "";
content.innerHTML = `${abre}<tr class="linha-vazia"><td colspan="${COLUNAS_HIST}"><div class="estado-vazio"><b>${titulo}</b><span>${texto}</span>${acao}</div></td></tr>${fecha}`;
return;
}
const agrupado = agruparPorDiaHist();
const dias = agrupado ? totaisDiasHist(listaFiltradaAtual) : null;
let diaAnterior = null;
const linhas = lista.map(d => {
let cab = "";
if (agrupado) {
const dia = diaDaLinhaHist(d);
if (dia !== diaAnterior) cab = dia ? linhaDiaHist(dia, dias.get(dia)) : `<tr class="hist-dia"><td colspan="${COLUNAS_HIST}"><div class="hist-dia-linha"><strong>${tx("Sem data")}</strong></div></td></tr>`;
diaAnterior = dia;
}
return cab + linhaHist(d, agrupado);
}).join("");
content.innerHTML = abre + linhas + fecha;
}

// ---- Exportação CSV ----
function descricaoFiltrosHist() {
const partes = [tx("Período") + ": " + rotuloPeriodoHist()];
for (const nome of Object.keys(FILTROS_HIST)) {
if (hist.sel[nome].length) partes.push(tx(FILTROS_HIST[nome].rotulo) + ": " + rotuloSelecaoHist(nome));
}
const termo = String(hist.busca || "").trim();
if (termo) partes.push(tx("Busca") + ": “" + termo + "”");
return partes.join(" · ");
}
function renderCsvHist() {
const pop = document.getElementById("histCsvPopup");
if (!pop) return;
const n = Number(hist.resumo?.total?.total);
const contagem = Number.isFinite(n) && hist.resumoChave.startsWith(chaveFiltrosHist() + "|") ? n.toLocaleString(BettyI18n.locale) : "…";
pop.innerHTML = `<div class="hist-csv-t">${tx("Exportar CSV")}</div>
<label class="hist-csv-op"><input type="radio" name="histCsvEscopo" value="hist" checked><span><b>${tx(contagem === "1" ? "A aposta filtrada ({n})" : "As apostas filtradas ({n})", { n: contagem })}</b><small>${escapeHtml(descricaoFiltrosHist())}</small></span></label>
<label class="hist-csv-op"><input type="radio" name="histCsvEscopo" value="all"><span><b>${tx("Todo o histórico")}</b><small>${tx("Todas as apostas fechadas e as posições em aberto, sem filtros nem os períodos por casa de Configurações.")}</small></span></label>
<div class="hist-csv-acoes"><button type="button" class="hist-csv-baixar" data-on-click="baixarCsvHist()">${tx("Baixar CSV")}</button></div>`;
}
function toggleCsvHist(ev) {
ev?.stopPropagation?.();
const pop = document.getElementById("histCsvPopup");
const botao = document.getElementById("histCsvBtn");
if (!pop || !botao) return;
if (!pop.hidden) { fecharCsvHist(true); return; }
fecharFiltroHist();
renderCsvHist();
pop.hidden = false;
botao.setAttribute("aria-expanded", "true");
pop.querySelector("input:checked")?.focus({ preventScroll: true });
document.addEventListener("pointerdown", fecharCsvHistFora, true);
document.addEventListener("keydown", teclaCsvHist, true);
}
function fecharCsvHist(foco = false) {
const pop = document.getElementById("histCsvPopup");
if (!pop || pop.hidden) return;
pop.hidden = true;
const botao = document.getElementById("histCsvBtn");
botao?.setAttribute("aria-expanded", "false");
document.removeEventListener("pointerdown", fecharCsvHistFora, true);
document.removeEventListener("keydown", teclaCsvHist, true);
if (foco) botao?.focus();
}
function fecharCsvHistFora(ev) {
if (!ev.target.closest?.(".hist-csv")) fecharCsvHist();
}
function teclaCsvHist(ev) {
if (ev.key === "Escape") fecharCsvHist(true);
}
async function baixarCsvHist() {
const escopo = document.querySelector('#histCsvPopup input[name="histCsvEscopo"]:checked')?.value || "hist";
const botao = document.querySelector("#histCsvPopup .hist-csv-baixar");
if (botao) { botao.disabled = true; botao.textContent = tx("Preparando download do CSV..."); }
try {
await baixarCSVPosicoes(escopo === "all" ? "all" : "hist");
} finally {
fecharCsvHist(true);
}
}
// Filtros gravados na coluna "Filtros" do CSV do Histórico.
function filtrosCsvHist() {
return {
periodosPorCasa: PERIODO_FECHADAS_CONFIGURADO,
casas: hist.sel.casa, categorias: hist.sel.categoria, mercados: hist.sel.mercado, oddsRanges: hist.sel.odds,
resultados: hist.sel.resultado, lados: hist.sel.lado, inicio: hist.inicio, fim: hist.fim, busca: termoBuscaHist()
};
}
