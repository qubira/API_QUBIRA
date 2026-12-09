'use strict';

const express    = require('express');
const { canonArea, asegurarAreas, refrescarAreas } = require('../lib/employeeArea');
const Codif = require('../lib/codificacion');
const { siglasUsadas } = Codif;
const { asegurarJerarquia, infoCargo, normalizarCargoEmpleado, datosJerarquia, validarJerarquiaEmpleado } = require('../lib/jerarquia');
const crypto     = require('crypto');
const multer     = require('multer');
const bcrypt     = require('bcryptjs');
const { pool }   = require('../db');
const cloudinary = require('../config/cloudinary');
const { requireAuth } = require('../middleware/auth');
const { requireModuleAccess } = require('../lib/moduleAccess');
const { encrypt: encryptField, decrypt: decryptField } = require('../lib/crypto');

const router = express.Router();
router.use(requireAuth); /* toda el area de RRHH exige sesion valida */
router.use(requireModuleAccess('RRHH', 'ORH'));

function uid() { return crypto.randomUUID(); }

/* ============================================================
   Subida de foto de perfil — Cloudinary (misma cuenta que usa
   QUBIRA para los videos, carpeta separada para no mezclarlos)
   ============================================================ */
const uploadFoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('El archivo debe ser una imagen'));
    }
    cb(null, true);
  },
});

function subirFotoACloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: 'image',
        folder: 'qubira/rrhh/empleados',
        transformation: [{ width: 400, height: 400, crop: 'fill', gravity: 'face' }],
      },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    stream.end(buffer);
  });
}

/* ============================================================
   Subida de documentos de empleado — mismo patrón que la foto,
   pero como archivo "raw" (PDF, imágenes, etc.) en otra carpeta.
   ============================================================ */
const uploadDoc = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

function subirDocumentoACloudinary(buffer, originalName) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: 'raw',
        folder: 'qubira/rrhh/documentos',
        public_id: `${uid()}_${(originalName || 'archivo').replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    stream.end(buffer);
  });
}

/* Cloudinary bloquea la entrega pública de PDF subidos como "raw" (ACL
   deny). Para verlos igual, generamos un link de descarga firmado vía el
   Admin API (autenticado con la API key/secret) en vez de la URL pública. */
function signedRawFileUrl(cloudinaryUrl) {
  const m = cloudinaryUrl.match(/\/raw\/upload\/v\d+\/(.+)$/);
  if (!m) return null;
  const publicId = decodeURIComponent(m[1]);
  return cloudinary.utils.private_download_url(publicId, null, { resource_type: 'raw', type: 'upload' });
}

/* CV subido por un postulante desde la bolsa de trabajo pública — mismo
   patrón que subirDocumentoACloudinary, carpeta separada. Exportada para
   que jobs-public.js (router sin auth) la reutilice en vez de duplicar
   la lógica de subida. */
function subirCvACloudinary(buffer, originalName) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: 'raw',
        folder: 'qubira/rrhh/candidatos_cv',
        public_id: `${uid()}_${(originalName || 'cv').replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    stream.end(buffer);
  });
}

router.post('/empleados/foto', (req, res) => {
  uploadFoto.single('foto')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ ok: false, error: err.message || 'Error al procesar la imagen' });
    }
    try {
      if (!req.file) {
        return res.status(400).json({ ok: false, error: 'Debes adjuntar una imagen' });
      }
      const result = await subirFotoACloudinary(req.file.buffer);
      return res.json({ ok: true, data: { url: result.secure_url } });
    } catch (cloudErr) {
      console.error('[RRHH] Error subiendo foto a Cloudinary:', cloudErr.message);
      return res.status(502).json({ ok: false, error: 'No se pudo subir la imagen a Cloudinary' });
    }
  });
});

/* ============================================================
   Esquema — se crea solo si no existe (misma base Neon que QUBIRA,
   pero aislado en su propio schema "rrhh" para no chocar con nada)
   ============================================================ */
let ready = null;
function ensureSchema() {
  if (!ready) {
    ready = pool.query(`
      CREATE SCHEMA IF NOT EXISTS rrhh;

      CREATE TABLE IF NOT EXISTS rrhh.catalogos (
        id TEXT PRIMARY KEY, catalogo TEXT NOT NULL, nombre TEXT NOT NULL, parent_id TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.departamentos (
        id TEXT PRIMARY KEY, nombre TEXT NOT NULL, descripcion TEXT, encargado_id TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.empleados (
        id TEXT PRIMARY KEY,
        primer_nombre TEXT, segundo_nombre TEXT, primer_apellido TEXT, segundo_apellido TEXT,
        nombre TEXT, apellido TEXT,
        tipo_documento_id TEXT, numero_documento TEXT, nacionalidad_id TEXT, estado_civil_id TEXT,
        email_local TEXT, email_dominio_id TEXT, email TEXT,
        telefono TEXT, hijos TEXT,
        departamento_geo_id TEXT, provincia_id TEXT, distrito_id TEXT,
        direccion TEXT, coordenadas TEXT, codigo_postal TEXT,
        cuenta_antecedentes TEXT, tipo_antecedente_id TEXT,
        area_trabajo_id TEXT, cargo_id TEXT, jefe_inmediato_id TEXT REFERENCES rrhh.empleados(id) ON DELETE SET NULL,
        usuario TEXT, contrasena TEXT, foto TEXT,
        contacto_referencia_nombre TEXT, contacto_referencia_tel1 TEXT, contacto_referencia_tel2 TEXT,
        fecha_nacimiento TEXT, cargo TEXT,
        department_id TEXT REFERENCES rrhh.departamentos(id) ON DELETE SET NULL,
        fecha_ingreso TEXT, estado TEXT DEFAULT 'activo', observaciones_baja TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE rrhh.empleados ADD COLUMN IF NOT EXISTS pais_id TEXT;

      CREATE TABLE IF NOT EXISTS rrhh.contratos (
        id TEXT PRIMARY KEY, employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE CASCADE,
        tipo TEXT, fecha_inicio TEXT, fecha_fin TEXT, salario NUMERIC,
        jornada TEXT, finalizado_manual BOOLEAN DEFAULT FALSE, observaciones TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.documentos (
        id TEXT PRIMARY KEY, employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE CASCADE,
        categoria TEXT, nombre_archivo TEXT, tamano BIGINT, fecha_subida TEXT, notas TEXT
      );
      ALTER TABLE rrhh.documentos ADD COLUMN IF NOT EXISTS file_path TEXT;

      CREATE TABLE IF NOT EXISTS rrhh.vacantes (
        id TEXT PRIMARY KEY, titulo TEXT, department_id TEXT REFERENCES rrhh.departamentos(id) ON DELETE SET NULL,
        modalidad TEXT, tipo_contrato TEXT, vacantes INTEGER, descripcion TEXT, requisitos TEXT,
        fecha_publicacion TEXT, estado TEXT
      );
      ALTER TABLE rrhh.vacantes ADD COLUMN IF NOT EXISTS nivel_experiencia TEXT;
      ALTER TABLE rrhh.vacantes ADD COLUMN IF NOT EXISTS salario_min NUMERIC;
      ALTER TABLE rrhh.vacantes ADD COLUMN IF NOT EXISTS salario_max NUMERIC;
      ALTER TABLE rrhh.vacantes ADD COLUMN IF NOT EXISTS fecha_limite TEXT;
      ALTER TABLE rrhh.vacantes ADD COLUMN IF NOT EXISTS beneficios TEXT;
      ALTER TABLE rrhh.vacantes ADD COLUMN IF NOT EXISTS habilidades TEXT;

      CREATE TABLE IF NOT EXISTS rrhh.candidatos (
        id TEXT PRIMARY KEY, job_posting_id TEXT REFERENCES rrhh.vacantes(id) ON DELETE CASCADE,
        nombre TEXT, apellido TEXT, email TEXT, telefono TEXT, etapa TEXT,
        fecha_postulacion TEXT, calificacion INTEGER, notas TEXT
      );
      ALTER TABLE rrhh.candidatos ADD COLUMN IF NOT EXISTS cv_url TEXT;
      ALTER TABLE rrhh.candidatos ADD COLUMN IF NOT EXISTS cv_nombre_archivo TEXT;
      ALTER TABLE rrhh.candidatos ADD COLUMN IF NOT EXISTS origen TEXT;
      /* Consentimiento del postulante (Ley 29733): cuándo aceptó y qué versión
         de la política de privacidad vio. Se registra en el servidor al postular. */
      ALTER TABLE rrhh.candidatos ADD COLUMN IF NOT EXISTS consentimiento_fecha TIMESTAMPTZ;
      ALTER TABLE rrhh.candidatos ADD COLUMN IF NOT EXISTS consentimiento_politica TEXT;

      /* Preguntas de filtro que RRHH define por oferta, y que la bolsa de
         trabajo pública le hace al postulante antes de dejarlo enviar su
         CV (ver API/src/routes/jobs-public.js). "orden" es simplemente el
         orden de aparición en el formulario. */
      CREATE TABLE IF NOT EXISTS rrhh.vacante_preguntas (
        id TEXT PRIMARY KEY,
        vacante_id TEXT NOT NULL REFERENCES rrhh.vacantes(id) ON DELETE CASCADE,
        pregunta TEXT NOT NULL,
        orden INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS vacante_preguntas_vacante_idx ON rrhh.vacante_preguntas(vacante_id);

      /* pregunta_texto guarda una copia de la pregunta al momento de
         postular — si RRHH edita o borra la pregunta después, la
         respuesta guardada sigue teniendo contexto. */
      CREATE TABLE IF NOT EXISTS rrhh.candidato_respuestas (
        id TEXT PRIMARY KEY,
        candidato_id TEXT NOT NULL REFERENCES rrhh.candidatos(id) ON DELETE CASCADE,
        pregunta_id TEXT REFERENCES rrhh.vacante_preguntas(id) ON DELETE SET NULL,
        pregunta_texto TEXT NOT NULL,
        respuesta TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS candidato_respuestas_candidato_idx ON rrhh.candidato_respuestas(candidato_id);

      CREATE TABLE IF NOT EXISTS rrhh.nomina (
        id TEXT PRIMARY KEY, employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE CASCADE,
        periodo TEXT, salario_base NUMERIC, bonos NUMERIC, descuentos NUMERIC,
        estado TEXT, fecha_pago TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.vacaciones (
        id TEXT PRIMARY KEY, employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE CASCADE,
        tipo TEXT, fecha_inicio TEXT, fecha_fin TEXT, estado TEXT, notas TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.capacitaciones (
        id TEXT PRIMARY KEY, nombre TEXT, categoria TEXT, modalidad TEXT, instructor TEXT,
        fecha_inicio TEXT, fecha_fin TEXT, cupo INTEGER, estado TEXT, descripcion TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.inscripciones (
        id TEXT PRIMARY KEY, training_id TEXT REFERENCES rrhh.capacitaciones(id) ON DELETE CASCADE,
        employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE CASCADE,
        estado TEXT, calificacion NUMERIC, fecha_inscripcion TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.evaluaciones (
        id TEXT PRIMARY KEY, employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE CASCADE,
        periodo TEXT, evaluador TEXT, fecha TEXT,
        puntualidad INTEGER, calidad INTEGER, trabajo_equipo INTEGER, liderazgo INTEGER,
        comentarios TEXT, recomendacion TEXT, estado TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.encuestas_clima (
        id TEXT PRIMARY KEY, titulo TEXT, fecha TEXT, descripcion TEXT, estado TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.respuestas_clima (
        id TEXT PRIMARY KEY, survey_id TEXT REFERENCES rrhh.encuestas_clima(id) ON DELETE CASCADE,
        anonimo BOOLEAN, employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE SET NULL,
        puntaje INTEGER, comentario TEXT, fecha TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.casos_conflicto (
        id TEXT PRIMARY KEY, fecha TEXT, tipo TEXT, involucrados TEXT, descripcion TEXT,
        mediador TEXT, estado TEXT, resolucion TEXT
      );

      CREATE TABLE IF NOT EXISTS rrhh.auditoria_empleados (
        id TEXT PRIMARY KEY, employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE CASCADE,
        campo TEXT, valor_anterior TEXT, valor_nuevo TEXT, usuario TEXT, ip TEXT, fecha TEXT
      );

      /* Constancias de trabajo — snapshot de los datos al momento de
         emitir (si después se edita el empleado, la constancia ya
         emitida no cambia). El PDF no se guarda como archivo: se
         regenera al vuelo desde estas columnas cada vez que se pide
         (ver API/src/lib/constanciaPdf.js). */
      CREATE TABLE IF NOT EXISTS rrhh.constancias (
        id TEXT PRIMARY KEY,
        numero TEXT UNIQUE NOT NULL,
        codigo_verificacion TEXT UNIQUE NOT NULL,
        employee_id TEXT REFERENCES rrhh.empleados(id) ON DELETE SET NULL,
        tratamiento TEXT, nombre_completo TEXT, tipo_documento TEXT, numero_documento TEXT,
        area TEXT, cargo TEXT, fecha_inicio TEXT, fecha_fin TEXT, funcion_principal TEXT,
        lugar TEXT, fecha_emision TEXT,
        firmante_nombre TEXT, firmante_cargo TEXT,
        issued_by INTEGER, created_at TIMESTAMPTZ DEFAULT NOW()
      );
      -- Codificación (CODIFICACION.md): número anterior (CT-…), quién la emitió y formato usado
      ALTER TABLE rrhh.constancias ADD COLUMN IF NOT EXISTS numero_anterior TEXT;
      ALTER TABLE rrhh.constancias ADD COLUMN IF NOT EXISTS emisor_nombre TEXT;
      ALTER TABLE rrhh.constancias ADD COLUMN IF NOT EXISTS formato TEXT;
      -- Contratos laborales: código ORH-CTR (detalle «Laboral») y anulación en vez de borrado
      ALTER TABLE rrhh.contratos ADD COLUMN IF NOT EXISTS codigo TEXT;
      ALTER TABLE rrhh.contratos ADD COLUMN IF NOT EXISTS estado_registro TEXT;
    `).catch(err => { ready = null; throw err; });
  }
  return ready;
}
router.use((req, res, next) => {
  ensureSchema().then(() => next()).catch(err => {
    console.error('[RRHH] Error creando schema:', err.message);
    res.status(500).json({ ok: false, error: 'Error interno del servidor' });
  });
});

