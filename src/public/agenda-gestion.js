/* ============================================================
   Gestión de actividades de la agenda — componente compartido.
     <script src="…/api/public/agenda-gestion.js" data-token="ocm_token" defer></script>
   window.qbAgenda.abrir(meetingId, { onCambio })  → ventana «Gestionar actividad»
   window.qbAgenda.pendientes(contenedor, { onCambio }) → franja de pendientes de Mi agenda
   Solo los participantes de la actividad ven los botones de acción; el servidor
   vuelve a validar todo (no confía en esta interfaz).
   ============================================================ */
(function () {
  'use strict';
  if (window.qbAgenda) return;
  var yo = document.currentScript;
  var SRC = (yo && yo.src) || '';
  var API = SRC.replace(/\/api\/public\/agenda-gestion\.js.*$/, '') || 'https://api-qubira.onrender.com';
  var CLAVES = String((yo && yo.getAttribute('data-token')) || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  function token() {
    var i, t;
    for (i = 0; i < CLAVES.length; i++) { t = localStorage.getItem(CLAVES[i]); if (t) return t; }
    for (i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (/(^|_)token$/.test(k)) { t = localStorage.getItem(k); if (t && t.length > 20) return t; } }
    return null;
  }
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fh = function (d) { return d ? String(d).slice(0, 10).split('-').reverse().join('/') : ''; };
  var hh = function (t) { return String(t || '').slice(0, 5); };
  var fLarga = function (d) { return new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' }); };
  var cuando = function (f) { return f ? new Date(f).toLocaleString('es-PE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; };
  function pedir(metodo, ruta, cuerpo) {
    return fetch(API + '/api/calendar' + ruta, {
      method: metodo, cache: 'no-store',
      headers: Object.assign({ Authorization: 'Bearer ' + token() }, cuerpo ? { 'Content-Type': 'application/json' } : {}),
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || 'Error del servidor'); e.data = j; e.status = r.status; throw e; } return j; }); });
  }

  var ASIS = { asistio: ['Asistió', 'ok'], tardanza: ['Tardanza', 'warn'], no_asistio: ['No asistió', 'no'], justificada: ['Justificada', 'info'] };
  var RSVP = { confirmado: ['Confirmó', 'ok'], declinado: ['No asistirá', 'no'] };
  var REP = { pendiente: ['Esperando respuestas', 'warn'], aprobada: ['Aplicada', 'ok'], rechazada: ['Rechazada', 'no'], retirada: ['Retirada', 'gris'], vencida: ['Vencida', 'gris'], conflicto: ['Sin aplicar (cruce de horario)', 'no'] };
  var MOTIVOS_NO = ['Falta de quórum', 'Imprevisto del organizador', 'Problema técnico / de conexión', 'Se cruzó con una actividad prioritaria', 'Se resolvió por otro medio', 'Otro'];
  var ACCION = {
    invitacion_enviada: 'agendó y pidió confirmación a los participantes', asistencia_confirmada: 'confirmó su asistencia', asistencia_declinada: 'declinó su asistencia', asistencia_corregida: 'corrigió su asistencia',
    reprogramacion_propuesta: 'propuso reprogramar', reprogramacion_aceptada: 'aceptó la reprogramación', reprogramacion_rechazada: 'rechazó la reprogramación',
    reprogramacion_retirada: 'retiró su propuesta', reprogramada: 'reprogramación aplicada (todos aceptaron)', reprogramacion_conflicto: 'reprogramación sin aplicar por cruce de horario',
    cerrada_realizada: 'cerró la actividad: se realizó', cerrada_no_realizada: 'cerró la actividad: no se realizó', cancelada: 'canceló la actividad', eliminada: 'eliminó la actividad',
  };
  var bd = function (par) { return '<span class="qag-bd ' + par[1] + '">' + esc(par[0]) + '</span>'; };

  var CSS = [
    '.qag-fondo{position:fixed;inset:0;background:rgba(17,24,39,.55);z-index:10000;display:flex;align-items:flex-start;justify-content:center;padding:32px 14px;overflow-y:auto;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111827}',
    '.qag-m{background:#fff;border-radius:16px;width:100%;max-width:700px;box-shadow:0 20px 50px -10px rgba(0,0,0,.35)}',
    '.qag-m header{display:flex;justify-content:space-between;gap:10px;padding:16px 20px;border-bottom:1px solid #e5e7eb}.qag-m header small{display:block;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.03em}.qag-m header h3{font-size:16.5px;margin:2px 0 0}',
    '.qag-x{border:0;background:none;font-size:22px;line-height:1;color:#6b7280;cursor:pointer}.qag-c{padding:16px 20px;max-height:72vh;overflow-y:auto}',
    '.qag-s{border:1px solid #e5e7eb;border-radius:12px;padding:12px 14px;margin-bottom:12px}.qag-s h4{font-size:12px;text-transform:uppercase;color:#6b7280;letter-spacing:.04em;margin:0 0 8px}',
    '.qag-bd{display:inline-flex;align-items:center;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#f3f4f6;color:#4b5563;white-space:nowrap}',
    '.qag-bd.ok{background:#ecfdf5;color:#047857}.qag-bd.no{background:#fef2f2;color:#b91c1c}.qag-bd.warn{background:#fffbeb;color:#b45309}.qag-bd.info{background:#eff6ff;color:#1d4ed8}.qag-bd.gris{background:#f3f4f6;color:#6b7280}',
    '.qag-b{border:1px solid #d1d5db;background:#fff;border-radius:9px;padding:8px 12px;font:600 13px system-ui,sans-serif;cursor:pointer;color:#111827}.qag-b:hover{border-color:#9ca3af}.qag-b:disabled{opacity:.55;cursor:wait}',
    '.qag-b.ok{background:#059669;border-color:#059669;color:#fff}.qag-b.no{background:#fff;border-color:#fca5a5;color:#b91c1c}.qag-b.pri{background:#4f46e5;border-color:#4f46e5;color:#fff}.qag-b.warn{background:#fff;border-color:#fcd34d;color:#92400e}',
    '.qag-fila{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.qag-muted{color:#6b7280;font-size:12.5px}',
    '.qag-t{width:100%;border-collapse:collapse;font-size:13px}.qag-t td,.qag-t th{padding:7px 6px;border-bottom:1px solid #f3f4f6;text-align:left;vertical-align:top}.qag-t th{font-size:11px;color:#6b7280;text-transform:uppercase}',
    '.qag-f label{display:block;font-size:12px;font-weight:600;color:#374151;margin:8px 0 4px}.qag-f input,.qag-f select,.qag-f textarea{width:100%;box-sizing:border-box;border:1px solid #d1d5db;border-radius:9px;padding:8px 10px;font:inherit;font-size:13px;background:#fff;color:#111827}',
    '.qag-f .g3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.qag-t select{padding:5px 6px;border:1px solid #d1d5db;border-radius:7px;font:inherit;font-size:12.5px}.qag-t input{width:100%;box-sizing:border-box;padding:5px 6px;border:1px solid #d1d5db;border-radius:7px;font:inherit;font-size:12.5px}',
    '.qag-aviso{border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:10px}.qag-aviso.warn{background:#fffbeb;border:1px solid #fde68a;color:#92400e}.qag-aviso.info{background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a}.qag-aviso.no{background:#fef2f2;border:1px solid #fecaca;color:#991b1b}.qag-aviso.ok{background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46}',
    '.qag-err{color:#b91c1c;font-size:12.5px;margin-top:6px}.qag-bit{font-size:12.5px;padding:6px 0;border-bottom:1px dashed #eef0f3}.qag-bit i{color:#9ca3af;font-style:normal;font-size:11.5px}',
    '.qag-m details summary{cursor:pointer;font-size:12px;text-transform:uppercase;color:#6b7280;font-weight:700;letter-spacing:.04em}',
    '.qag-pend{border:1px solid #e2e8f0;background:#fff;border-radius:16px;margin-bottom:16px;font:14px/1.45 system-ui,sans-serif;color:#172033;overflow:hidden}',
    '.qag-pend h3{margin:0;padding:14px 18px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:16px}.qag-pend section{padding:12px 18px}.qag-pend section+section{border-top:1px solid #e2e8f0}',
    '.qag-pend h4{display:flex;align-items:center;gap:8px;margin:0 0 4px;font-size:13px}.qag-pend ul{margin:0;padding:0;list-style:none}',
    '.qag-pend li{display:flex;gap:8px 16px;align-items:center;justify-content:space-between;padding:8px 0}.qag-pend li+li,.qag-pend details{border-top:1px solid #edf0f5}',
    '.qag-pend-item{min-width:0;overflow-wrap:anywhere}.qag-pend-item small{display:block;color:#526077;font-size:12px}.qag-pend-actions{display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0}',
    '.qag-pend .qag-b{white-space:nowrap;padding:6px 10px;font-size:12px}.qag-pend .qag-b.ok{background:#047857;border-color:#047857}.qag-pend button:focus-visible,.qag-pend summary:focus-visible{outline:2px solid #4f46e5;outline-offset:2px}',
    '.qag-pend summary{padding:8px 0 2px;cursor:pointer;color:#4338ca;font-weight:600;font-size:12px}.qag-pend>.qag-aviso{margin:12px 18px}',
    '.qag-pend-vacio{margin:0;padding:14px 18px;color:#526077;font-size:13px}',
    '@media (max-width:620px){.qag-pend li{align-items:flex-start;flex-direction:column}.qag-pend section,.qag-pend h3{padding-inline:12px}}',
    '@media (max-width:620px){.qag-f .g3{grid-template-columns:1fr}.qag-t .oc{display:none}}',
  ].join('');
  function css() { if (document.getElementById('qag-css')) return; var s = document.createElement('style'); s.id = 'qag-css'; s.textContent = CSS; document.head.appendChild(s); }

  var st = { id: null, d: null, vista: 'inicio', opc: {}, err: '' };

  function cerrar() { var f = document.getElementById('qag-fondo'); if (f) f.remove(); document.removeEventListener('keydown', teclaEsc); }
  function teclaEsc(e) { if (e.key === 'Escape') cerrar(); }

  function abrir(id, opc) {
    css(); cerrar(); st = { id: id, d: null, vista: 'inicio', opc: opc || {}, err: '' };
    var f = document.createElement('div'); f.className = 'qag-fondo'; f.id = 'qag-fondo';
    f.innerHTML = '<div class="qag-m" role="dialog" aria-modal="true" aria-labelledby="qag-tit"><header><div><small>Gestión de la actividad</small><h3 id="qag-tit">Cargando…</h3></div><button type="button" class="qag-x" data-a="cerrar" aria-label="Cerrar">×</button></header><div class="qag-c" id="qag-c"><p class="qag-muted">Cargando…</p></div></div>';
    f.addEventListener('click', function (e) { if (e.target === f) return cerrar(); var b = e.target.closest('[data-a]'); if (b) accion(b.dataset.a, b); });
    document.addEventListener('keydown', teclaEsc);
    document.body.appendChild(f);
    return cargar(opc && opc.vista);
  }
  function cargar(vista) {
    var actual = st;
    return pedir('GET', '/meetings/' + encodeURIComponent(actual.id) + '/gestion').then(function (d) {
      if (st !== actual) return;
      st.d = d;
      if (vista === 'declinar' && d.puede.rsvp && d.mi && d.mi.rsvp !== 'declinado') st.vista = vista;
      pintar();
    }).catch(function (e) {
      if (st !== actual) return;
      var c = document.getElementById('qag-c'); if (c) c.innerHTML = '<div class="qag-aviso no">' + esc(e.message) + '</div>';
      var t = document.getElementById('qag-tit'); if (t) t.textContent = 'No disponible';
    });
  }
  function cambio(opc) { if (typeof opc.onCambio === 'function') { try { opc.onCambio(); } catch (e) { /* vista externa */ } } if (window.qbNotif && window.qbNotif.recargar) window.qbNotif.recargar(); }

  function estadoGeneral(d) {
    if (d.status === 'cancelled') return bd(['Cancelada', 'no']);
    if (d.resultado === 'realizada') return bd(['Se realizó', 'ok']);
    if (d.resultado === 'no_realizada') return bd(['No se realizó', 'no']);
    if (d.termino) return bd(['Pendiente de cierre', 'warn']);
    if (d.empezo) return bd(['En curso', 'info']);
    return bd(['Programada', 'gris']);
  }
  function lugarHtml(d) {
    var v = d.modality === 'virtual';
    if (d.location) {
      var href = v ? (/^https?:\/\//i.test(d.location) ? d.location : 'https://' + d.location) : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(d.location);
      return '<div class="qag-aviso ok" style="margin-bottom:10px">' + (v ? '🎥 <b>Link de la reunión:</b> ' : '📍 <b>Dirección:</b> ') + '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(d.location) + '</a></div>';
    }
    if (d.location_oculto) return '<div class="qag-aviso warn" style="margin-bottom:10px">🔒 ' + (v ? 'El link de la reunión' : 'La dirección') + ' se muestra cuando confirmes tu asistencia.' + (d.puede && d.puede.rsvp ? ' <button type="button" class="qag-b ok" data-a="confirmar" style="margin-left:6px">✓ Confirmo asistencia</button>' : '') + '</div>';
    return '<div class="qag-muted" style="margin-bottom:10px">' + (v ? 'Virtual · sin link registrado' : 'Presencial · sin dirección registrada') + '</div>';
  }
  function filaParticipante(p, d) {
    var asis = p.asistencia ? bd(ASIS[p.asistencia] || [p.asistencia, 'gris']) : (d.resultado === 'realizada' ? bd(['Sin registro', 'gris']) : '—');
    var rs = p.tipo === 'external' ? '<span class="qag-muted">Externo</span>' : (p.rsvp ? bd(RSVP[p.rsvp]) : '<span class="qag-muted">Sin respuesta</span>');
    var nota = [p.rsvp === 'declinado' && p.rsvp_motivo ? 'Motivo: ' + p.rsvp_motivo : '', p.asistencia_nota ? 'Nota: ' + p.asistencia_nota : ''].filter(Boolean).join(' · ');
    return '<tr><td><b>' + esc(p.nombre || '—') + '</b>' + (String(p.user_id) === String(d.yo_id) ? ' <span class="qag-muted">(tú)</span>' : '') + (p.externo ? ' <span class="qag-muted">(' + esc(p.externo) + ')</span>' : '') + (nota ? '<div class="qag-muted">' + esc(nota) + '</div>' : '') + '</td><td>' + rs + '</td><td>' + asis + '</td></tr>';
  }
  function bloquePropuesta(d) {
    var p = d.propuesta; if (!p) return '';
    var votos = p.votos.map(function (v) { return '<li>' + (v.voto === 'acepta' ? '✅' : '❌') + ' ' + esc(v.nombre) + (v.motivo ? ' — <span class="qag-muted">' + esc(v.motivo) + '</span>' : '') + '</li>'; }).join('')
      + (p.faltan || []).map(function (f) { return '<li>⏳ ' + esc(f.nombre) + ' <span class="qag-muted">— falta responder</span></li>'; }).join('');
    var botones = '';
    if (d.puede.votar) botones += '<button type="button" class="qag-b ok" data-a="aceptar">Acepto la nueva fecha</button><button type="button" class="qag-b no" data-a="v-rechazar">No puedo</button>';
    if (d.puede.retirar) botones += '<button type="button" class="qag-b" data-a="retirar">Retirar mi propuesta</button>';
    return '<div class="qag-aviso warn"><b>Propuesta de reprogramación</b> — ' + esc(p.propuesto_por_nombre || '') + ' propone pasarla del ' + fh(p.fecha_anterior) + ' ' + hh(p.inicio_anterior) + ' al <b>' + esc(fLarga(p.fecha)) + ' ' + hh(p.inicio) + '–' + hh(p.fin) + '</b>.<br>Motivo: ' + esc(p.motivo)
      + '<div style="margin-top:6px">Se aplica solo cuando los ' + p.total_votantes + ' participantes convocados aceptan:</div><ul style="margin:4px 0 0 18px;padding:0">' + votos + '</ul>'
      + (botones ? '<div class="qag-fila" style="margin-top:10px">' + botones + '</div>' : '')
      + (st.vista === 'v-rechazar' ? '<div class="qag-f"><label>¿Por qué no puedes en esa fecha? *</label><input id="qag-motivo" maxlength="300" placeholder="Ej.: tengo otra actividad, estoy de viaje…"><div class="qag-fila" style="margin-top:8px"><button type="button" class="qag-b no" data-a="rechazar">Enviar rechazo</button><button type="button" class="qag-b" data-a="volver">Volver</button></div></div>' : '')
      + '</div>';
  }
  function formularios(d) {
    var hoyLima = new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 10);
    var dur = (function () { var a = hh(d.start_time).split(':'), b = hh(d.end_time).split(':'); return (+b[0] * 60 + +b[1]) - (+a[0] * 60 + +a[1]); })();
    if (st.vista === 'declinar') return '<div class="qag-s qag-f"><h4>No podré asistir</h4><p class="qag-muted">Tu ausencia queda registrada como justificada. La actividad <b>no se cancela</b>: sigue para los demás participantes.</p><label>Motivo *</label><input id="qag-motivo" maxlength="300" placeholder="Ej.: comisión de servicio, descanso médico…"><div class="qag-fila" style="margin-top:10px"><button type="button" class="qag-b no" data-a="declinar">Registrar que no asistiré</button><button type="button" class="qag-b" data-a="volver">Volver</button></div></div>';
    if (st.vista === 'postergar') {
      var n = d.participantes.filter(function (p) { return p.tipo === 'internal' && p.rsvp !== 'declinado'; }).length;
      return '<div class="qag-s qag-f"><h4>Postergar actividad</h4>'
        + (n > 1 ? '<div class="qag-aviso info">Son ' + n + ' participantes convocados: la nueva fecha se aplica <b>solo cuando todos acepten</b>. A cada uno le llegará una alerta. Si alguien la rechaza, se mantiene la fecha actual.</div>' : '<div class="qag-aviso info">Eres el único participante convocado: el cambio se aplica al instante.</div>')
        + '<div class="g3"><div><label>Nueva fecha *</label><input type="date" id="qag-fecha" min="' + hoyLima + '"></div><div><label>Inicio *</label><input type="time" id="qag-ini" value="' + hh(d.start_time) + '"></div><div><label>Fin *</label><input type="time" id="qag-fin" value="' + hh(d.end_time) + '" data-dur="' + dur + '"></div></div>'
        + '<label>Motivo de la postergación *</label><input id="qag-motivo" maxlength="300" placeholder="Ej.: se cruza con la auditoría, falta información…">'
        + '<div class="qag-fila" style="margin-top:10px"><button type="button" class="qag-b pri" data-a="proponer">' + (n > 1 ? 'Enviar propuesta a los participantes' : 'Postergar') + '</button><button type="button" class="qag-b" data-a="volver">Volver</button></div></div>';
    }
    if (st.vista === 'realizada') {
      var filas = d.participantes.map(function (p) {
        var def = p.rsvp === 'declinado' ? 'justificada' : (String(p.user_id) === String(d.yo_id) ? 'asistio' : (p.tipo === 'external' ? 'asistio' : ''));
        var ops = '<option value="">— Elegir —</option>' + Object.keys(ASIS).map(function (k) { return '<option value="' + k + '"' + (k === def ? ' selected' : '') + '>' + ASIS[k][0] + '</option>'; }).join('');
        return '<tr><td><b>' + esc(p.nombre || '—') + '</b>' + (p.tipo === 'external' ? ' <span class="qag-muted">(externo)</span>' : '') + (p.rsvp === 'declinado' ? '<div class="qag-muted">Había declinado: ' + esc(p.rsvp_motivo || '') + '</div>' : '') + '</td><td><select data-asis="' + esc(p.id) + '" aria-label="Asistencia de ' + esc(p.nombre || '') + '">' + ops + '</select></td><td class="oc"><input data-nota="' + esc(p.id) + '" maxlength="300" placeholder="Observación (opcional)"></td></tr>';
      }).join('');
      return '<div class="qag-s qag-f"><h4>Se realizó — registrar asistencia</h4><p class="qag-muted">Marca a cada participante. Esto queda como bitácora de asistencia; cada persona podrá corregir solo la suya hasta 7 días después, con una nota.</p><table class="qag-t"><thead><tr><th>Participante</th><th>Asistencia</th><th class="oc">Observación</th></tr></thead><tbody>' + filas + '</tbody></table>'
        + '<label>Acuerdos u observaciones de la actividad (opcional)</label><textarea id="qag-motivo" rows="2" maxlength="1000"></textarea>'
        + '<div class="qag-fila" style="margin-top:10px"><button type="button" class="qag-b ok" data-a="cerrar-ok">Guardar: se realizó</button><button type="button" class="qag-b" data-a="volver">Volver</button></div></div>';
    }
    if (st.vista === 'no') return '<div class="qag-s qag-f"><h4>No se realizó</h4><label>Causa *</label><select id="qag-causa">' + MOTIVOS_NO.map(function (m) { return '<option>' + esc(m) + '</option>'; }).join('') + '</select><label>Detalle *</label><input id="qag-motivo" maxlength="600" placeholder="Explica brevemente qué pasó"><p class="qag-muted" style="margin-top:6px">Si se hará en otra fecha, mejor usa «Postergar» para que todos acepten el nuevo horario.</p><div class="qag-fila" style="margin-top:10px"><button type="button" class="qag-b no" data-a="cerrar-no">Guardar: no se realizó</button><button type="button" class="qag-b" data-a="volver">Volver</button></div></div>';
    if (st.vista === 'corregir') {
      var mi = d.mi || {};
      return '<div class="qag-s qag-f"><h4>Corregir mi asistencia</h4><label>Mi asistencia real *</label><select id="qag-estado">' + Object.keys(ASIS).map(function (k) { return '<option value="' + k + '"' + (k === mi.asistencia ? ' selected' : '') + '>' + ASIS[k][0] + '</option>'; }).join('') + '</select><label>Explica la corrección *</label><input id="qag-motivo" maxlength="300"><div class="qag-fila" style="margin-top:10px"><button type="button" class="qag-b pri" data-a="corregir">Guardar corrección</button><button type="button" class="qag-b" data-a="volver">Volver</button></div></div>';
    }
    return '';
  }
  function pintar() {
    var d = st.d, c = document.getElementById('qag-c'); if (!c || !d) return;
    document.getElementById('qag-tit').textContent = d.title;
    var p = d.puede || {}, mi = d.mi;
    var cab = '<div class="qag-fila" style="margin-bottom:10px">' + estadoGeneral(d) + '<span>' + esc(fLarga(d.fecha)) + ' · ' + hh(d.start_time) + '–' + hh(d.end_time) + '</span>'
      + '</div>' + lugarHtml(d) + '<div>'
      + (d.reprogramaciones ? bd(['Reprogramada ' + d.reprogramaciones + (d.reprogramaciones > 1 ? ' veces' : ' vez') + ' · original ' + fh(d.fecha_original) + ' ' + hh(d.inicio_original), d.reprogramaciones > 2 ? 'no' : 'warn']) : '') + '</div>';
    var res = '';
    if (d.resultado) res = '<div class="qag-aviso ' + (d.resultado === 'realizada' ? 'ok' : 'no') + '"><b>' + (d.resultado === 'realizada' ? 'Se realizó' : 'No se realizó') + '</b> — registrado por ' + esc(d.resultado_por_nombre || '—') + ' el ' + esc(cuando(d.resultado_en)) + (d.resultado_motivo ? '<br>' + esc(d.resultado_motivo) : '') + '</div>';
    var sinParte = !d.soy_participante ? '<div class="qag-aviso info">Solo las personas que participan en esta actividad pueden confirmar asistencia, cerrarla o postergarla. Tú puedes ver su registro.</div>' : '';
    var acciones = '';
    if (d.soy_participante && st.vista !== 'v-rechazar') {
      var bs = '';
      if (p.rsvp) {
        bs += mi.rsvp === 'confirmado' ? bd(['Confirmaste tu asistencia', 'ok']) : '<button type="button" class="qag-b ok" data-a="confirmar">✓ Confirmo asistencia</button>';
        if (mi.rsvp !== 'declinado') bs += '<button type="button" class="qag-b no" data-a="v-declinar">No podré asistir</button>';
      }
      if (mi && mi.rsvp === 'declinado' && d.status !== 'cancelled' && !d.resultado) bs += bd(['Declinaste: ' + (mi.rsvp_motivo || ''), 'no']) + (p.rsvp ? '<button type="button" class="qag-b ok" data-a="confirmar">Ahora sí podré asistir</button>' : '');
      if (p.cerrar) bs += '<button type="button" class="qag-b ok" data-a="v-realizada">✓ Se realizó</button><button type="button" class="qag-b no" data-a="v-no">✗ No se realizó</button>';
      if (p.postergar) bs += '<button type="button" class="qag-b warn" data-a="v-postergar">⏭ Postergar</button>';
      if (p.corregir_asistencia) bs += '<button type="button" class="qag-b" data-a="v-corregir">Corregir mi asistencia</button>';
      if (bs && st.vista === 'inicio') acciones = '<div class="qag-s"><h4>Mis acciones</h4>' + (d.termino && !d.resultado && d.status !== 'cancelled' ? '<p class="qag-muted" style="margin:0 0 8px">La hora ya pasó: indica si la actividad se realizó o no para cerrar el registro.</p>' : '') + '<div class="qag-fila">' + bs + '</div></div>';
    }
    var tabla = '<div class="qag-s"><h4>Participantes y asistencia</h4><table class="qag-t"><thead><tr><th>Participante</th><th>Confirmación</th><th>Asistencia</th></tr></thead><tbody>' + d.participantes.map(function (x) { return filaParticipante(x, d); }).join('') + '</tbody></table></div>';
    var hist = d.historial.length ? '<details class="qag-s"><summary>Reprogramaciones (' + d.historial.length + ')</summary>' + d.historial.map(function (r) {
      return '<div class="qag-bit">' + bd(REP[r.estado] || [r.estado, 'gris']) + ' Del ' + fh(r.fecha_anterior) + ' ' + hh(r.inicio_anterior) + ' al ' + fh(r.fecha) + ' ' + hh(r.inicio) + ' · propuso ' + esc(r.propuesto_por_nombre || '—') + ' · ' + esc(r.motivo) + ' <i>' + esc(cuando(r.creado)) + '</i>'
        + (r.votos.filter(function (v) { return v.voto === 'rechaza'; }).map(function (v) { return '<div class="qag-muted">❌ ' + esc(v.nombre) + ': ' + esc(v.motivo || '') + '</div>'; }).join('')) + '</div>';
    }).join('') + '</details>' : '';
    var bit = '<details class="qag-s"' + (d.bitacora.length && !d.soy_participante ? ' open' : '') + '><summary>Bitácora (' + d.bitacora.length + ')</summary>' + (d.bitacora.length ? d.bitacora.map(function (b) {
      var det = b.detalle || {}, extra = [det.de && det.a ? det.de + ' → ' + det.a : '', det.propuesta ? 'propuesta ' + det.propuesta : '', det.antes !== undefined && det.despues ? (det.antes || 'sin registro') + ' → ' + det.despues : '', det.motivo || det.nota || ''].filter(Boolean).join(' · ');
      return '<div class="qag-bit"><b>' + esc(b.nombre || 'Sistema') + '</b> ' + esc(ACCION[b.accion] || b.accion) + (extra ? ' — ' + esc(extra) : '') + ' <i>' + esc(cuando(b.creado)) + '</i></div>';
    }).join('') : '<p class="qag-muted">Sin movimientos todavía.</p>') + '</details>';
    c.innerHTML = cab + res + sinParte + bloquePropuesta(d) + acciones + formularios(d) + (st.err ? '<div class="qag-aviso no">' + esc(st.err) + '</div>' : '') + tabla + hist + bit;
    var fin = document.getElementById('qag-fin'), ini = document.getElementById('qag-ini');
    if (fin && ini) ini.addEventListener('change', function () { var dur = +fin.dataset.dur || 60, a = ini.value.split(':'); if (a.length < 2) return; var t = +a[0] * 60 + +a[1] + dur; if (t < 1440) fin.value = String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); });
    var foco = c.querySelector('#qag-motivo, #qag-fecha'); if (foco && st.vista !== 'inicio' && st.vista !== 'realizada') foco.focus();
  }
  var val = function (id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; };
  function enviar(boton, metodo, ruta, cuerpo, okMsg) {
    var actual = st;
    if (actual.enviando) return;
    actual.enviando = true;
    if (boton) boton.disabled = true; st.err = '';
    return pedir(metodo, ruta, cuerpo).then(function (j) {
      cambio(actual.opc);
      if (okMsg) aviso(typeof okMsg === 'function' ? okMsg(j) : okMsg);
      if (st === actual) { st.vista = 'inicio'; return cargar(); }
    }).catch(function (e) {
      if (st !== actual) return;
      if (boton) boton.disabled = false;
      var error = document.querySelector('#qag-c [role="alert"]');
      if (!error) {
        error = document.createElement('div'); error.className = 'qag-aviso no'; error.setAttribute('role', 'alert');
        document.getElementById('qag-c')?.prepend(error);
      }
      error.textContent = e.message + (e.data && e.data.conflicts ? ' ' + e.data.conflicts.map(function (x) { return (x.user_name || 'Alguien') + ': ' + x.meeting_name + ' ' + hh(x.start_time) + '–' + hh(x.end_time); }).join('; ') : '');
    }).finally(function () {
      actual.enviando = false;
    });
  }
  function aviso(msg) {
    var t = document.createElement('div'); t.setAttribute('role', 'status'); t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#111827;color:#fff;padding:10px 16px;border-radius:10px;z-index:10001;font:600 13px system-ui,sans-serif;box-shadow:0 8px 20px rgba(0,0,0,.25)';
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 4200);
  }
  function accion(a, b) {
    var id = encodeURIComponent(st.id), d = st.d;
    if (a === 'cerrar') return cerrar();
    if (a === 'volver') { st.vista = 'inicio'; st.err = ''; return pintar(); }
    if (a.indexOf('v-') === 0) { st.vista = a.slice(2); st.err = ''; return pintar(); }
    if (a === 'confirmar') return enviar(b, 'POST', '/meetings/' + id + '/rsvp', { respuesta: 'confirmado' }, 'Asistencia confirmada');
    if (a === 'declinar') return enviar(b, 'POST', '/meetings/' + id + '/rsvp', { respuesta: 'declinado', motivo: val('qag-motivo') }, 'Registrado: no asistirás. La actividad sigue para los demás.');
    if (a === 'proponer') return enviar(b, 'POST', '/meetings/' + id + '/reprogramar', { fecha: val('qag-fecha'), inicio: val('qag-ini'), fin: val('qag-fin'), motivo: val('qag-motivo') },
      function (j) { return j.estado === 'aprobada' ? 'Actividad reprogramada' : 'Propuesta enviada: falta que acepten ' + (j.faltan || []).join(', '); });
    if (a === 'aceptar') return enviar(b, 'POST', '/reprogramaciones/' + d.propuesta.id + '/votar', { voto: 'acepta' },
      function (j) { return j.estado === 'aprobada' ? 'Todos aceptaron: actividad reprogramada' : j.estado === 'conflicto' ? 'No se pudo aplicar: hay un cruce de horario' : 'Aceptaste. Falta: ' + (j.faltan || []).join(', '); });
    if (a === 'rechazar') return enviar(b, 'POST', '/reprogramaciones/' + d.propuesta.id + '/votar', { voto: 'rechaza', motivo: val('qag-motivo') }, 'Rechazaste la propuesta; se mantiene la fecha actual');
    if (a === 'retirar') return enviar(b, 'POST', '/reprogramaciones/' + d.propuesta.id + '/retirar', null, 'Propuesta retirada');
    if (a === 'cerrar-no') { var causa = val('qag-causa'), det = val('qag-motivo'); return enviar(b, 'POST', '/meetings/' + id + '/resultado', { resultado: 'no_realizada', motivo: det.length < 5 ? det : causa + ': ' + det }, 'Registrado: no se realizó'); }
    if (a === 'cerrar-ok') {
      var lista = [], falta = null;
      document.querySelectorAll('#qag-c [data-asis]').forEach(function (s) {
        var p = d.participantes.find(function (x) { return String(x.id) === s.dataset.asis; });
        if (!s.value) { if (p && p.tipo === 'internal' && !falta) falta = p.nombre; return; }
        var n = document.querySelector('#qag-c [data-nota="' + s.dataset.asis + '"]');
        lista.push({ id: s.dataset.asis, estado: s.value, nota: n ? n.value.trim() : '' });
      });
      if (falta) { st.err = 'Falta marcar la asistencia de ' + falta + '.'; return pintar(); }
      return enviar(b, 'POST', '/meetings/' + id + '/resultado', { resultado: 'realizada', motivo: val('qag-motivo'), asistencia: lista }, 'Actividad cerrada y asistencia registrada');
    }
    if (a === 'corregir') return enviar(b, 'POST', '/meetings/' + id + '/asistencia', { estado: val('qag-estado'), nota: val('qag-motivo') }, 'Asistencia corregida');
  }

  function grupoPendientes(titulo, tipo, lista, abierto) {
    if (!lista.length) return '';
    var items = lista.map(function (x) {
      function boton(accion, texto, estilo) {
        return '<button type="button" class="qag-b ' + estilo + '" data-qag="' + esc(x.id) + '" data-qag-accion="' + accion + '">' + texto + '</button>';
      }
      var horario = fh(x.fecha) + ' · ' + hh(x.start_time) + '–' + hh(x.end_time);
      if (tipo === 'votar') horario += ' → ' + fh(x.nueva_fecha) + ' · ' + hh(x.nuevo_inicio) + '–' + hh(x.nuevo_fin);
      var botones = tipo === 'confirmar' ? boton('confirmar', 'Confirmar', 'ok') + boton('declinar', 'No asistiré', 'no')
        : tipo === 'votar' ? boton('gestionar', 'Responder', 'pri') : boton('gestionar', 'Cerrar actividad', 'warn');
      return '<li><div class="qag-pend-item"><strong>' + esc(x.title) + '</strong><small>' + esc(horario) + '</small></div>'
        + '<div class="qag-pend-actions">' + botones + boton('ver', 'Ver', '') + '</div></li>';
    });
    var visibles = 2;
    var resto = items.length - visibles;
    return '<section><h4>' + titulo + ' ' + bd([items.length, tipo === 'cerrar' ? 'warn' : 'info']) + '</h4>'
      + '<ul>' + items.slice(0, visibles).join('') + '</ul>'
      + (resto > 0 ? '<details data-qag-grupo="' + tipo + '"' + (abierto ? ' open' : '') + '><summary>Más actividades (' + resto + ')</summary><ul>' + items.slice(visibles).join('') + '</ul></details>' : '')
      + '</section>';
  }

  var confirmando = new Set();
  var consultasPendientes = new WeakMap();

  /* Panel «Pendientes de mi agenda» */
  function pendientes(cont, opc) {
    if (!cont) return Promise.resolve();
    css();
    var consulta = {};
    consultasPendientes.set(cont, consulta);
    return pedir('GET', '/agenda/pendientes').then(function (j) {
      if (consultasPendientes.get(cont) !== consulta) return;
      var abiertos = Array.from(cont.querySelectorAll('details[open]'), function (d) { return d.dataset.qagGrupo; });
      var posicion = cont.scrollTop;
      var grupos = grupoPendientes('Reprogramaciones por responder', 'votar', j.votar, abiertos.includes('votar'))
        + grupoPendientes('Asistencia por confirmar', 'confirmar', j.confirmar, abiertos.includes('confirmar'))
        + grupoPendientes('Actividades por cerrar', 'cerrar', j.cerrar, abiertos.includes('cerrar'));
      cont.hidden = false;
      cont.innerHTML = '<div class="qag-pend"><h3>Pendientes de mi agenda</h3>' + (grupos || '<p class="qag-pend-vacio" role="status">Estás al día. No tienes pendientes.</p>') + '</div>';
      cont.scrollTop = posicion;
      function actualizar() {
        pendientes(cont, opc);
        if (opc && typeof opc.onCambio === 'function') opc.onCambio({ soloLista: true });
      }
      cont.onclick = function (e) {
        var b = e.target.closest('[data-qag]');
        if (!b || confirmando.has(b.dataset.qag)) return;
        var id = b.dataset.qag, accion = b.dataset.qagAccion;
        if (accion !== 'confirmar') return abrir(id, { vista: accion, onCambio: actualizar });
        var botones = b.closest('.qag-pend-actions').querySelectorAll('button');
        confirmando.add(id);
        botones.forEach(function (boton) { boton.disabled = true; });
        b.textContent = 'Confirmando…';
        pedir('POST', '/meetings/' + encodeURIComponent(id) + '/rsvp', { respuesta: 'confirmado' })
          .then(function () {
            b.textContent = 'Confirmado';
            aviso('Asistencia confirmada');
            cambio({ onCambio: actualizar });
          }).catch(function (error) {
            b.textContent = 'Confirmar';
            botones.forEach(function (boton) { boton.disabled = false; });
            aviso(error.message);
            if (error.status === 403 || error.status === 404 || error.status === 409) pendientes(cont, opc);
          }).finally(function () {
            confirmando.delete(id);
          });
      };
      return j;
    }).catch(function () {
      if (consultasPendientes.get(cont) !== consulta) return;
      cont.hidden = false;
      if (!cont.querySelector('.qag-pend')) cont.innerHTML = '<div class="qag-pend"><h3>Pendientes de mi agenda</h3></div>';
      if (cont.querySelector('.qag-reintentar')) return;
      var mensaje = document.createElement('div');
      mensaje.className = 'qag-aviso no qag-reintentar';
      mensaje.setAttribute('role', 'alert');
      mensaje.innerHTML = 'No se pudieron actualizar los pendientes. <button type="button" class="qag-b">Reintentar</button>';
      cont.querySelector('.qag-pend').append(mensaje);
      mensaje.querySelector('button').onclick = function () { pendientes(cont, opc); };
    });
  }

  window.qbAgenda = { abrir: abrir, pendientes: pendientes, version: 1 };
})();
