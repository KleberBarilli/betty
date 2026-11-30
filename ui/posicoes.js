// Posições: apostas em aberto e ao vivo, com filtros de várias opções, tabela
// agrupada por dia do jogo (ou por casa) e exportação CSV.
//
// Mesmo padrão do Histórico (classes `.est-*`, `.hist-*`). As posições ficam
// em memória (`abertos`, e as fechadas recentes no "Ao vivo"), então os
// filtros e as contagens de cada opção são calculados aqui mesmo, sem backend.
//
// Carregado depois do dashboard.js e do historico.js: usa as funções e
// constantes globais deles (`ladoDaAposta`, `linkDaAposta`, `fmtHist`...).

const FILTROS_POS = {
inicio: { rotulo: "Início", todas: "Todos" },
casa: { rotulo: "Casas", todas: "Todas" },
categoria: { rotulo: "Categorias", todas: "Todas" },
mercado: { rotulo: "Mercados", todas: "Todos" },
odds: { rotulo: "Odds", todas: "Todas" },
situacao: { rotulo: "Situação", todas: "Todas" },
lado: { rotulo: "Lado", todas: "Todos" }
};
// Faixas de início do jogo: cada posição cai em exatamente uma. "Ao vivo":
// começou há menos de 2 horas. "Aguardando resultado": começou antes e ainda
// está aberta (jogo encerrado sem liquidação ou mercado de longo prazo, cuja
// data é a abertura do mercado).
const INICIOS_POS = [["aovivo", "Ao vivo"], ["aguardando", "Aguardando resultado"], ["hoje", "Hoje"], ["amanha", "Amanhã"], ["semana", "Próximos 7 dias"], ["depois", "Mais tarde"], ["semdata", "Sem data"]];
const SITUACOES_POS = [["ganhando", "Ganhando"], ["perdendo", "Perdendo"], ["zero", "Sem variação"], ["semcotacao", "Sem cotação"]];
const POS_STORAGE_PREFIX = "betty:positionFilters:";
// "Ao vivo": jogos que começaram há menos de 2 horas.
const DURACAO_AO_VIVO_MS = 2 * 60 * 60 * 1000;

const pos = {
sel: { inicio: [], casa: [], categoria: [], mercado: [], odds: [], situacao: [], lado: [] },
busca: "", agrupar: "dia",
carregadoPara: null, aberto: null, buscaOpcoes: {},
grupos: null
};

// ---- Regras de uma posição ----
function estaAoVivo(d, agora = Date.now()) {
const inicio = dataInicioAposta(d)?.getTime();
return Number.isFinite(inicio) && inicio <= agora && agora < inicio + DURACAO_AO_VIVO_MS;
}
function faixaInicioPos(d, agora = Date.now()) {
const inicio = dataInicioAposta(d);
if (!inicio) return "semdata";
if (inicio.getTime() <= agora) return agora < inicio.getTime() + DURACAO_AO_VIVO_MS ? "aovivo" : "aguardando";
const dia = ymdBrasil(inicio);
if (dia === ymdBrasil(new Date(agora))) return "hoje";
if (dia === ymdOffset(1)) return "amanha";
return dia <= ymdOffset(7) ? "semana" : "depois";
}
function situacaoPos(d) {
if (semCotacao(d) && d.cashPnl == null) return "semcotacao";
const pnl = getPnl(d);
return pnl > 0 ? "ganhando" : pnl < 0 ? "perdendo" : "zero";
}
function mercadoPos(d) {
return BettyMarketBreakdown.marketType(BettyMarketBreakdown.describe(tituloExibicao(d), classificarAposta(d)));
}
// Valor de cada filtro para uma posição (odds: a odd, comparada por faixa).
function valorFiltroPos(nome, d, agora) {
if (nome === "inicio") return faixaInicioPos(d, agora);
if (nome === "casa") return casaDaAposta(d);
if (nome === "categoria") return classificarAposta(d);
if (nome === "mercado") return mercadoPos(d);
if (nome === "situacao") return situacaoPos(d);
if (nome === "lado") return ladoDaAposta(d);
return null;
}
function correspondeOpcaoPos(nome, d, valores, agora) {
if (!valores.length) return true;
if (nome === "odds") return valores.some(id => BettyOddsRanges.matches(getOddNum(d), id));
return valores.includes(valorFiltroPos(nome, d, agora));
}
function termoBuscaPos() { return String(pos.busca || "").toLowerCase().trim(); }
// `exceto`: o filtro cuja contagem está sendo feita fica de fora.
function correspondeFiltrosPos(d, exceto = null, agora = Date.now()) {
for (const nome of Object.keys(FILTROS_POS)) {
if (nome === exceto || !filtroPosValeAgora(nome)) continue;
if (!correspondeOpcaoPos(nome, d, pos.sel[nome], agora)) return false;
}
const termo = termoBuscaPos();
return !termo || BettyI18n.tituloContem(tituloExibicao(d), termo);
}
// No "Ao vivo" todos os jogos já começaram: o filtro de início não se aplica.
function filtroPosValeAgora(nome) {
return !(nome === "inicio" && abaAtual === "ao-vivo");
}
function filtrarPosicoes(lista) {
carregarFiltrosPos();
const agora = Date.now();
return (lista || []).filter(d => correspondeFiltrosPos(d, null, agora));
}
// Base de cada modo, antes dos filtros.
function basePosicoes(modo = abaAtual) {
if (modo === "ao-vivo") {
const agora = Date.now();
return filtrarExcluidos([...(abertos || []), ...(fechados || [])]).filter(d => estaAoVivo(d, agora));
}
return filtrarExcluidos(abertos || []);
}

