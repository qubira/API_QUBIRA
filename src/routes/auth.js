'use strict';

const express  = require('express');
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const QRCode   = require('qrcode');
const { authenticator } = require('otplib');
const { pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { getEmployeeCargo, logSecurityEvent, logLoginAudit } = require('../lib/audit');
const { getAuthorizedModules } = require('../lib/moduleAccess');
const { infoCargo } = require('../lib/jerarquia');
const { encrypt: encryptField, decrypt: decryptField } = require('../lib/crypto');
const sec = require('../lib/security');
const pk  = require('../lib/passkeys');
const redEmpresa = require('../lib/redEmpresa');
const { AREA_DE_MODULO } = require('../lib/moduloArea');
const {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} = require('@simplewebauthn/server');

const router = express.Router();
router.use((req, res, next) => {
  Promise.all([sec.ensureSecuritySchema(), pk.ensurePasskeySchema()]).then(() => next()).catch(next);
});

/* Una sola sesión activa por cuenta: entrar con credenciales o rostro
   desde un dispositivo nuevo apaga las sesiones que esa cuenta tenía
   abiertas en cualquier otro lado. Deliberadamente NO se usa en
   /exchange (el traspaso entre paneles del MISMO dispositivo/sesión
   central, ej. ADG → TI vía el botón "Módulos") — si no, tener dos
   paneles abiertos a la vez en la misma compu se rompería solo. */
/* La app móvil QUBIRA Reporte usa su propio canal: una cuenta puede tener a la
   vez una sesión web y una móvil, y un login nuevo solo reemplaza a la sesión
   anterior del mismo canal. */
const canalDe = req => (req.body && req.body.canal === 'movil' ? 'movil' : 'web');

async function revokeOtherSessions(userId, newIp, canal = 'web') {
  await pool.query(
    `UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'replaced', revoked_by_ip = $2
     WHERE usuario_id = $1 AND expires_at > NOW() AND revoked_reason IS NULL AND COALESCE(canal, 'web') = $3`,
    [userId, newIp, canal]
  );
}

/* Arma el token + sesión + respuesta para un usuario ya verificado —
   usado tanto por /login (credenciales) como por /exchange (código de
   traspaso desde login/modulo.html), así ambos caminos terminan en
   exactamente la misma sesión. */
/* extra (opcional): { inactividadMin, redId, expiresAt } — política de las
   sesiones de "Red de empresa" (ver lib/redEmpresa.js). expiresAt sirve
   para que una sesión de traspaso no dure más que la de origen. */
async function issueSession(user, req, canal = 'web', expiresOverride = null, metodo = null, extra = {}) {
  // La app móvil inicia sesión una sola vez: su sesión dura un año (uso exclusivo de personal de confianza)
  const expiresIn = expiresOverride || (canal === 'movil' ? '8760h' : (process.env.JWT_EXPIRES_IN || '24h'));
  const token = jwt.sign(
    { sub: user.id, username: user.username, rol: user.rol },
    process.env.JWT_SECRET,
    { expiresIn }
  );
  const hours = parseInt(expiresIn) || 24;
  let expires = new Date(Date.now() + hours * 3600 * 1000);
  if (extra.expiresAt && new Date(extra.expiresAt) < expires) expires = new Date(extra.expiresAt);
  const ip = sec.clientIp(req);

  await redEmpresa.ensureRedSchema();
  await pool.query(
    `INSERT INTO sesiones (usuario_id, token, ip_address, user_agent, expires_at, canal, metodo, inactividad_min, red_id, ultima_actividad, modulo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), $10)`,
    [user.id, token, ip, req.headers['user-agent'] || null, expires, canal, metodo,
     extra.inactividadMin ?? null, extra.redId ?? null, extra.modulo || null]
  );

  const [cargo, authorized_modules, info] = await Promise.all([
    getEmployeeCargo(user.username).catch(() => null),
    getAuthorizedModules(user.username, user.nivel_acceso, user.id).catch(() => []),
    infoCargo(user.username).catch(() => null),
  ]);

  return {
    token,
    user: {
      id: user.id, nombre: user.nombre, apellidos: user.apellidos, username: user.username,
      correo: user.correo, rol: user.rol, nivel_acceso: user.nivel_acceso,
      avatar_color: user.avatar_color, cargo, authorized_modules,
      nivel_cargo: info?.nivel || null, subcargo: info?.subcargo || null,
      sesion: { metodo, inactividad_min: extra.inactividadMin ?? null, red_id: extra.redId ?? null, modulo: extra.modulo || null },
    },
  };
}

/* ============================================================
   POST /api/auth/login
   Body: { username, password }
   ============================================================ */
/* Verifica usuario + contraseña con todas las reglas de bloqueo (IP
   bloqueada, cuenta suspendida/bloqueada, intentos fallidos, evasión por
   varias IP). Lo usan /login y /red/login. Devuelve { user } si todo está
   bien o { status, error } para responder tal cual. No registra el
   intento exitoso: cada ruta lo hace cuando realmente emite la sesión. */
async function verificarCredenciales(req, ruta) {
  const ip = sec.clientIp(req);
  const usernameRaw = req.body?.username;
  const username = usernameRaw ? String(usernameRaw).trim().toLowerCase() : null;
  const password = req.body?.password;
  if (!username || !password) return { status: 400, error: 'Usuario y contraseña requeridos' };

  await sec.touchIpObservation(ip);
  if (await sec.isIpBlocked(ip)) {
    await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
    await logSecurityEvent({ userId: null, path: ruta, actionType: 'ip_blocked_attempt', ip, statusCode: 403 });
    return { status: 403, error: 'Acceso bloqueado por seguridad. Contacta al administrador.' };
  }

  const { rows } = await pool.query(
    `SELECT u.id, u.nombre, u.apellidos, u.correo, u.username,
            u.password_hash, u.estado, u.avatar_color, u.intentos_fallidos, u.bloqueada_hasta,
            u.suspendida_en, u.totp_enabled,
            r.nombre AS rol, r.nivel_acceso
     FROM usuarios u
     JOIN roles r ON r.id = u.rol_id
     WHERE u.username = $1`,
    [username]
  );
  if (!rows.length) {
    await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
    return { status: 401, error: 'Credenciales incorrectas' };
  }
  const user = rows[0];
  if (user.estado !== 'activo') return { status: 403, error: 'Cuenta desactivada. Contacta al administrador.' };
  if (user.suspendida_en) {
    await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
    return { status: 403, error: 'Cuenta suspendida por seguridad. Contacta al administrador.' };
  }
  if (user.bloqueada_hasta && new Date(user.bloqueada_hasta) > new Date()) {
    await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
    return { status: 403, error: 'Cuenta temporalmente bloqueada por seguridad. Intenta más tarde.' };
  }
  if (user.bloqueada_hasta) await sec.resetFailedAttempts(user.id);

  if (!(await bcrypt.compare(String(password), user.password_hash))) {
    await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
    await sec.bumpFailedAttempts(user.id);
    const failures = await sec.countRecentFailures(username, sec.LOCKOUT_MINUTES);
    if (failures >= sec.MAX_LOGIN_ATTEMPTS) {
      await sec.lockAccount(user.id, sec.LOCKOUT_MINUTES);
      await logSecurityEvent({ userId: user.id, path: ruta, actionType: 'account_locked', ip, statusCode: 403 });
    }
    const distinctIps = await sec.distinctFailureIps(username, sec.LOCKOUT_MINUTES);
    if (distinctIps.length >= sec.IP_EVASION_DISTINCT_IPS) {
      const current = await sec.getIpStatus(ip);
      if (!current || current.category === 'observacion') {
        await sec.upsertIpStatus(ip, { category: 'sospechosa', reason: `Múltiples IP con fallos para "${username}" en ${sec.LOCKOUT_MINUTES} min` });
        await logSecurityEvent({ userId: user.id, path: ruta, actionType: 'ip_marked_suspicious', ip, statusCode: 403 });
      }
    }
    return { status: 401, error: 'Credenciales incorrectas' };
  }
  return { user };
}

router.post('/login', async (req, res) => {
  const ip = sec.clientIp(req);
  const usernameRaw = req.body?.username;
  const username = usernameRaw ? String(usernameRaw).trim().toLowerCase() : null;

  try {
    const { password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ ok: false, error: 'Usuario y contraseña requeridos' });
    }

    await sec.touchIpObservation(ip);
    if (await sec.isIpBlocked(ip)) {
      await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
      await logSecurityEvent({ userId: null, path: '/api/auth/login', actionType: 'ip_blocked_attempt', ip, statusCode: 403 });
      return res.status(403).json({ ok: false, error: 'Acceso bloqueado por seguridad. Contacta al administrador.' });
    }

    const { rows } = await pool.query(
      `SELECT u.id, u.nombre, u.apellidos, u.correo, u.username,
              u.password_hash, u.estado, u.avatar_color, u.intentos_fallidos, u.bloqueada_hasta,
              u.suspendida_en, u.totp_enabled,
              r.nombre AS rol, r.nivel_acceso
       FROM usuarios u
       JOIN roles r ON r.id = u.rol_id
       WHERE u.username = $1`,
      [username]
    );

    if (!rows.length) {
      await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
      return res.status(401).json({ ok: false, error: 'Credenciales incorrectas' });
    }

    const user = rows[0];

    if (user.estado !== 'activo') {
      return res.status(403).json({ ok: false, error: 'Cuenta desactivada. Contacta al administrador.' });
    }

    if (user.suspendida_en) {
      await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
      return res.status(403).json({ ok: false, error: 'Cuenta suspendida por seguridad. Contacta al administrador.' });
    }

    const stillLocked = user.bloqueada_hasta && new Date(user.bloqueada_hasta) > new Date();
    if (stillLocked) {
      await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
      return res.status(403).json({ ok: false, error: 'Cuenta temporalmente bloqueada por seguridad. Intenta más tarde.' });
    }
    /* El bloqueo ya venció — arranca un contador limpio antes de seguir. */
    if (user.bloqueada_hasta) await sec.resetFailedAttempts(user.id);

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      await sec.recordLoginAttempt({ username, ip, success: false, userAgent: req.headers['user-agent'] });
      await sec.bumpFailedAttempts(user.id);

      const failures = await sec.countRecentFailures(username, sec.LOCKOUT_MINUTES);
      if (failures >= sec.MAX_LOGIN_ATTEMPTS) {
        await sec.lockAccount(user.id, sec.LOCKOUT_MINUTES);
        await logSecurityEvent({ userId: user.id, path: '/api/auth/login', actionType: 'account_locked', ip, statusCode: 403 });
      }

      const distinctIps = await sec.distinctFailureIps(username, sec.LOCKOUT_MINUTES);
      if (distinctIps.length >= sec.IP_EVASION_DISTINCT_IPS) {
        const current = await sec.getIpStatus(ip);
        if (!current || current.category === 'observacion') {
          await sec.upsertIpStatus(ip, { category: 'sospechosa', reason: `Múltiples IP con fallos para "${username}" en ${sec.LOCKOUT_MINUTES} min` });
          await logSecurityEvent({ userId: user.id, path: '/api/auth/login', actionType: 'ip_marked_suspicious', ip, statusCode: 403 });
        }
      }

      return res.status(401).json({ ok: false, error: 'Credenciales incorrectas' });
    }

    await sec.resetFailedAttempts(user.id);
    await sec.recordLoginAttempt({ username, ip, success: true, userAgent: req.headers['user-agent'] });

    /* Contraseña correcta, pero la cuenta tiene activada la
       verificación en dos pasos — todavía no se emite sesión real.
       Se devuelve un token de corta duración (5 min) que solo sirve
       para completar POST /login/totp con el código de la app
       autenticadora; si no se usa a tiempo, hay que volver a loguear. */
    if (user.totp_enabled) {
      const preToken = jwt.sign({ sub: user.id, stage: 'totp' }, process.env.JWT_SECRET, { expiresIn: '5m' });
      return res.json({ ok: true, totp_required: true, pre_token: preToken });
    }

    await revokeOtherSessions(user.id, ip, canalDe(req));
    const { token, user: userOut } = await issueSession(user, req, canalDe(req));

    await pool.query(
      `INSERT INTO auditoria_usuarios (usuario_id, accion, realizado_por) VALUES ($1, 'LOGIN', $1)`,
      [user.id]
    );
    await logLoginAudit(user.id, '/api/auth/login').catch(() => {});

    return res.json({ ok: true, token, user: userOut });

  } catch (err) {
    console.error('[AUTH] Login error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

/* ============================================================
   POST /api/auth/location
   Registra la ubicación geográfica del usuario al iniciar sesión
   Header: Authorization: Bearer <token>
   Body: { latitude, longitude, accuracy, address }
   ============================================================ */
router.post('/location', requireAuth, async (req, res) => {
  try {
    const { latitude, longitude, accuracy, address } = req.body;
    const token = req.headers.authorization?.slice(7);
    const ip = sec.clientIp(req);
    const ua = req.headers['user-agent'] || null;

    if (latitude == null || longitude == null) {
      return res.status(400).json({ ok: false, error: 'Latitud y longitud son requeridas' });
    }

    if (token) {
      await pool.query(
        `UPDATE public.sesiones 
         SET latitude = $1, longitude = $2, accuracy = $3, location_address = $4 
         WHERE token = $5`,
        [latitude, longitude, accuracy || null, address || null, token]
      );
    }

    await pool.query(
      `INSERT INTO security.login_locations 
       (usuario_id, username, token, latitude, longitude, accuracy, address, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        req.user.id,
        req.user.username,
        token,
        latitude,
        longitude,
        accuracy || null,
        address || null,
        ip,
        ua
      ]
    );

    await pool.query(
      `INSERT INTO public.auditoria_usuarios (usuario_id, accion, valor_nuevo, realizado_por)
       VALUES ($1, 'LOGIN_LOCATION', $2, $1)`,
      [
        req.user.id,
        JSON.stringify({ lat: latitude, lng: longitude, acc: accuracy, addr: address, ip })
      ]
    );

    return res.json({ ok: true, message: 'Ubicación registrada exitosamente' });
  } catch (err) {
    console.error('[AUTH] Error guardando ubicación:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al registrar ubicación' });
  }
});

/* ============================================================
   POST /api/auth/login/totp
   Body: { pre_token, code }
   Segundo paso del login cuando la cuenta tiene 2FA activo — cambia
   el pre_token de /login (válido 5 min) + un código de 6 dígitos de
   la app autenticadora por una sesión real, igual que /login normal.
   ============================================================ */
router.post('/login/totp', async (req, res) => {
  const ip = sec.clientIp(req);
  try {
    const { pre_token, code } = req.body;
    if (!pre_token || !code) {
      return res.status(400).json({ ok: false, error: 'Falta el token de verificación o el código' });
    }

    let payload;
    try {
      payload = jwt.verify(pre_token, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ ok: false, error: 'La verificación expiró, vuelve a iniciar sesión' });
    }
    if (payload.stage !== 'totp') {
      return res.status(401).json({ ok: false, error: 'Token de verificación inválido' });
    }

    const { rows } = await pool.query(
      `SELECT u.id, u.nombre, u.apellidos, u.correo, u.username, u.estado, u.avatar_color,
              r.nombre AS rol, r.nivel_acceso
       FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.id = $1`,
      [payload.sub]
    );
    if (!rows.length || rows[0].estado !== 'activo') {
      return res.status(403).json({ ok: false, error: 'Cuenta no disponible' });
    }
    const user = rows[0];

    const { valid, error } = await sec.verifyAccountTotp({
      userId: user.id, username: user.username, code, ip, userAgent: req.headers['user-agent'],
    });
    if (!valid) return res.status(401).json({ ok: false, error });

    await revokeOtherSessions(user.id, ip, canalDe(req));
    const { token, user: userOut } = await issueSession(user, req, canalDe(req));

    await pool.query(
      `INSERT INTO auditoria_usuarios (usuario_id, accion, realizado_por) VALUES ($1, 'LOGIN', $1)`,
      [user.id]
    );
    await logLoginAudit(user.id, '/api/auth/login/totp').catch(() => {});

    return res.json({ ok: true, token, user: userOut });
  } catch (err) {
    console.error('[AUTH] TOTP login error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

/* ============================================================
   Verificación en dos pasos — autogestión de cada cuenta sobre su
   propio TOTP. Todo requiere sesión ya iniciada (se activa/desactiva
   desde dentro, nunca antes de loguearse).
   ============================================================ */
router.get('/totp/status', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT totp_enabled, totp_enabled_at FROM usuarios WHERE id=$1', [req.user.id]);
    res.json({ ok: true, enabled: rows[0]?.totp_enabled || false, enabled_at: rows[0]?.totp_enabled_at || null });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'No se pudo consultar el estado' });
  }
});

/* Re-confirmación genérica con el código de la propia cuenta — para
   gates de "confirma que eres tú" en momentos sensibles (ej. entrar
   al módulo DST desde modulo.html) que no necesitan un token de
   elevación de varios minutos como Soporte > Trabajadores, solo un
   sí/no puntual antes de seguir con el flujo normal (handoff). */
router.post('/totp/verify', requireAuth, async (req, res) => {
  try {
    const { valid, error } = await sec.verifyAccountTotp({
      userId: req.user.id, username: req.user.username, code: req.body?.code,
      ip: sec.clientIp(req), userAgent: req.headers['user-agent'],
    });
    if (!valid) return res.status(401).json({ ok: false, error });
    res.json({ ok: true });
  } catch (err) {
    console.error('[AUTH] TOTP verify error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo verificar el código' });
  }
});

/* Descargar o imprimir un documento oficial desde cualquier panel (doc-seguro.js):
   exige el código 2FA y deja la copia en la auditoría (ISO 27001 A.5.15, A.8.5, A.8.15).
   Un código mal escrito responde 400 (no 401) para no cerrar la sesión del panel. */
router.post('/doc-verificacion', requireAuth, async (req, res) => {
  try {
    const accion = req.body?.accion === 'imprimir' ? 'imprimir' : 'descargar';
    const { valid, error } = await sec.verifyAccountTotp({
      userId: req.user.id, username: req.user.username, code: req.body?.code,
      ip: sec.clientIp(req), userAgent: req.headers['user-agent'],
    });
    if (!valid) {
      const definitivo = /no tiene activada|suspendida|bloqueada/i.test(error || '');
      return res.status(400).json({ ok: false, error: error || 'Código inválido', definitivo });
    }
    const limpio = v => String(v || '').replace(/[^\w\-. áéíóúñÁÉÍÓÚÑ]/g, '').slice(0, 60);
    const ruta = `/doc/${accion}/${limpio(req.body?.modulo) || 'panel'}/${limpio(req.body?.codigo) || limpio(req.body?.titulo) || 'documento'}`;
    try {
      const { logSecurityEvent } = require('../lib/audit');
      await logSecurityEvent({ userId: req.user.id, path: ruta, actionType: accion === 'imprimir' ? 'DOC_IMPRIMIR' : 'DOC_DESCARGAR', ip: sec.clientIp(req), statusCode: 200 });
    } catch (e) { console.error('[AUTH] auditoría de copia:', e.message); }
    const nombre = [req.user.nombre, req.user.apellidos].filter(Boolean).join(' ') || req.user.username;
    res.json({ ok: true, usuario: nombre, emitido: new Date().toISOString() });
  } catch (err) {
    console.error('[AUTH] doc-verificacion:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo verificar el código' });
  }
});

/* Genera un secreto nuevo (reemplaza cualquiera anterior sin
   confirmar) y lo deja guardado ya cifrado, pero totp_enabled sigue
   en false hasta que /totp/confirm reciba un código válido — así
   nunca queda "a medias" una cuenta con 2FA exigido pero sin que el
   dueño haya probado que de verdad puede generar códigos. */
router.post('/totp/setup', requireAuth, async (req, res) => {
  try {
    const secret = authenticator.generateSecret();
    const uri = authenticator.keyuri(req.user.username, 'QUBIRA', secret);
    const qr = await QRCode.toDataURL(uri);
    await pool.query('UPDATE usuarios SET totp_secret=$1, totp_enabled=false, totp_enabled_at=NULL WHERE id=$2', [encryptField(secret), req.user.id]);
    res.json({ ok: true, secret, qr });
  } catch (err) {
    console.error('[AUTH] TOTP setup error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo generar el código' });
  }
});

router.post('/totp/confirm', requireAuth, async (req, res) => {
  try {
    const { code } = req.body;
    const { rows } = await pool.query('SELECT totp_secret FROM usuarios WHERE id=$1', [req.user.id]);
    const secret = rows[0]?.totp_secret ? decryptField(rows[0].totp_secret) : null;
    if (!secret) return res.status(400).json({ ok: false, error: 'Primero genera el código QR' });

    const valid = authenticator.verify({ token: String(code || '').trim(), secret });
    if (!valid) return res.status(401).json({ ok: false, error: 'Código inválido' });

    await pool.query('UPDATE usuarios SET totp_enabled=true, totp_enabled_at=NOW() WHERE id=$1', [req.user.id]);
    await logSecurityEvent({ userId: req.user.id, path: '/api/auth/totp/confirm', actionType: 'totp_enabled', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (err) {
    console.error('[AUTH] TOTP confirm error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo confirmar' });
  }
});

/* Exige la contraseña actual (no un código TOTP) para poder
   desactivar — así alguien que perdió el acceso a su app
   autenticadora todavía puede apagar el 2FA sabiendo su contraseña,
   en vez de quedar bloqueado de su propia cuenta. */
router.post('/totp/disable', requireAuth, async (req, res) => {
  try {
    const { password } = req.body;
    const { rows } = await pool.query('SELECT password_hash FROM usuarios WHERE id=$1', [req.user.id]);
    const match = rows.length && await bcrypt.compare(password || '', rows[0].password_hash);
    if (!match) return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });

    await pool.query('UPDATE usuarios SET totp_enabled=false, totp_secret=NULL, totp_enabled_at=NULL WHERE id=$1', [req.user.id]);
    await logSecurityEvent({ userId: req.user.id, path: '/api/auth/totp/disable', actionType: 'totp_disabled', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (err) {
    console.error('[AUTH] TOTP disable error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo desactivar' });
  }
});

/* ============================================================
   POST /api/auth/handoff
   Autenticado. Genera un código de un solo uso (vence en 60s) para
   que login/modulo.html abra otro panel (dominio distinto) sin pedir
   credenciales de nuevo.
   ============================================================ */
router.post('/handoff', requireAuth, async (req, res) => {
  try {
    const code = await sec.createHandoffCode(req.user.id);
    // El panel destino hereda la política de esta sesión (red de empresa)
    await redEmpresa.ensureRedSchema();
    // Módulo destino (lo envía el hub): el panel firma documentos como el área de ese módulo
    const modulo = String(req.body?.modulo || '').toUpperCase();
    await pool.query('UPDATE security.handoff_codes SET sesion_origen = $1, modulo = $2 WHERE code = $3',
      [req.user.sessionId, AREA_DE_MODULO[modulo] ? modulo : null, code]);
    res.json({ ok: true, code });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'No se pudo generar el traspaso' });
  }
});

/* ============================================================
   POST /api/auth/exchange
   Body: { code }
   Cambia un código de traspaso por una sesión real — lo usa la
   página de login delgada de cada panel al recibir ?handoff=...
   ============================================================ */
router.post('/exchange', async (req, res) => {
  try {
    await redEmpresa.ensureRedSchema();
    const { rows: origenRows } = await pool.query(
      `SELECT s.metodo, s.inactividad_min, s.red_id, s.expires_at
       FROM security.handoff_codes h JOIN sesiones s ON s.id = h.sesion_origen
       WHERE h.code = $1`, [String(req.body?.code || '')]);
    const { rows: modRows } = await pool.query('SELECT modulo FROM security.handoff_codes WHERE code = $1', [String(req.body?.code || '')]);
    const modulo = modRows[0] && AREA_DE_MODULO[modRows[0].modulo] ? modRows[0].modulo : null;
    const userId = await sec.consumeHandoffCode(req.body?.code);
    if (!userId) return res.status(401).json({ ok: false, error: 'Código de traspaso inválido o vencido' });
    /* Solo las sesiones de red de empresa traspasan su política (método,
       inactividad, red y vencimiento); las demás siguen como siempre. */
    const origen = origenRows[0];
    const heredaRed = origen && redEmpresa.METODOS_RED.includes(origen.metodo);

    const { rows } = await pool.query(
      `SELECT u.id, u.nombre, u.apellidos, u.correo, u.username, u.estado, u.avatar_color,
              r.nombre AS rol, r.nivel_acceso
       FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.id = $1`,
      [userId]
    );
    if (!rows.length || rows[0].estado !== 'activo') {
      return res.status(403).json({ ok: false, error: 'Cuenta no disponible' });
    }

    const { token, user: userOut } = heredaRed
      ? await issueSession(rows[0], req, 'web', null, origen.metodo, {
          inactividadMin: origen.inactividad_min, redId: origen.red_id, expiresAt: origen.expires_at, modulo,
        })
      : await issueSession(rows[0], req, 'web', null, null, { modulo });
    await logSecurityEvent({ userId, path: '/api/auth/exchange', actionType: 'handoff_used', ip: sec.clientIp(req), statusCode: 200 });
    return res.json({ ok: true, token, user: userOut });
  } catch (err) {
    console.error('[AUTH] Exchange error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

/* ============================================================
   POST /api/auth/logout
   Header: Authorization: Bearer <token>
   ============================================================ */
router.post('/logout', requireAuth, async (req, res) => {
  try {
    const token = req.headers.authorization.slice(7);

    await pool.query(`UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'user_closed'
      WHERE token = $1 AND expires_at > NOW()`, [token]);

    await pool.query(
      `INSERT INTO auditoria_usuarios (usuario_id, accion, realizado_por)
       VALUES ($1, 'LOGOUT', $1)`,
      [req.user.id]
    );

    return res.json({ ok: true, message: 'Sesión cerrada correctamente' });
  } catch (err) {
    console.error('[AUTH] Logout error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al cerrar sesión' });
  }
});

/* ============================================================
   GET /api/auth/sessions
   Sesiones activas de la cuenta autenticada (no de otras cuentas —
   para eso ya existe GET /api/security/sessions, privilegiado y
   de todo el ecosistema). Pensado para el panel "Mis sesiones" del
   hub central (LOGIN/modulo.html).
   ============================================================ */
router.get('/sessions', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, ip_address, user_agent, created_at, expires_at, modulo
       FROM sesiones
       WHERE usuario_id = $1 AND expires_at > NOW()
         -- La app QUBIRA Reporte (canal movil) no cuenta como «otra sesión»
         AND (COALESCE(canal, 'web') <> 'movil' OR id = $2)
       ORDER BY created_at DESC`,
      [req.user.id, req.user.sessionId]
    );
    const sessions = rows.map(s => ({ ...s, current: String(s.id) === String(req.user.sessionId) }));
    res.set('Cache-Control', 'private, no-store');
    res.json({ ok: true, sessions });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Error al obtener las sesiones' });
  }
});

router.post('/sessions/:id/close', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
    return res.status(400).json({ ok: false, error: 'Sesión inválida' });
  }
  if (id === String(req.user.sessionId)) {
    return res.status(409).json({ ok: false, error: 'La sesión actual está protegida' });
  }
  try {
    const { rowCount } = await pool.query(
      `UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'user_closed'
       WHERE usuario_id = $1 AND id::text = $2 AND id <> $3
         AND expires_at > NOW() AND COALESCE(canal, 'web') <> 'movil'`,
      [req.user.id, id, req.user.sessionId]
    );
    if (!rowCount) return res.status(404).json({ ok: false, error: 'La sesión ya no está disponible' });
    res.json({ ok: true, closed: rowCount });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Error al cerrar la sesión' });
  }
});

