'use strict';

/* ============================================================
   OCM — Oficina de Comunicación y Marketing
   Conexión con TikTok (Login Kit, sandbox) y métricas de la cuenta.

   - Los tokens de TikTok se guardan cifrados (AES-256-GCM) en ocm.tiktok_cuentas.
   - El CLIENT_SECRET solo se usa aquí, nunca llega al navegador.
   - El "state" del OAuth va firmado (HMAC) para evitar CSRF.
   - /cron (público, protegido con CRON_SECRET) sincroniza todas las cuentas.
   ============================================================ */

const express = require('express');
const crypto = require('crypto');
const { pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { requireModuleAccess } = require('../lib/moduleAccess');
const cloudinary = require('../config/cloudinary');


const router = express.Router();        // /api/ocm          (panel OCM)
const publico = express.Router();       // /api/public/ocm   (callback y cron)

const TT_AUTH = 'https://www.tiktok.com/v2/auth/authorize/';
const TT_API = 'https://open.tiktokapis.com/v2';
const CAMPOS_USUARIO = 'open_id,avatar_url,display_name,username,bio_description,profile_deep_link,is_verified,follower_count,following_count,likes_count,video_count,avatar_large_url';
const CAMPOS_VIDEO = 'id,title,video_description,create_time,cover_image_url,share_url,duration,height,width,embed_link,view_count,like_count,comment_count,share_count';
const PANEL_URL = () => (process.env.OCM_PANEL_URL || 'https://qubiraocm.vercel.app').replace(/\/$/, '');

// ─── Esquema ────────────────────────────────────────────────────────────────
let esquemaListo = null;
function asegurarEsquema() {
  if (!esquemaListo) {
    esquemaListo = pool.query(`
      CREATE SCHEMA IF NOT EXISTS ocm;
      CREATE TABLE IF NOT EXISTS ocm.tiktok_cuentas (
        id SERIAL PRIMARY KEY,
        open_id TEXT UNIQUE NOT NULL,
        username TEXT, display_name TEXT, avatar_url TEXT, bio TEXT, perfil_url TEXT,
        verificado BOOLEAN DEFAULT false,
        access_token_enc TEXT NOT NULL, refresh_token_enc TEXT NOT NULL,
        access_expira TIMESTAMPTZ, refresh_expira TIMESTAMPTZ, scope TEXT,
        conectado_por INTEGER, conectado_en TIMESTAMPTZ DEFAULT NOW(),
        ultima_sync TIMESTAMPTZ, ultimo_error TEXT
      );
      CREATE TABLE IF NOT EXISTS ocm.tiktok_metricas_diarias (
        cuenta_id INTEGER REFERENCES ocm.tiktok_cuentas(id) ON DELETE CASCADE,
        fecha DATE NOT NULL,
        seguidores INTEGER, seguidos INTEGER, likes BIGINT, videos INTEGER,
        PRIMARY KEY (cuenta_id, fecha)
      );
      CREATE TABLE IF NOT EXISTS ocm.tiktok_videos (
        video_id TEXT PRIMARY KEY,
        cuenta_id INTEGER REFERENCES ocm.tiktok_cuentas(id) ON DELETE CASCADE,
        titulo TEXT, portada TEXT, enlace TEXT, duracion INTEGER, publicado_en TIMESTAMPTZ,
        vistas BIGINT, likes BIGINT, comentarios BIGINT, compartidos BIGINT,
        actualizado TIMESTAMPTZ DEFAULT NOW()
      );
      /* Copia permanente de la portada: las URLs de TikTok vencen a los pocos días */
      ALTER TABLE ocm.tiktok_videos ADD COLUMN IF NOT EXISTS portada_cloud TEXT;
      ALTER TABLE ocm.tiktok_videos ADD COLUMN IF NOT EXISTS descripcion TEXT;
      ALTER TABLE ocm.tiktok_videos ADD COLUMN IF NOT EXISTS alto INTEGER;
      ALTER TABLE ocm.tiktok_videos ADD COLUMN IF NOT EXISTS ancho INTEGER;
      ALTER TABLE ocm.tiktok_videos ADD COLUMN IF NOT EXISTS embed TEXT;
      ALTER TABLE ocm.tiktok_cuentas ADD COLUMN IF NOT EXISTS avatar_grande TEXT;
      /* Videos fuera de las métricas: ocultos a mano o eliminados en TikTok */
      ALTER TABLE ocm.tiktok_videos ADD COLUMN IF NOT EXISTS oculto BOOLEAN DEFAULT false;
      ALTER TABLE ocm.tiktok_videos ADD COLUMN IF NOT EXISTS eliminado_en TIMESTAMPTZ;
      /* Fotos por hora (para los filtros «Hoy» y «Día»): de la cuenta y de cada video */
      CREATE TABLE IF NOT EXISTS ocm.tiktok_metricas_hora (
        cuenta_id INTEGER REFERENCES ocm.tiktok_cuentas(id) ON DELETE CASCADE,
        hora TIMESTAMPTZ NOT NULL,
        seguidores INTEGER, seguidos INTEGER, likes BIGINT, videos INTEGER,
        vistas BIGINT, likes_videos BIGINT, comentarios BIGINT, compartidos BIGINT,
        PRIMARY KEY (cuenta_id, hora)
      );
      CREATE TABLE IF NOT EXISTS ocm.tiktok_video_hora (
        video_id TEXT REFERENCES ocm.tiktok_videos(video_id) ON DELETE CASCADE,
        hora TIMESTAMPTZ NOT NULL,
        vistas BIGINT, likes BIGINT, comentarios BIGINT, compartidos BIGINT,
        PRIMARY KEY (video_id, hora)
      );
      ALTER TABLE ocm.tiktok_metricas_hora ADD COLUMN IF NOT EXISTS seguidores_ini INTEGER;
      ALTER TABLE ocm.tiktok_metricas_hora ADD COLUMN IF NOT EXISTS likes_ini BIGINT;
      ALTER TABLE ocm.tiktok_metricas_hora ADD COLUMN IF NOT EXISTS vistas_ini BIGINT;
      ALTER TABLE ocm.tiktok_metricas_hora ADD COLUMN IF NOT EXISTS likes_videos_ini BIGINT;
      ALTER TABLE ocm.tiktok_metricas_hora ADD COLUMN IF NOT EXISTS comentarios_ini BIGINT;
      ALTER TABLE ocm.tiktok_metricas_hora ADD COLUMN IF NOT EXISTS compartidos_ini BIGINT;
      ALTER TABLE ocm.tiktok_video_hora ADD COLUMN IF NOT EXISTS vistas_ini BIGINT;
      ALTER TABLE ocm.tiktok_video_hora ADD COLUMN IF NOT EXISTS likes_ini BIGINT;
      ALTER TABLE ocm.tiktok_video_hora ADD COLUMN IF NOT EXISTS comentarios_ini BIGINT;
      ALTER TABLE ocm.tiktok_video_hora ADD COLUMN IF NOT EXISTS compartidos_ini BIGINT;
    `).catch(e => { esquemaListo = null; throw e; });
  }
  return esquemaListo;
}

// ─── Cifrado de tokens y firma del state ────────────────────────────────────
function claveCifrado() {
  const k = process.env.TOKEN_ENCRYPTION_KEY || '';
  if (!k) throw new Error('Falta TOKEN_ENCRYPTION_KEY');
  return crypto.createHash('sha256').update(k).digest();
}
function cifrar(texto) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', claveCifrado(), iv);
  const datos = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), datos].map(b => b.toString('base64')).join('.');
}
function descifrar(valor) {
  const [iv, tag, datos] = String(valor).split('.').map(p => Buffer.from(p, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', claveCifrado(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(datos), d.final()]).toString('utf8');
}
function firmar(carga) {
  const secreto = process.env.OAUTH_STATE_SECRET;
  if (!secreto) throw new Error('Falta OAUTH_STATE_SECRET');
  const cuerpo = Buffer.from(JSON.stringify(carga)).toString('base64url');
  const firma = crypto.createHmac('sha256', secreto).update(cuerpo).digest('base64url');
  return `${cuerpo}.${firma}`;
}
function verificarState(state) {
  const [cuerpo, firma] = String(state || '').split('.');
  if (!cuerpo || !firma || !process.env.OAUTH_STATE_SECRET) return null;
  const esperada = crypto.createHmac('sha256', process.env.OAUTH_STATE_SECRET).update(cuerpo).digest('base64url');
  if (firma.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada))) return null;
  const carga = JSON.parse(Buffer.from(cuerpo, 'base64url').toString());
  return Date.now() - carga.ts < 10 * 60 * 1000 ? carga : null; // vale 10 minutos
}

