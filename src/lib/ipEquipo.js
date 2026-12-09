'use strict';
/* ============================================================
   IP del equipo QUBIRA: visitas que no deben contarse en las
   estadísticas de los sitios web (ni la web de QUBIRA ni la de
   los clientes).
   - Lista manual analytics.exclusiones (ADG › Visitas).
   - Automática: cualquier IP desde la que alguien del equipo usó
     la plataforma (tabla sesiones) en las últimas 12 horas. Así
     no hace falta registrar a mano las IP de casa, que cambian.
   La IP solo se compara en el momento; no se guarda en las
   estadísticas.
   ============================================================ */
const { pool } = require('../db');

const HORAS = 12, CACHE_MS = 60 * 1000;
let cache = { set: new Set(), at: 0 }, cargando = null;

const normal = ip => String(ip || '').replace(/^::ffff:/, '');

async function recargar() {
  const set = new Set();
  const [exc, ses] = await Promise.all([
    pool.query('SELECT ip FROM analytics.exclusiones').catch(() => ({ rows: [] })),
    pool.query(`SELECT DISTINCT ip_address AS ip FROM sesiones
                WHERE ip_address IS NOT NULL AND (created_at > NOW() - INTERVAL '${HORAS} hours' OR ultima_actividad > NOW() - INTERVAL '${HORAS} hours')`)
      .catch(() => ({ rows: [] })),
  ]);
  for (const r of [...exc.rows, ...ses.rows]) if (r.ip) set.add(normal(r.ip));
  cache = { set, at: Date.now() };
}

async function esIpDelEquipo(ip) {
  if (!ip) return false;
  if (Date.now() - cache.at > CACHE_MS) {
    cargando = cargando || recargar().finally(() => { cargando = null; });
    await cargando.catch(() => {});
  }
  return cache.set.has(normal(ip));
}
// Para que un cambio en la lista manual se note al instante
function invalidarIpEquipo() { cache.at = 0; }

module.exports = { esIpDelEquipo, invalidarIpEquipo };
