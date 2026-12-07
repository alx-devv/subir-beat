"use strict";

const T = window.__TAURI__;
const invoke = T.core.invoke;
const src = (p) => T.core.convertFileSrc(p);
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// Opciones exactas de los metacampos de la tienda.
const KEYS = ["C", "C# / Db", "D", "D# / Eb", "E", "F", "F# / Gb", "G", "G# / Ab", "A", "A# / Bb", "B",
  "Cm", "C#m / Dbm", "Dm", "D#m / Ebm", "Em", "Fm", "F#m / Gbm", "Gm", "Am", "A#m / Bbm", "Bm"];
const GENEROS = ["R&B", "Hip-Hop", "Y2K", "Reggaetón", "Punk", "Newjazz", "Bossa nova", "POP", "Trap", "Plugg", "Afro", "Indie rock", "Soul", "Funk Brasileño"];
const MOODS = ["Groovy", "Sad", "Nostalgic", "Happy", "Dark", "Romantic", "Epic", "Sexy", "Hot"];
const INSTR = ["Guitar", "Piano", "Rhodes", "Pads", "Synth", "Flute", "Trumpet"];

// Los 7 pastel de las pastillas de la página de producto (fondo, texto).
const PASTEL = [["#fef3c7", "#92400e"], ["#fee2e2", "#991b1b"], ["#f3e8ff", "#6b21a8"], ["#e0e7ff", "#3730a3"],
  ["#dbeafe", "#1e40af"], ["#ccfbf1", "#115e59"], ["#dcfce7", "#166534"]];
// En la tienda: género en ámbar, mood en índigo, instrumento en menta.
const STORE_PILL = { genero: PASTEL[0], mood: PASTEL[3], instr: PASTEL[5] };

const STEP_TITLES = { archivos: "Zips", bucket: "Bucket", web: "Portada y miniatura", tienda: "Tienda", video: "Video", youtube: "YouTube" };
const STEP_ORDER = ["archivos", "bucket", "web", "tienda", "video", "youtube"];
const VIDEO_EXT = ["mp4", "mov", "webm", "mkv", "m4v"];
const VISUAL_EXT = ["jpg", "jpeg", "png", "webp", "gif", ...VIDEO_EXT];
const IMAGE_EXT = ["jpg", "jpeg", "png", "webp"];

const state = {
  slots: { wav: "", stems: "", mp3: "", visual: "", thumbnail: "" },
  chips: { genero: [], mood: [], instr: [] },
  colors: {},          // color pastel sorteado por pastilla
  detected: null,      // resultado de detect_wav
  thumbInfo: null,     // tamaño y peso de la miniatura
  duration: 0,
  settings: null,
  ytConnected: false,
  version: "",
  privacy: "public",   // visibilidad elegida para este beat
  solo: false,         // modo solo YouTube (el beat ya está en la tienda)
  job: null,
  view: "nuevo",
};

/* ---------- utilidades ---------- */

let toastTimer;
/** Aviso abajo de todo. Con `action` queda un botón al lado para deshacer. */
async function abrirUrl(url) {
  try { await invoke("abrir_url", { url }); } catch (e) { toast(String(e)); }
}

function toast(msg, action) {
  const t = $("#toast");
  t.textContent = msg;
  if (action) {
    const b = el("button", "toast-act", action.label);
    b.type = "button";
    b.addEventListener("click", () => { t.classList.remove("show"); action.fn(); });
    t.append(b);
  }
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), action ? 6000 : 2400);
}
const baseName = (p) => p.split(/[\\/]/).pop();
const ext = (p) => (p.split(".").pop() || "").toLowerCase();
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* nada */ } },
};
const fmtTime = (s) => { s = Math.round(s || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const fmtMB = (b) => `${(b / 1048576).toFixed(1).replace(".", ",")} MB`;
const keyShort = (k) => (k || "").split("/")[0].trim();
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
/** Minúsculas y sin acentos, para comparar nombres de artistas. */
const foldName = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/* ---------- vistas ---------- */

function show(view) {
  state.view = view;
  for (const v of ["nuevo", "trabajo", "ajustes", "mapa", "probar"]) $(`#view-${v}`).hidden = v !== view;
  $("#settingsBtn").classList.toggle("on", view === "ajustes");
  $("#mapBtn").classList.toggle("on", view === "mapa");
  $("#probeBtn").classList.toggle("on", view === "probar");
  if (view === "mapa") loadMap();
  if (view === "probar") { renderProbar(); loadCuota(); }
  if (view !== "trabajo") $$(".recent button").forEach((b) => b.classList.remove("on"));
  if (view === "ajustes") loadSettingsForm();
  if (view !== "nuevo") stopPreview();
}
$("#newBtn").addEventListener("click", () => { show("nuevo"); $("#f-name").focus(); });
const openSettings = () => show("ajustes");
$("#settingsBtn").addEventListener("click", openSettings);

/* ---------- recientes ---------- */

async function renderRecent() {
  const jobs = await invoke("list_jobs");
  const ul = $("#recent");
  ul.innerHTML = "";
  // Sin historial: solo aparecen los que quedaron sin terminar.
  const pending = jobs.filter((j) => !STEP_ORDER.every((s) => j.steps?.[s]?.status === "listo"));
  $("#recentLabel").hidden = !pending.length;
  for (const j of pending) {
    const done = false;
    const li = el("li");
    const b = el("button");
    b.type = "button";
    b.dataset.handle = j.handle;
    b.append(el("span", "n", j.input.name));
    if (done) {
      const ok = el("span", "st");
      ok.innerHTML = '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>';
      b.append(ok);
    } else b.append(el("span", "st", j.running ? "subiendo" : "a medias"));
    if (state.view === "trabajo" && state.job?.handle === j.handle) b.classList.add("on");
    b.addEventListener("click", () => openJob(j));
    li.append(b);
    const x = el("button", "del", "×");
    x.type = "button";
    x.title = "Descartar";
    x.setAttribute("aria-label", `Descartar ${j.input.name}`);
    x.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (j.running) return toast("Se está subiendo: esperá a que termine");
      try { await invoke("forget_job", { handle: j.handle }); } catch {}
      if (state.job?.handle === j.handle) { state.job = null; show("nuevo"); }
      renderRecent();
      toast("Descartado. Lo que ya se había subido queda como está.");
    });
    li.append(x);
    ul.append(li);
  }
}

/* ---------- formulario ---------- */

function buildChips(id, list, group, max) {
  const box = $(id);
  for (const v of list) {
    const b = el("button", "chip", v);
    b.type = "button";
    b.dataset.v = v;
    b.addEventListener("click", () => {
      const arr = state.chips[group];
      const i = arr.indexOf(v);
      if (i >= 0) { arr.splice(i, 1); delete state.colors[`${group}:${v}`]; }
      else if (!max || arr.length < max) {
        arr.push(v);
        state.colors[`${group}:${v}`] = Math.floor(Math.random() * PASTEL.length);
      }
      paintChips();
      changed();
    });
    box.append(b);
  }
}

function paintChips() {
  for (const [group, id, max] of [["genero", "#c-genero"], ["mood", "#c-mood"], ["instr", "#c-instr", 3]]) {
    const sel = state.chips[group];
    $$(".chip", $(id)).forEach((b) => {
      const on = sel.includes(b.dataset.v);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
      b.disabled = !!max && !on && sel.length >= max;
      if (on) {
        const k = `${group}:${b.dataset.v}`;
        if (state.colors[k] == null) state.colors[k] = Math.floor(Math.random() * PASTEL.length);
        const [bg, fg] = PASTEL[state.colors[k]];
        Object.assign(b.style, { background: bg, color: fg, borderColor: bg });
      } else Object.assign(b.style, { background: "", color: "", borderColor: "" });
    });
  }
}

const PAISES_ES = new Set(["MX", "AR", "CO", "CL", "PE", "ES", "UY", "EC", "VE", "BO", "PY", "CR", "PA", "DO", "GT", "SV", "HN", "NI", "CU", "PR"]);

/** Idioma de la descripción: el elegido, o (en automático) inglés + saludo en español si algún artista del mapa pega en un país de habla hispana. */
function idiomaDescripcion() {
  const modo = $("#f-idioma").value || "auto";
  if (modo !== "auto") return { modo, idioma: modo, motivo: "" };
  const nombres = $("#f-artist").value.split(/\s+x\s+|,|&/i).map((x) => x.trim()).filter((x) => x.length >= 2);
  const hispano = nombres.map(findArtist).find((a) => a && (a.countries || []).some((c) => PAISES_ES.has(c)));
  if (hispano) return { modo, idioma: "es", motivo: `${hispano.name} pega en ${paisesTexto(hispano.countries)}` };
  return { modo, idioma: "en", motivo: "" };
}

function renderIdiomaDet() {
  const i = idiomaDescripcion();
  const txt = i.idioma === "es" ? "inglés + saludo en español" : "solo inglés";
  $("#idiomaDet").textContent = i.modo === "auto" ? `Sale ${txt}${i.motivo ? ` (${i.motivo})` : ""}` : "";
}

function readInput() {
  const idioma = idiomaDescripcion();
  return {
    yt_idioma: idioma.idioma,
    yt_idioma_modo: idioma.modo,
    cartelito: $("#f-cartelito").checked,
    name: $("#f-name").value.trim(),
    bpm: parseInt($("#f-bpm").value, 10) || 0,
    key: $("#f-key").value,
    artist: $("#f-artist").value.trim(),
    generos: [...state.chips.genero],
    moods: [...state.chips.mood],
    instruments: [...state.chips.instr],
    ...state.slots,
    thumbs_prueba: pruebaOrdenada(),
    ...publishFields(),
    solo_youtube: state.solo,
    solo_slug: state.solo && state.soloPick && state.soloPick.name === $("#f-name").value.trim() ? state.soloPick.slug : "",
  };
}

/* ---------- publicación en YouTube ---------- */

function pad(n) { return String(n).padStart(2, "0"); }

function defaultWhen() {
  const d = new Date(Date.now() + 86400000);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: "18:00" };
}

function publishFields() {
  const privacy = state.privacy;
  if (privacy !== "scheduled") return { yt_privacy: privacy, yt_publish_at: "", yt_publish_ts: 0 };
  const date = $("#f-date").value, time = $("#f-time").value;
  const d = date && time ? new Date(`${date}T${time}:00`) : null;
  if (!d || isNaN(d)) return { yt_privacy: privacy, yt_publish_at: "", yt_publish_ts: 0, yt_date: date, yt_time: time };
  return { yt_privacy: privacy, yt_publish_at: d.toISOString().replace(".000Z", "Z"), yt_publish_ts: Math.floor(d.getTime() / 1000), yt_date: date, yt_time: time };
}

