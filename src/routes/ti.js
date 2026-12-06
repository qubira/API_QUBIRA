'use strict';

const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const { pool } = require('../db');
const cloudinary = require('../config/cloudinary');
const { requireAuth } = require('../middleware/auth');
const { getEmployeeArea } = require('../lib/employeeArea');
const { requireModuleAccess } = require('../lib/moduleAccess');
const DM = require('../lib/docModulo'); // códigos del registro de documentos (CODIFICACION.md)
const { infoCargo } = require('../lib/jerarquia');
const FLUJO = require('../lib/proyectoFlujo'); // etapas y puertas del proyecto

const router = express.Router();
router.use(requireAuth);
/* Este router sirve tanto al panel de TI como al de ADG (comparten
   backend) — cualquier otra área queda fuera, cerrando el hueco de
   que hoy cualquier cuenta autenticada podía llamar estos endpoints. */
router.use(requireModuleAccess('TI', 'ADG', 'GG'));

function uid() { return crypto.randomUUID(); }

/* ============================================================
   Esquema — proyectos, contratos, documentos, whatsapp, emails,
   actividad y requerimientos del área de TI. Las referencias a
   "usuario" (responsible_id, created_by, user_id) apuntan al id
   de la tabla `usuarios` compartida (schema public), no a una
   tabla propia — TI ya no tiene su propia lista de cuentas.
   ============================================================ */
let ready = null;
function ensureSchema() {
  if (!ready) {
    ready = pool.query(`
      CREATE SCHEMA IF NOT EXISTS ti;

      CREATE TABLE IF NOT EXISTS ti.projects (
        id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, client TEXT NOT NULL,
        description TEXT, status TEXT DEFAULT 'pending', progress INTEGER DEFAULT 0,
        budget NUMERIC DEFAULT 0, currency TEXT DEFAULT 'USD', start_date TEXT, end_date TEXT,
        responsible_id INTEGER, priority TEXT DEFAULT 'medium', created_by INTEGER,
        company_name TEXT, company_logo TEXT, id_document_type TEXT, id_document_number TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.document_types (
        id TEXT PRIMARY KEY, label TEXT NOT NULL,
        created_by INTEGER, created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.contracts (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        type TEXT DEFAULT 'contract', title TEXT NOT NULL, amount NUMERIC DEFAULT 0, currency TEXT DEFAULT 'USD',
        status TEXT DEFAULT 'draft', file_path TEXT, file_name TEXT, notes TEXT, signed_date TEXT,
        created_by INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      -- Código del registro de documentos (ODN-CTR / ODN-PRF): ODN gestiona los contratos con clientes
      ALTER TABLE ti.contracts ADD COLUMN IF NOT EXISTS codigo TEXT;

      CREATE TABLE IF NOT EXISTS ti.documents (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        category TEXT DEFAULT 'general', title TEXT NOT NULL, description TEXT,
        file_path TEXT, file_name TEXT, file_size INTEGER, mime_type TEXT, tags TEXT,
        created_by INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      -- Área desde la que se subió el documento (OTI normalmente; ADG o GG cuando Dirección lo carga directo)
      ALTER TABLE ti.documents ADD COLUMN IF NOT EXISTS origen_area TEXT;
      -- Código según la norma de codificación (ÁREA-TIPO-AAAA-NNN), detalle y versión
      ALTER TABLE ti.documents ADD COLUMN IF NOT EXISTS codigo TEXT;
      ALTER TABLE ti.documents ADD COLUMN IF NOT EXISTS detalle TEXT;
      ALTER TABLE ti.documents ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;

      CREATE TABLE IF NOT EXISTS ti.whatsapp_messages (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        contact_name TEXT NOT NULL, phone TEXT, direction TEXT DEFAULT 'received', content TEXT NOT NULL,
        msg_date TIMESTAMPTZ, starred INTEGER DEFAULT 0, created_by INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.emails (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        subject TEXT NOT NULL, from_name TEXT, from_email TEXT, to_email TEXT, body TEXT,
        direction TEXT DEFAULT 'received', email_date TIMESTAMPTZ, starred INTEGER DEFAULT 0, attachments TEXT,
        created_by INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.activities (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        user_id INTEGER, type TEXT NOT NULL, description TEXT NOT NULL, metadata TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.requirements (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        type TEXT DEFAULT 'functional', description TEXT NOT NULL, progress INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.scrum_roles (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        role TEXT NOT NULL, user_id INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.project_technologies (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES ti.projects(id) ON DELETE CASCADE,
        category TEXT NOT NULL, name TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.technology_catalog (
        id TEXT PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL,
        image_url TEXT, created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS technology_catalog_category_name_idx
        ON ti.technology_catalog (category, LOWER(name));
      -- Costo de referencia por lenguaje/herramienta y el rango de margen
      -- que ADG u OPP le suman para armar el precio de propuesta al
      -- cliente. Vive en el mismo catálogo compartido (no en los proyectos)
      -- porque el costo de una tecnología es el mismo sin importar en
      -- cuántos proyectos se use.
      ALTER TABLE ti.technology_catalog ADD COLUMN IF NOT EXISTS costo NUMERIC;
      ALTER TABLE ti.technology_catalog ADD COLUMN IF NOT EXISTS margen_min NUMERIC;
      ALTER TABLE ti.technology_catalog ADD COLUMN IF NOT EXISTS margen_max NUMERIC;
      ALTER TABLE ti.technology_catalog ADD COLUMN IF NOT EXISTS plans JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE ti.technology_catalog ADD COLUMN IF NOT EXISTS moneda TEXT DEFAULT 'PEN';
      ALTER TABLE ti.technology_catalog ADD COLUMN IF NOT EXISTS periodo TEXT DEFAULT 'mes';

      CREATE TABLE IF NOT EXISTS ti.tech_stacks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        project_type TEXT NOT NULL DEFAULT 'Web',
        description TEXT,
        stages JSONB NOT NULL DEFAULT '[]'::jsonb,
        is_quotation BOOLEAN DEFAULT false,
        quotation_margin NUMERIC DEFAULT 0,
        created_by TEXT,
        created_area TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ti.tech_plan_info (
        id TEXT PRIMARY KEY,
        producto_id TEXT,
        producto_nombre TEXT NOT NULL,
        plan_nombre TEXT NOT NULL,
        categoria TEXT DEFAULT 'Web',
        herramientas JSONB DEFAULT '[]'::jsonb,
        precio TEXT,
        descripcion TEXT,
        limites_tecnicos TEXT,
        agregados TEXT,
        que_no_incluye TEXT,
        ejemplo_consumo_mensual TEXT,
        pasa_si_te_pasas_del_limite TEXT,
        cuando_subir TEXT,
        cuota_mensual TEXT,
        limites_archivos TEXT,
        limites_api TEXT,
        cuentas_usuarios TEXT,
        seguridad_control_acceso TEXT,
        entrega_dominio TEXT,
        respaldo_almacenamiento TEXT,
        complementos_ia TEXT,
        video TEXT,
        soporte TEXT,
        plan_no_resuelve TEXT,
        campos_extra JSONB DEFAULT '[]'::jsonb,
        orden INTEGER DEFAULT 0,
        created_by TEXT,
        created_area TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS tech_plan_info_prod_idx ON ti.tech_plan_info(LOWER(producto_nombre));

      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS claimed_by INTEGER;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS project_type TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS github_url TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS website_url TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS family TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS show_to_comercial BOOLEAN DEFAULT false;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS commercial_offer_type TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS commercial_price NUMERIC;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS commercial_price_currency TEXT DEFAULT 'PEN';
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS commercial_notes TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS show_on_web BOOLEAN DEFAULT false;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS web_metric TEXT DEFAULT '100%';
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS web_tagline TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS web_description TEXT;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS web_order INTEGER DEFAULT 0;
      ALTER TABLE ti.projects ADD COLUMN IF NOT EXISTS web_link_locked BOOLEAN DEFAULT false;
      ALTER TABLE ti.project_technologies ADD COLUMN IF NOT EXISTS image_url TEXT;
      ALTER TABLE ti.project_technologies ADD COLUMN IF NOT EXISTS catalog_id TEXT REFERENCES ti.technology_catalog(id);
      ALTER TABLE ti.requirements ADD COLUMN IF NOT EXISTS order_index INTEGER DEFAULT 0;
      ALTER TABLE ti.requirements ADD COLUMN IF NOT EXISTS implementation_status TEXT;
    `).then(() => pool.query(`
      -- Numeración RF1/RNF1... por proyecto: a los requisitos que ya
      -- existían antes de esta columna (order_index=0, todos empatados)
      -- se les asigna un orden inicial según cuándo se crearon.
      -- Idempotente — una vez migrados ya no vuelven a tener order_index=0.
      UPDATE ti.requirements r SET order_index = sub.rn
      FROM (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id, type ORDER BY created_at ASC) AS rn
        FROM ti.requirements WHERE order_index = 0
      ) sub
      WHERE r.id = sub.id
    `));
  }
  return ready;
}
router.use((req, res, next) => { ensureSchema().then(() => next()).catch(next); });

/* ============================================================
   Flujo ADG <-> TI:
   - ADG crea el proyecto (status "pending") y sube contrato/proforma.
   - TI ve los "pending", los reclama (claim) y pasa a trabajar en él.
   - TI marca "finished_by_ti" cuando termina.
   - ADG revisa y recién ahí pasa a "completed" (a partir de ahí TI ya
     no puede editar nada de ese proyecto).
   Solo ADG puede crear proyectos, subir contratos/proformas y aprobar
   el cierre. Solo TI puede reclamar proyectos y marcarlos finalizados.
   ============================================================ */
// La Gerencia General (GG) usa las mismas herramientas que ADG: un requisito «ADG» lo cumple también GG
const AREAS_DIRECCION = ['ADG', 'GG'];
const cumpleArea = (mine, area) => mine === area || (area === 'ADG' && AREAS_DIRECCION.includes(mine));
async function requireArea(req, res, area) {
  const mine = await getEmployeeArea(req.user.username);
  if (!cumpleArea(mine, area) && req.user.nivel_acceso < 100) {
    res.status(403).json({ error: `Esta acción es exclusiva del área ${area}` });
    return false;
  }
  return true;
}

async function isProjectLockedForTi(projectId) {
  const { rows } = await pool.query('SELECT status FROM ti.projects WHERE id = $1', [projectId]);
  return rows.length ? rows[0].status === 'completed' : false;
}

/* ============================================================
   Visibilidad por proyecto (lado TI): para que no cualquier persona
   de TI pueda ver la documentación/requisitos/etc. de un proyecto
   ajeno, solo puede entrar al detalle de un proyecto quien:
   - es de área ADG (o tiene nivel_acceso >= 100), o
   - es el Responsable del proyecto, o
   - está inscrito en algún rol Scrum de ese proyecto.
   El listado general de /projects (vista superficial: nombre, cliente,
   estado, familia, responsable, avance) NO se restringe.
   ============================================================ */
async function isPrivilegedViewer(req) {
  const myArea = await getEmployeeArea(req.user.username);
  return AREAS_DIRECCION.includes(myArea) || req.user.nivel_acceso >= 100;
}

async function canAccessProject(req, projectId) {
  if (await isPrivilegedViewer(req)) return true;
  const { rows } = await pool.query('SELECT responsible_id FROM ti.projects WHERE id=$1', [projectId]);
  if (!rows.length) return false;
  if (rows[0].responsible_id != null && String(rows[0].responsible_id) === String(req.user.id)) return true;
  const { rows: sc } = await pool.query(
    'SELECT 1 FROM ti.scrum_roles WHERE project_id=$1 AND user_id=$2 LIMIT 1', [projectId, req.user.id]
  );
  return sc.length > 0;
}

async function isProjectResponsible(req, projectId) {
  if (await isPrivilegedViewer(req)) return true;
  const { rows } = await pool.query('SELECT responsible_id FROM ti.projects WHERE id=$1', [projectId]);
  return rows.length > 0 && rows[0].responsible_id != null && String(rows[0].responsible_id) === String(req.user.id);
}

/* Ids de proyectos donde el usuario es Responsable o está en el equipo
   Scrum — usado para filtrar los listados "sin proyecto" (Documentos,
   WhatsApp, Correos) cuando el que pregunta no es privilegiado. */
async function getAccessibleProjectIds(userId) {
  const { rows } = await pool.query(`
    SELECT id FROM ti.projects WHERE responsible_id = $1
    UNION
    SELECT project_id AS id FROM ti.scrum_roles WHERE user_id = $1
  `, [userId]);
  return rows.map(r => r.id);
}

/* Lista liviana de cuentas para los selects de "responsable" — cualquier
   usuario autenticado la necesita, no solo ADMIN/CEO (a diferencia de
   /api/usuarios, que sí exige nivel >= 80). */
router.get('/users', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT id, TRIM(nombre || ' ' || COALESCE(apellidos, '')) AS name
      FROM public.usuarios WHERE estado = 'activo' ORDER BY nombre`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Tipos de documento personalizados — el set base (DNI/CE/Pasaporte/RUC)
   vive fijo en el frontend; acá solo se guardan los que ADG agrega con
   el "+" cuando necesita uno que no está en la lista.
   ============================================================ */
router.get('/document-types', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM ti.document_types ORDER BY label');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/document-types', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { label } = req.body;
    if (!label || !label.trim()) return res.status(400).json({ error: 'Nombre requerido' });
    const id = uid();
    await pool.query('INSERT INTO ti.document_types (id, label, created_by) VALUES ($1,$2,$3)', [id, label.trim(), req.user.id]);
    res.status(201).json({ id, label: label.trim() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/document-types/:id', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { label } = req.body;
    if (!label || !label.trim()) return res.status(400).json({ error: 'Nombre requerido' });
    await pool.query('UPDATE ti.document_types SET label=$1 WHERE id=$2', [label.trim(), req.params.id]);
    res.json({ message: 'Actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/document-types/:id', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    await pool.query('DELETE FROM ti.document_types WHERE id=$1', [req.params.id]);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

function logActivity(projectId, userId, type, description) {
  if (!projectId) return Promise.resolve();
  return pool.query(
    'INSERT INTO ti.activities (id, project_id, user_id, type, description) VALUES ($1,$2,$3,$4,$5)',
    [uid(), projectId, userId, type, description]
  );
}

/* ============================================================
   Subida de archivos — Cloudinary (misma cuenta que usa QUBIRA)
   ============================================================ */
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

function uploadToCloudinary(buffer, folder, resourceType, originalName) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: resourceType,
        folder,
        public_id: `${uid()}_${(originalName || 'archivo').replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    stream.end(buffer);
  });
}

/* Cloudinary bloquea la entrega pública de PDF/ZIP subidos como "raw" (ACL
   deny), incluso con la opción de la cuenta activada. Para verlos igual,
   generamos un link de descarga firmado vía el Admin API (dominio
   api.cloudinary.com, autenticado con la API key/secret) en vez de usar la
   URL pública de res.cloudinary.com. */
/* multer entrega el nombre original en latin1: «AncÃ³n» → «Ancón» */
function arreglarNombre(nombre) {
  const n = String(nombre || '');
  if (!/[\u00C3\u00C2\u00E2]/.test(n)) return n;
  const r = Buffer.from(n, 'latin1').toString('utf8');
  return r.includes('\uFFFD') ? n : r;
}

function signedRawFileUrl(cloudinaryUrl) {
  const m = cloudinaryUrl.match(/\/raw\/upload\/v\d+\/(.+)$/);
  if (!m) return null;
  const publicId = decodeURIComponent(m[1]);
  return cloudinary.utils.private_download_url(publicId, null, { resource_type: 'raw', type: 'upload' });
}

/* ============================================================
   Proyectos
   ============================================================ */
const STATUS_LABEL = { pending: 'Pendiente', active: 'Activo', paused: 'Pausado', finished_by_ti: 'Finalizado (por revisar)', completed: 'Completado', cancelled: 'Cancelado' };
const PRIORITY_LABEL = { low: 'Baja', medium: 'Media', high: 'Alta', urgent: 'Urgente' };
const DOC_LABEL = { dni: 'DNI', ce: 'CE', pasaporte: 'Pasaporte', ruc: 'RUC' };
const PROJECT_TYPE_LABEL = { web: 'Web', mobile: 'Aplicativo Móvil', desktop: 'Aplicativo de Escritorio' };
const FIELD_LABEL = {
  name: 'Nombre', client: 'Cliente', description: 'Descripción', status: 'Estado',
  budget: 'Presupuesto', currency: 'Moneda', start_date: 'Fecha de Inicio', end_date: 'Fecha de Entrega',
  responsible_id: 'Responsable', priority: 'Prioridad', company_name: 'Nombre de Empresa',
  id_document_type: 'Tipo de Documento', id_document_number: 'Número de Documento',
  project_type: 'Tipo de Proyecto', github_url: 'Link de GitHub', website_url: 'Link de la Página',
  family: 'Familia de Proyecto', show_to_comercial: 'Visible en Comercial', commercial_offer_type: 'Tipo de Oferta Comercial',
  show_on_web: 'Publicado en Web', web_metric: 'Métrica Web', web_tagline: 'Etiqueta Web', web_description: 'Descripción Web', web_order: 'Orden Web',
};
const COMMERCIAL_OFFER_LABEL = { venta: 'Venta', alquiler: 'Alquiler', venta_alquiler: 'Venta o alquiler' };

