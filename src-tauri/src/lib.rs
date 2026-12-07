mod analysis;
mod config;
mod cuota;
mod job;
mod media;
mod naming;
mod r2;
mod onda;
mod tienda;
mod youtube;
mod artists;
mod descubrir;
mod cruces;

use config::Settings;
use job::{BeatInput, Job};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn config_dir(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn data_dir(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."))
}

#[derive(Serialize)]
struct SettingsView {
    settings: Settings,
    has_tienda: bool,
    /// La clave de la tienda se toma de la app beatstore.
    tienda_de_beatstore: bool,
    has_r2_secret: bool,
    has_yt_secret: bool,
    has_notion: bool,
    has_yt_key: bool,
    yt_connected: bool,
    version: String,
}

/// Guarda una copia de la miniatura de YouTube (1280×720, con las franjas negras) donde elija el usuario.
#[tauri::command]
fn guardar_miniatura(origen: String, destino: String) -> Result<(), String> {
    let o = std::path::Path::new(&origen);
    let ext = o.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !matches!(ext.as_str(), "jpg" | "jpeg" | "png") || !o.is_file() {
        return Err("No encuentro la miniatura de este beat.".into());
    }
    let mut d = std::path::PathBuf::from(&destino);
    if d.extension().is_none() {
        d.set_extension(&ext);
    }
    std::fs::copy(o, &d).map_err(|e| format!("No se pudo guardar la miniatura: {e}"))?;
    Ok(())
}

#[tauri::command]
fn get_settings(app: AppHandle) -> SettingsView {
    SettingsView {
        settings: config::load(&config_dir(&app)),
        has_tienda: config::clave_tienda().is_some(),
        tienda_de_beatstore: config::clave_tienda_de_beatstore(),
        has_r2_secret: config::get_secret(config::SECRET_R2).is_some(),
        has_yt_secret: config::get_secret(config::SECRET_YT_CLIENT).is_some(),
        has_notion: config::get_secret(config::SECRET_NOTION).is_some(),
        has_yt_key: config::get_secret(config::SECRET_YT_KEY).is_some(),
        yt_connected: youtube::is_connected(),
        version: app.package_info().version.to_string(),
    }
}

#[tauri::command]
fn save_settings(
    app: AppHandle,
    settings: Settings,
    tienda_secret: Option<String>,
    r2_secret: Option<String>,
    yt_secret: Option<String>,
    notion_secret: Option<String>,
    yt_key: Option<String>,
) -> Res<()> {
    config::save(&config_dir(&app), &settings).map_err(err)?;
    if let Some(s) = tienda_secret.filter(|s| !s.is_empty()) {
        config::set_secret(config::SECRET_TIENDA, s.trim()).map_err(err)?;
    }
    if let Some(s) = r2_secret.filter(|s| !s.is_empty()) {
        config::set_secret(config::SECRET_R2, s.trim()).map_err(err)?;
    }
    if let Some(s) = yt_secret.filter(|s| !s.is_empty()) {
        config::set_secret(config::SECRET_YT_CLIENT, s.trim()).map_err(err)?;
    }
    if let Some(s) = notion_secret.filter(|s| !s.is_empty()) {
        config::set_secret(config::SECRET_NOTION, s.trim()).map_err(err)?;
    }
    if let Some(s) = yt_key.filter(|s| !s.is_empty()) {
        config::set_secret(config::SECRET_YT_KEY, s.trim()).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
async fn yt_connect(app: AppHandle) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    let s = config::load(&config_dir(&app));
    let a = app.clone();
    youtube::connect(&s.yt_client_id, move |url| {
        a.opener().open_url(url, None::<&str>).map_err(|e| anyhow::anyhow!("No se pudo abrir el navegador: {e}"))
    })
    .await
    .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn yt_disconnect(app: AppHandle) -> Res<()> {
    youtube::disconnect().await.map_err(err)?;
    let c = config_dir(&app);
    let mut s = config::load(&c);
    s.yt_channel.clear();
    config::save(&c, &s).map_err(err)
}

/// Sube a YouTube un beat que quedó para subir a mano (por ejemplo, de antes de conectar el canal).
#[tauri::command]
fn upload_youtube(app: AppHandle, handle: String) -> Res<()> {
    if !youtube::is_connected() {
        return Err("Primero conectá YouTube en Ajustes".into());
    }
    let mut j = job::load_job(&data_dir(&app), &handle).ok_or("No se encontró el trabajo")?;
    if j.running {
        return Err("Ese beat se está subiendo".into());
    }
    if let Some(st) = j.steps.get_mut("youtube") {
        *st = job::StepState { status: "pendiente".into(), ..Default::default() };
    }
    spawn(app, j);
    Ok(())
}

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    notes: String,
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Res<Option<UpdateInfo>> {
    use tauri_plugin_updater::UpdaterExt;
    let u = app.updater().map_err(err)?.check().await.map_err(|e| format!("No se pudo buscar actualizaciones: {e}"))?;
    Ok(u.map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone().unwrap_or_default() }))
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Res<()> {
    use tauri::Emitter;
    use tauri_plugin_updater::UpdaterExt;
    let data = data_dir(&app);
    if job::list_jobs(&data).iter().any(|j| j.running) {
        return Err("Hay un beat subiéndose. Esperá a que termine para actualizar.".into());
    }
    let u = app
        .updater()
        .map_err(err)?
        .check()
        .await
        .map_err(err)?
        .ok_or("Ya tenés la última versión")?;
    let a = app.clone();
    let mut got = 0usize;
    u.download_and_install(
        move |chunk, total| {
            got += chunk;
            let p = total.map(|t| got as f64 / t.max(1) as f64).unwrap_or(0.0);
            let _ = a.emit("actualizacion", p);
        },
        || {},
    )
    .await
    .map_err(|e| format!("No se pudo instalar la actualización: {e}"))?;
    app.restart();
}

#[derive(Serialize)]
struct Check {
    ok: bool,
    detail: String,
}

#[derive(Serialize)]
struct Checks {
    tienda: Check,
    r2: Check,
    ffmpeg: Check,
}

#[tauri::command]
async fn test_connections(app: AppHandle) -> Checks {
    let s = config::load(&config_dir(&app));
    let http = reqwest::Client::new();

    let tienda = match tienda::Tienda::new(&s.store_url, config::clave_tienda(), http.clone()) {
        Ok(t) => match t.probar().await {
            Ok(()) => Check {
                ok: true,
                detail: format!(
                    "Conectado a {}{}",
                    s.store_url.trim_start_matches("https://").trim_end_matches('/'),
                    if config::clave_tienda_de_beatstore() { " (con la clave de la app beatstore)" } else { "" }
                ),
            },
            Err(e) => Check { ok: false, detail: format!("{e:#}") },
        },
        Err(e) => Check { ok: false, detail: e.to_string() },
    };

    let r2 = match r2::R2::new(
        &s.r2_account_id,
        &s.r2_access_key_id,
        &config::get_secret(config::SECRET_R2).unwrap_or_default(),
        &s.r2_bucket,
        http,
    ) {
        Ok(b) => match b.head_size("__prueba_de_conexion__").await {
            Ok(_) => Check { ok: true, detail: format!("Acceso a {}", s.r2_bucket) },
            Err(e) => Check { ok: false, detail: format!("{e:#}") },
        },
        Err(e) => Check { ok: false, detail: e.to_string() },
    };

    let ffmpeg = match tokio::process::Command::new(media::ffmpeg_path()).arg("-version").output().await {
        Ok(o) if o.status.success() => Check { ok: true, detail: "ffmpeg listo".into() },
        _ => Check { ok: false, detail: "No se encontró ffmpeg".into() },
    };

    Checks { tienda, r2, ffmpeg }
}

#[tauri::command]
fn validate_input(input: BeatInput) -> Res<String> {
    job::validate_new(&input).map_err(err)?;
    Ok(naming::handle(&input.name))
}

#[derive(Serialize)]
struct Preview {
    handle: String,
    folder: String,
    mp3: String,
    premium: String,
    exclusiva: String,
    title: String,
    description: String,
    tags: String,
    product_url: String,
}

/// Vista previa de nombres y título mientras se completa el formulario.
#[tauri::command]
fn preview(app: AppHandle, input: BeatInput) -> Preview {
    let s = config::load(&config_dir(&app));
    let n = naming::names(&input.name, input.bpm, &input.key);
    let handle = job::slug_de(&input);
    let product_url = format!("{}/beats/{}", s.store_url.trim_end_matches('/'), handle);
    let store = s.store_url.trim_end_matches('/');
    let mut input = input;
    if input.price_premium.is_empty() {
        input.price_premium = s.price_premium.clone();
        input.price_exclusiva = s.price_exclusiva.clone();
    }
    Preview {
        folder: n.folder,
        mp3: n.mp3,
        premium: n.premium,
        exclusiva: n.exclusiva,
        title: job::title_for(&s, &input, &product_url, store),
        description: job::fill(&s.yt_description, &input, &product_url, store),
        tags: job::clean_tags(&job::fill(&s.yt_tags, &input, &product_url, store)),
        product_url,
        handle,
    }
}

// ---------- Mapa de artistas ----------

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

#[tauri::command]
fn artists_get(app: AppHandle) -> artists::Store {
    artists::load(&data_dir(&app))
}

/// Crea o actualiza un artista. Sin id, se crea uno nuevo.
#[tauri::command]
fn artist_save(app: AppHandle, mut artist: artists::Artist) -> Res<artists::Store> {
    let dir = data_dir(&app);
    let mut s = artists::load(&dir);
    artist.name = artist.name.trim().to_string();
    if artist.name.is_empty() {
        return Err("Escribí el nombre del artista".into());
    }
    artist.new = false;
    if artist.id.is_empty() {
        let id = artists::slug(&artist.name);
        if s.artists.iter().any(|a| a.id == id) {
            return Err(format!("{} ya está en el mapa", artist.name));
        }
        artist.id = id;
        // Si estaba entre los descartados, deja de estarlo.
        s.discarded.retain(|a| a.id != artist.id);
        s.artists.insert(0, artist);
    } else {
        let a = artists::find_mut(&mut s, &artist.id).map_err(err)?;
        let opp = a.opp.clone();
        let (r, rmx, rus) = (a.requests, a.requests_mx, a.requests_us);
        // Si cambió el nombre, la medición vieja ya no corresponde.
        let renamed = artists::fold(&a.name) != artists::fold(&artist.name);
        *a = artist;
        a.opp = if renamed { None } else { opp };
        a.requests = r;
        a.requests_mx = rmx;
        a.requests_us = rus;
    }
    artists::save(&dir, &s).map_err(err)?;
    Ok(s)
}

/// Saca un artista del mapa. Queda en "Descartados" para que Notion no lo vuelva a sumar.
#[tauri::command]
fn artist_remove(app: AppHandle, id: String) -> Res<artists::Store> {
    let dir = data_dir(&app);
    let mut s = artists::load(&dir);
    let i = s.artists.iter().position(|a| a.id == id).ok_or("No se encontró ese artista")?;
    let a = s.artists.remove(i);
    s.discarded.insert(0, a);
    artists::save(&dir, &s).map_err(err)?;
    Ok(s)
}

#[tauri::command]
fn artist_restore(app: AppHandle, id: String) -> Res<artists::Store> {
    let dir = data_dir(&app);
    let mut s = artists::load(&dir);
    let i = s.discarded.iter().position(|a| a.id == id).ok_or("No se encontró ese artista")?;
    let a = s.discarded.remove(i);
    s.artists.insert(0, a);
    artists::save(&dir, &s).map_err(err)?;
    Ok(s)
}

/// Marca o desmarca un artista como favorito.
#[tauri::command]
fn artist_fav(app: AppHandle, id: String, fav: bool) -> Res<artists::Store> {
    let dir = data_dir(&app);
    let mut s = artists::load(&dir);
    let a = artists::find_mut(&mut s, &id).map_err(err)?;
    a.fav = fav;
    artists::save(&dir, &s).map_err(err)?;
    Ok(s)
}

/// Lee los pedidos de Notion y los cruza con el mapa.
#[tauri::command]
async fn artists_sync(app: AppHandle) -> Res<artists::Store> {
    let settings = config::load(&config_dir(&app));
    let token = config::get_secret(config::SECRET_NOTION).ok_or("Falta la clave de Notion en Ajustes")?;
    let reqs = artists::fetch_requests(&token, &settings.notion_db_id).await.map_err(|e| format!("{e:#}"))?;
    let dir = data_dir(&app);
    let mut s = artists::load(&dir);
    artists::apply_requests(&mut s, &reqs, now_secs());
    artists::save(&dir, &s).map_err(err)?;
    Ok(s)
}

/// Mide la oportunidad de los artistas pedidos (o de todos los que tengan más de 14 días sin medir).
/// Avisa cada resultado con el evento "oportunidad" y se detiene si se termina la cuota.
#[tauri::command]
async fn artists_measure(app: AppHandle, ids: Vec<String>) -> Res<String> {
    use tauri::Emitter;
    let key = config::get_secret(config::SECRET_YT_KEY).ok_or("Falta la clave de búsqueda de YouTube en Ajustes")?;
    let dir = data_dir(&app);
    let now = now_secs();
    let todo: Vec<(String, String)> = {
        let s = artists::load(&dir);
        s.artists
            .iter()
            .filter(|a| if ids.is_empty() { a.opp.as_ref().map(|o| now - o.measured > 14 * 86400).unwrap_or(true) } else { ids.contains(&a.id) })
            .map(|a| (a.id.clone(), a.name.clone()))
            .collect()
    };
    let mut done = 0;
    for (id, name) in &todo {
        match artists::measure(&key, name, now).await {
            Ok(o) => {
                let mut s = artists::load(&dir);
                if let Ok(a) = artists::find_mut(&mut s, id) {
                    a.opp = Some(o.clone());
                }
                artists::save(&dir, &s).map_err(err)?;
                cuota::gastar(&dir, now_secs(), cuota::COSTO_MEDICION);
                let _ = app.emit("oportunidad", serde_json::json!({ "id": id, "opp": o }));
                done += 1;
            }
            Err(e) => {
                let m = format!("{e:#}");
                if m.starts_with("CUOTA") {
                    cuota::agotar(&dir, now_secs());
                    return Ok(format!("Medidos {done} de {}. {}", todo.len(), m.trim_start_matches("CUOTA: ")));
                }
                return Err(format!("{name}: {m}"));
            }
        }
    }
    Ok(if todo.is_empty() { "Todos estaban medidos hace menos de 14 días".into() } else { format!("Medidos {done} artistas") })
}

/// Oportunidad de un nombre escrito en el formulario: usa la medición guardada si es reciente.
#[tauri::command]
async fn artist_opportunity(app: AppHandle, name: String) -> Res<artists::Opportunity> {
    let dir = data_dir(&app);
    let now = now_secs();
    let s = artists::load(&dir);
    let f = artists::fold(name.trim());
    let found = s.artists.iter().find(|a| artists::fold(&a.name) == f || a.aliases.iter().any(|x| artists::fold(x) == f)).cloned();
    if let Some(o) = found.as_ref().and_then(|a| a.opp.clone()).filter(|o| now - o.measured <= 14 * 86400) {
        return Ok(o);
    }
    let key = config::get_secret(config::SECRET_YT_KEY).ok_or("Falta la clave de búsqueda de YouTube en Ajustes")?;
    let o = match artists::measure(&key, name.trim(), now).await {
        Ok(o) => o,
        Err(e) => {
            let m = format!("{e:#}");
            if m.starts_with("CUOTA") {
                cuota::agotar(&dir, now_secs());
            }
            return Err(m.trim_start_matches("CUOTA: ").to_string());
        }
    };
    cuota::gastar(&dir, now_secs(), cuota::COSTO_MEDICION);
    if let Some(a) = found {
        let mut s = artists::load(&dir);
        if let Ok(x) = artists::find_mut(&mut s, &a.id) {
            x.opp = Some(o.clone());
        }
        let _ = artists::save(&dir, &s);
    }
    Ok(o)
}

// ---------- Explorar cruces ----------

/// Sondea el autocompletado (gratis) y devuelve los cruces del artista, de mayor a menor demanda.
#[tauri::command]
async fn cruces_explorar(artista: String, paises: Vec<String>) -> Res<Vec<cruces::Cruce>> {
    let nombre = artista.trim();
    if nombre.is_empty() {
        return Err("Escribí un artista".into());
    }
    let paises: Vec<String> = paises.into_iter().filter(|p| p == "US" || p == "MX").collect();
    if paises.is_empty() {
        return Err("Elegí EE. UU., México o los dos".into());
    }
    Ok(cruces::explorar(nombre, &paises).await)
}

/// Mide la competencia de los cruces elegidos (1 búsqueda cada uno). Avisa cada resultado con "cruces-opp".
#[tauri::command]
async fn cruces_medir(app: AppHandle, terminos: Vec<String>) -> Res<String> {
    use tauri::Emitter;
    let key = config::get_secret(config::SECRET_YT_KEY).ok_or("Falta la clave de búsqueda de YouTube en Ajustes")?;
    let dir = data_dir(&app);
    let mut hechos = 0;
    for t in &terminos {
        let now = now_secs();
        match artists::measure_lite(&key, t, now).await {
            Ok(o) => {
                cuota::gastar(&dir, now_secs(), cuota::COSTO_LIGERA);
                let _ = app.emit("cruces-opp", serde_json::json!({ "texto": t, "opp": o }));
                hechos += 1;
            }
            Err(e) => {
                let m = format!("{e:#}");
                if m.starts_with("CUOTA") {
                    cuota::agotar(&dir, now_secs());
                    return Ok(format!("Medidos {hechos} de {}. {}", terminos.len(), m.trim_start_matches("CUOTA: ")));
                }
                return Err(format!("{t}: {m}"));
            }
        }
    }
    Ok(format!("Medidos {hechos} de {}", terminos.len()))
}

// ---------- Descubrir artistas intermedios ----------

#[derive(Serialize)]
struct GeneroDesc {
    id: &'static str,
    nombre: &'static str,
    prioritario: bool,
}

#[tauri::command]
fn descubrir_get(app: AppHandle) -> serde_json::Value {
    let d = descubrir::load(&data_dir(&app));
    let generos: Vec<GeneroDesc> = descubrir::GENEROS.iter().enumerate().map(|(i, g)| GeneroDesc { id: g.0, nombre: g.1, prioritario: i < 5 }).collect();
    serde_json::json!({ "datos": d, "generos": generos })
}

/// Nombres (sin acentos) que no tienen que volver a aparecer: los del mapa, sus alias y los descartados.
fn ya_vistos(dir: &std::path::Path, d: &descubrir::Descubiertos) -> Vec<String> {
    let s = artists::load(dir);
    let mut v: Vec<String> = s
        .artists
        .iter()
        .chain(s.discarded.iter())
        .flat_map(|a| std::iter::once(a.name.clone()).chain(a.aliases.clone()))
        .map(|n| artists::fold(&n))
        .collect();
    v.extend(d.descartados.iter().cloned());
    v
}

/// Busca candidatos nuevos (gratis: autocompletado, Deezer y MusicBrainz). Avisa el avance con "descubrir".
#[tauri::command]
async fn descubrir_buscar(app: AppHandle, generos: Vec<String>, paises: Vec<String>, fans_min: u64, fans_max: u64, fans_max_us: u64) -> Res<descubrir::Descubiertos> {
    use tauri::Emitter;
    if generos.is_empty() {
        return Err("Elegí al menos un género".into());
    }
    if paises.is_empty() {
        return Err("Elegí México, EE. UU. o los dos".into());
    }
    let dir = data_dir(&app);
    let mut d = descubrir::load(&dir);
    let excluir = ya_vistos(&dir, &d);
    let a = app.clone();
    let avance = move |fase: u8, hechos: usize, total: usize, msg: &str| {
        let _ = a.emit("descubrir", serde_json::json!({ "fase": fase, "hechos": hechos, "total": total, "msg": msg }));
    };
    let filtros = descubrir::Filtros { generos: &generos, paises: &paises, fans_min, fans_max };
    let nuevos = descubrir::buscar(&filtros, &excluir, &d.candidatos, &avance).await.map_err(|e| format!("{e:#}"))?;
    d.candidatos = nuevos;
    d.buscado = now_secs();
    d.generos = generos;
    d.fans_min = fans_min;
    d.fans_max = fans_max;
    d.fans_max_us = fans_max_us;
    d.paises = paises;
    descubrir::save(&dir, &d).map_err(err)?;
    Ok(d)
}

/// Guarda el rango de fans sin buscar de nuevo.
#[tauri::command]
fn descubrir_rango(app: AppHandle, fans_min: u64, fans_max: u64, fans_max_us: u64) -> Res<descubrir::Descubiertos> {
    let dir = data_dir(&app);
    let mut d = descubrir::load(&dir);
    d.fans_min = fans_min;
    d.fans_max = fans_max;
    d.fans_max_us = fans_max_us;
    descubrir::save(&dir, &d).map_err(err)?;
    Ok(d)
}

/// Mide la competencia de esos candidatos (1 búsqueda cada uno). Avisa cada resultado con "descubrir-opp".
#[tauri::command]
async fn descubrir_medir(app: AppHandle, nombres: Vec<String>) -> Res<String> {
    use tauri::Emitter;
    let key = config::get_secret(config::SECRET_YT_KEY).ok_or("Falta la clave de búsqueda de YouTube en Ajustes")?;
    let dir = data_dir(&app);
    let mut hechos = 0;
    for n in &nombres {
        let now = now_secs();
        match artists::measure_lite(&key, n, now).await {
            Ok(o) => {
                let mut d = descubrir::load(&dir);
                if let Some(c) = d.candidatos.iter_mut().find(|c| &c.name == n) {
                    c.opp = Some(o.clone());
                }
                descubrir::save(&dir, &d).map_err(err)?;
                cuota::gastar(&dir, now_secs(), cuota::COSTO_LIGERA);
                let _ = app.emit("descubrir-opp", serde_json::json!({ "name": n, "opp": o }));
                hechos += 1;
            }
            Err(e) => {
                let m = format!("{e:#}");
                if m.starts_with("CUOTA") {
                    cuota::agotar(&dir, now_secs());
                    return Ok(format!("Medidos {hechos} de {}. {}", nombres.len(), m.trim_start_matches("CUOTA: ")));
                }
                return Err(format!("{n}: {m}"));
            }
        }
    }
    Ok(format!("Medidos {hechos} artistas"))
}

/// Descarta un candidato: no vuelve a aparecer en Descubrir.
#[tauri::command]
fn descubrir_descartar(app: AppHandle, name: String) -> Res<descubrir::Descubiertos> {
    let dir = data_dir(&app);
    let mut d = descubrir::load(&dir);
    let f = artists::fold(&name);
    if !d.descartados.contains(&f) {
        d.descartados.push(f.clone());
    }
    d.candidatos.retain(|c| artists::fold(&c.name) != f);
    descubrir::save(&dir, &d).map_err(err)?;
    Ok(d)
}

/// Suma un candidato al mapa, con su país, estilo y la medición si ya la tiene (no vuelve a gastar cuota).
#[tauri::command]
fn descubrir_agregar(app: AppHandle, name: String) -> Res<artists::Store> {
    let dir = data_dir(&app);
    let mut d = descubrir::load(&dir);
    let c = d.candidatos.iter().find(|c| c.name == name).cloned().ok_or("Ese artista ya no está en la lista")?;
    let mut s = artists::load(&dir);
    if s.artists.iter().any(|a| artists::fold(&a.name) == artists::fold(&c.name)) {
        return Err(format!("{} ya está en el mapa", c.name));
    }
    let g = c.generos.first().map(String::as_str).unwrap_or("");
    let group = match g {
        "rnb" => "rnb",
        "trap" => "trap",
        "hiphop" => "rap",
        _ => "otro",
    };
    let estilo = c
        .generos
        .iter()
        .filter_map(|g| descubrir::GENEROS.iter().find(|x| x.0 == g).map(|x| x.1))
        .collect::<Vec<_>>()
        .join(", ");
    s.artists.push(artists::Artist {
        id: artists::slug(&c.name),
        name: c.name.clone(),
        countries: if c.country.is_empty() { vec!["otro".into()] } else { vec![c.country.clone()] },
        group: group.into(),
        style: estilo,
        level: format!("{} fans en Deezer", c.fans),
        new: true,
        opp: c.opp.clone(),
        ..Default::default()
    });
    artists::save(&dir, &s).map_err(err)?;
    d.candidatos.retain(|x| x.name != c.name);
    descubrir::save(&dir, &d).map_err(err)?;
    Ok(s)
}

/// Cuánta cuota de búsquedas de YouTube queda hoy y cuándo se renueva.
#[tauri::command]
fn cuota_get(app: AppHandle) -> cuota::Estado {
    cuota::estado(&data_dir(&app), now_secs())
}

#[derive(Serialize)]
struct Preflight {
    /// Ya hay un beat con ese nombre en la tienda.
    exists: bool,
    product_url: String,
}

/// Todo lo que puede fallar se revisa antes de empezar, para no enterarse en el último paso.
#[tauri::command]
async fn preflight(app: AppHandle, input: BeatInput) -> Res<Preflight> {
    job::validate_new(&input).map_err(err)?;
    let settings = config::load(&config_dir(&app));
    let handle = job::slug_de(&input);
    let http = reqwest::Client::new();
    let t = tienda::Tienda::new(&settings.store_url, config::clave_tienda(), http).map_err(err)?;
    let c = t
        .consultar(&handle)
        .await
        .map_err(|e| format!("No se pudo conectar con la tienda: {e:#}. Revisá Ajustes → Probar conexiones."))?;
    let exists = c.existe;
    let store = settings.store_url.trim_end_matches('/');
    if input.solo_youtube {
        if !exists {
            return Err(format!("No hay un beat con el nombre \"{}\" en la tienda. Escribí el nombre igual al del beat publicado.", input.name.trim()));
        }
        if !youtube::is_connected() {
            return Err("Para subir solo a YouTube primero conectá YouTube en Ajustes".into());
        }
        // El beat existe a propósito: no se pregunta si reemplazarlo.
        return Ok(Preflight { exists: false, product_url: format!("{store}/beats/{handle}") });
    }
    // Guarda los precios publicados para la vista previa de la descripción
    if let (Some(p), Some(e)) = (c.premium, c.exclusiva) {
        let mut s = config::load(&config_dir(&app));
        let (pp, pe) = (tienda::precio_texto(p), tienda::precio_texto(e));
        if s.price_premium != pp || s.price_exclusiva != pe {
            s.price_premium = pp;
            s.price_exclusiva = pe;
            let _ = config::save(&config_dir(&app), &s);
        }
    }
    if settings.r2_account_id.trim().is_empty() || config::get_secret(config::SECRET_R2).is_none() {
        return Err("Falta configurar el bucket (Cloudflare R2) en Ajustes".into());
    }
    let url = settings.downloads_url.trim();
    if !url.is_empty() && !job::page_exists(url).await {
        return Err(format!("La página de descargas ({url}) no responde. Revisala en Ajustes."));
    }
    Ok(Preflight { exists, product_url: format!("{store}/beats/{handle}") })
}

#[derive(Serialize)]
struct Fotograma {
    p: String,
    t: f64,
}

/// Fotogramas al azar para la prueba de miniaturas, lejos de los bloqueados (`evitar`, en segundos).
#[tauri::command]
async fn thumb_azar(app: AppHandle, visual: String, cantidad: usize, evitar: Vec<f64>) -> Res<Vec<Fotograma>> {
    let dir = app.path().app_cache_dir().map_err(err)?.join("miniaturas");
    let v = std::path::Path::new(&visual);
    let dur = media::duration_secs(v).await.unwrap_or(0.0).max(0.1);
    let tiempos = media::tiempos_al_azar(dur, cantidad.clamp(1, 3), &evitar);
    let fotos = media::fotogramas(v, &dir, &tiempos).await.map_err(|e| format!("{e:#}"))?;
    Ok(fotos.into_iter().zip(tiempos).map(|(p, t)| Fotograma { p: p.to_string_lossy().to_string(), t }).collect())
}

/// Momento (en segundos) de cada fotograma de la primera tanda: 25, 50 y 75 % del video.
#[tauri::command]
async fn duracion_visual(visual: String) -> Res<f64> {
    Ok(media::duration_secs(std::path::Path::new(&visual)).await.unwrap_or(0.0))
}

/// Fotogramas para elegir la miniatura de YouTube.
#[tauri::command]
async fn thumb_candidates(app: AppHandle, visual: String, seed: u32) -> Res<Vec<String>> {
    let dir = app.path().app_cache_dir().map_err(err)?.join("miniaturas");
    // Las tandas viejas no hacen falta.
    if seed == 0 {
        let _ = std::fs::remove_dir_all(&dir);
    }
    media::thumb_candidates(std::path::Path::new(&visual), &dir, seed)
        .await
        .map(|v| v.into_iter().map(|p| p.to_string_lossy().to_string()).collect())
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn start_job(app: AppHandle, input: BeatInput) -> Res<String> {
    job::validate_new(&input).map_err(err)?;
    let settings = config::load(&config_dir(&app));
    let j = job::new_job(input, &settings);
    if let Some(prev) = job::load_job(&data_dir(&app), &j.handle) {
        if prev.running {
            return Err("Ese beat ya se está subiendo".into());
        }
        // Si quedó uno a medias con el mismo nombre y no se pidió reemplazar, se retoma desde ahí.
        let empezado = !j.input.solo_youtube && (prev.steps.get("bucket").map(|s| s.status == "listo").unwrap_or(false) || !prev.product_id.is_empty());
        if empezado && !j.input.replace && !prev.steps.values().all(|s| s.status == "listo") {
            return Err("Ese beat quedó a medias: abrilo en \"Sin terminar\" y tocá Retomar.".into());
        }
    }
    spawn(app, j.clone());
    Ok(j.handle)
}

#[tauri::command]
fn retry_job(app: AppHandle, handle: String) -> Res<()> {
    let j = job::load_job(&data_dir(&app), &handle).ok_or("No se encontró el trabajo")?;
    spawn(app, j);
    Ok(())
}

fn spawn(app: AppHandle, j: Job) {
    let (d, c) = (data_dir(&app), config_dir(&app));
    tauri::async_runtime::spawn(async move {
        let _ = job::run(app, d, c, j).await;
    });
}

#[derive(Serialize)]
struct Detected {
    from_name: analysis::FromName,
    audio: Option<analysis::FromAudio>,
    audio_error: Option<String>,
}

/// Lee nombre, BPM y tonalidad del nombre del WAV y analiza el audio igual, para comparar.
#[tauri::command]
async fn detect_wav(path: String) -> Detected {
    let p = PathBuf::from(&path);
    let from_name = analysis::from_filename(&p);
    match analysis::analyze(&p).await {
        Ok(a) => Detected { from_name, audio: Some(a), audio_error: None },
        Err(e) => Detected { from_name, audio: None, audio_error: Some(format!("{e:#}")) },
    }
}

/// Duración en segundos (para la vista previa de YouTube).
#[tauri::command]
async fn media_duration(path: String) -> Option<f64> {
    media::duration_secs(std::path::Path::new(&path)).await.ok()
}

#[derive(Serialize)]
struct PathInfo {
    path: String,
    is_dir: bool,
    ext: String,
    size: u64,
    name: String,
    width: u32,
    height: u32,
    wav_count: usize,
}

/// Datos de lo que se arrastra a la ventana, para ubicarlo en el lugar correcto.
#[tauri::command]
fn path_info(paths: Vec<String>) -> Vec<PathInfo> {
    paths
        .into_iter()
        .map(|p| {
            let path = std::path::Path::new(&p);
            let meta = std::fs::metadata(path).ok();
            let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
            let (width, height) = imagesize::size(path).map(|s| (s.width as u32, s.height as u32)).unwrap_or((0, 0));
            let wav_count = if is_dir {
                std::fs::read_dir(path)
                    .map(|d| d.flatten().filter(|e| media::ext(&e.path()) == "wav").count())
                    .unwrap_or(0)
            } else {
                0
            };
            PathInfo {
                ext: media::ext(path),
                size: meta.map(|m| m.len()).unwrap_or(0),
                name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                path: p,
                is_dir,
                width,
                height,
                wav_count,
            }
        })
        .collect()
}

#[tauri::command]
fn list_jobs(app: AppHandle) -> Vec<Job> {
    job::list_jobs(&data_dir(&app))
}

/// Beats de la tienda, para el buscador del modo solo YouTube.
#[tauri::command]
async fn tienda_beats(app: AppHandle) -> Res<serde_json::Value> {
    let settings = config::load(&config_dir(&app));
    let t = tienda::Tienda::new(&settings.store_url, config::clave_tienda(), reqwest::Client::new()).map_err(err)?;
    t.listar().await.map_err(|e| format!("{e:#}"))
}

/// Abre una dirección web en el navegador (no depende del permiso de la ventana).
#[tauri::command]
fn abrir_url(app: AppHandle, url: String) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Dirección no válida".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(err)
}

#[tauri::command]
fn forget_job(app: AppHandle, handle: String) -> Res<()> {
    let p = job::jobs_dir(&data_dir(&app)).join(format!("{handle}.json"));
    std::fs::remove_file(p).map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Si la app se cerró en medio de una subida, el trabajo queda para retomar.
            let d = data_dir(app.handle());
            for mut j in job::list_jobs(&d) {
                if j.running {
                    j.running = false;
                    j.error = "La app se cerró durante la subida. Podés retomarla.".into();
                    let _ = std::fs::write(
                        job::jobs_dir(&d).join(format!("{}.json", j.handle)),
                        serde_json::to_string_pretty(&j).unwrap_or_default(),
                    );
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            descubrir_get,
            descubrir_buscar,
            descubrir_rango,
            descubrir_medir,
            descubrir_descartar,
            descubrir_agregar,
            guardar_miniatura,
            thumb_azar,
            duracion_visual,
            get_settings,
            save_settings,
            test_connections,
            validate_input,
            preview,
            start_job,
            retry_job,
            list_jobs,
            forget_job,
            abrir_url,
            tienda_beats,
            path_info,
            detect_wav,
            media_duration,
            yt_connect,
            yt_disconnect,
            upload_youtube,
            check_update,
            install_update,
            preflight,
            thumb_candidates,
            artists_get,
            artist_save,
            artist_remove,
            artist_restore,
            artist_fav,
            artists_sync,
            artists_measure,
            artist_opportunity,
            cruces_explorar,
            cruces_medir,
            cuota_get
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar la app");
}
