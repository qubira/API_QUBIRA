'use strict';

/* ============================================================
   OCM — Clientes TikTok: personas que escriben a QUBIRA por mensaje
   directo o comentando en sus videos, para no perder ningún cliente.

   Montado en /api/ocm/clientes (hereda sesión y acceso OCM de ocm.js).

   - Cada persona es un contacto (usuario de TikTok) con su historial de
     interacciones: comentario (en qué video) o mensaje, texto, fecha y
     si QUBIRA ya respondió, cuándo y desde dónde (la página o la app).
   - Solo se registran interacciones de OTRAS personas: los comentarios
     y mensajes de la propia cuenta de QUBIRA no cuentan como contacto,
     solo como respuesta.
   - Hoy los datos se registran a mano. Cuando TikTok apruebe la app de
     QUBIRA en TikTok API for Business (Accounts API para comentarios y
     Business Messaging API para mensajes), entrarán solos con origen
     «api» y externo_id, sin duplicarse.
   - Datos personales (Ley 29733 / ISO 27001): solo los necesarios, con
     bitácora de quién hace qué, eliminación a pedido (derecho ARCO) y
     conservación máxima de 24 meses sin actividad, salvo clientes.
   ============================================================ */

const express = require('express');
const { pool } = require('../db');

const router = express.Router();

const ESTADOS = ['nuevo', 'en_conversacion', 'interesado', 'cliente', 'descartado'];
const TIPOS = ['comentario', 'mensaje'];
const VIAS = ['pagina', 'tiktok'];
const MESES_CONSERVACION = 24;

// ─── Esquema ────────────────────────────────────────────────────────────────
let esquema = null;
function asegurar() {
  if (!esquema) {
    esquema = pool.query(`
      CREATE SCHEMA IF NOT EXISTS ocm;
      CREATE TABLE IF NOT EXISTS ocm.tt_contactos (
        id SERIAL PRIMARY KEY,
        usuario TEXT NOT NULL,
        usuario_norm TEXT NOT NULL UNIQUE,
        nombre TEXT,
        perfil_url TEXT,
        open_id TEXT UNIQUE,
        estado TEXT NOT NULL DEFAULT 'nuevo',
        notas TEXT,
        responsable_id INTEGER,
        origen TEXT NOT NULL DEFAULT 'manual',
        creado_por INTEGER,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS ocm.tt_interacciones (
        id SERIAL PRIMARY KEY,
        contacto_id INTEGER NOT NULL REFERENCES ocm.tt_contactos(id) ON DELETE CASCADE,
        tipo TEXT NOT NULL,
        video_id TEXT,
        video_titulo TEXT,
        texto TEXT NOT NULL,
        fecha TIMESTAMPTZ NOT NULL,
        respondido BOOLEAN NOT NULL DEFAULT false,
        respondido_en TIMESTAMPTZ,
        respondido_via TEXT,
        respuesta TEXT,
        respondido_por INTEGER,
        externo_id TEXT UNIQUE,
        origen TEXT NOT NULL DEFAULT 'manual',
        creado_por INTEGER,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS tt_interacciones_contacto_idx ON ocm.tt_interacciones (contacto_id, fecha DESC);
      CREATE INDEX IF NOT EXISTS tt_interacciones_pend_idx ON ocm.tt_interacciones (respondido) WHERE respondido = false;
      /* Bitácora (ISO 27001 A.8.15): quién creó, cambió, respondió o eliminó.
         No copia el contenido de los mensajes. */
      CREATE TABLE IF NOT EXISTS ocm.tt_bitacora (
        id SERIAL PRIMARY KEY,
        usuario_id INTEGER,
        accion TEXT NOT NULL,
        contacto_id INTEGER,
        interaccion_id INTEGER,
        detalle JSONB,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `).catch(e => { esquema = null; throw e; });
  }
  return esquema;
}

/* Conservación: se eliminan los contactos sin actividad hace más de 24 meses
   (salvo los marcados como cliente). Corre como máximo una vez al día. */
let ultimaLimpieza = 0;
async function limpiarVencidos() {
  if (Date.now() - ultimaLimpieza < 24 * 36e5) return;
  ultimaLimpieza = Date.now();
  try {
    const { rows } = await pool.query(`
      DELETE FROM ocm.tt_contactos c
      WHERE c.estado <> 'cliente'
        AND GREATEST(c.actualizado_en, COALESCE((SELECT MAX(fecha) FROM ocm.tt_interacciones i WHERE i.contacto_id = c.id), c.creado_en))
            < NOW() - INTERVAL '${MESES_CONSERVACION} months'
      RETURNING c.id`);
    if (rows.length) await bitacora(null, 'conservacion_vencida', null, null, { eliminados: rows.length });
  } catch (e) { console.warn('[clientes] limpieza:', e.message); }
}

