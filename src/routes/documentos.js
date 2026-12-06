'use strict';

/* ============================================================
   /api/documentos — Registro central de documentos (CODIFICACION.md)
   ============================================================ */
const express = require('express');
const { pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { listarAreas } = require('../lib/employeeArea');
const C = require('../lib/codificacion');
const N = require('../lib/notificar');
const PLANTILLAS_DOCS = require('../lib/plantillas-docs.json');
const { areaDeSesion } = require('../lib/moduloArea');
const { canonArea } = require('../lib/employeeArea');
/* Regla de firmas por módulo: quien no tiene restricciones (Presidente, superadmin) solo firma u
   observa los pasos del área del módulo en el que entró. Devuelve el motivo del bloqueo o null. */
function bloqueoPorModulo(quien, paso, req) {
  if (!quien.superadmin || !paso) return null;
  const area = areaDeSesion(req);
  if (!area) return `Para firmar como ${paso.area}, entra al módulo de ${paso.area} desde el hub de QUBIRA (Módulos).`;
  if (canonArea(area) !== canonArea(paso.area)) return `Estás en el módulo de ${area} y este paso es de ${paso.area}. Entra al módulo de ${paso.area} desde el hub de QUBIRA para firmarlo.`;
  return null;
} // generado: scripts/generar-plantillas-docs.mjs

const router = express.Router();
router.use(requireAuth);
router.use(async (req, res, next) => {
  try { await C.asegurarCodificacion(); next(); }
  catch (e) { console.error('[DOC] esquema:', e.message); res.status(503).json({ ok: false, error: 'El registro de documentos no está disponible' }); }
});

const err = (res, status, error) => res.status(status).json({ ok: false, error });
const limpio = v => (v === undefined || v === null || String(v).trim() === '') ? null : String(v).trim();

/* ─── Lectura ──────────────────────────────────────────────────────── */
async function docPorCodigo(codigo, cli = pool) {
  const c = String(codigo || '').trim().toUpperCase();
  const { rows } = await cli.query(
    'SELECT * FROM doc.documentos WHERE codigo = $1 OR (codigo IS NULL AND id::text = $2) OR upper(codigo_anterior) = $1 ORDER BY (codigo = $1) DESC NULLS LAST LIMIT 1',
    [c, String(codigo)]);
  return rows[0] || null;
}
async function docPorId(id, cli = pool, bloquear = false) {
  if (!/^\d+$/.test(String(id))) return null;
  const { rows } = await cli.query(`SELECT * FROM doc.documentos WHERE id = $1${bloquear ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] || null;
}
async function rutaDe(docId, cli = pool) {
  const { rows } = await cli.query('SELECT * FROM doc.ruta WHERE documento_id = $1 ORDER BY ronda, orden, id', [docId]);
  return rows;
}
const pendiente = ruta => {
  const ronda = Math.max(0, ...ruta.map(p => p.ronda));
  return ruta.find(p => p.ronda === ronda && p.planificado && !p.fecha) || null;
};
function puedeVer(quien, doc, ruta) {
  if (quien.esADG || (quien.nivel && quien.nivel <= 2)) return true;
  if (doc.area === quien.sigla || doc.area_destino === quien.sigla) return true;
  if (String(doc.creado_por).toLowerCase() === quien.usuario.toLowerCase()) return true;
  return (ruta || []).some(p => p.area === quien.sigla);
}
/* ─── Ventana de edición ──────────────────────────────────────────────
   Mientras ninguna área de la ronda actual haya revisado, quien creó el
   documento puede abrir la edición. Mientras edita (candado), nadie revisa,
   observa ni aprueba; al terminar, la revisión sube y quien sigue debe ver
   la versión nueva antes de actuar. El candado vence a los 30 min sin guardar. */
const EDICION_MIN = 30;
function candadoActivo(d) {
  if (!d || !d.edicion_por || !d.edicion_latido) return false;
  return Date.now() - new Date(d.edicion_latido).getTime() < EDICION_MIN * 60000;
}
function ventanaEdicion(d, ruta) {
  if (!d || d.estado !== 'EN RUTA') return false;
  const paso = pendiente(ruta || []);
  if (!paso) return false;
  return !(ruta || []).some(p => p.ronda === paso.ronda && p.planificado && p.fecha);
}
function esAutor(d, usuario) { return String(d.creado_por || '').toLowerCase() === String(usuario || '').toLowerCase(); }
/* Resumen para las pantallas */
function estadoEdicion(d, ruta, usuario) {
  const activo = candadoActivo(d);
  return {
    revision: d.revision || 0,
    ventana: ventanaEdicion(d, ruta),
    puede_editar: ventanaEdicion(d, ruta) && esAutor(d, usuario),
    en_edicion: activo,
    edicion_por: activo ? d.edicion_por : null,
    edicion_desde: activo ? d.edicion_desde : null,
    mia: activo && esAutor(d, usuario) && String(d.edicion_por).toLowerCase() === String(usuario || '').toLowerCase(),
  };
}

const salida = (d, ruta) => ({ ...d, tipo: String(d.tipo).trim(), ruta: ruta || undefined, pendiente: ruta ? pendiente(ruta) : undefined });

/* Registra un paso hecho (acción con persona y fecha) */
async function anotar(cli, doc, quien, accion, { ronda, orden, area, comentario, motivo } = {}) {
  await cli.query(`INSERT INTO doc.ruta (documento_id, ronda, orden, area, accion, planificado, usuario, usuario_nombre, usuario_cargo, comentario, motivo, fecha)
    VALUES ($1,$2,$3,$4,$5,false,$6,$7,$8,$9,$10,now())`,
    [doc.id, ronda || 1, orden || 0, area || quien.sigla || doc.area, accion, quien.usuario, quien.nombre, quien.cargo, limpio(comentario), motivo || null]);
}

async function enTransaccion(fn) {
  const cli = await pool.connect();
  try { await cli.query('BEGIN'); const r = await fn(cli); await cli.query('COMMIT'); return r; }
  catch (e) { await cli.query('ROLLBACK').catch(() => {}); throw e; }
  finally { cli.release(); }
}
class Rechazo extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const manejar = fn => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e instanceof Rechazo) return err(res, e.status, e.message);
    if (e.code === '23505') return err(res, 409, 'Ese registro ya tiene un documento asociado.');
    console.error('[DOC]', req.method, req.path, e.message);
    err(res, 500, 'No se pudo completar la operación con el documento');
  }
};

/* ─── Catálogo y empresa ───────────────────────────────────────────── */
router.get('/catalogo', manejar(async (req, res) => {
  const [tipos, areas, empresa] = await Promise.all([C.listarTipos(), listarAreas(), C.datosEmpresa()]);
  res.json({ ok: true, tipos, areas, empresa, areasDuenas: C.AREA_DUENA_FIJA });
}));

router.put('/tipos/:sigla', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  if (!(quien.superadmin || (quien.esADG && quien.nivel <= 2))) throw new Rechazo(403, 'Solo la Alta Dirección puede cambiar el catálogo de tipos.');
  const tipo = await C.tipoPorSigla(req.params.sigla);
  if (!tipo) throw new Rechazo(404, 'Tipo no encontrado');
  const b = req.body || {};
  const { rows: [uso] } = await pool.query('SELECT COUNT(*)::int AS n FROM doc.correlativos WHERE tipo = $1', [tipo.sigla]);
  if (uso.n && ((b.clase && b.clase !== tipo.clase) || (b.lleva_anio !== undefined && !!b.lleva_anio !== tipo.lleva_anio))) {
    throw new Rechazo(409, 'Este tipo ya tiene códigos emitidos: su clase y si lleva año ya no se pueden cambiar.');
  }
  if (b.clase && !C.CLASES.includes(b.clase)) throw new Rechazo(400, 'Clase no válida');
  const { rows } = await pool.query(`UPDATE doc.tipos SET
      nombre = COALESCE($2, nombre), clase = COALESCE($3, clase), lleva_anio = COALESCE($4, lleva_anio),
      ruta_defecto = COALESCE($5, ruta_defecto), firmante = CASE WHEN $6::text = 'null' THEN NULL ELSE COALESCE($6::jsonb, firmante) END,
      emite_nivel_min = CASE WHEN $7 THEN $8 ELSE emite_nivel_min END, activo = COALESCE($9, activo)
    WHERE sigla = $1 RETURNING *`,
    [tipo.sigla, limpio(b.nombre), b.clase || null, b.lleva_anio === undefined ? null : !!b.lleva_anio,
      b.ruta_defecto ? JSON.stringify(b.ruta_defecto) : null, b.firmante === undefined ? null : JSON.stringify(b.firmante),
      b.emite_nivel_min !== undefined, b.emite_nivel_min ? Number(b.emite_nivel_min) : null, b.activo === undefined ? null : !!b.activo]);
  res.json({ ok: true, data: rows[0] });
}));

router.put('/empresa', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  if (!(quien.superadmin || (quien.esADG && quien.nivel <= 2))) throw new Rechazo(403, 'Solo la Alta Dirección puede cambiar los datos de la empresa.');
  res.json({ ok: true, data: await C.guardarEmpresa(req.body || {}, quien.nombre) });
}));

router.get('/validar/:codigo', manejar(async (req, res) => res.json(await C.validarCodigo(req.params.codigo))));

/* ─── Búsqueda ─────────────────────────────────────────────────────── */
router.get('/', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const q = req.query, p = [], w = [];
  if (limpio(q.buscar)) { p.push(`%${q.buscar.trim()}%`); w.push(`(codigo ILIKE $${p.length} OR codigo_anterior ILIKE $${p.length} OR titulo ILIKE $${p.length} OR detalle ILIKE $${p.length})`); }
  for (const [campo, col] of [['area', 'area'], ['tipo', 'tipo'], ['estado', 'estado'], ['modulo', 'modulo']]) {
    if (limpio(q[campo])) { p.push(q[campo].trim().toUpperCase()); w.push(`upper(${col}) = $${p.length}`); }
  }
  if (/^\d{4}$/.test(q.anio || '')) { p.push(Number(q.anio)); w.push(`anio = $${p.length}`); }
  if (q.estado !== 'BORRADOR') { p.push(req.user.username); w.push(`(estado <> 'BORRADOR' OR lower(creado_por) = lower($${p.length}))`); }
  const { rows } = await pool.query(`SELECT * FROM doc.documentos ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
    ORDER BY COALESCE(emitido_en, creado_en) DESC LIMIT 300`, p);
  const ids = rows.map(r => r.id);
  const rutas = ids.length ? (await pool.query('SELECT documento_id, area FROM doc.ruta WHERE documento_id = ANY($1)', [ids])).rows : [];
  const visibles = rows.filter(d => puedeVer(quien, d, rutas.filter(r => r.documento_id === d.id)));
  res.json({ ok: true, data: visibles.map(d => salida(d)) });
}));

/* Pendientes de mi revisión o aprobación */
router.get('/pendientes', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const { rows } = await pool.query("SELECT * FROM doc.documentos WHERE estado = 'EN RUTA' ORDER BY emitido_en LIMIT 500");
  const out = [];
  for (const d of rows) {
    const ruta = await rutaDe(d.id);
    const paso = pendiente(ruta);
    if (paso && !bloqueoPorModulo(quien, paso, req) && (await C.puedeActuar(quien, paso, d)).ok) out.push(salida(d, ruta));
  }
  const { rows: observados } = await pool.query("SELECT * FROM doc.documentos WHERE estado = 'OBSERVADO' AND lower(creado_por) = lower($1)", [req.user.username]);
  res.json({ ok: true, data: out, observados: observados.map(d => salida(d)) });
}));

/* Historial del área: documentos que ya pasaron por ella (revisó, aprobó, observó o rechazó).
   El área es la del módulo en el que se entró (Presidente/superadmin) o la del cargo de la persona. */
router.get('/historial', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const area = (quien.superadmin && areaDeSesion(req)) || quien.sigla;
  if (!area) return res.json({ ok: true, area: null, data: [] });
  const clave = canonArea(area);
  const { rows: pasos } = await pool.query(`SELECT r.* FROM doc.ruta r
     WHERE r.fecha IS NOT NULL AND r.accion IN ('REVISA','APRUEBA','OBSERVA','RECHAZA','ARCHIVA')
       AND r.fecha > now() - interval '2 years' ORDER BY r.fecha DESC`);
  const delArea = pasos.filter(p => canonArea(p.area) === clave);
  const ultimo = new Map();
  for (const p of delArea) if (!ultimo.has(String(p.documento_id))) ultimo.set(String(p.documento_id), p);
  const ids = [...ultimo.keys()].slice(0, 200);
  if (!ids.length) return res.json({ ok: true, area, data: [] });
  const { rows: docs } = await pool.query("SELECT * FROM doc.documentos WHERE id = ANY($1::bigint[]) AND estado <> 'BORRADOR'", [ids]);
  const { rows: rutas } = await pool.query('SELECT * FROM doc.ruta WHERE documento_id = ANY($1::bigint[]) ORDER BY ronda, orden, id', [ids]);
  const out = docs.map(d => {
    const ruta = rutas.filter(r => String(r.documento_id) === String(d.id));
    const p = ultimo.get(String(d.id));
    return { ...salida(d, ruta), paso_area: { accion: p.accion, area: p.area, fecha: p.fecha, usuario: p.usuario, usuario_nombre: p.usuario_nombre, usuario_cargo: p.usuario_cargo, comentario: p.comentario } };
  }).sort((a, b) => new Date(b.paso_area.fecha) - new Date(a.paso_area.fecha));
  res.json({ ok: true, area, data: out });
}));

/* ─── Cronograma de un documento ───────────────────────────────────────
   Las metas o programaciones con fecha que trae un documento (plan: actividades,
   fechas clave y calendario; informe: acciones; memorando: disposiciones; acta:
   acuerdos) se agendan en el Calendario de QUBIRA a nombre de uno o varios
   responsables, y a cada uno le llega un aviso en la campana. */
let cronoListo = null;
const asegurarCrono = () => cronoListo || (cronoListo = pool.query(`
  CREATE TABLE IF NOT EXISTS doc.cronograma (
    id BIGSERIAL PRIMARY KEY, documento_id BIGINT NOT NULL, meta_idx INTEGER NOT NULL, tipo TEXT NOT NULL DEFAULT 'fin',
    meeting_id TEXT, responsable_id INTEGER, fecha DATE, hora TIME, creado_por TEXT, creado_en TIMESTAMPTZ NOT NULL DEFAULT now());
  ALTER TABLE doc.cronograma ADD COLUMN IF NOT EXISTS tabla TEXT NOT NULL DEFAULT 'actividades';
  ALTER TABLE doc.cronograma ADD COLUMN IF NOT EXISTS responsables INTEGER[] NOT NULL DEFAULT '{}';
  ALTER TABLE doc.cronograma DROP CONSTRAINT IF EXISTS cronograma_documento_id_meta_idx_tipo_key;
  CREATE UNIQUE INDEX IF NOT EXISTS cronograma_meta_ux ON doc.cronograma (documento_id, tabla, meta_idx, tipo);
  ALTER TABLE doc.cronograma ADD COLUMN IF NOT EXISTS areas TEXT[] NOT NULL DEFAULT '{}';
  ALTER TABLE doc.cronograma ADD COLUMN IF NOT EXISTS meeting_ids TEXT[] NOT NULL DEFAULT '{}';`).catch(e => { cronoListo = null; throw e; }));

const MESES = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, set: 9, sep: 9, oct: 10, nov: 11, dic: 12 };
/* Fecha de una celda: 12/12/2026, 2026-12-12, 12/12, «Mar 1 dic», «1 de diciembre de 2026». Sin año usa el del documento. */
function fechaIso(v, anio) {
  const s = String(v || '').trim().toLowerCase();
  const dos = n => String(n).padStart(2, '0');
  const ok = (a, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${a}-${dos(m)}-${dos(d)}` : null);
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return ok(m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/))) return ok(m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : anio, +m[2], +m[1]);
  if ((m = s.match(/(\d{1,2})\s*(?:de\s+)?([a-záéíóú]{3,})\.?(?:\s+(?:de(?:l)?\s+)?(\d{4}))?/))) {
    const mes = MESES[m[2].normalize('NFD').replace(/[̀-ͯ]/g, '').slice(0, 3)];
    if (mes) return ok(m[3] || anio, mes, +m[1]);
  }
  return null;
}
const CLAVES = {
  fin: ['fin', 'fecha_fin', 'fecha_limite', 'plazo', 'vence', 'vencimiento', 'fecha'],
  inicio: ['inicio', 'fecha_inicio'],
  titulo: ['actividad', 'meta', 'hito', 'tarea', 'accion', 'acuerdo', 'disposicion', 'evento', 'entregable', 'objetivo', 'titulo', 'descripcion', 'paso', 'tema'],
  criterio: ['criterio', 'indicador', 'resultado_esperado', 'uso', 'detalle'],
  responsable: ['responsable', 'responsables', 'encargado', 'area'],
};
const primera = (fila, claves) => { for (const k of claves) if (fila[k] != null && String(fila[k]).trim() && String(fila[k]).trim() !== '—') return { k, v: String(fila[k]).trim() }; return null; };