/* Áreas de trabajo oficiales (una por oficina/módulo + Gerencia General).
   RRHH pasó a llamarse ORH (Oficina de Recursos Humanos). */
const AREAS_OFICIALES = ['GG', 'ADG', 'OTI', 'ORH', 'OCOS', 'ODN', 'OPP', 'OCM', 'ODACL', 'DST'];

/* Alinea el catálogo existente: renombra RRHH -> ORH y agrega las áreas que falten.
   Corre una sola vez: si ORH ya existe, el catálogo lo administra ORH (crear, renombrar o borrar áreas). */
let areasAlineadas = false;
async function alinearAreasTrabajo() {
  if (areasAlineadas) return;
  const { rows } = await pool.query("SELECT upper(trim(nombre)) AS n FROM rrhh.catalogos WHERE catalogo = 'areasTrabajo'");
  const hay = new Set(rows.map(r => r.n));
  // Solo la primera vez (cuando aún no existe ORH): después el catálogo lo maneja ORH
  if (hay.has('ORH')) { areasAlineadas = true; return; }
  await pool.query("UPDATE rrhh.catalogos SET nombre = 'ORH' WHERE catalogo = 'areasTrabajo' AND upper(trim(nombre)) = 'RRHH'");
  hay.delete('RRHH'); hay.add('ORH');
  for (const nombre of AREAS_OFICIALES) {
    if (!hay.has(nombre)) await pool.query('INSERT INTO rrhh.catalogos (id, catalogo, nombre, parent_id) VALUES ($1, $2, $3, NULL)', [uid(), 'areasTrabajo', nombre]);
  }
  areasAlineadas = true;
}

/* Semilla de catalogos base la primera vez que se usan (idioma, ubicaciones, etc.) */
const CATALOG_SEED = {
  tiposDocumento: ['DNI', 'Carné de Extranjería', 'Pasaporte'],
  nacionalidades: ['Peruano(a)', 'Argentino(a)', 'Chileno(a)', 'Colombiano(a)', 'Venezolano(a)'],
  estadosCiviles: ['Soltero(a)', 'Casado(a)', 'Divorciado(a)', 'Conviviente'],
  dominiosEmail: ['gmail.com', 'hotmail.com', 'outlook.com', 'qubira.com'],
  tiposAntecedente: ['Robo', 'Hurto', 'Estafa', 'Homicidio', 'Otro'],
  areasTrabajo: AREAS_OFICIALES,
  cargos: ['Practicante', 'Soporte', 'Analista', 'Supervisor', 'Coordinador', 'Gerente'],
};

/* Ubicación (Perú) — jerárquico: departamento -> provincia -> distrito */
const GEO_SEED = {
  departamentosGeo: ['Lima', 'Arequipa', 'Cusco', 'La Libertad', 'Piura'],
  provincias: {
    Lima: ['Lima', 'Callao', 'Huaral'],
    Arequipa: ['Arequipa'],
    Cusco: ['Cusco'],
    'La Libertad': ['Trujillo'],
    Piura: ['Piura'],
  },
  distritos: {
    Lima: ['Miraflores', 'San Isidro', 'Santiago de Surco', 'Cercado de Lima'],
  },
};

async function seedCatalogsIfEmpty() {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM rrhh.catalogos');
  if (rows[0].n > 0) return;

  const values = [];
  const params = [];
  let i = 1;
  const push = (catalogo, nombre, parentId) => {
    values.push(`($${i++}, $${i++}, $${i++}, $${i++})`);
    const id = uid();
    params.push(id, catalogo, nombre, parentId || null);
    return id;
  };

  for (const [catalogo, nombres] of Object.entries(CATALOG_SEED)) {
    for (const nombre of nombres) push(catalogo, nombre, null);
  }

  /* Geo jerárquico: guardamos el id de cada departamento/provincia para encadenar */
  const depGeoIds = {};
  for (const nombre of GEO_SEED.departamentosGeo) {
    depGeoIds[nombre] = push('departamentosGeo', nombre, null);
  }
  const provIds = {};
  for (const [depNombre, provincias] of Object.entries(GEO_SEED.provincias)) {
    for (const provNombre of provincias) {
      provIds[`${depNombre}/${provNombre}`] = push('provincias', provNombre, depGeoIds[depNombre]);
    }
  }
  for (const [depNombre, distritos] of Object.entries(GEO_SEED.distritos)) {
    /* En la data original los distritos cuelgan de la provincia homónima a la capital del depto */
    const provId = provIds[`${depNombre}/${depNombre}`];
    for (const distNombre of distritos) push('distritos', distNombre, provId);
  }

  await pool.query(`INSERT INTO rrhh.catalogos (id, catalogo, nombre, parent_id) VALUES ${values.join(',')}`, params);
}

/* "paises" se agregó después de que el catálogo ya tenía datos en producción,
   así que seedCatalogsIfEmpty() (que solo corre si la tabla está vacía) no lo
   sembraría — se revisa aparte, solo para este catalogo puntual. */
async function seedPaisesIfEmpty() {
  const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM rrhh.catalogos WHERE catalogo = 'paises'");
  if (rows[0].n > 0) return;
  const paises = ['Perú', 'Argentina', 'Chile', 'Colombia', 'Venezuela'];
  const values = []; const params = []; let i = 1;
  for (const nombre of paises) {
    values.push(`($${i++}, $${i++}, $${i++}, $${i++})`);
    params.push(uid(), 'paises', nombre, null);
  }
  await pool.query(`INSERT INTO rrhh.catalogos (id, catalogo, nombre, parent_id) VALUES ${values.join(',')}`, params);
}

/* ============================================================
   Mapeo camelCase (frontend) <-> snake_case (Postgres)
   ============================================================ */
