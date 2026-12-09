/* ============================================================
   Calendario corporativo de QUBIRA — mismo calendario que usan las demás
   áreas (API /api/calendar). Vistas: Calendario — OCM, Mi agenda,
   Vista semana y Vista semana general. Se dibuja dentro de #app con
   window.qbCalendario.render(contenedor).
   ============================================================ */
(function () {
  'use strict';
  if (window.qbCalendario) return;
  const script = document.currentScript;
  const API = new URL(script.src).origin;
  const claves = (script.dataset.token || 'token').split(',');
  const PROPIA = script.dataset.area || 'OCM';
  const AREAS = [['OCM', 'OCM'], ['ADG', 'ADG'], ['GG', 'GG'], ['TI', 'OTI'], ['RRHH', 'ORH'], ['SOPORTE', 'OCOS'], ['COMERCIAL', 'ODN'], ['OPP', 'OPP'], ['ODACL', 'ODACL'], ['DST', 'DST']];
  (window.__qbListasAreas ||= []).push([AREAS, PROPIA]);
  const TIPOS = ['Publicación', 'Planificación de contenido', 'Campaña', 'Revisión de métricas', 'Coordinación', 'Reunión con otra área', 'Meta del documento', 'Inicio de meta', 'Otro'];
  const COLORES = { 'Publicación': '#e11d48', 'Planificación de contenido': '#db2777', 'Campaña': '#f59e0b', 'Revisión de métricas': '#0891b2', 'Coordinación': '#7c3aed', 'Reunión con otra área': '#8b5cf6', 'Meta del documento': '#059669', 'Inicio de meta': '#10b981', 'Otro': '#64748b' };
  const EXTERNOS = [['cliente', 'Cliente'], ['postulante', 'Postulante'], ['proveedor', 'Proveedor'], ['consultor', 'Consultor'], ['otro', 'Otro']];
  const ESTADOS = { scheduled: 'Programada', confirmed: 'Confirmada', in_progress: 'En curso', completed: 'Realizada', not_held: 'No realizada', cancelled: 'Cancelada' };
  const H_INI = 7, H_FIN = 21, FILA = 48;
  const DIAS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  const hoyIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const isoDe = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tok = () => claves.map(clave => localStorage.getItem(clave)).find(Boolean);
  const usuario = () => { try { return JSON.parse(localStorage.getItem(claves.find(clave => localStorage.getItem(clave))?.replace(/token$/, 'user') || 'user') || '{}'); } catch (_) { return {}; } };
  const privilegiado = () => (usuario().nivel_acceso || 0) >= 100;
  const nombreDe = p => [p.nombre, p.apellidos].filter(Boolean).join(' ');
  const color = t => COLORES[t] || '#64748b';
  const etiquetaArea = k => (AREAS.find(a => a[0] === k) || [k, k])[1];
  const SVG = {
    ojo: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    lapiz: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    ban: '<circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/>',
    basura: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>',
    mas: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    izq: '<polyline points="15 18 9 12 15 6"/>', der: '<polyline points="9 18 15 12 9 6"/>',
    video: '<rect x="2" y="6" width="14" height="12" rx="2"/><polygon points="22 8 16 12 22 16 22 8"/>',
    pin: '<path d="M12 22s7-6.5 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>',
    cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    check: '<polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
    candado: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  };
  const ic = (n, s = 15) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG[n]}</svg>`;

  // Gestión compartida de la actividad (asistencia, cierre, reprogramación por consenso)
  let cargandoGestion = null;
  function cargarGestion() {
    if (window.qbAgenda) return Promise.resolve(window.qbAgenda);
    if (cargandoGestion) return cargandoGestion;
    cargandoGestion = new Promise((ok, mal) => {
      const sc = document.createElement('script'); sc.src = API + '/api/public/agenda-gestion.js?v=5'; sc.setAttribute('data-token', claves.join(','));
      sc.onload = () => window.qbAgenda ? ok(window.qbAgenda) : mal(new Error('sin componente'));
      sc.onerror = () => { sc.remove(); mal(new Error('No se pudo cargar')); };
      document.head.appendChild(sc);
    }).catch(e => { cargandoGestion = null; throw e; });
    return cargandoGestion;
  }
  const yoId = () => String(usuario().id || '');
  const soyParte = m => (m.participants || []).some(p => p.participant_type === 'internal' && String(p.user_id) === yoId());
  const internos = m => (m.participants || []).filter(p => p.participant_type === 'internal');
  function gestionar(id) {
    cerrar();
    cargarGestion().then(qa => qa.abrir(id, { onCambio: cargar }))
      .catch(() => aviso('No se pudo abrir la gestión de la actividad. Revisa tu conexión y vuelve a intentar.', true));
  }

  async function pedir(ruta, op = {}) {
    const headers = { Authorization: 'Bearer ' + tok(), ...(op.body && !(op.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(op.headers || {}) };
    const res = await fetch(API + ruta, { ...op, headers });
    if (res.status === 401) { throw new Error('Sesión vencida'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Error del servidor'); e.data = data; throw e; }
    return data;
  }
  function aviso(msg, err) {
    const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), 4500);
  }

  const CSS = `
  .qc-tabs{display:flex;gap:4px;border-bottom:1px solid var(--border);margin-bottom:14px;flex-wrap:wrap}
  .qc-tab{padding:9px 14px;font-size:13px;font-weight:600;color:var(--muted);border-bottom:2px solid transparent;margin-bottom:-1px}
  .qc-tab:hover{color:var(--text)} .qc-tab.on{color:var(--primary);border-bottom-color:var(--primary)}
  .qc-barra{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:16px}
  .qc-barra select,.qc-barra input,.qc-form input,.qc-form select,.qc-form textarea{border:1px solid var(--border);border-radius:9px;padding:8px 10px;font:inherit;font-size:13px;background:#fff;color:var(--text)}
  .qc-barra .sp{flex:1}
  .qc-dia{font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;margin:4px 0 8px}
  .qc-lista{display:flex;flex-direction:column;gap:8px;margin-bottom:18px}
  .qc-agenda{container-type:inline-size}
  .qc-agenda-grid{display:grid;gap:16px;align-items:start}
  .qc-agenda-grid>*{min-width:0}
  .qc-agenda-pend,.qc-agenda-fechas{border:1px solid var(--border);border-radius:16px;background:#fff;overflow:hidden;box-shadow:0 2px 8px rgba(15,23,42,.05)}
  .qc-agenda-pend .qag-pend{margin:0;border:0;border-radius:0;overflow:visible}
  .qc-agenda-pend .qag-pend h3,.qc-agenda-cab{padding:14px 16px;background:linear-gradient(100deg,var(--primary-light,#fdf2f8),#f8fafc 80%);border-bottom:1px solid var(--border)}
  .qc-agenda-pend .qag-pend li{display:grid;justify-content:stretch}
  .qc-agenda-pend .qag-pend-actions{justify-content:flex-start}
  .qc-agenda-cab{display:flex;align-items:center;gap:8px}
  .qc-agenda-cab svg{color:var(--primary)}
  .qc-agenda-cab h3{font-size:16px;line-height:1.45;margin:0}
  .qc-agenda-fechas #qc-cont{padding:16px}
  .qc-agenda-fechas .qc-dia{font-size:14px;color:var(--text);text-transform:none;margin:0 0 10px;padding:6px 10px;border-radius:8px;background:#f8fafc}
  .qc-agenda-fechas .qc-dia::first-letter{text-transform:uppercase}
  .qc-agenda-fechas .qc-lista{margin:0}
  .qc-agenda-fechas .qc-jornada+.qc-jornada{border-top:1px solid var(--border);margin-top:18px;padding-top:16px}
  .qc-agenda-fechas .qc-item{flex-wrap:wrap;overflow-wrap:anywhere}
  .qc-agenda-fechas .qc-acc{flex-wrap:wrap;max-width:100%}
  .qc-agenda-fechas .qc-vacio{border:0;background:transparent;box-shadow:none}
  @container (min-width:800px){
    .qc-agenda-grid:has(.qc-agenda-pend:not([hidden])){grid-template-columns:minmax(270px,.8fr) minmax(0,1.6fr)}
    .qc-agenda-pend,.qc-agenda-fechas{max-height:max(16rem,calc(100dvh - 14rem));overflow:auto;overscroll-behavior-y:contain;scrollbar-width:none;scroll-padding-top:52px}
    .qc-agenda-pend::-webkit-scrollbar,.qc-agenda-fechas::-webkit-scrollbar{display:none}
    .qc-agenda-pend .qag-pend h3,.qc-agenda-cab{position:sticky;top:0;z-index:1}
    .qc-agenda-pend:focus-visible,.qc-agenda-fechas:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
  }
  .qc-item{padding:14px;display:flex;gap:12px;align-items:flex-start;border-left:4px solid var(--c,#64748b)}
  .qc-item .t{font-weight:700} .qc-item .m{font-size:12.5px;color:var(--muted);margin-top:4px}
  .qc-item .p{font-size:12.5px;color:var(--muted);margin-top:6px;line-height:1.5}
  .qc-bd{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#f3f4f6;color:#4b5563;text-decoration:none}
  .qc-bd.area{background:var(--primary-light);color:var(--primary)} .qc-bd.ok{background:#ecfdf5;color:var(--ok)} .qc-bd.no{background:#fef2f2;color:var(--err)}
  .qc-acc{display:flex;gap:4px;flex-shrink:0;margin-left:auto}
  .qc-acc button{width:30px;height:30px;border:1px solid var(--border);border-radius:8px;display:grid;place-items:center;color:var(--muted);background:#fff}
  .qc-acc button:hover{color:var(--primary);border-color:var(--primary)}
  .qc-vacio{padding:36px;text-align:center;color:var(--muted)}
  .qc-bd.warn{background:#fffbeb;color:#b45309} .qc-acc button.gest{width:auto;padding:0 10px;gap:5px;display:inline-flex;align-items:center;font-size:12px;font-weight:700;color:var(--primary);border-color:var(--primary)}
  .qc-ps{font-size:11px;font-weight:700;margin-left:4px} .qc-ps.ok{color:var(--ok)} .qc-ps.no{color:var(--err)} .qc-ps.warn{color:#b45309}
  .qc-sem{padding:0;overflow:hidden}
  .qc-sem-cab{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--border);gap:8px}
  .qc-sem-cab button.nav{padding:4px;color:var(--muted)}
  .qc-ev{position:absolute;border:0;border-radius:6px;color:#fff;text-align:left;padding:3px 6px;overflow:hidden;box-shadow:0 1px 2px rgba(0,0,0,.25)}
  .qc-ev b{display:block;font-size:10.5px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis} .qc-ev span{display:block;font-size:9.5px;opacity:.9;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .qc-fondo{position:fixed;inset:0;background:rgba(17,24,39,.55);z-index:90;display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;overflow-y:auto}
  .qc-modal{background:#fff;border-radius:16px;width:100%;max-width:640px;box-shadow:0 20px 50px -10px rgba(0,0,0,.35)}
  .qc-modal header{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--border)}
  .qc-modal header small{display:block;font-size:11px;color:var(--muted)} .qc-modal header h3{font-size:16px}
  .qc-modal .cuerpo{padding:18px 20px;max-height:68vh;overflow-y:auto}
  .qc-modal footer{display:flex;justify-content:flex-end;gap:8px;padding:14px 20px;border-top:1px solid var(--border)}
  .qc-form label{display:block;font-size:12px;font-weight:600;color:#374151;margin-bottom:4px}
  .qc-form input,.qc-form select,.qc-form textarea{width:100%}
  .qc-form .g{margin-bottom:12px} .qc-form .f3{display:grid;grid-template-columns:repeat(3,1fr);gap:10px} .qc-form .f2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .qc-dir{position:absolute;z-index:5;left:0;right:0;background:#fff;border:1px solid var(--border);border-radius:9px;box-shadow:0 8px 20px -6px rgba(0,0,0,.2);margin-top:4px;max-height:190px;overflow-y:auto}
  .qc-dir div{display:flex;justify-content:space-between;gap:8px;padding:8px 12px;cursor:pointer;font-size:13px} .qc-dir div:hover{background:#fdf2f8}
  .qc-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  .qc-chip{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;padding:3px 9px;border-radius:999px;background:var(--primary-light);color:var(--primary)}
  .qc-chip.ext{background:#fffbeb;color:var(--warn)} .qc-chip button{display:grid;place-items:center;color:inherit}
  .qc-conf{border-radius:9px;padding:12px;font-size:13px;margin-top:4px} .qc-conf.duro{background:#fef2f2;border:1px solid #fecaca;color:var(--err)} .qc-conf.suave{background:#fffbeb;border:1px solid #fde68a;color:#92400e}
  .qc-conf ul{margin:6px 0 0 18px}
  .qc-det p{margin-bottom:8px;font-size:13.5px} .qc-det ul{margin:4px 0 0 18px}
  .qc-hoy-btn{position:fixed;right:calc(70px + env(safe-area-inset-right,0px));bottom:calc(58px + env(safe-area-inset-bottom,0px));z-index:9998;width:46px;height:46px;display:grid;place-items:center;border:0;border-radius:50%;background:#ac155b;color:#fff;box-shadow:0 6px 18px rgba(0,0,0,.2)}
  .qc-hoy-btn:hover,.qc-hoy-btn[aria-expanded="true"]{background:#881047}
  .qc-hoy-btn:focus-visible,.qc-hoy button:focus-visible,.qc-hoy summary:focus-visible{outline:2px solid #4f46e5;outline-offset:2px}
  .qc-hoy{position:fixed;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(114px + env(safe-area-inset-bottom,0px));z-index:9999;width:min(420px,calc(100vw - 32px));max-height:min(68dvh,550px);display:flex;flex-direction:column;border:1px solid var(--border);border-radius:16px;background:#fff;color:var(--text);box-shadow:0 12px 32px rgba(15,23,42,.22)}
  .qc-hoy[hidden]{display:none}
  .qc-hoy-cab{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px 16px;border-bottom:1px solid var(--border)}
  .qc-hoy-cab h2{font-size:16px;margin:0}.qc-hoy-cab time{display:block;font-size:12px;color:var(--muted)}
  .qc-hoy-cerrar{display:grid;place-items:center;width:28px;height:28px;border:1px solid var(--border);border-radius:8px;background:#fff;color:var(--text)}
  .qc-hoy-lista{overflow:auto;overscroll-behavior-y:contain;padding:12px}
  .qc-hoy-actividad{padding:10px 12px;border:1px solid var(--border);border-radius:10px;overflow-wrap:anywhere}
  .qc-hoy-actividad+.qc-hoy-actividad{margin-top:8px}
  .qc-hoy-actividad summary{cursor:pointer;color:var(--text);font-weight:700}.qc-hoy-actividad summary time{color:#a51259;font-size:12px;font-variant-numeric:tabular-nums}
  .qc-hoy-estado{display:flex;flex-wrap:wrap;gap:4px;margin:5px 0}
  .qc-hoy .qc-det{margin-top:10px;border-top:1px solid var(--border);padding-top:10px}
  .qc-hoy-aviso{padding:9px 12px;margin-bottom:8px;border:1px solid #f5ce83;border-radius:10px;background:#fff7e6;color:#78350f}
  .qc-hoy-aviso p{margin:3px 0}.qc-hoy-aviso button{color:inherit;text-decoration:underline}
  .qc-hoy-avisos{padding:0 12px;max-height:35%;overflow:auto}
  .qc-agenda-error,.qc-agenda-lista-local{padding:14px}
  .qc-agenda-lista-local>div:last-child{margin-bottom:0!important}
  .qc-hoy,.qc-agenda,.qc-cal-ventana{--border:#e2e8f0;--text:#172033;--muted:#526077;--primary:#ac155b;--primary-light:#fdf2f8;--ok:#047857;--err:#b91c1c}
  .qc-cal-ventana{position:fixed;inset:0;z-index:89;background:rgba(17,24,39,.55);display:grid;place-items:center;padding:16px}
  .qc-cal-ventana>section{width:min(1100px,100%);max-height:92dvh;overflow:auto;background:#fff;color:var(--text);border-radius:16px;padding:16px}
  .qc-cal-cab{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
  .qc-cal-cab h2{font-size:18px;margin:0}
  @media (max-width:640px){.qc-form .f3,.qc-form .f2{grid-template-columns:1fr}}`;

  const st = { modo: 'mine', f: { area: PROPIA, participante: '', tipo: '', desde: hoyIso(), hasta: '', estado: '' }, reuniones: [], sem: 0, editando: null, sel: [], ext: [], conf: [], dir: [], img: null, chk: 0, el: null };
  let tDir, tFil;

  function montarCss() {
    if (document.getElementById('qc-css')) return;
    const s = document.createElement('style'); s.id = 'qc-css'; s.textContent = CSS; document.head.appendChild(s);
  }

  function semana(off) {
    const n = new Date(); const d = n.getDay();
    const lun = new Date(n.getFullYear(), n.getMonth(), n.getDate()); lun.setDate(lun.getDate() + (d === 0 ? -6 : 1 - d) + off * 7);
    const dias = Array.from({ length: 7 }, (_, i) => { const x = new Date(lun); x.setDate(lun.getDate() + i); return x; });
    return { lun, dom: dias[6], dias };
  }
  function columnas(evs) {
    const ord = [...evs].sort((a, b) => a.ini - b.ini || a.fin - b.fin); const out = []; let grupo = [], finG = -Infinity;
    const cerrar = () => { if (!grupo.length) return; const ends = []; grupo.forEach(e => { let c = ends.findIndex(x => x <= e.ini); if (c === -1) { c = ends.length; ends.push(e.fin); } else ends[c] = e.fin; out.push({ e, c }); }); out.slice(-grupo.length).forEach(p => { p.n = ends.length; }); grupo = []; finG = -Infinity; };
    ord.forEach(e => { if (grupo.length && e.ini >= finG) cerrar(); grupo.push(e); finG = Math.max(finG, e.fin); }); cerrar();
    return out;
  }

  function render(el) {
    montarCss(); st.el = el;
    const areaOpts = AREAS.map(([k, l]) => `<option value="${esc(k)}" ${st.f.area === k ? 'selected' : ''}>${esc(l)}</option>`).join('') + (privilegiado() ? `<option value="ALL" ${st.f.area === 'ALL' ? 'selected' : ''}>Todas las áreas</option>` : '');
    const semanal = st.modo === 'week' || st.modo === 'weekArea';
    el.innerHTML = `
      <div class="qc-tabs">
        ${[['area', 'Calendario — OCM'], ['mine', 'Mi agenda'], ['week', 'Vista semana'], ['weekArea', 'Vista semana general']].map(([k, l]) => `<button type="button" class="qc-tab ${st.modo === k ? 'on' : ''}" data-qc-modo="${k}">${l}</button>`).join('')}
      </div>
      <div class="qc-barra">
        ${semanal ? '' : `
        ${st.modo === 'area' ? `<select data-qc-f="area">${areaOpts}</select>` : ''}
        <input data-qc-f="participante" placeholder="Buscar participante..." value="${esc(st.f.participante)}">
        <select data-qc-f="tipo"><option value="">Todos los tipos</option>${TIPOS.map(t => `<option ${st.f.tipo === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <input type="date" data-qc-f="desde" value="${st.f.desde}" title="Desde">
        <input type="date" data-qc-f="hasta" value="${st.f.hasta}" title="Hasta">
        <select data-qc-f="estado"><option value="">Todos los estados</option>${Object.entries(ESTADOS).map(([k, l]) => `<option value="${k}" ${st.f.estado === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`}
        <span class="sp"></span>
        <button type="button" class="btn btn-primary" data-qc="nueva">${ic('mas')} Nueva reunión</button>
      </div>
      ${st.modo === 'mine' ? `
        <div class="qc-agenda"><div class="qc-agenda-grid">
          <div id="qc-pend" class="qc-agenda-pend" role="region" aria-label="Pendientes de mi agenda" tabindex="0" hidden></div>
          <section class="qc-agenda-fechas" aria-labelledby="qc-fechas-titulo" tabindex="0">
            <div class="qc-agenda-cab">${ic('cal', 18)}<h3 id="qc-fechas-titulo">Actividades por fecha</h3></div>
            <div id="qc-cont"><div class="spin"></div></div>
          </section>
        </div></div>` : '<div id="qc-cont"><div class="spin"></div></div>'}`;
    el.onclick = clic; el.onchange = cambio; el.oninput = escribe;
    cargar();
  }

  function clic(e) {
    const m = e.target.closest('[data-qc-modo]'); if (m) { st.modo = m.dataset.qcModo; st.sem = 0; return render(st.el); }
    const b = e.target.closest('[data-qc]'); if (!b) return;
    const id = b.dataset.id;
    ({ nueva: () => abrirForm(), ver: () => ver(id), gestionar: () => gestionar(id), editar: () => abrirForm(id), cancelar: () => cancelar(id), borrar: () => borrar(id),
      hoy: () => { st.sem = 0; cargar(); }, ant: () => { st.sem--; cargar(); }, sig: () => { st.sem++; cargar(); } }[b.dataset.qc] || (() => {}))();
  }
  function cambio(e) { const k = e.target.dataset.qcF; if (k && k !== 'participante') { st.f[k] = e.target.value; cargar(); } }
  function escribe(e) { if (e.target.dataset.qcF === 'participante') { clearTimeout(tFil); const v = e.target.value; tFil = setTimeout(() => { st.f.participante = v; cargar(); }, 300); } }

  async function cargar(opciones) {
    const c = document.getElementById('qc-cont'); if (!c) return;
    const soloLista = opciones?.soloLista === true;
    try {
      const p = new URLSearchParams();
      if (st.modo === 'week' || st.modo === 'weekArea') {
        const { lun, dom } = semana(st.sem);
        p.set('date_from', isoDe(lun)); p.set('date_to', isoDe(dom));
        if (st.modo === 'week') p.set('mine', 'true'); else p.set('area', PROPIA);
        st.reuniones = await pedir('/api/calendar/meetings?' + p);
        return pintarSemana(c);
      }
      if (st.f.desde) p.set('date_from', st.f.desde);
      if (st.f.hasta) p.set('date_to', st.f.hasta);
      if (st.f.estado) p.set('status', st.f.estado);
      if (st.modo === 'mine') p.set('mine', 'true'); else p.set('area', st.f.area);
      let rs = await pedir('/api/calendar/meetings?' + p);
      if (st.f.participante) { const q = st.f.participante.toLowerCase(); rs = rs.filter(m => (m.participants || []).some(x => (x.user_name || x.external_name || '').toLowerCase().includes(q))); }
      if (st.f.tipo) rs = rs.filter(m => (m.meeting_type || '').toLowerCase() === st.f.tipo.toLowerCase());
      st.reuniones = rs; pintarLista(c);
      const pend = document.getElementById('qc-pend');
      if (pend && !soloLista) mostrarPendientes(pend, cargar);
    } catch (err) {
      if (!soloLista) c.innerHTML = `<div class="card qc-vacio">${esc(err.message || 'No se pudo cargar el calendario')}</div>`;
    }
  }

  function modalidad(m) {
    const v = m.modality === 'virtual'; const l = v ? 'Virtual' : 'Presencial';
    if (m.location_oculto) return `<span class="qc-bd warn" title="${v ? 'El link' : 'La dirección'} se muestra cuando confirmes tu asistencia">${ic('candado', 11)} ${l} · confirma para ver ${v ? 'el link' : 'la dirección'}</span>`;
    if (!m.location) return `<span class="qc-bd">${ic(v ? 'video' : 'pin', 12)} ${l}</span>`;
    const href = v ? (/^https?:\/\//i.test(m.location) ? m.location : 'https://' + m.location) : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(m.location);
    return `<a class="qc-bd" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(l + ' · ' + m.location)}">${ic(v ? 'video' : 'pin', 12)} ${l}</a>`;
  }
  const MARCA = { asistio: ['✓ Asistió', 'ok'], tardanza: ['Tardanza', 'warn'], no_asistio: ['✗ No asistió', 'no'], justificada: ['Justificada', 'warn'] };
  const marcaPersona = p => p.asistencia && MARCA[p.asistencia] ? `<span class="qc-ps ${MARCA[p.asistencia][1]}">${MARCA[p.asistencia][0]}</span>`
    : p.rsvp === 'declinado' ? `<span class="qc-ps no" title="${esc(p.rsvp_motivo || '')}">No asistirá</span>`
    : p.rsvp === 'confirmado' ? '<span class="qc-ps ok">Confirmó</span>' : '';
  const persona = p => p.participant_type === 'external'
    ? `${esc(p.external_name)} (${esc((EXTERNOS.find(k => k[0] === p.external_kind) || [])[1] || p.external_kind)})${marcaPersona(p)}`
    : `${esc(p.user_name || '—')}${p.user_area ? ' — ' + esc(p.user_area) : ''}${p.user_cargo ? ' — ' + esc(p.user_cargo) : ''}${marcaPersona(p)}`;
  function estadoBadges(m) {
    if (m.status === 'cancelled') return '<span class="qc-bd no">Cancelada</span>';
    let b = m.resultado === 'realizada' ? '<span class="qc-bd ok">Se realizó</span>'
      : m.resultado === 'no_realizada' ? `<span class="qc-bd no" title="${esc(m.resultado_motivo || '')}">No se realizó</span>`
      : m.termino ? '<span class="qc-bd warn">Pendiente de cierre</span>'
      : `<span class="qc-bd ok">${ESTADOS[m.status] || 'Programada'}</span>`;
    if (m.reprog_pendiente) b += '<span class="qc-bd warn">Reprogramación por aprobar</span>';
    if (m.reprogramaciones) b += `<span class="qc-bd" title="Fecha original: ${esc(m.fecha_original || '')} ${esc(String(m.inicio_original || '').slice(0, 5))}">Reprogramada${m.reprogramaciones > 1 ? ' ×' + m.reprogramaciones : ''}</span>`;
    const dec = internos(m).filter(p => p.rsvp === 'declinado').length;
    if (dec && !m.resultado) b += `<span class="qc-bd no">${dec} no asistirá${dec > 1 ? 'n' : ''}</span>`;
    return b;
  }

  function pintarLista(c) {
    if (!st.reuniones.length) { c.innerHTML = `<div class="card qc-vacio">${ic('cal', 28)}<p style="margin-top:10px">No hay reuniones en este rango</p></div>`; return; }
    const g = {}; st.reuniones.forEach(m => { (g[m.meeting_date] ||= []).push(m); });
    c.innerHTML = Object.entries(g).map(([d, items]) => `
      <section class="qc-jornada">
        <h4 class="qc-dia"><time datetime="${esc(d)}">${new Date(d + 'T12:00:00').toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</time></h4>
        <div class="qc-lista">${items.map(tarjeta).join('')}</div>
      </section>`).join('');
  }
  function tarjeta(m) {
    const priv = m.visibility === 'busy_only';
    const est = priv ? '' : estadoBadges(m);
    const parts = (m.participants || []).map(persona).join('<br>');
    return `<div class="card qc-item" style="--c:${color(m.meeting_type)}">
      <div style="flex:1;min-width:0">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><span class="t">${esc(m.title)}</span><span class="qc-bd area">${esc(etiquetaArea(m.area))}</span>${est}${modalidad(m)}${priv ? `<span class="qc-bd">${ic('candado', 11)} Privada</span>` : ''}</div>
        <div class="m">${m.start_time.slice(0, 5)} — ${m.end_time.slice(0, 5)}${m.meeting_type ? ' · ' + esc(m.meeting_type) : ''}</div>
        ${!priv && m.motivo ? `<div style="font-size:13.5px;margin-top:6px">${esc(m.motivo)}</div>` : ''}
        ${!priv && parts ? `<div class="p">${parts}</div>` : ''}
        ${priv ? '<div class="p">Sin acceso al detalle de esta reunión</div>' : ''}
      </div>
      ${priv ? '' : `<div class="qc-acc">
        ${soyParte(m) ? `<button type="button" class="gest" data-qc="gestionar" data-id="${m.id}" title="Asistencia, cierre y postergación">${ic('check', 14)} Gestionar</button>` : ''}
        <button type="button" data-qc="ver" data-id="${m.id}" title="Ver detalle">${ic('ojo')}</button>
        <button type="button" data-qc="editar" data-id="${m.id}" title="Editar">${ic('lapiz')}</button>
        <button type="button" data-qc="cancelar" data-id="${m.id}" title="Cancelar">${ic('ban')}</button>
        <button type="button" data-qc="borrar" data-id="${m.id}" title="Eliminar">${ic('basura')}</button>
      </div>`}
    </div>`;
  }

  function pintarSemana(c) {
    const general = st.modo === 'weekArea';
    const { lun, dias } = semana(st.sem); const horas = []; for (let h = H_INI; h < H_FIN; h++) horas.push(h);
    const dom = dias[6];
    const rango = `${lun.getDate()}${lun.getMonth() !== dom.getMonth() ? ' de ' + MESES[lun.getMonth()] : ''} – ${dom.getDate()} de ${MESES[dom.getMonth()]} de ${dom.getFullYear()}`;
    const hoy = hoyIso(); const alto = horas.length * FILA;
    const cols = dias.map(d => {
      const iso = isoDe(d);
      const evs = st.reuniones.filter(m => m.meeting_date === iso && m.visibility !== 'busy_only').map(m => {
        const [sh, sm] = m.start_time.slice(0, 5).split(':').map(Number); const [eh, em] = m.end_time.slice(0, 5).split(':').map(Number);
        return { m, ini: Math.max(0, (sh - H_INI) * 60 + sm), fin: Math.min((H_FIN - H_INI) * 60, (eh - H_INI) * 60 + em) };
      });
      const bloques = columnas(evs).map(({ e, c: col, n }) => {
        const top = e.ini / 60 * FILA, h = Math.max(20, (e.fin - e.ini) / 60 * FILA), w = 100 / n;
        const pos = n > 1 ? `left:calc(${col * w}% + 1px);width:calc(${w}% - 2px)` : 'left:2px;right:2px';
        const nombres = general ? (e.m.participants || []).filter(p => p.participant_type === 'internal').map(p => p.user_name).filter(Boolean) : [];
        return `<button type="button" class="qc-ev" data-qc="ver" data-id="${e.m.id}" style="background:${color(e.m.meeting_type)};top:${top}px;height:${h}px;${pos}"><b>${esc(e.m.title)}</b><span>${e.m.start_time.slice(0, 5)}–${e.m.end_time.slice(0, 5)}</span>${nombres.length ? `<span>${esc(nombres.join(', '))}</span>` : ''}</button>`;
      }).join('');
      return `<div style="position:relative;border-left:1px solid var(--border);${iso === hoy ? 'background:rgba(219,39,119,.05);' : ''}height:${alto}px">${horas.map((_, i) => `<div style="position:absolute;left:0;right:0;border-top:1px solid var(--border);top:${i * FILA}px"></div>`).join('')}${bloques}</div>`;
    }).join('');
    const cab = dias.map((d, i) => { const iso = isoDe(d); return `<div style="text-align:center;padding:8px 0;border-left:1px solid var(--border);${iso === hoy ? 'background:rgba(219,39,119,.05)' : ''}"><div style="font-size:11px;color:var(--muted);text-transform:uppercase">${DIAS[i]}</div><div style="font-size:14px;font-weight:700;${iso === hoy ? 'color:var(--primary)' : ''}">${d.getDate()}</div></div>`; }).join('');
    c.innerHTML = `<div class="card qc-sem">
      ${general ? '<div style="padding:10px 14px 0;font-size:12px;font-weight:600;color:var(--muted)">Todas las reuniones del área OCM — las que se cruzan en horario se muestran lado a lado</div>' : ''}
      <div class="qc-sem-cab"><button type="button" class="btn btn-sec" data-qc="hoy" style="padding:6px 12px">Hoy</button>
        <div style="display:flex;align-items:center;gap:8px"><button type="button" class="nav" data-qc="ant" title="Semana anterior">${ic('izq', 18)}</button><strong style="font-size:13.5px">${rango}</strong><button type="button" class="nav" data-qc="sig" title="Semana siguiente">${ic('der', 18)}</button></div>
        <div style="width:60px"></div></div>
      <div style="overflow-x:auto"><div style="display:grid;grid-template-columns:56px repeat(7,minmax(110px,1fr));min-width:820px">
        <div></div>${cab}
        <div style="position:relative;height:${alto}px">${horas.map((h, i) => `<div style="position:absolute;left:0;right:0;text-align:right;padding-right:8px;font-size:11px;color:var(--muted);transform:translateY(-50%);top:${i * FILA}px">${String(h).padStart(2, '0')}:00</div>`).join('')}</div>
        ${cols}
      </div></div></div>`;
  }

  // ─── Modal ───────────────────────────────────────────────────────────────
  function modal(kicker, titulo, cuerpo, conGuardar) {
    cerrar();
    const f = document.createElement('div'); f.className = 'qc-fondo'; f.id = 'qc-modal';
    f.innerHTML = `<div class="qc-modal" role="dialog" aria-modal="true">
      <header><div><small>${esc(kicker)}</small><h3>${esc(titulo)}</h3></div><button type="button" data-qm="cerrar" title="Cerrar">${ic('x', 18)}</button></header>
      <div class="cuerpo" id="qc-cuerpo">${cuerpo}</div>
      <footer><button type="button" class="btn btn-sec" data-qm="cerrar">Cerrar</button>${conGuardar ? '<button type="button" class="btn btn-primary" id="qc-guardar" data-qm="guardar">Guardar reunión</button>' : ''}</footer></div>`;
    f.addEventListener('click', e => {
      if (e.target === f) return cerrar();
      const b = e.target.closest('[data-qm]'); if (!b) return;
      ({ cerrar, guardar, quitarImg: () => { st.img = ''; repintarForm(); }, quitar: () => { st.sel = st.sel.filter(p => String(p.user_id) !== b.dataset.id); pintarChips(); revisar(); },
        quitarExt: () => { st.ext.splice(Number(b.dataset.i), 1); pintarChips(); }, agregarExt: agregarExt, elegir: () => elegir(b.dataset.id) }[b.dataset.qm] || (() => {}))();
    });
    f.addEventListener('keydown', e => { if (e.key === 'Escape') cerrar(); });
    document.body.appendChild(f);
    return f;
  }
  function cerrar() { const m = document.getElementById('qc-modal'); if (m) m.remove(); }

  function cuerpoForm(ed) {
    const img = st.img !== null ? st.img : (ed?.image_url || '');
    const mod = ed?.modality || 'presencial';
    return `<div class="qc-form">
      <div class="g"><label>Nombre de la reunión *</label><input id="qc-titulo" autocomplete="off" value="${esc(ed?.title || '')}"></div>
      <div class="g f3"><div><label>Fecha *</label><input type="date" id="qc-fecha" value="${ed?.meeting_date || ''}"></div><div><label>Inicio *</label><input type="time" id="qc-ini" value="${ed ? ed.start_time.slice(0, 5) : ''}"></div><div><label>Fin *</label><input type="time" id="qc-fin" value="${ed ? ed.end_time.slice(0, 5) : ''}"></div></div>
      <div class="g f2"><div><label>Tipo de reunión</label><select id="qc-tipo"><option value="">— Seleccionar —</option>${[...new Set([...TIPOS, ...(ed?.meeting_type ? [ed.meeting_type] : [])])].map(t => `<option ${ed?.meeting_type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
        <div><label>Modalidad</label><select id="qc-mod"><option value="presencial" ${mod === 'presencial' ? 'selected' : ''}>Presencial</option><option value="virtual" ${mod === 'virtual' ? 'selected' : ''}>Virtual</option></select></div></div>
      <div class="g"><label>Motivo</label><input id="qc-motivo" autocomplete="off" value="${esc(ed?.motivo || '')}"></div>
      <div class="g"><label>Descripción</label><textarea id="qc-desc" rows="2">${esc(ed?.description || '')}</textarea></div>
      <div class="g"><label id="qc-lug-l">${mod === 'virtual' ? 'Link de la reunión' : 'Dirección'}</label><input id="qc-lug" autocomplete="off" placeholder="${mod === 'virtual' ? 'Link de Zoom, Meet, Teams...' : 'Sala de reuniones, dirección...'}" value="${esc(ed?.location || '')}"></div>
      <div class="g"><label>Imagen del evento (opcional)</label>
        ${img ? `<div style="position:relative;display:inline-block;margin-bottom:6px"><img src="${esc(img)}" alt="" style="border-radius:8px;max-height:110px;border:1px solid var(--border);display:block"><button type="button" data-qm="quitarImg" title="Quitar imagen" style="position:absolute;top:-6px;right:-6px;background:#fff;border:1px solid var(--border);border-radius:50%;width:22px;height:22px;display:grid;place-items:center">${ic('x', 11)}</button></div>` : ''}
        <input type="file" id="qc-img" accept="image/*" style="border:0;padding:0"><div id="qc-img-st" style="font-size:12px;color:var(--muted);margin-top:4px"></div></div>
      <div class="g"><label>Participantes internos</label><div style="position:relative"><input id="qc-buscar" placeholder="Buscar por nombre, cargo o área..." autocomplete="off"><div id="qc-dir" class="qc-dir" hidden></div></div><div class="qc-chips" id="qc-sel"></div></div>
      <div class="g"><label>Participante externo (cliente, proveedor...)</label><div style="display:flex;gap:8px"><input id="qc-ext-n" placeholder="Nombre" autocomplete="off" style="flex:1"><select id="qc-ext-k" style="width:auto">${EXTERNOS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><button type="button" class="btn btn-sec" data-qm="agregarExt" title="Agregar">${ic('mas')}</button></div><div class="qc-chips" id="qc-ext"></div></div>
      <div id="qc-conf"></div></div>`;
  }
  function enlazarForm() {
    ['qc-fecha', 'qc-ini', 'qc-fin', 'qc-mod'].forEach(id => document.getElementById(id).addEventListener('change', revisar));
    document.getElementById('qc-mod').addEventListener('change', e => { const v = e.target.value === 'virtual'; document.getElementById('qc-lug-l').textContent = v ? 'Link de la reunión' : 'Dirección'; document.getElementById('qc-lug').placeholder = v ? 'Link de Zoom, Meet, Teams...' : 'Sala de reuniones, dirección...'; });
    document.getElementById('qc-buscar').addEventListener('input', e => buscarDir(e.target.value));
    document.getElementById('qc-ext-n').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); agregarExt(); } });
    document.getElementById('qc-img').addEventListener('change', subirImg);
    pintarChips();
  }
  function leerForm() {
    const v = id => document.getElementById(id)?.value || '';
    return { title: v('qc-titulo').trim(), date: v('qc-fecha'), start_time: v('qc-ini'), end_time: v('qc-fin'), meeting_type: v('qc-tipo'), modality: v('qc-mod') || 'presencial', location: v('qc-lug').trim(), motivo: v('qc-motivo').trim(), description: v('qc-desc').trim() };
  }
  function repintarForm() {
    const datos = leerForm(); const ed = st.editando ? st.reuniones.find(m => m.id === st.editando) : null;
    document.getElementById('qc-cuerpo').innerHTML = cuerpoForm({ ...(ed || {}), title: datos.title, meeting_date: datos.date, start_time: datos.start_time || '', end_time: datos.end_time || '', meeting_type: datos.meeting_type, modality: datos.modality, location: datos.location, motivo: datos.motivo, description: datos.description });
    enlazarForm(); revisar();
  }

  function abrirForm(id) {
    const ed = id ? st.reuniones.find(m => m.id === id) : null;
    if (id && (!ed || ed.visibility === 'busy_only')) return;
    st.editando = id || null; st.conf = []; st.img = null;
    st.sel = ed ? (ed.participants || []).filter(p => p.participant_type === 'internal').map(p => ({ user_id: p.user_id, nombre: p.user_name, area: p.user_area })) : [];
    st.ext = ed ? (ed.participants || []).filter(p => p.participant_type === 'external').map(p => ({ name: p.external_name, kind: p.external_kind })) : [];
    modal(ed ? 'Editar reunión' : 'Nueva reunión', ed ? ed.title : 'Programar reunión de OCM', cuerpoForm(ed), true);
    enlazarForm();
    if (ed && ed.location_oculto) {
      const lug = document.getElementById('qc-lug'); lug.disabled = true; lug.value = ''; lug.placeholder = 'Oculto hasta que confirmes tu asistencia (se conserva al guardar)';
    }
    if (ed && (internos(ed).length >= 2 || ed.resultado)) {
      ['qc-fecha', 'qc-ini', 'qc-fin'].forEach(i => { const x = document.getElementById(i); if (x) x.disabled = true; });
      const g = document.getElementById('qc-fecha').closest('.g');
      g.insertAdjacentHTML('afterend', `<p style="font-size:12px;color:var(--muted);margin:-4px 0 12px">${ed.resultado ? 'La actividad ya fue cerrada: su horario no cambia.' : 'Con 2 o más participantes, la fecha y la hora solo cambian con «Gestionar › Postergar», cuando todos aceptan.'}</p>`);
    }
    document.getElementById('qc-titulo').focus();
  }

  function pintarChips() {
    const s = document.getElementById('qc-sel'), x = document.getElementById('qc-ext'); if (!s) return;
    s.innerHTML = st.sel.length ? st.sel.map(p => `<span class="qc-chip">${esc(nombreDe(p) || p.nombre)}${p.area ? ' — ' + esc(p.area) : ''}<button type="button" data-qm="quitar" data-id="${p.user_id}" title="Quitar">${ic('x', 11)}</button></span>`).join('') : '<span style="font-size:12px;color:var(--muted)">Sin participantes internos</span>';
    x.innerHTML = st.ext.map((p, i) => `<span class="qc-chip ext">${esc(p.name)} (${esc((EXTERNOS.find(k => k[0] === p.kind) || [])[1] || p.kind)})<button type="button" data-qm="quitarExt" data-i="${i}" title="Quitar">${ic('x', 11)}</button></span>`).join('');
  }
  function agregarExt() {
    const n = document.getElementById('qc-ext-n'), k = document.getElementById('qc-ext-k'); const v = n.value.trim(); if (!v) return;
    st.ext.push({ name: v, kind: k.value }); n.value = ''; pintarChips();
  }
  function buscarDir(q) {
    clearTimeout(tDir); const r = document.getElementById('qc-dir'); q = q.trim();
    if (!q) { r.hidden = true; r.innerHTML = ''; return; }
    tDir = setTimeout(async () => {
      try {
        st.dir = await pedir('/api/calendar/directory?q=' + encodeURIComponent(q));
        r.innerHTML = st.dir.length ? st.dir.map(p => `<div data-qm="elegir" data-id="${p.user_id}"><span>${esc(nombreDe(p))}</span><span style="color:var(--muted)">${esc(p.area || '—')}${p.cargo ? ' · ' + esc(p.cargo) : ''}</span></div>`).join('') : '<div style="color:var(--muted);cursor:default">Sin resultados</div>';
        r.hidden = false;
      } catch (_) { /* silencioso */ }
    }, 250);
  }
  function elegir(id) {
    const p = st.dir.find(x => String(x.user_id) === String(id));
    if (p && !st.sel.some(x => String(x.user_id) === String(p.user_id))) { st.sel.push(p); pintarChips(); revisar(); }
    const r = document.getElementById('qc-dir'); r.hidden = true; r.innerHTML = ''; document.getElementById('qc-buscar').value = '';
  }
  async function subirImg(e) {
    const file = e.target.files[0]; if (!file) return;
    const s = document.getElementById('qc-img-st'); s.textContent = 'Subiendo imagen...';
    try {
      const fd = new FormData(); fd.append('image', file);
      const d = await pedir('/api/calendar/meetings/image', { method: 'POST', body: fd });
      st.img = d.url; repintarForm(); aviso('Imagen subida');
    } catch (err) { s.textContent = ''; aviso('No se pudo subir la imagen: ' + err.message, true); }
  }
  async function revisar() {
    const d = leerForm(); const ids = st.sel.map(p => p.user_id); const g = document.getElementById('qc-guardar'); const box = document.getElementById('qc-conf');
    if (!box) return;
    if (!d.date || !d.start_time || !d.end_time || !ids.length || d.end_time <= d.start_time) { st.conf = []; box.innerHTML = ''; if (g) g.disabled = false; return; }
    const t = ++st.chk; let conf = [];
    try { conf = (await pedir('/api/calendar/check-availability', { method: 'POST', body: JSON.stringify({ date: d.date, start_time: d.start_time, end_time: d.end_time, participant_ids: ids, exclude_meeting_id: st.editando || undefined, modality: d.modality }) })).conflicts || []; } catch (_) { conf = []; }
    if (t !== st.chk) return;
    st.conf = conf;
    const li = c => `<li>${esc(c.user_name || 'Alguien')} (${esc(c.area || '—')}) ya tiene "${esc(c.meeting_name)}" de ${c.start_time.slice(0, 5)} a ${c.end_time.slice(0, 5)} (${c.date}).</li>`;
    const duros = conf.filter(c => c.hard), suaves = conf.filter(c => !c.hard);
    box.innerHTML = (duros.length ? `<div class="qc-conf duro"><b>${duros.length > 1 ? 'Se encontraron ' + duros.length + ' conflictos de horario:' : 'Conflicto de horario'}</b><ul>${duros.map(li).join('')}</ul></div>` : '')
      + (suaves.length ? `<div class="qc-conf suave"><b>Hay un cruce de horario (modalidad mixta)</b><ul>${suaves.map(li).join('')}</ul><p style="margin-top:6px">Al ser una presencial y una virtual, igual puedes guardar.</p></div>` : '');
    if (g) g.disabled = duros.length > 0;
  }
  async function guardar() {
    const d = leerForm();
    if (!d.title) return aviso('El nombre de la reunión es requerido', true);
    if (!d.date || !d.start_time || !d.end_time) return aviso('Fecha y horario son requeridos', true);
    if (d.end_time <= d.start_time) return aviso('La hora de fin debe ser posterior a la de inicio', true);
    if (!st.sel.length && !st.ext.length) return aviso('Selecciona al menos un participante', true);
    const ed = st.editando ? st.reuniones.find(m => m.id === st.editando) : null;
    const payload = { ...d, ...(ed?.location_oculto ? { location_oculto: true } : {}), area: ed?.area || PROPIA, image_url: st.img !== null ? (st.img || null) : (ed?.image_url || null), participants: st.sel.map(p => ({ user_id: p.user_id })), external_participants: st.ext };
    const g = document.getElementById('qc-guardar'); if (g) g.disabled = true;
    try {
      if (st.editando) { await pedir('/api/calendar/meetings/' + st.editando, { method: 'PUT', body: JSON.stringify(payload) }); aviso('Reunión actualizada'); }
      else { await pedir('/api/calendar/meetings', { method: 'POST', body: JSON.stringify(payload) }); aviso('Reunión programada'); }
      cerrar(); cargar();
    } catch (err) {
      if (g) g.disabled = false;
      if (err.data?.conflicts) { st.conf = err.data.conflicts; revisar(); }
      aviso('No se pudo guardar: ' + err.message, true);
    }
  }
  async function cancelar(id) {
    const m = st.reuniones.find(x => x.id === id);
    if (!m || !confirm(`¿Cancelar la reunión "${m.title}"? Se liberará el horario de los participantes.`)) return;
    try { await pedir('/api/calendar/meetings/' + id + '/cancel', { method: 'POST' }); aviso('Reunión cancelada'); cargar(); } catch (err) { aviso(err.message, true); }
  }
  async function borrar(id) {
    const m = st.reuniones.find(x => x.id === id);
    if (!m || !confirm(`¿Eliminar la reunión "${m.title}"? Esta acción no se puede deshacer.`)) return;
    try { await pedir('/api/calendar/meetings/' + id, { method: 'DELETE' }); aviso('Reunión eliminada'); cargar(); } catch (err) { aviso(err.message, true); }
  }
  function ver(id) {
    const m = st.reuniones.find(x => x.id === id); if (!m || m.visibility === 'busy_only') return;
    const ps = (m.participants || []).map(p => `<li>${persona(p)}${p.participant_type === 'external' ? ' (externo)' : ''}</li>`).join('');
    modal(etiquetaArea(m.area) + ' · ' + new Date(m.meeting_date + 'T12:00:00').toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' }), m.title, `<div class="qc-det">
      ${m.image_url ? `<img src="${esc(m.image_url)}" alt="" style="width:100%;max-height:220px;object-fit:cover;border-radius:10px;border:1px solid var(--border);margin-bottom:10px">` : ''}
      <p><b>Horario:</b> ${m.start_time.slice(0, 5)} — ${m.end_time.slice(0, 5)}</p>
      ${m.meeting_type ? `<p><b>Tipo:</b> ${esc(m.meeting_type)}</p>` : ''}
      <p>${modalidad(m)} <span class="qc-bd ${m.status === 'cancelled' ? 'no' : 'ok'}">${ESTADOS[m.status] || 'Programada'}</span></p>
      ${m.location ? `<p><b>${m.modality === 'virtual' ? 'Link' : 'Dirección'}:</b> ${esc(m.location)}</p>` : m.location_oculto ? `<p style="color:#b45309">${ic('candado', 12)} ${m.modality === 'virtual' ? 'El link' : 'La dirección'} se muestra cuando confirmes tu asistencia (botón Gestionar).</p>` : ''}
      ${m.motivo ? `<p><b>Motivo:</b> ${esc(m.motivo)}</p>` : ''}
      ${m.description ? `<p><b>Descripción:</b></p><p style="white-space:pre-wrap">${esc(m.description)}</p>` : ''}
      <p><b>Participantes:</b></p><ul>${ps || '<li>Sin participantes</li>'}</ul>
      <p style="color:var(--muted);margin-top:10px">Programada por ${esc(m.created_by_name || '—')}</p>
      ${soyParte(m) ? `<button type="button" class="btn btn-primary" style="margin-top:10px" onclick="window.qbCalendario.gestionar('${esc(m.id)}')">${ic('check', 14)} Gestionar asistencia / cierre / postergación</button>` : ''}</div>`, false);
  }

  function actividadHoy(m) {
    const horario = esc(m.start_time.slice(0, 5) + '–' + m.end_time.slice(0, 5));
    if (m.visibility === 'busy_only') return `<div class="qc-hoy-actividad">${horario} · Ocupado</div>`;
    const participantes = (m.participants || []).map(p => `<li>${persona(p)}</li>`).join('');
    const notas = [m.motivo, m.description].filter(Boolean).map(nota => `<p style="white-space:pre-wrap">${esc(nota)}</p>`).join('');
    return `<details class="qc-hoy-actividad">
      <summary><time>${horario}</time> · ${esc(m.title)}</summary>
      <div class="qc-hoy-estado">${estadoBadges(m)}</div>
      <div class="qc-det">
        <p>${esc(etiquetaArea(m.area))}${m.meeting_type ? ' · ' + esc(m.meeting_type) : ''}</p>
        <p>${modalidad(m)}${m.location && !m.location_oculto ? ' · ' + esc(m.location) : ''}</p>
        ${notas}
        ${participantes ? `<p><strong>Participantes</strong></p><ul>${participantes}</ul>` : ''}
        ${soyParte(m) ? `<button type="button" class="btn btn-primary" data-qc-hoy-gestionar="${esc(m.id)}">Gestionar actividad</button>` : ''}
      </div>
    </details>`;
  }

  let pintarAvisos = () => {};
  let avisos = [];
  function actualizarAvisos(datos) {
    avisos = datos.filter(a => !a.leida && a.tipo === 'agenda_recordatorio' &&
      Date.now() - new Date(a.creada).getTime() < 16 * 60000);
    pintarAvisos();
  }

  function montarAgendaHoy() {
    if (!tok() || document.querySelector('.qc-hoy-btn')) return;
    montarCss();
    const boton = document.createElement('button');
    boton.type = 'button';
    boton.className = 'qc-hoy-btn';
    boton.title = 'Agenda de hoy';
    boton.setAttribute('aria-label', boton.title);
    boton.setAttribute('aria-controls', 'qc-agenda-hoy');
    boton.setAttribute('aria-expanded', 'false');
    boton.innerHTML = ic('cal', 22) + '<span class="qbn-n" aria-hidden="true" hidden></span>';
    const panel = document.createElement('section');
    panel.id = 'qc-agenda-hoy';
    panel.className = 'qc-hoy';
    panel.hidden = true;
    panel.setAttribute('aria-labelledby', 'qc-agenda-hoy-titulo');
    panel.innerHTML = `<div class="qc-hoy-cab"><div><h2 id="qc-agenda-hoy-titulo">Agenda de hoy</h2><time></time></div><button type="button" class="qc-hoy-cerrar" aria-label="Cerrar agenda de hoy">${ic('x')}</button></div><div class="qc-hoy-avisos" aria-live="polite"></div><div class="qc-hoy-lista"></div>${PROPIA === 'ODACL' ? '<div class="qc-hoy-cab"><button type="button" class="btn" data-qc-agenda-completa>Abrir Mi agenda</button></div>' : ''}`;
    const cerrarBtn = panel.querySelector('button');
    const fecha = panel.querySelector('time');
    const lista = panel.querySelector('.qc-hoy-lista');
    const avisosPanel = panel.querySelector('.qc-hoy-avisos');
    const contador = boton.querySelector('.qbn-n');
    const contarActividades = PROPIA === 'OCM';
    let consulta = 0;
    function mostrarCantidad(total) {
      contador.hidden = total === 0;
      contador.textContent = total > 99 ? '99+' : total;
      const etiqueta = total === 1 ? 'actividad pendiente' : 'actividades pendientes';
      boton.setAttribute('aria-label', total ? boton.title + ': ' + total + ' ' + etiqueta : boton.title);
    }
    pintarAvisos = () => {
      if (!contarActividades) {
        contador.hidden = !avisos.length;
        contador.textContent = avisos.length;
        boton.setAttribute('aria-label', boton.title + (avisos.length ? ' · ' + avisos.length + ' recordatorios' : ''));
      }
      avisosPanel.innerHTML = avisos.map(a => `<div class="qc-hoy-aviso"><strong>${esc(a.titulo)}</strong><p>${esc(a.texto)}</p><button type="button" data-qc-aviso="${esc(a.id)}">Ver actividad</button></div>`).join('');
    };
    avisosPanel.onclick = e => {
      const b = e.target.closest('[data-qc-aviso]');
      const aviso = b && avisos.find(a => String(a.id) === b.dataset.qcAviso);
      if (!aviso) return;
      cerrar(true);
      gestionar(aviso.referencia);
      window.qbNotif?.leer(aviso.id);
    };
    pintarAvisos();

    function cerrar(devolverFoco) {
      panel.hidden = true;
      boton.setAttribute('aria-expanded', 'false');
      if (devolverFoco) boton.focus();
    }

    async function cargarHoy(soloContador = false) {
      const actual = ++consulta;
      const hoy = new Date();
      const partes = new Intl.DateTimeFormat('en', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(hoy);
      const iso = ['year', 'month', 'day'].map(tipo => partes.find(p => p.type === tipo).value).join('-');
      fecha.dateTime = iso;
      fecha.textContent = hoy.toLocaleDateString('es-PE', { timeZone: 'America/Lima', dateStyle: 'full' });
      if (!soloContador) lista.innerHTML = '<p role="status">Cargando actividades…</p>';
      try {
        const p = new URLSearchParams({ mine: 'true', date_from: iso, date_to: iso });
        const actividades = await pedir('/api/calendar/meetings?' + p);
        if (actual !== consulta) return;
        if (contarActividades) mostrarCantidad(actividades.filter(m => ['scheduled', 'confirmed', 'in_progress'].includes(m.status)).length);
        if (soloContador || panel.hidden) return;
        lista.innerHTML = actividades.length ? actividades.map(actividadHoy).join('') : '<p role="status">No tienes actividades agendadas para hoy.</p>';
      } catch (error) {
        if (!soloContador && !panel.hidden && actual === consulta) lista.innerHTML = `<p role="alert">${esc(error.message)}</p><button type="button" class="btn" data-qc-reintentar>Reintentar</button>`;
      }
    }

    boton.addEventListener('click', () => {
      if (!panel.hidden) return cerrar(true);
      panel.hidden = false;
      boton.setAttribute('aria-expanded', 'true');
      cerrarBtn.focus();
      cargarHoy();
      window.qbNotif?.recargar();
    });
    cerrarBtn.addEventListener('click', () => cerrar(true));
    panel.querySelector('[data-qc-agenda-completa]')?.addEventListener('click', () => {
      cerrar(false);
      abrirAgendaCompleta(boton);
    });
    lista.addEventListener('click', e => {
      if (e.target.closest('[data-qc-reintentar]')) cargarHoy();
      const accion = e.target.closest('[data-qc-hoy-gestionar]');
      if (accion) { cerrar(true); gestionar(accion.dataset.qcHoyGestionar); }
    });
    document.addEventListener('click', e => {
      if (!panel.hidden && !panel.contains(e.target) && !boton.contains(e.target)) cerrar(false);
    });
    document.addEventListener('keydown', e => { if (!panel.hidden && e.key === 'Escape') cerrar(true); });
    document.body.append(boton, panel);
    if (contarActividades) {
      const consultarContador = () => {
        if (!document.hidden && panel.hidden && tok()) cargarHoy(true);
      };
      consultarContador();
      setInterval(consultarContador, 60000);
      document.addEventListener('visibilitychange', consultarContador);
    }
  }

  function abrirAgendaCompleta(origen) {
    const ventana = document.createElement('div');
    ventana.className = 'qc-cal-ventana';
    ventana.innerHTML = `<section role="dialog" aria-modal="true" aria-labelledby="qc-cal-titulo"><div class="qc-cal-cab"><h2 id="qc-cal-titulo">Calendario</h2><button type="button" class="qc-hoy-cerrar" aria-label="Cerrar calendario">${ic('x')}</button></div><div></div></section>`;
    const cerrarBtn = ventana.querySelector('button');
    function salir() { ventana.remove(); origen.focus(); }
    cerrarBtn.onclick = salir;
    ventana.onclick = e => { if (e.target === ventana) salir(); };
    ventana.onkeydown = e => { if (e.key === 'Escape') salir(); };
    document.body.append(ventana);
    window.qbCalendario.render(ventana.querySelector('section').lastElementChild);
    cerrarBtn.focus();
  }

  function mostrarPendientes(pend, onCambio) {
    return cargarGestion().then(agenda => {
      if (pend.isConnected) return agenda.pendientes(pend, { onCambio });
    }).catch(() => {
      if (!pend.isConnected) return;
      pend.hidden = false;
      pend.innerHTML = '<p class="qc-agenda-error" role="alert">No se pudieron cargar los pendientes. <button type="button">Reintentar</button></p>';
      pend.querySelector('button').onclick = () => mostrarPendientes(pend, onCambio);
    });
  }

  function organizarAgenda(lista, recargar, previo) {
    if (!lista?.isConnected) return;
    montarCss();
    if (!lista.closest('.qc-agenda-adaptada')) {
      const layout = document.createElement('div');
      layout.className = 'qc-agenda qc-agenda-adaptada';
      layout.innerHTML = `<div class="qc-agenda-grid">
        <div class="qc-agenda-pend" role="region" aria-label="Pendientes de mi agenda" tabindex="0" hidden></div>
        <section class="qc-agenda-fechas" aria-label="Actividades por fecha" tabindex="0"><div class="qc-agenda-cab">${ic('cal', 18)}<h3>Actividades por fecha</h3></div></section>
      </div>`;
      lista.before(layout);
      if (previo?.panel) {
        layout.querySelector('.qc-agenda-pend').replaceWith(previo.panel);
        previo.panel.scrollTop = previo.posicion;
      }
      layout.querySelector('.qc-agenda-fechas').append(lista);
      lista.classList.add('qc-agenda-lista-local');
    }
    mostrarPendientes(lista.closest('.qc-agenda-adaptada').querySelector('.qc-agenda-pend'), recargar);
  }

  function restaurarAgenda(lista) {
    const layout = lista?.closest('.qc-agenda-adaptada');
    if (!layout) return;
    layout.replaceWith(lista);
    lista.classList.remove('qc-agenda-lista-local');
  }

  window.qbCalendario = {
    render(el) {
      st.modo = 'mine';
      st.sem = 0;
      render(el);
    },
    gestionar,
    organizarAgenda,
    restaurarAgenda,
    actualizarAvisos,
  };
  if (PROPIA === 'OCM') window.ocmCalendario = window.qbCalendario;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montarAgendaHoy, { once: true });
  else montarAgendaHoy();
})();