router.get('/projects', async (req, res) => {
  try {
    await ensureInformes();
    const { status, search, family } = req.query;
    const params = [];
    let where = 'WHERE 1=1';
    if (status) { params.push(status); where += ` AND p.status = $${params.length}`; }
    if (family) { params.push(family); where += ` AND p.family = $${params.length}`; }
    if (search) {
      params.push(`%${search}%`);
      const n = params.length;
      where += ` AND (p.name ILIKE $${n} OR p.client ILIKE $${n} OR p.code ILIKE $${n})`;
    }
    const { rows } = await pool.query(`
      SELECT p.*, u.nombre AS responsible_name, cu.nombre AS claimed_by_name, opp_u.nombre AS opp_user_name,
        (SELECT COUNT(*) FROM ti.contracts  c WHERE c.project_id = p.id)::int AS contracts_count,
        (SELECT COUNT(*) FROM ti.documents  d WHERE d.project_id = p.id)::int AS documents_count,
        (SELECT COUNT(*) FROM ti.informes_estado i WHERE i.project_id = p.id)::int AS informes_estado_count,
        (SELECT COUNT(*) FROM ti.whatsapp_messages w WHERE w.project_id = p.id)::int AS messages_count
      FROM ti.projects p
      LEFT JOIN public.usuarios u  ON u.id = p.responsible_id
      LEFT JOIN public.usuarios cu ON cu.id = p.claimed_by
      LEFT JOIN public.usuarios opp_u ON opp_u.id = p.opp_updated_by
      ${where} ORDER BY p.created_at DESC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/projects/families', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT family, COUNT(*)::int AS count FROM ti.projects WHERE family IS NOT NULL AND family <> '' GROUP BY family ORDER BY family`
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Mismo criterio que /projects/families — valores ya usados en algún
   proyecto, para que el formulario los ofrezca en un combobox propio
   en vez de depender del autocompletado nativo del navegador (que no
   se puede re-estilar y además solo recuerda lo que YA tipeaste vos
   en tu propio navegador, no lo que cargó cualquier otra persona). */
router.get('/projects/clients', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT client, COUNT(*)::int AS count FROM ti.projects WHERE client IS NOT NULL AND client <> '' GROUP BY client ORDER BY client`
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/projects/document-numbers', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id_document_number AS number, client, COUNT(*)::int AS count
       FROM ti.projects WHERE id_document_number IS NOT NULL AND id_document_number <> ''
       GROUP BY id_document_number, client ORDER BY id_document_number`
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/projects/company-names', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT company_name, COUNT(*)::int AS count FROM ti.projects WHERE company_name IS NOT NULL AND company_name <> '' GROUP BY company_name ORDER BY company_name`
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/projects/stats', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const one = (q, p = []) => pool.query(q, p).then(r => r.rows[0]);
    const [total, active, pending, finishedByTi, completed, overdue, budget] = await Promise.all([
      one("SELECT COUNT(*)::int AS c FROM ti.projects"),
      one("SELECT COUNT(*)::int AS c FROM ti.projects WHERE status = 'active'"),
      one("SELECT COUNT(*)::int AS c FROM ti.projects WHERE status = 'pending'"),
      one("SELECT COUNT(*)::int AS c FROM ti.projects WHERE status = 'finished_by_ti'"),
      one("SELECT COUNT(*)::int AS c FROM ti.projects WHERE status = 'completed'"),
      one(
        "SELECT COUNT(*)::int AS c FROM ti.projects WHERE end_date IS NOT NULL AND end_date <> '' AND end_date < $1 AND status NOT IN ('completed','cancelled')",
        [today]
      ),
      one("SELECT COALESCE(SUM(budget),0) AS s FROM ti.projects WHERE status != 'cancelled'"),
    ]);
    res.json({ total: total.c, active: active.c, pending: pending.c, finishedByTi: finishedByTi.c, completed: completed.c, overdue: overdue.c, budget: budget.s });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Listado de proyectos y casos de éxito para el módulo Qubira Web (DEBE ir antes de /projects/:id) */
router.get('/projects/web-cases', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT p.id, p.code, p.name, p.client, p.description, p.company_name, p.company_logo,
             p.website_url, p.github_url, p.project_type, p.status, p.progress, p.family,
             p.show_to_comercial, p.show_on_web, p.web_metric, p.web_tagline, p.web_description, p.web_order, p.web_link_locked,
             p.updated_at, p.created_at,
             u.nombre AS responsible_name
      FROM ti.projects p
      LEFT JOIN public.usuarios u ON u.id = p.responsible_id
      ORDER BY p.show_on_web DESC, COALESCE(p.web_order, 0) ASC, p.created_at DESC
    `);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Actualización rápida de estado web y atributos desde el panel Qubira Web */
const updateWebStatus = async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { show_on_web, website_url, web_metric, web_tagline, web_description, web_order, company_logo, web_link_locked } = req.body;
    const { rows: oldRows } = await pool.query('SELECT * FROM ti.projects WHERE id = $1', [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'Proyecto no encontrado' });
    const old = oldRows[0];

    const show_on_web_val = (show_on_web === undefined || show_on_web === '')
      ? old.show_on_web : (show_on_web === true || show_on_web === 'true');
    const web_order_val = (web_order !== undefined && web_order !== '') ? parseInt(web_order, 10) : old.web_order;

    await pool.query(`
      UPDATE ti.projects SET
        show_on_web = $1,
        website_url = COALESCE($2, website_url),
        web_metric = COALESCE($3, web_metric),
        web_tagline = COALESCE($4, web_tagline),
        web_description = COALESCE($5, web_description),
        web_order = COALESCE($6, web_order),
        company_logo = COALESCE($7, company_logo),
        web_link_locked = COALESCE($9, web_link_locked),
        updated_at = NOW()
      WHERE id = $8
    `, [
      show_on_web_val,
      website_url !== undefined && website_url !== '' ? website_url.trim() : null,
      web_metric !== undefined && web_metric !== '' ? web_metric.trim() : null,
      web_tagline !== undefined && web_tagline !== '' ? web_tagline.trim() : null,
      web_description !== undefined && web_description !== '' ? web_description.trim() : null,
      web_order_val,
      company_logo !== undefined && company_logo !== '' ? company_logo.trim() : null,
      req.params.id,
      typeof web_link_locked === 'boolean' ? web_link_locked : null
    ]);

    await logActivity(req.params.id, req.user.id, 'updated',
      `${req.user.nombre || req.user.username} ${show_on_web_val ? 'publicó en Qubira Web' : 'despublicó de Qubira Web'} — ${old.name}`
    );

    res.json({ ok: true, message: 'Estado web actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
};
router.patch('/projects/:id/web-status', updateWebStatus);
router.put('/projects/:id/web-status', updateWebStatus);

router.get('/projects/:id', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.*, u.nombre AS responsible_name, cu.nombre AS claimed_by_name
       FROM ti.projects p
       LEFT JOIN public.usuarios u  ON u.id = p.responsible_id
       LEFT JOIN public.usuarios cu ON cu.id = p.claimed_by
       WHERE p.id = $1`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Proyecto no encontrado' });
    if (!(await isPrivilegedViewer(req)) && String(rows[0].responsible_id) !== String(req.user.id)) {
      const { rows: sc } = await pool.query(
        'SELECT 1 FROM ti.scrum_roles WHERE project_id=$1 AND user_id=$2 LIMIT 1', [req.params.id, req.user.id]
      );
      if (!sc.length) return res.status(403).json({ error: 'No tienes acceso a este proyecto — solo el responsable y el equipo Scrum asignado pueden verlo' });
    }
    res.json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/projects', upload.single('logo_file'), async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { name, client, description, status, budget, currency, start_date, end_date,
      responsible_id, priority, company_name, company_logo_url, id_document_type, id_document_number,
      project_type, github_url, website_url, family,
      show_to_comercial, commercial_offer_type, commercial_price, commercial_price_currency, commercial_notes,
      show_on_web, web_metric, web_tagline, web_description, web_order } = req.body;
    if (!name || !client) return res.status(400).json({ error: 'Nombre y cliente son requeridos' });

    const show_to_comercial_val = show_to_comercial === true || show_to_comercial === 'true';
    // Nada se vende sin pasar por el flujo: ODN lo ve recién cuando ADG lo libera
    if (show_to_comercial_val) return res.status(409).json({ error: 'Un proyecto nuevo se muestra a ODN recién cuando ADG lo libera (etapa Liberación). Desmarca «Mostrar a Comercial».' });
    const rutaFlujo = req.body.ruta_flujo === 'B' ? 'B' : 'A';
    const contratoFlujo = String(req.body.contrato_codigo || '').trim().toUpperCase().slice(0, 40) || null;
    await FLUJO.asegurarFlujo();
    const show_on_web_val = show_on_web === true || show_on_web === 'true';
    const web_order_val = (web_order === undefined || web_order === '') ? 0 : parseInt(web_order, 10);
    const commercial_price_val = (commercial_price === undefined || commercial_price === '') ? null : Number(commercial_price);

    const id = uid();

    let company_logo = null;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/logos', 'image', req.file.originalname);
      company_logo = result.secure_url;
    } else if (company_logo_url) {
      company_logo = company_logo_url.trim();
    }

    // Código OTI-PRY-NNNN del registro de documentos (antes PROJ-AAAA-NNN contado con COUNT)
    let code;
    await DM.enTransaccion(null, async cx => {
    code = (await DM.emitirRegistro(req.user, { tipo: 'PRY', area: 'OTI', titulo: name, detalle: client, modulo: 'TI', id_origen: id }, { cli: cx })).codigo;
    await cx.query(`
      INSERT INTO ti.projects (id,code,name,client,description,status,progress,budget,currency,start_date,end_date,responsible_id,priority,created_by,company_name,company_logo,id_document_type,id_document_number,project_type,github_url,website_url,family,
        show_to_comercial,commercial_offer_type,commercial_price,commercial_price_currency,commercial_notes,
        show_on_web,web_metric,web_tagline,web_description,web_order)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32)`,
      [id, code, name, client, description || null, status || 'pending', 0,
        budget || 0, currency || 'USD', start_date || null, end_date || null,
        responsible_id || null, priority || 'medium', req.user.id,
        company_name || null, company_logo, id_document_type || null, id_document_number || null,
        project_type || null, github_url || null, website_url || null, family || null,
        show_to_comercial_val, commercial_offer_type || null, commercial_price_val, commercial_price_currency || null, commercial_notes || null,
        show_on_web_val, web_metric || '100%', web_tagline || null, web_description || null, web_order_val]
    );
    await cx.query('UPDATE ti.projects SET flujo_ruta = $2, flujo_etapa = $3, contrato_codigo = $4 WHERE id = $1', [id, rutaFlujo, rutaFlujo === 'B' ? 'venta' : 'evaluacion', contratoFlujo]);
    await cx.query("INSERT INTO ti.proyecto_flujo_hist (project_id, etapa, a_etapa, accion, usuario, usuario_nombre, comentario) VALUES ($1, NULL, $2, 'CREA', $3, $4, $5)",
      [id, rutaFlujo === 'B' ? 'venta' : 'evaluacion', req.user.username, [req.user.nombre, req.user.apellidos].filter(Boolean).join(' ') || req.user.username, rutaFlujo === 'B' ? 'Ruta B: proyecto para un cliente' : 'Ruta A: producto propio']);
    });
    await logActivity(id, req.user.id, 'created', `Proyecto "${name}" (${code}) creado por ${req.user.nombre || req.user.username}`);
    res.status(201).json({ id, code, name });
  } catch (e) { DM.responder(res, e, '[TI] crear proyecto:'); }
});

router.put('/projects/:id', upload.single('logo_file'), async (req, res) => {
  try {
    const { name, client, description, status, budget, currency, start_date, end_date,
      responsible_id, priority, company_name, company_logo_url, id_document_type, id_document_number,
      project_type, github_url, website_url, family,
      show_to_comercial, commercial_offer_type, commercial_price, commercial_price_currency, commercial_notes,
      show_on_web, web_metric, web_tagline, web_description, web_order,
      opp_cost_base, sale_price_min, rental_price, rental_price_min, opp_margin_pct, opp_roi_months } = req.body;
    const { rows: oldRows } = await pool.query('SELECT * FROM ti.projects WHERE id = $1', [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'Proyecto no encontrado' });
    const old = oldRows[0];

    const myArea = await getEmployeeArea(req.user.username);
    const privileged = req.user.nivel_acceso >= 100;

    if (old.status === 'completed' && !AREAS_DIRECCION.includes(myArea) && !privileged) {
      return res.status(403).json({ error: 'Este proyecto ya fue completado y aprobado por ADG — OTI ya no puede modificarlo' });
    }

    if (status && status !== old.status) {
      if (status === 'finished_by_ti') {
        if (myArea !== 'TI' && !privileged) return res.status(403).json({ error: 'Solo OTI puede marcar un proyecto como finalizado' });
        if (!['active', 'paused'].includes(old.status)) return res.status(400).json({ error: 'Solo se puede finalizar un proyecto activo o pausado' });
      } else if (status === 'completed') {
        if (!AREAS_DIRECCION.includes(myArea) && !privileged) return res.status(403).json({ error: 'Solo ADG o GG pueden aprobar y completar un proyecto' });
        if (old.status !== 'finished_by_ti') return res.status(400).json({ error: 'El proyecto todavía no fue marcado como finalizado por OTI' });
        if (old.flujo_etapa && FLUJO.ANTES_DE_AUDITAR.includes(old.flujo_etapa)) return res.status(409).json({ error: 'El proyecto todavía no pasó las auditorías finales (seguridad, calidad y reglas de negocio) en su flujo.' });
      }
    }

    let company_logo = null;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/logos', 'image', req.file.originalname);
      company_logo = result.secure_url;
    } else if (company_logo_url !== undefined && company_logo_url !== '') {
      company_logo = company_logo_url.trim();
    }

    const show_to_comercial_val = (show_to_comercial === undefined || show_to_comercial === '')
      ? null : (show_to_comercial === true || show_to_comercial === 'true');
    if (show_to_comercial_val && !old.show_to_comercial && old.flujo_etapa && !['liberacion', 'postventa'].includes(old.flujo_etapa)) {
      return res.status(409).json({ error: 'Este proyecto todavía no está liberado: ODN lo ve cuando ADG aprueba la puerta de Liberación en el flujo del proyecto.' });
    }
    const show_on_web_val = (show_on_web === undefined || show_on_web === '')
      ? null : (show_on_web === true || show_on_web === 'true');
    const web_order_val = (web_order === undefined || web_order === '') ? null : parseInt(web_order, 10);
    const commercial_price_val = (commercial_price === undefined || commercial_price === '') ? null : Number(commercial_price);

    const num = v => (v === undefined || v === '' || v === null) ? null : Number(v);
    const opp_cost_base_val = num(opp_cost_base);
    const sale_price_min_val = num(sale_price_min);
    const rental_price_val = num(rental_price);
    const rental_price_min_val = num(rental_price_min);
    const opp_margin_pct_val = num(opp_margin_pct);
    const opp_roi_months_val = num(opp_roi_months);

    await pool.query(`
      UPDATE ti.projects SET
        name=COALESCE($1,name), client=COALESCE($2,client), description=COALESCE($3,description),
        status=COALESCE($4,status), budget=COALESCE($5,budget),
        currency=COALESCE($6,currency), start_date=COALESCE($7,start_date), end_date=COALESCE($8,end_date),
        responsible_id=COALESCE($9,responsible_id), priority=COALESCE($10,priority),
        company_name=COALESCE($11,company_name), company_logo=COALESCE($12,company_logo),
        id_document_type=COALESCE($13,id_document_type), id_document_number=COALESCE($14,id_document_number),
        project_type=COALESCE($15,project_type), github_url=COALESCE($16,github_url), website_url=COALESCE($17,website_url),
        family=COALESCE($18,family),
        show_to_comercial=COALESCE($19,show_to_comercial), commercial_offer_type=COALESCE($20,commercial_offer_type),
        commercial_price=COALESCE($21,commercial_price), commercial_notes=COALESCE($22,commercial_notes),
        commercial_price_currency=COALESCE($23,commercial_price_currency),
        opp_cost_base=COALESCE($24,opp_cost_base), sale_price_min=COALESCE($25,sale_price_min),
        rental_price=COALESCE($26,rental_price), rental_price_min=COALESCE($27,rental_price_min),
        opp_margin_pct=COALESCE($28,opp_margin_pct), opp_roi_months=COALESCE($29,opp_roi_months),
        show_on_web=COALESCE($30,show_on_web), web_metric=COALESCE($31,web_metric),
        web_tagline=COALESCE($32,web_tagline), web_description=COALESCE($33,web_description),
        web_order=COALESCE($34,web_order),
        updated_at=NOW()
      WHERE id=$35`,
      [name || null, client || null, description || null, status || null,
      budget ?? null, currency || null, start_date || null, end_date || null,
      responsible_id || null, priority || null, company_name || null, company_logo,
      id_document_type || null, id_document_number || null,
      project_type || null, github_url || null, website_url || null, family || null,
        show_to_comercial_val, commercial_offer_type || null, commercial_price_val, commercial_notes || null,
      commercial_price_currency || null,
        opp_cost_base_val, sale_price_min_val, rental_price_val, rental_price_min_val, opp_margin_pct_val, opp_roi_months_val,
        show_on_web_val, web_metric || null, web_tagline || null, web_description || null, web_order_val,
      req.params.id]
    );

    const submitted = {
      name, client, description, status, budget, currency, start_date, end_date,
      responsible_id, priority, company_name, id_document_type, id_document_number,
      project_type, github_url, website_url, family, company_logo,
      show_to_comercial: show_to_comercial_val, commercial_offer_type,
      show_on_web: show_on_web_val, web_metric, web_tagline
    };
    const changes = [];
    for (const [field, label] of Object.entries(FIELD_LABEL)) {
      const newVal = submitted[field];
      if (newVal === undefined || newVal === null || newVal === '') continue;
      const oldVal = old[field];
      if (String(oldVal ?? '') === String(newVal)) continue;

      let oldDisplay = oldVal ?? '—';
      let newDisplay = newVal;
      if (field === 'status') {
        oldDisplay = STATUS_LABEL[oldVal] || oldDisplay; newDisplay = STATUS_LABEL[newVal] || newVal;
      } else if (field === 'priority') {
        oldDisplay = PRIORITY_LABEL[oldVal] || oldDisplay; newDisplay = PRIORITY_LABEL[newVal] || newVal;
      } else if (field === 'id_document_type') {
        oldDisplay = DOC_LABEL[oldVal] || oldDisplay; newDisplay = DOC_LABEL[newVal] || newVal;
      } else if (field === 'project_type') {
        oldDisplay = PROJECT_TYPE_LABEL[oldVal] || oldDisplay; newDisplay = PROJECT_TYPE_LABEL[newVal] || newVal;
      } else if (field === 'commercial_offer_type') {
        oldDisplay = COMMERCIAL_OFFER_LABEL[oldVal] || oldDisplay; newDisplay = COMMERCIAL_OFFER_LABEL[newVal] || newVal;
      } else if (field === 'show_to_comercial') {
        oldDisplay = oldVal ? 'Sí' : 'No'; newDisplay = newVal === true || newVal === 'true' ? 'Sí' : 'No';
      } else if (field === 'show_on_web') {
        oldDisplay = oldVal ? 'Sí' : 'No'; newDisplay = newVal === true || newVal === 'true' ? 'Sí' : 'No';
      } else if (field === 'budget') {
        oldDisplay = oldVal != null ? `$${Number(oldVal).toLocaleString()}` : '—';
        newDisplay = `$${Number(newVal).toLocaleString()}`;
      } else if (field === 'responsible_id') {
        const [oldU, newU] = await Promise.all([
          oldVal ? pool.query('SELECT nombre FROM public.usuarios WHERE id=$1', [oldVal]).then(r => r.rows[0]) : null,
          pool.query('SELECT nombre FROM public.usuarios WHERE id=$1', [newVal]).then(r => r.rows[0]),
        ]);
        oldDisplay = oldU?.nombre || 'Sin asignar'; newDisplay = newU?.nombre || newVal;
      }
      changes.push(`${label}: "${oldDisplay}" → "${newDisplay}"`);
    }
    if (company_logo) changes.push('Logo: nueva imagen');

    if (changes.length > 0) {
      await logActivity(req.params.id, req.user.id, 'updated', `${req.user.nombre || req.user.username} actualizó — ${changes.join(' · ')}`);
    }
    // Registro: un proyecto cancelado queda INACTIVO (conserva su código); si se reactiva, ACTIVO
    if (status && status !== old.status) await DM.estadoRegistro(req.user, 'TI', req.params.id, status === 'cancelled' ? 'INACTIVO' : 'ACTIVO').catch(() => {});
    res.json({ message: 'Proyecto actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* TI reclama un proyecto pendiente creado por ADG */
router.post('/projects/:id/claim', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'TI'))) return;
    await FLUJO.asegurarFlujo();
    const { rows } = await pool.query('SELECT status, name, flujo_etapa FROM ti.projects WHERE id = $1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Proyecto no encontrado' });
    if (FLUJO.ANTES_DE_ABRIR.includes(rows[0].flujo_etapa)) return res.status(409).json({ error: 'OTI toma el proyecto cuando GG aprueba su apertura en el flujo.' });
    if (rows[0].status !== 'pending') return res.status(400).json({ error: 'Este proyecto ya fue reclamado o no está pendiente' });

    await pool.query(
      `UPDATE ti.projects SET status = 'active', claimed_by = $1, claimed_at = NOW(), responsible_id = $1, updated_at = NOW() WHERE id = $2`,
      [req.user.id, req.params.id]
    );
    await logActivity(req.params.id, req.user.id, 'claimed', `${req.user.nombre || req.user.username} (OTI) anexó el proyecto "${rows[0].name}" a su área y quedó como responsable`);
    res.json({ message: 'Proyecto anexado a OTI' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Un proyecto no se elimina: se desactiva (estado «cancelado») y conserva su código,
   sus requerimientos, actas y contratos. Se puede reactivar editando su estado. */
router.delete('/projects/:id', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { rows } = await pool.query("UPDATE ti.projects SET status = 'cancelled', updated_at = NOW() WHERE id = $1 RETURNING code, name", [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Proyecto no encontrado' });
    await DM.estadoRegistro(req.user, 'TI', req.params.id, 'INACTIVO', (req.body || {}).motivo).catch(() => {});
    await logActivity(req.params.id, req.user.id, 'updated', `${req.user.nombre || req.user.username} desactivó el proyecto ${rows[0].code} (no se elimina: conserva su código)`);
    res.json({ message: `Proyecto ${rows[0].code} desactivado (conserva su código)`, desactivado: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Contratos / proformas
   ============================================================ */
router.get('/contracts', async (req, res) => {
  try {
    const { project_id, type, status } = req.query;
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND c.project_id=$${params.length}`; }
    if (type) { params.push(type); where += ` AND c.type=$${params.length}`; }
    if (status) { params.push(status); where += ` AND c.status=$${params.length}`; }
    const { rows } = await pool.query(`
      SELECT c.*, p.name AS project_name, p.code AS project_code, u.nombre AS created_by_name
      FROM ti.contracts c
      LEFT JOIN ti.projects p ON p.id = c.project_id
      LEFT JOIN public.usuarios u ON u.id = c.created_by
      ${where} ORDER BY c.created_at DESC`, params);

    /* TI ve toda la información del contrato/proforma menos el archivo en
       sí — eso queda exclusivo de ADG. */
    const myArea = await getEmployeeArea(req.user.username);
    if (!AREAS_DIRECCION.includes(myArea) && req.user.nivel_acceso < 100) {
      rows.forEach(r => { r.file_path = null; });
    }
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/contracts/:id/file', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT file_path FROM ti.contracts WHERE id=$1', [req.params.id]);
    if (!rows.length || !rows[0].file_path) return res.status(404).json({ error: 'Archivo no encontrado' });
    const myArea = await getEmployeeArea(req.user.username);
    if (!AREAS_DIRECCION.includes(myArea) && req.user.nivel_acceso < 100) {
      return res.status(403).json({ error: 'No tienes acceso a este archivo' });
    }
    const signedUrl = signedRawFileUrl(rows[0].file_path);
    if (!signedUrl) return res.status(404).json({ error: 'Archivo no encontrado' });
    res.json({ url: signedUrl });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/contracts', upload.single('file'), async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { project_id, type, title, amount, currency, status, notes, signed_date } = req.body;
    if (!title) return res.status(400).json({ error: 'Título requerido' });

    let file_path = null, file_name = null;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/contracts', 'raw', req.file.originalname);
      file_path = result.secure_url;
      file_name = req.file.originalname;
    }

    const id = uid();
    // ODN gestiona todos los contratos con clientes: ODN-CTR (detalle «Proyecto») u ODN-PRF
    const esProforma = String(type || '').toLowerCase() === 'proforma';
    let codigo;
    await DM.enTransaccion(null, async cx => {
      codigo = (await DM.emitirRegistro(req.user, {
        tipo: esProforma ? 'PRF' : 'CTR', area: 'ODN', titulo: title, detalle: esProforma ? null : 'Proyecto', modulo: 'TI-CONTRATOS', id_origen: id,
      }, { cli: cx })).codigo;
      await cx.query(`
        INSERT INTO ti.contracts (id,project_id,type,title,amount,currency,status,file_path,file_name,notes,signed_date,created_by,codigo)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [id, project_id || null, type || 'contract', title, amount || 0, currency || 'USD',
          status || 'draft', file_path, file_name, notes || null, signed_date || null, req.user.id, codigo]
      );
    });
    await logActivity(project_id, req.user.id, 'contract_uploaded',
      `Contrato/Proforma ${codigo} "${title}" agregado por ${req.user.nombre || req.user.username}`);
    res.status(201).json({ id, codigo });
  } catch (e) { DM.responder(res, e, '[TI] contrato:'); }
});

router.put('/contracts/:id', upload.single('file'), async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { title, amount, currency, status, notes, signed_date } = req.body;
    const sets = []; const params = [];
    const add = (col, val) => { if (val !== undefined && val !== null) { params.push(val); sets.push(`${col}=$${params.length}`); } };
    add('title', title); add('amount', amount); add('currency', currency);
    add('status', status); add('notes', notes); add('signed_date', signed_date);
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/contracts', 'raw', req.file.originalname);
      params.push(result.secure_url); sets.push(`file_path=$${params.length}`);
      params.push(req.file.originalname); sets.push(`file_name=$${params.length}`);
    }
    if (sets.length) {
      params.push(req.params.id);
      await pool.query(`UPDATE ti.contracts SET ${sets.join(',')} WHERE id=$${params.length}`, params);
    }
    res.json({ message: 'Actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Lo emitido no se elimina: se anula con motivo. Los contratos subidos antes de la
   codificación (sin código) se anulan igual, marcándolos «anulado». */
router.delete('/contracts/:id', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { rows } = await pool.query('SELECT id, codigo, title, project_id FROM ti.contracts WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Contrato no encontrado' });
    const motivo = (req.body || {}).motivo || req.query.motivo;
    if (!String(motivo || '').trim()) return res.status(400).json({ error: 'Un contrato no se elimina: se anula. Escribe el motivo de la anulación.' });
    await DM.anular(req.user, 'TI-CONTRATOS', req.params.id, motivo);
    await pool.query("UPDATE ti.contracts SET status='anulado', notes = concat_ws(E'\\n', notes, $2::text), updated_at=NOW() WHERE id=$1", [req.params.id, `Anulado: ${String(motivo).trim()}`]);
    await logActivity(rows[0].project_id, req.user.id, 'updated', `${req.user.nombre || req.user.username} anuló el contrato ${rows[0].codigo || rows[0].title}: ${String(motivo).trim()}`);
    res.json({ message: 'Anulado', anulado: true });
  } catch (e) { DM.responder(res, e, '[TI] anular contrato:'); }
});

/* ============================================================
   Documentos
   ============================================================ */
/* Categoría del documento → tipo de la norma de codificación (CODIFICACION v1.1).
   El área del código es la de quien lo sube (ADG, GG u OTI); el número sale del
   mismo correlativo atómico del Registro de documentos, así nunca se repite. */
const CATEGORIA_DOC = {
  general:    { tipo: 'INF', detalle: 'General' },
  report:     { tipo: 'INF', detalle: 'Informe' },
  technical:  { tipo: 'INF', detalle: 'Técnico' },
  financial:  { tipo: 'INF', detalle: 'Financiero' },
  legal:      { tipo: 'INF', detalle: 'Legal' },
  manual:     { tipo: 'INF', detalle: 'Manual' },
  other:      { tipo: 'INF', detalle: 'Otro' },
  acta:       { tipo: 'ACT', detalle: 'Acta' },
  memorando:  { tipo: 'MEM', detalle: 'Memorando' },
  solicitud:  { tipo: 'SOL', detalle: 'Solicitud' },
  plan:       { tipo: 'PLN', detalle: 'Plan' },
  formato:    { tipo: 'FMT', detalle: 'Formato' },
};
const CodifDocs = require('../lib/codificacion');
const { canonArea: canonAreaDoc } = require('../lib/employeeArea');

async function asignarCodigoDoc(cli, { categoria, area, fecha }) {
  const map = CATEGORIA_DOC[categoria] || CATEGORIA_DOC.general;
  const sigla = canonAreaDoc(area || '') || 'OTI';
  const tipo = await CodifDocs.tipoPorSigla(map.tipo);
  if (!tipo) return { codigo: null, detalle: map.detalle };
  const anio = tipo.lleva_anio ? CodifDocs.anioLima(fecha ? new Date(fecha) : new Date()) : 0;
  const n = await CodifDocs.siguienteNumero(cli, sigla, map.tipo, anio);
  return { codigo: CodifDocs.formatearCodigo(sigla, tipo, anio, n), detalle: map.detalle };
}

/* Documentos subidos antes de la codificación: reciben su código una sola vez,
   por orden de subida, y se corrige el nombre del archivo si vino mal codificado. */
let _codigosDocsListos = null;
function asegurarCodigosDocs() {
  if (!_codigosDocsListos) _codigosDocsListos = (async () => {
    await CodifDocs.asegurarCodificacion();
    const { rows } = await pool.query(`SELECT d.id, d.category, d.origen_area, d.created_at, d.file_name, u.username
      FROM ti.documents d LEFT JOIN public.usuarios u ON u.id = d.created_by
      WHERE d.codigo IS NULL ORDER BY d.created_at, d.id`);
    for (const r of rows) {
      const cli = await pool.connect();
      try {
        await cli.query('BEGIN');
        const area = r.origen_area || (r.username ? await getEmployeeArea(r.username) : null) || 'OTI';
        const { codigo, detalle } = await asignarCodigoDoc(cli, { categoria: r.category, area, fecha: r.created_at });
        await cli.query('UPDATE ti.documents SET codigo=$2, detalle=COALESCE(detalle,$3), origen_area=COALESCE(origen_area,$4), file_name=$5 WHERE id=$1 AND codigo IS NULL',
          [r.id, codigo, detalle, canonAreaDoc(area) || area, arreglarNombre(r.file_name)]);
        await cli.query('COMMIT');
      } catch (e) { await cli.query('ROLLBACK').catch(() => {}); console.error('[TI] código de documento:', e.message); }
      finally { cli.release(); }
    }
  })().catch(e => { _codigosDocsListos = null; console.error('[TI] códigos de documentos:', e.message); });
  return _codigosDocsListos;
}

router.get('/documents', async (req, res) => {
  try {
    await asegurarCodigosDocs();
    const { project_id, category, search } = req.query;
    if (project_id && !(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND d.project_id=$${params.length}`; }
    else if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      if (!ids.length) return res.json([]);
      params.push(ids); where += ` AND d.project_id = ANY($${params.length})`;
    }
    if (category) { params.push(category); where += ` AND d.category=$${params.length}`; }
    if (search) {
      params.push(`%${search}%`);
      const n = params.length;
      where += ` AND (d.title ILIKE $${n} OR d.description ILIKE $${n} OR d.tags ILIKE $${n})`;
    }
    const { rows } = await pool.query(`
      SELECT d.*, p.name AS project_name, u.nombre AS created_by_name
      FROM ti.documents d
      LEFT JOIN ti.projects p ON p.id = d.project_id
      LEFT JOIN public.usuarios u ON u.id = d.created_by
      ${where} ORDER BY d.created_at DESC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/documents/:id/file', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT project_id, file_path FROM ti.documents WHERE id=$1', [req.params.id]);
    if (!rows.length || !rows[0].file_path) return res.status(404).json({ error: 'Archivo no encontrado' });
    const { project_id } = rows[0];
    const allowed = project_id ? await canAccessProject(req, project_id) : await isPrivilegedViewer(req);
    if (!allowed) return res.status(403).json({ error: 'No tienes acceso a este archivo' });
    const signedUrl = signedRawFileUrl(rows[0].file_path);
    if (!signedUrl) return res.status(404).json({ error: 'Archivo no encontrado' });
    res.json({ url: signedUrl });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Descargar o imprimir exige el código de verificación en dos pasos (ISO 27001
   A.5.15 / A.8.5) y queda en la auditoría y en la actividad del proyecto (A.8.15).
   Solo ver el documento no lo pide. */
router.post('/documents/:id/descarga', async (req, res) => {
  try {
    const accion = req.body?.accion === 'imprimir' ? 'imprimir' : 'descargar';
    const { rows } = await pool.query('SELECT project_id, file_path, codigo, title FROM ti.documents WHERE id=$1', [req.params.id]);
    if (!rows.length || !rows[0].file_path) return res.status(404).json({ error: 'Archivo no encontrado' });
    const d = rows[0];
    const allowed = d.project_id ? await canAccessProject(req, d.project_id) : await isPrivilegedViewer(req);
    if (!allowed) return res.status(403).json({ error: 'No tienes acceso a este archivo' });
    const sec = require('../lib/security');
    const { valid, error } = await sec.verifyAccountTotp({
      userId: req.user.id, username: req.user.username, code: req.body?.code,
      ip: sec.clientIp(req), userAgent: req.headers['user-agent'],
    });
    if (!valid) return res.status(400).json({ error: error || 'Código inválido', totp: true }); // 400, no 401: un código mal escrito no debe cerrar la sesión
    const url = signedRawFileUrl(d.file_path);
    if (!url) return res.status(404).json({ error: 'Archivo no encontrado' });
    const { logSecurityEvent } = require('../lib/audit');
    Promise.resolve(logSecurityEvent({ userId: req.user.id, path: `/api/ti/documents/${req.params.id}/${accion}`, actionType: accion === 'imprimir' ? 'DOC_IMPRIMIR' : 'DOC_DESCARGAR', ip: sec.clientIp(req), statusCode: 200 })).catch(() => {});
    if (d.project_id) await logActivity(d.project_id, req.user.id, 'document_downloaded',
      `${req.user.nombre || req.user.username} ${accion === 'imprimir' ? 'imprimió' : 'descargó'} ${d.codigo || ''} "${d.title}" (copia controlada, verificado con 2FA)`).catch(() => {});
    res.json({ url, emitido: new Date().toISOString(), usuario: req.user.nombre || req.user.username });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/documents', upload.single('file'), async (req, res) => {
  try {
    const { project_id, category, title, description, tags } = req.body;
    if (!title) return res.status(400).json({ error: 'Título requerido' });
    if (!(await isPrivilegedViewer(req))) {
      if (!project_id) return res.status(403).json({ error: 'Selecciona un proyecto' });
      if (!(await isProjectResponsible(req, project_id))) {
        return res.status(403).json({ error: 'Solo el responsable del proyecto puede subir documentos' });
      }
    }

    let file_path = null, file_name = null, file_size = null, mime_type = null;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/documents', 'raw', arreglarNombre(req.file.originalname));
      file_path = result.secure_url;
      file_name = arreglarNombre(req.file.originalname);
      file_size = req.file.size;
      mime_type = req.file.mimetype;
    }

    const id = uid();
    // El área de origen la decide el servidor (no el navegador), para que la marca sea confiable (ISO 27001 A.8.15).
    const origen_area = (await getEmployeeArea(req.user.username)) || null;
    const categoria = CATEGORIA_DOC[category] ? category : 'general';
    let codigo = null;
    await CodifDocs.asegurarCodificacion();
    const cli = await pool.connect();
    try {
      await cli.query('BEGIN');
      const asignado = await asignarCodigoDoc(cli, { categoria, area: origen_area || 'OTI' });
      codigo = asignado.codigo;
      await cli.query(`
        INSERT INTO ti.documents (id,project_id,category,title,description,file_path,file_name,file_size,mime_type,tags,created_by,origen_area,codigo,detalle,version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,1)`,
        [id, project_id || null, categoria, title, description || null,
          file_path, file_name, file_size, mime_type, tags || null, req.user.id, origen_area, codigo, asignado.detalle]
      );
      await cli.query('COMMIT');
    } catch (e) { await cli.query('ROLLBACK').catch(() => {}); throw e; }
    finally { cli.release(); }
    await logActivity(project_id, req.user.id, 'document_uploaded',
      `Documento ${codigo || ''} "${title}" subido por ${req.user.nombre || req.user.username}${AREAS_DIRECCION.includes(origen_area) ? ` desde ${origen_area}` : ''}`);
    res.status(201).json({ id, codigo });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/documents/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT project_id FROM ti.documents WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'No encontrado' });
    if (!(await isPrivilegedViewer(req)) && !(await isProjectResponsible(req, rows[0].project_id))) {
      return res.status(403).json({ error: 'Solo el responsable del proyecto puede eliminar documentos' });
    }
    await pool.query('DELETE FROM ti.documents WHERE id=$1', [req.params.id]);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   WhatsApp
   ============================================================ */
router.get('/whatsapp', async (req, res) => {
  try {
    const { project_id, contact_name, starred } = req.query;
    if (project_id && !(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND w.project_id=$${params.length}`; }
    else if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      if (!ids.length) return res.json([]);
      params.push(ids); where += ` AND w.project_id = ANY($${params.length})`;
    }
    if (contact_name) { params.push(`%${contact_name}%`); where += ` AND w.contact_name ILIKE $${params.length}`; }
    if (starred) { where += ' AND w.starred=1'; }
    const { rows } = await pool.query(`
      SELECT w.*, p.name AS project_name, p.code AS project_code, u.nombre AS created_by_name
      FROM ti.whatsapp_messages w
      LEFT JOIN ti.projects p ON p.id = w.project_id
      LEFT JOIN public.usuarios u ON u.id = w.created_by
      ${where} ORDER BY w.msg_date DESC, w.created_at DESC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/whatsapp/contacts', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT contact_name, phone, COUNT(*)::int AS message_count, MAX(msg_date) AS last_message
      FROM ti.whatsapp_messages
      GROUP BY contact_name, phone
      ORDER BY last_message DESC`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/whatsapp', async (req, res) => {
  try {
    const { project_id, contact_name, phone, direction, content, msg_date } = req.body;
    if (!contact_name || !content) return res.status(400).json({ error: 'Contacto y contenido requeridos' });
    const id = uid();
    await pool.query(`
      INSERT INTO ti.whatsapp_messages (id,project_id,contact_name,phone,direction,content,msg_date,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, project_id || null, contact_name, phone || null, direction || 'received',
        content, msg_date || new Date().toISOString(), req.user.id]
    );
    res.status(201).json({ id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/whatsapp/bulk', async (req, res) => {
  try {
    const { project_id, messages } = req.body;
    if (!Array.isArray(messages) || messages.length === 0)
      return res.status(400).json({ error: 'Se requiere un array de mensajes' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const m of messages) {
        await client.query(`
          INSERT INTO ti.whatsapp_messages (id,project_id,contact_name,phone,direction,content,msg_date,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [uid(), project_id || null, m.contact_name, m.phone || null,
          m.direction || 'received', m.content, m.msg_date || new Date().toISOString(), req.user.id]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    res.status(201).json({ inserted: messages.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/whatsapp/:id/star', async (req, res) => {
  try {
    await pool.query('UPDATE ti.whatsapp_messages SET starred = CASE WHEN starred=1 THEN 0 ELSE 1 END WHERE id=$1', [req.params.id]);
    res.json({ message: 'Actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/whatsapp/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM ti.whatsapp_messages WHERE id=$1', [req.params.id]);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Emails
   ============================================================ */
router.get('/emails', async (req, res) => {
  try {
    const { project_id, direction, starred, search } = req.query;
    if (project_id && !(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND e.project_id=$${params.length}`; }
    else if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      if (!ids.length) return res.json([]);
      params.push(ids); where += ` AND e.project_id = ANY($${params.length})`;
    }
    if (direction) { params.push(direction); where += ` AND e.direction=$${params.length}`; }
    if (starred) { where += ' AND e.starred=1'; }
    if (search) {
      params.push(`%${search}%`);
      const n = params.length;
      where += ` AND (e.subject ILIKE $${n} OR e.from_email ILIKE $${n} OR e.body ILIKE $${n})`;
    }
    const { rows } = await pool.query(`
      SELECT e.*, p.name AS project_name, p.code AS project_code, u.nombre AS created_by_name
      FROM ti.emails e
      LEFT JOIN ti.projects p ON p.id = e.project_id
      LEFT JOIN public.usuarios u ON u.id = e.created_by
      ${where} ORDER BY e.email_date DESC, e.created_at DESC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/emails', async (req, res) => {
  try {
    const { project_id, subject, from_name, from_email, to_email, body, direction, email_date, attachments } = req.body;
    if (!subject) return res.status(400).json({ error: 'Asunto requerido' });
    const id = uid();
    await pool.query(`
      INSERT INTO ti.emails (id,project_id,subject,from_name,from_email,to_email,body,direction,email_date,attachments,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, project_id || null, subject, from_name || null, from_email || null, to_email || null,
        body || null, direction || 'received', email_date || new Date().toISOString(),
        attachments ? JSON.stringify(attachments) : null, req.user.id]
    );
    await logActivity(project_id, req.user.id, 'email_added',
      `Email "${subject}" registrado por ${req.user.nombre || req.user.username}`);
    res.status(201).json({ id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/emails/:id/star', async (req, res) => {
  try {
    await pool.query('UPDATE ti.emails SET starred = CASE WHEN starred=1 THEN 0 ELSE 1 END WHERE id=$1', [req.params.id]);
    res.json({ message: 'Actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/emails/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM ti.emails WHERE id=$1', [req.params.id]);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Actividad (historial)
   ============================================================ */
router.get('/activities', async (req, res) => {
  try {
    const { project_id } = req.query;
    if (project_id && !(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND a.project_id=$${params.length}`; }
    else if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      if (!ids.length) return res.json([]);
      params.push(ids); where += ` AND a.project_id = ANY($${params.length})`;
    }
    params.push(limit);
    const { rows } = await pool.query(`
      SELECT a.*, u.nombre AS user_name, p.name AS project_name, p.code AS project_code
      FROM ti.activities a
      LEFT JOIN public.usuarios u ON u.id = a.user_id
      LEFT JOIN ti.projects p ON p.id = a.project_id
      ${where} ORDER BY a.created_at DESC LIMIT $${params.length}`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Requerimientos
   ============================================================ */
const REQ_TYPE_LABEL = { functional: 'Funcional', non_functional: 'No Funcional' };

/* El avance del proyecto ya no se escribe a mano — se calcula como el
   promedio del avance de todos sus requisitos (funcionales y no
   funcionales juntos), y se recalcula cada vez que uno cambia. */
async function recalcProjectProgress(projectId) {
  const { rows } = await pool.query(
    'SELECT COALESCE(ROUND(AVG(progress)),0)::int AS avg FROM ti.requirements WHERE project_id=$1', [projectId]
  );
  await pool.query('UPDATE ti.projects SET progress=$1, updated_at=NOW() WHERE id=$2', [rows[0].avg, projectId]);
}

router.get('/requirements', async (req, res) => {
  try {
    const { project_id } = req.query;
    if (project_id && !(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND project_id=$${params.length}`; }
    else if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      if (!ids.length) return res.json([]);
      params.push(ids); where += ` AND project_id = ANY($${params.length})`;
    }
    const { rows } = await pool.query(`SELECT * FROM ti.requirements ${where} ORDER BY type ASC, order_index ASC, created_at ASC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/requirements', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { project_id, type, description } = req.body;
    if (!project_id || !description) return res.status(400).json({ error: 'Proyecto y descripción son requeridos' });
    const id = uid();
    const finalType = type === 'non_functional' ? 'non_functional' : 'functional';
    const { rows: maxRows } = await pool.query(
      'SELECT COALESCE(MAX(order_index),0) AS max FROM ti.requirements WHERE project_id=$1 AND type=$2',
      [project_id, finalType]
    );
    const orderIndex = maxRows[0].max + 1;
    await pool.query(
      'INSERT INTO ti.requirements (id,project_id,type,description,progress,order_index) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, project_id, finalType, description, 0, orderIndex]
    );
    await logActivity(project_id, req.user.id, 'requirement_change',
      `${req.user.nombre || req.user.username} agregó el requerimiento ${REQ_TYPE_LABEL[finalType]} "${description}"`);
    await recalcProjectProgress(project_id);
    res.status(201).json({ id, order_index: orderIndex });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Subir/bajar un requerimiento dentro de su propia lista (Funcionales o
   No Funcionales) — intercambia order_index con el vecino inmediato en
   esa dirección, así el resto conserva su posición relativa. */
router.post('/requirements/:id/move', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { direction } = req.body;
    if (!['up', 'down'].includes(direction)) return res.status(400).json({ error: 'Dirección inválida' });

    const { rows } = await pool.query('SELECT * FROM ti.requirements WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Requerimiento no encontrado' });
    const current = rows[0];

    const cmp = direction === 'up' ? '<' : '>';
    const order = direction === 'up' ? 'DESC' : 'ASC';
    const { rows: neighborRows } = await pool.query(
      `SELECT * FROM ti.requirements WHERE project_id=$1 AND type=$2 AND order_index ${cmp} $3 ORDER BY order_index ${order} LIMIT 1`,
      [current.project_id, current.type, current.order_index]
    );
    if (!neighborRows.length) return res.json({ message: 'Ya está en el extremo de la lista' });
    const neighbor = neighborRows[0];

    await pool.query('UPDATE ti.requirements SET order_index=$1 WHERE id=$2', [neighbor.order_index, current.id]);
    await pool.query('UPDATE ti.requirements SET order_index=$1 WHERE id=$2', [current.order_index, neighbor.id]);
    res.json({ message: 'Reordenado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/requirements/:id', async (req, res) => {
  try {
    const { description, type, progress, implementation_status } = req.body;
    if (implementation_status !== undefined && !['operativo_maqueta', 'operativo_local', 'simulado', 'pendiente'].includes(implementation_status)) {
      return res.status(400).json({ error: 'Estado de implementaci\u00f3n inv\u00e1lido' });
    }
    const { rows: oldRows } = await pool.query('SELECT * FROM ti.requirements WHERE id=$1', [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'Requerimiento no encontrado' });
    const old = oldRows[0];

    if (description !== undefined || type !== undefined) {
      if (!(await requireArea(req, res, 'ADG'))) return;
    }
    if ((progress !== undefined || implementation_status !== undefined) && !(await isProjectResponsible(req, old.project_id))) {
      return res.status(403).json({ error: 'No tienes permiso para actualizar el avance o el estado del requisito' });
    }

    const sets = []; const params = [];
    const add = (col, val) => { if (val !== undefined) { params.push(val); sets.push(`${col}=$${params.length}`); } };
    add('description', description);
    add('type', type);
    add('implementation_status', implementation_status);
    const clampedProgress = progress !== undefined ? Math.max(0, Math.min(100, parseInt(progress) || 0)) : undefined;
    if (clampedProgress !== undefined) add('progress', clampedProgress);
    if (sets.length) {
      params.push(req.params.id);
      await pool.query(`UPDATE ti.requirements SET ${sets.join(',')} WHERE id=$${params.length}`, params);
    }

    const label = old.type === 'non_functional' ? 'No Funcional' : 'Funcional';
    const who = req.user.nombre || req.user.username;
    if (clampedProgress !== undefined && clampedProgress !== old.progress) {
      await logActivity(old.project_id, req.user.id, 'requirement_change',
        `${who} actualizó el avance de "${old.description}" (${label}) de ${old.progress || 0}% a ${clampedProgress}%`);
    }
    if (description !== undefined && description !== old.description) {
      await logActivity(old.project_id, req.user.id, 'requirement_change',
        `${who} cambió la descripción del requerimiento "${old.description}" a "${description}"`);
    }
    if (clampedProgress !== undefined && clampedProgress !== old.progress) {
      await recalcProjectProgress(old.project_id);
    }
    res.json({ message: 'Actualizado', implementation_status });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/requirements/:id', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { rows: oldRows } = await pool.query('SELECT * FROM ti.requirements WHERE id=$1', [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'Requerimiento no encontrado' });
    const old = oldRows[0];
    await pool.query('DELETE FROM ti.requirements WHERE id=$1', [req.params.id]);
    const label = old.type === 'non_functional' ? 'No Funcional' : 'Funcional';
    await logActivity(old.project_id, req.user.id, 'requirement_change',
      `${req.user.nombre || req.user.username} eliminó el requerimiento ${label} "${old.description}"`);
    await recalcProjectProgress(old.project_id);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Roles Scrum — quién representa cada rol (Product Owner, Scrum
   Master, Equipo de Desarrollo) en el proyecto. Un mismo trabajador
   puede repetirse en más de un rol, y un rol puede tener más de un
   trabajador (ej: varios devs).
   ============================================================ */
const SCRUM_ROLE_LABEL = { product_owner: 'Product Owner', scrum_master: 'Scrum Master', developer: 'Equipo de Desarrollo' };

router.get('/scrum-roles', async (req, res) => {
  try {
    const { project_id } = req.query;
    if (project_id && !(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND s.project_id=$${params.length}`; }
    else if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      if (!ids.length) return res.json([]);
      params.push(ids); where += ` AND s.project_id = ANY($${params.length})`;
    }
    const { rows } = await pool.query(`
      SELECT s.*, u.nombre AS user_name
      FROM ti.scrum_roles s
      LEFT JOIN public.usuarios u ON u.id = s.user_id
      ${where} ORDER BY s.created_at ASC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/scrum-roles', async (req, res) => {
  try {
    const { project_id, role, user_id } = req.body;
    if (!project_id || !role || !user_id) return res.status(400).json({ error: 'Proyecto, rol y trabajador son requeridos' });
    if (!(await isProjectResponsible(req, project_id))) {
      return res.status(403).json({ error: 'Solo el responsable del proyecto puede armar el equipo Scrum' });
    }
    if (!SCRUM_ROLE_LABEL[role]) return res.status(400).json({ error: 'Rol inválido' });
    const { rows: userRows } = await pool.query('SELECT nombre FROM public.usuarios WHERE id=$1', [user_id]);
    if (!userRows.length) return res.status(400).json({ error: 'Trabajador no encontrado' });
    const id = uid();
    await pool.query('INSERT INTO ti.scrum_roles (id,project_id,role,user_id) VALUES ($1,$2,$3,$4)', [id, project_id, role, user_id]);
    await logActivity(project_id, req.user.id, 'scrum_role_change',
      `${req.user.nombre || req.user.username} inscribió a ${userRows[0].nombre} como ${SCRUM_ROLE_LABEL[role]}`);
    res.status(201).json({ id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/scrum-roles/:id', async (req, res) => {
  try {
    const { rows: oldRows } = await pool.query(`
      SELECT s.*, u.nombre AS user_name FROM ti.scrum_roles s
      LEFT JOIN public.usuarios u ON u.id = s.user_id WHERE s.id=$1`, [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'No encontrado' });
    const old = oldRows[0];
    if (!(await isProjectResponsible(req, old.project_id))) {
      return res.status(403).json({ error: 'Solo el responsable del proyecto puede modificar el equipo Scrum' });
    }
    await pool.query('DELETE FROM ti.scrum_roles WHERE id=$1', [req.params.id]);
    await logActivity(old.project_id, req.user.id, 'scrum_role_change',
      `${req.user.nombre || req.user.username} quitó a ${old.user_name} de ${SCRUM_ROLE_LABEL[old.role] || old.role}`);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   Tecnologías del proyecto — lenguajes y herramientas usados.
   Tanto TI como ADG pueden agregarlas, editarlas y borrarlas;
   solo se exige tener acceso de visualización al proyecto.
   Cada tecnología vive también en un catálogo compartido
   (ti.technology_catalog) para poder reutilizar nombre + imagen
   en otros proyectos vía el menú desplegable de selección.
   ============================================================ */
router.get('/technology-catalog', async (req, res) => {
  try {
    const { category, q } = req.query;
    const params = []; let where = 'WHERE 1=1';
    if (category) { params.push(category === 'tool' ? 'tool' : 'language'); where += ` AND category=$${params.length}`; }
    if (q) { params.push(`%${q}%`); where += ` AND name ILIKE $${params.length}`; }
    const { rows } = await pool.query(
      `SELECT * FROM ti.technology_catalog ${where} ORDER BY name ASC LIMIT 500`, params
    );
    const area = await getEmployeeArea(req.user.username);
    if (area === 'TI' || area === 'OTI') {
      rows.forEach(r => {
        r.costo = null;
        r.margen_min = null;
        r.margen_max = null;
        if (Array.isArray(r.plans)) {
          r.plans.forEach(p => {
            p.costo = null;
            p.margen_min = null;
            p.margen_max = null;
          });
        }
      });
    }
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Administración del catálogo desde Configuración (ADG) — a diferencia de
   POST /technologies (que agrega una tecnología a UN proyecto y de paso
   crea la entrada de catálogo si no existía), esto administra el catálogo
   en sí: la lista reutilizable que alimenta el buscador al agregar
   tecnologías a cualquier proyecto. Mismo criterio que /document-types:
   solo ADG (o privilegiado) puede agregar/editar/borrar. */
router.post('/technology-catalog', upload.single('image'), async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { category, name } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Nombre requerido' });
    const finalCategory = category === 'tool' ? 'tool' : 'language';

    let image_url = null;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/technologies', 'image', req.file.originalname);
      image_url = result.secure_url;
    } else if (req.body.image_url) {
      image_url = req.body.image_url;
    }

    const id = uid();
    await pool.query(
      'INSERT INTO ti.technology_catalog (id,category,name,image_url) VALUES ($1,$2,$3,$4)',
      [id, finalCategory, name.trim(), image_url]
    );
    res.status(201).json({ id, category: finalCategory, name: name.trim(), image_url });
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Ya existe una tecnología con ese nombre en esa categoría' });
    res.status(500).json({ error: e.message });
  }
});

router.put('/technology-catalog/:id', upload.single('image'), async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    const { name } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Nombre requerido' });
    const { rows } = await pool.query('SELECT * FROM ti.technology_catalog WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'No encontrado' });

    let image_url = rows[0].image_url;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/technologies', 'image', req.file.originalname);
      image_url = result.secure_url;
    } else if (req.body.image_url !== undefined) {
      image_url = req.body.image_url || null;
    }

    await pool.query('UPDATE ti.technology_catalog SET name=$1, image_url=$2 WHERE id=$3', [name.trim(), image_url, req.params.id]);
    res.json({ message: 'Actualizado' });
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Ya existe una tecnología con ese nombre en esa categoría' });
    res.status(500).json({ error: e.message });
  }
});

/* Costo + margen de propuesta por tecnología — a diferencia de nombre/
   imagen (solo ADG), este dato también lo puede fijar OPP (quien calcula
   precios/márgenes). El router de OPP expone su propio endpoint gemelo
   sobre la misma tabla ti.technology_catalog (ver opp.js); acá va la
   mitad que usa el panel de ADG. */
router.put('/technology-catalog/:id/cost', async (req, res) => {
  try {
    const mine = await getEmployeeArea(req.user.username);
    if (!AREAS_DIRECCION.includes(mine) && mine !== 'OPP' && (req.user.nivel_acceso || 0) < 100) {
      return res.status(403).json({ error: 'Esta acción es exclusiva de ADG u OPP' });
    }
    const toNum = v => (v === '' || v === undefined || v === null ? null : Number(v));
    const { rows } = await pool.query('SELECT id FROM ti.technology_catalog WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'No encontrado' });

    let plans = null;
    if (Array.isArray(req.body.plans)) {
      plans = req.body.plans.slice(0, 7).map(p => ({
        name: (p.name || '').trim(),
        costo: toNum(p.costo),
        margen_min: toNum(p.margen_min),
        margen_max: toNum(p.margen_max),
        moneda: ['USD', 'EUR', 'PEN'].includes(p.moneda) ? p.moneda : 'PEN',
        periodo: ['año', 'mes'].includes(p.periodo) ? p.periodo : 'mes',
      }));
    }

    const moneda = req.body.moneda && ['USD', 'EUR', 'PEN'].includes(req.body.moneda)
      ? req.body.moneda
      : (plans && plans[0] && plans[0].moneda ? plans[0].moneda : 'PEN');

    const periodo = req.body.periodo && ['año', 'mes'].includes(req.body.periodo)
      ? req.body.periodo
      : (plans && plans[0] && plans[0].periodo ? plans[0].periodo : 'mes');

    const costo = req.body.costo !== undefined ? toNum(req.body.costo) : (plans && plans[0] ? plans[0].costo : null);
    const margen_min = req.body.margen_min !== undefined ? toNum(req.body.margen_min) : (plans && plans[0] ? plans[0].margen_min : null);
    const margen_max = req.body.margen_max !== undefined ? toNum(req.body.margen_max) : (plans && plans[0] ? plans[0].margen_max : null);

    if (plans !== null) {
      await pool.query(
        'UPDATE ti.technology_catalog SET costo=$1, margen_min=$2, margen_max=$3, plans=$4, moneda=$5, periodo=$6 WHERE id=$7',
        [costo, margen_min, margen_max, JSON.stringify(plans), moneda, periodo, req.params.id]
      );
    } else {
      await pool.query(
        'UPDATE ti.technology_catalog SET costo=$1, margen_min=$2, margen_max=$3, moneda=$4, periodo=$5 WHERE id=$6',
        [costo, margen_min, margen_max, moneda, periodo, req.params.id]
      );
    }
    res.json({ message: 'Costo actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/technology-catalog/:id', async (req, res) => {
  try {
    if (!(await requireArea(req, res, 'ADG'))) return;
    await pool.query('DELETE FROM ti.technology_catalog WHERE id=$1', [req.params.id]);
    res.json({ message: 'Eliminado' });
  } catch (e) {
    if (e.code === '23503') return res.status(400).json({ error: 'No se puede eliminar: hay proyectos que ya usan esta tecnología del catálogo' });
    res.status(500).json({ error: e.message });
  }
});

router.get('/technologies', async (req, res) => {
  try {
    const { project_id } = req.query;
    if (project_id && !(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const params = []; let where = 'WHERE 1=1';
    if (project_id) { params.push(project_id); where += ` AND project_id=$${params.length}`; }
    else if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      if (!ids.length) return res.json([]);
      params.push(ids); where += ` AND project_id = ANY($${params.length})`;
    }
    const { rows } = await pool.query(`SELECT * FROM ti.project_technologies ${where} ORDER BY created_at ASC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/technologies', upload.single('image'), async (req, res) => {
  try {
    const { project_id, category, name, catalog_id } = req.body;
    if (!project_id || !category || !name) return res.status(400).json({ error: 'Proyecto, categoría y nombre son requeridos' });
    if (!(await canAccessProject(req, project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    const finalCategory = category === 'tool' ? 'tool' : 'language';

    let catalogRow = null;
    if (catalog_id) {
      const { rows } = await pool.query(
        'SELECT * FROM ti.technology_catalog WHERE id=$1 AND category=$2', [catalog_id, finalCategory]
      );
      catalogRow = rows[0] || null;
    }
    if (!catalogRow) {
      const { rows } = await pool.query(
        'SELECT * FROM ti.technology_catalog WHERE category=$1 AND LOWER(name)=LOWER($2)', [finalCategory, name]
      );
      catalogRow = rows[0] || null;
    }
    if (!catalogRow) {
      let image_url = null;
      if (req.file) {
        const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/technologies', 'image', req.file.originalname);
        image_url = result.secure_url;
      }
      const catalogId = uid();
      await pool.query(
        'INSERT INTO ti.technology_catalog (id,category,name,image_url) VALUES ($1,$2,$3,$4)',
        [catalogId, finalCategory, name, image_url]
      );
      catalogRow = { id: catalogId, category: finalCategory, name, image_url };
    }

    const id = uid();
    await pool.query(
      'INSERT INTO ti.project_technologies (id,project_id,category,name,image_url,catalog_id) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, project_id, finalCategory, catalogRow.name, catalogRow.image_url, catalogRow.id]
    );
    await logActivity(project_id, req.user.id, 'technology_change',
      `${req.user.nombre || req.user.username} agregó ${finalCategory === 'tool' ? 'la herramienta' : 'el lenguaje'} "${catalogRow.name}"`);
    res.status(201).json({ id, image_url: catalogRow.image_url, name: catalogRow.name });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/technologies/:id', upload.single('image'), async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'Nombre requerido' });
    const { rows: oldRows } = await pool.query('SELECT * FROM ti.project_technologies WHERE id=$1', [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'No encontrado' });
    const old = oldRows[0];
    if (!(await canAccessProject(req, old.project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }

    /* La imagen es opcional al editar: un archivo nuevo la reemplaza, una
       URL pegada la reemplaza, un string vacío la borra (vuelve al avatar
       con la inicial), y si no se manda nada se conserva la que ya tenía.
       Esto solo toca la tecnología de ESTE proyecto — no el catálogo
       compartido, para no afectar a otros proyectos que reutilizan el
       mismo nombre. */
    let image_url = old.image_url;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, 'qubira/ti/technologies', 'image', req.file.originalname);
      image_url = result.secure_url;
    } else if (req.body.image_url !== undefined) {
      image_url = req.body.image_url || null;
    }

    await pool.query('UPDATE ti.project_technologies SET name=$1, image_url=$2 WHERE id=$3', [name, image_url, req.params.id]);
    await logActivity(old.project_id, req.user.id, 'technology_change',
      `${req.user.nombre || req.user.username} cambió "${old.name}" a "${name}"`);
    res.json({ message: 'Actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/technologies/:id', async (req, res) => {
  try {
    const { rows: oldRows } = await pool.query('SELECT * FROM ti.project_technologies WHERE id=$1', [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ error: 'No encontrado' });
    const old = oldRows[0];
    if (!(await canAccessProject(req, old.project_id))) {
      return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    }
    await pool.query('DELETE FROM ti.project_technologies WHERE id=$1', [req.params.id]);
    await logActivity(old.project_id, req.user.id, 'technology_change',
      `${req.user.nombre || req.user.username} quitó ${old.category === 'tool' ? 'la herramienta' : 'el lenguaje'} "${old.name}"`);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   TECH STACKS / RAMIFICACIONES DE TECNOLOGÍAS
   ============================================================ */
router.get('/tech-stacks', async (req, res) => {
  try {
    const mine = await getEmployeeArea(req.user.username);
    const isTI = (mine === 'TI' && (req.user.nivel_acceso || 0) < 100);
    const { rows } = await pool.query('SELECT * FROM ti.tech_stacks ORDER BY is_quotation ASC, created_at ASC');

    // Si el usuario es de TI (OTI), se ocultan los costos y precios
    const result = rows.map(stack => {
      if (!isTI) return stack;
      const copy = JSON.parse(JSON.stringify(stack));
      if (Array.isArray(copy.stages)) {
        copy.stages.forEach(st => {
          (st.items || []).forEach(it => {
            delete it.costo;
            delete it.moneda;
            delete it.periodo;
            delete it.plans;
          });
        });
      }
      return copy;
    });
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/tech-stacks', async (req, res) => {
  try {
    const mine = await getEmployeeArea(req.user.username);
    const { name, project_type, description, stages, is_quotation, quotation_margin } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Nombre de Tech Stack requerido' });
    const id = uid();
    const pType = project_type || 'Web';
    const stg = Array.isArray(stages) ? JSON.stringify(stages) : '[]';
    await pool.query(
      `INSERT INTO ti.tech_stacks (id, name, project_type, description, stages, is_quotation, quotation_margin, created_by, created_area)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, name.trim(), pType, description || '', stg, !!is_quotation, Number(quotation_margin) || 0, req.user.username, mine]
    );
    const { rows } = await pool.query('SELECT * FROM ti.tech_stacks WHERE id=$1', [id]);
    res.status(201).json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/tech-stacks/:id', async (req, res) => {
  try {
    const mine = await getEmployeeArea(req.user.username);
    const isTI = (mine === 'TI' && (req.user.nivel_acceso || 0) < 100);
    const { rows } = await pool.query('SELECT * FROM ti.tech_stacks WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Tech Stack no encontrado' });

    const current = rows[0];
    const { name, project_type, description, stages, is_quotation, quotation_margin } = req.body;
    let finalStages = stages !== undefined ? stages : current.stages;

    // Si TI actualiza el diseño, preservamos los costos que ya estaban registrados en la BD
    if (isTI && Array.isArray(finalStages)) {
      const curItemsMap = {};
      if (Array.isArray(current.stages)) {
        current.stages.forEach(st => (st.items || []).forEach(it => { if (it.id) curItemsMap[it.id] = it; }));
      }
      finalStages.forEach(st => {
        (st.items || []).forEach(it => {
          const old = curItemsMap[it.id];
          if (old) {
            it.costo = old.costo;
            it.moneda = old.moneda;
            it.periodo = old.periodo;
            it.plans = old.plans;
          }
        });
      });
    }

    await pool.query(
      `UPDATE ti.tech_stacks SET
         name = COALESCE($1, name),
         project_type = COALESCE($2, project_type),
         description = COALESCE($3, description),
         stages = $4,
         is_quotation = COALESCE($5, is_quotation),
         quotation_margin = COALESCE($6, quotation_margin),
         updated_at = NOW()
       WHERE id = $7`,
      [
        name !== undefined ? name.trim() : null,
        project_type !== undefined ? project_type : null,
        description !== undefined ? description : null,
        JSON.stringify(finalStages),
        is_quotation !== undefined ? !!is_quotation : null,
        quotation_margin !== undefined ? Number(quotation_margin) : null,
        req.params.id
      ]
    );
    res.json({ message: 'Tech Stack actualizado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/tech-stacks/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM ti.tech_stacks WHERE id=$1', [req.params.id]);
    res.json({ message: 'Eliminado' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ============================================================
   INFO TÉCNICO (Fichas Técnicas de Herramientas y Lenguajes por Plan)
   Permite a ADG y OTI gestionar la información técnica completa del
   Catálogo de Tecnologías: planes, herramientas, límites, políticas,
   cuotas y campos extra personalizados.
   ============================================================ */
router.get('/tech-plan-info', async (req, res) => {
  try {
    const { producto, category, search, tech_id } = req.query;
    let query = `
      SELECT 
        tpi.*,
        COALESCE(tc.image_url, '') AS image_url,
        COALESCE(tpi.category, tc.category, 'tool') AS category,
        COALESCE(tpi.tech_name, tc.name, tpi.producto_nombre) AS tech_name,
        COALESCE(tc.plans, '[]'::jsonb) AS catalog_plans
      FROM ti.tech_plan_info tpi
      LEFT JOIN ti.technology_catalog tc ON (tpi.tech_id = tc.id OR LOWER(tpi.tech_name) = LOWER(tc.name) OR LOWER(tpi.producto_nombre) = LOWER(tc.name))
    `;
    const conditions = [];
    const params = [];

    if (tech_id) {
      params.push(tech_id);
      conditions.push(`(tpi.tech_id = $${params.length} OR tc.id = $${params.length})`);
    }

    if (category && category !== 'all') {
      params.push(category);
      conditions.push(`COALESCE(tpi.category, tc.category) = $${params.length}`);
    }

    const term = search || producto;
    if (term && term.trim()) {
      params.push(`%${term.trim().toLowerCase()}%`);
      conditions.push(`(
        LOWER(COALESCE(tpi.tech_name, tc.name, tpi.producto_nombre)) LIKE $${params.length}
        OR LOWER(tpi.plan_nombre) LIKE $${params.length}
        OR LOWER(tpi.descripcion) LIKE $${params.length}
      )`);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }

    const { rows } = await pool.query(query, params);
    const area = await getEmployeeArea(req.user.username);
    if (area === 'TI' || area === 'OTI') {
      rows.forEach(r => {
        r.precio = null;
        if (Array.isArray(r.catalog_plans)) {
          r.catalog_plans.forEach(p => {
            p.costo = null;
            p.margen_min = null;
            p.margen_max = null;
          });
        }
      });
    }
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/tech-plan-info', async (req, res) => {
  try {
    const b = req.body || {};
    const techName = (b.tech_name || b.name || b.producto_nombre || '').trim();
    const planNombre = (b.plan_nombre || '').trim();
    if (!techName || !planNombre) {
      return res.status(400).json({ error: 'Herramienta/Lenguaje y Nombre del Plan son requeridos.' });
    }
    const id = uid();
    const area = (await getEmployeeArea(req.user.username)) || 'OTI';
    const herramientas = Array.isArray(b.herramientas) ? JSON.stringify(b.herramientas) : '[]';
    const camposExtra = Array.isArray(b.campos_extra) ? JSON.stringify(b.campos_extra) : '[]';
    const category = b.category || b.categoria || 'tool';

    await pool.query(`
      INSERT INTO ti.tech_plan_info (
        id, tech_id, tech_name, producto_nombre, category, plan_nombre, precio, descripcion,
        limites_tecnicos, agregados, que_no_incluye, ejemplo_consumo_mensual,
        pasa_si_te_pasas_del_limite, cuando_subir, cuota_mensual, limites_archivos,
        limites_api, cuentas_usuarios, seguridad_control_acceso, entrega_dominio,
        respaldo_almacenamiento, complementos_ia, video, soporte, plan_no_resuelve,
        campos_extra, orden, created_by, created_area
      ) VALUES (
        $1, $2, $3, $3, $4, $5, $6, $7,
        $8, $9, $10, $11,
        $12, $13, $14, $15,
        $16, $17, $18, $19,
        $20, $21, $22, $23, $24,
        $25, $26, $27, $28
      )
    `, [
      id, b.tech_id || null, techName, category, planNombre,
      b.precio || '', b.descripcion || '',
      b.limites_tecnicos || '', b.agregados || '', b.que_no_incluye || '', b.ejemplo_consumo_mensual || '',
      b.pasa_si_te_pasas_del_limite || '', b.cuando_subir || '', b.cuota_mensual || '', b.limites_archivos || '',
      b.limites_api || '', b.cuentas_usuarios || '', b.seguridad_control_acceso || '', b.entrega_dominio || '',
      b.respaldo_almacenamiento || '', b.complementos_ia || '', b.video || '', b.soporte || '', b.plan_no_resuelve || '',
      camposExtra, Number(b.orden) || 0, req.user.username || 'usuario', area
    ]);

    const { rows } = await pool.query(`
      SELECT tpi.*, 
             COALESCE(tc.image_url, '') AS image_url,
             COALESCE(tpi.category, tc.category, 'tool') AS category,
             COALESCE(tpi.tech_name, tc.name, tpi.producto_nombre) AS tech_name
      FROM ti.tech_plan_info tpi
      LEFT JOIN ti.technology_catalog tc ON (tpi.tech_id = tc.id OR LOWER(tpi.tech_name) = LOWER(tc.name))
      WHERE tpi.id = $1
    `, [id]);
    res.status(201).json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/tech-plan-info/:id', async (req, res) => {
  try {
    const { rows: existing } = await pool.query('SELECT id FROM ti.tech_plan_info WHERE id=$1', [req.params.id]);
    if (!existing.length) return res.status(404).json({ error: 'Ficha técnica no encontrada.' });

    const b = req.body || {};
    const herramientas = b.herramientas !== undefined ? JSON.stringify(b.herramientas) : undefined;
    const camposExtra = b.campos_extra !== undefined ? JSON.stringify(b.campos_extra) : undefined;
    const techName = (b.tech_name || b.name || b.producto_nombre) ? (b.tech_name || b.name || b.producto_nombre).trim() : undefined;
    const category = b.category || b.categoria;

    await pool.query(`
      UPDATE ti.tech_plan_info SET
        tech_id = COALESCE($1, tech_id),
        tech_name = COALESCE($2, tech_name, producto_nombre),
        producto_nombre = COALESCE($2, producto_nombre, tech_name),
        plan_nombre = COALESCE($3, plan_nombre),
        category = COALESCE($4, category),
        categoria = COALESCE($4, categoria),
        herramientas = COALESCE($5, herramientas),
        precio = COALESCE($6, precio),
        descripcion = COALESCE($7, descripcion),
        limites_tecnicos = COALESCE($8, limites_tecnicos),
        agregados = COALESCE($9, agregados),
        que_no_incluye = COALESCE($10, que_no_incluye),
        ejemplo_consumo_mensual = COALESCE($11, ejemplo_consumo_mensual),
        pasa_si_te_pasas_del_limite = COALESCE($12, pasa_si_te_pasas_del_limite),
        cuando_subir = COALESCE($13, cuando_subir),
        cuota_mensual = COALESCE($14, cuota_mensual),
        limites_archivos = COALESCE($15, limites_archivos),
        limites_api = COALESCE($16, limites_api),
        cuentas_usuarios = COALESCE($17, cuentas_usuarios),
        seguridad_control_acceso = COALESCE($18, seguridad_control_acceso),
        entrega_dominio = COALESCE($19, entrega_dominio),
        respaldo_almacenamiento = COALESCE($20, respaldo_almacenamiento),
        complementos_ia = COALESCE($21, complementos_ia),
        video = COALESCE($22, video),
        soporte = COALESCE($23, soporte),
        plan_no_resuelve = COALESCE($24, plan_no_resuelve),
        campos_extra = COALESCE($25, campos_extra),
        orden = COALESCE($26, orden),
        updated_at = NOW()
      WHERE id = $27
    `, [
      b.tech_id !== undefined ? b.tech_id : null,
      techName !== undefined ? techName : null,
      b.plan_nombre !== undefined ? b.plan_nombre.trim() : null,
      category !== undefined ? category : null,
      herramientas !== undefined ? herramientas : null,
      b.precio !== undefined ? b.precio : null,
      b.descripcion !== undefined ? b.descripcion : null,
      b.limites_tecnicos !== undefined ? b.limites_tecnicos : null,
      b.agregados !== undefined ? b.agregados : null,
      b.que_no_incluye !== undefined ? b.que_no_incluye : null,
      b.ejemplo_consumo_mensual !== undefined ? b.ejemplo_consumo_mensual : null,
      b.pasa_si_te_pasas_del_limite !== undefined ? b.pasa_si_te_pasas_del_limite : null,
      b.cuando_subir !== undefined ? b.cuando_subir : null,
      b.cuota_mensual !== undefined ? b.cuota_mensual : null,
      b.limites_archivos !== undefined ? b.limites_archivos : null,
      b.limites_api !== undefined ? b.limites_api : null,
      b.cuentas_usuarios !== undefined ? b.cuentas_usuarios : null,
      b.seguridad_control_acceso !== undefined ? b.seguridad_control_acceso : null,
      b.entrega_dominio !== undefined ? b.entrega_dominio : null,
      b.respaldo_almacenamiento !== undefined ? b.respaldo_almacenamiento : null,
      b.complementos_ia !== undefined ? b.complementos_ia : null,
      b.video !== undefined ? b.video : null,
      b.soporte !== undefined ? b.soporte : null,
      b.plan_no_resuelve !== undefined ? b.plan_no_resuelve : null,
      camposExtra !== undefined ? camposExtra : null,
      b.orden !== undefined ? Number(b.orden) : null,
      req.params.id
    ]);

    const { rows } = await pool.query(`
      SELECT tpi.*, 
             COALESCE(tc.image_url, '') AS image_url,
             COALESCE(tpi.category, tc.category, 'tool') AS category,
             COALESCE(tpi.tech_name, tc.name, tpi.producto_nombre) AS tech_name
      FROM ti.tech_plan_info tpi
      LEFT JOIN ti.technology_catalog tc ON (tpi.tech_id = tc.id OR LOWER(tpi.tech_name) = LOWER(tc.name))
      WHERE tpi.id = $1
    `, [req.params.id]);
    res.json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/tech-plan-info/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM ti.tech_plan_info WHERE id=$1', [req.params.id]);
    res.json({ message: 'Ficha técnica eliminada con éxito.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* Compartidos con otros módulos (p.ej. calendar.js) que necesitan las mismas
   reglas de acceso a un proyecto sin reimplementarlas. */
/* ============================================================
   CALIDAD — actas de auditoría de los proyectos (seguridad, calidad y
   reglas de negocio) con el modelo MODELO_DOC/AUDITORIA. El contenido
   del acta se guarda en `datos` (JSON) y `resumen` lleva los conteos
   de hallazgos para listar sin abrir cada acta.
   ============================================================ */
const TIPOS_ACTA = { seguridad: 'SEC', calidad: 'CAL', reglas: 'RN', comision: 'COM' };
/* Quién emite cada acta y con qué documento («Flujo de Proyectos QUBIRA»):
   seguridad → DST (aprueba el Jefe de DST), calidad de software → GG (aprueba el
   Gerente General), reglas de negocio → ODACL (aprueba el Jefe Legal) y el informe de
   la comisión de prueba → OTI (revisa el Líder de QA, aprueba el Jefe de OTI).
   Las actas emitidas antes como OTI-ACT conservan su código. */
const ACTA_DOC = {
  seguridad: { area: 'DST', tipo: 'ACT', nombre: 'Acta de auditoría de seguridad', detalle: 'Seguridad' },
  calidad: { area: 'GG', tipo: 'ACT', nombre: 'Acta de auditoría de calidad de software', detalle: 'Calidad de software' },
  reglas: { area: 'ODACL', tipo: 'ACT', nombre: 'Acta de auditoría de reglas de negocio', detalle: 'Reglas de negocio' },
  comision: { area: 'OTI', tipo: 'INF', nombre: 'Informe de la comisión de prueba', detalle: 'Comisión de prueba' },
};
const ESTADOS_ACTA = ['borrador', 'en_revision', 'emitida', 'cerrada'];
let _calidadLista = null;
function ensureCalidad() {
  if (!_calidadLista) {
    _calidadLista = pool.query(`
      CREATE TABLE IF NOT EXISTS ti.auditorias_calidad (
        id TEXT PRIMARY KEY,
        codigo TEXT UNIQUE NOT NULL,
        tipo TEXT NOT NULL,
        project_id TEXT REFERENCES ti.projects(id) ON DELETE SET NULL,
        estado TEXT NOT NULL DEFAULT 'borrador',
        version TEXT NOT NULL DEFAULT '1.0',
        fecha_emision DATE,
        datos JSONB NOT NULL DEFAULT '{}'::jsonb,
        resumen JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by INTEGER, updated_by INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS auditorias_calidad_project_idx ON ti.auditorias_calidad(project_id);`).catch(e => { _calidadLista = null; throw e; });
  }
  return _calidadLista;
}
// Conteos de hallazgos por severidad y cuántos siguen abiertos / vencidos
function resumenActa(datos) {
  const hs = Array.isArray(datos?.hallazgos) ? datos.hallazgos : [];
  const sev = { critico: 0, alto: 0, medio: 0, bajo: 0 };
  const abiertos = { critico: 0, alto: 0, medio: 0, bajo: 0 };
  const hoy = new Date().toISOString().slice(0, 10);
  let vencidos = 0;
  hs.forEach(h => {
    const k = sev[h.severidad] !== undefined ? h.severidad : 'bajo';
    sev[k]++;
    const abierto = !['corregido', 'verificado'].includes(h.estado);
    if (abierto) { abiertos[k]++; if (h.fecha_limite && h.fecha_limite < hoy) vencidos++; }
  });
  const ctr = (Array.isArray(datos?.controles) ? datos.controles : []).flatMap(d => d.items || []);
  const evaluados = ctr.filter(c => ['si', 'no'].includes(c.cumple));
  return {
    total: hs.length, severidad: sev, abiertos, vencidos,
    controles: { total: ctr.length, evaluados: evaluados.length, cumplen: evaluados.filter(c => c.cumple === 'si').length },
  };
}
async function puedeVerActa(req, acta) {
  if (await isPrivilegedViewer(req)) return true;
  if (String(acta.created_by) === String(req.user.id)) return true;
  const ids = [...new Set([acta.project_id, ...(acta.datos?.proyectos_ids || [])].filter(Boolean))];
  for (const id of ids) if (await canAccessProject(req, id)) return true;
  return false;
}

router.get('/calidad/actas', async (req, res) => {
  try {
    await ensureCalidad();
    const { tipo, project_id, estado } = req.query;
    const params = []; let where = 'WHERE 1=1';
    if (tipo) { params.push(tipo); where += ` AND a.tipo=$${params.length}`; }
    // Un acta puede auditar varios proyectos: figura en cada uno de ellos
    if (project_id) { params.push(String(project_id)); where += ` AND (a.project_id=$${params.length} OR COALESCE(a.datos->'proyectos_ids','[]'::jsonb) ? $${params.length} OR COALESCE(a.datos->'proyectos','[]'::jsonb) @> jsonb_build_array(jsonb_build_object('id', $${params.length}::text)))`; }
    if (estado) { params.push(estado); where += ` AND a.estado=$${params.length}`; }
    if (!(await isPrivilegedViewer(req))) {
      const ids = await getAccessibleProjectIds(req.user.id);
      params.push(ids); params.push(req.user.id);
      where += ` AND (a.project_id = ANY($${params.length - 1}::text[]) OR COALESCE(a.datos->'proyectos_ids','[]'::jsonb) ?| $${params.length - 1}::text[] OR a.created_by = $${params.length})`;
    }
    const { rows } = await pool.query(`
      SELECT a.id, a.codigo, a.tipo, a.project_id, a.estado, a.version, to_char(a.fecha_emision,'YYYY-MM-DD') AS fecha_emision,
             a.datos, a.resumen, a.created_at, a.updated_at, a.datos->>'auditor' AS auditor, a.datos->'periodo' AS periodo,
             p.name AS project_name, p.code AS project_code, p.client AS project_client,
             cu.nombre AS created_by_name, uu.nombre AS updated_by_name
        FROM ti.auditorias_calidad a
        LEFT JOIN ti.projects p ON p.id = a.project_id
        LEFT JOIN public.usuarios cu ON cu.id = a.created_by
        LEFT JOIN public.usuarios uu ON uu.id = a.updated_by
        ${where} ORDER BY a.updated_at DESC`, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/calidad/actas/:id', async (req, res) => {
  try {
    await ensureCalidad();
    const { rows } = await pool.query(`
      SELECT a.*, to_char(a.fecha_emision,'YYYY-MM-DD') AS fecha_emision, p.name AS project_name, p.code AS project_code, p.client AS project_client
        FROM ti.auditorias_calidad a LEFT JOIN ti.projects p ON p.id = a.project_id WHERE a.id=$1`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Acta no encontrada' });
    if (!(await puedeVerActa(req, rows[0]))) return res.status(403).json({ error: 'No tienes acceso a esta acta' });
    res.json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/calidad/actas', async (req, res) => {
  try {
    await ensureCalidad();
    const { tipo, project_id, datos } = req.body || {};
    if (!TIPOS_ACTA[tipo]) return res.status(400).json({ error: 'Tipo de acta inválido' });
    if (project_id && !(await canAccessProject(req, project_id))) return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    /* El borrador no lleva código: se guarda con uno provisional «BORRADOR-…» y recibe
       el suyo (DST-ACT / GG-ACT / ODACL-ACT / OTI-INF) al enviarse a revisión. */
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const id = uid();
      const codigo = 'BORRADOR-' + id.slice(0, 8).toUpperCase();
      const d = datos && typeof datos === 'object' ? datos : {};
      await client.query(`INSERT INTO ti.auditorias_calidad (id, codigo, tipo, project_id, datos, resumen, fecha_emision, created_by, updated_by)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$8)`, [id, codigo, tipo, project_id || null, JSON.stringify(d), JSON.stringify(resumenActa(d)), d.fecha_emision || new Date().toISOString().slice(0, 10), req.user.id]);
      await client.query('COMMIT');
      if (project_id) await logActivity(project_id, req.user.id, 'audit_created', `${req.user.nombre || req.user.username} abrió el acta ${codigo} (${ACTA_DOC[tipo].detalle.toLowerCase()})`);
      res.status(201).json({ id, codigo });
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/calidad/actas/:id', async (req, res) => {
  try {
    await ensureCalidad();
    const { rows } = await pool.query('SELECT * FROM ti.auditorias_calidad WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Acta no encontrada' });
    const acta = rows[0];
    if (!(await puedeVerActa(req, acta))) return res.status(403).json({ error: 'No tienes acceso a esta acta' });
    const b = req.body || {};
    const datos = b.datos && typeof b.datos === 'object' ? b.datos : acta.datos;
    const estado = ESTADOS_ACTA.includes(b.estado) ? b.estado : acta.estado; // «anulada» solo por Anular (con motivo)
    let projectId = b.project_id !== undefined ? (b.project_id || null) : acta.project_id;
    if (projectId && projectId !== acta.project_id && !(await canAccessProject(req, projectId))) return res.status(403).json({ error: 'No tienes acceso a este proyecto' });
    const version = String(b.version || acta.version || '1.0').slice(0, 10);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(datos.fecha_emision || '')) ? datos.fecha_emision : acta.fecha_emision;
    if (acta.estado === 'anulada') return res.status(409).json({ error: `El acta ${acta.codigo} está anulada.` });
    // Al salir de borrador recibe el código del área que audita (ver ACTA_DOC) y entra en ruta
    let codigo = acta.codigo;
    const esBorrador = /^BORRADOR-/.test(acta.codigo);
    const yaEmitida = esBorrador ? await DM.docDe('TI-ACTAS', acta.id) : null; // reintento tras un error: no emitir dos veces
    if (yaEmitida) codigo = yaEmitida.codigo;
    else if (esBorrador && estado !== 'borrador') {
      const cfg = ACTA_DOC[acta.tipo] || ACTA_DOC.seguridad;
      const proy = projectId ? (await pool.query('SELECT p.name, u.username FROM ti.projects p LEFT JOIN public.usuarios u ON u.id::text = p.created_by::text WHERE p.id = $1', [projectId])).rows[0] : null;
      // Nadie aprueba lo que su área pidió: si el proyecto lo pidió GG, el acta de calidad la aprueba ADG (CTO)
      const pidioGG = acta.tipo === 'calidad' && !!(proy && proy.username) && ((await infoCargo(proy.username).catch(() => null)) || {}).area === 'GG';
      codigo = (await DM.emitirRegistro(req.user, {
        tipo: cfg.tipo, area: cfg.area, titulo: `${cfg.nombre}${proy ? ' – ' + proy.name : ''}`,
        detalle: cfg.detalle, elevar_adg: pidioGG, modulo: 'TI-ACTAS', id_origen: acta.id,
      })).codigo;
    }
    // Emitida o cerrada solo cuando el acta terminó su ruta (la aprueba el N3+ del área que audita, o ADG)
    if (['emitida', 'cerrada'].includes(estado) && estado !== acta.estado) await DM.exigirAprobado('TI-ACTAS', acta.id, 'emítela');
    const { rows: out } = await pool.query(`UPDATE ti.auditorias_calidad SET datos=$2::jsonb, resumen=$3::jsonb, estado=$4, project_id=$5, version=$6, fecha_emision=$7,
      updated_by=$8, codigo=$9, updated_at=NOW() WHERE id=$1 RETURNING id, codigo, estado, resumen, updated_at`,
      [req.params.id, JSON.stringify(datos), JSON.stringify(resumenActa(datos)), estado, projectId, version, fecha, req.user.id, codigo]);
    if (codigo !== acta.codigo && projectId) await logActivity(projectId, req.user.id, 'audit_status', `${req.user.nombre || req.user.username} envió a revisión el acta ${codigo}`);
    if (projectId && estado !== acta.estado) {
      await logActivity(projectId, req.user.id, 'audit_status', `${req.user.nombre || req.user.username} cambió el acta ${acta.codigo} a «${estado.replace('_', ' ')}»`);
    }
    res.json(out[0]);
  } catch (e) { DM.responder(res, e, '[TI] actualizar acta:'); }
});

/* Eliminar: solo un borrador (sin código) y solo quien lo creó.
   Un acta con código se anula con motivo (su número no se reutiliza). */
router.delete('/calidad/actas/:id', async (req, res) => {
  try {
    await ensureCalidad();
    const { rows } = await pool.query('SELECT * FROM ti.auditorias_calidad WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Acta no encontrada' });
    const acta = rows[0];
    const esBorrador = /^BORRADOR-/.test(acta.codigo);
    if (esBorrador) {
      if (String(acta.created_by) !== String(req.user.id)) return res.status(403).json({ error: 'Solo quien creó el borrador puede eliminarlo' });
      await pool.query('DELETE FROM ti.auditorias_calidad WHERE id=$1', [req.params.id]);
      if (acta.project_id) await logActivity(acta.project_id, req.user.id, 'audit_deleted', `${req.user.nombre || req.user.username} eliminó un borrador de acta de auditoría`);
      return res.json({ ok: true });
    }
    const motivo = (req.body || {}).motivo || req.query.motivo;
    if (!String(motivo || '').trim()) return res.status(400).json({ error: `El acta ${acta.codigo} ya tiene código: no se elimina, se anula. Escribe el motivo.` });
    await DM.anular(req.user, 'TI-ACTAS', acta.id, motivo);
    await pool.query("UPDATE ti.auditorias_calidad SET estado='anulada', updated_by=$2, updated_at=NOW() WHERE id=$1", [acta.id, req.user.id]);
    if (acta.project_id) await logActivity(acta.project_id, req.user.id, 'audit_deleted', `${req.user.nombre || req.user.username} anuló el acta de auditoría ${acta.codigo}: ${String(motivo).trim()}`);
    res.json({ ok: true, anulada: true });
  } catch (e) { DM.responder(res, e, '[TI] anular acta:'); }
});

/* ============================================================
   DOCUMENTACIÓN (antes «Informes de Estado del Proyecto»)
   Documentos que emite la Alta Dirección (ADG) o la Gerencia General (GG):
   INF, CTR, CST, ACT, MEM, SOL, PLN, CLG (DOCUMENTO) y PRF, FMT (VERSIONADO).
   - El código lleva la sigla del área que emite (ADG-INF-2026-001, GG-MEM-2026-003…)
     y lo asigna el servidor al EMITIR, con el correlativo atómico del
     registro central (CODIFICACION.md). El borrador no tiene código.
   - El proyecto es opcional: hay documentos de planes o estrategia interna.
   - Derivación: las áreas participantes de INF, PLN, MEM y ACT revisan en
     orden en la ruta central; SOL va al área destino; los demás tipos siguen
     la ruta por defecto de su tipo.
   - Lo emitido no se edita salvo que esté OBSERVADO (vuelve a quien lo creó).
   La tabla conserva su nombre (ti.informes_estado) para no romper datos ni enlaces.
   ============================================================ */

const C = require('../lib/codificacion');
const TIPOS_DOCUMENTACION = ['INF', 'CTR', 'CST', 'ACT', 'MEM', 'SOL', 'PLN', 'CLG', 'PRF', 'FMT'];
const TIPOS_DERIVABLES = ['INF', 'PLN', 'MEM', 'ACT'];
const PLANTILLAS = ['estado_proyecto', 'general'];
const CLASIFICACIONES = ['Pública', 'Uso interno', 'Confidencial', 'Restringida']; // ISO/IEC 27001 (A.5.12)
const ESTADOS_EDITABLES_CENTRAL = ['OBSERVADO'];
const textoLimpio = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

let _informesListo = null;
function ensureInformes() {
  if (!_informesListo) {
    _informesListo = pool.query(`
      CREATE TABLE IF NOT EXISTS ti.informes_estado (
        id TEXT PRIMARY KEY,
        codigo TEXT UNIQUE,
        area TEXT NOT NULL DEFAULT 'ADG',
        tipo_doc TEXT NOT NULL DEFAULT 'INF',
        anio INTEGER,
        numero INTEGER,
        detalle TEXT NOT NULL DEFAULT 'Estado de Proyecto',
        project_id TEXT REFERENCES ti.projects(id) ON DELETE SET NULL,
        titulo TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'borrador',
        version TEXT NOT NULL DEFAULT '1.0',
        fecha_emision DATE,
        fecha_limite DATE,
        elaborado_por INTEGER,
        revisado_por_odn INTEGER,
        revisado_por_opp INTEGER,
        aprobado_por INTEGER,
        datos JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_by INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(area, tipo_doc, anio, numero)
      );
      CREATE INDEX IF NOT EXISTS informes_estado_project_idx ON ti.informes_estado(project_id);
      CREATE INDEX IF NOT EXISTS informes_estado_estado_idx ON ti.informes_estado(estado);
      CREATE INDEX IF NOT EXISTS informes_estado_anio_idx ON ti.informes_estado(anio, numero);
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS siguiente_figura INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE ti.informes_estado ALTER COLUMN codigo DROP NOT NULL;
      ALTER TABLE ti.informes_estado ALTER COLUMN anio DROP NOT NULL;
      ALTER TABLE ti.informes_estado ALTER COLUMN numero DROP NOT NULL;
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS plantilla TEXT NOT NULL DEFAULT 'estado_proyecto';
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS doc_id BIGINT;
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS area_destino TEXT;
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS elevar_adg BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS referencia TEXT;
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS clasificacion TEXT NOT NULL DEFAULT 'Uso interno';
      ALTER TABLE ti.informes_estado ADD COLUMN IF NOT EXISTS creado_por_usuario TEXT;
      CREATE INDEX IF NOT EXISTS informes_estado_tipo_idx ON ti.informes_estado(tipo_doc);
      CREATE TABLE IF NOT EXISTS ti.informe_figuras (
        informe_id TEXT NOT NULL REFERENCES ti.informes_estado(id) ON DELETE CASCADE,
        numero INTEGER NOT NULL,
        leyenda TEXT NOT NULL,
        mime TEXT NOT NULL,
        contenido BYTEA NOT NULL,
        PRIMARY KEY (informe_id, numero)
      );
      ALTER TABLE ti.informe_figuras ADD COLUMN IF NOT EXISTS seccion TEXT NOT NULL DEFAULT '';
    `).catch(e => { _informesListo = null; throw e; });
  }
  return _informesListo;
}

/* Área que emite: ADG (o superadministrador / Presidente) → ADG; personal de GG → GG. */
async function areaEmisora(req) {
  const quien = await C.quienEs(req.user);
  if (quien.esADG) return { quien, area: 'ADG' };
  if (quien.sigla === 'GG') return { quien, area: 'GG' };
  return { quien, area: null };
}

/* Fila con el estado del registro central */
async function leerDocumento(id, cli = pool) {
  await C.asegurarCodificacion();
  const { rows } = await cli.query(`
    SELECT i.*, p.name AS project_name, p.code AS project_code, p.client AS project_client,
           p.company_logo AS project_logo, p.description AS project_description,
           p.website_url AS project_url, p.project_type, p.status AS project_status,
           e.nombre AS elaborado_nombre, ap.nombre AS aprobado_nombre,
           d.estado AS doc_estado, d.codigo AS doc_codigo, d.motivo_anulacion, d.reemplazado_por,
           d.creado_por AS doc_creado_por, d.edicion_por, d.edicion_desde, d.edicion_latido, COALESCE(d.revision, 0) AS revision
    FROM ti.informes_estado i
    LEFT JOIN ti.projects p ON p.id = i.project_id
    LEFT JOIN public.usuarios e ON e.id = i.elaborado_por
    LEFT JOIN public.usuarios ap ON ap.id = i.aprobado_por
    LEFT JOIN doc.documentos d ON d.id = i.doc_id
    WHERE i.id=$1`, [id]);
  return rows[0] || null;
}

/* ¿Se puede editar el contenido? Borrador sin emitir, documento observado, documento antiguo sin registro
   central, o documento en ruta cuyo autor abrió la edición antes de la primera revisión (candado suyo). */
function enEdicionDe(inf, usuario) {
  if (!inf || inf.doc_estado !== 'EN RUTA' || !inf.edicion_por) return false;
  const activo = require('./documentos').servicio.candadoActivo(inf);
  return activo && String(inf.edicion_por).toLowerCase() === String(usuario || '').toLowerCase();
}
function editable(inf, usuario) {
  if (!inf) return false;
  if (!inf.doc_id) return true;
  if (ESTADOS_EDITABLES_CENTRAL.includes(inf.doc_estado)) return true;
  return enEdicionDe(inf, usuario);
}
async function exigirEditable(req, res) {
  await ensureInformes();
  const inf = await leerDocumento(req.params.id);
  if (!inf) { res.status(404).json({ error: 'Documento no encontrado' }); return null; }
  if (!editable(inf, req.user.username)) { res.status(409).json({ error: 'El documento ya fue emitido y está en su ruta o aprobado: no se edita. Si cambia, anúlalo y emite uno nuevo.' }); return null; }
  return inf;
}

const subirFigura = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }).single('imagen');

function mimeFigura(buffer) {
  if (buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (buffer.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

router.get('/informes-estado/:id/figuras', async (req, res) => {
  try {
    await ensureInformes();
    const { rows } = await pool.query(
      'SELECT numero, leyenda, seccion FROM ti.informe_figuras WHERE informe_id=$1 ORDER BY numero', [req.params.id]
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/informes-estado/:id/figuras', (req, res) => {
  subirFigura(req, res, async error => {
    if (error) return res.status(400).json({ error: 'Selecciona una imagen de hasta 5 MB.' });
    const buffer = req.file?.buffer;
    const mime = buffer && mimeFigura(buffer);
    const leyenda = typeof req.body?.leyenda === 'string' ? req.body.leyenda.trim().slice(0, 300) : '';
    const seccion = typeof req.body?.seccion === 'string' ? req.body.seccion.trim().slice(0, 120) : '';
    if (!mime || !leyenda) return res.status(400).json({ error: 'Se requiere una imagen PNG, JPEG o WebP y su leyenda.' });
    try {
      if (!(await exigirEditable(req, res))) return;
      const { rows } = await pool.query(`
        WITH figura AS (
          UPDATE ti.informes_estado SET siguiente_figura=siguiente_figura+1 WHERE id=$1
          RETURNING id, siguiente_figura-1 AS numero
        )
        INSERT INTO ti.informe_figuras (informe_id, numero, leyenda, mime, contenido, seccion)
        SELECT id, numero, $2, $3, $4, $5 FROM figura RETURNING numero, leyenda, seccion
      `, [req.params.id, leyenda, mime, buffer, seccion]);
      if (!rows.length) return res.status(404).json({ error: 'Documento no encontrado' });
      res.status(201).json(rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
});

router.get('/informes-estado/:id/figuras/:numero', async (req, res) => {
  try {
    await ensureInformes();
    const { rows } = await pool.query(
      'SELECT mime, contenido FROM ti.informe_figuras WHERE informe_id=$1 AND numero::text=$2',
      [req.params.id, req.params.numero]
    );
    if (!rows.length) return res.status(404).json({ error: 'Figura no encontrada' });
    res.set('X-Content-Type-Options', 'nosniff').set('Cache-Control', 'private, no-store').type(rows[0].mime).send(rows[0].contenido);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.patch('/informes-estado/:id/figuras/:numero', async (req, res) => {
  const leyenda = typeof req.body?.leyenda === 'string' ? req.body.leyenda.trim().slice(0, 300) : '';
  const seccion = typeof req.body?.seccion === 'string' ? req.body.seccion.trim().slice(0, 120) : null;
  if (!leyenda) return res.status(400).json({ error: 'Escribe una leyenda para la figura.' });
  try {
    if (!(await exigirEditable(req, res))) return;
    const { rows } = await pool.query(
      'UPDATE ti.informe_figuras SET leyenda=$3, seccion=COALESCE($4,seccion) WHERE informe_id=$1 AND numero::text=$2 RETURNING numero, leyenda, seccion',
      [req.params.id, req.params.numero, leyenda, seccion]
    );
    if (!rows.length) return res.status(404).json({ error: 'Figura no encontrada' });
    res.json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/informes-estado/:id/figuras/:numero', async (req, res) => {
  try {
    if (!(await exigirEditable(req, res))) return;
    await pool.query('DELETE FROM ti.informe_figuras WHERE informe_id=$1 AND numero::text=$2', [req.params.id, req.params.numero]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* GET /informes-estado — listar (filtros: project_id, estado, tipo) */
router.get('/informes-estado', async (req, res) => {
  try {
    await ensureInformes();
    await C.asegurarCodificacion();
    const { project_id, estado, tipo } = req.query;
    let where = 'WHERE 1=1'; const params = [];
    if (project_id) { params.push(project_id); where += ` AND i.project_id=$${params.length}`; }
    if (estado) { params.push(estado); where += ` AND COALESCE(d.estado, i.estado)=$${params.length}`; }
    if (tipo) { params.push(String(tipo).toUpperCase()); where += ` AND i.tipo_doc=$${params.length}`; }
    const { rows } = await pool.query(`
      SELECT i.id, i.codigo, i.area, i.tipo_doc, i.detalle, i.plantilla, i.project_id, i.titulo, i.estado, i.version,
             i.fecha_emision, i.fecha_limite, i.created_at, i.updated_at, i.doc_id, i.area_destino, i.clasificacion,
             i.referencia, i.creado_por_usuario, i.datos->'areas_participantes' AS areas_participantes,
             p.name AS project_name, p.code AS project_code, p.client AS project_client,
             p.company_logo AS project_logo,
             e.nombre AS elaborado_nombre, ap.nombre AS aprobado_nombre,
             d.estado AS doc_estado,
             (d.edicion_por IS NOT NULL AND d.edicion_latido > now() - interval '30 minutes') AS en_edicion,
             (SELECT json_build_object('area', r.area, 'accion', r.accion) FROM doc.ruta r
               WHERE r.documento_id = d.id AND r.planificado AND r.fecha IS NULL ORDER BY r.ronda DESC, r.orden LIMIT 1) AS pendiente
      FROM ti.informes_estado i
      LEFT JOIN ti.projects p ON p.id = i.project_id
      LEFT JOIN public.usuarios e ON e.id = i.elaborado_por
      LEFT JOIN public.usuarios ap ON ap.id = i.aprobado_por
      LEFT JOIN doc.documentos d ON d.id = i.doc_id
      ${where}
      ORDER BY i.created_at DESC
    `, params);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* GET /informes-estado/:id — detalle, con la ruta del registro central */
router.get('/informes-estado/:id', async (req, res) => {
  try {
    await ensureInformes();
    await C.asegurarCodificacion();
    const inf = await leerDocumento(req.params.id);
    if (!inf) return res.status(404).json({ error: 'Documento no encontrado' });
    let ruta = [];
    if (inf.doc_id) {
      ({ rows: ruta } = await pool.query('SELECT * FROM doc.ruta WHERE documento_id = $1 ORDER BY ronda, orden, id', [inf.doc_id]));
    }
    const { area } = await areaEmisora(req);
    let edicion = null;
    if (inf.doc_id) {
      const S = require('./documentos').servicio;
      edicion = S.estadoEdicion({ ...inf, estado: inf.doc_estado, creado_por: inf.doc_creado_por }, ruta, req.user.username);
    }
    // Mientras el autor edita, los demás no ven el contenido (verán la versión nueva al terminar)
    const oculto = !!(edicion && edicion.en_edicion && !edicion.mia);
    const salidaInf = oculto ? { ...inf, datos: {}, oculto_por_edicion: true } : inf;
    res.json({ ...salidaInf, ruta, edicion, editable: editable(inf, req.user.username), puede_emitir: !!area, usuario_actual: req.user.username });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* POST /informes-estado — crear un BORRADOR (sin código) */
router.post('/informes-estado', async (req, res) => {
  try {
    await ensureInformes();
    const { area } = await areaEmisora(req);
    if (!area) return res.status(403).json({ error: 'Solo la Alta Dirección (ADG) o la Gerencia General (GG) emiten documentos desde aquí' });
    const b = req.body || {};
    const tipo = String(b.tipo_doc || 'INF').trim().toUpperCase();
    if (!TIPOS_DOCUMENTACION.includes(tipo)) return res.status(400).json({ error: 'Elige un tipo de documento válido' });
    const titulo = textoLimpio(b.titulo, 300);
    if (!titulo) return res.status(400).json({ error: 'El título es requerido' });
    const plantilla = tipo === 'INF' && b.plantilla === 'estado_proyecto' ? 'estado_proyecto' : 'general';
    if (plantilla === 'estado_proyecto' && !b.project_id) return res.status(400).json({ error: 'El informe de estado de proyecto necesita un proyecto vinculado' });
    const clasificacion = CLASIFICACIONES.includes(b.clasificacion) ? b.clasificacion : 'Uso interno';
    const destino = textoLimpio(b.area_destino, 5);
    const id = uid();
    await pool.query(`
      INSERT INTO ti.informes_estado
        (id, codigo, area, tipo_doc, anio, numero, detalle, plantilla, project_id, titulo, estado, version, fecha_limite,
         elaborado_por, datos, area_destino, elevar_adg, referencia, clasificacion, creado_por_usuario)
      VALUES ($1,NULL,$2,$3,NULL,NULL,$4,$5,$6,$7,'borrador','1.0',$8,$9,$10::jsonb,$11,$12,$13,$14,$15)
    `, [id, area, tipo, textoLimpio(b.detalle, 120) || (plantilla === 'estado_proyecto' ? 'Estado de Proyecto' : ''), plantilla,
        b.project_id || null, titulo, b.fecha_limite || null, req.user.id, JSON.stringify(b.datos || {}),
        destino ? destino.toUpperCase() : null, !!b.elevar_adg, textoLimpio(b.referencia, 40), clasificacion, req.user.username]);
    await logActivity(b.project_id, req.user.id, 'updated', `${req.user.nombre || req.user.username} creó el borrador ${area}-${tipo} «${titulo}»`);
    res.status(201).json(await leerDocumento(id));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* POST /informes-estado/:id/duplicar — copia el contenido en un borrador nuevo (sin código ni figuras) */
router.post('/informes-estado/:id/duplicar', async (req, res) => {
  try {
    await ensureInformes();
    const { area } = await areaEmisora(req);
    if (!area) return res.status(403).json({ error: 'Solo ADG o GG crean documentos desde aquí' });
    const o = await leerDocumento(req.params.id);
    if (!o) return res.status(404).json({ error: 'Documento no encontrado' });
    const id = uid();
    const datos = { ...(o.datos || {}) };
    delete datos.responsables_revision; delete datos.responsables_revision_ids;
    await pool.query(`
      INSERT INTO ti.informes_estado
        (id, codigo, area, tipo_doc, detalle, plantilla, project_id, titulo, estado, version, fecha_limite, elaborado_por, datos,
         area_destino, elevar_adg, referencia, clasificacion, creado_por_usuario)
      VALUES ($1,NULL,$2,$3,$4,$5,$6,$7,'borrador','1.0',NULL,$8,$9::jsonb,$10,$11,$12,$13,$14)
    `, [id, area, o.tipo_doc, o.detalle || '', o.plantilla || 'general', o.project_id, `Copia de ${o.titulo}`.slice(0, 300), req.user.id,
        JSON.stringify(datos), o.area_destino, !!o.elevar_adg, o.codigo || o.referencia, o.clasificacion || 'Uso interno', req.user.username]);
    res.status(201).json(await leerDocumento(id));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* PUT /informes-estado/:id — guardar contenido (solo borrador, observado o documento antiguo) */
router.put('/informes-estado/:id', async (req, res) => {
  try {
    const o = await exigirEditable(req, res);
    if (!o) return;
    const b = req.body || {};
    const tiene = k => Object.prototype.hasOwnProperty.call(b, k);
    const titulo = tiene('titulo') ? (textoLimpio(b.titulo, 300) || o.titulo) : o.titulo;
    const clasificacion = tiene('clasificacion') && CLASIFICACIONES.includes(b.clasificacion) ? b.clasificacion : o.clasificacion;
    const destino = tiene('area_destino') ? (textoLimpio(b.area_destino, 5) || '').toUpperCase() || null : o.area_destino;
    // Solo un documento antiguo (sin registro central) cambia su estado con este guardado
    const estado = !o.doc_id && tiene('estado') && ['borrador', 'en_revision', 'emitido', 'cerrado'].includes(b.estado) ? b.estado : o.estado;
    const { rows: updated } = await pool.query(`
      UPDATE ti.informes_estado SET
        titulo=$1, estado=$2, version=$3, fecha_emision=$4, fecha_limite=$5,
        project_id=$6, revisado_por_odn=$7, revisado_por_opp=$8, aprobado_por=$9,
        datos=$10::jsonb, updated_by=$11, updated_at=NOW(),
        detalle=$13, area_destino=$14, elevar_adg=$15, referencia=$16, clasificacion=$17
      WHERE id=$12
      RETURNING id
    `, [titulo, estado, tiene('version') ? (textoLimpio(String(b.version ?? ''), 24) || '1.0') : o.version,
        tiene('fecha_emision') ? (b.fecha_emision || null) : o.fecha_emision,
        tiene('fecha_limite') ? (b.fecha_limite || null) : o.fecha_limite,
        tiene('project_id') ? (b.project_id || null) : o.project_id,
        tiene('revisado_por_odn') ? (b.revisado_por_odn || null) : o.revisado_por_odn,
        tiene('revisado_por_opp') ? (b.revisado_por_opp || null) : o.revisado_por_opp,
        tiene('aprobado_por') ? (b.aprobado_por || null) : o.aprobado_por,
        JSON.stringify(tiene('datos') ? (b.datos || {}) : o.datos), req.user.id, req.params.id,
        tiene('detalle') ? (textoLimpio(b.detalle, 120) || '') : o.detalle,
        destino, tiene('elevar_adg') ? !!b.elevar_adg : o.elevar_adg,
        tiene('referencia') ? textoLimpio(b.referencia, 40) : o.referencia, clasificacion]);
    if (!updated.length) return res.status(404).json({ error: 'Documento no encontrado' });
    // Guardar mientras edita en ruta mantiene vivo su candado
    if (o.doc_id && enEdicionDe(o, req.user.username)) await pool.query('UPDATE doc.documentos SET edicion_latido = now() WHERE id = $1', [o.doc_id]);
    res.json(await leerDocumento(req.params.id));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* POST /informes-estado/:id/emitir — asigna el código del área emisora y envía el documento a su ruta.
   Áreas participantes (INF, PLN, MEM, ACT) → revisan en orden; SOL → área destino; resto → ruta del tipo. */
router.post('/informes-estado/:id/emitir', async (req, res) => {
  const cli = await pool.connect();
  try {
    await ensureInformes();
    await C.asegurarCodificacion();
    const { quien, area } = await areaEmisora(req);
    if (!area) { cli.release(); return res.status(403).json({ error: 'Solo ADG o GG emiten documentos desde aquí' }); }
    await cli.query('BEGIN');
    const { rows } = await cli.query('SELECT * FROM ti.informes_estado WHERE id=$1 FOR UPDATE', [req.params.id]);
    const inf = rows[0];
    if (!inf) throw Object.assign(new Error('Documento no encontrado'), { status: 404 });
    if (inf.doc_id || inf.codigo || inf.estado !== 'borrador') throw Object.assign(new Error('Este documento ya fue emitido'), { status: 409 });
    const tipo = String(inf.tipo_doc).trim();
    if (!TIPOS_DOCUMENTACION.includes(tipo)) throw Object.assign(new Error('Tipo de documento no válido'), { status: 400 });
    const datos = inf.datos || {};
    const b = req.body || {};
    const elevar = b.elevar_adg === undefined ? !!inf.elevar_adg : !!b.elevar_adg;
    let destino = inf.area_destino || null;
    const areasActivas = (await require('../lib/employeeArea').listarAreas()).map(a => a.sigla);
    if (tipo === 'SOL' && (!destino || !areasActivas.includes(destino))) throw Object.assign(new Error('Una solicitud necesita el área destino (en Portada)'), { status: 400 });
    if (destino && !areasActivas.includes(destino)) destino = null;
    let revisores = null;
    if (TIPOS_DERIVABLES.includes(tipo) && Array.isArray(datos.areas_participantes)) {
      revisores = [...new Set(datos.areas_participantes.map(x => String(x).trim().toUpperCase()))]
        .filter(x => x && x !== inf.area && x !== 'ADG' && areasActivas.includes(x)).slice(0, 8);
      if (!revisores.length) revisores = null;
    }
    if (!inf.titulo || !String(inf.titulo).trim()) throw Object.assign(new Error('Escribe el título del documento'), { status: 400 });
    // El registro central se crea aquí (el área dueña es la que emite, como pidió la Alta Dirección)
    const detalle = inf.detalle || (inf.plantilla === 'estado_proyecto' ? 'Estado de Proyecto' : null);
    const { rows: [doc] } = await cli.query(`INSERT INTO doc.documentos
        (area, tipo, detalle, titulo, estado, area_destino, elevar_adg, referencia, modulo, id_origen, creado_por, revisores, fecha_documento)
      VALUES ($1,$2,$3,$4,'BORRADOR',$5,$6,$7,'DOCUMENTACION',$8,$9,$10,$11) RETURNING id`,
      [inf.area, tipo, detalle, String(inf.titulo).trim(), destino, elevar, inf.referencia || null, inf.id,
        quien.usuario, revisores, inf.fecha_emision || null]);
    const emitido = await require('./documentos').servicio.emitir(cli, quien, doc.id);
    await cli.query(`UPDATE ti.informes_estado SET codigo=$2, anio=$3, numero=$4, doc_id=$5, estado='emitido',
        fecha_emision=COALESCE(fecha_emision, (now() AT TIME ZONE 'America/Lima')::date), elevar_adg=$6, area_destino=$7,
        updated_by=$8, updated_at=NOW() WHERE id=$1`,
      [inf.id, emitido.codigo, emitido.anio || null, emitido.numero, emitido.id, elevar, destino, req.user.id]);
    await cli.query('COMMIT');
    cli.release();
    await logActivity(inf.project_id, req.user.id, 'updated', `${req.user.nombre || req.user.username} emitió ${emitido.codigo} – ${inf.titulo}`);
    const salida = await leerDocumento(inf.id);
    const { rows: ruta } = await pool.query('SELECT * FROM doc.ruta WHERE documento_id = $1 ORDER BY ronda, orden, id', [emitido.id]);
    res.json({ ...salida, ruta, editable: editable(salida), puede_emitir: true });
  } catch (e) {
    await cli.query('ROLLBACK').catch(() => {});
    cli.release();
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error('[TI] emitir documento:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* DELETE /informes-estado/:id — eliminar (solo un borrador nunca emitido; quien lo creó o ADG) */
router.delete('/informes-estado/:id', async (req, res) => {
  try {
    await ensureInformes();
    const { quien, area } = await areaEmisora(req);
    if (!area) return res.status(403).json({ error: 'Solo ADG o GG gestionan estos documentos' });
    const { rows } = await pool.query('SELECT * FROM ti.informes_estado WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Documento no encontrado' });
    const d = rows[0];
    if (d.estado !== 'borrador' || d.doc_id) return res.status(400).json({ error: 'Lo emitido no se elimina: se anula con motivo' });
    if (d.creado_por_usuario && d.creado_por_usuario.toLowerCase() !== req.user.username.toLowerCase() && !quien.esADG) {
      return res.status(403).json({ error: 'Solo quien creó el borrador (o ADG) puede eliminarlo' });
    }
    await pool.query('DELETE FROM ti.informes_estado WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* PATCH /informes-estado/:id/estado — solo documentos antiguos sin registro central */
router.patch('/informes-estado/:id/estado', async (req, res) => {
  try {
    await ensureInformes();
    const { estado } = req.body;
    const ESTADOS = ['borrador', 'en_revision', 'emitido', 'cerrado'];
    if (!ESTADOS.includes(estado)) return res.status(400).json({ error: 'Estado inválido' });
    const { rows } = await pool.query(
      `UPDATE ti.informes_estado SET estado=$1, updated_by=$2, updated_at=NOW()
       WHERE id=$3 AND doc_id IS NULL RETURNING *`,
      [estado, req.user.id, req.params.id]
    );
    if (!rows.length) return res.status(409).json({ error: 'Este documento sigue su ruta en el registro central: actúa desde la ruta' });
    res.json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.helpers = { isPrivilegedViewer, canAccessProject, isProjectResponsible, getAccessibleProjectIds, logActivity, ensureSchema };

module.exports = router;