// ─── Llamadas a TikTok ──────────────────────────────────────────────────────
// TikTok a veces responde 429/5xx (p. ej. 504: su servidor no contestó a tiempo)
// o la conexión se corta. Son fallas temporales: se reintenta hasta 3 veces
// con espera creciente antes de darlo por fallido.
const TT_TEMPORALES = new Set([408, 429, 500, 502, 503, 504]);
const esperar = ms => new Promise(r => setTimeout(r, ms));
class ErrorTemporalTikTok extends Error {}
async function fetchTikTok(url, opciones) {
  let ultimo;
  for (let intento = 0; intento < 3; intento++) {
    if (intento) await esperar(intento * 2000);
    try {
      const res = await fetch(url, { ...opciones, signal: AbortSignal.timeout(25000) });
      if (!TT_TEMPORALES.has(res.status)) return res;
      ultimo = new ErrorTemporalTikTok(`TikTok no respondió a tiempo (${res.status})`);
    } catch (e) {
      ultimo = new ErrorTemporalTikTok(`No se pudo conectar con TikTok (${e.name === 'TimeoutError' ? 'tiempo agotado' : e.message})`);
    }
  }
  throw ultimo;
}
async function pedirToken(params) {
  const res = await fetchTikTok(`${TT_API}/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: process.env.TIKTOK_CLIENT_KEY, client_secret: process.env.TIKTOK_CLIENT_SECRET, ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || !data.access_token) throw new Error(data.error_description || data.error || `TikTok respondió ${res.status}`);
  return data;
}
async function tiktok(ruta, token, { metodo = 'GET', cuerpo } = {}) {
  const res = await fetchTikTok(`${TT_API}${ruta}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.error && data.error.code && data.error.code !== 'ok')) throw new Error(data.error?.message || `TikTok respondió ${res.status}`);
  return data.data || {};
}
const expira = segundos => new Date(Date.now() + (Number(segundos) || 0) * 1000);

