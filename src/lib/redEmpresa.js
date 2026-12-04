'use strict';

/* ============================================================
   Acceso por "Red de empresa"
   ------------------------------------------------------------
   Una red corporativa es una (o varias) IP públicas fijas desde las que
   sale la oficina — normalmente la IP del servidor de la VPN QUBIRA — más
   una clave corporativa que solo conoce DST/OTI. Si una red no tiene IP
   cargadas, funciona en modo "solo equipo registrado" (sin control de IP).

   Flujo (ver POST /api/auth/red/login):
   1. Primer ingreso de una persona en un equipo: usuario + contraseña +
      clave corporativa. Se registra el equipo (token aleatorio que queda
      en el navegador; aquí solo se guarda su hash) y la sesión no se
      cierra por inactividad: dura hasta que la persona cierre sesión.
   2. Siguientes ingresos en ese equipo: rostro + usuario + contraseña.
      La sesión se cierra tras 2 h sin actividad (configurable por red).
   En ambos casos no se pide 2FA. Si la IP deja de ser la de la red, la
   sesión se corta (ISO 27001 A.8.5 autenticación segura, A.8.20 redes).
   ============================================================ */

const crypto = require('crypto');
const net = require('net');
const { pool } = require('../db');

const METODO_PRIMERA = 'red_primera';
const METODO_ROSTRO = 'red_rostro';
const METODOS_RED = [METODO_PRIMERA, METODO_ROSTRO];
const INACTIVIDAD_DEFECTO_MIN = 120;

let listo = null;
function ensureRedSchema() {
  if (!listo) {
    // security.handoff_codes lo crea ensureSecuritySchema: va primero
    listo = require('./security').ensureSecuritySchema().then(() => pool.query(`
      CREATE SCHEMA IF NOT EXISTS security;

      CREATE TABLE IF NOT EXISTS security.redes_empresa (
        id SERIAL PRIMARY KEY,
        nombre TEXT NOT NULL,
        ips TEXT[] NOT NULL DEFAULT '{}',
        clave_hash TEXT NOT NULL,
        activa BOOLEAN NOT NULL DEFAULT true,
        inactividad_min INTEGER NOT NULL DEFAULT ${INACTIVIDAD_DEFECTO_MIN},
        notas TEXT,
        creado_por INTEGER,
        actualizado_por INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      /* Equipo registrado = navegador de una PC donde una persona ya hizo
         su primer ingreso con la clave corporativa. Solo se guarda el
         hash del token (el token en claro vive en ese navegador). */
      CREATE TABLE IF NOT EXISTS security.red_equipos (
        id BIGSERIAL PRIMARY KEY,
        red_id INTEGER NOT NULL REFERENCES security.redes_empresa(id) ON DELETE CASCADE,
        usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        user_agent TEXT,
        ip_registro TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ultimo_uso TIMESTAMPTZ,
        ultimo_ip TEXT,
        revocado_en TIMESTAMPTZ,
        revocado_por INTEGER,
        motivo_revocacion TEXT
      );
      CREATE INDEX IF NOT EXISTS red_equipos_usuario_idx ON security.red_equipos(usuario_id, red_id);

      /* Política de la sesión: inactividad_min NULL = la del panel (10 min),
         0 = sin cierre por inactividad, N = minutos. ultima_actividad la
         actualizan las acciones reales (no los "latidos" automáticos). */
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS metodo TEXT;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS ultima_actividad TIMESTAMPTZ;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS inactividad_min INTEGER;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS red_id INTEGER;
      ALTER TABLE security.handoff_codes ADD COLUMN IF NOT EXISTS sesion_origen BIGINT;
      -- Módulo por el que se entró desde el hub: define con qué área firma quien no tiene restricciones
      ALTER TABLE security.handoff_codes ADD COLUMN IF NOT EXISTS modulo TEXT;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS modulo TEXT;
    `)).catch(err => { listo = null; throw err; });
  }
  return listo;
}

/* ---------- IP ---------- */
function normalizarIp(ip) {
  if (!ip) return '';
  let s = String(ip).trim();
  if (s.startsWith('::ffff:') && net.isIPv4(s.slice(7))) s = s.slice(7);
  return s.toLowerCase();
}

function ipv4ANumero(ip) {
  return ip.split('.').reduce((acc, o) => (acc * 256) + Number(o), 0);
}

/* Acepta una IP exacta (IPv4 o IPv6) o un rango IPv4 en CIDR (190.12.34.0/24). */
function entradaValida(e) {
  const s = String(e || '').trim();
  if (net.isIP(s)) return true;
  const m = s.match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
  return !!(m && net.isIPv4(m[1]) && Number(m[2]) >= 8 && Number(m[2]) <= 32);
}

function ipCoincide(ip, lista) {
  const ipN = normalizarIp(ip);
  if (!ipN) return false;
  for (const entrada of lista || []) {
    const e = String(entrada).trim().toLowerCase();
    if (!e) continue;
    if (!e.includes('/')) { if (normalizarIp(e) === ipN) return true; continue; }
    if (!net.isIPv4(ipN)) continue;
    const [base, bitsTxt] = e.split('/');
    const bits = Number(bitsTxt);
    if (!net.isIPv4(base) || !(bits >= 0 && bits <= 32)) continue;
    const mascara = bits === 0 ? 0 : (0xFFFFFFFF << (32 - bits)) >>> 0;
    if (((ipv4ANumero(ipN) & mascara) >>> 0) === ((ipv4ANumero(base) & mascara) >>> 0)) return true;
  }
  return false;
}