// ---- Estado salvo ----
function chavePosSalvo() { return POS_STORAGE_PREFIX + (BETTY_USER?.id || "local"); }
function carregarFiltrosPos() {
const chave = chavePosSalvo();
if (pos.carregadoPara === chave) return;
pos.carregadoPara = chave;
try {
const salvo = JSON.parse(localStorage.getItem(chave) || "null") || {};
const lista = (v, valido) => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === "string" && valido(x)))] : [];
const ids = pares => v => pares.some(([id]) => id === v);
pos.sel.inicio = lista(salvo.inicios, ids(INICIOS_POS));
pos.sel.casa = lista(salvo.casas, v => CASAS_STAKE.includes(v));
pos.sel.categoria = lista(salvo.categorias, v => v !== "todos");
pos.sel.mercado = lista(salvo.mercados, v => BettyMarketBreakdown.MARKET_TYPES.includes(v));
pos.sel.odds = lista(salvo.odds, v => Boolean(BettyOddsRanges.get(v)));
pos.sel.situacao = lista(salvo.situacoes, ids(SITUACOES_POS));
pos.sel.lado = lista(salvo.lados, ids(LADOS_HIST));
pos.agrupar = salvo.agrupar === "casa" ? "casa" : "dia";
} catch (_) {
for (const nome of Object.keys(pos.sel)) pos.sel[nome] = [];
pos.agrupar = "dia";
}
}
function salvarFiltrosPos() {
try {
localStorage.setItem(chavePosSalvo(), JSON.stringify({
agrupar: pos.agrupar, inicios: pos.sel.inicio, casas: pos.sel.casa, categorias: pos.sel.categoria,
mercados: pos.sel.mercado, odds: pos.sel.odds, situacoes: pos.sel.situacao, lados: pos.sel.lado
}));
} catch (_) {}
}
function filtrosPosAtivos() {
return Object.keys(FILTROS_POS).some(nome => filtroPosValeAgora(nome) && pos.sel[nome].length) || Boolean(termoBuscaPos());
}

// ---- Opções de cada filtro ----
// Contagem de cada opção com os outros filtros aplicados, na base do modo atual.
function facetaPos(nome) {
const agora = Date.now();
const contagem = new Map();
for (const d of basePosicoes()) {
if (!correspondeFiltrosPos(d, nome, agora)) continue;
if (nome === "odds") {
for (const r of BettyOddsRanges.ranges) if (BettyOddsRanges.matches(getOddNum(d), r.id)) contagem.set(r.id, (contagem.get(r.id) || 0) + 1);
continue;
}
const v = valorFiltroPos(nome, d, agora);
contagem.set(v, (contagem.get(v) || 0) + 1);
}
return contagem;
}
// [{valor, rotulo, icone, grupo}] na ordem de exibição. Opções sem posições
// continuam listadas quando já estão selecionadas, para poderem ser desmarcadas.
function opcoesFiltroPos(nome, faceta = facetaPos(nome)) {
const sel = new Set(pos.sel[nome]);
const presente = v => sel.has(v) || faceta.has(v);
if (nome === "inicio") return INICIOS_POS.map(([valor, rotulo]) => ({ valor, rotulo: tx(rotulo) }));
if (nome === "casa") {
return CASAS_STAKE.filter(c => BETTY_CONNECTIONS?.[c] || presente(c))
.map(c => ({ valor: c, rotulo: NOMES_CASAS[c], icone: `<img class="casa-logo" src="/assets/platforms/${c}.png" alt="">` }));
}
if (nome === "categoria") {
const conhecidas = ORDEM_CATEGORIA.filter(presente);
const extras = [...faceta.keys(), ...sel].filter(c => !ORDEM_CATEGORIA.includes(c));
return [...conhecidas, ...new Set(extras)].map(c => ({ valor: c, rotulo: tx(c), icone: iconeCategoria(c), grupo: ehCategoriaEsporte(c) ? "Esportes" : "Outros temas" }));
}
if (nome === "mercado") return BettyMarketBreakdown.MARKET_TYPES.filter(presente).map(t => ({ valor: t, rotulo: tx(t) }));
if (nome === "odds") return BettyOddsRanges.ranges.map(r => ({ valor: r.id, rotulo: BettyI18n.tRotulo(r.label) }));
if (nome === "situacao") return SITUACOES_POS.map(([valor, rotulo]) => ({ valor, rotulo: tx(rotulo), icone: `<span class="pos-marca ${valor}" aria-hidden="true"></span>` }));
// "Back" e "Lay" são jargão de exchange: iguais nos dois idiomas.
return LADOS_HIST.map(([valor, rotulo]) => ({ valor, rotulo }));
}
function mostrarFiltroPos(nome) {
if (!filtroPosValeAgora(nome)) return false;
if (nome !== "lado") return true;
// O lado só interessa a quem usa exchange (BetDEX, SX Bet) ou já filtrou por ele.
return Boolean(BETTY_CONNECTIONS?.betdex || BETTY_CONNECTIONS?.sxbet || pos.sel.lado.length || basePosicoes().some(d => ladoDaAposta(d) === "lay"));
}
function rotuloSelecaoPos(nome) {
const sel = pos.sel[nome];
if (!sel.length) return tx(FILTROS_POS[nome].todas);
const opcoes = opcoesFiltroPos(nome);
const rotulo = v => opcoes.find(o => o.valor === v)?.rotulo || tx(v);
if (sel.length <= 2) return sel.map(rotulo).join(", ");
const fora = opcoes.filter(o => !sel.includes(o.valor));
if (fora.length && fora.length <= 2 && nome !== "odds") return tx("Exceto {lista}", { lista: fora.map(o => o.rotulo).join(", ") });
return tx("{n} selecionadas", { n: sel.length });
}

