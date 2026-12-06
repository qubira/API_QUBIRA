/* ============================================================
   Descarga e impresión seguras de documentos — componente compartido.
     <script src="…/api/public/doc-seguro.js" data-token="qc_token" data-modulo="ODN" defer></script>
   data-token : clave(s) de localStorage con el token, separadas por coma.
   data-modulo: sigla del panel (queda en la auditoría).

   Regla (ISO 27001 A.5.12, A.5.13, A.5.15, A.8.5, A.8.15):
     · Ver un documento no pide nada más.
     · Descargar o imprimir pide SIEMPRE el código de verificación en dos
       pasos, y la copia sale con marca de agua «Documento oficial ·
       confidencial · uso interno · prohibida su divulgación» y un pie de
       trazabilidad (código · quién · cuándo). Cada copia queda en la
       auditoría.
     · Ctrl + P sin pasar por el botón Imprimir imprime solo un aviso.

   API: window.QubiraDoc
     exigir(accion, meta)            → Promise<{usuario, emitido, traza}|null>
     imprimir(meta, fnImprimir?)     → pide 2FA, pone la marca y llama a window.print()
     imprimirConPermiso(ok, fn, meta)→ ya verificado (ok = resultado de exigir): marca + imprime
     marcaImpresionHtml(traza)       → HTML de la marca para imprimir en un iframe propio
     ventanaImpresion(meta)          → reemplazo de window.open('') para documentos escritos con document.write
     imprimirHtml(html, meta)        → pide 2FA e imprime ese HTML con marca en un iframe oculto
   meta.externo = true → documento que se entrega a terceros (CST, CTR, PRF): pide 2FA y
   queda auditado, pero sin la marca «uso interno» (su validez la dan el código y el QR).
     descargar(meta, crearBlob, nombre) → pide 2FA, crea el archivo (recibe la traza) y lo baja
     htmlWord(html, meta, traza)     → HTML de Word con franjas de marca de agua
     texto(txt, meta, traza)         → texto con encabezado y pie de marca
     marcarPdf(bytes, meta, traza)   → Promise<Blob> PDF con marca diagonal y pie
     marcarArchivo(blob, nombre, meta, traza) → Promise<{blob, nombre, marcado}> (PDF/imagen → PDF marcado)
   meta: { codigo, titulo, version, restriccion }
   ============================================================ */
