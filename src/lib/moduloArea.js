/* ============================================================
   Módulo por el que se entró → área con la que se firma.
   Regla de firmas (decisión de ADG): quien no tiene restricciones
   (Presidente del Directorio, superadmin) solo firma u observa los
   pasos del área del módulo en el que está; para firmar como otra
   área tiene que entrar a ese módulo desde el hub.
   Las claves son las del hub (LOGIN/modulo.html, MODULE_TARGETS).
   ============================================================ */
const AREA_DE_MODULO = {
  TI: 'OTI', ADG: 'ADG', GG: 'GG', RRHH: 'ORH', SOPORTE: 'OCOS', OCOS: 'OCOS', DST: 'DST',
  COMERCIAL: 'ODN', ODN: 'ODN', OPP: 'OPP', CG: 'OPP', ODACL: 'ODACL', DJ: 'ODACL', OCM: 'OCM', ACM: 'OCM',
};

/* Respaldo cuando la sesión no trae módulo (entró directo al panel): el dominio del panel.
   El de ADG no sirve de respaldo porque ahí viven ADG y GG (gg.html). */
const AREA_DE_ORIGEN = {
  'https://qubira-ti.vercel.app': 'OTI', 'https://qubira-rrhh.vercel.app': 'ORH', 'https://qubira-soporte.vercel.app': 'OCOS',
  'https://qubira-dst.vercel.app': 'DST', 'https://qubira-comercial.vercel.app': 'ODN', 'https://qubira-opp.vercel.app': 'OPP',
  'https://qubira-odacl.vercel.app': 'ODACL', 'https://qubiraocm.vercel.app': 'OCM',
};

/* Área con la que firma esta petición, o null si no se puede saber */
function areaDeSesion(req) {
  const mod = req.user && req.user.sesion && req.user.sesion.modulo;
  if (mod && AREA_DE_MODULO[mod]) return AREA_DE_MODULO[mod];
  const origen = String(req.get('origin') || '').replace(/\/+$/, '');
  return AREA_DE_ORIGEN[origen] || null;
}

module.exports = { AREA_DE_MODULO, AREA_DE_ORIGEN, areaDeSesion };