// ---- Barra (modo, filtros, agrupamento) ----
function atualizarTopoPosicoes() {
carregarFiltrosPos();
for (const nome of Object.keys(FILTROS_POS)) {
const caixa = document.querySelector(`.pos-filtros .est-f[data-filtro="${nome}"]`);
if (caixa) caixa.hidden = !mostrarFiltroPos(nome);
const valor = document.getElementById("posValor-" + nome);
if (valor) valor.textContent = rotuloSelecaoPos(nome);
document.getElementById("posBtn-" + nome)?.classList.toggle("ativo", filtroPosValeAgora(nome) && pos.sel[nome].length > 0);
}
const limpar = document.getElementById("posLimpar");
if (limpar) limpar.hidden = !filtrosPosAtivos();
const busca = document.getElementById("posBusca");
if (busca && busca.value !== pos.busca && document.activeElement !== busca) busca.value = pos.busca;
document.querySelectorAll(".pos-agrupar button").forEach(b => {
const on = b.dataset.agrupar === pos.agrupar;
b.classList.toggle("on", on);
b.setAttribute("aria-pressed", String(on));
});
atualizarModoPos();
if (pos.aberto) renderPopFiltroPos(pos.aberto);
}
// Seletor "Ativas | Ao vivo" do cabeçalho, com as contagens de cada um.
function atualizarModoPos() {
const contagens = { aberto: basePosicoes("aberto").length, "ao-vivo": basePosicoes("ao-vivo").length };
document.querySelectorAll("[data-modo-posicoes]").forEach(b => {
const modo = b.dataset.modoPosicoes;
const on = modo === abaAtual;
b.classList.toggle("on", on);
b.setAttribute("aria-pressed", String(on));
const n = b.querySelector(".pos-modo-n");
if (n) n.textContent = contagens[modo] ? String(contagens[modo]) : "";
});
}
function trocarModoPosicoes(modo) {
if (modo !== "aberto" && modo !== "ao-vivo") return;
fecharFiltroPos();
trocarAba(modo);
atualizarTopoPosicoes();
}
function aoMudarFiltrosPos({ adiar = false } = {}) {
salvarFiltrosPos();
atualizarTopoPosicoes();
clearTimeout(aoMudarFiltrosPos.t);
const aplicar = () => { paginaAtual = 1; aplicarFiltros(); };
if (adiar) aoMudarFiltrosPos.t = setTimeout(aplicar, 160);
else aplicar();
}
function aplicarSelecaoPos(nome, valores) {
const todas = opcoesFiltroPos(nome).map(o => o.valor);
let lista = [...new Set(valores)];
// Marcar todas as opções é o mesmo que não filtrar.
if (lista.length && todas.length && todas.every(v => lista.includes(v)) && lista.every(v => todas.includes(v))) lista = [];
pos.sel[nome] = lista;
aoMudarFiltrosPos();
}
function marcarOpcaoPos(nome, el) {
const valor = el?.value;
if (!FILTROS_POS[nome] || valor == null) return;
const base = pos.sel[nome].length ? pos.sel[nome] : opcoesFiltroPos(nome).map(o => o.valor);
aplicarSelecaoPos(nome, el.checked ? [...base, valor] : base.filter(v => v !== valor));
}
function marcarTodasPos(nome) {
if (FILTROS_POS[nome]) aplicarSelecaoPos(nome, []);
}
function somenteOpcaoPos(nome, el) {
const valor = el?.dataset?.valor;
if (!FILTROS_POS[nome] || valor == null) return;
const sel = pos.sel[nome];
aplicarSelecaoPos(nome, sel.length === 1 && sel[0] === valor ? [] : [valor]);
}
function buscarOpcaoPos(nome, el) {
pos.buscaOpcoes[nome] = el?.value || "";
const termo = pos.buscaOpcoes[nome].trim().toLowerCase();
document.querySelectorAll(`#posPop-${nome} .est-op-linha`).forEach(linha => {
linha.hidden = Boolean(termo) && !linha.dataset.busca.includes(termo);
});
}
function buscarPos(el) {
pos.busca = el?.value || "";
aoMudarFiltrosPos({ adiar: true });
}
function limparFiltrosPos() {
for (const nome of Object.keys(pos.sel)) pos.sel[nome] = [];
pos.busca = "";
const busca = document.getElementById("posBusca");
if (busca) busca.value = "";
aoMudarFiltrosPos();
}
function definirAgrupamentoPos(modo) {
if ((modo !== "dia" && modo !== "casa") || pos.agrupar === modo) return;
pos.agrupar = modo;
// Agrupar volta à ordem padrão: os grupos só existem nela.
sortCol = null;
salvarFiltrosPos();
atualizarTopoPosicoes();
aplicarFiltros({ manterPagina: false });
}

