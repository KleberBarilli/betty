//! Cloudbet: apostas, saldo e nomes dos eventos pela API oficial
//! (`sports-api.cloudbet.com`).
//!
//! A Cloudbet não tem chave só de leitura: a chave da conta ("Trading") também
//! aceita apostas. Por isso este módulo só faz GET em rotas de leitura
//! (conta, saldo, apostas e eventos) e nunca chama `/bets/place*`.
//!
//! Valores vêm na moeda de cada aposta. O Betty trabalha em dólar, então só
//! entram apostas e saldos em moedas pareadas ao dólar (USDT, USDC…); as
//! demais ficam fora e a sincronização avisa quantas foram.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use anyhow::{Result, bail};
use futures::StreamExt;
use indexmap::IndexMap;
use serde_json::{Map, Value, json};

use crate::tracked::{Consulta, Foto, LIMITE_PAGINAS, PRAZO_PADRAO, categoria_sx, invalida, iso_date, n_json, pedir, texto};
use crate::{audit, net};

const API: &str = "https://sports-api.cloudbet.com/pub";
/// Moedas contadas 1:1 como dólar.
const MOEDAS_DOLAR: [&str; 9] = ["USD", "USDT", "USDC", "DAI", "PYUSD", "TUSD", "USDP", "FDUSD", "BUSD"];
/// Início pedido ao histórico; sem `from` a API devolve só os últimos 90 dias.
const DESDE: &str = "2016-01-01T00:00:00Z";
/// O histórico de apostas aceita 2 consultas por segundo.
const PAUSA_PAGINAS: Duration = Duration::from_millis(550);
/// Eventos novos consultados por sincronização (os nomes ficam em cache).
const LIMITE_EVENTOS: usize = 250;

#[derive(Clone)]
struct Evento {
    nome: String,
    casa: String,
    fora: String,
    esporte: String,
    inicio: String,
}

static EVENTOS: LazyLock<Mutex<HashMap<String, Evento>>> = LazyLock::new(Default::default);

fn moeda_dolar(moeda: &str) -> bool {
    MOEDAS_DOLAR.contains(&moeda.to_ascii_uppercase().as_str())
}

/// Decimal em texto (a API manda dinheiro e odds como texto).
fn decimal(v: Option<&Value>) -> Option<f64> {
    let n = match v? {
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        Value::Number(n) => n.as_f64()?,
        _ => return None,
    };
    n.is_finite().then_some(n)
}

/// GET autenticado; um 429 espera e tenta de novo (até 3 vezes).
async fn get(chave: &str, caminho: &str, consulta: &Consulta<'_>) -> Result<Value> {
    let mut espera = 1000;
    let mut tentativa = 0;
    loop {
        match pedir(API, caminho, consulta, Some(("x-api-key", chave)), PRAZO_PADRAO).await {
            Err(e) if net::status_do_erro(&e) == Some(429) && tentativa < 3 => {
                tentativa += 1;
                tokio::time::sleep(Duration::from_millis(espera)).await;
                espera *= 2;
            }
            r => return r,
        }
    }
}

/// Valida a chave e devolve o identificador da conta (`uuid`).
pub async fn validar(chave: &str) -> Result<String> {
    let info = get(chave, "/v1/account/info", &vec![]).await?;
    match info.get("uuid").and_then(Value::as_str).map(str::trim) {
        Some(u) if !u.is_empty() => Ok(u.to_lowercase()),
        _ => Err(invalida()),
    }
}

/// Soma dos saldos em moedas pareadas ao dólar.
pub async fn saldo(chave: &str) -> Result<f64> {
    let r = get(chave, "/v1/account/currencies", &vec![]).await?;
    let Some(Value::Array(moedas)) = r.get("currencies") else { return Err(invalida()) };
    let mut total = 0.0;
    for m in moedas.iter().filter_map(Value::as_str).filter(|m| moeda_dolar(m)) {
        let b = get(chave, &format!("/v1/account/currencies/{}/balance", net::codificar(m)), &vec![]).await?;
        let valor = decimal(b.get("amount")).ok_or_else(invalida)?;
        if valor < 0.0 {
            return Err(invalida());
        }
        total += valor;
    }
    Ok(total)
}