function setPrivacy(p) {
  state.privacy = ["public", "unlisted"].includes(p) ? p : "public";
  $$("#ytSeg button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.p === state.privacy)));
  $("#ytWhen").hidden = state.privacy !== "scheduled";
}

function renderPublish() {
  const box = $("#ytPub");
  box.classList.toggle("off", !state.ytConnected);
  const hint = $("#ytPubHint");
  hint.innerHTML = "";
  if (!state.ytConnected) {
    hint.append("Sin conectar: el video queda para subir a mano. ");
    const b = el("button", null, "Conectar en Ajustes");
    b.type = "button";
    b.addEventListener("click", openSettings);
    hint.append(b);
  } else if (!state.settings?.yt_audited) {
    hint.textContent = "Hasta que Google apruebe la auditoría, YouTube lo deja en privado";
  }
}

function publishLabel() { return state.solo ? "Subir a YouTube" : "Publicar beat"; }

function setSolo(on) {
  state.solo = !!on;
  $("#f-solo").checked = state.solo;
  for (const slot of ["wav", "stems"]) $(`.file[data-slot="${slot}"]`).hidden = state.solo;
  $("#soloFind").hidden = !state.solo;
  if (state.solo) loadSoloBeats();
  if (!$("#publishBtn").disabled) $("#publishBtn").textContent = publishLabel();
}
$("#f-solo").addEventListener("change", (e) => { setSolo(e.target.checked); changed(); });

/* ---------- buscador de beats de la tienda (modo solo YouTube) ---------- */

let soloBeats = [];

async function loadSoloBeats() {
  let jobs = [], tienda = null;
  try { jobs = await invoke("list_jobs"); } catch {}
  try { tienda = await invoke("tienda_beats"); } catch {}
  // Lo que subiste con esta app trae también el artista de referencia.
  const locales = new Map();
  for (const j of jobs) {
    const ok = !j.input?.solo_youtube && j.product_url && STEP_ORDER.every((s) => j.steps?.[s]?.status === "listo");
    if (ok) locales.set(j.product_url.split("?")[0].split("/").pop(), j.input);
  }
  const lista = [];
  const vistos = new Set();
  for (const b of tienda || []) {
    const l = locales.get(b.slug) || {};
    vistos.add(b.slug);
    lista.push({
      slug: b.slug,
      name: l.name || b.title || b.slug,
      bpm: l.bpm || b.bpm || 0,
      key: l.key || b.music_key || "",
      artist: l.artist || "",
      generos: l.generos || b.genres || [],
      moods: l.moods || b.moods || [],
      instruments: l.instruments || b.instruments || [],
    });
  }
  for (const [slug, i] of locales) {
    if (vistos.has(slug)) continue;
    lista.push({ slug, name: i.name, bpm: i.bpm, key: i.key, artist: i.artist, generos: i.generos || [], moods: i.moods || [], instruments: i.instruments || [] });
  }
  soloBeats = lista;
  state.soloLista = tienda ? "tienda" : "local";
  renderSoloBeats();
}

function renderSoloBeats() {
  const q = $("#soloSearch").value.trim().toLowerCase();
  const ul = $("#soloRes");
  ul.innerHTML = "";
  const list = soloBeats.filter((b) => !q || b.name.toLowerCase().includes(q) || (b.artist || "").toLowerCase().includes(q)).slice(0, q ? 30 : 8);
  let hint = "";
  if (state.soloLista === "local") hint = "No pude traer la lista de la tienda: se muestran los beats subidos con esta app en esta PC.";
  if (!soloBeats.length) hint = "No encontré beats. Escribí el nombre del beat a mano arriba.";
  else if (!list.length) hint = "Ningún beat con ese nombre. Podés escribir el nombre a mano arriba.";
  $("#soloHint").textContent = hint;
  for (const b of list) {
    const li = el("li");
    const btn = el("button");
    btn.type = "button";
    btn.append(el("span", "n", b.name));
    btn.append(el("span", "m", [b.bpm ? `${b.bpm} BPM` : "", b.key || ""].filter(Boolean).join(" · ")));
    btn.addEventListener("click", () => pickSoloBeat(b));
    li.append(btn);
    ul.append(li);
  }
}

// Elegir el beat completa los datos y lo vincula por su dirección: el link sale de ese beat.
function pickSoloBeat(b) {
  state.soloPick = { slug: b.slug, name: (b.name || "").trim() };
  $("#f-name").value = b.name || "";
  $("#f-bpm").value = b.bpm || "";
  const hayKey = [...$("#f-key").options].some((o) => o.value === b.key);
  $("#f-key").value = hayKey ? b.key : "";
  $("#f-artist").value = b.artist || "";
  state.chips = { genero: [...(b.generos || [])], mood: [...(b.moods || [])], instr: [...(b.instruments || [])] };
  paintChips();
  changed();
  toast(`Vinculado a "${b.name}"`);
}
$("#soloSearch").addEventListener("input", renderSoloBeats);

function writeInput(d) {
  setSolo(!!d.solo_youtube);
  $("#f-name").value = d.name || "";
  $("#f-bpm").value = d.bpm || "";
  $("#f-key").value = d.key || "";
  $("#f-artist").value = d.artist || "";
  $("#f-idioma").value = d.yt_idioma_modo || "auto";
  $("#f-cartelito").checked = d.cartelito ?? (state.settings?.yt_cartelito ?? true);
  state.chips = { genero: d.generos || [], mood: d.moods || [], instr: d.instruments || [] };
  const w = defaultWhen();
  $("#f-date").value = d.yt_date || w.date;
  $("#f-time").value = d.yt_time || w.time;
  setPrivacy(d.yt_privacy || state.settings?.yt_privacy || "public");
  state.colors = d.colors || {};
  state.detected = null;
  for (const k of Object.keys(state.slots)) setSlot(k, d[k] || "", true);
  paintChips();
  renderDetect();
}

function changed() {
  $("#formMsg").textContent = "";
  $$(".invalid").forEach((e) => e.classList.remove("invalid"));
  $$(".file.need").forEach((e) => e.classList.remove("need"));
  store.set("borrador", { ...readInput(), colors: state.colors });
  renderIdiomaDet();
  renderDetect();
  refreshPreview();
  refreshSuggestions();
}

function clearForm() {
  store.del("borrador");
  stopPreview();
  writeInput({});
  changed();
  $("#f-name").focus();
}

/* ---------- detección de BPM y tonalidad ---------- */

async function detectFromWav(path) {
  $("#bpmDet").textContent = "analizando…";
  $("#keyDet").textContent = "";
  let d;
  try { d = await invoke("detect_wav", { path }); } catch { d = null; }
  if (!d || state.slots.wav !== path) return;
  state.detected = d;
  const n = d.from_name || {};
  const a = d.audio;
  if (!$("#f-name").value.trim() && n.name) $("#f-name").value = n.name;
  if (!$("#f-bpm").value) $("#f-bpm").value = n.bpm || a?.bpm || "";
  if (!$("#f-key").value) $("#f-key").value = n.key || a?.key || "";
  changed();
}

function renderDetect() {
  const d = state.detected;
  const bpmDet = $("#bpmDet"), keyDet = $("#keyDet");
  bpmDet.innerHTML = ""; keyDet.innerHTML = "";
  const sub = $("#headSub");
  if (!d) {
    sub.textContent = state.slots.wav ? "Nombre, BPM y tonalidad: completalos a mano" : "Soltá los archivos en cualquier parte de la ventana";
    return;
  }
  const n = d.from_name || {}, a = d.audio;
  const parts = [n.name && "nombre", n.bpm && "BPM", n.key && "tonalidad"].filter(Boolean);
  const said = parts.join(", ").replace(/, ([^,]*)$/, " y $1");
  sub.textContent = parts.length ? `${said.charAt(0).toUpperCase()}${said.slice(1)} ${parts.length > 1 ? "leídos" : "leído"} del archivo` : "BPM y tonalidad detectados del audio";

  const bpm = parseInt($("#f-bpm").value, 10) || 0;
  if (bpm) {
    const fromName = n.bpm && n.bpm === bpm;
    const fromAudio = a && a.bpm === bpm;
    if (fromName || fromAudio) bpmDet.append(el("span", "src", fromName ? "del archivo" : "detectado"));
    for (const [label, f] of [["×2", 2], ["÷2", 0.5]]) {
      const b = el("button", null, label);
      b.type = "button";
      b.addEventListener("click", () => { $("#f-bpm").value = Math.round(bpm * f); changed(); });
      bpmDet.append(b);
    }
    if (a && n.bpm && a.bpm !== n.bpm && Math.abs(a.bpm - n.bpm) > 2) bpmDet.append(el("span", "warn", `el audio suena a ${a.bpm}`));
  }
  const key = $("#f-key").value;
  if (key) {
    const fromName = n.key && n.key === key;
    const fromAudio = a && (a.key === key);
    if (fromName || fromAudio) keyDet.append(el("span", "src", fromName ? "del archivo" : "detectado"));
    const alt = a ? (a.key === key ? a.alt_key : a.alt_key === key ? a.key : null) : null;
    if (alt) {
      const b = el("button", null, `o ${keyShort(alt)}`);
      b.type = "button";
      b.addEventListener("click", () => { $("#f-key").value = alt; changed(); });
      keyDet.append(b);
    }
    if (a && n.key && a.key !== n.key && a.alt_key !== n.key) keyDet.append(el("span", "warn", `el audio suena a ${keyShort(a.key)}`));
  }
}

/* ---------- archivos ---------- */

function setSlot(slot, path, silent) {
  state.slots[slot] = path;
  const row = $(`.file[data-slot="${slot}"]`);
  if (row) {
    row.classList.toggle("filled", !!path);
    const v = $(".fval", row);
    v.textContent = path ? baseName(path) : v.dataset.empty;
  }
  if (slot === "mp3") loadAudio(path);
  if (slot === "thumbnail") loadThumbInfo(path);
  if (slot === "wav" && path && !silent) detectFromWav(path);
  if (slot === "visual") { stopPreview(); loadCandidates(); }
  if (!silent) changed();
}

async function loadAudio(path) {
  stopPreview();
  const audio = $("#audio");
  state.duration = 0;
  if (!path) { audio.removeAttribute("src"); return; }
  audio.src = src(path);
  const d = await invoke("media_duration", { path }).catch(() => null);
  if (state.slots.mp3 === path && d) { state.duration = d; refreshPreview(); }
}

async function loadThumbInfo(path) {
  state.thumbInfo = null;
  if (!path) return;
  const [info] = await invoke("path_info", { paths: [path] });
  if (state.slots.thumbnail === path) { state.thumbInfo = info; refreshPreview(); }
}

/** Ubica cada cosa arrastrada en su lugar, aunque no caiga justo encima. */
async function place(paths, target) {
  const infos = await invoke("path_info", { paths });
  const unplaced = [];
  for (const f of infos) {
    const fits = (s) => ({ wav: f.ext === "wav", mp3: f.ext === "mp3", stems: f.is_dir, visual: VISUAL_EXT.includes(f.ext) }[s]);
    let slot = null;
    if (target && fits(target)) slot = target;
    else if (f.is_dir) slot = "stems";
    else if (f.ext === "wav") slot = "wav";
    else if (f.ext === "mp3") slot = "mp3";
    else if (VISUAL_EXT.includes(f.ext)) slot = "visual";
    if (slot) {
      setSlot(slot, f.path);
      if (slot === "stems" && f.wav_count === 0) toast("Esa carpeta no tiene archivos .wav");
    } else unplaced.push(f.name);
  }
  if (unplaced.length) toast(`No sé dónde va ${unplaced.join(", ")}`);
}

const FILTERS = {
  wav: [{ name: "WAV", extensions: ["wav"] }],
  mp3: [{ name: "MP3", extensions: ["mp3"] }],
  visual: [{ name: "Foto o video", extensions: VISUAL_EXT }],
};
$$(".file").forEach((row) => row.addEventListener("click", async () => {
  const slot = row.dataset.slot;
  const picked = await T.dialog.open({ directory: slot === "stems", multiple: false, filters: FILTERS[slot] });
  if (picked) place([picked], slot);
}));

async function initDragDrop() {
  let over = null;
  await T.webview.getCurrentWebview().onDragDropEvent((ev) => {
    const p = ev.payload;
    const dpr = window.devicePixelRatio || 1;
    if (p.type === "enter" || p.type === "over") {
      document.body.classList.add("dragging");
      const hit = p.position ? document.elementFromPoint(p.position.x / dpr, p.position.y / dpr) : null;
      const z = hit ? hit.closest(".file") : null;
      if (z !== over) { over?.classList.remove("over"); z?.classList.add("over"); over = z; }
    } else {
      document.body.classList.remove("dragging");
      over?.classList.remove("over");
      if (p.type === "drop" && p.paths?.length) {
        if (state.view !== "nuevo") show("nuevo");
        place(p.paths, over?.dataset.slot);
      }
      over = null;
    }
  });
}

/* ---------- vista previa ---------- */

let pvView = "yt";
function setPreview(v) {
  pvView = v;
  $(".switch").classList.toggle("st", v === "st");
  $$(".opt").forEach((o) => {
    const on = o.dataset.v === v;
    o.classList.toggle("act", on);
    o.setAttribute("aria-selected", String(on));
    o.tabIndex = on ? 0 : -1;
  });
  $("#pv-yt").hidden = v !== "yt";
  $("#pv-st").hidden = v !== "st";
  if (v !== "yt") stopPreview();
}
$$(".opt").forEach((o) => {
  o.addEventListener("click", () => setPreview(o.dataset.v));
  o.addEventListener("keydown", (e) => {
    if (["ArrowLeft", "ArrowRight", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      const next = e.key === "Enter" || e.key === " " ? o.dataset.v : (pvView === "yt" ? "st" : "yt");
      setPreview(next);
      $(`.opt[data-v="${next}"]`).focus();
    }
  });
});

/** Visual en un contenedor: video o gif en loop, o imagen. */
function mountVisual(box, path, { muted = true, autoplay = false } = {}) {
  const prev = box.dataset.path || "";
  if (prev === path) return box.querySelector("video");
  box.dataset.path = path;
  box.innerHTML = "";
  if (!path) return null;
  if (VIDEO_EXT.includes(ext(path))) {
    const v = document.createElement("video");
    Object.assign(v, { src: src(path), loop: true, muted, playsInline: true, autoplay, preload: "auto" });
    // Sin reproducir, se muestra el primer cuadro en lugar de un recuadro vacío.
    v.addEventListener("loadeddata", () => { if (v.paused && v.currentTime === 0) v.currentTime = 0.05; }, { once: true });
    box.append(v);
    return v;
  }
  const img = document.createElement("img");
  img.src = src(path);
  img.alt = "";
  box.append(img);
  return null;
}

function stopPreview() {
  const a = $("#audio");
  if (!a.paused) a.pause();
  $("#player").classList.remove("playing");
  const v = $("#playerVisual video");
  if (v) v.pause();
}

$("#playBtn").addEventListener("click", async () => {
  const a = $("#audio");
  const player = $("#player");
  const v = $("#playerVisual video");
  if (!state.slots.mp3) { toast("Soltá el mp3 con tag para escuchar la vista previa"); return; }
  if (player.classList.contains("playing")) { stopPreview(); return; }
  try { await a.play(); } catch { toast("No se pudo reproducir el mp3"); return; }
  if (v) v.play().catch(() => {});
  player.classList.add("playing");
});
$("#audio").addEventListener("timeupdate", (e) => {
  const a = e.target;
  $("#playBar").style.width = a.duration ? `${(a.currentTime / a.duration) * 100}%` : "0";
});
$("#audio").addEventListener("ended", stopPreview);

function metaRows(dl, rows) {
  dl.innerHTML = "";
  for (const [dt, dd, bad] of rows) {
    const div = el("div", bad ? "bad" : null);
    div.append(el("dt", null, dt), el("dd", null, dd));
    dl.append(div);
  }
}

const refreshPreview = debounce(async () => {
  const input = readInput();
  let p = { title: "", description: "", tags: "", handle: "" };
  if (input.name) p = await invoke("preview", { input }).catch(() => p);
  const title = p.title || "Título del video";

  // YouTube
  $("#ytTitleS").textContent = title;
  $("#ytTitleV").textContent = title;
  $("#ytDur").textContent = fmtTime(state.duration);
  $("#ytThumb").style.backgroundImage = state.slots.thumbnail ? `url("${src(state.slots.thumbnail)}")` : "";
  $("#saveThumbPick").hidden = !state.slots.thumbnail;
  mountVisual($("#playerVisual"), state.slots.visual);
  const lines = (p.description || "").split("\n").slice(0, 3).join("\n");
  const desc = $("#ytDesc");
  desc.textContent = lines || "La descripción aparece cuando completás el nombre.";
  if (lines) desc.append(el("span", "more", "\n…más"));

  const tlen = [...(p.title || "")].length;
  const tagLen = (p.tags || "").length;
  const ti = state.thumbInfo;
  const thumbOk = ti && ti.width === 1280 && ti.height === 720 && ti.size < 2 * 1048576;
  metaRows($("#ytMeta"), [
    ["Título", tlen ? `${tlen} / 100 · ${tlen <= 70 ? "se lee completo" : "se corta en búsqueda"}` : "—", tlen > 100],
    ["Tags", tagLen ? `${tagLen} / 500` : "—", tagLen > 500],
    ["Miniatura", ti ? `${ti.width} × ${ti.height} · ${fmtMB(ti.size)}${thumbOk ? "" : " · se adapta al publicar"}` : "—"],
    ["Duración", state.duration ? fmtTime(state.duration) : "—"],
  ]);

  // Tienda
  $("#stTitle").textContent = input.name || "Nombre del beat";
  mountVisual($("#stImg"), state.slots.visual, { autoplay: true });
  const specs = $("#stSpecs");
  specs.innerHTML = "";
  const spec = [input.bpm ? `${input.bpm} BPM` : null, input.key ? keyShort(input.key) : null].filter(Boolean).join(" · ");
  if (spec) specs.append(el("span", null, spec));
  const firsts = [["genero", input.generos[0]], ["mood", input.moods[0]], ["instr", input.instruments[0]]].filter(([, v]) => v);
  if (spec && firsts.length) specs.append(el("span", "dv", "•"));
  for (const [g, v] of firsts) {
    const pill = el("span", "pill", v);
    pill.style.background = STORE_PILL[g][0];
    pill.style.color = STORE_PILL[g][1];
    specs.append(pill);
  }
  const money = (v) => { const n = parseFloat(String(v).replace(",", ".")); return Number.isFinite(n) ? (Number.isInteger(n) ? n : n.toFixed(2)) : "—"; };
  $("#stVarP").textContent = `WAV Premium — $${money(state.settings?.price_premium)} USD`;
  $("#stVarE").textContent = `WAV + STEMS Exclusiva — $${money(state.settings?.price_exclusiva)} USD`;
  const vis = state.slots.visual;
  metaRows($("#stMeta"), [
    ["Portada", !vis ? "—" : VIDEO_EXT.includes(ext(vis)) ? `gif ${state.settings?.gif_size || 600} × ${state.settings?.gif_size || 600} · se crea al publicar` : ext(vis) === "gif" ? "gif tal cual" : "imagen tal cual"],
    ["Catálogo", vis ? "miniatura WebP de 240 px · se crea al publicar" : "—"],
    ["Link", p.handle ? `/beats/${p.handle}` : "—"],
  ]);
}, 150);

/* ---------- miniatura: fotogramas para elegir ---------- */

// Con un video hay 3 lugares (las 3 de la prueba "Probar y comparar" de YouTube). Cada uno se puede
// bloquear: "Otros fotogramas" cambia solo los que no están bloqueados. La principal se sube con el video.
// Con una foto hay una sola miniatura y no hay prueba.
state.prueba = [];        // [{ p, t, lock }]
state.principal = 0;
let thumbSeq = 0;

async function loadCandidates() {
  const seq = ++thumbSeq;
  const vis = state.slots.visual;
  const box = $("#thumbPick"), grid = $("#thumbGrid");
  state.prueba = [];
  state.principal = 0;
  if (!vis) { box.hidden = true; setThumb(""); return; }
  grid.classList.add("loading");
  let list = [], dur = 0;
  try {
    list = await invoke("thumb_candidates", { visual: vis, seed: 0 });
    if (list.length > 1) dur = await invoke("duracion_visual", { visual: vis });
  } catch (e) { toast(String(e)); }
  if (state.slots.visual !== vis || seq !== thumbSeq) return;
  grid.classList.remove("loading");
  box.hidden = list.length < 2;
  if (list.length < 2) { renderPrueba(); setThumb(list[0] || ""); return; }
  const f = [0.25, 0.5, 0.75];
  state.prueba = list.slice(0, 3).map((p, i) => ({ p, t: dur * f[i], lock: false }));
  renderPrueba();
  setThumb(state.prueba[0].p);
}

function renderPrueba() {
  const grid = $("#thumbGrid");
  grid.innerHTML = "";
  state.prueba.forEach((s, i) => {
    const wrap = el("div", "slot");
    const b = el("button");
    b.type = "button";
    b.className = "pick";
    b.setAttribute("aria-pressed", String(i === state.principal));
    b.setAttribute("aria-label", `Miniatura ${i + 1}${i === state.principal ? ", principal" : ""}`);
    b.title = "Usar como principal (la que se sube con el video)";
    const img = el("img");
    img.src = `${src(s.p)}?v=${thumbSeq}`;
    img.alt = "";
    b.append(img);
    if (i === state.principal) b.append(el("span", "badge", "Principal"));
    b.addEventListener("click", () => { state.principal = i; renderPrueba(); setThumb(s.p); });
    const l = el("button");
    l.type = "button";
    l.className = "lock" + (s.lock ? " on" : "");
    l.setAttribute("aria-pressed", String(s.lock));
    l.setAttribute("aria-label", s.lock ? "Desbloquear" : "Bloquear");
    l.title = s.lock ? "Bloqueada: no cambia con Otros fotogramas" : "Bloquear para que no cambie";
    l.innerHTML = s.lock
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 0 1 6 0v2"/></svg>'
      : '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 0 1 5.6-1.5"/></svg>';
    l.addEventListener("click", () => { s.lock = !s.lock; renderPrueba(); });
    wrap.append(b, l);
    grid.append(wrap);
  });
  const libres = state.prueba.filter((s) => !s.lock).length;
  $("#moreThumbs").disabled = state.prueba.length > 0 && libres === 0;
  $("#moreThumbs").title = libres === 0 ? "Las 3 están bloqueadas" : "";
}

/** Las 3 de la prueba, con la principal primero. */
function pruebaOrdenada() {
  if (state.prueba.length < 2) return [];
  const p = state.prueba[state.principal] || state.prueba[0];
  return [p.p, ...state.prueba.filter((s) => s !== p).map((s) => s.p)];
}

async function otrosFotogramas() {
  const vis = state.slots.visual;
  const libres = state.prueba.map((s, i) => (s.lock ? -1 : i)).filter((i) => i >= 0);
  if (!vis || !libres.length) return;
  const seq = thumbSeq;
  const grid = $("#thumbGrid");
  libres.forEach((i) => grid.children[i]?.classList.add("loading"));
  let nuevos = [];
  try {
    nuevos = await invoke("thumb_azar", { visual: vis, cantidad: libres.length, evitar: state.prueba.filter((s) => s.lock).map((s) => s.t) });
  } catch (e) { toast(String(e)); }
  if (state.slots.visual !== vis || seq !== thumbSeq) return;
  nuevos.forEach((n, k) => { state.prueba[libres[k]] = { p: n.p, t: n.t, lock: false }; });
  thumbSeq++;
  renderPrueba();
  setThumb(state.prueba[state.principal].p);
}

function setThumb(p) {
  state.slots.thumbnail = p;
  loadThumbInfo(p);
  refreshPreview();
}
$("#moreThumbs").addEventListener("click", otrosFotogramas);
$("#saveThumbPick").addEventListener("click", () => guardarMiniatura(state.slots.thumbnail, $("#f-name").value));

/* ---------- publicar ---------- */

function markInvalid(msg) {
  const map = [["nombre", "#f-name"], ["BPM", "#f-bpm"], ["tonalidad", "#f-key"], ["artista", "#f-artist"]];
  for (const [w, sel] of map) if (msg.includes(w)) $(sel).classList.add("invalid");
  for (const [w, slot] of [["WAV", "wav"], ["stems", "stems"], ["mp3", "mp3"], ["multimedia", "visual"]]) {
    if (msg.includes(w)) $(`.file[data-slot="${slot}"]`).classList.add("need");
  }
}

async function publish() {
  const input = readInput();
  const btn = $("#publishBtn");
  try { await invoke("validate_input", { input }); } catch (e) {
    $("#formMsg").textContent = e;
    markInvalid(String(e));
    return;
  }
  btn.disabled = true;
  btn.textContent = "Revisando…";
  let pre;
  try {
    pre = await invoke("preflight", { input });
  } catch (e) {
    $("#formMsg").textContent = e;
    btn.disabled = false;
    btn.textContent = publishLabel();
    return;
  }
  btn.textContent = publishLabel();
  if (pre.exists) {
    const choice = await askDuplicate(input.name);
    if (choice !== "replace") {
      btn.disabled = false;
      if (choice === "rename") { $("#f-name").focus(); $("#f-name").select(); }
      return;
    }
    input.replace = true;
  }
  try {
    const handle = await invoke("start_job", { input });
    store.del("borrador");
    stopPreview();
    openJob({ handle, input, steps: {}, running: true });
    renderRecent();
  } catch (e) {
    $("#formMsg").textContent = e;
  } finally {
    btn.disabled = false;
  }
}
$("#publishBtn").addEventListener("click", publish);

function askDuplicate(name) {
  return new Promise((resolve) => {
    const m = $("#dupModal");
    $("#dupTitle").textContent = `Ya hay un beat que se llama "${name}"`;
    m.hidden = false;
    $("#dupReplace").focus();
    const done = (v) => { m.hidden = true; document.removeEventListener("keydown", onKey); resolve(v); };
    const onKey = (e) => { if (e.key === "Escape") done("cancel"); };
    document.addEventListener("keydown", onKey);
    $("#dupReplace").onclick = () => done("replace");
    $("#dupRename").onclick = () => done("rename");
    m.onclick = (e) => { if (e.target === m) done("cancel"); };
  });
}
$("#clearBtn").addEventListener("click", clearForm);

/* ---------- trabajo ---------- */

function openJob(job) {
  state.job = job;
  $("#steps").innerHTML = "";
  show("trabajo");
  renderJob();
  $$(".recent button").forEach((b) => b.classList.toggle("on", b.dataset.handle === job.handle));
}

function renderJob() {
  const j = state.job;
  if (!j) return;
  $("#jobName").textContent = j.input.name;
  const done = STEP_ORDER.every((s) => j.steps?.[s]?.status === "listo");
  $("#jobSub").textContent = j.running ? "Subiendo. Podés seguir con otra cosa mientras tanto."
    : done ? (j.yt_auto ? "Publicado en la tienda y en YouTube." : "Publicado. Falta solo subir el video en YouTube Studio.")
      : j.error ? "Se detuvo antes de terminar." : "";

  const ol = $("#steps");
  if (!ol.children.length) {
    for (const s of STEP_ORDER) {
      const li = el("li", "step");
      li.dataset.step = s;
      li.innerHTML = `<span class="sdot"></span><span class="step-title">${STEP_TITLES[s]}</span><span class="step-detail"><span class="txt"></span><span class="meter" hidden><i></i></span></span>`;
      ol.append(li);
    }
  }
  for (const s of STEP_ORDER) {
    const st = j.steps?.[s] || { status: "pendiente", detail: "" };
    const li = $(`.step[data-step="${s}"]`, ol);
    li.dataset.s = st.status;
    $(".txt", li).textContent = st.detail || (st.status === "pendiente" ? "En espera" : "");
    const m = $(".meter", li);
    m.hidden = st.status !== "en_curso";
    if (st.status !== "en_curso") $("i", m).style.width = "0";
  }
  $("#jobError").hidden = j.running || !j.error;
  $("#jobErrorText").textContent = j.error || "";
  $("#result").hidden = !done;
  if (done) {
    $("#jobTitle").textContent = j.yt_title;
    $("#jobDesc").textContent = j.yt_description;
    $("#jobTags").textContent = j.yt_tags;
    const img = $("#jobThumb");
    img.hidden = !j.thumbnail;
    if (j.thumbnail) img.src = `${src(j.thumbnail)}?v=${j.created}`;
    $("#saveThumb").hidden = !j.thumbnail;
    $("#copyYtLink").hidden = !j.yt_auto;
    $("#uploadYt").hidden = j.yt_auto || !state.ytConnected;
    $("#revealVideo").hidden = !!j.yt_auto;
    $("#openStudio").textContent = j.yt_auto ? "Abrir en YouTube Studio" : "Abrir YouTube Studio";
    $("#ytNote").hidden = !j.yt_note;
    $("#ytNote").textContent = j.yt_note || "";
    $("#thumbNote").hidden = !j.thumbnail_note;
    $("#thumbNote").textContent = j.thumbnail_note ? `Miniatura: ${j.thumbnail_note}` : "";
    const pr = j.thumbs_prueba || [];
    $("#pruebaBox").hidden = pr.length < 2;
    $("#pruebaGrid").innerHTML = "";
    pr.forEach((p, i) => {
      const d = el("div", "slot");
      const img = el("img");
      img.src = `${src(p)}?v=${j.created}`;
      img.alt = `Miniatura ${i + 1}`;
      d.append(img);
      if (i === 0) d.append(el("span", "badge", "Principal"));
      $("#pruebaGrid").append(d);
    });
  }
}

function onProgress({ step, detail, progress }) {
  const li = $(`.step[data-step="${step}"]`);
  if (!li || state.job?.steps?.[step]?.status !== "en_curso") return;
  $(".txt", li).textContent = `${detail} ${Math.round(progress * 100)}%`;
  const m = $(".meter", li);
  m.hidden = false;
  $("i", m).style.width = `${(progress * 100).toFixed(1)}%`;
}

$("#discardBtn").addEventListener("click", async () => {
  try { await invoke("forget_job", { handle: state.job.handle }); } catch {}
  state.job = null;
  show("nuevo");
  renderRecent();
  toast("Descartado. Lo que ya se había subido queda como está.");
});
$("#retryBtn").addEventListener("click", async () => {
  try {
    await invoke("retry_job", { handle: state.job.handle });
    state.job.running = true;
    state.job.error = "";
    renderJob();
  } catch (e) { toast(String(e)); }
});
$$("[data-open]").forEach((b) => b.addEventListener("click", () => {
  const url = state.job?.[b.dataset.open];
  if (url) abrirUrl(url);
}));
$$("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
  await T.clipboardManager.writeText(state.job?.[b.dataset.copy] || "");
  b.textContent = "Copiado";
  b.classList.add("done");
  setTimeout(() => { b.textContent = "Copiar"; b.classList.remove("done"); }, 1400);
}));
 // Copia de la miniatura de YouTube (1280×720, con las franjas negras), donde elijas
