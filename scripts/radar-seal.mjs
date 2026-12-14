// Lo usa la tarea en la nube "Radar diario de competidores".
// Cifra el informe del día con la clave PÚBLICA del repositorio (radar/radar-public.pem),
// así puede subirse a GitHub sin que nadie lo lea. Solo el proceso horario, que tiene
// la clave privada como secreto, puede abrirlo.
//
// Uso:  node scripts/radar-seal.mjs informe.json
// El JSON de entrada:
// {
//   "date": "2026-12-08",               // fecha del informe (AAAA-MM-DD)
//   "hayNovedades": true,               // false si no hay nada relevante: la app no lo enseñará
//   "titular": "Una frase con lo más importante del día",
//   "html": "<h2>…</h2><p>…</p>…",      // cuerpo: solo h2, h3, p, ul, ol, li, strong, em, a, blockquote
//   "fuentes": [{ "titulo": "…", "url": "https://…" }],
//   "subastas": [{                      // subastas ACTIVAS de inmuebles en Salamanca capital (puede ir vacío)
//     "titulo": "Local comercial de 420 m² en C/ …", "tipo": "local|vivienda|garaje|nave|solar|otro",
//     "direccion": "…", "valor": "Tipo de subasta: 180.000 €", "fin": "AAAA-MM-DD",
//     "organismo": "Hacienda · DEH Salamanca", "url": "https://…" }]
// }
// Opcional: "tipo": "semanal" (radar semanal de retail), "ia" (radar diario de IA y emprendimiento)
// o "lujo" (radar diario de subastas públicas de coches y bienes de alta gama).
// Escribe radar/AAAA-MM-DD.enc.json (o radar/semanal-AAAA-MM-DD.enc.json)
import { readFile, writeFile } from 'node:fs/promises';
import { publicEncrypt, randomBytes, createCipheriv, constants } from 'node:crypto';

const input = process.argv[2];
if (!input) { console.error('Uso: node scripts/radar-seal.mjs informe.json'); process.exit(1); }
const report = JSON.parse(await readFile(input, 'utf8'));
for (const k of ['date', 'hayNovedades', 'titular', 'html']) {
  if (!(k in report)) { console.error(`Falta el campo "${k}"`); process.exit(1); }
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(report.date)) { console.error('date debe ser AAAA-MM-DD'); process.exit(1); }

const pub = await readFile(new URL('../radar/radar-public.pem', import.meta.url), 'utf8');
const key = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', key, iv);
const data = Buffer.concat([cipher.update(JSON.stringify(report), 'utf8'), cipher.final(), cipher.getAuthTag()]);
const wrapped = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);

// El radar semanal de retail usa "tipo": "semanal" y se guarda aparte.
const name = ['semanal', 'ia', 'lujo'].includes(report.tipo) ? `${report.tipo}-${report.date}` : report.date;
const out = new URL(`../radar/${name}.enc.json`, import.meta.url);
await writeFile(out, JSON.stringify({ v: 1, key: wrapped.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') }));
console.log(`Cifrado → radar/${name}.enc.json`);
