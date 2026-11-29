//! BetDEX: saldo, ordens abertas e trades liquidados pela API oficial
//! (`prod.api.btdx.io`).
//!
//! A BetDEX hoje é uma exchange custodial: as apostas não ficam mais na
//! blockchain, então a única fonte é a API, com App ID, Wallet ID e chave da
//! conta. A chave também permite enviar ordens (ainda não existe chave só de
//! leitura). Este módulo só cria a sessão (`POST /sessions`) e faz GET em
//! rotas de leitura; nunca chama `/orders` com POST, cancelamentos ou saques.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use indexmap::IndexMap;
use serde_json::{Map, Value, json};

use crate::tracked::{Foto, LIMITE_PAGINAS, PRAZO_PADRAO, agora_ms, categoria_sx, invalida, iso_date, n_json, texto};
use crate::{audit, net, poly};

const API: &str = "https://prod.api.btdx.io";
/// O histórico da BetDEX começa em 6 de outubro de 2025.
const DESDE: &str = "2025-09-01T00:00:00Z";
/// Janela usada quando a API recusa o período inteiro numa consulta só.
const JANELA_DIAS: i64 = 30;

/// Credenciais da conta (`appId`, `walletId`, `apiKey`).
pub struct Conta<'a> {
    pub app: &'a str,
    pub carteira: &'a str,
    pub chave: &'a str,
}

static CLIENTE: LazyLock<reqwest::Client> = LazyLock::new(|| {
    poly::rustls_pronto();
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        // Sem User-Agent o CloudFront da BetDEX responde 403.
        .user_agent(concat!("Betty/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("cliente HTTP")
});

/// Sessões abertas, por credencial (o token vale 30 minutos).
static SESSOES: LazyLock<Mutex<HashMap<String, (String, f64)>>> = LazyLock::new(Default::default);

fn impressao(c: &Conta) -> String {
    let texto = format!("{}\n{}\n{}", c.app, c.carteira, c.chave);
    hex::encode(ring::digest::digest(&ring::digest::SHA256, texto.as_bytes()))
}

/// Corpo JSON de uma resposta 2xx; nas outras, o erro guarda o corpo
/// (a BetDEX explica a recusa em `title`/`details`).
async fn ler_resposta(r: reqwest::Response) -> Result<Value> {
    let status = r.status();
    let texto = r.text().await?;
    if !status.is_success() {
        let corpo = serde_json::from_str(&texto).unwrap_or_else(|_| Value::String(texto.chars().take(300).collect()));
        return Err(net::ErroHttp { status: status.as_u16(), corpo }.into());
    }
    serde_json::from_str(&texto).context("resposta que não é JSON")
}

/// Resumo curto de um erro para a interface (etapa, status e explicação da
/// BetDEX), sem a chave: a recusa da sessão repete o que recebeu.
pub fn detalhe_erro(e: &anyhow::Error, chave: &str) -> String {
    let mut texto = format!("{e:#}");
    if let Some(h) = e.downcast_ref::<net::ErroHttp>() {
        let explicacao = match &h.corpo {
            Value::Object(o) => {
                let detalhes: Vec<String> = o.get("details").and_then(Value::as_array).map_or(Vec::new(), |l| l.iter().map(texto_simples).collect());
                if detalhes.is_empty() {
                    o.get("title").or(o.get("message")).or(o.get("error")).map_or(String::new(), texto_simples)
                } else {
                    detalhes.join("; ")
                }
            }
            Value::String(s) => s.trim().to_string(),
            _ => String::new(),
        };
        if !explicacao.is_empty() {
            texto = format!("{texto}: {explicacao}");
        }
    }
    if chave.len() >= 4 {
        texto = texto.replace(chave, "•••");
    }
    texto.chars().take(160).collect()
}

fn texto_simples(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        outro => outro.to_string(),
    }
}

/// Número da API (número ou texto numérico).
fn numero(v: Option<&Value>) -> Option<f64> {
    let n = match v? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().parse().ok()?,
        _ => return None,
    };
    n.is_finite().then_some(n)
}

