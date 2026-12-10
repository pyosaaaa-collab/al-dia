// Al día — muestra solo lo que no has visto. Sin scroll infinito, sin recomendaciones.
const $ = (s) => document.querySelector(s);

// ---------- Estado: lo visto y las recetas guardadas ----------
// Cada cambio lleva su hora, para poder juntar sin pérdidas lo del iPhone y lo del Mac.
//   seen[id] = cuándo se marcó como visto · unseen[id] = cuándo se deshizo
//   saved[id] = receta guardada (con savedAt) · removed[id] = cuándo se quitó de guardadas
const STATE_KEY = 'aldia.state.v2';
let data = { items: [] };
let lastDismissed = [];
let state = loadState();
let seen = computeSeen();

function loadState() {
  let st;
  try { st = JSON.parse(localStorage.getItem(STATE_KEY) || 'null'); } catch {}
  if (!st) {
    // Migración desde la versión anterior (solo en este dispositivo).
    st = { seen: {}, unseen: {}, saved: {}, removed: {} };
    const now = Date.now();
    try { for (const id of JSON.parse(localStorage.getItem('aldia.seen.v1') || '[]')) st.seen[id] = now; } catch {}
    try { for (const r of JSON.parse(localStorage.getItem('aldia.saved.v1') || '[]')) st.saved[r.id] = { ...r, savedAt: Date.parse(r.savedAt) || now }; } catch {}
  }
  for (const k of ['seen', 'unseen', 'saved', 'removed']) st[k] ||= {};
  return st;
}
// Hasta el 9/12/2026 noticias y vídeos se daban por vistos solo por salir en pantalla.
// Ahora solo cuentan si los abres o los marcas: lo marcado antes vuelve a estar disponible
// (en todos los dispositivos, vía sync).
function restoreVideos() {
  const VIEW_FIX = Date.parse('2026-12-09T21:35:00Z');
  for (const [id, t] of Object.entries(state.seen)) {
    if (/^(yt|rss|tg):/.test(id) && t < VIEW_FIX && !((state.unseen[id] || 0) >= t)) state.unseen[id] = VIEW_FIX;
  }
}
function computeSeen() {
  restoreVideos();
  return new Set(Object.keys(state.seen).filter((id) => state.seen[id] > (state.unseen[id] || 0)));
}
function storeState({ sync = true } = {}) {
  // Poda: lo que ya no está en los datos no hace falta recordarlo (salvo las recetas guardadas).
  if (data.items.length) {
    const live = new Set(data.items.map((i) => i.id));
    for (const k of ['seen', 'unseen']) for (const id of Object.keys(state[k])) if (!live.has(id)) delete state[k][id];
  }
  const old = Date.now() - 90 * 864e5;
  for (const id of Object.keys(state.removed)) if (state.removed[id] < old) delete state.removed[id];
  seen = computeSeen();
  try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch {}
  if (sync) Sync.schedule();
}
const saveSeen = () => storeState({ sync: false });

