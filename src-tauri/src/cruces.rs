//! Explorar cruces: variantes de "<artista> type beat" que la gente busca de verdad.
//!
//! Se sondea el autocompletado de YouTube (gratis, no gasta cuota) con cuatro formas de escribir el
//! nombre: "<artista> x", "free <artista>", "<artista> type beat" y "<artista> type beat x". Lo que
//! aparece junto al artista es un "cruce": otro artista, un álbum, un género o un instrumento.
//! Después se confirma que la gente lo busque como "type beat" y se ordena por demanda en tres niveles.
//! La competencia (que sí gasta cuota) se mide aparte, solo de los que elija Alex.

use crate::artists::fold;
use crate::descubrir::{http, sugerencias, EXCLUIR};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

/// Cuántos cruces dudosos se confirman con una consulta más, por país (para no bombardear a YouTube).
const MAX_CONFIRMACIONES: usize = 12;
/// Pausa entre consultas al autocompletado.
const PAUSA_MS: u64 = 220;

/// Un término que la gente busca junto al artista.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Cruce {
    /// Cómo se mide: "justin bieber x sza" (se le suma " type beat").
    pub texto: String,
    /// Lo que se suma al artista: "sza", "swag", "indie rock".
    pub cruce: String,
    /// En cuántos sondeos (entre las formas de escribirlo y los países) apareció.
    pub apariciones: u32,
    /// Mejor posición en las sugerencias (1 = la primera).
    pub mejor_pos: u32,
    /// Países en los que apareció: US, MX.
    pub paises: Vec<String>,
    /// Demanda relativa: 3 alta, 2 media, 1 baja. Es popularidad en el autocompletado, no búsquedas por mes.
    pub nivel: u8,
}

/// Palabras que, solas, no son un cruce.
const RUIDO: &[&str] = &[
    "free", "beat", "beats", "type", "instrumental", "instrumentals", "lyrics", "letra", "song", "songs", "cancion",
    "video", "official", "audio", "remix", "download", "descargar", "karaoke", "cover", "music", "x", "ft", "feat",
];

/// Colas que se le sacan al final de una sugerencia: "… type beat", "… free".
const COLAS: &[&str] = &[" type beat", " typebeat", " type", " beats", " beat", " instrumental", " free"];

fn es_anio(w: &str) -> bool {
    w.len() == 4 && w.chars().all(|c| c.is_ascii_digit()) && (w.starts_with("20") || w.starts_with("19"))
}

/// Normaliza una sugerencia: minúsculas sin acentos, sin años, sin "free" al principio y sin colas.
fn limpiar(s: &str) -> String {
    let f = fold(s);
    let palabras: Vec<&str> = f.split_whitespace().filter(|w| !es_anio(w)).collect();
    let mut t = palabras.join(" ");
    // "type beat" en el medio ("a type beat x b type beat") se pliega a "a x b".
    for medio in [" type beat x ", " typebeat x ", " type x ", " beat x "] {
        t = t.replace(medio, " x ");
    }
    while let Some(r) = t.strip_prefix("free ") {
        t = r.to_string();
    }
    t.trim().to_string()
}

fn sin_colas(s: &str) -> String {
    let mut t = s.trim().to_string();
    loop {
        let antes = t.clone();
        for c in COLAS {
            if let Some(r) = t.strip_suffix(c) {
                t = r.trim_end().to_string();
            }
        }
        if t == "type beat" || t == "type" || t == "beat" || t == "free" {
            t.clear();
        }
        if t == antes {
            return t;
        }
    }
}

/// Posición de `a` en `s` como palabras completas.
fn buscar_palabras(s: &str, a: &str) -> Option<usize> {
    let mut desde = 0;
    while let Some(i) = s[desde..].find(a) {
        let ini = desde + i;
        let fin = ini + a.len();
        let antes_ok = ini == 0 || s[..ini].ends_with(' ');
        let despues_ok = fin == s.len() || s[fin..].starts_with(' ');
        if antes_ok && despues_ok {
            return Some(ini);
        }
        desde = ini + 1;
        if desde >= s.len() {
            return None;
        }
    }
    None
}

fn cruce_valido(c: &str, max_palabras: usize) -> bool {
    let n = c.split_whitespace().count();
    if c.chars().count() < 2 || n == 0 || n > max_palabras {
        return false;
    }
    if c.split_whitespace().all(|w| RUIDO.contains(&w) || es_anio(w) || w.chars().all(|ch| ch.is_ascii_digit())) {
        return false;
    }
    !EXCLUIR.iter().any(|x| c.contains(x))
}