async fn sessao(c: &Conta<'_>) -> Result<String> {
    let id = impressao(c);
    if let Some((token, expira)) = SESSOES.lock().ok().and_then(|s| s.get(&id).cloned()) {
        if expira > agora_ms() {
            return Ok(token);
        }
    }
    let corpo = json!({ "appId": c.app, "walletId": c.carteira, "apiKey": c.chave });
    let r = CLIENTE.post(format!("{API}/sessions")).header("accept", "application/json").json(&corpo).timeout(PRAZO_PADRAO).send().await?;
    let d = ler_resposta(r).await.context("/sessions")?;
    let token = d.get("sessions").and_then(|s| s.get(0)).and_then(|s| s.get("accessToken")).and_then(Value::as_str).filter(|t| !t.is_empty());
    let Some(token) = token else { return Err(invalida()) };
    // Renova 5 minutos antes do fim informado (ou em 25 minutos, se não vier data).
    let fim = audit::timestamp_ms(d["sessions"][0].get("accessExpiresAt")).unwrap_or(agora_ms() + 30.0 * 60_000.0);
    let expira = (fim - 5.0 * 60_000.0).min(agora_ms() + 25.0 * 60_000.0);
    if let Ok(mut s) = SESSOES.lock() {
        s.insert(id, (token.to_string(), expira));
    }
    Ok(token.to_string())
}

/// GET autenticado. Um 401 descarta a sessão em cache e tenta uma vez mais.
async fn get(c: &Conta<'_>, caminho: &str, consulta: &[(&str, String)]) -> Result<Value> {
    for tentativa in 0..2 {
        let token = sessao(c).await?;
        let url = url::Url::parse_with_params(&format!("{API}{caminho}"), consulta)?;
        let r = CLIENTE
            .get(url)
            .header("accept", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .timeout(PRAZO_PADRAO)
            .send()
            .await?;
        match ler_resposta(r).await {
            Err(e) if tentativa == 0 && net::status_do_erro(&e) == Some(401) => {
                if let Ok(mut s) = SESSOES.lock() {
                    s.remove(&impressao(c));
                }
            }
            r => return r.with_context(|| caminho.to_string()),
        }
    }
    Err(invalida())
}

/// Valida a conta e devolve o Wallet ID confirmado pela API.
pub async fn validar(c: &Conta<'_>) -> Result<String> {
    let w = get(c, &format!("/wallets/{}", net::codificar(c.carteira)), &[]).await?;
    match w.get("wallets").and_then(|l| l.get(0)).and_then(|w| w.get("id")).and_then(Value::as_str) {
        Some(id) if id == c.carteira => Ok(id.to_string()),
        _ => Err(invalida()),
    }
}

/// Saldo disponível (as contas da BetDEX são em USDC).
pub async fn saldo(c: &Conta<'_>) -> Result<f64> {
    let w = get(c, &format!("/wallets/{}", net::codificar(c.carteira)), &[]).await?;
    let Some(Value::Array(saldos)) = w.get("wallets").and_then(|l| l.get(0)).and_then(|w| w.get("balances")) else { return Err(invalida()) };
    let mut total = 0.0;
    for s in saldos {
        let v = numero(s.get("balanceAvailable")).or_else(|| numero(s.get("balance"))).ok_or_else(invalida)?;
        total += v;
    }
    Ok(total)
}

/// Índice `id → documento` de uma lista de documentos relacionados.
fn indice(docs: &mut HashMap<String, HashMap<String, Value>>, origem: &Value) {
    let Some(obj) = origem.as_object() else { return };
    for tipo in ["orders", "markets", "events", "eventGroups", "subcategories", "categories"] {
        if let Some(Value::Array(lista)) = obj.get(tipo) {
            let mapa = docs.entry(tipo.to_string()).or_default();
            for d in lista {
                let id = texto(d.get("id"));
                if !id.is_empty() {
                    mapa.insert(id, d.clone());
                }
            }
        }
    }
}

/// Primeiro id de uma referência (`{"_ref":"markets","_ids":["m1"]}`).
fn ref_id(v: Option<&Value>) -> String {
    texto(v.and_then(|r| r.get("_ids")).and_then(|l| l.get(0)))
}

struct Contexto<'a> {
    docs: &'a HashMap<String, HashMap<String, Value>>,
}