// "Visto al pasar": lo que está en pantalla 1,5 s cuenta como visto. No desaparece mientras
// tienes la app abierta (nada se mueve bajo el dedo); ya no sale la próxima vez que la abras.
const passive = new Set(); // vistos al pasar en esta sesión: siguen a la vista hasta reabrir
let viewObserver = null;
const viewTimers = new Map();
function watchViews() {
  return; // Desactivado: algo solo desaparece cuando lo abres o lo marcas con ✓.
  if (!('IntersectionObserver' in window)) return;
  viewObserver?.disconnect();
  viewObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const id = e.target.dataset.id;
      if (!id) continue;
      if (e.isIntersecting && e.intersectionRatio >= 0.6) {
        if (!viewTimers.has(id)) viewTimers.set(id, setTimeout(() => {
          viewTimers.delete(id);
          if (seen.has(id)) return;
          passive.add(id);
          state.seen[id] = Date.now();
          storeState();
        }, 1500));
      } else { clearTimeout(viewTimers.get(id)); viewTimers.delete(id); }
    }
  }, { threshold: [0, 0.6, 1] });
  // Solo las noticias se dan por vistas al pasar por delante. Vídeos, recetas e informes
  // siguen ahí hasta que los abres o los marcas: ver la miniatura no es haberlo visto.
  document.querySelectorAll('#app .news-sec .card[data-id]').forEach((el) => viewObserver.observe(el));
}
function markSeen(ids, { toast = false } = {}) {
  const now = Date.now();
  ids.forEach((id) => { state.seen[id] = now; passive.delete(id); });
  storeState();
  if (toast) {
    lastDismissed = ids;
    showToast(ids.length === 1 ? 'Marcado como visto' : `${ids.length} marcados como vistos`);
  }
}
function mergeState(remote) {
  if (!remote) return false;
  let changed = false;
  for (const k of ['seen', 'unseen', 'removed']) for (const [id, t] of Object.entries(remote[k] || {})) {
    if (!(state[k][id] >= t)) { state[k][id] = t; changed = true; }
  }
  for (const [id, r] of Object.entries(remote.saved || {})) {
    if (!(state.saved[id]?.savedAt >= r.savedAt)) { state.saved[id] = r; changed = true; }
  }
  return changed;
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
function loadSaved() {
  return Object.values(state.saved)
    .filter((r) => r.savedAt > (state.removed[r.id] || 0))
    .sort((a, b) => b.savedAt - a.savedAt);
}
const isSaved = (id) => loadSaved().some((r) => r.id === id);
function toggleSaved(item) {
  const now = Date.now();
  const on = isSaved(item.id);
  if (on) state.removed[item.id] = now;
  else state.saved[item.id] = { id: item.id, type: 'recipe', title: item.title, source: item.source, image: item.image, url: item.url, body: item.body, date: item.date, savedAt: now };
  storeState();
  return !on;
}
const savedLink = () => { const n = loadSaved().length; return n ? `<button class="saved-link" data-saved>Recetas guardadas · ${n}</button>` : ''; };

const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

// Sección de portada para cada fuente.
const SECTION_OF = { 'El Debate': 'Política', 'EjePrime': 'Inmobiliario', 'idealista/news': 'idealista/news', 'Wall Street Wolverine': 'Actualidad' };
const SECTION_ORDER = ['Actualidad', 'Inmobiliario', 'idealista/news', 'Política'];
const PER_SECTION = 5; // 5 a la vista por sección; al ver una, entra la siguiente.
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

// Hueco fijo para un radar sin informe pendiente: dice en qué punto está.
// Sin informe nuevo: en vez de un hueco "esperando", se ve el último informe de ese radar
// (aunque ya esté leído), con una nota de cuándo llega el siguiente.
function lastReportCard(type, label, msg) {
  const last = data.items.filter((i) => i.type === type).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!last) return `<div class="radar-box idle"><span class="stamp">${label}</span><span class="title">${msg}</span></div>`;
  return `<div class="card radar-box idle has-last" data-id="${esc(last.id)}"><button class="open" data-open="${esc(last.id)}">
      <span class="stamp">${label} · Último informe, ${new Date(last.date).toLocaleDateString('es-ES')}</span>
      <span class="title">${esc(last.title)}</span>
      <span class="more">Ver informe →</span>
      <span class="next">${msg}</span>
    </button></div>`;
}
function idleSlot({ label, st, kind, type }) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
  let msg;
  if (kind === 'semanal') {
    const sinceDays = st ? Math.round((Date.parse(today) - Date.parse(st.date)) / 864e5) : null;
    if (st && sinceDays < 7) msg = st.hayNovedades ? 'Ya has leído el informe de esta semana. El próximo llega el miércoles sobre las 7:00.' : 'Esta semana no hubo novedades relevantes. El próximo llega el miércoles sobre las 7:00.';
    else msg = 'Llega cada miércoles sobre las 7:00.';
  } else {
    const hour = Number(new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', hour12: false }));
    if (st?.date === today) msg = st.hayNovedades ? 'Ya has leído el informe de hoy.' : 'Hoy no hay novedades relevantes.';
    else if (!st) msg = 'El primer informe llegará mañana sobre las 7:00.';
    else if (hour < 8) msg = 'El informe de hoy llega sobre las 7:00.';
    else msg = `Aún no ha llegado el informe de hoy. El último fue del ${new Date(st.date).toLocaleDateString('es-ES')}.`;
  }
  return lastReportCard(type, label, msg);
}

