'use strict';

const crypto = require('crypto');
const { authenticator } = require('otplib');
const { pool } = require('../db');
const { encrypt: encryptField, decrypt: decryptField } = require('./crypto');
const { logSecurityEvent } = require('./audit');

const MAX_LOGIN_ATTEMPTS = parseInt(process.env.MAX_LOGIN_ATTEMPTS) || 5;
const LOCKOUT_MINUTES = parseInt(process.env.LOCKOUT_MINUTES) || 15;
/* Regla de negocio específica de 2FA (distinta del bloqueo por
   contraseña de arriba): 3 códigos mal tolerados, el 4to ya bloquea
   15 min; si eso pasa 3 veces, la cuenta se suspende sola y solo DST
   la reactiva. Ver verifyAccountTotp más abajo. */
const TOTP_MAX_ATTEMPTS = 4;
const TOTP_LOCKOUT_MINUTES = 15;
const TOTP_MAX_LOCKOUTS_BEFORE_SUSPEND = 3;
const TOTP_AUTO_SUSPEND_MOTIVO = (count) =>
  `Suspensión automática: ${count} bloqueos temporales consecutivos por códigos de verificación en dos pasos incorrectos. Requiere reactivación manual desde DST.`;
const IP_EVASION_DISTINCT_IPS = parseInt(process.env.IP_EVASION_DISTINCT_IPS) || 2;
/* 120s en vez de 60: ADG/TI cargan como app completa (Tailwind CDN +
   librerías de documentos) antes de poder canjear el código, y el
   backend en Render puede tardar en "despertar" tras estar inactivo —
   con 60s ese margen a veces no alcanzaba y rebotaba al login. */
const HANDOFF_TTL_SECONDS = 120;
const BRUTE_FORCE_THRESHOLD = parseInt(process.env.BRUTE_FORCE_THRESHOLD) || 3;
const BRUTE_FORCE_WINDOW_MINUTES = parseInt(process.env.BRUTE_FORCE_WINDOW_MINUTES) || 60;