impl Contexto<'_> {
    fn doc(&self, tipo: &str, id: &str) -> Option<&Value> {
        self.docs.get(tipo).and_then(|m| m.get(id))
    }

    /// Mercado, evento e categoria de uma ordem.
    fn descrever(&self, mercado_id: &str, saida: &str, contra: bool) -> (String, String, &'static str, String) {
        let mercado = self.doc("markets", mercado_id);
        let evento = mercado.map(|m| ref_id(m.get("event"))).and_then(|id| self.doc("events", &id));
        let grupo = evento.map(|e| ref_id(e.get("eventGroup"))).and_then(|id| self.doc("eventGroups", &id));
        let sub = grupo.map(|g| ref_id(g.get("subcategory"))).and_then(|id| self.doc("subcategories", &id));
        let cat = sub.map(|s| ref_id(s.get("category"))).and_then(|id| self.doc("categories", &id));
        // "Goal Handicap +0.0 +0.0": a linha já vem na seleção ("RCD Mallorca +0.0").
        let nome_mercado = sem_linhas_no_fim(&texto(mercado.and_then(|m| m.get("name"))));
        // Marcador sem ambiguidade com nomes de time ("Contra Costa"); a tela
        // em inglês mostra "(against)" (`TRECHOS` do i18n.js).
        let lado = if contra { format!("{saida} (contra)") } else { saida.to_string() };
        let direto = ["", "match odds", "full time result", "moneyline", "winner", "match winner", "to win"].contains(&nome_mercado.to_lowercase().as_str());
        let selecao = if direto { lado } else { format!("{nome_mercado}: {lado}") };
        let jogo = texto(evento.and_then(|e| e.get("name"))).trim().to_string();
        let jogo = if jogo.is_empty() { "Mercado BetDEX".to_string() } else { jogo };
        let nomes = [sub, cat, grupo].map(|d| texto(d.and_then(|d| d.get("name"))));
        let categoria = nomes.iter().map(|n| categoria(n)).find(|c| *c != "Outros Esportes").unwrap_or("Outros Esportes");
        let inicio = iso_date(evento.and_then(|e| e.get("expectedStartTime")));
        (jogo, selecao, categoria, inicio)
    }
}

/// Tira números soltos do fim do nome do mercado ("Goal Handicap +0.0 +0.0").
/// Um nome que é só número fica como veio.
fn sem_linhas_no_fim(nome: &str) -> String {
    let mut partes: Vec<&str> = nome.split_whitespace().collect();
    while partes.len() > 1 && partes.last().is_some_and(|p| p.trim_start_matches('+').parse::<f64>().is_ok()) {
        partes.pop();
    }
    partes.join(" ")
}

/// Categoria pelo nome da BetDEX ("Football" é futebol; o americano vem como "American Football").
fn categoria(nome: &str) -> &'static str {
    let n = nome.trim().to_lowercase();
    match n.as_str() {
        "" => "Outros Esportes",
        "football" | "soccer" => "Futebol",
        "ice hockey" | "nhl" => "Hóquei",
        "nfl" | "ncaaf" => "Futebol Americano",
        "nba" | "wnba" | "ncaab" | "euroleague" => "Basquete",
        "mlb" => "Beisebol",
        "ufc" => "MMA & Boxe",
        "e-sports" | "esports" | "e sports" => "Esports",
        _ if n.starts_with("rugby") => "Rugby",
        _ => categoria_sx(&n),
    }
}

/// Stake, odd implícita (`avgPrice`) e lucro se vencer de uma aposta a favor
/// ou contra. Contra, o risco é `stake * (preço - 1)` e o ganho é o `stake`.
fn valores(stake: f64, preco: f64, contra: bool) -> (f64, f64, f64) {
    if contra {
        let risco = stake * (preco - 1.0);
        (risco, (preco - 1.0) / preco, stake)
    } else {
        (stake, 1.0 / preco, stake * (preco - 1.0))
    }
}