const MAPS = {
  departamentos: { table: 'rrhh.departamentos', cols: {
    id:'id', nombre:'nombre', descripcion:'descripcion', encargadoId:'encargado_id',
  }},
  empleados: { table: 'rrhh.empleados', cols: {
    id:'id', primerNombre:'primer_nombre', segundoNombre:'segundo_nombre',
    primerApellido:'primer_apellido', segundoApellido:'segundo_apellido',
    nombre:'nombre', apellido:'apellido',
    tipoDocumentoId:'tipo_documento_id', numeroDocumento:'numero_documento',
    nacionalidadId:'nacionalidad_id', estadoCivilId:'estado_civil_id',
    emailLocal:'email_local', emailDominioId:'email_dominio_id', email:'email',
    telefono:'telefono', hijos:'hijos',
    paisId:'pais_id', departamentoGeoId:'departamento_geo_id', provinciaId:'provincia_id', distritoId:'distrito_id',
    direccion:'direccion', coordenadas:'coordenadas', codigoPostal:'codigo_postal',
    cuentaAntecedentes:'cuenta_antecedentes', tipoAntecedenteId:'tipo_antecedente_id',
    areaTrabajoId:'area_trabajo_id', cargoId:'cargo_id', subcargoId:'subcargo_id', jefeInmediatoId:'jefe_inmediato_id',
    usuario:'usuario', contrasena:'contrasena', foto:'foto',
    contactoReferenciaNombre:'contacto_referencia_nombre',
    contactoReferenciaTel1:'contacto_referencia_tel1', contactoReferenciaTel2:'contacto_referencia_tel2',
    fechaNacimiento:'fecha_nacimiento', cargo:'cargo', departmentId:'department_id',
    fechaIngreso:'fecha_ingreso', estado:'estado', observacionesBaja:'observaciones_baja',
  }},
  contratos: { table: 'rrhh.contratos', cols: {
    id:'id', employeeId:'employee_id', tipo:'tipo', fechaInicio:'fecha_inicio', fechaFin:'fecha_fin',
    salario:'salario', jornada:'jornada', finalizadoManual:'finalizado_manual', observaciones:'observaciones',
    codigo:'codigo', estadoRegistro:'estado_registro',
  }},
  documentos: { table: 'rrhh.documentos', cols: {
    id:'id', employeeId:'employee_id', categoria:'categoria', nombreArchivo:'nombre_archivo',
    tamano:'tamano', fechaSubida:'fecha_subida', notas:'notas', filePath:'file_path',
  }},
  vacantes: { table: 'rrhh.vacantes', cols: {
    id:'id', titulo:'titulo', departmentId:'department_id', modalidad:'modalidad',
    tipoContrato:'tipo_contrato', vacantes:'vacantes', descripcion:'descripcion',
    requisitos:'requisitos', fechaPublicacion:'fecha_publicacion', estado:'estado',
    nivelExperiencia:'nivel_experiencia', salarioMin:'salario_min', salarioMax:'salario_max',
    fechaLimite:'fecha_limite', beneficios:'beneficios', habilidades:'habilidades',
  }},
  candidatos: { table: 'rrhh.candidatos', cols: {
    id:'id', jobPostingId:'job_posting_id', nombre:'nombre', apellido:'apellido', email:'email',
    telefono:'telefono', etapa:'etapa', fechaPostulacion:'fecha_postulacion',
    calificacion:'calificacion', notas:'notas',
    cvUrl:'cv_url', cvNombreArchivo:'cv_nombre_archivo', origen:'origen',
  }},
  vacantePreguntas: { table: 'rrhh.vacante_preguntas', cols: {
    id:'id', vacanteId:'vacante_id', pregunta:'pregunta', orden:'orden',
  }},
  candidatoRespuestas: { table: 'rrhh.candidato_respuestas', cols: {
    id:'id', candidatoId:'candidato_id', preguntaId:'pregunta_id',
    preguntaTexto:'pregunta_texto', respuesta:'respuesta',
  }},
  nomina: { table: 'rrhh.nomina', cols: {
    id:'id', employeeId:'employee_id', periodo:'periodo', salarioBase:'salario_base',
    bonos:'bonos', descuentos:'descuentos', estado:'estado', fechaPago:'fecha_pago',
  }},
  vacaciones: { table: 'rrhh.vacaciones', cols: {
    id:'id', employeeId:'employee_id', tipo:'tipo', fechaInicio:'fecha_inicio',
    fechaFin:'fecha_fin', estado:'estado', notas:'notas',
  }},
  capacitaciones: { table: 'rrhh.capacitaciones', cols: {
    id:'id', nombre:'nombre', categoria:'categoria', modalidad:'modalidad', instructor:'instructor',
    fechaInicio:'fecha_inicio', fechaFin:'fecha_fin', cupo:'cupo', estado:'estado', descripcion:'descripcion',
  }},
  inscripciones: { table: 'rrhh.inscripciones', cols: {
    id:'id', trainingId:'training_id', employeeId:'employee_id', estado:'estado',
    calificacion:'calificacion', fechaInscripcion:'fecha_inscripcion',
  }},
  evaluaciones: { table: 'rrhh.evaluaciones', cols: {
    id:'id', employeeId:'employee_id', periodo:'periodo', evaluador:'evaluador', fecha:'fecha',
    puntualidad:'puntualidad', calidad:'calidad', trabajoEquipo:'trabajo_equipo', liderazgo:'liderazgo',
    comentarios:'comentarios', recomendacion:'recomendacion', estado:'estado',
  }},
  encuestasClima: { table: 'rrhh.encuestas_clima', cols: {
    id:'id', titulo:'titulo', fecha:'fecha', descripcion:'descripcion', estado:'estado',
  }},
  respuestasClima: { table: 'rrhh.respuestas_clima', cols: {
    id:'id', surveyId:'survey_id', anonimo:'anonimo', employeeId:'employee_id',
    puntaje:'puntaje', comentario:'comentario', fecha:'fecha',
  }},
  casosConflicto: { table: 'rrhh.casos_conflicto', cols: {
    id:'id', fecha:'fecha', tipo:'tipo', involucrados:'involucrados', descripcion:'descripcion',
    mediador:'mediador', estado:'estado', resolucion:'resolucion',
  }},
};

/* Campos de empleados cifrados en reposo (AES-256-GCM, ver lib/crypto) —
   datos personales de verdad (documento, contacto, dirección...), no los
   "...Id" que apuntan a catálogos (esos siguen en texto plano porque el
   propio valor no es sensible, es solo un puntero, y cifrarlo rompería
   la resolución contra rrhh.catalogos). El resto de la protección de
   estos mismos campos (mostrar "••••••" a quien no tiene permiso) sigue
   igual que antes — esto es una capa aparte, a nivel de base de datos. */
const EMPLOYEE_ENCRYPTED_FIELDS = new Set([
  'segundoNombre', 'segundoApellido', 'numeroDocumento', 'telefono',
  'direccion', 'coordenadas', 'codigoPostal',
  'contactoReferenciaNombre', 'contactoReferenciaTel1', 'contactoReferenciaTel2',
  'fechaNacimiento', 'hijos', 'cuentaAntecedentes', 'observacionesBaja',
]);

function toRow(mapKey, obj) {
  const { cols } = MAPS[mapKey];
  const row = {};
  for (const [camel, snake] of Object.entries(cols)) {
    if (obj[camel] === undefined) continue;
    let value = obj[camel];
    /* Campos "...Id" vacíos ("") deben guardarse como NULL, no como texto vacío —
       si no, violan las foreign keys (ej. jefeInmediatoId sin seleccionar). */
    if (value === '' && /Id$/.test(camel)) value = null;
    if (mapKey === 'empleados' && EMPLOYEE_ENCRYPTED_FIELDS.has(camel)) value = encryptField(value);
    row[snake] = value;
  }
  return row;
}
function toCamel(mapKey, row) {
  const { cols } = MAPS[mapKey];
  const obj = {};
  for (const [camel, snake] of Object.entries(cols)) {
    let value = row[snake] !== undefined ? row[snake] : null;
    if (mapKey === 'empleados' && EMPLOYEE_ENCRYPTED_FIELDS.has(camel)) value = decryptField(value);
    obj[camel] = value;
  }
  return obj;
}

