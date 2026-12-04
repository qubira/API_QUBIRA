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
    '@keyframes qx-titila{0%,100%{opacity:1}50%{opacity:.15}}' +
    '.qbn-anim2 .qx-titila{animation:qx-titila 2.2s ease-in-out infinite}' +
    '.qbn-fondo{position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:hidden}' +
    '.qbn-arbol{position:absolute;right:-12px;width:min(150px,58%);opacity:.24;transition:bottom .3s}' +
    '.qbn-arbol svg{display:block;width:100%;height:auto}' +
    '@media print{.qbn-capa,.qbn-fondo{display:none!important}}';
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

  /* Árbol de Navidad (SVG). p = prefijo único para los degradados */
  function arbolSvg(p) {
    var adornos = [[92,92,'r'],[129,97,'o'],[110,72,'a'],[74,150,'o'],[143,148,'r'],[108,132,'a'],[86,176,'a'],[134,178,'o'],
      [54,232,'r'],[92,214,'o'],[128,236,'a'],[166,226,'o'],[110,198,'r'],[150,206,'a'],[70,200,'o']];
    var col = { r: ['#fca5a5','#dc2626'], o: ['#fde68a','#d97706'], a: ['#bae6fd','#2563eb'] };
    var luces = [[100,58],[121,64],[84,118],[118,112],[150,125],[64,180],[100,160],[160,170],[40,250],[78,246],[118,256],[180,246],[98,236],[140,224]];
    var s = '<svg viewBox="0 0 220 300" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs>' +
      '<linearGradient id="' + p + 'v" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22c55e"/><stop offset=".55" stop-color="#15803d"/><stop offset="1" stop-color="#14532d"/></linearGradient>' +
      '<radialGradient id="' + p + 'g"><stop offset="0" stop-color="#fde047" stop-opacity=".75"/><stop offset="1" stop-color="#fde047" stop-opacity="0"/></radialGradient>';
    Object.keys(col).forEach(function (k) { s += '<radialGradient id="' + p + k + '" cx=".35" cy=".35" r=".7"><stop offset="0" stop-color="' + col[k][0] + '"/><stop offset="1" stop-color="' + col[k][1] + '"/></radialGradient>'; });
    s += '</defs>' +
      '<ellipse cx="110" cy="290" rx="100" ry="9" fill="#e2e8f0" opacity=".35"/>' +
      '<rect x="99" y="256" width="22" height="32" rx="3" fill="#78350f"/><rect x="99" y="256" width="8" height="32" rx="3" fill="#92400e"/>' +
      '<path d="M110 132L199 254Q155 242 110 258Q65 242 21 254Z" fill="url(#' + p + 'v)"/>' +
      '<path d="M110 80L174 170Q142 160 110 172Q78 160 46 170Z" fill="url(#' + p + 'v)"/>' +
      '<path d="M110 38L152 106Q131 100 110 108Q89 100 68 106Z" fill="url(#' + p + 'v)"/>' +
      '<g fill="none" stroke="#f8fafc" stroke-linecap="round" opacity=".55" stroke-width="3"><path d="M24 253Q66 242 110 257Q154 242 196 253"/><path d="M49 169Q78 160 110 171Q142 160 171 169"/><path d="M71 105Q89 100 110 107Q131 100 149 105"/></g>' +
      '<g fill="none" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" opacity=".9"><path d="M80 96Q112 116 141 90"/><path d="M60 154Q108 184 158 146"/><path d="M38 236Q110 268 186 226"/></g>';
    adornos.forEach(function (a) { s += '<circle cx="' + a[0] + '" cy="' + a[1] + '" r="5.2" fill="url(#' + p + a[2] + ')"/><circle cx="' + (a[0] - 1.6) + '" cy="' + (a[1] - 1.8) + '" r="1.3" fill="#fff" opacity=".8"/>'; });
    luces.forEach(function (l, i) { s += '<circle class="qx-titila" cx="' + l[0] + '" cy="' + l[1] + '" r="1.9" fill="#fef9c3" style="animation-delay:' + ((i % 7) * 0.31).toFixed(2) + 's"/>'; });
    s += '<circle cx="110" cy="32" r="26" fill="url(#' + p + 'g)"/>' +
      '<path d="M110 16l4.6 9.6 10.5 1.4-7.7 7.3 1.9 10.4L110 39.6l-9.3 5.1 1.9-10.4-7.7-7.3 10.5-1.4z" fill="#facc15" stroke="#fde68a" stroke-width="1"/></svg>';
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
    if (aside.__qbn && aside.__qbn.capa.isConnected && aside.__qbn.fondo.isConnected) return aside.__qbn;
    if (getComputedStyle(aside).position === 'static') aside.style.position = 'relative';
    var capa = document.createElement('div'); capa.className = 'qbn-capa'; capa.setAttribute('aria-hidden', 'true');
    capa.appendChild(guirnalda(aside.clientWidth < 120 ? 5 : 14));
    var gorro = gorroSvg(); capa.appendChild(gorro);
    aside.appendChild(capa);
    // Árbol de fondo: detrás del menú (isolation crea la capa propia de la barra)
    aside.style.isolation = 'isolate';
    var fondo = document.createElement('div'); fondo.className = 'qbn-fondo' + (quieto ? '' : ' qbn-anim2'); fondo.setAttribute('aria-hidden', 'true');
    fondo.innerHTML = '<div class="qbn-arbol">' + arbolSvg('qbn' + Math.random().toString(36).slice(2, 7)) + '</div>';
    aside.insertBefore(fondo, aside.firstChild);
    var remedir = (!quieto && !sinNieve) ? nieve(capa) : null; // ya dentro de la barra, para medirla bien
    var estado = { fondo: fondo, capa: capa, gorro: gorro, remedir: remedir, ancho: aside.clientWidth, w: capa.clientWidth, h: capa.clientHeight };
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
    // El árbol queda justo encima del pie de la barra (usuario, Módulos, Salir); oculto si la barra está contraída
    var arbol = e.fondo.firstChild, pie = null;
    for (var k = aside.children.length - 1; k >= 0; k--) { var h = aside.children[k]; if (h !== e.capa && h !== e.fondo && h.offsetHeight) { pie = h; break; } }
    arbol.style.display = aside.clientWidth < 150 ? 'none' : '';
    arbol.style.bottom = ((pie && pie.offsetHeight < aside.clientHeight / 2 ? pie.offsetHeight : 0) + 6) + 'px';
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
        if (t.closest && t.closest('.qbn-capa,.qbn-fondo')) continue; // cambios propios
        pronto(); return;
      }
    }).observe(document.body, { childList: true, subtree: true });
    addEventListener('resize', pronto);
    document.addEventListener('transitionend', function (e) { if (e.target && e.target.matches && e.target.matches('[data-qb-sidebar]')) pronto(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
