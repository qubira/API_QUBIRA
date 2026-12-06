'use strict';

/* ============================================================
   Calendario Corporativo — fuente central de reuniones para RR.HH.,
   ADG, TI y Soporte. Cada panel tiene su propia vista/filtros, pero
   la disponibilidad de un participante se valida SIEMPRE contra
   todas las áreas (no solo la que está viendo el usuario).

   Privacidad: el contenido de una reunión (título, motivo, descripción,
   participantes) solo se devuelve completo a quien sea de la misma área,
   participante interno de esa reunión específica, o tenga
   nivel_acceso >= 100. Cualquier otro visor solo recibe "ocupado" + el
   horario + el área — nunca el contenido.
   ============================================================ */

const express          = require('express');
const crypto           = require('crypto');
const multer           = require('multer');
const { pool }         = require('../db');
const cloudinary       = require('../config/cloudinary');
const { requireAuth }  = require('../middleware/auth');
const { getEmployeeArea, canonArea, sqlCanonArea } = require('../lib/employeeArea');
const { requireModuleAccess } = require('../lib/moduleAccess');
const ti                = require('./ti'); // reutiliza canAccessProject (misma regla de acceso a proyectos TI/ADG)

const router = express.Router();
router.use(requireAuth);

const uploadMeetingImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('El archivo debe ser una imagen'));
    cb(null, true);
  },
});

/* Sube la imagen antes de crear/editar la reunión — el formulario
   manda el archivo acá primero, guarda la URL que devuelve, y la
   incluye en el POST/PUT normal de /meetings (mismo patrón que la
   foto de perfil en RRHH). */
router.post('/meetings/image', (req, res) => {
  uploadMeetingImage.single('image')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Error al procesar la imagen' });
    try {
      if (!req.file) return res.status(400).json({ error: 'Debes adjuntar una imagen' });
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { resource_type: 'image', folder: 'qubira/calendar/meetings' },
          (e, r) => (e ? reject(e) : resolve(r))
        );
        stream.end(req.file.buffer);
      });
      res.json({ url: result.secure_url });
    } catch (cloudErr) {
      console.error('[CALENDAR] Error subiendo imagen a Cloudinary:', cloudErr.message);
      res.status(502).json({ error: 'No se pudo subir la imagen' });
    }
  });
});

function uid() { return crypto.randomUUID(); }
function isPrivileged(req) { return req.user.nivel_acceso >= 100; }

/* ============================================================
   Esquema — se crea solo si no existe
   ============================================================ */
let ready = null;
function ensureSchema() {
  if (!ready) {
    ready = pool.query(`
      CREATE SCHEMA IF NOT EXISTS calendar;
      CREATE EXTENSION IF NOT EXISTS btree_gist;

      CREATE TABLE IF NOT EXISTS calendar.meetings (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, motivo TEXT,
        meeting_date DATE NOT NULL, start_time TIME NOT NULL, end_time TIME NOT NULL,
        area TEXT NOT NULL, meeting_type TEXT,
        project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'scheduled',
        created_by INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS location TEXT;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS image_url TEXT;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS modality TEXT NOT NULL DEFAULT 'presencial';
      CREATE INDEX IF NOT EXISTS calendar_meetings_area_date_idx ON calendar.meetings(area, meeting_date);
      CREATE INDEX IF NOT EXISTS calendar_meetings_project_idx ON calendar.meetings(project_id);
      -- Una reunión puede tratar varios proyectos (revisiones, auditorías, comités)
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS related_project_ids TEXT[] NOT NULL DEFAULT '{}';
      CREATE INDEX IF NOT EXISTS calendar_meetings_related_projects_idx ON calendar.meetings USING GIN (related_project_ids);

      CREATE TABLE IF NOT EXISTS calendar.meeting_participants (
        id TEXT PRIMARY KEY, meeting_id TEXT REFERENCES calendar.meetings(id) ON DELETE CASCADE,
        participant_type TEXT NOT NULL DEFAULT 'internal',
        user_id INTEGER, role TEXT,
        external_name TEXT, external_kind TEXT,
        time_range TSRANGE
      );
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS modality TEXT NOT NULL DEFAULT 'presencial';
      CREATE INDEX IF NOT EXISTS calendar_participants_user_idx ON calendar.meeting_participants(user_id);
      CREATE INDEX IF NOT EXISTS calendar_participants_meeting_idx ON calendar.meeting_participants(meeting_id);

      /* El choque de horario solo se bloquea a nivel de base de datos
         cuando AMBAS reuniones son presenciales — una persona sí puede
         estar anotada en una presencial y una virtual (o dos virtuales)
         que se crucen en horario, eso se permite y solo se advierte en
         el frontend. modality se denormaliza en meeting_participants
         (copiado de la reunión al guardar) porque un EXCLUDE no puede
         mirar otra tabla. */
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_no_double_booking') THEN
          ALTER TABLE calendar.meeting_participants DROP CONSTRAINT calendar_no_double_booking;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_no_double_booking_presencial') THEN
          ALTER TABLE calendar.meeting_participants
            ADD CONSTRAINT calendar_no_double_booking_presencial
            EXCLUDE USING gist (user_id WITH =, time_range WITH &&) WHERE (modality = 'presencial');
        END IF;
      END $$;

      /* Gestión de la actividad (Mi agenda): confirmación, asistencia, resultado,
         reprogramación por consenso y bitácora inmutable (ISO 27001 A.8.15 / 31000). */
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS rsvp TEXT;
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS rsvp_motivo TEXT;
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS rsvp_en TIMESTAMPTZ;
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS asistencia TEXT;
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS asistencia_nota TEXT;
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS asistencia_por INTEGER;
      ALTER TABLE calendar.meeting_participants ADD COLUMN IF NOT EXISTS asistencia_en TIMESTAMPTZ;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS resultado TEXT;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS resultado_motivo TEXT;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS resultado_por INTEGER;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS resultado_en TIMESTAMPTZ;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS reprogramaciones INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS fecha_original DATE;
      ALTER TABLE calendar.meetings ADD COLUMN IF NOT EXISTS inicio_original TIME;
      CREATE TABLE IF NOT EXISTS calendar.reprogramaciones (
        id BIGSERIAL PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES calendar.meetings(id) ON DELETE CASCADE,
        propuesto_por INTEGER NOT NULL,
        fecha DATE NOT NULL, inicio TIME NOT NULL, fin TIME NOT NULL,
        fecha_anterior DATE, inicio_anterior TIME, fin_anterior TIME,
        motivo TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendiente',
        creado TIMESTAMPTZ NOT NULL DEFAULT now(), resuelto TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS calendar_reprog_meeting_idx ON calendar.reprogramaciones(meeting_id, estado);
      CREATE UNIQUE INDEX IF NOT EXISTS calendar_reprog_una_pendiente ON calendar.reprogramaciones(meeting_id) WHERE estado = 'pendiente';
      CREATE TABLE IF NOT EXISTS calendar.reprog_votos (
        reprog_id BIGINT NOT NULL REFERENCES calendar.reprogramaciones(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL, voto TEXT NOT NULL, motivo TEXT,
        en TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (reprog_id, user_id)
      );
      -- Sin FK a propósito: la bitácora sobrevive aunque la reunión se elimine
      CREATE TABLE IF NOT EXISTS calendar.bitacora (
        id BIGSERIAL PRIMARY KEY, meeting_id TEXT NOT NULL, user_id INTEGER,
        accion TEXT NOT NULL, detalle JSONB, creado TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS calendar_bitacora_meeting_idx ON calendar.bitacora(meeting_id, creado DESC);
    `);
  }
  return ready;
}
router.use((req, res, next) => { ensureSchema().then(() => next()).catch(next); });
// Recordatorios 10 y 5 min antes de cada actividad (campana de todos los módulos)
require('../lib/agendaRecordatorios').iniciar(ensureSchema);

/* ============================================================
   Disponibilidad global — misma lógica de solapamiento ya probada
   (con test de concurrencia real) en el Cronograma de proyecto.
   ============================================================ */
async function findScheduleConflicts({ userIds, date, startTime, endTime, excludeMeetingId }) {
  if (!userIds || !userIds.length) return [];
  const { rows } = await pool.query(`
    SELECT mp.user_id, u.nombre AS user_name,
           m.id AS meeting_id, m.title AS meeting_title, m.area, m.created_by, m.modality,
           to_char(m.meeting_date,'YYYY-MM-DD') AS meeting_date, m.start_time, m.end_time
    FROM calendar.meeting_participants mp
    JOIN calendar.meetings m ON m.id = mp.meeting_id
    LEFT JOIN public.usuarios u ON u.id = mp.user_id
    WHERE mp.user_id = ANY($1)
      AND m.status <> 'cancelled'
      AND COALESCE(mp.rsvp, '') <> 'declinado'
      AND m.meeting_date = $2
      AND m.start_time < $3
      AND m.end_time > $4
      AND ($5::text IS NULL OR m.id <> $5)
    ORDER BY m.start_time ASC
  `, [userIds, date, endTime, startTime, excludeMeetingId || null]);
  return rows;
}

/* El detalle de la reunión con la que se choca solo se revela si el que
   está agendando puede ver esa reunión (misma área, la creó él, o es
   privilegiado) — si no, se muestra como "Reunión privada" pero se
   conserva persona/área/horario (lo mínimo para que sirva la alerta).

   Modalidad: si ambas reuniones son presenciales, el cruce es "hard"
   (bloquea guardar). Si una es presencial y la otra virtual, es un
   cruce "soft" (se avisa pero se puede guardar igual). Si ambas son
   virtuales, no se considera cruce — una persona sí puede estar en dos
   reuniones virtuales al mismo tiempo — y se descarta directamente. */
