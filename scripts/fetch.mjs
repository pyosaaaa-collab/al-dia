// Recolector: lee las fuentes fijas de sources.json y escribe public/data.json.
// Se ejecuta cada hora (GitHub Actions) o a mano con `npm run fetch`.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { webcrypto as crypto } from 'node:crypto';
import { DOMParser, parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';

const ROOT = new URL('..', import.meta.url);
// Copia legible solo para este proceso (no se publica). Lo publicado va cifrado.
const OUT = new URL('cache/data.json', ROOT);
const OUT_ENC = new URL('public/data.enc.json', ROOT);
const PASSWORD = (process.env.AL_DIA_PASSWORD || '').trim();
if (!PASSWORD) {
  console.error('Falta la variable AL_DIA_PASSWORD (la contraseña con la que se cifra el contenido).');
  process.exit(1);
}

// Cifrado AES-GCM con clave derivada de la contraseña (PBKDF2). La app lo descifra en el navegador.
const PBKDF2_ITER = 250000;
async function encrypt(plain) {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', enc.encode(PASSWORD), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plain)));
  const b64 = (u) => Buffer.from(u).toString('base64');
  return { v: 1, iter: PBKDF2_ITER, salt: b64(salt), iv: b64(iv), data: b64(ct) };
}
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
// Cookie de consentimiento para que YouTube no devuelva su página de cookies.
const YT_COOKIE = 'SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb';

const sources = JSON.parse(await readFile(new URL('sources.json', ROOT), 'utf8'));
const now = Date.now();
const HOUR = 3600e3;

let previous = { items: [] };
try { previous = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
const prevById = new Map(previous.items.map((i) => [i.id, i]));

async function get(url, opts = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        ...opts,
        headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9', ...(opts.headers || {}) },
        signal: AbortSignal.timeout(opts.timeout || 25000),
      });
      return res;
    } catch (e) {
      if (attempt === 3) throw e;
    }
  }
}
const text = async (url, opts) => (await get(url, opts)).text();

async function pool(items, size, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

// ---------- Limpieza de HTML: solo etiquetas de lectura, sin scripts ni iframes ----------
const ALLOWED = new Set(['p', 'h2', 'h3', 'h4', 'blockquote', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'a', 'img', 'figure', 'figcaption', 'br']);
function sanitize(html, base) {
  const { document } = parseHTML(`<!doctype html><html><body><div id="r">${html}</div></body></html>`);
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      walk(child);
      if (['script', 'style', 'iframe', 'form', 'button', 'svg', 'noscript', 'video', 'audio'].includes(tag)) { child.remove(); continue; }
      if (!ALLOWED.has(tag)) { child.replaceWith(...child.childNodes); continue; }
      for (const attr of [...child.attributes]) {
        const keep = (tag === 'a' && attr.name === 'href') || (tag === 'img' && ['src', 'alt'].includes(attr.name));
        if (!keep) child.removeAttribute(attr.name);
      }
      if (tag === 'img') {
        const src = child.getAttribute('src');
        if (!src || src.startsWith('data:')) { child.remove(); continue; }
        try { child.setAttribute('src', new URL(src, base).href); } catch { child.remove(); continue; }
        child.setAttribute('loading', 'lazy');
      }
      if (tag === 'a') {
        try { child.setAttribute('href', new URL(child.getAttribute('href') || '', base).href); } catch {}
        child.setAttribute('target', '_blank');
        child.setAttribute('rel', 'noopener');
      }
    }
  };
  const root = document.getElementById('r');
  walk(root);
  // Quita párrafos vacíos que deja la limpieza.
  for (const p of [...root.querySelectorAll('p')]) if (!p.textContent.trim() && !p.querySelector('img')) p.remove();
  return root.innerHTML.trim();
}