/* Tablas del documento con metas o fechas: [{ tabla, titulo, metas: [...] }] */
function seccionesConFechas(dat, tipo, anio) {
  const plantilla = (PLANTILLAS_DOCS[tipo] && PLANTILLAS_DOCS[tipo].secciones) || [];
  const tituloDe = k => (plantilla.find(s => s.key === k) || {}).titulo || k.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
  const out = [];
  for (const [k, filas] of Object.entries(dat || {})) {
    if (!Array.isArray(filas) || !filas.length || typeof filas[0] !== 'object' || Array.isArray(filas[0])) continue;
    const claves = new Set(filas.flatMap(f => Object.keys(f || {})));
    if (!CLAVES.fin.some(c => claves.has(c)) && !CLAVES.inicio.some(c => claves.has(c))) continue;
    // Calendario de publicaciones (redes): cada fila es una publicación con su día y hora
    const pub = claves.has('hora') && (claves.has('guion') || claves.has('gancho') || claves.has('hashtags'));
    const metas = filas.map((f, i) => {
      f = f || {};
      const t = primera(f, CLAVES.titulo) || primera(f, ['guion', 'concepto', 'linea']);
      const titulo = t ? (t.v.length > 140 ? t.v.slice(0, 137) + '…' : t.v) : '';
      const fin = primera(f, CLAVES.fin), ini = primera(f, CLAVES.inicio);
      const cr = primera(f, CLAVES.criterio), rs = primera(f, CLAVES.responsable);
      const etiqueta = [f.fase && `Fase ${f.fase}`, f.codigo].filter(Boolean).join(' · ');
      return { idx: i, etiqueta, titulo, criterio: cr ? cr.v.slice(0, 300) : '', responsable_area: rs ? rs.v : '',
        inicio: ini ? fechaIso(ini.v, anio) : null, fin: fin ? fechaIso(fin.v, anio) : null, plazo_texto: fin ? fin.v : '',
        hora: /^\d{1,2}:\d{2}$/.test(String(f.hora || '').trim()) ? String(f.hora).trim().padStart(5, '0') : null,
        ...(pub ? { titulo: String(f.titulo || titulo).trim().slice(0, 140), criterio: f.gancho ? `Texto en pantalla: ${String(f.gancho).trim().slice(0, 280)}` : '', linea: String(f.linea || '').trim(),
          guion: String(f.guion || '').trim().slice(0, 3000), hashtags: String(f.hashtags || '').trim().slice(0, 300) } : {}) };
    }).filter(m => m.titulo);
    if (metas.length) out.push({ tabla: k, titulo: tituloDe(k), publicaciones: pub, metas });
  }
  // Las metas (actividades, acciones, acuerdos…) primero; los calendarios grandes al final
  return out.sort((a, b) => a.metas.length - b.metas.length);
}