function formatConflicts(rows, ctx, requestModality) {
  return rows
    .filter(r => !(requestModality === 'virtual' && r.modality === 'virtual'))
    .map(r => {
      const canSeeDetail = ctx.privileged
        || (ctx.viewerArea && r.area && ctx.viewerArea === String(r.area).toUpperCase())
        || String(r.created_by) === String(ctx.viewerId)
        || String(r.user_id) === String(ctx.viewerId); // el que choca es el propio visor -> ya está invitado, ve el nombre real
      return {
        user_id: r.user_id, user_name: r.user_name,
        meeting_id: r.meeting_id,
        meeting_name: canSeeDetail ? r.meeting_title : 'Reunión privada',
        area: r.area, modality: r.modality,
        hard: requestModality === 'presencial' && r.modality === 'presencial',
        date: r.meeting_date, start_time: r.start_time, end_time: r.end_time,
      };
    });
}

function applyVisibility(m, canSeeDetail) {
  if (canSeeDetail) return { ...m, visibility: 'full' };
  return {
    id: m.id, title: 'Ocupado', description: null, motivo: null, meeting_type: null, location: null, image_url: null,
    meeting_date: m.meeting_date, start_time: m.start_time, end_time: m.end_time,
    area: m.area, status: m.status, project_id: null, modality: m.modality,
    created_by: null, created_by_name: null, participants: [],
    visibility: 'busy_only',
  };
}

async function canManageMeeting(req, meeting) {
  if (meeting.project_id) return ti.helpers.canAccessProject(req, meeting.project_id);
  if (isPrivileged(req)) return true;
  if (String(meeting.created_by) === String(req.user.id)) return true;
  const myArea = await getEmployeeArea(req.user.username);
  return !!(myArea && meeting.area && myArea === String(meeting.area).toUpperCase());
}

/* ============================================================
   Directorio — buscar personas de cualquier área por nombre/apellido/
   cargo/área. Cualquier usuario autenticado puede consultarlo (mismo
   criterio que /api/ti/users hoy).
   ============================================================ */
