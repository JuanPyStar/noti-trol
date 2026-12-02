/* Noti-Trol · base de datos SQLite (módulo nativo node:sqlite, sin dependencias)
 * ruta ':memory:' para pruebas; en producción un archivo dentro de .data/ (no se sirve ni se versiona)
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ESQUEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY,
    nombre TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    sal TEXT NOT NULL,
    hash TEXT NOT NULL,
    creado INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sesiones (
    token_hash TEXT PRIMARY KEY,
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    expira INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS articulos (
    id TEXT PRIMARY KEY,
    titulo TEXT NOT NULL,
    enlace TEXT NOT NULL,
    fuente TEXT NOT NULL,
    autor TEXT NOT NULL DEFAULT '',
    imagen TEXT NOT NULL DEFAULT '',
    resumen TEXT NOT NULL DEFAULT '',
    fecha INTEGER NOT NULL,
    deporte TEXT NOT NULL DEFAULT '',
    parrafos TEXT NOT NULL,
    extraido INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS comentarios (
    id INTEGER PRIMARY KEY,
    articulo_id TEXT NOT NULL REFERENCES articulos(id) ON DELETE CASCADE,
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    texto TEXT NOT NULL,
    creado INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_comentarios_articulo ON comentarios(articulo_id, creado);
`;

function abrirBD(ruta) {
  if (ruta !== ':memory:') fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const db = new DatabaseSync(ruta);
  db.exec(ESQUEMA);
  return db;
}

module.exports = { abrirBD };
