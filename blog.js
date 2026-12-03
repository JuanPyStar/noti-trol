/* Noti-Trol · blog: texto completo de cada noticia (guardado en SQLite) y comentarios de usuarios */
'use strict';
const { stripHtml } = require('./feeds.js');
const { errorHttp } = require('./auth.js');

const MIN_PARRAFO = 40, MAX_PARRAFOS = 60;

// objetos de todos los bloques JSON-LD, aplanando arreglos y @graph
function objetosLd(html) {
  const out = [];
  const re = /<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi; let m;
  const visitar = o => {
    if (Array.isArray(o)) return o.forEach(visitar);
    if (o && typeof o === 'object') { out.push(o); if (o['@graph']) visitar(o['@graph']); }
  };
  while ((m = re.exec(html))) { try { visitar(JSON.parse(m[1])); } catch {} }
  return out;
}

// JSON-LD trae autor/imagen como texto, objeto o lista de ellos
function campoLd(v, clave) {
  if (Array.isArray(v)) return campoLd(v[0], clave);
  if (v && typeof v === 'object') return v[clave] || '';
  return v || '';
}
const nombreDe = a => campoLd(a, 'name');
const urlDe = i => campoLd(i, 'url');
const meta = (html, nombre) => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)="${nombre}"[^>]+content="([^"]*)"`, 'i')); return m ? stripHtml(m[1]) : ''; };

// pies de foto con crédito («Pedri / Foto: X / AFP») y promos del diario no son texto de la noticia
const esRuido = p => / \/ [^/]+ \/ [^/]+$/.test(p) || /suscr[ií]bete|newsletter|únete al canal|recibir alertas al instante/i.test(p);

function limpiarParrafos(lista) {
  const vistos = new Set();
  return lista.map(stripHtml).filter(p => p.length >= MIN_PARRAFO && !esRuido(p) && !vistos.has(p) && vistos.add(p)).slice(0, MAX_PARRAFOS);
}

// un bloque enorme sin saltos se lee como muro: se parte en párrafos de ~3 oraciones
const MAX_BLOQUE = 600;
// algunos diarios (Semana) pegan los párrafos sin espacio: «ocurre.Apenas» → salto entre ambos
const despegar = t => t.replace(/([a-záéíóúñ0-9)"»”][.!?])(?=[¡¿"«“A-ZÁÉÍÓÚÑ])/g, '$1\n');
function partirBloques(lista) {
  return lista.flatMap(t => despegar(t).split('\n')).flatMap(p => {
    if (p.length <= MAX_BLOQUE) return [p];
    const oraciones = p.split(/(?<=[.!?])\s+(?=[¡¿"«A-ZÁÉÍÓÚÑ0-9])/), out = [];
    for (const o of oraciones) {
      if (out.length && out[out.length - 1].length + o.length < 400) out[out.length - 1] += ' ' + o;
      else out.push(o);
    }
    return out;
  }).slice(0, MAX_PARRAFOS);
}

function parrafosHtml(html) {
  const sinCodigo = html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, '');
  const art = sinCodigo.match(/<article[\s>][\s\S]*<\/article>/i);
  return limpiarParrafos([...(art ? art[0] : sinCodigo).matchAll(/<p[\s>][\s\S]*?<\/p>/gi)].map(m => m[0]));
}

function extraerArticulo(html) {
  html = String(html || '');
  const lds = objetosLd(html);
  const conCuerpo = lds.find(o => typeof o.articleBody === 'string' && o.articleBody.trim());
  const conAutor = lds.find(o => o.author);
  const conImagen = lds.find(o => o.image);
  const deLd = conCuerpo ? limpiarParrafos(despegar(conCuerpo.articleBody).split(/\n+/)) : [];
  // algunos diarios mandan el articleBody sin saltos de línea: si el HTML trae más párrafos, mejor ese
  const deHtml = deLd.length > 1 ? [] : parrafosHtml(html);
  return {
    parrafos: partirBloques(deHtml.length > deLd.length ? deHtml : deLd),
    autor: stripHtml(nombreDe(conAutor?.author)) || meta(html, 'author'),
    imagen: urlDe(conImagen?.image) || meta(html, 'og:image')
  };
}

function guardarArticulo(db, item, ext) {
  db.prepare(`INSERT INTO articulos (id, titulo, enlace, fuente, autor, imagen, resumen, fecha, deporte, parrafos, extraido)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET autor = excluded.autor, imagen = excluded.imagen, parrafos = excluded.parrafos, extraido = excluded.extraido`)
    .run(item.id, item.title, item.link, item.source, ext.autor || item.author || '', ext.imagen || item.image || '', item.summary || '', item.date || 0, item.sport || '', JSON.stringify(ext.parrafos), Date.now());
}

function obtenerArticulo(db, id) {
  const a = db.prepare('SELECT * FROM articulos WHERE id = ?').get(id);
  return a ? { ...a, parrafos: partirBloques(JSON.parse(a.parrafos)) } : null;
}

function validarComentario(t) {
  const s = typeof t === 'string' ? t.trim() : '';
  return s.length >= 2 && s.length <= 1000 ? '' : 'El comentario debe tener entre 2 y 1000 caracteres.';
}

function comentar(db, articuloId, usuario, t) {
  const error = validarComentario(t);
  if (error) throw errorHttp(400, error, [error]);
  if (!db.prepare('SELECT 1 FROM articulos WHERE id = ?').get(articuloId)) throw errorHttp(404, 'Noticia no encontrada');
  const creado = Date.now(), texto = t.trim();
  const r = db.prepare('INSERT INTO comentarios (articulo_id, usuario_id, texto, creado) VALUES (?, ?, ?, ?)').run(articuloId, usuario.id, texto, creado);
  return { id: Number(r.lastInsertRowid), texto, autor: usuario.nombre, creado };
}

function listarComentarios(db, articuloId) {
  return db.prepare('SELECT c.id, c.texto, u.nombre AS autor, c.creado FROM comentarios c JOIN usuarios u ON u.id = c.usuario_id WHERE c.articulo_id = ? ORDER BY c.creado, c.id').all(articuloId);
}

module.exports = { extraerArticulo, guardarArticulo, obtenerArticulo, validarComentario, comentar, listarComentarios };
