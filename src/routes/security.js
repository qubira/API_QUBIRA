'use strict';

/* ============================================================
   Administración de IP — observación / bloqueadas / autorizadas /
   sospechosas, todas como categorías de una sola tabla
   (security.ip_status). Mismo público que la Auditoría: cargo
   Supervisor/Coordinador/Gerente o nivel_acceso>=100.
   ============================================================ */

const express = require('express');
const { canonArea, sqlCanonArea } = require('../lib/employeeArea');
const { pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { canViewAudit, logSecurityEvent } = require('../lib/audit');
const { getAuthorizedModules } = require('../lib/moduleAccess');
const sec = require('../lib/security');

const router = express.Router();
router.use(requireAuth);
router.use((req, res, next) => { sec.ensureSecuritySchema().then(() => next()).catch(next); });

const VALID_CATEGORIES = ['observacion', 'bloqueada', 'autorizada', 'sospechosa'];

/* Las rutas de IP quedan abiertas a cualquier cargo calificado (ya las
   usa la pestaña IP de Soporte, mismo criterio que la Auditoría) — y
   también a quien tenga el módulo DST otorgado, porque la pestaña IP
   del propio panel QUBIRA_DST llama a esta misma ruta. */
async function requireIpAccess(req, res, next) {
  if (await canViewAudit(req)) return next();
  try {
    const authorized = await getAuthorizedModules(req.user.username, req.user.nivel_acceso, req.user.id);
    if (authorized.includes('DST')) return next();
  } catch (e) { return next(e); }
  return res.status(403).json({ error: 'No tienes permiso para administrar seguridad' });
}

/* Todo lo demás en este archivo — usuarios, permisos, sesiones,
   suspensión — es más sensible: exige nivel_acceso>=100 O que le
   hayan otorgado el módulo DST (el mismo otorgamiento que controla la
   entrada al panel QUBIRA_DST — una vez dentro, el permiso debe valer
   para operarlo, no solo para verlo). Deliberadamente NO reutiliza
   requireIpAccess/canViewAudit: un cargo calificado sin DST otorgado
   no debe poder administrar usuarios/permisos/sesiones. */
async function requirePrivileged(req, res, next) {
  if (req.user.nivel_acceso >= 100) return next();
  try {
    const authorized = await getAuthorizedModules(req.user.username, req.user.nivel_acceso, req.user.id);
    if (authorized.includes('DST')) return next();
  } catch (e) { return next(e); }
  return res.status(403).json({ error: 'Esta acción requiere privilegios de administrador' });
}

router.get('/ips', requireIpAccess, async (req, res) => {
  try {
    const { category, q } = req.query;
    const params = []; let where = 'WHERE 1=1';
    if (category) {
      if (!VALID_CATEGORIES.includes(category)) return res.status(400).json({ error: 'Categoría inválida' });
      params.push(category); where += ` AND s.category = $${params.length}`;
    }
    if (q) { params.push(`%${q}%`); where += ` AND s.ip ILIKE $${params.length}`; }

    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    params.push(limit); params.push(offset);

    const { rows } = await pool.query(`
      SELECT s.ip, s.category, s.reason, s.blocked_until, s.is_permanent, s.notes, s.locked_to_dst,
             s.created_at, s.updated_at,
             cu.username AS created_by_username, uu.username AS updated_by_username,
             (SELECT count(*)::int FROM security.login_attempts la WHERE la.ip = s.ip) AS attempt_count,
             (SELECT count(*)::int FROM security.login_attempts la WHERE la.ip = s.ip AND la.success = false) AS failed_count,
             (SELECT max(la.created_at) FROM security.login_attempts la WHERE la.ip = s.ip) AS last_seen
      FROM security.ip_status s
      LEFT JOIN usuarios cu ON cu.id = s.created_by
      LEFT JOIN usuarios uu ON uu.id = s.updated_by
      ${where}
      ORDER BY s.updated_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`, params);

    res.json({ rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/ips/:ip', requireIpAccess, async (req, res) => {
  try {
    const { category, reason, blocked_until, is_permanent, notes } = req.body;
    if (!VALID_CATEGORIES.includes(category)) return res.status(400).json({ error: 'Categoría inválida' });

    /* Un IP que el propio dueño de una cuenta bloqueó vía verificación
       facial (locked_to_dst) solo lo puede tocar DST — Soporte puede
       seguir viéndolo, pero no levantarlo ni recategorizarlo. */
    const current = await sec.getIpStatus(req.params.ip);
    if (current?.locked_to_dst) {
      const authorized = await getAuthorizedModules(req.user.username, req.user.nivel_acceso, req.user.id);
      const isDstOrPrivileged = req.user.nivel_acceso >= 100 || authorized.includes('DST');
      if (!isDstOrPrivileged) {
        return res.status(403).json({ error: 'Este IP fue bloqueado por verificación facial del titular de la cuenta — solo DST puede modificarlo' });
      }
    }

    await sec.upsertIpStatus(req.params.ip, {
      category, reason, blockedUntil: blocked_until || null, isPermanent: !!is_permanent,
      adminId: req.user.id, notes,
    });
    await logSecurityEvent({
      userId: req.user.id, path: `/api/security/ips/${req.params.ip}`,
      actionType: category === 'bloqueada' ? 'ip_blocked' : 'ip_status_changed',
      ip: sec.clientIp(req), statusCode: 200,
    });
    res.json({ message: 'Actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Usuarios — vista de administración (QUBIRA_DST)
   ============================================================ */
router.get('/users', requirePrivileged, async (req, res) => {
  try {
    const { q } = req.query;
    const params = []; let where = 'WHERE 1=1';
    if (q) {
      params.push(`%${q}%`);
      where += ` AND (u.nombre ILIKE $${params.length} OR u.apellidos ILIKE $${params.length} OR u.username ILIKE $${params.length} OR u.correo ILIKE $${params.length})`;
    }
    const { rows } = await pool.query(`
      SELECT u.id, u.nombre, u.apellidos, u.username, u.correo, u.estado,
             u.totp_enabled, u.totp_enabled_at,
             u.intentos_fallidos, u.bloqueada_hasta, u.suspendida_motivo, u.suspendida_en, u.suspendida_por,
             r.nombre AS rol, r.nivel_acceso,
             c.nombre AS area,
             (SELECT array_agg(modulo) FROM security.usuario_modulos m WHERE m.usuario_id = u.id) AS granted_modules,
             (SELECT max(l.created_at) FROM audit.logs l WHERE l.user_id = u.id AND l.action_type='login') AS ultimo_login,
             (SELECT max(l.created_at) FROM audit.logs l WHERE l.user_id = u.id AND l.action_type='logout') AS ultimo_logout,
             (SELECT la.ip FROM security.login_attempts la WHERE la.username = u.username AND la.success = true
                ORDER BY la.created_at DESC LIMIT 1) AS ultima_ip
      FROM usuarios u
      JOIN roles r ON r.id = u.rol_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      ${where}
      ORDER BY u.nombre ASC LIMIT 100`, params);
    res.json({ rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Bloqueos de 2FA — pestaña propia de DST para ver qué cuentas
   tienen (o tuvieron) bloqueos/suspensiones por códigos de
   verificación en dos pasos incorrectos, y detectar si es reiterado.
   Solo entran cuentas con alguna señal: bloqueo activo, suspensión
   activa, o historial de vida (totp_lockout_total/
   totp_auto_suspended_total) aunque la racha actual ya esté limpia.
   ============================================================ */
router.get('/totp-lockouts', requirePrivileged, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT u.id, u.nombre, u.apellidos, u.username, u.correo, u.estado,
             r.nombre AS rol,
             u.totp_enabled, u.totp_failed_attempts, u.totp_lockout_count,
             u.totp_lockout_total, u.totp_auto_suspended_total, u.totp_last_lockout_at,
             u.bloqueada_hasta, u.suspendida_en, u.suspendida_motivo, u.suspendida_por,
             sp.nombre AS suspendida_por_nombre
      FROM usuarios u
      JOIN roles r ON r.id = u.rol_id
      LEFT JOIN usuarios sp ON sp.id = u.suspendida_por
      WHERE u.totp_lockout_total > 0 OR u.totp_auto_suspended_total > 0
         OR u.suspendida_en IS NOT NULL
         OR (u.bloqueada_hasta IS NOT NULL AND u.bloqueada_hasta > NOW())
      ORDER BY u.totp_last_lockout_at DESC NULLS LAST, u.totp_lockout_total DESC
      LIMIT 200
    `);
    res.json({
      rows,
      thresholds: { maxAttempts: sec.TOTP_MAX_ATTEMPTS, lockoutMinutes: sec.TOTP_LOCKOUT_MINUTES, lockoutsBeforeSuspend: sec.TOTP_MAX_LOCKOUTS_BEFORE_SUSPEND },
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Historial puntual de una cuenta: intentos de 2FA (vía
   security.login_attempts, mismo registro que ya usa el bloqueo por
   contraseña) + los eventos de seguridad relacionados en audit.logs
   (bloqueos, suspensión, reactivación, activar/desactivar 2FA) —
   junto arman la "auditoría completa" que pidió DST para esa cuenta. */
router.get('/totp-lockouts/:userId/history', requirePrivileged, async (req, res) => {
  try {
    const { rows: userRows } = await pool.query('SELECT username FROM usuarios WHERE id=$1', [req.params.userId]);
    if (!userRows.length) return res.status(404).json({ error: 'Usuario no encontrado' });
    const { username } = userRows[0];

    const [attempts, events] = await Promise.all([
      pool.query(
        `SELECT ip, success, user_agent, created_at FROM security.login_attempts
         WHERE username = $1 ORDER BY created_at DESC LIMIT 50`,
        [username]
      ),
      pool.query(
        `SELECT action_type, ip, status_code, created_at FROM audit.logs
         WHERE user_id = $1 AND action_type IN
           ('account_locked','account_suspended','account_unsuspended','totp_enabled','totp_disabled','login')
         ORDER BY created_at DESC LIMIT 50`,
        [req.params.userId]
      ),
    ]);
    res.json({ attempts: attempts.rows, events: events.rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Reporte de Cuentas sin 2FA (Control y Auditoría de Seguridad)
   Lista el estado de 2FA de las cuentas corporativas, métricas de
   adopción/cumplimiento y resalta cuentas en riesgo sin 2FA.
   ============================================================ */
router.get('/totp-compliance', requirePrivileged, async (req, res) => {
  try {
    const { q, area, rol, status, only_inactive } = req.query;
    const params = [];
    let where = 'WHERE 1=1';

    if (q) {
      params.push(`%${q}%`);
      where += ` AND (u.nombre ILIKE $${params.length} OR u.apellidos ILIKE $${params.length} OR u.username ILIKE $${params.length} OR u.correo ILIKE $${params.length})`;
    }
    if (area) {
      params.push(canonArea(area));
      where += ` AND ${sqlCanonArea('c.nombre')} = $${params.length}`;
    }
    if (status) {
      params.push(status);
      where += ` AND u.estado = $${params.length}`;
    }
    if (only_inactive === 'true' || only_inactive === true) {
      where += ` AND (u.totp_enabled IS FALSE OR u.totp_enabled IS NULL)`;
    }

    const { rows } = await pool.query(`
      SELECT u.id, u.nombre, u.apellidos, u.username, u.correo, u.telefono, u.estado,
             u.totp_enabled, u.totp_enabled_at,
             u.intentos_fallidos, u.bloqueada_hasta, u.suspendida_motivo, u.suspendida_en, u.suspendida_por,
             r.nombre AS rol, r.nivel_acceso,
             c.nombre AS area,
             (SELECT array_agg(modulo) FROM security.usuario_modulos m WHERE m.usuario_id = u.id) AS granted_modules,
             (SELECT max(l.created_at) FROM audit.logs l WHERE l.user_id = u.id AND l.action_type='login') AS ultimo_login,
             (SELECT la.ip FROM security.login_attempts la WHERE la.username = u.username AND la.success = true
                ORDER BY la.created_at DESC LIMIT 1) AS ultima_ip
      FROM usuarios u
      JOIN roles r ON r.id = u.rol_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      ${where}
      ORDER BY 
        CASE WHEN u.totp_enabled IS TRUE THEN 1 ELSE 0 END ASC,
        r.nivel_acceso DESC,
        u.nombre ASC`, params);

    // Métricas globales del sistema
    const { rows: statsRows } = await pool.query(`
      SELECT 
        COUNT(*)::int AS total,
        COUNT(CASE WHEN u.totp_enabled IS TRUE THEN 1 END)::int AS active_count,
        COUNT(CASE WHEN u.totp_enabled IS NOT TRUE THEN 1 END)::int AS inactive_count,
        COUNT(CASE WHEN u.totp_enabled IS NOT TRUE AND (r.nivel_acceso >= 50 OR r.nombre ILIKE '%admin%' OR r.nombre ILIKE '%dst%' OR r.nombre ILIKE '%ti%') THEN 1 END)::int AS critical_inactive_count,
        COUNT(CASE WHEN u.estado = 'activo' THEN 1 END)::int AS total_active_users,
        COUNT(CASE WHEN u.estado = 'activo' AND u.totp_enabled IS TRUE THEN 1 END)::int AS active_users_with_2fa
      FROM usuarios u
      JOIN roles r ON r.id = u.rol_id
    `);

    const stats = statsRows[0] || { total: 0, active_count: 0, inactive_count: 0, critical_inactive_count: 0, total_active_users: 0, active_users_with_2fa: 0 };
    const compliance_pct = stats.total > 0 ? Math.round((stats.active_count / stats.total) * 100) : 0;
    const active_users_compliance_pct = stats.total_active_users > 0 ? Math.round((stats.active_users_with_2fa / stats.total_active_users) * 100) : 0;

    res.json({
      rows,
      stats: {
        ...stats,
        compliance_pct,
        active_users_compliance_pct,
      }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* ============================================================
   Permisos — módulos otorgados explícitamente, además del área.
   ============================================================ */
router.get('/permissions/:userId', requirePrivileged, async (req, res) => {
  try {
    const granted = await sec.getGrantedModules(req.params.userId);
    res.json({ granted });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/permissions/:userId', requirePrivileged, async (req, res) => {
  try {
    const modules = Array.isArray(req.body?.modules) ? req.body.modules : [];
    const before = await sec.getGrantedModules(req.params.userId);
    await sec.setGrantedModules(req.params.userId, modules, req.user.id);
    // Inserto directo (no logSecurityEvent) para poder guardar el
    // antes/después en la misma fila, sin una segunda escritura frágil.
    await sec.ensureSecuritySchema();
    const bodyJson = JSON.stringify({ target_user_id: Number(req.params.userId), before, after: modules });
    await pool.query(
      `INSERT INTO audit.logs (user_id, method, path, action_type, body, ip, status_code)
       VALUES ($1,'POST',$2,'permission_change',$3,$4,200)`,
      [req.user.id, `/api/security/permissions/${req.params.userId}`, bodyJson, sec.clientIp(req)]
    );
    res.json({ message: 'Actualizado', before, after: modules });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/permissions/:userId/history', requirePrivileged, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT l.id, l.created_at, l.user_id AS admin_id, u.nombre AS admin_name, l.body
      FROM audit.logs l
      LEFT JOIN usuarios u ON u.id = l.user_id
      WHERE l.action_type = 'permission_change'
        AND (l.body::json->>'target_user_id')::int = $1
      ORDER BY l.created_at DESC LIMIT 50`, [req.params.userId]);
    res.json({ rows: rows.map(r => {
      let parsed = null;
      try { parsed = JSON.parse(r.body); } catch { /* ignora filas corruptas */ }
      return { id: r.id, created_at: r.created_at, admin_id: r.admin_id, admin_name: r.admin_name,
        before: parsed?.before || [], after: parsed?.after || [] };
    }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Suspensión manual — distinta del bloqueo automático temporal.
   ============================================================ */
router.post('/users/:id/suspend', requirePrivileged, async (req, res) => {
  const id = Number(req.params.id);
  const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim() : '';
  if (!/^[1-9]\d*$/.test(req.params.id) || id > 2147483647) return res.status(400).json({ error: 'Cuenta inválida' });
  if (id === Number(req.user.id)) return res.status(409).json({ error: 'No puedes suspender tu propia cuenta' });
  if (!motivo || motivo.length > 500) return res.status(400).json({ error: 'Indica un motivo de hasta 500 caracteres' });
  try {
    const resultado = await sec.suspendUser(id, motivo, req.user.id);
    if (!resultado.suspendida) return res.status(409).json({ error: 'La cuenta ya está suspendida o no está disponible' });
    await logSecurityEvent({
      userId: req.user.id, path: `/api/security/users/${req.params.id}/suspend`,
      actionType: 'account_suspended', ip: sec.clientIp(req), statusCode: 200,
    });
    res.json({ message: 'Cuenta suspendida', cerradas: resultado.cerradas });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/users/:id/unsuspend', requirePrivileged, async (req, res) => {
  try {
    await sec.unsuspendUser(req.params.id);
    await logSecurityEvent({
      userId: req.user.id, path: `/api/security/users/${req.params.id}/unsuspend`,
      actionType: 'account_unsuspended', ip: sec.clientIp(req), statusCode: 200,
    });
    res.json({ message: 'Cuenta reactivada' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Desbloqueo manual del bloqueo automático por intentos fallidos
   (bloqueada_hasta) — distinto de unsuspend, que es para la
   suspensión manual. Sin esto, la única forma de "desbloquear" era
   esperar a que venza bloqueada_hasta solo. */
router.post('/users/:id/unlock', requirePrivileged, async (req, res) => {
  try {
    await sec.resetFailedAttempts(req.params.id);
    await logSecurityEvent({
      userId: req.user.id, path: `/api/security/users/${req.params.id}/unlock`,
      actionType: 'account_unlocked', ip: sec.clientIp(req), statusCode: 200,
    });
    res.json({ message: 'Cuenta desbloqueada' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Sesiones activas — "última actividad" se aproxima con la última
   fila de audit.logs de ese usuario, sin agregar una columna que
   habría que escribir en cada petición.
   ============================================================ */
router.get('/sessions', requirePrivileged, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT s.id, s.usuario_id, u.nombre, u.apellidos, u.username, c.nombre AS area,
             s.ip_address, s.user_agent, s.created_at, s.expires_at,
             s.latitude, s.longitude, s.accuracy, s.location_address, s.created_at AS location_registered_at,
             (SELECT max(l.created_at) FROM audit.logs l WHERE l.user_id = s.usuario_id) AS ultima_actividad,
             (SELECT l.path FROM audit.logs l WHERE l.user_id = s.usuario_id ORDER BY l.created_at DESC LIMIT 1) AS ultima_pagina
      FROM sesiones s
      JOIN usuarios u ON u.id = s.usuario_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      WHERE s.expires_at > NOW()
      ORDER BY s.created_at DESC LIMIT 200`);
    res.json({ rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/mapa-conexiones', requirePrivileged, async (req, res) => {
  const periodo = req.query.dias;
  const dias = periodo === '30' ? 30 : periodo === '7' ? 7 : 1;
  const cursor = req.query.antes;
  const paginado = cursor != null;
  if (paginado && cursor !== 'inicio'
    && (typeof cursor !== 'string' || !/^[1-9]\d{0,18}$/.test(cursor) || BigInt(cursor) > 9223372036854775807n)) {
    return res.status(400).json({ error: 'Cursor de historial inválido' });
  }
  try {
    await redEmpresa.ensureRedSchema();
    const [{ rows }, perimetro, redes] = await Promise.all([
      pool.query(`
        SELECT s.id, s.usuario_id, u.username, u.nombre, u.apellidos, u.suspendida_en, s.ip_address, s.user_agent,
               s.red_id, s.modulo, s.created_at, s.ultima_actividad,
               CASE WHEN u.suspendida_en < s.expires_at THEN 'account_suspended' ELSE s.revoked_reason END AS revoked_reason,
               s.latitude, s.longitude, s.accuracy, s.location_address,
               (s.expires_at > NOW() AND u.suspendida_en IS NULL) AS activa,
               CASE WHEN u.suspendida_en < s.expires_at THEN u.suspendida_en
                    WHEN s.expires_at <= NOW() THEN s.expires_at END AS fin
        FROM sesiones s
        JOIN usuarios u ON u.id = s.usuario_id
        WHERE ($3::boolean OR s.expires_at > NOW() OR s.expires_at >= CASE WHEN $2::boolean
            THEN date_trunc('day', NOW() AT TIME ZONE 'America/Lima') AT TIME ZONE 'America/Lima'
            ELSE NOW() - make_interval(days => $1::int) END)
          AND s.user_agent ~* '(Windows NT|Macintosh|X11|CrOS)'
          AND s.user_agent !~* '(Android|Mobile|iPhone|iPad|Tablet|Windows Phone)'
          AND ($4::bigint IS NULL OR s.id < $4::bigint)
        ORDER BY CASE WHEN NOT $5::boolean THEN (s.expires_at > NOW() AND u.suspendida_en IS NULL) END DESC,
                 CASE WHEN NOT $5::boolean THEN s.created_at END DESC, s.id DESC
        LIMIT 1001`, [dias, periodo === 'hoy', periodo === 'todo', cursor === 'inicio' ? null : cursor ?? null, paginado]),
      perimetroVigente(),
      redEmpresa.redes(),
    ]);
    const sesiones = rows.slice(0, 1000).map(s => {
      const { user_agent, red_id, latitude, longitude, location_address, accuracy, ip_address, ...sesion } = s;
      const ip = redEmpresa.normalizarIp(ip_address);
      const red = redes.find(r => Number(r.id) === Number(red_id))
        || (ip && redes.find(r => r.activa && redEmpresa.ipCoincide(ip, r.ips)));
      const lat = Number(latitude), lng = Number(longitude);
      const tieneGPS = latitude != null && longitude != null && Number.isFinite(lat) && Number.isFinite(lng)
        && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      return {
        ...sesion,
        sesion_actual: String(s.id) === String(req.user.sessionId),
        cuenta_propia: String(s.usuario_id) === String(req.user.id),
        ip,
        red: red?.nombre || null,
        plataforma: /Windows NT/i.test(user_agent) ? 'Windows' : /Macintosh/i.test(user_agent) ? 'macOS' : /CrOS/i.test(user_agent) ? 'ChromeOS' : 'Linux / Unix',
        perimetro: !tieneGPS ? 'sin_ubicacion' : !perimetro.puntos || perimetro.puntos.length < 3 ? 'sin_perimetro' : perimetro.dentro(lat, lng) ? 'dentro' : 'fuera',
        ubicacion: tieneGPS ? { lat, lng, direccion: location_address, precision: accuracy } : null,
      };
    });
    res.set('Cache-Control', 'private, no-store');
    const redes_registradas = redes.map(({ nombre, ips }) => ({ nombre, ips: (ips || []).map(redEmpresa.normalizarIp).filter(Boolean) }));
    const limitado = rows.length > 1000;
    const siguiente = paginado && limitado ? String(sesiones.at(-1).id) : null;
    res.json({ sesiones, redes_registradas, perimetro: perimetro.geo?.name || null, limitado, siguiente, actualizado: new Date().toISOString() });
  } catch (e) {
    console.warn('[Mapa de conexiones]', e.message);
    res.status(500).json({ error: 'No se pudo cargar el mapa de conexiones.' });
  }
});

router.delete('/sessions/:id', requirePrivileged, async (req, res) => {
  if (req.params.id === String(req.user.sessionId)) return res.status(409).json({ error: 'La sesión actual está protegida' });
  try {
    const { rows } = await pool.query(`UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'admin_closed'
      WHERE id::text=$1 AND id <> $2 AND expires_at > NOW() RETURNING usuario_id`, [req.params.id, req.user.sessionId]);
    if (!rows.length) return res.status(404).json({ error: 'No encontrada' });
    await logSecurityEvent({
      userId: req.user.id, path: `/api/security/sessions/${req.params.id}`,
      actionType: 'session_revoked', ip: sec.clientIp(req), statusCode: 200,
    });
    res.json({ message: 'Sesión cerrada' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Cierra TODAS las sesiones activas de un usuario de una sola vez */
router.delete('/sessions/by-user/:userId', requirePrivileged, async (req, res) => {
  try {
    const { rows } = await pool.query(`UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'admin_closed'
      WHERE usuario_id=$1 AND id <> $2 AND expires_at > NOW() RETURNING id`, [req.params.userId, req.user.sessionId]);
    await logSecurityEvent({
      userId: req.user.id, path: `/api/security/sessions/by-user/${req.params.userId}`,
      actionType: 'session_revoked', ip: sec.clientIp(req), statusCode: 200,
    });
    res.json({ message: 'Sesiones cerradas', count: rows.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Geolocalización — Inicios de sesión con GPS en el mapa de Perú
   ============================================================ */
router.get('/locations', requirePrivileged, async (req, res) => {
  try {
    await asegurarReconocidas();
    // 1. Historial de ubicaciones registradas
    const { rows: history } = await pool.query(`
      SELECT l.id, l.usuario_id, l.token, l.latitude, l.longitude, l.accuracy,
             l.ip_address, l.user_agent, l.address, l.created_at,
             u.nombre, u.apellidos, u.username, u.estado AS usuario_estado, u.avatar_color,
             r.nombre AS rol, c.nombre AS area,
             CASE WHEN ar.location_id IS NOT NULL THEN json_build_object('clasificacion', ar.clasificacion, 'motivo', ar.motivo,
               'reconocido_en', ar.reconocido_en, 'reconocido_por', trim(coalesce(ur.nombre,'') || ' ' || coalesce(ur.apellidos,''))) END AS reconocida
      FROM security.login_locations l
      JOIN usuarios u ON u.id = l.usuario_id
      LEFT JOIN security.alertas_reconocidas ar ON ar.location_id = l.id
      LEFT JOIN usuarios ur ON ur.id = ar.reconocido_por
      LEFT JOIN roles r ON r.id = u.rol_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      WHERE l.latitude IS NOT NULL AND l.longitude IS NOT NULL
      ORDER BY l.created_at DESC
      LIMIT 500
    `);

    // 2. Sesiones activas con ubicación
    const { rows: activeSessions } = await pool.query(`
      SELECT s.id, s.usuario_id, s.latitude, s.longitude, s.accuracy,
             s.location_address, s.created_at AS location_registered_at, s.ip_address, s.user_agent,
             s.created_at, s.expires_at,
             u.nombre, u.apellidos, u.username, u.estado AS usuario_estado, u.avatar_color,
             r.nombre AS rol, c.nombre AS area
      FROM sesiones s
      JOIN usuarios u ON u.id = s.usuario_id
      LEFT JOIN roles r ON r.id = u.rol_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      WHERE s.expires_at > NOW() AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
      ORDER BY s.created_at DESC
    `);

    res.json({
      ok: true,
      locations: history,
      active: activeSessions,
      stats: {
        total_registered: history.length,
        active_with_gps: activeSessions.length,
        unique_users: new Set(history.map(h => h.usuario_id)).size,
      }
    });
  } catch (e) {
    console.error('[SECURITY] Error en /locations:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* Historial de ubicaciones de un usuario puntual para trazado de ruta */
router.get('/locations/history/:userId', requirePrivileged, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT l.id, l.latitude, l.longitude, l.accuracy, l.ip_address, l.address, l.created_at
      FROM security.login_locations l
      WHERE l.usuario_id = $1 AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL
      ORDER BY l.created_at ASC
      LIMIT 100
    `, [req.params.userId]);
    res.json({ ok: true, rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   Geocercas y Perímetro de Seguridad Corporativo
   ============================================================ */
router.get('/geofence', requirePrivileged, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT id, name, points, active, updated_at
      FROM security.geofence_perimeter
      ORDER BY id DESC
      LIMIT 1
    `);
    res.json({ ok: true, geofence: rows[0] || null });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/geofence', requirePrivileged, async (req, res) => {
  try {
    const { name, points, active = true } = req.body;
    if (!points || !Array.isArray(points) || points.length < 3) {
      return res.status(400).json({ ok: false, error: 'Se requieren al menos 3 vértices para el perímetro' });
    }

    await pool.query('DELETE FROM security.geofence_perimeter');
    const { rows } = await pool.query(`
      INSERT INTO security.geofence_perimeter (name, points, active, updated_at)
      VALUES ($1, $2, $3, NOW())
      RETURNING *
    `, [name || 'Perímetro Corporativo Autorizado', JSON.stringify(points), active]);

    res.json({ ok: true, geofence: rows[0] });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/geofence', requirePrivileged, async (req, res) => {
  try {
    await pool.query('DELETE FROM security.geofence_perimeter');
    res.json({ ok: true, message: 'Perímetro eliminado' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   Red de empresa — redes corporativas (IP fija de la VPN + clave)
   y equipos registrados. Ver lib/redEmpresa.js y POST /api/auth/red/login.
   La clave nunca se devuelve: solo se guarda su hash (bcrypt).
   ============================================================ */
const bcrypt = require('bcryptjs');
const redEmpresa = require('../lib/redEmpresa');

function leerRed(body, { exigirClave }) {
  const nombre = String(body?.nombre || '').trim();
  if (!nombre) return { error: 'Escribe un nombre para la red' };
  const ips = [...new Set((Array.isArray(body?.ips) ? body.ips : String(body?.ips || '').split(/[\s,;]+/))
    .map(s => String(s).trim()).filter(Boolean))];
  const malas = ips.filter(e => !redEmpresa.entradaValida(e));
  if (malas.length) return { error: `IP no válida: ${malas.join(', ')} (usa una IP como 190.12.34.56 o un rango como 190.12.34.0/24)` };
  const clave = body?.clave ? String(body.clave) : '';
  if (exigirClave && !clave) return { error: 'Escribe la clave corporativa' };
  if (clave && (clave.length < 10 || !/[A-Za-z]/.test(clave) || !/\d/.test(clave))) {
    return { error: 'La clave corporativa debe tener al menos 10 caracteres, con letras y números' };
  }
  let inactividad = Number(body?.inactividad_min ?? redEmpresa.INACTIVIDAD_DEFECTO_MIN);
  if (!Number.isInteger(inactividad) || inactividad < 5 || inactividad > 720) return { error: 'La inactividad máxima debe estar entre 5 y 720 minutos' };
  return { nombre, ips, clave, inactividad, activa: body?.activa !== false, notas: body?.notas ? String(body.notas).slice(0, 500) : null };
}

router.get('/redes', requirePrivileged, async (req, res) => {
  try {
    await redEmpresa.ensureRedSchema();
    const { rows } = await pool.query(`
      SELECT r.id, r.nombre, r.ips, r.activa, r.inactividad_min, r.notas, r.created_at, r.updated_at,
             u.username AS actualizado_por_username,
             (SELECT COUNT(*)::int FROM security.red_equipos e WHERE e.red_id = r.id AND e.revocado_en IS NULL) AS equipos_activos,
             (SELECT COUNT(*)::int FROM sesiones s WHERE s.red_id = r.id AND s.expires_at > NOW()) AS sesiones_activas
      FROM security.redes_empresa r LEFT JOIN usuarios u ON u.id = r.actualizado_por
      ORDER BY r.id`);
    const tuIp = redEmpresa.normalizarIp(sec.clientIp(req));
    res.json({ ok: true, rows: rows.map(r => ({ ...r, contiene_tu_ip: redEmpresa.ipCoincide(tuIp, r.ips) })), tu_ip: tuIp });
  } catch (e) {
    console.error('[SECURITY] redes list:', e.message);
    res.status(500).json({ ok: false, error: 'No se pudieron cargar las redes' });
  }
});

router.post('/redes', requirePrivileged, async (req, res) => {
  try {
    await redEmpresa.ensureRedSchema();
    const d = leerRed(req.body, { exigirClave: true });
    if (d.error) return res.status(400).json({ ok: false, error: d.error });
    const { rows } = await pool.query(
      `INSERT INTO security.redes_empresa (nombre, ips, clave_hash, activa, inactividad_min, notas, creado_por, actualizado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
      [d.nombre, d.ips, await bcrypt.hash(d.clave, 12), d.activa, d.inactividad, d.notas, req.user.id]);
    redEmpresa.limpiarCache();
    await logSecurityEvent({ userId: req.user.id, path: '/api/security/redes', actionType: 'red_creada', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true, id: rows[0].id });
  } catch (e) {
    console.error('[SECURITY] redes create:', e.message);
    res.status(500).json({ ok: false, error: 'No se pudo crear la red' });
  }
});

router.put('/redes/:id', requirePrivileged, async (req, res) => {
  try {
    await redEmpresa.ensureRedSchema();
    const d = leerRed(req.body, { exigirClave: false });
    if (d.error) return res.status(400).json({ ok: false, error: d.error });
    const params = [req.params.id, d.nombre, d.ips, d.activa, d.inactividad, d.notas, req.user.id];
    let sqlClave = '';
    if (d.clave) { params.push(await bcrypt.hash(d.clave, 12)); sqlClave = `, clave_hash = $${params.length}`; }
    const { rowCount } = await pool.query(
      `UPDATE security.redes_empresa SET nombre = $2, ips = $3, activa = $4, inactividad_min = $5, notas = $6,
              actualizado_por = $7, updated_at = NOW()${sqlClave}
       WHERE id = $1`, params);
    if (!rowCount) return res.status(404).json({ ok: false, error: 'Red no encontrada' });
    redEmpresa.limpiarCache();
    await logSecurityEvent({ userId: req.user.id, path: '/api/security/redes', actionType: d.clave ? 'red_editada_clave' : 'red_editada', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (e) {
    console.error('[SECURITY] redes update:', e.message);
    res.status(500).json({ ok: false, error: 'No se pudo guardar la red' });
  }
});

router.delete('/redes/:id', requirePrivileged, async (req, res) => {
  try {
    await redEmpresa.ensureRedSchema();
    // Las sesiones abiertas con esta red se cierran (sin red no hay política que validar)
    await pool.query(`UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'network_disabled' WHERE red_id = $1 AND expires_at > NOW()`, [req.params.id]);
    const { rowCount } = await pool.query('DELETE FROM security.redes_empresa WHERE id = $1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ ok: false, error: 'Red no encontrada' });
    redEmpresa.limpiarCache();
    await logSecurityEvent({ userId: req.user.id, path: '/api/security/redes', actionType: 'red_eliminada', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (e) {
    console.error('[SECURITY] redes delete:', e.message);
    res.status(500).json({ ok: false, error: 'No se pudo eliminar la red' });
  }
});

router.get('/redes/:id/equipos', requirePrivileged, async (req, res) => {
  try {
    await redEmpresa.ensureRedSchema();
    const { rows } = await pool.query(`
      SELECT e.id, e.user_agent, e.ip_registro, e.created_at, e.ultimo_uso, e.ultimo_ip,
             e.revocado_en, e.motivo_revocacion, u.username, u.nombre, u.apellidos, ur.username AS revocado_por_username
      FROM security.red_equipos e
      JOIN usuarios u ON u.id = e.usuario_id
      LEFT JOIN usuarios ur ON ur.id = e.revocado_por
      WHERE e.red_id = $1
      ORDER BY (e.revocado_en IS NULL) DESC, COALESCE(e.ultimo_uso, e.created_at) DESC`, [req.params.id]);
    res.json({ ok: true, rows });
  } catch (e) {
    console.error('[SECURITY] red equipos:', e.message);
    res.status(500).json({ ok: false, error: 'No se pudieron cargar los equipos' });
  }
});

/* Revocar un equipo: la persona vuelve a necesitar la clave corporativa
   en ese navegador, y sus sesiones abiertas por red se cierran. */
router.post('/redes/equipos/:id/revocar', requirePrivileged, async (req, res) => {
  try {
    await redEmpresa.ensureRedSchema();
    const motivo = String(req.body?.motivo || '').trim().slice(0, 300) || null;
    const { rows } = await pool.query(
      `UPDATE security.red_equipos SET revocado_en = NOW(), revocado_por = $2, motivo_revocacion = $3
       WHERE id = $1 AND revocado_en IS NULL RETURNING usuario_id, red_id`, [req.params.id, req.user.id, motivo]);
    if (!rows.length) return res.status(404).json({ ok: false, error: 'Equipo no encontrado o ya revocado' });
    await pool.query(
      `UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'device_revoked'
       WHERE usuario_id = $1 AND red_id = $2 AND expires_at > NOW()`, [rows[0].usuario_id, rows[0].red_id]);
    await logSecurityEvent({ userId: req.user.id, path: '/api/security/redes/equipos', actionType: 'red_equipo_revocado', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (e) {
    console.error('[SECURITY] red equipo revocar:', e.message);
    res.status(500).json({ ok: false, error: 'No se pudo revocar el equipo' });
  }
});

/* ============================================================
   Dashboard — contadores reales, nada hardcodeado. Además de los
   contadores del día, trae series de los últimos 14 días (para los
   gráficos), la distribución de sesiones por área, y la salud del
   pool de conexiones a la base (ver getDbHealth en lib/security.js).
   ============================================================ */
router.get('/dashboard', requirePrivileged, async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const [
      sessions, sessionsDistinctUsers, loginsOk, loginsFail, ipSospechosas, ipBloqueadas, suspendidas, accesosDenegados,
      loginsSeries, accessDeniedSeries, sessionsByArea, dbHealth,
    ] = await Promise.all([
      pool.query('SELECT count(*)::int AS n FROM sesiones WHERE expires_at > NOW()'),
      pool.query('SELECT count(DISTINCT usuario_id)::int AS n FROM sesiones WHERE expires_at > NOW()'),
      pool.query("SELECT count(*)::int AS n FROM security.login_attempts WHERE success=true AND created_at >= $1::date", [today]),
      pool.query("SELECT count(*)::int AS n FROM security.login_attempts WHERE success=false AND created_at >= $1::date", [today]),
      pool.query("SELECT count(*)::int AS n FROM security.ip_status WHERE category='sospechosa'"),
      pool.query("SELECT count(*)::int AS n FROM security.ip_status WHERE category='bloqueada'"),
      pool.query('SELECT count(*)::int AS n FROM usuarios WHERE suspendida_en IS NOT NULL'),
      pool.query("SELECT count(*)::int AS n FROM audit.logs WHERE action_type='access_denied' AND created_at >= $1::date", [today]),
      sec.getLoginSeries(14),
      sec.getAccessDeniedSeries(14),
      sec.getSessionsByArea(),
      sec.getDbHealth(),
    ]);
    res.json({
      sesiones_activas: sessions.rows[0].n,
      sesiones_activas_usuarios: sessionsDistinctUsers.rows[0].n,
      logins_exitosos_hoy: loginsOk.rows[0].n,
      logins_fallidos_hoy: loginsFail.rows[0].n,
      ip_sospechosas: ipSospechosas.rows[0].n,
      ip_bloqueadas: ipBloqueadas.rows[0].n,
      cuentas_suspendidas: suspendidas.rows[0].n,
      accesos_denegados_hoy: accesosDenegados.rows[0].n,
      logins_series: loginsSeries,
      access_denied_series: accessDeniedSeries,
      sessions_by_area: sessionsByArea,
      db_health: dbHealth,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Detalle crudo de los intentos de login de hoy — usado por la
   tarjeta "Logins hoy" del dashboard para desplegar el detalle. */
router.get('/logins-today', requirePrivileged, async (req, res) => {
  try {
    const rows = await sec.getLoginsToday();
    res.json({ rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Amenazas — señales de fuerza bruta / abuso de login, agrupadas
   sobre los mismos datos que ya se registran en cada intento.
   ============================================================ */
router.get('/threats', requirePrivileged, async (req, res) => {
  try {
    const data = await sec.getThreatSignals();
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Historial de login por día de un usuario puntual — para el
   desplegable de la vista Sesiones.
   ============================================================ */
router.get('/login-history/:username', requirePrivileged, async (req, res) => {
  try {
    const days = Math.min(parseInt(req.query.days) || 30, 90);
    const rows = await sec.getLoginHistory(req.params.username, days);
    res.json({ rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   CONTROL DE ALMACENAMIENTO (Neon + Cloudinary) — panel DST
   - Neon: tamaño real de la base, por esquema y por tabla, conexiones
     y caché, consultado en vivo.
   - Cloudinary: consumo del plan (créditos, almacenamiento, ancho de
     banda, transformaciones). Cloudinary actualiza estas cifras una vez
     al día; se cachean 60 s para no gastar su límite de llamadas. El
     detalle por carpeta y los archivos más pesados se cachean 5 min.
   - Historial: una foto cada 15 min como máximo (security.storage_snapshots).
   ============================================================ */
const cloudinaryLib = require('../config/cloudinary');
const NEON_LIMITE_BYTES = Math.round((Number(process.env.NEON_STORAGE_LIMIT_MB) || 512) * 1048576); // Plan Free de Neon: 0,5 GB
let _storageSchemaListo = null;
function ensureStorageSchema() {
  if (!_storageSchemaListo) {
    _storageSchemaListo = pool.query(`
      CREATE TABLE IF NOT EXISTS security.storage_snapshots (
        id BIGSERIAL PRIMARY KEY,
        taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        neon_bytes BIGINT,
        cloud_storage_bytes BIGINT,
        cloud_bandwidth_bytes BIGINT,
        cloud_credits_used NUMERIC(10,3),
        cloud_credits_limit NUMERIC(10,3),
        cloud_objects INT
      );
      CREATE INDEX IF NOT EXISTS storage_snapshots_taken_idx ON security.storage_snapshots(taken_at);`).catch(e => { _storageSchemaListo = null; throw e; });
  }
  return _storageSchemaListo;
}

const _cacheCloud = { uso: null, usoAt: 0, detalle: null, detalleAt: 0 };
async function usoCloudinary(forzar) {
  if (!forzar && _cacheCloud.uso && Date.now() - _cacheCloud.usoAt < 60000) return _cacheCloud.uso;
  const u = await cloudinaryLib.api.usage();
  _cacheCloud.uso = u; _cacheCloud.usoAt = Date.now();
  return u;
}
// Recorre los archivos (imagen, raw, video) para sumar por carpeta y hallar los más pesados
async function detalleCloudinary(forzar) {
  if (!forzar && _cacheCloud.detalle && Date.now() - _cacheCloud.detalleAt < 300000) return _cacheCloud.detalle;
  const todos = [];
  for (const resource_type of ['image', 'raw', 'video']) {
    let next_cursor;
    for (let pagina = 0; pagina < 10; pagina++) {
      const r = await cloudinaryLib.api.resources({ resource_type, type: 'upload', max_results: 500, next_cursor });
      (r.resources || []).forEach(x => todos.push({ ...x, resource_type }));
      if (!r.next_cursor) break;
      next_cursor = r.next_cursor;
    }
  }
  const carpetas = {};
  todos.forEach(x => {
    const partes = String(x.public_id || '').split('/');
    const carpeta = x.asset_folder || (partes.length > 1 ? partes.slice(0, Math.min(partes.length - 1, 3)).join('/') : '(raíz)');
    const c = carpetas[carpeta] ||= { carpeta, archivos: 0, bytes: 0, imagenes: 0, documentos: 0, videos: 0, ultimo: null };
    c.archivos++; c.bytes += x.bytes || 0;
    if (x.resource_type === 'image') c.imagenes++; else if (x.resource_type === 'video') c.videos++; else c.documentos++;
    if (!c.ultimo || x.created_at > c.ultimo) c.ultimo = x.created_at;
  });
  const resumen = x => ({ public_id: x.public_id, tipo: x.resource_type, formato: x.format || (String(x.public_id).split('.').pop() || ''), bytes: x.bytes || 0, creado: x.created_at, url: x.secure_url, ancho: x.width, alto: x.height });
  const det = {
    total_archivos: todos.length,
    total_bytes: todos.reduce((a, x) => a + (x.bytes || 0), 0),
    por_tipo: ['image', 'raw', 'video'].map(t => ({ tipo: t, archivos: todos.filter(x => x.resource_type === t).length, bytes: todos.filter(x => x.resource_type === t).reduce((a, x) => a + (x.bytes || 0), 0) })),
    carpetas: Object.values(carpetas).sort((a, b) => b.bytes - a.bytes),
    mas_pesados: todos.slice().sort((a, b) => (b.bytes || 0) - (a.bytes || 0)).slice(0, 15).map(resumen),
    recientes: todos.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 10).map(resumen),
    generado: new Date().toISOString(),
  };
  _cacheCloud.detalle = det; _cacheCloud.detalleAt = Date.now();
  _cacheCloud.todos = todos;
  return det;
}

async function guardarFoto(neonBytes) {
  try {
    await ensureStorageSchema();
    const { rows } = await pool.query("SELECT 1 FROM security.storage_snapshots WHERE taken_at > NOW() - INTERVAL '15 minutes' LIMIT 1");
    if (rows.length) return;
    let u = null;
    try { u = await usoCloudinary(); } catch (_) { /* sin Cloudinary igual se guarda Neon */ }
    await pool.query(`INSERT INTO security.storage_snapshots (neon_bytes, cloud_storage_bytes, cloud_bandwidth_bytes, cloud_credits_used, cloud_credits_limit, cloud_objects)
      VALUES ($1,$2,$3,$4,$5,$6)`, [neonBytes, u?.storage?.usage ?? null, u?.bandwidth?.usage ?? null, u?.credits?.usage ?? null, u?.credits?.limit ?? null, u?.objects?.usage ?? null]);
  } catch (e) { console.warn('[storage] foto no guardada:', e.message); }
}

router.get('/storage/neon', requirePrivileged, async (req, res) => {
  try {
    const t0 = Date.now();
    const { rows: [base] } = await pool.query(`SELECT current_database() AS db, pg_database_size(current_database())::bigint AS bytes,
      current_setting('server_version') AS version, current_setting('max_connections')::int AS max_conexiones`);
    const latencia = Date.now() - t0;
    const [esquemas, tablas, conexiones, cache] = await Promise.all([
      pool.query(`SELECT n.nspname AS esquema,
          sum(pg_total_relation_size(c.oid))::bigint AS bytes,
          sum(pg_relation_size(c.oid))::bigint AS datos,
          sum(pg_indexes_size(c.oid))::bigint AS indices,
          count(*)::int AS tablas,
          sum(COALESCE(st.n_live_tup, GREATEST(c.reltuples, 0)))::bigint AS filas
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_stat_user_tables st ON st.relid = c.oid
        WHERE c.relkind IN ('r','m','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
        GROUP BY 1 ORDER BY 2 DESC`),
      pool.query(`SELECT n.nspname AS esquema, c.relname AS tabla,
          pg_total_relation_size(c.oid)::bigint AS bytes, pg_relation_size(c.oid)::bigint AS datos,
          pg_indexes_size(c.oid)::bigint AS indices,
          COALESCE(st.n_live_tup, GREATEST(c.reltuples, 0))::bigint AS filas,
          COALESCE(st.n_dead_tup, 0)::bigint AS filas_muertas,
          GREATEST(st.last_autovacuum, st.last_vacuum) AS ultimo_vacuum,
          COALESCE(st.n_tup_ins, 0)::bigint AS inserciones
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_stat_user_tables st ON st.relid = c.oid
        WHERE c.relkind IN ('r','m','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
        ORDER BY 3 DESC LIMIT 25`),
      pool.query(`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE state = 'active')::int AS activas,
          count(*) FILTER (WHERE state = 'idle')::int AS inactivas,
          count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS en_transaccion
        FROM pg_stat_activity WHERE datname = current_database()`),
      pool.query(`SELECT CASE WHEN sum(blks_hit) + sum(blks_read) = 0 THEN NULL
          ELSE round(sum(blks_hit)::numeric * 100 / (sum(blks_hit) + sum(blks_read)), 2) END AS cache_hit,
          sum(xact_commit)::bigint AS commits, sum(xact_rollback)::bigint AS rollbacks
        FROM pg_stat_database WHERE datname = current_database()`),
    ]);
    const bytes = Number(base.bytes);
    guardarFoto(bytes); // sin esperar
    res.json({
      db: base.db, version: base.version, bytes, limite_bytes: NEON_LIMITE_BYTES,
      porcentaje: Math.round(bytes / NEON_LIMITE_BYTES * 1000) / 10, latencia_ms: latencia,
      esquemas: esquemas.rows, tablas: tablas.rows,
      conexiones: { ...conexiones.rows[0], max: base.max_conexiones },
      cache_hit: cache.rows[0].cache_hit !== null ? Number(cache.rows[0].cache_hit) : null,
      commits: Number(cache.rows[0].commits || 0), rollbacks: Number(cache.rows[0].rollbacks || 0),
      generado: new Date().toISOString(),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/storage/cloudinary', requirePrivileged, async (req, res) => {
  try {
    const forzar = req.query.refrescar === '1';
    const u = await usoCloudinary(forzar);
    const out = {
      plan: u.plan, actualizado_por_cloudinary: u.last_updated, consultado: new Date(_cacheCloud.usoAt).toISOString(),
      creditos: u.credits || null,
      almacenamiento: u.storage || null, ancho_banda: u.bandwidth || null, transformaciones: u.transformations || null,
      objetos: u.objects?.usage ?? null, recursos: u.resources ?? null, derivados: u.derived_resources ?? null, solicitudes: u.requests ?? null,
      limites: u.media_limits || null,
      rate_limit: { permitido: u.rate_limit_allowed, restante: u.rate_limit_remaining, reinicio: u.rate_limit_reset_at },
    };
    if (req.query.detalle === '1') {
      try { out.detalle = await detalleCloudinary(forzar); } catch (e) { out.detalle_error = e.message || e.error?.message; }
    }
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: 'No se pudo consultar Cloudinary: ' + (e.message || e.error?.message || 'error') });
  }
});

/* ── Dónde se usa cada archivo de Cloudinary ──
   Recorre las columnas de texto/JSON de todas las tablas buscando la URL o
   el public_id del archivo. Las tablas de auditoría cuentan aparte (solo
   historial: no significan que el archivo se esté mostrando en algún sitio). */
const TABLAS_AUDITORIA = new Set(['audit.logs', 'public.auditoria_usuarios', 'security.storage_snapshots']);
const COLUMNAS_ETIQUETA = ['title', 'titulo', 'name', 'nombre', 'razon_social', 'asunto', 'codigo', 'code', 'username', 'filename', 'original_name', 'descripcion'];
const qi = x => '"' + String(x).replace(/"/g, '""') + '"';
function contieneId(valor, id) {
  let i = valor.indexOf(id);
  while (i >= 0) {
    const sig = valor[i + id.length];
    const ant = valor[i - 1];
    if ((!sig || !/[A-Za-z0-9_-]/.test(sig)) && (!ant || !/[A-Za-z0-9_-]/.test(ant))) return true;
    i = valor.indexOf(id, i + 1);
  }
  return false;
}
async function mapaUsos(archivos) {
  const { rows: tablas } = await pool.query(`
    SELECT c.table_schema AS esquema, c.table_name AS tabla, array_agg(c.column_name::text ORDER BY c.ordinal_position) AS cols,
           bool_or(c.column_name = 'id') AS tiene_id
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema') AND c.table_schema NOT LIKE 'pg_%'
       AND c.data_type IN ('text', 'character varying', 'json', 'jsonb', 'ARRAY')
     GROUP BY 1, 2`);
  const { rows: todasCols } = await pool.query(`SELECT table_schema AS esquema, table_name AS tabla, array_agg(column_name::text) AS cols
      FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') GROUP BY 1, 2`);
  const colsDe = new Map(todasCols.map(r => [r.esquema + '.' + r.tabla, r.cols]));
  // Patrones: URLs de Cloudinary y las carpetas raíz de los archivos (public_id sin URL)
  const raices = [...new Set(archivos.map(a => String(a.public_id).split('/')[0]).filter(Boolean))];
  const patrones = ['%res.cloudinary.com%', ...raices.map(r => '%' + r.replace(/[%_\\]/g, m => '\\' + m) + '/%')];
  const usos = new Map();
  for (const t of tablas) {
    const clave = t.esquema + '.' + t.tabla;
    if (clave === 'security.storage_snapshots') continue;
    const todas = colsDe.get(clave) || [];
    const pk = todas.includes('id') ? 'id' : null;
    const etiqueta = COLUMNAS_ETIQUETA.find(c => todas.includes(c));
    const cond = t.cols.map(c => `${qi(c)}::text ILIKE ANY($1)`).join(' OR ');
    let filas;
    try {
      ({ rows: filas } = await pool.query(`SELECT ${pk ? qi(pk) + '::text' : 'NULL'} AS _id, ${etiqueta ? qi(etiqueta) + '::text' : 'NULL'} AS _etiqueta,
        ${t.cols.map((c, i) => `${qi(c)}::text AS c${i}`).join(', ')}
        FROM ${qi(t.esquema)}.${qi(t.tabla)} WHERE ${cond} LIMIT 5000`, [patrones]));
    } catch (_) { continue; }
    for (const f of filas) {
      t.cols.forEach((col, i) => {
        const v = f['c' + i];
        if (!v) return;
        for (const a of archivos) {
          if (!contieneId(v, a.public_id)) continue;
          const lista = usos.get(a.public_id) || [];
          if (lista.length < 30) lista.push({ esquema: t.esquema, tabla: t.tabla, columna: col, id: f._id, etiqueta: f._etiqueta ? String(f._etiqueta).slice(0, 120) : null, auditoria: TABLAS_AUDITORIA.has(clave) });
          usos.set(a.public_id, lista);
        }
      });
    }
  }
  return usos;
}

function miniatura(a) {
  try {
    if (a.resource_type === 'image') {
      return cloudinaryLib.url(a.public_id, { resource_type: 'image', secure: true, ...(a.format === 'pdf' ? { format: 'jpg', page: 1 } : {}),
        transformation: [{ width: 240, height: 240, crop: 'fill', gravity: 'auto' }, { quality: 'auto' }] });
    }
    if (a.resource_type === 'video') {
      return cloudinaryLib.url(a.public_id, { resource_type: 'video', secure: true, format: 'jpg', transformation: [{ width: 240, height: 240, crop: 'fill', start_offset: 0 }] });
    }
  } catch (_) { /* sin miniatura */ }
  return null;
}

// Lista completa de archivos con miniatura y dónde se usa cada uno
router.get('/storage/cloudinary/archivos', requirePrivileged, async (req, res) => {
  try {
    const forzar = req.query.refrescar === '1';
    if (forzar || !_cacheCloud.todos || Date.now() - _cacheCloud.detalleAt > 300000) await detalleCloudinary(true);
    if (forzar || !_cacheCloud.usos) { _cacheCloud.usos = await mapaUsos(_cacheCloud.todos); _cacheCloud.usosAt = Date.now(); }
    const archivos = _cacheCloud.todos.map(a => {
      const partes = String(a.public_id).split('/');
      return {
        public_id: a.public_id, tipo: a.resource_type, formato: a.format || (partes[partes.length - 1].includes('.') ? partes[partes.length - 1].split('.').pop() : ''),
        bytes: a.bytes || 0, creado: a.created_at, url: a.secure_url, miniatura: miniatura(a),
        carpeta: a.asset_folder || (partes.length > 1 ? partes.slice(0, -1).join('/') : '(raíz)'), nombre: a.display_name || partes[partes.length - 1],
        ancho: a.width || null, alto: a.height || null, duracion: a.duration || null, paginas: a.pages || null,
        usos: _cacheCloud.usos.get(a.public_id) || [],
      };
    });
    res.json({ archivos, generado: new Date(_cacheCloud.detalleAt).toISOString(), usos_calculados: new Date(_cacheCloud.usosAt).toISOString() });
  } catch (e) {
    res.status(502).json({ error: 'No se pudo listar Cloudinary: ' + (e.message || e.error?.message || 'error') });
  }
});

// Eliminación definitiva (exige el código 2FA de quien elimina)
router.post('/storage/cloudinary/eliminar', requirePrivileged, async (req, res) => {
  try {
    const lista = (Array.isArray(req.body?.archivos) ? req.body.archivos : [])
      .filter(a => a && typeof a.public_id === 'string' && ['image', 'raw', 'video'].includes(a.tipo)).slice(0, 100);
    if (!lista.length) return res.status(400).json({ error: 'No se indicó ningún archivo válido' });
    const { valid, error } = await sec.verifyAccountTotp({
      userId: req.user.id, username: req.user.username, code: req.body?.code, ip: sec.clientIp(req), userAgent: req.headers['user-agent'],
    });
    if (!valid) return res.status(403).json({ error: error || 'Código 2FA inválido', code: 'TOTP_INVALID' });

    // Archivos en uso: solo con confirmación expresa
    if (!req.body?.forzar && _cacheCloud.usos) {
      const enUso = lista.filter(a => (_cacheCloud.usos.get(a.public_id) || []).some(u => !u.auditoria));
      if (enUso.length) return res.status(409).json({ error: 'Hay archivos en uso', en_uso: enUso.map(a => a.public_id) });
    }

    const resultados = [];
    for (const a of lista) {
      try {
        const r = await cloudinaryLib.uploader.destroy(a.public_id, { resource_type: a.tipo, type: 'upload', invalidate: true });
        const ok = r?.result === 'ok';
        resultados.push({ public_id: a.public_id, ok, resultado: r?.result || 'error' });
        try { await logSecurityEvent({ userId: req.user.id, path: '/storage/cloudinary/' + a.public_id, actionType: ok ? 'CLOUDINARY_DELETE' : 'CLOUDINARY_DELETE_FAIL', ip: sec.clientIp(req), statusCode: ok ? 200 : 404 }); } catch (_) {}
      } catch (e) {
        resultados.push({ public_id: a.public_id, ok: false, resultado: e.message || e.error?.message || 'error' });
      }
    }
    // Lo eliminado ya no debe aparecer en las cifras ni en la lista
    const borrados = new Set(resultados.filter(r => r.ok).map(r => r.public_id));
    if (_cacheCloud.todos) _cacheCloud.todos = _cacheCloud.todos.filter(a => !borrados.has(a.public_id));
    _cacheCloud.detalle = null; _cacheCloud.detalleAt = 0; _cacheCloud.uso = null;
    res.json({ eliminados: borrados.size, resultados });
  } catch (e) { res.status(500).json({ error: e.message || 'No se pudo eliminar' }); }
});

router.get('/storage/history', requirePrivileged, async (req, res) => {
  try {
    await ensureStorageSchema();
    const dias = Math.min(Math.max(parseInt(req.query.days) || 30, 1), 365);
    // Un punto por día (el último de cada día) + todos los de las últimas 24 h
    const { rows } = await pool.query(`
      SELECT DISTINCT ON (date_trunc('day', taken_at)) taken_at, neon_bytes, cloud_storage_bytes, cloud_bandwidth_bytes, cloud_credits_used, cloud_credits_limit, cloud_objects
        FROM security.storage_snapshots WHERE taken_at > NOW() - ($1 || ' days')::interval
        ORDER BY date_trunc('day', taken_at), taken_at DESC`, [dias]);
    const { rows: hoy } = await pool.query(`SELECT taken_at, neon_bytes, cloud_storage_bytes, cloud_credits_used FROM security.storage_snapshots
        WHERE taken_at > NOW() - INTERVAL '24 hours' ORDER BY taken_at`);
    res.json({ dias: rows, ultimas_24h: hoy });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── Alertas perimetrales reconocidas ────────────────────────────────
   Una alerta grave revisada por DST/ADG no se borra: queda en el historial
   como «movimiento reconocido» con su clasificación, motivo, quién y cuándo
   (ISO 27001 A.5.25 evaluación de eventos, A.5.27 aprender de incidentes). */
const CLASIF_RECONOCIDA = ['Movimiento laboral autorizado', 'Trabajo remoto o comisión', 'Error de ubicación (GPS)', 'Otro'];
let _reconocidasListo = null;
function asegurarReconocidas() {
  if (!_reconocidasListo) _reconocidasListo = pool.query(`
    CREATE TABLE IF NOT EXISTS security.alertas_reconocidas (
      location_id BIGINT PRIMARY KEY REFERENCES security.login_locations(id) ON DELETE CASCADE,
      usuario_id INTEGER,
      clasificacion TEXT NOT NULL,
      motivo TEXT NOT NULL,
      reconocido_por INTEGER,
      reconocido_en TIMESTAMPTZ NOT NULL DEFAULT now(),
      ip TEXT
    );
    CREATE INDEX IF NOT EXISTS alertas_reconocidas_usuario_ix ON security.alertas_reconocidas (usuario_id, reconocido_en DESC);
  `).catch(e => { _reconocidasListo = null; throw e; });
  return _reconocidasListo;
}

router.post('/alertas/:id/reconocer', requirePrivileged, async (req, res) => {
  try {
    await asegurarReconocidas();
    const id = parseInt(req.params.id, 10);
    const motivo = String((req.body || {}).motivo || '').trim().slice(0, 600);
    const clasificacion = CLASIF_RECONOCIDA.includes((req.body || {}).clasificacion) ? req.body.clasificacion : null;
    if (!id) return res.status(400).json({ error: 'Alerta no válida' });
    if (!clasificacion) return res.status(400).json({ error: 'Elige la clasificación del movimiento' });
    if (motivo.length < 5) return res.status(400).json({ error: 'Escribe el motivo (qué se verificó)' });
    const { rows: [loc] } = await pool.query('SELECT id, usuario_id FROM security.login_locations WHERE id = $1', [id]);
    if (!loc) return res.status(404).json({ error: 'Alerta no encontrada' });
    await pool.query(`INSERT INTO security.alertas_reconocidas (location_id, usuario_id, clasificacion, motivo, reconocido_por, ip)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (location_id) DO UPDATE SET clasificacion = EXCLUDED.clasificacion, motivo = EXCLUDED.motivo,
        reconocido_por = EXCLUDED.reconocido_por, reconocido_en = now(), ip = EXCLUDED.ip`,
      [id, loc.usuario_id, clasificacion, motivo, req.user.id, sec.clientIp(req)]);
    logSecurityEvent({ userId: req.user.id, path: `/api/security/alertas/${id}/reconocer`, actionType: 'alerta_reconocida', ip: sec.clientIp(req), statusCode: 200 }).catch(() => {});
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Reabrir: vuelve a ser alerta activa (queda registrado quién lo hizo) */
router.delete('/alertas/:id/reconocer', requirePrivileged, async (req, res) => {
  try {
    await asegurarReconocidas();
    const id = parseInt(req.params.id, 10);
    await pool.query('DELETE FROM security.alertas_reconocidas WHERE location_id = $1', [id]);
    logSecurityEvent({ userId: req.user.id, path: `/api/security/alertas/${id}/reabrir`, actionType: 'alerta_reabierta', ip: sec.clientIp(req), statusCode: 200 }).catch(() => {});
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── Actividad de un usuario en un día (hora de Lima) ────────────────
   Para la investigación de una alerta perimetral (ISO 27001 A.5.25/A.5.28,
   A.8.15/A.8.16): sesiones e intentos de acceso, ubicaciones, todo lo que
   hizo en cada módulo según la auditoría, documentos que firmó y si sigue
   conectado. Solo DST o la Alta Dirección (requirePrivileged). */
const MODULO_RUTA = {
  ti: 'OTI', rrhh: 'ORH', usuarios: 'Usuarios', comercial: 'ODN', opp: 'OPP', odacl: 'ODACL', ocm: 'OCM',
  soporte: 'Soporte', security: 'DST', audit: 'DST', analytics: 'Analítica', calendar: 'Calendario',
  documentos: 'Registro de documentos', 'proyecto-flujo': 'Flujo de proyectos', 'casos-derivados': 'Casos derivados',
  notificaciones: 'Notificaciones', sgi: 'Sistema de gestión', scrum: 'Scrum', divisas: 'Divisas', auth: 'Sesión',
};
const RECURSO_ES = {
  projects: 'proyectos', tasks: 'tareas', documents: 'documentos', 'informes-estado': 'documentación', empleados: 'empleados',
  contracts: 'contratos', clients: 'clientes', proformas: 'proformas', notificaciones: 'notificaciones', locations: 'ubicaciones',
  users: 'usuarios', sessions: 'sesiones', logs: 'auditoría', pendientes: 'pendientes', ruta: 'ruta', calidad: 'calidad',
  auditorias: 'auditorías', comments: 'comentarios', members: 'miembros', technologies: 'tecnologías', dashboard: 'panel',
  me: 'sus datos', 'doc-verificacion': 'verificación 2FA', descarga: 'descarga', emitir: 'emisión', edicion: 'edición',
  geofence: 'perímetro', ip: 'IP', storage: 'almacenamiento', casos: 'casos', eventos: 'eventos', constancias: 'constancias',
};
const VERBO_ACCION = {
  view: 'Consultó', create: 'Registró', update: 'Actualizó', delete: 'Eliminó', login: 'Inició sesión', logout: 'Cerró sesión',
  access_denied: 'Acceso denegado', DOC_DESCARGAR: 'Descargó documento', DOC_IMPRIMIR: 'Imprimió documento',
  account_suspended: 'Cuenta suspendida', account_unsuspended: 'Cuenta reactivada', session_revoked: 'Sesión cerrada por admin',
  account_locked: 'Cuenta bloqueada', permission_change: 'Cambió permisos', handoff_used: 'Entró a un módulo (traspaso)',
  alerta_reconocida: 'Reconoció una alerta perimetral', alerta_reabierta: 'Reabrió una alerta perimetral', account_unlocked: 'Cuenta desbloqueada',
  ip_blocked_attempt: 'Intento desde IP bloqueada', '2fa_failed': 'Código 2FA incorrecto',
};
function describirEvento(r) {
  const seg = String(r.path || '').replace(/^\/api\//, '').split('/').filter(Boolean);
  const modulo = MODULO_RUTA[seg[0]] || (seg[0] ? seg[0].toUpperCase() : '—');
  const partes = seg.slice(1).filter(x => !/^\d+$|^[0-9a-f-]{16,}$/i.test(x) && !/^[A-Z]{2,5}-[A-Z]{2,4}-/.test(x));
  const codigo = seg.find(x => /^[A-Z]{2,5}-[A-Z]{2,4}-/.test(decodeURIComponent(x)));
  const recurso = partes.map(x => RECURSO_ES[x] || x.replace(/-/g, ' ')).join(' › ');
  const verbo = VERBO_ACCION[r.action_type] || r.action_type;
  let detalle = null;
  if (r.body) {
    try {
      const b = JSON.parse(r.body);
      const etiqueta = ['titulo', 'title', 'nombre', 'name', 'accion', 'estado', 'asunto', 'codigo', 'comentario'].map(k => b[k]).find(v => typeof v === 'string' && v.trim());
      detalle = etiqueta ? String(etiqueta).slice(0, 140) : Object.keys(b).slice(0, 6).join(', ');
    } catch { detalle = null; }
  }
  return { modulo, verbo, recurso, codigo: codigo ? decodeURIComponent(codigo) : null, detalle };
}

router.get('/actividad-dia', requirePrivileged, async (req, res) => {
  try {
    const uid = parseInt(req.query.usuario_id, 10);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.fecha || '')) ? req.query.fecha : null;
    if (!uid || !fecha) return res.status(400).json({ error: 'Falta el usuario o la fecha' });
    const { rows: [u] } = await pool.query(`
      SELECT u.id, u.username, u.nombre, u.apellidos, u.estado, c.nombre AS area, cg.nombre AS cargo
      FROM usuarios u
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      LEFT JOIN rrhh.catalogos cg ON cg.id = e.cargo_id
      WHERE u.id = $1`, [uid]);
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
    const DIA = `(x.created_at AT TIME ZONE 'America/Lima')::date = $2::date`;
    const [ubic, intentos, eventos, docs, sesiones] = await Promise.all([
      pool.query(`SELECT x.latitude, x.longitude, x.accuracy, x.address, x.ip_address, x.user_agent, x.created_at
        FROM security.login_locations x WHERE x.usuario_id = $1 AND ${DIA} ORDER BY x.created_at`, [uid, fecha]),
      pool.query(`SELECT x.ip, x.success, x.user_agent, x.created_at FROM security.login_attempts x
        WHERE lower(x.username) = lower($1) AND ${DIA} ORDER BY x.created_at`, [u.username, fecha]),
      pool.query(`SELECT x.method, x.path, x.action_type, x.body, x.ip, x.status_code, x.created_at FROM audit.logs x
        WHERE x.user_id = $1 AND ${DIA} ORDER BY x.created_at LIMIT 3000`, [uid, fecha]),
      pool.query(`SELECT x.accion, x.area, x.comentario, x.fecha AS created_at, d.codigo, d.titulo
        FROM doc.ruta x JOIN doc.documentos d ON d.id = x.documento_id
        WHERE lower(x.usuario) = lower($1) AND x.fecha IS NOT NULL AND (x.fecha AT TIME ZONE 'America/Lima')::date = $2::date
        ORDER BY x.fecha`, [u.username, fecha]).catch(() => ({ rows: [] })),
      pool.query(`SELECT x.ip_address, x.user_agent, x.created_at, x.expires_at, x.location_address, (x.expires_at > now()) AS activa
        FROM sesiones x WHERE x.usuario_id = $1 AND ${DIA} ORDER BY x.created_at`, [uid, fecha]).catch(() => ({ rows: [] })),
    ]);
    await asegurarReconocidas().catch(() => {});
    const { rows: historialAlertas } = await pool.query(`SELECT ar.location_id, ar.clasificacion, ar.motivo, ar.reconocido_en, l.created_at, l.address, l.ip_address,
        trim(coalesce(ur.nombre,'') || ' ' || coalesce(ur.apellidos,'')) AS reconocido_por
      FROM security.alertas_reconocidas ar JOIN security.login_locations l ON l.id = ar.location_id
      LEFT JOIN usuarios ur ON ur.id = ar.reconocido_por
      WHERE ar.usuario_id = $1 ORDER BY l.created_at DESC LIMIT 30`, [uid]).catch(() => ({ rows: [] }));
    const ev = eventos.rows.map(r => ({ hora: r.created_at, metodo: r.method, tipo: r.action_type, ip: r.ip, estado_http: r.status_code, ...describirEvento(r) }));
    const porModulo = {};
    for (const e of ev) {
      const m = porModulo[e.modulo] || (porModulo[e.modulo] = { modulo: e.modulo, total: 0, cambios: 0, primera: e.hora, ultima: e.hora });
      m.total++; if (e.metodo !== 'GET') m.cambios++; m.ultima = e.hora;
    }
    const ips = [...new Set([...ev.map(e => e.ip), ...ubic.rows.map(x => x.ip_address), ...intentos.rows.map(x => x.ip)].filter(Boolean))];
    const ultimo = ev.length ? ev[ev.length - 1] : null;
    const { rows: [activa] } = await pool.query('SELECT count(*)::int AS n FROM sesiones WHERE usuario_id = $1 AND expires_at > now()', [uid]).catch(() => ({ rows: [{ n: 0 }] }));
    const minutosDesdeUltimo = ultimo ? Math.round((Date.now() - new Date(ultimo.hora).getTime()) / 60000) : null;
    res.json({
      ok: true, fecha,
      usuario: { ...u, nombre_completo: [u.nombre, u.apellidos].filter(Boolean).join(' ') },
      ahora: {
        sesiones_activas: activa ? activa.n : 0,
        en_linea: !!(activa && activa.n && minutosDesdeUltimo != null && minutosDesdeUltimo <= 15),
        ultima_accion: ultimo, minutos_desde_ultima: minutosDesdeUltimo,
      },
      resumen: {
        primera: ev[0]?.hora || ubic.rows[0]?.created_at || null, ultima: ultimo?.hora || null,
        total: ev.length, cambios: ev.filter(e => e.metodo !== 'GET').length,
        denegados: ev.filter(e => e.tipo === 'access_denied').length,
        descargas: ev.filter(e => /DOC_DESCARGAR|DOC_IMPRIMIR/.test(e.tipo)).length,
        intentos_fallidos: intentos.rows.filter(x => !x.success).length, ips,
      },
      modulos: Object.values(porModulo).sort((a, b) => b.total - a.total),
      historial_alertas: historialAlertas,
      ubicaciones: ubic.rows, intentos: intentos.rows, sesiones: sesiones.rows, documentos: docs.rows, eventos: ev,
    });
    logSecurityEvent({ userId: req.user.id, path: `/api/security/actividad-dia/${uid}/${fecha}`, actionType: 'view', ip: sec.clientIp(req), statusCode: 200 }).catch(() => {});
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Perímetro corporativo vigente y prueba punto-en-polígono (la misma que usa la pantalla de DST) */
async function perimetroVigente() {
  const { rows: [geo] } = await pool.query('SELECT name, points FROM security.geofence_perimeter ORDER BY id DESC LIMIT 1').catch(() => ({ rows: [] }));
  const puntos = geo && Array.isArray(geo.points) ? geo.points.map(p => Array.isArray(p) ? p : [p.lat, p.lng]) : null;
  const dentro = (lat, lng) => {
    if (!puntos || puntos.length < 3) return true;
    let inside = false;
    for (let i = 0, j = puntos.length - 1; i < puntos.length; j = i++) {
      const [la1, ln1] = puntos[i], [la2, ln2] = puntos[j];
      if (((ln1 > lng) !== (ln2 > lng)) && (lat < (la2 - la1) * (lng - ln1) / (ln2 - ln1) + la1)) inside = !inside;
    }
    return inside;
  };
  return { geo, puntos, dentro };
}

/* ─── Reporte de DST para la Presidencia del Directorio ───────────────
   Al entrar al hub de módulos, el Presidente del Directorio (ADG) ve los
   inicios de sesión fuera del perímetro que DST aún no reconoce, sin tener
   que entrar a DST. Por ahora solo ese cargo (decisión de la Alta Dirección).
   ISO 27001 A.5.24 / A.6.8: los eventos graves llegan a la dirección a tiempo. */
async function esPresidenciaADG(username) {
  const info = await require('../lib/jerarquia').infoCargo(username).catch(() => null);
  if (!info) return false;
  const puesto = String(info.subcargo || info.cargo || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /presidente del directorio/.test(puesto) && canonArea(info.areaTrabajo || info.area) === 'ADG';
}

router.get('/alertas-presidencia', async (req, res) => {
  try {
    if (!(await esPresidenciaADG(req.user.username))) return res.json({ ok: true, visible: false });
    await asegurarReconocidas().catch(() => {});
    const { puntos, dentro } = await perimetroVigente();
    if (!puntos || puntos.length < 3) return res.json({ ok: true, visible: true, perimetro: false, total: 0, alertas: [] });
    const { rows } = await pool.query(`
      SELECT l.id, l.usuario_id, l.latitude, l.longitude, l.address, l.ip_address, l.created_at,
             u.nombre, u.apellidos, u.username, u.estado AS usuario_estado, c.nombre AS area,
             EXISTS (SELECT 1 FROM sesiones s WHERE s.usuario_id = l.usuario_id AND s.expires_at > now()) AS sesion_activa
      FROM security.login_locations l
      JOIN usuarios u ON u.id = l.usuario_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      LEFT JOIN security.alertas_reconocidas ar ON ar.location_id = l.id
      WHERE ar.location_id IS NULL AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL
        AND l.created_at > now() - interval '90 days'
      ORDER BY l.created_at DESC LIMIT 500`);
    const alertas = rows.filter(r => !dentro(Number(r.latitude), Number(r.longitude)));
    res.json({
      ok: true, visible: true, perimetro: true, total: alertas.length,
      usuarios: new Set(alertas.map(a => a.usuario_id)).size,
      en_vivo: alertas.filter(a => a.sesion_activa).length,
      alertas: alertas.slice(0, 6).map(a => ({
        id: a.id, usuario: [a.nombre, a.apellidos].filter(Boolean).join(' ') || a.username, username: a.username, area: a.area,
        fecha: a.created_at, lugar: a.address, ip: a.ip_address, sesion_activa: a.sesion_activa, suspendida: a.usuario_estado === 'suspendido',
      })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── Expediente del usuario: historial general ───────────────────────
   Todo lo de una cuenta en un periodo (por defecto 90 días): perfil y
   estado, inicios y ubicaciones (DST marca cuáles quedaron fuera del
   perímetro), alertas reconocidas, actividad por día, módulos, IPs,
   eventos de seguridad, sesiones y documentos firmados. Solo DST/ADG;
   la consulta queda auditada (ISO 27001 A.5.25, A.8.15, A.8.16). */
router.get('/expediente/:id', requirePrivileged, async (req, res) => {
  try {
    await asegurarReconocidas().catch(() => {});
    const uid = parseInt(req.params.id, 10);
    if (!uid) return res.status(400).json({ error: 'Usuario no válido' });
    const dias = Math.min(Math.max(parseInt(req.query.dias, 10) || 90, 1), 730);
    const { rows: [u] } = await pool.query(`
      SELECT u.id, u.username, u.nombre, u.apellidos, u.correo, u.estado, u.totp_enabled, u.totp_enabled_at,
             u.intentos_fallidos, u.bloqueada_hasta, u.suspendida_motivo, u.suspendida_en,
             r.nombre AS rol, r.nivel_acceso, c.nombre AS area, cg.nombre AS cargo,
             (SELECT array_agg(modulo) FROM security.usuario_modulos m WHERE m.usuario_id = u.id) AS modulos_otorgados
      FROM usuarios u
      LEFT JOIN roles r ON r.id = u.rol_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      LEFT JOIN rrhh.catalogos cg ON cg.id = e.cargo_id
      WHERE u.id = $1`, [uid]);
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
    const desde = `now() - ($2 || ' days')::interval`;
    const vacio = { rows: [] };
    const [ubic, porDia, modulos, ips, seguridad, intentos, sesiones, docs] = await Promise.all([
      pool.query(`SELECT l.id, l.latitude, l.longitude, l.accuracy, l.address, l.ip_address, l.user_agent, l.created_at,
          CASE WHEN ar.location_id IS NOT NULL THEN json_build_object('clasificacion', ar.clasificacion, 'motivo', ar.motivo, 'reconocido_en', ar.reconocido_en,
            'reconocido_por', trim(coalesce(ur.nombre,'') || ' ' || coalesce(ur.apellidos,''))) END AS reconocida
        FROM security.login_locations l
        LEFT JOIN security.alertas_reconocidas ar ON ar.location_id = l.id
        LEFT JOIN usuarios ur ON ur.id = ar.reconocido_por
        WHERE l.usuario_id = $1 AND l.created_at > ${desde} ORDER BY l.created_at DESC LIMIT 1000`, [uid, dias]).catch(() => vacio),
      pool.query(`SELECT to_char((created_at AT TIME ZONE 'America/Lima')::date, 'YYYY-MM-DD') AS dia, count(*)::int AS total,
          count(*) FILTER (WHERE method <> 'GET')::int AS cambios, count(*) FILTER (WHERE action_type = 'access_denied')::int AS denegados,
          count(*) FILTER (WHERE action_type IN ('DOC_DESCARGAR','DOC_IMPRIMIR'))::int AS descargas,
          count(*) FILTER (WHERE action_type = 'login')::int AS logins, min(created_at) AS primera, max(created_at) AS ultima
        FROM audit.logs WHERE user_id = $1 AND created_at > ${desde} GROUP BY 1 ORDER BY 1 DESC`, [uid, dias]).catch(() => vacio),
      pool.query(`SELECT split_part(regexp_replace(path, '^/api/', ''), '/', 1) AS raiz, count(*)::int AS total,
          count(*) FILTER (WHERE method <> 'GET')::int AS cambios, max(created_at) AS ultima
        FROM audit.logs WHERE user_id = $1 AND created_at > ${desde} GROUP BY 1 ORDER BY 2 DESC`, [uid, dias]).catch(() => vacio),
      pool.query(`SELECT ip, count(*)::int AS veces, min(created_at) AS primera, max(created_at) AS ultima,
          (SELECT category FROM security.ip_status s WHERE s.ip = a.ip) AS categoria
        FROM audit.logs a WHERE user_id = $1 AND ip IS NOT NULL AND created_at > ${desde} GROUP BY ip ORDER BY 4 DESC LIMIT 50`, [uid, dias]).catch(() => vacio),
      pool.query(`SELECT action_type, path, ip, status_code, created_at FROM audit.logs
        WHERE user_id = $1 AND created_at > ${desde} AND action_type NOT IN ('view','create','update','delete')
        ORDER BY created_at DESC LIMIT 300`, [uid, dias]).catch(() => vacio),
      pool.query(`SELECT ip, success, user_agent, created_at FROM security.login_attempts
        WHERE lower(username) = lower($1) AND created_at > now() - ($2 || ' days')::interval ORDER BY created_at DESC LIMIT 300`, [u.username, dias]).catch(() => vacio),
      pool.query(`SELECT ip_address, user_agent, location_address, created_at, expires_at, (expires_at > now()) AS activa
        FROM sesiones WHERE usuario_id = $1 AND created_at > ${desde} ORDER BY created_at DESC LIMIT 200`, [uid, dias]).catch(() => vacio),
      pool.query(`SELECT x.accion, x.area, x.comentario, x.fecha, d.codigo, d.titulo
        FROM doc.ruta x JOIN doc.documentos d ON d.id = x.documento_id
        WHERE lower(x.usuario) = lower($1) AND x.fecha IS NOT NULL AND x.fecha > now() - ($2 || ' days')::interval
        ORDER BY x.fecha DESC LIMIT 300`, [u.username, dias]).catch(() => vacio),
    ]);
    // Perímetro vigente: el servidor marca qué inicios quedaron fuera, igual que la pantalla de alertas
    const { geo, puntos, dentro } = await perimetroVigente();
    const ubicaciones = ubic.rows.map(l => ({ ...l, fuera: l.latitude != null && !dentro(Number(l.latitude), Number(l.longitude)) }));
    const alertas = ubicaciones.filter(l => l.fuera);
    const { rows: [act] } = await pool.query('SELECT count(*)::int AS n FROM sesiones WHERE usuario_id = $1 AND expires_at > now()', [uid]).catch(() => ({ rows: [{ n: 0 }] }));
    res.json({
      ok: true, dias, perimetro: puntos && puntos.length >= 3 ? (geo.name || 'Perímetro corporativo') : null,
      usuario: { ...u, nombre_completo: [u.nombre, u.apellidos].filter(Boolean).join(' '), sesiones_activas: act ? act.n : 0 },
      resumen: {
        dias_activo: porDia.rows.length,
        acciones: porDia.rows.reduce((a, d) => a + d.total, 0),
        cambios: porDia.rows.reduce((a, d) => a + d.cambios, 0),
        denegados: porDia.rows.reduce((a, d) => a + d.denegados, 0),
        descargas: porDia.rows.reduce((a, d) => a + d.descargas, 0),
        alertas: alertas.length, alertas_sin_revisar: alertas.filter(a => !a.reconocida).length,
        intentos_fallidos: intentos.rows.filter(i => !i.success).length, ips: ips.rows.length, firmas: docs.rows.length,
        ultima_actividad: porDia.rows[0]?.ultima || null,
      },
      por_dia: porDia.rows,
      modulos: modulos.rows.map(m => ({ ...m, modulo: MODULO_RUTA[m.raiz] || (m.raiz || '—').toUpperCase() })),
      ips: ips.rows, seguridad: seguridad.rows.map(r => ({ ...r, etiqueta: VERBO_ACCION[r.action_type] || r.action_type })),
      intentos: intentos.rows, sesiones: sesiones.rows, documentos: docs.rows, ubicaciones, alertas,
    });
    logSecurityEvent({ userId: req.user.id, path: `/api/security/expediente/${uid}`, actionType: 'view', ip: sec.clientIp(req), statusCode: 200 }).catch(() => {});
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