/// Saca el cruce de una sugerencia. Devuelve (texto a medir, cruce, la sugerencia ya decía "type beat").
///
/// "free justin bieber type beat x pop type beat" → ("justin bieber x pop", "pop", true)
/// "free sza x justin bieber type beat"          → ("sza x justin bieber", "sza", true)
/// "free justin bieber swag type beat"           → ("justin bieber swag", "swag", true)
/// "free fire x justin bieber"                   → ("fire x justin bieber", "fire", false): queda por confirmar
pub fn extraer(sugerencia: &str, artista: &str) -> Option<(String, String, bool)> {
    let a = fold(artista).split_whitespace().collect::<Vec<_>>().join(" ");
    if a.is_empty() {
        return None;
    }
    let con_tb = fold(sugerencia).contains("type beat") || fold(sugerencia).contains("typebeat");
    let s = limpiar(sugerencia);
    let ini = buscar_palabras(&s, &a)?;
    let pre = s[..ini].trim().to_string();
    let mut suf = sin_colas(&s[ini + a.len()..]);
    // "artista type beat r&b type beat": el "type beat" pegado al artista no es parte del cruce.
    for cab in ["type beat ", "typebeat ", "type "] {
        if let Some(r) = suf.strip_prefix(cab) {
            suf = r.trim().to_string();
            break;
        }
    }

    let pre_x = pre.strip_suffix(" x").map(|p| p.trim().to_string()).or_else(|| (pre == "x").then(String::new));
    let suf_x = suf.strip_prefix("x ").map(|p| p.trim().to_string());

    let (texto, cruce) = match (pre.is_empty(), suf.is_empty()) {
        (true, true) => return None,
        (true, false) => match suf_x {
            Some(c) => (format!("{a} x {c}"), c),
            None => (format!("{a} {suf}"), suf.clone()),
        },
        (false, true) => match pre_x {
            Some(c) => (format!("{c} x {a}"), c),
            None => (format!("{pre} {a}"), pre.clone()),
        },
        (false, false) => match (pre_x, suf_x) {
            (Some(p), Some(c)) => (format!("{p} x {a} x {c}"), format!("{p} x {c}")),
            _ => return None,
        },
    };
    // Sin "x" son una o dos palabras ("swag", "indie rock"); con "x" puede ser un nombre más largo.
    let max = if texto.contains(" x ") { 4 } else { 3 };
    if !cruce_valido(&cruce, max) {
        return None;
    }
    Some((texto, cruce, con_tb))
}

/// Demanda en tres niveles según en cuántos sondeos apareció.
pub fn nivel(apariciones: u32) -> u8 {
    match apariciones {
        0 | 1 => 1,
        2 => 2,
        _ => 3,
    }
}

/// Mejor demanda primero; a igual nivel, mejor posición y más apariciones.
pub fn ordenar(lista: &mut [Cruce]) {
    lista.sort_by(|a, b| {
        b.nivel
            .cmp(&a.nivel)
            .then(a.mejor_pos.cmp(&b.mejor_pos))
            .then(b.apariciones.cmp(&a.apariciones))
            .then(a.texto.cmp(&b.texto))
    });
}

/// Los cuatro sondeos para un artista.
pub fn sondeos(artista: &str) -> [String; 4] {
    let a = fold(artista).split_whitespace().collect::<Vec<_>>().join(" ");
    [format!("{a} x"), format!("free {a}"), format!("{a} type beat"), format!("{a} type beat x")]
}

#[derive(Default)]
struct Acum {
    cruce: String,
    apariciones: u32,
    mejor_pos: u32,
    paises: Vec<String>,
    /// La sugerencia ya decía "type beat" en alguna aparición.
    confirmado: bool,
}