#[allow(clippy::too_many_arguments)]
fn linha(id: &str, jogo: &str, selecao: &str, categoria: &str, inicio: &str, criado: Option<f64>, stake: f64, media: f64) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("_platform".into(), json!("betdex"));
    m.insert("id".into(), json!(id));
    m.insert("conditionId".into(), json!(id));
    m.insert("title".into(), json!(format!("{jogo} - {selecao}")));
    m.insert("outcome".into(), json!(selecao));
    m.insert("_category".into(), json!(categoria));
    m.insert("_startDate".into(), if inicio.is_empty() { Value::Null } else { json!(inicio) });
    m.insert("timestamp".into(), criado.map_or(Value::Null, |ms| n_json((ms / 1000.0).trunc())));
    m.insert("initialValue".into(), n_json(stake));
    m.insert("avgPrice".into(), n_json(media));
    m
}

type Documentos = HashMap<String, HashMap<String, Value>>;

fn data_api(t: chrono::DateTime<chrono::Utc>) -> String {
    t.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Trades liquidados (ganhos, perdidos ou anulados), do mais antigo ao mais
/// novo. Pede o período inteiro; se a API recusar (400), pede janela a janela.
async fn trades_liquidados(c: &Conta<'_>) -> Result<(Vec<Value>, Documentos)> {
    let agora = chrono::Utc::now();
    let inicio = chrono::DateTime::parse_from_rfc3339(DESDE)?.with_timezone(&chrono::Utc);
    let mut trades = Vec::new();
    let mut docs = HashMap::new();
    match trades_do_periodo(c, &data_api(inicio), &data_api(agora), &mut trades, &mut docs).await {
        Err(e) if net::status_do_erro(&e) == Some(400) => {
            trades.clear();
            docs.clear();
            let mut de = inicio;
            while de < agora {
                let ate = (de + chrono::Duration::days(JANELA_DIAS)).min(agora);
                trades_do_periodo(c, &data_api(de), &data_api(ate), &mut trades, &mut docs).await?;
                de = ate;
            }
        }
        r => r?,
    }
    Ok((trades, docs))
}

async fn trades_do_periodo(c: &Conta<'_>, de: &str, ate: &str, trades: &mut Vec<Value>, docs: &mut Documentos) -> Result<()> {
    let mut deslocamento: Option<(String, String)> = None;
    for _ in 0..LIMITE_PAGINAS {
        let mut q: Vec<(&str, String)> = vec![
            ("walletId", c.carteira.to_string()),
            ("queryType", "SettledDate".into()),
            ("from", de.into()),
            ("to", ate.into()),
            ("limit", "100".into()),
        ];
        if let Some((o, s)) = &deslocamento {
            q.push(("offset", o.clone()));
            if !s.is_empty() {
                q.push(("secondaryOffset", s.clone()));
            }
        }
        let r = get(c, "/trades/historical", &q).await?;
        let documentos = r.get("documents").cloned().unwrap_or(Value::Null);
        // Sem nenhum trade a API pode omitir a lista.
        let lista = match documentos.get("trades") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(l)) => l.clone(),
            Some(_) => return Err(anyhow!("/trades/historical: lista de trades inválida")),
        };
        let n = lista.len();
        trades.extend(lista);
        indice(docs, &documentos);
        let proximo = r.get("_meta").and_then(|m| m.get("_next_offset")).filter(|v| v.is_object());
        let contagem = r.get("_meta").and_then(|m| m.get("_count")).and_then(Value::as_i64).unwrap_or(n as i64);
        let Some(p) = proximo.filter(|_| n > 0 && contagem > 0) else { return Ok(()) };
        let novo = (texto(p.get("offset")), texto(p.get("secondaryOffset")));
        if novo.0.is_empty() || deslocamento.as_ref() == Some(&novo) {
            return Ok(());
        }
        deslocamento = Some(novo);
    }
    bail!("Histórico incompleto: limite de paginação atingido")
}

