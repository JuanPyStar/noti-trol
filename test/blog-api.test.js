'use strict';
// Pruebas de integración de /api/articulo y /api/comentarios con diarios falsos (sin red) y SQLite en memoria
process.env.NOTITROL_DB = ':memory:';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createServer, resetCache } = require('../server.js');
const upstream = require('./helpers/fake-upstream.js');

let srv, BASE, fake, token, ids;

async function llamar(ruta, { metodo = 'GET', cuerpo, tk } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (tk) headers.Authorization = 'Bearer ' + tk;
  const r = await fetch(BASE + ruta, { method: metodo, headers, body: cuerpo && JSON.stringify(cuerpo) });
  return { status: r.status, body: await r.json() };
}
const paginasPedidas = () => fake.llamadas.filter(u => u.startsWith('https://diario.test/')).length;

before(async () => {
  fake = upstream.instalar();
  srv = createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${srv.address().port}`;
  ids = (await llamar('/api/news')).body.items.map(i => i.id);
  const cuenta = { nombre: 'Ana', email: 'ana@ejemplo.com', clave: 'Secreta123' };
  await llamar('/api/registro', { metodo: 'POST', cuerpo: cuenta });
  token = (await llamar('/api/login', { metodo: 'POST', cuerpo: cuenta })).body.token;
});
after(async () => { await new Promise(r => srv.close(r)); fake.restaurar(); });
beforeEach(() => fake.reiniciar());

test('CP-B01 /api/articulo trae el texto completo del diario y lo guarda: la 2.ª vez no vuelve a descargarlo', async () => {
  const a = await llamar('/api/articulo?id=' + ids[0]);
  assert.equal(a.status, 200);
  assert.match(a.body.articulo.parrafos[0], /^Texto completo de https:\/\/diario\.test\//);
  assert.deepEqual(a.body.comentarios, []);
  const b = await llamar('/api/articulo?id=' + ids[0]);
  assert.deepEqual(b.body.articulo.parrafos, a.body.articulo.parrafos);
  assert.equal(paginasPedidas(), 1);
});

test('CP-B02 si el diario no responde, entrega la noticia sin párrafos y reintenta en la próxima apertura', async () => {
  fake.articuloCaido = true;
  const a = await llamar('/api/articulo?id=' + ids[1]);
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.articulo.parrafos, []);
  assert.ok(a.body.articulo.resumen);
  fake.articuloCaido = false;
  assert.equal((await llamar('/api/articulo?id=' + ids[1])).body.articulo.parrafos.length, 1);
});

test('CP-B03 id con formato inválido responde 400 y uno desconocido 404, sin pedir páginas externas', async () => {
  assert.equal((await llamar('/api/articulo?id=../../etc')).status, 400);
  assert.equal((await llamar('/api/articulo')).status, 400);
  assert.equal((await llamar('/api/articulo?id=zzzzzz')).status, 404);
  assert.equal(paginasPedidas(), 0);
});

test('CP-B04 un usuario con sesión comenta y el comentario aparece en la noticia', async () => {
  await llamar('/api/articulo?id=' + ids[0]);
  const c = await llamar('/api/comentarios', { metodo: 'POST', tk: token, cuerpo: { id: ids[0], texto: '¡Golazo!' } });
  assert.equal(c.status, 201);
  assert.equal(c.body.comentario.autor, 'Ana');
  const lista = await llamar('/api/comentarios?id=' + ids[0]);
  assert.deepEqual(lista.body.comentarios.map(x => x.texto), ['¡Golazo!']);
});

test('CP-B05 comentar sin sesión responde 401; vacío 400; en noticia inexistente 404', async () => {
  assert.equal((await llamar('/api/comentarios', { metodo: 'POST', cuerpo: { id: ids[0], texto: 'Hola a todos' } })).status, 401);
  assert.equal((await llamar('/api/comentarios', { metodo: 'POST', tk: token, cuerpo: { id: ids[0], texto: ' ' } })).status, 400);
  assert.equal((await llamar('/api/comentarios', { metodo: 'POST', tk: token, cuerpo: { id: 'nada', texto: 'Hola a todos' } })).status, 404);
});

test('CP-B06 una noticia ya guardada se sigue sirviendo aunque salga de la portada', async () => {
  await llamar('/api/articulo?id=' + ids[0]);
  resetCache();
  fake.caidas = new Set(require('../feeds.js').FEEDS.map(f => f.id)); // todas las fuentes caídas
  const a = await llamar('/api/articulo?id=' + ids[0]);
  assert.equal(a.status, 200);
  assert.equal(a.body.articulo.parrafos.length, 1);
});

test('CP-B07 un error inesperado responde 500 sin filtrar detalles', async () => {
  const r = await fetch(BASE + '/api/comentarios', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: 'null' });
  assert.equal(r.status, 500);
  assert.deepEqual(await r.json(), { error: 'Error interno' });
});
