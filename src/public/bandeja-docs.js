/* ============================================================
   Bandeja de documentos de QUBIRA — componente compartido.
   Lo que le toca a la cuenta revisar o aprobar en el registro de
   documentos (actas, informes, contratos…) y sus documentos observados.
   Lo usan los módulos que no tienen el registro completo de ADG
   (DST, ODACL…). Uso:
     <script src="https://api-qubira.onrender.com/api/public/bandeja.js" defer></script>
     qbBandeja.render(elemento, { token: function () { return '…'; } });
   ============================================================ */
(function () {
  'use strict';
  var SRC = (document.currentScript && document.currentScript.src) || '';
  var API = SRC.replace(/\/api\/public\/bandeja\.js.*$/, '') || 'https://api-qubira.onrender.com';

  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var fecha = function (f) { if (!f) return ''; var d = new Date(f); return isNaN(d) ? '' : d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' }); };
  var ACCION = { REVISA: 'Revisar', APRUEBA: 'Aprobar', OBSERVA: 'Observó', RECHAZA: 'Rechazó', ARCHIVA: 'Archivó', CREA: 'Creó', EMITE: 'Emitió' };
  var HECHO = { REVISA: 'Revisó', APRUEBA: 'Aprobó', OBSERVA: 'Observó', RECHAZA: 'Rechazó', ARCHIVA: 'Archivó', CREA: 'Creó', EMITE: 'Emitió' };
  var TIPO_ACTA = { seguridad: 'Seguridad', calidad: 'Calidad de software', reglas: 'Reglas de negocio', comision: 'Comisión de prueba' };
  var SEV = { critico: 'Crítico', alto: 'Alto', medio: 'Medio', bajo: 'Bajo' };

  var CSS = [
    '.qbb{--qbb-borde:rgba(127,127,140,.28);--qbb-suave:rgba(127,127,140,.08);--qbb-tenue:rgba(127,127,140,.95);--qbb-acento:#5b4fe0;--qbb-ok:#0f8f6e;--qbb-mal:#c0392b;--qbb-aviso:#b45309;',
    'color:inherit;font-size:14px;line-height:1.55;display:grid;gap:18px;min-width:0}',
    '.qbb [hidden]{display:none!important}.qbb *{box-sizing:border-box}.qbb h3{margin:0;font-size:17px;font-weight:700}.qbb h4{margin:0;font-size:14px;font-weight:700}.qbb p{margin:0}.qbb button,.qbb textarea{font:inherit;color:inherit}',
    '.qbb-sub{color:var(--qbb-tenue);font-size:13px;margin-top:4px;max-width:75ch}',
    '.qbb-cab{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:flex-end;justify-content:space-between}',
    '.qbb-lista{display:grid;gap:10px}.qbb-vacio{border:1px dashed var(--qbb-borde);border-radius:12px;padding:22px;text-align:center;color:var(--qbb-tenue)}',
    '.qbb-doc{border:1px solid var(--qbb-borde);border-radius:12px;padding:14px 16px;display:grid;gap:10px;min-width:0}',
    '.qbb-fila{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}',
    '.qbb-cod{font:600 12.5px ui-monospace,Consolas,monospace;color:var(--qbb-acento)}',
    '.qbb-tit{font-weight:600;font-size:14.5px;min-width:0;overflow-wrap:anywhere}',
    '.qbb-meta{color:var(--qbb-tenue);font-size:12.5px}',
    '.qbb-paso{display:inline-block;font-weight:700;font-size:10.5px;line-height:18px;letter-spacing:.06em;text-transform:uppercase;border-radius:4px;padding:0 6px;background:var(--qbb-acento);color:#fff}',
    '.qbb-paso.rev{background:transparent;color:var(--qbb-acento);border:1px solid var(--qbb-acento)}',
    '.qbb-acc{display:flex;flex-wrap:wrap;gap:8px}',
    '.qbb-b{border:1px solid var(--qbb-borde);background:transparent;border-radius:8px;padding:6px 13px;font-weight:600;font-size:13px;cursor:pointer}',
    '.qbb-b:hover{border-color:var(--qbb-acento)}.qbb-b:disabled{opacity:.55;cursor:wait}',
    '.qbb-b.pri{background:var(--qbb-acento);border-color:var(--qbb-acento);color:#fff}.qbb-b.mal{color:var(--qbb-mal);border-color:var(--qbb-mal)}',
    '.qbb-b:focus-visible,.qbb textarea:focus-visible{outline:2px solid var(--qbb-acento);outline-offset:2px}',
    '.qbb textarea{width:100%;min-height:70px;border:1px solid var(--qbb-borde);border-radius:8px;padding:8px 10px;background:transparent;resize:vertical}',
    '.qbb-err{color:var(--qbb-mal);font-size:13px}.qbb-okm{color:var(--qbb-ok);font-size:13px;font-weight:600}',
    '.qbb-det{border-top:1px solid var(--qbb-borde);padding-top:10px;display:grid;gap:12px;min-width:0}',
    '.qbb-ruta{list-style:none;margin:0;padding:0;display:grid;gap:6px;font-size:13px}.qbb-ruta li{display:flex;gap:8px;flex-wrap:wrap}',
    '.qbb-ruta .hecho{color:var(--qbb-ok);font-weight:700}.qbb-ruta .falta{color:var(--qbb-tenue)}',
    '.qbb-cifras{display:flex;flex-wrap:wrap;gap:6px 22px}.qbb-cifras b{display:block;font-size:20px;font-weight:800;font-variant-numeric:tabular-nums}.qbb-cifras span{color:var(--qbb-tenue);font-size:12px}',
    '.qbb-tabla{overflow-x:auto;border:1px solid var(--qbb-borde);border-radius:10px}.qbb table{border-collapse:collapse;width:100%;font-size:13px;min-width:520px}',
    '.qbb th,.qbb td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--qbb-borde);vertical-align:top}.qbb tr:last-child td{border-bottom:0}',
    '.qbb th{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--qbb-tenue);font-weight:600}',
    '.qbb-docu{display:grid;gap:14px;min-width:0}.qbb-docu h4.qbb-h1{font-size:15.5px;margin-top:6px;padding-bottom:4px;border-bottom:1px solid var(--qbb-borde)}',
    '.qbb-docu h5{margin:0;font-size:13.5px;font-weight:700}.qbb-docu .qbb-txt{white-space:pre-line;overflow-wrap:anywhere;max-width:90ch}',
    '.qbb-docu ul.qbb-vin{margin:0;padding-left:20px;display:grid;gap:3px;max-width:90ch}',
    '.qbb-docu dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px 18px;margin:0}.qbb-docu dt{color:var(--qbb-tenue);font-size:12px}.qbb-docu dd{margin:0;font-weight:600;overflow-wrap:anywhere}',
    '.qbb-docu .qbb-tabla{max-height:520px;overflow:auto}.qbb-docu td{white-space:pre-line;overflow-wrap:anywhere}',
    '.qbb-nota{border-left:3px solid var(--qbb-aviso);padding:6px 12px;background:var(--qbb-suave);border-radius:0 8px 8px 0;font-size:13px}',
    '.qbb-velo{position:fixed;inset:0;z-index:2147483000;background:rgba(15,15,25,.55);display:flex;align-items:center;justify-content:center;padding:24px 16px;animation:qbb-in .15s ease-out}',
    '.qbb-modal{background:Canvas;color:CanvasText;width:min(1100px,100%);max-height:calc(100vh - 48px);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.35);display:flex;flex-direction:column;min-width:0;animation:qbb-sube .18s ease-out}',
    '.qbb-modal-cab{display:flex;gap:12px;align-items:flex-start;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--qbb-borde)}',
    '.qbb-modal-cuerpo{overflow:auto;padding:18px 20px;display:grid;gap:14px;min-width:0;overscroll-behavior:contain}',
    '.qbb-modal-pie{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;padding:12px 20px;border-top:1px solid var(--qbb-borde)}',
    '.qbb-x{border:0;background:transparent;font-size:22px;line-height:1;cursor:pointer;padding:4px 8px;border-radius:8px;color:inherit}.qbb-x:hover{background:var(--qbb-suave)}',
    '@keyframes qbb-in{from{opacity:0}}@keyframes qbb-sube{from{opacity:0;transform:translateY(8px) scale(.99)}}',
    '@media (prefers-reduced-motion:reduce){.qbb-velo,.qbb-modal{animation:none}}',
    '.qbb-sev{font-weight:700;font-size:11px;letter-spacing:.04em;text-transform:uppercase}.qbb-sev.critico{color:#c0392b}.qbb-sev.alto{color:#d35400}.qbb-sev.medio{color:#b7950b}.qbb-sev.bajo{color:#27ae60}',
  ].join('');
  function estilos() {
    if (document.getElementById('qbb-estilos')) return;
    var st = document.createElement('style'); st.id = 'qbb-estilos'; st.textContent = CSS; document.head.appendChild(st);
  }

  function pedir(op, ruta, cuerpo) {
    var t = op.token ? op.token() : null;
    return fetch(API + '/api/documentos' + ruta, {
      method: cuerpo ? 'POST' : 'GET', cache: 'no-store',
      headers: Object.assign({ 'Content-Type': 'application/json' }, t ? { Authorization: 'Bearer ' + t } : {}),
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) throw new Error('Tu sesión venció. Vuelve a iniciar sesión.');
        if (!r.ok || j.ok === false) throw new Error(j.error || 'No se pudo completar la operación. Inténtalo de nuevo.');
        return j;
      });
    });
  }

  function tarjeta(d, observado) {
    var p = d.pendiente || {};
    var esRev = p.accion === 'REVISA';
    return '<article class="qbb-doc" data-cod="' + esc(d.codigo) + '">' +
      '<div class="qbb-fila"><span class="qbb-cod">' + esc(d.codigo) + '</span>' +
      (observado ? '<span class="qbb-paso rev">Observado</span>' : '<span class="qbb-paso' + (esRev ? ' rev' : '') + '">Te toca ' + esc((ACCION[p.accion] || p.accion || '').toLowerCase()) + '</span>') + '</div>' +
      '<div class="qbb-tit">' + esc(d.titulo) + '</div>' +
      '<div class="qbb-meta">' + esc(d.area) + ' · ' + esc(d.tipo) + (d.creado_por ? ' · lo creó ' + esc(d.creado_por) : '') + (d.emitido_en ? ' · ' + esc(fecha(d.emitido_en)) : '') + '</div>' +
      (observado
        ? '<p class="qbb-sub" style="margin:0">Corrígelo desde el módulo donde lo creaste y vuelve a enviarlo; conserva su código.</p>'
        : '<div class="qbb-acc">' +
          '<button type="button" class="qbb-b" data-ver="1">Ver contenido</button>' +
          '<button type="button" class="qbb-b pri" data-accion="' + (esRev ? 'REVISA' : 'APRUEBA') + '">' + (esRev ? 'Marcar como revisado' : 'Aprobar') + '</button>' +
          '<button type="button" class="qbb-b" data-pedir="OBSERVA">Observar</button>' +
          (esRev ? '' : '<button type="button" class="qbb-b mal" data-pedir="RECHAZA">Rechazar</button>') +
          '</div><div class="qbb-motivo" hidden></div><div class="qbb-msg"></div>') +
      '</article>';
  }

  /* Documento del registro (planes, informes, memorandos…): se arma con el orden y los
     títulos de la plantilla de ADG que envía la API (plantilla_secciones). */
  var lleno = function (v) { return !(v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)); };
  function textoLargo(v) {
    var lineas = String(v).split(/\r?\n/), out = '', vin = [];
    var cerrar = function () { if (vin.length) { out += '<ul class="qbb-vin">' + vin.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'; vin = []; } };
    var parrafo = [];
    var soltar = function () { if (parrafo.length) { out += '<p class="qbb-txt">' + esc(parrafo.join('\n')) + '</p>'; parrafo = []; } };
    lineas.forEach(function (l) {
      var m = /^\s*[-•]\s+(.*)$/.exec(l);
      if (m) { soltar(); vin.push(m[1]); } else { cerrar(); parrafo.push(l); }
    });
    soltar(); cerrar();
    return out;
  }
  function celda(v) { return v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)); }
  function seccionDoc(sec, dat) {
    var tit = function (t) { return t ? '<h5>' + esc(t) + '</h5>' : ''; };
    if (sec.t === 'texto') {
      if (!lleno(dat[sec.key])) return '';
      var cuerpo = textoLargo(dat[sec.key]);
      return '<div style="display:grid;gap:6px">' + (sec.intro ? '' : tit(sec.titulo)) + (sec.estilo === 'nota' ? '<div class="qbb-nota">' + cuerpo + '</div>' : cuerpo) + '</div>';
    }
    if (sec.t === 'campos') {
      var cs = (sec.campos || []).filter(function (c) { return lleno(dat[c.key]); });
      if (!cs.length) return '';
      return '<div style="display:grid;gap:6px">' + (sec.intro ? '' : tit(sec.titulo)) + '<dl>' + cs.map(function (c) { return '<div><dt>' + esc(c.label) + '</dt><dd>' + esc(celda(dat[c.key])) + '</dd></div>'; }).join('') + '</dl></div>';
    }
    if (sec.t === 'lista') {
      var filas = Array.isArray(dat[sec.key]) ? dat[sec.key] : [];
      if (!filas.length) return '';
      var cols = sec.columnas || [];
      return '<div style="display:grid;gap:6px">' + (sec.intro ? '' : tit(sec.titulo + ' (' + filas.length + ')')) +
        '<div class="qbb-tabla"><table><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        filas.map(function (f) { return '<tr>' + cols.map(function (c) { return '<td>' + esc(celda(f && f[c.key])) + '</td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div></div>';
    }
    if (sec.t === 'areas') {
      var a = dat[sec.key];
      if (!lleno(a)) return '';
      return '<div style="display:grid;gap:6px">' + tit(sec.titulo) + '<p>' + esc(Array.isArray(a) ? a.join(', ') : celda(a)) + '</p></div>';
    }
    return '';
  }
  function documentoCompleto(c) {
    var dat = c.datos || {}, secs = c.plantilla_secciones || [];
    var html = '<div class="qbb-docu">';
    html += '<div style="display:grid;gap:4px"><h4>' + esc(c.tipo_nombre || c.tipo || 'Documento') + ' · versión ' + esc(c.version || 1) + '</h4>' +
      (dat.subtitulo ? '<p class="qbb-sub" style="margin:0">' + esc(dat.subtitulo) + '</p>' : '') +
      '<p class="qbb-meta">' + [dat.asunto ? 'Asunto: ' + esc(dat.asunto) : '', dat.dirigido_a ? 'Dirigido a: ' + esc(dat.dirigido_a) : '',
        c.clasificacion ? 'Clasificación: ' + esc(c.clasificacion) : '', c.proyecto ? 'Proyecto: ' + esc(c.proyecto) : '',
        dat.ubicacion ? esc(dat.ubicacion) : '', c.fecha_emision ? esc(fecha(c.fecha_emision + 'T12:00:00')) : ''].filter(Boolean).join(' · ') + '</p></div>';
    var usadas = {};
    if (secs.length) {
      // Un título solo se muestra si alguna de sus secciones tiene contenido
      var grupo = null, grupos = [];
      secs.forEach(function (s) {
        if (s.key) usadas[s.key] = 1;
        (s.campos || []).forEach(function (x) { usadas[x.key] = 1; });
        if (s.t === 'titulo') { grupo = { titulo: s.titulo, partes: [] }; grupos.push(grupo); return; }
        if (!grupo) { grupo = { titulo: '', partes: [] }; grupos.push(grupo); }
        var h = seccionDoc(s, dat); if (h) grupo.partes.push(h);
      });
      grupos.forEach(function (g) { if (g.partes.length) html += (g.titulo ? '<h4 class="qbb-h1">' + esc(g.titulo) + '</h4>' : '') + g.partes.join(''); });
    }
    // Campos que no están en la plantilla (portada y otros): se muestran al final de forma genérica
    var PORTADA = { subtitulo: 1, asunto: 1, dirigido_a: 1, ubicacion: 1, aviso: 1, enfoque_plan: 1, observaciones_por_area: 1, areas_participantes: 1 };
    var resto = Object.keys(dat).filter(function (k) { return !usadas[k] && !PORTADA[k] && !/^responsable(s)?_.*(_id|_ids)$/.test(k) && !/^responsables_revision$|^responsable_envio_firma$/.test(k) && lleno(dat[k]); });
    if (resto.length) {
      html += '<h4 class="qbb-h1">Otros datos</h4>';
      resto.forEach(function (k) {
        var v = dat[k], et = k.replace(/_/g, ' ').replace(/^./, function (x) { return x.toUpperCase(); });
        if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
          var cols = Object.keys(v[0]).map(function (x) { return { key: x, label: x.replace(/_/g, ' ') }; });
          html += seccionDoc({ t: 'lista', key: k, titulo: et, columnas: cols }, dat);
        } else if (typeof v === 'object' && !Array.isArray(v)) {
          html += seccionDoc({ t: 'campos', titulo: et, campos: Object.keys(v).map(function (x) { return { key: x, label: x }; }) }, v);
        } else {
          html += '<div style="display:grid;gap:6px"><h5>' + esc(et) + '</h5>' + textoLargo(Array.isArray(v) ? v.join(', ') : v) + '</div>';
        }
      });
    }
    var obs = dat.observaciones_por_area || {};
    var obsAreas = Object.keys(obs).filter(function (k) { return lleno(obs[k]); });
    if (obsAreas.length) {
      html += '<h4 class="qbb-h1">Observaciones por área</h4>' + obsAreas.map(function (k) { return '<div style="display:grid;gap:4px"><h5>' + esc(k) + '</h5>' + textoLargo(celda(obs[k])) + '</div>'; }).join('');
    }
    if (dat.responsables_revision && lleno(dat.responsables_revision)) {
      var rr = dat.responsables_revision;
      html += '<h4 class="qbb-h1">Responsables de revisión</h4><dl>' + Object.keys(rr).map(function (k) { return '<div><dt>' + esc(k) + '</dt><dd>' + esc(celda(rr[k])) + '</dd></div>'; }).join('') + '</dl>';
    }
    if (dat.aviso) html += '<div class="qbb-nota">' + textoLargo(dat.aviso) + '</div>';
    return html + '</div>';
  }

  function detalle(info) {
    var doc = info.documento || {}, c = info.contenido;
    var ruta = (doc.ruta || []).filter(function (r) { return r.accion !== 'CREA'; });
    var html = '<div><h4>Hoja de ruta</h4><ul class="qbb-ruta">' + (ruta.length ? ruta.map(function (r) {
      var hecho = !!r.fecha;
      return '<li><span class="' + (hecho ? 'hecho' : 'falta') + '">' + (hecho ? '✓' : '○') + '</span><b>' + esc(r.area) + '</b> ' +
        esc(hecho ? (HECHO[r.accion] || r.accion) : (ACCION[r.accion] || r.accion)) +
        (hecho && r.usuario_nombre ? ' · ' + esc(r.usuario_nombre) : '') + (hecho ? ' · ' + esc(fecha(r.fecha)) : ' · pendiente') +
        (r.comentario ? ' — «' + esc(r.comentario) + '»' : '') + '</li>';
    }).join('') : '<li class="falta">Sin pasos registrados.</li>') + '</ul></div>';
    if (c && c.clase === 'acta') {
      var r = c.resumen || {}, sev = r.severidad || {}, ab = r.abiertos || {}, ctr = r.controles || {};
      html += '<div style="display:grid;gap:8px"><h4>' + esc(TIPO_ACTA[c.tipo] || 'Acta') + (c.proyecto ? ' · ' + esc(c.proyecto) : '') + '</h4>' +
        '<p class="qbb-meta">' + (c.auditor ? 'Auditor: ' + esc(c.auditor) + ' · ' : '') + 'Versión ' + esc(c.version || '1.0') + (c.fecha_emision ? ' · ' + esc(fecha(c.fecha_emision + 'T12:00:00')) : '') + '</p>' +
        '<div class="qbb-cifras"><div><b>' + (r.total || 0) + '</b><span>hallazgos</span></div>' +
        ['critico', 'alto', 'medio', 'bajo'].map(function (k) { return '<div><b>' + (ab[k] || 0) + ' / ' + (sev[k] || 0) + '</b><span>' + SEV[k] + ' abiertos</span></div>'; }).join('') +
        '<div><b>' + (ctr.cumplen || 0) + ' / ' + (ctr.evaluados || 0) + '</b><span>controles que cumplen</span></div></div>';
      if ((c.hallazgos || []).length) {
        html += '<div class="qbb-tabla"><table><thead><tr><th>Ref.</th><th>Hallazgo</th><th>Severidad</th><th>Estado</th><th>Fecha límite</th></tr></thead><tbody>' +
          c.hallazgos.map(function (h) { return '<tr><td>' + esc(h.id || '') + '</td><td>' + esc(h.titulo || 'Observación registrada') + '</td><td><span class="qbb-sev ' + esc(h.severidad || 'bajo') + '">' + esc(SEV[h.severidad] || h.severidad || '') + '</span></td><td>' + esc(String(h.estado || 'pendiente').replace('_', ' ')) + '</td><td>' + esc(h.fecha_limite || '—') + '</td></tr>'; }).join('') +
          '</tbody></table></div>';
      }
      var noCumplen = [];
      (c.controles || []).forEach(function (dm) { (dm.items || []).forEach(function (i) { if (i.cumple === 'no') noCumplen.push({ dominio: dm.dominio, ref: i.ref, control: i.control }); }); });
      if (noCumplen.length) {
        html += '<div class="qbb-tabla"><table><thead><tr><th>Ref.</th><th>Control que no cumple</th><th>Dominio</th></tr></thead><tbody>' +
          noCumplen.map(function (i) { return '<tr><td>' + esc(i.ref || '') + '</td><td>' + esc(i.control) + '</td><td>' + esc(i.dominio || '') + '</td></tr>'; }).join('') + '</tbody></table></div>';
      }
      html += '</div>';
    } else if (c && c.clase === 'proforma') {
      var din = function (v) { return esc(c.moneda) + ' ' + Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
      html += '<div style="display:grid;gap:8px"><h4>Proforma v' + esc(c.version) + ' · ' + esc(c.cliente || '') + '</h4>' +
        '<p class="qbb-meta">' + esc(c.tipo || '') + (c.producto ? ' · ' + esc(c.producto) : '') + (c.descuento_pct ? ' · descuento ' + esc(c.descuento_pct) + ' %' : '') + '</p>' +
        (c.bajo_minimo ? '<p class="qbb-err" style="font-weight:600">Bajo el precio mínimo de OPP (' + din(c.precio_minimo) + ' sin IGV). Justificación de ODN: «' + esc(c.justificacion_minimo || '') + '»</p>' : '') +
        (c.venta_grande ? '<p class="qbb-meta" style="font-weight:600">Venta grande: después de GG la aprueba también ADG (Director Comercial).</p>' : '') +
        '<div class="qbb-cifras"><div><b>' + din(c.subtotal_neto) + '</b><span>sin IGV</span></div><div><b>' + din(c.igv) + '</b><span>IGV</span></div><div><b>' + din(c.total) + '</b><span>total</span></div></div>' +
        ((c.items || []).length ? '<div class="qbb-tabla"><table><thead><tr><th>Ítem</th><th>Cant.</th><th>Precio</th><th>Subtotal</th></tr></thead><tbody>' +
          c.items.map(function (i) { return '<tr><td>' + esc(i.descripcion) + '</td><td>' + esc(i.cantidad) + '</td><td>' + din(i.precio) + '</td><td>' + din(i.subtotal) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '') +
        '</div>';
    } else if (c && c.clase === 'documentacion') {
      html += documentoCompleto(c);
    } else {
      html += '<p class="qbb-sub" style="margin:0">' + (doc.enlace_externo ? 'Documento externo: <a href="' + esc(doc.enlace_externo) + '" target="_blank" rel="noopener">abrir enlace</a>.' : 'El contenido completo se ve en el módulo donde se creó.') + '</p>';
    }
    return html;
  }

  function render(el, op) {
    if (!el) return;
    op = op || {};
    estilos();
    el.innerHTML = '<div class="qbb"><div class="qbb-vacio">Cargando tus pendientes…</div></div>';
    pedir(op, '/pendientes').then(function (j) {
      var pend = j.data || [], obs = j.observados || [];
      el.innerHTML = '<div class="qbb">' +
        '<div class="qbb-cab"><div><h3>Pendientes de revisar o aprobar</h3><p class="qbb-sub">Documentos del registro en los que le toca actuar a tu área y nivel. Nadie aprueba lo que creó.</p></div>' +
        '<button type="button" class="qbb-b" data-recargar="1">Actualizar</button></div>' +
        '<div class="qbb-lista">' + (pend.length ? pend.map(function (d) { return tarjeta(d, false); }).join('') : '<div class="qbb-vacio">No tienes documentos pendientes. Cuando un acta, informe o contrato llegue a tu área, aparecerá aquí.</div>') + '</div>' +
        (obs.length ? '<div><h3>Tus documentos observados</h3><p class="qbb-sub">Tienen observaciones de quien los revisó o aprobó.</p></div><div class="qbb-lista">' + obs.map(function (d) { return tarjeta(d, true); }).join('') + '</div>' : '') +
        '</div>';
      enlazar(el, op);
    }).catch(function (e) {
      el.innerHTML = '<div class="qbb"><div class="qbb-vacio"><p class="qbb-err">' + esc(e.message) + '</p><p style="margin-top:10px"><button type="button" class="qbb-b" data-recargar="1">Reintentar</button></p></div></div>';
      enlazar(el, op);
    });
  }

  /* Ventana flotante con el contenido del documento */
  function abrirModal(card, op, origen) {
    var cod = card.dataset.cod;
    var tit = (card.querySelector('.qbb-tit') || {}).textContent || '';
    var principal = card.querySelector('[data-accion]'), observar = card.querySelector('[data-pedir="OBSERVA"]');
    var velo = document.createElement('div');
    velo.className = 'qbb qbb-velo';
    velo.innerHTML = '<div class="qbb-modal" role="dialog" aria-modal="true" aria-labelledby="qbb-mt">' +
      '<div class="qbb-modal-cab"><div style="min-width:0"><span class="qbb-cod">' + esc(cod) + '</span><h3 id="qbb-mt" style="margin-top:2px;overflow-wrap:anywhere">' + esc(tit) + '</h3></div>' +
      '<button type="button" class="qbb-x" aria-label="Cerrar">&times;</button></div>' +
      '<div class="qbb-modal-cuerpo"><p class="qbb-meta">Cargando contenido…</p></div>' +
      '<div class="qbb-modal-pie"><button type="button" class="qbb-b" data-cerrar="1">Cerrar</button>' +
      (observar ? '<button type="button" class="qbb-b" data-m="obs">Observar</button>' : '') +
      (principal ? '<button type="button" class="qbb-b pri" data-m="ok">' + esc(principal.textContent) + '</button>' : '') + '</div></div>';
    document.body.appendChild(velo);
    var desbordeAntes = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    var cuerpo = velo.querySelector('.qbb-modal-cuerpo');
    var cerrar = function () {
      document.removeEventListener('keydown', tecla, true);
      document.body.style.overflow = desbordeAntes;
      velo.remove();
      if (origen && origen.focus) origen.focus();
    };
    var tecla = function (e) { if (e.key === 'Escape') { e.stopPropagation(); cerrar(); } };
    document.addEventListener('keydown', tecla, true);
    velo.addEventListener('mousedown', function (e) { if (e.target === velo) cerrar(); });
    velo.querySelector('.qbb-x').addEventListener('click', cerrar);
    velo.querySelector('[data-cerrar]').addEventListener('click', cerrar);
    var bOk = velo.querySelector('[data-m="ok"]'), bObs = velo.querySelector('[data-m="obs"]');
    if (bOk) bOk.addEventListener('click', function () { cerrar(); principal.click(); });
    if (bObs) bObs.addEventListener('click', function () { cerrar(); observar.click(); });
    velo.querySelector('.qbb-x').focus();
    pedir(op, '/' + encodeURIComponent(cod) + '/contenido').then(function (j) { cuerpo.innerHTML = detalle(j.data || {}); })
      .catch(function (e) { cuerpo.innerHTML = '<p class="qbb-err">' + esc(e.message) + '</p>'; });
  }

  function enlazar(el, op) {
    el.querySelectorAll('[data-recargar]').forEach(function (b) { b.addEventListener('click', function () { render(el, op); }); });
    el.querySelectorAll('.qbb-doc[data-cod]').forEach(function (card) {
      var cod = card.dataset.cod, msg = card.querySelector('.qbb-msg'), mot = card.querySelector('.qbb-motivo');
      var ocupado = function (si) { card.querySelectorAll('button').forEach(function (b) { b.disabled = si; }); };
      var actuar = function (accion, comentario) {
        ocupado(true); msg.innerHTML = '';
        pedir(op, '/' + encodeURIComponent(cod) + '/ruta', { accion: accion, comentario: comentario || undefined }).then(function (j) {
          var d = j.data || {};
          msg.innerHTML = '<p class="qbb-okm">' + esc(HECHO[accion] || accion) + ' · ' + esc(cod) + ' quedó ' + esc(String(d.estado || '').toLowerCase()) + '.</p>';
          card.querySelectorAll('.qbb-acc, .qbb-motivo').forEach(function (x) { x.hidden = true; });
          setTimeout(function () { render(el, op); }, 1800);
        }).catch(function (e) { msg.innerHTML = '<p class="qbb-err">' + esc(e.message) + '</p>'; ocupado(false); });
      };
      card.querySelectorAll('[data-accion]').forEach(function (b) { b.addEventListener('click', function () { actuar(b.dataset.accion); }); });
      card.querySelectorAll('[data-pedir]').forEach(function (b) {
        b.addEventListener('click', function () {
          var a = b.dataset.pedir;
          mot.hidden = false;
          mot.innerHTML = '<label style="display:grid;gap:6px"><b style="font-size:13px">' + (a === 'OBSERVA' ? 'Observación para quien lo creó' : 'Motivo del rechazo') + '</b><textarea id="qbb-m-' + esc(cod) + '"></textarea></label>' +
            '<div class="qbb-acc" style="margin-top:8px"><button type="button" class="qbb-b ' + (a === 'OBSERVA' ? 'pri' : 'mal') + '" data-confirmar="1">' + (a === 'OBSERVA' ? 'Enviar observación' : 'Rechazar documento') + '</button><button type="button" class="qbb-b" data-cancelar="1">Cancelar</button></div>';
          var ta = mot.querySelector('textarea'); ta.focus();
          mot.querySelector('[data-cancelar]').addEventListener('click', function () { mot.hidden = true; mot.innerHTML = ''; });
          mot.querySelector('[data-confirmar]').addEventListener('click', function () {
            if (!ta.value.trim()) { msg.innerHTML = '<p class="qbb-err">' + (a === 'OBSERVA' ? 'Escribe la observación.' : 'Escribe el motivo del rechazo.') + '</p>'; ta.focus(); return; }
            actuar(a, ta.value.trim());
          });
        });
      });
      var ver = card.querySelector('[data-ver]');
      if (ver) ver.addEventListener('click', function () { abrirModal(card, op, ver); });
    });
  }

  window.qbBandeja = { render: render };
  try { document.dispatchEvent(new CustomEvent('qb-bandeja-lista')); } catch (e) { /* navegadores antiguos */ }
})();