/* ============================================================
   POST /api/auth/sessions/close-others
   Cierra todas las sesiones activas de la cuenta EXCEPTO la que
   está haciendo la petición — ej. si el usuario sospecha que dejó
   una sesión abierta en otro dispositivo.
   ============================================================ */
router.post('/sessions/close-others', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE sesiones SET expires_at = NOW(), revoked_reason = 'user_closed'
       WHERE usuario_id = $1 AND id != $2 AND expires_at > NOW() AND COALESCE(canal, 'web') <> 'movil'
       RETURNING id`,
      [req.user.id, req.user.sessionId]
    );
    res.json({ ok: true, closed: rows.length });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Error al cerrar las otras sesiones' });
  }
});

/* ============================================================
   Red de empresa (ver lib/redEmpresa.js)
   - GET  /red/estado: ¿esta conexión sale por una red de la empresa?
   - POST /red/login:  usuario + contraseña y, según el equipo,
       · primer ingreso en el equipo → clave corporativa de la red;
         sesión sin cierre por inactividad (hasta cerrar sesión).
       · equipo ya registrado → rostro (verificación 1:1);
         sesión con cierre tras 2 h sin actividad.
     Nunca pide 2FA. Si falta un dato responde 409 con `necesita`
     ('clave_red' | 'rostro' | 'sin_rostro') sin emitir sesión.
   ============================================================ */
router.get('/red/estado', async (req, res) => {
  try {
    const red = await redEmpresa.redParaIp(sec.clientIp(req));
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, disponible: !!red, red: red ? red.nombre : null, control_ip: red ? (red.ips || []).length > 0 : false });
  } catch (err) {
    console.error('[AUTH] Red estado error:', err.message);
    res.json({ ok: true, disponible: false });
  }
});

router.post('/red/login', async (req, res) => {
  const ip = sec.clientIp(req);
  const ua = req.headers['user-agent'];
  try {
    await redEmpresa.ensureRedSchema();
    const red = await redEmpresa.redParaIp(ip);
    if (!red) {
      await logSecurityEvent({ userId: null, path: '/api/auth/red/login', actionType: 'red_fuera_de_red', ip, statusCode: 403 });
      return res.status(403).json({ ok: false, code: 'FUERA_DE_RED', error: 'Esta opción solo funciona conectado a la red de la empresa.' });
    }

    const v = await verificarCredenciales(req, '/api/auth/red/login');
    if (!v.user) return res.status(v.status).json({ ok: false, error: v.error });
    const user = v.user;

    const equipo = await redEmpresa.equipoValido({ redId: red.id, usuarioId: user.id, token: req.body?.equipo_token });
    let metodo, extra, equipoToken = null;

    if (!equipo) {
      // Primer ingreso de esta persona en este equipo: clave corporativa
      const clave = req.body?.clave_red;
      if (!clave) {
        return res.status(409).json({ ok: false, necesita: 'clave_red', error: 'Primer ingreso en este equipo: escribe la clave corporativa de la red.' });
      }
      if (!(await bcrypt.compare(String(clave), red.clave_hash))) {
        await sec.recordLoginAttempt({ username: user.username, ip, success: false, userAgent: ua });
        await sec.bumpFailedAttempts(user.id);
        const failures = await sec.countRecentFailures(user.username, sec.LOCKOUT_MINUTES);
        if (failures >= sec.MAX_LOGIN_ATTEMPTS) {
          await sec.lockAccount(user.id, sec.LOCKOUT_MINUTES);
          await logSecurityEvent({ userId: user.id, path: '/api/auth/red/login', actionType: 'account_locked', ip, statusCode: 403 });
        }
        await logSecurityEvent({ userId: user.id, path: '/api/auth/red/login', actionType: 'red_clave_incorrecta', ip, statusCode: 401 });
        return res.status(401).json({ ok: false, necesita: 'clave_red', error: 'Clave corporativa incorrecta.' });
      }
      equipoToken = await redEmpresa.registrarEquipo({ redId: red.id, usuarioId: user.id, req, ip });
      metodo = redEmpresa.METODO_PRIMERA;
      extra = { inactividadMin: 0, redId: red.id };
      await logSecurityEvent({ userId: user.id, path: '/api/auth/red/login', actionType: 'red_equipo_registrado', ip, statusCode: 200 });
    } else {
      // Equipo ya registrado: rostro de ESTA cuenta (1:1)
      const descriptor = req.body?.descriptor;
      if (!sec.isValidFaceDescriptor(descriptor)) {
        return res.status(409).json({ ok: false, necesita: 'rostro', error: 'Mira a la cámara para verificar tu rostro.' });
      }
      if (!(await sec.getFaceEnrollmentCount(user.id))) {
        return res.status(409).json({ ok: false, necesita: 'sin_rostro', error: 'Tu cuenta no tiene el rostro registrado. Pide a ORH que lo registre.' });
      }
      if (!(await sec.verifyOwnFace(user.id, descriptor))) {
        return res.status(401).json({ ok: false, necesita: 'rostro', error: 'El rostro no coincide con el titular de la cuenta.' });
      }
      await redEmpresa.marcarUsoEquipo(equipo.id, ip);
      metodo = redEmpresa.METODO_ROSTRO;
      extra = { inactividadMin: red.inactividad_min || redEmpresa.INACTIVIDAD_DEFECTO_MIN, redId: red.id };
    }

    await sec.resetFailedAttempts(user.id);
    await sec.recordLoginAttempt({ username: user.username, ip, success: true, userAgent: ua });
    await revokeOtherSessions(user.id, ip, 'web');
    const { token, user: userOut } = await issueSession(user, req, 'web', null, metodo, extra);

    await pool.query(`INSERT INTO auditoria_usuarios (usuario_id, accion, realizado_por) VALUES ($1, 'LOGIN', $1)`, [user.id]);
    await logLoginAudit(user.id, '/api/auth/red/login').catch(() => {});

    return res.json({ ok: true, token, user: userOut, metodo, equipo_token: equipoToken, red: red.nombre, inactividad_min: extra.inactividadMin });
  } catch (err) {
    console.error('[AUTH] Red login error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

/* ============================================================
   Reconocimiento facial
   - /face/enroll y /face/status son de RRHH: capturan/consultan el
     rostro de OTRO colaborador (por username), no el propio, así que
     exigen módulo RRHH otorgado o nivel_acceso privilegiado.
   - /face/login es público (como /login): identifica QUIÉN es a
     partir del rostro, así que compara contra todos los registrados.
   ============================================================ */
async function requireRrhhStaff(req, res, next) {
  try {
    if ((req.user.nivel_acceso || 0) >= 100) return next();
    const modules = await getAuthorizedModules(req.user.username, req.user.nivel_acceso, req.user.id);
    if (modules.includes('RRHH')) return next();
    return res.status(403).json({ ok: false, error: 'Solo RR. HH. puede administrar el reconocimiento facial de colaboradores' });
  } catch (err) { return next(err); }
}

async function findUserIdByUsername(username) {
  const { rows } = await pool.query('SELECT id FROM usuarios WHERE lower(username) = lower($1)', [username]);
  return rows.length ? rows[0].id : null;
}

router.get('/face/status', requireAuth, requireRrhhStaff, async (req, res) => {
  try {
    const username = req.query?.username;
    if (!username) return res.status(400).json({ ok: false, error: 'Falta el usuario' });
    const userId = await findUserIdByUsername(username);
    if (!userId) return res.status(404).json({ ok: false, error: 'Colaborador no encontrado' });
    const samples = await sec.getFaceEnrollmentCount(userId);
    res.json({ ok: true, enrolled: samples > 0, samples });
  } catch (err) {
    console.error('[AUTH] Face status error:', err.message);
    res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

router.post('/face/enroll', requireAuth, requireRrhhStaff, async (req, res) => {
  try {
    const { username, descriptors } = req.body || {};
    if (!username) return res.status(400).json({ ok: false, error: 'Falta el usuario' });
    if (!Array.isArray(descriptors) || !descriptors.length || descriptors.length > 5 || !descriptors.every(sec.isValidFaceDescriptor)) {
      return res.status(400).json({ ok: false, error: 'Se necesitan entre 1 y 5 capturas válidas del rostro' });
    }
    const userId = await findUserIdByUsername(username);
    if (!userId) return res.status(404).json({ ok: false, error: 'Colaborador no encontrado' });

    await sec.saveFaceDescriptors(userId, descriptors);
    await logSecurityEvent({ userId: req.user.id, path: '/api/auth/face/enroll', actionType: 'face_enrolled', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true, samples: descriptors.length });
  } catch (err) {
    console.error('[AUTH] Face enroll error:', err.message);
    res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

router.delete('/face/enroll', requireAuth, requireRrhhStaff, async (req, res) => {
  try {
    const username = req.query?.username || req.body?.username;
    if (!username) return res.status(400).json({ ok: false, error: 'Falta el usuario' });
    const userId = await findUserIdByUsername(username);
    if (!userId) return res.status(404).json({ ok: false, error: 'Colaborador no encontrado' });

    await sec.deleteFaceDescriptors(userId);
    await logSecurityEvent({ userId: req.user.id, path: '/api/auth/face/enroll', actionType: 'face_removed', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (err) {
    console.error('[AUTH] Face delete error:', err.message);
    res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

router.post('/face/login', async (req, res) => {
  const ip = sec.clientIp(req);
  try {
    const descriptor = req.body?.descriptor;
    if (!sec.isValidFaceDescriptor(descriptor)) {
      return res.status(400).json({ ok: false, error: 'Captura de rostro inválida' });
    }

    await sec.touchIpObservation(ip);
    if (await sec.isIpBlocked(ip)) {
      await sec.recordLoginAttempt({ username: 'face:unknown', ip, success: false, userAgent: req.headers['user-agent'] });
      await logSecurityEvent({ userId: null, path: '/api/auth/face/login', actionType: 'ip_blocked_attempt', ip, statusCode: 403 });
      return res.status(403).json({ ok: false, error: 'Acceso bloqueado por seguridad. Contacta al administrador.' });
    }

    const closest = await sec.closestFaceCandidate(descriptor);
    const match = (closest && closest.distance <= sec.FACE_MATCH_THRESHOLD) ? closest : null;
    if (!match) {
      await sec.recordLoginAttempt({ username: 'face:unknown', ip, success: false, userAgent: req.headers['user-agent'] });
      await sec.logFaceDebug(closest, ip);
      return res.status(401).json({ ok: false, error: 'Rostro no reconocido' });
    }

    const { rows } = await pool.query(
      `SELECT u.id, u.nombre, u.apellidos, u.correo, u.username, u.estado, u.avatar_color,
              u.bloqueada_hasta, u.suspendida_en,
              r.nombre AS rol, r.nivel_acceso
       FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.id = $1`,
      [match.usuario_id]
    );
    if (!rows.length) {
      await sec.recordLoginAttempt({ username: 'face:unknown', ip, success: false, userAgent: req.headers['user-agent'] });
      return res.status(401).json({ ok: false, error: 'Rostro no reconocido' });
    }
    const user = rows[0];

    if (user.estado !== 'activo') {
      await sec.recordLoginAttempt({ username: user.username, ip, success: false, userAgent: req.headers['user-agent'] });
      return res.status(403).json({ ok: false, error: 'Cuenta desactivada. Contacta al administrador.' });
    }
    if (user.suspendida_en) {
      await sec.recordLoginAttempt({ username: user.username, ip, success: false, userAgent: req.headers['user-agent'] });
      return res.status(403).json({ ok: false, error: 'Cuenta suspendida por seguridad. Contacta al administrador.' });
    }
    const stillLocked = user.bloqueada_hasta && new Date(user.bloqueada_hasta) > new Date();
    if (stillLocked) {
      await sec.recordLoginAttempt({ username: user.username, ip, success: false, userAgent: req.headers['user-agent'] });
      return res.status(403).json({ ok: false, error: 'Cuenta temporalmente bloqueada por seguridad. Intenta más tarde.' });
    }

    await sec.recordLoginAttempt({ username: user.username, ip, success: true, userAgent: req.headers['user-agent'] });
    await revokeOtherSessions(user.id, ip, canalDe(req));
    const { token, user: userOut } = await issueSession(user, req, canalDe(req));

    await pool.query(
      `INSERT INTO auditoria_usuarios (usuario_id, accion, realizado_por) VALUES ($1, 'LOGIN', $1)`,
      [user.id]
    );
    await logLoginAudit(user.id, '/api/auth/face/login').catch(() => {});

    return res.json({ ok: true, token, user: userOut });
  } catch (err) {
    console.error('[AUTH] Face login error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

/* ============================================================
   Passkeys (WebAuthn) — ingreso con el celular (QR) o Windows Hello
   sin contraseña ni código 2FA. Ver src/lib/passkeys.js.
   - Registrar/listar/eliminar: con sesión iniciada, desde el hub.
     Registrar exige la contraseña actual (y el código 2FA si la cuenta
     lo tiene): así una sesión robada no puede agregarse una llave
     propia para entrar después cuando quiera.
   - Ingresar: público, sin usuario — el navegador ofrece las passkeys
     guardadas para este dominio y el servidor identifica la cuenta por
     el credential_id. La sesión dura PASSKEY_SESSION_HOURS (2h).
   ============================================================ */
function rpOr400(req, res) {
  const rp = pk.rpFromOrigin(req.headers.origin);
  if (!rp) res.status(400).json({ ok: false, error: 'Las passkeys solo funcionan desde el login central de QUBIRA' });
  return rp;
}

router.get('/passkey/list', requireAuth, async (req, res) => {
  try {
    res.json({ ok: true, passkeys: await pk.listPasskeys(req.user.id), session_hours: pk.SESSION_HOURS });
  } catch (err) {
    console.error('[AUTH] Passkey list error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudieron cargar las passkeys' });
  }
});

router.post('/passkey/register/options', requireAuth, async (req, res) => {
  try {
    const rp = rpOr400(req, res); if (!rp) return;

    const { rows } = await pool.query(
      'SELECT password_hash, totp_enabled, nombre, apellidos FROM usuarios WHERE id = $1', [req.user.id]);
    const u = rows[0];
    const passOk = u && await bcrypt.compare(String(req.body?.password || ''), u.password_hash);
    if (!passOk) return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
    if (u.totp_enabled) {
      if (!String(req.body?.code || '').trim()) {
        return res.status(401).json({ ok: false, totp_required: true, error: 'Ingresa el código de tu app autenticadora' });
      }
      const { valid, error } = await sec.verifyAccountTotp({
        userId: req.user.id, username: req.user.username, code: req.body?.code,
        ip: sec.clientIp(req), userAgent: req.headers['user-agent'],
      });
      if (!valid) return res.status(401).json({ ok: false, totp_required: true, error: error || 'Código 2FA inválido' });
    }

    const existing = await pk.credentialsOfUser(req.user.id);
    if (existing.length >= pk.MAX_PASSKEYS_PER_USER) {
      return res.status(400).json({ ok: false, error: `Máximo ${pk.MAX_PASSKEYS_PER_USER} passkeys por cuenta. Elimina alguna antes.` });
    }

    const tipo = req.body?.tipo === 'local' ? 'localDevice' : 'remoteDevice';
    const options = await generateRegistrationOptions({
      rpName: 'QUBIRA',
      rpID: rp.rpID,
      userID: new TextEncoder().encode('qubira-user-' + req.user.id),
      userName: req.user.username,
      userDisplayName: `${u.nombre || ''} ${u.apellidos || ''}`.trim() || req.user.username,
      attestationType: 'none',
      excludeCredentials: existing,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      preferredAuthenticatorType: tipo,
    });
    const challengeId = await pk.saveChallenge({ challenge: options.challenge, tipo: 'registro', userId: req.user.id, rp });
    res.json({ ok: true, options, challenge_id: challengeId });
  } catch (err) {
    console.error('[AUTH] Passkey register options error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo iniciar el registro de la passkey' });
  }
});

router.post('/passkey/register/verify', requireAuth, async (req, res) => {
  try {
    const { challenge_id, response, nombre } = req.body || {};
    const ch = await pk.consumeChallenge(challenge_id, 'registro');
    if (!ch || ch.usuario_id !== req.user.id) {
      return res.status(400).json({ ok: false, error: 'El registro expiró. Vuelve a intentarlo.' });
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response, expectedChallenge: ch.challenge, expectedOrigin: ch.origin, expectedRPID: ch.rp_id,
        requireUserVerification: true,
      });
    } catch (e) {
      return res.status(400).json({ ok: false, error: 'No se pudo verificar la passkey: ' + e.message });
    }
    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ ok: false, error: 'La passkey no pasó la verificación' });
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const label = String(nombre || '').trim().slice(0, 60) || 'Mi passkey';
    await pool.query(
      `INSERT INTO security.passkeys
         (usuario_id, credential_id, public_key, counter, transports, device_type, backed_up, nombre, rp_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [req.user.id, credential.id, Buffer.from(credential.publicKey).toString('base64url'),
       credential.counter || 0, credential.transports || null, credentialDeviceType, credentialBackedUp,
       label, ch.rp_id]
    );
    await logSecurityEvent({ userId: req.user.id, path: '/api/auth/passkey/register', actionType: 'passkey_registered', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ ok: false, error: 'Esa passkey ya está registrada' });
    console.error('[AUTH] Passkey register verify error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo guardar la passkey' });
  }
});