let ready = null;
function ensureSecuritySchema() {
  if (!ready) {
    ready = pool.query(`
      CREATE SCHEMA IF NOT EXISTS security;

      CREATE TABLE IF NOT EXISTS security.login_attempts (
        id BIGSERIAL PRIMARY KEY,
        username TEXT,
        ip TEXT,
        success BOOLEAN NOT NULL,
        user_agent TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS login_attempts_username_idx ON security.login_attempts(username, created_at DESC);
      CREATE INDEX IF NOT EXISTS login_attempts_ip_idx ON security.login_attempts(ip, created_at DESC);

      CREATE TABLE IF NOT EXISTS security.ip_status (
        ip TEXT PRIMARY KEY,
        category TEXT NOT NULL DEFAULT 'observacion'
          CHECK (category IN ('observacion','bloqueada','autorizada','sospechosa')),
        reason TEXT,
        blocked_until TIMESTAMPTZ,
        is_permanent BOOLEAN NOT NULL DEFAULT false,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        notes TEXT
      );
      /* true cuando el bloqueo lo hizo el propio dueño de la cuenta vía
         verificación facial (tras detectar que alguien más abrió su
         sesión) — ese caso puntual solo lo puede levantar DST, aunque
         Soporte pueda seguir viéndolo y desbloqueando cualquier otro IP
         normalmente. */
      ALTER TABLE security.ip_status ADD COLUMN IF NOT EXISTS locked_to_dst BOOLEAN NOT NULL DEFAULT false;

      CREATE TABLE IF NOT EXISTS security.handoff_codes (
        id BIGSERIAL PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        user_id INTEGER NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS handoff_codes_code_idx ON security.handoff_codes(code);

      /* Módulos otorgados explícitamente a una cuenta, ADEMÁS del que ya
         le da su área real — permite que alguien tenga TI+SOPORTE+ADG
         sin ser privilegiado y sin tocar rrhh.empleados. */
      CREATE TABLE IF NOT EXISTS security.usuario_modulos (
        usuario_id INTEGER NOT NULL,
        modulo TEXT NOT NULL,
        otorgado_por INTEGER,
        otorgado_en TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (usuario_id, modulo)
      );

      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS intentos_fallidos INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS bloqueada_hasta TIMESTAMPTZ;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS suspendida_motivo TEXT;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS suspendida_por INTEGER;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS suspendida_en TIMESTAMPTZ;

      /* Verificación en dos pasos (TOTP, RFC 6238) — compatible con
         Google Authenticator, Authy, etc. totp_secret va cifrado
         (AES-256-GCM, ver lib/crypto) igual que los campos sensibles de
         RRHH. totp_enabled queda en false mientras se está generando/
         escaneando el QR todavía sin confirmar con un primer código
         válido (ver POST /auth/totp/setup y /auth/totp/confirm). */
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_secret TEXT;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ;

      /* Bloqueo escalonado específico de 2FA (regla de negocio): 3
         códigos seguidos mal (4to intento ya bloquea) = bloqueo
         temporal de 15 min; si eso se repite 3 veces, la cuenta queda
         suspendida (igual que una suspensión manual de DST) y solo
         DST puede reactivarla. totp_failed_attempts y
         totp_lockout_count son el estado de la racha actual (se
         resetean con un código correcto); totp_lockout_total y
         totp_auto_suspended_total NUNCA se resetean — son el
         historial de vida de la cuenta, para que DST pueda ver si es
         reiterado aunque la racha actual ya se haya limpiado. */
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_failed_attempts INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_lockout_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_lockout_total INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_auto_suspended_total INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS totp_last_lockout_at TIMESTAMPTZ;

      /* Una sola sesión activa por cuenta: al iniciar sesión de nuevo se
         revocan las anteriores en vez de dejarlas convivir (ver
         issueSession en routes/auth.js). revoked_reason distingue "te
         desplazó un login nuevo" de una expiración natural, para poder
         avisarle a la sesión vieja con el IP que la reemplazó. */
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS revoked_reason TEXT;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS revoked_by_ip TEXT;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS canal TEXT DEFAULT 'web';
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS accuracy DOUBLE PRECISION;
      ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS location_address TEXT;

      CREATE TABLE IF NOT EXISTS security.login_locations (
        id BIGSERIAL PRIMARY KEY,
        usuario_id INTEGER REFERENCES usuarios(id) ON DELETE CASCADE,
        username TEXT,
        token TEXT,
        latitude DOUBLE PRECISION,
        longitude DOUBLE PRECISION,
        accuracy DOUBLE PRECISION,
        address TEXT,
        ip_address TEXT,
        user_agent TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS login_locations_user_idx ON security.login_locations(usuario_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS security.geofence_perimeter (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL DEFAULT 'Perímetro Corporativo Autorizado',
        points JSONB NOT NULL,
        active BOOLEAN NOT NULL DEFAULT true,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      /* Reconocimiento facial — RRHH captura el rostro del colaborador al
         darlo de alta (o después, editándolo); el servidor solo guarda el
         descriptor de 128 dimensiones que calcula face-api.js en el
         navegador, nunca una foto. Varias filas por usuario (varias
         capturas desde distintos ángulos) para que el match sea más
         confiable — se reemplazan todas juntas en cada (re)registro.
         "descriptor" guarda el vector cifrado (AES-256-GCM, ver lib/crypto)
         como TEXT en vez de JSONB — nunca se filtra ni se ordena por él en
         SQL, siempre se trae todo y se compara en memoria. */
      CREATE TABLE IF NOT EXISTS security.face_descriptors (
        id BIGSERIAL PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        descriptor TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE security.face_descriptors ALTER COLUMN descriptor TYPE TEXT USING descriptor::text;
      CREATE INDEX IF NOT EXISTS face_descriptors_usuario_idx ON security.face_descriptors(usuario_id);

      /* Diagnóstico temporal para calibrar FACE_MATCH_THRESHOLD con datos
         reales — guarda solo la distancia mínima encontrada en cada login
         facial fallido (nunca el descriptor ni ninguna imagen), para poder
         ver qué tan lejos estuvo del umbral sin depender de los logs del
         hosting. Se puede borrar esta tabla sin afectar nada más. */
      CREATE TABLE IF NOT EXISTS security.face_debug_log (
        id BIGSERIAL PRIMARY KEY,
        closest_usuario_id INTEGER,
        distance DOUBLE PRECISION NOT NULL,
        ip TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }
  return ready;
}

function clientIp(req) {
  return req.ip || req.connection?.remoteAddress || null;
}

/* ============================================================
   IP — una sola tabla con 4 categorías como estado, no 4 tablas.
   ============================================================ */
async function getIpStatus(ip) {
  if (!ip) return null;
  const { rows } = await pool.query('SELECT * FROM security.ip_status WHERE ip=$1', [ip]);
  return rows[0] || null;
}

function isIpBlockedRow(row) {
  if (!row || row.category !== 'bloqueada') return false;
  if (row.is_permanent) return true;
  return row.blocked_until && new Date(row.blocked_until) > new Date();
}

async function isIpBlocked(ip) {
  return isIpBlockedRow(await getIpStatus(ip));
}

/* lockedToDst solo se toca cuando el llamador lo pasa explícitamente
   (true/false) — el resto de los llamadores (el PUT /ips/:ip normal de
   Soporte/DST) no lo mencionan, así que se preserva lo que ya había en
   vez de resetearlo a false cada vez que alguien edita otra cosa del
   mismo IP. */
async function upsertIpStatus(ip, { category, reason, blockedUntil, isPermanent, adminId, notes, lockedToDst }) {
  let resolvedLockedToDst = lockedToDst;
  if (resolvedLockedToDst === undefined) {
    const { rows } = await pool.query('SELECT locked_to_dst FROM security.ip_status WHERE ip = $1', [ip]);
    resolvedLockedToDst = rows.length ? rows[0].locked_to_dst : false;
  }
  await pool.query(
    `INSERT INTO security.ip_status (ip, category, reason, blocked_until, is_permanent, created_by, updated_by, notes, locked_to_dst)
     VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8)
     ON CONFLICT (ip) DO UPDATE SET
       category = EXCLUDED.category, reason = EXCLUDED.reason, blocked_until = EXCLUDED.blocked_until,
       is_permanent = EXCLUDED.is_permanent, updated_by = EXCLUDED.updated_by, notes = EXCLUDED.notes,
       locked_to_dst = EXCLUDED.locked_to_dst, updated_at = NOW()`,
    [ip, category, reason || null, blockedUntil || null, !!isPermanent, adminId || null, notes || null, !!resolvedLockedToDst]
  );
}

/* Primer contacto de una IP con el login — si todavía no tiene
   categoría, la deja "en observación" en vez de crearla implícita. */
async function touchIpObservation(ip) {
  if (!ip) return;
  await pool.query(
    `INSERT INTO security.ip_status (ip, category) VALUES ($1, 'observacion')
     ON CONFLICT (ip) DO NOTHING`,
    [ip]
  );
}

/* ============================================================
   Intentos de login — registro + bloqueo por umbral configurable.
   ============================================================ */
async function recordLoginAttempt({ username, ip, success, userAgent }) {
  await pool.query(
    `INSERT INTO security.login_attempts (username, ip, success, user_agent) VALUES ($1,$2,$3,$4)`,
    [username || null, ip || null, success, userAgent || null]
  );
}

async function countRecentFailures(username, minutes) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM security.login_attempts
     WHERE username=$1 AND success=false AND created_at > NOW() - ($2 || ' minutes')::interval`,
    [username, minutes]
  );
  return rows[0].n;
}