// ---------- YouTube ----------
// Los Shorts ya vienen marcados en el feed (enlace /shorts/). Aquí solo intentamos la duración real.
// Desde servidores de GitHub YouTube a veces no la da: entonces el vídeo sale igual, sin la etiqueta.
async function youtubeVideoMeta(id) {
  for (const url of [`https://www.youtube.com/watch?v=${id}`, `https://www.youtube.com/embed/${id}`]) {
    try {
      const page = await text(url, { headers: { Cookie: YT_COOKIE } });
      if (/"isUpcoming":true/.test(page)) return { upcoming: true };
      const m = page.match(/"lengthSeconds":"?(\d+)/) || page.match(/"approxDurationMs":"(\d+)"/);
      if (m) return { duration: m[0].includes('Ms') ? Math.round(Number(m[1]) / 1000) : Number(m[1]) };
    } catch {}
  }
  return { duration: null };
}

async function fetchYoutube(src) {
  const xml = await text(`https://www.youtube.com/feeds/videos.xml?channel_id=${src.channelId}`);
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const entries = [...doc.getElementsByTagName('entry')];
  const items = [];
  for (const e of entries) {
    const vid = e.getElementsByTagName('yt:videoId')[0]?.textContent;
    const title = e.getElementsByTagName('title')[0]?.textContent?.trim();
    const published = e.getElementsByTagName('published')[0]?.textContent;
    const link = e.getElementsByTagName('link')[0]?.getAttribute('href') || '';
    if (!vid || now - Date.parse(published) > sources.maxAgeDays * 24 * HOUR) continue;
    // Un enlace /shorts/ en el propio feed ya delata un Short.
    if (link.includes('/shorts/') || /#shorts\b/i.test(title || '')) continue;
    items.push({ id: `yt:${vid}`, vid, title, published });
  }
  const out = await pool(items, 4, async (it) => {
    let meta = prevById.get(it.id);
    if (!meta || meta.duration == null) meta = await youtubeVideoMeta(it.vid);
    if (meta.upcoming) return null;
    // Por si acaso: nada de menos de 70 s cuando sabemos la duración.
    if (meta.duration != null && meta.duration < 70) return null;
    return {
      id: it.id,
      type: 'video',
      source: src.name,
      title: it.title,
      date: it.published,
      videoId: it.vid,
      image: `https://i.ytimg.com/vi/${it.vid}/hqdefault.jpg`,
      duration: meta.duration ?? null,
    };
  });
  return out.filter(Boolean);
}

// ---------- RSS de noticias + texto completo ----------
// Algunas webs ponen la zona como "CET"/"CEST", que JavaScript no entiende.
function parseDate(raw) {
  const s = (raw || '').trim().replace(/\bCEST$/, '+0200').replace(/\bCET$/, '+0100');
  const d = new Date(s);
  return isNaN(d) ? new Date(now).toISOString() : d.toISOString();
}
// Algunos titulares llegan con entidades HTML dentro del CDATA (&#039;, &quot;…).
function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
async function extractArticle(url) {
  const html = await text(url);
  const { document } = parseHTML(html);
  const ogImage = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || null;
  const article = new Readability(document, { charThreshold: 300 }).parse();
  if (!article?.content) return null;
  return { body: sanitize(article.content, url), image: ogImage ? new URL(ogImage, url).href : null };
}

async function fetchRss(src) {
  // linkedom no lee bien las secciones CDATA: las convertimos en texto escapado.
  const xml = (await text(src.url)).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c) =>
    c.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const items = [...doc.getElementsByTagName('item')]
    .map((it) => {
      const link = (it.getElementsByTagName('link')[0]?.textContent || it.getElementsByTagName('guid')[0]?.textContent || '').trim();
      const img = it.getElementsByTagName('media:content')[0]?.getAttribute('url')
        || it.getElementsByTagName('enclosure')[0]?.getAttribute('url');
      return {
        link,
        title: decodeEntities((it.getElementsByTagName('title')[0]?.textContent || '').trim())
          .replace(src.stripTitle ? new RegExp(src.stripTitle) : /$^/, '').trim(),
        date: parseDate(it.getElementsByTagName('pubDate')[0]?.textContent),
        image: img ? new URL(img, src.url).href : null,
      };
    })
    .filter((i) => i.link && now - Date.parse(i.date) < (src.maxAgeHours || 24) * HOUR)
    // Solo la sección que interesa (p. ej. política nacional, sin secciones regionales).
    .filter((i) => !src.onlyUrlsMatching || new RegExp(src.onlyUrlsMatching).test(i.link))
    .filter((i) => !src.excludeTitle || !new RegExp(src.excludeTitle, 'i').test(i.title))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, src.maxItems || 20);

  const out = await pool(items, 4, async (i) => {
    const id = `rss:${i.link}`;
    // Fuentes que no permiten la descarga automática (idealista): solo titular y enlace a la noticia.
    if (src.linkOnly) {
      const body = `<p>idealista no permite mostrar sus artículos dentro de otras apps, así que esta noticia se abre en su web.</p>`
        + `<p><a class="ext-link" href="${i.link.replace(/"/g, '&quot;')}" target="_blank" rel="noopener">Leer en ${src.name} →</a></p>`;
      return { id, type: 'article', source: src.name, title: i.title, date: i.date, image: null, url: i.link, body, external: true };
    }
    const prev = prevById.get(id);
    let body = prev?.body, image = i.image || prev?.image || null;
    if (!body) {
      try {
        const got = await extractArticle(i.link);
        if (got) { body = got.body; image = image || got.image; }
      } catch (e) { console.warn('  artículo falló', i.link, e.message); }
    }
    if (!body) return null;
    return { id, type: 'article', source: src.name, title: i.title, date: i.date, image, url: i.link, body };
  });
  return out.filter(Boolean);
}