async function insertRow(mapKey, data, { cli = pool, id = null } = {}) {
  const { table } = MAPS[mapKey];
  const row = toRow(mapKey, data);
  row.id = id || uid();
  const keys = Object.keys(row);
  const params = keys.map(k => row[k]);
  const placeholders = keys.map((_, i) => `$${i + 1}`);
  const { rows } = await cli.query(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${placeholders.join(',')}) RETURNING *`,
    params
  );
  return toCamel(mapKey, rows[0]);
}

async function updateRow(mapKey, id, changes) {
  const { table } = MAPS[mapKey];
  const row = toRow(mapKey, changes);
  delete row.id;
  const keys = Object.keys(row);
  if (!keys.length) {
    const { rows } = await pool.query(`SELECT * FROM ${table} WHERE id=$1`, [id]);
    return rows[0] ? toCamel(mapKey, rows[0]) : null;
  }
  const setClause = keys.map((k, i) => `${k}=$${i + 2}`).join(',');
  const params = [id, ...keys.map(k => row[k])];
  const { rows } = await pool.query(
    `UPDATE ${table} SET ${setClause} WHERE id=$1 RETURNING *`,
    params
  );
  return rows[0] ? toCamel(mapKey, rows[0]) : null;
}

async function deleteRow(mapKey, id) {
  const { table } = MAPS[mapKey];
  await pool.query(`DELETE FROM ${table} WHERE id=$1`, [id]);
}

async function listAll(mapKey) {
  const { table } = MAPS[mapKey];
  const { rows } = await pool.query(`SELECT * FROM ${table}`);
  return rows.map(r => toCamel(mapKey, r));
}

/* ============================================================
   Datos sensibles del empleado — solo visibles sin restricción
   para quien, según SU PROPIO registro de empleado, pertenece a
   Área de trabajo "ADG" y Cargo "Gerente". Todos los demás ven
   estos campos como "••••••" hasta que ingresan SU propia
   contraseña de acceso (POST /empleados/:id/unlock).
   ============================================================ */
const EMPLOYEE_SAFE_FIELDS = new Set([
  'id', 'primerNombre', 'primerApellido', 'nombre', 'apellido', 'usuario',
  'departmentId', 'areaTrabajoId', 'cargoId', 'subcargoId', 'cargo', 'jefeInmediatoId',
  'fechaIngreso', 'email', 'emailLocal', 'emailDominioId', 'estado', 'foto',
]);

function maskEmployee(emp) {
  const masked = { ...emp };
  for (const key of Object.keys(masked)) {
    if (!EMPLOYEE_SAFE_FIELDS.has(key) && masked[key]) masked[key] = '••••••';
  }
  return masked;
}

/* Área/cargo (en mayúsculas) del empleado propio de esta cuenta, según su
   campo `usuario`. Base para las reglas de permisos de RRHH. */
async function getViewerAreaCargo(username) {
  if (!username) return null;
  // Nivel jerárquico de la cuenta (los permisos salen del nivel, no del nombre del cargo)
  const info = await infoCargo(username).catch(() => null);
  if (info && info.area && info.nivel) return { area: info.area, cargo: info.cargo, nivel: info.nivel };
  const { rows } = await pool.query(
    'SELECT area_trabajo_id, cargo_id FROM rrhh.empleados WHERE lower(usuario) = lower($1) LIMIT 1',
    [username]
  );
  if (!rows.length || !rows[0].area_trabajo_id || !rows[0].cargo_id) return null;

  const { rows: cats } = await pool.query(
    'SELECT id, nombre FROM rrhh.catalogos WHERE id = $1 OR id = $2',
    [rows[0].area_trabajo_id, rows[0].cargo_id]
  );
  const area = cats.find(c => c.id === rows[0].area_trabajo_id);
  const cargo = cats.find(c => c.id === rows[0].cargo_id);
  if (!area || !cargo) return null;
  const a = area.nombre.trim().toUpperCase();
  return { area: canonArea(a), cargo: cargo.nombre.trim().toUpperCase() };
}

async function isPrivilegedViewer(username) {
  const ac = await getViewerAreaCargo(username);
  if (!ac) return false;
  // Alta Dirección (N1), o ADG con nivel de gerencia o superior (como antes: Gerente de ADG)
  if (ac.nivel) return ac.nivel === 1 || (ac.area === 'ADG' && ac.nivel <= 2);
  return ac.area === 'ADG' && ac.cargo === 'GERENTE';
}

/* Eliminar empleados: Área ADG u ORH, con nivel N5 (Supervisor) o superior */
async function canDeleteEmployees(username) {
  const ac = await getViewerAreaCargo(username);
  if (!ac || !['ADG', 'RRHH'].includes(ac.area)) return false;
  if (ac.nivel) return ac.nivel <= 5;
  return ['COORDINADOR', 'SUPERVISOR', 'GERENTE'].includes(ac.cargo);
}

/* ============================================================
   POST /api/rrhh/empleados/:id/unlock
   Verifica LA PROPIA contraseña de quien llama y, si es correcta,
   devuelve ese empleado sin enmascarar. No persiste ningún estado:
   hay que repetirlo cada vez que se quiera ver/editar sin permisos.
   ============================================================ */
router.post('/empleados/:id/unlock', async (req, res) => {
  try {
    const { password } = req.body || {};
    if (!password) return res.status(400).json({ ok: false, error: 'Falta la contraseña' });

    const { rows: userRows } = await pool.query('SELECT password_hash FROM usuarios WHERE id = $1', [req.user.id]);
    if (!userRows.length) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });

    const match = await bcrypt.compare(password, userRows[0].password_hash);
    if (!match) return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });

    const { rows } = await pool.query('SELECT * FROM rrhh.empleados WHERE id = $1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ ok: false, error: 'Empleado no encontrado' });

    return res.json({ ok: true, data: toCamel('empleados', rows[0]) });
  } catch (err) {
    console.error('[RRHH] POST /empleados/:id/unlock error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al verificar la contraseña' });
  }
});

/* ============================================================
   GET /api/rrhh/roles
   Lista de roles disponibles (para asignar al crear/editar la cuenta
   de acceso de un empleado)
   ============================================================ */
router.get('/roles', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT nombre, descripcion, nivel_acceso FROM roles ORDER BY nivel_acceso DESC');
    return res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('[RRHH] GET /roles error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al obtener roles' });
  }
});

/* ============================================================
   GET /api/rrhh/bootstrap
   Trae todo el estado de RRHH en un solo request (igual forma
   que el seedData() original del frontend)
   ============================================================ */
router.get('/bootstrap', async (req, res) => {
  try {
    await seedCatalogsIfEmpty();
    await seedPaisesIfEmpty();
    await alinearAreasTrabajo();
    await asegurarJerarquia();
    await asegurarAreas();
    const usadas = await siglasUsadas();

    const [
      departments, employees, contracts, documents,
      jobPostings, candidates, payrollRecords, vacations,
      trainings, trainingEnrollments, performanceReviews,
      climateSurveys, climateSurveyResponses, conflictCases,
      jobQuestions, candidateAnswers,
      catalogRows, auditRows, privileged,
    ] = await Promise.all([
      listAll('departamentos'), listAll('empleados'), listAll('contratos'), listAll('documentos'),
      listAll('vacantes'), listAll('candidatos'), listAll('nomina'), listAll('vacaciones'),
      listAll('capacitaciones'), listAll('inscripciones'), listAll('evaluaciones'),
      listAll('encuestasClima'), listAll('respuestasClima'), listAll('casosConflicto'),
      listAll('vacantePreguntas'), listAll('candidatoRespuestas'),
      pool.query('SELECT * FROM rrhh.catalogos'),
      pool.query('SELECT * FROM rrhh.auditoria_empleados ORDER BY fecha DESC'),
      isPrivilegedViewer(req.user.username),
    ]);

    const catalogs = {};
    for (const r of catalogRows.rows) {
      if (!catalogs[r.catalogo]) catalogs[r.catalogo] = [];
      const item = { id: r.id, nombre: r.nombre, parentId: r.parent_id, nivel: r.nivel ?? null, area: r.area ?? null };
      if (r.catalogo === 'subcargos') Object.assign(item, { subarea: r.subarea || null, jefe: r.jefe || null, funcion: r.funcion || null });
      if (r.catalogo === 'areasTrabajo') {
        Object.assign(item, { sigla: r.sigla || null, nombreCompleto: r.nombre_completo || null, alias: r.alias || [],
          activo: r.activo !== false, siglaBloqueada: !!(r.sigla && usadas.has(r.sigla)) });
      }
      catalogs[r.catalogo].push(item);
    }

    const auditLog = auditRows.rows.map(a => ({
      id: a.id, employeeId: a.employee_id, campo: a.campo,
      valorAnterior: (privileged || EMPLOYEE_SAFE_FIELDS.has(a.campo)) ? a.valor_anterior : (a.valor_anterior ? '••••••' : a.valor_anterior),
      valorNuevo: (privileged || EMPLOYEE_SAFE_FIELDS.has(a.campo)) ? a.valor_nuevo : (a.valor_nuevo ? '••••••' : a.valor_nuevo),
      usuario: a.usuario, ip: a.ip, fecha: a.fecha,
    }));

    return res.json({
      ok: true,
      data: {
        departments,
        employees: privileged ? employees : employees.map(maskEmployee),
        contracts, documents,
        jobPostings, candidates, payrollRecords, vacations,
        trainings, trainingEnrollments, performanceReviews,
        climateSurveys, climateSurveyResponses, conflictCases,
        jobQuestions, candidateAnswers,
        catalogs, auditLog, privileged,
      },
    });
  } catch (err) {
    console.error('[RRHH] GET /bootstrap error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al cargar los datos de RRHH' });
  }
});

/* ============================================================
   Router CRUD generico para las entidades "simples"
   (sin logica especial de auditoria / cascada manual —
   las cascadas ya las resuelve Postgres via ON DELETE)
   ============================================================ */
function crud(mapKey, path) {
  router.post(`/${path}`, async (req, res) => {
    try {
      const created = await insertRow(mapKey, req.body || {});
      return res.status(201).json({ ok: true, data: created });
    } catch (err) {
      console.error(`[RRHH] POST /${path} error:`, err.message);
      return res.status(500).json({ ok: false, error: 'Error al crear el registro' });
    }
  });

  router.put(`/${path}/:id`, async (req, res) => {
    try {
      const updated = await updateRow(mapKey, req.params.id, req.body || {});
      if (!updated) return res.status(404).json({ ok: false, error: 'No encontrado' });
      return res.json({ ok: true, data: updated });
    } catch (err) {
      console.error(`[RRHH] PUT /${path} error:`, err.message);
      return res.status(500).json({ ok: false, error: 'Error al actualizar el registro' });
    }
  });

  router.delete(`/${path}/:id`, async (req, res) => {
    try {
      await deleteRow(mapKey, req.params.id);
      return res.json({ ok: true });
    } catch (err) {
      console.error(`[RRHH] DELETE /${path} error:`, err.message);
      return res.status(500).json({ ok: false, error: 'Error al eliminar el registro' });
    }
  });
}

/* documentos tiene rutas propias para poder subir el archivo real a
   Cloudinary (el resto de recursos de este archivo son solo metadata). */
router.post('/documentos', uploadDoc.single('archivo'), async (req, res) => {
  try {
    const { employeeId, categoria, notas, fechaSubida } = req.body;
    let filePath = null, nombreArchivo = null, tamano = null;
    if (req.file) {
      const result = await subirDocumentoACloudinary(req.file.buffer, req.file.originalname);
      filePath = result.secure_url;
      nombreArchivo = req.file.originalname;
      tamano = req.file.size;
    }
    const created = await insertRow('documentos', {
      employeeId, categoria, nombreArchivo, tamano,
      fechaSubida: fechaSubida || new Date().toISOString().slice(0, 10),
      notas, filePath,
    });
    return res.status(201).json({ ok: true, data: created });
  } catch (err) {
    console.error('[RRHH] POST /documentos error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al crear el registro' });
  }
});

router.put('/documentos/:id', uploadDoc.single('archivo'), async (req, res) => {
  try {
    const changes = { ...req.body };
    if (req.file) {
      const result = await subirDocumentoACloudinary(req.file.buffer, req.file.originalname);
      changes.filePath = result.secure_url;
      changes.nombreArchivo = req.file.originalname;
      changes.tamano = req.file.size;
    }
    const updated = await updateRow('documentos', req.params.id, changes);
    if (!updated) return res.status(404).json({ ok: false, error: 'No encontrado' });
    return res.json({ ok: true, data: updated });
  } catch (err) {
    console.error('[RRHH] PUT /documentos error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al actualizar el registro' });
  }
});

router.delete('/documentos/:id', async (req, res) => {
  try {
    await deleteRow('documentos', req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    console.error('[RRHH] DELETE /documentos error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al eliminar el registro' });
  }
});

router.get('/documentos/:id/file', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT file_path FROM rrhh.documentos WHERE id=$1', [req.params.id]);
    if (!rows.length || !rows[0].file_path) return res.status(404).json({ ok: false, error: 'Archivo no encontrado' });
    const signedUrl = signedRawFileUrl(rows[0].file_path);
    if (!signedUrl) return res.status(404).json({ ok: false, error: 'Archivo no encontrado' });
    res.json({ ok: true, url: signedUrl });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

/* Mismo patrón que /documentos/:id/file — el CV se guarda como "raw" en
   Cloudinary (bloqueado al público), así que se firma la URL al vuelo. */
router.get('/candidatos/:id/cv', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT cv_url FROM rrhh.candidatos WHERE id=$1', [req.params.id]);
    if (!rows.length || !rows[0].cv_url) return res.status(404).json({ ok: false, error: 'CV no encontrado' });
    const signedUrl = signedRawFileUrl(rows[0].cv_url);
    if (!signedUrl) return res.status(404).json({ ok: false, error: 'CV no encontrado' });
    res.json({ ok: true, url: signedUrl });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

/* Reemplaza TODAS las preguntas de filtro de una vacante de una sola vez
   — mismo patrón "borrar todo e insertar de nuevo" que ya usa
   saveFaceDescriptors() en security.js, evita tener que diferenciar
   altas/ediciones/bajas de cada fila individualmente. */
router.put('/vacantes/:id/preguntas', async (req, res) => {
  const { id } = req.params;
  const preguntas = Array.isArray(req.body?.preguntas) ? req.body.preguntas.filter(p => typeof p === 'string' && p.trim()) : null;
  if (!preguntas) return res.status(400).json({ ok: false, error: 'Falta la lista de preguntas' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM rrhh.vacante_preguntas WHERE vacante_id = $1', [id]);
    for (let i = 0; i < preguntas.length; i++) {
      await client.query(
        'INSERT INTO rrhh.vacante_preguntas (id, vacante_id, pregunta, orden) VALUES ($1,$2,$3,$4)',
        [uid(), id, preguntas[i].trim(), i]
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true, preguntas: preguntas.length });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[RRHH] PUT /vacantes/:id/preguntas error:', err.message);
    res.status(500).json({ ok: false, error: 'Error al guardar las preguntas' });
  } finally {
    client.release();
  }
});

crud('departamentos', 'departamentos');

/* Contratos laborales = ORH-CTR «Laboral» (ruta: ORH crea → ODACL revisa → GG aprueba).
   El código lo asigna el servidor; un contrato emitido no se elimina: se anula con motivo. */
router.post('/contratos', async (req, res) => {
  try {
    const DM = require('../lib/docModulo');
    const b = { ...(req.body || {}) };
    delete b.codigo; delete b.estadoRegistro;
    const { rows: emp } = await pool.query('SELECT primer_nombre, primer_apellido, nombre, apellido FROM rrhh.empleados WHERE id = $1', [b.employeeId]);
    const nombre = emp.length ? composeFullName(toCamel('empleados', emp[0])) : '';
    const id = uid();
    const creado = await DM.enTransaccion(null, async cx => {
      const doc = await DM.emitirRegistro(req.user, { tipo: 'CTR', area: 'ORH', titulo: `Contrato laboral${nombre ? ' – ' + nombre : ''}`, detalle: 'Laboral', modulo: 'RRHH-CTR', id_origen: id }, { cli: cx });
      return insertRow('contratos', { ...b, codigo: doc.codigo }, { cli: cx, id });
    });
    return res.status(201).json({ ok: true, data: creado });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ ok: false, error: err.message });
    console.error('[RRHH] POST /contratos error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al crear el contrato' });
  }
});
router.delete('/contratos/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, codigo FROM rrhh.contratos WHERE id = $1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ ok: false, error: 'No encontrado' });
    const motivo = (req.body || {}).motivo || req.query.motivo;
    if (!String(motivo || '').trim()) return res.status(400).json({ ok: false, error: 'Un contrato no se elimina: se anula. Escribe el motivo.' });
    await require('../lib/docModulo').anular(req.user, 'RRHH-CTR', req.params.id, motivo);
    const { rows: [act] } = await pool.query("UPDATE rrhh.contratos SET estado_registro = 'ANULADO', observaciones = concat_ws(E'\\n', observaciones, $2::text) WHERE id = $1 RETURNING *", [req.params.id, `Anulado: ${String(motivo).trim()}`]);
    return res.json({ ok: true, anulado: true, data: toCamel('contratos', act) });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ ok: false, error: err.message });
    console.error('[RRHH] anular contrato:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al anular el contrato' });
  }
});
crud('contratos', 'contratos');
crud('vacantes', 'vacantes');
crud('candidatos', 'candidatos');
crud('nomina', 'nomina');
crud('vacaciones', 'vacaciones');
crud('capacitaciones', 'capacitaciones');
crud('evaluaciones', 'evaluaciones');
crud('encuestasClima', 'encuestas-clima');
crud('respuestasClima', 'respuestas-clima');
crud('casosConflicto', 'casos-conflicto');

/* Inscripciones no tiene UPDATE en el frontend original — solo alta y baja */
router.post('/inscripciones', async (req, res) => {
  try {
    const created = await insertRow('inscripciones', req.body || {});
    return res.status(201).json({ ok: true, data: created });
  } catch (err) {
    console.error('[RRHH] POST /inscripciones error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al crear la inscripción' });
  }
});
router.delete('/inscripciones/:id', async (req, res) => {
  try {
    await deleteRow('inscripciones', req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    console.error('[RRHH] DELETE /inscripciones error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al eliminar la inscripción' });
  }
});

/* Mapa jerárquico (estructura, funciones y comunicación entre áreas) */
router.get('/jerarquia', async (req, res) => {
  try { res.json(await datosJerarquia()); } catch (e) { res.status(500).json({ ok: false, error: 'No se pudo leer la jerarquía' }); }
});

/* Áreas de trabajo: sigla (2 a 5 letras, única), nombre completo, alias y activa.
   El nombre visible del área es su sigla. Devuelve { datos } o { error }. */
async function datosArea(b, idActual) {
  await asegurarAreas();
  const { rows: actual } = idActual ? await pool.query("SELECT * FROM rrhh.catalogos WHERE id = $1 AND catalogo = 'areasTrabajo'", [idActual]) : { rows: [] };
  const previo = actual[0] || null;
  const sigla = String(b.sigla ?? b.nombre ?? (previo && previo.sigla) ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2,5}$/.test(sigla)) return { error: 'La sigla del área debe tener de 2 a 5 letras (sin números, espacios ni tildes).' };
  if (previo && previo.sigla && previo.sigla !== sigla && (await siglasUsadas()).has(previo.sigla)) {
    return { error: `La sigla ${previo.sigla} ya se usó en códigos de documentos y no se puede cambiar. Si necesitas otra sigla, crea un área nueva y desactiva esta.` };
  }
  const { rows: choque } = await pool.query(
    "SELECT sigla FROM rrhh.catalogos WHERE catalogo = 'areasTrabajo' AND id <> $2 AND (upper(sigla) = $1 OR upper(trim(nombre)) = $1 OR $1 = ANY(alias))",
    [sigla, idActual || '']);
  if (choque.length) return { error: `Ya existe un área con la sigla o el alias ${sigla}.` };
  const nombreCompleto = String(b.nombreCompleto ?? (previo && previo.nombre_completo) ?? '').trim();
  if (!nombreCompleto) return { error: 'Escribe el nombre completo del área (se imprime en los documentos).' };
  let alias = b.alias === undefined ? (previo && previo.alias) || [] : (Array.isArray(b.alias) ? b.alias : String(b.alias).split(','));
  alias = [...new Set(alias.map(a => String(a).trim().toUpperCase()).filter(a => a && a !== sigla))];
  if (alias.some(a => !/^[A-Z0-9 ÁÉÍÓÚÑ]{2,30}$/.test(a))) return { error: 'Cada alias debe tener solo letras, números o espacios.' };
  if (previo && previo.sigla && previo.sigla !== sigla && !alias.includes(previo.sigla)) alias.push(previo.sigla); // la sigla anterior sigue reconociéndose
  const activo = b.activo === undefined ? (previo ? previo.activo !== false : true) : !!b.activo;
  return { datos: { sigla, nombreCompleto, alias, activo } };
}
const areaSalida = r => ({ id: r.id, catalogo: r.catalogo, nombre: r.nombre, parentId: r.parent_id, nivel: r.nivel, area: r.area,
  sigla: r.sigla, nombreCompleto: r.nombre_completo, alias: r.alias || [], activo: r.activo !== false });

/* ============================================================
   Catálogos — alta de items (tipo doc, nacionalidad, cargo, etc.)
   ============================================================ */
router.post('/catalogos/:catalogo', async (req, res) => {
  try {
    const { catalogo } = req.params;
    const { nombre, parentId } = req.body || {};
    if (catalogo === 'areasTrabajo') {
      const { datos, error } = await datosArea(req.body || {});
      if (error) return res.status(400).json({ ok: false, error });
      const { rows } = await pool.query(`INSERT INTO rrhh.catalogos (id, catalogo, nombre, parent_id, sigla, nombre_completo, alias, activo)
        VALUES ($1, 'areasTrabajo', $2, NULL, $2, $3, $4, $5) RETURNING *`, [uid(), datos.sigla, datos.nombreCompleto, datos.alias, datos.activo]);
      await refrescarAreas().catch(() => {});
      return res.status(201).json({ ok: true, data: areaSalida(rows[0]) });
    }
    if (!nombre) return res.status(400).json({ ok: false, error: 'Falta el nombre' });
    await asegurarJerarquia().catch(() => {});
    let nivel = null, area = null;
    if (catalogo === 'cargos') {
      nivel = parseInt(req.body.nivel, 10);
      if (!(nivel >= 1 && nivel <= 9)) return res.status(400).json({ ok: false, error: 'Elige el nivel jerárquico del cargo (1 a 9)' });
    }
    if (catalogo === 'subcargos') {
      if (!parentId) return res.status(400).json({ ok: false, error: 'Elige el cargo principal del que depende' });
      if (!req.body.area) return res.status(400).json({ ok: false, error: 'Elige el área del sub-cargo' });
      const { rows: p } = await pool.query("SELECT nivel FROM rrhh.catalogos WHERE id = $1 AND catalogo = 'cargos'", [parentId]);
      if (!p.length) return res.status(400).json({ ok: false, error: 'El cargo principal no existe' });
      nivel = p[0].nivel; area = canonArea(req.body.area);
    }

    // Sub-cargo: sub-área, jefe inmediato (nombre del sub-cargo) y función son opcionales
    const txt = v => (v === undefined || v === null || !String(v).trim() ? null : String(v).trim().slice(0, 300));
    const extra = catalogo === 'subcargos' ? { subarea: txt(req.body.subarea), jefe: txt(req.body.jefe), funcion: txt(req.body.funcion) } : { subarea: null, jefe: null, funcion: null };
    const id = uid();
    await pool.query(
      'INSERT INTO rrhh.catalogos (id, catalogo, nombre, parent_id, nivel, area, subarea, jefe, funcion) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [id, catalogo, nombre, parentId || null, nivel, area, extra.subarea, extra.jefe, extra.funcion]
    );
    return res.status(201).json({ ok: true, data: { id, nombre, parentId: parentId || null, nivel, area, ...(catalogo === 'subcargos' ? extra : {}) } });
  } catch (err) {
    console.error('[RRHH] POST /catalogos error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al crear el ítem de catálogo' });
  }
});

/* ============================================================
   PUT /api/rrhh/catalogos/item/:id
   Renombrar un ítem de catálogo
   ============================================================ */
router.put('/catalogos/item/:id', async (req, res) => {
  try {
    const { nombre } = req.body || {};
    const { rows: esArea } = await pool.query("SELECT 1 FROM rrhh.catalogos WHERE id = $1 AND catalogo = 'areasTrabajo'", [req.params.id]);
    if (esArea.length) {
      const { datos, error } = await datosArea(req.body || {}, req.params.id);
      if (error) return res.status(400).json({ ok: false, error });
      const { rows } = await pool.query(`UPDATE rrhh.catalogos SET nombre = $2, sigla = $2, nombre_completo = $3, alias = $4, activo = $5
        WHERE id = $1 RETURNING *`, [req.params.id, datos.sigla, datos.nombreCompleto, datos.alias, datos.activo]);
      await refrescarAreas().catch(() => {});
      return res.json({ ok: true, data: areaSalida(rows[0]) });
    }
    if (!nombre) return res.status(400).json({ ok: false, error: 'Falta el nombre' });

    const { rows } = await pool.query(
      'UPDATE rrhh.catalogos SET nombre = $1 WHERE id = $2 RETURNING id, catalogo, nombre, parent_id, nivel, area',
      [nombre, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ ok: false, error: 'Ítem no encontrado' });
    return res.json({ ok: true, data: { id: rows[0].id, catalogo: rows[0].catalogo, nombre: rows[0].nombre, parentId: rows[0].parent_id, nivel: rows[0].nivel, area: rows[0].area } });
  } catch (err) {
    console.error('[RRHH] PUT /catalogos/item error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al renombrar el ítem de catálogo' });
  }
});

/* ============================================================
   DELETE /api/rrhh/catalogos/item/:id
   Elimina un ítem de catálogo y, si es jerárquico (geo), sus hijos
   en cascada (provincia -> distritos, departamento -> provincias/distritos).
   ============================================================ */
router.delete('/catalogos/item/:id', async (req, res) => {
  try {
    const id = req.params.id;
    // Un cargo principal con sub-cargos o empleados no se borra (arrastraría la jerarquía)
    const { rows: item } = await pool.query('SELECT catalogo, sigla FROM rrhh.catalogos WHERE id = $1', [id]);
    if (item.length && item[0].catalogo === 'areasTrabajo') {
      const { rows: [uso] } = await pool.query('SELECT COUNT(*)::int AS n FROM rrhh.empleados WHERE area_trabajo_id = $1', [id]);
      const usada = item[0].sigla && (await siglasUsadas()).has(item[0].sigla);
      if (uso.n || usada) {
        return res.status(409).json({ ok: false, error: usada
          ? `El área ${item[0].sigla} ya tiene documentos codificados: no se elimina, se desactiva (sus códigos siguen siendo válidos).`
          : `Hay ${uso.n} empleado(s) en esta área. Cámbialos de área o desactívala en lugar de eliminarla.` });
      }
    }
    if (item.length && item[0].catalogo === 'cargos') {
      const { rows: [uso] } = await pool.query(`SELECT
        (SELECT COUNT(*) FROM rrhh.catalogos WHERE parent_id = $1)::int AS subs,
        (SELECT COUNT(*) FROM rrhh.empleados WHERE cargo_id = $1)::int AS emps`, [id]);
      if (uso.subs || uso.emps) return res.status(409).json({ ok: false, error: `Este cargo principal tiene ${uso.subs} sub-cargo(s) y ${uso.emps} empleado(s). Muévelos a otro cargo antes de eliminarlo.` });
    }
    if (item.length && item[0].catalogo === 'subcargos') {
      const { rows: [uso] } = await pool.query('SELECT COUNT(*)::int AS n FROM rrhh.empleados WHERE subcargo_id = $1', [id]);
      if (uso.n) return res.status(409).json({ ok: false, error: `Hay ${uso.n} empleado(s) con este sub-cargo. Cámbialos antes de eliminarlo.` });
    }
    const nivel1 = await pool.query('SELECT id FROM rrhh.catalogos WHERE parent_id = $1', [id]);
    for (const { id: hijoId } of nivel1.rows) {
      await pool.query('DELETE FROM rrhh.catalogos WHERE parent_id = $1', [hijoId]);
    }
    await pool.query('DELETE FROM rrhh.catalogos WHERE parent_id = $1', [id]);
    const { rowCount } = await pool.query('DELETE FROM rrhh.catalogos WHERE id = $1', [id]);
    if (!rowCount) return res.status(404).json({ ok: false, error: 'Ítem no encontrado' });
    if (item.length && item[0].catalogo === 'areasTrabajo') await refrescarAreas().catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    console.error('[RRHH] DELETE /catalogos/item error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al eliminar el ítem de catálogo' });
  }
});

/* ============================================================
   Credenciales de acceso del empleado — crea o resetea una cuenta
   real en la tabla `usuarios` (la misma que usan todos los paneles
   de Qubira), con rol VIEWER por defecto. La contraseña en texto
   plano nunca se guarda: solo se usa para generar el hash.
   ============================================================ */
async function upsertEmployeeAccount({ usuario, contrasena, correo, nombre, apellidos, rol, estado }) {
  const username = usuario.trim().toLowerCase();
  const email = (correo || '').trim().toLowerCase() || `${username}@qubira.local`;
  const hash = await bcrypt.hash(contrasena, 12);
  const cuentaEstado = estado === 'inactivo' ? 'inactivo' : 'activo';

  const { rows: existing } = await pool.query('SELECT id FROM usuarios WHERE username = $1', [username]);

  if (existing.length) {
    await pool.query('UPDATE usuarios SET password_hash = $1, estado = $2 WHERE id = $3', [hash, cuentaEstado, existing[0].id]);
    await pool.query('DELETE FROM sesiones WHERE usuario_id = $1', [existing[0].id]);
    return username;
  }

  const { rows: correoTaken } = await pool.query('SELECT id FROM usuarios WHERE correo = $1', [email]);
  if (correoTaken.length) {
    throw new Error('Ya existe una cuenta con ese correo. Usa otro correo o un nombre de usuario distinto.');
  }

  const { rows: rolRows } = await pool.query('SELECT id FROM roles WHERE nombre = $1', [(rol || 'VIEWER').toUpperCase()]);
  const rolId = rolRows.length ? rolRows[0].id : (await pool.query(`SELECT id FROM roles WHERE nombre = 'VIEWER'`)).rows[0].id;

  await pool.query(
    `INSERT INTO usuarios (nombre, apellidos, correo, username, password_hash, rol_id, estado)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [nombre || username, apellidos || '', email, username, hash, rolId, cuentaEstado]
  );
  return username;
}