/// Ordens com parte casada ainda sem liquidação.
async fn ordens_abertas(c: &Conta<'_>) -> Result<(Vec<Value>, Documentos)> {
    let mut ordens = Vec::new();
    let mut docs = HashMap::new();
    for pagina in 0..LIMITE_PAGINAS {
        let q: Vec<(&str, String)> = vec![
            ("walletIds", c.carteira.to_string()),
            ("statuses", "Matched".into()),
            ("statuses", "PartiallyMatched".into()),
            ("size", "500".into()),
            ("page", pagina.to_string()),
        ];
        let r = get(c, "/orders", &q).await?;
        let lista = match r.get("orders") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(l)) => l.clone(),
            Some(_) => return Err(anyhow!("/orders: lista de ordens inválida")),
        };
        let n = lista.len();
        ordens.extend(lista);
        indice(&mut docs, &r);
        let total = r.get("_meta").and_then(|m| m.get("_page")).and_then(|p| p.get("_totalPages")).and_then(Value::as_i64).unwrap_or(0);
        if n == 0 || (pagina as i64) + 1 >= total {
            return Ok((ordens, docs));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    bail!("Histórico incompleto: limite de paginação atingido")
}

#[derive(Default)]
struct Agregado {
    mercado: String,
    saida: String,
    contra: bool,
    stake: f64,
    preco_x_stake: f64,
    lucro: f64,
    criado: Option<f64>,
    liquidado: Option<f64>,
    inicio: String,
}