router.get('/directory', async (req, res) => {
  try {
    const { q, area } = req.query;
    const params = []; let where = "WHERE u.estado='activo'";
    if (q) {
      params.push(`%${q}%`);
      const n = params.length;
      where += ` AND (u.nombre ILIKE $${n} OR u.apellidos ILIKE $${n} OR COALESCE(sc.nombre, cg.nombre, e.cargo) ILIKE $${n})`;
    }
    if (area) { const a = canonArea(area); params.push(a); where += ` AND ${sqlCanonArea('c.nombre')} = $${params.length}`; }
    const { rows } = await pool.query(`
      SELECT u.id AS user_id, u.nombre, u.apellidos, COALESCE(sc.nombre, cg.nombre, e.cargo) AS cargo, c.nombre AS area
      FROM public.usuarios u
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      LEFT JOIN rrhh.catalogos sc ON sc.id = e.subcargo_id
      LEFT JOIN rrhh.catalogos cg ON cg.id = e.cargo_id
      ${where}
      ORDER BY u.nombre ASC LIMIT 50
    `, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Disponibilidad de un equipo (p. ej. OTI = área TI) en un rango de
   fechas: integrantes activos del área + sus bloques ocupados según
   CUALQUIER reunión del calendario corporativo (de cualquier área).
   Lo usa Comercial al proponer el inicio de sprints para no cruzarse
   con la agenda de OTI. El contenido de cada reunión solo se revela a
   quien ya podría verlo (misma área, participante/creador, o
   privilegiado); al resto se le muestra "Reunión privada".
   ============================================================ */
router.get('/team-availability', async (req, res) => {
  try {
    const area = canonArea(req.query.area || 'TI');
    const { from, to } = req.query;
    const fechaValida = f => /^\d{4}-\d{2}-\d{2}$/.test(String(f || ''));
    if (!fechaValida(from) || !fechaValida(to) || to < from) {
      return res.status(400).json({ error: 'Rango de fechas inválido (from/to en formato YYYY-MM-DD)' });
    }
    if ((new Date(to) - new Date(from)) / 86400000 > 62) {
      return res.status(400).json({ error: 'El rango máximo es de 62 días' });
    }

    const { rows: members } = await pool.query(`
      SELECT u.id AS user_id, u.nombre, u.apellidos, COALESCE(sc.nombre, cg.nombre, e.cargo) AS cargo
      FROM public.usuarios u
      JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      LEFT JOIN rrhh.catalogos sc ON sc.id = e.subcargo_id
      LEFT JOIN rrhh.catalogos cg ON cg.id = e.cargo_id
      WHERE u.estado = 'activo' AND ${sqlCanonArea('c.nombre')} = $1
      ORDER BY u.nombre ASC
    `, [area]);
    if (!members.length) return res.json({ area, from, to, members: [], busy: [], generated_at: new Date().toISOString() });

    const { rows } = await pool.query(`
      SELECT mp.user_id, m.id AS meeting_id, m.title, m.area, m.modality, m.created_by,
             to_char(m.meeting_date,'YYYY-MM-DD') AS date,
             to_char(m.start_time,'HH24:MI') AS start_time, to_char(m.end_time,'HH24:MI') AS end_time
      FROM calendar.meeting_participants mp
      JOIN calendar.meetings m ON m.id = mp.meeting_id
      WHERE mp.participant_type = 'internal'
        AND mp.user_id = ANY($1)
        AND m.status <> 'cancelled'
        AND m.meeting_date BETWEEN $2 AND $3
      ORDER BY m.meeting_date, m.start_time
    `, [members.map(m => m.user_id), from, to]);

    const viewerArea = await getEmployeeArea(req.user.username);
    const privileged = isPrivileged(req);
    const ids = [...new Set(rows.map(r => r.meeting_id))];
    let misReuniones = new Set();
    if (ids.length) {
      const { rows: mine } = await pool.query(
        "SELECT meeting_id FROM calendar.meeting_participants WHERE user_id=$1 AND participant_type='internal' AND meeting_id = ANY($2)",
        [req.user.id, ids]
      );
      misReuniones = new Set(mine.map(r => r.meeting_id));
    }

    const busy = rows.map(r => {
      const canSeeDetail = privileged
        || (viewerArea && r.area && viewerArea === String(r.area).toUpperCase())
        || String(r.created_by) === String(req.user.id)
        || misReuniones.has(r.meeting_id);
      return {
        // meeting_id: al editar una reunión, el panel no la cuenta como ocupación propia
        meeting_id: r.meeting_id,
        user_id: r.user_id, date: r.date, start_time: r.start_time, end_time: r.end_time,
        area: r.area, modality: r.modality,
        title: canSeeDetail ? r.title : 'Reunión privada',
      };
    });

    res.json({ area, from, to, members, busy, generated_at: new Date().toISOString() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Plan de proyecto → reuniones en la agenda de un equipo (OTI).
   Comercial, al guardar una proforma, envía el inicio y cada entregable
   (sprint) con su hora y los integrantes de OTI elegidos. Se crean como
   reuniones del área del equipo (TI) para que aparezcan en
   "Calendario — OTI" y en "Mi agenda" de cada participante.
   Solo cuentas con acceso a Comercial/ODN/ADG (o privilegiadas).
   ============================================================ */
const HORA_RE = /^\d{2}:\d{2}$/;
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

router.post('/team-plan', requireModuleAccess('COMERCIAL', 'ODN', 'ADG', 'GG'), async (req, res) => {
  try {
    const area = canonArea(req.body.area || 'TI');
    const modality = req.body.modality === 'presencial' ? 'presencial' : 'virtual';
    const origen = String(req.body.origen || '').slice(0, 120);
    const proyecto = String(req.body.proyecto || '').slice(0, 160);
    const resumen = String(req.body.resumen || '').slice(0, 2000);
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ error: 'No hay reuniones para agendar' });
    if (items.length > 40) return res.status(400).json({ error: 'Máximo 40 reuniones por plan' });

    for (const it of items) {
      if (!FECHA_RE.test(it.fecha || '') || !HORA_RE.test(it.hora_inicio || '') || !HORA_RE.test(it.hora_fin || '') || it.hora_fin <= it.hora_inicio) {
        return res.status(400).json({ error: 'Fecha u hora inválida en el plan' });
      }
      if (!Array.isArray(it.participantes) || !it.participantes.length) {
        return res.status(400).json({ error: `Elige al menos un integrante de ${area} para la reunión del ${it.fecha}` });
      }
    }

    // Los participantes deben ser integrantes activos del área destino
    const todos = [...new Set(items.flatMap(it => it.participantes.map(Number)))];
    const { rows: validos } = await pool.query(`
      SELECT u.id FROM public.usuarios u
      JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      WHERE u.estado = 'activo' AND ${sqlCanonArea('c.nombre')} = $1 AND u.id = ANY($2)
    `, [area, todos]);
    if (validos.length !== todos.length) {
      return res.status(400).json({ error: `Algún participante no es un integrante activo de ${area}` });
    }

    // Cruces de horario (mismo criterio que al crear una reunión)
    const viewerArea = await getEmployeeArea(req.user.username);
    const ctx = { viewerArea, viewerId: req.user.id, privileged: isPrivileged(req) };
    const conflictos = [];
    for (const it of items) {
      const rows = await findScheduleConflicts({ userIds: it.participantes.map(Number), date: it.fecha, startTime: it.hora_inicio, endTime: it.hora_fin });
      conflictos.push(...formatConflicts(rows, ctx, modality));
    }
    if (conflictos.some(c => c.hard)) {
      return res.status(409).json({ error: 'Existen cruces de horario con reuniones presenciales', conflicts: conflictos });
    }

    const client = await pool.connect();
    const creadas = [];
    try {
      await client.query('BEGIN');
      for (const it of items) {
        const id = uid();
        const esInicio = it.tipo === 'inicio';
        const etiqueta = esInicio ? 'Inicio del proyecto' : `Entrega Sprint ${Number(it.numero) || ''}${it.final ? ' (entrega final)' : ''}`.trim();
        const title = `${etiqueta}${proyecto ? ' — ' + proyecto : ''}`.slice(0, 200);
        await client.query(`
          INSERT INTO calendar.meetings (id,title,description,motivo,modality,meeting_date,start_time,end_time,area,meeting_type,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [id, title, resumen || null, origen ? `Plan de ${origen} (Comercial)` : 'Plan de proyecto (Comercial)', modality,
           it.fecha, it.hora_inicio, it.hora_fin, area, esInicio ? 'Planificación' : 'Revisión', req.user.id]
        );
        for (const uidPart of it.participantes.map(Number)) {
          await client.query(`
            INSERT INTO calendar.meeting_participants (id, meeting_id, participant_type, user_id, role, time_range, modality)
            VALUES ($1,$2,'internal',$3,$4, tsrange(($5::date + $6::time)::timestamp, ($5::date + $7::time)::timestamp, '[)'), $8)`,
            [uid(), id, uidPart, esInicio ? 'Equipo de inicio' : 'Equipo de entrega', it.fecha, it.hora_inicio, it.hora_fin, modality]
          );
        }
        creadas.push({ id, fecha: it.fecha, hora_inicio: it.hora_inicio, title, participantes: it.participantes.map(Number) });
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      if (e.code === '23P01') {
        return res.status(409).json({ error: 'Un integrante quedó ocupado en ese horario justo ahora. Revisa la agenda e intenta de nuevo.' });
      }
      throw e;
    } finally { client.release(); }

    for (const c of creadas) invitar(c.id, c.participantes, req);
    res.status(201).json({ created: creadas.map(({ participantes, ...c }) => c), warnings: conflictos });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Reuniones
   ============================================================ */
router.get('/meetings', async (req, res) => {
  try {
    const { area, mine, project_id, participant_id, date_from, date_to, status } = req.query;
    const viewerArea = await getEmployeeArea(req.user.username);
    const privileged = isPrivileged(req);

    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND (m.project_id=$${params.length} OR $${params.length} = ANY(m.related_project_ids))`; }
    if (mine === 'true') {
      params.push(req.user.id);
      where += ` AND (EXISTS (SELECT 1 FROM calendar.meeting_participants mp WHERE mp.meeting_id=m.id AND mp.user_id=$${params.length} AND mp.participant_type='internal') OR m.created_by=$${params.length})`;
    } else if (!project_id) {
      if (area === 'ALL') {
        if (!privileged) return res.status(403).json({ error: 'No tienes permiso para ver todas las áreas' });
      } else if (area) {
        params.push(area.toUpperCase()); where += ` AND upper(m.area)=$${params.length}`;
      } else {
        if (!viewerArea) return res.json([]);
        params.push(viewerArea); where += ` AND upper(m.area)=$${params.length}`;
      }
    }
    if (participant_id) {
      params.push(participant_id);
      where += ` AND EXISTS (SELECT 1 FROM calendar.meeting_participants mp2 WHERE mp2.meeting_id=m.id AND mp2.user_id=$${params.length})`;
    }
    if (date_from) { params.push(date_from); where += ` AND m.meeting_date >= $${params.length}`; }
    if (date_to)   { params.push(date_to);   where += ` AND m.meeting_date <= $${params.length}`; }
    if (status)    { params.push(status);    where += ` AND m.status=$${params.length}`; }

    const { rows: meetings } = await pool.query(`
      SELECT m.id, m.title, m.description, m.motivo, m.location, m.image_url, m.modality, to_char(m.meeting_date,'YYYY-MM-DD') AS meeting_date,
             m.start_time, m.end_time, m.area, m.meeting_type, m.project_id, m.status,
             (SELECT array_agg(DISTINCT x) FROM unnest(array_remove(array_prepend(m.project_id, m.related_project_ids), NULL)) x) AS project_ids,
             m.created_by, u.nombre AS created_by_name, m.created_at, m.updated_at,
             m.resultado, m.resultado_motivo, m.reprogramaciones,
             to_char(m.fecha_original,'YYYY-MM-DD') AS fecha_original, m.inicio_original,
             (now() AT TIME ZONE 'America/Lima') >= (m.meeting_date + m.start_time) AS empezo,
             (now() AT TIME ZONE 'America/Lima') >= (m.meeting_date + m.end_time) AS termino,
             EXISTS (SELECT 1 FROM calendar.reprogramaciones r WHERE r.meeting_id = m.id AND r.estado = 'pendiente'
                     AND (r.fecha + r.inicio) > (now() AT TIME ZONE 'America/Lima')) AS reprog_pendiente
      FROM calendar.meetings m
      LEFT JOIN public.usuarios u ON u.id = m.created_by
      ${where}
      ORDER BY m.meeting_date ASC, m.start_time ASC
    `, params);
    if (!meetings.length) return res.json([]);

    const ids = meetings.map(m => m.id);
    const { rows: participants } = await pool.query(`
      SELECT mp.meeting_id, mp.user_id, mp.role, mp.participant_type, mp.external_name, mp.external_kind,
             mp.rsvp, mp.rsvp_motivo, mp.asistencia,
             u.nombre AS user_name, c.nombre AS user_area, COALESCE(sc.nombre, cg.nombre, e.cargo) AS user_cargo
      FROM calendar.meeting_participants mp
      LEFT JOIN public.usuarios u ON u.id = mp.user_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      LEFT JOIN rrhh.catalogos sc ON sc.id = e.subcargo_id
      LEFT JOIN rrhh.catalogos cg ON cg.id = e.cargo_id
      WHERE mp.meeting_id = ANY($1)
    `, [ids]);
    const byMeeting = {};
    participants.forEach(p => { (byMeeting[p.meeting_id] ||= []).push(p); });

    const { rows: myParticipations } = await pool.query(
      "SELECT meeting_id FROM calendar.meeting_participants WHERE user_id=$1 AND participant_type='internal' AND meeting_id = ANY($2)",
      [req.user.id, ids]
    );
    const myMeetingIds = new Set(myParticipations.map(r => r.meeting_id));

    const result = [];
    for (const m of meetings) {
      m.participants = byMeeting[m.id] || [];
      // Las reuniones ligadas a un proyecto TI/ADG heredan la misma regla de
      // acceso que ya rige documentos/contratos/tecnologías de ese proyecto
      // (responsable, equipo Scrum, o ADG/privilegiado) — no la regla de área,
      // que dejaría a alguien de ADG viendo "Ocupado" en un proyecto al que sí
      // tiene acceso.
      const canSeeDetail = m.project_id
        ? await ti.helpers.canAccessProject(req, m.project_id)
        : (privileged || (viewerArea && m.area && viewerArea === String(m.area).toUpperCase()) || myMeetingIds.has(m.id));
      result.push(applyVisibility(ocultarLugar(m, req.user.id), canSeeDetail));
    }
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/meetings/:id', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT m.id, m.title, m.description, m.motivo, m.location, m.image_url, m.modality, to_char(m.meeting_date,'YYYY-MM-DD') AS meeting_date,
             m.start_time, m.end_time, m.area, m.meeting_type, m.project_id, m.status,
             (SELECT array_agg(DISTINCT x) FROM unnest(array_remove(array_prepend(m.project_id, m.related_project_ids), NULL)) x) AS project_ids,
             m.created_by, u.nombre AS created_by_name, m.created_at, m.updated_at
      FROM calendar.meetings m LEFT JOIN public.usuarios u ON u.id = m.created_by
      WHERE m.id=$1`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'No encontrado' });
    const m = rows[0];

    const { rows: participants } = await pool.query(`
      SELECT mp.meeting_id, mp.user_id, mp.role, mp.participant_type, mp.external_name, mp.external_kind,
             mp.rsvp, mp.rsvp_motivo, mp.asistencia,
             u.nombre AS user_name, c.nombre AS user_area, COALESCE(sc.nombre, cg.nombre, e.cargo) AS user_cargo
      FROM calendar.meeting_participants mp
      LEFT JOIN public.usuarios u ON u.id = mp.user_id
      LEFT JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
      LEFT JOIN rrhh.catalogos sc ON sc.id = e.subcargo_id
      LEFT JOIN rrhh.catalogos cg ON cg.id = e.cargo_id
      WHERE mp.meeting_id = $1`, [req.params.id]);
    m.participants = participants;

    const myArea = await getEmployeeArea(req.user.username);
    const privileged = isPrivileged(req);
    const amParticipant = participants.some(p => p.participant_type === 'internal' && String(p.user_id) === String(req.user.id));
    const canSeeDetail = m.project_id
      ? await ti.helpers.canAccessProject(req, m.project_id)
      : (privileged || (myArea && m.area && myArea === String(m.area).toUpperCase()) || amParticipant);
    res.json(applyVisibility(ocultarLugar(m, req.user.id), canSeeDetail));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/check-availability', async (req, res) => {
  try {
    const { date, start_time, end_time, participant_ids, exclude_meeting_id, modality } = req.body;
    if (!date || !start_time || !end_time || !Array.isArray(participant_ids) || !participant_ids.length || end_time <= start_time) {
      return res.json({ conflicts: [] });
    }
    const viewerArea = await getEmployeeArea(req.user.username);
    const privileged = isPrivileged(req);
    const rows = await findScheduleConflicts({
      userIds: participant_ids, date, startTime: start_time, endTime: end_time, excludeMeetingId: exclude_meeting_id,
    });
    res.json({ conflicts: formatConflicts(rows, { viewerArea, viewerId: req.user.id, privileged }, modality || 'presencial') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

async function validateAndBuildMeeting(req, { requireProjectAccess }) {
  const { title, date, start_time, end_time, motivo, description, meeting_type, location, image_url, modality,
          participants, external_participants, project_id, project_ids, area: bodyArea } = req.body;

  if (!title || !date || !start_time || !end_time) {
    return { error: [400, 'Nombre, fecha, hora de inicio y hora de fin son requeridos'] };
  }
  if (end_time <= start_time) {
    return { error: [400, 'La hora de fin debe ser posterior a la hora de inicio'] };
  }
  if (modality && !['presencial', 'virtual'].includes(modality)) {
    return { error: [400, 'Modalidad inválida'] };
  }

  if (project_id && requireProjectAccess) {
    if (!(await ti.helpers.canAccessProject(req, project_id))) {
      return { error: [403, 'No tienes acceso a este proyecto'] };
    }
  }
  // Proyectos relacionados: solo los que existen y a los que se tiene acceso
  const relatedIds = [...new Set((Array.isArray(project_ids) ? project_ids : []).map(x => String(x || '').trim()).filter(Boolean))].slice(0, 20);
  if (relatedIds.length) {
    const { rows: existentes } = await pool.query('SELECT id FROM ti.projects WHERE id = ANY($1)', [relatedIds]);
    if (existentes.length !== relatedIds.length) return { error: [400, 'Uno de los proyectos relacionados no existe'] };
    const yaTenia = new Set(req._proyectosPrevios || []);
    for (const pid of relatedIds) {
      if (yaTenia.has(pid)) continue;
      if (!(await ti.helpers.canAccessProject(req, pid))) return { error: [403, 'No tienes acceso a uno de los proyectos relacionados'] };
    }
  }

  const myArea = await getEmployeeArea(req.user.username);
  const privileged = isPrivileged(req);
  if (!myArea && !privileged) {
    return { error: [400, 'Tu cuenta no tiene un área asignada; contacta a RR.HH.'] };
  }
  const area = (privileged && bodyArea) ? String(bodyArea).toUpperCase() : (myArea || String(bodyArea || '').toUpperCase());

  const internalList = Array.isArray(participants) ? participants : [];
  const externalList = Array.isArray(external_participants) ? external_participants : [];
  if (!internalList.length && !externalList.length) {
    return { error: [400, 'Selecciona al menos un participante'] };
  }
  const ids = internalList.map(p => p.user_id);
  if (new Set(ids).size !== ids.length) {
    return { error: [400, 'Hay participantes duplicados'] };
  }
  if (ids.length) {
    const { rows: validUsers } = await pool.query("SELECT id FROM public.usuarios WHERE id = ANY($1) AND estado='activo'", [ids]);
    if (validUsers.length !== ids.length) {
      return { error: [400, 'Uno de los participantes no existe o está inactivo'] };
    }
  }
  for (const ext of externalList) {
    if (!ext.name || !ext.kind) return { error: [400, 'Cada participante externo requiere nombre y tipo'] };
  }

  return {
    fields: { title, date, start_time, end_time, motivo: motivo || null, description: description || null,
              meeting_type: meeting_type || null, location: location || null, image_url: image_url || null,
              modality: modality || 'presencial', project_id: project_id || null, area,
              related_project_ids: relatedIds },
    internalList, externalList, myArea, privileged,
  };
}

router.post('/meetings', async (req, res) => {
  try {
    if (!req.body.project_id && Array.isArray(req.body.project_ids) && req.body.project_ids.length) req.body.project_id = req.body.project_ids[0];
    const v = await validateAndBuildMeeting(req, { requireProjectAccess: true });
    if (v.error) return res.status(v.error[0]).json({ error: v.error[1] });
    const { fields, internalList, externalList, myArea, privileged } = v;
    const ids = internalList.map(p => p.user_id);

    if (ids.length) {
      const rows = await findScheduleConflicts({ userIds: ids, date: fields.date, startTime: fields.start_time, endTime: fields.end_time });
      const conflicts = formatConflicts(rows, { viewerArea: myArea, viewerId: req.user.id, privileged }, fields.modality);
      if (conflicts.some(c => c.hard)) return res.status(409).json({ error: 'Existen conflictos de horario', conflicts });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const id = uid();
      await client.query(`
        INSERT INTO calendar.meetings (id,title,description,motivo,location,image_url,modality,meeting_date,start_time,end_time,area,meeting_type,project_id,created_by,related_project_ids)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [id, fields.title, fields.description, fields.motivo, fields.location, fields.image_url, fields.modality, fields.date, fields.start_time, fields.end_time,
         fields.area, fields.meeting_type, fields.project_id, req.user.id, fields.related_project_ids.filter(x => x !== fields.project_id)]
      );
      for (const p of internalList) {
        const soyYo = String(p.user_id) === String(req.user.id);
        await client.query(`
          INSERT INTO calendar.meeting_participants (id, meeting_id, participant_type, user_id, role, time_range, modality, rsvp, rsvp_en)
          VALUES ($1,$2,'internal',$3,$4, tsrange(($5::date + $6::time)::timestamp, ($5::date + $7::time)::timestamp, '[)'), $8, $9, CASE WHEN $9::text IS NULL THEN NULL ELSE now() END)`,
          [uid(), id, p.user_id, p.role || null, fields.date, fields.start_time, fields.end_time, fields.modality, soyYo ? 'confirmado' : null]
        );
      }
      for (const ext of externalList) {
        await client.query(`
          INSERT INTO calendar.meeting_participants (id, meeting_id, participant_type, external_name, external_kind)
          VALUES ($1,$2,'external',$3,$4)`,
          [uid(), id, ext.name, ext.kind]
        );
      }
      await client.query('COMMIT');
      for (const pid of [...new Set([fields.project_id, ...fields.related_project_ids].filter(Boolean))]) {
        await ti.helpers.logActivity(pid, req.user.id, 'meeting_scheduled',
          `${req.user.nombre || req.user.username} agendó la reunión "${fields.title}" (${fields.date} ${fields.start_time.slice(0,5)}–${fields.end_time.slice(0,5)})`);
      }
      invitar(id, internalList.map(p => p.user_id), req);
      res.status(201).json({ id });
    } catch (e) {
      await client.query('ROLLBACK');
      if (e.code === '23P01') {
        return res.status(409).json({ error: 'Uno de los participantes quedó ocupado en ese horario justo ahora. Intenta de nuevo.' });
      }
      throw e;
    } finally { client.release(); }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/meetings/:id', async (req, res) => {
  try {
    const { rows: oldRows } = await pool.query("SELECT *, to_char(meeting_date,'YYYY-MM-DD') AS fecha_iso FROM calendar.meetings WHERE id=$1", [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'No encontrado' });
    const old = oldRows[0];
    if (!(await canManageMeeting(req, old))) {
      return res.status(403).json({ error: 'No tienes permiso para editar esta reunión' });
    }

    req.body.project_id = old.project_id; // el área/proyecto de origen no se reasigna al editar
    const previos = [old.project_id, ...(old.related_project_ids || [])].filter(Boolean);
    req._proyectosPrevios = previos;
    if (!Array.isArray(req.body.project_ids)) req.body.project_ids = previos; // clientes antiguos: se conservan
    if (old.location && String(old.created_by) !== String(req.user.id)) {
      const { rows: [yoPart] } = await pool.query("SELECT rsvp FROM calendar.meeting_participants WHERE meeting_id=$1 AND participant_type='internal' AND user_id=$2", [req.params.id, req.user.id]);
      if (yoPart && yoPart.rsvp !== 'confirmado') req.body.location = old.location;
    }
    if (req.body.location_oculto) req.body.location = old.location;
    const v = await validateAndBuildMeeting(req, { requireProjectAccess: false });
    if (v.error) return res.status(v.error[0]).json({ error: v.error[1] });
    const { fields, internalList, externalList, myArea, privileged } = v;
    const ids = internalList.map(p => p.user_id);

    const cambiaHorario = fields.date !== old.fecha_iso
      || String(fields.start_time).slice(0, 5) !== String(old.start_time).slice(0, 5)
      || String(fields.end_time).slice(0, 5) !== String(old.end_time).slice(0, 5);
    const { rows: previosPart } = await pool.query(
      "SELECT user_id, rsvp, rsvp_motivo, rsvp_en, asistencia, asistencia_nota, asistencia_por, asistencia_en FROM calendar.meeting_participants WHERE meeting_id=$1 AND participant_type='internal'",
      [req.params.id]);
    if (cambiaHorario) {
      if (old.resultado) return res.status(409).json({ error: 'La actividad ya fue cerrada; su horario no se puede cambiar.' });
      if (previosPart.length >= 2) {
        return res.status(409).json({ error: 'Esta actividad tiene 2 o más participantes: para cambiar la fecha u hora usa «Postergar» en Mi agenda. El cambio se aplica cuando todos aceptan.', codigo: 'REPROGRAMAR_POR_CONSENSO' });
      }
    }
    const previoDe = new Map(previosPart.map(p => [String(p.user_id), p]));

    if (ids.length) {
      const rows = await findScheduleConflicts({
        userIds: ids.filter(u => previoDe.get(String(u))?.rsvp !== 'declinado'), date: fields.date, startTime: fields.start_time, endTime: fields.end_time, excludeMeetingId: req.params.id,
      });
      const conflicts = formatConflicts(rows, { viewerArea: myArea, viewerId: req.user.id, privileged }, fields.modality);
      if (conflicts.some(c => c.hard)) return res.status(409).json({ error: 'Existen conflictos de horario', conflicts });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        UPDATE calendar.meetings SET title=$1, description=$2, motivo=$3, meeting_date=$4, start_time=$5, end_time=$6,
          meeting_type=$7, location=$8, image_url=$9, modality=$10, related_project_ids=$12, updated_at=NOW() WHERE id=$11`,
        [fields.title, fields.description, fields.motivo, fields.date, fields.start_time, fields.end_time, fields.meeting_type, fields.location, fields.image_url, fields.modality, req.params.id,
         fields.related_project_ids.filter(x => x !== fields.project_id)]
      );
      await client.query('DELETE FROM calendar.meeting_participants WHERE meeting_id=$1', [req.params.id]);
      for (const p of internalList) {
        const pr = previoDe.get(String(p.user_id)) || {};
        await client.query(`
          INSERT INTO calendar.meeting_participants (id, meeting_id, participant_type, user_id, role, time_range, modality,
            rsvp, rsvp_motivo, rsvp_en, asistencia, asistencia_nota, asistencia_por, asistencia_en)
          VALUES ($1,$2,'internal',$3,$4,
            CASE WHEN $9::text = 'declinado' THEN NULL ELSE tsrange(($5::date + $6::time)::timestamp, ($5::date + $7::time)::timestamp, '[)') END, $8,
            $9,$10,$11,$12,$13,$14,$15)`,
          [uid(), req.params.id, p.user_id, p.role || null, fields.date, fields.start_time, fields.end_time, fields.modality,
           pr.rsvp || null, pr.rsvp_motivo || null, pr.rsvp_en || null, pr.asistencia || null, pr.asistencia_nota || null, pr.asistencia_por || null, pr.asistencia_en || null]
        );
      }
      for (const ext of externalList) {
        await client.query(`
          INSERT INTO calendar.meeting_participants (id, meeting_id, participant_type, external_name, external_kind)
          VALUES ($1,$2,'external',$3,$4)`,
          [uid(), req.params.id, ext.name, ext.kind]
        );
      }
      await client.query('COMMIT');
      for (const pid of [...new Set([fields.project_id, ...fields.related_project_ids].filter(Boolean))]) {
        await ti.helpers.logActivity(pid, req.user.id, previos.includes(pid) ? 'meeting_updated' : 'meeting_scheduled',
          `${req.user.nombre || req.user.username} ${previos.includes(pid) ? 'editó' : 'vinculó'} la reunión "${fields.title}" (${fields.date} ${fields.start_time.slice(0,5)}–${fields.end_time.slice(0,5)})`);
      }
      invitar(req.params.id, ids.filter(u => !previoDe.has(String(u))), req);
      res.json({ message: 'Actualizado' });
    } catch (e) {
      await client.query('ROLLBACK');
      if (e.code === '23P01') {
        return res.status(409).json({ error: 'Uno de los participantes quedó ocupado en ese horario justo ahora. Intenta de nuevo.' });
      }
      throw e;
    } finally { client.release(); }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/meetings/:id/cancel', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM calendar.meetings WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'No encontrado' });
    if (!(await canManageMeeting(req, rows[0]))) {
      return res.status(403).json({ error: 'No tienes permiso para cancelar esta reunión' });
    }
    await pool.query("UPDATE calendar.meetings SET status='cancelled', updated_at=NOW() WHERE id=$1", [req.params.id]);
    // Se conservan los participantes (registro de quién estaba convocado); solo se libera su horario
    await pool.query('UPDATE calendar.meeting_participants SET time_range = NULL WHERE meeting_id=$1', [req.params.id]);
    await pool.query("UPDATE calendar.reprogramaciones SET estado='retirada', resuelto=now() WHERE meeting_id=$1 AND estado='pendiente'", [req.params.id]);
    await bitacora(req.params.id, req.user.id, 'cancelada', { titulo: rows[0].title });
    cargarActividad(req.params.id).then(m => m && avisar(m, req.user.id, `Actividad cancelada: "${m.title}"`,
      `${req.user.nombre || req.user.username} canceló la actividad del ${fh(m.fecha)} ${hh(m.start_time)}.`, 'agenda_cancelada')).catch(() => {});
    for (const pid of [...new Set([rows[0].project_id, ...(rows[0].related_project_ids || [])].filter(Boolean))]) {
      await ti.helpers.logActivity(pid, req.user.id, 'meeting_cancelled',
        `${req.user.nombre || req.user.username} canceló la reunión "${rows[0].title}"`);
    }
    res.json({ message: 'Cancelada' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/meetings/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM calendar.meetings WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'No encontrado' });
    if (!(await canManageMeeting(req, rows[0]))) {
      return res.status(403).json({ error: 'No tienes permiso para eliminar esta reunión' });
    }
    await pool.query('DELETE FROM calendar.meetings WHERE id=$1', [req.params.id]);
    await bitacora(req.params.id, req.user.id, 'eliminada', { titulo: rows[0].title });
    if (rows[0].project_id) {
      await ti.helpers.logActivity(rows[0].project_id, req.user.id, 'meeting_deleted',
        `${req.user.nombre || req.user.username} eliminó la reunión "${rows[0].title}"`);
    }
    res.json({ message: 'Eliminada' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Link o dirección: un participante interno los ve recién cuando confirma su asistencia
   (quien agenda siempre los ve). Así el acceso a la reunión queda ligado a una confirmación
   registrada (ISO 27001 A.5.15, mínimo privilegio). */
function ocultarLugar(m, viewerId) {
  if (!m.location || String(m.created_by) === String(viewerId)) return m;
  const yo = (m.participants || []).find(p => p.participant_type === 'internal' && String(p.user_id) === String(viewerId));
  return yo && yo.rsvp !== 'confirmado' ? { ...m, location: null, location_oculto: true } : m;
}
/* Solicitud de confirmación a quienes se agregó (no a quien agenda) */
function invitar(meetingId, userIds, req) {
  const ids = [...new Set((userIds || []).map(Number).filter(u => u && String(u) !== String(req.user.id)))];
  if (!ids.length) return;
  N.despues(async () => {
    const { rows: [m] } = await pool.query("SELECT title, to_char(meeting_date,'YYYY-MM-DD') AS fecha, start_time, end_time, modality FROM calendar.meetings WHERE id=$1", [meetingId]);
    if (!m) return 0;
    const { rows: us } = await pool.query('SELECT username FROM public.usuarios WHERE id = ANY($1)', [ids]);
    await bitacora(meetingId, req.user.id, 'invitacion_enviada', { personas: ids.length });
    return N.escribir(us.map(u => u.username), {
      titulo: `📅 Confirma tu asistencia: "${m.title}"`,
      texto: `${req.user.nombre || req.user.username} te agendó para el ${fh(m.fecha)} ${hh(m.start_time)}–${hh(m.end_time)} (${m.modality === 'virtual' ? 'virtual' : 'presencial'}). El ${m.modality === 'virtual' ? 'link' : 'lugar'} se muestra cuando confirmes.`,
      modulo: 'CALENDARIO', tipo: 'agenda_invitacion', referencia: meetingId,
    });
  });
}

/* ============================================================
   Gestión de la actividad (Mi agenda)
   Solo los participantes internos de una actividad pueden:
     · confirmar o declinar su asistencia (con motivo; declinar NO cancela la actividad),
     · cerrarla como «Se realizó» (con lista de asistencia) o «No se realizó» (con motivo),
     · proponer postergarla: con 2 o más participantes se aplica solo cuando TODOS
       los que siguen convocados aceptan; a cada uno le llega una alerta,
     · corregir su propia asistencia (hasta 7 días, con nota).
   Todo queda en calendar.bitacora (no se edita ni se borra).
   ============================================================ */
const N = require('../lib/notificar');
const ASISTENCIA = ['asistio', 'tardanza', 'no_asistio', 'justificada'];
const RESULTADO_STATUS = { realizada: 'completed', no_realizada: 'not_held' };
const fh = d => String(d || '').slice(0, 10).split('-').reverse().join('/');
const hh = t => String(t || '').slice(0, 5);
const HORA = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const NO_PARTE = 'Solo los participantes de esta actividad pueden registrar esta acción.';
const texto = (v, max = 500) => String(v || '').trim().slice(0, max);

async function bitacora(meetingId, userId, accion, detalle, db = pool) {
  try {
    await db.query('INSERT INTO calendar.bitacora (meeting_id, user_id, accion, detalle) VALUES ($1,$2,$3,$4)',
      [meetingId, userId || null, accion, JSON.stringify(detalle || {})]);
  } catch (e) { console.warn('[AGENDA bitácora]', e.message); }
}

async function cargarActividad(id) {
  const { rows: [m] } = await pool.query(`
    SELECT m.*, to_char(m.meeting_date,'YYYY-MM-DD') AS fecha, to_char(m.fecha_original,'YYYY-MM-DD') AS fecha_orig,
           cu.username AS creador_username, cu.nombre AS creador_nombre, ru.nombre AS resultado_por_nombre,
           (now() AT TIME ZONE 'America/Lima') >= (m.meeting_date + m.start_time) AS empezo,
           (now() AT TIME ZONE 'America/Lima') >= (m.meeting_date + m.end_time) AS termino,
           ((now() AT TIME ZONE 'America/Lima')::date - m.meeting_date) AS dias_desde
    FROM calendar.meetings m
    LEFT JOIN public.usuarios cu ON cu.id = m.created_by
    LEFT JOIN public.usuarios ru ON ru.id = m.resultado_por
    WHERE m.id = $1`, [id]);
  if (!m) return null;
  const { rows: parts } = await pool.query(`
    SELECT mp.id, mp.participant_type, mp.user_id, mp.external_name, mp.external_kind,
           mp.rsvp, mp.rsvp_motivo, mp.rsvp_en, mp.asistencia, mp.asistencia_nota, mp.asistencia_en,
           u.nombre AS user_name, u.username, pa.nombre AS asistencia_por_nombre
    FROM calendar.meeting_participants mp
    LEFT JOIN public.usuarios u ON u.id = mp.user_id
    LEFT JOIN public.usuarios pa ON pa.id = mp.asistencia_por
    WHERE mp.meeting_id = $1
    ORDER BY mp.participant_type DESC, u.nombre NULLS LAST, mp.external_name`, [id]);
  m.parts = parts;
  m.internos = parts.filter(p => p.participant_type === 'internal' && p.user_id);
  return m;
}
const esParte = (m, req) => m.internos.find(p => String(p.user_id) === String(req.user.id));
const votantesDe = m => m.internos.filter(p => p.rsvp !== 'declinado');
const nombreYo = req => req.user.nombre || req.user.username;
/* Alerta a los participantes internos (menos quien actúa) por la campana */
function avisar(m, excluirId, titulo, cuerpo, tipo, soloA) {
  const lista = (soloA || m.internos).filter(p => String(p.user_id) !== String(excluirId)).map(p => p.username);
  N.aUsuarios(lista, { titulo, texto: cuerpo, modulo: 'CALENDARIO', tipo, referencia: m.id });
}
async function expirarPropuestas(meetingId) {
  await pool.query(`UPDATE calendar.reprogramaciones SET estado='vencida', resuelto=now()
    WHERE estado='pendiente' AND ($1::text IS NULL OR meeting_id=$1) AND (fecha + inicio) <= (now() AT TIME ZONE 'America/Lima')`, [meetingId || null]);
}
async function propuestaPendiente(meetingId) {
  const { rows: [r] } = await pool.query(`SELECT r.*, to_char(r.fecha,'YYYY-MM-DD') AS fecha_iso, to_char(r.fecha_anterior,'YYYY-MM-DD') AS fecha_anterior_iso
    FROM calendar.reprogramaciones r WHERE r.meeting_id=$1 AND r.estado='pendiente'`, [meetingId]);
  return r || null;
}
async function puedeVer(req, m) {
  if (esParte(m, req)) return true;
  if (m.project_id) return ti.helpers.canAccessProject(req, m.project_id);
  if (isPrivileged(req) || String(m.created_by) === String(req.user.id)) return true;
  const area = await getEmployeeArea(req.user.username);
  return !!(area && m.area && area === String(m.area).toUpperCase());
}
const abierta = m => m.status !== 'cancelled' && !m.resultado;

/* Aplica la reprogramación cuando todos los convocados aceptaron */
async function evaluarPropuesta(meetingId, actorId) {
  const r = await propuestaPendiente(meetingId);
  if (!r) return { estado: 'sin_propuesta' };
  const m = await cargarActividad(meetingId);
  const { rows: votos } = await pool.query('SELECT user_id, voto FROM calendar.reprog_votos WHERE reprog_id=$1', [r.id]);
  const aceptan = new Set(votos.filter(v => v.voto === 'acepta').map(v => String(v.user_id)));
  const faltan = votantesDe(m).filter(p => !aceptan.has(String(p.user_id)));
  if (faltan.length) return { estado: 'pendiente', faltan: faltan.map(p => p.user_name) };

  const votantes = votantesDe(m).map(p => p.user_id);
  const conflictos = formatConflicts(await findScheduleConflicts({ userIds: votantes, date: r.fecha_iso, startTime: r.inicio, endTime: r.fin, excludeMeetingId: meetingId }),
    { viewerArea: null, viewerId: actorId, privileged: true }, m.modality).filter(c => c.hard);
  const marcarConflicto = async () => {
    await pool.query("UPDATE calendar.reprogramaciones SET estado='conflicto', resuelto=now() WHERE id=$1", [r.id]);
    await bitacora(meetingId, actorId, 'reprogramacion_conflicto', { fecha: r.fecha_iso, inicio: hh(r.inicio), fin: hh(r.fin) });
    avisar(m, null, `Reprogramación sin aplicar: "${m.title}"`,
      `Todos aceptaron pasarla al ${fh(r.fecha_iso)} ${hh(r.inicio)}, pero alguien ya tiene otra actividad presencial a esa hora. Propongan otra fecha.`, 'agenda_reprog');
    return { estado: 'conflicto', conflictos };
  };
  if (conflictos.length) return marcarConflicto();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE calendar.meetings SET
        fecha_original = COALESCE(fecha_original, meeting_date), inicio_original = COALESCE(inicio_original, start_time),
        meeting_date = $2, start_time = $3, end_time = $4, reprogramaciones = reprogramaciones + 1, updated_at = now()
      WHERE id = $1`, [meetingId, r.fecha_iso, r.inicio, r.fin]);
    await client.query(`UPDATE calendar.meeting_participants SET time_range =
        CASE WHEN participant_type = 'internal' AND COALESCE(rsvp,'') <> 'declinado'
             THEN tsrange(($2::date + $3::time)::timestamp, ($2::date + $4::time)::timestamp, '[)') ELSE NULL END
      WHERE meeting_id = $1`, [meetingId, r.fecha_iso, r.inicio, r.fin]);
    await client.query("UPDATE calendar.reprogramaciones SET estado='aprobada', resuelto=now() WHERE id=$1", [r.id]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23P01') return marcarConflicto();
    throw e;
  } finally { client.release(); }

  await bitacora(meetingId, actorId, 'reprogramada', { de: `${fh(m.fecha)} ${hh(m.start_time)}–${hh(m.end_time)}`, a: `${fh(r.fecha_iso)} ${hh(r.inicio)}–${hh(r.fin)}`, motivo: r.motivo });
  avisar(m, null, `Actividad reprogramada: "${m.title}"`,
    `Todos aceptaron. Nueva fecha: ${fh(r.fecha_iso)} ${hh(r.inicio)}–${hh(r.fin)} (antes ${fh(m.fecha)} ${hh(m.start_time)}).`
    + (m.internos.some(p => p.rsvp === 'declinado') ? ' Si habías declinado y ahora sí puedes, confirma tu asistencia.' : ''), 'agenda_reprog');
  for (const pid of [...new Set([m.project_id, ...(m.related_project_ids || [])].filter(Boolean))]) {
    ti.helpers.logActivity(pid, actorId, 'meeting_updated', `La reunión "${m.title}" se reprogramó al ${fh(r.fecha_iso)} ${hh(r.inicio)} con acuerdo de todos los participantes`).catch(() => {});
  }
  return { estado: 'aprobada', fecha: r.fecha_iso, inicio: hh(r.inicio), fin: hh(r.fin) };
}

/* Detalle de gestión: estado, participantes con confirmación y asistencia, propuesta, historial y bitácora */
router.get('/meetings/:id/gestion', async (req, res) => {
  try {
    await expirarPropuestas(req.params.id);
    const m = await cargarActividad(req.params.id);
    if (!m) return res.status(404).json({ error: 'No encontrado' });
    if (!(await puedeVer(req, m))) return res.status(403).json({ error: 'No tienes acceso a esta actividad' });
    const yo = esParte(m, req);
    const { rows: reprogs } = await pool.query(`
      SELECT r.id, to_char(r.fecha,'YYYY-MM-DD') AS fecha, r.inicio, r.fin, r.motivo, r.estado, r.creado, r.resuelto,
             r.propuesto_por, u.nombre AS propuesto_por_nombre,
             to_char(r.fecha_anterior,'YYYY-MM-DD') AS fecha_anterior, r.inicio_anterior, r.fin_anterior,
             COALESCE((SELECT json_agg(json_build_object('user_id', v.user_id, 'nombre', vu.nombre, 'voto', v.voto, 'motivo', v.motivo, 'en', v.en) ORDER BY v.en)
                       FROM calendar.reprog_votos v LEFT JOIN public.usuarios vu ON vu.id = v.user_id WHERE v.reprog_id = r.id), '[]') AS votos
      FROM calendar.reprogramaciones r LEFT JOIN public.usuarios u ON u.id = r.propuesto_por
      WHERE r.meeting_id = $1 ORDER BY r.creado DESC`, [m.id]);
    const { rows: bit } = await pool.query(`SELECT b.accion, b.detalle, b.creado, u.nombre
      FROM calendar.bitacora b LEFT JOIN public.usuarios u ON u.id = b.user_id
      WHERE b.meeting_id = $1 ORDER BY b.creado DESC LIMIT 150`, [m.id]);
    const pend = reprogs.find(r => r.estado === 'pendiente') || null;
    const votantes = votantesDe(m);
    if (pend) {
      const votaron = new Set(pend.votos.map(v => String(v.user_id)));
      pend.faltan = votantes.filter(p => !votaron.has(String(p.user_id))).map(p => ({ user_id: p.user_id, nombre: p.user_name }));
      pend.total_votantes = votantes.length;
    }
    const yaVote = pend && yo && pend.votos.some(v => String(v.user_id) === String(req.user.id));
    res.json({
      id: m.id, title: m.title, area: m.area, meeting_type: m.meeting_type, modality: m.modality,
      location: yo && yo.rsvp !== 'confirmado' && String(m.created_by) !== String(req.user.id) ? null : m.location,
      location_oculto: !!(m.location && yo && yo.rsvp !== 'confirmado' && String(m.created_by) !== String(req.user.id)),
      fecha: m.fecha, start_time: m.start_time, end_time: m.end_time, status: m.status,
      resultado: m.resultado, resultado_motivo: m.resultado_motivo, resultado_por_nombre: m.resultado_por_nombre, resultado_en: m.resultado_en,
      reprogramaciones: m.reprogramaciones, fecha_original: m.fecha_orig, inicio_original: m.inicio_original,
      creado_por_nombre: m.creador_nombre, empezo: m.empezo, termino: m.termino,
      soy_participante: !!yo, yo_id: req.user.id,
      mi: yo ? { id: yo.id, rsvp: yo.rsvp, rsvp_motivo: yo.rsvp_motivo, asistencia: yo.asistencia, asistencia_nota: yo.asistencia_nota } : null,
      participantes: m.parts.map(p => ({
        id: p.id, tipo: p.participant_type, user_id: p.user_id, nombre: p.user_name || p.external_name, externo: p.external_kind || null,
        rsvp: p.rsvp, rsvp_motivo: p.rsvp_motivo, rsvp_en: p.rsvp_en,
        asistencia: p.asistencia, asistencia_nota: p.asistencia_nota, asistencia_por_nombre: p.asistencia_por_nombre, asistencia_en: p.asistencia_en,
      })),
      propuesta: pend, historial: reprogs.filter(r => r.estado !== 'pendiente'), bitacora: bit,
      puede: yo ? {
        rsvp: abierta(m) && !m.empezo,
        cerrar: abierta(m) && m.empezo,
        postergar: abierta(m) && !pend && yo.rsvp !== 'declinado',
        votar: !!pend && yo.rsvp !== 'declinado' && !yaVote,
        retirar: !!pend && String(pend.propuesto_por) === String(req.user.id),
        corregir_asistencia: m.resultado === 'realizada' && Number(m.dias_desde) <= 7,
      } : {},
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Confirmar o declinar la propia asistencia (antes de la hora de inicio) */
router.post('/meetings/:id/rsvp', async (req, res) => {
  try {
    const m = await cargarActividad(req.params.id);
    if (!m) return res.status(404).json({ error: 'No encontrado' });
    const yo = esParte(m, req);
    if (!yo) return res.status(403).json({ error: NO_PARTE });
    if (!abierta(m)) return res.status(409).json({ error: 'La actividad ya está cerrada o cancelada.' });
    if (m.empezo) return res.status(409).json({ error: 'La actividad ya empezó: la asistencia se registra al cerrarla.' });
    const respuesta = req.body.respuesta;
    if (!['confirmado', 'declinado'].includes(respuesta)) return res.status(400).json({ error: 'Respuesta inválida' });
    const motivo = texto(req.body.motivo);
    if (respuesta === 'declinado' && motivo.length < 5) return res.status(400).json({ error: 'Indica el motivo por el que no asistirás (mínimo 5 caracteres).' });
    if (respuesta === 'confirmado' && yo.rsvp === 'declinado') {
      const choques = formatConflicts(await findScheduleConflicts({ userIds: [req.user.id], date: m.fecha, startTime: m.start_time, endTime: m.end_time, excludeMeetingId: m.id }),
        { viewerArea: await getEmployeeArea(req.user.username), viewerId: req.user.id, privileged: isPrivileged(req) }, m.modality).filter(c => c.hard);
      if (choques.length) return res.status(409).json({ error: 'Ya tienes otra actividad presencial en ese horario.', conflicts: choques });
    }
    try {
      await pool.query(`UPDATE calendar.meeting_participants SET rsvp=$2, rsvp_motivo=$3, rsvp_en=now(),
          time_range = CASE WHEN $2 = 'declinado' THEN NULL ELSE tsrange(($4::date + $5::time)::timestamp, ($4::date + $6::time)::timestamp, '[)') END
        WHERE id=$1`, [yo.id, respuesta, respuesta === 'declinado' ? motivo : (motivo || null), m.fecha, m.start_time, m.end_time]);
    } catch (e) {
      if (e.code === '23P01') return res.status(409).json({ error: 'Ya tienes otra actividad presencial en ese horario.' });
      throw e;
    }
    await bitacora(m.id, req.user.id, respuesta === 'declinado' ? 'asistencia_declinada' : 'asistencia_confirmada', { motivo: motivo || null });
    let reprog = null;
    if (respuesta === 'declinado') {
      avisar(m, req.user.id, `${nombreYo(req)} no asistirá: "${m.title}"`,
        `${fh(m.fecha)} ${hh(m.start_time)} · Motivo: ${motivo}. La actividad sigue programada para los demás.`, 'agenda_rsvp');
      const quedan = m.internos.filter(p => String(p.user_id) !== String(req.user.id) && p.rsvp !== 'declinado');
      if (!quedan.length && m.creador_username) {
        N.aUsuarios([m.creador_username], { titulo: `Nadie asistirá a "${m.title}"`, texto: `Todos los participantes declinaron la actividad del ${fh(m.fecha)}. Evalúa cancelarla o postergarla.`, modulo: 'CALENDARIO', tipo: 'agenda_rsvp', referencia: m.id });
      }
      // Quien declina deja de votar: si era el único voto pendiente, la propuesta se aplica
      reprog = await evaluarPropuesta(m.id, req.user.id);
    }
    res.json({ ok: true, reprogramacion: reprog });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Cerrar la actividad: se realizó (con asistencia) o no se realizó (con motivo) */
router.post('/meetings/:id/resultado', async (req, res) => {
  try {
    const m = await cargarActividad(req.params.id);
    if (!m) return res.status(404).json({ error: 'No encontrado' });
    const yo = esParte(m, req);
    if (!yo) return res.status(403).json({ error: NO_PARTE });
    if (!abierta(m)) return res.status(409).json({ error: 'La actividad ya está cerrada o cancelada.' });
    if (!m.empezo) return res.status(409).json({ error: 'Solo se puede cerrar desde su hora de inicio. Si no se hará, usa «Postergar» o declina tu asistencia.' });
    const resultado = req.body.resultado;
    if (!RESULTADO_STATUS[resultado]) return res.status(400).json({ error: 'Resultado inválido' });
    const motivo = texto(req.body.motivo, 1000);
    let asistencia = [];
    if (resultado === 'no_realizada') {
      if (motivo.length < 5) return res.status(400).json({ error: 'Indica por qué no se realizó (mínimo 5 caracteres).' });
    } else {
      const lista = Array.isArray(req.body.asistencia) ? req.body.asistencia : [];
      const porId = new Map(lista.map(a => [String(a.id), a]));
      for (const p of m.parts) {
        const a = porId.get(String(p.id));
        if (!a && p.participant_type === 'internal') return res.status(400).json({ error: `Falta registrar la asistencia de ${p.user_name || 'un participante'}.` });
        if (!a) continue;
        if (!ASISTENCIA.includes(a.estado)) return res.status(400).json({ error: 'Estado de asistencia inválido' });
        asistencia.push({ id: p.id, nombre: p.user_name || p.external_name, estado: a.estado, nota: texto(a.nota, 300) || null });
      }
      if (!asistencia.some(a => a.estado === 'asistio' || a.estado === 'tardanza')) {
        return res.status(400).json({ error: 'Si se realizó, al menos una persona debe figurar como asistente. Si nadie asistió, márcala como «No se realizó».' });
      }
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rowCount } = await client.query(`UPDATE calendar.meetings SET resultado=$2, resultado_motivo=$3, resultado_por=$4, resultado_en=now(), status=$5, updated_at=now()
        WHERE id=$1 AND resultado IS NULL AND status <> 'cancelled'`, [m.id, resultado, motivo || null, req.user.id, RESULTADO_STATUS[resultado]]);
      if (!rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Otra persona acaba de cerrar esta actividad. Actualiza la vista.' }); }
      for (const a of asistencia) {
        await client.query('UPDATE calendar.meeting_participants SET asistencia=$2, asistencia_nota=$3, asistencia_por=$4, asistencia_en=now() WHERE id=$1 AND meeting_id=$5',
          [a.id, a.estado, a.nota, req.user.id, m.id]);
      }
      await client.query("UPDATE calendar.reprogramaciones SET estado='retirada', resuelto=now() WHERE meeting_id=$1 AND estado='pendiente'", [m.id]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    await bitacora(m.id, req.user.id, resultado === 'realizada' ? 'cerrada_realizada' : 'cerrada_no_realizada',
      { motivo: motivo || null, asistencia: asistencia.map(a => ({ nombre: a.nombre, estado: a.estado, nota: a.nota })) });
    const etiqueta = { asistio: 'asistió', tardanza: 'llegó tarde', no_asistio: 'no asistió', justificada: 'falta justificada' };
    avisar(m, req.user.id, resultado === 'realizada' ? `Actividad realizada: "${m.title}"` : `Actividad no realizada: "${m.title}"`,
      resultado === 'realizada'
        ? `${nombreYo(req)} registró la asistencia del ${fh(m.fecha)}: ` + asistencia.filter(a => a.estado !== 'asistio').map(a => `${a.nombre} ${etiqueta[a.estado]}`).join(', ') + (asistencia.every(a => a.estado === 'asistio') ? 'asistieron todos.' : '. Si tu asistencia no es correcta, puedes corregirla hasta 7 días después.')
        : `${nombreYo(req)} indicó que no se realizó. Motivo: ${motivo}`, 'agenda_resultado');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Cada participante puede corregir SU asistencia (hasta 7 días, con nota); queda el antes y el después */
router.post('/meetings/:id/asistencia', async (req, res) => {
  try {
    const m = await cargarActividad(req.params.id);
    if (!m) return res.status(404).json({ error: 'No encontrado' });
    const yo = esParte(m, req);
    if (!yo) return res.status(403).json({ error: NO_PARTE });
    if (m.resultado !== 'realizada') return res.status(409).json({ error: 'Solo se corrige la asistencia de actividades realizadas.' });
    if (Number(m.dias_desde) > 7) return res.status(409).json({ error: 'El plazo de corrección (7 días) ya venció.' });
    const estado = req.body.estado, nota = texto(req.body.nota, 300);
    if (!ASISTENCIA.includes(estado)) return res.status(400).json({ error: 'Estado de asistencia inválido' });
    if (nota.length < 5) return res.status(400).json({ error: 'Explica la corrección (mínimo 5 caracteres).' });
    await pool.query('UPDATE calendar.meeting_participants SET asistencia=$2, asistencia_nota=$3, asistencia_por=$4, asistencia_en=now() WHERE id=$1', [yo.id, estado, nota, req.user.id]);
    await bitacora(m.id, req.user.id, 'asistencia_corregida', { antes: yo.asistencia, despues: estado, nota });
    const cerro = m.internos.find(p => String(p.user_id) === String(m.resultado_por));
    if (cerro) avisar(m, req.user.id, `${nombreYo(req)} corrigió su asistencia: "${m.title}"`, `De «${yo.asistencia || 'sin registro'}» a «${estado}». Nota: ${nota}`, 'agenda_resultado', [cerro]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Proponer postergar: con 1 participante se aplica al instante; con 2+ espera que todos acepten */
router.post('/meetings/:id/reprogramar', async (req, res) => {
  try {
    await expirarPropuestas(req.params.id);
    const m = await cargarActividad(req.params.id);
    if (!m) return res.status(404).json({ error: 'No encontrado' });
    const yo = esParte(m, req);
    if (!yo) return res.status(403).json({ error: NO_PARTE });
    if (!abierta(m)) return res.status(409).json({ error: 'La actividad ya está cerrada o cancelada.' });
    if (yo.rsvp === 'declinado') return res.status(409).json({ error: 'Declinaste tu asistencia: confírmala antes de proponer otra fecha.' });
    const { fecha, inicio, fin } = req.body;
    const motivo = texto(req.body.motivo);
    if (!FECHA.test(String(fecha || '')) || !HORA.test(String(inicio || '')) || !HORA.test(String(fin || ''))) return res.status(400).json({ error: 'Indica la nueva fecha, hora de inicio y hora de fin.' });
    if (String(fin) <= String(inicio)) return res.status(400).json({ error: 'La hora de fin debe ser posterior a la de inicio.' });
    if (motivo.length < 5) return res.status(400).json({ error: 'Indica el motivo de la postergación (mínimo 5 caracteres).' });
    if (fecha === m.fecha && hh(inicio) === hh(m.start_time) && hh(fin) === hh(m.end_time)) return res.status(400).json({ error: 'Es el mismo horario actual.' });
    const { rows: [{ futuro }] } = await pool.query("SELECT ($1::date + $2::time) > (now() AT TIME ZONE 'America/Lima') AS futuro", [fecha, inicio]);
    if (!futuro) return res.status(400).json({ error: 'La nueva fecha y hora deben ser futuras.' });
    if (await propuestaPendiente(m.id)) return res.status(409).json({ error: 'Ya hay una propuesta de reprogramación esperando respuesta.' });
    const votantes = votantesDe(m);
    const choques = formatConflicts(await findScheduleConflicts({ userIds: votantes.map(p => p.user_id), date: fecha, startTime: inicio, endTime: fin, excludeMeetingId: m.id }),
      { viewerArea: await getEmployeeArea(req.user.username), viewerId: req.user.id, privileged: isPrivileged(req) }, m.modality).filter(c => c.hard);
    if (choques.length) return res.status(409).json({ error: 'En ese horario alguien ya tiene otra actividad presencial.', conflicts: choques });

    let rid;
    try {
      const { rows: [r] } = await pool.query(`INSERT INTO calendar.reprogramaciones (meeting_id, propuesto_por, fecha, inicio, fin, fecha_anterior, inicio_anterior, fin_anterior, motivo)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [m.id, req.user.id, fecha, inicio, fin, m.fecha, m.start_time, m.end_time, motivo]);
      rid = r.id;
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ya hay una propuesta de reprogramación esperando respuesta.' });
      throw e;
    }
    await pool.query("INSERT INTO calendar.reprog_votos (reprog_id, user_id, voto) VALUES ($1,$2,'acepta')", [rid, req.user.id]);
    await bitacora(m.id, req.user.id, 'reprogramacion_propuesta', { de: `${fh(m.fecha)} ${hh(m.start_time)}–${hh(m.end_time)}`, a: `${fh(fecha)} ${hh(inicio)}–${hh(fin)}`, motivo });
    const ev = await evaluarPropuesta(m.id, req.user.id);
    if (ev.estado === 'pendiente') {
      avisar(m, req.user.id, `Reprogramación por aprobar: "${m.title}"`,
        `${nombreYo(req)} propone pasarla del ${fh(m.fecha)} ${hh(m.start_time)} al ${fh(fecha)} ${hh(inicio)}–${hh(fin)}. Motivo: ${motivo}. Se aplica solo si todos aceptan: respóndela en Calendario › Mi agenda.`,
        'agenda_reprog', votantes);
    }
    res.status(201).json({ ok: true, id: rid, ...ev });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/reprogramaciones/:rid/votar', async (req, res) => {
  try {
    const { rows: [r0] } = await pool.query('SELECT meeting_id FROM calendar.reprogramaciones WHERE id=$1', [Number(req.params.rid) || 0]);
    if (!r0) return res.status(404).json({ error: 'Propuesta no encontrada' });
    await expirarPropuestas(r0.meeting_id);
    const r = await propuestaPendiente(r0.meeting_id);
    if (!r || String(r.id) !== String(req.params.rid)) return res.status(409).json({ error: 'Esta propuesta ya no está pendiente (vencida, retirada o resuelta).' });
    const m = await cargarActividad(r.meeting_id);
    const yo = esParte(m, req);
    if (!yo) return res.status(403).json({ error: NO_PARTE });
    if (yo.rsvp === 'declinado') return res.status(409).json({ error: 'Declinaste tu asistencia, por eso no votas esta propuesta.' });
    const voto = req.body.voto, motivo = texto(req.body.motivo);
    if (!['acepta', 'rechaza'].includes(voto)) return res.status(400).json({ error: 'Voto inválido' });
    if (voto === 'rechaza' && motivo.length < 5) return res.status(400).json({ error: 'Indica por qué rechazas la nueva fecha (mínimo 5 caracteres).' });
    try {
      await pool.query('INSERT INTO calendar.reprog_votos (reprog_id, user_id, voto, motivo) VALUES ($1,$2,$3,$4)', [r.id, req.user.id, voto, motivo || null]);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ya respondiste esta propuesta.' });
      throw e;
    }
    await bitacora(m.id, req.user.id, voto === 'acepta' ? 'reprogramacion_aceptada' : 'reprogramacion_rechazada', { propuesta: `${fh(r.fecha_iso)} ${hh(r.inicio)}`, motivo: motivo || null });
    if (voto === 'rechaza') {
      await pool.query("UPDATE calendar.reprogramaciones SET estado='rechazada', resuelto=now() WHERE id=$1", [r.id]);
      avisar(m, req.user.id, `Reprogramación rechazada: "${m.title}"`,
        `${nombreYo(req)} no puede el ${fh(r.fecha_iso)} ${hh(r.inicio)}. Motivo: ${motivo}. La actividad sigue el ${fh(m.fecha)} ${hh(m.start_time)}; pueden proponer otra fecha.`, 'agenda_reprog');
      return res.json({ ok: true, estado: 'rechazada' });
    }
    res.json({ ok: true, ...(await evaluarPropuesta(m.id, req.user.id)) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/reprogramaciones/:rid/retirar', async (req, res) => {
  try {
    const { rows: [r] } = await pool.query("SELECT * FROM calendar.reprogramaciones WHERE id=$1 AND estado='pendiente'", [Number(req.params.rid) || 0]);
    if (!r) return res.status(409).json({ error: 'La propuesta ya no está pendiente.' });
    if (String(r.propuesto_por) !== String(req.user.id)) return res.status(403).json({ error: 'Solo quien propuso la fecha puede retirarla.' });
    await pool.query("UPDATE calendar.reprogramaciones SET estado='retirada', resuelto=now() WHERE id=$1", [r.id]);
    const m = await cargarActividad(r.meeting_id);
    await bitacora(r.meeting_id, req.user.id, 'reprogramacion_retirada', {});
    if (m) avisar(m, req.user.id, `Propuesta retirada: "${m.title}"`, `${nombreYo(req)} retiró su propuesta de reprogramación. La actividad sigue el ${fh(m.fecha)} ${hh(m.start_time)}.`, 'agenda_reprog');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Lo que espera una respuesta mía: propuestas por votar, actividades sin cerrar y por confirmar */
router.get('/agenda/pendientes', async (req, res) => {
  try {
    await expirarPropuestas(null);
    const base = `FROM calendar.meetings m JOIN calendar.meeting_participants mp ON mp.meeting_id = m.id AND mp.participant_type = 'internal' AND mp.user_id = $1`;
    const [votar, cerrar, confirmar] = await Promise.all([
      pool.query(`SELECT m.id, m.title, to_char(m.meeting_date,'YYYY-MM-DD') AS fecha, m.start_time, m.end_time,
                         r.id AS reprog_id, to_char(r.fecha,'YYYY-MM-DD') AS nueva_fecha, r.inicio AS nuevo_inicio, r.fin AS nuevo_fin, r.motivo, u.nombre AS propuesto_por_nombre
        ${base} JOIN calendar.reprogramaciones r ON r.meeting_id = m.id AND r.estado = 'pendiente'
        LEFT JOIN public.usuarios u ON u.id = r.propuesto_por
        WHERE COALESCE(mp.rsvp,'') <> 'declinado' AND NOT EXISTS (SELECT 1 FROM calendar.reprog_votos v WHERE v.reprog_id = r.id AND v.user_id = $1)
        ORDER BY r.creado`, [req.user.id]),
      pool.query(`SELECT m.id, m.title, to_char(m.meeting_date,'YYYY-MM-DD') AS fecha, m.start_time, m.end_time
        ${base} WHERE m.status <> 'cancelled' AND m.resultado IS NULL
          AND (m.meeting_date + m.end_time) <= (now() AT TIME ZONE 'America/Lima')
          AND m.meeting_date >= (now() AT TIME ZONE 'America/Lima')::date - 30
        ORDER BY m.meeting_date DESC, m.start_time DESC LIMIT 20`, [req.user.id]),
      pool.query(`SELECT m.id, m.title, to_char(m.meeting_date,'YYYY-MM-DD') AS fecha, m.start_time, m.end_time
        ${base} WHERE m.status <> 'cancelled' AND m.resultado IS NULL AND mp.rsvp IS NULL
          AND (m.meeting_date + m.start_time) > (now() AT TIME ZONE 'America/Lima')
          AND m.meeting_date <= (now() AT TIME ZONE 'America/Lima')::date + 60
        ORDER BY m.meeting_date, m.start_time LIMIT 20`, [req.user.id]),
    ]);
    res.json({ votar: votar.rows, cerrar: cerrar.rows, confirmar: confirmar.rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