router.delete('/passkey/:id', requireAuth, async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM security.passkeys WHERE id = $1 AND usuario_id = $2', [req.params.id, req.user.id]);
    if (!rowCount) return res.status(404).json({ ok: false, error: 'Passkey no encontrada' });
    await logSecurityEvent({ userId: req.user.id, path: '/api/auth/passkey', actionType: 'passkey_removed', ip: sec.clientIp(req), statusCode: 200 });
    res.json({ ok: true });
  } catch (err) {
    console.error('[AUTH] Passkey delete error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo eliminar la passkey' });
  }
});

router.post('/passkey/login/options', async (req, res) => {
  const ip = sec.clientIp(req);
  try {
    const rp = rpOr400(req, res); if (!rp) return;
    await sec.touchIpObservation(ip);
    if (await sec.isIpBlocked(ip)) {
      return res.status(403).json({ ok: false, error: 'Acceso bloqueado por seguridad. Contacta al administrador.' });
    }
    const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required' });
    const challengeId = await pk.saveChallenge({ challenge: options.challenge, tipo: 'login', rp });
    res.json({ ok: true, options, challenge_id: challengeId });
  } catch (err) {
    console.error('[AUTH] Passkey login options error:', err.message);
    res.status(500).json({ ok: false, error: 'No se pudo iniciar el ingreso con passkey' });
  }
});