// ---- Painéis dos filtros ----
function renderPopFiltroPos(nome) {
const pop = document.getElementById("posPop-" + nome);
if (!pop) return;
const faceta = facetaPos(nome);
const opcoes = opcoesFiltroPos(nome, faceta);
const sel = pos.sel[nome];
const marcada = v => !sel.length || sel.includes(v);
const fmtN = n => Number(n || 0).toLocaleString(BettyI18n.locale);
const lista = pop.querySelector(".est-opcoes");
const rolagem = lista ? lista.scrollTop : 0;
// O painel é redesenhado a cada mudança: devolve o foco ao mesmo controle.
const ativo = pop.contains(document.activeElement) ? document.activeElement : null;
const focoAntes = ativo ? { so: ativo.matches(".est-so"), valor: ativo.value ?? "", dado: ativo.dataset?.valor ?? "", busca: ativo.type === "search" } : null;
const busca = opcoes.length > 8 ? `<div class="est-busca"><input type="search" placeholder="${escapeHtml(tx("Buscar"))}" aria-label="${escapeHtml(tx("Buscar"))}" value="${escapeHtml(pos.buscaOpcoes[nome] || "")}" data-on-input="buscarOpcaoPos('${nome}', this)"></div>` : "";
let grupoAtual = null;
const linhas = opcoes.map(o => {
const n = faceta.get(o.valor) || 0;
const cab = o.grupo && o.grupo !== grupoAtual ? `<div class="est-op-grupo">${escapeHtml(tx(o.grupo))}</div>` : "";
grupoAtual = o.grupo || grupoAtual;
const so = sel.length === 1 && sel[0] === o.valor;
return `${cab}<div class="est-op-linha${n === 0 ? " vazia" : ""}" data-busca="${escapeHtml(String(o.rotulo).toLowerCase())}">
<label class="est-op"><input type="checkbox" value="${escapeHtml(o.valor)}"${marcada(o.valor) ? " checked" : ""} data-on-change="marcarOpcaoPos('${nome}', this)">${o.icone || ""}<span class="est-op-nome">${escapeHtml(o.rotulo)}</span><span class="est-op-n">${fmtN(n)}</span></label>
<button type="button" class="est-so${so ? " on" : ""}" data-valor="${escapeHtml(o.valor)}" data-on-click="somenteOpcaoPos('${nome}', this)" title="${escapeHtml(so ? tx("Voltar a todas") : tx("Mostrar só esta"))}">${escapeHtml(so ? tx("Todas") : tx("Só"))}</button>
</div>`;
}).join("");
// Odds: faixas podem se sobrepor, então o total é o de posições, não a soma.
const totalTodas = basePosicoes().filter(d => correspondeFiltrosPos(d, nome)).length;
const nota = nome === "inicio" ? tx("Horário de São Paulo. Ao vivo: começou há menos de 2 horas. Aguardando resultado: começou antes e ainda está aberta.")
: nome === "situacao" ? tx("Pelo PnL atual. Sem cotação: casas que não informam o valor de mercado (SX Bet, Cloudbet, BetDEX).")
: nome === "lado" ? tx("Lay é a aposta contra numa exchange (BetDEX, SX Bet).")
: tx("Números: posições com os outros filtros aplicados.");
pop.innerHTML = `${busca}<div class="est-op-linha est-op-todas"><label class="est-op"><input type="checkbox"${sel.length ? "" : " checked"} data-on-change="marcarTodasPos('${nome}')"${sel.length ? "" : " disabled"}><span class="est-op-nome">${escapeHtml(tx(FILTROS_POS[nome].todas))}</span><span class="est-op-n">${fmtN(totalTodas)}</span></label></div>
<div class="est-opcoes">${linhas || `<p class="est-op-vazio">${escapeHtml(tx("Sem opções para os filtros atuais"))}</p>`}</div>
<p class="est-pop-nota">${escapeHtml(nota)}</p>`;
const novaLista = pop.querySelector(".est-opcoes");
if (novaLista) novaLista.scrollTop = rolagem;
if (pos.buscaOpcoes[nome]) buscarOpcaoPos(nome, { value: pos.buscaOpcoes[nome] });
if (focoAntes) {
const alvo = focoAntes.busca ? pop.querySelector(".est-busca input")
: focoAntes.so ? [...pop.querySelectorAll(".est-so")].find(el => el.dataset.valor === focoAntes.dado)
: [...pop.querySelectorAll("input[type=checkbox]")].find(el => el.value === focoAntes.valor);
alvo?.focus({ preventScroll: true });
}
}
function abrirFiltroPos(nome, ev) {
ev?.stopPropagation?.();
if (pos.aberto === nome) { fecharFiltroPos(); return; }
fecharFiltroPos();
fecharCsvPos();
const pop = document.getElementById("posPop-" + nome);
const botao = document.getElementById("posBtn-" + nome);
if (!pop || !botao) return;
pos.aberto = nome;
renderPopFiltroPos(nome);
pop.hidden = false;
botao.setAttribute("aria-expanded", "true");
// Abre para a esquerda quando não cabe à direita do botão.
pop.classList.remove("a-direita");
if (botao.getBoundingClientRect().left + pop.offsetWidth > window.innerWidth - 12) pop.classList.add("a-direita");
pop.querySelector(".est-busca input, input:not([disabled]), button")?.focus({ preventScroll: true });
document.addEventListener("pointerdown", fecharFiltroPosFora, true);
document.addEventListener("keydown", teclaFiltroPos, true);
}
function fecharFiltroPos() {
if (!pos.aberto) return;
const nome = pos.aberto;
pos.aberto = null;
const pop = document.getElementById("posPop-" + nome);
if (pop) pop.hidden = true;
document.getElementById("posBtn-" + nome)?.setAttribute("aria-expanded", "false");
document.removeEventListener("pointerdown", fecharFiltroPosFora, true);
document.removeEventListener("keydown", teclaFiltroPos, true);
}
function fecharFiltroPosFora(ev) {
if (document.querySelector(`.pos-filtros .est-f[data-filtro="${pos.aberto}"]`)?.contains(ev.target)) return;
fecharFiltroPos();
}
function teclaFiltroPos(ev) {
if (ev.key !== "Escape") return;
const botao = document.getElementById("posBtn-" + pos.aberto);
fecharFiltroPos();
botao?.focus();
}

