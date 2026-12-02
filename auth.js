/* Noti-Trol · registro e inicio de sesión
 * Contraseñas con scrypt + sal aleatoria; tokens de sesión aleatorios guardados solo como SHA-256.
 */
'use strict';
const crypto = require('node:crypto');

const DURACION_SESION = 7 * 24 * 3600 * 1000; // 7 días
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)*\.[^\s@.]{2,}$/;

function errorHttp(status, mensaje, errores) {
  return Object.assign(new Error(mensaje), { status, errores });
}

const texto = v => (typeof v === 'string' ? v.trim() : '');
const normalizarEmail = v => texto(v).toLowerCase();

function validarRegistro(datos) {
  const d = datos || {};
  const errores = [];
  const nombre = texto(d.nombre), email = normalizarEmail(d.email), clave = typeof d.clave === 'string' ? d.clave : '';
  if (nombre.length < 2 || nombre.length > 60) errores.push('El nombre debe tener entre 2 y 60 caracteres.');
  if (email.length > 254 || !EMAIL.test(email)) errores.push('El correo no es válido.');
  if (clave.length < 8 || clave.length > 72 || !/[a-z]/i.test(clave) || !/\d/.test(clave)) errores.push('La contraseña debe tener entre 8 y 72 caracteres, con letras y números.');
  return errores;
}

function hashClave(clave, sal) { return crypto.scryptSync(clave, sal, 64).toString('hex'); }
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');
const publico = u => ({ id: u.id, nombre: u.nombre, email: u.email });

function registrar(db, datos) {
  const errores = validarRegistro(datos);
  if (errores.length) throw errorHttp(400, 'Datos de registro inválidos', errores);
  const nombre = texto(datos.nombre), email = normalizarEmail(datos.email);
  if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) throw errorHttp(409, 'Ese correo ya está registrado');
  const sal = crypto.randomBytes(16).toString('hex');
  const r = db.prepare('INSERT INTO usuarios (nombre, email, sal, hash, creado) VALUES (?, ?, ?, ?, ?)').run(nombre, email, sal, hashClave(datos.clave, sal), Date.now());
  return publico({ id: Number(r.lastInsertRowid), nombre, email });
}

function iniciarSesion(db, datos) {
  const d = datos || {};
  if (typeof d.clave !== 'string' || d.clave.length > 72) return null;
  const u = db.prepare('SELECT * FROM usuarios WHERE email = ?').get(normalizarEmail(d.email));
  // se calcula el hash aunque el usuario no exista, para no revelarlo por el tiempo de respuesta
  const calculado = Buffer.from(hashClave(d.clave, u ? u.sal : 'sin-usuario'), 'hex');
  if (!u || !crypto.timingSafeEqual(calculado, Buffer.from(u.hash, 'hex'))) return null;
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sesiones (token_hash, usuario_id, expira) VALUES (?, ?, ?)').run(hashToken(token), u.id, Date.now() + DURACION_SESION);
  return { token, usuario: publico(u) };
}

function usuarioPorToken(db, token, ahora = Date.now()) {
  if (typeof token !== 'string' || !token) return null;
  const u = db.prepare('SELECT u.* FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = ? AND s.expira > ?').get(hashToken(token), ahora);
  return u ? publico(u) : null;
}

function cerrarSesion(db, token) {
  if (typeof token === 'string') db.prepare('DELETE FROM sesiones WHERE token_hash = ?').run(hashToken(token));
}

module.exports = { validarRegistro, registrar, iniciarSesion, usuarioPorToken, cerrarSesion, errorHttp, DURACION_SESION };