router.use((req, res, next) => asegurar().then(() => { limpiarVencidos(); next(); }).catch(next));

// ─── Utilidades ────────────────────────────────────────────────────────────
const corta = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);
const normUsuario = u => String(u || '').trim().replace(/^@+/, '').toLowerCase();
const usuarioValido = u => /^[a-z0-9._]{2,24}$/.test(u);
function fechaValida(v) {
  if (!v) return null;
  const d = new Date(v);
  if (isNaN(d) || d.getTime() > Date.now() + 5 * 60e3) return null; // no se aceptan fechas futuras
  return d.toISOString();
}
function urlTikTok(v) {
  const s = corta(v, 400);
  if (!s) return null;
  try { const u = new URL(s); return /(^|\.)tiktok\.com$/.test(u.hostname) && u.protocol === 'https:' ? u.toString() : null; } catch { return null; }
}
async function bitacora(usuarioId, accion, contactoId, interaccionId, detalle) {
  await pool.query(`INSERT INTO ocm.tt_bitacora (usuario_id, accion, contacto_id, interaccion_id, detalle) VALUES ($1,$2,$3,$4,$5)`,
    [usuarioId, accion, contactoId, interaccionId, detalle ? JSON.stringify(detalle) : null]).catch(e => console.warn('[clientes] bitácora:', e.message));
}
function datosInteraccion(b) {
  const tipo = TIPOS.includes(b.tipo) ? b.tipo : null;
  const texto = corta(b.texto, 2000);
  const fecha = fechaValida(b.fecha);
  if (!tipo) return { error: 'Indica si fue un comentario o un mensaje' };
  if (!texto) return { error: 'Escribe lo que dijo la persona' };
  if (!fecha) return { error: 'Fecha y hora inválidas (no pueden ser futuras)' };
  const respondido = b.respondido === true;
  return {
    tipo, texto, fecha,
    video_id: tipo === 'comentario' ? corta(b.video_id, 64) : null,
    video_titulo: tipo === 'comentario' ? corta(b.video_titulo, 300) : null,
    respondido,
    respondido_en: respondido ? (fechaValida(b.respondido_en) || new Date().toISOString()) : null,
    respondido_via: respondido ? (VIAS.includes(b.respondido_via) ? b.respondido_via : 'tiktok') : null,
    respuesta: respondido ? corta(b.respuesta, 2000) : null,
  };
}

/* Integración con TikTok API for Business: se activa cuando existan las
   credenciales de la app aprobada. Mientras tanto todo se registra a mano. */
function integracion() {
  const app = !!(process.env.TIKTOK_BIZ_APP_ID && process.env.TIKTOK_BIZ_SECRET);
  return {
    comentarios: app && process.env.TIKTOK_BIZ_COMENTARIOS === '1',
    mensajes: app && process.env.TIKTOK_BIZ_MENSAJES === '1',
    nota: app ? 'App de TikTok API for Business configurada.'
      : 'Pendiente: TikTok debe aprobar la app de QUBIRA en TikTok API for Business (Accounts API y Business Messaging API). Mientras tanto, registra los contactos a mano.',
  };
}

const SQL_CONTACTOS = `
  SELECT c.id, c.usuario, c.nombre, c.perfil_url, c.estado, c.notas, c.origen, c.creado_en, c.actualizado_en,
         c.responsable_id, ur.nombre AS responsable, uc.nombre AS creado_por_nombre,
         COUNT(i.id)::int AS interacciones,
         COUNT(i.id) FILTER (WHERE i.tipo = 'comentario')::int AS comentarios,
         COUNT(i.id) FILTER (WHERE i.tipo = 'mensaje')::int AS mensajes,
         COUNT(i.id) FILTER (WHERE NOT i.respondido)::int AS sin_responder,
         MIN(i.fecha) AS primer_contacto, MAX(i.fecha) AS ultimo_contacto,
         MIN(i.fecha) FILTER (WHERE NOT i.respondido) AS pendiente_desde,
         (ARRAY_AGG(json_build_object('tipo', i.tipo, 'texto', LEFT(i.texto, 160), 'video_titulo', i.video_titulo, 'fecha', i.fecha, 'respondido', i.respondido) ORDER BY i.fecha DESC) FILTER (WHERE i.id IS NOT NULL))[1] AS ultima
  FROM ocm.tt_contactos c
  LEFT JOIN ocm.tt_interacciones i ON i.contacto_id = c.id
  LEFT JOIN public.usuarios ur ON ur.id = c.responsable_id
  LEFT JOIN public.usuarios uc ON uc.id = c.creado_por`;