// ---- Grupos (por dia do jogo ou por casa) ----
// Chamada com a lista inteira já filtrada e ordenada. Sem ordenação manual,
// ordena por grupo (mantendo a ordem dentro dele) e guarda os totais de cada
// grupo, que valem para a lista toda e não só para a página.
function agruparPosicoes(lista) {
pos.grupos = null;
if (sortCol) return;
const agora = Date.now();
const chave = d => chaveGrupoPos(d, agora);
if (pos.agrupar === "casa") {
const ordem = new Map(CASAS_STAKE.map((casa, i) => [casa, i]));
const posicao = new Map(lista.map((d, i) => [d, i]));
lista.sort((a, b) => (ordem.get(casaDaAposta(a)) ?? 99) - (ordem.get(casaDaAposta(b)) ?? 99) || posicao.get(a) - posicao.get(b));
} else {
// Por dia: "Ao vivo" no topo, depois "Aguardando resultado" (que começou
// antes, então viria primeiro pela data) e os dias seguintes, na ordem.
const prioridade = { aovivo: 0, aguardando: 1 };
const posicao = new Map(lista.map((d, i) => [d, i]));
lista.sort((a, b) => (prioridade[chave(a)] ?? 2) - (prioridade[chave(b)] ?? 2) || posicao.get(a) - posicao.get(b));
}
pos.grupos = new Map();
for (const d of lista) {
const k = chave(d);
const g = pos.grupos.get(k) || { n: 0, stake: 0, pnl: 0, comPnl: 0, lucro: 0, comLucro: 0 };
g.n += 1;
g.stake += getStake(d);
if (!(semCotacao(d) && d.cashPnl == null)) { g.pnl += getPnl(d); g.comPnl += 1; }
const lucro = getLucroSeVencer(d);
if (Number.isFinite(lucro)) { g.lucro += lucro; g.comLucro += 1; }
pos.grupos.set(k, g);
}
}
// Por dia: "aovivo" e "aguardando" (já começou, como em faixaInicioPos), o dia
// do jogo ou "semdata". No modo "Ao vivo", um grupo só. Por casa: a casa.
function chaveGrupoPos(d, agora = Date.now()) {
if (pos.agrupar === "casa") return "casa:" + casaDaAposta(d);
if (abaAtual === "ao-vivo") return "aovivo";
const inicio = dataInicioAposta(d);
if (!inicio) return "semdata";
if (inicio.getTime() <= agora) return faixaInicioPos(d, agora);
return ymdBrasil(inicio);
}
function rotuloGrupoPos(chave) {
if (chave.startsWith("casa:")) {
const casa = chave.slice(5);
return `<img class="casa-logo" src="/assets/platforms/${casa}.png" alt="">${escapeHtml(NOMES_CASAS[casa] || casa)}`;
}
if (chave === "aovivo") return `<span class="pos-vivo" aria-hidden="true"></span>${escapeHtml(tx("Ao vivo"))}`;
if (chave === "aguardando") return escapeHtml(tx("Aguardando resultado"));
if (chave === "semdata") return escapeHtml(tx("Sem data"));
const hoje = ymdBrasil(new Date());
const texto = rotuloDiaHist(chave);
// rotuloDiaHist já marca "Hoje"/"Ontem"; aqui o que interessa é "Amanhã".
return escapeHtml(chave === ymdOffset(1) && chave !== hoje ? tx("Amanhã") + " · " + texto : texto);
}
const COLUNAS_POS = 8;
function fmtDolarPos(v, comSinal = false) {
const n = Number(v) || 0;
return comSinal ? (n > 0 ? "+" : n < 0 ? "-" : "") + fmtDinheiro(Math.abs(n)) : fmtDinheiro(n);
}
function linhaGrupoPos(chave) {
const g = pos.grupos?.get(chave);
if (!g) return "";
const pnl = g.comPnl ? `<b class="${tomEstat(g.pnl)}">${fmtDolarPos(g.pnl, true)}</b>` : "<b>—</b>";
const lucro = g.comLucro ? `<b>${fmtDolarPos(g.lucro, true)}</b>` : "<b>—</b>";
return `<tr class="hist-dia pos-grupo"><td colspan="${COLUNAS_POS}"><div class="hist-dia-linha">
<strong class="pos-grupo-nome">${rotuloGrupoPos(chave)}</strong>
<span class="mu">${tx(g.n === 1 ? "{n} posição" : "{n} posições", { n: g.n })}</span>
<span class="hist-dia-tot">${tx("Stake")} <b>${fmtDolarPos(g.stake)}</b> · ${tx("Se vencer")} ${lucro} · PnL ${pnl}</span>
</div></td></tr>`;
}