async function personasActivas() {
  const { rows } = await pool.query(`SELECT u.id, u.username, trim(concat_ws(' ', u.nombre, u.apellidos)) AS nombre, c.nombre AS area
      FROM usuarios u JOIN rrhh.empleados e ON lower(e.usuario) = lower(u.username)
      LEFT JOIN rrhh.catalogos c ON c.id = e.area_trabajo_id
     WHERE u.estado::text = 'activo' AND COALESCE(lower(e.estado::text), 'activo') = 'activo' ORDER BY 3`);
  const { etiquetaArea } = require('../lib/employeeArea');
  return rows.map(r => ({ id: r.id, username: r.username, nombre: r.nombre || r.username, area: r.area ? etiquetaArea(canonArea(r.area)) : null }));
}
/* Siglas de las áreas activas del catálogo de ORH */
async function siglasAreas() {
  return (await listarAreas()).map(a => a.sigla).filter(Boolean);
}
/* Áreas que nombra un texto («OCM / GG», «Jefatura de OCM») */
function areasDelTexto(texto, siglas) {
  const out = [];
  for (const t of String(texto || '').toUpperCase().split(/[^A-ZÁÉÍÓÚÑ]+/).filter(x => x.length >= 2)) {
    const sig = siglas.find(x => x === t || canonArea(x) === canonArea(t));
    if (sig && !out.includes(sig)) out.push(sig);
  }
  return out;
}

async function docConMetas(req, codigo) {
  const quien = await C.quienEs(req.user);
  const d = await docPorCodigo(codigo);
  if (!d) throw new Rechazo(404, 'No existe un documento con ese código');
  if (d.modulo !== 'DOCUMENTACION' || !d.id_origen) throw new Rechazo(400, 'El cronograma está disponible para los documentos de Documentación');
  const ruta = await rutaDe(d.id);
  if (!puedeVer(quien, d, ruta)) throw new Rechazo(403, 'No tienes acceso a este documento');
  const { rows } = await pool.query('SELECT datos, fecha_emision FROM ti.informes_estado WHERE id::text = $1', [String(d.id_origen)]);
  const dat = (rows[0] && rows[0].datos) || {};
  const anio = d.anio || (rows[0] && rows[0].fecha_emision ? new Date(rows[0].fecha_emision).getFullYear() : new Date().getFullYear());
  const secciones = seccionesConFechas(dat, String(d.tipo).trim(), anio);
  const puede = quien.esADG || (quien.nivel && quien.nivel <= 2) || String(d.creado_por).toLowerCase() === quien.usuario.toLowerCase();
  return { quien, d, dat, secciones, puede };
}

router.get('/:codigo/cronograma', manejar(async (req, res) => {
  await asegurarCrono();
  const { d, dat, secciones, puede } = await docConMetas(req, req.params.codigo);
  const personas = await personasActivas();
  const ids = dat.responsables_revision_ids || {};
  const siglas = await siglasAreas();
  const { rows: hechos } = await pool.query(`SELECT c.tabla, c.meta_idx, c.tipo, c.responsables, c.responsable_id, c.areas, to_char(c.fecha, 'YYYY-MM-DD') AS fecha, to_char(c.hora, 'HH24:MI') AS hora
      FROM doc.cronograma c WHERE c.documento_id = $1
        AND EXISTS (SELECT 1 FROM calendar.meetings m WHERE (m.id = c.meeting_id OR m.id = ANY(c.meeting_ids)) AND m.status <> 'cancelled')`, [d.id]);
  // Responsables sugeridos: por cada área nombrada en la fila, la persona indicada en el documento o alguien del área
  const sugeridos = texto => {
    const out = [];
    for (const sig of String(texto || '').toUpperCase().split(/[^A-ZÁÉÍÓÚÑ]+/).filter(x => x.length >= 2)) {
      const id = ids[sig] ? Number(ids[sig]) : (personas.find(x => x.area && canonArea(x.area) === canonArea(sig)) || {}).id;
      if (id && !out.includes(id)) out.push(id);
    }
    return out;
  };
  res.json({ ok: true, codigo: d.codigo, titulo: d.titulo, tipo: String(d.tipo).trim(), estado: d.estado, puede_programar: puede, personas, areas: siglas,
    secciones: secciones.map(s => ({ ...s, metas: s.metas.map(m => ({ ...m, guion: undefined, responsables_sugeridos: sugeridos(m.responsable_area),
      areas_sugeridas: s.publicaciones && !m.responsable_area ? siglas.filter(x => canonArea(x) === 'OCM').slice(0, 1) : areasDelTexto(m.responsable_area, siglas),
      programado: hechos.filter(h => h.tabla === s.tabla && h.meta_idx === m.idx).map(h => ({ tipo: h.tipo, fecha: h.fecha, hora: h.hora, areas: h.areas || [],
        responsables: h.responsables.length ? h.responsables : (h.areas && h.areas.length ? [] : [h.responsable_id].filter(Boolean)) })) })) })) });
}));

