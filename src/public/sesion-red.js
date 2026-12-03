/* ============================================================
   Política de sesión de QUBIRA — componente compartido.
     <script src="…/api/public/sesion-red.js" data-token="dst_token" defer></script>
   data-token: clave(s) de localStorage con el token, separadas por coma.

   Las sesiones de "Red de empresa" no usan el cierre por inactividad de
   10 min de los paneles:
     · primer ingreso en el equipo → sin cierre por inactividad
     · ingreso con rostro          → 2 h sin actividad (lo define DST)
   Este script lee esa política de /api/auth/me y la publica en
   window.QubiraSesion.inactividadMs (null = la del panel, Infinity = sin
   límite, N = milisegundos). El vigilante de inactividad de cada panel la
   consulta en cada tick. Además, cuando la persona usa el panel, avisa al
   servidor (?actividad=1) para que el cierre del servidor cuente solo la
   actividad real y no los latidos automáticos.
   ============================================================ */
(function () {
  'use strict';
  var yo = document.currentScript;
  var SRC = (yo && yo.src) || '';
  var API = SRC.replace(/\/api\/public\/sesion-red\.js.*$/, '') || 'https://api-qubira.onrender.com';
  var CLAVES = String((yo && yo.getAttribute('data-token')) || 'token').split(',').map(function (s) { return s.trim(); });
  var token = function () { for (var i = 0; i < CLAVES.length; i++) { try { var t = localStorage.getItem(CLAVES[i]); if (t) return t; } catch (e) { /* sin almacenamiento */ } } return null; };

  var estado = window.QubiraSesion = window.QubiraSesion || { inactividadMs: null, metodo: null };
  var huboActividad = false;
  ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'].forEach(function (ev) {
    document.addEventListener(ev, function () { huboActividad = true; }, { passive: true });
  });

  function consultar(conActividad) {
    var t = token(); if (!t) return;
    fetch(API + '/api/auth/me' + (conActividad ? '?actividad=1' : ''), { cache: 'no-store', headers: { Authorization: 'Bearer ' + t } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var s = j && j.user && j.user.sesion; if (!s) return;
        var m = s.inactividad_min;
        estado.metodo = s.metodo || null;
        estado.inactividadMs = m === 0 ? Infinity : (m > 0 ? m * 60000 : null);
      })
      .catch(function () { /* sin red: se reintenta luego */ });
  }

  consultar(true);
  setInterval(function () {
    // Solo las sesiones con política propia necesitan reportar actividad
    if (huboActividad && estado.inactividadMs !== null && !document.hidden) { huboActividad = false; consultar(true); }
  }, 60000);
})();