/* Detecta el escenario del pedido: la misma cuenta falla desde varias
   IP distintas en la ventana de bloqueo — señal de que están rotando
   IP para evadir el límite. Si pasa, marca la IP actual sospechosa. */
async function distinctFailureIps(username, minutes) {
  const { rows } = await pool.query(
    `SELECT DISTINCT ip FROM security.login_attempts
     WHERE username=$1 AND success=false AND ip IS NOT NULL
       AND created_at > NOW() - ($2 || ' minutes')::interval`,
    [username, minutes]
  );
  return rows.map(r => r.ip);
}

async function lockAccount(userId, minutes) {
  await pool.query(
    `UPDATE usuarios SET intentos_fallidos = intentos_fallidos + 1,
       bloqueada_hasta = NOW() + ($2 || ' minutes')::interval
     WHERE id=$1`,
    [userId, minutes]
  );
}

async function bumpFailedAttempts(userId) {
  await pool.query('UPDATE usuarios SET intentos_fallidos = intentos_fallidos + 1 WHERE id=$1', [userId]);
}

async function resetFailedAttempts(userId) {
  await pool.query('UPDATE usuarios SET intentos_fallidos = 0, bloqueada_hasta = NULL WHERE id=$1', [userId]);
}

/* ============================================================
   Verificación TOTP reutilizable — centraliza el mismo criterio que
   antes se repetía en /auth/login/totp y en cada gate que pide
   re-confirmar con el código (DST, Soporte > Trabajadores, etc.):
   exige que la cuenta tenga 2FA activo, respeta el bloqueo temporal
   por intentos fallidos, y reusa el mismo contador de intentos que
   ya tenía la contraseña (una cuenta no puede fuerza-bruta el código
   solo porque esta vez el 401 vino de un endpoint distinto).
   ============================================================ */