router.post('/:codigo/cronograma', manejar(async (req, res) => {
  await asegurarCrono();
  const { quien, d, secciones, puede } = await docConMetas(req, req.params.codigo);
  if (!puede) throw new Rechazo(403, 'Solo ADG, GG o quien creó el documento puede programar su cronograma');
  if (['BORRADOR', 'ANULADO', 'RECHAZADO', 'OBSOLETA'].includes(d.estado)) throw new Rechazo(409, `El documento está ${String(d.estado).toLowerCase()}: no se puede programar`);
  const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
  if (!items.length) throw new Rechazo(400, 'Marca al menos una meta para programar');
  if (items.length > 150) throw new Rechazo(400, 'Programa como máximo 150 eventos a la vez');
  const personas = await personasActivas();
  const siglas = await siglasAreas();
  const plan = [];
  for (const it of items) {
    const s = secciones.find(x => x.tabla === it.tabla);
    const m = s && s.metas.find(x => x.idx === Number(it.idx));
    if (!m) throw new Rechazo(400, 'Una de las metas ya no existe en el documento');
    const tipo = it.tipo === 'inicio' ? 'inicio' : 'fin';
    const fecha = fechaIso(it.fecha), hora = /^\d{2}:\d{2}$/.test(it.hora || '') ? it.hora : '09:00';
    if (!fecha) throw new Rechazo(400, `Falta la fecha de «${m.titulo.slice(0, 60)}»`);
    const [hh, mm] = hora.split(':').map(Number);
    if (hh * 60 + mm >= 23 * 60 + 59) throw new Rechazo(400, 'Elige una hora antes de las 23:30');
    const resp = [...new Set((Array.isArray(it.responsables) ? it.responsables : [it.responsable_id]).map(Number))].map(id => personas.find(x => x.id === id)).filter(Boolean);
    const areas = [...new Set((Array.isArray(it.areas) ? it.areas : []).map(a => siglas.find(x => canonArea(x) === canonArea(a))).filter(Boolean))];
    if (!resp.length && !areas.length) throw new Rechazo(400, `Deriva «${m.titulo.slice(0, 60)}» a un área o a una persona`);
    if (resp.length > 10 || areas.length > 10) throw new Rechazo(400, 'Máximo 10 áreas y 10 responsables por meta');
    plan.push({ s, m, tipo, fecha, hora, resp, areas, hh, mm });
  }
  const crypto = require('crypto');
  const hechos = [];
  await enTransaccion(async cli => {
    for (const x of plan) {
      const previo = (await cli.query('SELECT meeting_id, meeting_ids FROM doc.cronograma WHERE documento_id = $1 AND tabla = $2 AND meta_idx = $3 AND tipo = $4', [d.id, x.s.tabla, x.m.idx, x.tipo])).rows[0];
      if (previo) {
        const viejos = [previo.meeting_id, ...(previo.meeting_ids || [])].filter(Boolean);
        if (viejos.length) await cli.query('DELETE FROM calendar.meetings WHERE id = ANY($1)', [viejos]);
      }
      const pub = !!x.s.publicaciones;
      const finMin = Math.min(23 * 60 + 59, x.hh * 60 + x.mm + (pub ? 15 : 30));
      const finHora = `${String(Math.floor(finMin / 60)).padStart(2, '0')}:${String(finMin % 60).padStart(2, '0')}`;
      const titulo = `${pub ? 'Publicación' : x.tipo === 'inicio' ? 'Inicia' : 'Meta'}${x.m.etiqueta ? ' ' + x.m.etiqueta : ''}: ${x.m.titulo}`.slice(0, 200);
      const desc = pub ? [`${d.codigo} · ${d.titulo}`, `Sección: ${x.s.titulo}`, x.m.linea ? `Línea: ${x.m.linea}` : '', x.m.criterio, x.m.guion ? `Guion (voz):\n${x.m.guion}` : '',
        x.m.hashtags ? `Hashtags: ${x.m.hashtags}` : '', x.areas.length ? `Derivado a: ${x.areas.join(', ')}` : '', x.resp.length ? `Responsables: ${x.resp.map(p => p.nombre).join(', ')}` : ''].filter(Boolean).join('\n') : [`${d.codigo} · ${d.titulo}`, `Sección: ${x.s.titulo}`, x.m.criterio ? `Detalle: ${x.m.criterio}` : '',
        x.m.inicio || x.m.fin ? `Periodo: ${x.m.inicio || '—'} al ${x.m.fin || '—'}` : '', `En el documento: ${x.m.responsable_area || '—'}`,
        x.areas.length ? `Derivado a: ${x.areas.join(', ')}` : '', x.resp.length ? `Responsables: ${x.resp.map(p => p.nombre).join(', ')}` : ''].filter(Boolean).join('\n');
      // Un evento por área derivada (aparece en el calendario de cada área); las personas van en el primero
      const destinos = x.areas.length ? x.areas : [x.resp[0].area || d.area];
      const ids = [];
      for (let k = 0; k < destinos.length; k++) {
        const id = crypto.randomUUID(); ids.push(id);
        await cli.query(`INSERT INTO calendar.meetings (id, title, description, motivo, modality, meeting_date, start_time, end_time, area, meeting_type, created_by)
          VALUES ($1,$2,$3,$4,'virtual',$5,$6,$7,$8,$9,$10)`,
          [id, titulo, desc, `Cronograma de ${d.codigo}`, x.fecha, x.hora, finHora, canonArea(destinos[k]) || d.area, pub ? 'Publicación' : x.tipo === 'inicio' ? 'Inicio de meta' : 'Meta del documento', req.user.id]);
        if (k === 0) for (const p of x.resp) {
          await cli.query(`INSERT INTO calendar.meeting_participants (id, meeting_id, participant_type, user_id, role, time_range, modality)
            VALUES ($1,$2,'internal',$3,'Responsable de la meta', tsrange(($4::date + $5::time)::timestamp, ($4::date + $6::time)::timestamp, '[)'), 'virtual')`,
            [crypto.randomUUID(), id, p.id, x.fecha, x.hora, finHora]);
        }
      }
      await cli.query(`INSERT INTO doc.cronograma (documento_id, tabla, meta_idx, tipo, meeting_id, meeting_ids, responsable_id, responsables, areas, fecha, hora, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (documento_id, tabla, meta_idx, tipo) DO UPDATE SET meeting_id = EXCLUDED.meeting_id, meeting_ids = EXCLUDED.meeting_ids, responsable_id = EXCLUDED.responsable_id,
          responsables = EXCLUDED.responsables, areas = EXCLUDED.areas, fecha = EXCLUDED.fecha, hora = EXCLUDED.hora, creado_por = EXCLUDED.creado_por, creado_en = now()`,
        [d.id, x.s.tabla, x.m.idx, x.tipo, ids[0], ids, x.resp[0] ? x.resp[0].id : null, x.resp.map(p => p.id), x.areas, x.fecha, x.hora, quien.usuario]);
      hechos.push({ pub, tabla: x.s.tabla, idx: x.m.idx, tipo: x.tipo, fecha: x.fecha, hora: x.hora, titulo, areas: x.areas, usuarios: x.resp.map(p => p.username) });
    }
  });
  // Un aviso por persona con todas sus metas
  const porPersona = {};
  const delArea = {};
  for (const sig of [...new Set(hechos.flatMap(h => h.areas))]) delArea[sig] = (await C.personasDelArea(sig, 9).catch(() => [])).map(r => r.usuario.toLowerCase());
  for (const h of hechos) {
    const us = new Set([...h.usuarios.map(u => u.toLowerCase()), ...h.areas.flatMap(a => delArea[a] || [])]);
    for (const u of us) (porPersona[u] = porPersona[u] || []).push(h);
  }
  const fmt = f => f.split('-').reverse().join('/');
  for (const [usuario, lista] of Object.entries(porPersona)) {
    N.aUsuarios([usuario], {
      titulo: `${d.codigo}: ${lista.length === 1 ? (lista[0].pub ? 'tienes una publicación programada' : 'tienes una meta programada') : `tienes ${lista.length} ${lista.every(h => h.pub) ? 'publicaciones' : lista.some(h => h.pub) ? 'metas y publicaciones' : 'metas'} programadas`}`,
      texto: lista.slice(0, 12).map(h => `${h.titulo.slice(0, 70)} · ${fmt(h.fecha)} ${h.hora}${h.areas.length ? ' · ' + h.areas.join(', ') : ''}`).join('\n') + (lista.length > 12 ? `\n… y ${lista.length - 12} más.` : '') + '\nLas verás en tu Calendario.',
      modulo: 'CALENDARIO', tipo: 'META', referencia: d.codigo,
    });
  }
  res.json({ ok: true, programadas: hechos.length, personas: Object.keys(porPersona).length });
}));

router.get('/por-codigo/:codigo', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const d = await docPorCodigo(req.params.codigo);
  if (!d) throw new Rechazo(404, 'No existe un documento con ese código');
  const ruta = await rutaDe(d.id);
  if (!puedeVer(quien, d, ruta)) throw new Rechazo(403, 'No tienes acceso a este documento');
  res.json({ ok: true, data: { ...salida(d, ruta), edicion: estadoEdicion(d, ruta, quien.usuario) } });
}));

/* Contenido de un documento que nace en otro módulo, para quien debe revisarlo o aprobarlo
   desde su propio módulo (ej. DST u ODACL aprueban un acta sin tener el módulo de TI). */