/// Explora los cruces de un artista en los países pedidos (US, MX). No gasta cuota.
pub async fn explorar(artista: &str, paises: &[String]) -> Vec<Cruce> {
    let cliente = http();
    let a = fold(artista).split_whitespace().collect::<Vec<_>>().join(" ");
    let mut acum: HashMap<String, Acum> = HashMap::new();

    for pais in paises {
        for q in sondeos(artista) {
            let lista = sugerencias(&cliente, &q, pais).await;
            tokio::time::sleep(Duration::from_millis(PAUSA_MS)).await;
            for (i, sug) in lista.iter().enumerate() {
                let Some((texto, cruce, con_tb)) = extraer(sug, &a) else { continue };
                let e = acum.entry(texto).or_default();
                e.cruce = cruce;
                e.apariciones += 1;
                e.mejor_pos = if e.mejor_pos == 0 { i as u32 + 1 } else { e.mejor_pos.min(i as u32 + 1) };
                if !e.paises.contains(pais) {
                    e.paises.push(pais.clone());
                }
                e.confirmado |= con_tb;
            }
        }
        // Los que ninguna sugerencia mostró como "type beat" se confirman con una consulta más.
        let mut dudosos: Vec<(String, u32)> =
            acum.iter().filter(|(_, e)| !e.confirmado && e.paises.contains(pais)).map(|(t, e)| (t.clone(), e.apariciones)).collect();
        dudosos.sort_by(|x, y| y.1.cmp(&x.1).then(x.0.cmp(&y.0)));
        for (texto, _) in dudosos.into_iter().take(MAX_CONFIRMACIONES) {
            let lista = sugerencias(&cliente, &format!("{texto} type"), pais).await;
            tokio::time::sleep(Duration::from_millis(PAUSA_MS)).await;
            let quiere = format!("{texto} type beat");
            if let Some(pos) = lista.iter().position(|x| fold(x).starts_with(&quiere)) {
                if let Some(e) = acum.get_mut(&texto) {
                    e.confirmado = true;
                    e.apariciones += 1;
                    e.mejor_pos = e.mejor_pos.min(pos as u32 + 1).max(1);
                }
            }
        }
    }

    let mut out: Vec<Cruce> = acum
        .into_iter()
        .filter(|(_, e)| e.confirmado)
        .map(|(texto, e)| Cruce { texto, cruce: e.cruce, apariciones: e.apariciones, mejor_pos: e.mejor_pos, paises: e.paises, nivel: nivel(e.apariciones) })
        .collect();
    ordenar(&mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn x(s: &str) -> Option<(String, String, bool)> {
        extraer(s, "justin bieber")
    }
    fn t(texto: &str, cruce: &str, tb: bool) -> Option<(String, String, bool)> {
        Some((texto.into(), cruce.into(), tb))
    }

    #[test]
    fn saca_el_cruce_de_las_sugerencias_reales() {
        assert_eq!(x("free justin bieber type beat x pop type beat"), t("justin bieber x pop", "pop", true));
        assert_eq!(x("free justin bieber swag type beat"), t("justin bieber swag", "swag", true));
        assert_eq!(x("free justin bieber pop type beat"), t("justin bieber pop", "pop", true));
        assert_eq!(x("free sza x justin bieber type beat"), t("sza x justin bieber", "sza", true));
        assert_eq!(x("justin bieber hyperpop type beat"), t("justin bieber hyperpop", "hyperpop", true));
        assert_eq!(x("justin bieber x ariana grande"), t("justin bieber x ariana grande", "ariana grande", false));
        assert_eq!(x("free fire x justin bieber"), t("fire x justin bieber", "fire", false));
        assert_eq!(x("justin bieber type beat r&b type beat"), t("justin bieber r&b", "r&b", true));
        assert_eq!(x("justin bieber type beat pop type beat"), t("justin bieber pop", "pop", true));
        assert_eq!(x("free justin bieber type beat pop"), t("justin bieber pop", "pop", true));
    }

    #[test]
    fn descarta_lo_que_no_es_un_cruce() {
        assert_eq!(x("free justin bieber type beat"), None);
        assert_eq!(x("free justin bieber type"), None);
        assert_eq!(x("free justin bieber beat"), None);
        assert_eq!(x("justin bieber type beat 2026"), None);
        assert_eq!(x("free fire justin bieber lobby song"), None);
        assert_eq!(x("free fire x justin bieber cancion"), None);
        assert_eq!(x("justin bieber free fire sub español"), None);
        assert_eq!(x("justin bieber x corrido type beat"), None);
        assert_eq!(x("justin bieber lyrics"), None);
        assert_eq!(x("otro artista type beat"), None);
    }

    #[test]
    fn artista_con_x_en_el_nombre_y_acentos() {
        let r = extraer("free nsqk x pillgrim type beat x sza type beat", "NSQK x PILLGRIM");
        assert_eq!(r, t("nsqk x pillgrim x sza", "sza", true));
        let r = extraer("Free Rosalía x Bad Bunny Type Beat", "rosalia");
        assert_eq!(r, t("rosalia x bad bunny", "bad bunny", true));
    }

    #[test]
    fn niveles_y_orden() {
        assert_eq!((nivel(1), nivel(2), nivel(3), nivel(8)), (1, 2, 3, 3));
        let c = |texto: &str, ap: u32, pos: u32| Cruce { texto: texto.into(), apariciones: ap, mejor_pos: pos, nivel: nivel(ap), ..Default::default() };
        let mut l = vec![c("a", 1, 1), c("b", 3, 5), c("c", 3, 2), c("d", 2, 1)];
        ordenar(&mut l);
        assert_eq!(l.iter().map(|x| x.texto.as_str()).collect::<Vec<_>>(), vec!["c", "b", "d", "a"]);
    }

    #[test]
    fn los_cuatro_sondeos() {
        assert_eq!(
            sondeos("Justin Bieber"),
            ["justin bieber x", "free justin bieber", "justin bieber type beat", "justin bieber type beat x"]
        );
    }
}
