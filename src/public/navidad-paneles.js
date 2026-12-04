/* ============================================================
   Modo navideño de la barra lateral de los módulos de QUBIRA.
   Se sirve en /api/public/navidad.js y lo carga estado.js, que ya
   está en todos los módulos (no hay que tocar cada panel).
   - Activo del 1 de diciembre al 6 de enero (hora de Lima). ?navidad=1 lo fuerza.
   - Guirnalda de luces arriba, gorro en el logo y nieve suave dentro de la barra.
   - No cambia la estructura de la barra: todo va en capas encima, sin recibir clics.
   - Con "reducir movimiento" no cae nieve ni parpadean las luces.
   ============================================================ */
(function () {
  'use strict';
  if (window.__qbNavidad) return; window.__qbNavidad = 1;
  var forzar = /[?&]navidad=1\b/.test(location.search);
  var hoy = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Lima' }));
  var mes = hoy.getMonth(), dia = hoy.getDate();
  if (!forzar && !(mes === 11 || (mes === 0 && dia <= 6))) return;

  var quieto = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var sinNieve = false; try { sinNieve = localStorage.getItem('qubira_nieve') === '0'; } catch (e) { /* sin almacenamiento */ }
  var COLORES = ['#ef4444', '#facc15', '#22c55e', '#38bdf8', '#f97316', '#e879f9'];

  var st = document.createElement('style');
  st.textContent =
    '.qbn-capa{position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:30}' +
    '.qbn-guirnalda{position:absolute;left:0;right:0;top:0;height:17px}' +
    '.qbn-guirnalda svg{position:absolute;left:0;top:0;width:100%;height:17px}' +
    '.qbn-luz{position:absolute;top:4px;width:6px;height:9px;margin-left:-3px;border-radius:50% 50% 50% 50%/40% 40% 60% 60%;box-shadow:0 0 6px currentColor}' +
    '.qbn-luz::before{content:"";position:absolute;left:1.5px;top:-2px;width:3px;height:3px;border-radius:1px;background:#94a3b8}' +
    '@keyframes qbn-brillo{0%,100%{opacity:1;box-shadow:0 0 7px currentColor}50%{opacity:.4;box-shadow:none}}' +
    '.qbn-anim .qbn-luz{animation:qbn-brillo 1.8s ease-in-out infinite}' +
    '.qbn-nieve{position:absolute;inset:0;width:100%;height:100%}' +
    '.qbn-gorro{position:absolute;transform:rotate(-24deg);filter:drop-shadow(0 2px 2px rgba(0,0,0,.35));transition:left .3s,top .3s}' +
    '@media print{.qbn-capa{display:none!important}}';
  document.head.appendChild(st);

  function guirnalda(n) {
    var paso = 1000 / n, cable = 'M0,1 ', luces = '';
    for (var i = 0; i < n; i++) {
      cable += 'Q' + (i * paso + paso / 2) + ',10 ' + ((i + 1) * paso) + ',1 ';
      var c = COLORES[i % COLORES.length];
      luces += '<i class="qbn-luz" style="left:' + ((i + 0.5) / n * 100).toFixed(3) + '%;color:' + c + ';background:' + c + ';animation-delay:' + ((i % 5) * 0.35).toFixed(2) + 's"></i>';
    }
    var d = document.createElement('div');
    d.className = 'qbn-guirnalda' + (quieto ? '' : ' qbn-anim');
    d.innerHTML = '<svg viewBox="0 0 1000 17" preserveAspectRatio="none"><path d="' + cable + '" fill="none" stroke="#94a3b8" stroke-width="1.1" vector-effect="non-scaling-stroke"/></svg>' + luces;
    return d;
  }

  function gorroSvg() {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 40 34'); s.setAttribute('class', 'qbn-gorro');
    s.innerHTML = '<path d="M6 26C8 14 16 4 28 5c5 .4 8 4 7 9-2-3-5-4-8-3 1 5 1 10 0 15z" fill="#dc2626"/>' +
      '<path d="M15 9c4-3 9-4 13-3" stroke="#f87171" stroke-width="1.6" fill="none" stroke-linecap="round"/>' +
      '<rect x="3" y="24" width="27" height="7" rx="3.5" fill="#f8fafc"/><circle cx="35" cy="15" r="4" fill="#f8fafc"/>';
    return s;
  }

  /* Nieve dentro de la barra: pocos copos, lentos */
  function nieve(capa) {
    var cv = document.createElement('canvas'); cv.className = 'qbn-nieve'; capa.insertBefore(cv, capa.firstChild);
    var ctx = cv.getContext('2d'), copos = [], w = 0, h = 0, id = 0;
    var nuevo = function (arriba) { return { x: Math.random() * w, y: arriba ? -6 : Math.random() * h, r: 0.8 + Math.random() * 1.8, v: 0.25 + Math.random() * 0.55, f: Math.random() * 6.28, a: 0.35 + Math.random() * 0.45 }; };
    var medir = function () {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = capa.clientWidth; h = capa.clientHeight;
      cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var n = Math.round(Math.max(10, Math.min(40, w * h / 9000)));
      copos = []; for (var i = 0; i < n; i++) copos.push(nuevo(false));
    };
    var cuadro = function () {
      if (!capa.isConnected) return;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#ffffff';
      for (var i = 0; i < copos.length; i++) {
        var c = copos[i];
        c.y += c.v; c.f += 0.01; c.x += Math.sin(c.f) * 0.25;
        if (c.y > h + 4) copos[i] = c = nuevo(true);
        ctx.globalAlpha = c.a; ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, 6.283); ctx.fill();
      }
      ctx.globalAlpha = 1;
      id = requestAnimationFrame(cuadro);
    };
    medir(); id = requestAnimationFrame(cuadro);
    document.addEventListener('visibilitychange', function () { cancelAnimationFrame(id); if (!document.hidden && capa.isConnected) id = requestAnimationFrame(cuadro); });
    return medir;
  }

  function decorar(aside) {
    if (aside.__qbn && aside.__qbn.capa.isConnected) return aside.__qbn;
    if (getComputedStyle(aside).position === 'static') aside.style.position = 'relative';
    var capa = document.createElement('div'); capa.className = 'qbn-capa'; capa.setAttribute('aria-hidden', 'true');
    capa.appendChild(guirnalda(aside.clientWidth < 120 ? 5 : 14));
    var gorro = gorroSvg(); capa.appendChild(gorro);
    aside.appendChild(capa);
    var remedir = (!quieto && !sinNieve) ? nieve(capa) : null; // ya dentro de la barra, para medirla bien
    var estado = { capa: capa, gorro: gorro, remedir: remedir, ancho: aside.clientWidth, w: capa.clientWidth, h: capa.clientHeight };
    aside.__qbn = estado;
    if (window.ResizeObserver) new ResizeObserver(function () { ubicar(aside); }).observe(aside);
    return estado;
  }

  /* El gorro sigue al logo (la barra se contrae y algunos paneles la vuelven a dibujar) */
  function ubicar(aside) {
    var e = aside.__qbn; if (!e) return;
    var img = aside.querySelector('img');
    if (!img || !img.offsetWidth) { e.gorro.style.display = 'none'; }
    else {
      var a = aside.getBoundingClientRect(), r = img.getBoundingClientRect();
      var tam = Math.max(22, Math.min(34, r.width * 0.95));
      e.gorro.style.display = '';
      e.gorro.setAttribute('width', tam); e.gorro.setAttribute('height', Math.round(tam * 0.85));
      e.gorro.style.left = Math.round(r.left - a.left - tam * 0.32) + 'px';
      e.gorro.style.top = Math.max(1, Math.round(r.top - a.top + aside.scrollTop - tam * 0.5)) + 'px';
    }
    if (Math.abs(aside.clientWidth - e.ancho) > 20) { // contraída ↔ expandida
      e.ancho = aside.clientWidth;
      var vieja = e.capa.querySelector('.qbn-guirnalda');
      e.capa.replaceChild(guirnalda(e.ancho < 120 ? 5 : 14), vieja);
    }
    if (e.remedir && (e.capa.clientWidth !== e.w || e.capa.clientHeight !== e.h)) { e.w = e.capa.clientWidth; e.h = e.capa.clientHeight; e.remedir(); }
  }

  var pendiente = 0;
  function revisar() {
    pendiente = 0;
    var barras = document.querySelectorAll('[data-qb-sidebar]');
    for (var i = 0; i < barras.length; i++) { decorar(barras[i]); ubicar(barras[i]); }
  }
  function pronto() { if (!pendiente) pendiente = setTimeout(revisar, 120); }

  function iniciar() {
    revisar();
    new MutationObserver(function (lista) {
      for (var i = 0; i < lista.length; i++) {
        var t = lista[i].target;
        if (t.closest && t.closest('.qbn-capa')) continue; // cambios propios
        pronto(); return;
      }
    }).observe(document.body, { childList: true, subtree: true });
    addEventListener('resize', pronto);
    document.addEventListener('transitionend', function (e) { if (e.target && e.target.matches && e.target.matches('[data-qb-sidebar]')) pronto(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