router.get('/:codigo/contenido', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const d = await docPorCodigo(req.params.codigo);
  if (!d) throw new Rechazo(404, 'No existe un documento con ese código');
  const ruta = await rutaDe(d.id);
  if (!puedeVer(quien, d, ruta)) throw new Rechazo(403, 'No tienes acceso a este documento');
  let contenido = null;
  if (d.modulo === 'TI-ACTAS' && d.id_origen) {
    const { rows } = await pool.query(`SELECT a.tipo, a.estado, a.version, to_char(a.fecha_emision, 'YYYY-MM-DD') AS fecha_emision, a.resumen,
        a.datos->>'auditor' AS auditor, a.datos->'hallazgos' AS hallazgos, a.datos->'controles' AS controles, p.name AS proyecto, p.code AS proyecto_codigo
      FROM ti.auditorias_calidad a LEFT JOIN ti.projects p ON p.id = a.project_id WHERE a.id = $1`, [d.id_origen]).catch(() => ({ rows: [] }));
    const a = rows[0];
    if (a) contenido = {
      clase: 'acta', tipo: a.tipo, estado: a.estado, version: a.version, fecha_emision: a.fecha_emision, auditor: a.auditor,
      proyecto: a.proyecto, proyecto_codigo: a.proyecto_codigo, resumen: a.resumen || {},
      hallazgos: (Array.isArray(a.hallazgos) ? a.hallazgos : []).map(h => ({ id: h.id, titulo: h.titulo, severidad: h.severidad, estado: h.estado, fecha_limite: h.fecha_limite })),
      controles: (Array.isArray(a.controles) ? a.controles : []).map(x => ({ dominio: x.dominio, items: (x.items || []).map(i => ({ ref: i.ref, control: i.control, cumple: i.cumple })) })),
    };
  }
  if (d.modulo === 'COMERCIAL' && d.tipo && String(d.tipo).trim() === 'PRF') {
    const { rows } = await pool.query('SELECT * FROM comercial.proformas WHERE id = $1', [d.id_origen || d.codigo]).catch(() => ({ rows: [] }));
    const p = rows[0];
    if (p) contenido = {
      clase: 'proforma', cliente: p.cliente_nombre, producto: p.producto_nombre, tipo: p.tipo, moneda: p.moneda, version: p.version_actual || 1,
      subtotal_neto: Number(p.subtotal_neto), igv: Number(p.igv_monto), total: Number(p.total), descuento_pct: Number(p.descuento_pct),
      bajo_minimo: !!p.bajo_minimo, precio_minimo: p.precio_minimo == null ? null : Number(p.precio_minimo), justificacion_minimo: p.justificacion_minimo || null,
      venta_grande: !!p.venta_grande,
      items: (Array.isArray(p.items) ? p.items : []).map(i => ({ descripcion: i.descripcion, cantidad: i.cantidad, precio: i.precio, subtotal: i.subtotal })),
    };
  }
  if (d.modulo === 'DOCUMENTACION' && d.id_origen) {
    const { rows } = await pool.query(`SELECT i.tipo_doc, i.plantilla, i.titulo, i.version, i.clasificacion, i.area_destino,
        to_char(i.fecha_emision, 'YYYY-MM-DD') AS fecha_emision, to_char(i.fecha_limite, 'YYYY-MM-DD') AS fecha_limite,
        i.datos, p.name AS proyecto, p.code AS proyecto_codigo
      FROM ti.informes_estado i LEFT JOIN ti.projects p ON p.id = i.project_id WHERE i.id = $1`, [d.id_origen]).catch(() => ({ rows: [] }));
    const x = rows[0];
    if (x) contenido = {
      clase: 'documentacion', tipo: x.tipo_doc, plantilla: x.plantilla, titulo: x.titulo, version: x.version,
      clasificacion: x.clasificacion, area_destino: x.area_destino, fecha_emision: x.fecha_emision, fecha_limite: x.fecha_limite,
      proyecto: x.proyecto, proyecto_codigo: x.proyecto_codigo, datos: x.datos || {},
      // Orden y títulos de la plantilla de ADG, para mostrarlo igual desde otros módulos
      plantilla_secciones: (PLANTILLAS_DOCS[x.tipo_doc] || {}).secciones || null,
      tipo_nombre: (PLANTILLAS_DOCS[x.tipo_doc] || {}).nombre || x.tipo_doc,
    };
  }
  const edicion = estadoEdicion(d, ruta, quien.usuario);
  // Mientras el autor actualiza el documento, quien sigue no ve el contenido (verá la versión nueva al terminar)
  if (edicion.en_edicion && !edicion.mia) contenido = { clase: 'en_edicion', edicion_por: edicion.edicion_por, edicion_desde: edicion.edicion_desde };
  res.json({ ok: true, data: { documento: { ...salida(d, ruta), edicion }, contenido } });
}));