// Devuelve un access token vigente; lo renueva con el refresh token si vence en menos de 1 h
async function tokenVigente(cuenta) {
  if (cuenta.access_expira && new Date(cuenta.access_expira) - Date.now() > 3600 * 1000) return descifrar(cuenta.access_token_enc);
  const t = await pedirToken({ grant_type: 'refresh_token', refresh_token: descifrar(cuenta.refresh_token_enc) });
  await pool.query(`UPDATE ocm.tiktok_cuentas SET access_token_enc=$1, refresh_token_enc=$2, access_expira=$3, refresh_expira=$4 WHERE id=$5`,
    [cifrar(t.access_token), cifrar(t.refresh_token), expira(t.expires_in), expira(t.refresh_expires_in), cuenta.id]);
  return t.access_token;
}

/* Sube a Cloudinary la portada de los videos que aún no tienen copia, mientras
   la URL de TikTok siga vigente (recién llegada en esta sincronización). */
async function guardarPortadas(cuentaId) {
  const { rows } = await pool.query(
    `SELECT video_id, portada FROM ocm.tiktok_videos WHERE cuenta_id=$1 AND portada IS NOT NULL AND portada_cloud IS NULL`, [cuentaId]);
  for (const v of rows) {
    try {
      const r = await cloudinary.uploader.upload(v.portada, {
        folder: 'qubira/ocm/tiktok', public_id: v.video_id, overwrite: true, resource_type: 'image',
        transformation: [{ width: 540, crop: 'limit', quality: 'auto', fetch_format: 'auto' }],
      });
      await pool.query('UPDATE ocm.tiktok_videos SET portada_cloud=$1 WHERE video_id=$2', [r.secure_url, v.video_id]);
    } catch (e) {
      console.warn('[OCM] No se pudo copiar la portada de', v.video_id, e.message);
    }
  }
}