// ---------- Hueco fijo del radar: siempre visible, con su estado ----------
function radarSlot(radar, dismissBtn) {
  if (radar.length) return radar.map((i) => `
    <div class="card radar-box${i.quiet ? ' idle' : ''}" data-id="${esc(i.id)}">
      <button class="open" data-open="${esc(i.id)}">
        <span class="stamp">Radar de competidores · ${new Date(i.date).toLocaleDateString('es-ES')}</span>
        <span class="title">${esc(i.title)}</span><span class="more">${i.quiet ? 'Ver informe →' : 'Leer informe →'}</span>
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
  return lastReportCard('radar', 'Radar de competidores', msg);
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
  // Noticias: 5 por sección. Cuando ves una, entra la siguiente sin leer (mientras queden).
  const allNews = data.items.filter((i) => (i.type === 'article' || i.type === 'post') && (!seen.has(i.id) || passive.has(i.id)))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const groups = {}, pending = {};
  for (const i of allNews) {
    const k = SECTION_OF[i.source] || i.source;
    (groups[k] ||= []); pending[k] ||= 0;
    if (groups[k].length < PER_SECTION) groups[k].push(i); else pending[k]++;
  }
  const shownNews = new Set(Object.values(groups).flat().map((i) => i.id));
  const fresh = data.items.filter((i) => (!seen.has(i.id) || passive.has(i.id)) && (i.type === 'article' || i.type === 'post' ? shownNews.has(i.id) : true));
  // Informes "sin novedades": se pueden leer, pero no cuentan como nuevos ni se enseñan si son de otro día.
  const todayISO = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
  const visibleReport = (i) => !i.quiet || i.date.slice(0, 10) === todayISO;
  const radar = fresh.filter((i) => i.type === 'radar' && visibleReport(i));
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
        ${savedLink()} <button class="saved-link" data-archive="all">Informes de los radares</button>
      </div></div>`;
    return;
  }

  const order = [...SECTION_ORDER, ...Object.keys(groups).filter((k) => !SECTION_ORDER.includes(k))];

  const kicker = (label, list, cls) => `<div class="kicker"><span>${label} <em>· ${list.length + (pending[label] || 0)}</em></span><button data-all="${cls}">Marcar leído</button></div>`;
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
      <div class="dateline"><span>${longDate()}</span><b>${fresh.filter((i) => !i.quiet).length} nuevo${fresh.filter((i) => !i.quiet).length === 1 ? '' : 's'}</b></div>
    </header>
    ${marketsStrip()}

    <div class="layout"><div class="main">
    <div class="briefs">
    <section class="radar-sec"><div class="kicker"><span>Demian Partners <em>· Radar diario</em></span><button data-archive="radar">Informes</button></div>
      ${radarSlot(radar, dismissBtn)}
      ${fresh.filter((i) => i.type === 'weekly' && (!i.quiet || Date.now() - Date.parse(i.date) < 7 * 864e5)).map((i) => `
        <div class="card radar-box weekly${i.quiet ? ' idle' : ''}" data-id="${esc(i.id)}">
          <button class="open" data-open="${esc(i.id)}">
            <span class="stamp">Radar semanal · Retail España · ${new Date(i.date).toLocaleDateString('es-ES')}</span>
            <span class="title">${esc(i.title)}</span><span class="more">${i.quiet ? 'Ver informe →' : 'Leer informe →'}</span>
          </button>${dismissBtn(i)}
        </div>`).join('') || idleSlot({ label: 'Radar semanal · Retail España', st: data.weeklyStatus, kind: 'semanal', type: 'weekly' }).replace('radar-box idle', 'radar-box idle weekly')}
      ${auctionsBlock(fresh.filter((i) => i.type === 'auction'), dismissBtn)}
    </section>

    <section class="ai-sec"><div class="kicker"><span>IA y emprendimiento <em>· Radar diario</em></span><button data-archive="ai">Informes</button></div>
      ${fresh.filter((i) => i.type === 'ai' && visibleReport(i)).map((i) => `
        <div class="card radar-box ai${i.quiet ? ' idle' : ''}" data-id="${esc(i.id)}">
          <button class="open" data-open="${esc(i.id)}">
            <span class="stamp">Radar IA y emprendimiento · ${new Date(i.date).toLocaleDateString('es-ES')}</span>
            <span class="title">${esc(i.title)}</span><span class="more">${i.quiet ? 'Ver informe →' : 'Leer informe →'}</span>
          </button>${dismissBtn(i)}
        </div>`).join('') || idleSlot({ label: 'Radar IA y emprendimiento', st: data.aiStatus, kind: 'diario', type: 'ai' })}
    </section>

    <section class="lux-sec"><div class="kicker"><span>Subastas del Estado <em>· Coches y alta gama</em></span><button data-archive="lux">Informes</button></div>
      ${fresh.filter((i) => i.type === 'lux' && visibleReport(i)).map((i) => `
        <div class="card radar-box lux${i.quiet ? ' idle' : ''}" data-id="${esc(i.id)}">
          <button class="open" data-open="${esc(i.id)}">
            <span class="stamp">Subastas de alta gama · ${new Date(i.date).toLocaleDateString('es-ES')}</span>
            <span class="title">${esc(i.title)}</span><span class="more">${i.quiet ? 'Ver informe →' : 'Leer informe →'}</span>
          </button>${dismissBtn(i)}
        </div>`).join('') || idleSlot({ label: 'Subastas de alta gama', st: data.luxStatus, kind: 'diario', type: 'lux' })}
    </section>
    </div>

    <div class="news-cols">
    ${order.filter((k) => groups[k]?.length).map((k, gi) => `
      <section class="news-sec">${kicker(k, groups[k], 'g' + gi)}
        <div class="list g${gi}">${groups[k].map((i, idx) => row(i, idx + 1)).join('')}</div>
      </section>`).join('')}
    </div>

    ${recipes.length ? `
      <section class="recipe-sec"><div class="kicker"><span>${recipes.length > 1 ? 'Recetas del día' : 'Receta del día'} <em>· vegetarianas</em></span></div>
        ${recipes.map((i) => `
        <div class="card recipe-box" data-id="${esc(i.id)}">
          <button class="open" data-open="${esc(i.id)}">
            ${i.image ? `<span class="hero-img" style="display:block;background-image:url('${esc(i.image)}')"></span>` : ''}
            <span class="src">${esc(i.source)} · Vegetariana</span>
            <span class="title">${esc(i.title)}</span>
          </button>${dismissBtn(i)}
        </div>`).join('')}
      </section>` : ''}

    </div>
    ${videos.length ? `<aside class="side"><section>${kicker('Vídeos', videos, 'videos')}<div class="list videos">${videos.map(vrow).join('')}</div></section></aside>` : ''}
    </div>

    <footer class="foot">
      <div>${updated} · Cuando se acaba, se acaba.</div>
      ${savedLink()} <button class="saved-link" data-archive="all">Informes de los radares</button>
    </footer>
    ${data.errors?.length ? `<p class="err">No se pudo actualizar: ${esc(data.errors.join(', '))}</p>` : ''}`;
  watchViews();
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
  const ar = e.target.closest('[data-archive]');
  if (ar) return openArchive(ar.dataset.archive);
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
  const now = Date.now();
  lastDismissed.forEach((id) => { state.unseen[id] = now; });
  storeState(); lastDismissed = [];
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

// ---------- Sincronización entre iPhone y Mac (gist privado de GitHub, cifrado) ----------
// La llave para escribir en tu gist llega cifrada con tu contraseña (sync.enc.json). El estado
// también se guarda cifrado con tu contraseña: en GitHub solo hay texto ilegible.
const keyCache = new Map();
async function aesKey(pass, saltB64, iter) {
  const k = `${saltB64}:${iter}`;
  if (!keyCache.has(k)) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    keyCache.set(k, crypto.subtle.deriveKey({ name: 'PBKDF2', salt: unb64(saltB64), iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  }
  return keyCache.get(k);
}
const b64 = (u8) => btoa(String.fromCharCode(...u8));
let syncSalt = null;
async function sealState(pass) {
  syncSalt ||= b64(crypto.getRandomValues(new Uint8Array(16)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(pass, syncSalt, 150000);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(state))));
  return JSON.stringify({ v: 1, iter: 150000, salt: syncSalt, iv: b64(iv), data: b64(ct) });
}
async function openState(text, pass) {
  const box = JSON.parse(text);
  if (!box?.data) return null;
  const key = await aesKey(pass, box.salt, box.iter);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

const Sync = {
  token: null, gistId: null, timer: null, busy: false, FILE: 'aldia-sync.json',
  missing: false,
  async init(pass) {
    if (this.token) return true;
    if (this.missing) return false; // ya sabemos que no está configurada: no insistir en cada cambio
    try {
      const r = await fetch(`sync.enc.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) { this.missing = true; return false; } // sincronización aún no configurada
      this.token = (await decrypt(await r.json(), pass)).token;
      return !!this.token;
    } catch { return false; }
  },
  api(path, opts = {}) {
    return fetch(`https://api.github.com${path}`, {
      ...opts, cache: 'no-store',
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', ...(opts.headers || {}) },
    });
  },
  async findGist() {
    if (this.gistId) return this.gistId;
    const r = await this.api('/gists?per_page=100');
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const g = (await r.json()).find((x) => x.files && x.files[this.FILE]);
    if (g) return (this.gistId = g.id);
    const c = await this.api('/gists', { method: 'POST', body: JSON.stringify({ description: 'Al día · estado sincronizado (cifrado)', public: false, files: { [this.FILE]: { content: '{}' } } }) });
    if (!c.ok) throw new Error(`GitHub ${c.status}`);
    return (this.gistId = (await c.json()).id);
  },
  async pull(pass) {
    const id = await this.findGist();
    const r = await this.api(`/gists/${id}`);
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const f = (await r.json()).files[this.FILE];
    let text = f?.content || '{}';
    if (f?.truncated && f.raw_url) text = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
    try { return await openState(text, pass); } catch { return null; }
  },
  async push(pass) {
    const id = await this.findGist();
    const r = await this.api(`/gists/${id}`, { method: 'PATCH', body: JSON.stringify({ files: { [this.FILE]: { content: await sealState(pass) } } }) });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
  },
  // Trae lo del otro dispositivo, lo junta con lo de aquí y guarda el resultado.
  async run({ render: doRender = true } = {}) {
    const pass = getPass();
    if (!pass || this.busy || !(await this.init(pass))) return;
    this.busy = true;
    try {
      const changed = mergeState(await this.pull(pass));
      storeState({ sync: false });
      await this.push(pass);
      if (changed && doRender && !current) render();
    } catch (e) { console.warn('Sincronización:', e.message); }
    finally { this.busy = false; }
  },
  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.run({ render: false }), 1500); },
};