/* ─── Crear borrador ───────────────────────────────────────────────── */
async function crearBorrador(cli, quien, b) {
  const tipo = await C.tipoPorSigla(b.tipo);
  if (!tipo || !tipo.activo) throw new Rechazo(400, 'Elige un tipo de documento válido');
  const areas = await listarAreas();
  const area = String(b.area || quien.sigla || '').trim().toUpperCase();
  if (!areas.some(a => a.sigla === area)) throw new Rechazo(400, `El área ${area || '(vacía)'} no está activa en el catálogo de ORH`);
  const fijas = C.AREA_DUENA_FIJA[tipo.sigla];
  if (fijas && !fijas.includes(area)) throw new Rechazo(400, `Los documentos ${tipo.sigla} pertenecen a ${fijas.join(' / ')}`);
  const permiso = C.puedeEmitir(quien, area, tipo);
  if (!permiso.ok) throw new Rechazo(403, permiso.error);
  if (!limpio(b.titulo)) throw new Rechazo(400, 'Escribe el título del documento');
  if (limpio(b.enlace_externo) && !/^https:\/\/\S+$/i.test(b.enlace_externo.trim())) throw new Rechazo(400, 'El enlace debe empezar con https://');
  const destino = limpio(b.area_destino) ? b.area_destino.trim().toUpperCase() : null;
  if (destino && !areas.some(a => a.sigla === destino)) throw new Rechazo(400, `El área destino ${destino} no existe`);
  if (tipo.sigla === 'SOL' && !destino) throw new Rechazo(400, 'Una solicitud necesita el área destino');
  let reemplaza = null;
  if (limpio(b.reemplaza_a)) {
    reemplaza = await docPorCodigo(b.reemplaza_a, cli);
    if (!reemplaza || !reemplaza.codigo) throw new Rechazo(400, 'El documento a reemplazar no existe');
    if (reemplaza.area !== area || String(reemplaza.tipo).trim() !== tipo.sigla) throw new Rechazo(400, 'Solo se reemplaza un documento de la misma área y tipo');
    if (tipo.clase !== 'DOCUMENTO') throw new Rechazo(400, 'Solo los documentos (no los versionados ni los registros) se reemplazan');
    if (['ANULADO', 'RECHAZADO'].includes(reemplaza.estado)) throw new Rechazo(409, `${reemplaza.codigo} ya está ${reemplaza.estado.toLowerCase()}`);
  }
  if (limpio(b.referencia) && !(await docPorCodigo(b.referencia, cli))) throw new Rechazo(400, `No existe el documento de referencia ${b.referencia}`);
  // Áreas que revisan (informes y planes): siglas activas, sin repetir ni incluir al área dueña
  let revisores = null;
  if (Array.isArray(b.revisores) && b.revisores.length) {
    if (!C.TIPOS_CON_REVISORES.includes(tipo.sigla)) throw new Rechazo(400, `Las áreas que revisan solo se eligen en ${C.TIPOS_CON_REVISORES.join(' y ')}`);
    revisores = [...new Set(b.revisores.map(x => String(x).trim().toUpperCase()))].filter(x => x && x !== area);
    const malas = revisores.filter(x => !areas.some(a => a.sigla === x));
    if (malas.length) throw new Rechazo(400, `Áreas que no existen o están inactivas: ${malas.join(', ')}`);
    if (revisores.length > 8) throw new Rechazo(400, 'Elige como máximo 8 áreas revisoras');
    if (!revisores.length) revisores = null;
  }
  const { rows } = await cli.query(`INSERT INTO doc.documentos
      (area, tipo, detalle, titulo, estado, area_destino, elevar_adg, formato_codigo, formato_version, referencia, referencia_version,
       reemplaza_a, codigo_anterior, modulo, id_origen, enlace_externo, fecha_documento, creado_por, revisores)
    VALUES ($1,$2,$3,$4,'BORRADOR',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
    [area, tipo.sigla, limpio(b.detalle), b.titulo.trim(), destino, !!b.elevar_adg, limpio(b.formato_codigo),
      b.formato_version ? Number(b.formato_version) : null, limpio(b.referencia), b.referencia_version ? Number(b.referencia_version) : null,
      reemplaza ? reemplaza.codigo : null, limpio(b.codigo_anterior), limpio(b.modulo), limpio(b.id_origen), limpio(b.enlace_externo),
      limpio(b.fecha_documento), quien.usuario, revisores]);
  return { doc: rows[0], tipo };
}

/* Emite: asigna el código y lo envía a su ruta (o lo deja en su estado final si no tiene ruta) */
async function emitir(cli, quien, docId) {
  const doc = await docPorId(docId, cli, true);
  if (!doc) throw new Rechazo(404, 'Documento no encontrado');
  if (doc.estado !== 'BORRADOR' || doc.codigo) throw new Rechazo(409, 'Este documento ya fue emitido');
  if (String(doc.creado_por).toLowerCase() !== quien.usuario.toLowerCase() && !quien.esADG) throw new Rechazo(403, 'Solo quien creó el borrador puede emitirlo');
  const tipo = await C.tipoPorSigla(doc.tipo);
  const permiso = C.puedeEmitir(quien, doc.area, tipo);
  if (!permiso.ok) throw new Rechazo(403, permiso.error);
  // pg entrega DATE como medianoche local: getFullYear() da el año escrito en la fecha
  const anioOriginal = f => (f instanceof Date ? f.getFullYear() : Number(String(f).slice(0, 4)));
  const anio = tipo.lleva_anio ? (doc.fecha_documento && doc.modulo === 'EXTERNO' ? anioOriginal(doc.fecha_documento) : C.anioLima()) : 0;
  const numero = await C.siguienteNumero(cli, doc.area, tipo.sigla, anio);
  const codigo = C.formatearCodigo(doc.area, tipo, anio, numero);
  const pasos = doc.modulo === 'EXTERNO' ? [] : C.rutaPara(tipo, doc);
  const estado = pasos.length ? 'EN RUTA' : C.estadoFinal(tipo);
  await cli.query(`UPDATE doc.documentos SET codigo = $2, anio = $3, numero = $4, estado = $5, emitido_en = now(), actualizado_en = now(),
    version_aceptada = NULL WHERE id = $1`, [doc.id, codigo, anio || null, numero, estado]);
  const emitido = { ...doc, codigo };
  await anotar(cli, emitido, quien, 'CREA', { orden: 0, area: doc.area, comentario: doc.modulo === 'EXTERNO' ? 'Registrado como documento externo' : null });
  let orden = 1;
  for (const p of pasos) {
    await cli.query('INSERT INTO doc.ruta (documento_id, ronda, orden, area, accion, nivel_min, planificado, cargo) VALUES ($1,1,$2,$3,$4,$5,true,$6)',
      [doc.id, orden++, p.area, p.accion, p.nivel_min || null, p.cargo || null]);
  }
  if (tipo.sigla === 'FMT' && !pasos.length) {
    await cli.query("INSERT INTO doc.versiones (documento_id, version, estado, creado_por) VALUES ($1, 1, 'VIGENTE', $2)", [doc.id, quien.usuario]);
  }
  if (pasos.length) N.pasoDocumento({ ...doc, codigo }, pasos[0]); // aviso a quien le toca el primer paso
  // Reemplazo: si el tipo no tiene ruta, el anterior se anula ya; si tiene, al aprobarse el nuevo
  if (doc.reemplaza_a && !pasos.length) await anularPorReemplazo(cli, quien, doc.reemplaza_a, codigo);
  return { ...(await docPorId(doc.id, cli)) };
}

async function anularPorReemplazo(cli, quien, codigoViejo, codigoNuevo) {
  const viejo = await docPorCodigo(codigoViejo, cli);
  if (!viejo || ['ANULADO', 'RECHAZADO'].includes(viejo.estado)) return;
  await cli.query(`UPDATE doc.documentos SET estado = 'ANULADO', reemplazado_por = $2, motivo_anulacion = $3, actualizado_en = now() WHERE id = $1`,
    [viejo.id, codigoNuevo, `Reemplazado por ${codigoNuevo}`]);
  await anotar(cli, viejo, quien, 'ANULA', { orden: 999, area: viejo.area, comentario: `Anulado – reemplazado por ${codigoNuevo}` });
}

router.post('/', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const b = req.body || {};
  if (b.modulo && String(b.modulo).toUpperCase() === 'EXTERNO') throw new Rechazo(400, 'Usa «Registrar documento externo»');
  const out = await enTransaccion(async cli => {
    const { doc } = await crearBorrador(cli, quien, b);
    return b.emitir ? emitir(cli, quien, doc.id) : doc;
  });
  res.status(201).json({ ok: true, data: salida(out) });
}));

router.post('/:id/emitir', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const out = await enTransaccion(cli => emitir(cli, quien, req.params.id));
  res.json({ ok: true, data: salida(out) });
}));

/* Editar un borrador (solo quien lo creó) */
router.put('/:id', manejar(async (req, res) => {
  const d = await docPorId(req.params.id);
  if (!d) throw new Rechazo(404, 'Documento no encontrado');
  if (d.estado !== 'BORRADOR') throw new Rechazo(409, 'Un documento emitido no se edita: anúlalo y emite uno nuevo que lo reemplace');
  if (String(d.creado_por).toLowerCase() !== req.user.username.toLowerCase()) throw new Rechazo(403, 'Solo quien creó el borrador puede editarlo');
  const b = req.body || {};
  const { rows } = await pool.query(`UPDATE doc.documentos SET titulo = COALESCE($2, titulo), detalle = COALESCE($3, detalle),
      area_destino = COALESCE($4, area_destino), elevar_adg = COALESCE($5, elevar_adg), referencia = COALESCE($6, referencia), actualizado_en = now()
    WHERE id = $1 RETURNING *`, [d.id, limpio(b.titulo), limpio(b.detalle), limpio(b.area_destino) && b.area_destino.toUpperCase(),
    b.elevar_adg === undefined ? null : !!b.elevar_adg, limpio(b.referencia)]);
  res.json({ ok: true, data: salida(rows[0]) });
}));

/* Eliminar: solo un borrador nunca emitido, y solo quien lo creó */
router.delete('/:id', manejar(async (req, res) => {
  const d = await docPorId(req.params.id);
  if (!d) throw new Rechazo(404, 'Documento no encontrado');
  if (d.estado !== 'BORRADOR' || d.codigo) throw new Rechazo(409, 'Lo emitido no se elimina: se anula (documentos), se desactiva (clientes y proyectos) o se cierra (casos)');
  if (String(d.creado_por).toLowerCase() !== req.user.username.toLowerCase()) throw new Rechazo(403, 'Solo quien creó el borrador puede eliminarlo');
  await pool.query('DELETE FROM doc.documentos WHERE id = $1', [d.id]);
  res.json({ ok: true });
}));

/* ─── Ruta: revisar, observar, aprobar, rechazar, archivar ─────────── */
router.post('/:codigo/ruta', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const accion = String((req.body || {}).accion || '').toUpperCase();
  const comentario = (req.body || {}).comentario;
  if (!['REVISA', 'OBSERVA', 'APRUEBA', 'RECHAZA', 'ARCHIVA'].includes(accion)) throw new Rechazo(400, 'Acción no válida');
  const out = await enTransaccion(async cli => {
    const base = await docPorCodigo(req.params.codigo, cli);
    if (!base || !base.codigo) throw new Rechazo(404, 'Documento no encontrado');
    const d = await docPorId(base.id, cli, true);
    const tipo = await C.tipoPorSigla(d.tipo);
    if (accion === 'ARCHIVA') {
      if (!['APROBADO'].includes(d.estado)) throw new Rechazo(409, 'Solo se archiva un documento aprobado');
      const p = C.puedeEmitir(quien, d.area, { ...tipo, emite_nivel_min: 3 });
      if (!p.ok) throw new Rechazo(403, 'Archivar le corresponde a un nivel N3 o superior del área dueña (o ADG)');
      await cli.query("UPDATE doc.documentos SET estado = 'ARCHIVADO', actualizado_en = now() WHERE id = $1", [d.id]);
      await anotar(cli, d, quien, 'ARCHIVA', { orden: 998, area: d.area, comentario });
      return d.id;
    }
    if (d.estado === 'EN RUTA' && candadoActivo(d)) throw new Rechazo(409, `${d.edicion_por} está actualizando el documento. Cuando termine podrás verlo y marcarlo.`);
    const revVista = (req.body || {}).revision;
    const sinDato = revVista === undefined || revVista === null || revVista === '';
    if (d.estado === 'EN RUTA' && ['REVISA', 'APRUEBA', 'OBSERVA', 'RECHAZA'].includes(accion) && (sinDato ? Number(d.revision || 0) > 0 : Number(revVista) !== Number(d.revision || 0)))
      throw Object.assign(new Rechazo(409, 'El documento fue actualizado por su autor. Vuelve a abrirlo y revisa la versión nueva antes de marcarlo.'), { recargar: true });
    if (d.estado !== 'EN RUTA') throw new Rechazo(409, d.estado === 'OBSERVADO' ? 'El documento está observado: espera a que quien lo creó lo corrija y lo reenvíe' : `El documento está ${d.estado.toLowerCase()}`);
    const ruta = await rutaDe(d.id, cli);
    const paso = pendiente(ruta);
    if (!paso) throw new Rechazo(409, 'El documento no tiene pasos pendientes');
    if (accion === 'APRUEBA' && paso.accion === 'REVISA') throw new Rechazo(409, 'El paso pendiente es una revisión: usa «Revisado»');
    if (accion === 'REVISA' && paso.accion === 'APRUEBA') throw new Rechazo(409, 'El paso pendiente es una aprobación: usa «Aprobar»');
    if (accion === 'RECHAZA' && paso.accion !== 'APRUEBA') throw new Rechazo(409, 'Solo quien aprueba puede rechazar; en una revisión usa «Observar»');
    const permiso = await C.puedeActuar(quien, { ...paso, accion: accion === 'OBSERVA' || accion === 'RECHAZA' ? paso.accion : accion }, d);
    if (!permiso.ok) throw new Rechazo(403, permiso.error);
    const bloqueo = bloqueoPorModulo(quien, paso, req);
    if (bloqueo) throw new Rechazo(403, bloqueo);
    if (['OBSERVA', 'RECHAZA'].includes(accion) && !limpio(comentario)) throw new Rechazo(400, accion === 'OBSERVA' ? 'Escribe la observación' : 'Escribe el motivo del rechazo');
    if (accion === 'OBSERVA') {
      await anotar(cli, d, quien, 'OBSERVA', { ronda: paso.ronda, orden: paso.orden, area: paso.area, comentario, motivo: permiso.motivo });
      await cli.query("UPDATE doc.documentos SET estado = 'OBSERVADO', actualizado_en = now() WHERE id = $1", [d.id]);
      return d.id;
    }
    if (accion === 'RECHAZA') {
      await anotar(cli, d, quien, 'RECHAZA', { ronda: paso.ronda, orden: paso.orden, area: paso.area, comentario, motivo: permiso.motivo });
      await cli.query("UPDATE doc.ruta SET fecha = now(), usuario = $2, comentario = 'Rechazado' WHERE id = $1", [paso.id, quien.usuario]);
      // Una versión nueva de proforma o formato rechazada no anula lo anterior: vuelve a la versión previa
      if (tipo.clase === 'VERSIONADO' && d.version > 1) {
        await cli.query(`UPDATE doc.documentos SET version = version - 1, estado = $2, actualizado_en = now() WHERE id = $1`, [d.id, C.estadoFinal(tipo)]);
      } else {
        await cli.query("UPDATE doc.documentos SET estado = 'RECHAZADO', actualizado_en = now() WHERE id = $1", [d.id]);
      }
      return d.id;
    }
    await cli.query(`UPDATE doc.ruta SET usuario = $2, usuario_nombre = $3, usuario_cargo = $4, comentario = $5, motivo = $6, fecha = now() WHERE id = $1`,
      [paso.id, quien.usuario, quien.nombre, quien.cargo, limpio(comentario), permiso.motivo]);
    const queda = (await rutaDe(d.id, cli)).some(p => p.ronda === paso.ronda && p.planificado && !p.fecha);
    if (!queda) {
      await cli.query('UPDATE doc.documentos SET estado = $2, actualizado_en = now() WHERE id = $1', [d.id, C.estadoFinal(tipo)]);
      if (tipo.sigla === 'FMT') {
        await cli.query("UPDATE doc.versiones SET estado = 'OBSOLETA' WHERE documento_id = $1 AND estado = 'VIGENTE'", [d.id]);
        await cli.query("INSERT INTO doc.versiones (documento_id, version, estado, creado_por) VALUES ($1,$2,'VIGENTE',$3) ON CONFLICT (documento_id, version) DO UPDATE SET estado = 'VIGENTE'", [d.id, d.version, d.creado_por]);
      }
      if (d.reemplaza_a) await anularPorReemplazo(cli, quien, d.reemplaza_a, d.codigo);
    }
    return d.id;
  });
  const d = await docPorId(out);
  const rutaNueva = await rutaDe(d.id);
  avisarTrasPaso(d, rutaNueva, accion, quien, comentario);
  res.json({ ok: true, data: salida(d, rutaNueva) });
}));

/* Avisos después de actuar en la ruta: al siguiente paso, o a quien creó el documento */
function avisarTrasPaso(d, ruta, accion, quien, comentario) {
  const sig = pendiente(ruta);
  if (['REVISA', 'APRUEBA'].includes(accion) && sig && d.estado === 'EN RUTA') return N.pasoDocumento(d, sig);
  const que = accion === 'OBSERVA' ? 'tiene observaciones' : accion === 'RECHAZA' ? 'fue rechazado' : ['REVISA', 'APRUEBA'].includes(accion) ? `quedó ${String(d.estado).toLowerCase()}` : null;
  if (que && d.creado_por) N.aUsuarios([d.creado_por], { titulo: `${d.codigo} ${que}`, texto: `${quien.nombre} (${quien.sigla || ''})${comentario ? ': ' + String(comentario).slice(0, 300) : ''}`, modulo: 'DOCUMENTOS', tipo: accion, referencia: d.codigo });
}

/* Abrir o terminar la edición en ruta (solo el autor, solo antes de la primera revisión) */
router.post('/:codigo/edicion', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const abrir = !!(req.body || {}).abrir;
  const out = await enTransaccion(async cli => {
    const base = await docPorCodigo(req.params.codigo, cli);
    if (!base || !base.codigo) throw new Rechazo(404, 'Documento no encontrado');
    const d = await docPorId(base.id, cli, true);
    if (!esAutor(d, quien.usuario)) throw new Rechazo(403, 'Solo quien creó el documento puede editarlo en ruta');
    const ruta = await rutaDe(d.id, cli);
    const paso = pendiente(ruta);
    if (abrir) {
      if (!ventanaEdicion(d, ruta)) throw new Rechazo(409, 'Ya no se puede editar: un área ya lo revisó. Si hay que cambiarlo, pide que lo observen o anúlalo y emite uno nuevo.');
      if (!candadoActivo(d) || String(d.edicion_por).toLowerCase() !== quien.usuario.toLowerCase()) {
        await cli.query('UPDATE doc.documentos SET edicion_por = $2, edicion_desde = now(), edicion_latido = now(), revision = revision + 1, actualizado_en = now() WHERE id = $1', [d.id, quien.usuario]);
        await anotar(cli, d, quien, 'EDITA', { ronda: paso ? paso.ronda : 1, orden: paso ? paso.orden : 0, area: d.area, comentario: 'Abrió la edición antes de la revisión' });
      }
    } else if (d.edicion_por) {
      await cli.query('UPDATE doc.documentos SET edicion_por = NULL, edicion_desde = NULL, edicion_latido = NULL, revision = revision + 1, actualizado_en = now() WHERE id = $1', [d.id]);
      await anotar(cli, d, quien, 'EDITA', { ronda: paso ? paso.ronda : 1, orden: paso ? paso.orden : 0, area: d.area, comentario: limpio((req.body || {}).comentario) || 'Terminó la edición: versión actualizada' });
    }
    return d.id;
  });
  const d = await docPorId(out);
  const ruta = await rutaDe(d.id);
  if (!abrir && d.estado === 'EN RUTA') {
    const sig = pendiente(ruta);
    if (sig) N.pasoDocumento(d, sig); // quien sigue: ya puede ver la versión actualizada
  }
  res.json({ ok: true, data: { ...salida(d, ruta), edicion: estadoEdicion(d, ruta, quien.usuario) } });
}));

/* Quien creó un documento observado lo corrige y lo reenvía (conserva su código) */
router.post('/:codigo/reenviar', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const d = await docPorCodigo(req.params.codigo);
  if (!d || d.estado !== 'OBSERVADO') throw new Rechazo(409, 'Solo se reenvía un documento observado');
  if (String(d.creado_por).toLowerCase() !== quien.usuario.toLowerCase()) throw new Rechazo(403, 'Solo quien creó el documento puede reenviarlo');
  await enTransaccion(async cli => {
    const paso = pendiente(await rutaDe(d.id, cli));
    await anotar(cli, d, quien, 'CREA', { ronda: paso ? paso.ronda : 1, orden: paso ? paso.orden : 0, area: d.area, comentario: limpio((req.body || {}).comentario) || 'Corregido y reenviado' });
    await cli.query("UPDATE doc.documentos SET estado = 'EN RUTA', actualizado_en = now() WHERE id = $1", [d.id]);
  });
  const rutaR = await rutaDe(d.id);
  N.pasoDocumento(d, pendiente(rutaR)); // reenviado: avisa a quien le toca
  res.json({ ok: true, data: salida(await docPorId(d.id), rutaR) });
}));

/* ─── Versiones (proformas y formatos) ─────────────────────────────── */
router.post('/:codigo/version', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const out = await enTransaccion(async cli => {
    const base = await docPorCodigo(req.params.codigo, cli);
    if (!base || !base.codigo) throw new Rechazo(404, 'Documento no encontrado');
    const d = await docPorId(base.id, cli, true);
    const tipo = await C.tipoPorSigla(d.tipo);
    if (tipo.clase !== 'VERSIONADO') throw new Rechazo(409, 'Solo las proformas y los formatos tienen versiones');
    if (d.estado === 'ACEPTADA') throw new Rechazo(409, 'La proforma ya fue aceptada: su versión quedó bloqueada. Para negociar algo distinto, emite una proforma nueva.');
    if (['ANULADO', 'RECHAZADO', 'EN RUTA', 'OBSERVADO'].includes(d.estado)) throw new Rechazo(409, `No se crea una versión nueva mientras está ${d.estado.toLowerCase()}`);
    const permiso = C.puedeEmitir(quien, d.area, tipo);
    if (!permiso.ok) throw new Rechazo(403, permiso.error);
    const version = d.version + 1;
    const pasos = C.rutaPara(tipo, d);
    const ronda = Math.max(1, ...(await rutaDe(d.id, cli)).map(p => p.ronda)) + 1;
    await anotar(cli, d, quien, 'CREA', { ronda, orden: 0, area: d.area, comentario: limpio((req.body || {}).comentario) || `Versión ${version}` });
    let orden = 1;
    for (const p of pasos) await cli.query('INSERT INTO doc.ruta (documento_id, ronda, orden, area, accion, nivel_min, planificado, cargo) VALUES ($1,$2,$3,$4,$5,$6,true,$7)', [d.id, ronda, orden++, p.area, p.accion, p.nivel_min || null, p.cargo || null]);
    await cli.query('UPDATE doc.documentos SET version = $2, estado = $3, actualizado_en = now() WHERE id = $1', [d.id, version, pasos.length ? 'EN RUTA' : C.estadoFinal(tipo)]);
    if (tipo.sigla === 'FMT' && !pasos.length) {
      await cli.query("UPDATE doc.versiones SET estado = 'OBSOLETA' WHERE documento_id = $1 AND estado = 'VIGENTE'", [d.id]);
      await cli.query("INSERT INTO doc.versiones (documento_id, version, estado, creado_por) VALUES ($1,$2,'VIGENTE',$3)", [d.id, version, quien.usuario]);
    }
    return d.id;
  });
  const d = await docPorId(out);
  const rutaV = await rutaDe(d.id);
  if (d.estado === 'EN RUTA') N.pasoDocumento(d, pendiente(rutaV)); // versión nueva: vuelve a aprobación
  res.json({ ok: true, data: salida(d, rutaV) });
}));

/* Proforma aceptada por el cliente: la versión queda bloqueada */
router.post('/:codigo/aceptar', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const d = await docPorCodigo(req.params.codigo);
  if (!d || String(d.tipo).trim() !== 'PRF') throw new Rechazo(404, 'Proforma no encontrada');
  if (d.estado !== 'EMITIDA') throw new Rechazo(409, d.estado === 'ACEPTADA' ? 'La proforma ya estaba aceptada' : `Una proforma ${d.estado.toLowerCase()} no se puede aceptar`);
  const permiso = C.puedeEmitir(quien, d.area, await C.tipoPorSigla('PRF'));
  if (!permiso.ok) throw new Rechazo(403, permiso.error);
  await enTransaccion(async cli => {
    await cli.query("UPDATE doc.documentos SET estado = 'ACEPTADA', version_aceptada = version, actualizado_en = now() WHERE id = $1", [d.id]);
    await anotar(cli, d, quien, 'APRUEBA', { orden: 997, area: d.area, comentario: `Aceptada por el cliente (v${d.version})` });
  });
  res.json({ ok: true, data: salida(await docPorId(d.id)) });
}));

/* ─── Anular ───────────────────────────────────────────────────────── */
router.post('/:codigo/anular', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const motivo = limpio((req.body || {}).motivo);
  if (!motivo) throw new Rechazo(400, 'Escribe el motivo de la anulación');
  const d = await docPorCodigo(req.params.codigo);
  if (!d || !d.codigo) throw new Rechazo(404, 'Documento no encontrado');
  const tipo = await C.tipoPorSigla(d.tipo);
  if (tipo.clase === 'REGISTRO') throw new Rechazo(409, tipo.sigla === 'CAS' ? 'Un caso no se anula: se cierra' : 'Un registro no se anula: se desactiva');
  if (['ANULADO', 'RECHAZADO'].includes(d.estado)) throw new Rechazo(409, `El documento ya está ${d.estado.toLowerCase()}`);
  const p = C.puedeEmitir(quien, d.area, { ...tipo, emite_nivel_min: 3 });
  if (!p.ok) throw new Rechazo(403, 'Anular le corresponde a un nivel N3 o superior del área dueña (o ADG)');
  await enTransaccion(async cli => {
    await cli.query("UPDATE doc.documentos SET estado = 'ANULADO', motivo_anulacion = $2, actualizado_en = now() WHERE id = $1", [d.id, motivo]);
    await anotar(cli, d, quien, 'ANULA', { orden: 999, area: d.area, comentario: motivo });
  });
  res.json({ ok: true, data: salida(await docPorId(d.id)) });
}));

/* ─── Registros: activar, desactivar, cerrar, reabrir ──────────────── */
router.post('/:codigo/estado', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const estado = String((req.body || {}).estado || '').toUpperCase();
  const d = await docPorCodigo(req.params.codigo);
  if (!d || !d.codigo) throw new Rechazo(404, 'Registro no encontrado');
  const tipo = await C.tipoPorSigla(d.tipo);
  if (tipo.clase !== 'REGISTRO') throw new Rechazo(409, 'Solo los clientes, proyectos y casos cambian de estado así');
  const validos = tipo.sigla === 'CAS' ? ['ABIERTO', 'CERRADO'] : ['ACTIVO', 'INACTIVO'];
  if (!validos.includes(estado)) throw new Rechazo(400, `Estado no válido: usa ${validos.join(' o ')}`);
  const p = C.puedeEmitir(quien, d.area, tipo);
  if (!p.ok) throw new Rechazo(403, p.error);
  await enTransaccion(async cli => {
    await cli.query('UPDATE doc.documentos SET estado = $2, actualizado_en = now() WHERE id = $1', [d.id, estado]);
    await anotar(cli, d, quien, 'ARCHIVA', { orden: 996, area: d.area, comentario: `${d.estado} → ${estado}${limpio(req.body.comentario) ? ': ' + req.body.comentario.trim() : ''}` });
  });
  res.json({ ok: true, data: salida(await docPorId(d.id)) });
}));

/* ─── Documentos externos (hechos fuera del sistema) ───────────────── */
router.post('/externo', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const b = req.body || {};
  const area = String(b.area || '').trim().toUpperCase();
  if (!(quien.esADG || (quien.sigla === area && quien.nivel && quien.nivel <= 3))) {
    throw new Rechazo(403, 'Pueden registrar documentos externos el Jefe (N3) de cada área, solo para su área, y ADG para cualquier área');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha_documento || '')) throw new Rechazo(400, 'Indica la fecha del documento original');
  if (!limpio(b.enlace_externo) || !/^https:\/\//i.test(b.enlace_externo)) throw new Rechazo(400, 'Pega el enlace de Drive del documento (https://…)');
  const out = await enTransaccion(async cli => {
    const { doc } = await crearBorrador(cli, { ...quien, esADG: true }, { ...b, area, modulo: 'EXTERNO', emitir: false });
    return emitir(cli, { ...quien, esADG: true }, doc.id);
  });
  res.status(201).json({ ok: true, data: salida(out) });
}));

/* Membrete, línea de ruta, firmas y leyendas para imprimir (plantilla común) */
router.get('/membrete/:codigo', manejar(async (req, res) => {
  const quien = await C.quienEs(req.user);
  const d = await docPorCodigo(req.params.codigo);
  if (!d) throw new Rechazo(404, 'Documento no encontrado');
  const ruta = await rutaDe(d.id);
  if (!puedeVer(quien, d, ruta)) throw new Rechazo(403, 'No tienes acceso a este documento');
  const [tipo, empresa] = await Promise.all([C.tipoPorSigla(d.tipo), C.datosEmpresa()]);
  res.json({ ok: true, data: C.datosMembrete(d, ruta, tipo, empresa) });
}));

module.exports = router;
// Para que los módulos (ORH, ODN, OTI…) emitan sus documentos dentro de su propia transacción
module.exports.servicio = { crearBorrador, emitir, docPorCodigo, docPorId, rutaDe, anotar, anularPorReemplazo, Rechazo, candadoActivo, ventanaEdicion, estadoEdicion };
