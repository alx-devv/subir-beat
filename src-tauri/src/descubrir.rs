//! Descubrir artistas intermedios para type beats.
//!
//! Tres filtros, del más barato al más caro:
//! 1. Demanda (gratis): el autocompletado de YouTube para "<género> type beat <letra>" trae los nombres
//!    que la gente busca; cada nombre se confirma con "<nombre> type" → "<nombre> type beat".
//! 2. Tamaño (gratis): fans en Deezer, para quedarse con los intermedios. País en MusicBrainz.
//! 3. Competencia (cuota de YouTube): solo de los que pasaron, con 1 búsqueda por artista.

use crate::artists::{fold, Opportunity};
use anyhow::Result;
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Géneros con sus búsquedas semilla: (id, nombre, semillas para EE. UU., semillas para México).
/// Los 5 primeros son los prioritarios.
pub const GENEROS: &[(&str, &str, &[&str], &[&str])] = &[
    ("rnb", "R&B", &["rnb type beat", "r&b type beat", "pop rnb type beat", "smooth rnb type beat"], &["mexican rnb type beat", "latin rnb type beat", "rnb en español type beat", "rnb mexicano type beat"]),
    ("trap", "Trap", &["trap type beat", "melodic trap type beat"], &["mexican trap type beat", "latin trap type beat", "trap mexicano type beat", "trap en español type beat"]),
    ("hiphop", "Hip-hop 2000", &["2000s hip hop type beat", "old school type beat", "neptunes type beat"], &["rap mexicano type beat", "hip hop mexicano type beat", "rap en español type beat"]),
    ("pop", "Pop", &["pop type beat", "dance pop type beat"], &["latin pop type beat", "pop en español type beat", "pop mexicano type beat"]),
    ("poprock", "Pop rock", &["pop rock type beat", "pop punk type beat", "guitar pop type beat"], &["rock en español type beat", "pop rock en español type beat"]),
    ("indiepop", "Indie pop", &["indie pop type beat", "bedroom pop type beat"], &["indie mexicano type beat", "indie pop en español type beat"]),
    ("indierock", "Indie rock", &["indie rock type beat", "alt rock type beat"], &["indie rock en español type beat"]),
    ("funk", "Funk brasileño", &["brazilian funk type beat"], &["funk brasileiro type beat"]),
    ("afro", "Afrobeat", &["afrobeat type beat", "afrobeats type beat"], &["afro latino type beat", "afrobeat en español type beat"]),
    ("bossa", "Bossa nova", &["bossa nova type beat"], &["bossa nova type beat"]),
];

/// En más búsquedas que esto ya es un artista grande.
const MAX_APARICIONES: u32 = 10;

/// Palabras que aparecen después de "type beat" y no son artistas.
const NO_ARTISTA: &[&str] = &[
    "free", "hard", "sad", "chill", "dark", "love", "summer", "winter", "emotional", "guitar", "piano", "fast", "slow",
    "smooth", "sexy", "vibe", "vibes", "type", "beat", "beats", "instrumental", "instrumentals", "freestyle", "hook",
    "with hook", "sample", "drill", "boom bap", "jazz", "jazzy", "lofi", "lo fi", "old school", "90s", "2000s", "80s",
    "bouncy", "happy", "melodic", "aggressive", "rage", "pluggnb", "plugg", "pop", "rnb", "r&b", "trap", "rap", "hip hop",
    "afro", "afrobeat", "afrobeats", "funk", "bossa", "bossa nova", "indie", "rock", "pop rock", "pop punk", "latin",
    "mexican", "spanish", "english", "acoustic", "upbeat", "uptempo", "ballad", "romantic", "romantico", "soul", "neo soul",
    "dancehall", "reggaeton", "corridos", "corrido", "tumbados", "dembow", "sierreno", "banda", "x", "ft", "feat",
    "remix", "slowed", "reverb", "sped up", "1 hour", "loop", "kit", "drum kit", "fl studio", "tutorial", "how to make",
    "prod", "producer", "new", "best", "top", "hits", "mix", "playlist", "song", "songs", "music", "cover", "live",
    "dark rnb", "alternative", "alt", "club", "party", "night", "late night", "underground", "sexy rnb", "deep",
];