// ---- Tabela ----
// Dia e hora; o ano só quando não é o atual ("12/11/2025, 19:15").
function formatoDiaHoraPos(data) {
const outroAno = ymdBrasil(data).slice(0, 4) !== ymdBrasil(new Date()).slice(0, 4);
const chave = outroAno ? "ano" : "curto";
formatoDiaHoraPos.f ||= {};
return formatoDiaHoraPos.f[chave] ||= new Intl.DateTimeFormat(BettyI18n.locale, { day: "2-digit", month: "2-digit", ...(outroAno ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}
function theadPos() {
const th = (col, rotulo, classe, titulo = "") => {
if (!col) return `<th class="${classe}"${titulo ? ` title="${escapeHtml(titulo)}"` : ""}>${rotulo}</th>`;
const ativa = sortCol === col || (!sortCol && col === "data");
const dir = sortCol ? sortDir : "asc";
const seta = ativa ? (dir === "asc" ? "▲" : "▼") : "";
const ordem = ativa ? (dir === "asc" ? "ascending" : "descending") : "none";
return `<th class="${classe}${ativa ? " ordenada" : ""}" aria-sort="${ordem}"${titulo ? ` title="${escapeHtml(titulo)}"` : ""}><button type="button" data-on-click="ordenarColunaPos('${col}')">${rotulo}<span class="est-seta" aria-hidden="true">${seta}</span></button></th>`;
};
return `<thead><tr>
${th("data", tx("Início"), "h-data", tx("Data e horário da partida ou evento"))}
${th("", tx("Casa"), "h-casa")}
${th("titulo", tx("Jogo"), "h-jogo")}
${th("", tx("Aposta"), "h-aposta")}
${th("odd", tx("Odd"), "h-num")}
${th("stake", "Stake ($)", "h-num")}
${th("lucro", tx("Se vencer ($)"), "h-num", tx("Lucro líquido estimado se a aposta vencer"))}
${th("pnl", "PnL ($)", "h-num", tx("Lucro ou prejuízo se a posição fosse vendida agora"))}
</tr></thead>`;
}
// Clique no cabeçalho: alterna a ordem; o início começa pelo mais cedo.
function ordenarColunaPos(col) {
if (sortCol === col || (!sortCol && col === "data")) {
const atual = sortCol ? sortDir : "asc";
sortCol = col;
sortDir = atual === "asc" ? "desc" : "asc";
} else {
sortCol = col;
sortDir = col === "titulo" ? "asc" : "desc";
}
// Início do mais cedo para o mais tarde é a ordem padrão, com os grupos.
if (sortCol === "data" && sortDir === "asc") sortCol = null;
paginaAtual = 1;
aplicarFiltros();
}
function linhaPos(d, grupo) {
const plat = casaDaAposta(d);
const categoria = classificarAposta(d);
const tituloOriginal = tituloExibicao(d) || "—";
const tituloPosicao = BettyI18n.tTitulo(tituloOriginal);
const colunas = BettyI18n.tColunas(BettyMarketTitles.positionColumns(tituloOriginal, d.outcome, d));
const inicio = dataInicioAposta(d);
// Dentro do grupo de um dia, só a hora; nos outros, dia e hora.
const soHora = grupo && /^\d{4}-\d{2}-\d{2}$/.test(grupo);
const quando = inicio ? (soHora ? formatoHoraHist() : formatoDiaHoraPos(inicio)).format(inicio) : "—";
const vivo = estaAoVivo(d);
const dataTexto = vivo ? `<span class="pos-ao-vivo" title="${escapeHtml(tx("Ao vivo"))}"><span class="pos-vivo" aria-hidden="true"></span>${quando}</span>` : quando;
const stake = getStake(d);
const semValor = semCotacao(d) && d.cashPnl == null;
const pnl = getPnl(d);
const lucro = getLucroSeVencer(d);
const link = linkDaAposta(d);
const tituloOdd = plat === "predict" && d.avgPrice > 0 ? ` title="${tx("Preço médio de entrada: {preco}¢ por cota", { preco: (100 * d.avgPrice).toFixed(1).replace(".", BettyI18n.idioma === "en" ? "." : ",") })}"` : "";
return `<tr class="hist-linha${vivo ? " pos-linha-vivo" : ""}">
<td class="h-data" data-label="${escapeHtml(tx("Início"))}">${dataTexto}</td>
<td class="h-casa" data-label="${escapeHtml(tx("Casa"))}"><span class="hist-casa"><img class="casa-logo" src="/assets/platforms/${plat}.png" alt="">${escapeHtml(NOMES_CASAS[plat])}</span></td>
<td class="h-jogo" data-label="${escapeHtml(tx("Jogo"))}"><a href="${link}" target="_blank" rel="noopener" title="${escapeHtml(tituloPosicao)}">${escapeHtml(colunas.game)}</a><span class="hist-cat">${iconeCategoria(categoria)}${escapeHtml(tx(categoria))}</span></td>
<td class="h-aposta" data-label="${escapeHtml(tx("Aposta"))}"><a href="${link}" target="_blank" rel="noopener" title="${escapeHtml(tituloPosicao)}">${escapeHtml(colunas.bet)}</a></td>
<td class="h-num mu" data-label="${escapeHtml(tx("Odd"))}"${tituloOdd}>${getOdd(d)}</td>
<td class="h-num" data-label="Stake">${fmtDolarPos(stake)}</td>
<td class="h-num" data-label="${escapeHtml(tx("Se vencer ($)"))}">${Number.isFinite(lucro) ? fmtDolarPos(lucro, true) : "—"}</td>
<td class="h-num b ${semValor ? "" : tomEstat(pnl)}" data-label="PnL">${semValor ? `<span class="mu" title="${escapeHtml(tx("Esta casa não informa o valor de mercado da posição"))}">—</span>` : fmtDolarPos(pnl, true)}</td>
</tr>`;
}
// Chamada por renderizarTabela() em Posições (Ativas e Ao vivo).
function renderTabelaPosicoes(lista) {
const content = document.getElementById("content");
if (!content) return;
// Rótulos dos filtros salvos, contagens de "Ativas | Ao vivo" e o filtro de início (some no "Ao vivo").
atualizarTopoPosicoes();
const abre = `<div class="hist-tabela-rolagem"><table class="hist-tabela pos-tabela">${theadPos()}<tbody>`;
const fecha = `</tbody></table></div>`;
if (!lista.length) {
if (carregandoAba && !snapshotAoVivoConfirmado) {
content.innerHTML = `${abre}<tr class="linha-vazia"><td colspan="${COLUNAS_POS}"><div class="estado-vazio carregando"><span class="giro" aria-hidden="true"></span><span>${tx("Carregando posições…")}</span></div></td></tr>${fecha}`;
return;
}
const termo = String(pos.busca || "").trim();
let titulo, texto, acao = "";
if (filtrosPosAtivos()) {
titulo = tx("Nada encontrado com estes filtros");
texto = termo ? tx("Nenhuma posição corresponde a “{termo}”.", { termo: escapeHtml(termo) }) : tx("Ajuste os filtros.");
acao = `<button type="button" class="btn" data-on-click="limparFiltrosPos()">${tx("Limpar filtros")}</button>`;
} else if (abaAtual === "ao-vivo") {
titulo = tx("Nenhum jogo ao vivo agora");
texto = tx("As posições em jogos que já começaram aparecem aqui.");
} else {
titulo = tx("Nenhuma posição em aberto");
texto = tx("Suas apostas em aberto nas casas conectadas aparecem aqui.");
}
content.innerHTML = `${abre}<tr class="linha-vazia"><td colspan="${COLUNAS_POS}"><div class="estado-vazio"><b>${titulo}</b><span>${texto}</span>${acao}</div></td></tr>${fecha}`;
return;
}
const agora = Date.now();
let grupoAnterior = null;
const linhas = lista.map(d => {
const grupo = pos.grupos ? chaveGrupoPos(d, agora) : null;
const cab = grupo && grupo !== grupoAnterior ? linhaGrupoPos(grupo) : "";
grupoAnterior = grupo;
return cab + linhaPos(d, grupo);
}).join("");
content.innerHTML = abre + linhas + fecha;
}

// ---- Exportação CSV ----
function descricaoFiltrosPos() {
const partes = [];
for (const nome of Object.keys(FILTROS_POS)) {
if (pos.sel[nome].length) partes.push(tx(FILTROS_POS[nome].rotulo) + ": " + rotuloSelecaoPos(nome));
}
const termo = String(pos.busca || "").trim();
if (termo) partes.push(tx("Busca") + ": “" + termo + "”");
return partes.length ? partes.join(" · ") : tx("Sem filtros");
}
// Posições em aberto com os filtros (o "Ao vivo" é só uma visão: o CSV é das abertas).
function posicoesParaCsv() {
carregarFiltrosPos();
const agora = Date.now();
return filtrarExcluidos(abertos || []).filter(d => {
for (const nome of Object.keys(FILTROS_POS)) if (!correspondeOpcaoPos(nome, d, pos.sel[nome], agora)) return false;
const termo = termoBuscaPos();
return !termo || BettyI18n.tituloContem(tituloExibicao(d), termo);
});
}
function filtrosCsvPos() {
return {
inicios: pos.sel.inicio, casas: pos.sel.casa, categorias: pos.sel.categoria, mercados: pos.sel.mercado,
oddsRanges: pos.sel.odds, situacoes: pos.sel.situacao, lados: pos.sel.lado, busca: termoBuscaPos()
};
}
function renderCsvPos() {
const pop = document.getElementById("posCsvPopup");
if (!pop) return;
const n = posicoesParaCsv().length;
pop.innerHTML = `<div class="hist-csv-t">${tx("Exportar CSV")}</div>
<label class="hist-csv-op"><input type="radio" name="posCsvEscopo" value="open" checked><span><b>${tx(n === 1 ? "A posição em aberto filtrada ({n})" : "As posições em aberto filtradas ({n})", { n: n.toLocaleString(BettyI18n.locale) })}</b><small>${escapeHtml(descricaoFiltrosPos())}</small></span></label>
<label class="hist-csv-op"><input type="radio" name="posCsvEscopo" value="all"><span><b>${tx("Todo o histórico")}</b><small>${tx("Todas as apostas fechadas e as posições em aberto, sem filtros nem os períodos por casa de Configurações.")}</small></span></label>
<div class="hist-csv-acoes"><button type="button" class="hist-csv-baixar" data-on-click="baixarCsvPos()">${tx("Baixar CSV")}</button></div>`;
}
function toggleCsvPos(ev) {
ev?.stopPropagation?.();
const pop = document.getElementById("posCsvPopup");
const botao = document.getElementById("posCsvBtn");
if (!pop || !botao) return;
if (!pop.hidden) { fecharCsvPos(true); return; }
fecharFiltroPos();
renderCsvPos();
pop.hidden = false;
botao.setAttribute("aria-expanded", "true");
pop.querySelector("input:checked")?.focus({ preventScroll: true });
document.addEventListener("pointerdown", fecharCsvPosFora, true);
document.addEventListener("keydown", teclaCsvPos, true);
}
function fecharCsvPos(foco = false) {
const pop = document.getElementById("posCsvPopup");
if (!pop || pop.hidden) return;
pop.hidden = true;
const botao = document.getElementById("posCsvBtn");
botao?.setAttribute("aria-expanded", "false");
document.removeEventListener("pointerdown", fecharCsvPosFora, true);
document.removeEventListener("keydown", teclaCsvPos, true);
if (foco) botao?.focus();
}
function fecharCsvPosFora(ev) {
if (!ev.target.closest?.(".pos-csv")) fecharCsvPos();
}
function teclaCsvPos(ev) {
if (ev.key === "Escape") fecharCsvPos(true);
}
async function baixarCsvPos() {
const escopo = document.querySelector('#posCsvPopup input[name="posCsvEscopo"]:checked')?.value || "open";
const botao = document.querySelector("#posCsvPopup .hist-csv-baixar");
if (botao) { botao.disabled = true; botao.textContent = tx("Preparando download do CSV..."); }
try {
await baixarCSVPosicoes(escopo === "all" ? "all" : "open");
} finally {
fecharCsvPos(true);
}
}