async function verifyAccountTotp({ userId, username, code, ip, userAgent }) {
  const { rows } = await pool.query(
    `SELECT totp_secret, totp_enabled, bloqueada_hasta, suspendida_en,
            totp_failed_attempts, totp_lockout_count
     FROM usuarios WHERE id=$1`,
    [userId]
  );
  if (!rows.length || !rows[0].totp_enabled) {
    return { valid: false, error: 'Tu cuenta no tiene activada la verificación en dos pasos. Actívala desde "Seguridad" en la pantalla de selección de módulo.' };
  }
  if (rows[0].suspendida_en) {
    return { valid: false, error: 'Tu cuenta está suspendida por seguridad. Contacta a DST para reactivarla.' };
  }
  if (rows[0].bloqueada_hasta && new Date(rows[0].bloqueada_hasta) > new Date()) {
    return { valid: false, error: 'Demasiados códigos incorrectos. Tu cuenta está bloqueada temporalmente por seguridad. Intenta más tarde.' };
  }

  const secret = rows[0].totp_secret ? decryptField(rows[0].totp_secret) : null;
  const valid = !!secret && authenticator.verify({ token: String(code || '').trim(), secret });

  await recordLoginAttempt({ username, ip, success: valid, userAgent });

  if (valid) {
    /* Un código correcto limpia la racha actual — no el historial de
       vida (totp_lockout_total / totp_auto_suspended_total), que
       nunca se resetea porque es justo lo que DST necesita para ver
       si los bloqueos de esta cuenta son reiterados. */
    await pool.query('UPDATE usuarios SET totp_failed_attempts=0, totp_lockout_count=0 WHERE id=$1', [userId]);
    return { valid: true };
  }

  const { rows: bump } = await pool.query(
    `UPDATE usuarios SET totp_failed_attempts = totp_failed_attempts + 1
     WHERE id=$1 RETURNING totp_failed_attempts, totp_lockout_count`,
    [userId]
  );
  const failedCount = bump[0].totp_failed_attempts;
  if (failedCount < TOTP_MAX_ATTEMPTS) {
    return { valid: false, error: 'Código inválido' };
  }

  const newLockoutCount = bump[0].totp_lockout_count + 1;
  if (newLockoutCount >= TOTP_MAX_LOCKOUTS_BEFORE_SUSPEND) {
    await pool.query(
      `UPDATE usuarios SET totp_failed_attempts=0, totp_lockout_count=0, bloqueada_hasta=NULL,
         totp_lockout_total = totp_lockout_total + 1,
         totp_auto_suspended_total = totp_auto_suspended_total + 1,
         totp_last_lockout_at = NOW(),
         suspendida_en = NOW(), suspendida_motivo = $2, suspendida_por = NULL
       WHERE id=$1`,
      [userId, TOTP_AUTO_SUSPEND_MOTIVO(newLockoutCount)]
    );
    await logSecurityEvent({ userId, path: 'security.verifyAccountTotp', actionType: 'account_suspended', ip, statusCode: 403 }).catch(() => {});
    return { valid: false, error: 'Tu cuenta fue suspendida automáticamente por seguridad tras varios bloqueos por códigos incorrectos. Contacta a DST para reactivarla.' };
  }

  await pool.query(
    `UPDATE usuarios SET totp_failed_attempts=0, totp_lockout_count=$2,
       bloqueada_hasta = NOW() + ($3 || ' minutes')::interval,
       totp_lockout_total = totp_lockout_total + 1,
       totp_last_lockout_at = NOW()
     WHERE id=$1`,
    [userId, newLockoutCount, TOTP_LOCKOUT_MINUTES]
  );
  await logSecurityEvent({ userId, path: 'security.verifyAccountTotp', actionType: 'account_locked', ip, statusCode: 403 }).catch(() => {});
  return {
    valid: false,
    error: `Demasiados códigos incorrectos. Tu cuenta quedó bloqueada temporalmente por ${TOTP_LOCKOUT_MINUTES} minutos (bloqueo ${newLockoutCount} de ${TOTP_MAX_LOCKOUTS_BEFORE_SUSPEND} antes de la suspensión automática).`,
  };
}

