// Genera src/lib/plantillas-docs.json a partir de las plantillas de documentos de ADG
// (QUBIRA_ADG/js/pages/documentacion-plantillas.js), para que la bandeja compartida
// (DST, ODACL…) muestre el contenido con el mismo orden y títulos.
// Vuelve a ejecutarlo cuando cambien las plantillas:  node scripts/generar-plantillas-docs.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const origen = path.resolve(aqui, '..', '..', 'QUBIRA_ADG', 'js', 'pages', 'documentacion-plantillas.js');
// El módulo importa utilidades de navegador: basta con stubs mínimos para leer el catálogo
globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, querySelector() { return null; }, createElement() { return {}; } };
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
const { PLANTILLAS, TIPOS_DOC } = await import(pathToFileURL(origen).href);

const col = x => ({ key: x.key, label: x.label });
const salida = {};
for (const [tipo, tabs] of Object.entries(PLANTILLAS)) {
  const secs = [];
  for (const tab of tabs) {
    for (const s of tab.secciones || []) {
      if (s.soloEdicion) continue;
      const o = { t: s.tipo, titulo: s.titulo || '' };
      if (s.key) o.key = s.key;
      if (s.nivel) o.nivel = s.nivel;
      if (s.intro) o.intro = true;
      if (s.estilo) o.estilo = s.estilo;
      if (s.campos) o.campos = s.campos.map(col);
      if (s.columnas) o.columnas = s.columnas.map(col);
      if (s.total) o.total = s.total;
      secs.push(o);
    }
  }
  salida[tipo] = { nombre: TIPOS_DOC[tipo]?.nombre || tipo, secciones: secs };
}
const destino = path.resolve(aqui, '..', 'src', 'lib', 'plantillas-docs.json');
writeFileSync(destino, JSON.stringify(salida, null, 1) + '\n');
console.log('Plantillas generadas:', Object.keys(salida).join(', '), '→', destino);