router.post('/passkey/login/verify', async (req, res) => {
  const ip = sec.clientIp(req);
  const ua = req.headers['user-agent'];
  try {
    const { challenge_id, response } = req.body || {};
    if (await sec.isIpBlocked(ip)) {
      return res.status(403).json({ ok: false, error: 'Acceso bloqueado por seguridad. Contacta al administrador.' });
    }
    const ch = await pk.consumeChallenge(challenge_id, 'login');
    if (!ch) return res.status(400).json({ ok: false, error: 'La solicitud expiró. Vuelve a intentarlo.' });

    const stored = response?.id ? await pk.findByCredentialId(String(response.id)) : null;
    if (!stored || stored.rp_id !== ch.rp_id) {
      await sec.recordLoginAttempt({ username: 'passkey:unknown', ip, success: false, userAgent: ua });
      return res.status(401).json({ ok: false, error: 'Passkey no reconocida. ¿La registraste desde tu panel?' });
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response, expectedChallenge: ch.challenge, expectedOrigin: ch.origin, expectedRPID: ch.rp_id,
        requireUserVerification: true,
        credential: {
          id: stored.credential_id,
          publicKey: new Uint8Array(Buffer.from(stored.public_key, 'base64url')),
          counter: Number(stored.counter) || 0,
          transports: stored.transports || undefined,
        },
      });
    } catch (e) {
      verification = { verified: false };
    }

    const { rows } = await pool.query(
      `SELECT u.id, u.nombre, u.apellidos, u.correo, u.username, u.estado, u.avatar_color,
              u.bloqueada_hasta, u.suspendida_en, r.nombre AS rol, r.nivel_acceso
       FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.id = $1`,
      [stored.usuario_id]
    );
    const user = rows[0];
    if (!verification.verified || !user) {
      await sec.recordLoginAttempt({ username: user?.username || 'passkey:unknown', ip, success: false, userAgent: ua });
      return res.status(401).json({ ok: false, error: 'No se pudo verificar la passkey' });
    }

    if (user.estado !== 'activo') {
      await sec.recordLoginAttempt({ username: user.username, ip, success: false, userAgent: ua });
      return res.status(403).json({ ok: false, error: 'Cuenta desactivada. Contacta al administrador.' });
    }
    if (user.suspendida_en) {
      await sec.recordLoginAttempt({ username: user.username, ip, success: false, userAgent: ua });
      return res.status(403).json({ ok: false, error: 'Cuenta suspendida por seguridad. Contacta al administrador.' });
    }
    if (user.bloqueada_hasta && new Date(user.bloqueada_hasta) > new Date()) {
      await sec.recordLoginAttempt({ username: user.username, ip, success: false, userAgent: ua });
      return res.status(403).json({ ok: false, error: 'Cuenta temporalmente bloqueada por seguridad. Intenta más tarde.' });
    }

    await pool.query(
      'UPDATE security.passkeys SET counter = $1, last_used_at = NOW(), last_used_ip = $2 WHERE id = $3',
      [verification.authenticationInfo.newCounter, ip, stored.id]
    );
    await sec.recordLoginAttempt({ username: user.username, ip, success: true, userAgent: ua });
    await revokeOtherSessions(user.id, ip, 'web');
    const { token, user: userOut } = await issueSession(user, req, 'web', `${pk.SESSION_HOURS}h`, 'passkey');

    await pool.query(`INSERT INTO auditoria_usuarios (usuario_id, accion, realizado_por) VALUES ($1, 'LOGIN', $1)`, [user.id]);
    await logLoginAudit(user.id, '/api/auth/passkey/login').catch(() => {});

    return res.json({ ok: true, token, user: userOut, session_hours: pk.SESSION_HOURS });
  } catch (err) {
    console.error('[AUTH] Passkey login verify error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

/* ============================================================
   POST /api/auth/security/block-replacing-ip
   Público (a propósito): a quien lo llama recién le mataron la sesión
   porque su cuenta inició sesión en otro dispositivo — no tiene un
   token válido para autenticarse. En su lugar prueba que es EL DUEÑO
   de esa cuenta puntual con su propio rostro (verificación 1:1, no
   una búsqueda como el login facial normal) y, si coincide, bloquea
   el IP que le reemplazó la sesión.
   Body: { username, descriptor, ip }
   ============================================================ */
router.post('/security/block-replacing-ip', async (req, res) => {
  const callerIp = sec.clientIp(req);
  try {
    const { username, descriptor, ip } = req.body || {};
    if (!username || !ip || !sec.isValidFaceDescriptor(descriptor)) {
      return res.status(400).json({ ok: false, error: 'Datos inválidos' });
    }

    await sec.touchIpObservation(callerIp);
    if (await sec.isIpBlocked(callerIp)) {
      return res.status(403).json({ ok: false, error: 'Acceso bloqueado por seguridad. Contacta al administrador.' });
    }

    const userId = await findUserIdByUsername(username);
    if (!userId) return res.status(404).json({ ok: false, error: 'Cuenta no encontrada' });

    /* El ip viaja en el body porque el que llama no tiene token válido
       para que el servidor lo saque de una sesión propia — pero no por
       eso se confía a ciegas: tiene que coincidir con un reemplazo de
       sesión real y reciente de ESTA cuenta, si no cualquiera podría
       mandar a bloquear cualquier IP con solo cambiarlo en la URL. */
    const validReplacement = await sec.wasSessionReplacedByIp(userId, ip);
    if (!validReplacement) {
      return res.status(400).json({ ok: false, error: 'No se encontró un inicio de sesión reciente desde ese IP para esta cuenta' });
    }

    const enrolled = await sec.getFaceEnrollmentCount(userId);
    if (!enrolled) {
      return res.status(409).json({ ok: false, error: 'Esta cuenta no tiene reconocimiento facial registrado — no se puede verificar al titular.' });
    }

    const verified = await sec.verifyOwnFace(userId, descriptor);
    if (!verified) {
      await sec.recordLoginAttempt({ username: 'face-block:' + username, ip: callerIp, success: false, userAgent: req.headers['user-agent'] });
      return res.status(401).json({ ok: false, error: 'El rostro no coincide con el titular de la cuenta' });
    }

    await sec.upsertIpStatus(ip, {
      category: 'bloqueada',
      reason: `Bloqueado por ${username} (verificación facial) tras detectar un inicio de sesión no reconocido`,
      adminId: userId,
      lockedToDst: true,
    });
    await logSecurityEvent({ userId, path: '/api/auth/security/block-replacing-ip', actionType: 'ip_blocked_by_owner', ip: callerIp, statusCode: 200 });

    return res.json({ ok: true });
  } catch (err) {
    console.error('[AUTH] block-replacing-ip error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  }
});

/* ============================================================
   GET /api/auth/me
   Devuelve info del usuario autenticado, incluyendo qué módulos
   tiene autorizados (dato calculado por el servidor, nunca por el
   cliente) — login/modulo.html y el chequeo de cada panel lo usan.
   ============================================================ */
router.get('/me', requireAuth, async (req, res) => {
  const [cargo, authorized_modules, info, ses] = await Promise.all([
    getEmployeeCargo(req.user.username).catch(() => null),
    getAuthorizedModules(req.user.username, req.user.nivel_acceso, req.user.id).catch(() => []),
    infoCargo(req.user.username).catch(() => null),
    pool.query('SELECT metodo FROM sesiones WHERE id = $1', [req.user.sessionId]).catch(() => ({ rows: [] })),
  ]);
  // auth_method = 'passkey' → el hub no pide el 2FA para entrar a los módulos
  const auth_method = ses.rows[0]?.metodo || 'password';
  const [nombre] = (req.user.nombre || '').trim().split(/\s+/);
  const [apellido, segundoApellido] = (req.user.apellidos || '').trim().split(/\s+/);
  const perfilModulo = {
    nombre: info?.nombre || nombre,
    apellido: info?.apellido || apellido,
    segundoApellido: info?.apellido ? info.segundoApellido || null : segundoApellido || null,
    puesto: info?.subcargo || null,
    area: info?.areaTrabajo || null,
  };
  return res.json({ ok: true, user: { ...req.user, cargo, authorized_modules, nivel_cargo: info?.nivel || null, subcargo: info?.subcargo || null, auth_method, perfilModulo } });
});

module.exports = router;