/* ============================================================
   Traspaso entre paneles — código de un solo uso, vence en 60s.
   No hay dominio/cookie compartida entre paneles (son proyectos de
   Vercel separados), así que la sesión se traspasa con esto en vez
   de pedir credenciales de nuevo en cada uno.
   ============================================================ */
async function createHandoffCode(userId) {
  const code = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + HANDOFF_TTL_SECONDS * 1000);
  await pool.query(
    'INSERT INTO security.handoff_codes (code, user_id, expires_at) VALUES ($1,$2,$3)',
    [code, userId, expires]
  );
  return code;
}

async function consumeHandoffCode(code) {
  if (!code) return null;
  const { rows } = await pool.query(
    `UPDATE security.handoff_codes SET used_at = NOW()
     WHERE code=$1 AND used_at IS NULL AND expires_at > NOW()
     RETURNING user_id`,
    [code]
  );
  return rows.length ? rows[0].user_id : null;
}

/* ============================================================
   Permisos por módulo, otorgados explícitamente (además del que ya
   da el área real del empleado — ver moduleAccess.js).
   ============================================================ */
async function getGrantedModules(userId) {
  const { rows } = await pool.query('SELECT modulo FROM security.usuario_modulos WHERE usuario_id=$1', [userId]);
  return rows.map(r => r.modulo);
}