// Trae perfil, métricas del día y videos; guarda todo en la base
async function sincronizar(cuenta) {
  try {
    const token = await tokenVigente(cuenta);
    const { user: u = {} } = await tiktok(`/user/info/?fields=${CAMPOS_USUARIO}`, token);
    await pool.query(`UPDATE ocm.tiktok_cuentas SET username=$1, display_name=$2, avatar_url=$3, bio=$4, perfil_url=$5, verificado=$6, avatar_grande=$8, ultima_sync=NOW(), ultimo_error=NULL WHERE id=$7`,
      [u.username || null, u.display_name || null, u.avatar_url || null, u.bio_description || null, u.profile_deep_link || null, !!u.is_verified, cuenta.id, u.avatar_large_url || null]);
    await pool.query(`
      INSERT INTO ocm.tiktok_metricas_diarias (cuenta_id, fecha, seguidores, seguidos, likes, videos)
      VALUES ($1, (NOW() AT TIME ZONE 'America/Lima')::date, $2, $3, $4, $5)
      ON CONFLICT (cuenta_id, fecha) DO UPDATE SET seguidores=EXCLUDED.seguidores, seguidos=EXCLUDED.seguidos, likes=EXCLUDED.likes, videos=EXCLUDED.videos`,
      [cuenta.id, u.follower_count ?? null, u.following_count ?? null, u.likes_count ?? null, u.video_count ?? null]);

    let cursor = 0, completa = false;
    const vistos = [];
    for (let pagina = 0; pagina < 10; pagina++) { // hasta 200 videos
      const d = await tiktok(`/video/list/?fields=${CAMPOS_VIDEO}`, token, { metodo: 'POST', cuerpo: { max_count: 20, ...(cursor ? { cursor } : {}) } });
      for (const v of d.videos || []) { await guardarVideo(cuenta.id, v); vistos.push(String(v.id)); }
      if (!d.has_more || !d.cursor) { completa = true; break; }
      cursor = d.cursor;
    }
    if (completa && vistos.length) {
      await pool.query(`UPDATE ocm.tiktok_videos SET eliminado_en = NOW() WHERE cuenta_id = $1 AND eliminado_en IS NULL AND NOT (video_id = ANY($2::text[]))`, [cuenta.id, vistos]);
    }
    await fotoDiaria(cuenta.id);
    await fotoHora(cuenta.id, u);
    await guardarPortadas(cuenta.id);
    await pool.query('UPDATE ocm.tiktok_cuentas SET ultimo_error=NULL WHERE id=$1', [cuenta.id]); // terminó completa
    return { ok: true };
  } catch (e) {
    const msg = e instanceof ErrorTemporalTikTok
      ? `${e.message} tras 3 intentos. Es una falla temporal de TikTok: se volverá a intentar en la próxima sincronización automática y los datos mostrados son los de la última sincronización correcta.`
      : e.message;
    await pool.query('UPDATE ocm.tiktok_cuentas SET ultimo_error=$1 WHERE id=$2', [String(msg).slice(0, 500), cuenta.id]).catch(() => {});
    return { ok: false, error: e.message };
  }
}

async function guardarVideo(cuentaId, v) {
  await pool.query(`
    INSERT INTO ocm.tiktok_videos (video_id, cuenta_id, titulo, portada, enlace, duracion, publicado_en, vistas, likes, comentarios, compartidos, descripcion, alto, ancho, embed, actualizado)
    VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7),$8,$9,$10,$11,$12,$13,$14,$15,NOW())
    ON CONFLICT (video_id) DO UPDATE SET titulo=EXCLUDED.titulo,
      portada=COALESCE(EXCLUDED.portada, ocm.tiktok_videos.portada), enlace=COALESCE(EXCLUDED.enlace, ocm.tiktok_videos.enlace),
      vistas=EXCLUDED.vistas, likes=EXCLUDED.likes, comentarios=EXCLUDED.comentarios, compartidos=EXCLUDED.compartidos,
      descripcion=COALESCE(EXCLUDED.descripcion, ocm.tiktok_videos.descripcion),
      alto=COALESCE(EXCLUDED.alto, ocm.tiktok_videos.alto), ancho=COALESCE(EXCLUDED.ancho, ocm.tiktok_videos.ancho),
      embed=COALESCE(EXCLUDED.embed, ocm.tiktok_videos.embed), eliminado_en=NULL, actualizado=NOW()`,
    [String(v.id), cuentaId, v.title || v.video_description || '', v.cover_image_url || null, v.share_url || null, v.duration ?? null,
      v.create_time || null, v.view_count ?? 0, v.like_count ?? 0, v.comment_count ?? 0, v.share_count ?? 0,
      v.video_description || null, v.height ?? null, v.width ?? null, v.embed_link || null]);
}

// Foto diaria de las métricas (de toda la cuenta o de un solo video)
async function fotoDiaria(cuentaId, videoId = null) {
  await pool.query(`
    INSERT INTO ocm.tiktok_video_diario (video_id, fecha, vistas, likes, comentarios, compartidos)
    SELECT video_id, (NOW() AT TIME ZONE 'America/Lima')::date, vistas, likes, comentarios, compartidos
    FROM ocm.tiktok_videos WHERE cuenta_id = $1 AND COALESCE(oculto, false) = false AND eliminado_en IS NULL AND ($2::text IS NULL OR video_id = $2)
    ON CONFLICT (video_id, fecha) DO UPDATE SET vistas=EXCLUDED.vistas, likes=EXCLUDED.likes,
      comentarios=EXCLUDED.comentarios, compartidos=EXCLUDED.compartidos`, [cuentaId, videoId]);
}

