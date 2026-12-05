//! Cuota de búsquedas de YouTube: 10.000 unidades por día que se renuevan a medianoche de California.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const CUOTA_DIARIA: u32 = 10_000;
/// Una medición gasta dos search.list (100 unidades cada una) más las consultas de videos y canales.
pub const COSTO_MEDICION: u32 = 202;
/// La medición liviana de Descubrir: una sola búsqueda más videos y canales.
pub const COSTO_LIGERA: u32 = 102;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Cuota {
    pub usadas: u32,
    /// Día de California al que corresponde el conteo: AAAA-MM-DD.
    pub dia: String,
}

#[derive(Serialize)]
pub struct Estado {
    pub usadas: u32,
    pub restantes: u32,
    pub total: u32,
    pub costo: u32,
    /// Cuántas mediciones entran con lo que queda.
    pub mediciones: u32,
    /// Segundo desde 1970 en que se renueva.
    pub renueva: u64,
}

fn path(dir: &Path) -> PathBuf {
    dir.join("cuota.json")
}

fn load(dir: &Path) -> Cuota {
    std::fs::read_to_string(path(dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save(dir: &Path, c: &Cuota) {
    if let Ok(t) = serde_json::to_vec_pretty(c) {
        let _ = std::fs::write(path(dir), t);
    }
}

// ---------- fechas ----------

/// Días desde 1970 de una fecha civil (algoritmo de Howard Hinnant).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Día del mes del n-ésimo domingo.
fn domingo(y: i64, m: i64, n: i64) -> i64 {
    let primero = days_from_civil(y, m, 1);
    let dia_semana = (primero + 4).rem_euclid(7); // el 1 de enero de 1970 fue jueves
    let primer_domingo = 1 + (7 - dia_semana) % 7;
    primer_domingo + (n - 1) * 7
}

/// California adelanta la hora el segundo domingo de marzo a las 2 y la atrasa el primer domingo de noviembre.
fn inicio_dst(y: i64) -> i64 {
    days_from_civil(y, 3, domingo(y, 3, 2)) * 86400 + 10 * 3600
}

fn fin_dst(y: i64) -> i64 {
    days_from_civil(y, 11, domingo(y, 11, 1)) * 86400 + 9 * 3600
}

fn en_dst(secs: i64) -> bool {
    let (y, _, _) = civil_from_days(secs.div_euclid(86400));
    secs >= inicio_dst(y) && secs < fin_dst(y)
}

/// Horas de diferencia con UTC en California: -7 en verano, -8 en invierno.
fn offset(secs: i64) -> i64 {
    if en_dst(secs) {
        -7
    } else {
        -8
    }
}

/// Día de California (AAAA-MM-DD).
pub fn dia(secs: i64) -> String {
    let (y, m, d) = civil_from_days((secs + offset(secs) * 3600).div_euclid(86400));
    format!("{y:04}-{m:02}-{d:02}")
}

/// Segundo en que se renueva: la próxima medianoche de California.
pub fn renueva(secs: i64) -> i64 {
    let local = secs + offset(secs) * 3600;
    let inicio = (local.div_euclid(86400) + 1) * 86400;
    // El huso puede cambiar entre ahora y esa medianoche, así que se corrige con el de destino.
    let candidato = inicio - offset(secs) * 3600;
    inicio - offset(candidato) * 3600
}

// ---------- conteo ----------

/// Estado de hoy; si cambió el día de California, arranca de cero.
pub fn estado(dir: &Path, now: u64) -> Estado {
    let now = now as i64;
    let hoy = dia(now);
    let mut c = load(dir);
    if c.dia != hoy {
        c = Cuota { usadas: 0, dia: hoy };
        save(dir, &c);
    }
    let usadas = c.usadas.min(CUOTA_DIARIA);
    let restantes = CUOTA_DIARIA - usadas;
    Estado {
        usadas,
        restantes,
        total: CUOTA_DIARIA,
        costo: COSTO_MEDICION,
        mediciones: restantes / COSTO_MEDICION,
        renueva: renueva(now) as u64,
    }
}

/// Suma lo que gastó una medición.
pub fn gastar(dir: &Path, now: u64, unidades: u32) {
    let now = now as i64;
    let hoy = dia(now);
    let mut c = load(dir);
    if c.dia != hoy {
        c.usadas = 0;
        c.dia = hoy;
    }
    c.usadas = (c.usadas + unidades).min(CUOTA_DIARIA);
    save(dir, &c);
}

/// YouTube dijo que no hay más cuota: lo que queda es cero.
pub fn agotar(dir: &Path, now: u64) {
    let now = now as i64;
    save(dir, &Cuota { usadas: CUOTA_DIARIA, dia: dia(now) });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn se_renueva_a_medianoche_de_california() {
        assert_eq!(dia(1_796_320_800), "2026-12-03");
        assert_eq!(renueva(1_796_320_800), 1_796_371_200); // invierno: 05:00 en Buenos Aires
        assert_eq!(renueva(1_784_138_400), 1_784_185_200); // verano: 04:00 en Buenos Aires
        assert_eq!(renueva(1_772_956_800), 1_773_039_600); // el día que adelanta la hora
        assert_eq!(renueva(1_793_563_200), 1_793_606_400); // el día que la atrasa
    }

    #[test]
    fn cuenta_por_dia() {
        let dir = std::env::temp_dir().join(format!("cuota-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let now = 1_796_320_800;
        let e = estado(&dir, now);
        assert_eq!(e.usadas, 0);
        assert_eq!(e.mediciones, CUOTA_DIARIA / COSTO_MEDICION);
        gastar(&dir, now, COSTO_MEDICION * 3);
        assert_eq!(estado(&dir, now).usadas, 606);
        assert_eq!(estado(&dir, now).mediciones, (CUOTA_DIARIA - 606) / COSTO_MEDICION);
        // Al día siguiente vuelve a cero.
        assert_eq!(estado(&dir, now + 86_400).usadas, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
