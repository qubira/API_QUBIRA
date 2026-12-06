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
    '.qbb-lista{display:grid;gap:12px}',
    '.qbb-vacio{border:1px dashed var(--qbb-borde);border-radius:14px;padding:34px 22px;text-align:center;color:var(--qbb-tenue);display:grid;gap:6px;justify-items:center}.qbb-vacio b{color:inherit;font-size:15px}.qbb-vacio>span{max-width:46ch}',
    '.qbb-vacio-ico{width:48px;height:48px;border-radius:50%;display:grid;place-items:center;background:rgba(15,143,110,.1);color:var(--qbb-ok);margin-bottom:4px}',
    '.qbb-cab-der{display:flex;flex-wrap:wrap;gap:10px;align-items:center}',
    '.qbb-cifras-cab{display:flex;gap:6px;flex-wrap:wrap}.qbb-cifras-cab span{font-size:12.5px;color:var(--qbb-tenue);background:Canvas;border:1px solid var(--qbb-borde);border-radius:999px;padding:3px 11px}.qbb-cifras-cab b{color:var(--qbb-acento);font-variant-numeric:tabular-nums;margin-right:2px}.qbb-cifras-cab .obs b{color:var(--qbb-aviso)}',
    '.qbb-doc{position:relative;background:Canvas;border:1px solid var(--qbb-borde);border-radius:14px;padding:16px 18px 16px 20px;display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:6px 16px;align-items:center;min-width:0;overflow:hidden;transition:border-color .15s,box-shadow .2s,transform .2s}',
    '.qbb-doc::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--qbb-acento)}.qbb-doc.rev::before{background:linear-gradient(#8b7cf6,#5b4fe0)}.qbb-doc.obs::before{background:var(--qbb-aviso)}',
    '.qbb-doc:hover{border-color:rgba(91,79,224,.45);box-shadow:0 8px 24px rgba(30,30,60,.08)}',
    '.qbb-ico{width:46px;height:46px;border-radius:12px;display:grid;place-items:center;background:rgba(91,79,224,.1);color:var(--qbb-acento);align-self:start}.qbb-doc.obs .qbb-ico{background:rgba(180,83,9,.1);color:var(--qbb-aviso)}',
    '.qbb-cuerpo{display:grid;gap:7px;min-width:0}',
    '.qbb-como{font-size:12px;color:var(--qbb-tenue)}',
    '.qbb-paso.obs{background:transparent;color:var(--qbb-aviso);border:1px solid var(--qbb-aviso)}',
    '.qbb .qbb-tit{all:unset;font-weight:700;font-size:15.5px;line-height:1.35;min-width:0;overflow-wrap:anywhere;cursor:pointer;color:inherit;text-wrap:pretty}.qbb-tit:not([disabled]):hover{color:var(--qbb-acento);text-decoration:underline;text-underline-offset:3px}.qbb-tit[disabled]{cursor:default}',
    '.qbb-tit:focus-visible{outline:2px solid var(--qbb-acento);outline-offset:3px;border-radius:4px}',
    '.qbb-meta{color:var(--qbb-tenue);font-size:12.5px;display:flex;flex-wrap:wrap;gap:4px 14px}.qbb-meta span{display:inline-flex;align-items:center;gap:5px}.qbb-meta svg{opacity:.75}',
    '.qbb-prog{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--qbb-tenue);margin-top:2px}',
    '.qbb-prog-barra{display:flex;gap:3px;width:min(220px,40vw)}.qbb-prog-barra i{flex:1;height:5px;border-radius:3px;background:rgba(127,127,140,.22)}.qbb-prog-barra i.hecho{background:var(--qbb-ok)}.qbb-prog-barra i.actual{background:var(--qbb-acento)}',
    '.qbb-acc{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;align-self:center}',
    '.qbb-b{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--qbb-borde);background:Canvas;border-radius:9px;padding:7px 13px;font-weight:600;font-size:13px;cursor:pointer;transition:border-color .15s,background .15s,box-shadow .15s;white-space:nowrap}',
    '.qbb-b.pri{box-shadow:0 2px 8px rgba(91,79,224,.28)}.qbb-b.pri:hover{background:#4b3fd0;border-color:#4b3fd0}',
    '.qbb-doc .qbb-motivo,.qbb-doc .qbb-msg:not(:empty){grid-column:auto}',
    '@media (max-width:900px){.qbb-doc{grid-template-columns:auto minmax(0,1fr)}.qbb-acc{grid-column:1/-1;justify-content:flex-start;padding-top:6px;border-top:1px solid var(--qbb-borde);margin-top:4px}}',
    '@media (max-width:520px){.qbb-doc{grid-template-columns:1fr;padding:14px 14px 14px 18px}.qbb-ico{display:none}.qbb-acc .qbb-b{flex:1 1 auto;justify-content:center}.qbb-acc .qbb-b.pri{flex-basis:100%;order:-1}}',
    '.qbb-fila{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}',
    '.qbb-tabs{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--qbb-borde);border-radius:11px;background:var(--qbb-suave);justify-self:start}',
    '.qbb-tabs button{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:7px;padding:6px 14px;border-radius:8px;font-weight:600;font-size:13px;color:var(--qbb-tenue);transition:background .15s,color .15s}',
    '.qbb-tabs button:hover{color:inherit}.qbb-tabs button[aria-selected=true]{background:Canvas;color:inherit;box-shadow:0 1px 3px rgba(30,30,60,.12)}',
    '.qbb-tabs button:focus-visible{outline:2px solid var(--qbb-acento);outline-offset:1px}.qbb-tabs b{font-size:11.5px;min-width:18px;text-align:center;border-radius:999px;padding:0 6px;background:var(--qbb-acento);color:#fff;font-variant-numeric:tabular-nums}',
    '.qbb-buscar{display:flex;align-items:center;gap:7px;border:1px solid var(--qbb-borde);border-radius:9px;padding:6px 11px;background:Canvas;color:var(--qbb-tenue);min-width:min(260px,100%)}.qbb-buscar:focus-within{border-color:var(--qbb-acento)}',
    '.qbb-buscar input{all:unset;flex:1;min-width:0;font-size:13px;color:CanvasText}',
    '.qbb-doc.hist::before{background:var(--qbb-ok)}.qbb-doc.hist .qbb-ico{background:rgba(15,143,110,.1);color:var(--qbb-ok)}.qbb-doc.hist.h-obs::before{background:var(--qbb-aviso)}.qbb-doc.hist.h-obs .qbb-ico{background:rgba(180,83,9,.1);color:var(--qbb-aviso)}.qbb-doc.hist.h-mal::before{background:var(--qbb-mal)}.qbb-doc.hist.h-mal .qbb-ico{background:rgba(192,57,43,.1);color:var(--qbb-mal)}',
    '.qbb-paso.ok{background:var(--qbb-ok)}.qbb-paso.av{background:var(--qbb-aviso)}.qbb-paso.mal{background:var(--qbb-mal)}',
    '.qbb-est{font-size:11.5px;font-weight:600;border-radius:999px;padding:1px 9px;border:1px solid var(--qbb-borde);color:var(--qbb-tenue)}.qbb-est.ok{color:var(--qbb-ok);border-color:rgba(15,143,110,.45)}.qbb-est.ruta{color:var(--qbb-acento);border-color:rgba(91,79,224,.45)}.qbb-est.av{color:var(--qbb-aviso);border-color:rgba(180,83,9,.45)}.qbb-est.mal{color:var(--qbb-mal);border-color:rgba(192,57,43,.45)}',
    '.qbb-coment{margin:0;border-left:3px solid var(--qbb-borde);padding:4px 10px;font-size:13px;color:var(--qbb-tenue);white-space:pre-line;overflow-wrap:anywhere}',
    '.qbb-cod{font:600 12.5px ui-monospace,Consolas,monospace;color:var(--qbb-acento)}',
    '.qbb-paso{display:inline-block;font-weight:700;font-size:10.5px;line-height:18px;letter-spacing:.06em;text-transform:uppercase;border-radius:4px;padding:0 6px;background:var(--qbb-acento);color:#fff}',
    '.qbb-paso.rev{background:transparent;color:var(--qbb-acento);border:1px solid var(--qbb-acento)}',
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
    '.qbb-velo{position:fixed;inset:0;z-index:2147483000;background:rgba(12,12,24,.6);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:24px 16px;animation:qbb-in .16s ease-out}',
    '.qbb-modal{--qbb-lado:rgba(127,127,140,.06);background:Canvas;color:CanvasText;width:min(1180px,100%);height:min(880px,calc(100vh - 48px));border-radius:16px;box-shadow:0 30px 80px rgba(0,0,0,.38),0 0 0 1px rgba(127,127,140,.18);display:flex;flex-direction:column;min-width:0;overflow:hidden;animation:qbb-sube .2s cubic-bezier(.2,.8,.2,1)}',
    '.qbb-modal-cab{position:relative;display:flex;gap:16px;align-items:flex-start;justify-content:space-between;padding:20px 24px 18px;border-bottom:1px solid var(--qbb-borde);background:linear-gradient(180deg,rgba(91,79,224,.07),transparent)}',
    '.qbb-modal-cab::before{content:"";position:absolute;left:0;top:0;right:0;height:3px;background:linear-gradient(90deg,#5b4fe0,#8b7cf6)}',
    '.qbb-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px}',
    '.qbb-chip{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:600;line-height:20px;padding:0 8px;border-radius:999px;background:var(--qbb-suave);border:1px solid var(--qbb-borde);white-space:nowrap}',
    '.qbb-chip.cod{font-family:ui-monospace,Consolas,monospace;color:var(--qbb-acento);border-color:rgba(91,79,224,.35);background:rgba(91,79,224,.08)}',
    '.qbb-chip.pub{color:#0f8f6e;border-color:rgba(15,143,110,.4)}.qbb-chip.int{color:#2563eb;border-color:rgba(37,99,235,.4)}.qbb-chip.conf{color:#b45309;border-color:rgba(180,83,9,.45);background:rgba(180,83,9,.08)}.qbb-chip.rest{color:#c0392b;border-color:rgba(192,57,43,.45);background:rgba(192,57,43,.08)}',
    '.qbb-modal-cab h3{font-size:20px;line-height:1.3;letter-spacing:-.01em;overflow-wrap:anywhere;text-wrap:balance}',
    '.qbb-modal-cab .qbb-meta{margin-top:6px}',
    '.qbb-x{flex:none;width:36px;height:36px;display:grid;place-items:center;border:1px solid var(--qbb-borde);background:Canvas;border-radius:10px;cursor:pointer;color:inherit;transition:background .15s,border-color .15s}.qbb-x:hover{background:var(--qbb-suave);border-color:var(--qbb-acento)}',
    '.qbb-modal-cuerpo{flex:1;overflow:auto;min-height:0;overscroll-behavior:contain;scroll-behavior:smooth}',
    '.qbb-m-grid{display:grid;grid-template-columns:270px minmax(0,1fr);min-height:100%}',
    '.qbb-m-lado{background:var(--qbb-lado);border-right:1px solid var(--qbb-borde);padding:20px 18px;display:flex;flex-direction:column;gap:22px}',
    '.qbb-m-lado>div{position:sticky;top:20px;display:flex;flex-direction:column;gap:22px}',
    '.qbb-m-lado h6{margin:0 0 10px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--qbb-tenue);font-weight:700}',
    '.qbb-m-ruta summary{list-style:none;display:flex;align-items:baseline;justify-content:space-between;gap:8px;cursor:pointer}.qbb-m-ruta summary::-webkit-details-marker{display:none}',
    '.qbb-m-ruta summary h6{margin:0}.qbb-m-ruta[open] summary{margin-bottom:12px}.qbb-avance{font-size:11.5px;font-weight:700;color:var(--qbb-acento);background:rgba(91,79,224,.1);border-radius:999px;padding:1px 8px}',
    '.qbb-m-ruta summary::after{content:"";width:7px;height:7px;border-right:2px solid var(--qbb-tenue);border-bottom:2px solid var(--qbb-tenue);transform:rotate(45deg);margin-left:auto;align-self:center;transition:transform .15s}.qbb-m-ruta[open] summary::after{transform:rotate(-135deg)}',
    '.qbb-pasos{list-style:none;margin:0;padding:0;display:grid}',
    '.qbb-pasos li{position:relative;display:grid;grid-template-columns:22px 1fr;gap:10px;padding-bottom:14px;font-size:13px}',
    '.qbb-pasos li:not(:last-child)::after{content:"";position:absolute;left:10px;top:24px;bottom:2px;width:2px;background:var(--qbb-borde);border-radius:2px}',
    '.qbb-pasos li.hecho:not(:last-child)::after{background:var(--qbb-ok)}',
    '.qbb-nodo{width:22px;height:22px;border-radius:50%;border:2px solid var(--qbb-borde);background:Canvas;display:grid;place-items:center;font-size:11px;font-weight:800;color:#fff}',
    '.qbb-pasos .hecho .qbb-nodo{background:var(--qbb-ok);border-color:var(--qbb-ok)}',
    '.qbb-pasos .actual .qbb-nodo{border-color:var(--qbb-acento);box-shadow:0 0 0 4px rgba(91,79,224,.18)}.qbb-pasos .actual .qbb-nodo::after{content:"";width:8px;height:8px;border-radius:50%;background:var(--qbb-acento)}',
    '.qbb-pasos b{font-size:13px}.qbb-paso-acc{color:var(--qbb-tenue)}.qbb-pasos small{display:block;font-size:11.5px;color:var(--qbb-tenue)}.qbb-pasos .actual small{color:var(--qbb-acento);font-weight:700}',
    '.qbb-pasos q{display:block;margin-top:4px;font-size:12px;font-style:italic;color:var(--qbb-tenue)}',
    '.qbb-indice{position:relative;display:grid;gap:1px;max-height:max(180px,calc(100vh - 560px));overflow:auto;scrollbar-width:thin}',
    '.qbb-indice a{display:flex;gap:8px;align-items:baseline;padding:5px 8px;border-radius:7px;font-size:12.5px;line-height:1.35;color:inherit;text-decoration:none;border-left:2px solid transparent}',
    '.qbb-indice a span{flex:none;min-width:16px;font-weight:700;color:var(--qbb-tenue);font-variant-numeric:tabular-nums}',
    '.qbb-indice a:hover{background:var(--qbb-suave)}.qbb-indice a.activo{background:rgba(91,79,224,.1);border-left-color:var(--qbb-acento);color:var(--qbb-acento);font-weight:600}.qbb-indice a.activo span{color:var(--qbb-acento)}',
    '.qbb-m-doc{padding:26px 36px 48px;min-width:0;display:grid;gap:18px;align-content:start}',
    '.qbb-m-doc .qbb-docu{gap:26px;font-size:14.5px;line-height:1.7}',
    '.qbb-portada{border:1px solid var(--qbb-borde);border-radius:14px;padding:18px 20px;background:var(--qbb-lado);display:grid;gap:14px}',
    '.qbb-portada-sub{font-size:16px;line-height:1.5;font-weight:500;max-width:70ch;text-wrap:pretty}',
    '.qbb-docu dl.qbb-ficha{grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px 20px}.qbb-ficha .ancho{grid-column:1/-1}',
    '.qbb-sec{display:grid;gap:14px;scroll-margin-top:12px}',
    '.qbb-docu h4.qbb-h1{display:flex;align-items:center;gap:10px;font-size:18px;letter-spacing:-.01em;margin:0;padding:0 0 10px;border-bottom:1px solid var(--qbb-borde);scroll-margin-top:12px}',
    '.qbb-n{flex:none;display:grid;place-items:center;min-width:28px;height:28px;padding:0 6px;border-radius:8px;background:rgba(91,79,224,.1);color:var(--qbb-acento);font-size:13.5px;font-weight:800;font-variant-numeric:tabular-nums}',
    '.qbb-docu h5{font-size:14px;color:inherit}',
    '.qbb-docu .qbb-txt{max-width:76ch;text-wrap:pretty}.qbb-docu ul.qbb-vin{max-width:76ch}.qbb-docu ul.qbb-vin li::marker{color:var(--qbb-acento)}',
    '.qbb-docu dl:not(.qbb-ficha){border:1px solid var(--qbb-borde);border-radius:12px;padding:14px 16px}',
    '.qbb-docu .qbb-tabla{border-radius:12px;max-height:540px}.qbb-docu table{font-size:13px}.qbb-docu th{white-space:nowrap}.qbb-docu td{min-width:72px}',
    '.qbb-docu table.ancha{min-width:1180px}.qbb-docu table.ancha td.largo{min-width:340px}',
    '.qbb-docu thead th{position:sticky;top:0;z-index:1;background:Canvas;box-shadow:inset 0 -1px 0 var(--qbb-borde)}',
    '.qbb-docu tbody tr:nth-child(even) td{background:var(--qbb-lado)}.qbb-docu tbody tr:hover td{background:rgba(91,79,224,.06)}',
    '.qbb-docu .qbb-nota{border-left-color:var(--qbb-aviso);border-radius:0 10px 10px 0;padding:10px 14px}',
    '.qbb-modal-pie{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:14px 24px;border-top:1px solid var(--qbb-borde);background:var(--qbb-lado)}',
    '.qbb-modal-pie .qbb-acc{margin-left:auto}.qbb-modal-pie .qbb-b{padding:8px 16px}.qbb-pie-info{font-size:12.5px;color:var(--qbb-tenue)}.qbb-pie-info b{color:var(--qbb-acento)}',
    '.qbb-cargando{display:grid;gap:12px;padding:30px 36px}.qbb-cargando i{display:block;height:14px;border-radius:6px;background:linear-gradient(90deg,var(--qbb-suave),rgba(127,127,140,.18),var(--qbb-suave));background-size:200% 100%;animation:qbb-brillo 1.2s linear infinite}',
    '@keyframes qbb-in{from{opacity:0}}@keyframes qbb-sube{from{opacity:0;transform:translateY(10px) scale(.985)}}@keyframes qbb-brillo{to{background-position:-200% 0}}',
    '@media (max-width:820px){.qbb-velo{padding:0;align-items:stretch}.qbb-modal{height:100%;border-radius:0}.qbb-m-grid{grid-template-columns:1fr}.qbb-m-lado{border-right:0;border-bottom:1px solid var(--qbb-borde)}.qbb-m-lado>div{position:static}.qbb-m-indice{display:none}.qbb-m-doc{padding:20px 18px 36px}.qbb-modal-cab{padding:16px 18px}.qbb-modal-pie{padding:12px 18px}.qbb-pie-info{display:none}}',
    '@media (prefers-reduced-motion:reduce){.qbb-velo,.qbb-modal,.qbb-cargando i{animation:none}.qbb-modal-cuerpo{scroll-behavior:auto}}',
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

  var NOMBRE_TIPO = { PLN: 'Plan', INF: 'Informe', MEM: 'Memorando', ACT: 'Acta', SOL: 'Solicitud', CTR: 'Contrato', PRF: 'Proforma', CLG: 'Consulta legal', CST: 'Constancia', FMT: 'Formato' };
  var ICONO = {
    doc: '<path d="M7 3.5h7l4.5 4.5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15.5a1 1 0 0 1 1-1z"/><path d="M14 3.5V8h4.5M9 12.5h6M9 16h6"/>',
    flag: '<path d="M6 21V4"/><path d="M6 4.5h10.5l-2 3.75 2 3.75H6"/>',
    acta: '<path d="M9 4h6v3H9z"/><path d="M8 5.5H6.5a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V6.5a1 1 0 0 0-1-1H16"/><path d="M9 13l2 2 4-4"/>',
    money: '<rect x="3.5" y="6" width="17" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>',
  };
  var iconoTipo = function (t) { return t === 'PLN' ? ICONO.flag : t === 'ACT' ? ICONO.acta : t === 'PRF' ? ICONO.money : ICONO.doc; };
  var svg = function (path, tam) { return '<svg width="' + (tam || 20) + '" height="' + (tam || 20) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>'; };
  function haceCuanto(f) {
    var d = new Date(f); if (!f || isNaN(d)) return '';
    var dias = Math.floor((Date.now() - d.getTime()) / 86400000);
    return dias <= 0 ? 'hoy' : dias === 1 ? 'hace 1 día' : 'hace ' + dias + ' días';
  }
  function progreso(d) {
    var ruta = (d.ruta || []).filter(function (r) { return r.accion !== 'CREA'; });
    if (!ruta.length) return '';
    var hechos = ruta.filter(function (r) { return !!r.fecha; }).length, actual = -1;
    ruta.some(function (r, i) { if (!r.fecha) { actual = i; return true; } return false; });
    var sigue = actual >= 0 && actual + 1 < ruta.length ? ruta[actual + 1] : null;
    return '<div class="qbb-prog" title="' + esc(ruta.map(function (r) { return r.area + ' ' + (r.fecha ? '✓' : '·'); }).join('  ')) + '">' +
      '<div class="qbb-prog-barra" aria-hidden="true">' + ruta.map(function (r, i) { return '<i class="' + (r.fecha ? 'hecho' : i === actual ? 'actual' : '') + '"></i>'; }).join('') + '</div>' +
      '<span>Paso ' + (actual >= 0 ? actual + 1 : hechos) + ' de ' + ruta.length + (sigue ? ' · luego ' + esc(sigue.area) : actual === ruta.length - 1 ? ' · último paso' : '') + '</span></div>';
  }
  /* Candado del autor: mientras actualiza el documento (30 min desde su último guardado) nadie lo marca */
  function enEdicion(d) { return !!(d && d.estado === 'EN RUTA' && d.edicion_por && d.edicion_latido && (Date.now() - new Date(d.edicion_latido).getTime() < 30 * 60000)); }
  function tarjeta(d, observado) {
    var p = d.pendiente || {};
    var editando = !observado && enEdicion(d);
    var actualizado = !observado && !editando && (d.revision || 0) > 0;
    var esRev = p.accion === 'REVISA';
    var tipoNom = NOMBRE_TIPO[d.tipo] || d.tipo || '';
    var espera = haceCuanto(d.emitido_en);
    return '<article class="qbb-doc' + (observado ? ' obs' : esRev ? ' rev' : ' apr') + '" data-cod="' + esc(d.codigo) + '" data-rev="' + (d.revision || 0) + '"' + (actualizado ? ' data-exige-ver="1"' : '') + '>' +
      '<div class="qbb-ico">' + svg(iconoTipo(d.tipo), 22) + '</div>' +
      '<div class="qbb-cuerpo">' +
        '<div class="qbb-fila"><span class="qbb-cod">' + esc(d.codigo) + '</span>' +
        (observado ? '<span class="qbb-paso obs">Observado</span>' : '<span class="qbb-paso' + (esRev ? ' rev' : '') + '">Te toca ' + esc((ACCION[p.accion] || p.accion || '').toLowerCase()) + '</span>') +
        (p.area && !observado ? '<span class="qbb-como">como ' + esc(p.area) + '</span>' : '') + '</div>' +
        '<button type="button" class="qbb-tit"' + (observado ? ' disabled' : ' data-ver="1"') + '>' + esc(d.titulo) + '</button>' +
        '<div class="qbb-meta">' +
          '<span>' + svg('<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/>', 14) + esc(d.area) + '</span>' +
          '<span>' + svg('<path d="M7 3.5h7l4.5 4.5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15.5a1 1 0 0 1 1-1z"/>', 14) + esc(tipoNom) + (d.detalle ? ' · ' + esc(d.detalle) : '') + '</span>' +
          (d.creado_por ? '<span>' + svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.6 4-5 7-5s5.8 1.4 7 5"/>', 14) + esc(d.creado_por) + '</span>' : '') +
          (d.emitido_en ? '<span title="Emitido el ' + esc(fecha(d.emitido_en)) + '">' + svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', 14) + esc(fecha(d.emitido_en)) + (espera && !observado ? ' · en espera ' + esc(espera) : '') + '</span>' : '') +
        '</div>' +
        (observado ? '<p class="qbb-sub" style="margin:0">Corrígelo desde el módulo donde lo creaste y vuelve a enviarlo; conserva su código.</p>' : progreso(d)) +
        (editando ? '<p class="qbb-sub" style="margin:0;color:#92400e"><b>' + esc(d.edicion_por) + '</b> está actualizando el documento. Cuando termine recibirás un aviso y podrás verlo y marcarlo.</p>' : '') +
        (actualizado ? '<p class="qbb-sub" style="margin:0;color:#075985">El autor actualizó el documento: ábrelo con «Ver contenido» para revisar la versión nueva antes de marcarlo.</p>' : '') +
        (observado ? '' : '<div class="qbb-motivo" hidden></div><div class="qbb-msg"></div>') +
      '</div>' +
      (observado ? '' : editando ? '<div class="qbb-acc"><button type="button" class="qbb-b" data-recargar="1">Volver a comprobar</button></div>' : '<div class="qbb-acc">' +
        '<button type="button" class="qbb-b" data-ver="1">' + svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>', 16) + 'Ver contenido</button>' +
        '<button type="button" class="qbb-b" data-pedir="OBSERVA">Observar</button>' +
        (esRev ? '' : '<button type="button" class="qbb-b mal" data-pedir="RECHAZA">Rechazar</button>') +
        '<button type="button" class="qbb-b pri" data-accion="' + (esRev ? 'REVISA' : 'APRUEBA') + '">' + svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 16) + (esRev ? 'Marcar como revisado' : 'Aprobar') + '</button>' +
        '</div>') +
      '</article>';
  }


  var ESTADO_CLASE = { 'VIGENTE': 'ok', 'ACEPTADA': 'ok', 'APROBADO': 'ok', 'EN RUTA': 'ruta', 'OBSERVADO': 'av', 'RECHAZADO': 'mal', 'ANULADO': 'mal' };
  function tarjetaHist(d) {
    var p = d.paso_area || {};
    var tono = p.accion === 'OBSERVA' ? 'av' : p.accion === 'RECHAZA' ? 'mal' : 'ok';
    var tipoNom = NOMBRE_TIPO[d.tipo] || d.tipo || '';
    var hecho = HECHO[p.accion] || p.accion || '';
    var quienF = p.usuario_nombre || p.usuario || '';
    var buscar = [d.codigo, d.titulo, d.area, tipoNom, quienF, d.estado].join(' ').toLowerCase();
    return '<article class="qbb-doc hist' + (tono === 'av' ? ' h-obs' : tono === 'mal' ? ' h-mal' : '') + '" data-cod="' + esc(d.codigo) + '" data-buscar="' + esc(buscar) + '" data-pie="' + esc(p.area + ' ' + hecho.toLowerCase() + ' este documento el ' + fecha(p.fecha) + (quienF ? ' · ' + quienF : '')) + '">' +
      '<div class="qbb-ico">' + svg(iconoTipo(d.tipo), 22) + '</div>' +
      '<div class="qbb-cuerpo">' +
        '<div class="qbb-fila"><span class="qbb-cod">' + esc(d.codigo) + '</span>' +
        '<span class="qbb-paso ' + tono + '">' + esc(hecho) + '</span><span class="qbb-como">como ' + esc(p.area) + '</span>' +
        '<span class="qbb-est ' + (ESTADO_CLASE[d.estado] || '') + '" title="Estado actual del documento">' + esc(String(d.estado || '').toLowerCase()) + '</span></div>' +
        '<button type="button" class="qbb-tit" data-ver="1">' + esc(d.titulo) + '</button>' +
        '<div class="qbb-meta">' +
          '<span>' + svg('<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/>', 14) + esc(d.area) + '</span>' +
          '<span>' + svg('<path d="M7 3.5h7l4.5 4.5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15.5a1 1 0 0 1 1-1z"/>', 14) + esc(tipoNom) + '</span>' +
          (quienF ? '<span title="' + esc(p.usuario_cargo || '') + '">' + svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.6 4-5 7-5s5.8 1.4 7 5"/>', 14) + esc(quienF) + '</span>' : '') +
          '<span title="' + esc(new Date(p.fecha).toLocaleString('es-PE')) + '">' + svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', 14) + esc(fecha(p.fecha)) + ' · ' + esc(haceCuanto(p.fecha)) + '</span>' +
        '</div>' +
        (p.comentario ? '<p class="qbb-coment">' + esc(p.comentario) + '</p>' : '') +
        progreso(d) +
      '</div>' +
      '<div class="qbb-acc"><button type="button" class="qbb-b" data-ver="1">' + svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>', 16) + 'Ver contenido</button></div>' +
      '</article>';
  }
  function pestanas(vista, nPend) {
    return '<div class="qbb-tabs" role="tablist">' +
      '<button type="button" role="tab" data-vista="pend" aria-selected="' + (vista !== 'hist') + '">Pendientes' + (nPend ? '<b>' + nPend + '</b>' : '') + '</button>' +
      '<button type="button" role="tab" data-vista="hist" aria-selected="' + (vista === 'hist') + '">Historial</button></div>';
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
  function celda(v) {
    if (v == null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
    return m ? m[3] + '/' + m[2] + '/' + m[1] : String(v);
  }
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
        '<div class="qbb-tabla"><table' + (cols.length >= 7 ? ' class="ancha"' : '') + '><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        filas.map(function (f) { return '<tr>' + cols.map(function (c) { var v = celda(f && f[c.key]); return '<td' + (v.length > 160 ? ' class="largo"' : '') + '>' + esc(v) + '</td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div></div>';
    }
    if (sec.t === 'areas') {
      var a = dat[sec.key];
      if (!lleno(a)) return '';
      return '<div style="display:grid;gap:6px">' + tit(sec.titulo) + '<p>' + esc(Array.isArray(a) ? a.join(', ') : celda(a)) + '</p></div>';
    }
    return '';
  }
  function tituloSeccion(t) {
    var m = /^(\d+)\.\s*(.*)$/.exec(t);
    return '<h4 class="qbb-h1">' + (m ? '<span class="qbb-n">' + esc(m[1]) + '</span>' + esc(m[2]) : esc(t)) + '</h4>';
  }
  function documentoCompleto(c) {
    var dat = c.datos || {}, secs = c.plantilla_secciones || [];
    var html = '<div class="qbb-docu">';
    var ficha = [['Asunto', dat.asunto], ['Dirigido a', dat.dirigido_a], ['Proyecto', c.proyecto], ['Lugar', dat.ubicacion],
      ['Fecha de emisión', c.fecha_emision ? fecha(c.fecha_emision + 'T12:00:00') : ''], ['Versión', c.version || 1]].filter(function (x) { return lleno(x[1]); });
    html += '<header class="qbb-portada">' + (dat.subtitulo ? '<p class="qbb-portada-sub">' + esc(dat.subtitulo) + '</p>' : '') +
      (ficha.length ? '<dl class="qbb-ficha">' + ficha.map(function (x) { return '<div' + (x[0] === 'Asunto' ? ' class="ancho"' : '') + '><dt>' + esc(x[0]) + '</dt><dd>' + esc(celda(x[1])) + '</dd></div>'; }).join('') + '</dl>' : '') +
      '</header>';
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
      grupos.forEach(function (g) { if (g.partes.length) html += '<section class="qbb-sec">' + (g.titulo ? tituloSeccion(g.titulo) : '') + g.partes.join('') + '</section>'; });
    }
    // Campos que no están en la plantilla (portada y otros): se muestran al final de forma genérica
    var PORTADA = { subtitulo: 1, asunto: 1, dirigido_a: 1, ubicacion: 1, aviso: 1, enfoque_plan: 1, observaciones_por_area: 1, areas_participantes: 1 };
    var resto = Object.keys(dat).filter(function (k) { return !usadas[k] && !PORTADA[k] && !/^responsable(s)?_.*(_id|_ids)$/.test(k) && !/^responsables_revision$|^responsable_envio_firma$/.test(k) && lleno(dat[k]); });
    if (resto.length) {
      html += tituloSeccion('Otros datos');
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
      html += tituloSeccion('Observaciones por área') + obsAreas.map(function (k) { return '<div style="display:grid;gap:4px"><h5>' + esc(k) + '</h5>' + textoLargo(celda(obs[k])) + '</div>'; }).join('');
    }
    if (dat.responsables_revision && lleno(dat.responsables_revision)) {
      var rr = dat.responsables_revision;
      html += tituloSeccion('Responsables de revisión') + '<dl>' + Object.keys(rr).map(function (k) { return '<div><dt>' + esc(k) + '</dt><dd>' + esc(celda(rr[k])) + '</dd></div>'; }).join('') + '</dl>';
    }
    if (dat.aviso) html += '<div class="qbb-nota">' + textoLargo(dat.aviso) + '</div>';
    return html + '</div>';
  }

  function pasosRuta(doc) {
    var ruta = (doc.ruta || []).filter(function (r) { return r.accion !== 'CREA'; });
    if (!ruta.length) return '<p class="qbb-meta">Sin pasos registrados.</p>';
    var actual = -1;
    ruta.some(function (r, i) { if (!r.fecha) { actual = i; return true; } return false; });
    return '<ol class="qbb-pasos">' + ruta.map(function (r, i) {
      var hecho = !!r.fecha, estado = hecho ? 'hecho' : (i === actual ? 'actual' : 'falta');
      return '<li class="' + estado + '"><span class="qbb-nodo" aria-hidden="true">' + (hecho ? '✓' : '') + '</span><div>' +
        '<b>' + esc(r.area) + '</b> <span class="qbb-paso-acc">' + esc(hecho ? (HECHO[r.accion] || r.accion) : (ACCION[r.accion] || r.accion)) + '</span>' +
        '<small>' + (hecho ? esc([r.usuario_nombre, fecha(r.fecha)].filter(Boolean).join(' · ')) : (i === actual ? 'En curso' : 'Pendiente')) + '</small>' +
        (r.comentario ? '<q>' + esc(r.comentario) + '</q>' : '') + '</div></li>';
    }).join('') + '</ol>';
  }
  function avanceRuta(doc) {
    var ruta = (doc.ruta || []).filter(function (r) { return r.accion !== 'CREA'; });
    return ruta.length ? ruta.filter(function (r) { return !!r.fecha; }).length + ' de ' + ruta.length : '';
  }
  var CLASIF = { 'Pública': 'pub', 'Uso interno': 'int', 'Confidencial': 'conf', 'Restringida': 'rest' };

  function detalle(info) {
    var doc = info.documento || {}, c = info.contenido;
    var html = '';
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
    if (op._vista === 'hist') return renderHist(el, op);
    el.innerHTML = '<div class="qbb">' + pestanas('pend', op._nPend) + '<div class="qbb-vacio">Cargando tus pendientes…</div></div>';
    pedir(op, '/pendientes').then(function (j) {
      var pend = j.data || [], obs = j.observados || [];
      var nRev = pend.filter(function (d) { return (d.pendiente || {}).accion === 'REVISA'; }).length, nApr = pend.length - nRev;
      op._nPend = pend.length;
      el.innerHTML = '<div class="qbb">' + pestanas('pend', pend.length) +
        '<div class="qbb-cab"><div><h3>Pendientes de revisar o aprobar</h3><p class="qbb-sub">Documentos del registro en los que le toca actuar a tu área y nivel. Nadie aprueba lo que creó.</p></div>' +
        '<div class="qbb-cab-der"><div class="qbb-cifras-cab">' +
          '<span><b>' + nRev + '</b> por revisar</span><span><b>' + nApr + '</b> por aprobar</span>' + (obs.length ? '<span class="obs"><b>' + obs.length + '</b> observados</span>' : '') + '</div>' +
          '<button type="button" class="qbb-b" data-recargar="1">' + svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>', 16) + 'Actualizar</button></div></div>' +
        '<div class="qbb-lista">' + (pend.length ? pend.map(function (d) { return tarjeta(d, false); }).join('') :
          '<div class="qbb-vacio"><div class="qbb-vacio-ico">' + svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 26) + '</div><b>Estás al día</b><span>No tienes documentos pendientes. Cuando un acta, informe o plan llegue a tu área, aparecerá aquí.</span></div>') + '</div>' +
        (obs.length ? '<div><h3>Tus documentos observados</h3><p class="qbb-sub">Tienen observaciones de quien los revisó o aprobó.</p></div><div class="qbb-lista">' + obs.map(function (d) { return tarjeta(d, true); }).join('') + '</div>' : '') +
        '</div>';
      enlazar(el, op);
    }).catch(function (e) {
      el.innerHTML = '<div class="qbb"><div class="qbb-vacio"><p class="qbb-err">' + esc(e.message) + '</p><p style="margin-top:10px"><button type="button" class="qbb-b" data-recargar="1">Reintentar</button></p></div></div>';
      enlazar(el, op);
    });
  }

  function renderHist(el, op) {
    el.innerHTML = '<div class="qbb">' + pestanas('hist', op._nPend) + '<div class="qbb-vacio">Cargando el historial…</div></div>';
    pedir(op, '/historial').then(function (j) {
      var docs = j.data || [], area = j.area || 'tu área';
      var cuenta = function (a) { return docs.filter(function (d) { return (d.paso_area || {}).accion === a; }).length; };
      el.innerHTML = '<div class="qbb">' + pestanas('hist', op._nPend) +
        '<div class="qbb-cab"><div><h3>Historial de ' + esc(area) + '</h3><p class="qbb-sub">Documentos que ya pasaron por ' + esc(area) + ': lo que revisó, aprobó, observó o rechazó, con quién y cuándo. El estado muestra cómo sigue cada documento.</p></div>' +
        '<div class="qbb-cab-der"><div class="qbb-cifras-cab"><span><b>' + cuenta('REVISA') + '</b> revisados</span><span><b>' + cuenta('APRUEBA') + '</b> aprobados</span>' +
          (cuenta('OBSERVA') ? '<span class="obs"><b>' + cuenta('OBSERVA') + '</b> observados</span>' : '') + (cuenta('RECHAZA') ? '<span class="obs"><b>' + cuenta('RECHAZA') + '</b> rechazados</span>' : '') + '</div>' +
          '<button type="button" class="qbb-b" data-recargar="1">' + svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>', 16) + 'Actualizar</button></div></div>' +
        (docs.length > 3 ? '<label class="qbb-buscar">' + svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>', 16) + '<input type="search" placeholder="Buscar por código, título, área o persona" aria-label="Buscar en el historial"></label>' : '') +
        '<div class="qbb-lista">' + (docs.length ? docs.map(tarjetaHist).join('') + '<div class="qbb-vacio" data-nada hidden><b>Sin coincidencias</b><span>Ningún documento del historial coincide con la búsqueda.</span></div>' :
          '<div class="qbb-vacio"><div class="qbb-vacio-ico">' + svg('<path d="M4 6h16M4 12h16M4 18h10"/>', 24) + '</div><b>Aún no hay historial</b><span>Cuando ' + esc(area) + ' revise, apruebe u observe un documento, quedará registrado aquí.</span></div>') + '</div>' +
        '</div>';
      var inp = el.querySelector('.qbb-buscar input');
      if (inp) inp.addEventListener('input', function () {
        var q = inp.value.trim().toLowerCase(), n = 0;
        el.querySelectorAll('.qbb-doc.hist').forEach(function (c) { var si = !q || c.dataset.buscar.indexOf(q) >= 0; c.hidden = !si; if (si) n++; });
        el.querySelector('[data-nada]').hidden = n > 0;
      });
      enlazar(el, op);
    }).catch(function (e) {
      el.innerHTML = '<div class="qbb">' + pestanas('hist', op._nPend) + '<div class="qbb-vacio"><p class="qbb-err">' + esc(e.message) + '</p><p style="margin-top:10px"><button type="button" class="qbb-b" data-recargar="1">Reintentar</button></p></div></div>';
      enlazar(el, op);
    });
  }

  /* Ventana flotante con el contenido del documento: cabecera, hoja de ruta e índice a un lado y el documento al centro */
  function abrirModal(card, op, origen) {
    var cod = card.dataset.cod;
    var tit = (card.querySelector('.qbb-tit') || {}).textContent || '';
    var meta = [].map.call(card.querySelectorAll('.qbb-meta > span'), function (x) { return x.textContent.replace(/ · en espera.*$/, ''); }).join(' · ');
    var paso = (card.querySelector('.qbb-paso') || {}).textContent || '';
    var principal = card.querySelector('[data-accion]'), observar = card.querySelector('[data-pedir="OBSERVA"]');
    var velo = document.createElement('div');
    velo.className = 'qbb qbb-velo';
    velo.innerHTML = '<div class="qbb-modal" role="dialog" aria-modal="true" aria-labelledby="qbb-mt">' +
      '<div class="qbb-modal-cab"><div style="min-width:0"><div class="qbb-chips"><span class="qbb-chip cod">' + esc(cod) + '</span><span class="qbb-extra"></span></div>' +
      '<h3 id="qbb-mt">' + esc(tit) + '</h3><p class="qbb-meta">' + esc(meta) + '</p></div>' +
      '<button type="button" class="qbb-x" aria-label="Cerrar"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div>' +
      '<div class="qbb-modal-cuerpo"><div class="qbb-cargando" aria-label="Cargando contenido"><i style="width:40%"></i><i></i><i style="width:92%"></i><i style="width:78%"></i><i style="width:60%"></i></div></div>' +
      '<div class="qbb-modal-pie">' + (card.dataset.pie ? '<span class="qbb-pie-info">' + esc(card.dataset.pie) + '</span>' : paso ? '<span class="qbb-pie-info"><b>' + esc(paso) + '</b> este documento</span>' : '<span></span>') +
      '<div class="qbb-acc"><button type="button" class="qbb-b" data-cerrar="1">Cerrar</button>' +
      (observar ? '<button type="button" class="qbb-b" data-m="obs">Observar</button>' : '') +
      (principal ? '<button type="button" class="qbb-b pri" data-m="ok">' + esc(principal.textContent) + '</button>' : '') + '</div></div></div>';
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
    pedir(op, '/' + encodeURIComponent(cod) + '/contenido').then(function (j) {
      var info = j.data || {}, c = info.contenido || {};
      var docI = info.documento || {};
      if (c.clase === 'en_edicion') {
        cuerpo.innerHTML = '<div class="qbb-m-doc"><p class="qbb-sub"><b>' + esc(c.edicion_por || 'El autor') + '</b> está actualizando el documento. Cuando termine recibirás un aviso y podrás ver la versión nueva y marcarla.</p></div>';
        if (bOk) bOk.disabled = true; if (bObs) bObs.disabled = true;
        return;
      }
      card.dataset.vista = String(docI.revision || 0); // ya vio esta versión
      var extra = [];
      if (c.tipo_nombre) extra.push('<span class="qbb-chip">' + esc(c.tipo_nombre) + ' · v' + esc(c.version || 1) + '</span>');
      if (c.clasificacion) extra.push('<span class="qbb-chip ' + (CLASIF[c.clasificacion] || '') + '">' + esc(c.clasificacion) + '</span>');
      velo.querySelector('.qbb-extra').outerHTML = extra.join('');
      cuerpo.innerHTML = '<div class="qbb-m-grid"><aside class="qbb-m-lado"><div><details class="qbb-m-ruta"' + (window.innerWidth > 820 ? ' open' : '') + '><summary><h6>Hoja de ruta</h6><span class="qbb-avance">' + avanceRuta(info.documento || {}) + '</span></summary>' + pasosRuta(info.documento || {}) + '</details>' +
        '<section class="qbb-m-indice" hidden><h6>Contenido</h6><nav class="qbb-indice"></nav></section></div></aside>' +
        '<article class="qbb-m-doc">' + detalle(info) + '</article></div>';
      // Índice: un enlace por sección, marca la que se está leyendo
      var hs = [].slice.call(cuerpo.querySelectorAll('h4.qbb-h1'));
      var nav = cuerpo.querySelector('.qbb-indice');
      if (hs.length > 1) {
        cuerpo.querySelector('.qbb-m-indice').hidden = false;
        nav.innerHTML = hs.map(function (h, i) {
          h.id = 'qbb-s-' + i;
          var n = h.querySelector('.qbb-n');
          return '<a href="#qbb-s-' + i + '" data-i="' + i + '"><span>' + (n ? esc(n.textContent) : '') + '</span>' + esc(n ? h.textContent.slice(n.textContent.length) : h.textContent) + '</a>';
        }).join('');
        var enlaces = [].slice.call(nav.querySelectorAll('a'));
        var elegido = null; // sección pulsada en el índice: queda marcada hasta que la persona desplace a mano
        enlaces.forEach(function (a) {
          a.addEventListener('click', function (e) { e.preventDefault(); elegido = +a.dataset.i; hs[elegido].scrollIntoView({ block: 'start' }); marcar(); });
        });
        ['wheel', 'touchmove', 'keydown'].forEach(function (ev) { cuerpo.addEventListener(ev, function () { elegido = null; }, { passive: true }); });
        var marcar = function () {
          var tope = cuerpo.getBoundingClientRect().top + 40, act = 0;
          hs.forEach(function (h, i) { if (h.getBoundingClientRect().top <= tope) act = i; });
          if (cuerpo.scrollTop + cuerpo.clientHeight >= cuerpo.scrollHeight - 4) act = hs.length - 1;
          if (elegido != null) act = elegido;
          enlaces.forEach(function (a, i) { a.classList.toggle('activo', i === act); });
          var al = enlaces[act];
          if (al && (al.offsetTop < nav.scrollTop || al.offsetTop + al.offsetHeight > nav.scrollTop + nav.clientHeight)) nav.scrollTop = al.offsetTop - nav.clientHeight / 2;
        };
        cuerpo.addEventListener('scroll', marcar, { passive: true });
        marcar();
      }
    }).catch(function (e) { cuerpo.innerHTML = '<div class="qbb-m-doc"><p class="qbb-err">' + esc(e.message) + '</p></div>'; });
  }

  function enlazar(el, op) {
    el.querySelectorAll('[data-recargar]').forEach(function (b) { b.addEventListener('click', function () { render(el, op); }); });
    el.querySelectorAll('[data-vista]').forEach(function (b) { b.addEventListener('click', function () { if ((op._vista || 'pend') !== b.dataset.vista) { op._vista = b.dataset.vista; render(el, op); } }); });
    el.querySelectorAll('.qbb-doc[data-cod]').forEach(function (card) {
      var cod = card.dataset.cod, msg = card.querySelector('.qbb-msg'), mot = card.querySelector('.qbb-motivo');
      var ocupado = function (si) { card.querySelectorAll('button').forEach(function (b) { b.disabled = si; }); };
      var actuar = function (accion, comentario) {
        ocupado(true); msg.innerHTML = '';
        // Revisión que la persona vio al abrir el contenido (si el autor lo cambió después, el servidor pide verlo de nuevo)
        if (card.dataset.exigeVer && card.dataset.vista == null) {
          msg.innerHTML = '<p class="qbb-err">El autor actualizó el documento. Ábrelo con «Ver contenido» y revisa la versión nueva antes de marcarlo.</p>';
          ocupado(false); return;
        }
        pedir(op, '/' + encodeURIComponent(cod) + '/ruta', { accion: accion, comentario: comentario || undefined, revision: card.dataset.vista != null ? Number(card.dataset.vista) : Number(card.dataset.rev || 0) }).then(function (j) {
          var d = j.data || {};
          msg.innerHTML = '<p class="qbb-okm">' + esc(HECHO[accion] || accion) + ' · ' + esc(cod) + ' quedó ' + esc(String(d.estado || '').toLowerCase()) + '.</p>';
          card.querySelectorAll('.qbb-acc, .qbb-motivo').forEach(function (x) { x.hidden = true; });
          setTimeout(function () { render(el, op); }, 1800);
        }).catch(function (e) {
          msg.innerHTML = '<p class="qbb-err">' + esc(e.message) + '</p>'; ocupado(false);
          if (/actualiz/i.test(e.message || '')) setTimeout(function () { render(el, op); }, 2500); // versión nueva: recargar la bandeja
        });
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
      card.querySelectorAll('[data-ver]').forEach(function (ver) { ver.addEventListener('click', function () { abrirModal(card, op, ver); }); });
    });
  }

  window.qbBandeja = { render: render };
  try { document.dispatchEvent(new CustomEvent('qb-bandeja-lista')); } catch (e) { /* navegadores antiguos */ }
})();