// ─── Rutas ────────────────────────────────────────────────────────────────

// Lista de contactos con filtros y resumen
router.get('/', async (req, res) => {
  try {
    const cond = [], p = [];
    const q = corta(req.query.q, 80);
    if (q) { p.push(`%${q.replace(/[%_]/g, '')}%`); cond.push(`(c.usuario ILIKE $${p.length} OR c.nombre ILIKE $${p.length} OR EXISTS (SELECT 1 FROM ocm.tt_interacciones x WHERE x.contacto_id = c.id AND (x.texto ILIKE $${p.length} OR x.video_titulo ILIKE $${p.length})))`); }
    if (ESTADOS.includes(req.query.estado)) { p.push(req.query.estado); cond.push(`c.estado = $${p.length}`); }
    if (TIPOS.includes(req.query.tipo)) { p.push(req.query.tipo); cond.push(`EXISTS (SELECT 1 FROM ocm.tt_interacciones x WHERE x.contacto_id = c.id AND x.tipo = $${p.length})`); }
    if (req.query.video) { p.push(String(req.query.video).slice(0, 64)); cond.push(`EXISTS (SELECT 1 FROM ocm.tt_interacciones x WHERE x.contacto_id = c.id AND x.video_id = $${p.length})`); }
    if (req.query.pendientes === '1') cond.push(`EXISTS (SELECT 1 FROM ocm.tt_interacciones x WHERE x.contacto_id = c.id AND NOT x.respondido)`);
    if (req.query.mios === '1') { p.push(req.user.id); cond.push(`c.responsable_id = $${p.length}`); }
    const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
    const [lista, resumen, videos] = await Promise.all([
      pool.query(`${SQL_CONTACTOS} ${where} GROUP BY c.id, ur.nombre, uc.nombre
                  ORDER BY (COUNT(i.id) FILTER (WHERE NOT i.respondido) > 0) DESC, MAX(i.fecha) DESC NULLS LAST, c.creado_en DESC LIMIT 500`, p),
      pool.query(`SELECT
          (SELECT COUNT(*) FROM ocm.tt_contactos)::int AS contactos,
          (SELECT COUNT(*) FROM ocm.tt_contactos WHERE creado_en > NOW() - INTERVAL '7 days')::int AS nuevos_7d,
          (SELECT COUNT(*) FROM ocm.tt_interacciones WHERE NOT respondido)::int AS sin_responder,
          (SELECT COUNT(*) FROM ocm.tt_interacciones WHERE NOT respondido AND fecha < NOW() - INTERVAL '24 hours')::int AS atrasados,
          (SELECT COUNT(*) FROM ocm.tt_interacciones WHERE tipo = 'comentario')::int AS comentarios,
          (SELECT COUNT(*) FROM ocm.tt_interacciones WHERE tipo = 'mensaje')::int AS mensajes,
          (SELECT ROUND(AVG(EXTRACT(EPOCH FROM (respondido_en - fecha)) / 60)) FROM ocm.tt_interacciones
             WHERE respondido AND respondido_en >= fecha AND fecha > NOW() - INTERVAL '30 days')::int AS minutos_respuesta,
          (SELECT json_object_agg(estado, n) FROM (SELECT estado, COUNT(*)::int n FROM ocm.tt_contactos GROUP BY estado) e) AS por_estado`),
      pool.query(`SELECT video_id, MAX(video_titulo) AS titulo, COUNT(*)::int AS comentarios, COUNT(DISTINCT contacto_id)::int AS personas,
                         COUNT(*) FILTER (WHERE NOT respondido)::int AS sin_responder
                  FROM ocm.tt_interacciones WHERE tipo = 'comentario' AND video_id IS NOT NULL GROUP BY video_id ORDER BY 3 DESC LIMIT 10`),
    ]);
    res.json({ contactos: lista.rows, resumen: resumen.rows[0], videos: videos.rows, estados: ESTADOS, integracion: integracion() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ficha de un contacto con todo su historial
router.get('/:id(\\d+)', async (req, res) => {
  try {
    const { rows } = await pool.query(`${SQL_CONTACTOS} WHERE c.id = $1 GROUP BY c.id, ur.nombre, uc.nombre`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Contacto no encontrado' });
    const { rows: inter } = await pool.query(`
      SELECT i.*, u.nombre AS respondido_por_nombre, uc.nombre AS creado_por_nombre
      FROM ocm.tt_interacciones i
      LEFT JOIN public.usuarios u ON u.id = i.respondido_por
      LEFT JOIN public.usuarios uc ON uc.id = i.creado_por
      WHERE i.contacto_id = $1 ORDER BY i.fecha DESC`, [req.params.id]);
    res.json({ contacto: rows[0], interacciones: inter, integracion: integracion() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Registrar un contacto (si el usuario ya existe, se le suma la interacción)
router.post('/', async (req, res) => {
  const b = req.body || {};
  const norm = normUsuario(b.usuario);
  if (!usuarioValido(norm)) return res.status(400).json({ error: 'Usuario de TikTok inválido (letras, números, punto o guion bajo; 2 a 24 caracteres)' });
  let inter = null;
  if (b.interaccion) { inter = datosInteraccion(b.interaccion); if (inter.error) return res.status(400).json({ error: inter.error }); }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ex = await client.query('SELECT id FROM ocm.tt_contactos WHERE usuario_norm = $1 FOR UPDATE', [norm]);
    let id, existia = false;
    if (ex.rows.length) { id = ex.rows[0].id; existia = true; }
    else {
      const estado = ESTADOS.includes(b.estado) ? b.estado : 'nuevo';
      const r = await client.query(`INSERT INTO ocm.tt_contactos (usuario, usuario_norm, nombre, perfil_url, estado, notas, responsable_id, creado_por)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`,
        [norm, norm, corta(b.nombre, 120), urlTikTok(b.perfil_url) || `https://www.tiktok.com/@${norm}`, estado, corta(b.notas, 4000), req.user.id]);
      id = r.rows[0].id;
    }
    let iid = null;
    if (inter) {
      const r = await client.query(`INSERT INTO ocm.tt_interacciones (contacto_id, tipo, video_id, video_titulo, texto, fecha, respondido, respondido_en, respondido_via, respuesta, respondido_por, creado_por)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [id, inter.tipo, inter.video_id, inter.video_titulo, inter.texto, inter.fecha, inter.respondido, inter.respondido_en, inter.respondido_via, inter.respuesta, inter.respondido ? req.user.id : null, req.user.id]);
      iid = r.rows[0].id;
      await client.query(`UPDATE ocm.tt_contactos SET actualizado_en = NOW(), estado = CASE WHEN estado = 'descartado' THEN 'en_conversacion' ELSE estado END WHERE id = $1`, [id]);
    }
    await client.query('COMMIT');
    await bitacora(req.user.id, existia ? 'agregar_interaccion' : 'crear_contacto', id, iid, inter ? { tipo: inter.tipo } : null);
    res.status(existia ? 200 : 201).json({ ok: true, id, existia });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  } finally { client.release(); }
});

// Editar datos del contacto: nombre, perfil, estado, notas, responsable
router.patch('/:id(\\d+)', async (req, res) => {
  try {
    const b = req.body || {}, sets = [], p = [], cambios = [];
    const poner = (col, val) => { p.push(val); sets.push(`${col} = $${p.length}`); cambios.push(col); };
    if ('nombre' in b) poner('nombre', corta(b.nombre, 120));
    if ('perfil_url' in b) poner('perfil_url', urlTikTok(b.perfil_url));
    if ('estado' in b) { if (!ESTADOS.includes(b.estado)) return res.status(400).json({ error: 'Estado inválido' }); poner('estado', b.estado); }
    if ('notas' in b) poner('notas', corta(b.notas, 4000));
    if ('responsable' in b) poner('responsable_id', b.responsable === 'yo' ? req.user.id : null);
    if (!sets.length) return res.status(400).json({ error: 'Nada que cambiar' });
    p.push(req.params.id);
    const { rowCount } = await pool.query(`UPDATE ocm.tt_contactos SET ${sets.join(', ')}, actualizado_en = NOW() WHERE id = $${p.length}`, p);
    if (!rowCount) return res.status(404).json({ error: 'Contacto no encontrado' });
    await bitacora(req.user.id, 'editar_contacto', +req.params.id, null, { campos: cambios, ...(b.estado ? { estado: b.estado } : {}) });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Eliminar un contacto y todo su historial (derecho de cancelación, Ley 29733)
router.delete('/:id(\\d+)', async (req, res) => {
  try {
    const motivo = corta(req.body?.motivo, 200) || 'Sin motivo indicado';
    const { rowCount } = await pool.query('DELETE FROM ocm.tt_contactos WHERE id = $1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Contacto no encontrado' });
    await bitacora(req.user.id, 'eliminar_contacto', +req.params.id, null, { motivo });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Agregar una interacción a un contacto
router.post('/:id(\\d+)/interacciones', async (req, res) => {
  try {
    const inter = datosInteraccion(req.body || {});
    if (inter.error) return res.status(400).json({ error: inter.error });
    const ex = await pool.query('SELECT 1 FROM ocm.tt_contactos WHERE id = $1', [req.params.id]);
    if (!ex.rows.length) return res.status(404).json({ error: 'Contacto no encontrado' });
    const r = await pool.query(`INSERT INTO ocm.tt_interacciones (contacto_id, tipo, video_id, video_titulo, texto, fecha, respondido, respondido_en, respondido_via, respuesta, respondido_por, creado_por)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [req.params.id, inter.tipo, inter.video_id, inter.video_titulo, inter.texto, inter.fecha, inter.respondido, inter.respondido_en, inter.respondido_via, inter.respuesta, inter.respondido ? req.user.id : null, req.user.id]);
    await pool.query(`UPDATE ocm.tt_contactos SET actualizado_en = NOW(), estado = CASE WHEN estado = 'descartado' THEN 'en_conversacion' ELSE estado END WHERE id = $1`, [req.params.id]);
    await bitacora(req.user.id, 'agregar_interaccion', +req.params.id, r.rows[0].id, { tipo: inter.tipo });
    res.status(201).json({ ok: true, id: r.rows[0].id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Marcar como respondida (o no) una interacción, con el texto de la respuesta
router.patch('/interacciones/:iid(\\d+)', async (req, res) => {
  try {
    const b = req.body || {};
    const respondido = b.respondido === true;
    const via = respondido ? (VIAS.includes(b.respondido_via) ? b.respondido_via : 'tiktok') : null;
    const { rows } = await pool.query(`UPDATE ocm.tt_interacciones SET respondido = $1,
        respondido_en = CASE WHEN $1 THEN COALESCE(respondido_en, NOW()) END, respondido_via = $2,
        respuesta = CASE WHEN $1 THEN COALESCE($3, respuesta) END, respondido_por = CASE WHEN $1 THEN $4::int END
      WHERE id = $5 RETURNING contacto_id`, [respondido, via, corta(b.respuesta, 2000), req.user.id, req.params.iid]);
    if (!rows.length) return res.status(404).json({ error: 'Interacción no encontrada' });
    await pool.query(`UPDATE ocm.tt_contactos SET actualizado_en = NOW(), estado = CASE WHEN $2 AND estado = 'nuevo' THEN 'en_conversacion' ELSE estado END WHERE id = $1`, [rows[0].contacto_id, respondido]);
    await bitacora(req.user.id, respondido ? 'marcar_respondido' : 'marcar_pendiente', rows[0].contacto_id, +req.params.iid, via ? { via } : null);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Borrar una interacción registrada por error
router.delete('/interacciones/:iid(\\d+)', async (req, res) => {
  try {
    const { rows } = await pool.query('DELETE FROM ocm.tt_interacciones WHERE id = $1 RETURNING contacto_id', [req.params.iid]);
    if (!rows.length) return res.status(404).json({ error: 'Interacción no encontrada' });
    await bitacora(req.user.id, 'eliminar_interaccion', rows[0].contacto_id, +req.params.iid, null);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Responder desde la página: necesita la app aprobada en TikTok API for Business
   (/business/comment/reply/create/ y /business/message/send/). Hasta entonces se
   responde en TikTok y se marca aquí como respondido desde la app. */
router.post('/interacciones/:iid(\\d+)/responder', async (req, res) => {
  const integ = integracion();
  const { rows } = await pool.query('SELECT tipo FROM ocm.tt_interacciones WHERE id = $1', [req.params.iid]).catch(() => ({ rows: [] }));
  if (!rows.length) return res.status(404).json({ error: 'Interacción no encontrada' });
  const activo = rows[0].tipo === 'comentario' ? integ.comentarios : integ.mensajes;
  if (!activo) return res.status(409).json({ error: 'Responder desde la página se activará cuando TikTok apruebe la app de QUBIRA. Por ahora responde en TikTok y márcalo como respondido.', codigo: 'integracion_pendiente' });
  return res.status(501).json({ error: 'La conexión con TikTok API for Business aún no está implementada en el servidor.' });
});

module.exports = { router, asegurar };
