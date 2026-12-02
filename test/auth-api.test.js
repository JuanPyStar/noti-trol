'use strict';
// Pruebas de integración de /api/registro, /api/login, /api/yo y /api/logout en el mismo proceso,
// con la base de datos en memoria (ítem C4: nada se escribe en disco)
process.env.NOTITROL_DB = ':memory:';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server.js');

const USUARIO = { nombre: 'Luis', email: 'luis@ejemplo.com', clave: 'Gol2026futbol' };
let srv, BASE;

before(async () => {
  srv = createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${srv.address().port}`;
});
after(() => new Promise(r => srv.close(r)));

async function llamar(ruta, { metodo = 'POST', cuerpo, token, crudo } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + ruta, { method: metodo, headers, body: crudo ?? (cuerpo && JSON.stringify(cuerpo)) });
  return { status: r.status, body: await r.json() };
}

test('CP-A01 registro válido responde 201 con el usuario sin la contraseña', async () => {
  const { status, body } = await llamar('/api/registro', { cuerpo: USUARIO });
  assert.equal(status, 201);
  assert.equal(body.usuario.email, USUARIO.email);
  assert.ok(!JSON.stringify(body).includes(USUARIO.clave));
});

test('CP-A02 registro repetido responde 409', async () => {
  const { status } = await llamar('/api/registro', { cuerpo: USUARIO });
  assert.equal(status, 409);
});

test('CP-A03 registro inválido responde 400 con la lista de errores', async () => {
  const { status, body } = await llamar('/api/registro', { cuerpo: { nombre: 'x', email: 'malo', clave: '123' } });
  assert.equal(status, 400);
  assert.equal(body.errores.length, 3);
});

test('CP-A04 un JSON mal formado o demasiado grande responde 400', async () => {
  assert.equal((await llamar('/api/registro', { crudo: '{no es json' })).status, 400);
  assert.equal((await llamar('/api/registro', { crudo: JSON.stringify({ nombre: 'x'.repeat(20000) }) })).status, 400);
});

test('CP-A05 los endpoints de cuenta solo aceptan su método', async () => {
  assert.equal((await llamar('/api/registro', { metodo: 'GET' })).status, 405);
  assert.equal((await llamar('/api/login', { metodo: 'GET' })).status, 405);
});

test('CP-A06 login correcto devuelve token y /api/yo identifica al usuario', async () => {
  const login = await llamar('/api/login', { cuerpo: { email: USUARIO.email, clave: USUARIO.clave } });
  assert.equal(login.status, 200);
  const yo = await llamar('/api/yo', { metodo: 'GET', token: login.body.token });
  assert.equal(yo.status, 200);
  assert.equal(yo.body.usuario.nombre, 'Luis');
});

test('CP-A07 login con clave incorrecta responde 401 con un mensaje genérico', async () => {
  const mala = await llamar('/api/login', { cuerpo: { email: USUARIO.email, clave: 'Incorrecta1' } });
  const nadie = await llamar('/api/login', { cuerpo: { email: 'nadie@ejemplo.com', clave: 'Incorrecta1' } });
  assert.equal(mala.status, 401);
  assert.deepEqual(mala.body, nadie.body); // no revela si el correo existe
});

test('CP-A08 /api/yo sin token o con token falso responde 401', async () => {
  assert.equal((await llamar('/api/yo', { metodo: 'GET' })).status, 401);
  assert.equal((await llamar('/api/yo', { metodo: 'GET', token: 'f'.repeat(64) })).status, 401);
});

test('CP-A09 /api/logout invalida el token', async () => {
  const { body } = await llamar('/api/login', { cuerpo: { email: USUARIO.email, clave: USUARIO.clave } });
  assert.equal((await llamar('/api/logout', { token: body.token })).status, 200);
  assert.equal((await llamar('/api/yo', { metodo: 'GET', token: body.token })).status, 401);
});