/* ============================================================
   Empleados — alta/edición con auditoría de cambios campo a campo
   (misma lógica que recordAudit() del storage.js original)
   ============================================================ */
router.post('/empleados', async (req, res) => {
  try {
    const data = { ...req.body, estado: req.body.estado || 'activo' };

    if (data.usuario && data.contrasena) {
      try {
        data.usuario = await upsertEmployeeAccount({
          usuario: data.usuario,
          contrasena: data.contrasena,
          correo: data.email,
          nombre: data.primerNombre,
          apellidos: `${data.primerApellido || ''} ${data.segundoApellido || ''}`.trim(),
          rol: data.rol,
          estado: data.estado,
        });
      } catch (accErr) {
        return res.status(409).json({ ok: false, error: accErr.message });
      }
    } else {
      data.usuario = data.usuario || '';
    }
    data.contrasena = '';
    delete data.rol;

    await normalizarCargoEmpleado(data);
    const errJer = await validarJerarquiaEmpleado(data, null);
    if (errJer) return res.status(400).json({ ok: false, error: errJer });
    const created = await insertRow('empleados', data);

    await pool.query(
      `INSERT INTO rrhh.auditoria_empleados (id, employee_id, campo, valor_anterior, valor_nuevo, usuario, ip, fecha)
       VALUES ($1,$2,'(alta)',NULL,'Registro creado',$3,$4,$5)`,
      [uid(), created.id, req.user.nombre || req.user.username, req.body?.meta?.ip || 'No disponible', new Date().toISOString()]
    );

    return res.status(201).json({ ok: true, data: created });
  } catch (err) {
    console.error('[RRHH] POST /empleados error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al crear el empleado' });
  }
});