/// Todas as apostas (menos as rejeitadas), da mais nova para a mais antiga.
/// `true` quando a API recusou o início pedido e só vieram os últimos 90 dias.
async fn apostas(chave: &str) -> Result<(Vec<Value>, bool)> {
    let mut desde = Some(DESDE);
    'tentar: loop {
        let mut itens = Vec::new();
        let mut offset = 0usize;
        for _ in 0..LIMITE_PAGINAS {
            let mut q: Consulta = vec![("limit", "50".into()), ("offset", offset.to_string())];
            if let Some(d) = desde {
                q.push(("from", d.into()));
            }
            let r = match get(chave, "/v4/bets", &q).await {
                Err(e) if desde.is_some() && offset == 0 && net::status_do_erro(&e) == Some(400) => {
                    desde = None;
                    continue 'tentar;
                }
                r => r?,
            };
            let Some(Value::Array(lista)) = r.get("items") else { return Err(invalida()) };
            let n = lista.len();
            itens.extend(lista.iter().cloned());
            if n == 0 || r.get("hasNext").and_then(Value::as_bool) != Some(true) {
                return Ok((itens, desde.is_none()));
            }
            offset += n;
            tokio::time::sleep(PAUSA_PAGINAS).await;
        }
        bail!("Histórico incompleto: limite de paginação atingido")
    }
}

/// Nomes do evento pelo feed (`/v2/odds/events/{id}`), com cache.
async fn evento(chave: &str, id: &str) -> Option<Evento> {
    let r = get(chave, &format!("/v2/odds/events/{}", net::codificar(id)), &vec![]).await.ok()?;
    let nome = |v: Option<&Value>| texto(v.and_then(|t| t.get("name"))).trim().to_string();
    let ev = Evento {
        nome: texto(r.get("name")).trim().to_string(),
        casa: nome(r.get("home")),
        fora: nome(r.get("away")),
        esporte: texto(r.get("sport").and_then(|s| s.get("key"))),
        inicio: iso_date(r.get("cutoffTime")),
    };
    (!ev.nome.is_empty() || !ev.casa.is_empty()).then_some(ev)
}

async fn carregar_eventos(chave: &str, ids: Vec<String>) -> HashMap<String, Evento> {
    let mut achados: HashMap<String, Evento> = HashMap::new();
    let mut faltando = Vec::new();
    if let Ok(cache) = EVENTOS.lock() {
        for id in ids {
            match cache.get(&id) {
                Some(e) => {
                    achados.insert(id, e.clone());
                }
                None => faltando.push(id),
            }
        }
    }
    faltando.truncate(LIMITE_EVENTOS);
    let novos: Vec<(String, Evento)> = futures::stream::iter(faltando)
        .map(|id| async move { evento(chave, &id).await.map(|e| (id, e)) })
        .buffer_unordered(6)
        .filter_map(futures::future::ready)
        .collect()
        .await;
    if let Ok(mut cache) = EVENTOS.lock() {
        if cache.len() > 20_000 {
            cache.clear();
        }
        for (id, e) in novos {
            cache.insert(id.clone(), e.clone());
            achados.insert(id, e);
        }
    }
    achados
}