// ---------- Telegram (vista pública t.me/s/<canal>) ----------
async function fetchTelegram(src) {
  const html = await text(`https://t.me/s/${src.channel}`);
  const { document } = parseHTML(html);
  const posts = [...document.querySelectorAll('.tgme_widget_message[data-post]')];
  const out = [];
  for (const p of posts) {
    const postId = p.getAttribute('data-post');
    const date = p.querySelector('time[datetime]')?.getAttribute('datetime');
    if (!date || now - Date.parse(date) > (src.maxAgeHours || 48) * HOUR) continue;
    const textEl = p.querySelector('.tgme_widget_message_text');
    const photo = p.querySelector('.tgme_widget_message_photo_wrap, .tgme_widget_message_video_thumb, .link_preview_image');
    const bg = photo?.getAttribute('style')?.match(/url\(['"]?([^'")]+)/)?.[1] || null;
    if (!textEl && !bg) continue;
    // Sin enlaces ni @menciones en el titular: quedan dentro de la noticia.
    // Respeta los saltos de línea del mensaje (si no, las frases se pegan sin espacio).
    const clone = textEl?.cloneNode(true);
    clone?.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
    const plain = (clone?.textContent || '').replace(/https?:\/\/\S+/g, '').replace(/[ \t]{2,}/g, ' ').trim();
    // Titular: la primera frase, recortada.
    const first = (plain.split(/\n+/)[0] || plain).split(/(?<=[.!?])\s/)[0].trim() || plain;
    const title = (first.length > 140 ? first.slice(0, 137).trimEnd() + '…' : first).replace(/[\s:·–-]+$/, '');
    out.push({
      id: `tg:${postId}`,
      type: 'post',
      source: src.name,
      title: title || 'Publicación',
      date,
      image: bg,
      url: `https://t.me/${postId}`,
      body: textEl ? sanitize(textEl.innerHTML.replace(/<br\s*\/?>/g, '</p><p>'), 'https://t.me/') : '',
    });
  }
  return out;
}

// ---------- Radar diario de competidores (informes cifrados que sube la tarea en la nube) ----------
let radarStatus = null; // { date, hayNovedades } del último informe recibido
let aiStatus = null, weeklyStatus = null, luxStatus = null; // lo mismo para el radar de IA y el semanal
let archive = []; // todos los informes de los radares, para la sección «Informes»
let auctionsDone = false; // las subastas salen solo del informe más reciente
async function fetchRadar() {
  const pem = process.env.RADAR_PRIVATE_KEY;
  if (!pem) return [];
  const { readdir } = await import('node:fs/promises');
  const { privateDecrypt, createDecipheriv, constants } = await import('node:crypto');
  const dir = new URL('radar/', ROOT);
  let files = [];
  try { files = (await readdir(dir)).filter((f) => /^((semanal|ia|lujo)-)?\d{4}-\d{2}-\d{2}\.enc\.json$/.test(f)); } catch { return []; }
  const out = [];
  const openReport = async (f) => {
    const box = JSON.parse(await readFile(new URL(f, dir), 'utf8'));
    const key = privateDecrypt({ key: pem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(box.key, 'base64'));
    const raw = Buffer.from(box.data, 'base64');
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8'));
  };
  const withSources = (r) => {
    const fu = (r.fuentes || []).filter((x) => /^https?:\/\//.test(x.url))
      .map((x) => `<li><a href="${x.url.replace(/"/g, '%22')}">${String(x.titulo || x.url).replace(/</g, '&lt;')}</a></li>`).join('');
    return sanitize((r.html || '') + (fu ? `<h3>Fuentes</h3><ul>${fu}</ul>` : ''), 'https://www.google.com/');
  };
  // Archivo completo (hasta 400 informes), se publica aparte y solo se descarga al abrir «Informes».
  for (const f of [...files].sort((a, b) => b.replace(/^\D+-/, '').localeCompare(a.replace(/^\D+-/, ''))).slice(0, 400)) {
    try {
      const r = await openReport(f);
      const kind = f.startsWith('semanal-') ? 'weekly' : f.startsWith('ia-') ? 'ai' : f.startsWith('lujo-') ? 'lux' : 'radar';
      archive.push({ id: `arch:${f}`, kind, date: f.replace(/^(semanal|ia|lujo)-/, '').slice(0, 10), title: r.titular || '(sin titular)',
        quiet: !r.hayNovedades, auctions: Array.isArray(r.subastas) ? r.subastas.length : 0, body: withSources(r) });
    } catch (e) { console.warn('  informe ilegible', f, e.message); }
  }
  const daily = files.filter((f) => /^\d/.test(f)).sort().reverse().slice(0, 7);
  const weekly = files.filter((f) => f.startsWith('semanal-')).sort().reverse().slice(0, 2);
  const ai = files.filter((f) => f.startsWith('ia-')).sort().reverse().slice(0, 3);
  const lux = files.filter((f) => f.startsWith('lujo-')).sort().reverse().slice(0, 3);
  for (const f of [...daily, ...weekly, ...ai, ...lux]) {
    const isWeekly = f.startsWith('semanal-');
    const isAI = f.startsWith('ia-');
    const isLux = f.startsWith('lujo-');
    const date = f.replace(/^(semanal|ia|lujo)-/, '').slice(0, 10);
    if (now - Date.parse(`${date}T12:00:00Z`) > 7 * 24 * HOUR) continue;
    try {
      const box = JSON.parse(await readFile(new URL(f, dir), 'utf8'));
      const key = privateDecrypt({ key: pem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(box.key, 'base64'));
      const raw = Buffer.from(box.data, 'base64');
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
      d.setAuthTag(raw.subarray(raw.length - 16));
      const r = JSON.parse(Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8'));
      if (isWeekly || isAI || isLux) {
        const st = { date, hayNovedades: !!r.hayNovedades };
        if (isAI && (!aiStatus || date > aiStatus.date)) aiStatus = st;
        if (isWeekly && (!weeklyStatus || date > weeklyStatus.date)) weeklyStatus = st;
        if (isLux && (!luxStatus || date > luxStatus.date)) luxStatus = st;
        const t = isAI ? 'ai' : isLux ? 'lux' : 'weekly';
        const fu = (r.fuentes || []).filter((x) => /^https?:\/\//.test(x.url))
          .map((x) => `<li><a href="${x.url.replace(/"/g, '%22')}">${String(x.titulo || x.url).replace(/</g, '&lt;')}</a></li>`).join('');
        out.push({ quiet: !r.hayNovedades, id: `${t}:${date}`, type: t, source: isAI ? 'Radar IA y emprendimiento' : isLux ? 'Subastas de alta gama' : 'Radar semanal · Retail España', title: r.titular, date: `${date}T07:00:00Z`, image: null,
          body: sanitize(r.html + (fu ? `<h3>Fuentes</h3><ul>${fu}</ul>` : ''), 'https://www.google.com/') });
        continue;
      }
      if (!radarStatus || date > radarStatus.date) radarStatus = { date, hayNovedades: !!r.hayNovedades };
      // Subastas activas de inmuebles en Salamanca capital (del informe más reciente).
      if (!auctionsDone && Array.isArray(r.subastas)) {
        auctionsDone = true;
        const txt = (x) => String(x ?? '').replace(/[<>]/g, '').trim();
        for (const a of r.subastas) {
          if (!/^https?:\/\//.test(a.url || '')) continue;
          out.push({
            id: `auction:${a.url}`, type: 'auction', source: txt(a.organismo) || 'Subasta',
            title: txt(a.titulo), date: `${date}T07:00:00Z`, url: a.url,
            kind: txt(a.tipo), address: txt(a.direccion), value: txt(a.valor), ends: txt(a.fin),
          });
        }
      }
      const fuentes = (r.fuentes || []).filter((x) => /^https?:\/\//.test(x.url))
        .map((x) => `<li><a href="${x.url.replace(/"/g, '%22')}">${String(x.titulo || x.url).replace(/</g, '&lt;')}</a></li>`).join('');
      out.push({
        id: `radar:${date}`,
        type: 'radar',
        quiet: !r.hayNovedades,
        source: 'Radar de competidores',
        title: r.titular,
        date: `${date}T07:00:00Z`,
        image: null,
        body: sanitize(r.html + (fuentes ? `<h3>Fuentes</h3><ul>${fuentes}</ul>` : ''), 'https://www.google.com/'),
      });
    } catch (e) {
      console.warn('  radar ilegible', f, e.message);
    }
  }
  return out;
}

// ---------- Receta del día (vegetariana, una al día, sin repetir) ----------
const SHOWN = new URL('cache/recetas-mostradas.json', ROOT);
const MEAT = /\b(pollo|gallina|pavo|pato|cerdo|cochinillo|ternera|vaca|buey|cordero|cabrito|conejo|carne|carnes|jam[oó]n|chorizo|salchich\w*|morcilla|bacon|beicon|panceta|tocino|lomo|solomillo|costilla\w*|hamburguesa|alb[oó]ndigas|foie|pescado|pescados|at[uú]n|bonito|salm[oó]n|bacalao|merluza|lubina|dorada|rape|sardina\w*|anchoa\w*|boquer[oó]n\w*|caballa|trucha|gamba\w*|langostino\w*|mejill[oó]n\w*|almeja\w*|calamar\w*|sepia|pulpo|centollo|cangrejo|marisco\w*|surimi|caldo de pollo|caldo de carne|caldo de pescado|gelatina)\b/i;
// Ficha de receta (schema.org/Recipe) dentro de los bloques JSON-LD de la página.
function findRecipe(document) {
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    let d; try { d = JSON.parse(s.textContent); } catch { continue; }
    const stack = [d];
    while (stack.length) {
      const x = stack.pop();
      if (!x || typeof x !== 'object') continue;
      if (Array.isArray(x)) { stack.push(...x); continue; }
      const t = [x['@type']].flat();
      if (t.includes('Recipe')) return x;
      if (x['@graph']) stack.push(x['@graph']);
    }
  }
  return null;
}
const clean = (s) => (typeof s === 'string' ? decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() : '');
function flattenSteps(ins) {
  const out = [];
  const walk = (x) => {
    if (!x) return;
    if (typeof x === 'string') { x.split(/\n+/).map(clean).filter(Boolean).forEach((s) => out.push(s)); return; }
    if (Array.isArray(x)) return x.forEach(walk);
    if (x.itemListElement) return walk(x.itemListElement);
    if (x.text) out.push(clean(x.text)); else if (x.name) out.push(clean(x.name));
  };
  walk(ins);
  return out.filter(Boolean);
}
function isoDur(s) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/.exec(s || '');
  if (!m) return '';
  const min = (+(m[1] || 0)) * 1440 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  if (!min) return '';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}
async function fetchRecipe() {
  const cfg = sources.recipes;
  if (!cfg) return [];
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }); // AAAA-MM-DD
  let shown = { today: null, history: [] };
  try { shown = JSON.parse(await readFile(SHOWN, 'utf8')); } catch {}
  const perDay = cfg.perDay || 1;
  // Las de hoy ya elegidas se mantienen todo el día (formato antiguo: una sola en today.item).
  let todays = shown.today?.date === today ? (shown.today.items || []).filter((r) => r.v === 2) : [];
  if (todays.length >= perDay) return todays.slice(0, perDay);

  const pool = [];
  for (const f of cfg.feeds) {
    for (let page = 1; page <= (f.pages || 1); page++) {
      try {
        const url = page === 1 ? f.url : `${f.url}${f.url.includes('?') ? '&' : '?'}paged=${page}`;
        const xml = (await text(url)).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
        const doc = new DOMParser().parseFromString(xml, 'text/xml');
        for (const it of doc.getElementsByTagName('item')) {
          const link = (it.getElementsByTagName('link')[0]?.textContent || '').trim();
          const title = decodeEntities((it.getElementsByTagName('title')[0]?.textContent || '').trim());
          if (!link || !title) continue;
          if (f.onlyUrlsMatching && !new RegExp(f.onlyUrlsMatching).test(link)) continue;
          // Fuera recopilatorios ("45 recetas…"): queremos una receta concreta.
          if (/^\d+\s+recetas|recopilatorio|las mejores recetas/i.test(title)) continue;
          if (f.excludeTitle && new RegExp(f.excludeTitle, 'i').test(title)) continue;
          const img = it.getElementsByTagName('media:content')[0]?.getAttribute('url') || it.getElementsByTagName('enclosure')[0]?.getAttribute('url') || null;
          pool.push({ link, title, image: img, source: f.name, veg: !!f.vegetarianCheck });
        }
      } catch (e) { console.warn('  recetas: feed falló', f.name, page, e.message); }
    }
  }
  // Si ya se han mostrado casi todas las de los feeds, se vuelven a ofrecer las más antiguas.
  let seen = new Set(shown.history);
  if (pool.filter((r) => !seen.has(r.link)).length < perDay * 3) seen = new Set(shown.history.slice(-40));
  // Primero las de un blog distinto al de las ya elegidas hoy, para que sean variadas.
  const usedSources = () => new Set(todays.map((t) => t.source));
  const candidates = pool.filter((r) => !seen.has(r.link));
  candidates.sort((a, b) => usedSources().has(a.source) - usedSources().has(b.source));
  for (const r of candidates) {
    if (todays.length >= perDay) break;
    if (todays.some((t) => t.url === r.link)) continue;

    try {
      const html = await text(r.link);
      const { document } = parseHTML(html);
      // Solo recetas de verdad: la página tiene que traer la ficha de receta (nombre, ingredientes y pasos).
      const rec = findRecipe(document);
      const skip = () => { shown.history = [...shown.history, r.link]; seen.add(r.link); };
      if (!rec) { skip(); continue; }
      const name = clean(rec.name) || r.title;
      const ingredients = (rec.recipeIngredient || []).map(clean).filter(Boolean);
      const steps = flattenSteps(rec.recipeInstructions);
      if (ingredients.length < 2 || steps.length < 2) { skip(); continue; }
      // Webs de recetas generales: fuera todo lo que lleve carne o pescado.
      if (r.veg && MEAT.test(`${name} ${ingredients.join(' ')}`)) { skip(); continue; }
      const img = [rec.image].flat()[0];
      const image = (typeof img === 'string' ? img : img?.url) || r.image
        || document.querySelector('meta[property="og:image"]')?.getAttribute('content') || null;
      const meta = [isoDur(rec.totalTime || rec.cookTime) && `Tiempo: ${isoDur(rec.totalTime || rec.cookTime)}`,
        clean([rec.recipeYield].flat()[0]) && `Raciones: ${clean([rec.recipeYield].flat()[0])}`].filter(Boolean).join(' · ');
      const h = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const body = (meta ? `<p><em>${h(meta)}</em></p>` : '')
        + (clean(rec.description) ? `<p>${h(clean(rec.description))}</p>` : '')
        + `<h2>Ingredientes</h2><ul>${ingredients.map((x) => `<li>${h(x)}</li>`).join('')}</ul>`
        + `<h2>Preparación</h2><ol>${steps.map((x) => `<li>${h(x)}</li>`).join('')}</ol>`
        + `<p><a href="${h(r.link)}">Ver la receta original en ${h(r.source)} →</a></p>`;
      const item = {
        v: 2, id: `recipe:${r.link}`, type: 'recipe', source: r.source, title: name,
        date: new Date().toISOString(), image: image ? new URL(image, r.link).href : null, url: r.link, body,
      };
      todays = [...todays, item];
      seen.add(r.link);
      shown = { today: { date: today, items: todays }, history: [...shown.history, r.link].slice(-500) };
      await mkdir(new URL('cache/', ROOT), { recursive: true });
      await writeFile(SHOWN, JSON.stringify(shown));
    } catch (e) { console.warn('  receta falló', r.link, e.message); }
  }
  return todays;
}

// ---------- Mercados: S&P 500, oro y bitcoin (último año) ----------
async function series(url, pick) { const r = await get(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return pick(await r.json()); }
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
async function fetchMarkets() {
  const out = [];
  const add = async (key, name, unit, note, sources) => {
    for (const src of sources) {
      try {
        const pts = (await src()).filter((p) => Number.isFinite(p.v));
        if (pts.length < 5) throw new Error('pocos datos');
        out.push({ key, name, unit, note, points: pts.slice(-370) });
        return;
      } catch (e) { console.warn(`  ${name}: fuente falló (${e.message})`); }
    }
    const prev = previous.markets?.find((m) => m.key === key);
    if (prev) out.push(prev);
  };
  await add('spx', 'S&P 500', 'pts', 'cierre', [
    () => series('https://ts-api.cnbc.com/harmony/app/charts/1Y.json?symbol=.SPX', (j) => {
      const since = new Date(Date.now() - 366 * 864e5).toISOString().slice(0, 10);
      return j.barData.priceBars
        .map((b) => ({ d: `${b.tradeTime.slice(0, 4)}-${b.tradeTime.slice(4, 6)}-${b.tradeTime.slice(6, 8)}`, v: Number(b.close) }))
        .filter((p) => p.d >= since);
    }),
    () => series('https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?range=1y&interval=1d', (j) => {
      const r = j.chart.result[0];
      return r.timestamp.map((t, i) => ({ d: dayOf(t * 1000), v: r.indicators.quote[0].close[i] })).filter((p) => p.v != null);
    }),
    () => series('https://query2.finance.yahoo.com/v8/finance/chart/%5EGSPC?range=1y&interval=1d', (j) => {
      const r = j.chart.result[0];
      return r.timestamp.map((t, i) => ({ d: dayOf(t * 1000), v: r.indicators.quote[0].close[i] })).filter((p) => p.v != null);
    }),
    async () => {
      const from = new Date(Date.now() - 370 * 864e5).toISOString().slice(0, 10);
      const csv = await text(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500&cosd=${from}`, { timeout: 90000 });
      return csv.trim().split('\n').slice(1).map((l) => l.split(',')).map(([d, v]) => ({ d, v: Number(v) })).filter((p) => p.v);
    },
  ]);
  await add('gold', 'Oro', '$/oz', 'vía PAXG', [
    () => series('https://api.coingecko.com/api/v3/coins/pax-gold/market_chart?vs_currency=usd&days=365&interval=daily', (j) => j.prices.map(([t, v]) => ({ d: dayOf(t), v }))),
  ]);
  await add('btc', 'Bitcoin', '$', '', [
    () => series('https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=365&interval=daily', (j) => j.prices.map(([t, v]) => ({ d: dayOf(t), v }))),
  ]);
  return out;
}

// ---------- Main ----------
const jobs = [
  ...sources.youtube.map((s) => ['YouTube', s, fetchYoutube]),
  ...sources.rss.map((s) => ['RSS', s, fetchRss]),
  ...sources.telegram.map((s) => ['Telegram', s, fetchTelegram]),
  ['Radar', { name: 'Radar de competidores' }, fetchRadar],
  ['Receta', { name: 'Receta del día' }, fetchRecipe],
];
const results = [];
const errors = [];
for (const [kind, src, fn] of jobs) {
  try {
    const items = await fn(src);
    console.log(`${kind.padEnd(8)} ${src.name.padEnd(24)} ${items.length}`);
    results.push(...items);
  } catch (e) {
    console.warn(`${kind.padEnd(8)} ${src.name.padEnd(24)} ERROR ${e.message}`);
    errors.push(src.name);
    // Si una fuente falla, conserva lo que ya teníamos de ella.
    results.push(...previous.items.filter((i) => i.source === src.name));
  }
}
results.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
const markets = await fetchMarkets();
// Archivo de informes de los radares (cifrado con la contraseña, aparte para no cargarlo siempre).
const OUT_ARCH = new URL('public/archive.enc.json', ROOT);
await writeFile(OUT_ARCH, JSON.stringify(await encrypt(JSON.stringify({ generatedAt: new Date().toISOString(), reports: archive }))));
console.log(`Archivo de informes: ${archive.length}`);
console.log(`Mercados ${markets.map((m) => m.name).join(', ')}`);
const payload = JSON.stringify({ generatedAt: new Date().toISOString(), errors, items: results, markets, radarStatus: radarStatus || previous.radarStatus || null,
  aiStatus: aiStatus || previous.aiStatus || null, weeklyStatus: weeklyStatus || previous.weeklyStatus || null,
  luxStatus: luxStatus || previous.luxStatus || null });
await mkdir(new URL('cache/', ROOT), { recursive: true });
await writeFile(OUT, payload);
await writeFile(OUT_ENC, JSON.stringify(await encrypt(payload)));
// Llave de sincronización iPhone ↔ Mac (solo permiso para gists), cifrada con la contraseña.
const SYNC_TOKEN = (process.env.AL_DIA_SYNC_TOKEN || '').trim();
const OUT_SYNC = new URL('public/sync.enc.json', ROOT);
if (SYNC_TOKEN) {
  await writeFile(OUT_SYNC, JSON.stringify(await encrypt(JSON.stringify({ token: SYNC_TOKEN }))));
  console.log('Sincronización: llave publicada (cifrada)');
} else {
  const { rm } = await import('node:fs/promises');
  await rm(OUT_SYNC, { force: true });
}
console.log(`\n${results.length} elementos → public/data.enc.json (cifrado)`);
