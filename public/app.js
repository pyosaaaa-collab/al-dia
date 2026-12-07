// Al día — muestra solo lo que no has visto. Sin scroll infinito, sin recomendaciones.
const SEEN_KEY = 'aldia.seen.v1';
const $ = (s) => document.querySelector(s);

let data = { items: [] };
let seen = loadSeen();
let lastDismissed = [];

function loadSeen() {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]')); } catch { return new Set(); }
}
function saveSeen() {
  try {
    // Solo guarda lo que sigue existiendo en los datos, para no crecer sin límite.
    const live = new Set(data.items.map((i) => i.id));
    seen = new Set([...seen].filter((id) => live.has(id)));
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
  } catch {}
}
function markSeen(ids, { toast = false } = {}) {
  ids.forEach((id) => seen.add(id));
  saveSeen();
  if (toast) {
    lastDismissed = ids;
    showToast(ids.length === 1 ? 'Marcado como visto' : `${ids.length} marcados como vistos`);
  }
}

const esc = (s = '') => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 60) return `hace ${Math.max(m, 1)} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}
function dur(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}
// ---------- Recetas guardadas (se quedan aunque desaparezcan del día) ----------
const SAVED_KEY = 'aldia.saved.v1';
function loadSaved() { try { return JSON.parse(localStorage.getItem(SAVED_KEY) || '[]'); } catch { return []; } }
function storeSaved(list) { try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)); } catch {} }
const isSaved = (id) => loadSaved().some((r) => r.id === id);
function toggleSaved(item) {
  const list = loadSaved();
  const i = list.findIndex((r) => r.id === item.id);
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ id: item.id, type: 'recipe', title: item.title, source: item.source, image: item.image, url: item.url, body: item.body, date: item.date, savedAt: new Date().toISOString() });
  storeSaved(list);
  return i < 0;
}
const savedLink = () => { const n = loadSaved().length; return n ? `<button class="saved-link" data-saved>Recetas guardadas · ${n}</button>` : ''; };

const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

// Sección de portada para cada fuente.
const SECTION_OF = { 'El Debate': 'Política', 'EjePrime': 'Inmobiliario', 'Wall Street Wolverine': 'Actualidad' };
const SECTION_ORDER = ['Actualidad', 'Inmobiliario', 'Política'];
const PER_SECTION = 5; // Solo las 5 más recientes de cada sección; ver una no hace aparecer otra.
const plain = (html = '') => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
function deck(i) {
  const t = plain(i.body);
  const first = t.split(/(?<=[.!?])\s/)[0] || '';
  const d = first.length > 200 ? first.slice(0, 197).trimEnd() + '…' : first;
  return d && d !== i.title ? d : '';
}
// ---------- Mini gráficas de mercados ----------
const nf = (v, d = 0) => v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
function spark(points, w = 120, h = 34) {
  const vs = points.map((p) => p.v), min = Math.min(...vs), max = Math.max(...vs), span = max - min || 1;
  const xy = vs.map((v, i) => `${(i / (vs.length - 1) * w).toFixed(1)},${(h - 2 - (v - min) / span * (h - 4)).toFixed(1)}`);
  const up = vs[vs.length - 1] >= vs[0];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="0,${h} ${xy.join(' ')} ${w},${h}" class="area ${up ? 'up' : 'down'}"/>
    <polyline points="${xy.join(' ')}" class="line ${up ? 'up' : 'down'}"/></svg>`;
}
// Al tocar una gráfica se abre en TradingView para analizarla a fondo.
const CHART_URL = {
  spx: 'https://es.tradingview.com/chart/?symbol=SP%3ASPX',
  gold: 'https://es.tradingview.com/chart/?symbol=TVC%3AGOLD',
  btc: 'https://es.tradingview.com/chart/?symbol=BITSTAMP%3ABTCUSD',
};
function spanLabel(p) {
  const days = Math.round((Date.parse(p[p.length - 1].d) - Date.parse(p[0].d)) / 864e5);
  return days >= 330 ? '1 año' : days >= 60 ? `${Math.round(days / 30)} meses` : `${days} días`;
}
function marketsStrip() {
  const ms = data.markets || [];
  if (!ms.length) return '';
  return `<div class="markets">${ms.map((m) => {
    const p = m.points, last = p[p.length - 1].v, prev = p[p.length - 2]?.v ?? last, first = p[0].v;
    const day = (last / prev - 1) * 100, month = (last / first - 1) * 100; // month = variación en todo el periodo (1 año)
    const dec = m.key === 'btc' || m.key === 'spx' ? 0 : 0;
    const val = m.key === 'spx' ? nf(last, 0) : `${nf(last, dec)} $`;
    const pct = (x) => `${x >= 0 ? '▲' : '▼'} ${nf(Math.abs(x), 1)} %`;
    const href = CHART_URL[m.key];
    return `<a class="mkt" href="${href}" target="_blank" rel="noopener" title="Abrir ${esc(m.name)} en TradingView">
      <div class="mkt-head"><span class="mkt-name">${esc(m.name)}</span><span class="mkt-chg ${day >= 0 ? 'up' : 'down'}">${pct(day)}</span></div>
      <div class="mkt-val">${val}</div>
      ${spark(p)}
      <div class="mkt-foot">${spanLabel(p)} · <span class="${month >= 0 ? 'up' : 'down'}">${pct(month)}</span>${m.note ? ` · ${esc(m.note)}` : ''}</div>
    </a>`;
  }).join('')}</div>`;
}