fn capitalizar(s: &str) -> String {
    s.split(['_', '-', ' '])
        .filter(|p| !p.is_empty())
        .map(|p| {
            let mut c = p.chars();
            c.next().map_or(String::new(), |f| f.to_uppercase().collect::<String>() + c.as_str())
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Categoria a partir da chave do esporte (`ice-hockey`, `ice_hockey`, `esport-valorant`…).
fn categoria(chave: &str) -> &'static str {
    let r = chave.trim().to_lowercase().replace(['-', '_'], " ");
    if r.is_empty() {
        return "Outros Esportes";
    }
    if r.starts_with("esport") || ["counter strike", "dota 2", "league of legends", "valorant", "rainbow six", "starcraft"].iter().any(|e| r.starts_with(e)) {
        return "Esports";
    }
    if r.starts_with("rugby") {
        return "Rugby";
    }
    categoria_sx(&r)
}

fn numero_sinal(v: f64) -> String {
    if v > 0.0 { format!("+{v}") } else { format!("{v}") }
}

const MERCADOS_DIRETOS: [&str; 14] = [
    "match_odds", "moneyline", "winner", "1x2", "match_winner", "handicap", "asian_handicap", "totals", "total_goals",
    "total_points", "total_runs", "run_line", "puck_line", "spread",
];

/// Seleção legível a partir de `marketUrl` (`soccer.asian_handicap/home?handicap=0.5`).
fn selecao(sel: &Value, ev: Option<&Evento>) -> String {
    let nome_saida = texto(sel.get("outcomeName")).trim().to_string();
    let nome_mercado = texto(sel.get("marketName")).trim().to_string();
    if !nome_saida.is_empty() {
        return if nome_mercado.is_empty() || nome_saida.contains(&nome_mercado) { nome_saida } else { format!("{nome_mercado}: {nome_saida}") };
    }
    let url = texto(sel.get("marketUrl"));
    let (caminho, consulta) = url.split_once('?').unwrap_or((url.as_str(), ""));
    let Some((mercado, lado)) = caminho.split_once('/') else { return url };
    let params: HashMap<&str, &str> = consulta.split('&').filter_map(|p| p.split_once('=')).collect();
    let tipo = mercado.split_once('.').map_or(mercado, |(_, t)| t);
    let casa = ev.map(|e| e.casa.as_str()).filter(|s| !s.is_empty()).unwrap_or("Home");
    let fora = ev.map(|e| e.fora.as_str()).filter(|s| !s.is_empty()).unwrap_or("Away");
    let mut s = match lado {
        "home" => casa.to_string(),
        "away" => fora.to_string(),
        // Gravado em português como nas outras casas; a tela traduz (`TRECHOS` do i18n.js).
        "draw" => "Empate".into(),
        "over" => "Over".into(),
        "under" => "Under".into(),
        "yes" => "Yes".into(),
        "no" => "No".into(),
        outro => capitalizar(outro),
    };
    if let Some(h) = params.get("handicap").and_then(|h| h.parse::<f64>().ok()) {
        s = format!("{s} {}", numero_sinal(if lado == "away" { -h } else { h }));
    }
    if let Some(t) = params.get("total") {
        s = format!("{s} {t}");
    }
    if MERCADOS_DIRETOS.contains(&tipo) { s } else { format!("{}: {s}", capitalizar(tipo)) }
}

fn esporte_da_selecao(sel: &Value, ev: Option<&Evento>) -> String {
    match ev.map(|e| e.esporte.as_str()).filter(|s| !s.is_empty()) {
        Some(e) => e.to_string(),
        None => texto(sel.get("marketUrl")).split(['.', '/']).next().unwrap_or("").to_string(),
    }
}

fn confronto(ev: Option<&Evento>, id: &str) -> String {
    match ev {
        Some(e) if !e.casa.is_empty() && !e.fora.is_empty() => format!("{} vs {}", e.casa, e.fora),
        Some(e) if !e.nome.is_empty() => e.nome.replace(" V ", " vs ").replace(" v ", " vs "),
        _ => format!("Evento {id}"),
    }
}

fn selecoes(b: &Value) -> Vec<&Value> {
    match (b.get("selection"), b.get("selections")) {
        (Some(s), _) if s.is_object() => vec![s],
        (_, Some(Value::Array(l))) => l.iter().filter(|s| s.is_object()).collect(),
        _ => Vec::new(),
    }
}

/// `winLoss` é o lucro líquido (`true`) ou o retorno bruto (`false`)? A
/// documentação não diz; descobre pelas apostas ganhas simples.
fn win_loss_liquido(apostas: &[Value]) -> Option<bool> {
    let (mut liquido, mut bruto) = (0, 0);
    for b in apostas.iter().filter(|b| b.get("result").and_then(Value::as_str) == Some("WIN")) {
        let (Some(s), Some(p), Some(w)) = (decimal(b.get("stake")), decimal(b.get("price")), decimal(b.get("winLoss"))) else { continue };
        let tol = 1e-6_f64.max(s * 1e-6);
        if (w - s * (p - 1.0)).abs() <= tol {
            liquido += 1;
        } else if (w - s * p).abs() <= tol {
            bruto += 1;
        }
    }
    match (liquido, bruto) {
        (0, 0) => None,
        (l, b) if l > 0 && b == 0 => Some(true),
        (l, b) if b > 0 && l == 0 => Some(false),
        _ => None,
    }
}

/// Lucro realizado; `None` quando não dá para calcular com segurança.
fn lucro(b: &Value, stake: f64, preco: f64, liquido: Option<bool>) -> Option<f64> {
    let resultado = b.get("result").and_then(Value::as_str).unwrap_or("");
    if b.get("betType").and_then(Value::as_str) == Some("CASHOUT") {
        return decimal(b.get("cashoutAmount")).map(|c| c - stake);
    }
    if let (Some(w), Some(liq)) = (decimal(b.get("winLoss")), liquido) {
        return Some(if liq { w } else { w - stake });
    }
    Some(match resultado {
        "WIN" => stake * (preco - 1.0),
        "LOSS" => -stake,
        "PUSH" => 0.0,
        "HALF_WIN" => stake * (preco - 1.0) / 2.0,
        "HALF_LOSS" => -stake / 2.0,
        _ => return None,
    })
}

/// Fotografia da conta: abertas, liquidadas e aviso.
pub async fn foto(chave: &str) -> Result<Foto> {
    let (brutas, so_90_dias) = apostas(chave).await?;
    // A mesma aposta pode aparecer em duas páginas se outra entrar no meio.
    let mut por_id: IndexMap<String, Value> = IndexMap::new();
    for b in brutas {
        let id = texto(b.get("betId"));
        if id.is_empty() {
            return Err(invalida());
        }
        por_id.entry(id).or_insert(b);
    }
    let apostas: Vec<Value> = por_id.into_values().collect();
    let encerradas_por_cashout: HashSet<String> = apostas
        .iter()
        .filter(|b| b.get("betType").and_then(Value::as_str) == Some("CASHOUT"))
        .map(|b| texto(b.get("positionId")))
        .filter(|p| !p.is_empty())
        .collect();
    let ids: Vec<String> = {
        let mut vistos = IndexMap::new();
        for b in &apostas {
            for s in selecoes(b) {
                let id = texto(s.get("eventId"));
                if !id.is_empty() {
                    vistos.insert(id, ());
                }
            }
        }
        vistos.into_keys().collect()
    };
    let eventos = carregar_eventos(chave, ids).await;
    let liquido = win_loss_liquido(&apostas);

    let mut abertas = Vec::new();
    let mut fechadas = Vec::new();
    let mut outras_moedas: IndexMap<String, usize> = IndexMap::new();
    let mut sem_calculo = 0usize;
    for b in &apostas {
        let estado = b.get("state").and_then(Value::as_str).unwrap_or("");
        if matches!(estado, "REJECTED" | "CANCELLED") {
            continue;
        }
        let tipo = b.get("betType").and_then(Value::as_str).unwrap_or("");
        if tipo != "CASHOUT" && encerradas_por_cashout.contains(&texto(b.get("positionId"))) {
            continue;
        }
        let moeda = texto(b.get("currency")).to_ascii_uppercase();
        if !moeda_dolar(&moeda) {
            if !moeda.starts_with("PLAY_") {
                *outras_moedas.entry(moeda).or_default() += 1;
            }
            continue;
        }
        let (Some(stake), Some(preco)) = (decimal(b.get("stake")), decimal(b.get("price"))) else { return Err(invalida()) };
        if stake < 0.0 || preco <= 0.0 {
            return Err(invalida());
        }
        let sels = selecoes(b);
        let evs: Vec<Option<&Evento>> = sels.iter().map(|s| eventos.get(&texto(s.get("eventId")))).collect();
        let textos: Vec<String> = sels.iter().zip(&evs).map(|(s, e)| selecao(s, *e)).collect();
        let cats: HashSet<&'static str> = sels.iter().zip(&evs).map(|(s, e)| categoria(&esporte_da_selecao(s, *e))).collect();
        let (titulo, resultado) = match sels.as_slice() {
            [s] => {
                let id = texto(s.get("eventId"));
                (format!("{} - {}", confronto(evs[0], &id), textos[0]), textos[0].clone())
            }
            _ => {
                let jogos: Vec<String> = sels.iter().zip(&evs).map(|(s, e)| confronto(*e, &texto(s.get("eventId")))).collect();
                (format!("Múltipla ({}) - {}", sels.len(), jogos.join(" + ")), textos.join(" / "))
            }
        };
        let inicio = match evs.as_slice() {
            [Some(e)] if !e.inicio.is_empty() => json!(e.inicio),
            _ => Value::Null,
        };
        let id = texto(b.get("betId"));
        let mut m = Map::new();
        m.insert("_platform".into(), json!("cloudbet"));
        m.insert("id".into(), json!(id));
        m.insert("conditionId".into(), json!(id));
        m.insert("title".into(), json!(titulo));
        m.insert("outcome".into(), json!(resultado));
        m.insert("_category".into(), json!(if cats.len() == 1 { cats.into_iter().next().unwrap_or("Outros Esportes") } else { "Outros Esportes" }));
        m.insert("_startDate".into(), inicio);
        m.insert("timestamp".into(), audit::timestamp_ms(b.get("createTime")).map_or(Value::Null, |ms| n_json((ms / 1000.0).trunc())));
        m.insert("initialValue".into(), n_json(stake));
        m.insert("avgPrice".into(), n_json(1.0 / preco));
        m.insert("_currency".into(), json!(moeda));
        let liquidada = estado == "COMPLETED" || b.get("isSettled").and_then(Value::as_bool) == Some(true);
        if liquidada {
            let Some(pnl) = lucro(b, stake, preco, liquido) else {
                sem_calculo += 1;
                continue;
            };
            m.insert("realizedPnl".into(), n_json(pnl));
            let quando = audit::timestamp_ms(b.get("settleTime")).or_else(|| audit::timestamp_ms(b.get("completeTime")));
            m.insert("_realizedAt".into(), quando.map_or(Value::Null, n_json));
            fechadas.push(Value::Object(m));
        } else {
            let retorno = decimal(b.get("potentialReturnAmount"));
            m.insert("_potentialProfit".into(), retorno.map_or(Value::Null, |r| n_json(r - stake)));
            abertas.push(Value::Object(m));
        }
    }
    let mut avisos = Vec::new();
    if !outras_moedas.is_empty() {
        let total: usize = outras_moedas.values().sum();
        let lista: Vec<&str> = outras_moedas.keys().map(String::as_str).collect();
        avisos.push(format!(
            "{total} apostas da Cloudbet em {} ficaram fora: o Betty soma só valores em dólar (USDT, USDC).",
            lista.join(", ")
        ));
    }
    if sem_calculo > 0 {
        avisos.push(format!("{sem_calculo} apostas liquidadas da Cloudbet ficaram fora por falta de valor de retorno."));
    }
    if so_90_dias {
        avisos.push("A Cloudbet devolveu só os últimos 90 dias de apostas.".into());
    }
    // " — " separa as frases: a interface traduz cada uma sozinha.
    Ok(Foto { abertas, fechadas, aviso: avisos.join(" — ") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selecao_pela_url_do_mercado() {
        let ev = Evento { nome: String::new(), casa: "Arsenal".into(), fora: "Chelsea".into(), esporte: "soccer".into(), inicio: String::new() };
        let s = |url: &str| selecao(&json!({ "marketUrl": url }), Some(&ev));
        assert_eq!(s("soccer.match_odds/home"), "Arsenal");
        assert_eq!(s("soccer.match_odds/draw"), "Empate");
        assert_eq!(s("soccer.asian_handicap/away?handicap=0.5"), "Chelsea -0.5");
        assert_eq!(s("soccer.asian_handicap/home?handicap=-1.5"), "Arsenal -1.5");
        assert_eq!(s("soccer.total_goals/over?total=2.5"), "Over 2.5");
        assert_eq!(s("soccer.both_teams_to_score/yes"), "Both Teams To Score: Yes");
        assert_eq!(selecao(&json!({ "marketUrl": "x/y", "marketName": "Total Corners", "outcomeName": "Over 6.5" }), None), "Total Corners: Over 6.5");
    }

    #[test]
    fn categorias_e_lucro() {
        assert_eq!(categoria("ice-hockey"), "Hóquei");
        assert_eq!(categoria("american_football"), "Futebol Americano");
        assert_eq!(categoria("esport-valorant"), "Esports");
        assert_eq!(categoria("counter_strike"), "Esports");
        assert_eq!(categoria("rugby-union"), "Rugby");
        let b = |r: &str| json!({ "result": r, "betType": "STRAIGHT" });
        assert_eq!(lucro(&b("WIN"), 10.0, 1.5, None), Some(5.0));
        assert_eq!(lucro(&b("HALF_LOSS"), 10.0, 1.5, None), Some(-5.0));
        assert_eq!(lucro(&b("PARTIAL"), 10.0, 1.5, None), None);
        assert_eq!(lucro(&json!({ "betType": "CASHOUT", "cashoutAmount": "7.5" }), 10.0, 2.0, None), Some(-2.5));
        let ganhas = [json!({ "result": "WIN", "stake": "10", "price": "1.5", "winLoss": "15" })];
        assert_eq!(win_loss_liquido(&ganhas), Some(false));
        assert_eq!(lucro(&json!({ "result": "PARTIAL", "winLoss": "12" }), 10.0, 1.5, Some(false)), Some(2.0));
    }
}
