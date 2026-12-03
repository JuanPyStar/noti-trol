'use strict';
// Pruebas unitarias de blog.js: extracción del texto completo, caché en SQLite y comentarios (ítems B4, C4)
const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { abrirBD } = require('../db.js');
const { registrar } = require('../auth.js');
const { extraerArticulo, guardarArticulo, obtenerArticulo, validarComentario, comentar, listarComentarios } = require('../blog.js');

const LARGO = 'Millonarios ganó el clásico con un gol en el último minuto del partido.';
const ITEM = { id: 'abc1', title: 'Millonarios gana', link: 'https://diario.test/a', source: 'El Tiempo', author: '', image: 'https://img.test/rss.jpg', summary: 'Resumen', date: 1700000000000, sport: 'futbol' };

describe('extraerArticulo', () => {
  test('prefiere el articleBody del JSON-LD y separa los párrafos', () => {
    const ld = { '@graph': [{ '@type': 'WebPage' }, { '@type': 'NewsArticle', articleBody: `${LARGO}\n\nSegundo párrafo con bastante texto para contar.`, author: [{ name: 'Ana Gol' }], image: { url: 'https://img.test/ld.jpg' } }] };
    const html = `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><p>Texto del cuerpo que no debe usarse porque hay JSON-LD.</p></body></html>`;
    const a = extraerArticulo(html);
    assert.deepEqual(a.parrafos, [LARGO, 'Segundo párrafo con bastante texto para contar.']);
    assert.equal(a.autor, 'Ana Gol');
    assert.equal(a.imagen, 'https://img.test/ld.jpg');
  });

  test('sin JSON-LD usa los párrafos de <article>, limpia el HTML y descarta los cortos', () => {
    const html = `<body><p>Menú fuera del artículo que no cuenta para nada aquí.</p><article><p>${LARGO}</p><p>Corto</p><p>Otro <b>párrafo</b> largo con &aacute;nimo y texto suficiente.</p><p>${LARGO}</p></article></body>`;
    assert.deepEqual(extraerArticulo(html).parrafos, [LARGO, 'Otro párrafo largo con ánimo y texto suficiente.']);
  });

  test('sin <article> toma los párrafos del documento y la imagen de og:image', () => {
    const html = `<head><meta property="og:image" content="https://img.test/og.jpg"><meta name="author" content="Redacción"></head><body><p>${LARGO}</p><script>var x = "<p>no es texto de la noticia, es código</p>";</script></body>`;
    const a = extraerArticulo(html);
    assert.deepEqual(a.parrafos, [LARGO]);
    assert.equal(a.imagen, 'https://img.test/og.jpg');
    assert.equal(a.autor, 'Redacción');
  });

  test('JSON-LD roto o sin cuerpo no rompe la extracción', () => {
    const html = `<script type="application/ld+json">{roto</script><script type="application/ld+json">{"@type":"NewsArticle","author":"Luis"}</script><p>${LARGO}</p>`;
    const a = extraerArticulo(html);
    assert.deepEqual(a.parrafos, [LARGO]);
    assert.equal(a.autor, 'Luis');
  });

  test('descarta pies de foto con crédito y promos de newsletter, pero no frases con una sola barra', () => {
    const ruido = ['Lamine Yamal y Jan Oblak / JAVIER SORIANO / AFP', '‘Al habla con el director’: suscríbete a la newsletter semanal'];
    const vale = 'El parte médico del club (boletín 2/3) confirma que vuelve el sábado.';
    const ld = { '@type': 'NewsArticle', articleBody: [LARGO, ...ruido, vale].join('\n') };
    const a = extraerArticulo(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`);
    assert.deepEqual(a.parrafos, [LARGO, vale]);
  });

  test('un articleBody de un solo bloque largo se parte en párrafos por oraciones', () => {
    const frase = 'El equipo atacó por la banda y el delantero remató fuerte al arco.';
    const ld = { '@type': 'NewsArticle', articleBody: Array(20).fill(frase).join(' ') };
    const a = extraerArticulo(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`);
    assert.ok(a.parrafos.length > 2);
    assert.ok(a.parrafos.every(p => p.length < 600 && p.endsWith('.')));
    assert.equal(a.parrafos.join(' '), ld.articleBody);
  });

  test('separa párrafos que el diario pegó sin espacio, sin romper siglas ni números', () => {
    const uno = 'El club confirmó la lesión del volante en el entrenamiento de hoy.';
    const dos = 'Apenas vio la gravedad, el médico pidió exámenes en la clínica (3.5 km).';
    const ld = { '@type': 'NewsArticle', articleBody: uno + dos };
    assert.deepEqual(extraerArticulo(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`).parrafos, [uno, dos]);
  });

  test('una página sin texto devuelve una lista vacía', () => {
    assert.deepEqual(extraerArticulo('<html><body></body></html>').parrafos, []);
    assert.deepEqual(extraerArticulo('').parrafos, []);
  });
});

describe('guardarArticulo / obtenerArticulo', () => {
  let db;
  beforeEach(() => { db = abrirBD(':memory:'); });

  test('guarda la noticia completa y la devuelve con sus párrafos', () => {
    guardarArticulo(db, ITEM, { parrafos: [LARGO], autor: 'Ana', imagen: '' });
    const a = obtenerArticulo(db, 'abc1');
    assert.deepEqual(a.parrafos, [LARGO]);
    assert.equal(a.autor, 'Ana');
    assert.equal(a.imagen, 'https://img.test/rss.jpg'); // sin imagen extraída conserva la del RSS
    assert.equal(a.titulo, 'Millonarios gana');
  });

  test('volver a guardar actualiza en vez de duplicar', () => {
    guardarArticulo(db, ITEM, { parrafos: ['uno'], autor: '', imagen: '' });
    guardarArticulo(db, ITEM, { parrafos: ['dos'], autor: '', imagen: 'https://img.test/nueva.jpg' });
    assert.deepEqual(obtenerArticulo(db, 'abc1').parrafos, ['dos']);
    assert.equal(obtenerArticulo(db, 'abc1').imagen, 'https://img.test/nueva.jpg');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM articulos').get().n, 1);
  });

  test('un id desconocido devuelve null', () => {
    assert.equal(obtenerArticulo(db, 'nada'), null);
  });
});

describe('comentarios', () => {
  let db, ana;
  beforeEach(() => {
    db = abrirBD(':memory:');
    ana = registrar(db, { nombre: 'Ana', email: 'ana@ejemplo.com', clave: 'Secreta123' });
    guardarArticulo(db, ITEM, { parrafos: [LARGO], autor: '', imagen: '' });
  });

  test('validarComentario exige de 2 a 1000 caracteres de texto', () => {
    assert.equal(validarComentario('Buen gol'), '');
    assert.equal(validarComentario('x'.repeat(1000)), '');
    for (const malo of ['', ' a ', 'x'.repeat(1001), null, 7]) assert.notEqual(validarComentario(malo), '', JSON.stringify(malo));
  });

  test('comentar guarda el texto recortado con el nombre del autor', () => {
    const c = comentar(db, 'abc1', ana, '  ¡Qué partidazo!  ');
    assert.equal(c.texto, '¡Qué partidazo!');
    assert.equal(c.autor, 'Ana');
    assert.deepEqual(listarComentarios(db, 'abc1').map(x => x.texto), ['¡Qué partidazo!']);
  });

  test('el texto se guarda tal cual: el escape de HTML lo hace la vista', () => {
    comentar(db, 'abc1', ana, '<img src=x onerror=alert(1)>');
    assert.equal(listarComentarios(db, 'abc1')[0].texto, '<img src=x onerror=alert(1)>');
  });

  test('rechaza un comentario inválido (400) o sobre una noticia inexistente (404)', () => {
    assert.throws(() => comentar(db, 'abc1', ana, ''), { status: 400 });
    assert.throws(() => comentar(db, 'nada', ana, 'Hola a todos'), { status: 404 });
  });

  test('lista los comentarios del más antiguo al más nuevo y no mezcla noticias', () => {
    comentar(db, 'abc1', ana, 'Primero');
    comentar(db, 'abc1', ana, 'Segundo');
    assert.deepEqual(listarComentarios(db, 'abc1').map(x => x.texto), ['Primero', 'Segundo']);
    assert.deepEqual(listarComentarios(db, 'otra'), []);
  });
});