router.put('/empleados/:id', async (req, res) => {
  try {
    const id = req.params.id;
    const { rows } = await pool.query('SELECT * FROM rrhh.empleados WHERE id=$1', [id]);
    if (!rows.length) return res.status(404).json({ ok: false, error: 'Empleado no encontrado' });
    const before = toCamel('empleados', rows[0]);

    /* Editar un empleado NUNCA toca usuario/contraseña — la cuenta se crea
       una sola vez, al dar de alta (POST /empleados), y restablecer la
       contraseña de ahí en más es exclusivo del panel de Soporte. El ROL
       sí se puede cambiar acá (es un dato organizacional, no un secreto). */
    const { meta, usuario, contrasena, password, rol, ...changes } = req.body || {};
    await normalizarCargoEmpleado(changes);
    if (['areaTrabajoId', 'cargoId', 'subcargoId', 'jefeInmediatoId'].some(k => k in changes)) {
      const errJer = await validarJerarquiaEmpleado({ ...before, ...changes }, id);
      if (errJer) return res.status(400).json({ ok: false, error: errJer });
    }

    /* Editar campos sensibles exige ser ADG/Gerente o confirmar la propia
       contraseña en este mismo request (igual criterio que para verlos). */
    const touchesSensitive = Object.keys(changes)
      .some(field => field in MAPS.empleados.cols && !EMPLOYEE_SAFE_FIELDS.has(field));
    if (touchesSensitive && !(await isPrivilegedViewer(req.user.username))) {
      if (!password) {
        return res.status(403).json({ ok: false, error: 'Se requiere tu contraseña para editar estos datos' });
      }
      const { rows: userRows } = await pool.query('SELECT password_hash FROM usuarios WHERE id = $1', [req.user.id]);
      const match = userRows.length && await bcrypt.compare(password, userRows[0].password_hash);
      if (!match) return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
    }

    if (rol && before.usuario) {
      const { rows: rolRows } = await pool.query('SELECT id FROM roles WHERE nombre = $1', [rol.toUpperCase()]);
      if (rolRows.length) {
        await pool.query('UPDATE usuarios SET rol_id = $1 WHERE lower(username) = lower($2)', [rolRows[0].id, before.usuario]);
      }
    }

    /* Regla dura: si el empleado queda inactivo, su cuenta de acceso queda
       inactiva también (y se cierra cualquier sesión activa al toque). Si
       vuelve a activo, la cuenta se reactiva igual. */
    if (changes.estado && changes.estado !== before.estado && before.usuario) {
      const cuentaEstado = changes.estado === 'inactivo' ? 'inactivo' : 'activo';
      const { rows: acc } = await pool.query(
        'UPDATE usuarios SET estado = $1 WHERE lower(username) = lower($2) RETURNING id',
        [cuentaEstado, before.usuario]
      );
      if (acc.length && cuentaEstado === 'inactivo') {
        await pool.query('DELETE FROM sesiones WHERE usuario_id = $1', [acc[0].id]);
      }
    }

    const updated = await updateRow('empleados', id, changes);

    const entries = [];
    for (const field of Object.keys(changes)) {
      if (!(field in MAPS.empleados.cols)) continue;
      const antes = before[field];
      const despues = changes[field];
      if (antes !== despues) {
        entries.push([uid(), id, field, antes == null ? null : String(antes), despues == null ? null : String(despues),
          req.user.nombre || req.user.username, meta?.ip || 'No disponible', new Date().toISOString()]);
      }
    }
    if (entries.length) {
      const values = entries.map((_, i) => `($${i * 8 + 1},$${i * 8 + 2},$${i * 8 + 3},$${i * 8 + 4},$${i * 8 + 5},$${i * 8 + 6},$${i * 8 + 7},$${i * 8 + 8})`).join(',');
      await pool.query(
        `INSERT INTO rrhh.auditoria_empleados (id, employee_id, campo, valor_anterior, valor_nuevo, usuario, ip, fecha) VALUES ${values}`,
        entries.flat()
      );
    }

    return res.json({ ok: true, data: updated });
  } catch (err) {
    console.error('[RRHH] PUT /empleados error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al actualizar el empleado' });
  }
});