async function setGrantedModules(userId, modules, adminId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM security.usuario_modulos WHERE usuario_id=$1', [userId]);
    for (const m of modules) {
      await client.query(
        'INSERT INTO security.usuario_modulos (usuario_id, modulo, otorgado_por) VALUES ($1,$2,$3)',
        [userId, m, adminId]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { client.release(); }
}

/* ============================================================
   Suspensión manual — distinta del bloqueo automático temporal
   (bloqueada_hasta): esta no vence sola, la levanta un admin.
   ============================================================ */
async function suspendUser(userId, motivo, adminId) {
  const { rows: [resultado] } = await pool.query(`
    WITH cuenta AS (
      UPDATE usuarios
      SET suspendida_motivo = $2, suspendida_por = $3, suspendida_en = NOW()
      WHERE id = $1 AND id <> $3 AND suspendida_en IS NULL
      RETURNING id
    ), cerradas AS (
      UPDATE sesiones
      SET expires_at = NOW(), revoked_reason = 'account_suspended'
      WHERE usuario_id IN (SELECT id FROM cuenta) AND expires_at > NOW()
      RETURNING id
    )
    SELECT EXISTS(SELECT 1 FROM cuenta) AS suspendida, (SELECT COUNT(*)::int FROM cerradas) AS cerradas`,
    [userId, motivo, adminId]);
  return resultado;
}
async function unsuspendUser(userId) {
  await pool.query(
    'UPDATE usuarios SET suspendida_motivo=NULL, suspendida_por=NULL, suspendida_en=NULL WHERE id=$1',
    [userId]
  );
}

/* ============================================================
   Salud de la base de datos ("sondeo"): estado real del pool de
   conexiones de pg (no hay integración con la API de Neon todavía —
   eso requeriría un API key de Neon que hoy no existe en el
   proyecto; esto es lo que sí se puede medir sin credenciales
   nuevas). ping_ms mide la ida y vuelta de una consulta trivial.
   ============================================================ */
async function getDbHealth() {
  const start = Date.now();
  await pool.query('SELECT 1');
  const pingMs = Date.now() - start;
  return {
    ping_ms: pingMs,
    pool_total: pool.totalCount,
    pool_idle: pool.idleCount,
    pool_waiting: pool.waitingCount,
    pool_max: pool.options.max,
  };
}

/* Serie diaria de los últimos N días (incluye días sin datos, en 0,
   para que el gráfico no tenga huecos). */
async function getLoginSeries(days = 14) {
  const { rows } = await pool.query(`
    SELECT d::date AS dia,
           COALESCE(ok.n, 0)::int AS exitosos,
           COALESCE(fail.n, 0)::int AS fallidos
    FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, interval '1 day') d
    LEFT JOIN (
      SELECT date_trunc('day', created_at)::date AS dia, count(*) AS n
      FROM security.login_attempts
      WHERE success = true AND created_at >= CURRENT_DATE - ($1::int - 1)
      GROUP BY 1
    ) ok ON ok.dia = d::date
    LEFT JOIN (
      SELECT date_trunc('day', created_at)::date AS dia, count(*) AS n
      FROM security.login_attempts
      WHERE success = false AND created_at >= CURRENT_DATE - ($1::int - 1)
      GROUP BY 1
    ) fail ON fail.dia = d::date
    ORDER BY d`, [days]);
  return rows;
}

async function getAccessDeniedSeries(days = 14) {
  const { rows } = await pool.query(`
    SELECT d::date AS dia, COALESCE(x.n, 0)::int AS total
    FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, interval '1 day') d
    LEFT JOIN (
      SELECT date_trunc('day', created_at)::date AS dia, count(*) AS n
      FROM audit.logs
      WHERE action_type = 'access_denied' AND created_at >= CURRENT_DATE - ($1::int - 1)
      GROUP BY 1
    ) x ON x.dia = d::date
    ORDER BY d`, [days]);
  return rows;
}

/* Distribución de sesiones activas por área — para un gráfico simple
   de qué tan repartido está el uso del sistema ahora mismo. */
async function getSessionsByArea() {
  const { rows } = await pool.query(`
    SELECT COALESCE(c.nombre, 'Sin área') AS area, count(*)::int AS n
    FROM sesiones s
    JOIN usuarios u ON u.id = s.usuario_id
    LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
    LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
    WHERE s.expires_at > NOW()
    GROUP BY 1 ORDER BY n DESC`);
  return rows;
}

/* Lista cruda de intentos de login de hoy — para el detalle que
   despliega la tarjeta "Logins hoy" del dashboard (incluye fallidos,
   que no quedan en audit.logs porque esa tabla solo registra
   peticiones ya autenticadas). */
async function getLoginsToday(limit = 100) {
  const { rows } = await pool.query(`
    SELECT username, ip, success, user_agent, created_at
    FROM security.login_attempts
    WHERE created_at >= CURRENT_DATE
    ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows;
}

/* ============================================================
   Señales de fuerza bruta / abuso de login — sobre los mismos datos
   que ya se registran en cada intento (security.login_attempts) y en
   el bloqueo automático (usuarios.bloqueada_hasta). No es un motor de
   detección nuevo: agrupa lo que ya existe con un umbral configurable.
   ============================================================ */
async function getThreatSignals() {
  const [byIp, byUsername, locked] = await Promise.all([
    pool.query(`
      SELECT ip, count(*)::int AS fallidos, max(created_at) AS last_attempt,
             array_agg(DISTINCT username) FILTER (WHERE username IS NOT NULL) AS usernames
      FROM security.login_attempts
      WHERE success = false AND ip IS NOT NULL
        AND created_at >= NOW() - ($1 || ' minutes')::interval
      GROUP BY ip HAVING count(*) >= $2
      ORDER BY fallidos DESC LIMIT 20`, [BRUTE_FORCE_WINDOW_MINUTES, BRUTE_FORCE_THRESHOLD]),
    pool.query(`
      SELECT username, count(*)::int AS fallidos, max(created_at) AS last_attempt,
             array_agg(DISTINCT ip) FILTER (WHERE ip IS NOT NULL) AS ips
      FROM security.login_attempts
      WHERE success = false AND username IS NOT NULL
        AND created_at >= NOW() - ($1 || ' minutes')::interval
      GROUP BY username HAVING count(*) >= $2
      ORDER BY fallidos DESC LIMIT 20`, [BRUTE_FORCE_WINDOW_MINUTES, BRUTE_FORCE_THRESHOLD]),
    pool.query(`
      SELECT id, username, nombre, apellidos, intentos_fallidos, bloqueada_hasta
      FROM usuarios
      WHERE bloqueada_hasta IS NOT NULL AND bloqueada_hasta > NOW()
      ORDER BY bloqueada_hasta DESC LIMIT 50`),
  ]);
  return {
    by_ip: byIp.rows,
    by_username: byUsername.rows,
    locked_accounts: locked.rows,
    threshold: BRUTE_FORCE_THRESHOLD,
    window_minutes: BRUTE_FORCE_WINDOW_MINUTES,
  };
}

/* Historial de login por día de una cuenta puntual (para el
   desplegable de Sesiones) — se lee de login_attempts, así que
   incluye tanto los intentos fallidos como los exitosos, no solo las
   sesiones que siguen activas. */
async function getLoginHistory(username, days = 30) {
  const { rows } = await pool.query(`
    SELECT date_trunc('day', created_at)::date AS dia,
           count(*) FILTER (WHERE success) ::int AS exitosos,
           count(*) FILTER (WHERE NOT success)::int AS fallidos,
           json_agg(json_build_object('created_at', created_at, 'ip', ip, 'success', success, 'user_agent', user_agent)
                    ORDER BY created_at DESC) AS eventos
    FROM security.login_attempts
    WHERE username = $1 AND created_at >= NOW() - ($2 || ' days')::interval
    GROUP BY 1 ORDER BY 1 DESC`, [username, days]);
  return rows;
}

/* ============================================================
   Reconocimiento facial — el navegador (face-api.js) calcula un
   vector de 128 dimensiones por rostro; acá solo se guardan y
   comparan esos vectores (nunca una imagen). El match es 1:N: se
   compara el vector que llega contra el de TODOS los colaboradores
   con rostro registrado y se toma la distancia euclidiana mínima —
   con pocas decenas/cientos de empleados esto es instantáneo, no
   hace falta una librería de búsqueda aproximada.
   ============================================================ */
const FACE_DESCRIPTOR_LENGTH = 128;
/* face-api.js envuelve el modelo de reconocimiento de dlib, cuyo propio
   benchmark (LFW) recomienda ~0.6 de distancia euclidiana como "misma
   persona". 0.5 era más estricto que eso — de sobra para bloquear a un
   impostor, pero también rechazaba de más a la persona correcta (poca
   luz, ángulo, o simplemente el ruido normal entre capturas). 0.55 sigue
   siendo más conservador que el valor recomendado, solo se relaja lo
   justo para bajar los falsos rechazos. */
const FACE_MATCH_THRESHOLD = parseFloat(process.env.FACE_MATCH_THRESHOLD) || 0.55;

function isValidFaceDescriptor(d) {
  return Array.isArray(d) && d.length === FACE_DESCRIPTOR_LENGTH && d.every(n => typeof n === 'number' && Number.isFinite(n));
}

function euclideanDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) { const diff = a[i] - b[i]; sum += diff * diff; }
  return Math.sqrt(sum);
}

/* Reemplaza TODAS las capturas de un usuario de una sola vez — cada
   (re)registro de rostro empieza de cero, no se van acumulando
   capturas viejas de sesiones de enrolamiento anteriores. */
async function saveFaceDescriptors(usuarioId, descriptors) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM security.face_descriptors WHERE usuario_id = $1', [usuarioId]);
    for (const d of descriptors) {
      await client.query(
        'INSERT INTO security.face_descriptors (usuario_id, descriptor) VALUES ($1, $2)',
        [usuarioId, encryptField(JSON.stringify(d))]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function deleteFaceDescriptors(usuarioId) {
  const { rowCount } = await pool.query('DELETE FROM security.face_descriptors WHERE usuario_id = $1', [usuarioId]);
  return rowCount;
}

async function getFaceEnrollmentCount(usuarioId) {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM security.face_descriptors WHERE usuario_id = $1', [usuarioId]);
  return rows[0].n;
}

/* Recorre TODOS los descriptores guardados y devuelve el más cercano al
   que llega en vivo, sin aplicar el umbral todavía — separado de
   findFaceMatch para poder registrar la distancia real en un intento
   fallido (diagnóstico) sin duplicar esta búsqueda. */
async function closestFaceCandidate(probeDescriptor) {
  const { rows } = await pool.query('SELECT usuario_id, descriptor FROM security.face_descriptors');
  let best = null;
  for (const row of rows) {
    const decrypted = decryptField(row.descriptor);
    if (!decrypted) continue; // fila corrupta o cifrada con otra llave — se ignora, no revienta el login
    let storedDescriptor;
    try { storedDescriptor = JSON.parse(decrypted); } catch { continue; }
    const distance = euclideanDistance(probeDescriptor, storedDescriptor);
    if (!best || distance < best.distance) best = { usuario_id: row.usuario_id, distance };
  }
  return best;
}

/* Busca a qué usuario_id pertenece un rostro capturado en vivo.
   Devuelve { usuario_id, distance } del mejor match si está por
   debajo del umbral, o null si nadie calza (rostro desconocido). */
async function findFaceMatch(probeDescriptor) {
  const best = await closestFaceCandidate(probeDescriptor);
  if (best && best.distance <= FACE_MATCH_THRESHOLD) return best;
  return null;
}

/* Guarda la distancia mínima de un intento de login facial fallido —
   ver comentario de la tabla en ensureSecuritySchema(). Nunca debe
   tumbar el login si falla (es solo diagnóstico), por eso traga
   cualquier error. */
async function logFaceDebug(closest, ip) {
  try {
    await pool.query(
      'INSERT INTO security.face_debug_log (closest_usuario_id, distance, ip) VALUES ($1, $2, $3)',
      [closest ? closest.usuario_id : null, closest ? closest.distance : -1, ip || null]
    );
  } catch (_) { /* diagnóstico best-effort */ }
}

/* Verificación 1:1 (no 1:N como findFaceMatch): confirma que un rostro
   capturado en vivo es el de ESA cuenta puntual — se usa cuando ya se
   sabe de quién dice ser (ej. "bloquear el IP que reemplazó mi sesión"),
   no para adivinar quién es a partir de la nada. */
async function verifyOwnFace(usuarioId, probeDescriptor) {
  const { rows } = await pool.query('SELECT descriptor FROM security.face_descriptors WHERE usuario_id = $1', [usuarioId]);
  if (!rows.length) return false;
  let best = Infinity;
  for (const row of rows) {
    const decrypted = decryptField(row.descriptor);
    if (!decrypted) continue;
    let stored;
    try { stored = JSON.parse(decrypted); } catch { continue; }
    const distance = euclideanDistance(probeDescriptor, stored);
    if (distance < best) best = distance;
  }
  return best <= FACE_MATCH_THRESHOLD;
}

/* Confirma que ese IP realmente reemplazó una sesión de ESTA cuenta
   hace poco — sin esto, cualquiera que pase la verificación facial
   podría mandar a bloquear un IP cualquiera con solo cambiarlo en la
   URL, no necesariamente el que de verdad le quitó la sesión. */
async function wasSessionReplacedByIp(usuarioId, ip) {
  const { rows } = await pool.query(
    `SELECT 1 FROM sesiones
     WHERE usuario_id = $1 AND revoked_reason = 'replaced' AND revoked_by_ip = $2
       AND expires_at >= NOW() - INTERVAL '15 minutes'
     LIMIT 1`,
    [usuarioId, ip]
  );
  return rows.length > 0;
}

module.exports = {
  ensureSecuritySchema, clientIp,
  getIpStatus, isIpBlocked, isIpBlockedRow, upsertIpStatus, touchIpObservation,
  recordLoginAttempt, countRecentFailures, distinctFailureIps,
  FACE_DESCRIPTOR_LENGTH, FACE_MATCH_THRESHOLD, isValidFaceDescriptor,
  saveFaceDescriptors, deleteFaceDescriptors, getFaceEnrollmentCount, findFaceMatch, verifyOwnFace,
  closestFaceCandidate, logFaceDebug,
  wasSessionReplacedByIp,
  lockAccount, bumpFailedAttempts, resetFailedAttempts, verifyAccountTotp,
  createHandoffCode, consumeHandoffCode,
  getGrantedModules, setGrantedModules, suspendUser, unsuspendUser,
  getDbHealth, getLoginSeries, getAccessDeniedSeries, getSessionsByArea,
  getThreatSignals, getLoginHistory, getLoginsToday,
  MAX_LOGIN_ATTEMPTS, LOCKOUT_MINUTES, IP_EVASION_DISTINCT_IPS,
  TOTP_MAX_ATTEMPTS, TOTP_LOCKOUT_MINUTES, TOTP_MAX_LOCKOUTS_BEFORE_SUSPEND,
  BRUTE_FORCE_THRESHOLD, BRUTE_FORCE_WINDOW_MINUTES,
};
