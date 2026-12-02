'use strict';
// Pruebas unitarias de auth.js (registro e inicio de sesión) sobre SQLite en memoria (ítems B4, B5, C4)
const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { abrirBD } = require('../db.js');
const { validarRegistro, registrar, iniciarSesion, usuarioPorToken, cerrarSesion, DURACION_SESION } = require('../auth.js');

const VALIDO = { nombre: 'Ana Pérez', email: 'ana@ejemplo.com', clave: 'Secreta123' };
let db;
beforeEach(() => { db = abrirBD(':memory:'); }); // cada caso arranca con una base vacía

describe('validarRegistro (caja negra: particiones y límites)', () => {
  test('datos válidos no devuelven errores', () => {
    assert.deepEqual(validarRegistro(VALIDO), []);
  });

  test('rechaza correos mal formados o demasiado largos', () => {
    for (const email of ['', 'ana', 'ana@', '@ejemplo.com', 'ana@ejemplo', 'a na@ejemplo.com', 'a'.repeat(250) + '@x.co', 42, undefined]) {
      assert.ok(validarRegistro({ ...VALIDO, email }).some(e => /correo/i.test(e)), `debe rechazar ${JSON.stringify(email)}`);
    }
  });

  test('la contraseña exige de 8 a 72 caracteres con letras y números', () => {
    for (const clave of ['', 'Abc1234', 'solotexto', '12345678', 'A1'.repeat(36) + 'x', null]) {
      assert.ok(validarRegistro({ ...VALIDO, clave }).some(e => /contraseña/i.test(e)), `debe rechazar ${JSON.stringify(clave)}`);
    }
    assert.deepEqual(validarRegistro({ ...VALIDO, clave: 'Abcdefg1' }), []); // límite inferior: 8
    assert.deepEqual(validarRegistro({ ...VALIDO, clave: 'A1'.repeat(36) }), []); // límite superior: 72
  });

  test('el nombre exige de 2 a 60 caracteres sin contar espacios de los extremos', () => {
    for (const nombre of ['', ' a ', 'x'.repeat(61), undefined]) {
      assert.ok(validarRegistro({ ...VALIDO, nombre }).some(e => /nombre/i.test(e)), `debe rechazar ${JSON.stringify(nombre)}`);
    }
    assert.deepEqual(validarRegistro({ ...VALIDO, nombre: 'Al' }), []);
  });

  test('un cuerpo ausente devuelve los tres errores', () => {
    assert.equal(validarRegistro(undefined).length, 3);
  });
});

describe('registrar', () => {
  test('crea el usuario y devuelve sus datos públicos, sin la contraseña', () => {
    const u = registrar(db, VALIDO);
    assert.equal(typeof u.id, 'number');
    assert.deepEqual({ nombre: u.nombre, email: u.email }, { nombre: 'Ana Pérez', email: 'ana@ejemplo.com' });
    assert.equal(Object.keys(u).some(k => /clave|hash|sal/.test(k)), false);
  });

  test('normaliza el correo (minúsculas y sin espacios) y recorta el nombre', () => {
    const u = registrar(db, { ...VALIDO, nombre: '  Ana  ', email: '  ANA@Ejemplo.COM ' });
    assert.equal(u.email, 'ana@ejemplo.com');
    assert.equal(u.nombre, 'Ana');
  });

  test('guarda la contraseña con hash y sal, nunca en texto plano', () => {
    registrar(db, VALIDO);
    registrar(db, { ...VALIDO, email: 'otro@ejemplo.com' });
    const filas = db.prepare('SELECT * FROM usuarios').all();
    for (const f of filas) assert.ok(!JSON.stringify(f).includes(VALIDO.clave));
    assert.notEqual(filas[0].hash, filas[1].hash); // misma clave, distinta sal
  });

  test('rechaza datos inválidos con estado 400 y no guarda nada', () => {
    assert.throws(() => registrar(db, { ...VALIDO, email: 'malo' }), { status: 400 });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM usuarios').get().n, 0);
  });

  test('rechaza un correo ya registrado con estado 409, sin importar mayúsculas', () => {
    registrar(db, VALIDO);
    assert.throws(() => registrar(db, { ...VALIDO, email: 'ANA@ejemplo.com' }), { status: 409 });
  });
});

describe('iniciarSesion y sesiones', () => {
  beforeEach(() => registrar(db, VALIDO));

  test('con credenciales correctas devuelve un token y el usuario', () => {
    const s = iniciarSesion(db, { email: 'Ana@Ejemplo.com', clave: VALIDO.clave });
    assert.match(s.token, /^[a-f0-9]{64}$/);
    assert.equal(s.usuario.email, 'ana@ejemplo.com');
  });

  test('con clave incorrecta, usuario inexistente o datos faltantes devuelve null', () => {
    assert.equal(iniciarSesion(db, { email: VALIDO.email, clave: 'Otra12345' }), null);
    assert.equal(iniciarSesion(db, { email: 'nadie@ejemplo.com', clave: VALIDO.clave }), null);
    assert.equal(iniciarSesion(db, {}), null);
    assert.equal(iniciarSesion(db, undefined), null);
  });

  test('el token identifica al usuario mientras la sesión no expire', () => {
    const { token } = iniciarSesion(db, VALIDO);
    assert.equal(usuarioPorToken(db, token).email, VALIDO.email);
    assert.equal(usuarioPorToken(db, token, Date.now() + DURACION_SESION + 1), null);
  });

  test('un token desconocido o vacío no identifica a nadie', () => {
    assert.equal(usuarioPorToken(db, 'f'.repeat(64)), null);
    assert.equal(usuarioPorToken(db, ''), null);
    assert.equal(usuarioPorToken(db, undefined), null);
  });

  test('el token no se guarda en claro en la base de datos', () => {
    const { token } = iniciarSesion(db, VALIDO);
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM sesiones').all()).includes(token));
  });

  test('cerrarSesion invalida el token', () => {
    const { token } = iniciarSesion(db, VALIDO);
    cerrarSesion(db, token);
    assert.equal(usuarioPorToken(db, token), null);
  });
});