// ---------- Hueco fijo del radar: siempre visible, con su estado ----------
function radarSlot(radar, dismissBtn) {
  if (radar.length) return radar.map((i) => `
    <div class="card radar-box" data-id="${esc(i.id)}">
      <button class="open" data-open="${esc(i.id)}">
        <span class="stamp">Radar de competidores · ${new Date(i.date).toLocaleDateString('es-ES')}</span>
        <span class="title">${esc(i.title)}</span><span class="more">Leer informe →</span>
      </button>${dismissBtn(i)}
    </div>`).join('');
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
  const st = data.radarStatus;
  const hour = Number(new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', hour12: false }));
  let msg;
  if (st?.date === today && !st.hayNovedades) msg = 'Hoy el radar no ha encontrado nada relevante sobre competidores.';
  else if (st?.date === today) msg = 'Ya has leído el informe de hoy.';
  else if (hour < 9) msg = 'El informe de hoy llega sobre las 8:00–9:00.';
  else msg = st ? `Aún no ha llegado el informe de hoy. El último fue del ${new Date(st.date).toLocaleDateString('es-ES')}.` : 'El primer informe llegará mañana sobre las 8:00–9:00.';
  return `<div class="radar-box idle"><span class="stamp">Radar de competidores</span><span class="title">${msg}</span></div>`;
}

// ---------- Subastas de inmuebles en Salamanca capital ----------
// Las revisa cada mañana la tarea del radar en webs que lo permiten (Hacienda, Seguridad Social,
// Ayuntamiento, Escrapalia). El portal del BOE no deja revisarlo de forma automática: botón directo.
const BOE_SALAMANCA = 'https://subastas.boe.es/subastas_ava.php?campo%5B2%5D=SUBASTA.ESTADO.CODIGO&dato%5B2%5D=EJ&campo%5B3%5D=BIEN.TIPO&dato%5B3%5D=I&campo%5B7%5D=BIEN.LOCALIDAD&dato%5B7%5D=Salamanca&campo%5B8%5D=BIEN.COD_PROVINCIA&dato%5B8%5D=37&page_hits=50&accion=Buscar';
function auctionsBlock(list, dismissBtn) {
  const endTxt = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) ? `Termina el ${new Date(d + 'T12:00:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}` : '';
  const rows = list.map((a) => `
    <div class="card auction" data-id="${esc(a.id)}">
      <a class="open" href="${esc(a.url)}" target="_blank" rel="noopener" data-auction="${esc(a.id)}">
        <span class="src">${esc([a.kind, a.source].filter(Boolean).join(' · '))}</span>
        <span class="title">${esc(a.title)}</span>
        <span class="auc-meta">${esc([a.address, a.value, endTxt(a.ends)].filter(Boolean).join(' · '))} ↗</span>
      </a>${dismissBtn(a)}
    </div>`).join('');
  const st = data.radarStatus;
  const empty = st ? '<p class="auc-empty">Hoy no hay subastas activas de inmuebles en Salamanca en las webs revisadas.</p>'
                   : '<p class="auc-empty">La primera revisión llegará mañana con el radar.</p>';
  return `
    <div class="auctions">
      <div class="auc-head"><span>Subastas · Salamanca capital</span><a href="${BOE_SALAMANCA}" target="_blank" rel="noopener">Buscar en el BOE ↗</a></div>
      ${rows || empty}
    </div>`;
}