$("#saveThumb").addEventListener("click", () => guardarMiniatura(state.job?.thumbnail, state.job?.input?.name));

async function guardarMiniatura(origen, beat) {
  if (!origen) return toast("Elegí una miniatura primero");
  const j = { thumbnail: origen, input: { name: beat } };
  const e = ext(j.thumbnail) || "jpg";
  const nombre = `${(j.input?.name || "beat").trim()} - miniatura.${e}`.replace(/[\\/:*?"<>|]/g, "");
  const destino = await T.dialog.save({ defaultPath: nombre, filters: [{ name: "Imagen", extensions: [e] }] });
  if (!destino) return;
  try {
    await invoke("guardar_miniatura", { origen: j.thumbnail, destino });
    toast("Miniatura guardada");
  } catch (err) { toast(String(err)); }
}

$("#pruebaCarpeta").addEventListener("click", () => { const p = state.job?.thumbs_prueba?.[0]; if (p) T.opener.revealItemInDir(p); });

$("#revealVideo").addEventListener("click", () => { if (state.job?.video) T.opener.revealItemInDir(state.job.video); });
$("#copyYtLink").addEventListener("click", async () => {
  if (!state.job?.yt_url) return;
  await T.clipboardManager.writeText(state.job.yt_url);
  toast("Link copiado");
});
$("#uploadYt").addEventListener("click", async () => {
  try {
    await invoke("upload_youtube", { handle: state.job.handle });
    state.job.running = true;
    renderJob();
  } catch (e) { toast(String(e)); }
});
$("#openStudio").addEventListener("click", async () => {
  if (state.job?.yt_auto && state.job.yt_video_id) {
    abrirUrl(`https://studio.youtube.com/video/${state.job.yt_video_id}/edit`);
    return;
  }
  if (state.job?.yt_title) await T.clipboardManager.writeText(state.job.yt_title);
  if (state.job?.video) T.opener.revealItemInDir(state.job.video);
  abrirUrl("https://www.youtube.com/upload");
  toast("Título copiado. Arrastrá el video a Studio.");
});

/* ---------- ajustes ---------- */

async function loadSettings() {
  const v = await invoke("get_settings");
  state.settings = v.settings;
  state.ytConnected = v.yt_connected;
  state.version = v.version;
  state.conexion = v;
  return v;
}

async function loadSettingsForm() {
  const v = await loadSettings();
  const f = $("#settingsForm");
  for (const [k, val] of Object.entries(v.settings)) {
    const e = f.elements[k];
    if (!e) continue;
    if (e.type === "checkbox") e.checked = !!val; else e.value = val;
  }
  $('[data-secret="tienda"]').placeholder = v.tienda_de_beatstore ? "Se usa la de la app beatstore" : v.has_tienda ? "Guardada (escribí para cambiarla)" : "Sin cargar";
  $('[data-secret="r2"]').placeholder = v.has_r2_secret ? "Guardado (escribí para cambiarlo)" : "Sin cargar";
  $('[data-secret="yt"]').placeholder = v.has_yt_secret ? "Guardado (escribí para cambiarlo)" : "Sin cargar";
  $('[data-secret="notion"]').placeholder = v.has_notion ? "Guardado (escribí para cambiarlo)" : "Sin cargar";
  $('[data-secret="ytkey"]').placeholder = v.has_yt_key ? "Guardado (escribí para cambiarlo)" : "Sin cargar";
  renderConn();
  $("#verText").textContent = `Subir Beat ${v.version}`;
  $$("[data-secret]").forEach((e) => (e.value = ""));
}

$("#settingsForm").addEventListener("submit", (e) => { e.preventDefault(); saveSettingsForm(); });

async function saveSettingsForm(quiet) {
  const f = $("#settingsForm");
  const s = { ...state.settings };
  for (const k of Object.keys(s)) {
    const field = f.elements[k];
    if (!field) continue;
    if (field.type === "checkbox") s[k] = field.checked;
    else if (typeof s[k] === "number") s[k] = parseInt(field.value, 10) || s[k];
    else s[k] = field.value.trim();
  }
  try {
    await invoke("save_settings", { settings: s, tiendaSecret: $('[data-secret="tienda"]').value, r2Secret: $('[data-secret="r2"]').value, ytSecret: $('[data-secret="yt"]').value, notionSecret: $('[data-secret="notion"]').value, ytKey: $('[data-secret="ytkey"]').value });
    await loadSettingsForm();
    refreshPreview();
    renderPublish();
    if (!quiet) toast("Ajustes guardados");
    return true;
  } catch (err) { toast(String(err)); return false; }
}

$("#testBtn").addEventListener("click", async () => {
  const ul = $("#checks");
  ul.innerHTML = "<li>Probando…</li>";
  const r = await invoke("test_connections");
  ul.innerHTML = "";
  for (const [name, c] of [["Tienda", r.tienda], ["R2", r.r2], ["ffmpeg", r.ffmpeg]]) {
    const li = el("li", c.ok ? "ok" : null, `${name}: ${c.detail}`);
    li.title = c.detail;
    ul.append(li);
  }
});
$("#pickOut").addEventListener("click", async () => {
  const p = await T.dialog.open({ directory: true });
  if (p) $("#s-out").value = p;
});

function renderConn() {
  const on = state.ytConnected;
  $("#ytConn .cdot").classList.toggle("on", on);
  const t = $("#ytConnText");
  t.textContent = "";
  if (on && state.settings?.yt_channel) {
    t.append("Conectado como ");
    t.append(el("b", null, state.settings.yt_channel));
  } else t.textContent = on ? "Conectado" : "Sin conectar";
  $("#ytConnBtn").textContent = on ? "Desconectar" : "Conectar con YouTube";
}

$("#ytConnBtn").addEventListener("click", async () => {
  const btn = $("#ytConnBtn");
  if (state.ytConnected) {
    try { await invoke("yt_disconnect"); } catch (e) { toast(String(e)); }
    await loadSettingsForm();
    renderPublish();
    return;
  }
  // Guarda primero lo que haya escrito (ID y secreto) para usarlo al conectar.
  if (!(await saveSettingsForm(true))) return;
  btn.disabled = true;
  btn.textContent = "Esperando el navegador…";
  try {
    await invoke("yt_connect");
    toast("YouTube conectado");
  } catch (e) { toast(String(e)); }
  btn.disabled = false;
  await loadSettingsForm();
  renderPublish();
});

/* ---------- actualizaciones ---------- */

// Busca versión nueva al abrir y cada vez que volvés a la ventana (como mucho una vez por hora).
// Si se está subiendo un beat, espera a que termine para mostrar el aviso. "Más tarde" lo calla hasta reabrir la app.
let updUltima = 0, updCallada = false, updPendiente = null;
window.addEventListener("focus", () => { if (Date.now() - updUltima > 3600000) checkUpdate(false); });
function mostrarUpd(u) {
  if (state.job?.running) { updPendiente = u; return; }
  updPendiente = null;
  $("#updText").innerHTML = "";
  $("#updText").append("Versión nueva: ", el("b", null, u.version));
  if (u.notes) $("#upd").title = u.notes;
  $("#upd").hidden = false;
}

async function checkUpdate(manual) {
  updUltima = Date.now();
  if (!manual && updCallada) return;
  const btn = $("#updBtn");
  if (manual) { btn.disabled = true; btn.textContent = "Buscando…"; }
  try {
    const u = await invoke("check_update");
    if (u) {
      mostrarUpd(u);
      if (manual) $("#verText").textContent = `Subir Beat ${state.version} · Hay una versión nueva: ${u.version}`;
    } else if (manual) {
      $("#verText").textContent = `Subir Beat ${state.version} · Al día`;
    }
  } catch (e) {
    if (manual) toast(String(e));
  }
  if (manual) { btn.disabled = false; btn.textContent = "Buscar actualizaciones"; }
}

$("#updBtn").addEventListener("click", () => checkUpdate(true));
$("#updLater").addEventListener("click", () => { $("#upd").hidden = true; updCallada = true; });
$("#updInstall").addEventListener("click", async () => {
  const b = $("#updInstall");
  b.disabled = true;
  b.textContent = "Descargando…";
  try {
    await invoke("install_update");
  } catch (e) {
    toast(String(e));
    b.disabled = false;
    b.textContent = "Instalar y reiniciar";
  }
});

/* ---------- mapa de artistas ---------- */

const GROUPS = [["rnb", "R&B y urbano"], ["rap", "Rap"], ["trap", "Trap"], ["otro", "Otros"]];
const PAIS = { MX: "México", US: "EE. UU.", AR: "Argentina", CO: "Colombia", CL: "Chile", PE: "Perú", ES: "España", PR: "Puerto Rico", DO: "Rep. Dominicana", VE: "Venezuela", otro: "Otro" };
/** Cómo se escribe cada país en la ficha: "México, Argentina" → ["MX", "AR"]. */
const PAIS_ALIAS = {
  mexico: "MX", mx: "MX", "ee uu": "US", eeuu: "US", eu: "US", "estados unidos": "US", us: "US", usa: "US",
  argentina: "AR", ar: "AR", colombia: "CO", co: "CO", chile: "CL", cl: "CL", peru: "PE", pe: "PE",
  espana: "ES", es: "ES", "puerto rico": "PR", pr: "PR", "rep dominicana": "DO", "republica dominicana": "DO",
  do: "DO", venezuela: "VE", ve: "VE", otro: "otro", otros: "otro",
};

const paisesTexto = (list) => (list || []).map((c) => PAIS[c] || c).join(", ");

function parsePaises(text) {
  const out = [];
  for (const raw of String(text || "").split(/[,;/]/)) {
    const t = raw.trim();
    if (!t) continue;
    const code = PAIS_ALIAS[foldName(t).replace(/\./g, "").replace(/\s+/g, " ")] || t;
    if (!out.some((c) => foldName(c) === foldName(code))) out.push(code);
  }
  return out;
}

const mapUI = { country: "", groups: new Set(), q: "", editing: null, fav: false };
const DAY = 86400;

function barsEl(o) {
  const lv = o ? o.level : 0;
  const b = el("span", `bars b${lv}`);
  b.append(el("i"), el("i"), el("i"));
  b.title = o ? `${o.label}. ${o.why}` : "Sin medir";
  return b;
}

async function loadMap() {
  try { state.map = await invoke("artists_get"); } catch (e) { toast(String(e)); return; }
  renderMap();
}

$("#mapBtn").addEventListener("click", () => show("mapa"));
$("#probeBtn").addEventListener("click", () => show("probar"));
$("#sugMap").addEventListener("click", () => show("mapa"));

function renderMap() {
  const m = state.map;
  if (!m) return;
  const synced = m.synced ? new Date(m.synced * 1000).toLocaleDateString("es-AR", { day: "numeric", month: "long" }) : null;
  const favs = m.artists.filter((a) => a.fav).length;
  $("#mapSub").textContent = `${m.artists.length} artistas` + (favs ? ` · ${favs} en favoritos` : "") + (synced ? ` · ${m.total_requests} pedidos leídos el ${synced}` : " · todavía sin leer los pedidos de Notion");

  // Lo que te piden
  const asks = [...m.artists].filter((a) => a.requests > 0).sort((a, b) => b.requests - a.requests).slice(0, 4);
  const box = $("#mapAsks");
  box.innerHTML = "";
  box.hidden = !asks.length;
  if (asks.length) {
    box.append(el("p", "lbl", "Lo que más te piden"));
    const grid = el("div", "asks-grid");
    for (const a of asks) {
      const c = el("button", "ask");
      c.type = "button";
      const where = [a.requests_mx && `${a.requests_mx} de México`, a.requests_us && `${a.requests_us} de EE. UU.`].filter(Boolean).join(", ");
      c.append(el("b", null, a.name), el("span", "req", `${a.requests} ${a.requests === 1 ? "pedido" : "pedidos"}`), el("p", null, where || "Sin país identificado"));
      c.addEventListener("click", () => { mapUI.editing = a.id; renderMap(); });
      grid.append(c);
    }
    box.append(grid);
  }

  // Filtros: los países que hay en el mapa, con "Todos" adelante
  const paises = [];
  for (const a of m.artists) for (const c of a.countries || []) if (!paises.includes(c)) paises.push(c);
  paises.sort((x, y) => (PAIS[x] || x).localeCompare(PAIS[y] || y, "es"));
  if (mapUI.country && !paises.includes(mapUI.country)) mapUI.country = "";
  const cbox = $("#mapCountry");
  cbox.innerHTML = "";
  for (const [code, label] of [["", "Todos"], ...paises.map((c) => [c, PAIS[c] || c])]) {
    const b = el("button", "chip", label);
    b.type = "button";
    b.dataset.c = code;
    b.classList.toggle("on", mapUI.country === code);
    b.setAttribute("aria-pressed", String(mapUI.country === code));
    b.addEventListener("click", () => { mapUI.country = mapUI.country === code ? "" : code; renderMap(); });
    cbox.append(b);
  }
  const gbox = $("#mapGroups");
  if (!gbox.children.length) {
    for (const [g, label] of GROUPS) {
      const c = el("button", "chip", label);
      c.type = "button";
      c.dataset.g = g;
      c.addEventListener("click", () => { mapUI.groups.has(g) ? mapUI.groups.delete(g) : mapUI.groups.add(g); renderMap(); });
      gbox.append(c);
    }
  }
  $$("#mapGroups .chip").forEach((c) => c.classList.toggle("on", mapUI.groups.has(c.dataset.g)));
  const favBtn = $("#mapFav");
  favBtn.classList.toggle("on", mapUI.fav);
  favBtn.setAttribute("aria-pressed", String(mapUI.fav));

  // Tabla
  const list = visibleArtists();
  const t = $("#mapTable");
  t.innerHTML = "";
  const head = el("div", "mrow mhead");
  for (const h of ["Artista", "Estilo", "Vibe e instrumentos", "BPM", "Nivel", "Oportunidad", "", ""]) head.append(el("span", null, h));
  t.append(head);
  if (mapUI.editing === "") t.append(editor(null));
  for (const a of list) t.append(mapUI.editing === a.id ? editor(a) : row(a));
  if (!list.length) {
    const vacio = mapUI.fav && !m.artists.some((a) => a.fav)
      ? "Todavía no marcaste favoritos: tocá la ☆ de una fila."
      : "No hay artistas con esos filtros.";
    t.append(el("p", "empty-row", vacio));
  }
  updateMeasureBtn(list);

  // Pedidos sin artista del mapa
  const un = $("#mapUnmatched");
  un.innerHTML = "";
  un.hidden = !m.unmatched.length;
  if (m.unmatched.length) {
    un.append(el("p", "lbl", `Pedidos que no nombran a nadie del mapa (${m.unmatched.length})`));
    for (const r of m.unmatched) {
      const li = el("div", "unm");
      li.append(el("span", "unm-c", `${PAIS[r.country] || "Otro"} · ${r.date}`), el("p", null, r.text));
      un.append(li);
    }
    un.append(el("p", "help", "Si alguno nombra a un artista que te sirve, sumalo con \"Agregar artista\" y la próxima lectura lo va a contar."));
  }

  // Descartados
  const d = $("#mapDiscarded");
  d.hidden = !m.discarded.length;
  $("summary", d).textContent = `Descartados (${m.discarded.length})`;
  const dl = $(".disc-list", d);
  dl.innerHTML = "";
  for (const a of m.discarded) {
    const r = el("div", "disc");
    r.append(el("span", null, a.name));
    const b = el("button", "link", "Recuperar");
    b.type = "button";
    b.addEventListener("click", async () => { state.map = await invoke("artist_restore", { id: a.id }); renderMap(); refreshSuggestions(); });
    r.append(b);
    dl.append(r);
  }
}

/** Orden: favoritos, más pedidos, mejor oportunidad, R&B primero, menos famosos antes. */
function rankArtists(a, b) {
  const lv = (x) => (x.opp ? x.opp.level : 1.5);
  const big = (x) => (/grande/i.test(x.level) ? 1 : 0);
  const g = (x) => ({ rnb: 0, rap: 1, trap: 2 }[x.group] ?? 3);
  return (Number(!!b.fav) - Number(!!a.fav)) || (b.requests - a.requests) || (lv(b) - lv(a)) || (big(a) - big(b)) || (g(a) - g(b)) || a.name.localeCompare(b.name);
}

/** Los artistas que se ven ahora, con el país, el grupo y el texto del buscador. */
function visibleArtists() {
  const m = state.map;
  if (!m) return [];
  const q = mapUI.q.trim().toLowerCase();
  return m.artists
    .filter((a) => !mapUI.fav || a.fav)
    .filter((a) => !mapUI.country || (a.countries || []).includes(mapUI.country))
    .filter((a) => !mapUI.groups.size || mapUI.groups.has(a.group))
    .filter((a) => !q || [a.name, ...a.aliases, a.style, a.vibe, a.city].join(" ").toLowerCase().includes(q))
    .sort(rankArtists);
}

/** De la lista, los que no tienen medición de menos de 14 días. */
function pendingMeasure(list) {
  const now = Math.floor(Date.now() / 1000);
  return list.filter((a) => !a.opp || now - a.opp.measured > 14 * DAY);
}

/** El botón dice cuántos va a medir: si sube mucho, conviene achicar los filtros. */
function updateMeasureBtn(list) {
  const b = $("#mapMeasure");
  if (!b || b.disabled) return;
  const n = pendingMeasure(list || visibleArtists()).length;
  b.textContent = n ? `Medir oportunidad (${n})` : "Medir oportunidad";
}

function row(a) {
  const r = el("div", "mrow");
  r.tabIndex = 0;
  r.setAttribute("role", "button");
  const n = el("span", "n");
  n.append(el("b", null, a.name));
  if (a.requests) n.append(el("span", "req", String(a.requests)));
  if (a.new) n.append(el("span", "newb", "nuevo"));
  n.append(el("small", null, [paisesTexto(a.countries), a.city].filter(Boolean).join(" · ")));
  const bpm = a.bpm_min ? (a.bpm_max && a.bpm_max !== a.bpm_min ? `${a.bpm_min}–${a.bpm_max}` : String(a.bpm_min)) : "—";
  r.append(n, el("span", "muted", a.style || "—"), el("span", "muted", a.vibe || "—"), el("span", "muted", bpm), el("span", "muted", a.level || "—"), barsEl(a.opp));
  const open = () => { mapUI.editing = a.id; renderMap(); };
  r.addEventListener("click", open);
  r.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  const star = el("button", `mrow-fav${a.fav ? " on" : ""}`, a.fav ? "★" : "☆");
  star.type = "button";
  star.title = a.fav ? `Sacar a ${a.name} de favoritos` : `Marcar a ${a.name} como favorito`;
  star.setAttribute("aria-label", star.title);
  star.setAttribute("aria-pressed", String(!!a.fav));
  star.addEventListener("keydown", (e) => e.stopPropagation());
  star.addEventListener("click", (e) => { e.stopPropagation(); toggleFav(a); });
  const x = el("button", "mrow-x", "×");
  x.type = "button";
  x.title = `Quitar a ${a.name} del mapa`;
  x.setAttribute("aria-label", `Quitar a ${a.name} del mapa`);
  x.addEventListener("keydown", (e) => e.stopPropagation());
  x.addEventListener("click", (e) => { e.stopPropagation(); removeArtist(a); });
  r.append(star, x);
  return r;
}

/** Marca o desmarca un favorito sin abrir la ficha. */
async function toggleFav(a) {
  const fav = !a.fav;
  try {
    state.map = await invoke("artist_fav", { id: a.id, fav });
  } catch (e) { toast(String(e)); return; }
  renderMap();
  refreshSuggestions();
  toast(fav ? `${a.name} está en favoritos` : `${a.name} salió de favoritos`);
  if (state.view === "probar") renderProbar();
}

/** Saca un artista del mapa de un clic, con deshacer en el aviso. */
async function removeArtist(a) {
  try {
    state.map = await invoke("artist_remove", { id: a.id });
  } catch (e) { toast(String(e)); return; }
  if (mapUI.editing === a.id) mapUI.editing = null;
  renderMap();
  refreshSuggestions();
  toast(`${a.name} quedó en Descartados`, {
    label: "Deshacer",
    fn: async () => {
      try { state.map = await invoke("artist_restore", { id: a.id }); } catch (e) { toast(String(e)); return; }
      renderMap();
      refreshSuggestions();
      toast(`${a.name} volvió al mapa`);
    },
  });
}

function editor(a) {
  const isNew = !a;
  a = a || { id: "", name: "", aliases: [], countries: ["MX"], city: "", group: "rnb", style: "", vibe: "", bpm_min: 0, bpm_max: 0, level: "Emergente" };
  const f = el("form", "medit");
  const field = (label, input) => { const w = el("label", "mf"); w.append(el("span", null, label), input); return w; };
  const inp = (v, ph = "") => { const i = el("input"); i.value = v ?? ""; i.placeholder = ph; return i; };
  const sel = (v, opts) => { const s = el("select"); for (const [k, l] of opts) { const o = el("option", null, l); o.value = k; s.append(o); } s.value = v; return s; };
  const name = inp(a.name, "Nombre"), aliases = inp(a.aliases.join(", "), "Otros nombres, separados por coma");
  const paises = inp(paisesTexto(a.countries), "México, Argentina"), city = inp(a.city, "Ciudad");
  const group = sel(a.group, GROUPS), style = inp(a.style, "Rap melódico con R&B"), vibe = inp(a.vibe, "Romántico, guitarras");
  const bmin = inp(a.bpm_min || "", "80"), bmax = inp(a.bpm_max || "", "95"), level = sel(a.level, [["Emergente", "Emergente"], ["Intermedio", "Intermedio"], ["Grande", "Grande"], ["A confirmar", "A confirmar"]]);
  if (![...level.options].some((o) => o.value === a.level)) { const o = el("option", null, a.level); o.value = a.level; level.append(o); level.value = a.level; }
  const grid = el("div", "mgrid");
  grid.append(field("Nombre", name), field("También aparece como", aliases), field("Países", paises), field("Ciudad", city), field("Grupo", group), field("Estilo", style), field("Vibe e instrumentos", vibe), field("BPM desde", bmin), field("BPM hasta", bmax), field("Nivel", level));
  f.append(grid);
  const fav = document.createElement("input");
  fav.type = "checkbox";
  fav.checked = !!a.fav;
  const favRow = el("label", "check");
  favRow.append(fav, el("span", null, "Favorito: sale primero en el mapa"));
  f.append(favRow);
  if (a.opp) f.append(el("p", "help", `${a.opp.label}: ${a.opp.why} (medido el ${new Date(a.opp.measured * 1000).toLocaleDateString("es-AR")})`));
  const act = el("div", "medit-actions");
  const btn = (t, cls, fn) => { const b = el("button", `btn small ${cls}`, t); b.type = "button"; b.addEventListener("click", fn); return b; };
  if (!isNew) {
    act.append(btn("Quitar del mapa", "ghost danger", () => { mapUI.editing = null; removeArtist(a); }));
    act.append(btn("Medir ahora", "ghost", () => measureIds([a.id])));
  }
  act.append(el("span", "grow"));
  act.append(btn("Cancelar", "ghost", () => { mapUI.editing = null; renderMap(); }));
  act.append(btn("Guardar", "accent", async () => {
    const num = (x) => parseInt(x.value, 10) || 0;
    const artist = { ...a, name: name.value, aliases: aliases.value.split(",").map((x) => x.trim()).filter(Boolean), countries: parsePaises(paises.value), city: city.value.trim(), group: group.value, style: style.value.trim(), vibe: vibe.value.trim(), bpm_min: num(bmin), bpm_max: num(bmax) || num(bmin), level: level.value, fav: fav.checked };
    try {
      state.map = await invoke("artist_save", { artist });
      mapUI.editing = null; renderMap(); refreshSuggestions();
    } catch (e) { toast(String(e)); }
  }));
  f.append(act);
  f.addEventListener("submit", (e) => e.preventDefault());
  setTimeout(() => name.focus(), 0);
  return f;
}

$("#mapFav").addEventListener("click", () => { mapUI.fav = !mapUI.fav; renderMap(); });
$("#mapSearch").addEventListener("input", (e) => { mapUI.q = e.target.value; renderMap(); });
$("#mapAdd").addEventListener("click", () => { mapUI.editing = ""; renderMap(); });
$("#mapSync").addEventListener("click", async () => {
  const b = $("#mapSync");
  b.disabled = true; b.textContent = "Leyendo…";
  try {
    state.map = await invoke("artists_sync");
    renderMap(); refreshSuggestions();
    toast(`Leí ${state.map.total_requests} pedidos`);
  } catch (e) { toast(String(e)); }
  b.disabled = false; b.textContent = "Leer pedidos de Notion";
});
/** Mide solo los artistas que se ven con los filtros actuales, salteando los medidos hace menos de 14 días. */
async function measureFiltered() {
  const list = visibleArtists();
  if (!list.length) { toast("No hay artistas con esos filtros"); return; }
  const ids = pendingMeasure(list).map((a) => a.id);
  if (!ids.length) { toast("Los artistas filtrados ya están medidos"); return; }
  await measureIds(ids);
}
$("#mapMeasure").addEventListener("click", () => measureFiltered());

async function measureIds(ids) {
  const b = $("#mapMeasure");
  b.disabled = true; b.textContent = "Midiendo…";
  try {
    const msg = await invoke("artists_measure", { ids });
    toast(msg);
  } catch (e) { toast(String(e)); }
  b.disabled = false;
  await loadMap();
  refreshSuggestions();
  updateMeasureBtn();
  loadCuota();
}

/* ---------- probar búsqueda ---------- */

const probeUI = { name: "", result: null, error: "", measuring: false };

/** "NSQK type beat" → "NSQK": se acepta el nombre solo o con el "type beat" pegado. */
function probeName(q) {
  const n = String(q || "")
    .replace(/\s+(type|tipo)\s*(beat|bit|beats|bits)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return /^(type|tipo)\s*(beat|bit|beats|bits)$/i.test(n) ? "" : n;
}

/** Versión de lo guardado en localStorage: si cambia el criterio de puntaje se sube, y se vuelve a medir. */
const PROBE_CACHE_V = 3;

/** Lo medido acá se guarda 14 días: probar dos veces el mismo nombre no gasta cuota. */
function probeCached(name) {
  const c = store.get("probeCache") || {};
  const o = c[foldName(name)];
  const now = Math.floor(Date.now() / 1000);
  // El "v" descarta lo guardado por una versión anterior: si cambió el criterio, se vuelve a medir.
  return o && o.v === PROBE_CACHE_V && now - o.measured <= 14 * DAY ? o : null;
}

function probeRemember(name, o) {
  const now = Math.floor(Date.now() / 1000);
  const c = store.get("probeCache") || {};
  for (const k of Object.keys(c)) if (!c[k] || c[k].v !== PROBE_CACHE_V || now - c[k].measured > 14 * DAY) delete c[k];
  c[foldName(name)] = { ...o, v: PROBE_CACHE_V };
  store.set("probeCache", c);
}

function renderProbar() {
  const box = $("#probeResult");
  const go = $("#probeGo");
  box.innerHTML = "";
  if (probeUI.measuring) {
    box.hidden = false;
    box.append(el("p", "probe-wait", `Midiendo "${probeUI.name} type beat" en YouTube…`));
    go.disabled = true;
    go.textContent = "Midiendo…";
    return;
  }
  go.disabled = false;
  go.textContent = "Probar";
  if (probeUI.error) {
    box.hidden = false;
    box.append(el("p", "probe-err", probeUI.error));
    return;
  }
  const o = probeUI.result;
  if (!o) { box.hidden = true; return; }
  box.hidden = false;
  const inMap = findArtist(probeUI.name);
  const lvl = el("p", "probe-lvl");
  lvl.append(barsEl(o), el("span", null, ` ${o.label}`));
  box.append(el("h2", "probe-name", probeUI.name), lvl, el("p", "probe-why", o.why));

  const big = Math.round((o.big_share || 0) * 100);
  const meta = el("dl", "meta probe-meta");
  metaRows(meta, [
    ["Videos del último mes", o.recent30 >= 100 ? "más de 100" : String(o.recent30)],
    ["Canales grandes", `${big}% de los primeros`],
    ["Vistas medianas", o.median_views ? o.median_views.toLocaleString("es-AR") : "—"],
    ["Muestra", o.samples ? `${o.samples} ${o.samples === 1 ? "video" : "videos"} de los últimos 90 días` : "—"],
    ["Medido", new Date(o.measured * 1000).toLocaleDateString("es-AR", { day: "numeric", month: "long" })],
    ["En el mapa", inMap ? "Sí" : "No"],
  ]);
  box.append(meta);

  const act = el("div", "probe-actions");
  if (inMap) {
    const b = el("button", "btn ghost small", "Ver en el mapa");
    b.type = "button";
    b.addEventListener("click", () => { mapUI.editing = inMap.id; show("mapa"); });
    act.append(b);
    const f = el("button", `btn ghost small${inMap.fav ? " on" : ""}`, inMap.fav ? "★ En favoritos" : "☆ Marcar favorito");
    f.type = "button";
    f.addEventListener("click", () => toggleFav(inMap));
    act.append(f);
  } else {
    const b = el("button", "btn accent small", "Agregar a mi mapa");
    b.type = "button";
    b.addEventListener("click", addFromProbe);
    act.append(b);
  }
  box.append(act);
}

async function probeSearch() {
  const name = probeName($("#probeQ").value);
  if (!name) { $("#probeQ").focus(); return; }
  probeUI.name = name;
  probeUI.error = "";
  const cached = probeCached(name);
  if (cached) {
    probeUI.result = cached;
    probeUI.measuring = false;
    renderProbar();
    return;
  }
  probeUI.result = null;
  probeUI.measuring = true;
  renderProbar();
  try {
    const o = await invoke("artist_opportunity", { name });
    probeRemember(name, o);
    probeUI.result = o;
  } catch (e) {
    probeUI.error = String(e);
  }
  probeUI.measuring = false;
  renderProbar();
  loadCuota();
}

/** Suma al mapa lo que se midió acá, con la medición ya hecha: no vuelve a gastar cuota. */
async function addFromProbe() {
  const o = probeUI.result;
  if (!o) return;
  const artist = {
    id: "", name: probeUI.name, aliases: [], countries: ["otro"], city: "", group: "rnb",
    style: "", vibe: "", bpm_min: 0, bpm_max: 0, level: "A confirmar", fav: true,
    requests: 0, requests_mx: 0, requests_us: 0, new: false, opp: o,
  };
  try {
    state.map = await invoke("artist_save", { artist });
  } catch (e) { toast(String(e)); return; }
  refreshSuggestions();
  const added = findArtist(probeUI.name);
  toast(`${probeUI.name} está en el mapa`);
  if (added) {
    mapUI.editing = added.id;
    // Se limpian los filtros para que el recién agregado se vea y su ficha quede abierta.
    mapUI.country = "";
    mapUI.groups.clear();
    mapUI.q = "";
    $("#mapSearch").value = "";
  }
  show("mapa");
}

$("#probeQ").addEventListener("input", (e) => {
  $("#probeWhat").textContent = probeName(e.target.value) || "artista";
});
$("#probeForm").addEventListener("submit", (e) => { e.preventDefault(); probeSearch(); });

/* ---------- Explorar cruces ---------- */

const COSTO_CRUCE = 102;
const crucesUI = { abiertos: new Set(), artista: "", lista: [], marcados: new Set(), cargando: false, midiendo: false, error: "", nota: "" };
const NIVEL_DEM = { 3: "Demanda alta", 2: "Demanda media", 1: "Demanda baja" };

function crucesPendientes() {
  return crucesUI.lista.filter((c) => crucesUI.marcados.has(c.texto) && !probeCached(c.texto));
}

function renderCruces() {
  const box = $("#crucesBox");
  box.innerHTML = "";
  const go = $("#crucesGo");
  go.disabled = crucesUI.cargando || crucesUI.midiendo;
  go.textContent = crucesUI.cargando ? "Explorando…" : "Explorar cruces";
  if (crucesUI.cargando) {
    box.hidden = false;
    box.append(el("p", "probe-wait", `Buscando qué cruces se buscan con "${crucesUI.artista}" en EE. UU. y México… Tarda un minuto y no gasta cuota.`));
    return;
  }
  if (crucesUI.error) { box.hidden = false; box.append(el("p", "probe-err", crucesUI.error)); return; }
  if (!crucesUI.artista) { box.hidden = true; return; }
  box.hidden = false;
  box.append(el("h2", null, `Cruces de ${crucesUI.artista}`));
  if (!crucesUI.lista.length) {
    box.append(el("p", "cruces-sub", "El autocompletado no mostró cruces para este nombre. Puede ser que casi nadie lo busque como type beat."));
    return;
  }
  box.append(el("p", "cruces-sub", "Ordenados por cuánto aparecen en el autocompletado de YouTube. Es popularidad relativa, no cantidad de búsquedas. Los 10 primeros vienen tildados; medí solo los que te interesen."));

  const tools = el("div", "cruces-tools");
  const all = el("button", "btn ghost small", "Tildar todo");
  all.type = "button";
  all.addEventListener("click", () => { crucesUI.lista.forEach((c) => crucesUI.marcados.add(c.texto)); renderCruces(); });
  const none = el("button", "btn ghost small", "Destildar todo");
  none.type = "button";
  none.addEventListener("click", () => { crucesUI.marcados.clear(); renderCruces(); });
  tools.append(all, none);
  box.append(tools);

  const ul = el("ul", "cruces-list");
  for (const c of crucesUI.lista) {
    const li = el("li", "cruces-row");
    const lab = el("label");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = crucesUI.marcados.has(c.texto);
    cb.disabled = crucesUI.midiendo;
    cb.addEventListener("change", () => { cb.checked ? crucesUI.marcados.add(c.texto) : crucesUI.marcados.delete(c.texto); renderCruces(); });
    const paises = c.paises.map((p) => (p === "MX" ? "MX" : "EE. UU.")).join(" y ");
    const name = el("button", "cruces-name", `${c.texto} type beat`);
    name.type = "button";
    name.setAttribute("aria-expanded", String(crucesUI.abiertos.has(c.texto)));
    name.addEventListener("click", (e) => {
      e.preventDefault();
      crucesUI.abiertos.has(c.texto) ? crucesUI.abiertos.delete(c.texto) : crucesUI.abiertos.add(c.texto);
      renderCruces();
    });
    name.title = `Aparece ${c.apariciones} ${c.apariciones === 1 ? "vez" : "veces"} · mejor lugar: ${c.mejor_pos} · ${paises}`;
    const dem = el("span", "cruces-dem", NIVEL_DEM[c.nivel] || "");
    lab.append(cb, name, dem);
    const res = el("span", "cruces-res");
    const o = probeCached(c.texto);
    if (findArtist(c.texto)) res.append(el("span", "cruces-mapa", "★ En el mapa"));
    if (o) res.append(barsEl(o), el("span", null, o.label));
    else if (crucesUI.midiendo && crucesUI.marcados.has(c.texto)) res.append(el("span", null, "Midiendo…"));
    li.append(lab, res);
    ul.append(li);
    if (crucesUI.abiertos.has(c.texto)) ul.append(detalleCruce(c, o));
  }
  box.append(ul);

  const pend = crucesPendientes();
  const foot = el("div", "cruces-foot");
  const med = el("button", "btn accent", crucesUI.midiendo ? "Midiendo…" : "Medir seleccionadas");
  med.type = "button";
  med.disabled = crucesUI.midiendo || !pend.length;
  med.addEventListener("click", crucesMedir);
  const marcados = crucesUI.lista.filter((c) => crucesUI.marcados.has(c.texto)).length;
  const ya = marcados - pend.length;
  const costo = pend.length * COSTO_CRUCE;
  foot.append(med, el("p", "cruces-cost", pend.length
    ? `${pend.length} por medir · unas ${costo.toLocaleString("es-AR")} unidades de las 10.000 diarias${ya ? ` · ${ya} ya medidas, no gastan` : ""}`
    : marcados ? "Las tildadas ya están medidas" : "Tildá las que quieras medir"));
  box.append(foot);
  if (crucesUI.nota) box.append(el("p", "cruces-sub", crucesUI.nota));

  const links = el("div", "cruces-links");
  const q = encodeURIComponent(crucesUI.artista + " type beat");
  for (const [txt, url] of [["Ver en Google Trends", `https://trends.google.com/trends/explore?gprop=youtube&q=${q}`], ["Ver en YouTube", `https://www.youtube.com/results?search_query=${q}`]]) {
    const a = el("a", null, txt);
    a.href = url;
    a.addEventListener("click", (e) => { e.preventDefault(); invoke("abrir_url", { url }).catch(() => {}); });
    links.append(a);
  }
  box.append(links);
}

/** "justin bieber x sza" -> "Justin Bieber x SZA" no se puede adivinar: se capitaliza cada palabra menos la "x". */
function nombreCruce(t) {
  return t.split(" ").map((w) => (w === "x" ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}

function detalleCruce(c, o) {
  const li = el("li", "cruces-det");
  const paises = c.paises.map((p) => (p === "MX" ? "México" : "EE. UU.")).join(" y ");
  if (o) {
    const lvl = el("p", "probe-lvl");
    lvl.append(barsEl(o), el("span", null, ` ${o.label}`));
    li.append(lvl, el("p", "probe-why", o.why));
  } else {
    li.append(el("p", "probe-why", "Todavía sin medir la competencia. Medirla gasta unas 102 unidades."));
  }
  const meta = el("dl", "meta probe-meta");
  const big = o ? Math.round((o.big_share || 0) * 100) : 0;
  metaRows(meta, [
    ["Demanda (autocompletado)", `${NIVEL_DEM[c.nivel] || ""} · apareció ${c.apariciones} ${c.apariciones === 1 ? "vez" : "veces"}, mejor lugar ${c.mejor_pos}`],
    ["Países", paises],
    ...(o ? [
      ["Videos del último mes", o.recent30 >= 100 ? "más de 100" : String(o.recent30)],
      ["Canales grandes", `${big}% de los primeros`],
      ["Vistas medianas", o.median_views ? o.median_views.toLocaleString("es-AR") : "—"],
      ["Muestra", o.samples ? `${o.samples} ${o.samples === 1 ? "video" : "videos"} de los últimos 90 días` : "—"],
      ["Medido", new Date(o.measured * 1000).toLocaleDateString("es-AR", { day: "numeric", month: "long" })],
    ] : []),
  ]);
  li.append(meta);
  const act = el("div", "probe-actions");
  if (!o) {
    const m = el("button", "btn accent small", crucesUI.midiendo ? "Midiendo…" : "Medir este");
    m.type = "button";
    m.disabled = crucesUI.midiendo;
    m.addEventListener("click", () => crucesMedirUno(c.texto));
    act.append(m);
  }
  const inMap = findArtist(c.texto);
  if (inMap) {
    const b = el("button", "btn ghost small", "Ver en el mapa");
    b.type = "button";
    b.addEventListener("click", () => { mapUI.editing = inMap.id; show("mapa"); });
    const f = el("button", `btn ghost small${inMap.fav ? " on" : ""}`, inMap.fav ? "★ En favoritos" : "☆ Marcar favorito");
    f.type = "button";
    f.addEventListener("click", async () => { await toggleFav(inMap); renderCruces(); });
    act.append(b, f);
  } else {
    const b = el("button", "btn accent small", "Agregar a mi mapa");
    b.type = "button";
    b.addEventListener("click", () => crucesAgregar(c, o));
    act.append(b);
  }
  li.append(act);
  return li;
}

async function crucesMedirUno(texto) {
  crucesUI.midiendo = true;
  crucesUI.nota = "";
  renderCruces();
  try { crucesUI.nota = await invoke("cruces_medir", { terminos: [texto] }); } catch (e) { crucesUI.nota = String(e); }
  crucesUI.midiendo = false;
  renderCruces();
  loadCuota();
}

/** Suma el cruce completo al mapa. Si ya se midió, la medición viaja con él y no gasta cuota. */
async function crucesAgregar(c, o) {
  const nombre = nombreCruce(c.texto);
  const artist = {
    id: "", name: nombre, aliases: [], countries: c.paises.length ? c.paises : ["otro"], city: "", group: "rnb",
    style: "", vibe: "", bpm_min: 0, bpm_max: 0, level: "A confirmar", fav: true,
    requests: 0, requests_mx: 0, requests_us: 0, new: false, opp: o || null,
  };
  try {
    state.map = await invoke("artist_save", { artist });
  } catch (e) { toast(String(e)); return; }
  refreshSuggestions();
  toast(`${nombre} está en el mapa`);
  renderCruces();
}

async function crucesExplorar() {
  const name = probeName($("#probeQ").value);
  if (!name) { $("#probeQ").focus(); return; }
  crucesUI.artista = name;
  crucesUI.error = "";
  crucesUI.nota = "";
  crucesUI.lista = [];
  crucesUI.marcados = new Set();
  crucesUI.abiertos = new Set();
  crucesUI.cargando = true;
  renderCruces();
  try {
    crucesUI.lista = await invoke("cruces_explorar", { artista: name, paises: ["US", "MX"] });
    crucesUI.marcados = new Set(crucesUI.lista.slice(0, 10).map((c) => c.texto));
  } catch (e) {
    crucesUI.error = String(e);
  }
  crucesUI.cargando = false;
  renderCruces();
}

async function crucesMedir() {
  const terminos = crucesPendientes().map((c) => c.texto);
  if (!terminos.length) return;
  crucesUI.midiendo = true;
  crucesUI.nota = "";
  renderCruces();
  try {
    crucesUI.nota = await invoke("cruces_medir", { terminos });
  } catch (e) {
    crucesUI.nota = String(e);
  }
  crucesUI.midiendo = false;
  renderCruces();
  loadCuota();
}

T.event.listen("cruces-opp", (e) => {
  probeRemember(e.payload.texto, e.payload.opp);
  renderCruces();
});

$("#crucesGo").addEventListener("click", crucesExplorar);

/* ---------- Descubrir: artistas intermedios ---------- */

const descUI = { tab: "mapa", generos: null, paises: null, pais: "", fuera: false, buscando: false, midiendo: false, datos: null, lista: [] };

$$(".map-tabs button").forEach((b) => b.addEventListener("click", () => {
  descUI.tab = b.dataset.tab;
  $$(".map-tabs button").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
  $("#mapMain").hidden = descUI.tab !== "mapa";
  $("#mapDesc").hidden = descUI.tab !== "descubrir";
  $(".map-actions").hidden = descUI.tab !== "mapa";
  if (descUI.tab === "descubrir") loadDescubrir();
}));

const nfans = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(".", ",")} M` : n >= 1e3 ? `${Math.round(n / 1e3)} mil` : String(n || 0));
const numero = (v) => parseInt(String(v).replace(/\D/g, ""), 10) || 0;

async function loadDescubrir() {
  let r;
  try { r = await invoke("descubrir_get"); } catch (e) { toast(String(e)); return; }
  descUI.datos = r.datos;
  descUI.lista = r.generos;
  if (!descUI.generos) {
    descUI.generos = new Set(r.datos.generos?.length ? r.datos.generos : r.generos.filter((g) => g.prioritario).map((g) => g.id));
  }
  if (!descUI.paises) descUI.paises = new Set(r.datos.paises?.length ? r.datos.paises : ["MX", "US"]);
  $("#descMin").value = r.datos.fans_min.toLocaleString("es-AR");
  $("#descMax").value = r.datos.fans_max.toLocaleString("es-AR");
  $("#descMaxUs").value = r.datos.fans_max_us.toLocaleString("es-AR");
  renderDescubrir();
}

function renderDescPaises() {
  const box = $("#descPaises");
  box.innerHTML = "";
  for (const [v, t] of [["MX", "México"], ["US", "EE. UU."]]) {
    const on = descUI.paises.has(v);
    const b = el("button", `chip${on ? " on" : ""}`, t);
    b.type = "button";
    b.setAttribute("aria-pressed", String(on));
    b.disabled = descUI.buscando;
    b.addEventListener("click", () => {
      on ? descUI.paises.delete(v) : descUI.paises.add(v);
      renderDescPaises();
    });
    box.append(b);
  }
}

function renderDescGeneros() {
  renderDescPaises();
  const box = $("#descGeneros");
  box.innerHTML = "";
  for (const g of descUI.lista) {
    const b = el("button", `chip${descUI.generos.has(g.id) ? " on" : ""}`, g.nombre);
    b.type = "button";
    b.setAttribute("aria-pressed", String(descUI.generos.has(g.id)));
    b.title = g.prioritario ? "Prioritario" : "Secundario";
    b.disabled = descUI.buscando;
    b.addEventListener("click", () => {
      descUI.generos.has(g.id) ? descUI.generos.delete(g.id) : descUI.generos.add(g.id);
      renderDescGeneros();
    });
    box.append(b);
  }
}

function enRango(c) {
  const d = descUI.datos;
  const max = c.country === "US" ? Math.min(d.fans_max, d.fans_max_us) : d.fans_max;
  return c.fans >= d.fans_min && c.fans <= max;
}

function descVisibles() {
  const d = descUI.datos;
  if (!d) return [];
  const pais = (c) => (descUI.pais === "?" ? !c.country : descUI.pais ? c.country === descUI.pais : !!c.country);
  return d.candidatos.filter((c) => (descUI.fuera || enRango(c)) && pais(c));
}

function renderDescubrir() {
  const d = descUI.datos;
  if (!d) return;
  renderDescGeneros();
  $("#descBuscar").disabled = descUI.buscando;
  $("#descBuscar").textContent = descUI.buscando ? "Buscando…" : "Buscar artistas";
  const hay = d.candidatos.length > 0;
  $("#descBar").hidden = !hay;
  $("#descTable").hidden = !hay;
  $("#descLegend").hidden = !hay;
  if (!hay) {
    if (!descUI.buscando) $("#descProg").hidden = !!d.buscado ? false : true;
    if (d.buscado && !descUI.buscando) $("#descProg").textContent = "No apareció ningún artista nuevo con esos géneros. Probá sumando otros.";
    return;
  }

  // País
  const pais = $("#descPais");
  pais.innerHTML = "";
  const opciones = [["", "Todos"], ...(d.paises || []).map((p) => [p, PAIS[p] || p])];
  if (d.candidatos.some((c) => !c.country)) opciones.push(["?", "País desconocido"]);
  for (const [v, t] of opciones) {
    const b = el("button", `chip${descUI.pais === v ? " on" : ""}`, t);
    b.type = "button";
    b.addEventListener("click", () => { descUI.pais = v; renderDescubrir(); });
    pais.append(b);
  }
  $("#descFuera").classList.toggle("on", descUI.fuera);
  $("#descFuera").setAttribute("aria-pressed", String(descUI.fuera));

  const vis = descVisibles();
  const sinMedir = vis.filter((c) => !c.opp);
  const m = $("#descMedir");
  m.disabled = descUI.midiendo || !sinMedir.length;
  m.textContent = descUI.midiendo ? "Midiendo…" : sinMedir.length ? `Medir competencia (${sinMedir.length})` : "Todos medidos";

  const t = $("#descTable");
  t.innerHTML = "";
  const head = el("div", "drow head");
  for (const h of ["Artista", "Fans", "País", "Demanda", "Competencia", ""]) head.append(el("span", null, h));
  t.append(head);
  const maxAp = Math.max(1, ...d.candidatos.map((c) => c.apariciones));
  // Orden: los medidos con mejor oportunidad primero, después por demanda
  const orden = [...vis].sort((a, b) => (b.opp?.level || 0) - (a.opp?.level || 0) || b.apariciones - a.apariciones);
  for (const c of orden) {
    const r = el("div", `drow${enRango(c) ? "" : " fuera"}`);
    const who = el("div", "who");
    const img = el("img");
    img.alt = "";
    if (c.foto) img.src = c.foto;
    const nm = el("div");
    nm.append(el("b", null, c.name), el("small", null, c.generos.map((g) => descUI.lista.find((x) => x.id === g)?.nombre || g).join(", ")));
    who.append(img, nm);
    const dem = el("span", "dem");
    const nivel = Math.max(1, Math.round((c.apariciones / maxAp) * 5));
    for (let i = 1; i <= 5; i++) dem.append(el("i", i <= nivel ? "on" : ""));
    dem.title = `Aparece en ${c.apariciones} ${c.apariciones === 1 ? "búsqueda" : "búsquedas"} de YouTube`;
    const comp = el("span");
    if (c.opp) { comp.append(barsEl(c.opp)); comp.title = `${c.opp.label}. ${c.opp.why}`; }
    else comp.append(el("span", "muted", "Sin medir"));
    const acts = el("div", "acts");
    const link = (txt, url) => { const b = el("button", "btn ghost small", txt); b.type = "button"; b.addEventListener("click", () => abrirUrl(url)); return b; };
    acts.append(
      link("Spotify", `https://open.spotify.com/search/${encodeURIComponent(c.name)}/artists`),
      link("YouTube Music", `https://music.youtube.com/search?q=${encodeURIComponent(c.name)}`),
    );
    const add = el("button", "btn accent small", "Agregar al mapa");
    add.type = "button";
    add.addEventListener("click", () => descAgregar(c));
    const des = el("button", "btn ghost small", "Descartar");
    des.type = "button";
    des.addEventListener("click", () => descDescartar(c));
    acts.append(add, des);
    r.append(who, el("span", "num", nfans(c.fans)), el("span", null, c.country ? (PAIS[c.country] || c.country) : "—"), dem, comp, acts);
    t.append(r);
  }
  if (!orden.length) t.append(el("p", "drow", descUI.fuera ? "Ninguno con ese país." : "Ninguno en el rango de fans con ese país. Probá ampliar el rango o mostrar los que están fuera."));
}

$("#descBuscar").addEventListener("click", async () => {
  if (descUI.buscando) return;
  const fans_min = numero($("#descMin").value), fans_max = numero($("#descMax").value), fans_max_us = numero($("#descMaxUs").value);
  if (!fans_max || fans_max <= fans_min || !fans_max_us) { toast("Revisá el rango de fans"); return; }
  if (!descUI.paises.size) { toast("Elegí México, EE. UU. o los dos"); return; }
  descUI.buscando = true;
  $("#descProg").hidden = false;
  $("#descProg").textContent = "Arrancando…";
  renderDescubrir();
  try {
    descUI.datos = await invoke("descubrir_buscar", { generos: [...descUI.generos], paises: [...descUI.paises], fansMin: fans_min, fansMax: fans_max, fansMaxUs: fans_max_us });
    const n = descUI.datos.candidatos.filter(enRango).length;
    $("#descProg").textContent = `Listo: ${descUI.datos.candidatos.length} artistas que se buscan como "type beat", ${n} en tu rango de fans.`;
  } catch (e) {
    $("#descProg").textContent = String(e);
  }
  descUI.buscando = false;
  renderDescubrir();
});

for (const id of ["#descMin", "#descMax", "#descMaxUs"]) {
  $(id).addEventListener("change", async () => {
    const fans_min = numero($("#descMin").value), fans_max = numero($("#descMax").value), fans_max_us = numero($("#descMaxUs").value);
    if (!fans_max || fans_max <= fans_min || !fans_max_us || !descUI.datos) return;
    try { descUI.datos = await invoke("descubrir_rango", { fansMin: fans_min, fansMax: fans_max, fansMaxUs: fans_max_us }); } catch (e) { toast(String(e)); }
    $("#descMin").value = fans_min.toLocaleString("es-AR");
    $("#descMax").value = fans_max.toLocaleString("es-AR");
    $("#descMaxUs").value = fans_max_us.toLocaleString("es-AR");
    renderDescubrir();
  });
}

$("#descFuera").addEventListener("click", () => { descUI.fuera = !descUI.fuera; renderDescubrir(); });

$("#descMedir").addEventListener("click", async () => {
  const nombres = descVisibles().filter((c) => !c.opp).map((c) => c.name);
  if (!nombres.length || descUI.midiendo) return;
  let cuota = null;
  try { cuota = await invoke("cuota_get"); } catch {}
  const costo = nombres.length * 102;
  const entran = cuota ? Math.floor(cuota.restantes / 102) : nombres.length;
  const aviso = cuota
    ? `Medir ${nombres.length} ${nombres.length === 1 ? "artista gasta" : "artistas gasta"} ${costo.toLocaleString("es-AR")} de las ${cuota.restantes.toLocaleString("es-AR")} unidades que quedan hoy.${entran < nombres.length ? ` Alcanza para ${entran}: se miden los primeros y el resto mañana.` : ""}`
    : `Medir ${nombres.length} artistas gasta ${costo.toLocaleString("es-AR")} unidades de cuota.`;
  if (!(await T.dialog.confirm(aviso, { title: "Medir competencia", okLabel: "Medir", cancelLabel: "Cancelar" }))) return;
  descUI.midiendo = true;
  renderDescubrir();
  try { toast(await invoke("descubrir_medir", { nombres })); } catch (e) { toast(String(e)); }
  descUI.midiendo = false;
  loadDescubrir();
  loadCuota();
});

async function descAgregar(c) {
  try {
    state.map = await invoke("descubrir_agregar", { name: c.name });
  } catch (e) { toast(String(e)); return; }
  descUI.datos.candidatos = descUI.datos.candidatos.filter((x) => x.name !== c.name);
  refreshSuggestions();
  toast(`${c.name} está en tu mapa`);
  renderDescubrir();
}

async function descDescartar(c) {
  try { descUI.datos = await invoke("descubrir_descartar", { name: c.name }); } catch (e) { toast(String(e)); return; }
  renderDescubrir();
}

T.event.listen("descubrir", (e) => {
  const p = e.payload;
  $("#descProg").hidden = false;
  $("#descProg").textContent = `Paso ${p.fase} de 3 · ${p.msg}: ${p.hechos} de ${p.total}`;
});
T.event.listen("descubrir-opp", (e) => {
  const c = descUI.datos?.candidatos.find((x) => x.name === e.payload.name);
  if (c) { c.opp = e.payload.opp; renderDescubrir(); }
});

/* ---------- cuota de búsquedas de YouTube ---------- */

/** "mañana a las 05:00" o "el 4 de diciembre a las 05:00", en la hora de tu PC. */
function formatoRenueva(ts) {
  const d = new Date(ts * 1000);
  const manana = new Date();
  manana.setDate(manana.getDate() + 1);
  const dia = d.toDateString() === manana.toDateString()
    ? "mañana"
    : `el ${d.toLocaleDateString("es-AR", { day: "numeric", month: "long" })}`;
  const hora = d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  return `${dia} a las ${hora}`;
}

async function loadCuota() {
  try {
    state.cuota = await invoke("cuota_get");
  } catch {
    state.cuota = null;
  }
  renderCuota();
}

function renderCuota() {
  const box = $("#cuotaBox");
  const c = state.cuota;
  if (!c) { box.hidden = true; return; }
  box.hidden = false;
  const pct = Math.max(0, Math.min(100, (c.restantes / c.total) * 100));
  const fill = $("#cuotaFill");
  fill.style.width = `${pct}%`;
  fill.classList.toggle("poco", pct <= 15);
  const cuando = formatoRenueva(c.renueva);
  const med = c.mediciones;
  $("#cuotaTexto").textContent = med > 0
    ? `${med} ${med === 1 ? "medición" : "mediciones"} · ${c.restantes.toLocaleString("es-AR")} de ${c.total.toLocaleString("es-AR")} unidades`
    : "Sin unidades hasta que se renueve";
  $("#cuotaNota").textContent = med > 0
    ? `Cada medición gasta unas ${c.costo} unidades. Se renueva ${cuando}. Cuenta lo que gastó esta app.`
    : `Se renueva ${cuando}. Cada medición gasta unas ${c.costo} unidades.`;
}

/* ---------- artista de referencia: comparación y sugeridos ---------- */

const GENRE_GROUP = { "R&B": "rnb", Soul: "rnb", Newjazz: "rnb", POP: "rnb", "Reggaetón": "rnb", Afro: "rnb", "Hip-Hop": "rap", Trap: "trap", Plugg: "trap", Y2K: "trap" };

function findArtist(name) {
  const n = foldName(name);
  return state.map?.artists.find((a) => foldName(a.name) === n || a.aliases.some((x) => foldName(x) === n));
}

function renderArtistPop() {
  const pop = $("#artPop");
  const names = $("#f-artist").value.split(/\s+x\s+|,|&/i).map((x) => x.trim()).filter((x) => x.length >= 2).slice(0, 4);
  pop.innerHTML = "";
  pop.hidden = !names.length || document.activeElement !== $("#f-artist") && !pop.matches(":hover");
  for (const name of names) {
    const a = findArtist(name);
    const r = el("div", "ap-row");
    const n = el("div", "ap-n");
    n.append(el("b", null, a ? a.name : name), el("small", null, a ? [paisesTexto(a.countries), a.style].filter(Boolean).join(" · ") : "No está en el mapa"));
    const o = a?.opp || state.oppCache?.[name.toLowerCase()];
    r.append(n, barsEl(o));
    if (o) r.append(el("p", "ap-why", `${o.label}. ${o.why}`));
    else {
      const b = el("button", "link", "Medir");
      b.type = "button";
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", async () => {
        b.textContent = "Midiendo…";
        try {
          const res = await invoke("artist_opportunity", { name });
          state.oppCache = { ...(state.oppCache || {}), [name.toLowerCase()]: res };
          if (a) await loadMapQuiet();
        } catch (e) { toast(String(e)); }
        renderArtistPop();
      });
      r.append(b);
    }
    pop.append(r);
  }
}