// Foto de la hora en curso (se sobrescribe dentro de la misma hora con el último valor)
async function fotoHora(cuentaId, u) {
  await pool.query(`
    INSERT INTO ocm.tiktok_metricas_hora (cuenta_id, hora, seguidores, seguidos, likes, videos, vistas, likes_videos, comentarios, compartidos,
                                          seguidores_ini, likes_ini, vistas_ini, likes_videos_ini, comentarios_ini, compartidos_ini)
    SELECT $1, date_trunc('hour', NOW()), $2, $3, $4, $5, t.v, t.l, t.c, t.s, $2, $4, t.v, t.l, t.c, t.s
    FROM (SELECT COALESCE(SUM(vistas),0) v, COALESCE(SUM(likes),0) l, COALESCE(SUM(comentarios),0) c, COALESCE(SUM(compartidos),0) s
          FROM ocm.tiktok_videos WHERE cuenta_id = $1 AND COALESCE(oculto, false) = false AND eliminado_en IS NULL) t
    ON CONFLICT (cuenta_id, hora) DO UPDATE SET seguidores=EXCLUDED.seguidores, seguidos=EXCLUDED.seguidos, likes=EXCLUDED.likes,
      videos=EXCLUDED.videos, vistas=EXCLUDED.vistas, likes_videos=EXCLUDED.likes_videos, comentarios=EXCLUDED.comentarios, compartidos=EXCLUDED.compartidos,
      seguidores_ini=COALESCE(ocm.tiktok_metricas_hora.seguidores_ini, EXCLUDED.seguidores_ini), likes_ini=COALESCE(ocm.tiktok_metricas_hora.likes_ini, EXCLUDED.likes_ini),
      vistas_ini=COALESCE(ocm.tiktok_metricas_hora.vistas_ini, EXCLUDED.vistas_ini), likes_videos_ini=COALESCE(ocm.tiktok_metricas_hora.likes_videos_ini, EXCLUDED.likes_videos_ini),
      comentarios_ini=COALESCE(ocm.tiktok_metricas_hora.comentarios_ini, EXCLUDED.comentarios_ini), compartidos_ini=COALESCE(ocm.tiktok_metricas_hora.compartidos_ini, EXCLUDED.compartidos_ini)`,
    [cuentaId, u.follower_count ?? null, u.following_count ?? null, u.likes_count ?? null, u.video_count ?? null]);
  await pool.query(`
    INSERT INTO ocm.tiktok_video_hora (video_id, hora, vistas, likes, comentarios, compartidos, vistas_ini, likes_ini, comentarios_ini, compartidos_ini)
    SELECT video_id, date_trunc('hour', NOW()), vistas, likes, comentarios, compartidos, vistas, likes, comentarios, compartidos
    FROM ocm.tiktok_videos WHERE cuenta_id = $1 AND COALESCE(oculto, false) = false AND eliminado_en IS NULL
    ON CONFLICT (video_id, hora) DO UPDATE SET vistas=EXCLUDED.vistas, likes=EXCLUDED.likes, comentarios=EXCLUDED.comentarios, compartidos=EXCLUDED.compartidos,
      vistas_ini=COALESCE(ocm.tiktok_video_hora.vistas_ini, EXCLUDED.vistas_ini), likes_ini=COALESCE(ocm.tiktok_video_hora.likes_ini, EXCLUDED.likes_ini),
      comentarios_ini=COALESCE(ocm.tiktok_video_hora.comentarios_ini, EXCLUDED.comentarios_ini), compartidos_ini=COALESCE(ocm.tiktok_video_hora.compartidos_ini, EXCLUDED.compartidos_ini)`, [cuentaId]);
  // Se guardan 120 días de detalle por hora
  await pool.query(`DELETE FROM ocm.tiktok_video_hora WHERE hora < NOW() - INTERVAL '120 days'`);
  await pool.query(`DELETE FROM ocm.tiktok_metricas_hora WHERE hora < NOW() - INTERVAL '120 days'`);
}