const longDate = () => new Date().toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

function render() {
  // Noticias: las 5 más recientes de cada sección (vistas o no), y de ellas solo las no vistas.
  const allNews = data.items.filter((i) => i.type === 'article' || i.type === 'post')
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const groups = {};
  for (const i of allNews) {
    const k = SECTION_OF[i.source] || i.source;
    (groups[k] ||= []);
    if (groups[k].length < PER_SECTION) groups[k].push(i);
  }
  for (const k of Object.keys(groups)) groups[k] = groups[k].filter((i) => !seen.has(i.id));
  const shownNews = new Set(Object.values(groups).flat().map((i) => i.id));
  const fresh = data.items.filter((i) => !seen.has(i.id) && (i.type === 'article' || i.type === 'post' ? shownNews.has(i.id) : true));
  const radar = fresh.filter((i) => i.type === 'radar');
  const videos = fresh.filter((i) => i.type === 'video');
  const recipes = fresh.filter((i) => i.type === 'recipe');
  const app = $('#app');
  const updated = data.generatedAt ? `Actualizado ${ago(data.generatedAt)}` : '';
  const dismissBtn = (i) => `<button class="dismiss" data-dismiss="${esc(i.id)}" aria-label="Marcar como leído">${CHECK}</button>`;

  if (!fresh.length) {
    app.innerHTML = `
      <header class="masthead"><h1>Al día</h1><div class="dateline"><span>${longDate()}</span><b>Al día</b></div></header>
      ${marketsStrip()}
      <div class="center" style="min-height:60vh"><div class="panel">
        <div class="mark">— Fin de la edición —</div>
        <h2>Estás al día</h2>
        <p>No hay nada nuevo de tus fuentes.</p>
        <p>Puedes cerrar la app.</p>
        <p style="margin-top:18px;font-size:12px">${updated}</p>
        ${savedLink()}
      </div></div>`;
    return;
  }

  const order = [...SECTION_ORDER, ...Object.keys(groups).filter((k) => !SECTION_ORDER.includes(k))];

  const kicker = (label, list, cls) => `<div class="kicker"><span>${label} <em>· ${list.length}</em></span><button data-all="${cls}">Marcar leído</button></div>`;
  const row = (i, n) => `
    <div class="card row" data-id="${esc(i.id)}">
      <button class="open" data-open="${esc(i.id)}">
        <span class="num">${n}</span>
        <span><span class="src">${esc(i.source)} · ${ago(i.date)}</span><span class="title">${esc(i.title)}</span></span>
        ${i.image ? `<span class="thumb" style="background-image:url('${esc(i.image)}')"></span>` : '<span></span>'}
      </button>${dismissBtn(i)}
    </div>`;
  const vrow = (i) => `
    <div class="card vbig" data-id="${esc(i.id)}">
      <button class="open" data-open="${esc(i.id)}">
        <span class="thumb" style="background-image:url('${esc(i.image)}')">${i.duration ? `<span class="dur">${dur(i.duration)}</span>` : ''}</span>
        <span><span class="src">${esc(i.source)} · ${ago(i.date)}</span><span class="title">${esc(i.title)}</span></span>
      </button>${dismissBtn(i)}
    </div>`;

  app.innerHTML = `
    <header class="masthead">
      <h1>Al día</h1>
      <div class="dateline"><span>${longDate()}</span><b>${fresh.length} nuevo${fresh.length === 1 ? '' : 's'}</b></div>
    </header>
    ${marketsStrip()}

    <div class="layout"><div class="main">
    <section class="radar-sec"><div class="kicker"><span>Demian Partners <em>· Radar diario</em></span></div>
      ${radarSlot(radar, dismissBtn)}
      ${auctionsBlock(fresh.filter((i) => i.type === 'auction'), dismissBtn)}
    </section>

    <div class="news-cols">
    ${order.filter((k) => groups[k]?.length).map((k, gi) => `
      <section class="news-sec">${kicker(k, groups[k], 'g' + gi)}
        <div class="list g${gi}">${groups[k].map((i, idx) => row(i, idx + 1)).join('')}</div>
      </section>`).join('')}
    </div>

    ${recipes.map((i) => `
      <section class="recipe-sec"><div class="kicker"><span>Receta del día</span></div>
        <div class="card recipe-box" data-id="${esc(i.id)}">
          <button class="open" data-open="${esc(i.id)}">
            ${i.image ? `<span class="hero-img" style="display:block;background-image:url('${esc(i.image)}')"></span>` : ''}
            <span class="src">${esc(i.source)} · Vegetariana</span>
            <span class="title">${esc(i.title)}</span>
          </button>${dismissBtn(i)}
        </div></section>`).join('')}

    </div>
    ${videos.length ? `<aside class="side"><section>${kicker('Vídeos', videos, 'videos')}<div class="list videos">${videos.map(vrow).join('')}</div></section></aside>` : ''}
    </div>

    <footer class="foot">
      <div>${updated} · Cuando se acaba, se acaba.</div>
      ${savedLink()}
    </footer>
    ${data.errors?.length ? `<p class="err">No se pudo actualizar: ${esc(data.errors.join(', '))}</p>` : ''}`;
}

