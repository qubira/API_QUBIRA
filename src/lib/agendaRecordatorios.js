'use strict';
/* ============================================================
   Recordatorios de actividades agendadas: avisan a cada participante
   interno 15 y 5 minutos antes de la hora de inicio (hora de Lima).
   No avisan a quien declinó, ni en actividades canceladas o cerradas.
   Cada aviso se registra una sola vez por persona, tipo y horario
   (si la actividad se reprograma, el nuevo horario tiene sus propios avisos).
   Se ejecuta cada minuto y también cuando alguien consulta la campana,
   para no depender de un único temporizador.
   ============================================================ */
const { pool } = require('../db');
const N = require('./notificar');

let listo = null;
function asegurar() {
  if (!listo) listo = pool.query(`
    CREATE TABLE IF NOT EXISTS calendar.recordatorios (
      meeting_id TEXT NOT NULL, user_id INTEGER NOT NULL, tipo TEXT NOT NULL, inicio TIMESTAMP NOT NULL,
      enviado TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (meeting_id, user_id, tipo, inicio))`).catch(e => { listo = null; throw e; });
  return listo;
}

let corriendo = false, ultima = 0, preparar = async () => {};
async function generar() {
  if (corriendo || Date.now() - ultima < 20000) return 0;
  corriendo = true; ultima = Date.now();
  try {
    await preparar();
    await N.asegurar();
    await asegurar();
    const { rows } = await pool.query(`
      WITH ahora AS (SELECT (now() AT TIME ZONE 'America/Lima') AS t),
      prox AS (
        SELECT m.id, m.title, m.created_by, m.start_time, m.end_time, m.modality, m.location, (m.meeting_date + m.start_time) AS inicio,
               EXTRACT(EPOCH FROM ((m.meeting_date + m.start_time) - (SELECT t FROM ahora))) / 60 AS minutos
        FROM calendar.meetings m
        WHERE m.status <> 'cancelled' AND m.resultado IS NULL
          AND m.meeting_date BETWEEN (SELECT t FROM ahora)::date - 1 AND (SELECT t FROM ahora)::date + 1
          AND (m.meeting_date + m.start_time) > (SELECT t FROM ahora)
          AND (m.meeting_date + m.start_time) <= (SELECT t FROM ahora) + interval '15 minutes'
      )
      SELECT p.*, CASE WHEN p.minutos <= 5 THEN '5' ELSE '15' END AS tipo, mp.user_id, u.username,
             (mp.rsvp = 'confirmado' OR mp.user_id = p.created_by) AS ve_lugar
      FROM prox p
      JOIN calendar.meeting_participants mp ON mp.meeting_id = p.id AND mp.participant_type = 'internal' AND mp.user_id IS NOT NULL
        AND COALESCE(mp.rsvp, '') <> 'declinado'
      JOIN public.usuarios u ON u.id = mp.user_id`);
    let n = 0;
    for (const r of rows) {
      const min = Math.max(1, Math.round(Number(r.minutos)));
      const lugar = !r.location ? '' : r.ve_lugar ? ` · ${r.modality === 'virtual' ? 'Link' : 'Lugar'}: ${r.location}` : ' · Aún no confirmas tu asistencia: confírmala para ver el ' + (r.modality === 'virtual' ? 'link' : 'lugar');
      const { rowCount } = await pool.query(`
        WITH nuevo AS (
          INSERT INTO calendar.recordatorios (meeting_id, user_id, tipo, inicio)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING meeting_id
        )
        INSERT INTO notif.avisos (usuario, titulo, texto, modulo, tipo, referencia)
        SELECT lower(trim($5)), left($6,200), left($7,1000), 'CALENDARIO', 'agenda_recordatorio', meeting_id FROM nuevo`,
        [r.id, r.user_id, r.tipo, r.inicio, r.username,
          `⏰ En ${min} min: "${r.title}"`,
          `${String(r.start_time).slice(0, 5)}–${String(r.end_time).slice(0, 5)} · ${r.modality === 'virtual' ? 'Virtual' : 'Presencial'}${lugar}`]);
      n += rowCount;
    }
    return n;
  } catch (e) { console.warn('[RECORDATORIOS]', e.message); return 0; }
  finally { corriendo = false; }
}

let temporizador = null;
function iniciar(prep) {
  if (typeof prep === 'function') preparar = prep;
  if (temporizador || process.env.NODE_ENV === 'test') return;
  temporizador = setInterval(() => { generar(); }, 60000);
  if (temporizador.unref) temporizador.unref();
  setTimeout(() => { generar(); }, 15000);
}

module.exports = { generar, iniciar };