(function () {
  'use strict';
  if (window.QubiraDoc) return;
  var yo = document.currentScript;
  var SRC = (yo && yo.src) || '';
  var API = SRC.replace(/\/api\/public\/doc-seguro\.js.*$/, '') || 'https://api-qubira.onrender.com';
  var CLAVES = String((yo && yo.getAttribute('data-token')) || 'token').split(',').map(function (s) { return s.trim(); });
  var MODULO = (yo && yo.getAttribute('data-modulo')) || '';
  var MARCA = 'DOCUMENTO OFICIAL · CONFIDENCIAL · USO INTERNO';
  var MARCA2 = 'PROHIBIDA SU DIVULGACIÓN O REPRODUCCIÓN';
  var PDFLIB = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js';

  function token() { for (var i = 0; i < CLAVES.length; i++) { try { var t = localStorage.getItem(CLAVES[i]); if (t) return t; } catch (e) { /* */ } } return null; }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function fechaHora(d) {
    try { return new Date(d).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch (e) { return new Date(d).toISOString(); }
  }
  function estilos() {
    if (document.getElementById('qbdoc-css')) return;
    var s = document.createElement('style');
    s.id = 'qbdoc-css';
    s.textContent = [
      '.qbdoc-capa{position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}',
      '.qbdoc-caja{background:#fff;color:#0f172a;border-radius:16px;box-shadow:0 25px 50px -12px rgba(0,0,0,.35);width:100%;max-width:380px;padding:22px;display:flex;flex-direction:column;gap:14px}',
      '.qbdoc-cab{display:flex;align-items:center;gap:12px}',
      '.qbdoc-ico{width:40px;height:40px;border-radius:999px;background:#e6f4f5;color:#00727f;display:flex;align-items:center;justify-content:center;font-size:20px}',
      '.qbdoc-cab b{display:block;font-size:15px}.qbdoc-cab small{color:#64748b;font-size:12px}',
      '.qbdoc-in{border:1px solid #cbd5e1;border-radius:10px;padding:10px;font:600 26px/1 ui-monospace,Consolas,monospace;letter-spacing:.45em;text-align:center;width:100%;box-sizing:border-box}',
      '.qbdoc-in:focus{outline:none;border-color:#00869a;box-shadow:0 0 0 3px rgba(0,134,154,.18)}',
      '.qbdoc-nota{font-size:11.5px;color:#64748b;margin:0;line-height:1.45}',
      '.qbdoc-err{font-size:12px;color:#b91c1c;margin:0;min-height:0}',
      '.qbdoc-bot{display:flex;justify-content:flex-end;gap:8px}',
      '.qbdoc-bot button{border-radius:10px;padding:8px 14px;font-weight:600;font-size:13px;cursor:pointer;border:1px solid #cbd5e1;background:#fff;color:#334155}',
      '.qbdoc-bot button[type=submit]{background:#00869a;border-color:#00869a;color:#fff}',
      '.qbdoc-bot button:disabled{opacity:.6;cursor:wait}',
      '#qbdoc-marca,#qbdoc-traza,#qbdoc-bloqueo{display:none}',
      '@media print{',
      '  html.qbdoc-ok #qbdoc-marca{display:flex;position:fixed;inset:0;z-index:2147483646;pointer-events:none;align-items:center;justify-content:center;flex-direction:column;gap:14px;transform:rotate(-38deg);color:rgba(185,28,28,.13);font:800 34px/1.1 Arial,sans-serif;text-align:center;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
      '  html.qbdoc-ok #qbdoc-marca small{font-size:22px;font-weight:700}',
      '  html.qbdoc-ok #qbdoc-traza{display:block;position:fixed;left:0;right:0;bottom:0;z-index:2147483647;font:9px/1.3 Arial,sans-serif;color:#8a4500;background:#fff7e0;border-top:1px solid #f1d38a;padding:2px 8px;text-align:center;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
      '  html:not(.qbdoc-ok) body>*:not(#qbdoc-bloqueo){display:none!important}',
      '  html:not(.qbdoc-ok) #qbdoc-bloqueo{display:block!important;font:16px/1.5 Arial,sans-serif;padding:40px;text-align:center;color:#0f172a}',
      '}'
    ].join('\n');
    document.head.appendChild(s);
  }
  function nodosImpresion() {
    if (!document.body) return;
    if (!document.getElementById('qbdoc-bloqueo')) {
      var b = document.createElement('div');
      b.id = 'qbdoc-bloqueo';
      b.innerHTML = '<b>QUBIRA S.A.C. · Documento de uso interno</b><br>Para imprimir usa el botón «Imprimir» del sistema: pide tu verificación en dos pasos y la copia sale con marca de agua.';
      document.body.appendChild(b);
    }
  }

  /* ─── Verificación en dos pasos ───────────────────────────────── */
  function exigir(accion, meta) {
    meta = meta || {};
    accion = accion === 'imprimir' ? 'imprimir' : 'descargar';
    estilos();
    return new Promise(function (resolver) {
      var capa = document.createElement('div');
      capa.className = 'qbdoc-capa';
      capa.innerHTML =
        '<form class="qbdoc-caja" autocomplete="off">' +
        '<div class="qbdoc-cab"><div class="qbdoc-ico">&#128274;</div><div><b>Verificación en dos pasos</b>' +
        '<small>Para ' + accion + (meta.codigo ? ' ' + esc(meta.codigo) : ' este documento') + '</small></div></div>' +
        '<input class="qbdoc-in" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required placeholder="••••••" aria-label="Código de 6 dígitos">' +
        '<p class="qbdoc-nota">Escribe el código de 6 dígitos de tu app autenticadora. La copia saldrá con marca de agua y tu nombre, y quedará registrada.</p>' +
        '<p class="qbdoc-err" role="alert"></p>' +
        '<div class="qbdoc-bot"><button type="button" data-no>Cancelar</button><button type="submit">Verificar</button></div>' +
        '</form>';
      document.body.appendChild(capa);
      var form = capa.querySelector('form'), input = form.code, err = capa.querySelector('.qbdoc-err'), ok = form.querySelector('[type=submit]');
      setTimeout(function () { input.focus(); }, 30);
      function fin(v) { capa.remove(); resolver(v); }
      capa.querySelector('[data-no]').addEventListener('click', function () { fin(null); });
      capa.addEventListener('click', function (e) { if (e.target === capa) fin(null); });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        ok.disabled = true; err.textContent = '';
        fetch(API + '/api/auth/doc-verificacion', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token() || '') },
          body: JSON.stringify({ code: input.value.trim(), accion: accion, codigo: meta.codigo || '', titulo: meta.titulo || '', modulo: MODULO })
        }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { r: r, j: j }; }); })
          .then(function (x) {
            if (!x.r.ok || !x.j.ok) {
              ok.disabled = false; input.select();
              err.textContent = (x.j && x.j.error) || 'Código inválido';
              if (x.j && x.j.definitivo) setTimeout(function () { fin(null); }, 2600);
              return;
            }
            var emitido = x.j.emitido || new Date().toISOString();
            var usuario = x.j.usuario || 'usuario QUBIRA';
            fin({
              usuario: usuario, emitido: emitido,
              traza: 'Copia controlada ' + (meta.codigo ? meta.codigo + ' ' : '') + '· ' + (accion === 'imprimir' ? 'impresa' : 'descargada') +
                ' por ' + usuario + ' · ' + fechaHora(emitido) + ' · QUBIRA S.A.C. · Prohibida su divulgación'
            });
          })
          .catch(function () { ok.disabled = false; err.textContent = 'No se pudo verificar. Revisa tu conexión.'; });
      });
    });
  }

  /* ─── Imprimir ────────────────────────────────────────────────── */
  /* Ya verificado: pone la marca (salvo documentos externos) y llama a la impresión */
  function imprimirConPermiso(ok, fn, meta) {
    estilos(); nodosImpresion();
    var externo = !!(meta && meta.externo);
    var m = document.getElementById('qbdoc-marca');
    if (!m) { m = document.createElement('div'); m.id = 'qbdoc-marca'; document.body.appendChild(m); }
    m.innerHTML = esc(MARCA) + '<small>' + esc(MARCA2) + '</small>' + esc(MARCA) + '<small>' + esc(MARCA2) + '</small>';
    var t = document.getElementById('qbdoc-traza');
    if (!t) { t = document.createElement('div'); t.id = 'qbdoc-traza'; document.body.appendChild(t); }
    t.textContent = ok.traza;
    m.style.visibility = t.style.visibility = externo ? 'hidden' : '';
    document.documentElement.classList.add('qbdoc-ok');
    var limpio = false;
    function limpiar() { if (limpio) return; limpio = true; document.documentElement.classList.remove('qbdoc-ok'); }
    window.addEventListener('afterprint', limpiar, { once: true });
    setTimeout(limpiar, 120000);
    try { (fn || window.print).call(window); } catch (e) { limpiar(); throw e; }
    return true;
  }
  function imprimir(meta, fn) {
    return exigir('imprimir', meta).then(function (ok) { return ok ? imprimirConPermiso(ok, fn, meta) : false; });
  }
  /* Para documentos que se imprimen en un iframe o ventana aparte: HTML de la marca */
  function marcaImpresionHtml(traza) {
    return '<div style="position:fixed;inset:0;z-index:2147483646;pointer-events:none;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;transform:rotate(-38deg);color:rgba(185,28,28,.13);font:800 34px/1.1 Arial,sans-serif;text-align:center;-webkit-print-color-adjust:exact;print-color-adjust:exact">' +
      esc(MARCA) + '<small style="font-size:22px">' + esc(MARCA2) + '</small>' + esc(MARCA) + '<small style="font-size:22px">' + esc(MARCA2) + '</small></div>' +
      '<div style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;font:9px/1.3 Arial,sans-serif;color:#8a4500;background:#fff7e0;border-top:1px solid #f1d38a;padding:2px 8px;text-align:center;-webkit-print-color-adjust:exact;print-color-adjust:exact">' + esc(traza) + '</div>';
  }

  /* Sustituto de window.open('') para documentos que se arman con document.write e imprimen:
     junta el HTML, pide 2FA y lo imprime en un iframe oculto con la marca de agua.
     (Abrir una ventana después de la verificación lo bloquearía el navegador.) */
  function ventanaImpresion(meta) {
    var html = '';
    var falsa = {
      document: { write: function (h) { html += h; }, writeln: function (h) { html += h + String.fromCharCode(10); }, open: function () { html = ''; },
        close: function () { imprimirHtml(html, meta); } },
      print: function () { /* lo hace imprimirHtml */ }, focus: function () {}, close: function () {}
    };
    return falsa;
  }
  function imprimirHtml(html, meta) {
    meta = meta || {};
    return exigir('imprimir', meta).then(function (ok) {
      if (!ok) return false;
      var limpio = String(html).replace(/<script[\s\S]*?<\/script>/gi, '');
      var marca = meta.externo ? '' : marcaImpresionHtml(ok.traza);
      limpio = /<\/body>/i.test(limpio) ? limpio.replace(/<\/body>/i, marca + '</body>') : limpio + marca;
      var f = document.createElement('iframe');
      f.setAttribute('aria-hidden', 'true');
      f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
      document.body.appendChild(f);
      var d = f.contentWindow.document;
      d.open(); d.write(limpio); d.close();
      var imgs = Array.prototype.slice.call(d.images).map(function (i) { return i.complete ? null : new Promise(function (r) { i.onload = i.onerror = r; }); });
      return Promise.race([Promise.all(imgs), new Promise(function (r) { setTimeout(r, 2500); })]).then(function () {
        setTimeout(function () {
          try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { /* */ }
          setTimeout(function () { f.remove(); }, 3000);
        }, 200);
        return true;
      });
    });
  }

  /* ─── Descargar ───────────────────────────────────────────────── */
  function bajar(blob, nombre) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nombre || 'documento';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
  }
  function descargar(meta, crear, nombre) {
    return exigir('descargar', meta).then(function (ok) {
      if (!ok) return false;
      return Promise.resolve(crear(ok.traza, ok)).then(function (blob) {
        if (blob) bajar(blob, nombre);
        return true;
      });
    });
  }

  function htmlWord(html, meta, traza) {
    meta = meta || {};
    var cab = '<p style="margin:0 0 10pt;padding:4pt 6pt;border:1pt solid #e8b4b4;background:#fdf1f1;color:#b42318;font:bold 8.5pt Arial;text-align:center">' +
      esc(MARCA) + ' · ' + esc(MARCA2) + (meta.codigo ? ' · ' + esc(meta.codigo) : '') + '</p>';
    var pie = '<p style="margin:14pt 0 0;padding:3pt 6pt;border-top:1pt solid #f1d38a;background:#fff7e0;color:#8a4500;font:7.5pt Arial;text-align:center">' + esc(traza) + '</p>';
    if (/<body[^>]*>/i.test(html)) return html.replace(/<body([^>]*)>/i, '<body$1>' + cab).replace(/<\/body>/i, pie + '</body>');
    return cab + html + pie;
  }
  function texto(txt, meta, traza) {
    var linea = '='.repeat(72);
    return [linea, MARCA, MARCA2, (meta && meta.codigo) ? 'Código: ' + meta.codigo : '', linea, ''].filter(function (x, i) { return x || i === 5; }).join('\r\n') +
      String(txt) + '\r\n\r\n' + linea + '\r\n' + traza + '\r\n' + linea + '\r\n';
  }

  var cargaPdf = null;
  function pdfLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    if (!cargaPdf) cargaPdf = new Promise(function (ok, mal) {
      var s = document.createElement('script'); s.src = PDFLIB;
      s.onload = function () { ok(window.PDFLib); };
      s.onerror = function () { cargaPdf = null; mal(new Error('No se pudo cargar la librería de PDF')); };
      document.head.appendChild(s);
    });
    return cargaPdf;
  }
  function marcarPdf(bytes, meta, traza) {
    meta = meta || {};
    return Promise.resolve(bytes && bytes.arrayBuffer ? bytes.arrayBuffer() : bytes).then(function (buf) {
      return pdfLib().then(function (L) {
        return L.PDFDocument.load(buf, { ignoreEncryption: true }).then(function (pdf) {
          return Promise.all([pdf.embedFont(L.StandardFonts.HelveticaBold), pdf.embedFont(L.StandardFonts.Helvetica)]).then(function (f) {
            var negrita = f[0], normal = f[1], total = pdf.getPageCount();
            pdf.getPages().forEach(function (p, i) {
              var sz = p.getSize(), W = sz.width, H = sz.height, t = Math.min(W, H) / 22;
              var ang = Math.atan2(H, W), c = Math.cos(ang), s = Math.sin(ang);
              [[-t * 0.9, MARCA, t], [t * 0.9, MARCA2, t * 0.75]].forEach(function (x) {
                var w = negrita.widthOfTextAtSize(x[1], x[2]);
                var cx = W / 2 + x[0] * s, cy = H / 2 - x[0] * c;
                p.drawText(x[1], { x: cx - (w / 2) * c + (x[2] / 3) * s, y: cy - (w / 2) * s - (x[2] / 3) * c, size: x[2], font: negrita,
                  color: L.rgb(0.75, 0.1, 0.1), opacity: 0.16, rotate: L.degrees(ang * 180 / Math.PI) });
              });
              p.drawRectangle({ x: 0, y: 0, width: W, height: 15, color: L.rgb(1, 0.96, 0.84), opacity: 0.92 });
              p.drawText(String(traza).slice(0, 190), { x: 14, y: 4.5, size: 6.5, font: normal, color: L.rgb(0.55, 0.25, 0) });
              p.drawText('Página ' + (i + 1) + ' de ' + total, { x: W - 64, y: 4.5, size: 6.5, font: normal, color: L.rgb(0.35, 0.4, 0.45) });
            });
            pdf.setTitle(((meta.codigo || '') + ' ' + (meta.titulo || '') + ' (copia controlada)').trim());
            pdf.setSubject(MARCA); pdf.setProducer('QUBIRA S.A.C.');
            return pdf.save().then(function (b) { return new Blob([b], { type: 'application/pdf' }); });
          });
        });
      });
    });
  }

  /* Archivo subido (PDF o imagen) → PDF con marca. Otros formatos se entregan tal cual. */
  function marcarArchivo(blob, nombre, meta, traza) {
    var ext = String(nombre || '').split('?')[0].split('.').pop().toLowerCase();
    var base = String(nombre || 'documento').replace(/\.[^.]+$/, '');
    if (ext === 'pdf') return marcarPdf(blob, meta, traza).then(function (b) { return { blob: b, nombre: base + ' (copia controlada).pdf', marcado: true }; });
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') {
      return pdfLib().then(function (L) {
        return Promise.all([L.PDFDocument.create(), blob.arrayBuffer()]).then(function (x) {
          var pdf = x[0];
          return (ext === 'png' ? pdf.embedPng(x[1]) : pdf.embedJpg(x[1])).then(function (img) {
            var W = 595.28, H = 841.89, m = 36, esc2 = Math.min((W - 2 * m) / img.width, (H - 2 * m - 20) / img.height, 1);
            var pg = pdf.addPage([W, H]);
            pg.drawImage(img, { x: (W - img.width * esc2) / 2, y: H - m - img.height * esc2, width: img.width * esc2, height: img.height * esc2 });
            return pdf.save();
          }).then(function (bytes) { return marcarPdf(bytes, meta, traza); })
            .then(function (b) { return { blob: b, nombre: base + ' (copia controlada).pdf', marcado: true }; });
        });
      });
    }
    return Promise.resolve({ blob: blob, nombre: nombre, marcado: false });
  }

  estilos();
  if (document.body) nodosImpresion(); else document.addEventListener('DOMContentLoaded', nodosImpresion);

  window.QubiraDoc = { exigir: exigir, imprimir: imprimir, imprimirConPermiso: imprimirConPermiso, marcaImpresionHtml: marcaImpresionHtml, ventanaImpresion: ventanaImpresion, imprimirHtml: imprimirHtml, descargar: descargar, bajar: bajar, htmlWord: htmlWord, texto: texto, marcarPdf: marcarPdf, marcarArchivo: marcarArchivo, MARCA: MARCA, MARCA2: MARCA2 };
  try { document.dispatchEvent(new CustomEvent('qubira-doc-listo')); } catch (e) { /* */ }
})();