function removeCards(ids) {
  const els = ids.map((id) => document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)).filter(Boolean);
  els.forEach((el) => el.classList.add('leaving'));
  setTimeout(render, els.length ? 250 : 0);
}

$('#app').addEventListener('click', (e) => {
  const d = e.target.closest('[data-dismiss]');
  if (d) { const id = d.dataset.dismiss; markSeen([id], { toast: true }); removeCards([id]); return; }
  const all = e.target.closest('[data-all]');
  if (all) {
    const ids = [...document.querySelectorAll(`.list.${all.dataset.all} .card`)].map((c) => c.dataset.id);
    markSeen(ids, { toast: true }); removeCards(ids); return;
  }
  const au = e.target.closest('[data-auction]');
  if (au) { markSeen([au.dataset.auction]); setTimeout(render, 400); return; }
  if (e.target.closest('[data-saved]')) return openSaved();
  const o = e.target.closest('[data-open]');
  if (o) open(data.items.find((i) => i.id === o.dataset.open));
});

// ---------- Lector ----------
let current = null;
function open(item) {
  if (!item) return;
  current = item;
  if (item.type === 'video') return openVideo(item);
  $('#readerSrc').textContent = item.source;
  $('#reader').innerHTML = `
    <div class="paper">
      ${item.image ? `<img class="hero" src="${esc(item.image)}" alt="">` : ''}
      <div class="inner">
        <h1>${esc(item.title)}</h1>
        <div class="when">${esc(item.source)} · ${ago(item.date)}</div>
        <div class="body">${item.body || ''}</div>
        ${item.type === 'recipe' ? `<button class="save-btn" id="saveBtn"></button>` : ''}
        <button class="primary finish" id="readerDone">Leído</button>
      </div>
    </div>`;
  // Si el titular de Telegram ya es el primer párrafo, no lo repitas.
  if (item.type === 'post') $('#reader h1').remove();
  $('#readerScroll').scrollTop = 0;
  $('#readerSheet').classList.add('on');
  $('#readerDone').onclick = closeSheets;
  const sb = $('#saveBtn');
  if (sb) {
    const paint = () => { const on = isSaved(item.id); sb.textContent = on ? '✓ Guardada · quitar' : 'Guardar receta'; sb.classList.toggle('on', on); };
    paint();
    sb.onclick = () => { const added = toggleSaved(item); paint(); showToast(added ? 'Receta guardada' : 'Quitada de guardadas', false); };
  }
  if (!history.state?.sheet) history.pushState({ sheet: 1 }, '');
}

// Lista de recetas guardadas (en el mismo lector)
function openSaved() {
  current = null;
  const list = loadSaved();
  $('#readerSrc').textContent = 'Recetas guardadas';
  $('#reader').innerHTML = `
    <div class="paper"><div class="inner">
      <h1>Recetas guardadas</h1>
      <div class="when">${list.length} receta${list.length === 1 ? '' : 's'}</div>
      ${list.length ? `<div class="list">${list.map((r) => `
        <button class="saved-item" data-saved-id="${esc(r.id)}">
          <span class="open">${r.image ? `<span class="thumb" style="background-image:url('${esc(r.image)}')"></span>` : ''}
          <span class="meta"><span class="src">${esc(r.source)}</span><span class="title">${esc(r.title)}</span></span></span>
        </button>`).join('')}</div>` : '<p>Aún no has guardado ninguna.</p>'}
    </div></div>`;
  $('#reader').querySelectorAll('[data-saved-id]').forEach((b) => {
    b.onclick = () => open(loadSaved().find((r) => r.id === b.dataset.savedId));
  });
  $('#readerScroll').scrollTop = 0;
  $('#readerSheet').classList.add('on');
  if (!history.state?.sheet) history.pushState({ sheet: 1 }, '');
}