// ---------- Archivo de informes de los radares ----------
const KIND_LABEL = { radar: 'Radar de competidores', weekly: 'Radar semanal · Retail', ai: 'Radar IA y emprendimiento', lux: 'Subastas de alta gama' };
let archiveCache = null, archiveFilter = 'all';
async function loadArchive() {
  if (archiveCache) return archiveCache;
  const r = await fetch(`archive.enc.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('sin archivo');
  archiveCache = (await decrypt(await r.json(), getPass())).reports || [];
  return archiveCache;
}
async function openArchive(filter = archiveFilter) {
  archiveFilter = filter;
  current = null;
  $('#readerSrc').textContent = 'Informes';
  $('#reader').innerHTML = '<div class="paper"><div class="inner"><h1>Informes de los radares</h1><p class="when">Cargando…</p></div></div>';
  $('#readerSheet').classList.add('on');
  if (!history.state?.sheet) history.pushState({ sheet: 1 }, '');
  let list;
  try { list = await loadArchive(); } catch { $('#reader .when').textContent = 'Aún no hay informes guardados.'; return; }
  const shown = list.filter((r) => filter === 'all' || r.kind === filter);
  const pill = (k, label) => `<button class="arch-pill${filter === k ? ' on' : ''}" data-arch-filter="${k}">${label}</button>`;
  const longD = (d) => new Date(d + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  $('#reader').innerHTML = `
    <div class="paper"><div class="inner">
      <h1>Informes de los radares</h1>
      <div class="when">${list.length} informe${list.length === 1 ? '' : 's'} guardado${list.length === 1 ? '' : 's'}</div>
      <div class="arch-pills">${pill('all', 'Todos')}${pill('radar', 'Competidores')}${pill('weekly', 'Semanal retail')}${pill('ai', 'IA y emprendimiento')}${pill('lux', 'Subastas alta gama')}</div>
      ${shown.length ? shown.map((r) => `
        <button class="arch-row" data-arch-id="${esc(r.id)}">
          <span class="src">${esc(KIND_LABEL[r.kind] || r.kind)} · ${esc(longD(r.date))}${r.quiet ? ' · sin novedades' : ''}${r.auctions ? ` · ${r.auctions} subasta${r.auctions === 1 ? '' : 's'}` : ''}</span>
          <span class="title">${esc(r.title)}</span>
        </button>`).join('') : '<p class="when">No hay informes de este tipo todavía.</p>'}
    </div></div>`;
  $('#reader').querySelectorAll('[data-arch-filter]').forEach((b) => { b.onclick = () => openArchive(b.dataset.archFilter); });
  $('#reader').querySelectorAll('[data-arch-id]').forEach((b) => {
    b.onclick = () => {
      const r = list.find((x) => x.id === b.dataset.archId);
      openArchived(r);
    };
  });
  $('#readerScroll').scrollTop = 0;
}
function openArchived(r) {
  current = null; // un informe del archivo no cambia lo visto de la portada
  $('#readerSrc').textContent = KIND_LABEL[r.kind] || 'Informe';
  $('#reader').innerHTML = `
    <div class="paper"><div class="inner">
      <button class="arch-back" id="archBack">← Todos los informes</button>
      <h1>${esc(r.title)}</h1>
      <div class="when">${esc(KIND_LABEL[r.kind] || '')} · ${esc(new Date(r.date + 'T12:00:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }))}</div>
      <div class="body">${r.body || ''}</div>
      <button class="primary finish" id="archBack2">← Volver a informes</button>
    </div></div>`;
  $('#archBack').onclick = () => openArchive();
  $('#archBack2').onclick = () => openArchive();
  $('#readerScroll').scrollTop = 0;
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
    passive.clear(); // al volver a abrir, lo visto al pasar ya no se enseña
    try { data = await decrypt(box, pass); }
    catch { setPass(null); return askPassword(true); }
    saveSeen();
    render();
    Sync.run(); // en segundo plano: junta lo visto en el otro dispositivo
  } finally { loading = false; }
}
load();
// Al volver a la app desde segundo plano, recarga por si hay algo nuevo.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !current) load(); });

// ---------- Actualización automática ----------
// Cuando publico una versión nueva, la app la coge sola: comprueba al abrir y al volver a ella,
// y se recarga una vez en cuanto la nueva versión toma el control (sin que tengas que hacer nada).
if ('serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || current) return; // no recargar si estás leyendo algo
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const check = () => reg.update().catch(() => {});
    check();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
}