async function cuentaPrincipal() {
  const { rows } = await pool.query('SELECT * FROM ocm.tiktok_cuentas ORDER BY conectado_en LIMIT 1');
  return rows[0] || null;
}

// ─── Rutas del panel (requieren sesión y acceso OCM) ───────────────────────
router.use(requireAuth);
router.use(requireModuleAccess('OCM', 'ACM'));
router.use((req, res, next) => asegurarEsquema().then(() => next()).catch(next));

// Clientes TikTok: personas que escriben por mensaje o comentario (tiktok-clientes.js)
router.use('/clientes', require('./tiktok-clientes').router);

const COLS_PUBLICAS = 'id, open_id, username, display_name, avatar_url, avatar_grande, bio, perfil_url, verificado, scope, conectado_en, ultima_sync, ultimo_error, access_expira, refresh_expira';

router.get('/tiktok/config', (req, res) => {
  res.json({
    configurado: !!(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET && process.env.TIKTOK_REDIRECT_URI && process.env.TOKEN_ENCRYPTION_KEY && process.env.OAUTH_STATE_SECRET),
    entorno: process.env.TIKTOK_ENV || 'sandbox',
    scopes: (process.env.TIKTOK_SCOPES || '').split(',').filter(Boolean),
  });
});

router.get('/tiktok/conectar', (req, res) => {
  try {
    if (!process.env.TIKTOK_CLIENT_KEY || !process.env.TIKTOK_REDIRECT_URI) return res.status(400).json({ error: 'Faltan las variables de TikTok en el servidor' });
    const url = new URL(TT_AUTH);
    url.search = new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY,
      scope: process.env.TIKTOK_SCOPES || 'user.info.basic,user.info.profile,user.info.stats,video.list',
      response_type: 'code',
      redirect_uri: process.env.TIKTOK_REDIRECT_URI,
      state: firmar({ uid: req.user.id, ts: Date.now(), n: crypto.randomBytes(8).toString('hex') }),
    });
    res.json({ url: url.toString() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/tiktok/resumen', async (req, res) => {
  try {
    const { rows: cuentas } = await pool.query(`SELECT ${COLS_PUBLICAS} FROM ocm.tiktok_cuentas ORDER BY conectado_en`);
    const cuenta = cuentas[0] || null;
    if (!cuenta) return res.json({ cuenta: null, historial: [], videos: [] });
    const dias = req.query.dias === 'todos' ? null : Math.min(Math.max(parseInt(req.query.dias, 10) || 90, 7), 365);
    const [{ rows: historial }, { rows: videos }, { rows: diario }] = await Promise.all([
      pool.query(`SELECT to_char(fecha,'YYYY-MM-DD') AS fecha, seguidores, seguidos, likes, videos FROM ocm.tiktok_metricas_diarias
                  WHERE cuenta_id=$1 AND ($2::int IS NULL OR fecha >= CURRENT_DATE - $2::int) ORDER BY fecha`, [cuenta.id, dias]),
      pool.query(`SELECT video_id, titulo, COALESCE(portada_cloud, portada) AS portada, enlace, duracion, publicado_en, vistas, likes, comentarios, compartidos,
                         descripcion, alto, ancho, embed, actualizado
                  FROM ocm.tiktok_videos WHERE cuenta_id=$1 AND COALESCE(oculto, false) = false AND eliminado_en IS NULL ORDER BY publicado_en DESC NULLS LAST`, [cuenta.id]),
      pool.query(`SELECT d.video_id, to_char(d.fecha,'YYYY-MM-DD') AS fecha, d.vistas, d.likes, d.comentarios, d.compartidos
                  FROM ocm.tiktok_video_diario d JOIN ocm.tiktok_videos v ON v.video_id = d.video_id
                  WHERE v.cuenta_id=$1 AND COALESCE(v.oculto, false) = false AND v.eliminado_en IS NULL
                    AND ($2::int IS NULL OR d.fecha >= CURRENT_DATE - $2::int) ORDER BY d.fecha`, [cuenta.id, dias]),
    ]);
    res.json({ cuenta, historial, videos, diario });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Un día organizado por horas (hora de Lima). Incluye la última foto del día anterior
   como punto de partida para calcular lo ganado en la primera hora. */
router.get('/tiktok/horas', async (req, res) => {
  try {
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : null;
    if (!fecha) return res.status(400).json({ error: 'Fecha inválida (AAAA-MM-DD)' });
    const cuenta = await cuentaPrincipal();
    if (!cuenta) return res.json({ fecha, base: null, horas: [], videos: [] });
    const desde = `(${'$2'}::date::timestamp AT TIME ZONE 'America/Lima')`, hasta = `((${'$2'}::date + 1)::timestamp AT TIME ZONE 'America/Lima')`;
    const cols = `to_char(hora AT TIME ZONE 'America/Lima', 'YYYY-MM-DD"T"HH24:00') AS hora, seguidores, seguidos, likes, videos, vistas, likes_videos, comentarios, compartidos, seguidores_ini, likes_ini, vistas_ini, likes_videos_ini, comentarios_ini, compartidos_ini`;
    const [{ rows: base }, { rows: horas }, { rows: videos }] = await Promise.all([
      pool.query(`SELECT ${cols} FROM ocm.tiktok_metricas_hora WHERE cuenta_id=$1 AND hora < ${desde} ORDER BY hora DESC LIMIT 1`, [cuenta.id, fecha]),
      pool.query(`SELECT ${cols} FROM ocm.tiktok_metricas_hora WHERE cuenta_id=$1 AND hora >= ${desde} AND hora < ${hasta} ORDER BY hora`, [cuenta.id, fecha]),
      pool.query(`
        WITH dia AS (
          SELECT h.video_id, h.hora, h.vistas, h.likes, h.comentarios, h.compartidos, h.vistas_ini, h.likes_ini, h.comentarios_ini, h.compartidos_ini
          FROM ocm.tiktok_video_hora h JOIN ocm.tiktok_videos v ON v.video_id = h.video_id
          WHERE v.cuenta_id = $1 AND COALESCE(v.oculto, false) = false AND v.eliminado_en IS NULL AND h.hora < ${hasta}
            AND h.hora >= (SELECT COALESCE(MAX(hora), ${desde}) FROM ocm.tiktok_video_hora x WHERE x.video_id = h.video_id AND x.hora < ${desde})
        )
        SELECT video_id, to_char(hora AT TIME ZONE 'America/Lima', 'YYYY-MM-DD"T"HH24:00') AS hora, vistas, likes, comentarios, compartidos,
               vistas_ini, likes_ini, comentarios_ini, compartidos_ini
        FROM dia ORDER BY video_id, hora`, [cuenta.id, fecha]),
    ]);
    res.json({ fecha, base: base[0] || null, horas, videos });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/tiktok/sincronizar', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM ocm.tiktok_cuentas ORDER BY conectado_en');
    if (!rows.length) return res.status(404).json({ error: 'No hay una cuenta de TikTok conectada' });
    // Si ya se sincronizó hace menos de 50 s (otra pestaña o el servidor), no se vuelve a consultar TikTok
    if (rows[0].ultima_sync && Date.now() - new Date(rows[0].ultima_sync) < 50000) return res.json({ ok: true, reciente: true });
    const r = await sincronizar(rows[0]);
    if (!r.ok) return res.status(502).json({ error: r.error });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Actualiza un solo video al instante (video/query)
// Videos fuera de las métricas (ocultos a mano o eliminados en TikTok)
router.get('/tiktok/videos/excluidos', async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT video_id, titulo, COALESCE(portada_cloud, portada) AS portada, publicado_en, vistas, oculto, eliminado_en
      FROM ocm.tiktok_videos WHERE COALESCE(oculto, false) OR eliminado_en IS NOT NULL ORDER BY publicado_en DESC NULLS LAST`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/tiktok/videos/:id/ocultar', async (req, res) => {
  try {
    const ocultar = req.body?.oculto !== false;
    // Al restaurar también se limpia la marca de eliminado (si sigue sin venir de TikTok, la próxima sincronización la vuelve a poner)
    const { rowCount } = await pool.query(`UPDATE ocm.tiktok_videos SET oculto = $1${ocultar ? '' : ', eliminado_en = NULL'} WHERE video_id = $2`, [ocultar, String(req.params.id)]);
    if (!rowCount) return res.status(404).json({ error: 'Video no encontrado' });
    res.json({ ok: true, oculto: ocultar });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/tiktok/videos/:id/actualizar', async (req, res) => {
  try {
    const cuenta = await cuentaPrincipal();
    if (!cuenta) return res.status(404).json({ error: 'No hay una cuenta de TikTok conectada' });
    const token = await tokenVigente(cuenta);
    const d = await tiktok(`/video/query/?fields=${CAMPOS_VIDEO}`, token, { metodo: 'POST', cuerpo: { filters: { video_ids: [String(req.params.id)] } } });
    const v = (d.videos || [])[0];
    if (!v) return res.status(404).json({ error: 'TikTok no devolvió ese video (¿fue eliminado o es privado?)' });
    await guardarVideo(cuenta.id, v);
    await fotoDiaria(cuenta.id, String(v.id));
    res.json({ ok: true, video: v });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

router.delete('/tiktok/cuenta/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM ocm.tiktok_cuentas WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Cuenta no encontrada' });
    // Revocar en TikTok (si falla igual se borra localmente)
    await fetch(`${TT_API}/oauth/revoke/`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_key: process.env.TIKTOK_CLIENT_KEY || '', client_secret: process.env.TIKTOK_CLIENT_SECRET || '', token: descifrar(rows[0].access_token_enc) }),
    }).catch(() => {});
    await pool.query('DELETE FROM ocm.tiktok_cuentas WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── Rutas públicas: callback de TikTok y cron ─────────────────────────────
publico.use((req, res, next) => asegurarEsquema().then(() => next()).catch(next));

publico.get('/tiktok/callback', async (req, res) => {
  const volver = (estado, msg = '') => res.redirect(`${PANEL_URL()}/index.html?tiktok=${estado}${msg ? '&msg=' + encodeURIComponent(msg) : ''}`);
  try {
    if (req.query.error) return volver('cancelado', req.query.error_description || req.query.error);
    const state = verificarState(req.query.state);
    if (!state) return volver('error', 'La solicitud venció o no es válida. Vuelve a intentarlo.');
    if (!req.query.code) return volver('error', 'TikTok no devolvió el código de autorización');

    const t = await pedirToken({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: process.env.TIKTOK_REDIRECT_URI });
    const { rows } = await pool.query(`
      INSERT INTO ocm.tiktok_cuentas (open_id, access_token_enc, refresh_token_enc, access_expira, refresh_expira, scope, conectado_por)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (open_id) DO UPDATE SET access_token_enc=EXCLUDED.access_token_enc, refresh_token_enc=EXCLUDED.refresh_token_enc,
        access_expira=EXCLUDED.access_expira, refresh_expira=EXCLUDED.refresh_expira, scope=EXCLUDED.scope, conectado_por=EXCLUDED.conectado_por, conectado_en=NOW()
      RETURNING *`,
      [t.open_id, cifrar(t.access_token), cifrar(t.refresh_token), expira(t.expires_in), expira(t.refresh_expires_in), t.scope || null, state.uid]);
    const r = await sincronizar(rows[0]);
    volver('ok', r.ok ? '' : 'Conectado, pero la primera sincronización falló: ' + r.error);
  } catch (e) {
    volver('error', e.message);
  }
});

// Cron diario: Authorization: Bearer <CRON_SECRET>
publico.all('/cron', async (req, res) => {
  const secreto = process.env.CRON_SECRET || '';
  const dado = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!secreto || dado.length !== secreto.length || !crypto.timingSafeEqual(Buffer.from(dado), Buffer.from(secreto))) {
    return res.status(401).json({ error: 'No autorizado' });
  }
  const { rows } = await pool.query('SELECT * FROM ocm.tiktok_cuentas');
  const resultados = [];
  for (const c of rows) resultados.push({ cuenta: c.username || c.open_id, ...(await sincronizar(c)) });
  res.json({ ok: true, resultados });
});

/* Sincronización automática interna: cada 5 min revisa si la hora en curso ya tiene
   foto; si no, sincroniza. Antes (cada 15 min con umbral de 55 min) podía saltarse una
   hora entera, p. ej. última a las 06:50 -> siguiente a las 08:05 y 07h quedaba vacía.
   Ahora toda hora con el servidor activo queda registrada en sus primeros ~5 min. */
async function autoSync() {
  try {
    await asegurarEsquema();
    const { rows } = await pool.query(`SELECT * FROM ocm.tiktok_cuentas WHERE ultima_sync IS NULL OR ultima_sync < date_trunc('hour', NOW())`);
    for (const c of rows) await sincronizar(c);
  } catch (e) { console.warn('[OCM] auto-sync:', e.message); }
}
if (process.env.NODE_ENV !== 'test' && process.env.OCM_AUTO_SYNC !== 'off') {
  setTimeout(autoSync, 30 * 1000).unref();            // al arrancar (tras un reinicio o deploy)
  setInterval(autoSync, 5 * 60 * 1000).unref();
}

module.exports = { router, publico };