router.delete('/empleados/:id', async (req, res) => {
  try {
    if (!(await canDeleteEmployees(req.user.username))) {
      return res.status(403).json({ ok: false, error: 'No tienes permiso para eliminar empleados (requiere Área ADG o RRHH, y Cargo Coordinador, Supervisor o Gerente)' });
    }

    const { rows } = await pool.query('SELECT usuario FROM rrhh.empleados WHERE id = $1', [req.params.id]);
    const username = rows[0]?.usuario;

    /* Si el empleado tiene cuenta de acceso vinculada, se elimina también
       de la tabla `usuarios` compartida por todo Qubira. No se puede
       eliminar la propia cuenta de quien está haciendo el borrado. */
    if (username) {
      const { rows: acc } = await pool.query('SELECT id FROM usuarios WHERE lower(username) = lower($1)', [username]);
      if (acc.length) {
        if (acc[0].id === req.user.id) {
          return res.status(400).json({ ok: false, error: 'No puedes eliminar tu propio empleado/cuenta' });
        }
        await pool.query('DELETE FROM sesiones WHERE usuario_id = $1', [acc[0].id]);
        await pool.query('DELETE FROM usuarios WHERE id = $1', [acc[0].id]);
      }
    }

    await deleteRow('empleados', req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    console.error('[RRHH] DELETE /empleados error:', err.message);
    return res.status(500).json({ ok: false, error: 'Error al eliminar el empleado' });
  }
});

/* ============================================================
   Constancias de trabajo — emisión, historial y firma/sello. El PDF se
   genera al vuelo (ver lib/constanciaPdf.js), nunca se guarda como
   archivo: lo que persiste es el snapshot de datos.

   La firma personal de quien emite NO se guarda en una tabla de
   configuración: vive en Cloudinary, en una carpeta por persona
   (qubira-firmas/<Nombre_Apellido>/), y se busca en vivo según quién
   esté logueado emitiendo — así cada quien sube/reemplaza SU propia
   firma sin afectar a nadie más. El sello redondo de la empresa es
   compartido, en qubira-firmas/_empresa/.
   ============================================================ */
const { buildConstanciaPdf } = require('../lib/constanciaPdf');

const PUBLIC_SITE_BASE = (process.env.QUBIRA_PUBLIC_SITE_BASE) || 'https://qubira.vercel.app';

function constanciaToCamel(row) {
  return {
    id: row.id, numero: row.numero, codigoVerificacion: row.codigo_verificacion, employeeId: row.employee_id,
    tratamiento: row.tratamiento, nombreCompleto: row.nombre_completo,
    tipoDocumento: row.tipo_documento, numeroDocumento: row.numero_documento,
    area: row.area, cargo: row.cargo,
    fechaInicio: row.fecha_inicio, fechaFin: row.fecha_fin, funcionPrincipal: row.funcion_principal,
    lugar: row.lugar, fechaEmision: row.fecha_emision,
    firmanteNombre: row.firmante_nombre, firmanteCargo: row.firmante_cargo,
    issuedBy: row.issued_by, createdAt: row.created_at,
    numeroAnterior: row.numero_anterior || null, emisorNombre: row.emisor_nombre || null, formato: row.formato || null,
    codificada: /^[A-Z]{2,5}-CST-/.test(row.numero || ''),
  };
}

/* Datos que el PDF necesita además de la fila: empresa, firma y sello */
async function datosPdfConstancia(constancia) {
  const [firmaUrl, selloUrl, empresa] = await Promise.all([
    getFirmaUrlForSigner(constancia.firmanteNombre), getSelloEmpresaUrl(), Codif.datosEmpresa().catch(() => ({})),
  ]);
  return { ...constancia, firmaUrl, selloUrl, empresa };
}

/* Las constancias 0001-0021 de 2026 se emitieron en papel: el correlativo
   ORH-CST-2026 nunca baja de 21 (la próxima libre es la 022 o mayor). */
const CONSTANCIA_NUMERO_FLOOR = { 2026: 22 };

function generateCodigoVerificacion() {
  const grupo = () => crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${grupo()}-${grupo()}-${grupo()}`;
}

async function catalogoNombre(id) {
  if (!id) return null;
  const { rows } = await pool.query('SELECT nombre FROM rrhh.catalogos WHERE id=$1', [id]);
  return rows[0]?.nombre || null;
}

function composeFullName(emp) {
  if (emp.primerNombre || emp.primerApellido) {
    return [emp.primerNombre, emp.segundoNombre, emp.primerApellido, emp.segundoApellido].filter(Boolean).join(' ');
  }
  return `${emp.nombre || ''} ${emp.apellido || ''}`.trim();
}

/* Cargo de quien está emitiendo la constancia (no un firmante fijo) —
   se busca su propio registro de empleado por el username de la sesión. */
async function resolveIssuerCargo(username) {
  const { rows } = await pool.query(
    'SELECT cargo_id, subcargo_id, cargo FROM rrhh.empleados WHERE lower(usuario) = lower($1) LIMIT 1', [username]
  );
  if (!rows.length) return null;
  if (rows[0].subcargo_id) {
    const sub = await catalogoNombre(rows[0].subcargo_id);
    if (sub) return sub;
  }
  if (rows[0].cargo_id) {
    const nombre = await catalogoNombre(rows[0].cargo_id);
    if (nombre) return nombre;
  }
  return rows[0].cargo || null;
}

/* "Abraham Aranda Cerna" -> "Abraham_Aranda_Cerna" — mismo criterio que
   la carpeta que ya existe en Cloudinary (espacios por guión bajo, sin
   tocar mayúsculas/acentos). */
function slugifyNombre(fullName) {
  return String(fullName || '').trim().replace(/\s+/g, '_');
}

async function findFirstImageInFolder(prefix) {
  try {
    const { resources } = await cloudinary.api.resources({ type: 'upload', prefix, max_results: 5 });
    return resources[0]?.secure_url || null;
  } catch (err) {
    console.error(`[RRHH] Error buscando imagen en Cloudinary (${prefix}):`, err.message);
    return null;
  }
}
function getFirmaUrlForSigner(fullName) {
  const slug = slugifyNombre(fullName);
  return slug ? findFirstImageInFolder(`qubira-firmas/${slug}/`) : Promise.resolve(null);
}
function getSelloEmpresaUrl() {
  return findFirstImageInFolder('qubira-firmas/_empresa/');
}

function verifyUrlFor(codigo) {
  return `${PUBLIC_SITE_BASE}/constancia.html?codigo=${encodeURIComponent(codigo)}`;
}

router.get('/constancias', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM rrhh.constancias ORDER BY created_at DESC');
    res.json({ ok: true, data: rows.map(constanciaToCamel) });
  } catch (err) {
    console.error('[RRHH] GET /constancias error:', err.message);
    res.status(500).json({ ok: false, error: 'Error al listar las constancias' });
  }
});

router.post('/constancias', async (req, res) => {
  try {
    const { employeeId, tratamiento, fechaInicio, fechaFin, funcionPrincipal, lugar } = req.body;
    if (!employeeId) return res.status(400).json({ ok: false, error: 'Selecciona un empleado' });
    if (!funcionPrincipal) return res.status(400).json({ ok: false, error: 'Describe la función principal' });

    const { rows: empRows } = await pool.query('SELECT * FROM rrhh.empleados WHERE id=$1', [employeeId]);
    if (!empRows.length) return res.status(404).json({ ok: false, error: 'Empleado no encontrado' });
    const emp = toCamel('empleados', empRows[0]);

    const [tipoDocumentoNombre, areaNombre, cargoNombre, firmanteCargo] = await Promise.all([
      catalogoNombre(emp.tipoDocumentoId),
      catalogoNombre(emp.areaTrabajoId),
      emp.subcargoId ? catalogoNombre(emp.subcargoId) : emp.cargoId ? catalogoNombre(emp.cargoId) : Promise.resolve(emp.cargo || null),
      resolveIssuerCargo(req.user.username),
    ]);

    /* Código del sistema de codificación (ORH-CST-AAAA-NNN): lo asigna el servidor al emitir.
       Emite solo personal de ORH con nivel N3 o superior (o ADG). */
    await Codif.asegurarCodificacion();
    const { servicio } = require('./documentos');
    const quien = await Codif.quienEs(req.user);
    const tipoCst = await Codif.tipoPorSigla('CST');
    const permiso = Codif.puedeEmitir(quien, 'ORH', tipoCst);
    if (!permiso.ok) return res.status(403).json({ ok: false, error: permiso.error });
    const formato = await Codif.formatoSistema('constancia-trabajo').catch(() => null);
    const ar = Codif.areaPorNombre(areaNombre);
    const emisor = `${req.user.nombre || ''} ${req.user.apellidos || ''}`.trim() || quien.nombre || req.user.username;
    const firmante = tipoCst.firmante && tipoCst.firmante.nombre ? tipoCst.firmante : { nombre: emisor, cargo: firmanteCargo || req.user.rol || '' };
    const id = uid();
    const nombreCompleto = composeFullName(emp);

    let codigoVerificacion;
    for (let i = 0; i < 5; i++) {
      codigoVerificacion = generateCodigoVerificacion();
      const { rows: dupe } = await pool.query('SELECT 1 FROM rrhh.constancias WHERE codigo_verificacion=$1', [codigoVerificacion]);
      if (!dupe.length) break;
    }

    const cli = await pool.connect();
    let fila;
    try {
      await cli.query('BEGIN');
      // Piso: no repetir los números emitidos en papel ni los del formato anterior (CT-AAAA-NNNN), migrados o no
      const anio = Codif.anioLima();
      const { rows: [{ max_n }] } = await cli.query(
        `SELECT COALESCE(MAX(SUBSTRING(n FROM 9)::int), 0) AS max_n
           FROM (SELECT numero AS n FROM rrhh.constancias UNION ALL SELECT numero_anterior FROM rrhh.constancias) x
          WHERE n LIKE $1`, [`CT-${anio}-%`]);
      await Codif.pisoCorrelativo(cli, 'ORH', 'CST', anio, Math.max(max_n, (CONSTANCIA_NUMERO_FLOOR[anio] || 1) - 1));
      const { doc } = await servicio.crearBorrador(cli, quien, {
        tipo: 'CST', area: 'ORH', titulo: `Constancia de trabajo – ${nombreCompleto}`, modulo: 'RRHH', id_origen: id,
        formato_codigo: formato && formato.codigo, formato_version: formato && formato.version,
      });
      const emitido = await servicio.emitir(cli, quien, doc.id);
      const row = {
        id, numero: emitido.codigo, codigo_verificacion: codigoVerificacion, employee_id: employeeId,
        tratamiento: tratamiento || '', nombre_completo: nombreCompleto,
        tipo_documento: tipoDocumentoNombre || '', numero_documento: emp.numeroDocumento || '',
        // Área con su nombre oficial y sigla del catálogo de ORH (no el nombre interno)
        area: ar ? `${ar.nombre} (${ar.sigla})` : (areaNombre || ''), cargo: cargoNombre || '',
        fecha_inicio: fechaInicio || emp.fechaIngreso || '',
        fecha_fin: fechaFin || (emp.estado === 'activo' ? 'Actualidad' : ''),
        funcion_principal: funcionPrincipal,
        lugar: lugar || 'Lima, Perú',
        fecha_emision: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date()),
        firmante_nombre: firmante.nombre, firmante_cargo: firmante.cargo || '',
        issued_by: req.user.id, emisor_nombre: emisor,
        formato: formato ? `${formato.codigo} v${formato.version}` : null,
      };
      const keys = Object.keys(row);
      ({ rows: [fila] } = await cli.query(
        `INSERT INTO rrhh.constancias (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
        keys.map(k => row[k])
      ));
      await cli.query('COMMIT');
    } catch (e) {
      await cli.query('ROLLBACK').catch(() => {});
      if (e instanceof servicio.Rechazo) return res.status(e.status).json({ ok: false, error: e.message });
      throw e;
    } finally { cli.release(); }
    res.status(201).json({ ok: true, data: constanciaToCamel(fila) });
  } catch (err) {
    console.error('[RRHH] POST /constancias error:', err.message);
    res.status(500).json({ ok: false, error: 'Error al emitir la constancia' });
  }
});