async function loadMapQuiet() {
  try { state.map = await invoke("artists_get"); } catch {}
  renderIdiomaDet();
  refreshPreview();
}

$("#f-artist").addEventListener("input", renderArtistPop);
$("#f-artist").addEventListener("focus", renderArtistPop);
$("#f-artist").addEventListener("blur", () => setTimeout(() => { if (!$("#artPop").matches(":hover")) $("#artPop").hidden = true; }, 150));

function refreshSuggestions() {
  const card = $("#sugCard");
  if (!state.map) { card.hidden = true; return; }
  const input = readInput();
  const groups = new Set(input.generos.map((g) => GENRE_GROUP[g]).filter(Boolean));
  if (!groups.size) groups.add("rnb");
  const bpm = parseInt(input.bpm, 10) || 0;
  const fits = (a) => !bpm || !a.bpm_min || [bpm, bpm * 2, Math.round(bpm / 2)].some((x) => x >= a.bpm_min - 5 && x <= (a.bpm_max || a.bpm_min) + 5);
  const used = new Set($("#f-artist").value.split(/\s+x\s+|,/i).map((x) => x.trim().toLowerCase()));
  const list = state.map.artists.filter((a) => groups.has(a.group) && fits(a) && !/grande/i.test(a.level) && !used.has(a.name.toLowerCase())).sort(rankArtists).slice(0, 6);
  card.hidden = !list.length;
  const label = [...groups].map((g) => GROUPS.find((x) => x[0] === g)?.[1]).join(" · ");
  $("#sugLabel").textContent = `Sugeridos para ${label}${bpm ? ` · ${bpm} BPM` : ""}`;
  const box = $("#artSug");
  box.innerHTML = "";
  for (const a of list) {
    const c = el("button", `pill o${a.opp ? a.opp.level : 0}`, a.name);
    c.type = "button";
    c.title = a.opp ? `${a.opp.label}. ${a.opp.why}` : `${a.style}. Sin medir todavía.`;
    c.addEventListener("click", () => {
      const f = $("#f-artist");
      const cur = f.value.split(/\s+x\s+/i).map((x) => x.trim()).filter(Boolean);
      f.value = (cur.length >= 1 && cur.length < 2 ? [...cur, a.name] : [a.name]).join(" x ");
      changed(); refreshSuggestions();
    });
    box.append(c);
  }
}