// ---------- Reproductor (sin recomendaciones: se cierra al terminar) ----------
let player = null, ytReady = null;
function loadYT() {
  if (ytReady) return ytReady;
  ytReady = new Promise((res) => {
    window.onYouTubeIframeAPIReady = res;
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(s);
  });
  return ytReady;
}
async function openVideo(item) {
  $('#videoSrc').textContent = item.source;
  $('#videoTitle').textContent = item.title;
  $('#videoMeta').textContent = item.duration ? `${dur(item.duration)} · ${ago(item.date)}` : ago(item.date);
  $('#videoSheet').classList.add('on');
  history.pushState({ sheet: 1 }, '');
  await loadYT();
  const vars = { rel: 0, playsinline: 1, modestbranding: 1, iv_load_policy: 3, autoplay: 1 };
  if (player) { player.loadVideoById(item.videoId); return; }
  player = new YT.Player('ytPlayer', {
    host: 'https://www.youtube-nocookie.com',
    videoId: item.videoId,
    playerVars: vars,
    events: {
      onStateChange: (e) => { if (e.data === YT.PlayerState.ENDED) closeSheets(); },
    },
  });
}

function closeSheets(fromPop) {
  const wasOpen = $('#readerSheet').classList.contains('on') || $('#videoSheet').classList.contains('on');
  $('#readerSheet').classList.remove('on');
  $('#videoSheet').classList.remove('on');
  try { player?.stopVideo(); } catch {}
  if (current) { markSeen([current.id]); current = null; }
  render();
  if (wasOpen && fromPop !== true && history.state?.sheet) history.back();
}
$('#readerClose').onclick = closeSheets;
$('#videoClose').onclick = closeSheets;
window.addEventListener('popstate', () => closeSheets(true));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheets(); });

// ---------- Aviso con "Deshacer" ----------
let toastTimer;
function showToast(msg, undo = true) {
  $('#toastText').textContent = msg;
  $('#toastUndo').style.display = undo ? '' : 'none';
  $('#toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('on'), 4000);
}
$('#toastUndo').onclick = () => {
  lastDismissed.forEach((id) => seen.delete(id));
  saveSeen(); lastDismissed = [];
  $('#toast').classList.remove('on');
  render();
};

// ---------- Datos (cifrados con tu contraseña) ----------
const PASS_KEY = 'aldia.pass.v1';
const getPass = () => { try { return localStorage.getItem(PASS_KEY); } catch { return null; } };
const setPass = (p) => { try { p ? localStorage.setItem(PASS_KEY, p) : localStorage.removeItem(PASS_KEY); } catch {} };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function decrypt(box, pass) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: unb64(box.salt), iterations: box.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

function askPassword(wrong) {
  $('#app').innerHTML = `
    <div class="center"><div class="panel">
      <h2>Al día</h2>
      <p>Escribe tu contraseña. Solo te la pediré una vez en este dispositivo.</p>
      <form id="passForm">
        <input id="passInput" type="password" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Contraseña" required>
        <p class="bad">${wrong ? 'Contraseña incorrecta' : ''}</p>
        <button class="primary" type="submit">Entrar</button>
      </form>
    </div></div>`;
  $('#passForm').onsubmit = (e) => { e.preventDefault(); setPass($('#passInput').value.trim()); load(); };
}

let loading = false;
async function load() {
  if (loading) return;
  loading = true;
  try {
    const pass = getPass();
    if (!pass) return askPassword(false);
    let box;
    try {
      box = await (await fetch(`data.enc.json?t=${Date.now()}`, { cache: 'no-store' })).json();
    } catch {
      $('#app').innerHTML = '<div class="center"><div class="panel"><h2>Sin conexión</h2><p>Vuelve a intentarlo en un rato.</p></div></div>';
      return;
    }
    try { data = await decrypt(box, pass); }
    catch { setPass(null); return askPassword(true); }
    saveSeen();
    render();
  } finally { loading = false; }
}
load();
// Al volver a la app desde segundo plano, recarga por si hay algo nuevo.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !current) load(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