/// Géneros que Alex no hace: si la sugerencia los nombra, se descarta.
pub(crate) const EXCLUIR: &[&str] = &["corrido", "tumbado", "reggaeton", "dembow", "sierreno", "banda", "norteno"];

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Candidato {
    pub name: String,
    /// En cuántas búsquedas distintas apareció: más = más demanda.
    pub apariciones: u32,
    /// Claves de género (rnb, trap…) desde las que apareció.
    pub generos: Vec<String>,
    pub fans: u64,
    pub deezer: String,
    pub foto: String,
    /// MX, US, … o vacío si MusicBrainz no lo sabe.
    pub country: String,
    pub opp: Option<Opportunity>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Descubiertos {
    pub candidatos: Vec<Candidato>,
    /// Nombres descartados desde Descubrir (sin acentos ni mayúsculas): no vuelven a aparecer.
    pub descartados: Vec<String>,
    pub buscado: u64,
    pub generos: Vec<String>,
    pub fans_min: u64,
    pub fans_max: u64,
    /// Deezer cuenta de menos en EE. UU.: ahí el máximo es más bajo.
    pub fans_max_us: u64,
    /// Países buscados (MX, US).
    pub paises: Vec<String>,
}

fn path(dir: &Path) -> PathBuf {
    dir.join("descubrir.json")
}

pub fn load(dir: &Path) -> Descubiertos {
    let mut d: Descubiertos = std::fs::read_to_string(path(dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    // Valores por defecto (y los de 4.4.0, que dejaban pasar artistas muy grandes)
    if d.fans_max == 0 || d.fans_max == 1_500_000 {
        d.fans_min = if d.fans_min == 0 { 20_000 } else { d.fans_min };
        d.fans_max = 300_000;
    }
    if d.fans_max_us == 0 {
        d.fans_max_us = 150_000;
    }
    if d.paises.is_empty() {
        d.paises = vec!["MX".into(), "US".into()];
    }
    d
}

pub fn save(dir: &Path, d: &Descubiertos) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::write(path(dir), serde_json::to_vec_pretty(d)?)?;
    Ok(())
}

pub(crate) fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("SubirBeat/4.4 ( https://alexgareis.com/pages/subir-beat )")
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap_or_default()
}

/// Sugerencias del autocompletado de YouTube para una búsqueda.
pub(crate) async fn sugerencias(http: &reqwest::Client, q: &str, pais: &str) -> Vec<String> {
    let hl = if pais == "MX" { "es" } else { "en" };
    let gl = if pais == "MX" { "MX" } else { "US" };
    let Ok(r) = http
        .get("https://suggestqueries.google.com/complete/search")
        .query(&[("client", "firefox"), ("ds", "yt"), ("q", q), ("hl", hl), ("gl", gl)])
        .send()
        .await
    else {
        return vec![];
    };
    let Ok(v) = r.json::<Value>().await else { return vec![] };
    v.get(1).and_then(|s| s.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

/// Nombres de artista que vienen después de la semilla: "rnb type beat brent faiyaz x sza" → [brent faiyaz, sza].
pub fn nombres_en(sugerencia: &str, semilla: &str) -> Vec<String> {
    let s = fold(sugerencia);
    if EXCLUIR.iter().any(|x| s.contains(x)) {
        return vec![];
    }
    let Some(resto) = s.strip_prefix(&fold(semilla)) else { return vec![] };
    let resto = resto.trim();
    let mut out = Vec::new();
    for parte in resto.split(" x ").flat_map(|p| p.split(" ft ")).flat_map(|p| p.split(" feat ")).flat_map(|p| p.split(" & ")) {
        // Se sacan años y relleno del final ("2026", "free", "type beat")
        let palabras: Vec<&str> = parte
            .split_whitespace()
            .filter(|w| !(w.len() == 4 && w.chars().all(|c| c.is_ascii_digit())))
            .collect();
        let mut n = palabras.join(" ");
        for sufijo in [" type beat", " type", " beat", " free", " instrumental"] {
            if let Some(x) = n.strip_suffix(sufijo) {
                n = x.to_string();
            }
        }
        let n = n.trim().trim_matches(|c: char| !c.is_alphanumeric()).to_string();
        if n.chars().count() < 2 || n.chars().all(|c| c.is_ascii_digit()) || NO_ARTISTA.contains(&n.as_str()) {
            continue;
        }
        // Más de 4 palabras ya no es un nombre
        if n.split_whitespace().count() > 4 {
            continue;
        }
        if !out.contains(&n) {
            out.push(n);
        }
    }
    out
}

/// ¿"<nombre> type" sugiere "<nombre> type beat"? Confirma que la gente lo busca así.
async fn se_busca(http: &reqwest::Client, nombre: &str, pais: &str) -> bool {
    let want = format!("{nombre} type beat");
    sugerencias(http, &format!("{nombre} type"), pais).await.iter().any(|x| fold(x).starts_with(&want))
}

/// Letras del nombre que se prueban para ver si es famoso: la mitad, entre 2 y el largo menos 1.
pub fn letras_fama(nombre: &str) -> usize {
    let n = nombre.chars().count();
    ((n + 1) / 2).clamp(2, n.saturating_sub(1).max(2))
}

/// ¿Es famoso? Si con la mitad de las letras de su nombre YouTube ya lo completa, es un artista grande.
async fn es_famoso(http: &reqwest::Client, nombre: &str, pais: &str) -> bool {
    let corto: String = nombre.chars().take(letras_fama(nombre)).collect();
    sugerencias(http, &corto, pais).await.iter().any(|x| {
        let f = fold(x);
        f == nombre || f.starts_with(&format!("{nombre} "))
    })
}

struct Deezer {
    name: String,
    fans: u64,
    link: String,
    foto: String,
}

/// El artista de Deezer con ese nombre exacto (sin acentos ni mayúsculas).
async fn deezer(http: &reqwest::Client, nombre: &str) -> Option<Deezer> {
    let v: Value = http.get("https://api.deezer.com/search/artist").query(&[("q", nombre), ("limit", "5")]).send().await.ok()?.json().await.ok()?;
    let items = v["data"].as_array()?;
    let f = fold(nombre);
    items
        .iter()
        .filter(|a| a["name"].as_str().map(|n| fold(n) == f).unwrap_or(false))
        .max_by_key(|a| a["nb_fan"].as_u64().unwrap_or(0))
        .map(|a| Deezer {
            name: a["name"].as_str().unwrap_or(nombre).to_string(),
            fans: a["nb_fan"].as_u64().unwrap_or(0),
            link: a["link"].as_str().unwrap_or("").to_string(),
            foto: a["picture_medium"].as_str().unwrap_or("").to_string(),
        })
}

/// País del artista en MusicBrainz (MX, US…), si lo encuentra con el nombre exacto.
async fn pais(http: &reqwest::Client, nombre: &str) -> String {
    let q = format!("artist:\"{}\"", nombre.replace('"', ""));
    let Ok(r) = http.get("https://musicbrainz.org/ws/2/artist/").query(&[("query", q.as_str()), ("fmt", "json"), ("limit", "3")]).send().await else {
        return String::new();
    };
    let Ok(v) = r.json::<Value>().await else { return String::new() };
    let f = fold(nombre);
    v["artists"]
        .as_array()
        .and_then(|a| {
            a.iter().find(|x| {
                x["score"].as_u64().unwrap_or(0) >= 90 && x["name"].as_str().map(|n| fold(n) == f).unwrap_or(false) && x["country"].is_string()
            })
        })
        .and_then(|x| x["country"].as_str())
        .unwrap_or("")
        .to_string()
}

/// Avance para la interfaz: fase (1 demanda, 2 tamaño, 3 país), hechos y total.
pub type Avance<'a> = &'a (dyn Fn(u8, usize, usize, &str) + Send + Sync);

/// Busca candidatos. `excluir` son los nombres (sin acentos) que ya están en el mapa o descartados.
pub struct Filtros<'a> {
    pub generos: &'a [String],
    pub paises: &'a [String],
    pub fans_min: u64,
    pub fans_max: u64,
}

pub async fn buscar(f: &Filtros<'_>, excluir: &[String], previos: &[Candidato], avance: Avance<'_>) -> Result<Vec<Candidato>> {
    let http = http();
    // 1) Demanda: autocompletado de cada semilla del país, sola y con cada letra
    let mut consultas: Vec<(String, String, String, String)> = Vec::new(); // (consulta, semilla, género, país)
    for (clave, _, us, mx) in GENEROS.iter().filter(|g| f.generos.iter().any(|x| x == g.0)) {
        for pais in f.paises {
            let semillas = if pais == "MX" { mx } else { us };
            for s in semillas.iter() {
                consultas.push((format!("{s} "), s.to_string(), clave.to_string(), pais.clone()));
                for c in 'a'..='z' {
                    consultas.push((format!("{s} {c}"), s.to_string(), clave.to_string(), pais.clone()));
                }
            }
        }
    }
    let total = consultas.len();
    let hechos = std::sync::atomic::AtomicUsize::new(0);
    let resultados: Vec<(Vec<String>, String, String)> = stream::iter(consultas)
        .map(|(q, semilla, genero, pais)| {
            let http = &http;
            let hechos = &hechos;
            async move {
                let s = sugerencias(http, &q, &pais).await;
                let n = hechos.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                if n % 10 == 0 || n == total {
                    avance(1, n, total, "Leyendo lo que la gente busca en YouTube");
                }
                tokio::time::sleep(Duration::from_millis(60)).await;
                (s.iter().flat_map(|x| nombres_en(x, &semilla)).collect::<Vec<_>>(), genero, pais)
            }
        })
        .buffer_unordered(4)
        .collect()
        .await;

    // nombre → (apariciones, géneros, país de las búsquedas donde apareció)
    let mut conteo: HashMap<String, (u32, Vec<String>, String)> = HashMap::new();
    for (nombres, genero, pais) in resultados {
        for n in nombres {
            let e = conteo.entry(n).or_insert((0, vec![], pais.clone()));
            e.0 += 1;
            if !e.1.contains(&genero) {
                e.1.push(genero.clone());
            }
        }
    }
    let mut nombres: Vec<(String, u32, Vec<String>, String)> = conteo
        .into_iter()
        .filter(|(n, (c, _, _))| !excluir.contains(n) && *c <= MAX_APARICIONES)
        .map(|(n, (c, g, p))| (n, c, g, p))
        .collect();
    nombres.sort_by(|a, b| b.1.cmp(&a.1));
    nombres.truncate(250);

    // Confirmar que se busca "<nombre> type beat" y sacar a los famosos
    let total = nombres.len();
    let hechos = std::sync::atomic::AtomicUsize::new(0);
    let confirmados: Vec<(String, u32, Vec<String>, String)> = stream::iter(nombres)
        .map(|(n, c, g, p)| {
            let http = &http;
            let hechos = &hechos;
            async move {
                let ok = se_busca(http, &n, &p).await && !es_famoso(http, &n, &p).await;
                let k = hechos.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                if k % 5 == 0 || k == total {
                    avance(1, k, total, "Confirmando la demanda y sacando a los famosos");
                }
                tokio::time::sleep(Duration::from_millis(60)).await;
                ok.then_some((n, c, g, p))
            }
        })
        .buffer_unordered(4)
        .filter_map(|x| async move { x })
        .collect()
        .await;

    // 2) Tamaño en Deezer (de a uno: Deezer permite unas 50 consultas cada 5 segundos)
    let mut out: Vec<Candidato> = Vec::new();
    let total = confirmados.len();
    for (i, (n, c, g, _)) in confirmados.into_iter().enumerate() {
        avance(2, i + 1, total, "Midiendo el tamaño en Deezer");
        if let Some(d) = deezer(&http, &n).await {
            let previo = previos.iter().find(|p| fold(&p.name) == fold(&d.name));
            out.push(Candidato {
                name: d.name,
                apariciones: c,
                generos: g,
                fans: d.fans,
                deezer: d.link,
                foto: d.foto,
                country: previo.map(|p| p.country.clone()).unwrap_or_default(),
                opp: previo.and_then(|p| p.opp.clone()),
            });
        }
        tokio::time::sleep(Duration::from_millis(130)).await;
    }

    // 3) País, solo de los que están en el rango (MusicBrainz pide una consulta por segundo)
    // (con el tope más alto: el de EE. UU. se aplica cuando se sabe el país)
    let en_rango: Vec<usize> = out.iter().enumerate().filter(|(_, c)| c.fans >= f.fans_min && c.fans <= f.fans_max && c.country.is_empty()).map(|(i, _)| i).collect();
    let total = en_rango.len();
    for (k, i) in en_rango.into_iter().enumerate() {
        avance(3, k + 1, total, "Buscando el país de cada uno");
        out[i].country = pais(&http, &out[i].name).await;
        tokio::time::sleep(Duration::from_millis(1100)).await;
    }

    // Solo los países elegidos (los de país desconocido quedan, la interfaz los muestra aparte)
    out.retain(|c| c.country.is_empty() || f.paises.contains(&c.country));
    out.sort_by(|a, b| b.apariciones.cmp(&a.apariciones).then(b.fans.cmp(&a.fans)));
    Ok(out)
}

#[cfg(test)]
mod pruebas {
    use super::{letras_fama, nombres_en};

    #[test]
    fn letras_para_la_fama() {
        assert_eq!(letras_fama("don toliver"), 6);
        assert_eq!(letras_fama("sza"), 2);
        assert_eq!(letras_fama("lil baby"), 4);
    }

    #[test]
    fn saca_artistas_de_las_sugerencias() {
        assert_eq!(nombres_en("rnb type beat brent faiyaz x sza", "rnb type beat"), vec!["brent faiyaz", "sza"]);
        assert_eq!(nombres_en("rnb type beat 2026", "rnb type beat"), Vec::<String>::new());
        assert_eq!(nombres_en("rnb type beat free", "rnb type beat"), Vec::<String>::new());
        assert_eq!(nombres_en("trap type beat Peso Pluma corridos", "trap type beat"), Vec::<String>::new());
        assert_eq!(nombres_en("pop type beat Olivia Rodrigo 2026", "pop type beat"), vec!["olivia rodrigo"]);
        assert_eq!(nombres_en("otra cosa", "pop type beat"), Vec::<String>::new());
    }
}