/* ---------- inicio ---------- */

async function main() {
  const key = $("#f-key");
  for (const k of KEYS) key.add(new Option(k, k));
  buildChips("#c-genero", GENEROS, "genero");
  buildChips("#c-mood", MOODS, "mood");
  buildChips("#c-instr", INSTR, "instr", 3);
  $("#f-bpm").addEventListener("input", (e) => (e.target.value = e.target.value.replace(/\D/g, "")));
  $$("#beatForm input, #beatForm select").forEach((e) => e.addEventListener("input", changed));
  $("#beatForm").addEventListener("submit", (e) => e.preventDefault());
  $$("#ytSeg button").forEach((b) => b.addEventListener("click", () => { setPrivacy(b.dataset.p); changed(); }));
  $("#ytTz").textContent = `hora de tu PC (${Intl.DateTimeFormat().resolvedOptions().timeZone.split("/").pop().replace(/_/g, " ")})`;

  await loadSettings();
  writeInput(store.get("borrador") || {});
  setPreview("yt");
  refreshPreview();
  renderPublish();
  await renderRecent();
  await loadMapQuiet();
  refreshSuggestions();
  await initDragDrop();
  await T.event.listen("oportunidad", (e) => {
    const a = state.map?.artists.find((x) => x.id === e.payload.id);
    if (a) { a.opp = e.payload.opp; if (state.view === "mapa") renderMap(); }
  });

  await T.event.listen("trabajo", (e) => {
    if (state.job && e.payload.handle === state.job.handle) { state.job = e.payload; renderJob(); }
    if (!e.payload.running) { renderRecent(); if (updPendiente) mostrarUpd(updPendiente); }
  });
  await T.event.listen("avance", (e) => onProgress(e.payload));
  await T.event.listen("actualizacion", (e) => { $("#updInstall").textContent = `Descargando ${Math.round(e.payload * 100)}%`; });
  setTimeout(() => checkUpdate(false), 2500);

  const s = state.settings;
  if (!state.conexion?.has_tienda || !s.r2_account_id || !s.r2_access_key_id) toast("Falta configurar las conexiones en Ajustes");
  $("#f-name").focus();
}

main();