/* ---------- Redes (con caché corta: se consultan en cada petición) ---------- */
let cacheRedes = { t: 0, filas: null };
async function redes() {
  if (cacheRedes.filas && Date.now() - cacheRedes.t < 30000) return cacheRedes.filas;
  await ensureRedSchema();
  const { rows } = await pool.query('SELECT id, nombre, ips, clave_hash, activa, inactividad_min FROM security.redes_empresa ORDER BY id');
  cacheRedes = { t: Date.now(), filas: rows };
  return rows;
}
function limpiarCache() { cacheRedes = { t: 0, filas: null }; }

/* Red activa a la que pertenece esta IP. Primero las que controlan IP;
   si ninguna coincide, una red en modo "solo equipo registrado". */
async function redParaIp(ip) {
  const activas = (await redes()).filter(r => r.activa);
  const porIp = activas.find(r => (r.ips || []).length && ipCoincide(ip, r.ips));
  if (porIp) return porIp;
  return activas.find(r => !(r.ips || []).length) || null;
}

async function redPorId(id) {
  return (await redes()).find(r => r.id === Number(id)) || null;
}

/* ---------- Equipos registrados ---------- */
const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');

async function equipoValido({ redId, usuarioId, token }) {
  if (!token || String(token).length < 32) return null;
  const { rows } = await pool.query(
    `SELECT id FROM security.red_equipos
     WHERE token_hash = $1 AND red_id = $2 AND usuario_id = $3 AND revocado_en IS NULL`,
    [hashToken(token), redId, usuarioId]
  );
  return rows[0] || null;
}

async function registrarEquipo({ redId, usuarioId, req, ip }) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO security.red_equipos (red_id, usuario_id, token_hash, user_agent, ip_registro, ultimo_uso, ultimo_ip)
     VALUES ($1, $2, $3, $4, $5, NOW(), $5)`,
    [redId, usuarioId, hashToken(token), String(req.headers['user-agent'] || '').slice(0, 400), ip]
  );
  return token;
}

async function marcarUsoEquipo(id, ip) {
  await pool.query('UPDATE security.red_equipos SET ultimo_uso = NOW(), ultimo_ip = $2 WHERE id = $1', [id, ip]);
}

/* ---------- Control en cada petición autenticada (middleware/auth.js) ----------
   Devuelve null si todo está bien, o { status, code, error } si la sesión
   debe cortarse. También anota la actividad real del usuario. */
async function controlarSesion(sesion, req) {
  const min = sesion.inactividad_min;
  if (min > 0) {
    const ultima = new Date(sesion.ultima_actividad || sesion.created_at || Date.now());
    if (Date.now() - ultima.getTime() > min * 60000) {
      await pool.query(`UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'idle' WHERE id = $1`, [sesion.id]).catch(() => {});
      return { status: 401, code: 'SESSION_IDLE', error: `Tu sesión se cerró tras ${min >= 60 ? Math.round(min / 60) + ' h' : min + ' min'} sin actividad` };
    }
  }

  if (sesion.red_id) {
    const red = await redPorId(sesion.red_id);
    const ip = req.ip || req.connection?.remoteAddress;
    if (!red || !red.activa) {
      await pool.query(`UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'network_disabled' WHERE id = $1`, [sesion.id]).catch(() => {});
      return { status: 401, code: 'NETWORK_DISABLED', error: 'El acceso por red de empresa fue desactivado' };
    }
    if ((red.ips || []).length && !ipCoincide(ip, red.ips)) {
      await pool.query(`UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'outside_network' WHERE id = $1`, [sesion.id]).catch(() => {});
      return { status: 401, code: 'OUTSIDE_NETWORK', error: 'Saliste de la red de la empresa: vuelve a iniciar sesión' };
    }
  }

  /* Actividad real = cualquier acción que cambia algo (POST/PUT/…) o el
     aviso explícito ?actividad=1 que mandan los paneles cuando la persona
     movió el mouse o tecleó. Los latidos automáticos (GET) no cuentan,
     si no la sesión nunca se cerraría con la pestaña abierta. */
  if (min != null && (req.method !== 'GET' || req.query?.actividad === '1')) {
    pool.query(
      `UPDATE sesiones SET ultima_actividad = NOW()
       WHERE id = $1 AND (ultima_actividad IS NULL OR ultima_actividad < NOW() - INTERVAL '1 minute')`,
      [sesion.id]
    ).catch(() => {});
  }
  return null;
}

module.exports = {
  METODO_PRIMERA, METODO_ROSTRO, METODOS_RED, INACTIVIDAD_DEFECTO_MIN,
  ensureRedSchema, normalizarIp, entradaValida, ipCoincide,
  redes, redParaIp, redPorId, limpiarCache,
  hashToken, equipoValido, registrarEquipo, marcarUsoEquipo,
  controlarSesion,
};
