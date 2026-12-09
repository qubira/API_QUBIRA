/* ============================================================
   Campana de notificaciones de QUBIRA — componente compartido.
   Se monta sola en la esquina inferior derecha cuando hay sesión:
     <script src="…/api/public/notificaciones.js" data-token="dst_token" defer></script>
   data-token: clave(s) de localStorage con el token, separadas por coma.
   ============================================================ */
(function () {
  'use strict';
  var yo = document.currentScript;
  var SRC = (yo && yo.src) || '';
  var API = SRC.replace(/\/api\/public\/notificaciones\.js.*$/, '') || 'https://api-qubira.onrender.com';
  var CLAVES = String((yo && yo.getAttribute('data-token')) || 'token').split(',').map(function (s) { return s.trim(); });
  var token = function () { for (var i = 0; i < CLAVES.length; i++) { try { var t = localStorage.getItem(CLAVES[i]); if (t) return t; } catch (e) { /* sin almacenamiento */ } } return null; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var hace = function (f) { var m = Math.round((Date.now() - new Date(f)) / 60000); return m < 1 ? 'ahora' : m < 60 ? 'hace ' + m + ' min' : m < 1440 ? 'hace ' + Math.round(m / 60) + ' h' : new Date(f).toLocaleDateString('es-PE', { day: '2-digit', month: 'short' }); };
  var CSS = [
    '.qbn-btn{position:fixed;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(58px + env(safe-area-inset-bottom,0px));z-index:9998;width:46px;height:46px;border-radius:50%;border:0;background:#4f46e5;color:#fff;box-shadow:0 6px 18px rgba(0,0,0,.25);cursor:pointer;display:grid;place-items:center}',
    '.qbn-btn:focus-visible{outline:3px solid #a5b4fc;outline-offset:2px}.qbn-btn svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}',
    '.qbn-n{position:absolute;top:-3px;right:-3px;min-width:20px;height:20px;padding:0 5px;border-radius:999px;background:#dc2626;color:#fff;font:700 11px/20px system-ui,sans-serif;text-align:center}',
    '.qbn-pan{position:fixed;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(114px + env(safe-area-inset-bottom,0px));z-index:9999;width:min(380px,calc(100vw - 36px));max-height:min(70vh,560px);display:flex;flex-direction:column;background:#fff;color:#111827;border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.22);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}',
    '.qbn-pan[hidden]{display:none}.qbn-cab{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #e5e7eb}.qbn-cab b{font-size:15px}',
    '.qbn-cab button{border:0;background:none;color:#4f46e5;font-weight:600;cursor:pointer;font-size:12.5px}.qbn-lista{overflow:auto;padding:4px 0}',
    '.qbn-it{padding:10px 14px;border-bottom:1px solid #f3f4f6;display:grid;gap:2px;cursor:pointer}.qbn-it:hover{background:#f9fafb}.qbn-it.nueva{background:#eef2ff}',
    '.qbn-it b{font-size:13.5px}.qbn-it span{color:#4b5563;font-size:12.5px}.qbn-it i{color:#9ca3af;font-size:11.5px;font-style:normal}.qbn-vacio{padding:22px 14px;text-align:center;color:#6b7280}',
    '.qbn-pops{position:fixed;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(114px + env(safe-area-inset-bottom,0px));z-index:10002;display:flex;flex-direction:column;gap:8px;width:min(360px,calc(100vw - 28px))}',
    '.qbn-pop{background:#111827;color:#fff;border-left:5px solid #f59e0b;border-radius:12px;padding:12px 14px;box-shadow:0 12px 30px rgba(0,0,0,.35);display:grid;gap:4px;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;animation:qbnIn .25s ease-out}',
    '.qbn-pop b{font-size:14.5px}.qbn-pop span{color:#d1d5db;font-size:12.5px;word-break:break-word}.qbn-pop div{display:flex;gap:8px;margin-top:6px}',
    '.qbn-pop button{border:0;border-radius:8px;padding:6px 12px;font:600 12.5px system-ui,sans-serif;cursor:pointer;background:#374151;color:#fff}.qbn-pop button[data-ver]{background:#f59e0b;color:#111827}',
    '@keyframes qbnIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}@media (prefers-reduced-motion: reduce){.qbn-pop{animation:none}}',
    '@media (prefers-color-scheme: dark){.qbn-pan{background:#161b2e;color:#e8ebf5;border-color:#2a3150}.qbn-cab{border-color:#2a3150}.qbn-it{border-color:#20263d}.qbn-it:hover{background:#1c2238}.qbn-it.nueva{background:#262352}.qbn-it span{color:#9aa3bf}}',
    '.qbn-ses-btn{right:calc(126px + env(safe-area-inset-right,0px));background:#176077}.qbn-ses-btn:hover,.qbn-ses-btn[aria-expanded="true"]{background:#114958}',
    '.qbn-pan.qbn-ses{width:min(410px,calc(100vw - 28px));background:#f5f8fc;color:#172c49;border-color:#d8e4f2;box-shadow:0 16px 40px rgba(19,44,77,.2)}',
    '.qbn-ses .qbn-cab{align-items:flex-start;background:#fff;border-color:#d8e4f2;border-radius:14px 14px 0 0;padding:14px 16px}.qbn-ses-cab-titulo{display:flex;align-items:center;gap:9px}.qbn-ses .qbn-cab small{display:block;color:#526984;font-size:11px}.qbn-ses .qbn-cab button{color:#235597;width:30px;height:30px;border-radius:7px;background:#f0f5fb}',
    '.qbn-ses-icono{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:9px;background:#e8f2ff;color:#225c9c}.qbn-ses-icono svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}',
    '.qbn-ses-lista{display:grid;gap:8px;padding:12px 16px;overflow:auto}.qbn-ses-fila{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:9px;padding:10px;border:1px solid #dbe5ef;border-radius:10px;background:#fff}.qbn-ses-fila small{display:block;color:#526984;overflow-wrap:anywhere}.qbn-ses-fila b{display:block;overflow-wrap:anywhere}',
    '.qbn-ses-propia{border-color:#b9ded6;background:#f1faf8}.qbn-ses-propia .qbn-ses-icono{background:#def3ee;color:#12674f}.qbn-ses-etiqueta{background:#def7ec;color:#075a42;padding:3px 8px;border-radius:12px;font-weight:700;font-size:11px;white-space:nowrap}',
    '.qbn-ses-pie{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:12px 16px;border-top:1px solid #dbe5ef;background:#fff;border-radius:0 0 14px 14px}.qbn-ses-pie span{font-size:12px;color:#526984}.qbn-ses-pie span:empty{margin-left:auto}',
    '.qbn-ses-accion,.qbn-ses-sec{border:1px solid #e6a8b4;border-radius:7px;padding:6px 9px;background:#fff0f3;color:#97233c;font-weight:650;font-size:12px;cursor:pointer}.qbn-ses-accion:disabled{opacity:.6;cursor:default}.qbn-ses-accion:focus-visible,.qbn-ses-sec:focus-visible,.qbn-ses .qbn-cab button:focus-visible{outline:2px solid #2469d1;outline-offset:2px}',
    '.qbn-ses-confirmacion{padding:11px 12px;margin:0 16px 12px;background:#fff7f8;border:1px solid #e8bfca;border-left:3px solid #ad2947;border-radius:9px}.qbn-ses-confirmacion[hidden]{display:none}.qbn-ses-confirmacion strong{display:block;font-size:13px}.qbn-ses-confirmacion p{margin:3px 0 10px;font-size:12px;color:#526984}.qbn-ses-confirmacion div{display:flex;justify-content:flex-end;gap:6px}.qbn-ses-sec{border-color:#d8e4f2;background:#fff;color:#29486e}.qbn-ses-confirmacion .qbn-ses-accion{background:#a92543;border-color:#a92543;color:#fff}',
    '@media(max-width:370px){.qbn-ses-fila{grid-template-columns:auto minmax(0,1fr)}.qbn-ses-fila>.qbn-ses-accion,.qbn-ses-fila>.qbn-ses-etiqueta{grid-column:2;justify-self:start}}',
  ].join('');
  var btn, pan, datos = { sin_leer: 0, avisos: [] }, temporizador = null;
  var promCalendario;
  function calendario() {
    if (window.qbCalendario) return Promise.resolve(window.qbCalendario);
    if (!promCalendario) promCalendario = new Promise(function (resolve, reject) {
      var areas = { dst_token: 'DST', rrhh_token: 'RRHH', qs_token: 'SOPORTE', qc_token: 'COMERCIAL', qopp_token: 'OPP', qodacl_token: 'ODACL', ocm_token: 'OCM' };
      var sc = document.createElement('script');
      sc.src = API + '/api/public/calendario.js?v=3';
      sc.dataset.token = CLAVES.join(',');
      sc.dataset.area = (yo && yo.dataset.area) || areas[CLAVES[0]] || window.QB_PANEL || 'ADG';
      sc.onload = function () {
        if (!window.qbCalendario) { sc.remove(); reject(new Error('Calendario no disponible')); return; }
        window.qbCalendario.actualizarAvisos(datos.avisos);
        resolve(window.qbCalendario);
      };
      sc.onerror = function () { sc.remove(); reject(new Error('No se pudo cargar el calendario')); };
      document.head.appendChild(sc);
    }).catch(function (error) { promCalendario = null; throw error; });
    return promCalendario;
  }
  function pedir(metodo, ruta) {
    var t = token(); if (!t) return Promise.reject(new Error('sin sesión'));
    return fetch(API + '/api/notificaciones' + ruta, { method: metodo, cache: 'no-store', headers: { Authorization: 'Bearer ' + t } }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }

  function montarSesiones() {
    const boton = document.createElement('button');
    boton.type = 'button';
    boton.className = 'qbn-btn qbn-ses-btn';
    boton.title = 'Mis sesiones';
    boton.setAttribute('aria-label', boton.title);
    boton.setAttribute('aria-controls', 'qbn-mis-sesiones');
    boton.setAttribute('aria-expanded', 'false');
    boton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></svg>';
    const iconoEquipo = '<span class="qbn-ses-icono">' + boton.innerHTML + '</span>';
    if (CLAVES.includes('ocm_token')) boton.insertAdjacentHTML('beforeend', '<span class="qbn-n" aria-hidden="true" hidden></span>');
    const contador = boton.querySelector('.qbn-n');
    const panel = document.createElement('section');
    panel.id = 'qbn-mis-sesiones';
    panel.className = 'qbn-pan qbn-ses';
    panel.hidden = true;
    panel.setAttribute('aria-labelledby', 'qbn-mis-sesiones-titulo');
    panel.innerHTML = '<header class="qbn-cab"><div class="qbn-ses-cab-titulo">' + iconoEquipo + '<div><b id="qbn-mis-sesiones-titulo">Mis sesiones web</b><small>Accesos activos de tu cuenta</small></div></div><button type="button" data-ses-salir aria-label="Cerrar panel">✕</button></header><div class="qbn-ses-lista"></div><section class="qbn-ses-confirmacion" aria-labelledby="qbn-ses-conf-titulo" hidden><strong id="qbn-ses-conf-titulo"></strong><p>Tu sesión actual seguirá abierta.</p><div><button type="button" class="qbn-ses-sec" data-ses-cancelar>Cancelar</button><button type="button" class="qbn-ses-accion" data-ses-confirmar>Cerrar sesión</button></div></section><footer class="qbn-ses-pie"><span role="status"></span><button type="button" class="qbn-ses-accion" data-ses-todas hidden>Cerrar las demás</button></footer>';
    const lista = panel.querySelector('.qbn-ses-lista');
    const salir = panel.querySelector('[data-ses-salir]');
    const todas = panel.querySelector('[data-ses-todas]');
    const estado = panel.querySelector('[role="status"]');
    const confirmacion = panel.querySelector('.qbn-ses-confirmacion');
    const cancelar = panel.querySelector('[data-ses-cancelar]');
    const confirmar = panel.querySelector('[data-ses-confirmar]');
    const formato = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' });
    let sesiones = [], ocupado = false;
    let pendiente = null;
    let revision = 0;

    async function pedirSesion(ruta, metodo = 'GET') {
      const credencial = token();
      if (!credencial) throw new Error('Tu sesión ya no está disponible.');
      const res = await fetch(API + '/api/auth/sessions' + ruta, { method: metodo, cache: 'no-store', headers: { Authorization: 'Bearer ' + credencial } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'No se pudo completar la solicitud.');
      return data;
    }

    function etiquetaEquipo(s) {
      const ua = s.user_agent || '';
      const equipo = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Navegador';
      return equipo + (s.modulo ? ' · ' + s.modulo : '');
    }

    function actualizarContador(listaSesiones) {
      if (!contador) return;
      const otras = listaSesiones.filter(s => !s.current).length;
      contador.hidden = otras === 0;
      contador.textContent = otras > 99 ? '99+' : otras;
      boton.setAttribute('aria-label', otras ? boton.title + ': ' + otras + (otras === 1 ? ' otra sesión activa' : ' otras sesiones activas') : boton.title);
    }

    function pintarSesiones() {
      ++revision;
      actualizarContador(sesiones);
      lista.innerHTML = sesiones.length ? [...sesiones].sort((a, b) => Number(b.current) - Number(a.current)).map(s => {
        return `<div class="qbn-ses-fila${s.current ? ' qbn-ses-propia' : ''}">${iconoEquipo}<div><b>${esc(etiquetaEquipo(s))}</b><small>${esc(formato.format(new Date(s.created_at)))} · Lima</small><small>IP ${esc(s.ip_address || 'sin registrar')}</small></div>${s.current ? '<span class="qbn-ses-etiqueta">Sesión actual</span>' : `<button type="button" class="qbn-ses-accion" data-ses-cerrar="${esc(s.id)}">Cerrar</button>`}</div>`;
      }).join('') : '<div class="qbn-vacio">No hay sesiones web activas.</div>';
      todas.hidden = !sesiones.some(s => !s.current);
    }

    async function cargarSesiones() {
      const datosSesion = await pedirSesion('');
      sesiones = datosSesion.sessions;
      pintarSesiones();
    }

    async function consultarContador() {
      if (!panel.hidden || ocupado || document.hidden || !token()) return;
      const actual = ++revision;
      try {
        const resultado = await pedirSesion('');
        if (actual === revision && panel.hidden && !ocupado) actualizarContador(resultado.sessions);
      } catch { /* Se conserva el último conteo confirmado. */ }
    }

    function cancelarCierre(foco) {
      if (foco && pendiente?.boton.isConnected) pendiente.boton.focus();
      pendiente = null;
      confirmacion.hidden = true;
    }

    function cerrarPanel(foco) {
      cancelarCierre(false);
      panel.hidden = true;
      boton.setAttribute('aria-expanded', 'false');
      if (foco) boton.focus();
    }

    boton.addEventListener('click', async () => {
      if (!panel.hidden) return cerrarPanel(true);
      panel.hidden = false;
      boton.setAttribute('aria-expanded', 'true');
      salir.focus();
      if (ocupado) return;
      ocupado = true;
      estado.textContent = 'Consultando sesiones…';
      try {
        await cargarSesiones();
        estado.textContent = sesiones.some(s => !s.current) ? sesiones.length + ' sesiones activas' : 'No hay otras sesiones abiertas.';
      } catch (error) {
        estado.textContent = error.message;
      } finally { ocupado = false; }
    });
    salir.addEventListener('click', () => cerrarPanel(true));
    cancelar.addEventListener('click', () => cancelarCierre(true));
    panel.addEventListener('click', e => {
      const accion = e.target.closest('[data-ses-cerrar],[data-ses-todas]');
      if (!accion || ocupado) return;
      const id = accion.dataset.sesCerrar;
      const sesion = id && sesiones.find(s => String(s.id) === id && !s.current);
      if (id && !sesion) return;
      pendiente = { id, boton: accion };
      confirmacion.querySelector('strong').textContent = sesion ? 'Cerrar sesión en ' + etiquetaEquipo(sesion) : 'Cerrar las demás sesiones web';
      confirmar.textContent = sesion ? 'Cerrar sesión' : 'Cerrar las demás';
      confirmacion.hidden = false;
      cancelar.focus();
    });
    confirmar.addEventListener('click', async () => {
      if (!pendiente || ocupado) return;
      const { id } = pendiente;
      cancelarCierre(false);
      ocupado = true;
      estado.textContent = 'Cerrando sesiones…';
      try {
        const resultado = await pedirSesion(id ? '/' + encodeURIComponent(id) + '/close' : '/close-others', 'POST');
        sesiones = sesiones.filter(s => s.current || (id && String(s.id) !== id));
        pintarSesiones();
        estado.textContent = resultado.closed === 1 ? 'Sesión cerrada.' : resultado.closed + ' sesiones cerradas.';
        if (!panel.hidden) salir.focus();
      } catch (error) {
        estado.textContent = error.message;
      } finally { ocupado = false; }
    });
    document.addEventListener('click', e => {
      if (!panel.hidden && !panel.contains(e.target) && !boton.contains(e.target)) cerrarPanel(false);
    });
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (pendiente) cancelarCierre(true);
        else cerrarPanel(true);
      }
    });
    document.body.append(panel, boton);
    if (contador) {
      consultarContador();
      setInterval(consultarContador, 60000);
      document.addEventListener('visibilitychange', consultarContador);
    }
  }
  function pintar() {
    var n = btn.querySelector('.qbn-n');
    n.hidden = !datos.sin_leer; n.textContent = datos.sin_leer > 99 ? '99+' : datos.sin_leer;
    btn.setAttribute('aria-label', 'Notificaciones' + (datos.sin_leer ? ': ' + datos.sin_leer + ' sin leer' : ''));
    pan.querySelector('.qbn-lista').innerHTML = datos.avisos.length ? datos.avisos.map(function (a) {
      return '<div class="qbn-it' + (a.leida ? '' : ' nueva') + '" data-id="' + a.id + '" data-tipo="' + esc(a.tipo || '') + '" data-ref="' + esc(a.referencia || '') + '" role="button" tabindex="0"><b>' + esc(a.titulo) + '</b>' + (a.texto ? '<span>' + esc(a.texto) + '</span>' : '') + '<i>' + esc(hace(a.creada)) + '</i></div>';
    }).join('') : '<div class="qbn-vacio">No tienes notificaciones.</div>';
  }
  function cargar() {
    return pedir('GET', '').then(function (j) {
      datos = j;
      pintar();
      emergentes();
      if (window.qbCalendario) window.qbCalendario.actualizarAvisos(datos.avisos);
      else calendario().catch(function () {});
    }).catch(function () { /* sin sesión o sin red: se reintenta luego */ });
  }
  /* Agenda: las alertas de actividades abren su gestión (confirmar, votar una reprogramación, cerrar) */
  var AGENDA = API + '/api/public/agenda-gestion.js?v=5';
  function abrirAgenda(ref) {
    if (!ref) return;
    var ir = function () { if (window.qbAgenda) window.qbAgenda.abrir(ref, { onCambio: cargar }); };
    if (window.qbAgenda) return ir();
    var sc = document.createElement('script'); sc.src = AGENDA; sc.setAttribute('data-token', CLAVES.join(',')); sc.onload = ir; document.head.appendChild(sc);
  }
  /* Recordatorios (15 y 5 min antes): ventana emergente, una sola vez por aviso */
  var vistos = {};
  try { vistos = JSON.parse(sessionStorage.getItem('qbn_vistos') || '{}'); } catch (e) { vistos = {}; }
  function emergentes() {
    var ahora = Date.now();
    (datos.avisos || []).filter(function (a) { return !a.leida && !vistos[a.id] && ((a.tipo === 'agenda_recordatorio' && ahora - new Date(a.creada) < 12 * 60000) || (a.tipo === 'agenda_invitacion' && ahora - new Date(a.creada) < 24 * 36e5)); })
      .slice(0, 3).forEach(function (a) {
        vistos[a.id] = 1; try { sessionStorage.setItem('qbn_vistos', JSON.stringify(vistos)); } catch (e) { /* sin almacenamiento */ }
        var caja = document.getElementById('qbn-pops');
        if (!caja) { caja = document.createElement('div'); caja.id = 'qbn-pops'; caja.className = 'qbn-pops'; caja.setAttribute('aria-live', 'assertive'); document.body.appendChild(caja); }
        var el = document.createElement('div'); el.className = 'qbn-pop'; el.setAttribute('role', 'alert');
        el.innerHTML = '<b>' + esc(a.titulo) + '</b>' + (a.texto ? '<span>' + esc(a.texto) + '</span>' : '') + '<div><button type="button" data-ver>' + (a.tipo === 'agenda_invitacion' ? 'Confirmar asistencia' : 'Ver actividad') + '</button><button type="button" data-ok>Entendido</button></div>';
        var quitar = function () { el.remove(); pedir('POST', '/' + a.id + '/leer').then(cargar).catch(function () {}); };
        el.querySelector('[data-ok]').onclick = quitar;
        el.querySelector('[data-ver]').onclick = function () { quitar(); abrirAgenda(a.referencia); };
        caja.appendChild(el);
        try { var t0 = document.title; document.title = '⏰ ' + a.titulo; setTimeout(function () { document.title = t0; }, 15000); } catch (e) { /* sin título */ }
      });
  }
  function montar() {
    if (btn || !token()) return;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    btn = document.createElement('button'); btn.type = 'button'; btn.className = 'qbn-btn';
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg><span class="qbn-n" hidden></span>';
    pan = document.createElement('div'); pan.className = 'qbn-pan'; pan.hidden = true; pan.setAttribute('role', 'dialog'); pan.setAttribute('aria-label', 'Notificaciones');
    pan.innerHTML = '<div class="qbn-cab"><b>Notificaciones</b><button type="button" data-todas="1">Marcar todas como leídas</button></div><div class="qbn-lista"></div>';
    document.body.appendChild(pan); document.body.appendChild(btn);
    montarSesiones();
    btn.addEventListener('click', function () { pan.hidden = !pan.hidden; if (!pan.hidden) cargar(); });
    pan.querySelector('[data-todas]').addEventListener('click', function () { pedir('POST', '/leer-todas').then(cargar).catch(function () {}); });
    var leer = function (it) {
      if (it && /^agenda_/.test(it.dataset.tipo || '') && it.dataset.ref) { pan.hidden = true; abrirAgenda(it.dataset.ref); }
      if (!it || !it.classList.contains('nueva')) return; it.classList.remove('nueva'); datos.sin_leer = Math.max(0, datos.sin_leer - 1); pintar(); pedir('POST', '/' + it.dataset.id + '/leer').catch(function () {}); };
    pan.addEventListener('click', function (e) { leer(e.target.closest('.qbn-it')); });
    pan.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') leer(e.target.closest('.qbn-it')); if (e.key === 'Escape') { pan.hidden = true; btn.focus(); } });
    document.addEventListener('click', function (e) { if (!pan.hidden && !pan.contains(e.target) && !btn.contains(e.target)) pan.hidden = true; });
    calendario().catch(function () {});
    cargar();
    temporizador = setInterval(cargar, 60000); // también en segundo plano: los recordatorios de agenda no pueden esperar
    document.addEventListener('visibilitychange', function () { if (!document.hidden) cargar(); });
  }
  // La sesión puede guardarse después de cargar la página (inicio de sesión): se reintenta
  function intentar(n) { montar(); if (!btn && n < 30) setTimeout(function () { intentar(n + 1); }, 2000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { intentar(0); }); else intentar(0);
  window.qbNotif = { recargar: cargar, calendario: calendario, leer: function (id) {
    return pedir('POST', '/' + encodeURIComponent(id) + '/leer').then(cargar).catch(function () {});
  } };
})();