/// Fotografia da conta: abertas, liquidadas (uma linha por ordem) e aviso.
pub async fn foto(c: &Conta<'_>) -> Result<Foto> {
    let ((trades, docs_h), (ordens, docs_a)) = futures::try_join!(trades_liquidados(c), ordens_abertas(c))?;

    let ctx = Contexto { docs: &docs_h };
    let mut por_ordem: IndexMap<String, Agregado> = IndexMap::new();
    let mut vistos = std::collections::HashSet::new();
    let mut ignorados = 0usize;
    for t in &trades {
        let id = texto(t.get("id"));
        if id.is_empty() || !vistos.insert(id.clone()) {
            continue;
        }
        let (Some(stake), Some(preco), Some(lucro)) = (numero(t.get("stake")), numero(t.get("price")), numero(t.get("profitLoss"))) else {
            ignorados += 1;
            continue;
        };
        if stake <= 0.0 || preco <= 1.0 {
            ignorados += 1;
            continue;
        }
        let ordem_id = match ref_id(t.get("order")) {
            o if o.is_empty() => id.clone(),
            o => o,
        };
        let ordem = ctx.doc("orders", &ordem_id);
        let a = por_ordem.entry(ordem_id).or_default();
        a.mercado = ref_id(t.get("market"));
        a.contra = t.get("side").and_then(Value::as_str) == Some("Against");
        let saida = texto(ordem.and_then(|o| o.get("outcomeTitle")));
        a.saida = if saida.is_empty() { texto(t.get("outcomeId")) } else { saida };
        a.stake += stake;
        a.preco_x_stake += preco * stake;
        a.lucro += lucro;
        let criado = audit::timestamp_ms(t.get("createdAt"));
        a.criado = match (a.criado, criado) {
            (Some(x), Some(y)) => Some(x.min(y)),
            (x, y) => x.or(y),
        };
        let liq = audit::timestamp_ms(t.get("settledAt"));
        a.liquidado = match (a.liquidado, liq) {
            (Some(x), Some(y)) => Some(x.max(y)),
            (x, y) => x.or(y),
        };
        if a.inicio.is_empty() {
            a.inicio = iso_date(t.get("eventExpectedStartTime"));
        }
    }
    let mut fechadas = Vec::new();
    for (id, a) in &por_ordem {
        if a.stake <= 0.0 {
            continue;
        }
        let preco = a.preco_x_stake / a.stake;
        let (jogo, selecao, cat, inicio) = ctx.descrever(&a.mercado, &a.saida, a.contra);
        let (stake, media, _) = valores(a.stake, preco, a.contra);
        let mut m = linha(id, &jogo, &selecao, cat, if a.inicio.is_empty() { &inicio } else { &a.inicio }, a.criado, stake, media);
        m.insert("realizedPnl".into(), n_json(a.lucro));
        m.insert("_realizedAt".into(), a.liquidado.map_or(Value::Null, n_json));
        fechadas.push(Value::Object(m));
    }

    let ctx = Contexto { docs: &docs_a };
    let mut abertas = Vec::new();
    for o in &ordens {
        let id = texto(o.get("id"));
        let num = |k: &str| numero(o.get(k)).unwrap_or(0.0);
        let preco = num("price");
        let casado = num("stake") - num("stakeUnmatched") - num("stakeVoided");
        if id.is_empty() || preco <= 1.0 || casado <= 1e-9 || por_ordem.contains_key(&id) {
            continue;
        }
        let contra = o.get("side").and_then(Value::as_str) == Some("Against");
        let (jogo, selecao, cat, inicio) = ctx.descrever(&ref_id(o.get("market")), &texto(o.get("outcomeTitle")), contra);
        let (stake, media, lucro) = valores(casado, preco, contra);
        let mut m = linha(&id, &jogo, &selecao, cat, &inicio, audit::timestamp_ms(o.get("createdAt")), stake, media);
        m.insert("_potentialProfit".into(), n_json(lucro));
        abertas.push(Value::Object(m));
    }
    let sem_data = fechadas.iter().any(|l| l.get("_realizedAt").is_none_or(Value::is_null));
    let mut avisos = Vec::new();
    if sem_data {
        avisos.push("A BetDEX retornou apostas liquidadas sem data oficial.".to_string());
    }
    if ignorados > 0 {
        avisos.push(format!("{ignorados} trades liquidados da BetDEX ficaram fora por falta de valor ou odd."));
    }
    // " — " separa as frases: a interface traduz cada uma sozinha.
    Ok(Foto { abertas, fechadas, aviso: avisos.join(" — ") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valores_a_favor_e_contra() {
        assert_eq!(valores(10.0, 2.5, false), (10.0, 0.4, 15.0));
        let (risco, media, lucro) = valores(10.0, 3.0, true);
        assert_eq!((risco, lucro), (20.0, 10.0));
        assert!((1.0 / media - 1.5).abs() < 1e-12);
        assert_eq!(categoria("Football"), "Futebol");
        assert_eq!(categoria("American Football"), "Futebol Americano");
        assert_eq!(categoria("Tennis"), "Tênis");
    }

    #[test]
    fn detalhe_do_erro_sem_a_chave() {
        let corpo = json!({ "title": "Not found", "details": ["APIKey entity with ID of segredo123 not found"] });
        let e = anyhow::Error::from(net::ErroHttp { status: 404, corpo }).context("/sessions");
        assert_eq!(detalhe_erro(&e, "segredo123"), "/sessions: HTTP 404: APIKey entity with ID of ••• not found");
        let e = anyhow::Error::from(net::ErroHttp { status: 400, corpo: json!({ "title": "Bad Request" }) }).context("/trades/historical");
        assert_eq!(detalhe_erro(&e, "x"), "/trades/historical: HTTP 400: Bad Request");
        assert_eq!(net::status_do_erro(&e), Some(400));
    }

    #[test]
    fn descreve_pelos_documentos() {
        let mut docs = HashMap::new();
        indice(
            &mut docs,
            &json!({
                "markets": [{ "id": "m1", "name": "Total Goals Over/Under 2.5", "event": { "_ref": "events", "_ids": ["e1"] } }],
                "events": [{ "id": "e1", "name": "Arsenal v Chelsea", "eventGroup": { "_ids": ["g1"] }, "expectedStartTime": "2026-11-01T15:00:00Z" }],
                "eventGroups": [{ "id": "g1", "name": "Premier League", "subcategory": { "_ids": ["s1"] } }],
                "subcategories": [{ "id": "s1", "name": "Football", "category": { "_ids": ["c1"] } }],
                "categories": [{ "id": "c1", "name": "Sports" }]
            }),
        );
        let ctx = Contexto { docs: &docs };
        let (jogo, sel, cat, inicio) = ctx.descrever("m1", "Over 2.5", true);
        assert_eq!(jogo, "Arsenal v Chelsea");
        assert_eq!(sel, "Total Goals Over/Under: Over 2.5 (contra)");
        assert_eq!(sem_linhas_no_fim("Goal Handicap +0.0 +0.0"), "Goal Handicap");
        assert_eq!(sem_linhas_no_fim("Match Odds"), "Match Odds");
        assert_eq!(cat, "Futebol");
        assert!(inicio.starts_with("2026-11-01T15:00:00"));
    }
}