/* Edita el contenido de una constancia ya emitida (corregir un error
   de tipeo, un cargo mal resuelto, etc.) sin tocar su numero,
   codigoVerificacion, empleado, emisor ni fecha de emisión — eso
   identifica al documento y no debe cambiar. Solo actualiza los
   campos que vienen en el body. */
router.put('/constancias/:id', async (req, res) => {
  try {
    const { rows: oldRows } = await pool.query('SELECT * FROM rrhh.constancias WHERE id=$1', [req.params.id]);
    if (!oldRows.length) return res.status(404).json({ ok: false, error: 'Constancia no encontrada' });
    if (constanciaToCamel(oldRows[0]).codificada) {
      return res.status(409).json({ ok: false, error: 'Una constancia emitida no se edita: anúlala y emite una nueva que la reemplace (Registro de documentos).' });
    }

    if (req.body.numero !== undefined && req.body.numero !== oldRows[0].numero) {
      const { rows: dupe } = await pool.query('SELECT 1 FROM rrhh.constancias WHERE numero=$1 AND id<>$2', [req.body.numero, req.params.id]);
      if (dupe.length) return res.status(400).json({ ok: false, error: 'Ya existe otra constancia con ese número' });
    }

    const editable = {
      numero: 'numero',
      tratamiento: 'tratamiento', nombreCompleto: 'nombre_completo',
      tipoDocumento: 'tipo_documento', numeroDocumento: 'numero_documento',
      area: 'area', cargo: 'cargo',
      fechaInicio: 'fecha_inicio', fechaFin: 'fecha_fin', funcionPrincipal: 'funcion_principal',
      lugar: 'lugar',
    };
    const sets = [];
    const params = [];
    for (const [camel, snake] of Object.entries(editable)) {
      if (req.body[camel] === undefined) continue;
      params.push(req.body[camel]);
      sets.push(`${snake} = $${params.length}`);
    }
    if (!sets.length) return res.json({ ok: true, data: constanciaToCamel(oldRows[0]) });

    params.push(req.params.id);
    const { rows } = await pool.query(
      `UPDATE rrhh.constancias SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params
    );
    res.json({ ok: true, data: constanciaToCamel(rows[0]) });
  } catch (err) {
    console.error('[RRHH] PUT /constancias/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'Error al actualizar la constancia' });
  }
});

router.delete('/constancias/:id', async (req, res) => {
  try {
    const { rows: cRows } = await pool.query('SELECT numero FROM rrhh.constancias WHERE id=$1', [req.params.id]);
    if (cRows.length && constanciaToCamel(cRows[0]).codificada) {
      return res.status(409).json({ ok: false, error: 'Una constancia emitida no se elimina: se anula (Registro de documentos). Su número no se reutiliza.' });
    }
    const { rowCount } = await pool.query('DELETE FROM rrhh.constancias WHERE id=$1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ ok: false, error: 'Constancia no encontrada' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[RRHH] DELETE /constancias/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'Error al eliminar la constancia' });
  }
});

router.get('/constancias/:id/pdf', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM rrhh.constancias WHERE id=$1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ ok: false, error: 'Constancia no encontrada' });
    const constancia = constanciaToCamel(rows[0]);
    const pdf = await buildConstanciaPdf(await datosPdfConstancia(constancia), verifyUrlFor(constancia.codigoVerificacion));
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${constancia.numero}.pdf"` });
    res.send(pdf);
  } catch (err) {
    console.error('[RRHH] GET /constancias/:id/pdf error:', err.message);
    res.status(500).json({ ok: false, error: 'Error al generar el PDF' });
  }
});

/* Firma personal de QUIEN ESTÁ LOGUEADO — no hay "configuración global",
   cada usuario ve y sube únicamente la suya. */
router.get('/constancia-config', async (req, res) => {
  try {
    const fullName = `${req.user.nombre || ''} ${req.user.apellidos || ''}`.trim();
    res.json({ ok: true, data: { firmaUrl: await getFirmaUrlForSigner(fullName) } });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Error al leer la firma' });
  }
});

const uploadFirma = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('El archivo debe ser una imagen'));
    cb(null, true);
  },
});

router.put('/constancia-config', (req, res) => {
  uploadFirma.single('firma')(req, res, async (err) => {
    if (err) return res.status(400).json({ ok: false, error: err.message || 'Error al procesar la imagen' });
    try {
      if (!req.file) return res.status(400).json({ ok: false, error: 'Debes adjuntar una imagen' });
      const fullName = `${req.user.nombre || ''} ${req.user.apellidos || ''}`.trim();
      const slug = slugifyNombre(fullName);
      if (!slug) return res.status(400).json({ ok: false, error: 'Tu cuenta no tiene nombre configurado' });
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { resource_type: 'image', folder: `qubira-firmas/${slug}` },
          (e, r) => (e ? reject(e) : resolve(r))
        );
        stream.end(req.file.buffer);
      });
      res.json({ ok: true, data: { firmaUrl: result.secure_url } });
    } catch (cloudErr) {
      console.error('[RRHH] Error subiendo firma a Cloudinary:', cloudErr.message);
      res.status(502).json({ ok: false, error: 'No se pudo subir la imagen a Cloudinary' });
    }
  });
});

/* jobs-public.js (router público, sin auth) necesita crear/leer las
   mismas tablas de rrhh.* — reexporta lo mínimo para no duplicarlo. */
module.exports = router;
module.exports.ensureSchema = ensureSchema;
module.exports.subirCvACloudinary = subirCvACloudinary;
module.exports.getFirmaUrlForSigner = getFirmaUrlForSigner;
module.exports.getSelloEmpresaUrl = getSelloEmpresaUrl;
module.exports.datosPdfConstancia = datosPdfConstancia;
module.exports.constanciaToCamel = constanciaToCamel;
