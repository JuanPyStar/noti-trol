/* Noti-Trol · servidor en vivo (Node 18+, sin dependencias)
 * - Sirve la web estática
 * - /api/news  → une los RSS de diarios deportivos, caché de 60 s
 * Uso: node server.js   (luego abre http://localhost:3000)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { FEEDS, parseFeed, merge } = require('./feeds.js');
const { abrirBD } = require('./db.js');
const auth = require('./auth.js');
const blog = require('./blog.js');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const TTL = 60 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.webmanifest': 'application/manifest+json' };

let cache = { at: 0, data: null, pending: null };
const espnCache = new Map();

async function fetchFeed(feed) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch(feed.url, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml, */*' }, signal: ctrl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    const head = buf.subarray(0, 200).toString('latin1');
    const ct = r.headers.get('content-type') || '';
    const enc = (/encoding="([^"]+)"/i.exec(head) || /charset=([\w-]+)/i.exec(ct) || [])[1] || 'utf-8';
    let xml;
    try { xml = new TextDecoder(enc.toLowerCase()).decode(buf); } catch { xml = buf.toString('utf8'); }
    const items = parseFeed(xml, feed);
    return { id: feed.id, name: feed.name, ok: true, count: items.length, items };
  } catch (e) {
    return { id: feed.id, name: feed.name, ok: false, count: 0, error: String(e.message || e), items: [] };
  } finally { clearTimeout(timer); }
}

async function refresh() {
  const t0 = Date.now();
  const results = await Promise.all(FEEDS.map(fetchFeed));
  const items = merge(results.map(r => r.items)).slice(0, 320);
  const data = { updated: Date.now(), took: Date.now() - t0, sources: results.map(({ items, ...s }) => s), items };
  cache = { at: Date.now(), data, pending: null };
  const ok = results.filter(r => r.ok).length;
  if (require.main === module) console.log(`[${new Date().toLocaleTimeString('es-CO')}] ${items.length} noticias de ${ok}/${FEEDS.length} fuentes en ${data.took} ms`);
  return data;
}

function getNews() {
  if (cache.data && Date.now() - cache.at < TTL) return Promise.resolve(cache.data);
  if (!cache.pending) cache.pending = refresh().catch(e => { cache.pending = null; throw e; });
  // mientras refresca, entrega lo último que hay (si existe) para no bloquear
  return cache.data ? Promise.resolve(cache.data) : cache.pending;
}

// since: marca de tiempo en ms; vacío = 0, inválido = null (el handler responde 400)
function parseSince(raw) {
  if (raw === null || raw === '') return 0;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function send(res, code, body, type, extra) {
  res.writeHead(code, Object.assign({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' }, extra || {}));
  res.end(body);
}

async function handleNews(url, res) {
  const since = parseSince(url.searchParams.get('since'));
  if (since === null) return send(res, 400, '{"error":"since debe ser un entero no negativo"}', MIME['.json']);
  try {
    const data = await getNews();
    const out = since ? Object.assign({}, data, { items: data.items.filter(i => i.date > since) }) : data;
    return send(res, 200, JSON.stringify(out), MIME['.json'], { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  } catch (e) {
    return send(res, 502, JSON.stringify({ error: String(e) }), MIME['.json']);
  }
}

// reenvía solo marcadores y tablas de fútbol de la API pública de ESPN (caché 20 s / 5 min)
function espnTarget(p) {
  const m = (p || '').match(/^(scoreboard|standings)\/([a-z]{3,10}\.[a-z0-9_]{1,20})$/);
  if (!m) return null;
  return m[1] === 'scoreboard'
    ? { target: `https://site.api.espn.com/apis/site/v2/sports/soccer/${m[2]}/scoreboard`, ttl: 20000 }
    : { target: `https://site.api.espn.com/apis/v2/sports/soccer/${m[2]}/standings`, ttl: 300000 };
}

async function handleEspn(url, res) {
  const ruta = espnTarget(url.searchParams.get('p'));
  if (!ruta) return send(res, 400, '{"error":"ruta no permitida"}', MIME['.json']);
  const { target, ttl } = ruta;
  const hit = espnCache.get(target);
  if (hit && Date.now() - hit.at < ttl) return send(res, 200, hit.body, MIME['.json'], { 'Cache-Control': 'no-store' });
  try {
    const r = await fetch(target, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const body = await r.text();
    espnCache.set(target, { at: Date.now(), body });
    return send(res, 200, body, MIME['.json'], { 'Cache-Control': 'no-store' });
  } catch (e) {
    if (hit) return send(res, 200, hit.body, MIME['.json']);
    return send(res, 502, JSON.stringify({ error: String(e.message || e) }), MIME['.json']);
  }
}

function serveStatic(url, res) {
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Solicitud inválida', 'text/plain; charset=utf-8'); }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT) || /[\\/]\.|server\.js$|package/.test(file)) return send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
    send(res, 200, buf, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
  });
}

/* ---------- cuentas, noticia completa y comentarios (SQLite) ---------- */
// la base se abre al primer uso; NOTITROL_DB=':memory:' en pruebas. .data/ no se sirve (ruta oculta) ni se versiona
let db = null;
const bd = () => db || (db = abrirBD(process.env.NOTITROL_DB || path.join(ROOT, '.data', 'noti-trol.db')));
const MAX_CUERPO = 8 * 1024, MAX_PAGINA = 3 * 1024 * 1024;
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), MIME['.json'], { 'Cache-Control': 'no-store' });

function leerJson(req) {
  return new Promise((resolve, reject) => {
    const partes = []; let total = 0;
    req.on('data', c => { total += c.length; if (total <= MAX_CUERPO) partes.push(c); });
    req.on('error', reject);
    req.on('end', () => {
      if (total > MAX_CUERPO) return reject(auth.errorHttp(400, 'Cuerpo demasiado grande'));
      try { resolve(JSON.parse(Buffer.concat(partes).toString('utf8') || '{}')); } catch { reject(auth.errorHttp(400, 'JSON inválido')); }
    });
  });
}

function tokenDe(req) {
  const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
  return m ? m[1] : '';
}
const usuarioDe = req => auth.usuarioPorToken(bd(), tokenDe(req));

async function rutaRegistro(req, res) {
  return json(res, 201, { usuario: auth.registrar(bd(), await leerJson(req)) });
}
async function rutaLogin(req, res) {
  const s = auth.iniciarSesion(bd(), await leerJson(req));
  return s ? json(res, 200, s) : json(res, 401, { error: 'Correo o contraseña incorrectos' });
}
async function rutaYo(req, res) {
  const u = usuarioDe(req);
  return u ? json(res, 200, { usuario: u }) : json(res, 401, { error: 'Sesión no válida' });
}
async function rutaLogout(req, res) {
  auth.cerrarSesion(bd(), tokenDe(req));
  return json(res, 200, { ok: true });
}

// descarga la página original de la noticia (solo enlaces que vinieron de los RSS: evita SSRF)
async function descargarArticulo(item) {
  try {
    const r = await fetch(item.link, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(9000), redirect: 'follow' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer()).subarray(0, MAX_PAGINA);
    const enc = (/charset=([\w-]+)/i.exec(r.headers.get('content-type') || '') || [])[1] || 'utf-8';
    let html;
    try { html = new TextDecoder(enc.toLowerCase()).decode(buf); } catch { html = buf.toString('utf8'); }
    return blog.extraerArticulo(html);
  } catch {
    return { parrafos: [], autor: '', imagen: '' }; // la vista muestra el resumen y el enlace al diario
  }
}

async function rutaArticulo(req, res, url) {
  const id = url.searchParams.get('id') || '';
  if (!/^[a-z0-9]{1,13}$/.test(id)) return json(res, 400, { error: 'id inválido' });
  let art = blog.obtenerArticulo(bd(), id);
  if (!art || !art.parrafos.length) {
    const item = (await getNews()).items.find(i => i.id === id);
    if (!item && !art) return json(res, 404, { error: 'Noticia no encontrada' });
    // shortcut: si el diario no deja extraer el texto, se reintenta en cada apertura; poner un tiempo de espera si molesta
    if (item) { blog.guardarArticulo(bd(), item, await descargarArticulo(item)); art = blog.obtenerArticulo(bd(), id); }
  }
  return json(res, 200, { articulo: art, comentarios: blog.listarComentarios(bd(), id) });
}

async function rutaVerComentarios(req, res, url) {
  return json(res, 200, { comentarios: blog.listarComentarios(bd(), url.searchParams.get('id') || '') });
}
async function rutaComentar(req, res) {
  const u = usuarioDe(req);
  if (!u) return json(res, 401, { error: 'Inicia sesión para comentar' });
  const d = await leerJson(req);
  return json(res, 201, { comentario: blog.comentar(bd(), String(d.id || ''), u, d.texto) });
}

const RUTAS = {
  'POST /api/registro': rutaRegistro, 'POST /api/login': rutaLogin, 'GET /api/yo': rutaYo, 'POST /api/logout': rutaLogout,
  'GET /api/articulo': rutaArticulo, 'GET /api/comentarios': rutaVerComentarios, 'POST /api/comentarios': rutaComentar
};
const RUTAS_API = new Set(Object.keys(RUTAS).map(k => k.split(' ')[1]));

function atender(ruta, req, res, url) {
  return ruta(req, res, url).catch(e => (e.status ? json(res, e.status, { error: e.message, errores: e.errores }) : json(res, 500, { error: 'Error interno' })));
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/news') return handleNews(url, res);
  if (url.pathname === '/api/espn') return handleEspn(url, res);
  if (url.pathname === '/api/health') return send(res, 200, JSON.stringify({ ok: true, feeds: FEEDS.length, cachedAt: cache.at }), MIME['.json']);
  const ruta = RUTAS[req.method + ' ' + url.pathname];
  if (ruta) return atender(ruta, req, res, url);
  if (RUTAS_API.has(url.pathname)) return json(res, 405, { error: 'Método no permitido' });
  return serveStatic(url, res);
}

// Fábrica del servidor: permite levantarlo dentro de las pruebas con dobles de fetch
function createServer() { return http.createServer(handler); }
// Limpia las cachés en memoria (solo para pruebas: aísla cada caso)
function resetCache() { cache = { at: 0, data: null, pending: null }; espnCache.clear(); }

if (require.main === module) {
  createServer().listen(PORT, () => {
    console.log(`\n  ⚽ Noti-Trol en vivo → http://localhost:${PORT}\n`);
    refresh().catch(() => {});
    setInterval(() => refresh().catch(() => {}), TTL); // mantiene la caché caliente
  });
}

module.exports = { createServer, resetCache, parseSince, espnTarget, TTL };
